import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { deriveInline } from '../src/crypto/kdf';
import { decrypt, encrypt } from '../src/crypto/vault';
import { MemoryStorage } from '../src/core/storage';
import { Library } from '../src/core/store';

/** Runs only from online/scripts/cross-test.sh, which sets KEVU_CROSS_DIR and runs the Python halves around it. */
const dir = process.env['KEVU_CROSS_DIR'];
const FAST = { timeCost: 1, memoryKib: 64, parallelism: 1 };
const PROD = { timeCost: 4, memoryKib: 262144, parallelism: 4 };
const CRYPTO_PASSWORD = 'pässwörd ✓ 🔑 密码 123';
const LIBRARY_PASSWORD = 'library pass ✓ 12345';
const PLAIN = '{"kevu":1,"logins":[]} cross-check text ✓ \u{1F511}';
const KEYS = ['title', 'username', 'password', 'website', 'note', 'category', 'favorite', 'order', 'deleted'] as const;

interface PyManifest {
  crypto: { file: string; password: string; plaintext: string }[];
  library: { password: string; dir: string; items: Record<string, unknown>[] };
}

const sortKey = (x: Record<string, unknown>): string => `${String(x['file'])}\u0000${String(x['title'])}`;

const snapshot = (items: object[]): Record<string, unknown>[] =>
  items
    .map((i): Record<string, unknown> => {
      const item = i as Record<string, unknown>;
      return { file: item['file'], ...Object.fromEntries(KEYS.map((k) => [k, item[k]])) };
    })
    .sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0));

describe.skipIf(!dir)('python and typescript read each other\'s files', () => {
  const out = dir ?? '';
  const library = (storage: MemoryStorage): Library => new Library(storage, { derive: deriveInline, params: FAST });

  it('typescript decrypts what python encrypted', async () => {
    const m = JSON.parse(readFileSync(join(out, 'py-manifest.json'), 'utf8')) as PyManifest;
    expect(m.crypto.length).toBeGreaterThan(0);
    for (const e of m.crypto) {
      expect(await decrypt(readFileSync(join(out, e.file), 'utf8'), e.password, deriveInline), e.file).toBe(e.plaintext);
    }
  });

  it('typescript opens a vault folder written by the python app code', async () => {
    const m = JSON.parse(readFileSync(join(out, 'py-manifest.json'), 'utf8')) as PyManifest;
    const storage = new MemoryStorage();
    const lib = library(storage);
    const folder = join(out, m.library.dir);
    const { readdirSync } = await import('node:fs');
    for (const name of readdirSync(folder)) await storage.commit([{ t: 'put', area: 'files', rec: { name, token: readFileSync(join(folder, name), 'utf8'), mtime: 1 } }]);
    await lib.unlock(m.library.password);
    await lib.folders();
    expect(snapshot(lib.items())).toEqual(m.library.items);
  });

  it('typescript writes files for python to read', async () => {
    const crypto: { file: string; password: string; plaintext: string }[] = [];
    for (const [file, params] of [['ts-fast.vault', FAST], ['ts-prod.vault', PROD]] as const) {
      writeFileSync(join(out, file), await encrypt(PLAIN, CRYPTO_PASSWORD, { params, derive: deriveInline, verify: true, enforcePolicy: false }));
      crypto.push({ file, password: CRYPTO_PASSWORD, plaintext: PLAIN });
    }

    const storage = new MemoryStorage();
    const lib = library(storage);
    await lib.setup(LIBRARY_PASSWORD);
    await lib.createFolder('Work');
    await lib.saveItem('Personal', { title: 'Mail ✓', username: 'a@example.com', password: 'pw-1 ✓', website: 'mail.example.com', note: 'n1\nn2', category: 'email', favorite: true });
    await lib.saveItem('Personal', { title: 'Wifi', password: 'wifi-pass', category: 'wifi' });
    await lib.saveItem('Work', { title: 'Git 🔑', username: 'dev', password: 'gh-token', website: 'github.com' });
    const libDir = join(out, 'ts-library');
    mkdirSync(libDir, { recursive: true });
    for (const rec of await storage.list('files')) writeFileSync(join(libDir, rec.name), (await lib.exportFolder(rec.name)).token);
    writeFileSync(join(out, 'ts-manifest.json'), JSON.stringify({ crypto, library: { password: LIBRARY_PASSWORD, dir: 'ts-library', items: snapshot(lib.items()) } }, null, 2));
  });
});
