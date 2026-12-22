/** Sync settings. No request is made until the user enables or connects sync. */

import type { Backend } from '../core/backend';
import type { LocalChange } from '../core/storage';
import { h, ib, icon, type Kid } from './dom';
import { pwField, replay } from './fields';
import { phraseCard, phraseField } from './phrase';
import { generateSyncPhrase, isSyncPhrase } from '../lib/crypto/syncPhrase';
import { AutoSync, type AutoOutcome } from '../lib/sync/auto';
import { HttpSyncApi, SyncApiError, type DeviceInfo } from '../lib/sync/api';
import { SYNC_URL } from '../lib/sync/config';
import { IdbDeviceStore, MemoryDeviceStore, type DeviceRecord } from '../lib/sync/deviceStore';
import { handleSyncError, listSyncDevices, revokeSyncDevice } from '../lib/sync/devices';
import { syncOnce, type SyncResult } from '../lib/sync/engine';
import { createVaultOnDevice, forgetDevice, joinVaultOnDevice } from '../lib/sync/session';
import { deleteCloudVault, rotateSyncVault, syncAfterMasterChange } from '../lib/sync/rotation';
import { connectRestored, downloadVault, restoreVault, type CloudCopy } from '../lib/sync/restore';
import { IdbSyncStateStore } from '../lib/sync/state';

type Mode = 'off' | 'new' | 'on';
type Form = '' | 'join' | 'rotate' | 'disconnect' | 'delete';

interface Ui {
  mode: Mode;
  /** The form that is open in the panel. */
  form: Form;
  phrase: string;
  /** After a rotation the phrase on screen is already in use; a first one is not until confirmed. */
  phraseInUse: boolean;
  message: string;
  error: string;
  busy: boolean;
  syncing: boolean;
  offline: boolean;
  needsPassword: boolean;
  devices: DeviceInfo[];
  lastSync: Date | null;
}

const ui: Ui = {
  mode: 'off', form: '', phrase: '', phraseInUse: false, message: '', error: '', busy: false, syncing: false,
  offline: false, needsPassword: false, devices: [], lastSync: null,
};

export const SYNC_MASTER_MIN = 12;

const api = new HttpSyncApi(SYNC_URL);
const deviceStore = new IdbDeviceStore();
const stateStore = new IdbSyncStateStore();

export interface SyncHooks {
  /** Shows what sync changed, without disturbing what the user is doing. */
  refresh: () => Promise<void>;
  /** False while an edit form is open: saving it would undo changes synced underneath it. */
  ready: () => boolean;
  notify: (text: string) => void;
}

let backend: Backend;
let hooks: SyncHooks;

/** The cloud's own master password, kept only while this vault stays unlocked. */
let cloudPassword: string | undefined;
let unsent = false;

/** Cloud operations never overlap: an automatic sync must not run into a rotation. */
let cloudWork: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
  const run = cloudWork.then(work);
  cloudWork = run.catch(() => undefined);
  return run;
}

const line = (text: string, cls = ''): HTMLElement => h('p', { class: cls || 'muted' }, text);

function masterOk(): boolean {
  return Array.from(backend.library.master ?? '').length >= SYNC_MASTER_MIN;
}

/** What went wrong, short enough to read at a glance. */
export function cloudError(error: unknown): string {
  if (error instanceof SyncApiError) {
    if (error.status === 401) return 'No vault has this phrase.';
    if (error.status === 429) return 'Too many tries. Try again later.';
  }
  return 'Can’t reach the cloud. Try again.';
}

// ---- first run ----------------------------------------------------------

/** Makes a phrase on this device only. Nothing is sent until it is confirmed as saved. */
export function newPhrase(): string {
  ui.phrase = generateSyncPhrase();
  ui.phraseInUse = false;
  return ui.phrase;
}

/** Forgets a phrase that was never used. */
export function dropPhrase(): void {
  if (!ui.phraseInUse) ui.phrase = '';
}

/** Creates the cloud vault for the confirmed phrase and starts the first backup. */
export async function activatePhrase(): Promise<void> {
  if (!ui.phraseInUse) {
    try {
      await createVaultOnDevice(ui.phrase, api, deviceStore);
    } catch (error) {
      // An earlier try may have created the vault and lost the answer; then joining works.
      if (!(error instanceof SyncApiError) || error.status !== 500) throw error;
      await joinVaultOnDevice(ui.phrase, api, deviceStore);
    }
  }
  ui.phrase = '';
  connected();
}

function connected(): void {
  ui.mode = 'on'; ui.form = ''; ui.message = ''; ui.error = '';
  unsent = true;
  auto.now();
  paint();
}

let found: { device: DeviceRecord; copy: CloudCopy } | null = null;

/** Checks a phrase and downloads its vault. Returns the number of folders; nothing is stored yet. */
export async function findVault(phrase: string): Promise<number> {
  const joined = new MemoryDeviceStore();
  await joinVaultOnDevice(phrase, api, joined);
  const device = (await joined.get())!;
  const copy = await downloadVault(api, device);
  const count = copy.files.filter((f) => !f.deleted).length;
  if (!count && copy.damaged) throw new Error('Nothing in this vault could be read.');
  found = { device, copy };
  return count;
}

export async function restoreWith(password: string): Promise<boolean> {
  if (!found) return false;
  if (!(await restoreVault({ ...found, deviceStore, stateStore, storage: backend.storage }, password))) return false;
  if (found.copy.damaged) hooks.notify(`${found.copy.damaged} damaged in the cloud and left out.`);
  found = null;
  connected();
  return true;
}

export async function adoptEmptyVault(): Promise<void> {
  if (!found) return;
  await connectRestored({ ...found, deviceStore, stateStore, storage: backend.storage });
  found = null;
  connected();
}

// ---- settings -------------------------------------------------------------

async function finishSetup(): Promise<void> {
  if (!ui.phraseInUse && !masterOk()) return;
  ui.busy = true; ui.error = ''; paint();
  try {
    await activatePhrase();
    await loadDevices();
  } catch (error) {
    ui.error = cloudError(error);
  } finally {
    ui.busy = false; paint();
  }
}

async function connect(phrase: string): Promise<boolean> {
  if (!masterOk()) return false;
  ui.busy = true; ui.error = ''; paint();
  try {
    await joinVaultOnDevice(phrase, api, deviceStore);
    connected();
    await loadDevices();
    return true;
  } catch (error) {
    ui.error = cloudError(error);
    return false;
  } finally {
    ui.busy = false; paint();
  }
}

async function loadDevices(): Promise<void> {
  try {
    ui.devices = await listSyncDevices(deviceStore, api);
    ui.offline = false;
  } catch (error) {
    if (await handleSyncError(error, deviceStore)) ui.mode = 'off';
    else ui.offline = true;
  }
}

const commit = (master: string) => async (change: LocalChange): Promise<boolean> => {
  if (!hooks.ready() || !(await backend.commitSynced(change, master))) return false;
  await hooks.refresh();
  return true;
};

/** Rotating or deleting the cloud vault needs the master password as well as the phrase. */
function masterMatches(typed: string): boolean {
  if (typed && typed === backend.library.master) return true;
  ui.error = 'Wrong master password.'; paint();
  return false;
}

/** One sync with the settings state updated to match. Null when there is nothing to sync with. */
function runSync(password?: string): Promise<SyncResult | null> {
  return oneAtATime(async () => {
    const master = backend.library.master;
    const device = master === null ? null : await deviceStore.get();
    if (master === null || !device) return null;
    // Quick checks stay invisible; only a sync that takes a moment shows as working.
    const slow = setTimeout(() => { ui.syncing = true; paint(); }, 400);
    const result = await syncOnce({
      device, api, deviceStore, stateStore, storage: backend.storage,
      master, cloudPassword: password ?? cloudPassword, commit: commit(master),
    }).finally(() => { clearTimeout(slow); ui.syncing = false; });
    if (backend.library.master !== master) return null; // locked meanwhile
    ui.offline = result.status === 'offline';
    ui.needsPassword = result.status === 'needs-password';
    ui.error = '';
    if (result.status === 'needs-password') {
      cloudPassword = undefined;
      ui.error = 'The cloud uses another master password.';
    } else if (result.status === 'unauthorized') {
      ui.mode = 'off';
      ui.message = '';
      ui.error = 'Disconnected by another device. Your files are still here.';
    } else if (result.status === 'ok') {
      if (password) cloudPassword = password;
      ui.lastSync = new Date();
    }
    return result;
  });
}

const conflictText = (n: number): string => `${n} conflict ${n === 1 ? 'copy' : 'copies'} kept.`;

async function syncNow(password?: string): Promise<void> {
  if (ui.busy || backend.library.master === null) return;
  ui.busy = true; ui.error = ''; ui.message = ''; paint();
  try {
    const result = await runSync(password);
    if (!result) return;
    if (result.status === 'offline') ui.message = '';
    if (result.status === 'ok') {
      ui.message = '';
      if (result.skipped) ui.message += `${result.skipped} not synced yet. `;
      if (result.ownPassword) ui.message += `${result.ownPassword} with its own password, kept here only. `;
      if (result.conflicts) ui.message += conflictText(result.conflicts);
      // Automatic sync pauses when it needs the user; a working sync resumes it.
      auto.changed();
    }
  } catch {
    ui.error = 'Sync failed. Your files are unchanged.';
  } finally {
    ui.busy = false; paint();
  }
}

/** Runs from the timer. Makes no request while sync is off, locked or waiting for the user. */
async function autoRun(): Promise<AutoOutcome> {
  if (!SYNC_URL || backend.library.master === null || !(await deviceStore.get())) return 'stop';
  if (ui.needsPassword) return 'stop';
  // A hidden tab only finishes sending its own changes; it looks for others when shown again.
  if (document.hidden && !unsent) return 'stop';
  if (ui.busy || !hooks.ready()) return 'wait';
  unsent = false;
  let result: SyncResult | null = null;
  try {
    result = await runSync();
  } finally {
    if (result?.status !== 'ok' || result.skipped) unsent = true;
    paint();
  }
  if (!result) return 'stop';
  if (result.status === 'needs-password') {
    hooks.notify('Sync paused. Enter the cloud password in Settings.');
    return 'stop';
  }
  if (result.status === 'unauthorized') {
    hooks.notify('Sync disconnected. Your vault is still here.');
    return 'stop';
  }
  if (result.conflicts) hooks.notify(`Edited on two devices: ${conflictText(result.conflicts)}`);
  if (result.status === 'offline') return 'retry';
  if (!result.skipped) return 'ok';
  return hooks.ready() ? 'retry' : 'wait';
}

const auto = new AutoSync(autoRun);

/** Called once at start. Nothing is sent unless this device is connected to a cloud vault. */
export function startSync(appBackend: Backend, appHooks: SyncHooks): void {
  backend = appBackend;
  hooks = appHooks;
  const wake = (): void => { if (backend.library.master !== null) auto.now(); };
  window.addEventListener('online', wake);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
  if (SYNC_URL) void deviceStore.get().then((device) => { if (device) ui.mode = 'on'; paint(); }).catch(() => undefined);
}

export function syncUnlocked(): void {
  auto.now();
}

export function syncLocked(): void {
  auto.stop();
  cloudPassword = undefined;
  ui.needsPassword = false;
  ui.error = ''; ui.message = ''; ui.form = '';
}

export const syncIsOn = (): boolean => ui.mode === 'on';

export function syncChanged(): void {
  unsent = true;
  auto.changed();
}

async function rotate(currentPhrase: string, password: string): Promise<void> {
  if (ui.busy || !masterMatches(password)) return;
  const device = await deviceStore.get();
  if (!device) return;
  ui.busy = true; ui.error = ''; paint();
  try {
    const next = await oneAtATime(() => rotateSyncVault({
      api, device, deviceStore, stateStore, storage: backend.storage, phrase: currentPhrase.trim(),
      master: password, commit: commit(password),
    }));
    ui.mode = 'new'; ui.form = ''; ui.phrase = next.phrase; ui.phraseInUse = true;
    ui.message = next.oldVaultDeleted
      ? 'The old phrase no longer works.'
      : 'The old cloud copy couldn’t be deleted, so the old phrase still opens it.';
  } catch {
    ui.error = 'Nothing changed. Check the phrase, sync, then try again.';
  } finally {
    ui.busy = false; paint();
  }
}

async function deleteCloud(currentPhrase: string, password: string): Promise<void> {
  if (ui.busy || !masterMatches(password)) return;
  const device = await deviceStore.get();
  if (!device) return;
  ui.busy = true; ui.error = ''; paint();
  try {
    await oneAtATime(() => deleteCloudVault({ api, device, stateStore, storage: backend.storage, phrase: currentPhrase.trim() }));
    await deviceStore.clear();
    ui.mode = 'off'; ui.form = ''; ui.devices = []; ui.message = 'Cloud copy deleted. Your files are still here.';
  } catch {
    ui.error = 'Nothing was deleted. Check the phrase.';
  } finally {
    ui.busy = false; paint();
  }
}

export async function syncAfterPasswordChange(phrase: string): Promise<'ok' | 'offline' | 'conflict' | 'error'> {
  const device = await deviceStore.get();
  if (!device || !phrase.trim()) return 'error';
  try {
    return await oneAtATime(() => syncAfterMasterChange({ api, device, stateStore, storage: backend.storage, phrase: phrase.trim() }));
  } catch {
    return 'error';
  }
}

async function revoke(id: string): Promise<void> {
  ui.busy = true; paint();
  try { await revokeSyncDevice(deviceStore, api, id); await loadDevices(); }
  catch (error) { if (!(await handleSyncError(error, deviceStore))) ui.error = 'Could not revoke that device.'; }
  finally { ui.busy = false; paint(); }
}

// ---- drawing --------------------------------------------------------------

/** What sync is doing: icon, one word and a short detail. */
function status(): { icon: string; state: string; title: string; detail: string } {
  const at = ui.lastSync?.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (ui.mode === 'off' || (ui.mode === 'new' && !ui.phraseInUse)) return { icon: 'cloudOff', state: 'off', title: 'Sync is off', detail: 'Only on this device' };
  if (ui.needsPassword) return { icon: 'alert', state: 'paused', title: 'Paused', detail: 'Needs the cloud password' };
  if (ui.syncing || ui.busy) return { icon: 'refresh', state: 'busy', title: 'Syncing', detail: 'Encrypting and sending' };
  if (ui.offline) return { icon: 'cloudOff', state: 'offline', title: 'Offline', detail: 'Retries by itself' };
  return { icon: 'cloudCheck', state: 'ok', title: 'Synced', detail: at ? `Today at ${at}` : 'Changes save by themselves' };
}

/** A small cloud for the top bar, so "is it backed up?" is always one glance away. */
export function syncBadge(open: () => void, cls = ''): HTMLButtonElement {
  const badge = ib('cloudOff', 'Sync', open, `sync-badge ${cls}`);
  paintBadge(badge);
  return badge;
}

function paintBadge(badge: HTMLElement): void {
  const now = status();
  if (badge.dataset['state'] === now.state) return;
  badge.dataset['state'] = now.state;
  badge.setAttribute('aria-label', now.title);
  badge.setAttribute('data-tip', now.title);
  badge.replaceChildren(icon(now.icon));
}

function paint(panel = document.querySelector<HTMLElement>('.sync-panel')): void {
  document.querySelectorAll<HTMLElement>('.sync-badge').forEach(paintBadge);
  if (!panel) return;
  const [head, body, foot] = [...panel.children] as [HTMLElement, HTMLElement, HTMLElement];
  if (backend.library.master === null) { head.replaceChildren(); body.replaceChildren(); foot.replaceChildren(); return; }

  const focusedSync = document.activeElement?.classList.contains('sync-now');
  head.replaceChildren(...(ui.mode === 'new' ? [] : statusRows()));
  if (focusedSync) head.querySelector<HTMLElement>('.sync-now')?.focus();

  // The forms are only rebuilt when a different one opens, so automatic syncs never touch typed text.
  const key = JSON.stringify([ui.mode, ui.form, ui.needsPassword, masterOk()]);
  if (body.dataset['key'] !== key) {
    body.dataset['key'] = key;
    body.replaceChildren(...panelBody());
  }
  body.toggleAttribute('inert', ui.busy);
  body.querySelectorAll('.go').forEach((b) => b.classList.toggle('loading', ui.busy));
  foot.replaceChildren(...[
    ui.message ? line(ui.message) : null,
    ui.error ? h('p', { class: 'step-error' }, icon('alert'), ui.error) : null,
  ].filter((x): x is HTMLElement => !!x));
}

function statusRows(): HTMLElement[] {
  const now = status();
  const row = h('div', { class: 'sync-status', 'data-state': now.state },
    h('span', { class: 'tile' }, icon(now.icon)),
    h('span', { class: 'sync-words' }, h('b', null, now.title), h('span', { class: 'muted' }, now.detail)),
    ui.mode === 'on' ? ib('refresh', 'Sync now', () => void syncNow(), 'square sync-now', { disabled: ui.busy }) : null);
  if (ui.mode !== 'on' || !ui.devices.length) return [row];
  return [row, h('ul', { class: 'sync-devices', 'aria-label': 'Devices' }, ui.devices.filter((d) => !d.revoked).map((d) => h('li', null,
    icon('devices'),
    h('span', null, d.current ? 'This device' : 'Seen ' + new Date(d.lastSeenAt).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })),
    d.current ? null : ib('x', 'Remove device', () => void revoke(d.id), 'ghost'))))];
}

const openForm = (form: Form): void => {
  ui.form = ui.form === form ? '' : form;
  ui.error = ''; ui.message = '';
  paint();
  document.querySelector<HTMLElement>('.sync-panel .sync-form input')?.focus();
};

function panelBody(): Kid[] & Node[] {
  if (ui.mode === 'new') {
    const go = h('button', { class: 'btn primary go', type: 'button', disabled: true, onclick: () => void finishSetup() }, 'Finish');
    const card = phraseCard({
      phrase: ui.phrase, again: ui.phraseInUse ? undefined : newPhrase, onsaved: (saved) => { go.disabled = !saved; },
    });
    const cancel = ui.phraseInUse ? null : h('button', { class: 'btn quiet', type: 'button', onclick: () => {
      dropPhrase(); ui.mode = 'off'; paint();
    } }, 'Cancel');
    return [card.el, h('div', { class: 'sync-actions' }, go, cancel)];
  }

  if (ui.mode === 'off') {
    const ok = masterOk();
    const pick = (name: string, title: string, sub: string, run: () => void) => h('button', {
      class: 'pick', type: 'button', disabled: !ok, onclick: run,
    }, h('span', { class: 'pick-icon' }, icon(name)), h('b', null, title), h('span', null, sub));
    return [
      h('div', { class: 'picks' },
        pick('cloudUp', 'Turn on', 'Get a new phrase', () => { newPhrase(); ui.mode = 'new'; ui.form = ''; ui.error = ''; ui.message = ''; paint(); }),
        pick('key', 'Connect', 'I have a phrase', () => openForm('join'))),
      ...(ok ? [] : [h('p', { class: 'hint' }, icon('lock'), `Needs a master password of ${SYNC_MASTER_MIN} characters or more.`)]),
      ...(ui.form === 'join' && ok ? [joinForm()] : []),
    ];
  }

  const action = (form: Form, name: string, label: string) => h('button', {
    class: 'btn small', type: 'button', 'aria-expanded': ui.form === form ? 'true' : 'false', onclick: () => openForm(form),
  }, icon(name), label);
  return [
    ...(ui.needsPassword ? [passwordForm('Cloud master password', 'Resume', (value) => void syncNow(value))] : []),
    h('div', { class: 'sync-actions' },
      action('rotate', 'key', 'New phrase'), action('disconnect', 'unplug', 'Disconnect'), action('delete', 'trash', 'Delete cloud copy')),
    ...(ui.form === 'rotate' ? [guardedForm('Replaces the phrase and disconnects your other devices.', 'Replace phrase', rotate)] : []),
    ...(ui.form === 'delete' ? [guardedForm('Your files stay here. The cloud copy and its history are erased.', 'Delete cloud copy', deleteCloud)] : []),
    ...(ui.form === 'disconnect' ? [h('div', { class: 'sync-form' }, line('Your files stay here. You need the phrase to reconnect.'),
      h('button', { class: 'btn go', type: 'button', onclick: () => void disconnect() }, 'Disconnect'))] : []),
  ];
}

function joinForm(): HTMLElement {
  const field = phraseField({ label: 'Sync phrase', onfull: () => {
    field.mark('busy');
    void connect(field.value()).then((ok) => {
      if (ok) return;
      field.mark('bad');
      replay(field.el, 'shake');
    });
  } });
  return h('div', { class: 'sync-form' }, field.el);
}

function passwordForm(label: string, button: string, run: (password: string) => void): HTMLElement {
  const box = pwField('sync-password', label, 'off');
  return h('form', { class: 'sync-form', onsubmit: (e: Event) => {
    e.preventDefault();
    run(box.querySelector('input')!.value);
  } }, box, h('button', { class: 'btn go', type: 'submit' }, button));
}

/** Rotating or deleting takes both secrets. */
function guardedForm(text: string, button: string, run: (phrase: string, password: string) => Promise<void>): HTMLElement {
  const field = phraseField({ label: 'Current sync phrase' });
  const box = pwField('sync-password', 'Master password', 'off');
  return h('form', { class: 'sync-form', onsubmit: (e: Event) => {
    e.preventDefault();
    if (!isSyncPhrase(field.value())) { field.mark('bad'); replay(field.el, 'shake'); return; }
    void run(field.value(), box.querySelector('input')!.value);
  } }, line(text), field.el, box, h('button', { class: 'btn go', type: 'submit' }, button));
}

async function disconnect(): Promise<void> {
  ui.busy = true; paint();
  await oneAtATime(async () => {
    const vaultId = (await deviceStore.get())?.vaultId ?? '';
    await forgetDevice(deviceStore);
    await stateStore.clear(vaultId);
  });
  cloudPassword = undefined;
  Object.assign(ui, { mode: 'off', form: '', message: '', error: '', devices: [], lastSync: null, needsPassword: false, offline: false, busy: false });
  paint();
}

export function syncPanel(): HTMLElement {
  const panel = h('div', { class: 'sync-panel' }, h('div', { class: 'sync-head' }), h('div', { class: 'sync-body' }), h('div', { class: 'sync-foot', role: 'status' }));
  void deviceStore.get().then((device) => {
    // A phrase that was not confirmed yet must survive a redraw: it is shown only once.
    if (!ui.phrase) ui.mode = device ? 'on' : 'off';
    else ui.mode = 'new';
    if (device && !ui.phrase) void loadDevices().then(() => paint());
    paint(panel);
  }).catch(() => paint(panel));
  paint(panel);
  return panel;
}
