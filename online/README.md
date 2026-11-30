# kevu online

the web version of kevu, built with next.js (app router) and typescript. it is exported as static files, so there is no server code at all.

## how it stays secure

- encryption, decryption and key derivation happen in the browser. argon2id runs in a web worker (wasm), aes-256-gcm uses the web crypto api.
- no master password, key or plaintext is ever sent anywhere. there are no api routes and no server code.
- your vault is kept as encrypted files in this browser's indexeddb. nothing is stored unencrypted. only the theme, lock timer and list order are saved as plain settings.
- the master password and decrypted items exist in memory only while the vault is unlocked, then are dropped on lock.
- strict content security policy: no third-party scripts, no analytics, no external fonts or cdns, no outside connections. next.js writes a few small inline scripts into each page, and the build allows exactly those by their sha-256 hash (`scripts/postbuild.mjs`), not "any inline script".
- the file format is the same as the offline version, so vaults move between the two (`../docs/FORMAT.md`).

## run

needs node 22.

```bash
npm install
npm run dev
```

open http://localhost:3000. use `localhost` or an https address: browsers turn off encryption on any other plain http address, and on files opened from disk. kevu shows a message in that case.

## build and check

```bash
npm run build      # lint, type check, next build, then adds the content security policy
npm run preview    # serves the build on http://localhost:4173 with the production headers
npm run typecheck
npm run lint
npm test
npm run test:cross # python <-> typescript (needs the offline virtualenv)
```

## deploy on vercel

1. push the repo and import it in vercel.
2. set **root directory** to `online`.
3. keep the framework as next.js. `vercel.json` sets the build command to `npm run build` and the output to `out`. do not change the build command, because it adds the content security policy.
4. deploy. the security headers come from `vercel.json`.

## if you see a blank page

- open it from `http://localhost:3000` (dev), `http://localhost:4173` (preview) or your https address. do not double-click `out/index.html`.
- screens fade in with css animations. if a browser stops advancing animations (a hidden or throttled tab), kevu notices and finishes them, so the page can't stay invisible.
- a browser with site data blocked or in private mode may not allow the storage kevu needs. kevu shows a message when it can't start.

## differences from offline

- vault files live in the browser, not in a folder you choose. use **export** to save a folder as a file and **add a kevu file** to bring one in.
- clearing site data deletes the vault. export a copy first.
- folders are unlocked one after another, so unlocking many folders takes a few seconds each.
- opening the vault in a second tab locks the first one, so the tabs never overwrite each other.
- files that ask for more than 1 gb of memory to unlock are refused, because a browser tab cannot give that much.
