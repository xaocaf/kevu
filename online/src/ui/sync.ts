/** Sync settings. No request is made until the user enables or connects sync. */

import type { Backend } from '../core/backend';
import type { LocalChange } from '../core/storage';
import { h, icon, type Kid } from './dom';
import { generateSyncPhrase } from '../lib/crypto/syncPhrase';
import { HttpSyncApi, SyncApiError, type DeviceInfo } from '../lib/sync/api';
import { SYNC_URL } from '../lib/sync/config';
import { IdbDeviceStore } from '../lib/sync/deviceStore';
import { handleSyncError, listSyncDevices, revokeSyncDevice } from '../lib/sync/devices';
import { syncOnce } from '../lib/sync/engine';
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
}

const ui: Ui = {
  mode: 'off', phrase: '', saved: false, message: '', error: '', busy: false,
  offline: false, needsPassword: false, conflicts: 0, devices: [],
};

const api = new HttpSyncApi(SYNC_URL);
const deviceStore = new IdbDeviceStore();
const stateStore = new IdbSyncStateStore();

let backend: Backend;
let refresh: () => void;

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
    ui.mode = 'on'; ui.message = 'Connected. This device will stay connected.';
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

const commit = (master: string) => (change: LocalChange) => backend.commitSynced(change, master);

/** Rotating or deleting the cloud vault needs the master password as well as the phrase. */
function masterMatches(typed: string): boolean {
  if (typed && typed === backend.library.master) return true;
  ui.error = "That's not the master password."; paint();
  return false;
}

async function syncNow(cloudPassword?: string): Promise<void> {
  const master = backend.library.master;
  if (master === null || ui.busy) return;
  const device = await deviceStore.get();
  if (!device) { ui.mode = 'off'; paint(); return; }
  ui.busy = true; ui.error = ''; paint();
  try {
    const result = await syncOnce({
      device, api, deviceStore, stateStore, storage: backend.storage,
      master, cloudPassword, commit: commit(master),
    });
    if (result.status === 'needs-password') {
      ui.needsPassword = true;
      ui.error = 'This vault uses a different master password. Enter it to sync.';
    } else if (result.status === 'offline') {
      ui.offline = true;
      ui.message = 'Offline. Your local vault is unchanged.';
    } else if (result.status === 'unauthorized') {
      ui.mode = 'off';
      ui.error = 'This device was disconnected. Your local vault is unchanged.';
    } else {
      ui.offline = false; ui.needsPassword = false;
      ui.message = `Synced ${result.synced} file${result.synced === 1 ? '' : 's'}.`;
      ui.conflicts = result.conflicts;
      if (result.skipped) ui.message += ` ${result.skipped} could not be synced. Try again.`;
      if (result.ownPassword) ui.message += ` ${result.ownPassword} with its own password stayed on this device.`;
      if (result.conflicts) ui.message += ` ${result.conflicts} conflict copy kept.`;
      refresh();
    }
  } catch {
    ui.error = 'Sync failed. Your local vault is unchanged.';
  } finally {
    ui.busy = false; paint();
  }
}

async function rotate(currentPhrase: string, password: string): Promise<void> {
  if (ui.busy || !masterMatches(password)) return;
  const device = await deviceStore.get();
  if (!device) return;
  ui.busy = true; ui.error = ''; paint();
  try {
    const next = await rotateSyncVault({
      api, device, deviceStore, stateStore, storage: backend.storage, phrase: currentPhrase.trim(),
      master: password, commit: commit(password),
    });
    ui.mode = 'new'; ui.phrase = next.phrase; ui.saved = false;
    ui.message = next.oldVaultDeleted
      ? 'New phrase. Save it now; the old one no longer works.'
      : 'New phrase. Save it now. The old cloud vault could not be deleted, so the old phrase still opens it.';
    refresh();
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
    await deleteCloudVault({ api, device, stateStore, storage: backend.storage, phrase: currentPhrase.trim() });
    await deviceStore.clear();
    ui.mode = 'off'; ui.devices = []; ui.message = 'Cloud vault deleted. Local files are unchanged.';
  } catch {
    ui.error = 'That phrase did not work. The cloud vault was not deleted.';
  } finally {
    ui.busy = false; paint();
  }
}

export function isSyncConnected(): boolean {
  return ui.mode === 'on';
}

export async function syncAfterPasswordChange(phrase: string): Promise<'ok' | 'offline' | 'conflict' | 'error'> {
  const device = await deviceStore.get();
  if (!device || !phrase.trim()) return 'error';
  try {
    return await syncAfterMasterChange({ api, device, stateStore, storage: backend.storage, phrase: phrase.trim() });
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
        ui.message = 'Connected. Sync runs when you ask for it.';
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
      line(ui.offline ? 'Offline. Your vault still works here.' : 'Connected. Files are encrypted before they leave this device.'),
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
}

async function disconnect(): Promise<void> {
  const vaultId = (await deviceStore.get())?.vaultId ?? '';
  await forgetDevice(deviceStore);
  await stateStore.clear(vaultId);
  ui.mode = 'off'; ui.message = 'Sync disconnected. Your local vault is unchanged.';
  ui.devices = []; ui.conflicts = 0; ui.needsPassword = false;
  paint();
}

export function syncPanel(appBackend: Backend, repaint: () => void): HTMLElement {
  backend = appBackend;
  refresh = repaint;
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
