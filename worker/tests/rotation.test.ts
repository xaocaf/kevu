import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encrypt } from '../../online/src/crypto/vault';
import { serialize } from '../../online/src/core/store';
import { MemoryStorage } from '../../online/src/core/storage';
import type { Login } from '../../online/src/core/types';
import { deriveSyncKeys } from '../../online/src/lib/crypto/syncKdf';
import { syncPhraseToBytes } from '../../online/src/lib/crypto/syncPhrase';
import { HttpSyncApi, type SyncApi, type CloudUpload } from '../../online/src/lib/sync/api';
import { MemoryDeviceStore } from '../../online/src/lib/sync/deviceStore';
import { MemorySyncStateStore, acceptRevision, emptyState } from '../../online/src/lib/sync/state';
import { createVaultOnDevice } from '../../online/src/lib/sync/session';
import { canEnableSync, deleteCloudVault, rotateSyncVault, syncAfterMasterChange } from '../../online/src/lib/sync/rotation';
import type { CloudDb } from '../src/db';
import { startTarget, type Target } from './target';

const PHRASE = '0001-0203-0405-0607-0809-0A0B-0C0D-0E0F';
const MASTER = 'fake-master-password';
const SMALL = { timeCost: 2, memoryKib: 8192, parallelism: 1 } as const;
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

let db: CloudDb;
let api: HttpSyncApi;
let oldVaultId: string;

const login: Login = {
  id: '1', title: 'Fake Site', username: '', password: '', website: '', note: '', category: '',
  favorite: false, order: {}, deleted: 0, updated: 1,
};

async function storageWithFile(): Promise<MemoryStorage> {
  const storage = new MemoryStorage();
  await storage.commit([{ t: 'put', area: 'files', rec: {
    name: 'Fake Folder', token: await encrypt(serialize([login]), MASTER, { params: SMALL, enforcePolicy: false }), mtime: 1,
  } }]);
  return storage;
}

function flaky(fail: 'upload' | 'verify' | 'delete' | null): SyncApi {
  return {
    createVault: (...a) => api.createVault(...a),
    joinVault: (...a) => api.joinVault(...a),
    listDevices: (...a) => api.listDevices(...a),
    revokeDevice: (...a) => api.revokeDevice(...a),
    listFiles: async (...a) => { if (fail === 'verify') return []; return api.listFiles(...a); },
    downloadFile: (...a) => api.downloadFile(...a),
    uploadFiles: async (...a) => { if (fail === 'upload') throw new Error('offline'); return api.uploadFiles(...a); },
    purgeHistory: (...a) => api.purgeHistory(...a),
    deleteVault: async (...a) => { if (fail === 'delete') throw new Error('offline'); return api.deleteVault(...a); },
  };
}

describe('password change and rotation', () => {
  let target: Target;
  beforeAll(async () => {
    target = await startTarget();
    db = target.db;
    api = new HttpSyncApi(target.base);
    oldVaultId = (await createVaultOnDevice(PHRASE, api, new MemoryDeviceStore())).vaultId;
  });
  afterAll(() => target?.close());

  it('requires 12 characters to enable sync', () => {
    expect(canEnableSync('short')).toBe(false);
    expect(canEnableSync('12345678901')).toBe(false);
    expect(canEnableSync('123456789012')).toBe(true);
  });

  it('uploads all files in one batch and purges with the access secret', async () => {
    const keys = await deriveSyncKeys(syncPhraseToBytes(PHRASE));
    const device = { vaultId: toHex(keys.vaultId), token: 'fake-token', wrapKey: keys.wrapKey };
    const stateStore = new MemorySyncStateStore();
    const state = emptyState();
    const fileId = 'a'.repeat(32);
    acceptRevision(state, fileId, 1, 'cipher', 'Fake Folder');
    await stateStore.put(device.vaultId, state);
    const uploads: CloudUpload[] = [];
    const purges: string[] = [];
    const fake: SyncApi = {
      createVault: async () => {}, joinVault: async () => '', listDevices: async () => [],
      revokeDevice: async () => {}, listFiles: async () => [], downloadFile: async () => ({ revision: 1, ciphertext: '', deleted: false }),
      uploadFiles: async (_token, files) => { uploads.push(...files); return {}; },
      purgeHistory: async (_token, _vaultId, accessSecret) => { purges.push(accessSecret); },
      deleteVault: async () => {},
    };
    const status = await syncAfterMasterChange({ api: fake, device, stateStore, storage: await storageWithFile(), phrase: PHRASE });
    expect(status).toBe('ok');
    expect(uploads).toHaveLength(1);
    expect(uploads[0]).toMatchObject({ fileId, baseRevision: 1 });
    expect(purges[0]).toBe('048ca4141c0e9af1eeacda346bd309f2077f33e6f384abf3fc6dd3962491dc63');
  });

  it('does not purge when the upload is offline', async () => {
    const keys = await deriveSyncKeys(syncPhraseToBytes(PHRASE));
    const device = { vaultId: toHex(keys.vaultId), token: 'fake-token', wrapKey: keys.wrapKey };
    let purged = false;
    const stateStore = new MemorySyncStateStore();
    const state = emptyState();
    acceptRevision(state, 'a'.repeat(32), 1, 'cipher', 'Fake Folder');
    await stateStore.put(device.vaultId, state);
    const fake: SyncApi = {
      createVault: async () => {}, joinVault: async () => '', listDevices: async () => [],
      revokeDevice: async () => {}, listFiles: async () => [], downloadFile: async () => ({ revision: 1, ciphertext: '', deleted: false }),
      uploadFiles: async () => { throw new Error('offline'); },
      purgeHistory: async () => { purged = true; },
      deleteVault: async () => {},
    };
    expect(await syncAfterMasterChange({ api: fake, device, stateStore, storage: await storageWithFile(), phrase: PHRASE })).toBe('offline');
    expect(purged).toBe(false);
  });

  it('keeps the old vault when rotation fails before deletion', async () => {
    const keys = await deriveSyncKeys(syncPhraseToBytes(PHRASE));
    const device = { vaultId: oldVaultId, token: 'fake-token', wrapKey: keys.wrapKey };
    const joined = await api.joinVault(oldVaultId, toHex(keys.accessSecret));
    device.token = joined;
    for (const fail of ['upload', 'verify'] as const) {
      await expect(rotateSyncVault({
        api: flaky(fail), device, deviceStore: new MemoryDeviceStore(), stateStore: new MemorySyncStateStore(),
        storage: await storageWithFile(), phrase: PHRASE, master: MASTER,
      })).rejects.toThrow();
      expect(await db.getVault(oldVaultId)).not.toBeNull();
    }
    // Once this device has switched, the new phrase must be returned even if the old vault stays.
    const kept = await rotateSyncVault({
      api: flaky('delete'), device, deviceStore: new MemoryDeviceStore(), stateStore: new MemorySyncStateStore(),
      storage: await storageWithFile(), phrase: PHRASE, master: MASTER,
    });
    expect(kept.oldVaultDeleted).toBe(false);
    expect(await db.getVault(oldVaultId)).not.toBeNull();
    expect(await db.getVault(kept.vaultId)).not.toBeNull();
  });

  it('rotates after verification and then deletes the old vault', async () => {
    const keys = await deriveSyncKeys(syncPhraseToBytes(PHRASE));
    const device = { vaultId: oldVaultId, token: await api.joinVault(oldVaultId, toHex(keys.accessSecret)), wrapKey: keys.wrapKey };
    const deviceStore = new MemoryDeviceStore();
    const result = await rotateSyncVault({
      api, device, deviceStore, stateStore: new MemorySyncStateStore(),
      storage: await storageWithFile(), phrase: PHRASE, master: MASTER,
    });
    expect(result.vaultId).not.toBe(oldVaultId);
    expect(await db.getVault(oldVaultId)).toBeNull();
    expect((await deviceStore.get())?.vaultId).toBe(result.vaultId);
    const next = await deriveSyncKeys(syncPhraseToBytes(result.phrase));
    expect(typeof (await api.joinVault(result.vaultId, toHex(next.accessSecret)))).toBe('string');
    await expect(deleteCloudVault({
      api, device: (await deviceStore.get())!, stateStore: new MemorySyncStateStore(),
      storage: await storageWithFile(), phrase: PHRASE,
    })).rejects.toThrow();
    await deleteCloudVault({
      api, device: (await deviceStore.get())!, stateStore: new MemorySyncStateStore(),
      storage: await storageWithFile(), phrase: result.phrase,
    });
    expect(await db.getVault(result.vaultId)).toBeNull();
  });
});
