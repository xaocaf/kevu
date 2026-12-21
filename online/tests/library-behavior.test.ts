import { beforeEach, describe, expect, it } from 'vitest';
import { FILE_PREFIX } from '../src/crypto/vault';
import type { Deriver } from '../src/crypto/kdf';
import { CATEGORIES, cleanLogin, Library, LibraryError, serialize } from '../src/core/store';
import { MemoryStorage } from '../src/core/storage';

const SMALL = { timeCost: 2, memoryKib: 8192, parallelism: 1 } as const;
const MASTER = 'fake-password-1';
const NEXT = 'fake-password-2';

/** Fast, deterministic stand-in for Argon2id: behavior tests, not security tests. */
const derive: Deriver = async (password) => {
  const bytes = password;
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = (bytes[i % bytes.length]! ^ (i * 7)) & 0xff;
  return out;
};

async function makeLegacyToken(plaintext: string, password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const header = new Uint8Array(45);
  const view = new DataView(header.buffer);
  header.set(new TextEncoder().encode('LUVLT1'), 0);
  view.setUint8(6, 1);
  view.setUint8(7, 1);
  view.setUint32(8, SMALL.timeCost, false);
  view.setUint32(12, SMALL.memoryKib, false);
  view.setUint8(16, SMALL.parallelism);
  header.set(salt, 17);
  header.set(nonce, 33);
  const raw = await derive(new TextEncoder().encode(password), salt, SMALL);
  const key = await crypto.subtle.importKey('raw', new Uint8Array(raw), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, additionalData: header, tagLength: 128 }, key, new TextEncoder().encode(plaintext),
  ));
  const blob = new Uint8Array(45 + ct.length);
  blob.set(header, 0);
  blob.set(ct, 45);
  return btoa(String.fromCharCode(...blob));
}

describe('Library behavior (characterization)', () => {
  let storage: MemoryStorage;
  let lib: Library;

  beforeEach(() => {
    storage = new MemoryStorage();
    lib = new Library(storage, { derive, params: SMALL });
  });

  it('sets up, saves an item and keeps the token encrypted', async () => {
    await lib.setup(MASTER);
    expect(await lib.status()).toBe('open');
    const file = await lib.createFolder('Fake Folder');
    const saved = await lib.saveItem(file, cleanLogin({
      title: 'Fake Site', username: 'fake-user', password: 'fake-secret', website: 'example.test',
    }));
    expect(saved.id).toMatch(/^[0-9a-f]{16}$/);
    expect(lib.items().filter((i) => i.file === file)).toHaveLength(1);
    expect(lib.items().find((i) => i.id === saved.id)?.category).toBe('');
    expect((await storage.get('files', file))?.token.startsWith(FILE_PREFIX)).toBe(true);
    expect(CATEGORIES).toContain('other');
  });

  it('changes the master password and re-encrypts every folder', async () => {
    await lib.setup(MASTER);
    const file = await lib.createFolder('Fake Folder');
    await lib.saveItem(file, cleanLogin({ title: 'Fake Site', password: 'fake-secret' }));
    await lib.changeMaster(MASTER, NEXT);
    expect(lib.master).toBe(NEXT);
    lib.lock();
    await expect(lib.unlock(MASTER)).rejects.toBeInstanceOf(LibraryError);
    await lib.unlock(NEXT);
    expect(lib.items()).toHaveLength(1);
  });

  it('exports an opaque token and imports it as a second folder', async () => {
    await lib.setup(MASTER);
    const file = await lib.createFolder('Fake Folder');
    await lib.saveItem(file, cleanLogin({ title: 'Fake Site', password: 'fake-secret' }));
    const exported = await lib.exportFolder(file);
    expect(exported.name).toBe(file);
    expect((await storage.get('files', file))?.token).toBe(exported.token);
    const imported = await lib.importFile('Imported', exported.token);
    expect(imported).toBe('Imported');
    lib.lock();
    await lib.unlock(MASTER);
    expect(lib.items()).toHaveLength(2);
    await expect(lib.importFile('Bad', 'not-a-token')).rejects.toBeInstanceOf(LibraryError);
  });

  it('trashes and empties items, and trashes, restores and purges folders', async () => {
    await lib.setup(MASTER);
    const file = await lib.createFolder('Fake Folder');
    const saved = await lib.saveItem(file, cleanLogin({ title: 'Fake Site', password: 'fake-secret' }));
    await lib.trashItem(file, saved.id);
    expect(lib.items().find((i) => i.id === saved.id)?.deleted).toBeGreaterThan(0);
    await lib.emptyTrash();
    expect(lib.items().filter((i) => i.file === file)).toHaveLength(0);

    await lib.deleteFolder(file);
    expect((await lib.deletedFolders()).map((f) => f.name)).toContain(file);
    expect(await lib.restoreFolder(file)).toBe(file);
    await lib.deleteFolder(file);
    await lib.purgeFolder(file);
    expect(await lib.deletedFolders()).toHaveLength(0);
  });

  it('upgrades a legacy LUVLT1 file on unlock and keeps a backup', async () => {
    const token = await makeLegacyToken(serialize([]), MASTER);
    await storage.commit([{ t: 'put', area: 'files', rec: { name: 'Legacy', token, mtime: Date.now() } }]);
    await lib.unlock(MASTER);
    expect((await storage.get('files', 'Legacy'))?.token.startsWith(FILE_PREFIX)).toBe(true);
    expect((await storage.list('backups')).some((r) => r.name === 'Legacy.before-upgrade.bak')).toBe(true);
  });
});
