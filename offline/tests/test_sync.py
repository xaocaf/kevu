import os
import stat
import unittest

from core import crypto, envelope
from core.cloud import CloudError, clean_url
from core.store import LibraryError
from core.sync import _safe_name
from tests.fake_cloud import FAST, MASTER, URL, CloudCase, login

BANK = [login(1, "Bank")]


class Syncing(CloudCase):
    def test_edits_on_both_devices_merge(self):
        a, b = self.pair(BANK)
        a.lib.save_item("Work", {"title": "From A"})
        b.lib.save_item("Work", {"title": "From B"})
        a.run(), b.run(), a.run()
        self.assertEqual(sorted(a.show()["Work"]), ["Bank", "From A", "From B"])
        self.assertEqual(a.show(), b.show())
        self.assertEqual(sorted(i["title"] for i in a.lib.items()), ["Bank", "From A", "From B"])

    def test_nothing_is_sent_when_nothing_changed(self):
        a, b = self.pair(BANK)
        before = self.cloud.uploads
        a.run(), b.run()
        self.assertEqual(self.cloud.uploads, before)

    def test_no_request_while_off_or_locked(self):
        a = self.device().setup()
        a.sync._cloud = None
        self.assertEqual(a.run(), {"status": "off"})
        a, _ = self.pair(BANK)
        a.lib.lock()
        a.sync._cloud = None
        self.assertEqual(a.run(), {"status": "off"})

    def test_offline_and_damaged_downloads_change_nothing(self):
        a, b = self.pair(BANK)
        a.lib.save_item("Work", {"title": "New"})
        a.run()
        for name in ("list", "download"):
            self.cloud.fail = {name: 0}
            result = b.run()
            self.assertTrue(result["status"] == "offline" or result["skipped"])
            self.assertEqual(b.show(), {"Work": ["Bank"]})
        self.cloud.fail = {}
        versions = next(iter(self.cloud._vault(b.sync._session.token).values()))
        good, versions[-1] = versions[-1], versions[-1][:-8] + "AAAAAAA="
        self.assertEqual(b.run()["skipped"], 1)
        self.assertEqual(b.show(), {"Work": ["Bank"]})
        versions[-1] = good
        b.run()
        self.assertEqual(b.show(), {"Work": ["Bank", "New"]})

    def test_an_older_revision_is_ignored(self):
        a, b = self.pair(BANK)
        a.lib.save_item("Work", {"title": "New"})
        a.run()
        next(iter(self.cloud._vault(a.sync._session.token).values())).pop()
        self.assertEqual(a.run()["skipped"], 1)
        self.assertEqual(a.show(), {"Work": ["Bank", "New"]})

    def test_an_edit_during_a_sync_is_kept(self):
        a, b = self.pair(BANK)
        a.lib.save_item("Work", {"title": "A"})
        a.run()
        b.lib.save_item("Work", {"title": "B"})
        self.cloud.before_upload = lambda: b.lib.save_item("Work", {"title": "Mid-sync"})
        b.run(), a.run()
        self.assertEqual(sorted(b.show()["Work"]), ["A", "B", "Bank", "Mid-sync"])
        self.assertEqual(a.show(), b.show())

    def test_an_open_form_holds_back_changes(self):
        a, b = self.pair(BANK)
        a.lib.save_item("Work", {"title": "New"})
        a.run()
        b.sync.hold = True
        self.assertTrue(b.run()["skipped"])
        self.assertEqual(b.show(), {"Work": ["Bank"]})
        b.sync.hold = False
        b.run()
        self.assertEqual(b.show(), {"Work": ["Bank", "New"]})

    def test_locking_during_a_sync_stops_it(self):
        a, b = self.pair(BANK)
        b.lib.save_item("Work", {"title": "New"})
        self.cloud.before_upload = b.lib.lock
        self.assertEqual(b.run(), {"status": "off"})
        b.lib.unlock(MASTER)
        self.assertEqual(b.run()["status"], "ok")
        self.assertEqual(b.show(), {"Work": ["Bank", "New"]})

    def test_local_files_are_backed_up_before_the_first_merge(self):
        a, _ = self.pair(BANK)
        c = self.device().setup()
        c.put("Work", [login(5, "Mine")])
        c.sync.connect(URL, self.phrase)
        c.run()
        self.assertEqual(sorted(c.show()["Work"]), ["Bank", "Mine"])
        self.assertEqual(os.listdir(os.path.join(c.dir, ".backups")), ["Work.before-sync.bak"])

    def test_a_folder_with_its_own_password_stays_here(self):
        a, _ = self.pair(BANK)
        a.put("Private", [login(3, "Own")], master="another password")
        before = self.cloud.uploads
        self.assertEqual(a.run()["ownPassword"], 1)
        self.assertEqual(self.cloud.uploads, before)

    def test_one_unwritable_folder_does_not_stop_the_others(self):
        a, b = self.pair(BANK)
        s = a.sync._session
        token = crypto.encrypt('{"kevu":1,"logins":[{"title":"\\ud800"}]}', MASTER, **FAST)
        for i in ("00" * 16, "ff" * 16):
            self.cloud.upload(s.token, [{"fileId": i, "baseRevision": 0, "ciphertext": envelope.seal(s.wrap_key, s.vault_id, i, 1, "Odd", token, False)}])
        a.put("Odd", [login(9, "Here")])
        a.lib.save_item("Work", {"title": "New"})
        self.assertEqual(a.run()["status"], "ok")
        b.run()
        self.assertEqual(b.lib.items()[1]["title"], "New")
        self.assertIn("Here", [i["title"] for i in a.lib.items()])

    def test_a_removed_device_keeps_its_files(self):
        a, b = self.pair(BANK)
        a.sync.revoke(b.sync._session.token)
        self.assertEqual(b.run(), {"status": "unauthorized"})
        self.assertFalse(b.sync.enabled)
        self.assertEqual(b.show(), {"Work": ["Bank"]})


class Folders(CloudCase):
    def test_deleting_moves_to_trash_everywhere(self):
        a, b = self.pair(BANK)
        a.lib.delete_folder("Work")
        a.run(), b.run(), a.run()
        self.assertEqual((a.show(), b.show()), ({}, {}))
        self.assertEqual(b.show(".trash"), {"Work": ["Bank"]})
        c = self.device().setup()
        c.sync.connect(URL, self.phrase)
        c.run()
        self.assertEqual(c.show(), {})
        a.lib.restore_folder("Work")
        a.run(), b.run()
        self.assertEqual(b.show(), {"Work": ["Bank"]})

    def test_an_edit_beats_a_folder_delete(self):
        for first in (0, 1):
            self.setUp()
            a, b = self.pair(BANK)
            a.lib.delete_folder("Work")
            b.lib.save_item("Work", {"title": "New"})
            for d in ((a, b, a), (b, a, b))[first]:
                d.run()
            self.assertEqual(a.show(), {"Work": ["Bank", "New"]})
            self.assertEqual(b.show(), {"Work": ["Bank", "New"]})

    def test_a_folder_that_vanished_outside_kevu_comes_back(self):
        a, b = self.pair(BANK)
        os.unlink(os.path.join(a.dir, "Work"))
        self.assertEqual(a.run()["status"], "ok")
        self.assertEqual(a.show(), {"Work": ["Bank"]})
        b.run()
        self.assertEqual(b.show(), {"Work": ["Bank"]})

    def test_a_damaged_file_or_missing_vault_folder_is_never_a_delete(self):
        a, b = self.pair(BANK)
        path = os.path.join(a.dir, "Work")
        for content in ("", "S0VWVVYx", "not a vault"):
            with open(path, "w") as fh:
                fh.write(content)
            before = self.cloud.uploads
            self.assertEqual(a.run()["skipped"], 1)
            self.assertEqual(self.cloud.uploads, before)
            with open(path) as fh:
                self.assertEqual(fh.read(), content)
        os.rename(a.dir, a.dir + "-unplugged")
        self.assertEqual(a.run(), {"status": "failed"})
        self.assertEqual(self.cloud.uploads, before)
        b.run()
        self.assertEqual(b.show(), {"Work": ["Bank"]})

    def test_renames_are_followed(self):
        a, b = self.pair(BANK)
        a.lib.set_order(["Work"])
        b.lib.set_order(["Work"])
        a.lib.rename_folder("Work", "Office")
        a.run(), b.run()
        self.assertEqual(b.show(), {"Office": ["Bank"]})
        self.assertEqual(b.lib._order(), ["Office"])
        b.lib.rename_folder("Office", "Desk")
        b.lib.save_item("Desk", {"title": "New"})
        b.run(), a.run()
        self.assertEqual(a.show(), {"Desk": ["Bank", "New"]})

    def test_two_cloud_folders_with_one_name(self):
        a, b = self.pair()
        a.put("Same", [login(1, "A")])
        b.put("Same", [login(2, "B")])
        a.run()
        real, self.cloud.list_files = self.cloud.list_files, lambda token: []
        b.run()
        self.cloud.list_files = real
        for d in (b, a, b, a):
            d.run()
        self.assertEqual(sorted(sum(a.show().values(), [])), ["A", "B"])
        self.assertEqual(a.show(), b.show())

    def test_a_conflict_is_retried_without_a_duplicate(self):
        a, b = self.pair(BANK)
        b.lib.save_item("Work", {"title": "B"})
        self.cloud.before_upload = lambda: (a.lib.save_item("Work", {"title": "A"}), a.run())
        b.run(), a.run()
        self.assertEqual(sorted(b.show()["Work"]), ["A", "B", "Bank"])
        self.assertEqual(a.show(), b.show())

    def test_cloud_names_cannot_leave_the_vault(self):
        a, _ = self.pair(BANK)
        s = a.sync._session
        token = crypto.encrypt('{"kevu":1,"logins":[]}', MASTER, **FAST)
        for name in ("../../evil", "/etc/evil", ".kevu-order.json", "..", "a\x00b", "", "x" * 400):
            i = envelope.new_file_id()
            self.cloud.upload(s.token, [{"fileId": i, "baseRevision": 0, "ciphertext": envelope.seal(s.wrap_key, s.vault_id, i, 1, name, token, False)}])
        self.assertEqual(a.run()["status"], "ok")
        self.assertEqual(sorted(os.listdir(a.root)), ["config", "vault"])
        self.assertEqual(len(a.show()), 8)
        self.assertFalse(os.path.exists(os.path.join(a.dir, ".kevu-order.json")))
        self.assertEqual(_safe_name("Ünïcode (2)"), "Ünïcode (2)")


class Connecting(CloudCase):
    def test_what_is_stored_on_disk(self):
        a, _ = self.pair(BANK)
        secrets = [a.sync._session.wrap_key.hex(), a.sync._session.token, self.phrase, self.phrase.replace("-", "").lower(), MASTER,
                   envelope.derive_keys(self.phrase).access_secret]
        for folder, _, names in os.walk(a.root):
            for name in names:
                path = os.path.join(folder, name)
                with open(path, encoding="utf-8") as fh:
                    text = fh.read()
                self.assertFalse([s for s in secrets if s in text], path)
                if "config" in folder:
                    self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
        a.lib.lock()
        self.assertIsNone(a.sync._session)
        a.lib.unlock(MASTER)
        self.assertEqual(a.run()["status"], "ok")

    def test_refusals(self):
        a = self.device(master="8 chars!").setup()
        with self.assertRaisesRegex(LibraryError, "12 characters"):
            a.sync.connect(URL, self.phrase, create=True)
        a = self.device().setup()
        for url in ("", "http://sync.example", "ftp://x", "https://u:p@x", "https://x/path", "sync.example", None):
            self.assertIsNone(clean_url(url))
            with self.assertRaisesRegex(LibraryError, "sync address"):
                a.sync.connect(url, self.phrase)
        self.assertEqual(clean_url(" https://X.example/ "), "https://x.example")
        self.assertEqual(clean_url("http://localhost:8787"), "http://localhost:8787")
        with self.assertRaisesRegex(LibraryError, "No vault has this phrase"):
            a.sync.connect(URL, self.phrase)
        self.assertFalse(a.sync.enabled)

    def test_another_vault_folder_is_not_connected(self):
        a, _ = self.pair(BANK)
        other = os.path.join(a.root, "other")
        os.makedirs(other)
        a.lib.set_folder(other)
        self.assertFalse(a.sync.enabled)
        a.lib.setup(MASTER)
        self.assertEqual(a.run(), {"status": "off"})
        a.lib.set_folder(a.dir)
        a.lib.unlock(MASTER)
        self.assertEqual(a.run()["status"], "ok")

    def test_restore_on_a_new_computer(self):
        self.pair(BANK)
        c = self.device()
        with self.assertRaises(LibraryError):
            c.sync.find(URL, envelope.new_phrase())
        self.assertEqual(c.sync.find(URL, self.phrase), 1)
        with self.assertRaisesRegex(LibraryError, "Wrong password"):
            c.sync.restore("not the password")
        self.assertEqual((os.listdir(c.dir), c.sync.enabled), ([], False))
        c.sync.restore(MASTER)
        self.assertEqual((c.show(), c.lib.status(), c.sync.enabled), ({"Work": ["Bank"]}, "open", True))
        before = self.cloud.uploads
        self.assertEqual(c.run()["status"], "ok")
        self.assertEqual(self.cloud.uploads, before)

    def test_restore_never_touches_an_existing_vault(self):
        self.pair(BANK)
        c = self.device().setup()
        c.put("Mine", BANK)
        with self.assertRaises(LibraryError):
            c.sync.find(URL, self.phrase)
        d = self.device()
        d.sync.find(URL, self.phrase)
        d.put("Mine", BANK)
        with self.assertRaises(LibraryError):
            d.sync.restore(MASTER)
        self.assertEqual(d.show(), {"Mine": ["Bank"]})

    def test_restore_an_empty_cloud_vault(self):
        self.pair()
        c = self.device()
        self.assertEqual(c.sync.find(URL, self.phrase), 0)
        c.sync.restore(MASTER)
        self.assertEqual((c.show(), c.run()["status"]), ({"Personal": []}, "ok"))


class Secrets(CloudCase):
    NEW = "new-fake-master-password"

    def test_master_change_with_the_phrase(self):
        a, b = self.pair(BANK)
        self.assertIsNone(a.sync.change_master(MASTER, self.NEW, self.phrase))
        self.assertEqual([v[:-1] for v in self.cloud._vault(a.sync._session.token).values()], [[None]])
        self.assertEqual(a.run()["status"], "ok")
        a.lib.lock()
        a.lib.unlock(self.NEW)
        self.assertEqual(a.run()["status"], "ok")
        self.assertEqual(b.run()["status"], "needs-password")
        b.lib.save_item("Work", {"title": "From B"})
        self.assertEqual(b.run(cloud_password=self.NEW)["status"], "ok")
        a.run()
        self.assertEqual(a.show(), {"Work": ["Bank", "From B"]})
        self.assertEqual(b.show(), {"Work": ["Bank", "From B"]})

    def test_master_change_without_the_phrase_or_offline(self):
        a, _ = self.pair(BANK)
        with self.assertRaises(LibraryError):
            a.sync.change_master(MASTER, self.NEW, envelope.new_phrase())
        self.assertEqual(a.lib.master, MASTER)
        self.cloud.fail = {"upload": 0}
        self.assertIn("here only", a.sync.change_master(MASTER, self.NEW, self.phrase))
        self.cloud.fail = {}
        self.assertEqual(a.run()["status"], "needs-password")
        self.assertEqual(a.run(cloud_password=MASTER)["status"], "ok")
        self.assertEqual(a.show(), {"Work": ["Bank"]})

    def test_replacing_the_phrase(self):
        a, b = self.pair(BANK)
        b.put("Only on B", [login(7, "Secret")])
        b.run()
        old = a.sync._session.vault_id
        for args in ((self.phrase, "wrong password"), (envelope.new_phrase(), MASTER)):
            with self.assertRaises(LibraryError):
                a.sync.replace_phrase(*args)
        for name in ("create", "upload", "download", "list"):
            self.cloud.fail = {name: 0}
            with self.assertRaises(LibraryError):
                a.sync.replace_phrase(self.phrase, MASTER)
            self.assertEqual((a.sync._session.vault_id, old in self.cloud.vaults), (old, True))
        self.cloud.fail = {}
        phrase, deleted = a.sync.replace_phrase(self.phrase, MASTER)
        self.assertTrue(deleted)
        self.assertNotIn(old, self.cloud.vaults)
        self.assertEqual(b.run()["status"], "unauthorized")
        self.assertEqual(b.show(), {"Only on B": ["Secret"], "Work": ["Bank"]})
        c = self.device()
        c.sync.find(URL, phrase)
        c.sync.restore(MASTER)
        self.assertEqual(c.show(), {"Only on B": ["Secret"], "Work": ["Bank"]})

    def test_a_late_change_stops_the_replacement(self):
        a, b = self.pair(BANK)

        def late():
            b.lib.save_item("Work", {"title": "Late"})
            b.run()
        self.cloud.before_upload = late
        with self.assertRaisesRegex(LibraryError, "Another device"):
            a.sync.replace_phrase(self.phrase, MASTER)
        self.assertEqual(a.run()["status"], "ok")
        self.assertEqual(a.show(), {"Work": ["Bank", "Late"]})

    def test_the_new_phrase_is_returned_even_if_the_old_vault_stays(self):
        a, _ = self.pair(BANK)
        self.cloud.fail = {"delete": 0}
        phrase, deleted = a.sync.replace_phrase(self.phrase, MASTER)
        self.assertFalse(deleted)
        self.assertEqual(envelope.derive_keys(phrase).vault_id, a.sync._session.vault_id)

    def test_delete_and_disconnect_keep_local_files(self):
        a, b = self.pair(BANK)
        with self.assertRaises(LibraryError):
            a.sync.delete_cloud(self.phrase, "wrong password")
        b.sync.disconnect()
        a.sync.delete_cloud(self.phrase, MASTER)
        self.assertEqual(self.cloud.vaults, {})
        for d in (a, b):
            self.assertEqual((d.sync.enabled, d.show(), d.run()), (False, {"Work": ["Bank"]}, {"status": "off"}))


if __name__ == "__main__":
    unittest.main()
