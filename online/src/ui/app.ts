import type { Backend } from '../core/backend';
import type { ApiResult, DeletedFolder, FolderInfo, Item, Settings } from '../core/types';
import { configureDnd, deferRender, isDragging, sortable } from './dnd';
import { h, ib, icon, type Ev, type Kid } from './dom';
import { startSync, syncAfterPasswordChange, syncChanged, syncLocked, syncPanel, syncUnlocked } from './sync';
import { SYNC_URL } from '../lib/sync/config';
import { byRank, catById, categoryOf, CATS, generate, now, plural, ranked, weakness, when } from './util';

const CLIPBOARD_SECONDS = 30;
const MOBILE = window.matchMedia('(max-width: 759px)');

interface Route {
  sec: string;
  folder?: string | null;
  cat?: string;
  search?: boolean;
  item?: { file: string; id: string } | null;
  edit?: { file: string | null; id: string | null; fresh?: boolean } | null;
}
interface Sort { key: string; dir: number }
interface Action {
  icon: string;
  label: string;
  run: (e: Ev) => unknown;
  danger?: boolean;
  on?: boolean;
  pop?: boolean;
  mobileOnly?: boolean;
}
type ModalResult = ApiResult | null | undefined;
interface Modal {
  title: string;
  text?: string;
  input?: 'text' | 'password';
  label?: string;
  value?: string;
  confirm: string;
  error?: string;
  run: (value: string | null, btn: HTMLButtonElement) => Promise<ModalResult> | ModalResult;
}
interface Shell { mode: 'mobile' | 'desktop'; el: HTMLElement; content: HTMLElement; update: () => void }
interface Done { text: string; undo?: () => void }

interface AppState {
  loaded: boolean;
  status: string;
  folders: FolderInfo[];
  deletedFolders: DeletedFolder[];
  items: Item[];
  settings: Settings;
  route: Route;
  stack: Route[];
  q: string;
  sort: Sort;
  fsort: Sort;
  menu: { items: Action[]; rect: DOMRect } | null;
  modal: Modal | null;
  reveal: boolean;
  error: string;
  busy: boolean;
  pop: string | null;
}

const S: AppState = {
  loaded: false,
  status: 'locked',
  folders: [],
  deletedFolders: [],
  items: [],
  settings: { theme: 'ink', lockMinutes: 5, navOrder: [], catOrder: [] },
  route: { sec: 'vault' },
  stack: [],
  q: '',
  sort: { key: 'order', dir: 1 },
  fsort: { key: 'order', dir: 1 },
  menu: null,
  modal: null,
  reveal: false,
  error: '',
  busy: false,
  pop: null,
};

function need<T extends Element>(sel: string): T {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error('missing element ' + sel);
  return el;
}
const $input = (sel: string): HTMLInputElement => need<HTMLInputElement>(sel);

const root = need<HTMLElement>('#app');
const overlay = need<HTMLElement>('#overlay');

let backend: Backend;

/** Requests that can change what other devices should see. */
const SYNCED = new Set(['item', 'folder', 'trash', 'import', 'master']);

async function api(path: string, body?: Record<string, unknown>, apply = true): Promise<ApiResult> {
  let data: ApiResult;
  try {
    data = await backend.call(path, body ?? {});
  } catch {
    data = { ok: false, error: 'Something went wrong, and nothing was changed.' };
  }
  if (data.ok && SYNCED.has(path.split('/')[0] ?? '')) syncChanged();
  if (apply) applyState(data);
  return data;
}

function applyState(data: ApiResult): void {
  if (data.status) {
    const wasOpen = S.status === 'open';
    S.status = data.status;
    S.folders = data.folders ?? [];
    S.deletedFolders = data.deletedFolders ?? [];
    S.items = data.items ?? [];
    if (wasOpen && S.status !== 'open') { resetNav(); syncLocked(); }
    if (!wasOpen && S.status === 'open') syncUnlocked();
  }
  if (data.settings) applySettings(data.settings);
  if (data.autoLocked) toast(lockedAfterText());
}

async function act(path: string, body: Record<string, unknown>, done: string | null, button?: HTMLButtonElement | null): Promise<ApiResult | null> {
  if (S.busy) return null;
  S.busy = true;
  if (button) { button.disabled = true; button.classList.add('loading'); }
  const data = await api(path, body);
  S.busy = false;
  if (!data.ok) toast(data.error || 'That didn’t work.');
  else if (done) toast(done);
  render();
  return data;
}

let pending = 0;
async function optimistic(path: string, body: Record<string, unknown>, change: () => void, done?: string | Done): Promise<void> {
  change();
  render();
  if (done) {
    const text = typeof done === 'string' ? done : done.text;
    const undo = typeof done === 'string' ? undefined : done.undo;
    toast(text, undo ? { label: 'Undo', run: undo } : null);
  }
  pending++;
  const data = await api(path, body, false);
  pending--;
  if (!data.ok) {
    toast(data.error || 'That didn’t save. Nothing was changed.');
    if (pending === 0) await api('state');
    render();
  } else if (pending === 0) {
    applyState(data);
    render();
  }
}

let themeWrites = 0;
let themeFade: ViewTransition | null = null;

function applySettings(s: Settings): void {
  S.settings = themeWrites ? { ...s, theme: S.settings.theme } : s;
  document.documentElement.dataset['theme'] = S.settings.theme === 'fog' ? 'fog' : 'ink';
  try { localStorage.setItem('kevu-theme', S.settings.theme); } catch { /* storage unavailable */ }
}

function switchTheme(update: () => void): void {
  const html = document.documentElement;
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    update();
    return;
  }
  html.classList.add('theming');
  const fade = document.startViewTransition(update);
  themeFade = fade;
  void fade.finished.finally(() => {
    if (themeFade !== fade) return;
    themeFade = null;
    html.classList.remove('theming');
  });
}

const tile = (name: string): HTMLElement => h('span', { class: 'tile' }, icon(name));
const lockedAfterText = (): string => 'Locked after ' + plural(S.settings.lockMinutes, 'minute') + ' without use.';

let toastTimer: number | undefined;
function toast(text: string, action?: { label: string; run: () => void } | null): void {
  const el = need<HTMLElement>('#toast');
  el.replaceChildren(h('span', null, text));
  if (action) {
    el.append(h('button', { class: 'toast-action', type: 'button', onclick: () => { hideToast(); action.run(); } }, action.label));
  }
  el.hidden = false;
  el.classList.remove('show');
  void el.offsetWidth;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(hideToast, action ? 6000 : 3600);
}
function hideToast(): void { need<HTMLElement>('#toast').hidden = true; }

let clipTimer: number | undefined;
async function copy(text: string, what: string): Promise<void> {
  let done = false;
  try {
    await navigator.clipboard.writeText(text);
    done = true;
  } catch {
    const ta = h('textarea', { class: 'offscreen', 'aria-hidden': 'true' });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    try { done = document.execCommand('copy'); } catch { done = false; }
    ta.remove();
  }
  if (!done) { toast("Couldn't copy. Select the text and copy it by hand."); return; }
  if (what === 'password') {
    toast('Password copied. It clears from your clipboard in ' + CLIPBOARD_SECONDS + ' seconds.');
    clearTimeout(clipTimer);
    clipTimer = window.setTimeout(async () => {
      try {
        if ((await navigator.clipboard.readText()) !== text) return;
      } catch { /* reading the clipboard is not always allowed */ }
      try { await navigator.clipboard.writeText(''); } catch { /* nothing to do */ }
    }, CLIPBOARD_SECONDS * 1000);
  } else {
    toast(what.charAt(0).toUpperCase() + what.slice(1) + ' copied.');
  }
}

function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' }));
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

const homeRoute = (): Route => ({ sec: MOBILE.matches ? 'home' : 'vault' });

function resetNav(): void {
  S.route = homeRoute();
  S.stack = [];
  S.q = '';
  S.menu = null;
  S.modal = null;
  S.reveal = false;
}
function go(route: Route): void {
  S.stack.push(S.route);
  S.route = route;
  S.menu = null;
  S.reveal = false;
  render(true);
}
function section(sec: string): void {
  S.stack = MOBILE.matches ? [homeRoute()] : [];
  S.route = { sec };
  S.q = '';
  S.menu = null;
  render(true);
}
function back(): void {
  S.route = S.stack.pop() ?? homeRoute();
  S.menu = null;
  S.reveal = false;
  render(true);
}

const openFolders = (): FolderInfo[] => S.folders.filter((f) => f.state === 'open');
const folderName = (file: string): string => S.folders.find((f) => f.file === file)?.name ?? '';
const live = (): Item[] => S.items.filter((i) => !i.deleted);
const findItem = (file: string, id: string): Item | null => S.items.find((i) => i.file === file && i.id === id) ?? null;

function setFavorite(i: Item): void {
  const fav = !i.favorite;
  void optimistic('item/favorite', { file: i.file, id: i.id, favorite: fav }, () => {
    const it = findItem(i.file, i.id);
    if (it) it.favorite = fav;
    S.pop = fav ? i.id : null;
  }, fav ? 'Added to favorites.' : 'Removed from favorites.');
}

function trashItem(i: Item, leave?: boolean): void {
  void optimistic('item/trash', { file: i.file, id: i.id }, () => {
    const it = findItem(i.file, i.id);
    if (it) it.deleted = now();
    if (leave) S.route = S.stack.pop() ?? homeRoute();
  }, { text: 'Moved “' + i.title + '” to trash.', undo: () => restoreItem(i, true) });
}

function restoreItem(i: Item, quiet?: boolean): void {
  void optimistic('item/restore', { file: i.file, id: i.id }, () => {
    const it = findItem(i.file, i.id);
    if (it) it.deleted = 0;
  }, quiet ? 'Put back.' : 'Restored.');
}

function purgeItem(i: Item): void {
  void optimistic('item/purge', { file: i.file, id: i.id }, () => {
    S.items = S.items.filter((x) => !(x.file === i.file && x.id === i.id));
  }, 'Deleted for good.');
}

function trashFolder(f: { file: string; name: string }): void {
  void optimistic('folder/delete', { file: f.file }, () => {
    S.folders = S.folders.filter((x) => x.file !== f.file);
    S.items = S.items.filter((x) => x.file !== f.file);
    S.deletedFolders = S.deletedFolders.concat([{ file: f.file, name: f.name, deleted: now() }]);
  }, 'Moved “' + f.name + '” to trash.');
}

function purgeFolder(f: { file: string }): void {
  void optimistic('folder/purge', { file: f.file }, () => {
    S.deletedFolders = S.deletedFolders.filter((x) => x.file !== f.file);
  }, 'Deleted for good.');
}

function emptyTrash(): void {
  void optimistic('trash/empty', {}, () => {
    S.items = S.items.filter((i) => !i.deleted);
    S.deletedFolders = [];
  }, 'Trash emptied.');
}

async function exportFolder(f: { file: string }): Promise<void> {
  const data = await api('export', { file: f.file }, false);
  if (data.ok && data.name !== undefined && data.token !== undefined) download(data.name, data.token);
  else toast(data.error || 'That didn’t work.');
}

async function exportAll(): Promise<void> {
  for (const f of S.folders) await exportFolder(f);
}

function pickFiles(button: HTMLButtonElement): void {
  const input = h('input', { type: 'file', multiple: true });
  input.addEventListener('change', async () => {
    const picked = [...(input.files ?? [])];
    if (!picked.length) return;
    const files = await Promise.all(picked.map(async (f) => ({ name: f.name, text: await f.text() })));
    await act('import', { files }, null, button);
  });
  input.click();
}

function renameFolder(f: FolderInfo): void {
  promptModal({
    title: 'Rename folder', label: 'Folder name', value: f.name, confirm: 'Rename',
    run: (name, btn) => act('folder/rename', { file: f.file, name }, 'Renamed.', btn).then((d) => {
      if (d?.ok && S.route.folder === f.file) S.route = { ...S.route, folder: d.file };
      return d;
    }),
  });
}

function newFolder(): void {
  promptModal({
    title: 'New folder', label: 'Folder name', value: '', confirm: 'Create folder',
    run: async (name, btn) => {
      const data = await act('folder/create', { name }, 'Folder created.', btn);
      if (data?.ok) {
        S.stack = MOBILE.matches ? [homeRoute(), { sec: 'vault' }] : [{ sec: 'vault' }];
        S.route = { sec: 'vault', folder: data.file };
      }
      return data;
    },
  });
}

function newItem(): void {
  const r = S.route;
  go({ sec: r.sec === 'home' ? 'vault' : r.sec, folder: r.folder, cat: r.cat, edit: { file: r.folder ?? null, id: null } });
}

async function lockNow(): Promise<void> {
  await api('lock');
  resetNav();
  S.error = '';
  render(true);
}

let shell: Shell | null = null;
let lastKey = '';

function render(moveFocus?: boolean): void {
  if (!S.loaded) return;
  if (deferRender()) return;
  const active = document.activeElement as HTMLInputElement | null;
  const keep = active?.id ? { id: active.id, start: active.selectionStart, end: active.selectionEnd } : null;
  const keepRow = !keep && active && active.matches('.tr-main, .m-nav') ? active.closest<HTMLElement>('[data-key]') : null;

  if (S.status !== 'open') {
    shell = null;
    root.replaceChildren(S.status === 'setup' ? setupScreen() : unlockScreen());
  } else {
    const mode = MOBILE.matches ? 'mobile' : 'desktop';
    if (!shell || shell.mode !== mode) {
      shell = mode === 'mobile' ? buildMobileShell() : buildDesktopShell();
      root.replaceChildren(shell.el);
      lastKey = '';
    }
    shell.update();
    const key = JSON.stringify([S.route, !!S.q]);
    const changed = key !== lastKey;
    lastKey = key;
    shell.content.replaceChildren(page());
    if (changed) {
      shell.content.classList.remove('enter');
      void shell.content.offsetWidth;
      shell.content.classList.add('enter');
      window.scrollTo(0, 0);
    }
  }
  overlay.replaceChildren(...[S.menu && menuEl(), S.modal && modalEl()].filter((x): x is HTMLElement => !!x));
  S.pop = null;

  const restore = keep ? document.getElementById(keep.id) : null;
  if (keep && restore && !moveFocus) {
    if (document.activeElement !== restore) restore.focus();
    try { if (typeof keep.start === 'number' && keep.end !== null) (restore as HTMLInputElement).setSelectionRange(keep.start, keep.end); } catch { /* not a text field */ }
  } else if (keepRow && !moveFocus) {
    const again = root.querySelector<HTMLElement>('[data-key="' + CSS.escape(keepRow.dataset['key'] ?? '') + '"] :is(.tr-main, .m-nav)');
    if (again) again.focus({ preventScroll: true });
  } else if (moveFocus) {
    const scope = overlay.querySelector('.modal') ?? root;
    const target = scope.querySelector<HTMLElement>('[data-autofocus]') ?? scope.querySelector<HTMLElement>('.page-title');
    if (target) target.focus({ preventScroll: true });
  }
}

function pwField(id: string, placeholder: string, autocomplete: string): HTMLElement {
  const input = h('input', { class: 'field', id, type: 'password', placeholder, 'aria-label': placeholder, autocomplete, spellcheck: 'false', required: true });
  const toggle: HTMLButtonElement = ib('eye', 'Show password', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    toggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    toggle.setAttribute('data-tip', show ? 'Hide' : 'Show');
    toggle.replaceChildren(icon(show ? 'eyeOff' : 'eye'));
  }, 'ghost');
  toggle.setAttribute('data-tip', 'Show');
  return h('div', { class: 'pw-box' }, input, toggle);
}

function unlockScreen(): HTMLElement {
  const input = h('input', {
    class: 'unlock-input', id: 'master', type: 'password', placeholder: 'Master password', 'aria-label': 'Master password',
    autocomplete: 'current-password', spellcheck: 'false', required: true, 'data-autofocus': '',
    oninput: () => { if (S.error) { S.error = ''; root.querySelector('.unlock-error')?.remove(); } },
  });
  const btn = h('button', { class: 'unlock-btn', type: 'submit', 'aria-label': 'Unlock', title: 'Unlock' }, icon('unlock'));
  const form: HTMLFormElement = h('form', {
    class: 'unlock' + (S.error ? ' norise' : ''),
    onsubmit: async (e: Ev) => {
      e.preventDefault();
      if (S.busy) return;
      S.busy = true;
      S.error = '';
      form.classList.add('busy');
      input.readOnly = true;
      btn.disabled = true;
      const data = await api('unlock', { password: input.value });
      S.busy = false;
      if (!data.ok) S.error = 'Incorrect passphrase';
      else resetNav();
      render(true);
    },
  }, h('div', { class: 'unlock-row' }, input, btn));
  return h('div', { class: 'gate' },
    h('div', { class: 'gate-inner centered' },
      h('div', { class: 'gate-mark' }, icon('logo')),
      h('div', { class: 'unlock-wrap' + (S.error ? ' shake' : '') },
        form,
        S.error ? h('p', { class: 'unlock-error', role: 'alert' }, S.error) : null)));
}

function setupScreen(): HTMLElement {
  const a = pwField('new-master', 'Master password', 'new-password');
  a.querySelector('input')?.setAttribute('data-autofocus', '');
  const b = pwField('new-master-2', 'Type it again', 'new-password');
  const btn = h('button', { class: 'btn primary wide', type: 'submit' }, 'Create vault');
  const form = h('form', {
    class: 'gate-form',
    onsubmit: async (e: Ev) => {
      e.preventDefault();
      const p1 = $input('#new-master').value, p2 = $input('#new-master-2').value;
      if (p1 !== p2) { S.error = "The two passwords don't match."; render(true); return; }
      btn.classList.add('loading');
      btn.disabled = true;
      const data = await api('setup', { password: p1 });
      S.error = data.ok ? '' : (data.error ?? '');
      if (data.ok) {
        resetNav();
        void navigator.storage?.persist?.();
      }
      render(true);
    },
  }, a, b, S.error ? h('p', { class: 'error', role: 'alert' }, S.error) : null, btn);
  return h('div', { class: 'gate' },
    h('div', { class: 'gate-inner centered' },
      h('div', { class: 'gate-mark' }, icon('logo')),
      h('h1', { class: 'gate-title' }, 'Choose a master password'),
      h('p', { class: 'muted gate-text' }, 'You’ll type it each time you open kevu. It can’t be recovered, so keep it somewhere safe.'),
      h('p', { class: 'muted gate-text' }, 'Your vault is kept, encrypted, in this browser only. Export a folder from Settings to back it up.'),
      form));
}

interface Nav { sec: string; label: string; icon: string }
const NAV: Nav[] = [
  { sec: 'vault', label: 'Vault', icon: 'vault' },
  { sec: 'favorites', label: 'Favorites', icon: 'star' },
  { sec: 'categories', label: 'Categories', icon: 'grid' },
  { sec: 'trash', label: 'Trash', icon: 'trash' },
];
const SETTINGS_NAV: Nav = { sec: 'settings', label: 'Settings', icon: 'gear' };

function searchBox(autofocus: boolean): HTMLElement {
  return h('label', { class: 'search' }, icon('search'),
    h('input', {
      id: 'search', type: 'search', placeholder: 'Search vault', value: S.q, autocomplete: 'off', spellcheck: 'false',
      'aria-label': 'Search vault', 'data-autofocus': autofocus ? '' : null,
      oninput: (e: Ev) => {
        S.q = (e.target as HTMLInputElement).value;
        const r = S.route;
        if (r.item || r.edit) S.route = { sec: r.sec, folder: r.folder, cat: r.cat, search: r.search };
        render();
      },
    }));
}

const devTag = (): HTMLElement => h('p', { class: 'dev-tag' }, h('a', {
  href: 'https://xaocaf.github.io', target: '_blank', rel: 'noopener noreferrer',
}, '@xaocaf'));

function buildDesktopShell(): Shell {
  const navs: Record<string, HTMLButtonElement> = {};
  const navBtn = (n: Nav): HTMLButtonElement => (navs[n.sec] = h('button', {
    class: 'nav-item', type: 'button', 'data-tip': n.label, 'data-key': n.sec, onclick: () => section(n.sec),
  }, icon(n.icon), h('span', { class: 'nav-label' }, n.label)));

  const navEl = h('nav', { class: 'side-nav', 'aria-label': 'Sections' }, navList().map(navBtn));
  sortable(navEl, setNavOrder, '.nav-item');
  const side = h('aside', { class: 'side' },
    h('div', { class: 'side-brand' }, icon('logo'), h('span', { class: 'brand-name' }, 'kevu')),
    navEl,
    h('div', { class: 'side-settings' }, navBtn(SETTINGS_NAV)),
    h('div', { class: 'side-foot' }, devTag()));

  const search = searchBox(false);
  const top = h('div', { class: 'topbar' }, search,
    ib('plus', 'Add', (e) => addMenu(e.currentTarget), 'square'),
    ib('lock', 'Lock', () => void lockNow(), 'square'));
  const content = h('div', { class: 'content' });
  const el = h('div', { class: 'shell' }, side, h('section', { class: 'main' }, top, content));
  const input = search.querySelector('input') as HTMLInputElement;

  return {
    mode: 'desktop', el, content,
    update() {
      const want = navList().map((n) => navs[n.sec] as HTMLButtonElement);
      if (want.some((b, i) => navEl.children[i] !== b)) navEl.append(...want);
      for (const [sec, btn] of Object.entries(navs)) {
        if (S.route.sec === sec && !S.q) btn.setAttribute('aria-current', 'page');
        else btn.removeAttribute('aria-current');
      }
      if (document.activeElement !== input && input.value !== S.q) input.value = S.q;
    },
  };
}

function buildMobileShell(): Shell {
  const head = h('header', { class: 'm-head' });
  const content = h('div', { class: 'content' });
  const el = h('div', { class: 'm-shell' }, head, content);
  let headKey = '';
  return {
    mode: 'mobile', el, content,
    update() {
      const r = S.route;
      const key = r.search ? 'search' : r.sec === 'home' ? 'home' : 'page:' + (r.sec === 'settings' || r.edit ? 'plain' : 'add');
      if (key === headKey) return;
      headKey = key;
      if (key === 'home') {
        head.replaceChildren(
          h('span', { class: 'side-logo' }, icon('logo'), h('span', { class: 'wordmark' }, 'kevu')),
          h('span', { class: 'm-head-actions' }, ib('search', 'Search', () => go({ sec: 'home', search: true })), ib('lock', 'Lock', () => void lockNow())));
      } else if (key === 'search') {
        head.replaceChildren(searchBox(true),
          h('button', { class: 'btn quiet small', type: 'button', onclick: () => { S.q = ''; back(); } }, 'Cancel'));
      } else {
        head.replaceChildren(ib('back', 'Back', back),
          h('span', { class: 'm-head-actions' },
            key.endsWith('add') ? ib('plus', 'Add', (e) => addMenu(e.currentTarget)) : null,
            ib('search', 'Search', () => go({ sec: S.route.sec, folder: S.route.folder, cat: S.route.cat, search: true }))));
      }
    },
  };
}

function page(): HTMLElement {
  const r = S.route;
  if (r.edit) return itemForm(r.edit);
  if (r.item) return itemPage(r.item.file, r.item.id);
  if (S.q || r.search) return searchPage();
  switch (r.sec) {
    case 'home': return mobileHome();
    case 'favorites':
      return listPage('Favorites', live().filter((i) => i.favorite), { view: 'fav', empty: 'Star an item to keep it here.', emptyIcon: 'star' });
    case 'categories':
      if (r.cat) {
        const c = catById(r.cat);
        return listPage(c.name, live().filter((i) => categoryOf(i).id === c.id), { view: 'cat', crumb: 'Categories', empty: 'Nothing in this category yet.', emptyIcon: c.icon });
      }
      return categoriesPage();
    case 'trash': return trashPage();
    case 'settings': return settingsPage();
    default:
      if (r.folder) {
        const f = S.folders.find((x) => x.file === r.folder);
        if (f) {
          return listPage(f.name, live().filter((i) => i.file === f.file),
            { view: 'folder', crumb: 'Vault', folder: f.file, empty: 'This folder is empty. Add an item with the + button.', emptyIcon: 'folder' });
        }
      }
      return foldersPage();
  }
}

function mobileHome(): HTMLElement {
  const row = (n: Nav) => h('li', { 'data-key': n.sec }, h('button', { class: 'm-nav', type: 'button', onclick: () => section(n.sec) },
    tile(n.icon), h('span', { class: 'm-label' }, n.label), icon('right', 'chev')));
  const list = h('ul', { class: 'm-list' }, navList().map(row));
  sortable(list, setNavOrder, 'li');
  return h('div', { class: 'm-home' },
    list,
    h('div', { class: 'm-foot' }, h('button', { class: 'm-nav plain', type: 'button', onclick: () => section('settings') },
      icon('gear'), h('span', { class: 'm-label' }, 'Settings')),
      devTag()));
}

function pageHead(title: string, crumb?: string | null, extra?: Kid): HTMLElement {
  return h('div', { class: 'page-head' },
    crumb && !MOBILE.matches ? h('button', { class: 'crumb', type: 'button', onclick: back }, icon('back'), crumb) : null,
    h('div', { class: 'page-head-row' },
      h('h1', { class: 'page-title', tabindex: '-1' }, title),
      extra ?? null));
}

function sortBy<T extends { updated?: number }>(list: T[], nameOf: (x: T) => string, sort?: Sort): T[] {
  const { key, dir } = sort ?? S.sort;
  if (key === 'order') return list.slice();
  return list.slice().sort((a, b) => {
    if (key === 'name') return dir * nameOf(a).localeCompare(nameOf(b), undefined, { sensitivity: 'base', numeric: true });
    return dir * ((b.updated || 0) - (a.updated || 0));
  });
}

const cycle = (s: Sort, key: string): Sort => (s.key !== key ? { key, dir: 1 } : s.dir > 0 ? { key, dir: -1 } : { key: 'order', dir: 1 });
const sortItems = (key: string): void => { S.sort = cycle(S.sort, key); };
const sortFolders = (key: string): void => { S.fsort = cycle(S.fsort, key); };

function orderItems(list: Item[], view?: string): Item[] {
  if (view !== 'fav' && view !== 'cat') return list.slice();
  return byRank(list, (i) => { const v = i.order[view]; return typeof v === 'number' ? v : Infinity; });
}

const navList = (): Nav[] => {
  const ids = ranked(S.settings.navOrder, NAV.map((n) => n.sec));
  return ids.map((id) => NAV.find((n) => n.sec === id)).filter((n): n is Nav => !!n);
};

function setNavOrder(keys: string[]): void {
  const order = ranked(keys, NAV.map((n) => n.sec));
  S.settings = { ...S.settings, navOrder: order };
  render();
  void api('settings', { navOrder: order }, false);
}

function setCatOrder(keys: string[]): void {
  const current = ranked(S.settings.catOrder, CATS.map((c) => c.id));
  const order = keys.concat(current.filter((id) => !keys.includes(id)));
  S.settings = { ...S.settings, catOrder: order };
  S.sort = { key: 'order', dir: 1 };
  render();
  void api('settings', { catOrder: order }, false);
}

function tableHead(sort: Sort, set: (key: string) => void): HTMLElement {
  const btn = (key: string, label: string) => h('button', {
    class: 'th' + (sort.key === key ? ' active' : ''), type: 'button',
    onclick: () => { set(key); render(); },
  }, label, icon('down', (sort.key === key && sort.dir < 0 ? 'flip' : '') + (sort.key === key ? '' : ' faint')));
  return h('div', { class: 'thead' }, btn('name', 'Name'), btn('updated', 'Last updated'), h('span'));
}

interface RowOpts {
  icon: string;
  name: string;
  sub?: string;
  updated: string;
  onopen: (e: Ev) => unknown;
  actions?: () => Action[];
  dim?: boolean;
  star?: boolean;
  key?: string;
}

function row({ icon: ic, name, sub, updated, onopen, actions, dim, star, key }: RowOpts): HTMLElement {
  const acts = actions ? actions() : [];
  return h('li', { class: 'tr' + (dim ? ' dim' : ''), 'data-key': key ?? null },
    key ? h('span', { class: 'grip', 'data-tip': 'Drag to move', 'aria-hidden': 'true' }, icon('grip')) : null,
    h('button', { class: 'tr-main', type: 'button', onclick: onopen, 'aria-keyshortcuts': key ? 'Alt+ArrowUp Alt+ArrowDown' : null },
      tile(ic),
      h('span', { class: 'tr-text' },
        h('span', { class: 'tr-name' }, name, star ? icon('star', 'filled mini') : null),
        sub ? h('span', { class: 'tr-sub' }, sub) : null)),
    h('span', { class: 'tr-when' }, updated),
    acts.length ? h('span', { class: 'tr-actions' },
      h('span', { class: 'tr-icons' }, acts.map((a) => ib(a.icon, a.label, a.run, 'ghost' + (a.on ? ' on' : ''), { iconClass: a.on ? 'filled' + (a.pop ? ' pop' : '') : null }))),
      ib('more', 'More', (e) => openMenu(e.currentTarget, acts), 'ghost tr-more')) : h('span'));
}

const table = (rows: HTMLElement[]): HTMLElement => h('div', { class: 'table' }, tableHead(S.sort, sortItems), h('ul', { class: 'rows' }, rows));
const empty = (text: string, ic?: string): HTMLElement => h('div', { class: 'empty' }, ic ? h('span', { class: 'empty-icon' }, icon(ic)) : null, h('p', null, text));

function sortedTable(rows: HTMLElement[], sort: Sort, set: (key: string) => void, commit: (keys: string[]) => void): HTMLElement {
  const ul = h('ul', { class: 'rows sortable' }, rows);
  sortable(ul, commit, '.tr');
  return h('div', { class: 'table' }, tableHead(sort, set), ul);
}

function folderActions(f: FolderInfo): Action[] {
  const acts: Action[] = [];
  if (f.state === 'other') acts.push({ icon: 'unlock', label: 'Unlock with its password', run: () => convertModal(f) });
  acts.push({ icon: 'edit', label: 'Rename', run: () => renameFolder(f) });
  acts.push({ icon: 'download', label: 'Export', run: () => void exportFolder(f) });
  acts.push({ icon: 'trash', label: 'Move to trash', run: () => trashFolder(f), danger: true });
  return acts;
}

function reorderFolders(files: string[]): void {
  const rank = new Map(files.map((f, i) => [f, i]));
  void optimistic('folder/order', { files }, () => {
    S.folders = byRank(S.folders, (f) => rank.get(f.file) ?? files.length);
    S.fsort = { key: 'order', dir: 1 };
  });
}

function reorderItems(view: string | undefined, keys: string[]): void {
  const entries = keys.map((k) => { const [file, id] = JSON.parse(k) as [string, string]; return { file, id }; });
  void optimistic('item/order', { view, entries }, () => {
    if (view === 'folder') {
      const file = entries[0]?.file;
      const rank = new Map(entries.map((e, n) => [e.id, n]));
      const mine = byRank(S.items.filter((i) => i.file === file), (i) => rank.get(i.id) ?? entries.length);
      let k = 0;
      S.items = S.items.map((i) => (i.file === file ? (mine[k++] as Item) : i));
    } else if (view) {
      entries.forEach((e, n) => {
        const it = findItem(e.file, e.id);
        if (it) it.order = { ...it.order, [view]: n };
      });
    }
    S.sort = { key: 'order', dir: 1 };
  });
}

function foldersPage(): HTMLElement {
  const list = sortBy(S.folders, (f) => f.name, S.fsort);
  const rows = list.map((f) => row({
    key: f.file,
    icon: f.state === 'open' ? 'folder' : 'lock',
    name: f.name,
    sub: f.state === 'open' ? plural(f.count ?? 0, 'item') : 'Has its own password',
    updated: when(f.updated),
    dim: f.state !== 'open',
    onopen: () => (f.state === 'open' ? go({ sec: 'vault', folder: f.file }) : convertModal(f)),
    actions: () => folderActions(f),
  }));
  if (!rows.length) return h('div', null, pageHead('Vault'), empty('No folders yet. Add one with the + button.', 'folder'));
  return h('div', null, pageHead('Vault'), sortedTable(rows, S.fsort, sortFolders, reorderFolders));
}

function itemActions(i: Item): Action[] {
  const acts: Action[] = [];
  if (i.username) acts.push({ icon: 'user', label: 'Copy username', run: () => void copy(i.username, 'username'), mobileOnly: true });
  if (i.password) acts.push({ icon: 'key', label: 'Copy password', run: () => void copy(i.password, 'password') });
  acts.push({ icon: 'star', label: i.favorite ? 'Remove from favorites' : 'Add to favorites', run: () => setFavorite(i), on: i.favorite, pop: S.pop === i.id });
  acts.push({ icon: 'edit', label: 'Edit', run: () => go({ ...S.route, item: null, edit: { file: i.file, id: i.id } }) });
  acts.push({ icon: 'trash', label: 'Move to trash', run: () => trashItem(i), danger: true });
  return acts;
}

function itemRow(i: Item, showFolder: boolean, key?: string): HTMLElement {
  const sub = [i.username, showFolder ? folderName(i.file) : ''].filter(Boolean).join(', ');
  return row({
    key,
    icon: categoryOf(i).icon,
    name: i.title,
    sub: sub || (i.note && !i.password ? 'Note' : ''),
    updated: when(i.updated),
    onopen: () => go({ sec: S.route.sec, folder: S.route.folder, cat: S.route.cat, item: { file: i.file, id: i.id } }),
    actions: () => itemActions(i).filter((a) => !a.mobileOnly || MOBILE.matches),
  });
}

interface ListOpts { view?: string; crumb?: string; folder?: string; empty: string; emptyIcon: string }

function listPage(title: string, items: Item[], opts: ListOpts): HTMLElement {
  const list = S.sort.key === 'order' ? orderItems(items, opts.view) : sortBy(items, (i) => i.title);
  const rows = list.map((i) => itemRow(i, !opts.folder, JSON.stringify([i.file, i.id])));
  const count = items.length ? h('span', { class: 'count' }, plural(items.length, 'item')) : null;
  return h('div', null, pageHead(title, opts.crumb, count), rows.length
    ? sortedTable(rows, S.sort, sortItems, (keys) => reorderItems(opts.view, keys))
    : empty(opts.empty, opts.emptyIcon));
}

function categoriesPage(): HTMLElement {
  const all = live();
  const ids = ranked(S.settings.catOrder, CATS.map((c) => c.id));
  const groups = ids.map(catById).map((c) => {
    const items = all.filter((i) => categoryOf(i).id === c.id);
    return { c, count: items.length, name: c.name, updated: Math.max(0, ...items.map((i) => i.updated)) };
  }).filter((g) => g.count);
  const rows = sortBy(groups, (g) => g.name).map((g) => row({
    key: g.c.id,
    icon: g.c.icon, name: g.name, sub: plural(g.count, 'item'), updated: when(g.updated),
    onopen: () => go({ sec: 'categories', cat: g.c.id }),
  }));
  return h('div', null, pageHead('Categories'), rows.length
    ? sortedTable(rows, S.sort, sortItems, setCatOrder)
    : empty('Items you add are sorted into categories here.', 'grid'));
}

interface TrashEntry { kind: 'folder' | 'item'; file: string; name: string; updated: number; item?: Item }

function trashPage(): HTMLElement {
  const entries: TrashEntry[] = [
    ...S.deletedFolders.map((f): TrashEntry => ({ kind: 'folder', file: f.file, name: f.name, updated: f.deleted })),
    ...S.items.filter((i) => i.deleted).map((i): TrashEntry => ({ kind: 'item', file: i.file, name: i.title, updated: i.deleted, item: i })),
  ];
  const extra = entries.length ? h('button', {
    class: 'btn small', type: 'button', onclick: () => confirmModal({
      title: 'Empty the trash?', text: 'Everything in the trash is deleted for good. This can’t be undone.',
      confirm: 'Empty trash', run: () => { emptyTrash(); return null; },
    }),
  }, icon('trash'), 'Empty trash') : null;
  const actions = (x: TrashEntry): Action[] => [
    {
      icon: 'restore', label: 'Restore', run: () => {
        if (x.kind === 'folder') void act('folder/restore', { file: x.file }, 'Folder restored.');
        else if (x.item) restoreItem(x.item);
      },
    },
    {
      icon: 'x', label: 'Delete forever', danger: true, run: () => confirmModal({
        title: 'Delete “' + x.name + '” for good?',
        text: x.kind === 'folder' ? 'The folder and everything in it is deleted. This can’t be undone.' : 'This can’t be undone.',
        confirm: 'Delete forever', run: () => { if (x.kind === 'folder') purgeFolder(x); else if (x.item) purgeItem(x.item); return null; },
      }),
    },
  ];
  const rows = sortBy(entries, (x) => x.name).map((x) => row({
    icon: x.kind === 'folder' ? 'folder' : categoryOf(x.item ?? {}).icon,
    name: x.name,
    sub: x.kind === 'folder' ? 'Folder' : 'From ' + folderName(x.file),
    updated: when(x.updated),
    dim: true,
    onopen: (e) => openMenu(e.currentTarget, actions(x)),
    actions: () => actions(x),
  }));
  return h('div', null, pageHead('Trash', null, extra),
    rows.length ? table(rows) : empty('Nothing in the trash. Deleted items wait here until you empty it.', 'trash'));
}

function searchPage(): HTMLElement {
  const q = S.q.trim().toLowerCase();
  const items = q ? live().filter((i) =>
    [i.title, i.username, i.website, folderName(i.file)].some((v) => (v || '').toLowerCase().includes(q))) : [];
  const rows = sortBy(items, (i) => i.title).map((i) => itemRow(i, true));
  return h('div', null, pageHead(q ? plural(items.length, 'result') : 'Search'),
    rows.length ? table(rows) : empty(q ? 'Nothing matches “' + S.q.trim() + '”.' : 'Type a name, username or website.', 'search'));
}

function field(label: string, value: string, actions?: Kid, cls?: string): HTMLElement {
  return h('div', { class: 'kv' + (cls === 'note' ? ' block' : '') },
    h('span', { class: 'kv-key' }, label),
    h('span', { class: 'kv-val' + (cls ? ' ' + cls : '') }, value),
    actions ? h('span', { class: 'kv-actions' }, actions) : null);
}
const copyBtn = (value: string, what: string): HTMLElement => ib('copy', 'Copy ' + what, () => void copy(value, what), 'ghost');

function crumbFor(r: Route, file: string): string {
  if (r.sec === 'vault' || r.sec === 'home') return folderName(file);
  if (r.sec === 'categories' && r.cat) return catById(r.cat).name;
  const n = NAV.find((x) => x.sec === r.sec);
  return n ? n.label : 'Back';
}

function itemPage(file: string, id: string): HTMLElement {
  const i = findItem(file, id);
  if (!i || i.deleted) { S.route = S.stack.pop() ?? homeRoute(); return page(); }
  const cat = categoryOf(i);
  const weak = weakness(i, S.items);
  const editRoute = (fresh: boolean): Route => ({ ...S.route, item: null, edit: { file, id, fresh } });
  const fields: HTMLElement[] = [];
  if (i.website) fields.push(field('Website', i.website, copyBtn(i.website, 'website')));
  if (i.username) fields.push(field('Username', i.username, copyBtn(i.username, 'username')));
  if (i.password) {
    fields.push(field('Password', S.reveal ? i.password : '•'.repeat(Math.min(16, Math.max(8, i.password.length))), [
      ib(S.reveal ? 'eyeOff' : 'eye', S.reveal ? 'Hide password' : 'Show password', () => { S.reveal = !S.reveal; render(); }, 'ghost'),
      copyBtn(i.password, 'password'),
    ], S.reveal ? 'mono' : 'dots'));
  }
  if (i.note) fields.push(field('Note', i.note, copyBtn(i.note, 'note'), 'note'));

  return h('div', { class: 'item-page' },
    pageHead(i.title, crumbFor(S.route, file), h('div', { class: 'head-actions' },
      ib('star', i.favorite ? 'Remove from favorites' : 'Add to favorites', () => setFavorite(i), 'square' + (i.favorite ? ' on' : ''),
        { 'aria-pressed': i.favorite ? 'true' : 'false', iconClass: i.favorite ? 'filled' + (S.pop === i.id ? ' pop' : '') : null }),
      ib('edit', 'Edit', () => go(editRoute(false)), 'square'),
      ib('trash', 'Move to trash', () => trashItem(i, true), 'square'))),
    h('p', { class: 'item-meta' }, tile(cat.icon),
      h('span', null, folderName(file) + ', ' + cat.name + '. Updated ' + when(i.updated).toLowerCase() + '.')),
    fields.length ? h('div', { class: 'card' }, fields) : empty('This item has no details yet. Press the pencil to add them.', 'edit'),
    weak ? h('div', { class: 'callout' }, icon('alert'), h('p', null, weak),
      h('button', { class: 'btn small', type: 'button', onclick: () => go(editRoute(true)) }, icon('refresh'), 'Make a stronger one')) : null);
}

function itemForm(edit: { file: string | null; id: string | null; fresh?: boolean }): HTMLElement {
  const existing = edit.id && edit.file ? findItem(edit.file, edit.id) : null;
  const folders = openFolders();
  const first = folders[0];
  if (!first) return h('div', null, pageHead('New item', 'Back'), empty('Make a folder first, with the + button.', 'folderPlus'));
  const base = existing ?? { title: '', username: '', password: generate(20), website: '', note: '', category: '' };
  const startFile = existing && edit.file ? edit.file : (folders.some((f) => f.file === edit.file) && edit.file ? edit.file : first.file);

  const input = (name: string, label: string, value: string, attrs?: Record<string, string | boolean>) => h('label', { class: 'stack' },
    h('span', { class: 'label' }, label),
    h('input', { class: 'field', name, value, autocomplete: 'off', spellcheck: 'false', ...attrs }));

  const pw = h('input', {
    class: 'field mono', name: 'password', type: existing && !edit.fresh ? 'password' : 'text',
    value: edit.fresh ? generate(20) : base.password, autocomplete: 'new-password', spellcheck: 'false', 'aria-label': 'Password',
  });
  const eye: HTMLButtonElement = ib(pw.type === 'text' ? 'eyeOff' : 'eye', 'Show or hide', () => {
    const show = pw.type === 'password';
    pw.type = show ? 'text' : 'password';
    eye.replaceChildren(icon(show ? 'eyeOff' : 'eye'));
  }, 'ghost');
  const regen: HTMLButtonElement = ib('refresh', 'Make another', () => {
    pw.value = generate(20);
    pw.type = 'text';
    eye.replaceChildren(icon('eyeOff'));
    regen.classList.remove('spin');
    void regen.offsetWidth;
    regen.classList.add('spin');
  }, 'ghost');
  const pwBox = h('div', { class: 'stack' }, h('span', { class: 'label' }, 'Password'), h('div', { class: 'pw-box' }, pw, eye, regen));

  const select = (name: string, label: string, options: [string, string][], value: string) => h('label', { class: 'stack' }, h('span', { class: 'label' }, label),
    h('span', { class: 'select' }, h('select', { class: 'field', name },
      options.map(([v, t]) => h('option', { value: v, selected: v === value ? true : null }, t))), icon('down')));

  const submit = h('button', { class: 'btn primary', type: 'submit' }, icon('check'), existing ? 'Save' : 'Add item');
  const form = h('form', {
    class: 'form',
    onsubmit: async (e: Ev) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget as unknown as HTMLFormElement);
      const text = (k: string): string => String(fd.get(k) ?? '');
      const item: Record<string, unknown> = {
        ...(existing ?? {}),
        title: text('title'), username: text('username'), password: text('password'),
        website: text('website'), note: text('note'), category: text('category'),
      };
      delete item['file'];
      const data = await act('item/save', { file: text('file'), item }, existing ? 'Saved.' : 'Added.', submit);
      if (data?.ok && data.item) {
        S.route = { ...S.route, edit: null, item: { file: data.item.file, id: data.item.id } };
        S.reveal = false;
        render(true);
      }
    },
  },
    input('title', 'Name', base.title, { required: true, 'data-autofocus': '', placeholder: 'Netflix, home Wi-Fi…' }),
    input('username', 'Username or email', base.username),
    pwBox,
    input('website', 'Website', base.website, { placeholder: 'example.com' }),
    h('div', { class: 'two' },
      select('file', 'Folder', folders.map((f): [string, string] => [f.file, f.name]), startFile),
      select('category', 'Category', [['', 'Automatic'] as [string, string]].concat(CATS.map((c): [string, string] => [c.id, c.name])), base.category || '')),
    h('label', { class: 'stack' }, h('span', { class: 'label' }, 'Note'),
      h('textarea', { class: 'field', name: 'note', rows: '5', spellcheck: 'false' }, base.note)),
    h('div', { class: 'form-actions' }, submit, h('button', { class: 'btn quiet', type: 'button', onclick: back }, 'Cancel')));
  return h('div', { class: 'item-page' }, pageHead(existing ? 'Edit item' : 'New item', 'Back'), form);
}

function settingsPage(): HTMLElement {
  const setTheme = async (id: 'ink' | 'fog'): Promise<void> => {
    if (id === S.settings.theme) return;
    themeWrites++;
    switchTheme(() => {
      S.settings = { ...S.settings, theme: id };
      document.documentElement.dataset['theme'] = id;
      render();
    });
    await api('settings', { theme: id }, false);
    themeWrites--;
  };
  const setLock = (m: number): void => {
    applySettings({ ...S.settings, lockMinutes: m });
    render();
    void api('settings', { lockMinutes: m });
  };
  const swatch = (id: 'ink' | 'fog', name: string) => h('button', {
    class: 'swatch', type: 'button', 'aria-pressed': S.settings.theme === id ? 'true' : 'false', onclick: () => void setTheme(id),
  }, h('span', { class: 'swatch-preview ' + id }, h('i'), h('i')), name);

  const submit = h('button', { class: 'btn', type: 'submit' }, icon('key'), 'Change master password');
  const masterForm = h('form', {
    class: 'form tight',
    onsubmit: async (e: Ev) => {
      e.preventDefault();
      const formEl = e.currentTarget as unknown as HTMLFormElement;
      const cur = $input('#m-cur').value, n1 = $input('#m-new').value, n2 = $input('#m-new2').value;
      if (n1 !== n2) { toast("The two new passwords don't match."); return; }
      const phrase = document.querySelector<HTMLInputElement>('#m-sync-phrase')?.value ?? '';
      const data = await act('master', { current: cur, new: n1 }, 'Master password changed.', submit);
      if (data?.ok) {
        if (phrase.trim()) {
          const synced = await syncAfterPasswordChange(phrase);
          if (synced === 'offline') toast('Master changed here. The cloud still uses the old one: when you are online, enter it under Cloud sync.');
          else if (synced === 'conflict') toast('Master changed here. The cloud has other changes: enter the old master password under Cloud sync.');
          else if (synced !== 'ok') toast('Master changed here, but the cloud update needs your sync phrase.');
        }
        formEl.reset();
      }
    },
  }, pwField('m-cur', 'Current master password', 'current-password'),
    pwField('m-new', 'New master password', 'new-password'),
    pwField('m-new2', 'New master password again', 'new-password'),
    h('input', { class: 'field', id: 'm-sync-phrase', type: 'text', 'aria-label': 'Sync phrase for cloud update', placeholder: 'Sync phrase, if cloud sync is on', autocomplete: 'off', spellcheck: 'false' }),
    h('div', { class: 'form-actions' }, submit));

  const group = (title: string, text: string | null, ...body: Kid[]) => h('section', { class: 'set' },
    h('div', { class: 'set-text' }, h('h2', { class: 'h2' }, title), text ? h('p', { class: 'muted' }, text) : null),
    h('div', { class: 'set-body' }, body));

  return h('div', null, pageHead('Settings'),
    group('Look', null, h('div', { class: 'swatches' }, swatch('ink', 'Ink'), swatch('fog', 'Fog'))),
    group('Lock after', 'kevu locks itself when you leave it alone this long.',
      h('div', { class: 'seg', role: 'group', 'aria-label': 'Lock after' }, [1, 5, 15].map((m) => h('button', {
        type: 'button', 'aria-pressed': S.settings.lockMinutes === m ? 'true' : 'false', onclick: () => setLock(m),
      }, plural(m, 'minute'))))),
    group('Master password', 'Opens every folder in your vault.', masterForm),
    SYNC_URL && group('Cloud sync', 'Optional. Your files are encrypted in this browser before they are sent. The sync phrase cannot recover a forgotten master password.', syncPanel()),
    group('Where your vault lives', 'Each folder is kept encrypted in this browser and nowhere else. Export a folder to back it up or move it to another device, and add one you exported before.',
      h('div', { class: 'path' }, icon('folder'), h('span', null, 'This browser')),
      h('div', { class: 'form-actions' },
        h('button', { class: 'btn small', type: 'button', onclick: (e: Ev) => pickFiles(e.currentTarget as HTMLButtonElement) }, icon('filePlus'), 'Add a kevu file'),
        h('button', { class: 'btn small', type: 'button', onclick: () => void exportAll() }, icon('download'), 'Export all'))),
    group('Copied passwords', 'Cleared from your clipboard ' + CLIPBOARD_SECONDS + ' seconds after you copy them.'));
}

function addMenu(anchor: HTMLElement): void {
  openMenu(anchor, [
    { icon: 'key', label: 'New item', run: newItem },
    { icon: 'folderPlus', label: 'New folder', run: newFolder },
  ]);
}

let menuAnchor: HTMLElement | null = null;
function openMenu(anchor: HTMLElement, items: Action[]): void {
  menuAnchor = anchor;
  S.menu = { items, rect: anchor.getBoundingClientRect() };
  render();
  overlay.querySelector<HTMLElement>('.menu button')?.focus();
}
function closeMenu(refocus: boolean): void {
  if (!S.menu) return;
  S.menu = null;
  render();
  if (refocus && menuAnchor && document.body.contains(menuAnchor)) menuAnchor.focus();
}

function menuEl(): HTMLElement {
  const menu = S.menu;
  if (!menu) return h('div');
  const { items, rect } = menu;
  const sheet = MOBILE.matches;
  const el = h('div', { class: 'menu' + (sheet ? ' sheet' : ''), role: 'menu' }, items.map((m) => h('button', {
    class: 'menu-item' + (m.danger ? ' danger' : ''), type: 'button', role: 'menuitem',
    onclick: (e: Ev) => { S.menu = null; render(); m.run(e); },
  }, icon(m.icon, m.on ? 'filled' : null), h('span', null, m.label))));
  if (!sheet) {
    const width = 232;
    const height = items.length * 42 + 12;
    const left = Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12));
    const up = rect.bottom + 6 + height > window.innerHeight;
    el.style.left = left + 'px';
    el.style.top = (up ? Math.max(12, rect.top - 6 - height) : rect.bottom + 6) + 'px';
    el.style.width = width + 'px';
    el.style.transformOrigin = (up ? 'bottom ' : 'top ') + 'right';
  }
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const btns = [...el.querySelectorAll('button')];
    const at = btns.indexOf(document.activeElement as HTMLButtonElement);
    btns[(at + (e.key === 'ArrowDown' ? 1 : -1) + btns.length) % btns.length]?.focus();
  });
  return h('div', null, h('div', { class: 'menu-scrim' + (sheet ? ' dark' : ''), onpointerdown: () => closeMenu(false) }), el);
}

function modalEl(): HTMLElement {
  const m = S.modal;
  if (!m) return h('div');
  const close = (): void => { S.modal = null; render(true); };
  const body: Kid[] = [];
  if (m.text) body.push(h('p', { class: 'muted' }, m.text));
  if (m.input === 'text') {
    body.push(h('input', {
      class: 'field', id: 'modal-input', value: m.value ?? '', 'data-autofocus': '',
      autocomplete: 'off', spellcheck: 'false', 'aria-label': m.label ?? '', placeholder: m.label ?? '',
    }));
  }
  if (m.input === 'password') {
    const box = pwField('modal-input', m.label ?? '', 'current-password');
    box.querySelector('input')?.setAttribute('data-autofocus', '');
    body.push(box);
  }
  if (m.error) body.push(h('p', { class: 'error', role: 'alert' }, m.error));
  const submit = h('button', { class: 'btn primary', type: 'submit', 'data-autofocus': m.input ? null : '' }, m.confirm);
  const form = h('form', {
    class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'modal-title',
    onsubmit: async (e: Ev) => {
      e.preventDefault();
      const value = m.input ? $input('#modal-input').value : null;
      const data = await m.run(value, submit);
      if (data && data.ok === false) {
        S.modal = { ...m, error: data.error, value: m.input === 'text' ? (value ?? '') : '' };
        hideToast();
        render(true);
      } else if (S.modal === m) {
        close();
      }
    },
  },
    h('h2', { class: 'h2', id: 'modal-title' }, m.title), body,
    h('div', { class: 'form-actions' }, submit, h('button', { class: 'btn quiet', type: 'button', onclick: close }, 'Cancel')));
  return h('div', { class: 'scrim', onpointerdown: (e: Ev) => { if (e.target === e.currentTarget) close(); } }, form);
}

function openModal(m: Modal): void { S.modal = m; S.menu = null; render(true); }
const promptModal = (o: { title: string; label: string; value: string; confirm: string; run: Modal['run'] }): void =>
  openModal({ title: o.title, input: 'text', label: o.label, value: o.value, confirm: o.confirm, run: o.run });
const confirmModal = (o: { title: string; text: string; confirm: string; run: Modal['run'] }): void =>
  openModal({ title: o.title, text: o.text, confirm: o.confirm, run: o.run });
const convertModal = (f: { file: string; name: string }): void => openModal({
  title: 'Unlock “' + f.name + '”', input: 'password', label: 'This folder’s password', confirm: 'Unlock',
  text: 'This folder has its own password. Once it opens, kevu switches it to your master password.',
  run: (password, btn) => act('folder/convert', { file: f.file, password }, 'Unlocked. It now opens with your master password.', btn),
});

/** Sync changed the vault. Lists update in place; settings, menus and dialogs are left alone. */
async function showSynced(): Promise<void> {
  const data = await backend.snapshot();
  if (pending) return; // the last change in progress brings the new state with it
  applyState(data);
  if (S.route.edit || S.route.sec === 'settings' || S.modal || S.menu) return;
  render();
}

/** Another tab wrote to the vault. Locking here avoids the two tabs overwriting each other's saves. */
export async function externalChange(): Promise<void> {
  if (S.status !== 'open') return;
  await lockNow();
  toast('The vault changed in another tab, so kevu locked. Unlock it again.');
}

export async function startApp(b: Backend): Promise<void> {
  backend = b;
  configureDnd({ root: () => root, render: () => render() });
  startSync(b, { refresh: showSynced, ready: () => !S.route.edit && !S.modal && !isDragging(), notify: (text) => toast(text) });

  let lastActive = Date.now();
  for (const ev of ['pointerdown', 'keydown', 'wheel', 'pointermove']) {
    window.addEventListener(ev, () => { lastActive = Date.now(); }, { passive: true });
  }

  setInterval(async () => {
    if (S.status !== 'open' || isDragging()) return;
    if (Date.now() - lastActive > S.settings.lockMinutes * 60000) {
      await lockNow();
      toast(lockedAfterText());
    }
  }, 10000);

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (S.menu) { closeMenu(true); return; }
      if (S.modal) { S.modal = null; render(true); return; }
      if (S.status !== 'open') return;
      if (S.q && !S.route.search) { S.q = ''; render(); return; }
      if (S.stack.length) { if (S.route.search) S.q = ''; back(); }
      return;
    }
    if (S.status !== 'open' || !(e.ctrlKey || e.metaKey)) return;
    const k = e.key.toLowerCase();
    if (k === 'l') { e.preventDefault(); void lockNow(); }
    if (k === 'f') {
      e.preventDefault();
      const s = document.querySelector<HTMLElement>('#search');
      if (s) s.focus();
      else go({ sec: S.route.sec, search: true });
    }
  });

  MOBILE.addEventListener('change', () => {
    S.menu = null;
    if (MOBILE.matches && S.route.sec === 'vault' && !S.route.folder && !S.stack.length) S.route = { sec: 'home' };
    if (MOBILE.matches && !S.stack.length && S.route.sec !== 'home') S.stack = [homeRoute()];
    if (!MOBILE.matches) {
      if (S.route.sec === 'home') S.route = { sec: 'vault', search: S.route.search };
      S.stack = S.stack.filter((r) => r.sec !== 'home');
    }
    render();
  });

  await api('state');
  S.loaded = true;
  resetNav();
  render(true);
}
