import json
import os
import re
import unittest

from core import envelope

PATH = os.path.join(os.path.dirname(__file__), "..", "..", "test-vectors", "sync.json")
with open(PATH, encoding="utf-8") as fh:
    VECTORS = json.load(fh)


class SharedVectors(unittest.TestCase):
    def test_keys_match_the_online_version(self):
        for phrase in (VECTORS["phrase"], " " + VECTORS["phrase"].lower().replace("-", " ") + "\n"):
            keys = envelope.derive_keys(phrase)
            self.assertEqual(keys.vault_id, VECTORS["vaultId"])
            self.assertEqual(keys.access_secret, VECTORS["accessSecret"])
            self.assertEqual(keys.wrap_key.hex(), VECTORS["wrapKey"])

    def test_envelopes_open_and_are_bound_to_their_place(self):
        key, vault = bytes.fromhex(VECTORS["wrapKey"]), VECTORS["vaultId"]
        for v in VECTORS["envelopes"]:
            self.assertEqual(envelope.open_envelope(key, vault, v["fileId"], v["revision"], v["envelope"]), v["item"])
            for args in ((vault, v["fileId"], v["revision"] + 1), (vault, "cd" * 16, v["revision"]), ("ef" * 16, v["fileId"], v["revision"])):
                with self.assertRaises(envelope.EnvelopeError):
                    envelope.open_envelope(key, *args, v["envelope"])


class Envelope(unittest.TestCase):
    def test_round_trip_uses_a_new_nonce(self):
        key, vault = bytes.fromhex(VECTORS["wrapKey"]), VECTORS["vaultId"]
        item = VECTORS["envelopes"][1]["item"]
        a, b = (envelope.seal(key, vault, "ab" * 16, 3, **item) for _ in range(2))
        self.assertNotEqual(a, b)
        self.assertEqual(envelope.open_envelope(key, vault, "ab" * 16, 3, a), item)
        for bad in ("", "????", a[:40], a[:-4] + "AAAA", None):
            with self.assertRaises(envelope.EnvelopeError):
                envelope.open_envelope(key, vault, "ab" * 16, 3, bad)
        with self.assertRaises(envelope.EnvelopeError):
            envelope.seal(key, vault, "ab" * 16, 3, "x", "plain text", False)

    def test_phrases(self):
        self.assertRegex(envelope.new_phrase(), re.compile(r"^([0-9A-F]{4}-){7}[0-9A-F]{4}$"))
        for bad in ("", "1234", "G" * 32, None):
            with self.assertRaises(envelope.BadPhrase):
                envelope.derive_keys(bad)
