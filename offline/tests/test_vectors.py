import base64
import json
import os
import unittest

from core import crypto, store

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "test-vectors"))
FAST = dict(time_cost=1, memory_cost_kib=64, parallelism=1)

with open(os.path.join(ROOT, "manifest.json"), encoding="utf-8") as fh:
    MANIFEST = json.load(fh)


def read(name):
    with open(os.path.join(ROOT, name), encoding="utf-8", newline="") as fh:
        return fh.read()


class ValidVectors(unittest.TestCase):
    def test_every_vector_decrypts_to_the_exact_plaintext(self):
        for v in MANIFEST["vaults"]:
            with self.subTest(v["file"]):
                token = read(v["file"])
                self.assertTrue(crypto.is_vault_file(os.path.join(ROOT, v["file"])))
                self.assertEqual(crypto.is_legacy_file(os.path.join(ROOT, v["file"])), v["magic"] == "LUVLT1")
                self.assertEqual(crypto.decrypt(token, v["password"]), v["plaintext"])

    def test_every_vector_parses_to_the_expected_items(self):
        for v in MANIFEST["vaults"]:
            with self.subTest(v["file"]):
                logins, kind = store.parse_plaintext(v["plaintext"])
                self.assertEqual(kind, v["kind"])
                self.assertEqual(len(logins), len(v["logins"]))
                for got, want in zip(logins, v["logins"]):
                    for key, value in want.items():
                        self.assertEqual(got[key], value, key)

    def test_re_encryption_round_trips_and_a_wrong_password_is_refused(self):
        for v in MANIFEST["vaults"]:
            if v["params"]["m"] > 1024:
                continue
            with self.subTest(v["file"]):
                again = crypto.encrypt(v["plaintext"], v["password"], enforce_policy=False, verify=True, **FAST)
                self.assertEqual(crypto.decrypt(again, v["password"]), v["plaintext"])
                with self.assertRaises(crypto.WrongPassword):
                    crypto.decrypt(read(v["file"]), MANIFEST["wrongPassword"])


class InvalidVectors(unittest.TestCase):
    def test_every_invalid_vector_is_refused_the_right_way(self):
        for v in MANIFEST["invalid"]:
            with self.subTest(v["file"], note=v["note"]):
                want = crypto.CorruptVault if v["error"] == "corrupt" else crypto.WrongPassword
                with self.assertRaises(want):
                    crypto.decrypt(read(v["file"]), v["password"])


class FormatDetails(unittest.TestCase):
    def test_layout(self):
        token = crypto.encrypt('{"kevu":1,"logins":[]}', "longpassword", **FAST)
        lines = token.split("\n")
        self.assertFalse(token.endswith("\n"))
        for line in lines[:-1]:
            self.assertEqual(len(line), 76)
        blob = base64.b64decode("".join(lines))
        self.assertEqual(blob[:6], b"KEVUV1")
        self.assertEqual(list(blob[6:8]), [1, 1])
        self.assertEqual(len(blob), 45 + len('{"kevu":1,"logins":[]}') + 16)

    def test_fresh_salt_and_nonce_every_save(self):
        a = crypto.encrypt("x", "longpassword", **FAST)
        b = crypto.encrypt("x", "longpassword", **FAST)
        self.assertNotEqual(a, b)

    def test_minimum_password_length_counts_code_points(self):
        with self.assertRaises(crypto.WeakPassword):
            crypto.encrypt("x", "short", **FAST)
        self.assertIsInstance(crypto.encrypt("x", "😀" * 8, **FAST), str)


if __name__ == "__main__":
    unittest.main()
