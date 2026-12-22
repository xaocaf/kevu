import { describe, expect, it } from 'vitest';
import { Backend } from '../src/core/backend';
import { Library } from '../src/core/store';
import { MemoryStorage } from '../src/core/storage';
import { MemoryDeviceStore } from '../src/lib/sync/deviceStore';
import { downloadVault, restoreVault } from '../src/lib/sync/restore';
import { joinVaultOnDevice } from '../src/lib/sync/session';
import { Device, login, MASTER, pair, seal, SMALL } from './sync-helpers';

async function cloudVault() {
  const p = await pair();
  await p.a.put('Work', [login('1', 'Bank')]);
  await p.a.put('Home', [login('2', 'Wi-Fi')]);
  await p.a.put('Old', [login('3', 'Gone')]);
  await p.a.sync();
  await p.a.trash('Old');
  await p.a.sync();
  const fresh = new Device(p.api);
  const joined = new MemoryDeviceStore();
  await joinVaultOnDevice(p.phrase, p.api, joined);
  const device = (await joined.get())!;
  const options = async () => ({
    copy: await downloadVault(p.api, device), device,
    deviceStore: fresh.deviceStore, stateStore: fresh.stateStore, storage: fresh.storage,
  });
  return { ...p, fresh, options };
}

describe.concurrent('restore from a sync phrase', () => {
  it('brings back every folder, skips deleted ones and keeps syncing without a new upload', async () => {
    const { api, a, fresh, options } = await cloudVault();
    expect(await restoreVault(await options(), MASTER)).toBe(true);
    expect(await fresh.show()).toEqual({ Work: ['Bank'], Home: ['Wi-Fi'] });
    const uploads = api.uploads;
    expect(await fresh.sync()).toMatchObject({ status: 'ok', synced: 2, skipped: 0 });
    expect(api.uploads).toBe(uploads);
    await fresh.put('Work', [login('1', 'Bank'), login('4', 'After restore')]);
    await fresh.sync();
    await a.sync();
    expect((await a.show())['Work']).toEqual(['Bank', 'After restore']);
  });

  it('writes nothing and stays disconnected when the master password is wrong', async () => {
    const { fresh, options } = await cloudVault();
    expect(await restoreVault(await options(), 'wrong-fake-password')).toBe(false);
    expect(await fresh.storage.list('files')).toEqual([]);
    expect(await fresh.deviceStore.get()).toBeNull();
  });

  it('writes nothing when a download fails halfway', async () => {
    const { api, fresh, options } = await cloudVault();
    const download = api.downloadFile.bind(api);
    let n = 0;
    api.downloadFile = async (...args) => { if (++n === 2) throw new Error('offline'); return download(...args); };
    await expect(options()).rejects.toThrow('offline');
    expect(await fresh.storage.list('files')).toEqual([]);
  });

  it('restores the rest when one cloud file is damaged', async () => {
    const { api, fresh, options } = await cloudVault();
    const download = api.downloadFile.bind(api);
    let n = 0;
    api.downloadFile = async (...args) => {
      const v = await download(...args);
      return ++n === 1 ? { ...v, ciphertext: `${v.ciphertext.slice(0, -4)}AAAA` } : v;
    };
    const opts = await options();
    expect(opts.copy.damaged).toBe(1);
    expect(await restoreVault(opts, MASTER)).toBe(true);
    expect(await fresh.show()).toEqual({ Home: ['Wi-Fi'] });
  });
});

describe('importing files', () => {
  const start = () => {
    const storage = new MemoryStorage();
    return new Backend(storage, new Library(storage, { params: SMALL }));
  };

  it('starts a new vault from exported files, which open with their own password', async () => {
    const backend = start();
    const result = await backend.call('import', { files: [{ name: 'Work', text: await seal([login('1', 'Bank')]) }] });
    expect(result).toMatchObject({ ok: true, status: 'locked', added: ['Work'], rejected: 0 });
    expect((await backend.call('unlock', { password: MASTER })).items?.map((i) => i.title)).toEqual(['Bank']);
  });

  it('adds the good files when one is not a kevu file, and still refuses a locked vault', async () => {
    const backend = start();
    await backend.call('setup', { password: MASTER });
    const files = [{ name: 'notes.txt', text: 'hello' }, { name: 'Work', text: await seal([login('1', 'Bank')]) }];
    expect(await backend.call('import', { files })).toMatchObject({ ok: true, added: ['Work'], rejected: 1 });
    expect(await backend.call('import', { files: [files[0]] })).toMatchObject({ ok: false });
    await backend.call('lock');
    expect(await backend.call('import', { files })).toMatchObject({ ok: false, locked: true });
  });
});
