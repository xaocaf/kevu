# test vectors

fixtures for the kevu file format (`docs/FORMAT.md`), and for sync, shared by the offline and online tests.

**every password in this folder is a public throwaway value. the vaults protect nothing. never put a real vault here.**

- `vaults/` encrypted files. `manifest.json` lists each one with its password, the exact plaintext it must decrypt to, and what it must parse to.
- `manifest.json` `vaults` must all decrypt. `invalid` must all be refused: `corrupt` for a bad file, `wrong_password` for a file that fails authentication.
- `sync.json` a throwaway sync phrase, the keys it gives and envelopes both versions must open (`docs/SYNC.md`).
- `tools/generate.py` rebuilds the files. only run it when the format changes, because the committed files are the fixtures.
- `tools/cross.py` is the Python half of `online/scripts/cross-test.sh`.

run the tests:

```bash
(cd offline && env/bin/python -m unittest discover -s tests -t .)   # offline
(cd online && npm test)                                              # online
online/scripts/cross-test.sh                                         # python <-> typescript
(cd worker && npm test)                                              # sync api, both versions together
```
