/** One IndexedDB database shared by the device session and sync bookkeeping. */

const DB = 'kevu-sync';
const VERSION = 1;

export function openSyncDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB, VERSION);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains('device')) db.createObjectStore('device', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('state')) db.createObjectStore('state', { keyPath: 'vaultId' });
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error ?? new Error('storage error'));
  });
}
