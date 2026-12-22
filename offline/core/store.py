from __future__ import annotations

import os
import re
import json
import time
import base64
import secrets
import shutil
import binascii
import threading
import tempfile
from concurrent.futures import ThreadPoolExecutor

from . import crypto
from .crypto import WrongPassword, CorruptVault, WeakPassword

FORMAT_KEY = "kevu"
FORMAT_VERSION = 1
TRASH_DIR = ".trash"
BACKUP_DIR = ".backups"
ORDER_FILE = ".kevu-order.json"
FIELDS = ("title", "username", "password", "website", "note")
CATEGORIES = ("email", "social", "finance", "wallets", "dev", "wifi", "other")
ORDER_VIEWS = ("fav", "cat")
MAX_FIELD_LEN = 100_000
NAME_RE = re.compile(r"^[\w][\w .'()&-]{0,63}$", re.UNICODE)
FIRST_FOLDER = "Personal"


class LibraryError(Exception):
    pass


class VaultLocked(LibraryError):
    pass


UNREADABLE = (WrongPassword, CorruptVault, OSError, UnicodeDecodeError, LibraryError)


def _new_id() -> str:
    return secrets.token_hex(8)


def _clean_login(raw: dict, keep_id: bool = True) -> dict:
    if not isinstance(raw, dict):
        raise LibraryError("An item has to be a set of fields.")
    login = {}
    for field in FIELDS:
        value = raw.get(field, "")
        if value is None:
            value = ""
        if not isinstance(value, str):
            value = str(value)
        if len(value) > MAX_FIELD_LEN:
            raise LibraryError(f"The {field} is too long.")
        login[field] = value
    login["title"] = login["title"].strip()
    if not login["title"]:
        raise LibraryError("Give the item a name.")
    cat = raw.get("category")
    login["category"] = cat if cat in CATEGORIES else ""
    login["favorite"] = bool(raw.get("favorite"))
    order = raw.get("order")
    login["order"] = {k: int(v) for k, v in order.items()
                      if k in ORDER_VIEWS and isinstance(v, (int, float)) and not isinstance(v, bool)
                      } if isinstance(order, dict) else {}
    deleted = raw.get("deleted")
    login["deleted"] = int(deleted) if isinstance(deleted, (int, float)) and deleted > 0 else 0
    rid = raw.get("id") if keep_id else None
    login["id"] = rid if isinstance(rid, str) and re.fullmatch(r"[0-9a-f]{16}", rid or "") else _new_id()
    upd = raw.get("updated")
    login["updated"] = int(upd) if isinstance(upd, (int, float)) and upd > 0 else int(time.time())
    return login


def _maybe_base64_text(text: str) -> str | None:
    compact = "".join(text.split())
    if len(compact) < 8 or len(compact) % 4:
        return None
    try:
        decoded = base64.b64decode(compact, validate=True).decode("utf-8")
    except (binascii.Error, ValueError, UnicodeDecodeError):
        return None
    printable = sum(ch.isprintable() or ch in "\n\r\t" for ch in decoded)
    return decoded if decoded and printable / len(decoded) > 0.95 else None


def parse_plaintext(text: str) -> tuple[list[dict], str]:
    try:
        data = json.loads(text)
    except (ValueError, TypeError):
        data = None
    if isinstance(data, dict) and data.get(FORMAT_KEY) == FORMAT_VERSION:
        logins = [_clean_login(item) for item in data.get("logins", []) if isinstance(item, dict)]
        return logins, "kevu"
    notes = _maybe_base64_text(text) or text
    if not notes.strip():
        return [], "text"
    return [_clean_login({"title": "Saved notes", "note": notes})], "text"


def serialize(logins: list[dict]) -> str:
    return json.dumps({FORMAT_KEY: FORMAT_VERSION, "logins": logins}, ensure_ascii=False)


def _read(path: str) -> str:
    with open(path, "r", encoding="utf-8") as fh:
        return fh.read()


def _scan(directory: str) -> list[str]:
    try:
        names = os.listdir(directory)
    except OSError:
        return []
    found = [n for n in names if not n.startswith(".")
             and os.path.isfile(os.path.join(directory, n))
             and crypto.is_vault_file(os.path.join(directory, n))]
    return sorted(found, key=str.lower)


def _free(directory: str, stem: str) -> str:
    name, n = stem, 2
    while os.path.exists(os.path.join(directory, name)):
        name, n = f"{stem} ({n})", n + 1
    return name


class Library:

    def __init__(self, folder: str, lock_after_seconds: int = 300, kdf: dict | None = None):
        self._lock = threading.RLock()
        self._open: dict[str, dict] = {}
        self._unreadable: set[tuple] = set()
        self._kdf = dict(kdf or {})
        self.master: str | None = None
        self.lock_after_seconds = lock_after_seconds
        self.last_activity = time.monotonic()
        self.folder = os.path.abspath(os.path.expanduser(folder))
        self.on_lock = None
        self.on_delete = None

    @property
    def trash(self) -> str:
        return os.path.join(self.folder, TRASH_DIR)

    def set_folder(self, folder: str) -> None:
        folder = os.path.abspath(os.path.expanduser(folder))
        if not os.path.isdir(folder):
            raise LibraryError("That folder doesn't exist.")
        with self._lock:
            self.lock()
            self.folder = folder

    def _path(self, name: str, trash: bool = False) -> str:
        base = self.trash if trash else self.folder
        if not isinstance(name, str) or not name or name != os.path.basename(name) or name.startswith("."):
            raise LibraryError("That folder name isn't valid.")
        path = os.path.join(base, name)
        real = os.path.realpath(base)
        if os.path.commonpath([os.path.realpath(path), real]) != real:
            raise LibraryError("That folder name isn't valid.")
        return path

    def _files(self) -> list[str]:
        return _scan(self.folder)

    def _order(self) -> list[str]:
        try:
            with open(os.path.join(self.folder, ORDER_FILE), "r", encoding="utf-8") as fh:
                data = json.load(fh)
        except (OSError, ValueError):
            return []
        return [n for n in data if isinstance(n, str)] if isinstance(data, list) else []

    def _ordered(self, names: list[str]) -> list[str]:
        rank = {n: i for i, n in enumerate(self._order())}
        return sorted(names, key=lambda n: rank.get(n, len(rank)))

    def _write_order(self, names: list[str]) -> None:
        self._write(os.path.join(self.folder, ORDER_FILE), json.dumps(names, ensure_ascii=False))

    def set_order(self, files) -> None:
        with self._lock:
            self._require()
            if not isinstance(files, list) or not all(isinstance(f, str) for f in files):
                raise LibraryError("That order isn't valid.")
            present = self._ordered(self._files())
            order = [f for f in dict.fromkeys(files) if f in present]
            self._write_order(order + [n for n in present if n not in order])
            self.touch()

    def _write(self, path: str, token: str) -> None:
        fd, tmp = tempfile.mkstemp(prefix=".kevu-", suffix=".tmp", dir=os.path.dirname(path))
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(token)
                fh.flush()
                os.fsync(fh.fileno())
            os.replace(tmp, path)
        except BaseException:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise

    def _backup(self, path: str, suffix: str) -> None:
        directory = os.path.join(self.folder, BACKUP_DIR)
        target = os.path.join(directory, os.path.basename(path) + suffix)
        if os.path.exists(path) and not os.path.exists(target):
            os.makedirs(directory, exist_ok=True)
            shutil.copy2(path, target)

    def _token(self, logins: list[dict], password: str) -> str:
        try:
            return crypto.encrypt(serialize(logins), password, enforce_policy=False, verify=True, **self._kdf)
        except CorruptVault:
            raise LibraryError("Saving failed a safety check, so nothing was changed.")

    def _save(self, filename: str, logins: list[dict]) -> None:
        path = self._path(filename)
        prof = self._open[filename]
        token = self._token(logins, self.master)
        if prof["kind"] == "text":
            self._backup(path, ".before-kevu.bak")
        self._write(path, token)
        prof["logins"] = logins
        prof["kind"] = "kevu"

    def _stamp(self, name: str) -> tuple:
        try:
            st = os.stat(os.path.join(self.folder, name))
        except OSError:
            return (name, 0, 0)
        return (name, st.st_mtime_ns, st.st_size)

    def _open_with_master(self, name: str) -> bool:
        try:
            logins, kind = parse_plaintext(crypto.decrypt(_read(os.path.join(self.folder, name)), self.master))
        except UNREADABLE:
            self._unreadable.add(self._stamp(name))
            return False
        self._open[name] = {"logins": logins, "kind": kind}
        self._upgrade(name)
        return True

    def _upgrade(self, name: str) -> None:
        path = os.path.join(self.folder, name)
        if not crypto.is_legacy_file(path):
            return
        try:
            self._backup(path, ".before-upgrade.bak")
            self._save(name, self._open[name]["logins"])
        except (OSError, LibraryError):
            pass

    def _upgrade_trash(self) -> None:
        for name in _scan(self.trash):
            path = os.path.join(self.trash, name)
            if not crypto.is_legacy_file(path):
                continue
            try:
                logins, _ = parse_plaintext(crypto.decrypt(_read(path), self.master))
                self._write(path, self._token(logins, self.master))
            except (*UNREADABLE,):
                pass

    def status(self) -> str:
        if self.master is not None:
            return "open"
        return "locked" if self._files() else "setup"

    def touch(self) -> None:
        self.last_activity = time.monotonic()

    def lock_if_idle(self) -> bool:
        with self._lock:
            if (self.master is not None and self.lock_after_seconds
                    and time.monotonic() - self.last_activity > self.lock_after_seconds):
                self.lock()
                return True
        return False

    def lock(self) -> None:
        with self._lock:
            self._open.clear()
            self._unreadable.clear()
            self.master = None
            if self.on_lock:
                self.on_lock()

    def setup(self, master: str) -> None:
        with self._lock:
            if self.status() != "setup":
                raise LibraryError("This vault already has a master password.")
            crypto.validate_password(master)
            os.makedirs(self.folder, exist_ok=True)
            filename = _free(self.folder, FIRST_FOLDER)
            self._write(self._path(filename), self._token([], master))
            self.master = master
            self._open = {filename: {"logins": [], "kind": "kevu"}}
            self.touch()

    def unlock(self, master: str) -> None:
        def attempt(name):
            try:
                return name, parse_plaintext(crypto.decrypt(_read(os.path.join(self.folder, name)), master or ""))
            except UNREADABLE:
                return name, None

        names = self._files()
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(attempt, names))
        opened = {name: {"logins": r[0], "kind": r[1]} for name, r in results if r}
        if not opened:
            raise LibraryError("That's not the master password. Check it and try again.")
        with self._lock:
            self.master = master
            self._open = opened
            self._unreadable = {self._stamp(name) for name, r in results if not r}
            for name in opened:
                self._upgrade(name)
            self._upgrade_trash()
            self.touch()

    def _require(self, filename: str | None = None) -> dict | None:
        if self.master is None:
            raise VaultLocked("The vault locked itself. Unlock it to carry on.")
        if filename is None:
            return None
        prof = self._open.get(filename)
        if prof is None:
            raise LibraryError("That folder isn't open.")
        return prof

    def folders(self) -> list[dict]:
        with self._lock:
            names = self._ordered(self._files())
            if self.master is not None:
                for name in names:
                    if name not in self._open and self._stamp(name) not in self._unreadable:
                        self._open_with_master(name)
            out = []
            for name in names:
                try:
                    mtime = int(os.path.getmtime(os.path.join(self.folder, name)))
                except OSError:
                    continue
                prof = self._open.get(name)
                if prof is None:
                    out.append({"file": name, "name": name, "state": "other", "count": None, "updated": mtime})
                    continue
                live = [l for l in prof["logins"] if not l["deleted"]]
                out.append({"file": name, "name": name, "state": "open", "count": len(live),
                            "updated": max([l["updated"] for l in live] or [mtime])})
            for name in list(self._open):
                if not os.path.exists(os.path.join(self.folder, name)):
                    self._open.pop(name, None)
            return out

    def deleted_folders(self) -> list[dict]:
        out = []
        for name in _scan(self.trash):
            try:
                out.append({"file": name, "name": name, "deleted": int(os.path.getmtime(os.path.join(self.trash, name)))})
            except OSError:
                pass
        return out

    def items(self) -> list[dict]:
        with self._lock:
            if self.master is None:
                return []
            out = []
            for name, prof in self._open.items():
                for l in prof["logins"]:
                    item = dict(l)
                    item["file"] = name
                    out.append(item)
            return out

    def save_item(self, filename: str, item: dict) -> dict:
        with self._lock:
            prof = self._require(filename)
            clean = _clean_login(item)
            clean["updated"] = int(time.time())
            source = None
            for name, other in self._open.items():
                if name != filename and any(l["id"] == clean["id"] for l in other["logins"]):
                    source = name
            logins = [dict(l) for l in prof["logins"]]
            for i, existing in enumerate(logins):
                if existing["id"] == clean["id"]:
                    logins[i] = clean
                    break
            else:
                logins.append(clean)
            self._save(filename, logins)
            if source:
                self._save(source, [l for l in self._open[source]["logins"] if l["id"] != clean["id"]])
            self.touch()
            return dict(clean, file=filename)

    def _update_item(self, filename: str, item_id: str, change) -> None:
        with self._lock:
            prof = self._require(filename)
            logins = [dict(l) for l in prof["logins"]]
            for l in logins:
                if l["id"] == item_id:
                    change(l)
                    break
            else:
                raise LibraryError("That item is already gone.")
            self._save(filename, logins)
            self.touch()

    def set_favorite(self, filename: str, item_id: str, favorite: bool) -> None:
        self._update_item(filename, item_id, lambda l: l.update(favorite=bool(favorite)))

    def trash_item(self, filename: str, item_id: str) -> None:
        self._update_item(filename, item_id, lambda l: l.update(deleted=int(time.time())))

    def restore_item(self, filename: str, item_id: str) -> None:
        self._update_item(filename, item_id, lambda l: l.update(deleted=0))

    def set_item_order(self, view, entries) -> None:
        with self._lock:
            self._require()
            if view not in ("folder",) + ORDER_VIEWS or not isinstance(entries, list):
                raise LibraryError("That order isn't valid.")
            pairs = [(e.get("file"), e.get("id")) for e in entries if isinstance(e, dict)]
            if view == "folder":
                files = {f for f, _ in pairs}
                if len(files) != 1:
                    raise LibraryError("That order isn't valid.")
                filename = files.pop()
                prof = self._require(filename)
                rank = {i: n for n, (_, i) in enumerate(pairs)}
                logins = sorted((dict(l) for l in prof["logins"]), key=lambda l: rank.get(l["id"], len(rank)))
                if [l["id"] for l in logins] != [l["id"] for l in prof["logins"]]:
                    self._save(filename, logins)
            else:
                ranks: dict[str, dict] = {}
                for n, (f, i) in enumerate(pairs):
                    ranks.setdefault(f, {})[i] = n
                for filename, wanted in ranks.items():
                    prof = self._open.get(filename)
                    if prof is None:
                        continue
                    logins = [dict(l) for l in prof["logins"]]
                    changed = False
                    for l in logins:
                        if l["id"] in wanted and l["order"].get(view) != wanted[l["id"]]:
                            l["order"] = dict(l["order"], **{view: wanted[l["id"]]})
                            changed = True
                    if changed:
                        self._save(filename, logins)
            self.touch()

    def purge_item(self, filename: str, item_id: str) -> None:
        with self._lock:
            prof = self._require(filename)
            logins = [dict(l) for l in prof["logins"] if l["id"] != item_id]
            if len(logins) == len(prof["logins"]):
                raise LibraryError("That item is already gone.")
            self._save(filename, logins)
            self.touch()

    def empty_trash(self) -> None:
        with self._lock:
            self._require()
            for name, prof in list(self._open.items()):
                if any(l["deleted"] for l in prof["logins"]):
                    self._save(name, [dict(l) for l in prof["logins"] if not l["deleted"]])
            for name in _scan(self.trash):
                os.unlink(self._path(name, trash=True))
            self.touch()

    def _check_name(self, name: str) -> str:
        name = (name or "").strip()
        if not NAME_RE.match(name):
            raise LibraryError("Use letters, numbers, spaces or - _ . ' ( ) & for the name, up to 64 characters.")
        if os.path.exists(os.path.join(self.folder, name)):
            raise LibraryError("There's already a folder with that name.")
        return name

    def create_folder(self, name: str) -> str:
        with self._lock:
            self._require()
            filename = self._check_name(name)
            os.makedirs(self.folder, exist_ok=True)
            self._write(self._path(filename), self._token([], self.master))
            self._open[filename] = {"logins": [], "kind": "kevu"}
            self.touch()
            return filename

    def rename_folder(self, filename: str, name: str) -> str:
        with self._lock:
            self._require()
            old = self._path(filename)
            if not os.path.exists(old):
                raise LibraryError("That folder isn't there any more.")
            new_name = self._check_name(name)
            os.rename(old, self._path(new_name))
            if filename in self._open:
                self._open[new_name] = self._open.pop(filename)
            order = self._order()
            if filename in order:
                order[order.index(filename)] = new_name
                self._write_order(order)
            self.touch()
            return new_name

    def delete_folder(self, filename: str) -> None:
        with self._lock:
            self._require()
            path = self._path(filename)
            if not os.path.exists(path):
                raise LibraryError("That folder isn't there any more.")
            os.makedirs(self.trash, exist_ok=True)
            target = os.path.join(self.trash, _free(self.trash, filename))
            os.rename(path, target)
            os.utime(target)
            self._open.pop(filename, None)
            if self.on_delete:
                self.on_delete(filename)
            self.touch()

    def restore_folder(self, name: str) -> str:
        with self._lock:
            self._require()
            path = self._path(name, trash=True)
            if not os.path.exists(path):
                raise LibraryError("That folder isn't in the trash any more.")
            target = _free(self.folder, name)
            os.rename(path, os.path.join(self.folder, target))
            self._open_with_master(target)
            self.touch()
            return target

    def purge_folder(self, name: str) -> None:
        with self._lock:
            self._require()
            path = self._path(name, trash=True)
            if os.path.exists(path):
                os.unlink(path)
            self.touch()

    def convert_folder(self, filename: str, password: str) -> None:
        with self._lock:
            self._require()
            path = self._path(filename)
            try:
                token = _read(path)
            except (OSError, UnicodeDecodeError):
                raise LibraryError("That folder file can't be read.")
            try:
                logins, kind = parse_plaintext(crypto.decrypt(token, password or ""))
            except WrongPassword:
                raise LibraryError("That password didn't open this folder.")
            except CorruptVault:
                raise LibraryError("This folder file is damaged and can't be opened.")
            self._backup(path, ".own-password.bak")
            self._open[filename] = {"logins": logins, "kind": "kevu"}
            self._save(filename, logins)
            self.touch()

    def change_master(self, current: str, new: str) -> None:
        with self._lock:
            self._require()
            if not secrets.compare_digest((current or "").encode(), self.master.encode()):
                raise LibraryError("The current master password isn't right.")
            crypto.validate_password(new)
            tokens = {}
            for name, prof in self._open.items():
                tokens[self._path(name)] = self._token(prof["logins"], new)
            for name in _scan(self.trash):
                path = self._path(name, trash=True)
                try:
                    logins, _ = parse_plaintext(crypto.decrypt(_read(path), current))
                    tokens[path] = self._token(logins, new)
                except UNREADABLE:
                    pass
            for path, token in tokens.items():
                self._write(path, token)
            for prof in self._open.values():
                prof["kind"] = "kevu"
            self.master = new
            self._unreadable.clear()
            self.touch()

    def import_file(self, source: str) -> str:
        source = os.path.abspath(source)
        if not os.path.isfile(source) or not crypto.is_vault_file(source):
            raise LibraryError("That isn't a kevu file, so it can't be added.")
        if os.path.dirname(os.path.realpath(source)) == os.path.realpath(self.folder):
            raise LibraryError("That file is already in your vault.")
        stem = os.path.basename(source)
        stem = stem.lstrip(".") or "Imported"
        with self._lock:
            os.makedirs(self.folder, exist_ok=True)
            target = _free(self.folder, stem)
            shutil.copy2(source, os.path.join(self.folder, target))
            if self.master is not None:
                self._open_with_master(target)
        return target
