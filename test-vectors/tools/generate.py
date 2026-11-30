"""Regenerates test-vectors/vaults and test-vectors/manifest.json.

Run from anywhere with the offline virtualenv:

    offline/env/bin/python test-vectors/tools/generate.py

Every password in here is a public throwaway value. Only run this when the
file format changes: the committed vaults are the fixtures both versions test against.
"""
import json
import os
import struct
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
OUT = os.path.join(ROOT, "test-vectors")
sys.path.insert(0, os.path.join(ROOT, "offline"))

from core import crypto, store  # noqa: E402

FAST = dict(time_cost=1, memory_cost_kib=64, parallelism=1)
PROD = dict(time_cost=4, memory_cost_kib=262144, parallelism=4)
CUSTOM = dict(time_cost=3, memory_cost_kib=1024, parallelism=2)
WRONG = "definitely not the password"

ITEM_KEYS = ("title", "username", "password", "website", "note", "category", "favorite", "order", "deleted", "id", "updated")


def login(n, **kw):
    base = {"title": "", "username": "", "password": "", "website": "", "note": "", "category": "",
            "favorite": False, "order": {}, "deleted": 0, "id": "%016x" % (0xA0B1C2D3E4F50000 + n), "updated": 1700000000 + n}
    base.update(kw)
    return {k: base[k] for k in ITEM_KEYS}


def doc(logins):
    return store.serialize(logins)


def encrypt(plaintext, password, params, magic=None):
    old = crypto.MAGIC
    if magic:
        crypto.MAGIC = magic.encode()
    try:
        return crypto.encrypt(plaintext, password, enforce_policy=False, **params)
    finally:
        crypto.MAGIC = old


def blob_of(token):
    return crypto._b64_unwrap(token)


def token_of(blob):
    return crypto._b64_wrap(bytes(blob))


def write(name, text):
    path = os.path.join(OUT, "vaults", name)
    with open(path, "w", encoding="utf-8", newline="") as fh:
        fh.write(text)
    return "vaults/" + name


def main():
    os.makedirs(os.path.join(OUT, "vaults"), exist_ok=True)
    for old in os.listdir(os.path.join(OUT, "vaults")):
        os.unlink(os.path.join(OUT, "vaults", old))

    basic_logins = [
        login(1, title="Example Mail", username="alice@example.com", password="Tr0ub4dor&3-demo", website="mail.example.com",
              note="line one\nline two", category="email", favorite=True, order={"fav": 0, "cat": 1}),
        login(2, title="Home Wi-Fi", password="correct-horse-staple", category="wifi"),
        login(3, title="Old account", username="bob", password="pw-old-1", deleted=1700001000, updated=1700001000),
    ]
    unicode_logins = [
        login(4, title="Café ☕ 日本語", username="użytkownik@пример.рф", password="pässwörd ✓ 🔑 密码", website="例え.jp",
              note="emoji 👩‍👩‍👧‍👦 combining é rtl שלום مرحبا"),
        login(5, title="  padded title kept inside  ", password="x"),
    ]

    unicode_expected = [dict(l) for l in unicode_logins]
    unicode_expected[1]["title"] = unicode_expected[1]["title"].strip()
    plain_json = doc(basic_logins)
    vaults, invalid = [], []

    def positive(name, plaintext, password, params, kind, logins, magic="KEVUV1", transform=None, note=""):
        token = encrypt(plaintext, password, params, magic)
        if transform:
            token = transform(token)
        vaults.append({"file": write(name, token), "password": password, "plaintext": plaintext, "kind": kind,
                       "magic": magic, "params": {"t": params["time_cost"], "m": params["memory_cost_kib"], "p": params["parallelism"]},
                       "logins": logins, "note": note})
        return token

    pw = "correct horse battery staple (test)"
    positive("basic-fast.vault", plain_json, pw, FAST, "kevu", basic_logins, note="two live items and one in the trash")
    positive("empty.vault", doc([]), pw, FAST, "kevu", [], note="no items")
    positive("unicode.vault", doc(unicode_logins), "pässwörd ✓ 🔑 пароль", FAST, "kevu", unicode_expected,
             note="non-ascii password and content; titles are trimmed on read; the password is not normalized")
    positive("custom-params.vault", plain_json, pw, CUSTOM, "kevu", basic_logins, note="t=3 m=1024 p=2: parameters come from the header")
    positive("production-params.vault", plain_json, pw, PROD, "kevu", basic_logins, note="the defaults the apps write: t=4 m=262144 p=4")
    positive("legacy-magic.vault", plain_json, pw, FAST, "kevu", basic_logins, magic="LUVLT1", note="header magic of older builds")
    positive("crlf.vault", plain_json, pw, FAST, "kevu", basic_logins, transform=lambda t: t.replace("\n", "\r\n"),
             note="CRLF line breaks")
    positive("trailing-newline.vault", plain_json, pw, FAST, "kevu", basic_logins, transform=lambda t: t + "\n",
             note="trailing newline")
    positive("single-line.vault", plain_json, pw, FAST, "kevu", basic_logins, transform=lambda t: t.replace("\n", ""),
             note="no line wrapping")
    note_text = "remember: the safe code is 1234\nsecond line"
    positive("legacy-text.vault", note_text, pw, FAST, "text", [{"title": "Saved notes", "note": note_text}],
             note="plaintext that is not kevu json becomes one note")
    import base64
    b64_text = base64.b64encode(note_text.encode()).decode()
    positive("legacy-text-base64.vault", b64_text, pw, FAST, "text", [{"title": "Saved notes", "note": note_text}],
             note="base64 plaintext is decoded into the note")
    positive("bom-plaintext.vault", "﻿" + plain_json, pw, FAST, "text", [{"title": "Saved notes", "note": "﻿" + plain_json}],
             note="a leading BOM is kept, so this is not kevu json")
    positive("legacy-empty-text.vault", "", pw, FAST, "text", [], note="empty plaintext gives an empty folder")

    # ---- files every implementation must refuse ----
    good = encrypt(plain_json, pw, FAST)
    gb = bytearray(blob_of(good))

    def bad(name, blob_or_text, error, note):
        text = blob_or_text if isinstance(blob_or_text, str) else token_of(blob_or_text)
        invalid.append({"file": write(name, text), "password": pw, "error": error, "note": note})

    def patched(offset, data):
        b = bytearray(gb)
        b[offset:offset + len(data)] = data
        return b

    bad("bad-magic.vault", patched(0, b"XXXXXX"), "corrupt", "magic is neither KEVUV1 nor LUVLT1")
    bad("bad-version.vault", patched(6, bytes([2])), "corrupt", "version 2")
    bad("bad-algorithm.vault", patched(7, bytes([2])), "corrupt", "algorithm 2")
    bad("range-time-0.vault", patched(8, struct.pack(">I", 0)), "corrupt", "t = 0")
    bad("range-time-65.vault", patched(8, struct.pack(">I", 65)), "corrupt", "t = 65")
    bad("range-memory-7.vault", patched(12, struct.pack(">I", 7)), "corrupt", "m = 7 KiB")
    bad("range-memory-over.vault", patched(12, struct.pack(">I", 4194305)), "corrupt", "m = 4 GiB + 1 KiB")
    bad("range-parallelism-0.vault", patched(16, bytes([0])), "corrupt", "p = 0")
    bad("range-parallelism-65.vault", patched(16, bytes([65])), "corrupt", "p = 65")
    bad("truncated.vault", gb[:60], "corrupt", "shorter than header plus tag")
    bad("not-base64.vault", good[:40] + "!" + good[41:], "corrupt", "contains a character outside the base64 alphabet")
    bad("bad-padding.vault", good.replace("\n", "")[:-1], "corrupt", "base64 with broken padding")
    flipped = bytearray(gb)
    flipped[-1] ^= 1
    bad("tampered-ciphertext.vault", flipped, "wrong_password", "last byte (tag) changed")
    flipped = bytearray(gb)
    flipped[60] ^= 1
    bad("tampered-body.vault", flipped, "wrong_password", "a ciphertext byte changed")
    bad("tampered-salt.vault", patched(17, bytes([gb[17] ^ 1])), "wrong_password", "salt changed, so the key and the AAD differ")
    bad("tampered-nonce.vault", patched(33, bytes([gb[33] ^ 1])), "wrong_password", "nonce changed")
    bad("tampered-cost.vault", patched(8, struct.pack(">I", 2)), "wrong_password", "t changed within limits, so the AAD and key differ")

    manifest = {
        "about": "Throwaway fixtures. Every password here is public and protects nothing. See docs/FORMAT.md.",
        "wrongPassword": WRONG,
        "vaults": vaults,
        "invalid": invalid,
    }
    with open(os.path.join(OUT, "manifest.json"), "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    print("wrote", len(vaults), "valid and", len(invalid), "invalid vectors")


if __name__ == "__main__":
    main()
