/** The sync API: checks every request, then reads or writes encrypted files. */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { CloudDb, DeviceRow, UploadInput } from './db';

export const MAX_BODY_BYTES = 1024 * 1024;
const HOUR = 60 * 60 * 1000;

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'HttpError';
  }
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'Expected a JSON body.');
  }
}

export type LimitKind = 'create' | 'join' | 'upload' | 'request';

export interface ApiOptions {
  /** Counts one attempt; false when the caller has had too many. */
  allow: (kind: LimitKind, key: string) => boolean | Promise<boolean>;
  /** Encrypted bytes one vault may keep, history included. */
  maxVaultBytes: number;
  /** Uploads are refused above this database size, before the provider's own limit breaks every write. */
  maxDbBytes?: number;
  maxUploadsPerDay?: number;
  maxNewVaultsPerDay?: number;
  /** Told about unexpected errors. Never gets a body, token or secret. */
  onError?: (pathname: string, error: unknown) => void;
}

export interface ApiRequest {
  method: string;
  pathname: string;
  authorization: string | null;
  ip: string;
  json: () => Promise<unknown>;
}

export interface ApiResponse {
  status: number;
  body: Record<string, unknown>;
}

const HEX32 = /^[0-9a-fA-F]{32}$/;
const HEX64 = /^[0-9a-fA-F]{64}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const CIPHERTEXT = /^[A-Za-z0-9+/=\s]+$/;
const MAX_CIPHERTEXT = 1024 * 1024;
const MAX_FILES = 200;
const MAX_BATCH = 100;

const sha256hex = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const constantTimeEqual = (a: string, b: string): boolean => {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
};

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new HttpError(400, 'Invalid request.');
  return value as Record<string, unknown>;
}

function hex(value: unknown, pattern: RegExp, name: string): string {
  if (typeof value !== 'string' || !pattern.test(value)) throw new HttpError(400, `Invalid ${name}.`);
  return value.toLowerCase();
}

function bool(value: unknown, name: string): boolean {
  if (typeof value !== 'boolean') throw new HttpError(400, `Invalid ${name}.`);
  return value;
}

function revision(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 1_000_000_000) {
    throw new HttpError(400, 'Invalid revision.');
  }
  return value;
}

function ciphertext(value: unknown): string {
  if (typeof value !== 'string' || value.length > MAX_CIPHERTEXT || !CIPHERTEXT.test(value)) {
    throw new HttpError(400, 'Invalid ciphertext.');
  }
  return value;
}

function uploadInput(value: unknown): UploadInput {
  const b = object(value);
  return {
    fileId: hex(b['fileId'], HEX32, 'fileId'),
    baseRevision: revision(b['baseRevision']),
    ciphertext: ciphertext(b['ciphertext']),
    deleted: bool(b['deleted'], 'deleted'),
  };
}

export function createApi(db: CloudDb, opts: ApiOptions): (req: ApiRequest) => Promise<ApiResponse> {
  const { maxVaultBytes, maxDbBytes = Infinity, maxUploadsPerDay = Infinity, maxNewVaultsPerDay = Infinity } = opts;

  async function limit(kind: LimitKind, ...keys: string[]): Promise<void> {
    for (const key of keys) if (!(await opts.allow(kind, key))) throw new HttpError(429, 'Too many attempts.');
  }

  async function authorize(header: string | null): Promise<DeviceRow> {
    if (!header?.startsWith('Bearer ')) throw new HttpError(401, 'Not authorized.');
    const token = header.slice(7);
    if (!TOKEN.test(token)) throw new HttpError(401, 'Not authorized.');
    const device = await db.getDeviceByHash(sha256hex(token));
    if (!device || device.revoked) throw new HttpError(401, 'Not authorized.');
    // "Last seen" is shown to the minute at best, so writing it once an hour is plenty.
    if (Date.now() - Date.parse(device.lastSeenAt) > HOUR) await db.touchDevice(device.vaultId, device.id);
    return device;
  }

  async function checkSecret(vaultId: string, secret: unknown): Promise<void> {
    const accessSecret = hex(secret, HEX64, 'accessSecret');
    const vault = await db.getVault(vaultId);
    if (!vault || !constantTimeEqual(sha256hex(Buffer.from(accessSecret, 'hex')), vault.accessHash)) {
      throw new HttpError(401, 'Not authorized.');
    }
  }

  async function upload(vaultId: string, items: UploadInput[]): Promise<Record<string, unknown>> {
    const added = items.reduce((sum, i) => sum + i.ciphertext.length, 0);
    let usage = await db.usage(vaultId);
    if (usage.uploadsToday >= maxUploadsPerDay) throw new HttpError(429, 'Too many attempts.');
    if (usage.files + items.filter((i) => i.baseRevision === 0).length > MAX_FILES) throw new HttpError(413, 'Storage limit reached.');
    if (usage.bytes + added > maxVaultBytes) {
      // Only drops history that has already passed the retention rule.
      await db.pruneHistory(vaultId);
      usage = await db.usage(vaultId);
    }
    if (usage.bytes + added > maxVaultBytes || usage.dbBytes + added > maxDbBytes) throw new HttpError(413, 'Storage limit reached.');
    const result = await db.putFiles(vaultId, items);
    if (!result.ok) throw new HttpError(409, 'Revision conflict.');
    await db.pruneHistory(vaultId, items.map((i) => i.fileId));
    return { ok: true, revisions: result.revisions };
  }

  async function handle({ method, pathname, authorization, ip, json }: ApiRequest): Promise<Record<string, unknown>> {
    if (method !== 'POST') throw new HttpError(405, 'Method not allowed.');

    if (pathname === '/api/vault/create') {
      await limit('create', `ip:${ip}`);
      const body = object(await json());
      const vaultId = hex(body['vaultId'], HEX32, 'vaultId');
      const accessSecret = hex(body['accessSecret'], HEX64, 'accessSecret');
      if (maxNewVaultsPerDay !== Infinity && (await db.vaultsSince(Date.now() - 24 * HOUR)) >= maxNewVaultsPerDay) {
        throw new HttpError(429, 'Too many attempts.');
      }
      await db.createVault(vaultId, sha256hex(Buffer.from(accessSecret, 'hex')));
      return { ok: true };
    }

    if (pathname === '/api/vault/join') {
      await limit('join', `ip:${ip}`);
      const body = object(await json());
      const vaultId = hex(body['vaultId'], HEX32, 'vaultId');
      await limit('join', `vault:${vaultId}`);
      await checkSecret(vaultId, body['accessSecret']);
      const token = randomBytes(32).toString('base64url');
      await db.createDevice(vaultId, sha256hex(token));
      return { token };
    }

    // Before the token lookup, so guessing tokens cannot use up the database allowance.
    await limit('request', `ip:${ip}`);
    const device = await authorize(authorization);
    const vaultId = device.vaultId;
    const body = object(await json());

    switch (pathname) {
      case '/api/vault/delete':
      case '/api/vault/purge': {
        await limit('join', `vault:${vaultId}`);
        if (hex(body['vaultId'], HEX32, 'vaultId') !== vaultId) throw new HttpError(403, 'Not authorized.');
        await checkSecret(vaultId, body['accessSecret']);
        if (pathname === '/api/vault/delete') await db.deleteVault(vaultId);
        else await db.purgeHistory(vaultId, body['fileId'] === undefined ? undefined : hex(body['fileId'], HEX32, 'fileId'));
        return { ok: true };
      }
      case '/api/device/list':
        return {
          devices: (await db.listDevices(vaultId)).map((d) => ({
            id: d.id, createdAt: d.createdAt, lastSeenAt: d.lastSeenAt, revoked: d.revoked, current: d.id === device.id,
          })),
        };
      case '/api/device/revoke':
        await db.revokeDevice(vaultId, hex(body['deviceId'], /^.{1,64}$/, 'deviceId'));
        return { ok: true };
      case '/api/file/list':
        return { files: await db.listFiles(vaultId) };
      case '/api/file/download': {
        const version = await db.getVersion(vaultId, hex(body['fileId'], HEX32, 'fileId'), revision(body['revision']));
        if (!version) throw new HttpError(404, 'Not found.');
        return { revision: version.revision, ciphertext: version.ciphertext, deleted: version.deleted };
      }
      case '/api/file/upload':
      case '/api/file/delete':
      case '/api/file/batch': {
        await limit('upload', `ip:${ip}`, `vault:${vaultId}`);
        const raw = pathname === '/api/file/batch' ? body['files'] : [body];
        if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_BATCH) throw new HttpError(400, 'Invalid files.');
        const items = raw.map(uploadInput);
        if (pathname === '/api/file/delete') items[0]!.deleted = true;
        return upload(vaultId, items);
      }
      default:
        throw new HttpError(404, 'Not found.');
    }
  }

  return async (req) => {
    try {
      return { status: 200, body: await handle(req) };
    } catch (e) {
      if (e instanceof HttpError) return { status: e.status, body: { error: e.message } };
      opts.onError?.(req.pathname, e);
      return { status: 500, body: { error: 'Something went wrong.' } };
    }
  };
}
