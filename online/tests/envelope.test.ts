import { beforeAll, describe, expect, it } from 'vitest';
import { encrypt } from '../src/crypto/vault';
import { deriveSyncKeys, type SyncKeys } from '../src/lib/crypto/syncKdf';
import {
  openItem, randomFileId, sealItem, SyncEnvelopeError,
  SYNC_MAGIC, type EnvelopeContext, type SyncItem,
} from '../src/lib/crypto/envelope';

const IKM = new Uint8Array(16).map((_, i) => i);
const FILE_ID = new Uint8Array(16).fill(0xab);
let keys: SyncKeys;
let vaultToken: string;

beforeAll(async () => {
  keys = await deriveSyncKeys(IKM);
  vaultToken = await encrypt(JSON.stringify({ kevu: 1, logins: [] }), 'fake-password-1', {
    params: { timeCost: 2, memoryKib: 8192, parallelism: 1 },
  });
  item = { name: 'Fake Folder', token: vaultToken, deleted: false };
});

const ctx = (revision = 3): EnvelopeContext => ({ vaultId: keys.vaultId, fileId: FILE_ID, revision });
let item!: SyncItem;

function mutate(token: string, offset: number, delta = 1): string {
  const bytes = Uint8Array.from(atob(token.replace(/\s+/g, '')), (c) => c.charCodeAt(0));
  bytes[offset] = (bytes[offset]! + delta) % 256;
  return btoa(String.fromCharCode(...bytes));
}

describe('KEVUS1 envelope', () => {
  it('round trips and preserves the KEVUV1 token exactly', async () => {
    const sealed = await sealItem(keys.wrapKey, ctx(), item);
    expect(sealed.slice(0, 8)).toBe(btoa(SYNC_MAGIC).slice(0, 8));
    expect(await openItem(keys.wrapKey, ctx(), sealed)).toEqual(item);
  });

  it('uses a new nonce every time', async () => {
    const a = await sealItem(keys.wrapKey, ctx(), item);
    const b = await sealItem(keys.wrapKey, ctx(), item);
    expect(a).not.toBe(b);
    expect(randomFileId()).toHaveLength(16);
    expect(randomFileId()).not.toEqual(FILE_ID);
  });

  it('preserves the deleted flag', async () => {
    const sealed = await sealItem(keys.wrapKey, ctx(), { ...item, deleted: true });
    expect((await openItem(keys.wrapKey, ctx(), sealed)).deleted).toBe(true);
  });

  it('rejects tampered header and ciphertext', async () => {
    const sealed = await sealItem(keys.wrapKey, ctx(), item);
    const lastByte = atob(sealed.replace(/\s+/g, '')).length - 1;
    for (const offset of [0, 6, 7, lastByte]) {
      await expect(openItem(keys.wrapKey, ctx(), mutate(sealed, offset))).rejects.toBeInstanceOf(SyncEnvelopeError);
    }
  });

  it('rejects a different vault, file, revision or wrap key', async () => {
    const sealed = await sealItem(keys.wrapKey, ctx(), item);
    const otherKey = (await deriveSyncKeys(new Uint8Array(16).fill(7))).wrapKey;
    await expect(openItem(keys.wrapKey, { ...ctx(), vaultId: new Uint8Array(16).fill(1) }, sealed)).rejects.toBeInstanceOf(SyncEnvelopeError);
    await expect(openItem(keys.wrapKey, { ...ctx(), fileId: new Uint8Array(16).fill(2) }, sealed)).rejects.toBeInstanceOf(SyncEnvelopeError);
    await expect(openItem(keys.wrapKey, ctx(4), sealed)).rejects.toBeInstanceOf(SyncEnvelopeError);
    await expect(openItem(otherKey, ctx(), sealed)).rejects.toBeInstanceOf(SyncEnvelopeError);
  });

  it('rejects malformed envelopes and non-KEVUV1 payloads', async () => {
    await expect(openItem(keys.wrapKey, ctx(), 'not-base64!!')).rejects.toBeInstanceOf(SyncEnvelopeError);
    await expect(openItem(keys.wrapKey, ctx(), btoa('short'))).rejects.toBeInstanceOf(SyncEnvelopeError);
    await expect(sealItem(keys.wrapKey, ctx(), { ...item, token: 'not-a-vault-token' })).rejects.toBeInstanceOf(SyncEnvelopeError);
    await expect(sealItem(keys.wrapKey, { ...ctx(), revision: -1 }, item)).rejects.toBeInstanceOf(SyncEnvelopeError);
  });
});
