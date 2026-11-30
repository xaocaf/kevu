from __future__ import annotations

import os
import base64
import struct

from argon2.low_level import hash_secret_raw, Type
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.exceptions import InvalidTag

MAGIC = b"KEVUV1"
LEGACY_MAGIC = b"LUVLT1"
FORMAT_VERSION = 1
ALG_ARGON2ID_AES256GCM = 1

SALT_LEN = 16
NONCE_LEN = 12
KEY_LEN = 32
TAG_LEN = 16

_HEADER_FMT = ">6sBB IIB"
_HEADER_HEAD_LEN = struct.calcsize(_HEADER_FMT)
_HEADER_LEN = _HEADER_HEAD_LEN + SALT_LEN + NONCE_LEN

DEFAULT_TIME_COST = 4
DEFAULT_MEMORY_COST_KIB = 256 * 1024
DEFAULT_PARALLELISM = 4

MAX_MEMORY_COST_KIB = 4 * 1024 * 1024
MAX_TIME_COST = 64
MAX_PARALLELISM = 64

MIN_PASSWORD_LEN = 8


class VaultError(Exception):
    pass


class WrongPassword(VaultError):
    pass


class CorruptVault(VaultError):
    pass


class WeakPassword(VaultError):
    pass


def validate_password(password: str) -> None:
    if not isinstance(password, str):
        raise WeakPassword("password must be text")
    if len(password) < MIN_PASSWORD_LEN:
        raise WeakPassword(
            f"master password must be at least {MIN_PASSWORD_LEN} characters"
        )


def _derive_key(password: str, salt: bytes, t: int, m_kib: int, p: int) -> bytearray:
    raw = hash_secret_raw(
        secret=password.encode("utf-8"),
        salt=salt,
        time_cost=t,
        memory_cost=m_kib,
        parallelism=p,
        hash_len=KEY_LEN,
        type=Type.ID,
    )
    return bytearray(raw)


def _zero(buf: bytearray) -> None:
    for i in range(len(buf)):
        buf[i] = 0


def encrypt(
    plaintext: str,
    password: str,
    *,
    time_cost: int = DEFAULT_TIME_COST,
    memory_cost_kib: int = DEFAULT_MEMORY_COST_KIB,
    parallelism: int = DEFAULT_PARALLELISM,
    enforce_policy: bool = True,
    verify: bool = False,
) -> str:
    if enforce_policy:
        validate_password(password)

    salt = os.urandom(SALT_LEN)
    nonce = os.urandom(NONCE_LEN)

    header = (
        struct.pack(
            _HEADER_FMT,
            MAGIC,
            FORMAT_VERSION,
            ALG_ARGON2ID_AES256GCM,
            time_cost,
            memory_cost_kib,
            parallelism,
        )
        + salt
        + nonce
    )

    key = _derive_key(password, salt, time_cost, memory_cost_kib, parallelism)
    try:
        aead = AESGCM(bytes(key))
        ct = aead.encrypt(nonce, plaintext.encode("utf-8"), header)
        token = _b64_wrap(header + ct)
        if verify:
            blob = _b64_unwrap(token)
            if blob[:_HEADER_LEN] != header or aead.decrypt(nonce, blob[_HEADER_LEN:], header) != plaintext.encode("utf-8"):
                raise CorruptVault("encryption check failed")
    finally:
        _zero(key)

    return token


def decrypt(token: str, password: str) -> str:
    blob = _b64_unwrap(token)

    if len(blob) < _HEADER_LEN + TAG_LEN:
        raise CorruptVault("file is too short to be a valid vault")

    magic, version, alg, t, m_kib, p = struct.unpack(
        _HEADER_FMT, blob[:_HEADER_HEAD_LEN]
    )
    if magic not in (MAGIC, LEGACY_MAGIC):
        raise CorruptVault("not a kevu profile file (bad magic)")
    if version != FORMAT_VERSION:
        raise CorruptVault(f"unsupported vault version {version}")
    if alg != ALG_ARGON2ID_AES256GCM:
        raise CorruptVault(f"unsupported algorithm id {alg}")
    if not (1 <= t <= MAX_TIME_COST):
        raise CorruptVault("vault header has out-of-range time_cost")
    if not (8 <= m_kib <= MAX_MEMORY_COST_KIB):
        raise CorruptVault("vault header has out-of-range memory_cost")
    if not (1 <= p <= MAX_PARALLELISM):
        raise CorruptVault("vault header has out-of-range parallelism")

    header = blob[:_HEADER_LEN]
    salt = blob[_HEADER_HEAD_LEN:_HEADER_HEAD_LEN + SALT_LEN]
    nonce = blob[_HEADER_HEAD_LEN + SALT_LEN:_HEADER_LEN]
    ct = blob[_HEADER_LEN:]

    key = _derive_key(password, salt, t, m_kib, p)
    try:
        aead = AESGCM(bytes(key))
        try:
            pt = aead.decrypt(nonce, ct, header)
        except InvalidTag:
            raise WrongPassword("incorrect password or the file was modified")
    finally:
        _zero(key)

    try:
        return pt.decode("utf-8")
    except UnicodeDecodeError:
        raise CorruptVault("decrypted data is not valid UTF-8")


def _b64_wrap(data: bytes, width: int = 76) -> str:
    b = base64.b64encode(data).decode("ascii")
    return "\n".join(b[i:i + width] for i in range(0, len(b), width))


def _b64_unwrap(text: str) -> bytes:
    cleaned = "".join(text.split())
    try:
        return base64.b64decode(cleaned, validate=True)
    except (ValueError, Exception):
        raise CorruptVault("file is not valid Base64")


FILE_PREFIX = base64.b64encode(MAGIC)
LEGACY_PREFIX = base64.b64encode(LEGACY_MAGIC)


def _prefix(path: str) -> bytes:
    try:
        with open(path, "rb") as fh:
            return fh.read(len(FILE_PREFIX))
    except OSError:
        return b""


def is_vault_file(path: str) -> bool:
    return _prefix(path) in (FILE_PREFIX, LEGACY_PREFIX)


def is_legacy_file(path: str) -> bool:
    return _prefix(path) == LEGACY_PREFIX
