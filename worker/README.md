# kevu worker

the sync api, a small cloudflare worker with a d1 database. the online and offline versions both use it. it stores ciphertext and hashes only. see [`docs/SYNC.md`](../docs/SYNC.md) for the protocol and [`docs/SECURITY.md`](../docs/SECURITY.md) for what it can and cannot see.

you only need it for sync. both apps work without it.

## set up

needs node 22 and a free cloudflare account with a workers.dev subdomain (cloudflare dashboard, workers & pages).

1. put your website's address in `ALLOWED_ORIGINS` in `wrangler.jsonc`, without a trailing slash. several are separated by commas. skip this if you only use the offline version.
2. deploy. this creates the `KEVU_D1_DB` database when your account has none, then its tables.

   ```bash
   npm install
   npx wrangler login
   npm run deploy
   ```

3. wrangler prints the address, like `https://kevu-sync.<you>.workers.dev`. check it with fake data, which is deleted afterwards:

   ```bash
   (cd ../online && npm install)
   npm run check -- https://kevu-sync.<you>.workers.dev https://your-website
   ```

4. use the address: as `NEXT_PUBLIC_SYNC_URL` for the online version, and under settings in the offline version.

wrangler may write a `database_id` into `wrangler.jsonc`. it is not a secret, but it only fits your account, so leave it out of shared commits.

## develop

```bash
npm run dev        # http://localhost:8787 with a local database, nothing in the cloud
npm run typecheck
npm test           # needs `npm install` in ../online too. with ../offline/env it also tests the desktop app
```

schema changes are new files in `migrations/`. never edit one that is already deployed.

## limits

the defaults in `wrangler.jsonc` fit the free plan. going over a free limit pauses sync until 00:00 utc and is never billed.

| | free plan | here |
|---|---|---|
| rows written | 100,000 a day | at most 5 per saved folder |
| rows read | 5 million a day | about one per folder for each check |
| storage | 500 mb per database | uploads stop at 450 mb, or 25 mb per vault |
| requests | 100,000 a day | 300 a minute per client, 500 uploads a day per vault |

anyone who knows the address can create a vault, up to 200 a day in total. on a paid plan, raise the values in `vars`.

## structure

```
src/index.ts      entry point: headers, allowed websites, rate limits
src/api.ts        the api: checks each request
src/db.ts         d1 storage
src/clientKey.ts  groups requests from one client
migrations/       database tables
scripts/check.ts  checks a running worker with fake data
```
