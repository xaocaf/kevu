import { describe, expect, it } from 'vitest';
import { MemoryDeviceStore } from '../src/lib/sync/deviceStore';

describe('device store', () => {
  it('keeps only the token and non-extractable wrap key', async () => {
    const wrapKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const store = new MemoryDeviceStore();
    expect(await store.get()).toBeNull();

    await store.put({ vaultId: 'a'.repeat(32), token: 'fake-token', wrapKey });
    const record = await store.get();
    expect(Object.keys(record ?? {}).sort()).toEqual(['token', 'vaultId', 'wrapKey']);
    expect(record?.wrapKey).toBe(wrapKey);
    expect(JSON.stringify(record)).not.toContain('accessSecret');
    await expect(crypto.subtle.exportKey('raw', record!.wrapKey)).rejects.toBeInstanceOf(DOMException);

    await store.clear();
    expect(await store.get()).toBeNull();
  });
});
