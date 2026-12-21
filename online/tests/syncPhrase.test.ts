import { describe, expect, it } from 'vitest';
import {
  formatSyncPhrase,
  generateSyncPhrase,
  isSyncPhrase,
  normalizeSyncPhrase,
  syncPhraseToBytes,
  SyncPhraseError,
} from '../src/lib/crypto/syncPhrase';

describe('sync phrase', () => {
  it('generates 128 bits as 8 groups of 4 uppercase hex chars', () => {
    const phrase = generateSyncPhrase();
    expect(phrase).toMatch(/^[0-9A-F]{4}(-[0-9A-F]{4}){7}$/);
    expect(normalizeSyncPhrase(phrase)).toHaveLength(32);
    expect(generateSyncPhrase()).not.toBe(phrase);
  });

  it('formats raw bytes deterministically', () => {
    const raw = new Uint8Array([0, 1, 2, 3, 10, 11, 12, 13, 170, 187, 204, 221, 238, 255, 16, 32]);
    expect(formatSyncPhrase(raw)).toBe('0001-0203-0A0B-0C0D-AABB-CCDD-EEFF-1020');
  });

  it('ignores spaces, dashes and case on input', () => {
    const phrase = '0001-0203-0a0b-0c0d-aabb-ccdd-eeff-1020';
    expect(normalizeSyncPhrase(`  ${phrase}  `)).toBe('000102030A0B0C0DAABBCCDDEEFF1020');
    expect(isSyncPhrase(phrase.toLowerCase())).toBe(true);
    expect(isSyncPhrase(phrase.replace(/-/g, ' '))).toBe(true);
  });

  it('rejects wrong lengths and non-hex characters', () => {
    expect(isSyncPhrase('0001-0203')).toBe(false);
    expect(isSyncPhrase('0001-0203-0A0B-0C0D-AABB-CCDD-EEFF-102Z')).toBe(false);
    expect(() => syncPhraseToBytes('nope')).toThrow(SyncPhraseError);
    expect(() => formatSyncPhrase(new Uint8Array(8))).toThrow(SyncPhraseError);
  });

  it('converts a phrase back to the same 16 bytes', () => {
    const raw = new Uint8Array([255, 0, 128, 64, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(syncPhraseToBytes(formatSyncPhrase(raw))).toEqual(raw);
  });
});
