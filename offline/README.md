# kevu offline

a local password manager. one master password opens everything. nothing leaves your computer.

## run

```bash
python3 -m venv env
env/bin/pip install -r requirements.txt
env/bin/python main.py
```

the vault lives in `saved_files/` until you pick another folder in settings.

## how it stays secure

- every folder is its own file, encrypted with aes-256-gcm. the key comes from your master password using argon2id (256 mb, 4 passes), with a random salt and nonce per save.
- the file header is authenticated, so any change to the file or a wrong password fails to open instead of giving bad data.
- no master password is stored anywhere. forget it and the data cannot be recovered.
- minimum master password length is 8 characters.
- saves are checked by decrypting them again first, then written atomically so a crash cannot corrupt a vault.
- the vault locks itself after 1, 5 or 15 idle minutes and wipes decrypted data from memory.
- the app runs fully offline. it serves its ui only to its own window, every request needs a per-session token, and a strict content security policy blocks outside scripts and connections.
- file and folder names are validated so nothing can escape the vault folder.
- vaults saved by older builds still open. they are backed up and upgraded to the current file format the first time you unlock.

## tests

```bash
env/bin/python -m unittest discover -s tests -t .
```

they check the file format against `../test-vectors/` and the vault logic (folders, items, trash, master password, upgrades).

## structure

```
main.py          entry point, flask routes, window setup
core/crypto.py   encryption and the vault file format
core/store.py    folders, items, trash, auto-lock
gui/             html, css, js
```

## author

[@xaocaf](https://xaocaf.github.io)
