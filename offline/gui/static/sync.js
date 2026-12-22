/* Cloud sync screens: first run, the settings panel and the badge. The python side makes every
   request; with sync off this file never asks it to. Same behaviour as online/src/ui/{welcome,phrase,sync}.ts. */
window.kevuSync = function kevuSync(app) {
  'use strict';
  const { h, ib, icon, pwField, toast, api, S } = app;
  const LOCAL_MIN = 8;
  const MASTER_MIN = 12;
  const GROUPS = 8;
  const GROUP = 4;
  const LENGTH = GROUPS * GROUP;
  const HEX = '0123456789ABCDEF';

  const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const hexOnly = (text) => text.toUpperCase().replace(/[^0-9A-F]/g, '').slice(0, LENGTH);
  const groups = (compact) => Array.from({ length: GROUPS }, (_, i) => compact.slice(i * GROUP, (i + 1) * GROUP));
  const letters = (text) => Array.from(text).length;
  function replay(el, cls) {
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
  }

  // ---- the phrase as eight tiles -------------------------------------------

  function newPhrase() {
    const bytes = crypto.getRandomValues(new Uint8Array(LENGTH / 2));
    return groups(Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase()).join('-');
  }

  /** Finds a whole phrase inside pasted text or a saved file; otherwise keeps the hex characters. */
  function readPhrase(text) {
    const whole = /(?<![0-9a-f])[0-9a-f]{4}(?:[\s-]*[0-9a-f]{4}){7}(?![0-9a-f])/i.exec(text);
    return hexOnly(whole ? whole[0] : text);
  }

  /** Decorative shuffle before the real characters settle, tile by tile. */
  function settle(tiles, phrase) {
    const real = groups(hexOnly(phrase));
    tiles.forEach((tile, i) => {
      const land = () => { tile.textContent = real[i]; tile.classList.remove('rolling'); };
      if (calm()) { land(); return; }
      tile.classList.add('rolling');
      const roll = setInterval(() => {
        tile.textContent = Array.from({ length: GROUP }, () => HEX[Math.floor(Math.random() * HEX.length)]).join('');
      }, 45);
      setTimeout(() => { clearInterval(roll); land(); }, 260 + i * 80);
    });
  }

  /** A new phrase with copy, save and the "I saved it" confirmation. */
  function phraseCard({ phrase, again, onsaved }) {
    const tiles = groups('').map(() => h('span', { class: 'key' }));
    const grid = h('div', { class: 'keys', role: 'img', 'aria-label': 'Sync phrase: ' + phrase }, tiles);
    settle(tiles, phrase);
    const check = h('input', { type: 'checkbox', id: 'sync-saved', onchange: () => onsaved(check.checked) });
    const tool = (name, label, done, run) => {
      const button = h('button', { class: 'btn small', type: 'button', onclick: async () => {
        if (!(await run())) return;
        button.replaceChildren(icon('check', 'draw'), done);
        setTimeout(() => button.replaceChildren(icon(name), label), 1600);
      } }, icon(name), label);
      return button;
    };
    const copy = tool('copy', 'Copy', 'Copied', () => navigator.clipboard.writeText(phrase).then(() => true, () => {
      toast('Couldn’t copy. Save it as a file instead.');
      return false;
    }));
    const save = tool('download', 'Save file', 'Saved', async () => {
      const data = await api('sync/save-phrase', { phrase }, false);
      if (!data.ok) toast(data.error);
      return data.ok && !data.cancelled;
    });
    const refresh = again && ib('refresh', 'New phrase', (e) => {
      phrase = again();
      grid.setAttribute('aria-label', 'Sync phrase: ' + phrase);
      replay(e.currentTarget, 'spin');
      settle(tiles, phrase);
      check.checked = false;
      onsaved(false);
    }, 'square');
    return h('div', { class: 'phrase-card' }, grid,
      h('div', { class: 'phrase-tools' }, copy, save, refresh),
      h('label', { class: 'saved', for: 'sync-saved' }, check, h('span', { class: 'saved-box' }, icon('check')), 'I saved it'),
      h('p', { class: 'hint' }, icon('alert'), 'It opens your vault on any device. It can’t reset a forgotten master password.'));
  }

  /** Eight tiles over one real text field, so typing, pasting and screen readers all work normally. */
  function phraseField({ label, onfull, autofocus }) {
    const tiles = groups('').map(() => h('span', { class: 'key' }));
    const input = h('input', {
      class: 'keys-input', type: 'text', 'aria-label': label, autocomplete: 'off', spellcheck: 'false', 'data-autofocus': autofocus ? '' : null,
    });
    const box = h('div', { class: 'keys typing' }, tiles, input);
    let last = '';

    const draw = () => {
      const at = Math.min(GROUPS - 1, Math.floor((input.selectionStart || 0) / GROUP));
      groups(input.value).forEach((text, i) => {
        tiles[i].replaceChildren(text, h('i', null, '•'.repeat(GROUP - text.length)));
        tiles[i].classList.toggle('full', text.length === GROUP);
        tiles[i].classList.toggle('at', i === at);
      });
    };
    const mark = (state) => {
      for (const s of ['busy', 'ok', 'bad']) box.classList.toggle(s, s === state);
      input.setAttribute('aria-invalid', state === 'bad' ? 'true' : 'false');
    };
    const set = (text, caret) => {
      input.value = text.slice(0, LENGTH);
      input.setSelectionRange(caret, caret);
      draw();
      if (input.value === last) return;
      last = input.value;
      mark('');
      if (last.length === LENGTH && onfull) onfull();
    };
    const insert = (text) => {
      const add = readPhrase(text || '');
      if (!add) return;
      const whole = add.length === LENGTH;
      const from = whole ? 0 : input.selectionStart;
      const to = whole ? input.value.length : input.selectionEnd;
      replay(box, 'poured');
      set(input.value.slice(0, from) + add + input.value.slice(to), Math.min(LENGTH, from + add.length));
    };

    input.addEventListener('input', () => {
      const caret = hexOnly(input.value.slice(0, input.selectionStart)).length;
      set(hexOnly(input.value), caret);
    });
    input.addEventListener('paste', (e) => { e.preventDefault(); insert(e.clipboardData.getData('text')); });
    for (const ev of ['keyup', 'focus', 'select']) input.addEventListener(ev, draw);
    box.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      input.focus();
      const i = tiles.findIndex((t) => t.contains(e.target));
      const caret = i < 0 ? input.value.length : Math.min(input.value.length, (i + 1) * GROUP);
      input.setSelectionRange(caret, caret);
      draw();
    });

    const paste = h('button', { class: 'btn small', type: 'button', onclick: () => {
      navigator.clipboard.readText().then(insert, () => {}).finally(() => input.focus());
    } }, icon('paste'), 'Paste');
    const open = h('button', { class: 'btn small', type: 'button', onclick: async () => {
      const data = await api('sync/open-phrase', {}, false);
      if (!data.ok) toast(data.error);
      else insert(data.text);
    } }, icon('file'), 'Open file');
    draw();
    return {
      el: h('div', { class: 'phrase-card' }, box, h('div', { class: 'phrase-tools' }, paste, open)),
      value: () => input.value, full: () => input.value.length === LENGTH, mark,
    };
  }

  /** Where the sync api lives. Remembered after the first connection. */
  function urlField(autofocus) {
    const input = h('input', {
      class: 'field', id: 'sync-url', type: 'url', value: S.sync.url, 'aria-label': 'Sync address', placeholder: 'https:// sync address',
      autocomplete: 'off', spellcheck: 'false', 'data-autofocus': autofocus ? '' : null,
    });
    return input;
  }

  // ---- first run: one decision per step -------------------------------------

  const NEW_STEPS = ['lock', 'cloudUp', 'key'];
  const RESTORE_STEPS = ['key', 'lock'];
  let screen = null;
  let stage = null;
  let active = false;
  let draft = { url: '', phrase: '' };

  function welcome() {
    if (!screen) {
      stage = h('div', { class: 'stage' });
      screen = h('main', { class: 'gate' }, stage);
      show(choose(), 'next');
    }
    return screen;
  }
  function leave() {
    active = false;
    screen = null;
    draft = { url: '', phrase: '' };
  }
  function finish() { leave(); app.openVault(); }

  function show(view, dir) {
    view.classList.add('step', dir);
    stage.replaceChildren(view);
    // After the caller's own redraw, so focus is not taken back.
    setTimeout(() => {
      const target = view.querySelector('[data-autofocus]') || view.querySelector('.step-title');
      if (target) target.focus({ preventScroll: true });
    });
  }

  function step({ icons, at = 0, back, mark, title, text }, ...body) {
    return h('section', null,
      h('div', { class: 'step-top' },
        back ? ib('back', 'Back', back, 'ghost') : h('span', { class: 'step-gap' }),
        icons && h('div', { class: 'steps', role: 'img', 'aria-label': 'Step ' + (at + 1) + ' of ' + icons.length },
          icons.map((name, i) => h('span', { class: i < at ? 'past' : i === at ? 'now' : '' }, icon(i < at ? 'check' : name)))),
        h('span', { class: 'step-gap' })),
      mark,
      h('h1', { class: 'step-title', tabindex: '-1' }, title),
      text && h('p', { class: 'step-text' }, text),
      body);
  }

  const alertLine = () => h('p', { class: 'step-error', role: 'alert' });
  function fail(line, text, shake) {
    line.replaceChildren(icon('alert'), text);
    if (shake) replay(shake, 'shake');
  }
  function working(button, on) {
    button.classList.toggle('loading', on);
    button.disabled = on;
  }

  function choose() {
    const tile = (name, title, sub, run, first) => h('button', {
      class: 'pick', type: 'button', 'data-autofocus': first ? '' : null, onclick: () => { active = true; run(); },
    }, h('span', { class: 'pick-icon' }, icon(name)), h('b', null, title), h('span', null, sub));
    return h('section', { class: 'choose' },
      h('div', { class: 'gate-mark' }, icon('logo')),
      h('h1', { class: 'offscreen' }, 'Welcome to kevu'),
      h('div', { class: 'picks' },
        tile('vault', 'New vault', 'Start fresh', () => show(passwordStep(), 'next'), true),
        tile('cloudDown', 'Restore', 'Use a sync phrase', () => show(restoreStep(), 'next'))),
      h('button', { class: 'btn quiet small', type: 'button', onclick: () => app.chooseFolder() }, icon('folder'), 'Open a vault folder'));
  }
  const toStart = () => { active = false; show(choose(), 'back'); };

  /** Two matching passwords with a length meter. */
  function newPasswordForm(min, label, submit) {
    const one = pwField('new-master', 'Master password', 'new-password');
    const two = pwField('new-master-2', 'Type it again', 'new-password');
    const a = one.querySelector('input');
    const b = two.querySelector('input');
    a.setAttribute('data-autofocus', '');
    const bars = Array.from({ length: MASTER_MIN }, () => h('i'));
    const note = h('span', { 'aria-live': 'polite' });
    const meter = h('div', { class: 'meter' }, h('div', { class: 'meter-bars', 'aria-hidden': 'true' }, bars), note);
    const error = alertLine();
    const button = h('button', { class: 'btn primary wide', type: 'submit' }, label);
    const draw = () => {
      const n = letters(a.value);
      bars.forEach((bar, i) => bar.classList.toggle('on', i < n));
      const text = n < min ? min + ' characters or more' : n < MASTER_MIN ? MASTER_MIN + ' or more to use sync' : 'Long enough for sync';
      if (note.textContent !== text) note.textContent = text;
      meter.classList.toggle('good', n >= MASTER_MIN);
    };
    a.addEventListener('input', draw);
    draw();
    return h('form', { class: 'step-form', onsubmit: async (e) => {
      e.preventDefault();
      error.replaceChildren();
      if (letters(a.value) < min) { fail(error, 'Use ' + min + ' characters or more.', one); return; }
      if (a.value !== b.value) { fail(error, 'The passwords don’t match.', two); return; }
      working(button, true);
      const problem = await submit(a.value);
      working(button, false);
      if (problem) fail(error, problem, one);
    } }, one, meter, two, error, button);
  }

  function passwordStep() {
    return step({ icons: NEW_STEPS, at: 0, back: toStart, title: 'Master password', text: 'Opens your vault. It can’t be recovered.' },
      newPasswordForm(LOCAL_MIN, 'Create vault', async (password) => {
        const data = await api('setup', { password });
        if (!data.ok) return data.error;
        if (S.sync.masterOk) show(offerStep(), 'next');
        else finish();
        return null;
      }));
  }

  function offerStep() {
    const fact = (name, text) => h('li', null, icon(name), text);
    const url = urlField(true);
    if (draft.url) url.value = draft.url;
    return step({ icons: NEW_STEPS, at: 1, title: 'Back it up?', mark: h('div', { class: 'big-icon float' }, icon('cloudUp')) },
      h('ul', { class: 'facts' }, fact('lock', 'Encrypted here first'), fact('devices', 'On all your devices'), fact('restore', 'Restore any time')),
      h('form', { class: 'step-actions', onsubmit: (e) => {
        e.preventDefault();
        if (!url.value.trim()) { replay(url, 'shake'); url.focus(); return; }
        draft.url = url.value;
        show(phraseStep(), 'next');
      } }, url,
      h('button', { class: 'btn primary wide', type: 'submit' }, 'Turn on sync'),
      h('button', { class: 'btn quiet wide', type: 'button', onclick: finish }, 'Not now')));
  }

  function phraseStep() {
    const error = alertLine();
    // Kept when going back to fix the address: the user may have saved it already.
    draft.phrase = draft.phrase || newPhrase();
    const button = h('button', { class: 'btn primary wide', type: 'button', disabled: true, onclick: async () => {
      error.replaceChildren();
      working(button, true);
      const data = await api('sync/connect', { url: draft.url, phrase: draft.phrase, create: true });
      working(button, false);
      if (!data.ok) { fail(error, data.error); return; }
      begin();
      show(allSet('Sync is on'), 'next');
    } }, 'Finish');
    return step({ icons: NEW_STEPS, at: 2, back: () => show(offerStep(), 'back'), title: 'Your sync phrase', text: 'Shown once. Keep it safe.' },
      phraseCard({ phrase: draft.phrase, again: () => (draft.phrase = newPhrase()), onsaved: (saved) => { button.disabled = !saved; } }),
      error, button);
  }

  function restoreStep() {
    const url = urlField(!S.sync.url);
    const error = alertLine();
    const button = h('button', { class: 'btn primary wide', type: 'submit' }, 'Find vault');
    let busy = false;
    const field = phraseField({ label: 'Sync phrase', autofocus: !!S.sync.url, onfull: () => { if (url.value.trim()) look(); } });
    async function look() {
      if (busy) return;
      error.replaceChildren();
      if (!url.value.trim()) { replay(url, 'shake'); url.focus(); return; }
      if (!field.full()) { field.mark('bad'); replay(field.el, 'shake'); return; }
      busy = true;
      working(button, true);
      field.mark('busy');
      const data = await api('sync/find', { url: url.value, phrase: field.value() });
      busy = false;
      working(button, false);
      if (!field.el.isConnected) return;
      if (!data.ok) {
        field.mark('bad');
        fail(error, data.error, field.el);
        return;
      }
      field.mark('ok');
      setTimeout(() => { if (field.el.isConnected) show(data.count ? openStep(data.count) : emptyStep(), 'next'); }, 420);
    }
    return step({ icons: RESTORE_STEPS, at: 0, back: toStart, title: 'Sync phrase', text: 'Type or paste it. Dashes and spaces are fine.' },
      h('form', { class: 'step-form', onsubmit: (e) => { e.preventDefault(); look(); } }, url, field.el, error, button));
  }

  async function restoreWith(password) {
    const data = await api('sync/restore', { password });
    if (!data.ok) return data.error;
    begin();
    show(allSet('Restored'), 'next');
    return null;
  }

  function openStep(count) {
    const box = pwField('restore-master', 'Master password', 'current-password');
    const input = box.querySelector('input');
    input.setAttribute('data-autofocus', '');
    const error = alertLine();
    const button = h('button', { class: 'btn primary wide', type: 'submit' }, 'Open vault');
    return step({
      icons: RESTORE_STEPS, at: 1, back: () => show(restoreStep(), 'back'), mark: h('div', { class: 'big-icon' }, icon('cloudDown')),
      title: count + (count === 1 ? ' folder found' : ' folders found'), text: 'Enter this vault’s master password.',
    }, h('form', { class: 'step-form', onsubmit: async (e) => {
      e.preventDefault();
      error.replaceChildren();
      working(button, true);
      const problem = await restoreWith(input.value);
      working(button, false);
      if (problem) { fail(error, problem, box); input.select(); }
    } }, box, error, button));
  }

  /** The phrase is right, but nothing was ever stored under it. */
  function emptyStep() {
    return step({ icons: RESTORE_STEPS, at: 1, back: () => show(restoreStep(), 'back'), title: 'Empty vault', text: 'Nothing stored yet. Choose its master password.' },
      newPasswordForm(MASTER_MIN, 'Open vault', restoreWith));
  }

  function allSet(title) {
    setTimeout(() => { if (active) finish(); }, 1100);
    return h('section', { class: 'all-set', role: 'status' },
      h('div', { class: 'big-icon good' }, icon('check', 'draw')), h('h1', { class: 'step-title', tabindex: '-1' }, title));
  }

  // ---- syncing by itself ------------------------------------------------------

  const AFTER_CHANGE_MS = 3000;
  const WAIT_MS = 2000;
  const POLL_MS = 60000;
  const RETRY_MS = 15000;
  const MAX_RETRY_MS = 300000;

  const ui = {
    form: '', phrase: '', phraseInUse: false, message: '', error: '', busy: false, syncing: false,
    offline: false, needsPassword: false, needsPhrase: false, devices: [],
  };
  let timer;
  let unlocked = false;
  let running = false;
  let again = null;
  let failures = 0;
  let unsent = false;
  let lastHold = null;

  function schedule(ms) {
    if (!unlocked || !S.sync.on) return;
    if (running) { again = again === null ? ms : Math.min(again, ms); return; }
    clearTimeout(timer);
    timer = setTimeout(tick, ms);
  }
  async function tick() {
    running = true;
    const outcome = await autoRun().catch(() => 'retry');
    running = false;
    if (!unlocked) return;
    if (outcome !== 'retry') failures = 0;
    const next = again;
    again = null;
    if (next !== null) schedule(next);
    else if (outcome === 'ok') schedule(POLL_MS);
    else if (outcome === 'wait') schedule(WAIT_MS);
    else if (outcome === 'retry') schedule(Math.min(RETRY_MS * 2 ** failures++, MAX_RETRY_MS));
  }

  /** One sync, with the panel and badge updated to match. */
  async function runSync(body) {
    // Quick checks stay invisible; only a sync that takes a moment shows as working.
    const slow = setTimeout(() => { ui.syncing = true; paint(); }, 400);
    const data = await api('sync/run', body, false);
    clearTimeout(slow);
    ui.syncing = false;
    app.showSynced(data);
    const result = data.ok ? data.result : { status: 'failed' };
    if (S.status !== 'open' || result.status === 'off') return null;
    ui.offline = result.status === 'offline';
    ui.needsPassword = result.status === 'needs-password';
    ui.needsPhrase = result.status === 'needs-phrase';
    ui.error = {
      'needs-password': 'The cloud uses another master password.',
      'needs-phrase': 'The master password changed outside this app. Connect again.',
      unauthorized: 'Disconnected by another device. Your files are still here.',
      failed: 'Sync failed. Your files are unchanged.',
    }[result.status] || '';
    if (result.status === 'unauthorized') { ui.message = ''; ui.devices = []; }
    return result;
  }
  const conflictText = (n) => n + ' conflict ' + (n === 1 ? 'copy' : 'copies') + ' kept.';

  /** Runs from the timer and never keeps the vault from locking itself. */
  async function autoRun() {
    if (S.status !== 'open' || !S.sync.on || ui.needsPassword || ui.needsPhrase) return 'stop';
    // A hidden window only finishes sending its own changes; it looks for others when shown again.
    if (document.hidden && !unsent) return 'stop';
    if (ui.busy || !app.ready()) return 'wait';
    unsent = false;
    const result = await runSync({ background: true });
    if (!result || result.status !== 'ok' || result.skipped) unsent = true;
    paint();
    if (!result) return 'stop';
    if (result.status === 'needs-password') toast('Sync paused. Enter the cloud password in Settings.');
    if (result.status === 'needs-phrase') toast('Sync paused. Connect again in Settings.');
    if (result.status === 'unauthorized') toast('Sync disconnected. Your vault is still here.');
    if (result.status === 'offline' || result.status === 'failed') return 'retry';
    if (result.status !== 'ok') return 'stop';
    if (result.conflicts) toast('Edited on two devices: ' + conflictText(result.conflicts));
    if (!result.skipped) return 'ok';
    return app.ready() ? 'retry' : 'wait';
  }

  function begin() {
    Object.assign(ui, { form: '', phrase: '', message: '', error: '', needsPassword: false, needsPhrase: false, offline: false });
    unsent = true;
    schedule(0);
    paint();
  }

  // ---- the settings panel -------------------------------------------------------

  /** Runs one cloud action from the panel. Resolves to the answer, or null after showing the error. */
  async function cloudAction(path, body) {
    if (ui.busy) return null;
    ui.busy = true;
    ui.error = '';
    paint();
    const data = await api('sync/' + path, body);
    ui.busy = false;
    if (!data.ok) ui.error = data.error;
    paint();
    return data.ok ? data : null;
  }

  async function syncNow(cloudPassword) {
    if (ui.busy) return;
    ui.busy = true;
    ui.error = '';
    ui.message = '';
    paint();
    const result = await runSync({ cloudPassword });
    ui.busy = false;
    if (result && result.status === 'ok') {
      if (result.skipped) ui.message += result.skipped + ' not synced yet. ';
      if (result.ownPassword) ui.message += result.ownPassword + ' with its own password, kept here only. ';
      if (result.conflicts) ui.message += conflictText(result.conflicts);
      schedule(AFTER_CHANGE_MS); // automatic sync pauses when it needs the user; this resumes it
    }
    paint();
  }

  async function connect(url, phrase, create) {
    const data = await cloudAction('connect', { url, phrase, create });
    if (!data) return false;
    begin();
    loadDevices();
    return true;
  }

  async function loadDevices() {
    const data = await api('sync/devices', { background: true }, false);
    ui.devices = data.ok ? data.devices : [];
    paint();
  }

  async function replacePhrase(phrase, password) {
    const data = await cloudAction('replace', { phrase, password });
    if (!data) return;
    ui.form = '';
    ui.phrase = data.phrase;
    ui.phraseInUse = true;
    ui.message = data.oldDeleted ? 'The old phrase no longer works.'
      : 'The old cloud copy couldn’t be deleted, so the old phrase still opens it.';
    paint();
  }

  async function off(path, body, message) {
    if (!(await cloudAction(path, body))) return;
    clearTimeout(timer);
    Object.assign(ui, { form: '', message, error: '', devices: [], needsPassword: false, needsPhrase: false, offline: false });
    paint();
  }

  function status() {
    if (!S.sync.on) return { icon: 'cloudOff', state: 'off', title: 'Sync is off', detail: 'Only on this device' };
    if (ui.needsPassword) return { icon: 'alert', state: 'paused', title: 'Paused', detail: 'Needs the cloud password' };
    if (ui.needsPhrase) return { icon: 'alert', state: 'paused', title: 'Paused', detail: 'Needs the sync phrase' };
    if (ui.syncing || ui.busy) return { icon: 'refresh', state: 'busy', title: 'Syncing', detail: 'Encrypting and sending' };
    if (ui.offline) return { icon: 'cloudOff', state: 'offline', title: 'Offline', detail: 'Retries by itself' };
    const at = S.sync.lastSync && new Date(S.sync.lastSync * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return { icon: 'cloudCheck', state: 'ok', title: 'Synced', detail: at ? 'Today at ' + at : 'Changes save by themselves' };
  }

  function paintBadge(badge) {
    const now = status();
    if (badge.dataset.state === now.state) return;
    badge.dataset.state = now.state;
    badge.setAttribute('aria-label', now.title);
    badge.setAttribute('data-tip', now.title);
    badge.replaceChildren(icon(now.icon));
  }

  function paint(panel = document.querySelector('.sync-panel')) {
    document.querySelectorAll('.sync-badge').forEach(paintBadge);
    if (!panel || S.status !== 'open') return;
    const [head, body, foot] = panel.children;
    const focused = document.activeElement && document.activeElement.classList.contains('sync-now');
    head.replaceChildren(...(ui.phrase ? [] : statusRows()));
    if (focused && head.querySelector('.sync-now')) head.querySelector('.sync-now').focus();

    // The forms are only rebuilt when a different one opens, so automatic syncs never touch typed text.
    const key = JSON.stringify([S.sync.on, !!ui.phrase, ui.form, ui.needsPassword, ui.needsPhrase, S.sync.masterOk]);
    if (body.dataset.key !== key) {
      body.dataset.key = key;
      body.replaceChildren(...panelBody().filter(Boolean));
    }
    body.toggleAttribute('inert', ui.busy);
    body.querySelectorAll('.go').forEach((b) => b.classList.toggle('loading', ui.busy));
    foot.replaceChildren(...[
      ui.message && h('p', { class: 'muted' }, ui.message),
      ui.error && h('p', { class: 'step-error' }, icon('alert'), ui.error),
    ].filter(Boolean));
  }

  function statusRows() {
    const now = status();
    const row = h('div', { class: 'sync-status', 'data-state': now.state },
      h('span', { class: 'tile' }, icon(now.icon)),
      h('span', { class: 'sync-words' }, h('b', null, now.title), h('span', { class: 'muted' }, now.detail)),
      S.sync.on && ib('refresh', 'Sync now', () => syncNow(), 'square sync-now', { disabled: ui.busy }));
    const others = ui.devices.filter((d) => !d.revoked);
    if (!S.sync.on || !others.length) return [row];
    const seen = (d) => 'Seen ' + new Date(d.lastSeenAt).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    return [row, h('ul', { class: 'sync-devices', 'aria-label': 'Devices' }, others.map((d) => h('li', null,
      icon('devices'), h('span', null, d.current ? 'This device' : seen(d)),
      d.current ? null : ib('x', 'Remove device', async () => { if (await cloudAction('revoke', { id: d.id })) loadDevices(); }, 'ghost'))))];
  }

  function openForm(form) {
    ui.form = ui.form === form ? '' : form;
    ui.error = '';
    ui.message = '';
    paint();
    const input = document.querySelector('.sync-panel .sync-form input');
    if (input) input.focus();
  }

  function panelBody() {
    if (ui.phrase) {
      const go = h('button', { class: 'btn primary go', type: 'button', disabled: true, onclick: async () => {
        if (!ui.phraseInUse) { await connect(draft.url, ui.phrase, true); return; }
        begin();
        loadDevices();
      } }, 'Finish');
      return [
        phraseCard({ phrase: ui.phrase, again: ui.phraseInUse ? null : () => (ui.phrase = newPhrase()), onsaved: (saved) => { go.disabled = !saved; } }),
        h('div', { class: 'sync-actions' }, go, !ui.phraseInUse && h('button', { class: 'btn quiet', type: 'button', onclick: () => {
          ui.phrase = '';
          ui.error = '';
          paint();
        } }, 'Cancel')),
      ];
    }
    if (!S.sync.on) {
      const pick = (form, name, title, sub) => h('button', {
        class: 'pick', type: 'button', disabled: !S.sync.masterOk, 'aria-expanded': ui.form === form ? 'true' : 'false', onclick: () => openForm(form),
      }, h('span', { class: 'pick-icon' }, icon(name)), h('b', null, title), h('span', null, sub));
      return [
        h('div', { class: 'picks' }, pick('new', 'cloudUp', 'Turn on', 'Get a new phrase'), pick('join', 'key', 'Connect', 'I have a phrase')),
        !S.sync.masterOk && h('p', { class: 'hint' }, icon('lock'), 'Needs a master password of ' + MASTER_MIN + ' characters or more.'),
        S.sync.masterOk && ui.form === 'new' && newForm(),
        S.sync.masterOk && ui.form === 'join' && joinForm(),
      ];
    }
    const action = (form, name, label) => h('button', {
      class: 'btn small', type: 'button', 'aria-expanded': ui.form === form ? 'true' : 'false', onclick: () => openForm(form),
    }, icon(name), label);
    return [
      ui.needsPassword && cloudPasswordForm(),
      ui.needsPhrase && joinForm(),
      h('div', { class: 'sync-actions' },
        !ui.needsPhrase && action('replace', 'key', 'New phrase'), action('disconnect', 'unplug', 'Disconnect'),
        !ui.needsPhrase && action('delete', 'trash', 'Delete cloud copy')),
      ui.form === 'replace' && guardedForm('Replaces the phrase and disconnects your other devices.', 'Replace phrase', replacePhrase),
      ui.form === 'delete' && guardedForm('Your files stay here. The cloud copy and its history are erased.', 'Delete cloud copy',
        (phrase, password) => off('delete', { phrase, password }, 'Cloud copy deleted. Your files are still here.')),
      ui.form === 'disconnect' && h('div', { class: 'sync-form' }, h('p', { class: 'muted' }, 'Your files stay here. You need the phrase to reconnect.'),
        h('button', { class: 'btn go', type: 'button', onclick: () => off('disconnect', {}, '') }, 'Disconnect')),
    ];
  }

  function newForm() {
    const url = urlField();
    return h('form', { class: 'sync-form', onsubmit: (e) => {
      e.preventDefault();
      if (!url.value.trim()) { replay(url, 'shake'); url.focus(); return; }
      draft.url = url.value;
      ui.phrase = newPhrase();
      ui.phraseInUse = false;
      ui.error = '';
      paint();
    } }, url, h('button', { class: 'btn', type: 'submit' }, 'Continue'));
  }

  function joinForm() {
    const url = urlField();
    const field = phraseField({ label: 'Sync phrase', onfull: () => { if (url.value.trim()) go(); } });
    async function go() {
      if (!url.value.trim()) { replay(url, 'shake'); url.focus(); return; }
      if (!field.full()) { field.mark('bad'); replay(field.el, 'shake'); return; }
      field.mark('busy');
      if (await connect(url.value, field.value(), false)) return;
      field.mark('bad');
      replay(field.el, 'shake');
    }
    return h('form', { class: 'sync-form', onsubmit: (e) => { e.preventDefault(); go(); } },
      url, field.el, h('button', { class: 'btn go', type: 'submit' }, 'Connect'));
  }

  function cloudPasswordForm() {
    const box = pwField('sync-password', 'Cloud master password', 'off');
    return h('form', { class: 'sync-form', onsubmit: (e) => {
      e.preventDefault();
      syncNow(box.querySelector('input').value);
    } }, box, h('button', { class: 'btn go', type: 'submit' }, 'Resume'));
  }

  /** Replacing the phrase or deleting the cloud copy takes both secrets. */
  function guardedForm(text, button, run) {
    const field = phraseField({ label: 'Current sync phrase' });
    const box = pwField('sync-guard', 'Master password', 'off');
    return h('form', { class: 'sync-form', onsubmit: (e) => {
      e.preventDefault();
      if (!field.full()) { field.mark('bad'); replay(field.el, 'shake'); return; }
      run(field.value(), box.querySelector('input').value);
    } }, h('p', { class: 'muted' }, text), field.el, box, h('button', { class: 'btn go', type: 'submit' }, button));
  }

  window.addEventListener('online', () => schedule(0));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) schedule(0); });

  return {
    welcome,
    /** While true the first-run flow stays on screen, even after the vault itself is open. */
    welcomeActive: () => active,
    panel() {
      const panel = h('div', { class: 'sync-panel' }, h('div', { class: 'sync-head' }), h('div', { class: 'sync-body' }), h('div', { class: 'sync-foot', role: 'status' }));
      paint(panel);
      if (S.sync.on && !ui.phrase && !ui.needsPhrase) loadDevices();
      return panel;
    },
    badge(cls) {
      const badge = ib('cloudOff', 'Sync', app.settings, 'sync-badge ' + (cls || ''));
      paintBadge(badge);
      return badge;
    },
    unlocked() { unlocked = true; lastHold = null; schedule(0); },
    locked() {
      unlocked = false;
      again = null;
      failures = 0;
      clearTimeout(timer);
      if (active) leave();
      // A replaced phrase is shown only once, so it stays until it is confirmed as saved.
      if (!ui.phraseInUse) ui.phrase = '';
      Object.assign(ui, { form: '', message: '', error: '', needsPassword: false, needsPhrase: false });
    },
    changed() { unsent = true; schedule(AFTER_CHANGE_MS); },
    /** While an edit form is open nothing may change underneath it. */
    hold(on) {
      if (!S.sync.on || S.status !== 'open' || lastHold === on) return;
      lastHold = on;
      api('sync/hold', { hold: on }, false).then((data) => { if (on) app.held(data); });
    },
  };
};
