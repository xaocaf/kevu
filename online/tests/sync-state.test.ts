import { describe, expect, it } from 'vitest';
import { MemoryStorage } from '../src/core/storage';
import { acceptRevision, backupLocalFiles, emptyState, MemorySyncStateStore } from '../src/lib/sync/state';

describe('sync state', () => {
  it('rejects a lower revision but remembers the highest seen', () => {
    const state = emptyState();
    expect(acceptRevision(state, 'file1', 3, 'cipher3')).toBe(true);
    expect(acceptRevision(state, 'file1', 2, 'cipher2')).toBe(false);
    expect(state.files['file1']).toEqual({ fileId: 'file1', revision: 3, ciphertext: 'cipher3' });
    expect(acceptRevision(state, 'file1', 4, 'cipher4')).toBe(true);
    expect(state.files['file1']?.revision).toBe(4);
  });

  it('backs up local files once before the first merge', async () => {
    const storage = new MemoryStorage();
    await storage.commit([{ t: 'put', area: 'files', rec: { name: 'Fake Folder', token: 'S0VWVVYxfake', mtime: 1 } }]);
    expect(await backupLocalFiles(storage)).toBe(true);
    expect(await backupLocalFiles(storage)).toBe(false);
    const backups = await storage.list('backups');
    expect(backups).toHaveLength(1);
    expect(backups[0]?.name).toBe('Fake Folder.before-sync.bak');
  });

  it('stores state per vault', async () => {
    const store = new MemorySyncStateStore();
    const state = emptyState();
    acceptRevision(state, 'file1', 1, 'cipher1');
    await store.put('vault-a', state);
    expect((await store.get('vault-a'))?.files['file1']?.ciphertext).toBe('cipher1');
    expect(await store.get('vault-b')).toBeNull();
    await store.clear('vault-a');
    expect(await store.get('vault-a')).toBeNull();
  });
});
