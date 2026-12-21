import { beforeEach, describe, expect, it } from 'vitest';
import { decrypt, encrypt } from '../src/crypto/vault';
import { parsePlaintext, serialize } from '../src/core/store';
import { MemoryStorage } from '../src/core/storage';
import type { Login } from '../src/core/types';
import { deriveSyncKeys } from '../src/lib/crypto/syncKdf';
import { syncPhraseToBytes } from '../src/lib/crypto/syncPhrase';
import { sealItem } from '../src/lib/crypto/envelope';
import type { SyncApi, CloudUpload, CloudFileInfo, CloudFileVersion } from '../src/lib/sync/api';
import { SyncApiError } from '../src/lib/sync/api';
import { MemoryDeviceStore, type DeviceRecord } from '../src/lib/sync/deviceStore';
import { MemorySyncStateStore, acceptRevision, emptyState } from '../src/lib/sync/state';
import { syncOnce } from '../src/lib/sync/engine';

const PHRASE = '0001-0203-0405-0607-0809-0A0B-0C0D-0E0F';
const MASTER = 'fake-master-password';
const SMALL = { timeCost: 2, memoryKib: 8192, parallelism: 1 } as const;
const FILE = 'a'.repeat(32);
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const fromHex = (h: string) => new Uint8Array(Buffer.from(h, 'hex'));

const login = (id: string, title: string): Login => ({
  id, title, username: '', password: '', website: '', note: '', category: '',
  favorite: false, order: {}, deleted: 0, updated: 1,
});

let device: DeviceRecord;

beforeEach(async () => {
  const keys = await deriveSyncKeys(syncPhraseToBytes(PHRASE));
  device = { vaultId: toHex(keys.vaultId), token: 'fake-token', wrapKey: keys.wrapKey };
});

async function envelope(logins: Login[], name = 'Fake Folder', revision = 1, password = MASTER, fileId = FILE): Promise<string> {
  const inner = await encrypt(serialize(logins), password, { params: SMALL, enforcePolicy: false });
  return sealItem(device.wrapKey, { vaultId: fromHex(device.vaultId), fileId: fromHex(fileId), revision }, {
    name, token: inner, deleted: false,
  });
}

function api(opts: {
  files?: CloudFileInfo[];
  download?: (fileId: string, revision: number) => Promise<CloudFileVersion>;
  uploadError?: boolean;
} = {}): SyncApi & { uploads: CloudUpload[] } {
  const uploads: CloudUpload[] = [];
  return {
    uploads,
    createVault: async () => {},
    joinVault: async () => 'fake-token',
    listDevices: async () => [],
    revokeDevice: async () => {},
    listFiles: async () => opts.files ?? [],
    downloadFile: async (_token, fileId, revision) => opts.download?.(fileId, revision) ?? { revision, ciphertext: '', deleted: false },
    uploadFiles: async (_token, files) => {
      if (opts.uploadError) throw new SyncApiError(500, 'Unavailable.');
      uploads.push(...files);
      return {};
    },
    purgeHistory: async () => {},
    deleteVault: async () => {},
  };
}

async function setup(files: Array<{ name: string; logins: Login[] }>) {
  const storage = new MemoryStorage();
  const stateStore = new MemorySyncStateStore();
  for (const f of files) {
    await storage.commit([{ t: 'put', area: 'files', rec: {
      name: f.name, token: await encrypt(serialize(f.logins), MASTER, { params: SMALL, enforcePolicy: false }), mtime: 1,
    } }]);
  }
  return { storage, stateStore };
}

const options = (storage: MemoryStorage, stateStore: MemorySyncStateStore, client: SyncApi) => ({
  device, api: client, deviceStore: new MemoryDeviceStore(), stateStore, storage, master: MASTER,
});

describe('sync loop', () => {
  it('works offline without changing local data', async () => {
    const { storage, stateStore } = await setup([{ name: 'Fake Folder', logins: [login('1', 'Local')] }]);
    const client = api();
    client.listFiles = async () => { throw new Error('offline'); };
    const result = await syncOnce(options(storage, stateStore, client));
    expect(result.status).toBe('offline');
    expect(await storage.list('files')).toHaveLength(1);
    expect(await stateStore.get(device.vaultId)).toBeNull();
  });

  it('skips a tampered or empty download without local changes', async () => {
    const { storage, stateStore } = await setup([{ name: 'Fake Folder', logins: [login('1', 'Local')] }]);
    const known = emptyState();
    acceptRevision(known, FILE, 1, 'known-cipher', 'Fake Folder');
    await stateStore.put(device.vaultId, known);
    const good = await envelope([login('2', 'Remote')]);
    const tampered = `${good.slice(0, -4)}AAAA`;
    const client = api({ files: [{ id: FILE, revision: 1, updatedAt: '1' }], download: async () => ({ revision: 1, ciphertext: tampered, deleted: false }) });
    const result = await syncOnce(options(storage, stateStore, client));
    expect(result.skipped).toBe(1);
    expect(client.uploads).toHaveLength(0);
    expect(await storage.list('files')).toHaveLength(1);
  });

  it('asks for the cloud password instead of reporting corruption', async () => {
    const { storage } = await setup([]);
    const stateStore = new MemorySyncStateStore();
    const client = api({ files: [{ id: FILE, revision: 1, updatedAt: '1' }] });
    const foreign = await envelope([login('2', 'Remote')], 'Fake Folder', 1, 'another-fake-password');
    client.downloadFile = async () => ({ revision: 1, ciphertext: foreign, deleted: false });
    const result = await syncOnce(options(storage, stateStore, client));
    expect(result.status).toBe('needs-password');
    expect(await storage.list('files')).toHaveLength(0);
  });

  it('rejects an older revision', async () => {
    const { storage, stateStore } = await setup([{ name: 'Fake Folder', logins: [login('1', 'Local')] }]);
    const state = emptyState();
    acceptRevision(state, FILE, 5, 'cipher5', 'Fake Folder');
    await stateStore.put(device.vaultId, state);
    const client = api({ files: [{ id: FILE, revision: 3, updatedAt: '1' }] });
    const result = await syncOnce(options(storage, stateStore, client));
    expect(result.skipped).toBe(1);
    expect(client.uploads).toHaveLength(0);
  });

  it('merges local and remote logins and stores the new revision', async () => {
    const { storage, stateStore } = await setup([{ name: 'Fake Folder', logins: [login('1', 'Local')] }]);
    const client = api({ files: [{ id: FILE, revision: 1, updatedAt: '1' }] });
    client.downloadFile = async () => ({ revision: 1, ciphertext: await envelope([login('2', 'Remote')]), deleted: false });
    const result = await syncOnce(options(storage, stateStore, client));
    expect(result.status).toBe('ok');
    expect(result.synced).toBe(1);
    expect(client.uploads).toHaveLength(1);
    expect(client.uploads[0]?.baseRevision).toBe(1);
    const merged = parsePlaintext(await decrypt((await storage.get('files', 'Fake Folder'))!.token, MASTER)).logins;
    expect(merged.map((l) => l.title).sort()).toEqual(['Local', 'Remote']);
    expect((await stateStore.get(device.vaultId))?.files[FILE]?.revision).toBe(2);
  });

  it('backs up and uploads a local-only folder on first sync', async () => {
    const { storage, stateStore } = await setup([{ name: 'Fake Folder', logins: [login('1', 'Local')] }]);
    const client = api();
    const result = await syncOnce(options(storage, stateStore, client));
    expect(result.synced).toBe(1);
    expect((await storage.list('backups'))[0]?.name).toBe('Fake Folder.before-sync.bak');
    expect(client.uploads[0]?.baseRevision).toBe(0);
    const saved = Object.values((await stateStore.get(device.vaultId))!.files)[0] as { localName?: string } | undefined;
    expect(saved?.localName).toBe('Fake Folder');
  });
});
