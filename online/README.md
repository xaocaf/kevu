# kevu online

the web version of kevu, built with next.js (app router) and typescript. it is exported as static files. optional sync uses the separate api in [`worker/`](../worker).

## how it stays secure

- encryption, decryption and key derivation happen in the browser. argon2id runs in a web worker (wasm), aes-256-gcm uses the web crypto api.
- no master password, key or plaintext is ever sent anywhere. with sync off, nothing is sent at all.
- your vault is kept as encrypted files in this browser's indexeddb. nothing is stored unencrypted. only the theme, lock timer and list order are saved as plain settings. with sync on, the browser also keeps a device token, folder names and a key that scripts can use but not read out. the sync phrase is not stored.
- the master password and decrypted items exist in memory only while the vault is unlocked, then are dropped on lock.
- strict content security policy: no third-party scripts, no analytics, no external fonts or cdns. the only outside address a page may reach is your own sync api, if you set one. next.js writes a few small inline scripts into each page, and the build allows exactly those by their sha-256 hash (`scripts/postbuild.mjs`), not "any inline script".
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

## sync

sync is hidden until the site is built with the address of your [worker](../worker):

```bash
NEXT_PUBLIC_SYNC_URL=https://kevu-sync.<you>.workers.dev npm run build
```

for local work, run `npm run dev` in `../worker` and put `NEXT_PUBLIC_SYNC_URL=http://localhost:8787` in `.env.local`. on the first screen choose **restore** to open a vault from its sync phrase. later, sync is under settings.

## deploy on vercel

1. push the repo and import it in vercel.
2. set **root directory** to `online`.
3. keep the framework as next.js. `vercel.json` sets the build command to `npm run build` and the output to `.next`, where vercel's next.js support looks for it. leave both as they are: the build command also adds the content security policy. the static site itself is written to `out`.
4. for sync, add the environment variable `NEXT_PUBLIC_SYNC_URL` with your worker's address, and put this site's address in the worker's `ALLOWED_ORIGINS`.
5. deploy. the security headers come from `vercel.json`. after changing the variable, deploy again.

## if you see a blank page

- open it from `http://localhost:3000` (dev), `http://localhost:4173` (preview) or your https address. do not double-click `out/index.html`.
- screens fade in with css animations. if a browser stops advancing animations (a hidden or throttled tab), kevu notices and finishes them, so the page can't stay invisible.
- a browser with site data blocked or in private mode may not allow the storage kevu needs. kevu shows a message when it can't start.

## differences from offline

- vault files live in the browser, not in a folder you choose. use **export** to save a folder as a file and **import** to bring one in.
- clearing site data deletes the vault. export a copy or turn on sync first.
- folders are unlocked one after another, so unlocking many folders takes a few seconds each.
- opening the vault in a second tab locks the first one, so the tabs never overwrite each other.
- files that ask for more than 1 gb of memory to unlock are refused, because a browser tab cannot give that much.
