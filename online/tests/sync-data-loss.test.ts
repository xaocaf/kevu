/** Regressions for sync paths that used to lose or resurrect data. Fake data only. */
import { describe, expect, it } from 'vitest';
import { Backend } from '../src/core/backend';
import { Library } from '../src/core/store';
import { rotateSyncVault, syncAfterMasterChange } from '../src/lib/sync/rotation';
import { joinVaultOnDevice } from '../src/lib/sync/session';
import { Device, login, MASTER, pair, seal, SMALL } from './sync-helpers';

async function synced(logins = [login('1', 'Bank')]) {
  const p = await pair();
  await p.a.put('Work', logins);
  await p.a.sync();
  await p.b.sync();
  return p;
}

describe.concurrent('an open vault while syncing', () => {
  const openBackend = async (d: Device) => {
    const backend = new Backend(d.storage, new Library(d.storage, { params: SMALL }));
    await backend.call('unlock', { password: MASTER });
    const sync = () => d.sync({ commit: (change) => backend.commitSynced(change, MASTER) });
    return { backend, sync };
  };

  it('shows synced logins and keeps them on the next save', async () => {
    const { a, b } = await synced();
    const { backend, sync } = await openBackend(b);
    await a.put('Work', [login('1', 'Bank'), login('2', 'Added on A')]);
    await a.sync();
    await sync();
    expect(backend.library.items().map((l) => l.title)).toEqual(['Bank', 'Added on A']);
    await backend.call('item/save', { file: 'Work', item: { title: 'Added on B' } });
    await sync();
    await a.sync();
    expect((await a.show())['Work']).toEqual(['Bank', 'Added on A', 'Added on B']);
  });

  it('does not overwrite an edit saved while the sync was running', async () => {
    const { api, a, b } = await synced();
    const { backend, sync } = await openBackend(b);
    await b.put('Work', [login('1', 'Bank'), login('3', 'B')]);
    await backend.call('lock');
    await backend.call('unlock', { password: MASTER });
    await a.put('Work', [login('1', 'Bank'), login('2', 'A')]);
    await a.sync();
    api.beforeUpload = async () => { await backend.call('item/save', { file: 'Work', item: { title: 'Mid-sync' } }); };
    await sync();
    await sync();
    expect((await b.show())['Work']!.sort()).toEqual(['A', 'B', 'Bank', 'Mid-sync']);
    await a.sync();
    expect((await a.show())['Work']!.sort()).toEqual(['A', 'B', 'Bank', 'Mid-sync']);
  });
});

describe.concurrent('folders', () => {
  it('moves a folder deleted elsewhere to the trash with its logins', async () => {
    const { a, b } = await synced();
    await b.storage.commit([{ t: 'put', area: 'trash', rec: { name: 'Work', token: await seal([login('9', 'Older')]), mtime: 1 } }]);
    await a.trash('Work');
    await a.sync();
    await b.sync();
    await a.sync();
    expect(await a.show()).toEqual({});
    expect(await b.show()).toEqual({});
    expect(await b.show('trash')).toEqual({ Work: ['Older'], 'Work (2)': ['Bank'] });
  });

  it('keeps a login added elsewhere to a deleted folder, in both directions', async () => {
    for (const deleterFirst of [true, false]) {
      const { a, b } = await synced();
      await a.trash('Work');
      await b.put('Work', [login('1', 'Bank'), login('2', 'New')]);
      for (const d of deleterFirst ? [a, b, a] : [b, a, b]) await d.sync();
      expect((await a.show())['Work']).toEqual(['Bank', 'New']);
      expect((await b.show())['Work']).toEqual(['Bank', 'New']);
    }
  });

  it('does not bring deleted folders back on a new device, and syncs a restored one', async () => {
    const { api, phrase, a, b } = await synced();
    await a.trash('Work');
    await a.sync();
    const c = new Device(api);
    await joinVaultOnDevice(phrase, api, c.deviceStore);
    await c.sync();
    expect(await c.show()).toEqual({});
    await a.put('Work', [login('1', 'Bank')]);
    await a.sync();
    await b.sync();
    expect(await b.show()).toEqual({ Work: ['Bank'] });
  });

  it('follows a rename, also when the folder was edited afterwards', async () => {
    const { a, b } = await synced();
    await a.rename('Work', 'Office');
    await a.sync();
    await b.sync();
    expect(await a.show()).toEqual({ Office: ['Bank'] });
    expect(await b.show()).toEqual({ Office: ['Bank'] });
    await b.rename('Office', 'Desk');
    await b.put('Desk', [login('1', 'Bank'), login('2', 'New')]);
    await b.sync();
    await a.sync();
    expect(await a.show()).toEqual({ Desk: ['Bank', 'New'] });
  });

  it('retries after a conflict instead of creating a duplicate folder', async () => {
    const { api, a, b } = await pair();
    await a.put('Personal', []);
    await b.put('Personal', []);
    await a.sync();
    await b.put('Personal', [login('5', 'From B')]);
    api.beforeUpload = async () => { await a.put('Personal', [login('1', 'Fake Bank')]); await a.sync(); };
    await b.sync();
    await a.sync();
    expect((await api.listFiles((await a.deviceStore.get())!.token))).toHaveLength(1);
    expect((await a.show())['Personal']!.sort()).toEqual(['Fake Bank', 'From B']);
    expect((await b.show())['Personal']!.sort()).toEqual(['Fake Bank', 'From B']);
  });

  it('keeps both of two cloud folders that share a name', async () => {
    const { api, a, b } = await pair();
    await a.put('Personal', [login('1', 'A')]);
    await b.put('Personal', [login('2', 'B')]);
    const hidden = api.listFiles.bind(api);
    await a.sync();
    api.listFiles = async () => [];
    await b.sync();
    api.listFiles = hidden;
    for (const d of [b, a, b, a]) await d.sync();
    expect(Object.values(await a.show()).flat().sort()).toEqual(['A', 'B']);
    expect(await b.show()).toEqual(await a.show());
  });

  it('uploads nothing when nothing changed and keeps a new list order', async () => {
    const { api, a, b } = await synced([login('1', 'One'), login('2', 'Two')]);
    const before = api.uploads;
    await a.sync();
    await b.sync();
    expect(api.uploads).toBe(before);
    await a.put('Work', [login('2', 'Two'), login('1', 'One')]);
    await a.sync();
    await b.sync();
    expect((await b.show())['Work']).toEqual(['Two', 'One']);
  });
});

describe.concurrent('rotation and master change', () => {
  it('carries folders that only existed in the cloud into the new vault', async () => {
    const { api, phrase, a, b } = await synced();
    await b.put('Only on B', [login('7', 'Secret')]);
    await b.sync();
    const next = await rotateSyncVault({
      api, device: (await a.deviceStore.get())!, deviceStore: a.deviceStore, stateStore: a.stateStore,
      storage: a.storage, phrase, master: MASTER,
    });
    expect(next.oldVaultDeleted).toBe(true);
    const c = new Device(api);
    await joinVaultOnDevice(next.phrase, api, c.deviceStore);
    await c.sync();
    expect(await c.show()).toEqual({ Work: ['Bank'], 'Only on B': ['Secret'] });
  });

  it('keeps the old vault when it changed or cannot be read', async () => {
    const { api, phrase, a, b } = await synced();
    const device = (await a.deviceStore.get())!;
    const rotate = () => rotateSyncVault({
      api, device, deviceStore: a.deviceStore, stateStore: a.stateStore, storage: a.storage, phrase, master: MASTER,
    });
    api.beforeUpload = async () => { await b.put('Late', [login('8', 'Late')]); await b.sync(); };
    await expect(rotate()).rejects.toThrow();
    expect(api.vaults.has(device.vaultId)).toBe(true);
    expect((await a.deviceStore.get())!.vaultId).toBe(device.vaultId);

    const download = api.downloadFile.bind(api);
    api.downloadFile = async () => { throw new Error('offline'); };
    await expect(rotate()).rejects.toThrow();
    api.downloadFile = download;
    expect(api.vaults.has(device.vaultId)).toBe(true);
  });

  it('updates the same cloud files after a master change; the other device needs the new password', async () => {
    const { api, phrase, a, b } = await synced();
    const next = 'new-fake-master-password';
    a.master = next;
    await a.put('Work', [login('1', 'Bank')]);
    const device = (await a.deviceStore.get())!;
    expect(await syncAfterMasterChange({ api, device, stateStore: a.stateStore, storage: a.storage, phrase })).toBe('ok');
    const files = await api.listFiles(device.token);
    expect(files).toHaveLength(1);
    expect([...api.vaults.get(device.vaultId)!.values()][0]).toHaveLength(1);
    expect((await a.sync()).status).toBe('ok');

    expect((await b.sync()).status).toBe('needs-password');
    await b.put('Work', [login('1', 'Bank'), login('2', 'From B')]);
    expect((await b.sync({ cloudPassword: next })).status).toBe('ok');
    expect((await a.sync()).status).toBe('ok');
    expect((await a.show())['Work']).toEqual(['Bank', 'From B']);
  });
});
