"""Optional encrypted sync (docs/SYNC.md). Makes no request until the user connects a cloud vault.

A failed, empty or unreadable download never changes a local file. A folder counts as deleted
only when it was deleted in kevu: one that vanished in another way comes back from the cloud."""
from __future__ import annotations

import hashlib
import json
import os
import re
import tempfile
import threading
import time
from dataclasses import dataclass

from . import crypto, envelope
from .cloud import Cloud, CloudError, clean_url
from .crypto import CorruptVault, WrongPassword
from .envelope import EnvelopeError
from .merge import Folder, merge_folder, same_logins
from .store import Library, LibraryError, parse_plaintext

MASTER_MIN = 12
MAX_PASSES = 3
UNREADABLE = (WrongPassword, CorruptVault, LibraryError)
UNWRITABLE = (UnicodeError, LibraryError, EnvelopeError)  # one such folder must not stop the others
UNSAFE_NAME = re.compile(r"[\x00-\x1f\x7f/\\]")


class Stopped(Exception):
    """The vault was locked or its folder changed while syncing."""


class ReplaceFailed(LibraryError):
    pass


@dataclass
class Session:
    url: str
    vault_id: str
    token: str
    wrap_key: bytes


def _write_private(path: str, text: str) -> None:
    os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path))  # mkstemp files are private
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="") as fh:
            fh.write(text)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, path)
    except BaseException:
        os.unlink(tmp)
        raise


def _remove(path: str) -> None:
    try:
        os.unlink(path)
    except FileNotFoundError:
        pass


def _free(taken, stem: str) -> str:
    name, n = stem, 2
    while name in taken:
        name, n = f"{stem} ({n})", n + 1
    return name


def _safe_name(name: str) -> str:
    """Cloud names come from other devices and become file names here."""
    name = UNSAFE_NAME.sub(" ", name).strip().lstrip(". ")
    while len(name.encode("utf-8", "replace")) > 200:
        name = name[:-1]
    return name or "Folder"


class Sync:
    """One cloud connection per vault folder. Its keys are kept in the settings directory,
    encrypted with the master password, never in the vault folder."""

    def __init__(self, library: Library, config_dir: str, cloud=Cloud):
        self.library = library
        self.config_dir = config_dir
        self._cloud = cloud
        self._busy = threading.Lock()
        self._session: Session | None = None
        self._found: tuple[Session, dict, list[dict]] | None = None
        self._cloud_password: str | None = None
        self.hold = False
        self.last_sync: int | None = None
        library.on_lock = self.locked
        library.on_delete = self._deleted

    # ---- what is kept on this computer ------------------------------------

    def _file(self, kind: str) -> str:
        key = hashlib.sha256(os.path.realpath(self.library.folder).encode("utf-8", "surrogateescape")).hexdigest()[:16]
        return os.path.join(self.config_dir, "sync", f"{key}.{kind}")

    @property
    def enabled(self) -> bool:
        return os.path.exists(self._file("session"))

    def _save_session(self, session: Session, master: str) -> None:
        text = json.dumps({"url": session.url, "vaultId": session.vault_id, "token": session.token, "wrapKey": session.wrap_key.hex()})
        _write_private(self._file("session"), crypto.encrypt(text, master, enforce_policy=False, verify=True, **self.library._kdf))
        self._session = session

    def _load_session(self) -> Session | None:
        """None when this vault is not connected. WrongPassword when the master password changed elsewhere."""
        if self._session is None and self.enabled:
            with open(self._file("session"), encoding="utf-8") as fh:
                data = json.loads(crypto.decrypt(fh.read(), self.library.master or ""))
            self._session = Session(data["url"], data["vaultId"], data["token"], bytes.fromhex(data["wrapKey"]))
        return self._session

    def _state(self, vault_id: str) -> dict | None:
        try:
            with open(self._file("state"), encoding="utf-8") as fh:
                data = json.load(fh)
            return data["files"] if data["vaultId"] == vault_id else None
        except (OSError, ValueError, KeyError, TypeError):
            return None

    def _save_state(self, vault_id: str, files: dict) -> None:
        _write_private(self._file("state"), json.dumps({"vaultId": vault_id, "files": files}))

    def _forget(self) -> None:
        self._session = None
        _remove(self._file("session"))
        _remove(self._file("state"))
        _remove(self._file("gone"))

    def _gone(self) -> set[str]:
        try:
            with open(self._file("gone"), encoding="utf-8") as fh:
                return set(json.load(fh))
        except (OSError, ValueError, TypeError):
            return set()

    def _set_gone(self, names: set[str]) -> None:
        if names != self._gone():
            _write_private(self._file("gone"), json.dumps(sorted(names)))

    def _deleted(self, name: str) -> None:
        if self.enabled:
            self._set_gone(self._gone() | {name})

    def locked(self) -> None:
        """The vault locked or another folder was chosen."""
        self._session = self._found = self._cloud_password = None
        self.hold = False

    # ---- vault files --------------------------------------------------------

    def _files(self) -> dict[str, str]:
        with self.library._lock:
            out = {}
            os.listdir(self.library.folder)  # raises when the folder itself is gone, so that never looks empty
            for name in self.library._files():
                with open(os.path.join(self.library.folder, name), encoding="utf-8", errors="surrogateescape") as fh:
                    out[name] = fh.read()
            return out

    def _commit(self, master: str, folder: str, expect: dict[str, str | None], remove: str | None, trash: bool,
                put: tuple[str, str, list[dict]] | None) -> bool:
        """Applies a change only if the files are still as they were when it was worked out."""
        lib = self.library
        with lib._lock:
            self._check(master, folder)
            if self.hold:
                return False
            for name, token in expect.items():
                path = os.path.join(lib.folder, name)
                try:
                    with open(path, encoding="utf-8", errors="surrogateescape") as fh:
                        current = fh.read()
                except FileNotFoundError:
                    current = None
                if current != token or (token is None and os.path.lexists(path)):
                    return False
            if put:
                name, token, logins = put
                lib._write(lib._path(name), token)
                lib._open[name] = {"logins": logins, "kind": "kevu"}
            if remove is not None and trash:
                os.makedirs(lib.trash, exist_ok=True)
                target = os.path.join(lib.trash, _free(set(os.listdir(lib.trash)), remove))
                os.rename(lib._path(remove), target)
                os.utime(target)
            elif remove is not None:
                os.unlink(lib._path(remove))
            if remove is not None:
                lib._open.pop(remove, None)
                order = lib._order()
                if put and remove in order:
                    lib._write_order([put[0] if n == remove else n for n in order])
            return True

    def _backup(self) -> None:
        for name in self.library._files():
            self.library._backup(os.path.join(self.library.folder, name), ".before-sync.bak")

    def _check(self, master: str, folder: str) -> None:
        if self.library.master != master or self.library.folder != folder:
            raise Stopped()

    # ---- connecting -----------------------------------------------------------

    def _ready_master(self) -> str:
        self.library._require()
        if len(self.library.master) < MASTER_MIN:
            raise LibraryError(f"Sync needs a master password of {MASTER_MIN} characters or more.")
        return self.library.master

    def _join(self, url: str, phrase: str, create: bool = False) -> Session:
        address = clean_url(url)
        if not address:
            raise LibraryError("That isn't a sync address. It starts with https://")
        try:
            keys = envelope.derive_keys(phrase)
        except envelope.BadPhrase as e:
            raise LibraryError(str(e))
        cloud = self._cloud(address)
        try:
            if create:
                try:
                    cloud.create_vault(keys.vault_id, keys.access_secret)
                except CloudError as e:
                    # An earlier try may have created it and lost the answer. Then joining works.
                    if e.status != 500:
                        raise
            token = cloud.join_vault(keys.vault_id, keys.access_secret)
        except CloudError as e:
            raise LibraryError(self._explain(e))
        return Session(address, keys.vault_id, token, keys.wrap_key)

    @staticmethod
    def _explain(error: CloudError) -> str:
        if error.status == 401:
            return "No vault has this phrase."
        if error.status == 429:
            return "Too many tries. Try again later."
        return "Can't reach the cloud. Check the address and try again."

    def connect(self, url: str, phrase: str, create: bool = False) -> None:
        """Turns sync on for the open vault, with a new cloud vault or an existing one."""
        with self._busy:
            master = self._ready_master()
            session = self._join(url, phrase, create)
            with self.library._lock:
                if self.library.master != master:
                    raise LibraryError("The vault locked itself. Unlock it to carry on.")
                _remove(self._file("state"))
                _remove(self._file("gone"))
                self._save_session(session, master)

    def disconnect(self) -> None:
        with self._busy:
            self._cloud_password = None
            self._forget()

    # ---- first run: restore -------------------------------------------------

    def find(self, url: str, phrase: str) -> int:
        """Downloads a cloud vault without storing anything. Returns its number of folders."""
        with self._busy:
            if self.library.status() != "setup":
                raise LibraryError("This vault already has a master password.")
            self._found = None
            session = self._join(url, phrase)
            cloud = self._cloud(session.url)
            state, items, damaged = {}, [], 0
            try:
                for f in cloud.list_files(session.token):
                    text = cloud.download(session.token, f["id"], f["revision"])
                    try:
                        item = envelope.open_envelope(session.wrap_key, session.vault_id, f["id"], f["revision"], text)
                    except EnvelopeError:
                        damaged += 1
                        continue
                    state[f["id"]] = {"revision": f["revision"], "ciphertext": text}
                    if not item["deleted"]:
                        items.append(dict(item, id=f["id"]))
            except CloudError as e:
                raise LibraryError(self._explain(e))
            if damaged and not items:
                raise LibraryError("Nothing in this vault could be read.")
            self._found = (session, state, items)
            return len(items)

    def restore(self, password: str) -> None:
        """Writes nothing unless the password opens a folder. An empty cloud vault gets this password."""
        with self._busy:
            if not self._found:
                raise LibraryError("Enter the sync phrase again.")
            session, state, items = self._found
            lib = self.library
            if not items:
                if len(password) < MASTER_MIN:
                    raise LibraryError(f"Use {MASTER_MIN} characters or more.")
                lib.setup(password)
            else:
                if not any(self._opens(i["token"], password) for i in items):
                    raise LibraryError("Wrong password.")
                with lib._lock:
                    if lib.status() != "setup":
                        raise LibraryError("This vault already has a master password.")
                    os.makedirs(lib.folder, exist_ok=True)
                    for item in items:
                        name = _free(set(os.listdir(lib.folder)), _safe_name(item["name"]))
                        lib._write(lib._path(name), item["token"])
                        state[item["id"]]["localName"] = name
                lib.unlock(password)
            self._save_state(session.vault_id, state)
            self._save_session(session, password)
            self._found = None

    @staticmethod
    def _opens(token: str, password: str) -> bool:
        try:
            crypto.decrypt(token, password)
            return True
        except (WrongPassword, CorruptVault):
            return False

    # ---- syncing ----------------------------------------------------------------

    def run(self, cloud_password: str | None = None) -> dict:
        """One sync. The answer's status is ok, off, offline, failed, unauthorized, needs-password or needs-phrase."""
        with self._busy:
            return self._run(cloud_password)

    def _run(self, cloud_password: str | None = None) -> dict:
        master, folder = self.library.master, self.library.folder
        if master is None or not self.enabled:
            return {"status": "off"}
        try:
            session = self._load_session()
        except (WrongPassword, CorruptVault, ValueError, KeyError):
            return {"status": "needs-phrase"}
        conflicts = 0
        password = cloud_password or self._cloud_password
        try:
            for _ in range(MAX_PASSES):
                result = _Pass(self, session, master, folder, password).go()
                conflicts += result["conflicts"]
                if not result.pop("retry") or result["status"] != "ok":
                    break
        except Stopped:
            return {"status": "off"}
        except OSError:
            return {"status": "failed"}
        except CloudError as e:
            if e.status != 401:
                return {"status": "offline"}
            self._forget()
            return {"status": "unauthorized"}
        if self.library.master != master:
            return {"status": "off"}
        if result["status"] == "ok":
            self._cloud_password = password
            self.last_sync = int(time.time())
        elif result["status"] == "needs-password":
            self._cloud_password = None
        return dict(result, conflicts=conflicts)

    # ---- devices, new phrase, delete ------------------------------------------

    def _connected(self) -> Session:
        self.library._require()
        try:
            session = self._load_session()
        except (WrongPassword, CorruptVault, ValueError, KeyError):
            session = None
        if session is None:
            raise LibraryError("Sync is off.")
        return session

    def devices(self) -> list[dict]:
        session = self._connected()
        try:
            return self._cloud(session.url).list_devices(session.token)
        except CloudError as e:
            raise LibraryError(self._explain(e))

    def revoke(self, device_id: str) -> None:
        session = self._connected()
        try:
            self._cloud(session.url).revoke_device(session.token, device_id)
        except CloudError as e:
            raise LibraryError(self._explain(e))

    def _guard(self, phrase: str, password: str) -> tuple[Session, envelope.Keys]:
        """Replacing the phrase or deleting the cloud vault needs both secrets."""
        session = self._connected()
        if not password or password != self.library.master:
            raise LibraryError("Wrong master password.")
        return session, self._keys_for(session, phrase)

    @staticmethod
    def _keys_for(session: Session, phrase: str) -> envelope.Keys:
        try:
            keys = envelope.derive_keys(phrase)
        except envelope.BadPhrase as e:
            raise LibraryError(str(e))
        if keys.vault_id != session.vault_id:
            raise LibraryError("That isn't this vault's sync phrase.")
        return keys

    def _seal_tracked(self, session: Session, targets: list[tuple[str, str, int]]) -> tuple[list[dict], dict]:
        files = self._files()
        uploads, state = [], {}
        for name, file_id, base in targets:
            if name not in files:
                raise LibraryError("A folder changed. Sync again first.")
            text = envelope.seal(session.wrap_key, session.vault_id, file_id, base + 1, name, files[name], False)
            uploads.append({"fileId": file_id, "baseRevision": base, "ciphertext": text, "deleted": False})
            state[file_id] = {"revision": base + 1, "ciphertext": text, "localName": name}
        return uploads, state

    def change_master(self, current: str, new: str, phrase: str = "") -> str | None:
        """Changes the password here, then in the cloud when the phrase is given. Returns a note if the cloud was not updated."""
        with self._busy:
            session = None
            if self.enabled:
                if len(new or "") < MASTER_MIN:
                    raise LibraryError(f"Sync needs a master password of {MASTER_MIN} characters or more.")
                try:
                    session = self._load_session()
                except (WrongPassword, CorruptVault, ValueError, KeyError):
                    pass
                if session and phrase.strip():
                    self._keys_for(session, phrase)
            self.library.change_master(current, new)
            if not session:
                return None
            self._save_session(session, new)
            if not phrase.strip():
                return "Changed here only. The cloud still uses the old password."
            keys = self._keys_for(session, phrase)
            state = self._state(session.vault_id) or {}
            cloud = self._cloud(session.url)
            try:
                uploads, sealed = self._seal_tracked(session, [(f["localName"], i, f["revision"]) for i, f in state.items() if f.get("localName")])
                for n in range(0, len(uploads), 100):
                    cloud.upload(session.token, uploads[n:n + 100])
                self._save_state(session.vault_id, {**state, **sealed})
                cloud.purge_history(session.token, session.vault_id, keys.access_secret)
            except (CloudError, LibraryError, EnvelopeError):
                return "Changed here only. Enter the old password under Cloud sync."
            return None

    def replace_phrase(self, phrase: str, password: str) -> tuple[str, bool]:
        """Moves everything to a new cloud vault, checks it, and only then deletes the old one.
        Any failure before the switch leaves this device on the old, complete vault."""
        with self._busy:
            old, old_keys = self._guard(phrase, password)
            cloud = self._cloud(old.url)
            try:
                result = self._run()
                if result["status"] != "ok" or result["skipped"]:
                    raise ReplaceFailed("Not everything is synced. Nothing changed.")
                state = self._state(old.vault_id) or {}
                new_phrase = envelope.new_phrase()
                new = self._join(old.url, new_phrase, create=True)
                uploads, sealed = self._seal_tracked(new, [(f["localName"], envelope.new_file_id(), 0) for f in state.values() if f.get("localName")])
                for upload in uploads:  # one by one: a whole vault can be larger than one request
                    cloud.upload(new.token, [upload])
                stored = {f["id"]: f["revision"] for f in cloud.list_files(new.token)}
                if stored != {i: f["revision"] for i, f in sealed.items()}:
                    raise ReplaceFailed("The new cloud copy is incomplete. Nothing changed.")
                for file_id, f in sealed.items():
                    if cloud.download(new.token, file_id, f["revision"]) != f["ciphertext"]:
                        raise ReplaceFailed("The new cloud copy is incomplete. Nothing changed.")
                # Another device may have uploaded since the sync above.
                if {f["id"]: f["revision"] for f in cloud.list_files(old.token)} != {i: f["revision"] for i, f in state.items()}:
                    raise ReplaceFailed("Another device changed something. Try again.")
                with self.library._lock:
                    if self.library.master != password:
                        raise ReplaceFailed("The vault locked itself. Nothing changed.")
                    self._save_session(new, password)
                    self._save_state(new.vault_id, sealed)
            except CloudError as e:
                raise ReplaceFailed(self._explain(e) + " Nothing changed.")
            # From here the new phrase must reach the user, so a failed delete is reported, not raised.
            try:
                cloud.delete_vault(old.token, old.vault_id, old_keys.access_secret)
                return new_phrase, True
            except CloudError:
                return new_phrase, False

    def delete_cloud(self, phrase: str, password: str) -> None:
        with self._busy:
            session, keys = self._guard(phrase, password)
            try:
                self._cloud(session.url).delete_vault(session.token, session.vault_id, keys.access_secret)
            except CloudError as e:
                raise LibraryError(self._explain(e) + " Nothing was deleted.")
            self._forget()


class _Pass:
    """One look at every folder, the same steps as online/src/lib/sync/engine.ts."""

    def __init__(self, sync: Sync, session: Session, master: str, folder: str, cloud_password: str | None):
        self.sync, self.session, self.master, self.folder = sync, session, master, folder
        self.cloud_password = cloud_password
        self.cloud = sync._cloud(session.url)
        self.kdf = sync.library._kdf
        self.cache: dict[str, tuple[list[dict], bool, bool]] = {}
        self.held: set[str] = set()
        self.result = {"status": "ok", "synced": 0, "conflicts": 0, "skipped": 0, "ownPassword": 0, "retry": False}

    def open(self, token: str) -> tuple[list[dict], bool, bool]:
        """Items, whether the file is in the current format, whether it needed the cloud password."""
        if token not in self.cache:
            foreign = False
            try:
                text = crypto.decrypt(token, self.master)
            except WrongPassword:
                if not self.cloud_password:
                    raise
                text, foreign = crypto.decrypt(token, self.cloud_password), True
            logins, kind = parse_plaintext(text)
            self.cache[token] = (logins, kind == "kevu" and token.encode()[:8] == crypto.FILE_PREFIX, foreign)
        return self.cache[token]

    def close(self, logins: list[dict], password: str) -> str:
        token = self.sync.library._token(logins, password)
        self.cache[token] = (logins, True, password != self.master)
        return token

    def commit(self, *args) -> bool:
        return self.sync._commit(self.master, self.folder, *args)

    def remember(self, file_id: str, revision: int, text: str, name: str | None) -> None:
        old_name = self.state.get(file_id, {}).get("localName")
        self.state[file_id] = {"revision": revision, "ciphertext": text, **({"localName": name} if name else {})}
        with self.sync.library._lock:
            self.sync._check(self.master, self.folder)
            self.sync._save_state(self.session.vault_id, self.state)
            if old_name and old_name != name:
                self.sync._set_gone(self.sync._gone() - {old_name})

    def tracked(self) -> set[str]:
        return {f["localName"] for f in self.state.values() if f.get("localName")}

    def skip(self, name: str | None = None, retry: bool = False) -> None:
        if name:
            self.held.add(name)
        self.result["skipped"] += 1
        self.result["retry"] |= retry

    def go(self) -> dict:
        s = self.session
        listed = self.cloud.list_files(s.token)
        self.sync._check(self.master, self.folder)
        stored = self.sync._state(s.vault_id)
        self.state = stored or {}
        files = self.sync._files()
        if stored is None:
            self.sync._backup()
        with self.sync.library._lock:
            self.sync._set_gone(self.sync._gone() - set(files))
        # Known files first, so renames free their old names before new files need one.
        for f in sorted(listed, key=lambda f: f["id"] not in self.state):
            self.sync._check(self.master, self.folder)
            try:
                known = self.one(f["id"], f["revision"])
            except UNWRITABLE:
                self.skip(self.state.get(f["id"], {}).get("localName"))
                continue
            if not known:
                self.result["status"] = "needs-password"
                return self.result
        for name, token in self.sync._files().items():
            if name not in self.tracked() and name not in self.held:
                self.sync._check(self.master, self.folder)
                try:
                    self.upload_new(name, token)
                except UNWRITABLE:
                    self.skip()
        self.sync._check(self.master, self.folder)
        self.sync._save_state(s.vault_id, self.state)
        return self.result

    def one(self, file_id: str, revision: int) -> bool:
        """Syncs one cloud file. False when the cloud uses another master password."""
        s, seen = self.session, self.state.get(file_id)
        if seen and revision < seen["revision"]:
            self.skip()
            return True
        base_item = None
        if seen:
            try:
                base_item = envelope.open_envelope(s.wrap_key, s.vault_id, file_id, seen["revision"], seen["ciphertext"])
            except EnvelopeError:
                pass
        if base_item and revision == seen["revision"]:
            item, text = base_item, seen["ciphertext"]
        else:
            try:
                text = self.cloud.download(s.token, file_id, revision)
                item = envelope.open_envelope(s.wrap_key, s.vault_id, file_id, revision, text)
            except EnvelopeError:
                self.skip()
                return True
            except CloudError as e:
                if e.status == 401:
                    raise
                self.skip()
                return True

        files = self.sync._files()
        tracked_name = None if (base_item and base_item["deleted"]) or not seen else seen.get("localName")
        if item["deleted"] and not tracked_name:
            self.remember(file_id, revision, text, None)
            return True

        name = tracked_name if tracked_name in files else None
        if tracked_name and not name and os.path.lexists(os.path.join(self.folder, tracked_name)):
            self.skip(tracked_name)  # still there, but damaged or not a kevu file any more
            return True
        if name and item is base_item and name == base_item["name"] and files[name] == base_item["token"]:
            self.result["synced"] += 1
            return True

        try:
            remote_logins, _, remote_foreign = self.open(item["token"])
        except WrongPassword:
            return False
        except (CorruptVault, LibraryError):
            self.skip(tracked_name or item["name"])
            return True
        remote = Folder(item["name"], remote_logins, item["deleted"])

        base = None
        if tracked_name and base_item:
            try:
                base = Folder(base_item["name"], self.open(base_item["token"])[0])
            except UNREADABLE:
                pass

        if name is None:
            name = self.find_local(files, tracked_name, item, base, base_item)

        local_kevu = local_foreign = False
        if name:
            try:
                local_logins, local_kevu, local_foreign = self.open(files[name])
            except UNREADABLE:
                self.skip(name)
                return True
            local = Folder(name, local_logins)
        elif base and tracked_name in self.sync._gone():
            local = Folder(base.name, base.logins, True)
        elif remote.deleted:
            # Gone here and deleted in the cloud: nothing left to bring back.
            self.remember(file_id, revision, text, None)
            return True
        else:
            local, base = Folder(remote.name, []), None

        merged = merge_folder(local, remote, base)
        if not merged.deleted and merged.name != name:
            merged.name = _free((set(files) | set(os.listdir(self.folder))) - {name}, _safe_name(merged.name))

        # The cloud copy keeps the password it already uses; the local copy uses this device's master.
        as_remote = same_logins(merged.logins, remote.logins)
        as_local = bool(name) and local_kevu and not local_foreign and same_logins(merged.logins, local.logins)
        cloud_token = item["token"]
        if not as_remote:
            cloud_token = (files[name] if as_local and not remote_foreign
                           else self.close(merged.logins, self.cloud_password if remote_foreign else self.master))

        if not as_remote or merged.name != remote.name or merged.deleted != remote.deleted:
            text = envelope.seal(s.wrap_key, s.vault_id, file_id, revision + 1, merged.name, cloud_token, merged.deleted)
            try:
                self.cloud.upload(s.token, [{"fileId": file_id, "baseRevision": revision, "ciphertext": text, "deleted": merged.deleted}])
            except CloudError as e:
                if e.status == 401:
                    raise
                self.skip(name or merged.name, retry=e.status == 409)
                return True
            revision += 1

        expect, remove, put = ({name: files[name]} if name else {}), None, None
        if merged.deleted:
            remove = name
        else:
            token = (files[name] if as_local else self.close(merged.logins, self.master)) if remote_foreign else cloud_token
            if name != merged.name:
                expect[merged.name] = None
                remove = name
            if name != merged.name or files[name] != token:
                put = (merged.name, token, merged.logins)
        if (remove or put) and not self.commit(expect, remove, merged.deleted, put):
            # Edited here while syncing. The cloud has the merge; merge again with the newer local copy.
            self.skip(name or merged.name, retry=True)
            return True
        self.remember(file_id, revision, text, None if merged.deleted else merged.name)
        self.result["synced"] += 1
        self.result["conflicts"] += merged.conflicts
        return True

    def find_local(self, files: dict, tracked_name: str | None, item: dict, base: Folder | None, base_item: dict | None) -> str | None:
        """The local folder for a cloud file that has none under its last known name: same name, or renamed here."""
        tracked = self.tracked()
        if not tracked_name:
            wanted = _safe_name(item["name"])
            return wanted if wanted in files and wanted not in tracked else None
        if base is None:
            return None
        loose = [n for n in files if n not in tracked]
        for n in loose:
            if files[n] == base_item["token"]:
                return n
        ids = {l["id"] for l in base.logins}
        for n in loose if ids else []:
            try:
                if ids <= {l["id"] for l in self.open(files[n])[0]}:
                    return n
            except UNREADABLE:
                pass
        return None

    def upload_new(self, name: str, token: str) -> None:
        """Sends a folder that is not in the cloud yet."""
        s = self.session
        try:
            logins, kevu, foreign = self.open(token)
            if foreign:
                raise WrongPassword()
        except UNREADABLE:
            self.result["ownPassword"] += 1
            return
        if not kevu:
            # Imported text gets stable item ids before it is shared.
            fresh = self.close(logins, self.master)
            self.sync.library._backup(os.path.join(self.folder, name), ".before-kevu.bak")
            if not self.commit({name: token}, None, False, (name, fresh, logins)):
                self.skip(retry=True)
                return
            token = fresh
        other = self.cloud_password and self.cloud_password != self.master
        file_id = envelope.new_file_id()
        text = envelope.seal(s.wrap_key, s.vault_id, file_id, 1, name,
                             self.close(logins, self.cloud_password) if other else token, False)
        try:
            self.cloud.upload(s.token, [{"fileId": file_id, "baseRevision": 0, "ciphertext": text, "deleted": False}])
        except CloudError as e:
            if e.status == 401:
                raise
            self.skip()
            return
        self.remember(file_id, 1, text, name)
        self.result["synced"] += 1
