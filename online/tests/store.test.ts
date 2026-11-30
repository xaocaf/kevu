import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { deriveInline } from '../src/crypto/kdf';
import { decrypt, FILE_PREFIX, isLegacyToken } from '../src/crypto/vault';
import { MemoryStorage } from '../src/core/storage';
import { Library, LibraryError, VaultLocked, WeakPassword } from '../src/core/store';

const PW = 'correct horse battery staple (test)';
const FAST = { timeCost: 1, memoryKib: 64, parallelism: 1 };
const vector = (name: string): string => readFileSync(new URL(`../../test-vectors/vaults/${name}`, import.meta.url), 'utf8');

let storage: MemoryStorage;
let lib: Library;
const fresh = (): Library => new Library(storage, { derive: deriveInline, params: FAST });

beforeEach(() => {
  storage = new MemoryStorage();
  lib = fresh();
});

describe('setup and unlock', () => {
  it('starts in setup, then locked, then open', async () => {
    expect(await lib.status()).toBe('setup');
    await lib.setup(PW);
    expect(await lib.status()).toBe('open');
    lib.lock();
    expect(await lib.status()).toBe('locked');
    await lib.unlock(PW);
    expect(await lib.status()).toBe('open');
  });

  it('refuses a short master password and a second setup', async () => {
    await expect(lib.setup('short')).rejects.toBeInstanceOf(WeakPassword);
    await lib.setup(PW);
    lib.lock();
    await expect(lib.setup(PW)).rejects.toThrow(/already has a master password/);
  });

  it('refuses a wrong password and holds nothing in memory', async () => {
    await lib.setup(PW);
    lib.lock();
    await expect(lib.unlock('nope nope nope')).rejects.toBeInstanceOf(LibraryError);
    expect(lib.master).toBeNull();
    expect(lib.items()).toEqual([]);
  });

  it('locks itself when idle and blocks use while locked', async () => {
    await lib.setup(PW);
    lib.lockAfterSeconds = 0.001;
    await new Promise((r) => setTimeout(r, 20));
    expect(lib.lockIfIdle()).toBe(true);
    await expect(lib.createFolder('Work')).rejects.toBeInstanceOf(VaultLocked);
  });
});

describe('items', () => {
  beforeEach(async () => { await lib.setup(PW); });

  it('saves, cleans and reads back an item', async () => {
    const saved = await lib.saveItem('Personal', { title: '  Mail  ', username: 'a', password: 'p', category: 'bogus', order: { fav: 2.9, other: 1 } });
    expect(saved.title).toBe('Mail');
    expect(saved.category).toBe('');
    expect(saved.order).toEqual({ fav: 2 });
    expect(saved.id).toMatch(/^[0-9a-f]{16}$/);
    expect(lib.items()).toHaveLength(1);
    await expect(lib.saveItem('Personal', { title: '   ' })).rejects.toThrow(/Give the item a name/);
  });

  it('trashes, restores and purges', async () => {
    const { id } = await lib.saveItem('Personal', { title: 'A' });
    await lib.trashItem('Personal', id);
    expect(lib.items()[0]?.deleted).toBeGreaterThan(0);
    await lib.restoreItem('Personal', id);
    expect(lib.items()[0]?.deleted).toBe(0);
    await lib.purgeItem('Personal', id);
    expect(lib.items()).toHaveLength(0);
    await expect(lib.purgeItem('Personal', id)).rejects.toThrow(/already gone/);
  });

  it('moves an item to another folder when saved there', async () => {
    await lib.createFolder('Work');
    const item = await lib.saveItem('Personal', { title: 'A' });
    await lib.saveItem('Work', { ...item });
    const items = lib.items();
    expect(items).toHaveLength(1);
    expect(items[0]?.file).toBe('Work');
  });

  it('persists encrypted data that a new session can read', async () => {
    await lib.saveItem('Personal', { title: 'Kept', password: 'secret-value' });
    const second = fresh();
    await second.unlock(PW);
    expect(second.items().map((i) => i.title)).toEqual(['Kept']);
    const raw = (await storage.list('files')).map((r) => r.token).join('');
    expect(raw).not.toContain('Kept');
    expect(raw).not.toContain('secret-value');
  });

  it('orders items inside a folder and for favorites', async () => {
    const a = await lib.saveItem('Personal', { title: 'A' });
    const b = await lib.saveItem('Personal', { title: 'B' });
    await lib.setItemOrder('folder', [{ file: 'Personal', id: b.id }, { file: 'Personal', id: a.id }]);
    expect(lib.items().map((i) => i.title)).toEqual(['B', 'A']);
    await lib.setItemOrder('fav', [{ file: 'Personal', id: a.id }, { file: 'Personal', id: b.id }]);
    expect(lib.items().find((i) => i.id === a.id)?.order['fav']).toBe(0);
    await expect(lib.setItemOrder('nope', [])).rejects.toBeInstanceOf(LibraryError);
  });
});

describe('folders', () => {
  beforeEach(async () => { await lib.setup(PW); });

  it('creates, renames, trashes and restores a folder', async () => {
    expect(await lib.createFolder('Work')).toBe('Work');
    await expect(lib.createFolder('Work')).rejects.toThrow(/already a folder/);
    await expect(lib.createFolder('../x')).rejects.toThrow(/Use letters/);
    await expect(lib.createFolder('.hidden')).rejects.toThrow(/Use letters/);
    expect(await lib.renameFolder('Work', 'Office')).toBe('Office');
    await lib.deleteFolder('Office');
    expect((await lib.deletedFolders()).map((f) => f.name)).toEqual(['Office']);
    expect((await lib.folders()).map((f) => f.name)).toEqual(['Personal']);
    expect(await lib.restoreFolder('Office')).toBe('Office');
    expect((await lib.folders()).map((f) => f.name).sort()).toEqual(['Office', 'Personal']);
  });

  it('keeps the folder order and empties the trash', async () => {
    await lib.createFolder('B');
    await lib.createFolder('A');
    await lib.setOrder(['A', 'B', 'Personal']);
    expect((await lib.folders()).map((f) => f.name)).toEqual(['A', 'B', 'Personal']);
    await lib.deleteFolder('A');
    await lib.emptyTrash();
    expect(await lib.deletedFolders()).toEqual([]);
  });

  it('rejects path tricks', async () => {
    await expect(lib.renameFolder('../Personal', 'X')).rejects.toThrow(/isn't valid/);
    await expect(lib.deleteFolder('.trash')).rejects.toThrow(/isn't valid/);
  });
});

describe('master password', () => {
  it('re-encrypts every file and the trash', async () => {
    await lib.setup(PW);
    await lib.createFolder('Work');
    await lib.saveItem('Work', { title: 'W' });
    await lib.deleteFolder('Work');
    await expect(lib.changeMaster('wrong wrong', 'a new password 1')).rejects.toThrow(/isn't right/);
    await expect(lib.changeMaster(PW, 'short')).rejects.toBeInstanceOf(WeakPassword);
    await lib.changeMaster(PW, 'a new password 1');
    const second = fresh();
    await expect(second.unlock(PW)).rejects.toBeInstanceOf(LibraryError);
    await second.unlock('a new password 1');
    await second.restoreFolder('Work');
    expect(second.items().map((i) => i.title)).toEqual(['W']);
  });
});

describe('importing, exporting and other passwords', () => {
  it('imports a vector, shows a foreign password as its own, and converts it', async () => {
    await lib.setup('another master pass 9');
    await lib.importFile('basic-fast.vault', vector('basic-fast.vault'));
    let folders = await lib.folders();
    expect(folders.find((f) => f.file === 'basic-fast.vault')?.state).toBe('other');
    await expect(lib.convertFolder('basic-fast.vault', 'wrong')).rejects.toThrow(/didn't open/);
    await lib.convertFolder('basic-fast.vault', PW);
    folders = await lib.folders();
    expect(folders.find((f) => f.file === 'basic-fast.vault')?.count).toBe(2);
    const exported = await lib.exportFolder('basic-fast.vault');
    expect(await decrypt(exported.token, 'another master pass 9', deriveInline)).toContain('Example Mail');
  });

  it('refuses files that are not kevu files', async () => {
    await lib.setup(PW);
    await expect(lib.importFile('x', 'hello world')).rejects.toThrow(/isn't a kevu file/);
  });
});

describe('older files', () => {
  it('upgrades a legacy-header file on unlock and keeps a backup', async () => {
    const token = vector('legacy-magic.vault');
    expect(isLegacyToken(token)).toBe(true);
    await storage.commit([{ t: 'put', area: 'files', rec: { name: 'Old', token, mtime: 1 } }]);
    await lib.unlock(PW);
    expect(lib.items().map((i) => i.title).sort()).toEqual(['Example Mail', 'Home Wi-Fi', 'Old account']);
    const after = await storage.get('files', 'Old');
    expect(after?.token.startsWith(FILE_PREFIX)).toBe(true);
    expect(await storage.get('backups', 'Old.before-upgrade.bak')).not.toBeNull();
    expect(await decrypt(after?.token ?? '', PW, deriveInline)).toContain('Example Mail');
  });

  it('turns plain text vaults into items and backs up the original on save', async () => {
    await storage.commit([{ t: 'put', area: 'files', rec: { name: 'Notes', token: vector('legacy-text.vault'), mtime: 1 } }]);
    await lib.unlock(PW);
    const [note] = lib.items();
    expect(note?.title).toBe('Saved notes');
    expect(note?.note).toContain('safe code is 1234');
    await lib.saveItem('Notes', { ...note });
    expect(await storage.get('backups', 'Notes.before-kevu.bak')).not.toBeNull();
  });
});
