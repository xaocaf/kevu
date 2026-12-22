import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CloudDb } from '../src/db';
import { startTarget, type Target } from './target';

const A = 'a'.repeat(32);
const B = 'b'.repeat(32);
const F1 = 'f'.repeat(32);
const F2 = 'e'.repeat(32);
const F3 = '9'.repeat(32);
describe('D1 storage', () => {
  let target: Target;
  let db: CloudDb;
  beforeAll(async () => { target = await startTarget(); db = target.db; });
  afterAll(() => target?.close());

  it('creates a vault and devices, but scopes device lists to the vault', async () => {
    await db.createVault(A, 'hash-a');
    await db.createVault(B, 'hash-b');
    const d = await db.createDevice(A, 'token-hash-a');
    expect(await db.getDeviceByHash('token-hash-a')).toMatchObject({ id: d.id, vaultId: A, revoked: false });
    await db.createDevice(B, 'token-hash-b');
    expect((await db.listDevices(A)).map((x) => x.vaultId)).toEqual([A]);
    await db.revokeDevice(B, d.id); // wrong vault
    expect((await db.getDeviceByHash('token-hash-a'))?.revoked).toBe(false);
    await db.revokeDevice(A, d.id);
    expect((await db.getDeviceByHash('token-hash-a'))?.revoked).toBe(true);
    await db.touchDevice(A, d.id);
    expect((await db.getDeviceByHash('token-hash-a'))?.lastSeenAt).toBeTruthy();
  });

  it('applies compare-and-swap and keeps a batch all-or-nothing', async () => {
    const first = await db.putFiles(A, [{ fileId: F1, baseRevision: 0, ciphertext: 'v1', deleted: false }]);
    expect(first).toEqual({ ok: true, revisions: { [F1]: 1 } });
    expect(await db.putFiles(A, [{ fileId: F1, baseRevision: 0, ciphertext: 'v2', deleted: false }])).toEqual({ ok: false, conflict: F1 });
    expect((await db.getVersion(A, F1, 1))?.ciphertext).toBe('v1');

    const batch = await db.putFiles(A, [
      { fileId: F1, baseRevision: 1, ciphertext: 'v2', deleted: false },
      { fileId: F2, baseRevision: 0, ciphertext: 'v2b', deleted: true },
    ]);
    expect(batch.ok).toBe(true);
    expect(await db.listVersions(A, F1)).toHaveLength(2);
    expect(await db.listVersions(A, F2)).toHaveLength(1);

    const bad = await db.putFiles(A, [
      { fileId: F1, baseRevision: 2, ciphertext: 'v3', deleted: false },
      { fileId: F2, baseRevision: 0, ciphertext: 'bad', deleted: false },
    ]);
    expect(bad).toEqual({ ok: false, conflict: F2 });
    expect(await db.listVersions(A, F1)).toHaveLength(2);
    expect(await db.listVersions(A, F2)).toHaveLength(1);
  });

  it('cannot read another vault’s file or versions', async () => {
    expect(await db.getFile(B, F1)).toBeNull();
    expect(await db.listFiles(B)).toEqual([]);
    expect(await db.listVersions(B, F1)).toEqual([]);
    expect(await db.getVersion(B, F1, 1)).toBeNull();
    expect(await db.putFiles(B, [{ fileId: F3, baseRevision: 0, ciphertext: 'x', deleted: false }])).toEqual({ ok: true, revisions: { [F3]: 1 } });
    expect((await db.getVersion(A, F1, 1))?.ciphertext).toBe('v1');
    expect((await db.getVersion(B, F3, 1))?.ciphertext).toBe('x');
  });

  it('never prunes a version younger than 30 days, even past 20 versions', async () => {
    const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    const fileId = 'c'.repeat(32);
    await db.putFiles(A, [{ fileId, baseRevision: 0, ciphertext: 'r1', deleted: false }]);
    for (let revision = 2; revision <= 25; revision++) {
      await db.putFiles(A, [{ fileId, baseRevision: revision - 1, ciphertext: `r${revision}`, deleted: false }]);
    }
    // Test-only: age revisions 2..25; revision 1 stays young but is outside the last 20.
    await target.age(fileId, 2, old);

    expect(await db.listVersions(A, fileId)).toHaveLength(25);
    await db.pruneHistory(A);
    const kept = (await db.listVersions(A, fileId)).map((v) => v.revision);
    expect(kept).toContain(1);
    for (let revision = 6; revision <= 25; revision++) expect(kept).toContain(revision);
    for (let revision = 2; revision <= 5; revision++) expect(kept).not.toContain(revision);
    expect((await db.usage(A)).bytes).toBeGreaterThan(0);
  });

  it('purges old versions only for the whole vault', async () => {
    const fileId = 'd'.repeat(32);
    await db.putFiles(A, [{ fileId, baseRevision: 0, ciphertext: 'p1', deleted: false }]);
    await db.putFiles(A, [{ fileId, baseRevision: 1, ciphertext: 'p2', deleted: true }]);
    await db.purgeHistory(A, fileId);
    const versions = await db.listVersions(A, fileId);
    expect(versions).toHaveLength(1);
    expect(versions[0]?.ciphertext).toBe('p2');
    expect(versions[0]?.deleted).toBe(true);
  });
});
