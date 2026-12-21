import { describe, expect, it } from 'vitest';
import { MemoryStorage } from '../src/core/storage';
import { SyncApiError, type SyncApi } from '../src/lib/sync/api';
import { MemoryDeviceStore } from '../src/lib/sync/deviceStore';
import { handleSyncError, listSyncDevices, revokeSyncDevice } from '../src/lib/sync/devices';

const fakeKey = async () => crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);

async function connected() {
  const store = new MemoryDeviceStore();
  await store.put({ vaultId: 'a'.repeat(32), token: 'fake-token', wrapKey: await fakeKey() });
  return store;
}

function api(overrides: Partial<SyncApi> = {}): SyncApi {
  return {
    createVault: async () => {},
    joinVault: async () => 'fake-token',
    listDevices: async () => [{ id: 'dev1', createdAt: '1', lastSeenAt: '1', revoked: false }],
    revokeDevice: async () => {},
    listFiles: async () => [],
    downloadFile: async () => ({ revision: 1, ciphertext: 'QQ==', deleted: false }),
    uploadFiles: async () => ({}),
    purgeHistory: async () => {},
    deleteVault: async () => {},
    ...overrides,
  };
}

describe('device revocation on the client', () => {
  it('lists devices and revokes one with the stored token', async () => {
    const store = await connected();
    const revoked: string[] = [];
    const client = api({ revokeDevice: async (token, id) => { expect(token).toBe('fake-token'); revoked.push(id); } });
    expect(await listSyncDevices(store, client)).toHaveLength(1);
    expect(await revokeSyncDevice(store, client, 'dev2')).toBe(true);
    expect(revoked).toEqual(['dev2']);
  });

  it('a revoked device stops syncing and keeps local files', async () => {
    const store = await connected();
    const files = new MemoryStorage();
    await files.commit([{ t: 'put', area: 'files', rec: { name: 'Fake Folder', token: 'S0VWVVYxfake', mtime: 1 } }]);

    const denied = api({ listDevices: async () => { throw new SyncApiError(401, 'Not authorized.'); } });
    await expect(listSyncDevices(store, denied)).rejects.toBeInstanceOf(SyncApiError);
    expect(await store.get()).toBeNull();
    expect(await files.list('files')).toHaveLength(1);
  });

  it('does not drop the session for other errors', async () => {
    const store = await connected();
    const offline = api({ listDevices: async () => { throw new SyncApiError(503, 'Unavailable.'); } });
    expect(await handleSyncError(new SyncApiError(503, 'Unavailable.'), store)).toBe(false);
    await expect(listSyncDevices(store, offline)).rejects.toBeInstanceOf(SyncApiError);
    expect(await store.get()).not.toBeNull();
  });
});
