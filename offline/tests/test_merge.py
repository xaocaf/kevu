import unittest

from core.merge import Folder, merge_folder, merge_logins
from tests.fake_cloud import login

BASE = [login(1, "Base")]


def titles(result):
    return [l["title"] for l in result[0]], result[1]


class Merge(unittest.TestCase):
    def test_one_side_changed(self):
        new = [login(1, "New")]
        self.assertEqual(merge_logins(new, BASE, BASE), (new, 0))
        self.assertEqual(merge_logins(BASE, new, BASE), (new, 0))

    def test_both_changed_keeps_both(self):
        self.assertEqual(titles(merge_logins([login(1, "Here")], [login(1, "There")], BASE)), (["Here", "There (conflict copy)"], 1))

    def test_an_edit_beats_a_delete(self):
        edit, gone = [login(1, "Base", password="x")], [login(1, "Base", deleted=9)]
        for sides in ((edit, gone), (gone, edit), (edit, []), ([], edit)):
            self.assertEqual(merge_logins(*sides, BASE), (edit, 0))

    def test_a_purge_wins_over_no_change(self):
        self.assertEqual(merge_logins([], BASE, BASE), ([], 0))
        self.assertEqual(merge_logins(BASE, [], BASE), ([], 0))

    def test_without_a_last_copy_nothing_is_dropped(self):
        result = merge_logins([login(1, "Here")], [login(2, "Other"), login(1, "There")], None)
        self.assertEqual(titles(result), (["Here", "There (conflict copy)", "Other"], 1))

    def test_order_changes(self):
        base = [login(1, "One"), login(2, "Two")]
        for sides in ((base[::-1], base), (base, base[::-1])):
            self.assertEqual(merge_logins(*sides, base)[0], base[::-1])

    def test_folders(self):
        def f(name, logins=BASE, deleted=False):
            return Folder(name, logins, deleted)
        self.assertEqual(merge_folder(f("Two"), f("One"), f("One")).name, "Two")
        self.assertEqual(merge_folder(f("One"), f("Three"), f("One")).name, "Three")
        both = merge_folder(f("Two"), f("Three"), f("One"))
        self.assertEqual((both.name, both.conflicts), ("Two", 1))
        self.assertTrue(merge_folder(f("One", deleted=True), f("One"), f("One")).deleted)
        self.assertFalse(merge_folder(f("One", deleted=True), f("One", [login(1, "Edit")]), f("One")).deleted)
        self.assertFalse(merge_folder(f("One", [login(1, "Edit")]), f("One", deleted=True), f("One")).deleted)
