/** The sync phrase as eight key tiles: the same object when it is made and when it is typed back in. */

import { normalizeSyncPhrase, SYNC_PHRASE_GROUP, SYNC_PHRASE_GROUPS } from '../lib/crypto/syncPhrase';
import { h, ib, icon, type Ev } from './dom';
import { replay } from './fields';

const LENGTH = SYNC_PHRASE_GROUP * SYNC_PHRASE_GROUPS;
const HEX = '0123456789ABCDEF';
const calm = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches;
const groups = (compact: string): string[] =>
  Array.from({ length: SYNC_PHRASE_GROUPS }, (_, i) => compact.slice(i * SYNC_PHRASE_GROUP, (i + 1) * SYNC_PHRASE_GROUP));

/** Finds a whole phrase inside pasted text or a saved file; otherwise keeps the hex characters. */
export function readPhrase(text: string): string {
  const whole = /(?<![0-9a-f])[0-9a-f]{4}(?:[\s-]*[0-9a-f]{4}){7}(?![0-9a-f])/i.exec(text);
  return normalizeSyncPhrase(whole ? whole[0] : text).replace(/[^0-9A-F]/g, '').slice(0, LENGTH);
}

/** Decorative shuffle before the real characters settle, tile by tile. */
function settle(tiles: HTMLElement[], phrase: string): void {
  const real = groups(normalizeSyncPhrase(phrase));
  tiles.forEach((tile, i) => {
    const land = (): void => { tile.textContent = real[i]!; tile.classList.remove('rolling'); };
    if (calm()) { land(); return; }
    tile.classList.add('rolling');
    const roll = setInterval(() => {
      tile.textContent = Array.from({ length: SYNC_PHRASE_GROUP }, () => HEX[Math.floor(Math.random() * HEX.length)]).join('');
    }, 45);
    setTimeout(() => { clearInterval(roll); land(); }, 260 + i * 80);
  });
}

export interface PhraseCard {
  el: HTMLElement;
  /** True once the user has confirmed the phrase is saved. */
  saved: () => boolean;
}

/** A new phrase with copy, save and the "I saved it" confirmation. */
export function phraseCard(opts: { phrase: string; again?: () => string; onsaved: (saved: boolean) => void }): PhraseCard {
  let phrase = opts.phrase;
  const tiles = groups('').map(() => h('span', { class: 'key' }));
  const grid = h('div', { class: 'keys', role: 'img', 'aria-label': 'Sync phrase: ' + phrase }, tiles);
  settle(tiles, phrase);

  const check: HTMLInputElement = h('input', { type: 'checkbox', id: 'sync-saved', onchange: (): void => opts.onsaved(check.checked) });
  const doneFlash = (button: HTMLElement, name: string): void => {
    button.replaceChildren(icon('check', 'draw'), button.dataset['done'] ?? '');
    setTimeout(() => button.replaceChildren(icon(name), button.dataset['label'] ?? ''), 1600);
  };
  const copy = h('button', { class: 'btn small', type: 'button', 'data-label': 'Copy', 'data-done': 'Copied', onclick: () => {
    navigator.clipboard.writeText(phrase).then(() => doneFlash(copy, 'copy'), () => {
      const range = document.createRange();
      range.selectNodeContents(grid);
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(range);
    });
  } }, icon('copy'), 'Copy');
  const save = h('button', { class: 'btn small', type: 'button', 'data-label': 'Save file', 'data-done': 'Saved', onclick: () => {
    const url = URL.createObjectURL(new Blob([phrase], { type: 'text/plain' }));
    const link = h('a', { href: url, download: 'kevu-sync-phrase.txt' });
    link.click();
    URL.revokeObjectURL(url);
    doneFlash(save, 'download');
  } }, icon('download'), 'Save file');
  const again = opts.again && ib('refresh', 'New phrase', (e) => {
    phrase = opts.again!();
    grid.setAttribute('aria-label', 'Sync phrase: ' + phrase);
    replay(e.currentTarget, 'spin');
    settle(tiles, phrase);
    check.checked = false;
    opts.onsaved(false);
  }, 'square');

  return {
    saved: () => check.checked,
    el: h('div', { class: 'phrase-card' }, grid,
      h('div', { class: 'phrase-tools' }, copy, save, again ?? null),
      h('label', { class: 'saved', for: 'sync-saved' }, check, h('span', { class: 'saved-box' }, icon('check')), 'I saved it'),
      h('p', { class: 'hint' }, icon('alert'), 'It opens your vault on any device. It can’t reset a forgotten master password.')),
  };
}

export interface PhraseField {
  el: HTMLElement;
  value: () => string;
  mark: (state: '' | 'busy' | 'ok' | 'bad') => void;
}

/** Eight tiles over one real text field, so typing, pasting and screen readers all work normally. */
export function phraseField(opts: { label: string; onfull?: () => void; autofocus?: boolean }): PhraseField {
  const tiles = groups('').map(() => h('span', { class: 'key' }));
  const input = h('input', {
    class: 'keys-input', type: 'text', 'aria-label': opts.label, autocomplete: 'off', autocapitalize: 'characters',
    autocorrect: 'off', spellcheck: 'false', 'data-autofocus': opts.autofocus ? '' : null,
  });
  const box = h('div', { class: 'keys typing' }, tiles, input);
  let last = '';

  const draw = (): void => {
    const at = Math.min(SYNC_PHRASE_GROUPS - 1, Math.floor((input.selectionStart ?? 0) / SYNC_PHRASE_GROUP));
    groups(input.value).forEach((text, i) => {
      const tile = tiles[i]!;
      tile.replaceChildren(text, h('i', null, '•'.repeat(SYNC_PHRASE_GROUP - text.length)));
      tile.classList.toggle('full', text.length === SYNC_PHRASE_GROUP);
      tile.classList.toggle('at', i === at);
    });
  };
  const set = (text: string, caret: number): void => {
    input.value = text.slice(0, LENGTH);
    input.setSelectionRange(caret, caret);
    draw();
    if (input.value === last) return;
    last = input.value;
    mark('');
    if (last.length === LENGTH) opts.onfull?.();
  };
  const insert = (text: string): void => {
    const add = readPhrase(text);
    if (!add) return;
    const from = add.length === LENGTH ? 0 : input.selectionStart ?? 0;
    const to = add.length === LENGTH ? input.value.length : input.selectionEnd ?? from;
    replay(box, 'poured');
    set(input.value.slice(0, from) + add + input.value.slice(to), Math.min(LENGTH, from + add.length));
  };
  const mark: PhraseField['mark'] = (state) => {
    for (const s of ['busy', 'ok', 'bad']) box.classList.toggle(s, s === state);
    input.setAttribute('aria-invalid', state === 'bad' ? 'true' : 'false');
  };

  input.addEventListener('input', () => {
    const caret = readHex(input.value.slice(0, input.selectionStart ?? 0)).length;
    set(readHex(input.value), caret);
  });
  input.addEventListener('paste', (e) => { e.preventDefault(); insert(e.clipboardData?.getData('text') ?? ''); });
  for (const ev of ['keyup', 'focus', 'select']) input.addEventListener(ev, draw);
  box.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    input.focus();
    const i = tiles.findIndex((t) => t.contains(e.target as Node));
    const caret = i < 0 ? input.value.length : Math.min(input.value.length, (i + 1) * SYNC_PHRASE_GROUP);
    input.setSelectionRange(caret, caret);
    draw();
  });
  box.addEventListener('dragover', (e) => e.preventDefault());
  box.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files[0];
    if (!file) return;
    e.preventDefault();
    e.stopPropagation();
    void file.text().then(insert);
  });

  const paste = h('button', { class: 'btn small', type: 'button', onclick: () => {
    navigator.clipboard.readText().then(insert, () => undefined).finally(() => input.focus());
  } }, icon('paste'), 'Paste');
  const open = h('button', { class: 'btn small', type: 'button', onclick: () => {
    const pick = h('input', { type: 'file', accept: '.txt,text/plain', onchange: (e: Ev) => {
      void (e.currentTarget as unknown as HTMLInputElement).files?.[0]?.text().then(insert);
    } });
    pick.click();
  } }, icon('file'), 'Open file');

  draw();
  return {
    el: h('div', { class: 'phrase-card' }, box, h('div', { class: 'phrase-tools' }, paste, open)),
    value: () => input.value,
    mark,
  };
}

const readHex = (text: string): string => text.toUpperCase().replace(/[^0-9A-F]/g, '').slice(0, LENGTH);
