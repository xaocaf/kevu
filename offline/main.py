import os
import sys
import json
import webbrowser
from functools import wraps

import webview
from flask import Flask, jsonify, render_template, request

from core import envelope, store
from core.cloud import clean_url
from core.store import Library, LibraryError, WeakPassword
from core.sync import MASTER_MIN, Sync

BASE_DIR = getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(__file__)))
GUI_DIR = os.path.join(BASE_DIR, "gui")
STATIC_DIR = os.path.join(GUI_DIR, "static")

CONFIG_DIR = os.path.join(os.environ.get("XDG_CONFIG_HOME", os.path.expanduser("~/.config")), "kevu")
SETTINGS_PATH = os.path.join(CONFIG_DIR, "settings.json")

THEMES = ("ink", "fog")
LOCK_CHOICES = (1, 5, 15)
SECTIONS = ("vault", "favorites", "categories", "trash")
DEFAULT_SETTINGS = {"theme": "ink", "lock_minutes": 5, "folder": None, "nav_order": [], "cat_order": [],
                    "sync_url": ""}


def clean_order(value, allowed) -> list:
    if not isinstance(value, list):
        return []
    return [v for v in dict.fromkeys(value) if isinstance(v, str) and v in allowed]

TOKEN = None
DEV_URL = "https://xaocaf.github.io"


def default_folder() -> str:
    if os.environ.get("KEVU_LIBRARY"):
        return os.environ["KEVU_LIBRARY"]
    if getattr(sys, "frozen", False):
        base = os.environ.get("APPDATA") or os.path.expanduser("~")
        return os.path.join(base, "kevu", "saved_files")
    return os.path.join(BASE_DIR, "saved_files")


def load_settings() -> dict:
    settings = dict(DEFAULT_SETTINGS)
    try:
        with open(SETTINGS_PATH, "r", encoding="utf-8") as fh:
            stored = json.load(fh)
        if isinstance(stored, dict):
            settings.update({k: stored[k] for k in DEFAULT_SETTINGS if k in stored})
    except (OSError, ValueError):
        pass
    if settings["theme"] not in THEMES:
        settings["theme"] = DEFAULT_SETTINGS["theme"]
    if settings["lock_minutes"] not in LOCK_CHOICES:
        settings["lock_minutes"] = DEFAULT_SETTINGS["lock_minutes"]
    if not settings["folder"] or not os.path.isdir(settings["folder"]):
        settings["folder"] = default_folder()
    settings["nav_order"] = clean_order(settings["nav_order"], SECTIONS)
    settings["cat_order"] = clean_order(settings["cat_order"], store.CATEGORIES)
    settings["sync_url"] = clean_url(settings["sync_url"]) or ""
    return settings


def save_settings(settings: dict) -> None:
    os.makedirs(CONFIG_DIR, exist_ok=True)
    tmp = SETTINGS_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(settings, fh, indent=2)
    os.replace(tmp, SETTINGS_PATH)


settings = load_settings()
os.makedirs(settings["folder"], exist_ok=True)
library = Library(settings["folder"], lock_after_seconds=settings["lock_minutes"] * 60)
sync = Sync(library, CONFIG_DIR)

server = Flask(__name__, static_folder=STATIC_DIR, template_folder=GUI_DIR)
server.config["SEND_FILE_MAX_AGE_DEFAULT"] = 1


def current_token():
    return TOKEN if TOKEN is not None else webview.token


def api(function):
    @wraps(function)
    def wrapper(**kwargs):
        try:
            data = json.loads(request.data or b"{}")
        except (ValueError, TypeError):
            data = {}
        if not isinstance(data, dict) or data.get("token") != current_token():
            return jsonify({"ok": False, "error": "This window isn't allowed to do that."}), 403
        locked_now = library.lock_if_idle()
        try:
            result = function(data, **kwargs) or {}
            result.setdefault("ok", True)
            if locked_now:
                result["autoLocked"] = True
            if data.get("background") is not True:  # automatic sync must not keep the vault open
                library.touch()
            return jsonify(result)
        except WeakPassword as e:
            return jsonify({"ok": False, "error": str(e).capitalize() + "."})
        except store.VaultLocked as e:
            return jsonify({"ok": False, "error": str(e), "locked": True, **state()})
        except LibraryError as e:
            return jsonify({"ok": False, "error": str(e)})
        except Exception:
            return jsonify({"ok": False, "error": "Something went wrong, and nothing was changed."})
    return wrapper


def state() -> dict:
    return {
        "status": library.status(),
        "folders": library.folders(),
        "deletedFolders": library.deleted_folders() if library.master else [],
        "items": library.items(),
        "settings": {"theme": settings["theme"], "lockMinutes": settings["lock_minutes"],
                     "folder": settings["folder"], "navOrder": settings["nav_order"],
                     "catOrder": settings["cat_order"]},
        "sync": {"on": sync.enabled, "url": settings["sync_url"], "lastSync": sync.last_sync,
                 "masterOk": len(library.master or "") >= MASTER_MIN},
    }


def _dialog(kind, **options):
    if not webview.windows:
        raise LibraryError("File pickers only work inside the kevu window.")
    dialog_types = getattr(webview, "FileDialog", None)
    if dialog_types is not None:
        kind = getattr(dialog_types, kind)
    else:
        kind = getattr(webview, kind + "_DIALOG")
    result = webview.windows[0].create_file_dialog(kind, **options)
    if not result:
        return None
    path = result[0] if isinstance(result, (list, tuple)) else result
    return path.decode("utf-8") if isinstance(path, bytes) else path


@server.after_request
def add_header(response):
    response.headers["Cache-Control"] = "no-store"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; "
        "script-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'"
    )
    return response


@server.route("/")
def landing():
    return render_template("index.html", token=current_token(), theme=settings["theme"])


@server.route("/api/state", methods=["POST"])
@api
def api_state(data):
    return state()


@server.route("/api/setup", methods=["POST"])
@api
def api_setup(data):
    library.setup(data.get("password", ""))
    return state()


@server.route("/api/unlock", methods=["POST"])
@api
def api_unlock(data):
    library.unlock(data.get("password", ""))
    return state()


@server.route("/api/lock", methods=["POST"])
@api
def api_lock(data):
    library.lock()
    return state()


@server.route("/api/item/save", methods=["POST"])
@api
def api_item_save(data):
    item = library.save_item(data.get("file", ""), data.get("item") or {})
    return {"item": item, **state()}


ITEM_ACTIONS = {
    "favorite": lambda d: library.set_favorite(d.get("file", ""), d.get("id", ""), d.get("favorite")),
    "trash": lambda d: library.trash_item(d.get("file", ""), d.get("id", "")),
    "restore": lambda d: library.restore_item(d.get("file", ""), d.get("id", "")),
    "purge": lambda d: library.purge_item(d.get("file", ""), d.get("id", "")),
    "order": lambda d: library.set_item_order(d.get("view"), d.get("entries")),
}


@server.route("/api/item/<action>", methods=["POST"])
@api
def api_item(data, action):
    if action not in ITEM_ACTIONS:
        raise LibraryError("Unknown action.")
    ITEM_ACTIONS[action](data)
    return state()


@server.route("/api/trash/empty", methods=["POST"])
@api
def api_empty_trash(data):
    library.empty_trash()
    return state()


FOLDER_ACTIONS = {
    "create": lambda d: library.create_folder(d.get("name", "")),
    "rename": lambda d: library.rename_folder(d.get("file", ""), d.get("name", "")),
    "delete": lambda d: library.delete_folder(d.get("file", "")),
    "restore": lambda d: library.restore_folder(d.get("file", "")),
    "purge": lambda d: library.purge_folder(d.get("file", "")),
    "convert": lambda d: library.convert_folder(d.get("file", ""), d.get("password", "")),
    "order": lambda d: library.set_order(d.get("files")),
}


@server.route("/api/folder/<action>", methods=["POST"])
@api
def api_folder_action(data, action):
    if action not in FOLDER_ACTIONS:
        raise LibraryError("Unknown action.")
    result = FOLDER_ACTIONS[action](data)
    return {"file": result if isinstance(result, str) else None, **state()}


@server.route("/api/import", methods=["POST"])
@api
def api_import(data):
    library._require()
    path = _dialog("OPEN")
    if not path:
        return {"cancelled": True, **state()}
    return {"file": library.import_file(path), **state()}


@server.route("/api/master", methods=["POST"])
@api
def api_master(data):
    note = sync.change_master(data.get("current", ""), data.get("new", ""), data.get("phrase", ""))
    return {"note": note, **state()}


def _remember_url(url) -> None:
    settings["sync_url"] = clean_url(url) or ""
    save_settings(settings)


def _sync_connect(data):
    sync.connect(data.get("url", ""), data.get("phrase", ""), create=data.get("create") is True)
    _remember_url(data.get("url", ""))


def _sync_find(data):
    count = sync.find(data.get("url", ""), data.get("phrase", ""))
    _remember_url(data.get("url", ""))
    return {"count": count}


def _sync_hold(data):
    with library._lock:  # waits for a change that is being written right now
        sync.hold = data.get("hold") is True


def _sync_replace(data):
    phrase, deleted = sync.replace_phrase(data.get("phrase", ""), data.get("password", ""))
    return {"phrase": phrase, "oldDeleted": deleted}


def _sync_save_phrase(data):
    phrase = data.get("phrase", "")
    envelope.derive_keys(phrase)
    path = _dialog("SAVE", save_filename="kevu-sync-phrase.txt")
    if not path:
        return {"cancelled": True}
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(phrase + "\n")


def _sync_open_phrase(data):
    path = _dialog("OPEN")
    if not path:
        return {"cancelled": True}
    with open(path, encoding="utf-8", errors="replace") as fh:
        return {"text": fh.read(4096)}


SYNC_ACTIONS = {
    "run": lambda d: {"result": sync.run(d.get("cloudPassword") or None)},
    "connect": _sync_connect,
    "disconnect": lambda d: sync.disconnect(),
    "find": _sync_find,
    "restore": lambda d: sync.restore(d.get("password", "")),
    "hold": _sync_hold,
    "devices": lambda d: {"devices": sync.devices()},
    "revoke": lambda d: sync.revoke(d.get("id", "")),
    "replace": _sync_replace,
    "delete": lambda d: sync.delete_cloud(d.get("phrase", ""), d.get("password", "")),
    "save-phrase": _sync_save_phrase,
    "open-phrase": _sync_open_phrase,
}


@server.route("/api/sync/<action>", methods=["POST"])
@api
def api_sync(data, action):
    if action not in SYNC_ACTIONS:
        raise LibraryError("Unknown action.")
    result = SYNC_ACTIONS[action](data) or {}
    return {**result, **state()}


@server.route("/api/settings", methods=["POST"])
@api
def api_settings(data):
    if data.get("theme") in THEMES:
        settings["theme"] = data["theme"]
    if data.get("lockMinutes") in LOCK_CHOICES:
        settings["lock_minutes"] = data["lockMinutes"]
        library.lock_after_seconds = settings["lock_minutes"] * 60
    if "navOrder" in data:
        settings["nav_order"] = clean_order(data["navOrder"], SECTIONS)
    if "catOrder" in data:
        settings["cat_order"] = clean_order(data["catOrder"], store.CATEGORIES)
    save_settings(settings)
    return state()


@server.route("/api/location", methods=["POST"])
@api
def api_location(data):
    path = _dialog("FOLDER")
    if not path:
        return {"cancelled": True, **state()}
    library.set_folder(path)
    settings["folder"] = library.folder
    save_settings(settings)
    return state()


@server.route("/api/dev", methods=["POST"])
@api
def api_dev(data):
    webbrowser.open(DEV_URL)
    return {}


def fix_qt_clipboard():
    try:
        from webview.platforms import qt as backend
        from qtpy.QtWebEngineWidgets import QWebEnginePage, QWebEngineSettings
    except Exception:
        return
    page_cls = backend.BrowserView.WebPage
    grant = QWebEnginePage.PermissionPolicy.PermissionGrantedByUser
    deny = QWebEnginePage.PermissionPolicy.PermissionDeniedByUser
    clipboard = QWebEnginePage.Feature.ClipboardReadWrite
    attr = QWebEngineSettings.WebAttribute

    def on_feature(self, url, feature):
        try:
            self.setFeaturePermission(url, feature, grant if feature == clipboard else deny)
        except Exception:
            pass

    original_init = page_cls.__init__

    def patched_init(self, *args, **kwargs):
        original_init(self, *args, **kwargs)
        try:
            page_settings = self.settings()
            page_settings.setAttribute(attr.JavascriptCanAccessClipboard, True)
            page_settings.setAttribute(attr.JavascriptCanPaste, True)
        except Exception:
            pass

    page_cls.onFeaturePermissionRequested = on_feature
    page_cls.__init__ = patched_init


def webview_data_dir():
    base = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
    path = os.path.join(base, "kevu", "webview")
    os.makedirs(path, exist_ok=True)
    return path


def main():
    gui = "edgechromium" if sys.platform == "win32" else "qt"
    if gui == "qt":
        fix_qt_clipboard()
    webview.create_window("kevu", server, width=900, height=900, min_size=(360, 480),
                          maximized=True,
                          background_color="#0A0A0A" if settings["theme"] == "ink" else "#E9E9E9")
    if gui == "edgechromium":
        webview.start(gui=gui, private_mode=False, storage_path=webview_data_dir())
    else:
        webview.start(gui=gui)


if __name__ == "__main__":
    main()
