import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CloudDb } from '../src/db';
import { startTarget, type Target } from './target';

const VAULT_DELETE = 'a'.repeat(32);
const VAULT_PURGE = 'b'.repeat(32);
const SECRET_DELETE = '1'.repeat(64);
const SECRET_PURGE = '2'.repeat(64);
let db: CloudDb;
let base: string;

const post = async (path: string, body: unknown, token?: string) => {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: (await res.json()) as Record<string, unknown> };
};

describe('destructive actions require the access secret', () => {
  let target: Target;
  beforeAll(async () => {
    target = await startTarget({ MAX_VAULT_BYTES: 200 });
    ({ db, base } = target);
  });
  afterAll(() => target?.close());

  it('does not prune history to make room when storage is full', async () => {
    await post('/api/vault/create', { vaultId: VAULT_DELETE, accessSecret: SECRET_DELETE });
    const token = (await post('/api/vault/join', { vaultId: VAULT_DELETE, accessSecret: SECRET_DELETE })).data['token'] as string;
    const fileId = 'c'.repeat(32);
    expect((await post('/api/file/upload', { fileId, baseRevision: 0, ciphertext: 'QQ==', deleted: false }, token)).status).toBe(200);
    const full = await post('/api/file/upload', { fileId, baseRevision: 1, ciphertext: 'x'.repeat(250), deleted: false }, token);
    expect(full.status).toBe(413);
    expect(await db.listVersions(VAULT_DELETE, fileId)).toHaveLength(1);
  });

  it('a stolen device token cannot delete a vault or purge history', async () => {
    await post('/api/vault/create', { vaultId: VAULT_PURGE, accessSecret: SECRET_PURGE });
    const token = (await post('/api/vault/join', { vaultId: VAULT_PURGE, accessSecret: SECRET_PURGE })).data['token'] as string;
    const fileId = 'd'.repeat(32);
    await post('/api/file/upload', { fileId, baseRevision: 0, ciphertext: 'QQ==', deleted: false }, token);
    await post('/api/file/upload', { fileId, baseRevision: 1, ciphertext: 'Qg==', deleted: false }, token);

    expect((await post('/api/vault/delete', { vaultId: VAULT_PURGE }, token)).status).toBe(400);
    expect((await post('/api/vault/delete', { vaultId: VAULT_PURGE, accessSecret: '9'.repeat(64) }, token)).status).toBe(401);
    expect((await post('/api/vault/purge', { vaultId: VAULT_PURGE }, token)).status).toBe(400);
    expect(await db.listVersions(VAULT_PURGE, fileId)).toHaveLength(2);
    expect(await db.getVault(VAULT_PURGE)).not.toBeNull();

    expect((await post('/api/vault/purge', { vaultId: VAULT_PURGE, accessSecret: SECRET_PURGE }, token)).status).toBe(200);
    expect(await db.listVersions(VAULT_PURGE, fileId)).toHaveLength(1);
    expect((await post('/api/vault/delete', { vaultId: VAULT_PURGE, accessSecret: SECRET_PURGE }, token)).status).toBe(200);
    expect(await db.getVault(VAULT_PURGE)).toBeNull();
  });
});
