"""Python half of the cross-language check (see online/scripts/cross-test.sh).

    cross.py make   <dir>   write vaults with the offline code, for the online code to read
    cross.py verify <dir>   read the vaults the online code wrote into <dir>

Passwords are public throwaway values.
"""
import json
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "offline"))

from core import crypto, store  # noqa: E402

FAST = dict(time_cost=1, memory_cost_kib=64, parallelism=1)
PROD = dict(time_cost=4, memory_cost_kib=262144, parallelism=4)
CRYPTO_PASSWORD = "pässwörd ✓ 🔑 密码 123"
LIBRARY_PASSWORD = "library pass ✓ 12345"
PLAIN = '{"kevu":1,"logins":[]} cross-check text ✓ \U0001F511'

KEYS = ("title", "username", "password", "website", "note", "category", "favorite", "order", "deleted")

ITEMS = [
    ("Personal", {"title": "Mail ✓", "username": "a@example.com", "password": "pw-1 ✓", "website": "mail.example.com", "note": "n1\nn2", "category": "email", "favorite": True}),
    ("Personal", {"title": "Wifi", "password": "wifi-pass", "category": "wifi"}),
    ("Work", {"title": "Git 🔑", "username": "dev", "password": "gh-token", "website": "github.com"}),
]


def snapshot(items):
    return sorted(({"file": i["file"], **{k: i[k] for k in KEYS}} for i in items), key=lambda x: (x["file"], x["title"]))


def make(out):
    os.makedirs(out, exist_ok=True)
    entries = []
    for name, params in (("py-fast.vault", FAST), ("py-prod.vault", PROD)):
        with open(os.path.join(out, name), "w", encoding="utf-8", newline="") as fh:
            fh.write(crypto.encrypt(PLAIN, CRYPTO_PASSWORD, enforce_policy=False, **params))
        entries.append({"file": name, "password": CRYPTO_PASSWORD, "plaintext": PLAIN})

    with tempfile.TemporaryDirectory() as tmp:
        lib = store.Library(tmp, kdf=FAST)
        lib.setup(LIBRARY_PASSWORD)
        lib.create_folder("Work")
        for folder, item in ITEMS:
            lib.save_item(folder, dict(item))
        lib_dir = os.path.join(out, "py-library")
        os.makedirs(lib_dir, exist_ok=True)
        for name in lib._files():
            with open(os.path.join(tmp, name), "r", encoding="utf-8") as src, \
                    open(os.path.join(lib_dir, name), "w", encoding="utf-8", newline="") as dst:
                dst.write(src.read())
        expected = snapshot(lib.items())

    with open(os.path.join(out, "py-manifest.json"), "w", encoding="utf-8") as fh:
        json.dump({"crypto": entries, "library": {"password": LIBRARY_PASSWORD, "dir": "py-library", "items": expected}}, fh, ensure_ascii=False, indent=2)
    print("python wrote", len(entries), "crypto files and", len(expected), "library items")


def verify(out):
    with open(os.path.join(out, "ts-manifest.json"), encoding="utf-8") as fh:
        manifest = json.load(fh)
    for entry in manifest["crypto"]:
        with open(os.path.join(out, entry["file"]), encoding="utf-8") as fh:
            got = crypto.decrypt(fh.read(), entry["password"])
        assert got == entry["plaintext"], "plaintext differs for " + entry["file"]
    lib_dir = os.path.join(out, manifest["library"]["dir"])
    with tempfile.TemporaryDirectory() as tmp:
        for name in os.listdir(lib_dir):
            src = os.path.join(lib_dir, name)
            with open(src, "rb") as a, open(os.path.join(tmp, name), "wb") as b:
                b.write(a.read())
        lib = store.Library(tmp, kdf=FAST)
        lib.unlock(manifest["library"]["password"])
        lib.folders()
        got = snapshot(lib.items())
    want = manifest["library"]["items"]
    assert got == want, "library items differ:\n%r\n%r" % (got, want)
    print("python read", len(manifest["crypto"]), "crypto files and", len(got), "library items written by typescript")


if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[1] not in ("make", "verify"):
        sys.exit(__doc__)
    {"make": make, "verify": verify}[sys.argv[1]](sys.argv[2])
