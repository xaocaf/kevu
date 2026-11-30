import os
import shutil
import tempfile
import unittest

from core import crypto, store
from core.store import Library, LibraryError, VaultLocked

PW = "correct horse battery staple (test)"
FAST = dict(time_cost=1, memory_cost_kib=64, parallelism=1)
VECTORS = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "test-vectors", "vaults"))


def vector(name):
    with open(os.path.join(VECTORS, name), encoding="utf-8", newline="") as fh:
        return fh.read()


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.lib = self.fresh()

    def fresh(self):
        return Library(self.dir, kdf=FAST)

    def put(self, name, token):
        with open(os.path.join(self.dir, name), "w", encoding="utf-8", newline="") as fh:
            fh.write(token)


class SetupAndUnlock(Base):
    def test_lifecycle(self):
        self.assertEqual(self.lib.status(), "setup")
        self.lib.setup(PW)
        self.assertEqual(self.lib.status(), "open")
        self.lib.lock()
        self.assertEqual(self.lib.status(), "locked")
        self.lib.unlock(PW)
        self.assertEqual(self.lib.status(), "open")

    def test_short_password_and_second_setup_are_refused(self):
        with self.assertRaises(crypto.WeakPassword):
            self.lib.setup("short")
        self.lib.setup(PW)
        self.lib.lock()
        with self.assertRaisesRegex(LibraryError, "already has a master password"):
            self.lib.setup(PW)

    def test_wrong_password_keeps_nothing_in_memory(self):
        self.lib.setup(PW)
        self.lib.lock()
        with self.assertRaises(LibraryError):
            self.lib.unlock("nope nope nope")
        self.assertIsNone(self.lib.master)
        self.assertEqual(self.lib.items(), [])

    def test_idle_lock_blocks_use(self):
        self.lib.setup(PW)
        self.lib.lock_after_seconds = 0.001
        import time
        time.sleep(0.02)
        self.assertTrue(self.lib.lock_if_idle())
        with self.assertRaises(VaultLocked):
            self.lib.create_folder("Work")


class Items(Base):
    def setUp(self):
        super().setUp()
        self.lib.setup(PW)

    def test_save_cleans_and_reads_back(self):
        saved = self.lib.save_item("Personal", {"title": "  Mail  ", "username": "a", "password": "p", "category": "bogus", "order": {"fav": 2.9, "other": 1}})
        self.assertEqual(saved["title"], "Mail")
        self.assertEqual(saved["category"], "")
        self.assertEqual(saved["order"], {"fav": 2})
        self.assertRegex(saved["id"], r"^[0-9a-f]{16}$")
        self.assertEqual(len(self.lib.items()), 1)
        with self.assertRaisesRegex(LibraryError, "Give the item a name"):
            self.lib.save_item("Personal", {"title": "   "})

    def test_trash_restore_purge(self):
        item = self.lib.save_item("Personal", {"title": "A"})
        self.lib.trash_item("Personal", item["id"])
        self.assertGreater(self.lib.items()[0]["deleted"], 0)
        self.lib.restore_item("Personal", item["id"])
        self.assertEqual(self.lib.items()[0]["deleted"], 0)
        self.lib.purge_item("Personal", item["id"])
        self.assertEqual(self.lib.items(), [])
        with self.assertRaisesRegex(LibraryError, "already gone"):
            self.lib.purge_item("Personal", item["id"])

    def test_saving_into_another_folder_moves_the_item(self):
        self.lib.create_folder("Work")
        item = self.lib.save_item("Personal", {"title": "A"})
        self.lib.save_item("Work", dict(item))
        items = self.lib.items()
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["file"], "Work")

    def test_persisted_data_is_encrypted_and_readable_by_a_new_session(self):
        self.lib.save_item("Personal", {"title": "Kept", "password": "secret-value"})
        second = self.fresh()
        second.unlock(PW)
        self.assertEqual([i["title"] for i in second.items()], ["Kept"])
        with open(os.path.join(self.dir, "Personal"), encoding="utf-8") as fh:
            raw = fh.read()
        self.assertNotIn("Kept", raw)
        self.assertNotIn("secret-value", raw)

    def test_ordering(self):
        a = self.lib.save_item("Personal", {"title": "A"})
        b = self.lib.save_item("Personal", {"title": "B"})
        self.lib.set_item_order("folder", [{"file": "Personal", "id": b["id"]}, {"file": "Personal", "id": a["id"]}])
        self.assertEqual([i["title"] for i in self.lib.items()], ["B", "A"])
        self.lib.set_item_order("fav", [{"file": "Personal", "id": a["id"]}, {"file": "Personal", "id": b["id"]}])
        self.assertEqual(next(i for i in self.lib.items() if i["id"] == a["id"])["order"]["fav"], 0)
        with self.assertRaises(LibraryError):
            self.lib.set_item_order("nope", [])


class Folders(Base):
    def setUp(self):
        super().setUp()
        self.lib.setup(PW)

    def names(self):
        return [f["name"] for f in self.lib.folders()]

    def test_create_rename_trash_restore(self):
        self.assertEqual(self.lib.create_folder("Work"), "Work")
        with self.assertRaisesRegex(LibraryError, "already a folder"):
            self.lib.create_folder("Work")
        for bad in ("../x", ".hidden"):
            with self.assertRaisesRegex(LibraryError, "Use letters"):
                self.lib.create_folder(bad)
        self.assertEqual(self.lib.rename_folder("Work", "Office"), "Office")
        self.lib.delete_folder("Office")
        self.assertEqual([f["name"] for f in self.lib.deleted_folders()], ["Office"])
        self.assertEqual(self.names(), ["Personal"])
        self.assertEqual(self.lib.restore_folder("Office"), "Office")
        self.assertEqual(sorted(self.names()), ["Office", "Personal"])

    def test_order_and_empty_trash(self):
        self.lib.create_folder("B")
        self.lib.create_folder("A")
        self.lib.set_order(["A", "B", "Personal"])
        self.assertEqual(self.names(), ["A", "B", "Personal"])
        self.lib.delete_folder("A")
        self.lib.empty_trash()
        self.assertEqual(self.lib.deleted_folders(), [])

    def test_path_tricks_are_refused(self):
        with self.assertRaisesRegex(LibraryError, "isn't valid"):
            self.lib.rename_folder("../Personal", "X")
        with self.assertRaisesRegex(LibraryError, "isn't valid"):
            self.lib.delete_folder(".trash")


class MasterPassword(Base):
    def test_change_re_encrypts_every_file_and_the_trash(self):
        self.lib.setup(PW)
        self.lib.create_folder("Work")
        self.lib.save_item("Work", {"title": "W"})
        self.lib.delete_folder("Work")
        with self.assertRaisesRegex(LibraryError, "isn't right"):
            self.lib.change_master("wrong wrong", "a new password 1")
        with self.assertRaises(crypto.WeakPassword):
            self.lib.change_master(PW, "short")
        self.lib.change_master(PW, "a new password 1")
        second = self.fresh()
        with self.assertRaises(LibraryError):
            second.unlock(PW)
        second.unlock("a new password 1")
        second.restore_folder("Work")
        self.assertEqual([i["title"] for i in second.items()], ["W"])


class ImportAndOtherPasswords(Base):
    def test_import_convert_export(self):
        self.lib.setup("another master pass 9")
        src = os.path.join(VECTORS, "basic-fast.vault")
        name = self.lib.import_file(src)
        self.assertEqual(name, "basic-fast.vault")
        info = next(f for f in self.lib.folders() if f["file"] == name)
        self.assertEqual(info["state"], "other")
        with self.assertRaisesRegex(LibraryError, "didn't open"):
            self.lib.convert_folder(name, "wrong")
        self.lib.convert_folder(name, PW)
        info = next(f for f in self.lib.folders() if f["file"] == name)
        self.assertEqual(info["count"], 2)
        with open(os.path.join(self.dir, name), encoding="utf-8") as fh:
            self.assertIn("Example Mail", crypto.decrypt(fh.read(), "another master pass 9"))

    def test_non_kevu_files_are_refused(self):
        self.lib.setup(PW)
        path = os.path.join(self.dir, ".stray")
        with open(path, "w") as fh:
            fh.write("hello world")
        with self.assertRaisesRegex(LibraryError, "isn't a kevu file"):
            self.lib.import_file(path)


class OlderFiles(Base):
    def test_legacy_header_is_upgraded_on_unlock_with_a_backup(self):
        token = vector("legacy-magic.vault")
        self.put("Old", token)
        self.assertTrue(crypto.is_legacy_file(os.path.join(self.dir, "Old")))
        self.lib.unlock(PW)
        self.assertEqual(sorted(i["title"] for i in self.lib.items()), ["Example Mail", "Home Wi-Fi", "Old account"])
        self.assertFalse(crypto.is_legacy_file(os.path.join(self.dir, "Old")))
        self.assertTrue(os.path.exists(os.path.join(self.dir, ".backups", "Old.before-upgrade.bak")))

    def test_plain_text_vault_becomes_a_note_and_is_backed_up_on_save(self):
        self.put("Notes", vector("legacy-text.vault"))
        self.lib.unlock(PW)
        (note,) = self.lib.items()
        self.assertEqual(note["title"], "Saved notes")
        self.assertIn("safe code is 1234", note["note"])
        self.lib.save_item("Notes", dict(note))
        self.assertTrue(os.path.exists(os.path.join(self.dir, ".backups", "Notes.before-kevu.bak")))


if __name__ == "__main__":
    unittest.main()
