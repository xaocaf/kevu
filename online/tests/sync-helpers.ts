/** Fake cloud and devices for sync tests. Fake data only. */
import { parsePlaintext, serialize } from '../src/core/store';
import { MemoryStorage } from '../src/core/storage';
import type { Login } from '../src/core/types';
import { decrypt, encrypt } from '../src/crypto/vault';
import { generateSyncPhrase } from '../src/lib/crypto/syncPhrase';
import { SyncApiError, type CloudFileVersion, type SyncApi } from '../src/lib/sync/api';
import { MemoryDeviceStore } from '../src/lib/sync/deviceStore';
import { syncOnce, type SyncOptions } from '../src/lib/sync/engine';
import { createVaultOnDevice, joinVaultOnDevice } from '../src/lib/sync/session';
import { MemorySyncStateStore } from '../src/lib/sync/state';

export const MASTER = 'fake-master-password';
export const SMALL = { timeCost: 2, memoryKib: 8192, parallelism: 1 } as const;

export const login = (id: string, title: string, extra: Partial<Login> = {}): Login => ({
  id: id.padStart(16, '0'), title, username: '', password: '', website: '', note: '', category: '',
  favorite: false, order: {}, deleted: 0, updated: 1, ...extra,
});
export const seal = (logins: Login[], master = MASTER) => encrypt(serialize(logins), master, { params: SMALL, enforcePolicy: false });

/** In-memory cloud with the server's compare-and-swap rules. */
export class FakeCloud implements SyncApi {
  vaults = new Map<string, Map<string, CloudFileVersion[]>>();
  private tokens = new Map<string, string>();
  uploads = 0;
  beforeUpload: (() => Promise<void>) | null = null;

  private vault(token: string) {
    const v = this.vaults.get(this.tokens.get(token) ?? '');
    if (!v) throw new SyncApiError(401, 'Not authorized.');
    return v;
  }
  async createVault(id: string) { this.vaults.set(id, new Map()); }
  async joinVault(id: string) {
    if (!this.vaults.has(id)) throw new SyncApiError(401, 'Not authorized.');
    const token = `t${this.tokens.size}`;
    this.tokens.set(token, id);
    return token;
  }
  async listDevices() { return []; }
  async revokeDevice() {}
  async listFiles(token: string) {
    return [...this.vault(token)].map(([id, v]) => ({ id, revision: v.at(-1)!.revision, updatedAt: '' }));
  }
  async downloadFile(token: string, id: string, revision: number) {
    const found = this.vault(token).get(id)?.find((v) => v.revision === revision);
    if (!found) throw new SyncApiError(404, 'Not found.');
    return found;
  }
  async uploadFiles(token: string, files: Array<{ fileId: string; baseRevision: number; ciphertext: string; deleted: boolean }>) {
    const hook = this.beforeUpload;
    this.beforeUpload = null;
    await hook?.();
    const vault = this.vault(token);
    for (const f of files) if ((vault.get(f.fileId)?.at(-1)?.revision ?? 0) !== f.baseRevision) throw new SyncApiError(409, 'Revision conflict.');
    for (const f of files) {
      vault.set(f.fileId, [...(vault.get(f.fileId) ?? []), { revision: f.baseRevision + 1, ciphertext: f.ciphertext, deleted: f.deleted }]);
      this.uploads++;
    }
    return {};
  }
  async purgeHistory(token: string) { const v = this.vault(token); for (const [id, list] of v) v.set(id, list.slice(-1)); }
  async deleteVault(_token: string, id: string) { this.vaults.delete(id); }
}

export class Device {
  storage = new MemoryStorage();
  stateStore = new MemorySyncStateStore();
  deviceStore = new MemoryDeviceStore();
  master = MASTER;
  constructor(readonly api: FakeCloud) {}

  async put(name: string, logins: Login[]) {
    await this.storage.commit([{ t: 'put', area: 'files', rec: { name, token: await seal(logins, this.master), mtime: 1 } }]);
  }
  async rename(from: string, to: string) {
    const rec = (await this.storage.get('files', from))!;
    await this.storage.commit([{ t: 'del', area: 'files', name: from }, { t: 'put', area: 'files', rec: { ...rec, name: to } }]);
  }
  async trash(name: string) {
    const rec = (await this.storage.get('files', name))!;
    await this.storage.commit([{ t: 'del', area: 'files', name }, { t: 'put', area: 'trash', rec }]);
  }
  async show(area: 'files' | 'trash' = 'files') {
    const out: Record<string, string[]> = {};
    for (const r of await this.storage.list(area)) out[r.name] = parsePlaintext(await decrypt(r.token, this.master)).logins.map((l) => l.title);
    return out;
  }
  async sync(extra: Partial<SyncOptions> = {}) {
    return syncOnce({
      device: (await this.deviceStore.get())!, api: this.api, deviceStore: this.deviceStore,
      stateStore: this.stateStore, storage: this.storage, master: this.master, params: SMALL, ...extra,
    });
  }
}

export async function pair() {
  const api = new FakeCloud();
  const phrase = generateSyncPhrase();
  const a = new Device(api), b = new Device(api);
  await createVaultOnDevice(phrase, api, a.deviceStore);
  await joinVaultOnDevice(phrase, api, b.deviceStore);
  return { api, phrase, a, b };
}
