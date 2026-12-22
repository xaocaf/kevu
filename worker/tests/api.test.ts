import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CloudDb } from '../src/db';
import { startTarget, type Target } from './target';

const A = 'a'.repeat(32);
const B = 'b'.repeat(32);
const SECRET_A = '1'.repeat(64);
const SECRET_B = '2'.repeat(64);
const F = (c: string) => c.repeat(32);

let db: CloudDb;
let base: string;

const post = async (path: string, body: unknown, token?: string) => {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: JSON.parse(text) as Record<string, unknown>, text };
};

describe('sync API', () => {
  let target: Target;
  beforeAll(async () => {
    target = await startTarget();
    ({ db, base } = target);
  });
  afterAll(() => target?.close());

  let tokenA = '';

  it('creates and joins a vault with an access secret, never the phrase', async () => {
    expect((await post('/api/vault/create', { vaultId: A, accessSecret: SECRET_A })).status).toBe(200);
    expect((await post('/api/vault/create', { vaultId: B, accessSecret: SECRET_B })).status).toBe(200);
    const wrong = await post('/api/vault/join', { vaultId: A, accessSecret: '3'.repeat(64) });
    expect(wrong.status).toBe(401);
    const joined = await post('/api/vault/join', { vaultId: A, accessSecret: SECRET_A });
    expect(joined.status).toBe(200);
    expect(typeof joined.data['token']).toBe('string');
    tokenA = joined.data['token'] as string;
    expect(joined.text).not.toContain(SECRET_A);
    expect((await post('/api/file/list', {}, 'bad-token')).status).toBe(401);
    expect((await post('/api/file/list', {})).status).toBe(401);
  });

  it('applies compare-and-swap, download, delete-as-new-version and batch rollback', async () => {
    expect((await post('/api/file/upload', { fileId: F('c'), baseRevision: 0, ciphertext: 'QQ==', deleted: false }, tokenA)).status).toBe(200);
    expect((await post('/api/file/upload', { fileId: F('c'), baseRevision: 0, ciphertext: 'Qg==', deleted: false }, tokenA)).status).toBe(409);
    const got = await post('/api/file/download', { fileId: F('c'), revision: 1 }, tokenA);
    expect(got.data['ciphertext']).toBe('QQ==');

    expect((await post('/api/file/delete', { fileId: F('d'), baseRevision: 0, ciphertext: 'QQ==', deleted: false }, tokenA)).status).toBe(200);
    expect((await post('/api/file/delete', { fileId: F('d'), baseRevision: 1, ciphertext: 'Qg==', deleted: false }, tokenA)).status).toBe(200);
    const versions = await db.listVersions(A, F('d'));
    expect(versions).toHaveLength(2);
    expect(versions[1]?.deleted).toBe(true);

    const batch = await post('/api/file/batch', {
      files: [
        { fileId: F('e'), baseRevision: 0, ciphertext: 'QQ==', deleted: false },
        { fileId: F('9'), baseRevision: 5, ciphertext: 'Qg==', deleted: false },
      ],
    }, tokenA);
    expect(batch.status).toBe(409);
    expect(await db.getFile(A, F('e'))).toBeNull();
  });

  it('lets only one of two concurrent uploads with the same base revision win', async () => {
    const fileId = F('8');
    const body = { fileId, baseRevision: 0, ciphertext: 'QQ==', deleted: false };
    const results = await Promise.all([post('/api/file/upload', body, tokenA), post('/api/file/upload', body, tokenA)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await db.listVersions(A, fileId)).toHaveLength(1);
  });

  it('scopes every request to the authenticated vault and revokes devices', async () => {
    const tokenB = (await post('/api/vault/join', { vaultId: B, accessSecret: SECRET_B })).data['token'] as string;
    await post('/api/file/upload', { fileId: F('7'), baseRevision: 0, ciphertext: 'Qg==', deleted: false }, tokenB);
    expect((await post('/api/file/download', { fileId: F('7'), revision: 1 }, tokenA)).status).toBe(404);
    expect((await post('/api/file/list', {}, tokenA)).data['files']).not.toContainEqual(expect.objectContaining({ id: F('7') }));

    const devices = (await post('/api/device/list', {}, tokenA)).data['devices'] as Array<{ id: string; current: boolean }>;
    expect(devices.filter((d) => d.current)).toHaveLength(1);
    for (const device of devices) await post('/api/device/revoke', { deviceId: device.id }, tokenA);
    expect((await post('/api/file/list', {}, tokenA)).status).toBe(401);
  });

  it('rate limits vault creation by IP', async () => {
    for (let i = 0; i < 8; i++) await post('/api/vault/create', { vaultId: (i + 10).toString(16).padStart(32, '0'), accessSecret: SECRET_A });
    const last = await post('/api/vault/create', { vaultId: 'ff'.padStart(32, 'f'), accessSecret: SECRET_A });
    expect(last.status).toBe(429);
  });
});
