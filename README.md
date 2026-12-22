# kevu

<img src="offline/gui/static/kevu-mark.svg" width="56" alt="kevu">

a password manager in two versions that share one encrypted file format, with optional encrypted sync between them.

| version | what it is | folder |
|---|---|---|
| offline | desktop app (python + qt window). vaults are files on your disk. | [`offline/`](offline) |
| online | web app (typescript, deployable on vercel). everything is encrypted in your browser. | [`online/`](online) |
| worker | optional sync api (cloudflare worker and d1). it only ever holds encrypted data. | [`worker/`](worker) |

a vault made by one version opens in the other. the format is described in [`docs/FORMAT.md`](docs/FORMAT.md) and checked against the shared fixtures in [`test-vectors/`](test-vectors).

## security in short

- aes-256-gcm with a key from argon2id (256 mb, 4 passes) and a random salt and nonce per save.
- no master password is stored anywhere. forget it and the data cannot be recovered.
- encryption and decryption happen only on your device. no password, key or plaintext is ever sent to a server.
- sync is off until you turn it on. it sends encrypted files only, and needs both a sync phrase and the master password to read them back. details in [`docs/SECURITY.md`](docs/SECURITY.md).

see each version's readme for details.

## set up

1. use the [offline](offline) or [online](online) version on its own. nothing else is needed.
2. for sync, deploy the [worker](worker) to your own cloudflare account (the free plan is enough) and give its address to the apps.

## contributing

branches, commit prefixes and the rules for changing the file format are in [`CONTRIBUTING.md`](CONTRIBUTING.md).

## license

MIT, see [`LICENSE`](LICENSE). use it, change it, share it.

## author

[@xaocaf](https://xaocaf.github.io)
