# kevu online

the web version of kevu. everything runs in your browser. the server only hands out static files.

## how it stays secure

- encryption, decryption and key derivation happen in the browser. argon2id runs in a web worker (wasm), aes-256-gcm uses the web crypto api.
- no master password, key or plaintext is ever sent anywhere. there are no api routes and no server code.
- your vault is kept as encrypted files in this browser's indexeddb. nothing is stored unencrypted. only the theme, lock timer and list order are saved as plain settings.
- the master password and decrypted items exist in memory only while the vault is unlocked, then are dropped on lock.
- strict content security policy: no inline scripts, no third-party scripts, no analytics, no external fonts or cdns, no outside connections.
- the file format is the same as the offline version, so vaults move between the two.

## run

needs node 22.

```bash
npm install
npm run dev
```

## check

```bash
npm run typecheck
npm run lint
npm run build
```

`npm run preview` serves the built app with the same security headers as production.

## deploy on vercel

1. push the repo and import it in vercel.
2. set **root directory** to `online`.
3. leave the framework as vite. build command `npm run build`, output `dist` (both are in `vercel.json`).
4. deploy. the security headers come from `vercel.json`.

## differences from offline

- vault files live in the browser, not in a folder you choose. use **export** to save a folder as a file and **add a kevu file** to bring one in.
- clearing site data deletes the vault. export a copy first.
- folders are unlocked one after another, so unlocking many folders takes a few seconds each.
- opening the vault in a second tab locks the first one, so the tabs never overwrite each other.
- files that ask for more than 1 gb of memory to unlock are refused, because a browser tab cannot give that much.
