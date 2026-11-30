import { CorruptVault, WeakPassword, WrongPassword } from './errors';
import { defaultDeriver, type Deriver, type KdfParams } from './kdf';

const enc = new TextEncoder();

export const MAGIC = 'KEVUV1';
export const LEGACY_MAGIC = 'LUVLT1';
export const FORMAT_VERSION = 1;
export const ALG_ARGON2ID_AES256GCM = 1;

export const SALT_LEN = 16;
export const NONCE_LEN = 12;
export const TAG_LEN = 16;
export const HEADER_HEAD_LEN = 17;
export const HEADER_LEN = HEADER_HEAD_LEN + SALT_LEN + NONCE_LEN;

export const DEFAULT_PARAMS: KdfParams = { timeCost: 4, memoryKib: 256 * 1024, parallelism: 4 };

export const MAX_TIME_COST = 64;
export const MAX_MEMORY_KIB = 4 * 1024 * 1024;
export const MAX_PARALLELISM = 64;
/** What a browser tab can realistically allocate. Files that ask for more are refused with a clear error. */
export const BROWSER_MAX_MEMORY_KIB = 1024 * 1024;

export const MIN_PASSWORD_LEN = 8;

export const FILE_PREFIX = btoa(MAGIC);
export const LEGACY_PREFIX = btoa(LEGACY_MAGIC);

export function validatePassword(password: unknown): asserts password is string {
  if (typeof password !== 'string') throw new WeakPassword('password must be text');
  if (Array.from(password).length < MIN_PASSWORD_LEN) {
    throw new WeakPassword(`master password must be at least ${MIN_PASSWORD_LEN} characters`);
  }
}

export interface EncryptOptions {
  params?: Partial<KdfParams>;
  enforcePolicy?: boolean;
  verify?: boolean;
  derive?: Deriver;
}

function randomBytes(n: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(n);
  crypto.getRandomValues(out);
  return out;
}

function b64Wrap(data: Uint8Array, width = 76): string {
  let bin = '';
  for (let i = 0; i < data.length; i += 0x8000) bin += String.fromCharCode(...data.subarray(i, i + 0x8000));
  const b64 = btoa(bin);
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += width) lines.push(b64.slice(i, i + width));
  return lines.join('\n');
}

function b64Unwrap(text: string): Uint8Array<ArrayBuffer> {
  const cleaned = text.replace(/\s+/g, '');
  if (cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) throw new CorruptVault('file is not valid Base64');
  let bin: string;
  try {
    bin = atob(cleaned);
  } catch {
    throw new CorruptVault('file is not valid Base64');
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function packHeader(p: KdfParams, salt: Uint8Array, nonce: Uint8Array): Uint8Array<ArrayBuffer> {
  const header = new Uint8Array(HEADER_LEN);
  const view = new DataView(header.buffer);
  header.set(enc.encode(MAGIC), 0);
  view.setUint8(6, FORMAT_VERSION);
  view.setUint8(7, ALG_ARGON2ID_AES256GCM);
  view.setUint32(8, p.timeCost, false);
  view.setUint32(12, p.memoryKib, false);
  view.setUint8(16, p.parallelism);
  header.set(salt, HEADER_HEAD_LEN);
  header.set(nonce, HEADER_HEAD_LEN + SALT_LEN);
  return header;
}

async function importKey(raw: Uint8Array): Promise<CryptoKey> {
  const copy = raw.slice();
  try {
    return await crypto.subtle.importKey('raw', copy, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  } finally {
    copy.fill(0);
  }
}

export async function encrypt(plaintext: string, password: string, opts: EncryptOptions = {}): Promise<string> {
  if (opts.enforcePolicy ?? true) validatePassword(password);
  const params: KdfParams = { ...DEFAULT_PARAMS, ...opts.params };
  const derive = opts.derive ?? defaultDeriver;
  const salt = randomBytes(SALT_LEN);
  const nonce = randomBytes(NONCE_LEN);
  const header = packHeader(params, salt, nonce);

  const raw = await derive(enc.encode(password), salt, params);
  let key: CryptoKey;
  try {
    key = await importKey(raw);
  } finally {
    raw.fill(0);
  }
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: header, tagLength: 128 }, key, enc.encode(plaintext)));
  const blob = new Uint8Array(HEADER_LEN + ct.length);
  blob.set(header, 0);
  blob.set(ct, HEADER_LEN);
  const token = b64Wrap(blob);

  if (opts.verify) {
    const back = b64Unwrap(token);
    const same = back.length === blob.length && back.every((b, i) => b === blob[i]);
    const check = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce, additionalData: header, tagLength: 128 }, key, back.subarray(HEADER_LEN)));
    if (!same || new TextDecoder('utf-8', { ignoreBOM: true }).decode(check) !== plaintext) throw new CorruptVault('encryption check failed');
  }
  return token;
}

export async function decrypt(token: string, password: string, derive: Deriver = defaultDeriver): Promise<string> {
  const blob = b64Unwrap(token);
  if (blob.length < HEADER_LEN + TAG_LEN) throw new CorruptVault('file is too short to be a valid vault');

  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const magic = new TextDecoder().decode(blob.subarray(0, 6));
  const version = view.getUint8(6);
  const alg = view.getUint8(7);
  const params: KdfParams = { timeCost: view.getUint32(8, false), memoryKib: view.getUint32(12, false), parallelism: view.getUint8(16) };

  if (magic !== MAGIC && magic !== LEGACY_MAGIC) throw new CorruptVault('not a kevu profile file (bad magic)');
  if (version !== FORMAT_VERSION) throw new CorruptVault(`unsupported vault version ${version}`);
  if (alg !== ALG_ARGON2ID_AES256GCM) throw new CorruptVault(`unsupported algorithm id ${alg}`);
  if (params.timeCost < 1 || params.timeCost > MAX_TIME_COST) throw new CorruptVault('vault header has out-of-range time_cost');
  if (params.memoryKib < 8 || params.memoryKib > MAX_MEMORY_KIB) throw new CorruptVault('vault header has out-of-range memory_cost');
  if (params.parallelism < 1 || params.parallelism > MAX_PARALLELISM) throw new CorruptVault('vault header has out-of-range parallelism');
  if (params.memoryKib > BROWSER_MAX_MEMORY_KIB) throw new CorruptVault('vault needs more memory than a browser can give it');

  const header = blob.slice(0, HEADER_LEN);
  const salt = blob.slice(HEADER_HEAD_LEN, HEADER_HEAD_LEN + SALT_LEN);
  const nonce = blob.slice(HEADER_HEAD_LEN + SALT_LEN, HEADER_LEN);
  const ct = blob.slice(HEADER_LEN);

  let raw: Uint8Array;
  try {
    raw = await derive(enc.encode(password), salt, params);
  } catch {
    throw new CorruptVault('vault header has unusable key derivation settings');
  }
  let key: CryptoKey;
  try {
    key = await importKey(raw);
  } finally {
    raw.fill(0);
  }
  let pt: Uint8Array;
  try {
    pt = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce, additionalData: header, tagLength: 128 }, key, ct));
  } catch {
    throw new WrongPassword('incorrect password or the file was modified');
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(pt);
  } catch {
    throw new CorruptVault('decrypted data is not valid UTF-8');
  }
}

export const isVaultToken = (token: string): boolean => token.startsWith(FILE_PREFIX) || token.startsWith(LEGACY_PREFIX);
export const isLegacyToken = (token: string): boolean => token.startsWith(LEGACY_PREFIX);
