/** Outer KEVUS1 envelope: AES-256-GCM under the wrap key around an existing
 *  KEVUV1 token, a folder name and a deleted flag. Each write uses a fresh nonce.
 *  The file id is random, never derived from the folder name. */

import { isVaultToken } from '../../crypto/vault';

export const SYNC_MAGIC = 'KEVUS1';
export const SYNC_FORMAT_VERSION = 1;
export const SYNC_NONCE_LEN = 12;
export const SYNC_FILE_ID_LEN = 16;
export const SYNC_HEADER_LEN = 6 + 1 + SYNC_NONCE_LEN;
const TAG_LEN = 16;
const enc = new TextEncoder();

export class SyncEnvelopeError extends Error {
  override name = 'SyncEnvelopeError';
}

export interface SyncItem {
  name: string;
  token: string;
  deleted: boolean;
}

export interface EnvelopeContext {
  vaultId: Uint8Array;
  fileId: Uint8Array;
  revision: number;
}

/** Fixed-width fields make the AAD unambiguous: magic(6) | version(1) |
 *  vaultId(16) | fileId(16) | revision(8, big-endian). */
function aad(ctx: EnvelopeContext, magic: Uint8Array, version: number): Uint8Array<ArrayBuffer> {
  if (ctx.vaultId.length !== SYNC_FILE_ID_LEN) throw new SyncEnvelopeError('vaultId must be 16 bytes.');
  if (ctx.fileId.length !== SYNC_FILE_ID_LEN) throw new SyncEnvelopeError('fileId must be 16 bytes.');
  if (!Number.isSafeInteger(ctx.revision) || ctx.revision < 0) throw new SyncEnvelopeError('Invalid revision.');
  const out = new Uint8Array(6 + 1 + 16 + 16 + 8);
  out.set(magic, 0);
  out[6] = version;
  out.set(new Uint8Array(ctx.vaultId), 7);
  out.set(new Uint8Array(ctx.fileId), 23);
  new DataView(out.buffer).setBigUint64(39, BigInt(ctx.revision), false);
  return out;
}

function randomFileId(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(SYNC_FILE_ID_LEN));
}

function b64Wrap(data: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < data.length; i += 0x8000) bin += String.fromCharCode(...data.subarray(i, i + 0x8000));
  const b64 = btoa(bin);
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 76) lines.push(b64.slice(i, i + 76));
  return lines.join('\n');
}

function b64Unwrap(text: string): Uint8Array {
  const cleaned = text.replace(/\s+/g, '');
  if (!cleaned.length || cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
    throw new SyncEnvelopeError('Envelope is not valid Base64.');
  }
  const bin = atob(cleaned);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export async function sealItem(wrapKey: CryptoKey, ctx: EnvelopeContext, item: SyncItem): Promise<string> {
  if (typeof item.name !== 'string' || typeof item.token !== 'string' || typeof item.deleted !== 'boolean') {
    throw new SyncEnvelopeError('Invalid cloud item.');
  }
  if (!isVaultToken(item.token)) throw new SyncEnvelopeError('Only KEVUV1 tokens can be wrapped.');
  const magic = enc.encode(SYNC_MAGIC);
  const nonce = crypto.getRandomValues(new Uint8Array(SYNC_NONCE_LEN));
  const header = new Uint8Array(SYNC_HEADER_LEN);
  header.set(magic, 0);
  header[6] = SYNC_FORMAT_VERSION;
  header.set(nonce, 7);
  const plaintext = enc.encode(JSON.stringify({ name: item.name, token: item.token, deleted: item.deleted }));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, additionalData: aad(ctx, magic, SYNC_FORMAT_VERSION), tagLength: 128 },
    wrapKey, plaintext,
  ));
  const blob = new Uint8Array(SYNC_HEADER_LEN + ciphertext.length);
  blob.set(header, 0);
  blob.set(ciphertext, SYNC_HEADER_LEN);
  return b64Wrap(blob);
}

export async function openItem(wrapKey: CryptoKey, ctx: EnvelopeContext, token: string): Promise<SyncItem> {
  const blob = b64Unwrap(token);
  if (blob.length < SYNC_HEADER_LEN + TAG_LEN) throw new SyncEnvelopeError('Envelope is too short.');
  const magic = blob.subarray(0, 6);
  const version = blob[6];
  if (new TextDecoder().decode(magic) !== SYNC_MAGIC) throw new SyncEnvelopeError('Not a KEVUS1 envelope.');
  if (version !== SYNC_FORMAT_VERSION) throw new SyncEnvelopeError('Unsupported envelope version.');
  const nonce = new Uint8Array(blob.subarray(7, SYNC_HEADER_LEN));
  let pt: Uint8Array;
  try {
    pt = new Uint8Array(await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: nonce, additionalData: aad(ctx, magic, version!), tagLength: 128 },
      wrapKey, new Uint8Array(blob.subarray(SYNC_HEADER_LEN)),
    ));
  } catch {
    throw new SyncEnvelopeError('Envelope could not be opened.');
  }
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(pt));
  } catch {
    throw new SyncEnvelopeError('Envelope payload is not valid JSON.');
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new SyncEnvelopeError('Invalid item.');
  const rec = data as Record<string, unknown>;
  if (typeof rec['name'] !== 'string' || typeof rec['token'] !== 'string' || typeof rec['deleted'] !== 'boolean' || !isVaultToken(rec['token'])) {
    throw new SyncEnvelopeError('Invalid item.');
  }
  return { name: rec['name'], token: rec['token'], deleted: rec['deleted'] };
}

export { randomFileId };
