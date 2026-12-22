import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clientKey } from '../src/clientKey';
import { D1CloudDb, type D1Like, type D1Statement } from '../src/db';
import { HEADERS } from '../src/headers';
import { SITE, startTarget, type Target } from './target';

const V = 'a'.repeat(32);
const SECRET = '1'.repeat(64);
const F = (c: string) => c.repeat(32);
const DAY = 24 * 60 * 60 * 1000;

/** Counts billed rows and round trips the way D1 reports them. */
function metered(d1: D1Like) {
  const total = { calls: 0, read: 0, written: 0 };
  const add = (r: unknown) => {
    const m = (r as { meta?: { rows_read?: number; rows_written?: number } }).meta;
    total.read += m?.rows_read ?? 0;
    total.written += m?.rows_written ?? 0;
  };
  const real = new WeakMap<object, D1Statement>();
  const wrap = (s: D1Statement): D1Statement => {
    const w: D1Statement = {
      bind: (...v) => wrap(s.bind(...v)),
      first: async <T>() => { const r = await s.all<T>(); total.calls++; add(r); return r.results[0] ?? null; },
      all: async <T>() => { const r = await s.all<T>(); total.calls++; add(r); return r; },
    };
    real.set(w, s);
    return w;
  };
  const db: D1Like = {
    prepare: (sql) => wrap(d1.prepare(sql)),
    batch: async (list) => { const r = await d1.batch(list.map((s) => real.get(s)!)); total.calls++; r.forEach(add); return r; },
  };
  return { db: new D1CloudDb(db), total, reset: () => Object.assign(total, { calls: 0, read: 0, written: 0 }) };
}

describe('worker', () => {
  let t: Target;
  let token = '';
  const post = async (path: string, body: unknown, auth?: string, headers: Record<string, string> = {}) => {
    const res = await fetch(`${t.base}${path}`, {
      method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${auth}` } : {}), ...headers },
    });
    return { status: res.status, headers: res.headers, data: (await res.json()) as Record<string, unknown> };
  };

  beforeAll(async () => {
    t = await startTarget({ MAX_UPLOADS_PER_DAY: 12, MAX_NEW_VAULTS_PER_DAY: 2 });
    await post('/api/vault/create', { vaultId: V, accessSecret: SECRET });
    token = (await post('/api/vault/join', { vaultId: V, accessSecret: SECRET })).data['token'] as string;
  });
  afterAll(() => t?.close());

  it('sends strict headers and answers only allowed websites', async () => {
    const list = (origin?: string, method = 'POST') => fetch(`${t.base}/api/file/list`, {
      method, headers: { authorization: `Bearer ${token}`, ...(origin === undefined ? {} : { origin }) },
      ...(method === 'POST' ? { body: '{}' } : {}),
    });
    const site = await list(SITE);
    expect(site.status).toBe(200);
    expect(site.headers.get('access-control-allow-origin')).toBe(SITE);
    expect(site.headers.get('access-control-allow-credentials')).toBeNull();
    for (const [k, v] of Object.entries(HEADERS)) expect(`${k}: ${site.headers.get(k)}`).toBe(`${k}: ${v}`);

    const preflight = await list(SITE, 'OPTIONS');
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-headers')).toBe('authorization, content-type');

    for (const origin of ['https://evil.example', 'null', `${SITE}.evil.example`]) {
      for (const method of ['POST', 'OPTIONS']) {
        const res = await list(origin, method);
        expect(`${origin} ${res.status}`).toBe(`${origin} 403`);
        expect(res.headers.get('access-control-allow-origin')).toBeNull();
      }
    }

    // The desktop app sends no origin.
    const desktop = await list();
    expect(desktop.status).toBe(200);
    expect(desktop.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('refuses other methods, unknown paths, bad JSON and oversized bodies', async () => {
    expect((await fetch(`${t.base}/api/file/list`)).status).toBe(405);
    expect((await post('/api/nothing', {}, token)).status).toBe(404);
    expect((await post('/api/file/list', '{', token)).status).toBe(400);
    expect((await post('/api/file/upload', 'x'.repeat(1024 * 1024 + 1), token)).status).toBe(413);
  });

  it('stores only hashes and ciphertext', async () => {
    await post('/api/file/upload', { fileId: F('1'), baseRevision: 0, ciphertext: 'QQ==', deleted: false }, token);
    const stored = await t.dump();
    expect(stored).toContain('QQ==');
    expect(stored).not.toContain(SECRET);
    expect(stored).not.toContain(token);
  });

  it('refuses an upload when another device is already one revision ahead', async () => {
    const file = { fileId: F('2'), ciphertext: 'QQ==', deleted: false };
    await t.db.putFiles(V, [{ ...file, baseRevision: 0 }]);
    await t.db.putFiles(V, [{ ...file, baseRevision: 1 }]);
    expect(await t.db.putFiles(V, [{ ...file, baseRevision: 1, ciphertext: 'Qg==' }])).toEqual({ ok: false, conflict: F('2') });
    expect(await t.db.putFiles(V, [{ ...file, baseRevision: 7 }])).toEqual({ ok: false, conflict: F('2') });
    expect((await t.db.getVersion(V, F('2'), 2))?.ciphertext).toBe('QQ==');
    expect(await t.db.listVersions(V, F('2'))).toHaveLength(2);
  });

  it('keeps the running size equal to what is stored, through conflicts, pruning and purging', async () => {
    const real = async () => (await t.d1.prepare('SELECT SUM(LENGTH(ciphertext)) AS n FROM SyncVersion').first<{ n: number }>())!.n;
    const fileId = F('3');
    for (let i = 0; i < 25; i++) await t.db.putFiles(V, [{ fileId, baseRevision: i, ciphertext: 'A'.repeat(i + 1), deleted: false }]);
    expect((await t.db.usage(V)).bytes).toBe(await real());
    await t.age(fileId, 1, new Date(Date.now() - 40 * DAY));
    await t.db.pruneHistory(V, [fileId]);
    expect(await t.db.listVersions(V, fileId)).toHaveLength(20);
    expect((await t.db.usage(V)).bytes).toBe(await real());
    await t.db.purgeHistory(V);
    expect(await t.db.listVersions(V, fileId)).toHaveLength(1);
    expect((await t.db.usage(V)).bytes).toBe(await real());
  });

  it('costs few rows, however long the history is', async () => {
    const m = metered(t.d1);
    const fileId = F('4');
    for (let i = 0; i < 40; i++) await t.db.putFiles(V, [{ fileId, baseRevision: i, ciphertext: 'QUFB', deleted: false }]);
    m.reset();
    await m.db.usage(V);
    await m.db.putFiles(V, [{ fileId, baseRevision: 40, ciphertext: 'QUFB', deleted: false }]);
    await m.db.pruneHistory(V, [fileId]);
    expect(m.total.calls).toBeLessThanOrEqual(3);
    expect(m.total.written).toBeLessThanOrEqual(5);
    expect(m.total.read).toBeLessThanOrEqual(80);
    m.reset();
    await m.db.listFiles(V);
    expect(m.total.written).toBe(0);
    expect(m.total.read).toBeLessThanOrEqual(10);
  });

  it('writes "last seen" at most once an hour', async () => {
    const seen = async () => (await t.db.listDevices(V))[0]!.lastSeenAt;
    const before = await seen();
    await post('/api/file/list', {}, token);
    expect(await seen()).toBe(before);
    await t.d1.prepare('UPDATE Device SET lastSeenAt = ?').bind(Date.now() - 2 * 60 * 60 * 1000).all();
    await post('/api/file/list', {}, token);
    expect(Date.parse(await seen())).toBeGreaterThanOrEqual(Date.parse(before));
  });

  it('caps uploads per vault and new vaults per day', async () => {
    await t.d1.prepare('UPDATE Vault SET uploads = 11, uploadDay = ?').bind(Math.floor(Date.now() / DAY)).all();
    const up = (c: string) => post('/api/file/upload', { fileId: F(c), baseRevision: 0, ciphertext: 'QQ==', deleted: false }, token);
    expect((await up('5')).status).toBe(200);
    expect((await up('6')).status).toBe(429);
    await t.d1.prepare('UPDATE Vault SET uploadDay = uploadDay - 1').bind().all();
    expect((await up('6')).status).toBe(200);

    expect((await post('/api/vault/create', { vaultId: F('b'), accessSecret: SECRET })).status).toBe(200);
    expect((await post('/api/vault/create', { vaultId: F('c'), accessSecret: SECRET })).status).toBe(429);
  });

  it('groups an IPv6 network and keeps IPv4 addresses apart', () => {
    expect(clientKey('203.0.113.7')).toBe('203.0.113.7');
    expect(clientKey('2001:db8:1:2:aaaa::1')).toBe(clientKey('2001:0DB8:1:2:ffff:1:2:3'));
    expect(clientKey('2001:db8::1')).toBe('2001:db8:0:0');
    expect(clientKey('2001:db8:1:3::1')).not.toBe(clientKey('2001:db8:1:2::1'));
    expect(clientKey(null)).toBe('unknown');
  });
});

describe('worker with a nearly full database', () => {
  it('refuses uploads but keeps serving what is stored', async () => {
    const t = await startTarget({ MAX_DB_BYTES: 1 });
    try {
      await t.db.createVault(V, 'x');
      const { createHash } = await import('node:crypto');
      const token = 'A'.repeat(43);
      await t.db.createDevice(V, createHash('sha256').update(token).digest('hex'));
      await t.db.putFiles(V, [{ fileId: F('1'), baseRevision: 0, ciphertext: 'QQ==', deleted: false }]);
      const post = (path: string, body: unknown) => fetch(`${t.base}${path}`, {
        method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body),
      });
      expect((await post('/api/file/upload', { fileId: F('1'), baseRevision: 1, ciphertext: 'Qg==', deleted: false })).status).toBe(413);
      expect(await (await post('/api/file/download', { fileId: F('1'), revision: 1 })).json()).toMatchObject({ ciphertext: 'QQ==' });
    } finally {
      await t.close();
    }
  });
});
