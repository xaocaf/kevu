/** Local sync bookkeeping: the last synced (still encrypted) copy of each cloud
 *  file and the highest revision seen. Kept separate from the vault files. */

import type { Storage } from '../../core/storage';
import { openSyncDb } from './idb';

export interface SyncedFile {
  fileId: string;
  revision: number;
  ciphertext: string;
  /** Local folder name this file was last merged with. */
  localName?: string;
}

export interface SyncState {
  files: Record<string, SyncedFile>;
}

export interface SyncStateStore {
  get(vaultId: string): Promise<SyncState | null>;
  put(vaultId: string, state: SyncState): Promise<void>;
  clear(vaultId: string): Promise<void>;
}

export function emptyState(): SyncState {
  return { files: {} };
}

/** Reject rollbacks: a revision lower than the highest one seen is ignored. */
export function acceptRevision(state: SyncState, fileId: string, revision: number, ciphertext: string, localName?: string): boolean {
  const seen = state.files[fileId];
  if (seen && revision < seen.revision) return false;
  state.files[fileId] = { fileId, revision, ciphertext, ...(localName === undefined ? {} : { localName }) };
  return true;
}

/** A local backup is made once, before the first merge on a device with data. */
export async function backupLocalFiles(storage: Storage): Promise<boolean> {
  const files = await storage.list('files');
  const backups = await storage.list('backups');
  const existing = new Set(backups.map((r) => r.name));
  const ops = files
    .filter((r) => !existing.has(`${r.name}.before-sync.bak`))
    .map((r) => ({ t: 'put' as const, area: 'backups' as const, rec: { ...r, name: `${r.name}.before-sync.bak` } }));
  if (ops.length) await storage.commit(ops);
  return ops.length > 0;
}

export class MemorySyncStateStore implements SyncStateStore {
  private readonly states = new Map<string, SyncState>();

  async get(vaultId: string): Promise<SyncState | null> {
    const state = this.states.get(vaultId);
    return state ? { files: { ...state.files } } : null;
  }

  async put(vaultId: string, state: SyncState): Promise<void> {
    this.states.set(vaultId, { files: { ...state.files } });
  }

  async clear(vaultId: string): Promise<void> {
    this.states.delete(vaultId);
  }
}

const STORE = 'state';
const req = <T>(r: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('storage error'));
  });

export class IdbSyncStateStore implements SyncStateStore {
  private readonly db: Promise<IDBDatabase>;

  constructor() {
    this.db = openSyncDb();
  }

  async get(vaultId: string): Promise<SyncState | null> {
    const db = await this.db;
    const row = await req(db.transaction(STORE).objectStore(STORE).get(vaultId) as IDBRequest<{ vaultId: string; state: SyncState } | undefined>);
    return row?.state ?? null;
  }

  async put(vaultId: string, state: SyncState): Promise<void> {
    const db = await this.db;
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put({ vaultId, state });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('storage error'));
      tx.onabort = () => reject(tx.error ?? new Error('storage error'));
    });
  }

  async clear(vaultId: string): Promise<void> {
    const db = await this.db;
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(vaultId);
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('storage error'));
      tx.onabort = () => reject(tx.error ?? new Error('storage error'));
    });
  }
}
