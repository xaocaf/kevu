import { describe, expect, it } from 'vitest';
import { createVaultOnDevice, forgetDevice, joinVaultOnDevice } from '../src/lib/sync/session';
import { MemoryDeviceStore } from '../src/lib/sync/deviceStore';
import { SyncApiError, type SyncApi } from '../src/lib/sync/api';
import { MemoryStorage } from '../src/core/storage';

const PHRASE = '0001-0203-0405-0607-0809-0A0B-0C0D-0E0F';
const VAULT_ID = 'd6c26685520ca010bc74893f1da32e08';
const ACCESS_SECRET = '048ca4141c0e9af1eeacda346bd309f2077f33e6f384abf3fc6dd3962491dc63';

function fakeApi(overrides: Partial<SyncApi> = {}): SyncApi & { calls: Array<{ path: string; vaultId?: string; secret?: string }> } {
  const calls: Array<{ path: string; vaultId?: string; secret?: string }> = [];
  return {
    calls,
    createVault: async (vaultId, secret) => { calls.push({ path: 'create', vaultId, secret }); },
    joinVault: async (vaultId, secret) => { calls.push({ path: 'join', vaultId, secret }); return 'fake-token'; },
    listDevices: async () => [],
    revokeDevice: async () => {},
    listFiles: async () => [],
    downloadFile: async () => ({ revision: 1, ciphertext: 'QQ==', deleted: false }),
    uploadFiles: async () => ({}),
    purgeHistory: async () => {},
    deleteVault: async () => {},
    ...overrides,
  };
}

describe('client sync session', () => {
  it('creates a vault from a phrase without sending the phrase or storing the secret', async () => {
    const api = fakeApi();
    const store = new MemoryDeviceStore();
    const result = await createVaultOnDevice(PHRASE, api, store);
    expect(result).toEqual({ vaultId: VAULT_ID, token: 'fake-token' });
    expect(api.calls).toEqual([
      { path: 'create', vaultId: VAULT_ID, secret: ACCESS_SECRET },
      { path: 'join', vaultId: VAULT_ID, secret: ACCESS_SECRET },
    ]);
    const record = await store.get();
    expect(Object.keys(record ?? {}).sort()).toEqual(['token', 'vaultId', 'wrapKey']);
    expect(JSON.stringify(record)).not.toContain(PHRASE);
    expect(JSON.stringify(record)).not.toContain(ACCESS_SECRET);
    await expect(crypto.subtle.exportKey('raw', record!.wrapKey)).rejects.toBeInstanceOf(DOMException);
  });

  it('does not store anything when the phrase is wrong', async () => {
    const api = fakeApi({
      joinVault: async () => { throw new SyncApiError(401, 'Not authorized.'); },
    });
    const store = new MemoryDeviceStore();
    await expect(joinVaultOnDevice('FFFF-FFFF-FFFF-FFFF-FFFF-FFFF-FFFF-FFFF', api, store)).rejects.toBeInstanceOf(SyncApiError);
    expect(await store.get()).toBeNull();
  });

  it('joins an existing vault and stores only the session', async () => {
    const api = fakeApi();
    const store = new MemoryDeviceStore();
    expect(await joinVaultOnDevice(PHRASE, api, store)).toEqual({ vaultId: VAULT_ID, token: 'fake-token' });
    expect(api.calls).toEqual([{ path: 'join', vaultId: VAULT_ID, secret: ACCESS_SECRET }]);
    expect((await store.get())?.token).toBe('fake-token');
  });

  it('forgetting a device leaves local encrypted files intact', async () => {
    const store = new MemoryDeviceStore();
    const api = fakeApi();
    await joinVaultOnDevice(PHRASE, api, store);
    const files = new MemoryStorage();
    await files.commit([{ t: 'put', area: 'files', rec: { name: 'Fake Folder', token: 'S0VWVVYxfake', mtime: 1 } }]);
    await forgetDevice(store);
    expect(await store.get()).toBeNull();
    expect(await files.list('files')).toHaveLength(1);
  });
});
