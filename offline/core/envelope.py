"""Sync phrase, keys and the KEVUS1 envelope (docs/SYNC.md)."""
from __future__ import annotations

import base64
import binascii
import json
import os
import re
import struct
from dataclasses import dataclass

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from . import crypto

SALT = b"kevu-sync-v1"
MAGIC = b"KEVUS1"
VERSION = 1
NONCE_LEN = 12
HEADER_LEN = len(MAGIC) + 1 + NONCE_LEN
TAG_LEN = 16


class EnvelopeError(Exception):
    pass


class BadPhrase(Exception):
    pass


@dataclass(frozen=True)
class Keys:
    vault_id: str
    access_secret: str
    wrap_key: bytes


def new_phrase() -> str:
    raw = os.urandom(16).hex().upper()
    return "-".join(raw[i:i + 4] for i in range(0, 32, 4))


def derive_keys(phrase: str) -> Keys:
    compact = re.sub(r"[\s-]", "", phrase if isinstance(phrase, str) else "")
    if not re.fullmatch(r"[0-9a-fA-F]{32}", compact):
        raise BadPhrase("That isn't a sync phrase.")
    ikm = bytes.fromhex(compact)

    def part(name: str, length: int) -> bytes:
        return HKDF(algorithm=hashes.SHA256(), length=length, salt=SALT, info=SALT + b"/" + name.encode()).derive(ikm)

    return Keys(part("vaultId", 16).hex(), part("accessSecret", 32).hex(), part("wrapKey", 32))


def new_file_id() -> str:
    return os.urandom(16).hex()


def _aad(vault_id: str, file_id: str, revision: int) -> bytes:
    return MAGIC + bytes([VERSION]) + bytes.fromhex(vault_id) + bytes.fromhex(file_id) + struct.pack(">Q", revision)


def _is_vault_token(token) -> bool:
    return isinstance(token, str) and token[:8].encode("utf-8", "replace") in (crypto.FILE_PREFIX, crypto.LEGACY_PREFIX)


def seal(wrap_key: bytes, vault_id: str, file_id: str, revision: int, name: str, token: str, deleted: bool) -> str:
    if not _is_vault_token(token):
        raise EnvelopeError("Only kevu files can be synced.")
    nonce = os.urandom(NONCE_LEN)
    plaintext = json.dumps({"name": name, "token": token, "deleted": deleted}, ensure_ascii=False).encode("utf-8")
    sealed = AESGCM(wrap_key).encrypt(nonce, plaintext, _aad(vault_id, file_id, revision))
    return crypto._b64_wrap(MAGIC + bytes([VERSION]) + nonce + sealed)


def open_envelope(wrap_key: bytes, vault_id: str, file_id: str, revision: int, text: str) -> dict:
    try:
        blob = base64.b64decode("".join(text.split()), validate=True)
    except (binascii.Error, ValueError, AttributeError):
        raise EnvelopeError("The cloud file is damaged.")
    if len(blob) < HEADER_LEN + TAG_LEN or blob[:7] != MAGIC + bytes([VERSION]):
        raise EnvelopeError("The cloud file is damaged.")
    try:
        plaintext = AESGCM(wrap_key).decrypt(blob[7:HEADER_LEN], blob[HEADER_LEN:], _aad(vault_id, file_id, revision))
        item = json.loads(plaintext.decode("utf-8"))
    except (InvalidTag, ValueError):
        raise EnvelopeError("The cloud file is damaged.")
    if (not isinstance(item, dict) or not isinstance(item.get("name"), str) or not isinstance(item.get("deleted"), bool)
            or not _is_vault_token(item.get("token"))):
        raise EnvelopeError("The cloud file is damaged.")
    return {"name": item["name"], "token": item["token"], "deleted": item["deleted"]}
