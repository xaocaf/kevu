/** HKDF-SHA-256 (Web Crypto) turns the sync phrase into three separate values.
 *  Only the wrap key is kept on the device; the access secret is used to talk to the
 *  server once and must be dropped afterwards. */

const enc = new TextEncoder();

export const SYNC_KDF_SALT = 'kevu-sync-v1';
export const SYNC_KDF_INFO = {
  vaultId: 'kevu-sync-v1/vaultId',
  accessSecret: 'kevu-sync-v1/accessSecret',
  wrapKey: 'kevu-sync-v1/wrapKey',
} as const;

export class SyncKdfError extends Error {
  override name = 'SyncKdfError';
}

export interface SyncKeys {
  /** 16 bytes, public identifier of the cloud vault. */
  vaultId: Uint8Array;
  /** 32 bytes, proves access to the server; never stored on the device. */
  accessSecret: Uint8Array;
  /** AES-256-GCM, non-extractable, kept in IndexedDB. */
  wrapKey: CryptoKey;
}

export async function deriveSyncKeys(ikm: Uint8Array): Promise<SyncKeys> {
  if (ikm.length !== 16) throw new SyncKdfError('HKDF input must be 16 bytes.');
  const copy = new Uint8Array(ikm);
  const salt = enc.encode(SYNC_KDF_SALT);
  const params = (info: string) => ({ name: 'HKDF' as const, hash: 'SHA-256', salt, info: enc.encode(info) });
  try {
    const base = await crypto.subtle.importKey('raw', copy, 'HKDF', false, ['deriveBits', 'deriveKey']);
    const vaultId = new Uint8Array(await crypto.subtle.deriveBits(params(SYNC_KDF_INFO.vaultId), base, 128));
    const accessSecret = new Uint8Array(await crypto.subtle.deriveBits(params(SYNC_KDF_INFO.accessSecret), base, 256));
    const wrapKey = await crypto.subtle.deriveKey(
      params(SYNC_KDF_INFO.wrapKey), base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
    );
    return { vaultId, accessSecret, wrapKey };
  } finally {
    copy.fill(0);
  }
}
