/** Sync settings. No request is made until the user enables or connects sync. */

import type { Backend } from '../core/backend';
import type { LocalChange } from '../core/storage';
import { h, icon, type Kid } from './dom';
import { generateSyncPhrase } from '../lib/crypto/syncPhrase';
import { AutoSync, type AutoOutcome } from '../lib/sync/auto';
import { HttpSyncApi, SyncApiError, type DeviceInfo } from '../lib/sync/api';
import { SYNC_URL } from '../lib/sync/config';
import { IdbDeviceStore } from '../lib/sync/deviceStore';
import { handleSyncError, listSyncDevices, revokeSyncDevice } from '../lib/sync/devices';
import { syncOnce, type SyncResult } from '../lib/sync/engine';
import { createVaultOnDevice, forgetDevice, joinVaultOnDevice } from '../lib/sync/session';
import { deleteCloudVault, rotateSyncVault, syncAfterMasterChange } from '../lib/sync/rotation';
import { IdbSyncStateStore } from '../lib/sync/state';

type Mode = 'off' | 'new' | 'connect' | 'on';

interface Ui {
  mode: Mode;
  phrase: string;
  saved: boolean;
  message: string;
  error: string;
  busy: boolean;
  offline: boolean;
  needsPassword: boolean;
  conflicts: number;
  devices: DeviceInfo[];
  lastSync: Date | null;
}

const ui: Ui = {
  mode: 'off', phrase: '', saved: false, message: '', error: '', busy: false,
  offline: false, needsPassword: false, conflicts: 0, devices: [], lastSync: null,
};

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

function busyness(root: HTMLElement): void {
  if (ui.busy) root.querySelectorAll<HTMLButtonElement>('button').forEach((b) => { b.disabled = true; });
}

function downloadPhrase(phrase: string): void {
  const url = URL.createObjectURL(new Blob([phrase], { type: 'text/plain' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'kevu-sync-phrase.txt';
  link.click();
  URL.revokeObjectURL(url);
}

async function copyPhrase(phrase: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(phrase);
    ui.message = 'Phrase copied.';
    paint();
  } catch {
    ui.error = 'Select the phrase and copy it by hand.';
    paint();
  }
}

function masterOk(): boolean {
  return Array.from(backend.library.master ?? '').length >= 12;
}

async function enable(): Promise<void> {
  if (!masterOk()) {
    ui.error = 'Use a master password of at least 12 characters before turning on sync.';
    paint();
    return;
  }
  ui.busy = true; ui.error = ''; paint();
  const phrase = generateSyncPhrase();
  try {
    await createVaultOnDevice(phrase, api, deviceStore);
    ui.phrase = phrase; ui.saved = false; ui.mode = 'new';
    ui.message = 'This is your only chance to save the phrase.';
  } catch (error) {
    ui.error = error instanceof SyncApiError && error.status === 401 ? 'That phrase did not work.' : 'Cloud sync is unreachable. Try again when you are online.';
  } finally {
    ui.busy = false; paint();
  }
}

async function connect(phrase: string): Promise<void> {
  if (!phrase.trim()) return;
  if (!masterOk()) {
    ui.error = 'Use a master password of at least 12 characters before turning on sync.';
    paint();
    return;
  }
  ui.busy = true; ui.error = ''; paint();
  try {
    await joinVaultOnDevice(phrase.trim(), api, deviceStore);
    ui.mode = 'on'; ui.message = '';
    auto.now();
    await loadDevices();
  } catch (error) {
    ui.error = error instanceof SyncApiError && error.status === 401 ? 'That phrase did not work.' : 'Cloud sync is unreachable. Try again when you are online.';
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
  ui.error = "That's not the master password."; paint();
  return false;
}

/** One sync with the settings state updated to match. Null when there is nothing to sync with. */
function runSync(password?: string): Promise<SyncResult | null> {
  return oneAtATime(async () => {
    const master = backend.library.master;
    const device = master === null ? null : await deviceStore.get();
    if (master === null || !device) return null;
    const result = await syncOnce({
      device, api, deviceStore, stateStore, storage: backend.storage,
      master, cloudPassword: password ?? cloudPassword, commit: commit(master),
    });
    if (backend.library.master !== master) return null; // locked meanwhile
    ui.offline = result.status === 'offline';
    ui.needsPassword = result.status === 'needs-password';
    ui.error = '';
    if (result.status === 'needs-password') {
      cloudPassword = undefined;
      ui.error = 'The cloud vault uses a different master password. Enter it to sync.';
    } else if (result.status === 'unauthorized') {
      ui.mode = 'off';
      ui.message = '';
      ui.error = 'This device was disconnected. Your local vault is unchanged.';
    } else if (result.status === 'ok') {
      if (password) cloudPassword = password;
      ui.lastSync = new Date();
      ui.conflicts = result.conflicts;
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
    if (result.status === 'offline') ui.message = 'Your changes will sync when the cloud is reachable.';
    if (result.status === 'ok') {
      ui.message = `Synced ${result.synced} file${result.synced === 1 ? '' : 's'}.`;
      if (result.skipped) ui.message += ` ${result.skipped} could not be synced. Try again.`;
      if (result.ownPassword) ui.message += ` ${result.ownPassword} with its own password stayed on this device.`;
      if (result.conflicts) ui.message += ` ${conflictText(result.conflicts)}`;
      // Automatic sync pauses when it needs the user; a working sync resumes it.
      auto.changed();
    }
  } catch {
    ui.error = 'Sync failed. Your local vault is unchanged.';
  } finally {
    ui.busy = false; paint();
  }
}

/** Runs from the timer. Makes no request while sync is off, locked or waiting for the user. */
async function autoRun(): Promise<AutoOutcome> {
  if (backend.library.master === null || !(await deviceStore.get())) return 'stop';
  if (ui.phrase || ui.needsPassword) return 'stop';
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
    hooks.notify('Sync paused: the cloud vault uses a different master password. Enter it in Settings.');
    return 'stop';
  }
  if (result.status === 'unauthorized') {
    hooks.notify('This device was disconnected from sync. Your vault is still here.');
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
}

export function syncUnlocked(): void {
  auto.now();
}

export function syncLocked(): void {
  auto.stop();
  cloudPassword = undefined;
  ui.needsPassword = false;
  ui.error = ''; ui.message = '';
}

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
    ui.mode = 'new'; ui.phrase = next.phrase; ui.saved = false;
    ui.message = next.oldVaultDeleted
      ? 'New phrase. Save it now; the old one no longer works.'
      : 'New phrase. Save it now. The old cloud vault could not be deleted, so the old phrase still opens it.';
  } catch {
    ui.error = 'Rotation failed. The old vault is still complete. Sync, then check the phrase and try again.';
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
    ui.mode = 'off'; ui.devices = []; ui.message = 'Cloud vault deleted. Local files are unchanged.';
  } catch {
    ui.error = 'That phrase did not work. The cloud vault was not deleted.';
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

function phraseBlock(root: HTMLElement): void {
  const code = h('code', { class: 'mono sync-phrase' }, ui.phrase);
  const check = h('input', { type: 'checkbox', id: 'sync-saved' }) as HTMLInputElement;
  check.checked = ui.saved;
  check.onchange = () => { ui.saved = check.checked; paint(); };
  root.append(
    line('Save this phrase somewhere safe. It opens your cloud files on another device; it cannot recover a forgotten master password.'),
    code,
    h('div', { class: 'sync-actions' },
      h('button', { class: 'btn small', type: 'button', onclick: () => void copyPhrase(ui.phrase) }, icon('copy'), 'Copy'),
      h('button', { class: 'btn small', type: 'button', onclick: () => downloadPhrase(ui.phrase) }, icon('download'), 'Download')),
    h('label', { class: 'sync-check', for: 'sync-saved' }, check, 'I saved this phrase'),
    h('div', { class: 'form-actions' },
      h('button', { class: 'btn small', type: 'button', disabled: !ui.saved, onclick: () => {
        ui.mode = 'on'; ui.phrase = ''; ui.saved = false;
        ui.message = '';
        auto.now();
        void loadDevices().then(() => paint());
      } }, 'Finish setup')),
  );
}

function deviceRows(): Kid[] {
  if (!ui.devices.length) return [line('No other devices yet.')];
  return ui.devices.map((d) => h('div', { class: 'sync-device' },
    h('span', null, d.revoked ? 'Revoked device' : 'Device'),
    h('span', { class: 'muted' }, new Date(d.lastSeenAt).toLocaleDateString()),
    d.revoked ? null : h('button', { class: 'btn quiet small', type: 'button', onclick: () => void revoke(d.id) }, 'Revoke')));
}

async function revoke(id: string): Promise<void> {
  ui.busy = true; paint();
  try { await revokeSyncDevice(deviceStore, api, id); await loadDevices(); }
  catch (error) { if (!(await handleSyncError(error, deviceStore))) ui.error = 'Could not revoke that device.'; }
  finally { ui.busy = false; paint(); }
}

function paint(root?: HTMLElement): void {
  const panel = root ?? document.querySelector<HTMLElement>('.sync-panel');
  if (!panel) return;
  // Redraws also come from automatic sync, so keep whatever is being typed.
  const typed = new Map<string, HTMLInputElement>();
  for (const el of panel.querySelectorAll<HTMLInputElement>('input.field')) typed.set(el.getAttribute('aria-label') ?? '', el);
  const focused = document.activeElement;
  panel.replaceChildren();

  if (backend.library.master === null) {
    panel.append(line('Unlock the vault to manage cloud sync.'));
    return;
  }

  if (ui.mode === 'off') {
    panel.append(
      line('Sync is off. Nothing is sent anywhere until you turn it on.'),
      h('div', { class: 'sync-actions' },
        h('button', { class: 'btn small', type: 'button', onclick: () => void enable() }, icon('plus'), 'Turn on sync')),
      h('form', { class: 'form tight', onsubmit: (e: Event) => {
        e.preventDefault();
        void connect((e.currentTarget as HTMLFormElement).querySelector<HTMLInputElement>('input')?.value ?? '');
      } },
        h('input', { class: 'field', type: 'text', 'aria-label': 'Sync phrase', placeholder: 'Paste a sync phrase', autocomplete: 'off', spellcheck: 'false' }),
        h('button', { class: 'btn small', type: 'submit' }, 'Connect with phrase')),
    );
  } else if (ui.mode === 'new') {
    phraseBlock(panel);
  } else if (ui.mode === 'connect') {
    panel.append(line('Paste the phrase from your other device.'));
  } else {
    panel.append(
      line(statusText()),
      h('div', { class: 'sync-actions' },
        h('button', { class: 'btn small', type: 'button', onclick: () => void syncNow() }, 'Sync now'),
        h('button', { class: 'btn quiet small', type: 'button', onclick: () => void disconnect() }, 'Disconnect')),
      h('div', { class: 'sync-devices' }, h('p', { class: 'label' }, 'Devices'), ...deviceRows()),
      h('form', { class: 'form tight', onsubmit: (e: Event) => {
        e.preventDefault();
        const [phrase, password] = (e.currentTarget as HTMLFormElement).querySelectorAll('input');
        void rotate(phrase?.value ?? '', password?.value ?? '');
      } },
        h('input', { class: 'field', type: 'text', 'aria-label': 'Current sync phrase', placeholder: 'Current sync phrase', autocomplete: 'off', spellcheck: 'false' }),
        h('input', { class: 'field', type: 'password', 'aria-label': 'Master password to rotate', placeholder: 'Master password', autocomplete: 'off' }),
        h('button', { class: 'btn small', type: 'submit' }, 'Rotate sync phrase')),
      h('form', { class: 'form tight', onsubmit: (e: Event) => {
        e.preventDefault();
        const [phrase, password] = (e.currentTarget as HTMLFormElement).querySelectorAll('input');
        void deleteCloud(phrase?.value ?? '', password?.value ?? '');
      } },
        h('input', { class: 'field', type: 'text', 'aria-label': 'Phrase to delete cloud vault', placeholder: 'Phrase to delete cloud vault', autocomplete: 'off', spellcheck: 'false' }),
        h('input', { class: 'field', type: 'password', 'aria-label': 'Master password to delete cloud vault', placeholder: 'Master password', autocomplete: 'off' }),
        h('button', { class: 'btn quiet small', type: 'submit' }, 'Delete cloud vault')),
    );
    if (ui.needsPassword) {
      panel.append(h('form', { class: 'form tight', onsubmit: (e: Event) => {
        e.preventDefault();
        const value = (e.currentTarget as HTMLFormElement).querySelector<HTMLInputElement>('input')?.value ?? '';
        void syncNow(value);
      } },
        h('input', { class: 'field', type: 'password', 'aria-label': 'Cloud master password', placeholder: 'Cloud master password', autocomplete: 'off' }),
        h('button', { class: 'btn small', type: 'submit' }, 'Try again')));
    }
  }

  if (ui.message) panel.append(line(ui.message));
  if (ui.error) panel.append(line(ui.error, 'muted sync-error'));
  busyness(panel);

  for (const el of panel.querySelectorAll<HTMLInputElement>('input.field')) {
    const old = typed.get(el.getAttribute('aria-label') ?? '');
    if (!old) continue;
    el.value = old.value;
    if (old !== focused) continue;
    el.focus({ preventScroll: true });
    el.setSelectionRange(old.selectionStart, old.selectionEnd);
  }
}

/** What sync is doing, in one line. */
function statusText(): string {
  const last = ui.lastSync ? ` Last synced at ${ui.lastSync.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.` : '';
  if (ui.needsPassword) return `Sync is paused.${last}`;
  if (ui.offline) return `The cloud can't be reached. Your vault still works here.${last}`;
  return `Changes sync by themselves while kevu is unlocked.${last}`;
}

async function disconnect(): Promise<void> {
  await oneAtATime(async () => {
    const vaultId = (await deviceStore.get())?.vaultId ?? '';
    await forgetDevice(deviceStore);
    await stateStore.clear(vaultId);
  });
  cloudPassword = undefined; ui.lastSync = null;
  ui.mode = 'off'; ui.message = 'Sync disconnected. Your local vault is unchanged.';
  ui.devices = []; ui.conflicts = 0; ui.needsPassword = false;
  paint();
}

export function syncPanel(): HTMLElement {
  const panel = h('div', { class: 'sync-panel' });
  void deviceStore.get().then((device) => {
    // A phrase that was not confirmed yet must survive a redraw: it is shown only once.
    if (!ui.phrase) ui.mode = device ? 'on' : 'off';
    if (device) void loadDevices().then(() => paint());
    paint(panel);
  }).catch(() => paint(panel));
  paint(panel);
  return panel;
}
