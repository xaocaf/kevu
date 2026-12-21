/** The device keeps only its session token and the non-extractable wrap key.
 *  The access secret and phrase are never written here. */

export interface DeviceRecord {
  vaultId: string;
  token: string;
  wrapKey: CryptoKey;
}

export interface DeviceStore {
  get(): Promise<DeviceRecord | null>;
  put(record: DeviceRecord): Promise<void>;
  clear(): Promise<void>;
}

export class MemoryDeviceStore implements DeviceStore {
  private record: DeviceRecord | null = null;

  async get(): Promise<DeviceRecord | null> {
    return this.record;
  }

  async put(record: DeviceRecord): Promise<void> {
    this.record = { ...record };
  }

  async clear(): Promise<void> {
    this.record = null;
  }
}

const DB = 'kevu-sync';
const STORE = 'device';
const KEY = 'current';

const req = <T>(r: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('storage error'));
  });

/** IndexedDB implementation; CryptoKey is structured-cloneable and stays non-extractable. */
export class IdbDeviceStore implements DeviceStore {
  private readonly db: Promise<IDBDatabase>;

  constructor() {
    this.db = new Promise((resolve, reject) => {
      const open = indexedDB.open(DB, 1);
      open.onupgradeneeded = () => {
        if (!open.result.objectStoreNames.contains(STORE)) open.result.createObjectStore(STORE, { keyPath: 'key' });
      };
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error ?? new Error('storage error'));
    });
  }

  async get(): Promise<DeviceRecord | null> {
    const db = await this.db;
    const row = await req(db.transaction(STORE).objectStore(STORE).get(KEY) as IDBRequest<{ key: string; value: DeviceRecord } | undefined>);
    return row?.value ?? null;
  }

  async put(record: DeviceRecord): Promise<void> {
    const db = await this.db;
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put({ key: KEY, value: record });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('storage error'));
      tx.onabort = () => reject(tx.error ?? new Error('storage error'));
    });
  }

  async clear(): Promise<void> {
    const db = await this.db;
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(KEY);
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('storage error'));
      tx.onabort = () => reject(tx.error ?? new Error('storage error'));
    });
  }
}
