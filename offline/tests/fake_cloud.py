"""An in-memory cloud with the worker's compare-and-swap rules, and devices that use it. Fake data only."""
import os
import shutil
import tempfile
import unittest

from core import crypto, envelope
from core.cloud import CloudError
from core.store import Library, parse_plaintext, serialize
from core.sync import Sync

MASTER = "fake-master-password"
URL = "https://sync.example"
FAST = dict(time_cost=1, memory_cost_kib=64, parallelism=1)


def login(n, title, **extra):
    return {"title": title, "username": "", "password": "", "website": "", "note": "", "category": "", "favorite": False,
            "order": {}, "deleted": 0, "id": "%016x" % n, "updated": 1, **extra}


class FakeCloud:
    def __init__(self):
        self.vaults, self.tokens, self.uploads = {}, {}, 0
        self.before_upload = None
        self.fail = {}

    def __call__(self, url):
        assert url == URL
        return self

    def _vault(self, token):
        if self.tokens.get(token) not in self.vaults:
            raise CloudError(401)
        return self.vaults[self.tokens[token]]["files"]

    def _maybe_fail(self, name):
        if name in self.fail:
            raise CloudError(self.fail[name])

    def create_vault(self, vault_id, secret):
        self._maybe_fail("create")
        self.vaults[vault_id] = {"secret": secret, "files": {}}

    def join_vault(self, vault_id, secret):
        self._maybe_fail("join")
        if self.vaults.get(vault_id, {}).get("secret") != secret:
            raise CloudError(401)
        token = f"token{len(self.tokens)}"
        self.tokens[token] = vault_id
        return token

    def list_files(self, token):
        self._maybe_fail("list")
        return [{"id": i, "revision": len(v)} for i, v in self._vault(token).items()]

    def download(self, token, file_id, revision):
        self._maybe_fail("download")
        text = self._vault(token)[file_id][revision - 1]
        if text is None:
            raise CloudError(404)
        return text

    def upload(self, token, files):
        hook, self.before_upload = self.before_upload, None
        if hook:
            hook()
        self._maybe_fail("upload")
        vault = self._vault(token)
        if any(len(vault.get(f["fileId"], [])) != f["baseRevision"] for f in files):
            raise CloudError(409)
        for f in files:
            vault.setdefault(f["fileId"], []).append(f["ciphertext"])
            self.uploads += 1

    def list_devices(self, token):
        return [{"id": t} for t, v in self.tokens.items() if v == self.tokens[token]]

    def revoke_device(self, token, device_id):
        del self.tokens[device_id]

    def _secret(self, vault_id, secret):
        if self.vaults[vault_id]["secret"] != secret:
            raise CloudError(401)

    def purge_history(self, token, vault_id, secret):
        self._secret(vault_id, secret)
        for versions in self._vault(token).values():
            versions[:-1] = [None] * (len(versions) - 1)

    def delete_vault(self, token, vault_id, secret):
        self._maybe_fail("delete")
        self._secret(vault_id, secret)
        del self.vaults[vault_id]


class Device:
    def __init__(self, cloud, master=MASTER):
        self.root = tempfile.mkdtemp()
        self.dir = os.path.join(self.root, "vault")
        os.makedirs(self.dir)
        self.lib = Library(self.dir, kdf=FAST)
        self.sync = Sync(self.lib, os.path.join(self.root, "config"), cloud)
        self.master = master

    def setup(self):
        self.lib.setup(self.master)
        os.unlink(os.path.join(self.dir, "Personal"))
        self.lib.folders()
        return self

    def put(self, name, logins, master=None):
        """Writes a folder the way another program or an older version would."""
        token = crypto.encrypt(serialize(logins), master or self.master, enforce_policy=False, **FAST)
        self.lib._write(os.path.join(self.dir, name), token)
        self.lib._open[name] = {"logins": logins, "kind": "kevu"}

    def show(self, sub=""):
        folder = os.path.join(self.dir, sub)
        out = {}
        for name in sorted(os.listdir(folder)) if os.path.isdir(folder) else []:
            if not name.startswith("."):
                with open(os.path.join(folder, name), encoding="utf-8") as fh:
                    out[name] = [l["title"] for l in parse_plaintext(crypto.decrypt(fh.read(), self.lib.master or self.master))[0]]
        return out

    def run(self, **kw):
        return self.sync.run(**kw)


class CloudCase(unittest.TestCase):
    def setUp(self):
        self.cloud = FakeCloud()
        self.phrase = envelope.new_phrase()

    def device(self, **kw):
        d = Device(self.cloud, **kw)
        self.addCleanup(shutil.rmtree, d.root, True)
        return d

    def pair(self, logins=None):
        """Two connected devices. With items, both already hold the folder Work."""
        a, b = self.device().setup(), self.device().setup()
        a.sync.connect(URL, self.phrase, create=True)
        if logins:
            a.put("Work", logins)
            self.assertEqual(a.run()["status"], "ok")
        b.sync.connect(URL, self.phrase)
        if logins:
            self.assertEqual(b.run()["status"], "ok")
            self.assertEqual(b.show(), a.show())
        return a, b
