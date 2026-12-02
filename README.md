# kevu

<img src="offline/gui/static/kevu-mark.svg" width="56" alt="kevu">

a password manager in two versions that share one encrypted file format.

| version | what it is | folder |
|---|---|---|
| offline | desktop app (python + qt window). vaults are files on your disk. | [`offline/`](offline) |
| online | web app (typescript, deployable on vercel). everything is encrypted in your browser. | [`online/`](online) |

a vault made by one version opens in the other. the format is described in [`docs/FORMAT.md`](docs/FORMAT.md) and checked against the shared fixtures in [`test-vectors/`](test-vectors).

## security in short

- aes-256-gcm with a key from argon2id (256 mb, 4 passes) and a random salt and nonce per save.
- no master password is stored anywhere. forget it and the data cannot be recovered.
- encryption and decryption happen only on your device. the online version never sends a password, key or plaintext to a server.

see each version's readme for details.

## contributing

branches, commit prefixes and the rules for changing the file format are in [`CONTRIBUTING.md`](CONTRIBUTING.md).

## license

MIT, see [`LICENSE`](LICENSE). use it, change it, share it.

## author

[@xaocaf](https://xaocaf.github.io)
