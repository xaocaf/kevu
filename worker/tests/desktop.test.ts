/** The offline version and the online version share one vault. Needs offline/env; skipped without it. */
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decrypt, encrypt } from '../../online/src/crypto/vault';
import { MemoryStorage } from '../../online/src/core/storage';
import { parsePlaintext, serialize } from '../../online/src/core/store';
import { HttpSyncApi } from '../../online/src/lib/sync/api';
import { MemoryDeviceStore } from '../../online/src/lib/sync/deviceStore';
import { syncOnce } from '../../online/src/lib/sync/engine';
import { joinVaultOnDevice } from '../../online/src/lib/sync/session';
import { MemorySyncStateStore } from '../../online/src/lib/sync/state';
import { startTarget, type Target } from './target';

const PYTHON = fileURLToPath(new URL('../../offline/env/bin/python', import.meta.url));
const DEVICE = fileURLToPath(new URL('../../offline/tests/device.py', import.meta.url));
const PHRASE = '1001-0203-0405-0607-0809-0A0B-0C0D-0E0F';
const MASTER = 'fake-master-password';
const SMALL = { timeCost: 2, memoryKib: 8192, parallelism: 1 } as const;

interface Answer { status: string; folders: Record<string, string[]>; phrase?: string; oldDeleted?: boolean }

describe.skipIf(!existsSync(PYTHON))('offline and online versions', () => {
  let target: Target;
  const root = mkdtempSync(join(tmpdir(), 'kevu-desktop-'));
  beforeAll(async () => { target = await startTarget(); });
  afterAll(async () => { rmSync(root, { recursive: true, force: true }); await target?.close(); });

  const desktop = async (dir: string, ...args: string[]): Promise<Answer> =>
    JSON.parse((await promisify(execFile)(PYTHON, [DEVICE, join(root, dir), MASTER, ...args])).stdout) as Answer;

  function web() {
    const storage = new MemoryStorage(), stateStore = new MemorySyncStateStore(), deviceStore = new MemoryDeviceStore();
    const api = new HttpSyncApi(target.base);
    return {
      join: (phrase: string) => joinVaultOnDevice(phrase, api, deviceStore),
      sync: async () => (await syncOnce({ device: (await deviceStore.get())!, api, deviceStore, stateStore, storage, master: MASTER, params: SMALL })).status,
      add: async (folder: string, title: string) => {
        const old = await storage.get('files', folder);
        const logins = old ? parsePlaintext(await decrypt(old.token, MASTER)).logins : [];
        const id = title.length.toString(16).padStart(16, '0');
        logins.push({ id, title, username: 'fäke', password: '"p\\w😀', website: '', note: '', category: '', favorite: true, order: {}, deleted: 0, updated: 1 });
        await storage.commit([{ t: 'put', area: 'files', rec: { name: folder, token: await encrypt(serialize(logins), MASTER, { params: SMALL, enforcePolicy: false }), mtime: 1 } }]);
      },
      show: async () => Object.fromEntries(await Promise.all((await storage.list('files')).map(async (r) =>
        [r.name, parsePlaintext(await decrypt(r.token, MASTER)).logins.map((l) => l.title).sort()] as const))),
    };
  }

  it('sync edits, renames, deletes and a new phrase both ways', async () => {
    expect((await desktop('a', 'create', target.base, PHRASE)).status).toBe('ok');
    expect((await desktop('a', 'add', 'Personal', 'From desktop')).status).toBe('ok');

    const site = web();
    await site.join(PHRASE);
    expect(await site.sync()).toBe('ok');
    expect(await site.show()).toEqual({ Personal: ['From desktop'] });

    await site.add('Personal', 'From the web');
    await site.add('Travel', 'Tickets');
    expect(await site.sync()).toBe('ok');
    const both = { Personal: ['From desktop', 'From the web'], Travel: ['Tickets'] };
    expect((await desktop('a', 'sync')).folders).toEqual(both);
    expect((await desktop('b', 'restore', target.base, PHRASE)).folders).toEqual(both);

    await desktop('b', 'rename', 'Travel', 'Trips');
    await desktop('b', 'delete', 'Personal');
    expect(await site.sync()).toBe('ok');
    expect(await site.show()).toEqual({ Trips: ['Tickets'] });

    const next = await desktop('a', 'replace', PHRASE);
    expect(next).toMatchObject({ status: 'ok', oldDeleted: true, folders: { Trips: ['Tickets'] } });
    expect(await site.sync()).toBe('unauthorized');
    const fresh = web();
    await fresh.join(next.phrase!);
    expect(await fresh.sync()).toBe('ok');
    expect(await fresh.show()).toEqual({ Trips: ['Tickets'] });

    const stored = await target.dump();
    for (const secret of [PHRASE, next.phrase!, MASTER, 'Tickets', 'Trips']) expect(stored).not.toContain(secret);
  }, 60_000);
});
