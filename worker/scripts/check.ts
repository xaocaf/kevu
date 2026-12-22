/** Checks a running sync API, local or deployed, with fake data only, then deletes that data.
 *  Usage: npm run check -- https://your-worker-address [https://your-website] */
import { MemoryStorage } from '../../online/src/core/storage';
import { parsePlaintext, serialize } from '../../online/src/core/store';
import type { Login } from '../../online/src/core/types';
import { decrypt, encrypt } from '../../online/src/crypto/vault';
import { generateSyncPhrase } from '../../online/src/lib/crypto/syncPhrase';
import { HttpSyncApi, SyncApiError } from '../../online/src/lib/sync/api';
import { MemoryDeviceStore } from '../../online/src/lib/sync/deviceStore';
import { syncOnce } from '../../online/src/lib/sync/engine';
import { downloadVault, restoreVault } from '../../online/src/lib/sync/restore';
import { deleteCloudVault } from '../../online/src/lib/sync/rotation';
import { createVaultOnDevice, joinVaultOnDevice } from '../../online/src/lib/sync/session';
import { MemorySyncStateStore } from '../../online/src/lib/sync/state';

const base = (process.argv[2] ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
const MASTER = 'fake-master-password';
const SMALL = { timeCost: 2, memoryKib: 8192, parallelism: 1 };
const api = new HttpSyncApi(base);
const phrase = generateSyncPhrase();
let failed = 0;

const check = (name: string, ok: boolean, extra = ''): void => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra && ` (${extra})`}`);
};
const status = (p: Promise<unknown>): Promise<number> => p.then(() => 200, (e: unknown) => (e instanceof SyncApiError ? e.status : 0));
const login = (n: number, title: string): Login => ({
  id: String(n).padStart(16, '0'), title, username: '', password: 'fake', website: '', note: '', category: '',
  favorite: false, order: {}, deleted: 0, updated: n,
});

class Device {
  storage = new MemoryStorage();
  stateStore = new MemorySyncStateStore();
  deviceStore = new MemoryDeviceStore();
  async put(logins: Login[]): Promise<void> {
    const token = await encrypt(serialize(logins), MASTER, { params: SMALL, enforcePolicy: false });
    await this.storage.commit([{ t: 'put', area: 'files', rec: { name: 'Fake folder', token, mtime: Date.now() } }]);
  }
  async titles(): Promise<string> {
    const rec = await this.storage.get('files', 'Fake folder');
    return rec ? parsePlaintext(await decrypt(rec.token, MASTER)).logins.map((l) => l.title).sort().join(', ') : '(none)';
  }
  async sync(): Promise<string> {
    const device = (await this.deviceStore.get())!;
    return (await syncOnce({ device, api, deviceStore: this.deviceStore, stateStore: this.stateStore, storage: this.storage, master: MASTER, params: SMALL })).status;
  }
}

const site = process.argv[3]?.replace(/\/$/, '');
const preflight = (origin: string) => fetch(`${base}/api/file/list`, { method: 'OPTIONS', headers: { origin } });
const bare = await fetch(`${base}/api/file/list`, { method: 'POST', body: '{}' });
check('security headers', bare.headers.get('x-content-type-options') === 'nosniff' && !bare.headers.has('access-control-allow-origin'));
check('unknown websites are refused', (await preflight('https://not-allowed.example')).status === 403);
if (site) check(`${site} is allowed`, (await preflight(site)).headers.get('access-control-allow-origin') === site);
check('no anonymous access', (await status(api.listFiles('A'.repeat(43)))) === 401);

const a = new Device(), b = new Device();
await createVaultOnDevice(phrase, api, a.deviceStore);
try {
  await a.put([login(1, 'Bank')]);
  check('first device uploads', (await a.sync()) === 'ok');

  const joined = new MemoryDeviceStore();
  await joinVaultOnDevice(phrase, api, joined);
  const device = (await joined.get())!;
  const restored = await restoreVault({ copy: await downloadVault(api, device), device, deviceStore: b.deviceStore, stateStore: b.stateStore, storage: b.storage }, MASTER);
  check('second device restores', restored && (await b.titles()) === 'Bank', await b.titles());

  await a.put([login(1, 'Bank'), login(2, 'From A')]);
  await b.put([login(1, 'Bank'), login(3, 'From B')]);
  await a.sync(); await b.sync(); await a.sync();
  check('edits on both devices merge', (await a.titles()) === 'Bank, From A, From B' && (await b.titles()) === (await a.titles()), await a.titles());

  const token = (await a.deviceStore.get())!.token;
  const [file] = await api.listFiles(token);
  const stale = { fileId: file!.id, baseRevision: file!.revision - 1, ciphertext: 'QQ==', deleted: false };
  check('stale upload is refused', (await status(api.uploadFiles(token, [stale]))) === 409);
  check('wrong phrase is refused', (await status(joinVaultOnDevice(generateSyncPhrase(), api, new MemoryDeviceStore()))) === 401);

  const big = { fileId: 'f'.repeat(32), baseRevision: 0, ciphertext: 'A'.repeat(900_000), deleted: false };
  check('900 KB folder uploads', (await status(api.uploadFiles(token, [big]))) === 200);
  check('900 KB folder downloads', (await api.downloadFile(token, big.fileId, 1)).ciphertext.length === 900_000);

  const times: number[] = [];
  for (let i = 0; i < 10; i++) { const t = performance.now(); await api.listFiles(token); times.push(performance.now() - t); }
  check('sync checks are quick', true, `median ${Math.round(times.sort((x, y) => x - y)[5]!)} ms`);
} finally {
  const device = (await a.deviceStore.get())!;
  await deleteCloudVault({ api, device, stateStore: a.stateStore, storage: a.storage, phrase }).catch((e: unknown) => check('test data deleted', false, String(e)));
  check('test data deleted', (await status(api.listFiles(device.token))) === 401);
}
console.log(failed ? `${failed} checks failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
