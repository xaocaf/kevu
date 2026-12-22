"""The window's requests, against temporary folders only. The environment is set before main is imported."""
import json
import os
import shutil
import tempfile
import unittest

ROOT = tempfile.mkdtemp()
os.environ["XDG_CONFIG_HOME"] = os.path.join(ROOT, "config")
os.environ["KEVU_LIBRARY"] = os.path.join(ROOT, "vault")

import main  # noqa: E402
from core import envelope  # noqa: E402
from core.store import Library  # noqa: E402
from core.sync import Sync  # noqa: E402
from tests.fake_cloud import FAST, MASTER, URL, FakeCloud  # noqa: E402


def tearDownModule():
    shutil.rmtree(ROOT, True)


class Api(unittest.TestCase):
    def setUp(self):
        self.assertTrue(main.CONFIG_DIR.startswith(ROOT))
        self.cloud = FakeCloud()
        main.TOKEN = "window-token"
        self.other()
        self.client = main.server.test_client()

    def other(self):
        """Starts over with an empty vault folder, like another computer."""
        folder = tempfile.mkdtemp(dir=ROOT)
        main.settings.update(folder=folder, sync_url="")
        main.library = Library(folder, lock_after_seconds=300, kdf=FAST)
        main.sync = Sync(main.library, main.CONFIG_DIR, self.cloud)

    def call(self, path, **body):
        return self.client.post("/api/" + path, data=json.dumps({"token": "window-token", **body})).get_json()

    def test_sync_from_setup_to_restore(self):
        phrase = envelope.new_phrase()
        self.assertFalse(self.call("setup", password=MASTER)["sync"]["on"])
        self.assertEqual(self.call("sync/run")["result"], {"status": "off"})
        data = self.call("sync/connect", url=URL + "/", phrase=phrase, create=True)
        self.assertEqual((data["ok"], data["sync"]["on"], data["sync"]["url"]), (True, True, URL))
        self.call("item/save", file="Personal", item={"title": "Bank"})
        self.assertEqual(self.call("sync/run", background=True)["result"]["status"], "ok")
        self.assertEqual(len(self.call("sync/devices")["devices"]), 1)
        with open(main.SETTINGS_PATH, encoding="utf-8") as fh:
            stored = fh.read()
        self.assertIn(URL, stored)
        self.assertNotIn(phrase, stored)

        self.other()
        self.assertEqual(self.call("sync/find", url=URL, phrase=phrase)["count"], 1)
        self.assertFalse(self.call("sync/restore", password="wrong password")["ok"])
        data = self.call("sync/restore", password=MASTER)
        self.assertEqual((data["status"], [i["title"] for i in data["items"]]), ("open", ["Bank"]))

        self.assertIn("old password", self.call("master", current=MASTER, new=MASTER + "2")["note"])
        self.assertIsNone(self.call("master", current=MASTER + "2", new=MASTER, phrase=phrase)["note"])
        data = self.call("sync/replace", phrase=phrase, password=MASTER)
        self.assertTrue(data["oldDeleted"])
        self.assertFalse(self.call("sync/delete", phrase=phrase, password=MASTER)["ok"])
        self.assertFalse(self.call("sync/delete", phrase=data["phrase"], password=MASTER)["sync"]["on"])
        self.assertEqual(self.cloud.vaults, {})

    def test_automatic_sync_does_not_keep_the_vault_open(self):
        self.call("setup", password=MASTER)
        main.library.last_activity -= 200
        before = main.library.last_activity
        self.call("sync/run", background=True)
        self.assertEqual(main.library.last_activity, before)
        self.call("state")
        self.assertGreater(main.library.last_activity, before)
        main.library.last_activity -= 400
        self.assertEqual(self.call("sync/run", background=True)["status"], "locked")

    def test_other_pages_are_refused(self):
        for path in ("sync/run", "sync/connect", "sync/replace", "state"):
            self.assertEqual(self.client.post("/api/" + path, data="{}").status_code, 403)
        self.assertFalse(self.call("sync/nothing")["ok"])


if __name__ == "__main__":
    unittest.main()
