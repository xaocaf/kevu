# kevu offline

a local password manager. one master password opens everything. nothing leaves your computer unless you turn on sync.

## run

```bash
python3 -m venv env
env/bin/pip install -r requirements.txt
env/bin/python main.py
```

the vault lives in `saved_files/` until you pick another folder in settings.

## sync (optional)

off until you turn it on. while it is off, the app makes no network requests.

1. deploy the [worker](../worker), or use the address of one you trust.
2. in settings, under **cloud sync**, choose **turn on** and enter that address, like `https://kevu-sync.<you>.workers.dev`. it is remembered.
3. save the sync phrase it shows. it is shown once and opens your vault on another device, together with your master password.

on another computer choose **restore** at first run. if it already has a vault, use **connect** in settings and both are merged. changes sync by themselves while the vault is unlocked.

- each folder is encrypted again before it is sent, so folder names stay private too. see [`docs/SECURITY.md`](../docs/SECURITY.md).
- the first sync copies your files to `.backups/` before anything is merged.
- a folder deleted in kevu is moved to the trash on your other devices. a file that disappears any other way comes back from the cloud.
- a folder that still has its own password stays on this computer.
- sync needs a master password of 12 characters or more.
- the connection is kept in `~/.config/kevu/sync/`, encrypted with your master password. the sync phrase is not stored.

## how it stays secure

- every folder is its own file, encrypted with aes-256-gcm. the key comes from your master password using argon2id (256 mb, 4 passes), with a random salt and nonce per save.
- the file header is authenticated, so any change to the file or a wrong password fails to open instead of giving bad data.
- no master password is stored anywhere. forget it and the data cannot be recovered.
- minimum master password length is 8 characters.
- saves are checked by decrypting them again first, then written atomically so a crash cannot corrupt a vault.
- the vault locks itself after 1, 5 or 15 idle minutes and wipes decrypted data from memory.
- apart from sync, the app runs fully offline. it serves its ui only to its own window, every request needs a per-session token, and a strict content security policy blocks outside scripts and connections.
- file and folder names are validated so nothing can escape the vault folder.
- vaults saved by older builds still open. they are backed up and upgraded to the current file format the first time you unlock.

## tests

```bash
env/bin/python -m unittest discover -s tests -t .
```

they check the file format against `../test-vectors/`, the vault logic (folders, items, trash, master password, upgrades) and sync with a pretend cloud. they use temporary folders, never your vault. `../worker` tests this version and the online one together.

## structure

```
main.py            entry point, flask routes, window setup
core/crypto.py     encryption and the vault file format
core/store.py      folders, items, trash, auto-lock
core/envelope.py   sync phrase, keys and encrypted cloud files
core/cloud.py      client for the sync api
core/merge.py      three-way merge
core/sync.py       connecting, syncing, restoring
gui/               html, css, js
```

## author

[@xaocaf](https://xaocaf.github.io)
