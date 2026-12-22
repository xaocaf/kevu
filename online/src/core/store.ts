import { CorruptVault, WeakPassword, WrongPassword } from '../crypto/errors';
import type { Deriver, KdfParams } from '../crypto/kdf';
import { decrypt, encrypt, isLegacyToken, isVaultToken, validatePassword } from '../crypto/vault';
import type { Area, FileRec, LocalChange, Op, Storage } from './storage';
import type { DeletedFolder, FolderInfo, Item, Login, Status } from './types';

export { WeakPassword };

export const FORMAT_KEY = 'kevu';
export const FORMAT_VERSION = 1;
export const FIELDS = ['title', 'username', 'password', 'website', 'note'] as const;
export const CATEGORIES = ['email', 'social', 'finance', 'wallets', 'dev', 'wifi', 'other'];
export const ORDER_VIEWS = ['fav', 'cat'];
export const MAX_FIELD_LEN = 100_000;
export const FIRST_FOLDER = 'Personal';
const NAME_RE = /^[\p{L}\p{N}_][\p{L}\p{N}_ .'()&-]{0,63}$/u;

export class LibraryError extends Error {
  override name = 'LibraryError';
}
export class VaultLocked extends LibraryError {
  override name = 'VaultLocked';
}

const unreadable = (e: unknown): boolean => e instanceof WrongPassword || e instanceof CorruptVault || e instanceof LibraryError;

type Raw = Record<string, unknown>;
const isObject = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function newId(): string {
  const b = new Uint8Array(8);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

const nowSeconds = (): number => Math.floor(Date.now() / 1000);

export function cleanLogin(raw: unknown, keepId = true): Login {
  if (!isObject(raw)) throw new LibraryError('An item has to be a set of fields.');
  const text: Record<string, string> = {};
  for (const field of FIELDS) {
    const given: unknown = raw[field] ?? '';
    const value = typeof given === 'string' ? given : String(given);
    if (value.length > MAX_FIELD_LEN && Array.from(value).length > MAX_FIELD_LEN) throw new LibraryError(`The ${field} is too long.`);
    text[field] = value;
  }
  const title = (text['title'] ?? '').trim();
  if (!title) throw new LibraryError('Give the item a name.');
  const cat = raw['category'];
  const order: Record<string, number> = {};
  if (isObject(raw['order'])) {
    for (const [k, v] of Object.entries(raw['order'])) if (ORDER_VIEWS.includes(k) && isNum(v)) order[k] = Math.trunc(v);
  }
  const deleted = raw['deleted'];
  const rid = keepId ? raw['id'] : null;
  const upd = raw['updated'];
  return {
    title,
    username: text['username'] ?? '',
    password: text['password'] ?? '',
    website: text['website'] ?? '',
    note: text['note'] ?? '',
    category: typeof cat === 'string' && CATEGORIES.includes(cat) ? cat : '',
    favorite: Boolean(raw['favorite']),
    order,
    deleted: isNum(deleted) && deleted > 0 ? Math.trunc(deleted) : 0,
    id: typeof rid === 'string' && /^[0-9a-f]{16}$/.test(rid) ? rid : newId(),
    updated: isNum(upd) && upd > 0 ? Math.trunc(upd) : nowSeconds(),
  };
}

const NOT_PRINTABLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]/u;

function maybeBase64Text(text: string): string | null {
  const compact = text.replace(/\s+/g, '');
  if (compact.length < 8 || compact.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(compact)) return null;
  let decoded: string;
  try {
    const bin = atob(compact);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
  const chars = Array.from(decoded);
  if (!chars.length) return null;
  const printable = chars.filter((ch) => !NOT_PRINTABLE.test(ch) || ch === ' ' || '\n\r\t'.includes(ch)).length;
  return printable / chars.length > 0.95 ? decoded : null;
}

export type Kind = 'kevu' | 'text';

export function parsePlaintext(text: string): { logins: Login[]; kind: Kind } {
  let data: unknown = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  if (isObject(data) && data[FORMAT_KEY] === FORMAT_VERSION) {
    const list = Array.isArray(data['logins']) ? data['logins'] : [];
    return { logins: list.filter(isObject).map((item) => cleanLogin(item)), kind: 'kevu' };
  }
  const notes = maybeBase64Text(text) ?? text;
  if (!notes.trim()) return { logins: [], kind: 'text' };
  return { logins: [cleanLogin({ title: 'Saved notes', note: notes })], kind: 'text' };
}

export const serialize = (logins: Login[]): string => JSON.stringify({ [FORMAT_KEY]: FORMAT_VERSION, logins });

const byLower = (a: string, b: string): number => {
  const x = a.toLowerCase(), y = b.toLowerCase();
  return x < y ? -1 : x > y ? 1 : 0;
};

function free(taken: Set<string>, stem: string): string {
  let name = stem;
  let n = 2;
  while (taken.has(name)) name = `${stem} (${n++})`;
  return name;
}

interface Profile { logins: Login[]; kind: Kind }

export interface LibraryOptions {
  lockAfterSeconds?: number;
  derive?: Deriver;
  params?: Partial<KdfParams>;
}

export class Library {
  private open = new Map<string, Profile>();
  private unreadableStamps = new Set<string>();
  master: string | null = null;
  lockAfterSeconds: number;
  private lastActivity = performance.now();
  private derive: Deriver | undefined;
  private params: Partial<KdfParams> | undefined;

  constructor(private storage: Storage, opts: LibraryOptions = {}) {
    this.lockAfterSeconds = opts.lockAfterSeconds ?? 300;
    this.derive = opts.derive;
    this.params = opts.params;
  }

  // ---- plumbing -----------------------------------------------------

  private async scan(area: Area): Promise<FileRec[]> {
    const recs = (await this.storage.list(area)).filter((r) => !r.name.startsWith('.') && isVaultToken(r.token));
    return recs.sort((a, b) => byLower(a.name, b.name));
  }

  private async names(area: Area): Promise<Set<string>> {
    return new Set((await this.storage.list(area)).map((r) => r.name));
  }

  private checkPath(name: unknown): string {
    if (typeof name !== 'string' || !name || name.includes('/') || name.startsWith('.')) throw new LibraryError("That folder name isn't valid.");
    return name;
  }

  private async order(): Promise<string[]> {
    const data = await this.storage.meta('order');
    return Array.isArray(data) ? data.filter((n): n is string => typeof n === 'string') : [];
  }

  private async ordered(names: string[]): Promise<string[]> {
    const order = await this.order();
    const rank = new Map(order.map((n, i) => [n, i]));
    return names.slice().sort((a, b) => (rank.get(a) ?? rank.size) - (rank.get(b) ?? rank.size));
  }

  private orderOp(names: string[]): Op {
    return { t: 'meta', key: 'order', value: names };
  }

  private put(area: Area, name: string, token: string, mtime = Date.now()): Op {
    return { t: 'put', area, rec: { name, token, mtime } };
  }

  private async token(logins: Login[], password: string): Promise<string> {
    try {
      return await encrypt(serialize(logins), password, { enforcePolicy: false, verify: true, params: this.params, derive: this.derive });
    } catch (e) {
      if (e instanceof CorruptVault) throw new LibraryError('Saving failed a safety check, so nothing was changed.');
      throw e;
    }
  }

  private stamp(rec: FileRec): string {
    return `${rec.name}:${rec.mtime}:${rec.token.length}`;
  }

  private async readPlain(token: string, password: string): Promise<{ logins: Login[]; kind: Kind }> {
    return parsePlaintext(await decrypt(token, password, this.derive));
  }

  private async backup(rec: FileRec, suffix: string): Promise<void> {
    const name = rec.name + suffix;
    if (!(await this.storage.get('backups', name))) await this.storage.commit([this.put('backups', name, rec.token, rec.mtime)]);
  }

  private async save(filename: string, logins: Login[]): Promise<void> {
    this.checkPath(filename);
    const prof = this.requireOpen(filename);
    const token = await this.token(logins, this.master ?? '');
    if (prof.kind === 'text') {
      const rec = await this.storage.get('files', filename);
      if (rec) await this.backup(rec, '.before-kevu.bak');
    }
    await this.storage.commit([this.put('files', filename, token)]);
    prof.logins = logins;
    prof.kind = 'kevu';
  }

  private requireOpen(filename: string): Profile {
    this.require();
    const prof = this.open.get(filename);
    if (!prof) throw new LibraryError("That folder isn't open.");
    return prof;
  }

  require(): void {
    if (this.master === null) throw new VaultLocked('The vault locked itself. Unlock it to carry on.');
  }

  // ---- session ------------------------------------------------------

  touch(): void {
    this.lastActivity = performance.now();
  }

  lockIfIdle(): boolean {
    if (this.master !== null && this.lockAfterSeconds && (performance.now() - this.lastActivity) / 1000 > this.lockAfterSeconds) {
      this.lock();
      return true;
    }
    return false;
  }

  lock(): void {
    this.open.clear();
    this.unreadableStamps.clear();
    this.master = null;
  }

  async status(): Promise<Status> {
    if (this.master !== null) return 'open';
    return (await this.scan('files')).length ? 'locked' : 'setup';
  }

  async setup(master: string): Promise<void> {
    if ((await this.status()) !== 'setup') throw new LibraryError('This vault already has a master password.');
    validatePassword(master);
    const filename = free(await this.names('files'), FIRST_FOLDER);
    await this.storage.commit([this.put('files', filename, await this.token([], master))]);
    this.master = master;
    this.open = new Map([[filename, { logins: [], kind: 'kevu' }]]);
    this.touch();
  }

  async unlock(master: string): Promise<void> {
    const recs = await this.scan('files');
    const opened = new Map<string, Profile>();
    const failed: string[] = [];
    for (const rec of recs) {
      try {
        opened.set(rec.name, await this.readPlain(rec.token, master || ''));
      } catch (e) {
        if (!unreadable(e)) throw e;
        failed.push(this.stamp(rec));
      }
    }
    if (!opened.size) throw new LibraryError("That's not the master password. Check it and try again.");
    this.master = master;
    this.open = opened;
    this.unreadableStamps = new Set(failed);
    for (const name of opened.keys()) await this.upgrade(name);
    await this.upgradeTrash();
    this.touch();
  }

  /** Files written with the old header are rewritten with the current one, keeping a backup of the original. */
  private async upgrade(name: string): Promise<void> {
    const rec = await this.storage.get('files', name);
    const prof = this.open.get(name);
    if (!rec || !prof || !isLegacyToken(rec.token)) return;
    try {
      await this.backup(rec, '.before-upgrade.bak');
      await this.save(name, prof.logins);
    } catch (e) {
      if (!(e instanceof LibraryError)) throw e;
    }
  }

  private async upgradeTrash(): Promise<void> {
    for (const rec of await this.scan('trash')) {
      if (!isLegacyToken(rec.token) || this.master === null) continue;
      try {
        const { logins } = await this.readPlain(rec.token, this.master);
        await this.storage.commit([this.put('trash', rec.name, await this.token(logins, this.master), rec.mtime)]);
      } catch (e) {
        if (!unreadable(e)) throw e;
      }
    }
  }

  private async openWithMaster(rec: FileRec): Promise<boolean> {
    try {
      this.open.set(rec.name, await this.readPlain(rec.token, this.master ?? ''));
    } catch (e) {
      if (!unreadable(e)) throw e;
      this.unreadableStamps.add(this.stamp(rec));
      return false;
    }
    await this.upgrade(rec.name);
    return true;
  }

  // ---- reading ------------------------------------------------------

  async folders(): Promise<FolderInfo[]> {
    const recs = await this.scan('files');
    const byName = new Map(recs.map((r) => [r.name, r]));
    const names = await this.ordered(recs.map((r) => r.name));
    if (this.master !== null) {
      for (const name of names) {
        const rec = byName.get(name);
        if (rec && !this.open.has(name) && !this.unreadableStamps.has(this.stamp(rec))) await this.openWithMaster(rec);
      }
    }
    const out: FolderInfo[] = [];
    for (const name of names) {
      const mtime = Math.floor((byName.get(name)?.mtime ?? 0) / 1000);
      const prof = this.open.get(name);
      if (!prof) {
        out.push({ file: name, name, state: 'other', count: null, updated: mtime });
        continue;
      }
      const live = prof.logins.filter((l) => !l.deleted);
      out.push({ file: name, name, state: 'open', count: live.length, updated: Math.max(mtime, ...live.map((l) => l.updated)) });
    }
    for (const name of [...this.open.keys()]) if (!byName.has(name)) this.open.delete(name);
    return out;
  }

  async deletedFolders(): Promise<DeletedFolder[]> {
    return (await this.scan('trash')).map((r) => ({ file: r.name, name: r.name, deleted: Math.floor(r.mtime / 1000) }));
  }

  items(): Item[] {
    if (this.master === null) return [];
    const out: Item[] = [];
    for (const [name, prof] of this.open) for (const l of prof.logins) out.push({ ...l, order: { ...l.order }, file: name });
    return out;
  }

  // ---- items --------------------------------------------------------

  async saveItem(filename: string, item: unknown): Promise<Item> {
    const prof = this.requireOpen(filename);
    const clean = cleanLogin(item);
    clean.updated = nowSeconds();
    let source: string | null = null;
    for (const [name, other] of this.open) if (name !== filename && other.logins.some((l) => l.id === clean.id)) source = name;
    const logins = prof.logins.map((l) => ({ ...l }));
    const at = logins.findIndex((l) => l.id === clean.id);
    if (at >= 0) logins[at] = clean;
    else logins.push(clean);
    await this.save(filename, logins);
    if (source) await this.save(source, (this.open.get(source)?.logins ?? []).filter((l) => l.id !== clean.id));
    this.touch();
    return { ...clean, file: filename };
  }

  private async updateItem(filename: string, itemId: string, change: (l: Login) => void): Promise<void> {
    const prof = this.requireOpen(filename);
    const logins = prof.logins.map((l) => ({ ...l }));
    const target = logins.find((l) => l.id === itemId);
    if (!target) throw new LibraryError('That item is already gone.');
    change(target);
    await this.save(filename, logins);
    this.touch();
  }

  setFavorite(filename: string, itemId: string, favorite: unknown): Promise<void> {
    return this.updateItem(filename, itemId, (l) => { l.favorite = Boolean(favorite); });
  }

  trashItem(filename: string, itemId: string): Promise<void> {
    return this.updateItem(filename, itemId, (l) => { l.deleted = nowSeconds(); });
  }

  restoreItem(filename: string, itemId: string): Promise<void> {
    return this.updateItem(filename, itemId, (l) => { l.deleted = 0; });
  }

  async purgeItem(filename: string, itemId: string): Promise<void> {
    const prof = this.requireOpen(filename);
    const logins = prof.logins.filter((l) => l.id !== itemId).map((l) => ({ ...l }));
    if (logins.length === prof.logins.length) throw new LibraryError('That item is already gone.');
    await this.save(filename, logins);
    this.touch();
  }

  async setItemOrder(view: unknown, entries: unknown): Promise<void> {
    this.require();
    if (typeof view !== 'string' || !['folder', ...ORDER_VIEWS].includes(view) || !Array.isArray(entries)) throw new LibraryError("That order isn't valid.");
    const pairs = entries.filter(isObject).map((e) => [e['file'], e['id']] as [unknown, unknown]);
    if (view === 'folder') {
      const files = new Set(pairs.map(([f]) => f));
      const [filename] = [...files];
      if (files.size !== 1 || typeof filename !== 'string') throw new LibraryError("That order isn't valid.");
      const prof = this.requireOpen(filename);
      const rank = new Map(pairs.map(([, id], n) => [id, n]));
      const logins = prof.logins.map((l) => ({ ...l })).sort((a, b) => (rank.get(a.id) ?? rank.size) - (rank.get(b.id) ?? rank.size));
      if (logins.some((l, i) => l.id !== prof.logins[i]?.id)) await this.save(filename, logins);
    } else {
      const ranks = new Map<unknown, Map<unknown, number>>();
      pairs.forEach(([f, id], n) => {
        if (!ranks.has(f)) ranks.set(f, new Map());
        ranks.get(f)?.set(id, n);
      });
      for (const [filename, wanted] of ranks) {
        if (typeof filename !== 'string') continue;
        const prof = this.open.get(filename);
        if (!prof) continue;
        const logins = prof.logins.map((l) => ({ ...l, order: { ...l.order } }));
        let changed = false;
        for (const l of logins) {
          const w = wanted.get(l.id);
          if (w !== undefined && l.order[view] !== w) {
            l.order = { ...l.order, [view]: w };
            changed = true;
          }
        }
        if (changed) await this.save(filename, logins);
      }
    }
    this.touch();
  }

  async emptyTrash(): Promise<void> {
    this.require();
    for (const [name, prof] of [...this.open]) {
      if (prof.logins.some((l) => l.deleted)) await this.save(name, prof.logins.filter((l) => !l.deleted).map((l) => ({ ...l })));
    }
    await this.storage.commit((await this.scan('trash')).map((r): Op => ({ t: 'del', area: 'trash', name: r.name })));
    this.touch();
  }

  // ---- folders ------------------------------------------------------

  async setOrder(files: unknown): Promise<void> {
    this.require();
    if (!Array.isArray(files) || !files.every((f) => typeof f === 'string')) throw new LibraryError("That order isn't valid.");
    const present = await this.ordered((await this.scan('files')).map((r) => r.name));
    const order = [...new Set(files as string[])].filter((f) => present.includes(f));
    await this.storage.commit([this.orderOp([...order, ...present.filter((n) => !order.includes(n))])]);
    this.touch();
  }

  private async checkName(name: unknown): Promise<string> {
    const clean = (typeof name === 'string' ? name : '').trim();
    if (!NAME_RE.test(clean)) throw new LibraryError("Use letters, numbers, spaces or - _ . ' ( ) & for the name, up to 64 characters.");
    if ((await this.names('files')).has(clean)) throw new LibraryError("There's already a folder with that name.");
    return clean;
  }

  async createFolder(name: unknown): Promise<string> {
    this.require();
    const filename = await this.checkName(name);
    await this.storage.commit([this.put('files', filename, await this.token([], this.master ?? ''))]);
    this.open.set(filename, { logins: [], kind: 'kevu' });
    this.touch();
    return filename;
  }

  async renameFolder(filename: unknown, name: unknown): Promise<string> {
    this.require();
    const old = this.checkPath(filename);
    const rec = await this.storage.get('files', old);
    if (!rec) throw new LibraryError("That folder isn't there any more.");
    const newName = await this.checkName(name);
    const ops: Op[] = [{ t: 'del', area: 'files', name: old }, this.put('files', newName, rec.token, rec.mtime)];
    const order = await this.order();
    const at = order.indexOf(old);
    if (at >= 0) ops.push(this.orderOp(order.map((n, i) => (i === at ? newName : n))));
    await this.storage.commit(ops);
    const prof = this.open.get(old);
    if (prof) {
      this.open.delete(old);
      this.open.set(newName, prof);
    }
    this.touch();
    return newName;
  }

  async deleteFolder(filename: unknown): Promise<void> {
    this.require();
    const name = this.checkPath(filename);
    const rec = await this.storage.get('files', name);
    if (!rec) throw new LibraryError("That folder isn't there any more.");
    const target = free(await this.names('trash'), name);
    await this.storage.commit([{ t: 'del', area: 'files', name }, this.put('trash', target, rec.token)]);
    this.open.delete(name);
    this.touch();
  }

  async restoreFolder(name: unknown): Promise<string> {
    this.require();
    const trashed = this.checkPath(name);
    const rec = await this.storage.get('trash', trashed);
    if (!rec) throw new LibraryError("That folder isn't in the trash any more.");
    const target = free(await this.names('files'), trashed);
    await this.storage.commit([{ t: 'del', area: 'trash', name: trashed }, this.put('files', target, rec.token, rec.mtime)]);
    await this.openWithMaster({ ...rec, name: target });
    this.touch();
    return target;
  }

  async purgeFolder(name: unknown): Promise<void> {
    this.require();
    await this.storage.commit([{ t: 'del', area: 'trash', name: this.checkPath(name) }]);
    this.touch();
  }

  async convertFolder(filename: unknown, password: unknown): Promise<void> {
    this.require();
    const name = this.checkPath(filename);
    const rec = await this.storage.get('files', name);
    if (!rec) throw new LibraryError("That folder file can't be read.");
    let parsed: { logins: Login[]; kind: Kind };
    try {
      parsed = await this.readPlain(rec.token, typeof password === 'string' ? password : '');
    } catch (e) {
      if (e instanceof WrongPassword) throw new LibraryError("That password didn't open this folder.");
      if (e instanceof CorruptVault) throw new LibraryError("This folder file is damaged and can't be opened.");
      throw e;
    }
    await this.backup(rec, '.own-password.bak');
    this.open.set(name, { logins: parsed.logins, kind: 'kevu' });
    await this.save(name, parsed.logins);
    this.touch();
  }

  async changeMaster(current: unknown, next: unknown): Promise<void> {
    this.require();
    if (typeof current !== 'string' || current !== this.master) throw new LibraryError("The current master password isn't right.");
    validatePassword(next);
    const ops: Op[] = [];
    for (const [name, prof] of this.open) ops.push(this.put('files', name, await this.token(prof.logins, next)));
    for (const rec of await this.scan('trash')) {
      try {
        const { logins } = await this.readPlain(rec.token, current);
        ops.push(this.put('trash', rec.name, await this.token(logins, next), rec.mtime));
      } catch (e) {
        if (!unreadable(e)) throw e;
      }
    }
    await this.storage.commit(ops);
    for (const prof of this.open.values()) prof.kind = 'kevu';
    this.master = next;
    this.unreadableStamps.clear();
    this.touch();
  }

  async importFile(name: string, token: string): Promise<string> {
    if (!isVaultToken(token)) throw new LibraryError("That isn't a kevu file, so it can't be added.");
    const stem = (name.split('/').pop() ?? '').replace(/^\.+/, '') || 'Imported';
    const target = free(await this.names('files'), stem);
    await this.storage.commit([this.put('files', target, token)]);
    if (this.master !== null) {
      const rec = await this.storage.get('files', target);
      if (rec) await this.openWithMaster(rec);
    }
    return target;
  }

  /** Keeps an open vault in step with files that cloud sync has just written. */
  applySynced(loaded: LocalChange['loaded']): void {
    if (this.master === null) return;
    for (const { name, logins } of loaded) {
      if (logins) this.open.set(name, { logins: logins.map((l) => ({ ...l, order: { ...l.order } })), kind: 'kevu' });
      else this.open.delete(name);
    }
  }

  async exportFolder(filename: unknown): Promise<{ name: string; token: string }> {
    this.require();
    const name = this.checkPath(filename);
    const rec = await this.storage.get('files', name);
    if (!rec) throw new LibraryError("That folder isn't there any more.");
    return { name, token: rec.token };
  }
}
