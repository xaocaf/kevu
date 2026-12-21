import { argon2id } from 'hash-wasm';
import { describe, expect, it } from 'vitest';
import {
  decrypt,
  encrypt,
  FILE_PREFIX,
  HEADER_HEAD_LEN,
  HEADER_LEN,
  isLegacyToken,
  isVaultToken,
  LEGACY_PREFIX,
  NONCE_LEN,
  SALT_LEN,
} from '../src/crypto/vault';
import { CorruptVault, WrongPassword } from '../src/crypto/errors';
import type { Deriver } from '../src/crypto/kdf';

const SMALL = { timeCost: 2, memoryKib: 8192, parallelism: 1 } as const;
const enc = new TextEncoder();

/** A LUVLT1 token has the same 45-byte header layout as KEVUV1, but a different magic. */
async function makeLegacyToken(plaintext: string, password: string, derive: Deriver): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_LEN));
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_LEN));
  const header = new Uint8Array(HEADER_LEN);
  const view = new DataView(header.buffer);
  header.set(enc.encode('LUVLT1'), 0);
  view.setUint8(6, 1);
  view.setUint8(7, 1);
  view.setUint32(8, SMALL.timeCost, false);
  view.setUint32(12, SMALL.memoryKib, false);
  view.setUint8(16, SMALL.parallelism);
  header.set(salt, HEADER_HEAD_LEN);
  header.set(nonce, HEADER_HEAD_LEN + SALT_LEN);

  const raw = await derive(enc.encode(password), salt, SMALL);
  const copy = new Uint8Array(raw);
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey('raw', copy, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  } finally {
    copy.fill(0);
  }
  const ct = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, additionalData: header, tagLength: 128 }, key, enc.encode(plaintext),
  ));
  const blob = new Uint8Array(HEADER_LEN + ct.length);
  blob.set(header, 0);
  blob.set(ct, HEADER_LEN);
  let bin = '';
  for (const b of blob) bin += String.fromCharCode(b);
  return btoa(bin);
}

async function legacyDeriver(password: Uint8Array, salt: Uint8Array): Promise<Uint8Array> {
  return argon2id({
    password, salt, parallelism: SMALL.parallelism, iterations: SMALL.timeCost,
    memorySize: SMALL.memoryKib, hashLength: 32, outputType: 'binary',
  });
}

function flipLastByte(token: string): string {
  const bin = atob(token.replace(/\s+/g, ''));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  const last = bytes.length - 1;
  bytes[last] = (bytes[last]! + 1) % 256;
  return btoa(String.fromCharCode(...bytes));
}

describe('KEVUV1 vault token (characterization)', () => {
  const password = 'fake-password-1';
  const plaintext = JSON.stringify({ kevu: 1, logins: [{ title: 'Fake Site', username: 'fake-user', password: 'fake-secret' }] });

  it('round trips and produces a KEVUV1 token', async () => {
    const token = await encrypt(plaintext, password, { params: SMALL, verify: true });
    expect(token.startsWith(FILE_PREFIX)).toBe(true);
    expect(isVaultToken(token)).toBe(true);
    expect(await decrypt(token, password)).toBe(plaintext);
  });

  it('rejects a wrong password', async () => {
    const token = await encrypt(plaintext, password, { params: SMALL });
    await expect(decrypt(token, 'fake-password-2')).rejects.toBeInstanceOf(WrongPassword);
  });

  it('rejects tampered ciphertext', async () => {
    const token = await encrypt(plaintext, password, { params: SMALL });
    await expect(decrypt(flipLastByte(token), password)).rejects.toBeInstanceOf(WrongPassword);
  });

  it('rejects a broken base64 token', async () => {
    await expect(decrypt('not-base64!!', password)).rejects.toBeInstanceOf(CorruptVault);
  });
});

describe('LUVLT1 legacy token (characterization)', () => {
  const password = 'fake-password-1';
  const plaintext = JSON.stringify({ kevu: 1, logins: [] });

  it('is recognized and can still be decrypted', async () => {
    const token = await makeLegacyToken(plaintext, password, legacyDeriver);
    expect(token.startsWith(LEGACY_PREFIX)).toBe(true);
    expect(isLegacyToken(token)).toBe(true);
    expect(await decrypt(token, password)).toBe(plaintext);
  });

  it('rejects a wrong password', async () => {
    const token = await makeLegacyToken(plaintext, password, legacyDeriver);
    await expect(decrypt(token, 'fake-password-2')).rejects.toBeInstanceOf(WrongPassword);
  });
});
