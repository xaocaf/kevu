/** First run: start a new vault, restore one from its phrase, or open exported files. One decision per step. */

import type { ApiResult } from '../core/types';
import { h, ib, icon, type Kid } from './dom';
import { pwField, replay } from './fields';
import { phraseCard, phraseField } from './phrase';
import { SYNC_URL } from '../lib/sync/config';
import { activatePhrase, adoptEmptyVault, cloudError, dropPhrase, findVault, newPhrase, restoreWith, SYNC_MASTER_MIN } from './sync';

export interface WelcomeHooks {
  call: (path: string, body: Record<string, unknown>) => Promise<ApiResult>;
  importFiles: () => void;
  done: () => void;
}

const LOCAL_MIN = 8;
const NEW_STEPS = ['lock', 'cloud', 'key'];
const RESTORE_STEPS = ['key', 'lock'];

let hooks: WelcomeHooks;
let screen: HTMLElement | null = null;
let stage: HTMLElement;
let active = false;

/** While true the flow stays on screen, even after the vault itself is open. */
export const welcomeActive = (): boolean => active;

export function welcomeScreen(appHooks: WelcomeHooks): HTMLElement {
  hooks = appHooks;
  if (!screen) {
    stage = h('div', { class: 'stage' });
    screen = h('main', { class: 'gate' }, stage);
    show(choose(), 'next');
  }
  return screen;
}

export function leaveWelcome(): void {
  active = false;
  screen = null;
}

function finish(): void {
  leaveWelcome();
  hooks.done();
}

function show(view: HTMLElement, dir: 'next' | 'back'): void {
  view.classList.add('step', dir);
  stage.replaceChildren(view);
  // After the caller's own redraw, so focus is not taken back.
  setTimeout(() => (view.querySelector<HTMLElement>('[data-autofocus]') ?? view.querySelector<HTMLElement>('.step-title'))?.focus({ preventScroll: true }));
}

function step(opts: { icons?: string[]; at?: number; back?: () => void; mark?: Kid; title: string; text?: string }, ...body: Kid[]): HTMLElement {
  const { icons, at = 0 } = opts;
  return h('section', null,
    h('div', { class: 'step-top' },
      opts.back ? ib('back', 'Back', opts.back, 'ghost') : h('span', { class: 'step-gap' }),
      icons ? h('div', { class: 'steps', role: 'img', 'aria-label': `Step ${at + 1} of ${icons.length}` },
        icons.map((name, i) => h('span', { class: i < at ? 'past' : i === at ? 'now' : '' }, icon(i < at ? 'check' : name)))) : null,
      h('span', { class: 'step-gap' })),
    opts.mark ?? null,
    h('h1', { class: 'step-title', tabindex: '-1' }, opts.title),
    opts.text ? h('p', { class: 'step-text' }, opts.text) : null,
    body);
}

const alertLine = (): HTMLElement => h('p', { class: 'step-error', role: 'alert' });
function fail(line: HTMLElement, text: string, shake?: HTMLElement): void {
  line.replaceChildren(icon('alert'), text);
  if (shake) replay(shake, 'shake');
}
const working = (button: HTMLButtonElement, on: boolean): void => {
  button.classList.toggle('loading', on);
  button.disabled = on;
};

// ---- first choice -----------------------------------------------------

function choose(): HTMLElement {
  const tile = (name: string, title: string, sub: string, run: () => void, first?: boolean) => h('button', {
    class: 'pick', type: 'button', 'data-autofocus': first ? '' : null, onclick: () => { active = true; run(); },
  }, h('span', { class: 'pick-icon' }, icon(name)), h('b', null, title), h('span', null, sub));
  return h('section', { class: 'choose' },
    h('div', { class: 'gate-mark' }, icon('logo')),
    h('h1', { class: 'offscreen' }, 'Welcome to kevu'),
    h('div', { class: 'picks' },
      tile('vault', 'New vault', 'Start fresh', () => show(password(), 'next'), true),
      SYNC_URL ? tile('cloudDown', 'Restore', 'Use a sync phrase', () => show(restore(), 'next')) : null),
    h('button', { class: 'btn quiet small', type: 'button', onclick: () => hooks.importFiles() }, icon('filePlus'), 'Import files'));
}

const toStart = (): void => { active = false; show(choose(), 'back'); };

// ---- new vault ----------------------------------------------------------

/** Two matching passwords with a length meter. */
function passwordForm(min: number, label: string, submit: (password: string) => Promise<string | null>): HTMLElement {
  const one = pwField('new-master', 'Master password', 'new-password');
  const two = pwField('new-master-2', 'Type it again', 'new-password');
  const a = one.querySelector('input')!, b = two.querySelector('input')!;
  a.setAttribute('data-autofocus', '');
  const bars = Array.from({ length: SYNC_MASTER_MIN }, () => h('i'));
  const note = h('span', { 'aria-live': 'polite' });
  const meter = h('div', { class: 'meter' }, h('div', { class: 'meter-bars', 'aria-hidden': 'true' }, bars), note);
  const error = alertLine();
  const button = h('button', { class: 'btn primary wide', type: 'submit' }, label);
  const length = (): number => Array.from(a.value).length;
  const draw = (): void => {
    const n = length();
    bars.forEach((bar, i) => bar.classList.toggle('on', i < n));
    const text = n < min ? `${min} characters or more` : !SYNC_URL ? 'Longer is safer' : n < SYNC_MASTER_MIN ? `${SYNC_MASTER_MIN} or more to use sync` : 'Long enough for sync';
    if (note.textContent !== text) note.textContent = text;
    meter.classList.toggle('good', n >= SYNC_MASTER_MIN);
  };
  a.addEventListener('input', draw);
  draw();
  return h('form', { class: 'step-form', onsubmit: async (e) => {
    e.preventDefault();
    error.replaceChildren();
    if (length() < min) { fail(error, `Use ${min} characters or more.`, one); return; }
    if (a.value !== b.value) { fail(error, 'The passwords don’t match.', two); return; }
    working(button, true);
    const problem = await submit(a.value);
    working(button, false);
    if (problem) fail(error, problem, one);
  } }, one, meter, two, error, button);
}

function password(): HTMLElement {
  return step({ icons: SYNC_URL ? NEW_STEPS : undefined, at: 0, back: toStart, title: 'Master password', text: 'Opens your vault. It can’t be recovered.' },
    passwordForm(LOCAL_MIN, 'Create vault', async (value) => {
      const data = await hooks.call('setup', { password: value });
      if (!data.ok) return data.error ?? 'That didn’t work.';
      void navigator.storage?.persist?.();
      if (!SYNC_URL || Array.from(value).length < SYNC_MASTER_MIN) finish();
      else show(offerSync(), 'next');
      return null;
    }));
}

function offerSync(): HTMLElement {
  const fact = (name: string, text: string) => h('li', null, icon(name), text);
  return step({ icons: NEW_STEPS, at: 1, title: 'Back it up?', mark: h('div', { class: 'big-icon float' }, icon('cloudUp')) },
    h('ul', { class: 'facts' }, fact('lock', 'Encrypted here first'), fact('devices', 'On all your devices'), fact('restore', 'Restore any time')),
    h('div', { class: 'step-actions' },
      h('button', { class: 'btn primary wide', type: 'button', 'data-autofocus': '', onclick: () => show(phrase(), 'next') }, 'Turn on sync'),
      h('button', { class: 'btn quiet wide', type: 'button', onclick: finish }, 'Not now')));
}

function phrase(): HTMLElement {
  const error = alertLine();
  const button = h('button', { class: 'btn primary wide', type: 'button', disabled: true, onclick: async () => {
    error.replaceChildren();
    working(button, true);
    try {
      await activatePhrase();
      show(allSet('Sync is on'), 'next');
    } catch (e) {
      fail(error, cloudError(e));
      working(button, false);
    }
  } }, 'Finish');
  const card = phraseCard({ phrase: newPhrase(), again: newPhrase, onsaved: (saved) => { button.disabled = !saved; } });
  return step({ icons: NEW_STEPS, at: 2, back: () => { dropPhrase(); show(offerSync(), 'back'); }, title: 'Your sync phrase', text: 'Shown once. Keep it safe.' },
    card.el, error, button);
}

// ---- restore --------------------------------------------------------------

function restore(): HTMLElement {
  const error = alertLine();
  const retry = h('button', { class: 'btn primary wide', type: 'button', hidden: true, onclick: () => void look() }, 'Try again');
  let busy = false;
  const field = phraseField({ label: 'Sync phrase', autofocus: true, onfull: () => void look() });
  async function look(): Promise<void> {
    if (busy) return;
    busy = true;
    retry.hidden = true;
    error.replaceChildren();
    field.mark('busy');
    const typed = field.value();
    try {
      const found = await findVault(typed);
      if (!field.el.isConnected) return;
      field.mark('ok');
      setTimeout(() => { if (field.el.isConnected) show(found ? openRestored(found) : emptyVault(), 'next'); }, 420);
    } catch (e) {
      field.mark('bad');
      fail(error, cloudError(e), field.el);
      retry.hidden = false;
    } finally {
      busy = false;
    }
    if (field.value() !== typed && field.value().length === typed.length) void look();
  }
  return step({ icons: RESTORE_STEPS, at: 0, back: toStart, title: 'Sync phrase', text: 'Type or paste it. Dashes and spaces are fine.' },
    field.el, error, retry);
}

function openRestored(count: number): HTMLElement {
  const box = pwField('restore-master', 'Master password', 'current-password');
  const input = box.querySelector('input')!;
  input.setAttribute('data-autofocus', '');
  const error = alertLine();
  const button = h('button', { class: 'btn primary wide', type: 'submit' }, 'Open vault');
  return step({
    icons: RESTORE_STEPS, at: 1, back: () => show(restore(), 'back'),
    mark: h('div', { class: 'big-icon' }, icon('cloudDown')),
    title: count === 1 ? '1 folder found' : `${count} folders found`, text: 'Enter this vault’s master password.',
  }, h('form', { class: 'step-form', onsubmit: async (e) => {
    e.preventDefault();
    error.replaceChildren();
    working(button, true);
    const ok = await restoreWith(input.value).catch(() => null);
    if (ok) {
      const data = await hooks.call('unlock', { password: input.value });
      void navigator.storage?.persist?.();
      if (data.ok) show(allSet('Restored'), 'next');
      else finish();
      return;
    }
    working(button, false);
    fail(error, ok === null ? 'This browser couldn’t save the files.' : 'Wrong password.', box);
    input.select();
  } }, box, error, button));
}

/** The phrase is right, but nothing was ever stored under it. */
function emptyVault(): HTMLElement {
  return step({ icons: RESTORE_STEPS, at: 1, back: () => show(restore(), 'back'), title: 'Empty vault', text: 'Nothing stored yet. Choose its master password.' },
    passwordForm(SYNC_MASTER_MIN, 'Open vault', async (value) => {
      const data = await hooks.call('setup', { password: value });
      if (!data.ok) return data.error ?? 'That didn’t work.';
      await adoptEmptyVault();
      show(allSet('Ready'), 'next');
      return null;
    }));
}

function allSet(title: string): HTMLElement {
  setTimeout(() => { if (active) finish(); }, 1100);
  return h('section', { class: 'all-set', role: 'status' },
    h('div', { class: 'big-icon good' }, icon('check', 'draw')), h('h1', { class: 'step-title', tabindex: '-1' }, title));
}
