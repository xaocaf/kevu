/** Cloudflare D1 storage. Written to stay inside the free daily allowance: checks
 *  read running totals, and an upload writes a handful of rows. */

export interface VaultRow {
  id: string;
  accessHash: string;
  createdAt: string;
}

export interface DeviceRow {
  id: string;
  vaultId: string;
  tokenHash: string;
  createdAt: string;
  lastSeenAt: string;
  revoked: boolean;
}

export interface FileRow {
  id: string;
  vaultId: string;
  revision: number;
  updatedAt: string;
}

export interface VersionRow {
  fileId: string;
  revision: number;
  ciphertext: string;
  deleted: boolean;
  createdAt: string;
}

export interface UploadInput {
  fileId: string;
  baseRevision: number;
  ciphertext: string;
  deleted: boolean;
}

export interface Usage {
  files: number;
  bytes: number;
  /** Size of the whole database; 0 when the database has no limit worth checking. */
  dbBytes: number;
  uploadsToday: number;
}

export type UploadResult = { ok: true; revisions: Record<string, number> } | { ok: false; conflict: string };

export interface CloudDb {
  createVault(id: string, accessHash: string): Promise<void>;
  getVault(id: string): Promise<VaultRow | null>;
  deleteVault(id: string): Promise<void>;

  createDevice(vaultId: string, tokenHash: string): Promise<DeviceRow>;
  getDeviceByHash(tokenHash: string): Promise<DeviceRow | null>;
  listDevices(vaultId: string): Promise<DeviceRow[]>;
  revokeDevice(vaultId: string, deviceId: string): Promise<void>;
  touchDevice(vaultId: string, deviceId: string): Promise<void>;

  getFile(vaultId: string, fileId: string): Promise<FileRow | null>;
  listFiles(vaultId: string): Promise<FileRow[]>;
  /** Atomic compare-and-swap for all items: either every revision advances or none do. */
  putFiles(vaultId: string, inputs: UploadInput[]): Promise<UploadResult>;
  listVersions(vaultId: string, fileId: string): Promise<VersionRow[]>;
  getVersion(vaultId: string, fileId: string, revision: number): Promise<VersionRow | null>;

  usage(vaultId: string): Promise<Usage>;
  /** Vaults created since a time in milliseconds. */
  vaultsSince(time: number): Promise<number>;
  /** Normal retention: last 20 versions, but never anything younger than 30 days. */
  pruneHistory(vaultId: string, fileIds?: string[]): Promise<void>;
  /** Only callable after the access secret was verified: removes versions older than the latest. */
  purgeHistory(vaultId: string, fileId?: string): Promise<void>;
}

const DAY = 24 * 60 * 60 * 1000;
const KEEP_VERSIONS = 20;
const MIN_AGE_DAYS = 30;

/** The parts of a D1 binding used here. */
export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[]; meta: { size_after?: number; changes?: number } }>;
}
export interface D1Like {
  prepare(sql: string): D1Statement;
  batch(statements: D1Statement[]): Promise<{ meta: { changes?: number } }[]>;
}

interface DeviceRaw { id: string; vaultId: string; tokenHash: string; createdAt: number; lastSeenAt: number; revoked: number }
interface FileRaw { id: string; vaultId: string; revision: number; updatedAt: number }
interface VersionRaw { fileId: string; revision: number; ciphertext: string; deleted: number; createdAt: number }

const iso = (ms: number): string => new Date(ms).toISOString();
const device = (d: DeviceRaw): DeviceRow => ({ ...d, createdAt: iso(d.createdAt), lastSeenAt: iso(d.lastSeenAt), revoked: !!d.revoked });
const file = (f: FileRaw): FileRow => ({ ...f, updatedAt: iso(f.updatedAt) });
const version = (v: VersionRaw): VersionRow => ({ ...v, deleted: !!v.deleted, createdAt: iso(v.createdAt) });

const FILE = 'id, vaultId, revision, updatedAt';
const VERSION = 'v.fileId, v.revision, v.ciphertext, v.deleted, v.createdAt';

export class D1CloudDb implements CloudDb {
  constructor(private readonly db: D1Like) {}

  private sql(text: string, ...values: unknown[]): D1Statement {
    return this.db.prepare(text).bind(...values);
  }

  async createVault(id: string, accessHash: string): Promise<void> {
    await this.sql('INSERT INTO Vault (id, accessHash, createdAt) VALUES (?, ?, ?)', id, accessHash, Date.now()).all();
  }

  async getVault(id: string): Promise<VaultRow | null> {
    const v = await this.sql('SELECT id, accessHash, createdAt FROM Vault WHERE id = ?', id)
      .first<{ id: string; accessHash: string; createdAt: number }>();
    return v && { ...v, createdAt: iso(v.createdAt) };
  }

  async deleteVault(id: string): Promise<void> {
    await this.sql('DELETE FROM Vault WHERE id = ?', id).all();
  }

  async vaultsSince(time: number): Promise<number> {
    return (await this.sql('SELECT COUNT(*) AS n FROM Vault WHERE createdAt >= ?', time).first<{ n: number }>())?.n ?? 0;
  }

  async createDevice(vaultId: string, tokenHash: string): Promise<DeviceRow> {
    const now = Date.now();
    const row: DeviceRaw = { id: crypto.randomUUID(), vaultId, tokenHash, createdAt: now, lastSeenAt: now, revoked: 0 };
    await this.sql('INSERT INTO Device (id, vaultId, tokenHash, createdAt, lastSeenAt) VALUES (?, ?, ?, ?, ?)',
      row.id, vaultId, tokenHash, now, now).all();
    return device(row);
  }

  async getDeviceByHash(tokenHash: string): Promise<DeviceRow | null> {
    const d = await this.sql('SELECT * FROM Device WHERE tokenHash = ?', tokenHash).first<DeviceRaw>();
    return d && device(d);
  }

  async listDevices(vaultId: string): Promise<DeviceRow[]> {
    return (await this.sql('SELECT * FROM Device WHERE vaultId = ? ORDER BY createdAt', vaultId).all<DeviceRaw>()).results.map(device);
  }

  async revokeDevice(vaultId: string, deviceId: string): Promise<void> {
    await this.sql('UPDATE Device SET revoked = 1 WHERE id = ? AND vaultId = ?', deviceId, vaultId).all();
  }

  async touchDevice(vaultId: string, deviceId: string): Promise<void> {
    await this.sql('UPDATE Device SET lastSeenAt = ? WHERE id = ? AND vaultId = ?', Date.now(), deviceId, vaultId).all();
  }

  async getFile(vaultId: string, fileId: string): Promise<FileRow | null> {
    const f = await this.sql(`SELECT ${FILE} FROM SyncFile WHERE id = ? AND vaultId = ?`, fileId, vaultId).first<FileRaw>();
    return f && file(f);
  }

  async listFiles(vaultId: string): Promise<FileRow[]> {
    return (await this.sql(`SELECT ${FILE} FROM SyncFile WHERE vaultId = ? ORDER BY id`, vaultId).all<FileRaw>()).results.map(file);
  }

  /** One batch is one transaction. A stale revision makes a statement fail, which undoes all of it. */
  async putFiles(vaultId: string, inputs: UploadInput[]): Promise<UploadResult> {
    const now = Date.now();
    const today = Math.floor(now / DAY);
    const revisions: Record<string, number> = {};
    const statements: D1Statement[] = [];
    let added = 0;
    for (const { fileId, baseRevision, ciphertext, deleted } of inputs) {
      const next = baseRevision + 1;
      statements.push(baseRevision === 0
        ? this.sql('INSERT INTO SyncFile (id, vaultId, revision, updatedAt) VALUES (?, ?, 1, ?)', fileId, vaultId, now)
        : this.sql('UPDATE SyncFile SET revision = ?, updatedAt = ? WHERE id = ? AND vaultId = ? AND revision = ?', next, now, fileId, vaultId, baseRevision));
      // The subquery is null when this vault's file is not at `next`, and fileId may not be null.
      statements.push(this.sql(
        `INSERT INTO SyncVersion (fileId, revision, createdAt, deleted, size, ciphertext)
         VALUES ((SELECT id FROM SyncFile WHERE id = ? AND vaultId = ? AND revision = ?), ?, ?, ?, ?, ?)`,
        fileId, vaultId, next, next, now, deleted ? 1 : 0, ciphertext.length, ciphertext));
      revisions[fileId] = next;
      added += ciphertext.length;
    }
    statements.push(this.sql(
      'UPDATE Vault SET bytes = bytes + ?, uploads = CASE WHEN uploadDay = ? THEN uploads + 1 ELSE 1 END, uploadDay = ? WHERE id = ?',
      added, today, today, vaultId));
    try {
      await this.db.batch(statements);
      return { ok: true, revisions };
    } catch (e) {
      if (!/(UNIQUE|NOT NULL) constraint failed/i.test(String(e))) throw e;
      const current = new Map((await this.listFiles(vaultId)).map((f) => [f.id, f.revision]));
      const stale = inputs.find((i) => (current.get(i.fileId) ?? 0) !== i.baseRevision) ?? inputs[0]!;
      return { ok: false, conflict: stale.fileId };
    }
  }

  async listVersions(vaultId: string, fileId: string): Promise<VersionRow[]> {
    const { results } = await this.sql(
      `SELECT ${VERSION} FROM SyncVersion v JOIN SyncFile f ON f.id = v.fileId WHERE v.fileId = ? AND f.vaultId = ? ORDER BY v.revision`,
      fileId, vaultId).all<VersionRaw>();
    return results.map(version);
  }

  async getVersion(vaultId: string, fileId: string, revision: number): Promise<VersionRow | null> {
    const v = await this.sql(
      `SELECT ${VERSION} FROM SyncVersion v JOIN SyncFile f ON f.id = v.fileId WHERE v.fileId = ? AND v.revision = ? AND f.vaultId = ?`,
      fileId, revision, vaultId).first<VersionRaw>();
    return v && version(v);
  }

  async usage(vaultId: string): Promise<Usage> {
    const { results, meta } = await this.sql(
      'SELECT bytes, uploads, uploadDay, (SELECT COUNT(*) FROM SyncFile WHERE vaultId = Vault.id) AS files FROM Vault WHERE id = ?',
      vaultId).all<{ bytes: number; uploads: number; uploadDay: number; files: number }>();
    const v = results[0];
    return {
      files: v?.files ?? 0, bytes: v?.bytes ?? 0, dbBytes: meta.size_after ?? 0,
      uploadsToday: v?.uploadDay === Math.floor(Date.now() / DAY) ? v.uploads : 0,
    };
  }

  async pruneHistory(vaultId: string, fileIds?: string[]): Promise<void> {
    await this.dropVersions(vaultId, KEEP_VERSIONS, Date.now() - MIN_AGE_DAYS * DAY, fileIds);
  }

  async purgeHistory(vaultId: string, fileId?: string): Promise<void> {
    await this.dropVersions(vaultId, 1, Number.MAX_SAFE_INTEGER, fileId === undefined ? undefined : [fileId]);
  }

  /** Revisions have no gaps at the end, so "the newest n" is a range and needs no sorting. */
  private async dropVersions(vaultId: string, keep: number, before: number, fileIds?: string[]): Promise<void> {
    const { results } = await this.sql(
      `SELECT v.fileId, v.revision FROM SyncFile f JOIN SyncVersion v ON v.fileId = f.id AND v.revision <= f.revision - ?
       WHERE f.vaultId = ? ${fileIds ? 'AND f.id IN (SELECT value FROM json_each(?))' : ''} AND v.createdAt < ?`,
      keep, vaultId, ...(fileIds ? [JSON.stringify(fileIds)] : []), before).all<{ fileId: string; revision: number }>();
    if (!results.length) return;
    await this.db.batch([
      this.sql(
        `DELETE FROM SyncVersion WHERE (fileId, revision) IN
         (SELECT json_extract(value, '$.fileId'), json_extract(value, '$.revision') FROM json_each(?))`,
        JSON.stringify(results)),
      this.sql(
        `UPDATE Vault SET bytes = (SELECT COALESCE(SUM(v.size), 0) FROM SyncFile f JOIN SyncVersion v ON v.fileId = f.id
         WHERE f.vaultId = Vault.id) WHERE id = ?`, vaultId),
    ]);
  }
}
