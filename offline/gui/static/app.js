(() => {
  'use strict';

  const TOKEN = document.querySelector('meta[name="kevu-token"]').content;
  const CLIPBOARD_SECONDS = 30;
  const MOBILE = window.matchMedia('(max-width: 759px)');

  const S = {
    loaded: false,
    status: 'locked',
    folders: [],
    deletedFolders: [],
    items: [],
    settings: { theme: 'ink', lockMinutes: 5, folder: '' },
    sync: { on: false, url: '', lastSync: null, masterOk: false },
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

  const $ = (sel) => document.querySelector(sel);
  const root = $('#app');
  const overlay = $('#overlay');

  /** Requests that can change what other devices should see. */
  const SYNCED = new Set(['item', 'folder', 'trash', 'import', 'master']);

  async function api(path, body, apply = true) {
    let data;
    try {
      const res = await fetch('/api/' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ token: TOKEN }, body || {})),
      });
      data = await res.json();
    } catch (e) {
      data = { ok: false, error: "kevu isn't responding. Close the window and open it again." };
    }
    if (apply) applyState(data);
    if (data.ok && SYNCED.has(path.split('/')[0])) sync.changed();
    return data;
  }

  function applyState(data) {
    if (data.status) {
      const wasOpen = S.status === 'open';
      S.status = data.status;
      S.folders = data.folders || [];
      S.deletedFolders = data.deletedFolders || [];
      S.items = data.items || [];
      if (data.sync) S.sync = data.sync;
      if (wasOpen && S.status !== 'open') { resetNav(); sync.locked(); }
      if (!wasOpen && S.status === 'open') sync.unlocked();
    }
    if (data.settings) applySettings(data.settings);
    if (data.autoLocked) toast(lockedAfterText());
  }

  async function act(path, body, done, button) {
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
  async function optimistic(path, body, change, done) {
    change();
    render();
    if (done) toast(done.text || done, done.undo ? { label: 'Undo', run: done.undo } : null);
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
  let themeFade = null;

  function applySettings(s) {
    S.settings = themeWrites ? Object.assign({}, s, { theme: S.settings.theme }) : s;
    document.documentElement.dataset.theme = S.settings.theme === 'fog' ? 'fog' : 'ink';
  }

  function switchTheme(update) {
    const html = document.documentElement;
    if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      update();
      return;
    }
    html.classList.add('theming');
    const fade = document.startViewTransition(update);
    themeFade = fade;
    fade.finished.finally(() => {
      if (themeFade !== fade) return;
      themeFade = null;
      html.classList.remove('theming');
    });
  }

  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'value') el.value = v;
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid === null || kid === undefined || kid === false || kid === '') continue;
      el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  const ICONS = {
    vault: 'M4 5h16v14H4zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 9v1.2M12 13.8V15M7 19v1.5M17 19v1.5',
    star: 'M12 3.8l2.5 5.1 5.6.8-4 3.9.9 5.6-5-2.6-5 2.6.9-5.6-4-3.9 5.6-.8z',
    grid: 'M4 4h6.5v6.5H4zM13.5 4H20v6.5h-6.5zM4 13.5h6.5V20H4zM13.5 13.5H20V20h-6.5z',
    trash: 'M4 7h16M9.5 7V4.5h5V7M6.5 7l.8 12.5h9.4L17.5 7M10 11v5M14 11v5',
    gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
    search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
    plus: 'M12 5v14M5 12h14',
    lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
    unlock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 6.9-.8M12 14.5v2',
    more: 'M5 12h.01M12 12h.01M19 12h.01',
    down: 'M7 10l5 5 5-5',
    right: 'M10 7l5 5-5 5',
    back: 'M15 6l-6 6 6 6',
    folder: 'M3.5 7A1.5 1.5 0 0 1 5 5.5h4l2 2h8A1.5 1.5 0 0 1 20.5 9v8.5A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z',
    folderPlus: 'M3.5 7A1.5 1.5 0 0 1 5 5.5h4l2 2h8A1.5 1.5 0 0 1 20.5 9v8.5A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5zM12 10.5v5M9.5 13h5',
    filePlus: 'M14 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8zM14 3.5V8h4.5M12 11v6M9 14h6',
    mail: 'M4 6h16v12H4zM4 7l8 6 8-6',
    users: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.3a3.5 3.5 0 0 1 0 6.4M18.5 14.2a6.5 6.5 0 0 1 3 5.8',
    user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20.5a7.5 7.5 0 0 1 15 0',
    card: 'M3 6h18v12H3zM3 10h18M7 15h3',
    wallet: 'M4 7.5A1.5 1.5 0 0 1 5.5 6H18v3M4 7.5v10A1.5 1.5 0 0 0 5.5 19H20V9H5.5A1.5 1.5 0 0 1 4 7.5zM16 14h.01',
    code: 'M8.5 8l-4 4 4 4M15.5 8l4 4-4 4M13.5 5.5l-3 13',
    wifi: 'M2.5 9a14 14 0 0 1 19 0M5.5 12.5a9.5 9.5 0 0 1 13 0M8.5 16a5 5 0 0 1 7 0M12 19.5h.01',
    key: 'M15 3.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zM11 13L3.5 20.5M6 18l2.5 2.5M8.5 15.5L11 18',
    copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
    eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
    eyeOff: 'M4 4l16 16M10.6 6.1A9.8 9.8 0 0 1 12 6c6 0 9.5 6 9.5 6a17 17 0 0 1-2.6 3.3M6.6 7.6A16 16 0 0 0 2.5 12s3.5 6.5 9.5 6.5a9 9 0 0 0 4.1-1M10 10.2a2.5 2.5 0 0 0 3.6 3.5',
    edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
    restore: 'M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4',
    x: 'M6 6l12 12M18 6L6 18',
    alert: 'M12 4l9 16H3zM12 10v4M12 17h.01',
    refresh: 'M20 12a8 8 0 1 1-2.3-5.6M20 4v4h-4',
    check: 'M5 12.5l4.5 4.5L19 7.5',
    cloudUp: 'M7 18.5a4.5 4.5 0 0 1-.6-8.96 6 6 0 0 1 11.5 1.02A4 4 0 0 1 17.5 18.5M12 20.5v-8M9 15l3-3 3 3',
    cloudDown: 'M7 18.5a4.5 4.5 0 0 1-.6-8.96 6 6 0 0 1 11.5 1.02A4 4 0 0 1 17.5 18.5M12 12v8.5M9 17.5l3 3 3-3',
    cloudCheck: 'M7 18.5a4.5 4.5 0 0 1-.6-8.96 6 6 0 0 1 11.5 1.02A4 4 0 0 1 17.5 18.5zM9.3 13.6l2 2 3.6-3.8',
    cloudOff: 'M7 18.5a4.5 4.5 0 0 1-.6-8.96 6 6 0 0 1 11.5 1.02A4 4 0 0 1 17.5 18.5zM4 4l16 16',
    devices: 'M3.5 5.5h13v9h-13zM7 18.5h5M10 14.5v4M15.5 10.5h5v9h-5z',
    paste: 'M8.5 5H6v15.5h12V5h-2.5M9 3.5h6v3H9z',
    file: 'M14 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8zM14 3.5V8h4.5',
    download: 'M12 4v11M7.5 11l4.5 4.5 4.5-4.5M5 19.5h14',
    unplug: 'M9 3.5v4M15 3.5v4M6.5 7.5h11v3a5.5 5.5 0 0 1-11 0zM12 16v4.5',
    grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  };
  const LOGO = 'M24 85V60.871l31.746 27.211 30.785-65.968 2.114-4.53-9.061-4.229-27.33 58.563L26.683 50l30.571-26.204 3.796-3.254-6.508-7.592L24 39.129V15H14v70z';

  function icon(name, cls) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', name === 'logo' ? '0 0 102 102' : '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', (name === 'logo' ? 'logo' : 'i') + (name === 'more' || name === 'grip' ? ' dots' : '') + (cls ? ' ' + cls : ''));
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', name === 'logo' ? LOGO : ICONS[name]);
    svg.append(path);
    return svg;
  }

  function ib(name, label, onclick, cls, extra) {
    return h('button', Object.assign({
      class: 'icon-btn' + (cls ? ' ' + cls : ''), type: 'button', 'aria-label': label, 'data-tip': label,
      onclick: (e) => { e.stopPropagation(); onclick(e); },
    }, extra || {}), icon(name, extra && extra.iconClass));
  }

  const tile = (name) => h('span', { class: 'tile' }, icon(name));
  const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
  const lockedAfterText = () => 'Locked after ' + plural(S.settings.lockMinutes, 'minute') + ' without use.';
  const now = () => Math.floor(Date.now() / 1000);

  function when(ts) {
    if (!ts) return '';
    const d = new Date(ts * 1000);
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const day = new Date(d); day.setHours(0, 0, 0, 0);
    const days = Math.round((today - day) / 86400000);
    if (days <= 0) return 'Today';
    if (days === 1) return 'Yesterday';
    if (days < 7) return days + ' days ago';
    const opts = { day: 'numeric', month: 'short' };
    if (d.getFullYear() !== today.getFullYear()) opts.year = 'numeric';
    return d.toLocaleDateString(undefined, opts);
  }

  let toastTimer = null;
  function toast(text, action) {
    const el = $('#toast');
    el.replaceChildren(h('span', null, text));
    if (action) {
      el.append(h('button', {
        class: 'toast-action', type: 'button', onclick: () => { hideToast(); action.run(); },
      }, action.label));
    }
    el.hidden = false;
    el.classList.remove('show');
    void el.offsetWidth;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, action ? 6000 : 3600);
  }
  function hideToast() { $('#toast').hidden = true; }

  const CATS = [
    { id: 'email', name: 'Email', icon: 'mail', re: /mail|proton|outlook|hotmail|yahoo|aol|icloud/i },
    { id: 'social', name: 'Social', icon: 'users', re: /facebook|instagram|twitter|tiktok|discord|telegram|vimeo|steam|reddit|snapchat|whatsapp|session|pof\.|linkedin|youtube|x\.com/i },
    { id: 'wallets', name: 'Wallets', icon: 'wallet', re: /wallet|phantom|metamask|trust|ledger|seed|coin|tron|infura|crypto|exodus/i },
    { id: 'finance', name: 'Banking', icon: 'card', re: /bank|paypal|wise|remitly|western union|binance|gate|stripe|revolut|visa|card/i },
    { id: 'dev', name: 'Dev & hosting', icon: 'code', re: /github|gitlab|cloudflare|namecheap|freenom|ftp|host|ngrok|cursor|neon|infinityfree|vercel|api|pgp|db\b|monomv|proxy|vpn|iproyal|kleenscan|tri\.age|threat/i },
    { id: 'wifi', name: 'Wi-Fi', icon: 'wifi', re: /wi-?fi|router|ssid/i },
    { id: 'other', name: 'Other', icon: 'key', re: null },
  ];
  const catById = (id) => CATS.find((c) => c.id === id) || CATS[CATS.length - 1];

  function categoryOf(item) {
    if (item.category) return catById(item.category);
    const hay = [item.title, item.website].join(' ');
    for (const c of CATS) if (c.re && c.re.test(hay)) return c;
    return catById('other');
  }

  const SETS = ['abcdefghijkmnopqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '!@#$%^&*-_=+?'];
  function randInt(n) {
    const buf = new Uint32Array(1);
    const limit = Math.floor(0x100000000 / n) * n;
    do { crypto.getRandomValues(buf); } while (buf[0] >= limit);
    return buf[0] % n;
  }
  function generate(len) {
    const all = SETS.join('');
    const out = SETS.map((set) => set[randInt(set.length)]);
    while (out.length < (len || 20)) out.push(all[randInt(all.length)]);
    for (let i = out.length - 1; i > 0; i--) {
      const j = randInt(i + 1);
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out.join('');
  }
  const COMMON = /^(password|passw0rd|qwerty|letmein|welcome|admin|iloveyou|abc123|monkey|dragon|123456|111111)/i;
  function weakness(item) {
    const pw = item.password || '';
    if (!pw || pw.includes('\n')) return null;
    if (S.items.some((o) => o.id !== item.id && !o.deleted && o.password === pw)) {
      return 'This password is also used for another item. If one site leaks it, both are at risk.';
    }
    const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
    if (pw.length < 10 || COMMON.test(pw) || (pw.length < 14 && classes < 3)) {
      return 'This password is easy to guess. Make a stronger one, then change it on the website too.';
    }
    return null;
  }

  let clipTimer = null;
  async function copy(text, what) {
    let done = false;
    try {
      await navigator.clipboard.writeText(text);
      done = true;
    } catch (e) {
      const ta = h('textarea', { class: 'offscreen', 'aria-hidden': 'true' });
      ta.value = text;
      document.body.append(ta);
      ta.select();
      try { done = document.execCommand('copy'); } catch (err) { done = false; }
      ta.remove();
    }
    if (!done) { toast("Couldn't copy. Select the text and copy it by hand."); return; }
    if (what === 'password') {
      toast('Password copied. It clears from your clipboard in ' + CLIPBOARD_SECONDS + ' seconds.');
      clearTimeout(clipTimer);
      clipTimer = setTimeout(async () => {
        try {
          if ((await navigator.clipboard.readText()) !== text) return;
        } catch (e) {}
        try { await navigator.clipboard.writeText(''); } catch (e) {}
      }, CLIPBOARD_SECONDS * 1000);
    } else {
      toast(what.charAt(0).toUpperCase() + what.slice(1) + ' copied.');
    }
  }

  const homeRoute = () => ({ sec: MOBILE.matches ? 'home' : 'vault' });

  function resetNav() {
    S.route = homeRoute();
    S.stack = [];
    S.q = '';
    S.menu = null;
    S.modal = null;
    S.reveal = false;
  }
  function go(route) {
    S.stack.push(S.route);
    S.route = route;
    S.menu = null;
    S.reveal = false;
    render(true);
  }
  function section(sec) {
    S.stack = MOBILE.matches ? [homeRoute()] : [];
    S.route = { sec };
    S.q = '';
    S.menu = null;
    render(true);
  }
  function back() {
    S.route = S.stack.pop() || homeRoute();
    S.menu = null;
    S.reveal = false;
    render(true);
  }

  const openFolders = () => S.folders.filter((f) => f.state === 'open');
  const folderName = (file) => (S.folders.find((f) => f.file === file) || { name: '' }).name;
  const live = () => S.items.filter((i) => !i.deleted);
  const findItem = (file, id) => S.items.find((i) => i.file === file && i.id === id) || null;

  function setFavorite(i) {
    const fav = !i.favorite;
    optimistic('item/favorite', { file: i.file, id: i.id, favorite: fav }, () => {
      const it = findItem(i.file, i.id);
      if (it) it.favorite = fav;
      S.pop = fav ? i.id : null;
    }, fav ? 'Added to favorites.' : 'Removed from favorites.');
  }

  function trashItem(i, leave) {
    optimistic('item/trash', { file: i.file, id: i.id }, () => {
      const it = findItem(i.file, i.id);
      if (it) it.deleted = now();
      if (leave) { S.route = S.stack.pop() || homeRoute(); }
    }, { text: 'Moved “' + i.title + '” to trash.', undo: () => restoreItem(i, true) });
  }

  function restoreItem(i, quiet) {
    optimistic('item/restore', { file: i.file, id: i.id }, () => {
      const it = findItem(i.file, i.id);
      if (it) it.deleted = 0;
    }, quiet ? 'Put back.' : 'Restored.');
  }

  function purgeItem(i) {
    optimistic('item/purge', { file: i.file, id: i.id }, () => {
      S.items = S.items.filter((x) => !(x.file === i.file && x.id === i.id));
    }, 'Deleted for good.');
  }

  function trashFolder(f) {
    optimistic('folder/delete', { file: f.file }, () => {
      S.folders = S.folders.filter((x) => x.file !== f.file);
      S.items = S.items.filter((x) => x.file !== f.file);
      S.deletedFolders = S.deletedFolders.concat([{ file: f.file, name: f.name, deleted: now() }]);
    }, 'Moved “' + f.name + '” to trash.');
  }

  function purgeFolder(f) {
    optimistic('folder/purge', { file: f.file }, () => {
      S.deletedFolders = S.deletedFolders.filter((x) => x.file !== f.file);
    }, 'Deleted for good.');
  }

  function emptyTrash() {
    optimistic('trash/empty', {}, () => {
      S.items = S.items.filter((i) => !i.deleted);
      S.deletedFolders = [];
    }, 'Trash emptied.');
  }

  function renameFolder(f) {
    promptModal({
      title: 'Rename folder', label: 'Folder name', value: f.name, confirm: 'Rename',
      run: (name, btn) => act('folder/rename', { file: f.file, name }, 'Renamed.', btn).then((d) => {
        if (d && d.ok && S.route.folder === f.file) S.route = Object.assign({}, S.route, { folder: d.file });
        return d;
      }),
    });
  }

  function newFolder() {
    promptModal({
      title: 'New folder', label: 'Folder name', value: '', confirm: 'Create folder',
      run: async (name, btn) => {
        const data = await act('folder/create', { name }, 'Folder created.', btn);
        if (data && data.ok) {
          S.stack = MOBILE.matches ? [homeRoute(), { sec: 'vault' }] : [{ sec: 'vault' }];
          S.route = { sec: 'vault', folder: data.file };
        }
        return data;
      },
    });
  }

  function newItem() {
    const r = S.route;
    go({ sec: r.sec === 'home' ? 'vault' : r.sec, folder: r.folder, cat: r.cat, edit: { file: r.folder || null, id: null } });
  }

  async function lockNow() {
    await api('lock');
    resetNav();
    S.error = '';
    render(true);
  }

  let shell = null;
  let lastKey = '';
  let drag = null;
  let renderWaiting = false;

  function render(moveFocus) {
    if (!S.loaded) return;
    if (drag) { renderWaiting = true; return; }
    renderWaiting = false;
    const active = document.activeElement;
    const keep = active && active.id ? { id: active.id, start: active.selectionStart, end: active.selectionEnd } : null;
    const keepRow = !keep && active && active.matches('.tr-main, .m-nav') && active.closest('[data-key]');

    if (S.status === 'setup' || sync.welcomeActive()) {
      shell = null;
      const welcome = sync.welcome();
      if (root.firstElementChild !== welcome) root.replaceChildren(welcome);
    } else if (S.status !== 'open') {
      shell = null;
      root.replaceChildren(unlockScreen());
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
    overlay.replaceChildren(...[S.menu && menuEl(), S.modal && modalEl()].filter(Boolean));
    S.pop = null;
    sync.hold(!!S.route.edit);

    const restore = keep && document.getElementById(keep.id);
    if (restore && !moveFocus) {
      if (document.activeElement !== restore) restore.focus();
      try { if (typeof keep.start === 'number') restore.setSelectionRange(keep.start, keep.end); } catch (e) {}
    } else if (keepRow && !moveFocus) {
      const again = root.querySelector('[data-key="' + CSS.escape(keepRow.dataset.key) + '"] :is(.tr-main, .m-nav)');
      if (again) again.focus({ preventScroll: true });
    } else if (moveFocus) {
      const scope = overlay.querySelector('.modal') || root;
      const target = scope.querySelector('[data-autofocus]') || scope.querySelector('.page-title');
      if (target) target.focus({ preventScroll: true });
    }
  }

  function pwField(id, placeholder, autocomplete) {
    const input = h('input', { class: 'field', id, type: 'password', placeholder, 'aria-label': placeholder, autocomplete, spellcheck: 'false', required: true });
    const toggle = ib('eye', 'Show password', () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      toggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      toggle.setAttribute('data-tip', show ? 'Hide' : 'Show');
      toggle.replaceChildren(icon(show ? 'eyeOff' : 'eye'));
    }, 'ghost');
    toggle.setAttribute('data-tip', 'Show');
    return h('div', { class: 'pw-box' }, input, toggle);
  }

  function unlockScreen() {
    const input = h('input', {
      class: 'unlock-input', id: 'master', type: 'password', placeholder: 'Master password', 'aria-label': 'Master password',
      autocomplete: 'current-password', spellcheck: 'false', required: true, 'data-autofocus': '',
      oninput: () => { if (S.error) { S.error = ''; const err = root.querySelector('.unlock-error'); if (err) err.remove(); } },
    });
    const btn = h('button', { class: 'unlock-btn', type: 'submit', 'aria-label': 'Unlock', title: 'Unlock' }, icon('unlock'));
    const form = h('form', {
      class: 'unlock' + (S.error ? ' norise' : ''),
      onsubmit: async (e) => {
        e.preventDefault();
        if (S.busy) return;
        S.busy = true;
        S.error = '';
        form.classList.add('busy');
        input.readOnly = true;
        btn.disabled = true;
        const data = await api('unlock', { password: input.value });
        S.busy = false;
        if (!data.ok) {
          S.error = data.error && /responding/.test(data.error) ? data.error : 'Incorrect passphrase';
        } else {
          resetNav();
        }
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

  const NAV = [
    { sec: 'vault', label: 'Vault', icon: 'vault' },
    { sec: 'favorites', label: 'Favorites', icon: 'star' },
    { sec: 'categories', label: 'Categories', icon: 'grid' },
    { sec: 'trash', label: 'Trash', icon: 'trash' },
  ];
  const SETTINGS_NAV = { sec: 'settings', label: 'Settings', icon: 'gear' };

  function searchBox(autofocus) {
    return h('label', { class: 'search' }, icon('search'),
      h('input', {
        id: 'search', type: 'search', placeholder: 'Search vault', value: S.q, autocomplete: 'off', spellcheck: 'false',
        'aria-label': 'Search vault', 'data-autofocus': autofocus ? '' : null,
        oninput: (e) => {
          S.q = e.target.value;
          const r = S.route;
          if (r.item || r.edit) S.route = { sec: r.sec, folder: r.folder, cat: r.cat, search: r.search };
          render();
        },
      }));
  }

  const devTag = () => h('p', { class: 'dev-tag' }, h('a', {
    href: 'https://xaocaf.github.io', rel: 'noopener', onclick: (e) => { e.preventDefault(); api('dev', {}, false); },
  }, '@xaocaf'));

  function buildDesktopShell() {
    const navs = {};
    const navBtn = (n) => (navs[n.sec] = h('button', {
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
      sync.badge('square'),
      ib('plus', 'Add', (e) => addMenu(e.currentTarget), 'square'),
      ib('lock', 'Lock', lockNow, 'square'));
    const content = h('div', { class: 'content' });
    const el = h('div', { class: 'shell' }, side, h('section', { class: 'main' }, top, content));
    const input = search.querySelector('input');

    return {
      mode: 'desktop', el, content,
      update() {
        const want = navList().map((n) => navs[n.sec]);
        if (want.some((b, i) => navEl.children[i] !== b)) navEl.append(...want);
        for (const [sec, btn] of Object.entries(navs)) {
          if (S.route.sec === sec && !S.q) btn.setAttribute('aria-current', 'page');
          else btn.removeAttribute('aria-current');
        }
        if (document.activeElement !== input && input.value !== S.q) input.value = S.q;
      },
    };
  }

  function buildMobileShell() {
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
            h('span', { class: 'm-head-actions' }, sync.badge(), ib('search', 'Search', () => go({ sec: 'home', search: true })), ib('lock', 'Lock', lockNow)));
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

  function page() {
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

  function mobileHome() {
    const row = (n) => h('li', { 'data-key': n.sec }, h('button', { class: 'm-nav', type: 'button', onclick: () => section(n.sec) },
      tile(n.icon), h('span', { class: 'm-label' }, n.label), icon('right', 'chev')));
    const list = h('ul', { class: 'm-list' }, navList().map(row));
    sortable(list, setNavOrder, 'li');
    return h('div', { class: 'm-home' },
      list,
      h('div', { class: 'm-foot' }, h('button', { class: 'm-nav plain', type: 'button', onclick: () => section('settings') },
        icon('gear'), h('span', { class: 'm-label' }, 'Settings')),
        devTag()));
  }

  function pageHead(title, crumb, extra) {
    return h('div', { class: 'page-head' },
      crumb && !MOBILE.matches ? h('button', { class: 'crumb', type: 'button', onclick: back }, icon('back'), crumb) : null,
      h('div', { class: 'page-head-row' },
        h('h1', { class: 'page-title', tabindex: '-1' }, title),
        extra || null));
  }

  function sortBy(list, nameOf, sort) {
    const { key, dir } = sort || S.sort;
    if (key === 'order') return list.slice();
    return list.slice().sort((a, b) => {
      if (key === 'name') return dir * nameOf(a).localeCompare(nameOf(b), undefined, { sensitivity: 'base', numeric: true });
      return dir * ((b.updated || 0) - (a.updated || 0));
    });
  }

  const cycle = (s, key) => (s.key !== key ? { key, dir: 1 } : s.dir > 0 ? { key, dir: -1 } : { key: 'order', dir: 1 });
  const sortItems = (key) => { S.sort = cycle(S.sort, key); };
  const sortFolders = (key) => { S.fsort = cycle(S.fsort, key); };

  function byRank(list, rankOf) {
    return list.slice().sort((a, b) => {
      const x = rankOf(a), y = rankOf(b);
      return x === y ? 0 : x < y ? -1 : 1;
    });
  }

  function orderItems(list, view) {
    if (view !== 'fav' && view !== 'cat') return list.slice();
    return byRank(list, (i) => (i.order && typeof i.order[view] === 'number' ? i.order[view] : Infinity));
  }

  function ranked(order, ids) {
    const known = (order || []).filter((id) => ids.includes(id));
    return known.concat(ids.filter((id) => !known.includes(id)));
  }

  const navList = () => {
    const ids = ranked(S.settings.navOrder, NAV.map((n) => n.sec));
    return ids.map((id) => NAV.find((n) => n.sec === id));
  };

  function setNavOrder(keys) {
    const order = ranked(keys, NAV.map((n) => n.sec));
    S.settings = Object.assign({}, S.settings, { navOrder: order });
    render();
    api('settings', { navOrder: order }, false);
  }

  function setCatOrder(keys) {
    const current = ranked(S.settings.catOrder, CATS.map((c) => c.id));
    const order = keys.concat(current.filter((id) => !keys.includes(id)));
    S.settings = Object.assign({}, S.settings, { catOrder: order });
    S.sort = { key: 'order', dir: 1 };
    render();
    api('settings', { catOrder: order }, false);
  }

  function tableHead(sort, set) {
    const btn = (key, label) => h('button', {
      class: 'th' + (sort.key === key ? ' active' : ''), type: 'button',
      onclick: () => { set(key); render(); },
    }, label, icon('down', (sort.key === key && sort.dir < 0 ? 'flip' : '') + (sort.key === key ? '' : ' faint')));
    return h('div', { class: 'thead' }, btn('name', 'Name'), btn('updated', 'Last updated'), h('span'));
  }

  function row({ icon: ic, name, sub, updated, onopen, actions, dim, star, key }) {
    const acts = actions ? actions() : [];
    return h('li', { class: 'tr' + (dim ? ' dim' : ''), 'data-key': key || null },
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

  const table = (rows) => h('div', { class: 'table' }, tableHead(S.sort, sortItems), h('ul', { class: 'rows' }, rows));
  const empty = (text, ic) => h('div', { class: 'empty' }, ic ? h('span', { class: 'empty-icon' }, icon(ic)) : null, h('p', null, text));

  function sortedTable(rows, sort, set, commit) {
    const ul = h('ul', { class: 'rows sortable' }, rows);
    sortable(ul, commit, '.tr');
    return h('div', { class: 'table' }, tableHead(sort, set), ul);
  }

  function folderActions(f) {
    const acts = [];
    if (f.state === 'other') acts.push({ icon: 'unlock', label: 'Unlock with its password', run: () => convertModal(f) });
    acts.push({ icon: 'edit', label: 'Rename', run: () => renameFolder(f) });
    acts.push({ icon: 'trash', label: 'Move to trash', run: () => trashFolder(f), danger: true });
    return acts;
  }

  function reorderFolders(files) {
    const rank = new Map(files.map((f, i) => [f, i]));
    optimistic('folder/order', { files }, () => {
      S.folders = byRank(S.folders, (f) => (rank.has(f.file) ? rank.get(f.file) : files.length));
      S.fsort = { key: 'order', dir: 1 };
    });
  }

  function reorderItems(view, keys) {
    const entries = keys.map((k) => { const [file, id] = JSON.parse(k); return { file, id }; });
    optimistic('item/order', { view, entries }, () => {
      if (view === 'folder') {
        const file = entries[0].file;
        const rank = new Map(entries.map((e, n) => [e.id, n]));
        const mine = byRank(S.items.filter((i) => i.file === file), (i) => (rank.has(i.id) ? rank.get(i.id) : entries.length));
        let k = 0;
        S.items = S.items.map((i) => (i.file === file ? mine[k++] : i));
      } else {
        entries.forEach((e, n) => {
          const it = findItem(e.file, e.id);
          if (it) it.order = Object.assign({}, it.order, { [view]: n });
        });
      }
      S.sort = { key: 'order', dir: 1 };
    });
  }

  function sortable(box, commit, sel) {
    box.addEventListener('pointerdown', (e) => pressRow(e, box, commit, sel));
    box.addEventListener('touchmove', (e) => { if (drag) e.preventDefault(); }, { passive: false });
    box.addEventListener('contextmenu', (e) => { if (drag || box.classList.contains('pressing')) e.preventDefault(); });
    box.addEventListener('keydown', (e) => {
      if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      const el = e.target.closest(sel);
      if (!el || el.parentNode !== box) return;
      e.preventDefault();
      const keys = [...box.children].map((r) => r.dataset.key);
      const from = keys.indexOf(el.dataset.key);
      const to = from + (e.key === 'ArrowUp' ? -1 : 1);
      if (to < 0 || to >= keys.length) return;
      keys.splice(to, 0, keys.splice(from, 1)[0]);
      commit(keys);
    });
  }

  function pressRow(e, box, commit, sel) {
    if (drag || e.button !== 0 || e.target.closest('.tr-actions')) return;
    const el = e.target.closest(sel);
    if (!el || el.parentNode !== box || box.children.length < 2) return;
    const longPress = e.pointerType !== 'mouse' && !e.target.closest('.grip');
    const start = { x: e.clientX, y: e.clientY, id: e.pointerId };
    let timer = 0;
    const stop = () => {
      clearTimeout(timer);
      box.classList.remove('pressing');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };
    const begin = (ev) => {
      stop();
      startDrag(box, el, start, commit);
      if (ev) moveDrag(ev);
    };
    const move = (ev) => {
      if (ev.pointerId !== start.id) return;
      const dist = Math.hypot(ev.clientX - start.x, ev.clientY - start.y);
      if (longPress) { if (dist > 8) stop(); return; }
      if (dist > 5) begin(ev);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
    if (longPress) {
      box.classList.add('pressing');
      timer = setTimeout(() => begin(null), 380);
    }
    if (e.target.closest('.grip')) e.preventDefault();
  }

  function startDrag(box, el, start, commit) {
    const rows = [...box.children];
    const from = rows.indexOf(el);
    const sy = window.scrollY;
    const boxes = rows.map((r) => {
      const b = r.getBoundingClientRect();
      return { top: b.top + sy, bottom: b.bottom + sy, mid: (b.top + b.bottom) / 2 + sy };
    });
    const pitch = from < rows.length - 1 ? boxes[from + 1].top - boxes[from].top : boxes[from].top - boxes[from - 1].top;
    const bar = box.closest('.side') ? null : root.querySelector('.topbar, .m-head');
    drag = {
      box, el, rows, from, to: from, boxes, commit, id: start.id, size: pitch,
      startY: start.y + sy, y: start.y,
      edge: (bar ? bar.getBoundingClientRect().bottom : 0) + 36,
      scroll: !box.closest('.side'),
      raf: 0,
    };
    box.classList.add('sorting');
    el.classList.add('lifted');
    document.body.classList.add('dragging');
    window.addEventListener('pointermove', moveDrag);
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
    window.addEventListener('keydown', escapeDrag, true);
    drag.raf = requestAnimationFrame(autoScroll);
  }

  function moveDrag(ev) {
    const d = drag;
    if (!d) return;
    if (ev) {
      if (ev.pointerId !== d.id) return;
      d.y = ev.clientY;
    }
    const me = d.boxes[d.from];
    const first = d.boxes[0];
    const last = d.boxes[d.boxes.length - 1];
    const dy = Math.max(first.top - me.top - 10, Math.min(last.bottom - me.bottom + 10, d.y + window.scrollY - d.startY));
    d.el.style.transform = 'translateY(' + dy + 'px)';
    const mid = me.mid + dy;
    let to = d.from;
    for (let i = d.from + 1; i < d.boxes.length; i++) if (mid > d.boxes[i].mid) to = i;
    for (let i = d.from - 1; i >= 0; i--) if (mid < d.boxes[i].mid) to = i;
    if (to === d.to) return;
    d.to = to;
    d.rows.forEach((r, i) => {
      if (i === d.from) return;
      let shift = 0;
      if (i > d.from && i <= to) shift = -d.size;
      if (i < d.from && i >= to) shift = d.size;
      r.style.transform = shift ? 'translateY(' + shift + 'px)' : '';
    });
  }

  function autoScroll() {
    const d = drag;
    if (!d) return;
    const bottom = window.innerHeight - 48;
    let v = 0;
    if (d.scroll && d.y < d.edge) v = -Math.min(16, (d.edge - d.y) / 3);
    else if (d.scroll && d.y > bottom) v = Math.min(16, (d.y - bottom) / 3);
    if (v) {
      const before = window.scrollY;
      window.scrollBy(0, v);
      if (window.scrollY !== before) moveDrag();
    }
    d.raf = requestAnimationFrame(autoScroll);
  }

  function escapeDrag(e) {
    if (e.key !== 'Escape' || !drag) return;
    e.preventDefault();
    e.stopPropagation();
    endDrag(null, true);
  }

  function endDrag(ev, cancel) {
    const d = drag;
    if (!d || (ev && ev.pointerId !== d.id)) return;
    window.removeEventListener('pointermove', moveDrag);
    window.removeEventListener('pointerup', endDrag);
    window.removeEventListener('pointercancel', endDrag);
    window.removeEventListener('keydown', escapeDrag, true);
    cancelAnimationFrame(d.raf);
    const to = cancel || (ev && ev.type === 'pointercancel') ? d.from : d.to;
    if (to === d.from) d.rows.forEach((r) => { if (r !== d.el) r.style.transform = ''; });
    const target = d.boxes[to].top - d.boxes[d.from].top;
    d.el.classList.remove('lifted');
    d.el.style.transform = target ? 'translateY(' + target + 'px)' : '';
    const swallow = (e) => { e.stopPropagation(); e.preventDefault(); };
    window.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', swallow, true), 60);
    setTimeout(() => {
      drag = null;
      d.box.classList.remove('sorting');
      document.body.classList.remove('dragging');
      d.rows.forEach((r) => { r.style.transform = ''; });
      if (to !== d.from) {
        const keys = d.rows.map((r) => r.dataset.key);
        keys.splice(to, 0, keys.splice(d.from, 1)[0]);
        d.commit(keys);
      } else if (renderWaiting) {
        render();
      }
    }, 210);
  }

  function foldersPage() {
    const list = sortBy(S.folders, (f) => f.name, S.fsort);
    const rows = list.map((f) => row({
      key: f.file,
      icon: f.state === 'open' ? 'folder' : 'lock',
      name: f.name,
      sub: f.state === 'open' ? plural(f.count, 'item') : 'Has its own password',
      updated: when(f.updated),
      dim: f.state !== 'open',
      onopen: () => (f.state === 'open' ? go({ sec: 'vault', folder: f.file }) : convertModal(f)),
      actions: () => folderActions(f),
    }));
    if (!rows.length) return h('div', null, pageHead('Vault'), empty('No folders yet. Add one with the + button.', 'folder'));
    return h('div', null, pageHead('Vault'), sortedTable(rows, S.fsort, sortFolders, reorderFolders));
  }

  function itemActions(i) {
    const acts = [];
    if (i.username) acts.push({ icon: 'user', label: 'Copy username', run: () => copy(i.username, 'username'), mobileOnly: true });
    if (i.password) acts.push({ icon: 'key', label: 'Copy password', run: () => copy(i.password, 'password') });
    acts.push({ icon: 'star', label: i.favorite ? 'Remove from favorites' : 'Add to favorites', run: () => setFavorite(i), on: i.favorite, pop: S.pop === i.id });
    acts.push({ icon: 'edit', label: 'Edit', run: () => go(Object.assign({}, S.route, { item: null, edit: { file: i.file, id: i.id } })) });
    acts.push({ icon: 'trash', label: 'Move to trash', run: () => trashItem(i), danger: true });
    return acts;
  }

  function itemRow(i, showFolder, key) {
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

  function listPage(title, items, opts) {
    const list = S.sort.key === 'order' ? orderItems(items, opts.view) : sortBy(items, (i) => i.title);
    const rows = list.map((i) => itemRow(i, !opts.folder, JSON.stringify([i.file, i.id])));
    const count = items.length ? h('span', { class: 'count' }, plural(items.length, 'item')) : null;
    return h('div', null, pageHead(title, opts.crumb, count), rows.length
      ? sortedTable(rows, S.sort, sortItems, (keys) => reorderItems(opts.view, keys))
      : empty(opts.empty, opts.emptyIcon));
  }

  function categoriesPage() {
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

  function trashPage() {
    const entries = [
      ...S.deletedFolders.map((f) => ({ kind: 'folder', file: f.file, name: f.name, updated: f.deleted })),
      ...S.items.filter((i) => i.deleted).map((i) => Object.assign({ kind: 'item', name: i.title }, i, { updated: i.deleted })),
    ];
    const extra = entries.length ? h('button', { class: 'btn small', type: 'button', onclick: () => confirmModal({
      title: 'Empty the trash?', text: 'Everything in the trash is deleted for good. This can’t be undone.',
      confirm: 'Empty trash', run: () => { emptyTrash(); return null; },
    }) }, icon('trash'), 'Empty trash') : null;
    const actions = (x) => [
      { icon: 'restore', label: 'Restore', run: () => (x.kind === 'folder'
        ? act('folder/restore', { file: x.file }, 'Folder restored.') : restoreItem(x)) },
      { icon: 'x', label: 'Delete forever', danger: true, run: () => confirmModal({
        title: 'Delete “' + x.name + '” for good?',
        text: x.kind === 'folder' ? 'The folder and everything in it is deleted. This can’t be undone.' : 'This can’t be undone.',
        confirm: 'Delete forever', run: () => { if (x.kind === 'folder') purgeFolder(x); else purgeItem(x); return null; } }) },
    ];
    const rows = sortBy(entries, (x) => x.name).map((x) => row({
      icon: x.kind === 'folder' ? 'folder' : categoryOf(x).icon,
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

  function searchPage() {
    const q = S.q.trim().toLowerCase();
    const items = q ? live().filter((i) =>
      [i.title, i.username, i.website, folderName(i.file)].some((v) => (v || '').toLowerCase().includes(q))) : [];
    const rows = sortBy(items, (i) => i.title).map((i) => itemRow(i, true));
    return h('div', null, pageHead(q ? plural(items.length, 'result') : 'Search'),
      rows.length ? table(rows) : empty(q ? 'Nothing matches “' + S.q.trim() + '”.' : 'Type a name, username or website.', 'search'));
  }

  function field(label, value, actions, cls) {
    return h('div', { class: 'kv' + (cls === 'note' ? ' block' : '') },
      h('span', { class: 'kv-key' }, label),
      h('span', { class: 'kv-val' + (cls ? ' ' + cls : '') }, value),
      actions ? h('span', { class: 'kv-actions' }, actions) : null);
  }
  const copyBtn = (value, what) => ib('copy', 'Copy ' + what, () => copy(value, what), 'ghost');

  function crumbFor(r, file) {
    if (r.sec === 'vault' || r.sec === 'home') return folderName(file);
    if (r.sec === 'categories' && r.cat) return catById(r.cat).name;
    const n = NAV.find((x) => x.sec === r.sec);
    return n ? n.label : 'Back';
  }

  function itemPage(file, id) {
    const i = findItem(file, id);
    if (!i || i.deleted) { S.route = S.stack.pop() || homeRoute(); return page(); }
    const cat = categoryOf(i);
    const weak = weakness(i);
    const editRoute = (fresh) => Object.assign({}, S.route, { item: null, edit: { file, id, fresh } });
    const fields = [];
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

  function itemForm(edit) {
    const existing = edit.id ? findItem(edit.file, edit.id) : null;
    const folders = openFolders();
    if (!folders.length) return h('div', null, pageHead('New item', 'Back'), empty('Make a folder first, with the + button.', 'folderPlus'));
    const base = existing || { title: '', username: '', password: generate(20), website: '', note: '', category: '' };
    const startFile = existing ? edit.file : (folders.some((f) => f.file === edit.file) ? edit.file : folders[0].file);

    const input = (name, label, value, attrs) => h('label', { class: 'stack' },
      h('span', { class: 'label' }, label),
      h('input', Object.assign({ class: 'field', name, value, autocomplete: 'off', spellcheck: 'false' }, attrs || {})));

    const pw = h('input', { class: 'field mono', name: 'password', type: existing && !edit.fresh ? 'password' : 'text',
      value: edit.fresh ? generate(20) : base.password, autocomplete: 'new-password', spellcheck: 'false', 'aria-label': 'Password' });
    const eye = ib(pw.type === 'text' ? 'eyeOff' : 'eye', 'Show or hide', () => {
      const show = pw.type === 'password';
      pw.type = show ? 'text' : 'password';
      eye.replaceChildren(icon(show ? 'eyeOff' : 'eye'));
    }, 'ghost');
    const regen = ib('refresh', 'Make another', () => {
      pw.value = generate(20);
      pw.type = 'text';
      eye.replaceChildren(icon('eyeOff'));
      regen.classList.remove('spin'); void regen.offsetWidth; regen.classList.add('spin');
    }, 'ghost');
    const pwBox = h('div', { class: 'stack' }, h('span', { class: 'label' }, 'Password'), h('div', { class: 'pw-box' }, pw, eye, regen));

    const select = (name, label, options, value) => h('label', { class: 'stack' }, h('span', { class: 'label' }, label),
      h('span', { class: 'select' }, h('select', { class: 'field', name },
        options.map(([v, t]) => h('option', { value: v, selected: v === value ? true : null }, t))), icon('down')));

    const submit = h('button', { class: 'btn primary', type: 'submit' }, icon('check'), existing ? 'Save' : 'Add item');
    const form = h('form', {
      class: 'form',
      onsubmit: async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        const item = Object.assign({}, existing || {}, {
          title: fd.get('title'), username: fd.get('username'), password: fd.get('password'),
          website: fd.get('website'), note: fd.get('note'), category: fd.get('category'),
        });
        delete item.file;
        const data = await act('item/save', { file: fd.get('file'), item }, existing ? 'Saved.' : 'Added.', submit);
        if (data && data.ok) {
          S.route = Object.assign({}, S.route, { edit: null, item: { file: data.item.file, id: data.item.id } });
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
        select('file', 'Folder', folders.map((f) => [f.file, f.name]), startFile),
        select('category', 'Category', [['', 'Automatic']].concat(CATS.map((c) => [c.id, c.name])), base.category || '')),
      h('label', { class: 'stack' }, h('span', { class: 'label' }, 'Note'),
        h('textarea', { class: 'field', name: 'note', rows: '5', spellcheck: 'false' }, base.note)),
      h('div', { class: 'form-actions' }, submit, h('button', { class: 'btn quiet', type: 'button', onclick: back }, 'Cancel')));
    return h('div', { class: 'item-page' }, pageHead(existing ? 'Edit item' : 'New item', 'Back'), form);
  }

  function settingsPage() {
    const setTheme = async (id) => {
      if (id === S.settings.theme) return;
      themeWrites++;
      switchTheme(() => {
        S.settings = Object.assign({}, S.settings, { theme: id });
        document.documentElement.dataset.theme = id;
        render();
      });
      await api('settings', { theme: id }, false);
      themeWrites--;
    };
    const setLock = (m) => {
      applySettings(Object.assign({}, S.settings, { lockMinutes: m }));
      render();
      api('settings', { lockMinutes: m });
    };
    const swatch = (id, name) => h('button', {
      class: 'swatch', type: 'button', 'aria-pressed': S.settings.theme === id ? 'true' : 'false', onclick: () => setTheme(id),
    }, h('span', { class: 'swatch-preview ' + id }, h('i'), h('i')), name);

    const submit = h('button', { class: 'btn', type: 'submit' }, icon('key'), 'Change master password');
    const masterForm = h('form', {
      class: 'form tight',
      onsubmit: async (e) => {
        e.preventDefault();
        const formEl = e.currentTarget;
        const cur = $('#m-cur').value, n1 = $('#m-new').value, n2 = $('#m-new2').value;
        if (n1 !== n2) { toast("The two new passwords don't match."); return; }
        const data = await act('master', { current: cur, new: n1, phrase: S.sync.on ? $('#m-sync-phrase').value : '' }, 'Master password changed.', submit);
        if (!data || !data.ok) return;
        if (data.note) toast(data.note);
        formEl.reset();
      },
    }, pwField('m-cur', 'Current master password', 'current-password'),
      pwField('m-new', 'New master password', 'new-password'),
      pwField('m-new2', 'New master password again', 'new-password'),
      S.sync.on && h('input', { class: 'field', id: 'm-sync-phrase', type: 'text', 'aria-label': 'Sync phrase for cloud update', placeholder: 'Sync phrase, to update the cloud', autocomplete: 'off', spellcheck: 'false' }),
      h('div', { class: 'form-actions' }, submit));

    const group = (title, text, ...body) => h('section', { class: 'set' },
      h('div', { class: 'set-text' }, h('h2', { class: 'h2' }, title), text ? h('p', { class: 'muted' }, text) : null),
      h('div', { class: 'set-body' }, body));

    return h('div', null, pageHead('Settings'),
      group('Cloud sync', 'An encrypted copy for all your devices.', sync.panel()),
      group('Look', null, h('div', { class: 'swatches' }, swatch('ink', 'Ink'), swatch('fog', 'Fog'))),
      group('Lock after', 'kevu locks itself when you leave it alone this long.',
        h('div', { class: 'seg', role: 'group', 'aria-label': 'Lock after' }, [1, 5, 15].map((m) => h('button', {
          type: 'button', 'aria-pressed': S.settings.lockMinutes === m ? 'true' : 'false', onclick: () => setLock(m),
        }, plural(m, 'minute'))))),
      group('Master password', 'Opens every folder in your vault.', masterForm),
      group('Where your vault lives', 'Each folder is one file in here. Files you add to it show up on their own.',
        h('div', { class: 'path' }, icon('folder'), h('span', null, S.settings.folder)),
        h('div', { class: 'form-actions' },
          h('button', { class: 'btn small', type: 'button', onclick: (e) => act('location', {}, null, e.currentTarget) }, icon('folder'), 'Choose another place'),
          h('button', { class: 'btn small', type: 'button', onclick: (e) => act('import', {}, null, e.currentTarget) }, icon('filePlus'), 'Add a kevu file'))),
      group('Copied passwords', 'Cleared from your clipboard ' + CLIPBOARD_SECONDS + ' seconds after you copy them.'));
  }

  function addMenu(anchor) {
    openMenu(anchor, [
      { icon: 'key', label: 'New item', run: newItem },
      { icon: 'folderPlus', label: 'New folder', run: newFolder },
    ]);
  }

  let menuAnchor = null;
  function openMenu(anchor, items) {
    menuAnchor = anchor;
    S.menu = { items, rect: anchor.getBoundingClientRect() };
    render();
    const first = overlay.querySelector('.menu button');
    if (first) first.focus();
  }
  function closeMenu(refocus) {
    if (!S.menu) return;
    S.menu = null;
    render();
    if (refocus && menuAnchor && document.body.contains(menuAnchor)) menuAnchor.focus();
  }

  function menuEl() {
    const { items, rect } = S.menu;
    const sheet = MOBILE.matches;
    const el = h('div', { class: 'menu' + (sheet ? ' sheet' : ''), role: 'menu' }, items.map((m) => h('button', {
      class: 'menu-item' + (m.danger ? ' danger' : ''), type: 'button', role: 'menuitem',
      onclick: () => { S.menu = null; render(); m.run(); },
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
      const at = btns.indexOf(document.activeElement);
      btns[(at + (e.key === 'ArrowDown' ? 1 : -1) + btns.length) % btns.length].focus();
    });
    return h('div', null, h('div', { class: 'menu-scrim' + (sheet ? ' dark' : ''), onpointerdown: () => closeMenu(false) }), el);
  }

  function modalEl() {
    const m = S.modal;
    const close = () => { S.modal = null; render(true); };
    const body = [];
    if (m.text) body.push(h('p', { class: 'muted' }, m.text));
    if (m.input === 'text') {
      body.push(h('input', { class: 'field', id: 'modal-input', value: m.value || '', 'data-autofocus': '',
        autocomplete: 'off', spellcheck: 'false', 'aria-label': m.label, placeholder: m.label }));
    }
    if (m.input === 'password') {
      const box = pwField('modal-input', m.label, 'current-password');
      box.querySelector('input').setAttribute('data-autofocus', '');
      body.push(box);
    }
    if (m.error) body.push(h('p', { class: 'error', role: 'alert' }, m.error));
    const submit = h('button', { class: 'btn primary', type: 'submit', 'data-autofocus': m.input ? null : '' }, m.confirm);
    const form = h('form', {
      class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'modal-title',
      onsubmit: async (e) => {
        e.preventDefault();
        const value = m.input ? $('#modal-input').value : null;
        const data = await m.run(value, submit);
        if (data && data.ok === false) {
          S.modal = Object.assign({}, m, { error: data.error, value: m.input === 'text' ? value : '' });
          hideToast();
          render(true);
        } else if (S.modal === m) {
          close();
        }
      },
    },
      h('h2', { class: 'h2', id: 'modal-title' }, m.title), body,
      h('div', { class: 'form-actions' }, submit, h('button', { class: 'btn quiet', type: 'button', onclick: close }, 'Cancel')));
    return h('div', { class: 'scrim', onpointerdown: (e) => { if (e.target === e.currentTarget) close(); } }, form);
  }

  function openModal(m) { S.modal = m; S.menu = null; render(true); }
  const promptModal = (o) => openModal({ title: o.title, input: 'text', label: o.label, value: o.value, confirm: o.confirm, run: o.run });
  const confirmModal = (o) => openModal({ title: o.title, text: o.text, confirm: o.confirm, run: o.run });
  const convertModal = (f) => openModal({
    title: 'Unlock “' + f.name + '”', input: 'password', label: 'This folder’s password', confirm: 'Unlock',
    text: 'This folder has its own password. Once it opens, kevu switches it to your master password.',
    run: (password, btn) => act('folder/convert', { file: f.file, password }, 'Unlocked. It now opens with your master password.', btn),
  });

  /** Sync changed the vault. Lists update in place; settings, menus and dialogs are left alone. */
  function showSynced(data) {
    if (pending || S.busy) return; // the change in progress brings the new state with it
    const seen = () => JSON.stringify([S.status, S.folders, S.deletedFolders, S.items]);
    const before = seen();
    applyState(data);
    if (seen() === before) return;
    if (S.status === 'open' && (S.route.edit || S.route.sec === 'settings' || S.modal || S.menu)) return;
    render(S.status !== 'open');
  }

  /** The form was opened while a sync was writing: show the newer item before anything is typed. */
  function held(data) {
    const edit = S.route.edit;
    if (!edit || !edit.id || !data.ok) return;
    const before = JSON.stringify(findItem(edit.file, edit.id));
    applyState(data);
    if (S.route.edit === edit && JSON.stringify(findItem(edit.file, edit.id)) !== before) render(true);
  }

  let lastActive = Date.now();
  let lastPing = Date.now();
  ['pointerdown', 'keydown', 'wheel', 'pointermove'].forEach((ev) =>
    window.addEventListener(ev, () => { lastActive = Date.now(); }, { passive: true }));

  const vaultKey = () => JSON.stringify([S.folders, S.deletedFolders.map((f) => f.file)]);
  let refreshing = false;
  async function refresh() {
    if (refreshing || pending || S.busy || drag || S.status !== 'open') return;
    refreshing = true;
    lastPing = Date.now();
    const before = vaultKey();
    await api('state');
    refreshing = false;
    if (S.status !== 'open') render(true);
    else if (vaultKey() !== before && !S.route.edit && !S.modal && !S.menu) render();
  }

  setInterval(async () => {
    if (S.status !== 'open') return;
    const idleMs = Date.now() - lastActive;
    if (idleMs > S.settings.lockMinutes * 60000) {
      await lockNow();
      toast(lockedAfterText());
    } else if (Date.now() - lastPing > 20000 && idleMs < 60000) {
      refresh();
    }
  }, 10000);

  window.addEventListener('focus', refresh);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });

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
    if (k === 'l') { e.preventDefault(); lockNow(); }
    if (k === 'f') {
      e.preventDefault();
      const s = $('#search');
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

  const sync = window.kevuSync({
    h, ib, icon, pwField, toast, api, S,
    showSynced, held,
    ready: () => !S.route.edit && !S.modal && !S.busy && !pending && !drag,
    settings: () => section('settings'),
    openVault: () => { resetNav(); render(true); },
    chooseFolder: () => act('location', {}),
  });

  (async () => {
    await api('state');
    S.loaded = true;
    resetNav();
    render(true);
  })();
})();
