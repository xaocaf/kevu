import { hkdfSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { deriveSyncKeys, SYNC_KDF_INFO, SYNC_KDF_SALT, SyncKdfError } from '../src/lib/crypto/syncKdf';

const IKM = new Uint8Array(16).map((_, i) => i);
const EXPECTED = {
  vaultId: 'd6c26685520ca010bc74893f1da32e08',
  accessSecret: '048ca4141c0e9af1eeacda346bd309f2077f33e6f384abf3fc6dd3962491dc63',
  wrapKey: 'f2449b01f5fa17695833a56176002ee36928520be882508fb9da9720fbbfe828',
} as const;

describe('sync key derivation', () => {
  it('matches fixed test vectors', async () => {
    const keys = await deriveSyncKeys(IKM);
    expect(keys.vaultId).toHaveLength(16);
    expect(keys.accessSecret).toHaveLength(32);
    expect(Buffer.from(keys.vaultId).toString('hex')).toBe(EXPECTED.vaultId);
    expect(Buffer.from(keys.accessSecret).toString('hex')).toBe(EXPECTED.accessSecret);
  });

  it('matches an independent HKDF-SHA-256 implementation', async () => {
    const keys = await deriveSyncKeys(IKM);
    const salt = Buffer.from(SYNC_KDF_SALT);
    const cases: Array<[Uint8Array, string, number]> = [
      [keys.vaultId, SYNC_KDF_INFO.vaultId, 16],
      [keys.accessSecret, SYNC_KDF_INFO.accessSecret, 32],
    ];
    for (const [actual, info, length] of cases) {
      expect(Buffer.from(actual).toString('hex')).toBe(
        Buffer.from(hkdfSync('sha256', IKM, salt, Buffer.from(info), length)).toString('hex'),
      );
    }
    const wrapBits = Buffer.from(hkdfSync('sha256', IKM, salt, Buffer.from(SYNC_KDF_INFO.wrapKey), 32));
    const probe = await crypto.subtle.importKey('raw', wrapBits, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce, tagLength: 128 }, keys.wrapKey, new TextEncoder().encode('fake data'),
    );
    const reference = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: nonce, tagLength: 128 }, probe, ciphertext,
    );
    expect(new TextDecoder().decode(reference)).toBe('fake data');
  });

  it('uses distinct info values and a non-extractable wrap key', async () => {
    const keys = await deriveSyncKeys(IKM);
    expect(Buffer.from(keys.vaultId).toString('hex')).not.toBe(Buffer.from(keys.accessSecret).subarray(0, 16).toString('hex'));
    await expect(crypto.subtle.exportKey('raw', keys.wrapKey)).rejects.toBeInstanceOf(DOMException);
  });

  it('rejects a wrong HKDF input length', async () => {
    await expect(deriveSyncKeys(new Uint8Array(8))).rejects.toBeInstanceOf(SyncKdfError);
  });
});
