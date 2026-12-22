import { Library, LibraryError, VaultLocked, WeakPassword, CATEGORIES } from './store';
import { commitToStorage, IdbStorage, type LocalChange, type Storage } from './storage';
import type { ApiResult, ServerState, Settings, Theme } from './types';

export const THEMES: Theme[] = ['ink', 'fog'];
export const LOCK_CHOICES = [1, 5, 15];
export const SECTIONS = ['vault', 'favorites', 'categories', 'trash'];
const DEFAULT_SETTINGS: Settings = { theme: 'ink', lockMinutes: 5, navOrder: [], catOrder: [] };

type Body = Record<string, unknown>;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function cleanOrder(value: unknown, allowed: string[]): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value)].filter((v): v is string => typeof v === 'string' && allowed.includes(v));
}

function loadSettings(raw: unknown): Settings {
  const s: Settings = { ...DEFAULT_SETTINGS };
  if (typeof raw === 'object' && raw !== null) {
    const r = raw as Record<string, unknown>;
    if (r['theme'] === 'ink' || r['theme'] === 'fog') s.theme = r['theme'];
    if (typeof r['lockMinutes'] === 'number' && LOCK_CHOICES.includes(r['lockMinutes'])) s.lockMinutes = r['lockMinutes'];
    s.navOrder = cleanOrder(r['navOrder'], SECTIONS);
    s.catOrder = cleanOrder(r['catOrder'], CATEGORIES);
  }
  return s;
}

/**
 * Same operations the offline app exposes through its local web server, but run in-page.
 * Nothing here talks to a network: the vault lives in IndexedDB and is only ever decrypted in memory.
 */
export class Backend {
  private settings: Settings = { ...DEFAULT_SETTINGS };
  private ready: Promise<void>;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(readonly storage: Storage, readonly library: Library) {
    this.ready = storage.meta('settings').then((raw) => {
      this.settings = loadSettings(raw);
      this.library.lockAfterSeconds = this.settings.lockMinutes * 60;
    });
  }

  /** Requests run one at a time, in order, like the offline app's request lock. */
  call(path: string, data: Body = {}): Promise<ApiResult> {
    const run = this.queue.then(() => this.dispatch(path, data));
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Applies a cloud-sync change between requests, never in the middle of a save.
   *  Refused when the vault was locked, re-keyed or edited since the change was computed. */
  commitSynced(change: LocalChange, master: string): Promise<boolean> {
    const run = this.queue.then(async () => {
      if (this.library.master !== master || !(await commitToStorage(this.storage, change))) return false;
      this.library.applySynced(change.loaded);
      return true;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** The current state for a background redraw. Unlike a request, it is not user activity. */
  snapshot(): Promise<ApiResult> {
    const run = this.queue.then(() => this.withState());
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async state(): Promise<ServerState> {
    const folders = await this.library.folders();
    return {
      status: await this.library.status(),
      folders,
      deletedFolders: this.library.master !== null ? await this.library.deletedFolders() : [],
      items: this.library.items(),
      settings: { ...this.settings },
    };
  }

  private async dispatch(path: string, data: Body): Promise<ApiResult> {
    await this.ready;
    const lockedNow = this.library.lockIfIdle();
    try {
      const result = await this.route(path, data);
      if (lockedNow) result.autoLocked = true;
      this.library.touch();
      return result;
    } catch (e) {
      if (e instanceof WeakPassword) return { ok: false, error: e.message.charAt(0).toUpperCase() + e.message.slice(1) + '.' };
      if (e instanceof VaultLocked) return { ok: false, error: e.message, locked: true, ...(await this.state()) };
      if (e instanceof LibraryError) return { ok: false, error: e.message };
      return { ok: false, error: 'Something went wrong, and nothing was changed.' };
    }
  }

  private async withState(extra: Partial<ApiResult> = {}): Promise<ApiResult> {
    return { ok: true, ...extra, ...(await this.state()) };
  }

  private async route(path: string, d: Body): Promise<ApiResult> {
    const lib = this.library;
    const [head, action] = path.split('/');
    switch (head) {
      case 'state':
        return this.withState();
      case 'setup':
        await lib.setup(str(d['password']));
        return this.withState();
      case 'unlock':
        await lib.unlock(str(d['password']));
        return this.withState();
      case 'lock':
        lib.lock();
        return this.withState();
      case 'master':
        await lib.changeMaster(d['current'], d['new']);
        return this.withState();
      case 'item': {
        if (action === 'save') {
          const item = await lib.saveItem(str(d['file']), d['item'] ?? {});
          return this.withState({ item });
        }
        const file = str(d['file']), id = str(d['id']);
        if (action === 'favorite') await lib.setFavorite(file, id, d['favorite']);
        else if (action === 'trash') await lib.trashItem(file, id);
        else if (action === 'restore') await lib.restoreItem(file, id);
        else if (action === 'purge') await lib.purgeItem(file, id);
        else if (action === 'order') await lib.setItemOrder(d['view'], d['entries']);
        else throw new LibraryError('Unknown action.');
        return this.withState();
      }
      case 'trash':
        await lib.emptyTrash();
        return this.withState();
      case 'folder': {
        let file: string | null = null;
        if (action === 'create') file = await lib.createFolder(str(d['name']));
        else if (action === 'rename') file = await lib.renameFolder(str(d['file']), str(d['name']));
        else if (action === 'delete') await lib.deleteFolder(str(d['file']));
        else if (action === 'restore') file = await lib.restoreFolder(str(d['file']));
        else if (action === 'purge') await lib.purgeFolder(str(d['file']));
        else if (action === 'convert') await lib.convertFolder(str(d['file']), str(d['password']));
        else if (action === 'order') await lib.setOrder(d['files']);
        else throw new LibraryError('Unknown action.');
        return this.withState({ file });
      }
      case 'import': {
        // A brand-new vault may start from exported files; they then open with their own master password.
        if ((await lib.status()) !== 'setup') lib.require();
        const files = Array.isArray(d['files']) ? (d['files'] as { name?: unknown; text?: unknown }[]) : [];
        const added: string[] = [];
        for (const f of files) {
          try {
            added.push(await lib.importFile(str(f.name), str(f.text)));
          } catch (e) {
            if (!(e instanceof LibraryError)) throw e;
          }
        }
        if (!added.length) throw new LibraryError(files.length > 1 ? 'None of those are kevu files.' : "That isn't a kevu file.");
        return this.withState({ file: added.at(-1), added, rejected: files.length - added.length });
      }
      case 'export': {
        const { name, token } = await lib.exportFolder(d['file']);
        return { ok: true, name, token };
      }
      case 'settings':
        return this.updateSettings(d);
      default:
        throw new LibraryError('Unknown action.');
    }
  }

  private async updateSettings(d: Body): Promise<ApiResult> {
    const s = this.settings;
    if (d['theme'] === 'ink' || d['theme'] === 'fog') s.theme = d['theme'];
    if (typeof d['lockMinutes'] === 'number' && LOCK_CHOICES.includes(d['lockMinutes'])) {
      s.lockMinutes = d['lockMinutes'];
      this.library.lockAfterSeconds = s.lockMinutes * 60;
    }
    if ('navOrder' in d) s.navOrder = cleanOrder(d['navOrder'], SECTIONS);
    if ('catOrder' in d) s.catOrder = cleanOrder(d['catOrder'], CATEGORIES);
    await this.storage.commit([{ t: 'meta', key: 'settings', value: { ...s } }]);
    return this.withState();
  }
}

export function createBackend(): { backend: Backend; storage: IdbStorage } {
  const storage = new IdbStorage();
  const library = new Library(storage);
  return { backend: new Backend(storage, library), storage };
}
