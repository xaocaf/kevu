import type { Login } from './types';

export type Area = 'files' | 'trash' | 'backups';

/** One encrypted vault file, exactly as the offline version keeps it on disk. */
export interface FileRec {
  name: string;
  token: string;
  /** milliseconds since the epoch, like a file's modified time */
  mtime: number;
}

export type Op =
  | { t: 'put'; area: Area; rec: FileRec }
  | { t: 'del'; area: Area; name: string }
  | { t: 'meta'; key: string; value: unknown };

export interface Storage {
  list(area: Area): Promise<FileRec[]>;
  get(area: Area, name: string): Promise<FileRec | null>;
  meta(key: string): Promise<unknown>;
  /** applies every operation or none of them */
  commit(ops: Op[]): Promise<void>;
}

/** `stem`, or `stem (2)` and so on when it is taken. */
export function freeName(taken: Set<string>, stem: string): string {
  let name = stem;
  for (let n = 2; taken.has(name); n++) name = `${stem} (${n})`;
  return name;
}

/** A change made outside the library, such as by cloud sync. */
export interface LocalChange {
  /** The files this change was computed from; null means the name must be unused. */
  expect: Array<{ name: string; token: string | null }>;
  ops: Op[];
  /** Decrypted contents for an open vault; null means the folder is gone. */
  loaded: Array<{ name: string; logins: Login[] | null }>;
}

/** Applies the change only if none of its files changed since they were read. */
export async function commitToStorage(storage: Storage, change: LocalChange): Promise<boolean> {
  for (const { name, token } of change.expect) {
    if (((await storage.get('files', name))?.token ?? null) !== token) return false;
  }
  await storage.commit(change.ops);
  return true;
}

export class MemoryStorage implements Storage {
  private areas: Record<Area, Map<string, FileRec>> = { files: new Map(), trash: new Map(), backups: new Map() };
  private metas = new Map<string, unknown>();

  async list(area: Area): Promise<FileRec[]> {
    return [...this.areas[area].values()].map((r) => ({ ...r }));
  }

  async get(area: Area, name: string): Promise<FileRec | null> {
    const rec = this.areas[area].get(name);
    return rec ? { ...rec } : null;
  }

  async meta(key: string): Promise<unknown> {
    return this.metas.get(key);
  }

  async commit(ops: Op[]): Promise<void> {
    for (const op of ops) {
      if (op.t === 'put') this.areas[op.area].set(op.rec.name, { ...op.rec });
      else if (op.t === 'del') this.areas[op.area].delete(op.name);
      else this.metas.set(op.key, op.value);
    }
  }
}

const DB_NAME = 'kevu';
const STORES = ['files', 'trash', 'backups', 'meta'] as const;
const CHANNEL = 'kevu-sync';

const req = <T>(r: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('storage error'));
  });

/** Encrypted vault files and preferences, kept in this browser's IndexedDB. Nothing here is ever plaintext. */
export class IdbStorage implements Storage {
  private db: Promise<IDBDatabase>;
  private channel: BroadcastChannel | null;
  readonly tabId = crypto.randomUUID();

  constructor() {
    this.channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL);
    this.db = new Promise((resolve, reject) => {
      const open = indexedDB.open(DB_NAME, 1);
      open.onupgradeneeded = () => {
        const db = open.result;
        db.createObjectStore('files', { keyPath: 'name' });
        db.createObjectStore('trash', { keyPath: 'name' });
        db.createObjectStore('backups', { keyPath: 'name' });
        db.createObjectStore('meta', { keyPath: 'key' });
      };
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error ?? new Error('storage error'));
    });
  }

  /** Called when a different tab has written to the vault. */
  onExternalChange(handler: () => void): void {
    if (!this.channel) return;
    this.channel.onmessage = (ev: MessageEvent<string>) => {
      if (ev.data !== this.tabId) handler();
    };
  }

  async list(area: Area): Promise<FileRec[]> {
    const db = await this.db;
    return req(db.transaction(area).objectStore(area).getAll() as IDBRequest<FileRec[]>);
  }

  async get(area: Area, name: string): Promise<FileRec | null> {
    const db = await this.db;
    return ((await req(db.transaction(area).objectStore(area).get(name))) as FileRec | undefined) ?? null;
  }

  async meta(key: string): Promise<unknown> {
    const db = await this.db;
    const row = (await req(db.transaction('meta').objectStore('meta').get(key))) as { key: string; value: unknown } | undefined;
    return row?.value;
  }

  async commit(ops: Op[]): Promise<void> {
    if (!ops.length) return;
    const db = await this.db;
    const tx = db.transaction([...STORES], 'readwrite');
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('storage error'));
      tx.onabort = () => reject(tx.error ?? new Error('storage error'));
    });
    for (const op of ops) {
      if (op.t === 'put') tx.objectStore(op.area).put(op.rec);
      else if (op.t === 'del') tx.objectStore(op.area).delete(op.name);
      else tx.objectStore('meta').put({ key: op.key, value: op.value });
    }
    await done;
    if (ops.some((op) => op.t !== 'meta')) this.channel?.postMessage(this.tabId);
  }
}
