import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decrypt, encrypt } from '../../online/src/crypto/vault';
import { parsePlaintext, serialize } from '../../online/src/core/store';
import { MemoryStorage } from '../../online/src/core/storage';
import type { Login } from '../../online/src/core/types';
import { deriveSyncKeys } from '../../online/src/lib/crypto/syncKdf';
import { syncPhraseToBytes } from '../../online/src/lib/crypto/syncPhrase';
import { HttpSyncApi } from '../../online/src/lib/sync/api';
import { MemoryDeviceStore } from '../../online/src/lib/sync/deviceStore';
import { MemorySyncStateStore } from '../../online/src/lib/sync/state';
import { createVaultOnDevice, joinVaultOnDevice } from '../../online/src/lib/sync/session';
import { syncOnce } from '../../online/src/lib/sync/engine';
import { startTarget, type Target } from './target';

const PHRASE = '0001-0203-0405-0607-0809-0A0B-0C0D-0E0F';
const MASTER = 'fake-master-password';
const SMALL = { timeCost: 2, memoryKib: 8192, parallelism: 1 } as const;
const FOLDER = 'Fake Folder';
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

const login = (id: string, title: string): Login => ({
  id, title, username: '', password: '', website: '', note: '', category: '',
  favorite: false, order: {}, deleted: 0, updated: 1,
});

async function put(storage: MemoryStorage, logins: Login[]): Promise<void> {
  await storage.commit([{ t: 'put', area: 'files', rec: {
    name: FOLDER, token: await encrypt(serialize(logins), MASTER, { params: SMALL, enforcePolicy: false }), mtime: Date.now(),
  } }]);
}

async function read(storage: MemoryStorage): Promise<Login[]> {
  const rec = await storage.get('files', FOLDER);
  return rec ? parsePlaintext(await decrypt(rec.token, MASTER)).logins : [];
}

describe('two devices over the real API', () => {
  let target: Target;
  beforeAll(async () => { target = await startTarget(); });
  afterAll(() => target?.close());

  it('syncs, edits offline, reconnects and merges without losing data', async () => {
    const api = new HttpSyncApi(target.base);
    const keys = await deriveSyncKeys(syncPhraseToBytes(PHRASE));
    const deviceA = await createVaultOnDevice(PHRASE, api, new MemoryDeviceStore());
    expect(toHex(keys.vaultId)).toBe(deviceA.vaultId);

    const deviceStoreA = new MemoryDeviceStore();
    await deviceStoreA.put({ vaultId: deviceA.vaultId, token: deviceA.token, wrapKey: keys.wrapKey });
    const deviceStoreB = new MemoryDeviceStore();
    const joined = await joinVaultOnDevice(PHRASE, api, deviceStoreB);
    expect(joined.vaultId).toBe(deviceA.vaultId);

    const storageA = new MemoryStorage();
    const storageB = new MemoryStorage();
    const stateA = new MemorySyncStateStore();
    const stateB = new MemorySyncStateStore();
    await put(storageA, [login('1', 'Original')]);

    expect((await syncOnce({ device: (await deviceStoreA.get())!, api, deviceStore: deviceStoreA, stateStore: stateA, storage: storageA, master: MASTER })).status).toBe('ok');

    await put(storageA, [login('1', 'Edited offline on A')]);
    expect((await syncOnce({ device: (await deviceStoreA.get())!, api, deviceStore: deviceStoreA, stateStore: stateA, storage: storageA, master: MASTER })).status).toBe('ok');

    expect((await syncOnce({ device: (await deviceStoreB.get())!, api, deviceStore: deviceStoreB, stateStore: stateB, storage: storageB, master: MASTER })).synced).toBe(1);
    expect((await read(storageB)).map((l) => l.title)).toEqual(['Edited offline on A']);

    await put(storageB, [login('1', 'Edited offline on A'), login('2', 'Added on B')]);
    expect((await syncOnce({ device: (await deviceStoreB.get())!, api, deviceStore: deviceStoreB, stateStore: stateB, storage: storageB, master: MASTER })).status).toBe('ok');

    expect((await syncOnce({ device: (await deviceStoreA.get())!, api, deviceStore: deviceStoreA, stateStore: stateA, storage: storageA, master: MASTER })).status).toBe('ok');
    const mergedA = (await read(storageA)).map((l) => l.title).sort();
    expect(mergedA).toEqual(['Added on B', 'Edited offline on A']);

    expect((await syncOnce({ device: (await deviceStoreB.get())!, api, deviceStore: deviceStoreB, stateStore: stateB, storage: storageB, master: MASTER })).status).toBe('ok');
    expect((await read(storageB)).map((l) => l.title).sort()).toEqual(['Added on B', 'Edited offline on A']);
  });
});
