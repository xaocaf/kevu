import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { openItem, type SyncItem } from '../src/lib/crypto/envelope';
import { deriveSyncKeys } from '../src/lib/crypto/syncKdf';
import { syncPhraseToBytes } from '../src/lib/crypto/syncPhrase';

const fromHex = (hex: string) => new Uint8Array(Buffer.from(hex, 'hex'));
const vectors = JSON.parse(readFileSync(new URL('../../test-vectors/sync.json', import.meta.url), 'utf8')) as {
  phrase: string; vaultId: string; accessSecret: string;
  envelopes: { fileId: string; revision: number; item: SyncItem; envelope: string }[];
};

describe('shared sync vectors', () => {
  it('derives the same keys and opens the same envelopes as the offline version', async () => {
    const keys = await deriveSyncKeys(syncPhraseToBytes(vectors.phrase));
    expect(Buffer.from(keys.vaultId).toString('hex')).toBe(vectors.vaultId);
    expect(Buffer.from(keys.accessSecret).toString('hex')).toBe(vectors.accessSecret);
    for (const { fileId, revision, item, envelope } of vectors.envelopes) {
      const ctx = { vaultId: keys.vaultId, fileId: fromHex(fileId), revision };
      expect(await openItem(keys.wrapKey, ctx, envelope)).toEqual(item);
      await expect(openItem(keys.wrapKey, { ...ctx, revision: revision + 1 }, envelope)).rejects.toThrow();
    }
  });
});
