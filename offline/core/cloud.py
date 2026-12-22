"""Client for the sync api in worker/. Nothing here runs while sync is off."""
from __future__ import annotations

import json
import urllib.error
import urllib.request
from urllib.parse import urlsplit

TIMEOUT = 20
MAX_ANSWER = 4 * 1024 * 1024
LOCAL = ("localhost", "127.0.0.1")


class CloudError(Exception):
    """status is 0 when the cloud could not be reached."""

    def __init__(self, status: int, message: str = ""):
        super().__init__(message or f"cloud error {status}")
        self.status = status


def clean_url(url) -> str | None:
    """The address without its path end, or None unless it is https (http only on this computer)."""
    try:
        parts = urlsplit((url or "").strip())
        host, port = parts.hostname, parts.port
    except (ValueError, AttributeError):
        return None
    if not host or parts.username or parts.password or parts.query or parts.fragment or parts.path.strip("/"):
        return None
    if parts.scheme != "https" and not (parts.scheme == "http" and host in LOCAL):
        return None
    return f"{parts.scheme}://{host}" + (f":{port}" if port else "")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class Cloud:
    def __init__(self, url: str):
        self.url = clean_url(url)
        if not self.url:
            raise CloudError(0, "bad address")
        self._open = urllib.request.build_opener(_NoRedirect).open

    def _post(self, path: str, body: dict, token: str | None = None) -> dict:
        headers = {"Content-Type": "application/json", "User-Agent": "kevu"}
        if token:
            headers["Authorization"] = "Bearer " + token
        request = urllib.request.Request(self.url + path, json.dumps(body).encode(), headers, method="POST")
        try:
            with self._open(request, timeout=TIMEOUT) as response:
                raw = response.read(MAX_ANSWER + 1)
        except urllib.error.HTTPError as e:
            e.close()
            raise CloudError(e.code)
        except (OSError, ValueError) as e:
            raise CloudError(0, type(e).__name__)
        try:
            data = json.loads(raw) if len(raw) <= MAX_ANSWER else None
        except ValueError:
            data = None
        if not isinstance(data, dict):
            raise CloudError(0, "unexpected answer")
        return data

    def create_vault(self, vault_id: str, access_secret: str) -> None:
        self._post("/api/vault/create", {"vaultId": vault_id, "accessSecret": access_secret})

    def join_vault(self, vault_id: str, access_secret: str) -> str:
        token = self._post("/api/vault/join", {"vaultId": vault_id, "accessSecret": access_secret}).get("token")
        if not isinstance(token, str):
            raise CloudError(0, "unexpected answer")
        return token

    def list_files(self, token: str) -> list[dict]:
        files = self._post("/api/file/list", {}, token).get("files")
        if not isinstance(files, list) or not all(
                isinstance(f, dict) and isinstance(f.get("id"), str) and len(f["id"]) == 32 and set(f["id"]) <= set("0123456789abcdef")
                and type(f.get("revision")) is int and f["revision"] > 0 for f in files):
            raise CloudError(0, "unexpected answer")
        return files

    def download(self, token: str, file_id: str, revision: int) -> str:
        text = self._post("/api/file/download", {"fileId": file_id, "revision": revision}, token).get("ciphertext")
        if not isinstance(text, str) or not text:
            raise CloudError(0, "unexpected answer")
        return text

    def upload(self, token: str, files: list[dict]) -> None:
        self._post("/api/file/batch", {"files": files}, token)

    def list_devices(self, token: str) -> list[dict]:
        devices = self._post("/api/device/list", {}, token).get("devices")
        return [d for d in devices if isinstance(d, dict)] if isinstance(devices, list) else []

    def revoke_device(self, token: str, device_id: str) -> None:
        self._post("/api/device/revoke", {"deviceId": device_id}, token)

    def purge_history(self, token: str, vault_id: str, access_secret: str) -> None:
        self._post("/api/vault/purge", {"vaultId": vault_id, "accessSecret": access_secret}, token)

    def delete_vault(self, token: str, vault_id: str, access_secret: str) -> None:
        self._post("/api/vault/delete", {"vaultId": vault_id, "accessSecret": access_secret}, token)
