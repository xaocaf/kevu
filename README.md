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

```bash
git clone https://github.com/xaocaf/kevu.git
```

1. use the [offline](offline) or [online](online) version on its own. nothing else is needed.
2. for sync, deploy the [worker](worker) to your own cloudflare account (the free plan is enough). put your website's address in its `ALLOWED_ORIGINS` first.
3. give the worker's address to the apps: `NEXT_PUBLIC_SYNC_URL` when building the online version, **settings, cloud sync** in the offline version.
4. turn on sync on one device and save the phrase it shows. on the others choose **restore**, or **connect** if they already have a vault.

## docs

| document | about |
|---|---|
| [`docs/FORMAT.md`](docs/FORMAT.md) | the encrypted vault file |
| [`docs/SYNC.md`](docs/SYNC.md) | the sync phrase, keys, api and merging |
| [`docs/SECURITY.md`](docs/SECURITY.md) | what sync protects and what it does not |
| [`test-vectors/`](test-vectors) | shared fixtures, made with throwaway passwords |

## contributing

branches, commit prefixes and the rules for changing the file format are in [`CONTRIBUTING.md`](CONTRIBUTING.md).

## license

MIT, see [`LICENSE`](LICENSE). use it, change it, share it.

## author

[@xaocaf](https://xaocaf.github.io)
