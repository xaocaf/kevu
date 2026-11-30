import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CorruptVault, WrongPassword } from '../src/crypto/errors';
import { deriveInline } from '../src/crypto/kdf';
import { decrypt, encrypt, FILE_PREFIX, isLegacyToken, isVaultToken } from '../src/crypto/vault';
import { parsePlaintext } from '../src/core/store';

const DIR = new URL('../../test-vectors/', import.meta.url);

interface Vector {
  file: string;
  password: string;
  plaintext: string;
  kind: 'kevu' | 'text';
  magic: string;
  params: { t: number; m: number; p: number };
  logins: Record<string, unknown>[];
}
interface Invalid { file: string; password: string; error: 'corrupt' | 'wrong_password'; note: string }
interface Manifest { wrongPassword: string; vaults: Vector[]; invalid: Invalid[] }

const manifest = JSON.parse(readFileSync(new URL('manifest.json', DIR), 'utf8')) as Manifest;
const read = (file: string): string => readFileSync(new URL(file, DIR), 'utf8');
const FAST = { timeCost: 1, memoryKib: 64, parallelism: 1 };

describe('valid vectors', () => {
  for (const v of manifest.vaults) {
    it(`${v.file} decrypts to the exact plaintext`, async () => {
      const token = read(v.file);
      expect(isVaultToken(token)).toBe(true);
      expect(isLegacyToken(token)).toBe(v.magic === 'LUVLT1');
      expect(await decrypt(token, v.password, deriveInline)).toBe(v.plaintext);
    });

    it(`${v.file} parses to the expected items`, () => {
      const { logins, kind } = parsePlaintext(v.plaintext);
      expect(kind).toBe(v.kind);
      expect(logins).toHaveLength(v.logins.length);
      v.logins.forEach((want, i) => {
        const got = logins[i] as unknown as Record<string, unknown>;
        for (const [k, val] of Object.entries(want)) expect(got[k], `${v.file} item ${i} ${k}`).toEqual(val);
      });
    });

    if (v.params.m <= 1024) {
      it(`${v.file} survives re-encryption and a wrong password is refused`, async () => {
        const again = await encrypt(v.plaintext, v.password, { params: FAST, derive: deriveInline, verify: true, enforcePolicy: false });
        expect(again.startsWith(FILE_PREFIX)).toBe(true);
        expect(await decrypt(again, v.password, deriveInline)).toBe(v.plaintext);
        await expect(decrypt(read(v.file), manifest.wrongPassword, deriveInline)).rejects.toBeInstanceOf(WrongPassword);
      });
    }
  }
});

describe('invalid vectors are refused', () => {
  for (const v of manifest.invalid) {
    it(`${v.file} (${v.note})`, async () => {
      const want = v.error === 'corrupt' ? CorruptVault : WrongPassword;
      await expect(decrypt(read(v.file), v.password, deriveInline)).rejects.toBeInstanceOf(want);
    });
  }
});

describe('format details', () => {
  it('writes 76-column base64 with no trailing newline and a 45-byte header', async () => {
    const token = await encrypt('{"kevu":1,"logins":[]}', 'longpassword', { params: FAST, derive: deriveInline });
    const lines = token.split('\n');
    expect(token.endsWith('\n')).toBe(false);
    for (const line of lines.slice(0, -1)) expect(line).toHaveLength(76);
    const blob = Uint8Array.from(atob(token.replace(/\n/g, '')), (c) => c.charCodeAt(0));
    expect(new TextDecoder().decode(blob.subarray(0, 6))).toBe('KEVUV1');
    expect([blob[6], blob[7]]).toEqual([1, 1]);
    expect(blob.length).toBe(45 + '{"kevu":1,"logins":[]}'.length + 16);
  });

  it('uses a fresh salt and nonce for every save', async () => {
    const a = await encrypt('x', 'longpassword', { params: FAST, derive: deriveInline });
    const b = await encrypt('x', 'longpassword', { params: FAST, derive: deriveInline });
    expect(a).not.toBe(b);
  });

  it('enforces the 8 code point minimum when asked to', async () => {
    await expect(encrypt('x', 'short', { params: FAST, derive: deriveInline })).rejects.toThrow(/at least 8/);
    await expect(encrypt('x', '😀😀😀😀😀😀😀😀', { params: FAST, derive: deriveInline })).resolves.toBeTypeOf('string');
  });
});
