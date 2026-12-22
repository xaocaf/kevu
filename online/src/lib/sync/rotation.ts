/** Master-password changes and phrase rotation. The server only ever sees
 *  derived auth values, never the phrase or the master password. */

import { openItem, randomFileId, sealItem } from '../crypto/envelope';
import { generateSyncPhrase, syncPhraseToBytes } from '../crypto/syncPhrase';
import { deriveSyncKeys, type SyncKeys } from '../crypto/syncKdf';
import type { Storage } from '../../core/storage';
import type { LocalChange } from '../../core/storage';
import { SyncApiError, type SyncApi, type CloudUpload } from './api';
import type { DeviceRecord, DeviceStore } from './deviceStore';
import { syncOnce } from './engine';
import { acceptRevision, emptyState, type SyncedFile, type SyncState, type SyncStateStore } from './state';

export const canEnableSync = (master: string): boolean => Array.from(master).length >= 12;

const toHex = (b: Uint8Array) => Array.from(b, (b2) => b2.toString(16).padStart(2, '0')).join('');
const fromHex = (h: string) => new Uint8Array(Buffer.from(h, 'hex'));

async function keys(phrase: string): Promise<SyncKeys> {
  const ikm = syncPhraseToBytes(phrase);
  try { return await deriveSyncKeys(ikm); } finally { ikm.fill(0); }
}

async function accessOf(phrase: string): Promise<{ vaultId: string; accessSecret: string; keys: SyncKeys }> {
  const k = await keys(phrase);
  return { vaultId: toHex(k.vaultId), accessSecret: toHex(k.accessSecret), keys: k };
}

interface Prepared {
  uploads: CloudUpload[];
  records: Array<{ name: string; fileId: string; revision: number; ciphertext: string; token: string }>;
}

/** Seals the local folders that sync already tracks. */
async function sealTracked(storage: Storage, wrapKey: CryptoKey, vaultId: string, targets: Array<{ name: string; fileId: string; base: number }>): Promise<Prepared> {
  const out: Prepared = { uploads: [], records: [] };
  for (const { name, fileId, base } of targets) {
    const rec = await storage.get('files', name);
    if (!rec) throw new Error('A folder changed. Sync again first.');
    const revision = base + 1;
    const ciphertext = await sealItem(wrapKey, { vaultId: fromHex(vaultId), fileId: fromHex(fileId), revision }, {
      name, token: rec.token, deleted: false,
    });
    out.uploads.push({ fileId, baseRevision: base, ciphertext, deleted: false });
    out.records.push({ name, fileId, revision, ciphertext, token: rec.token });
  }
  return out;
}

const tracked = (state: SyncState) => Object.values(state.files).filter((f): f is SyncedFile & { localName: string } => !!f.localName);

export interface ChangeOptions {
  api: SyncApi;
  device: DeviceRecord;
  stateStore: SyncStateStore;
  storage: Storage;
  phrase: string;
}

/** Upload every synced folder (already under the new master) in one batch, then
 *  purge old versions with the access secret from the phrase. A conflict means
 *  another device changed the cloud first; nothing is uploaded or purged then. */
export async function syncAfterMasterChange(opts: ChangeOptions): Promise<'ok' | 'offline' | 'conflict'> {
  const auth = await accessOf(opts.phrase);
  try {
    if (auth.vaultId !== opts.device.vaultId) throw new Error('Wrong phrase.');
    const state = (await opts.stateStore.get(opts.device.vaultId)) ?? emptyState();
    const files = tracked(state);
    // Renamed or deleted since the last sync: that needs a merge, not a plain upload.
    for (const f of files) if (!(await opts.storage.get('files', f.localName))) return 'conflict';
    const { uploads, records } = await sealTracked(opts.storage, opts.device.wrapKey, opts.device.vaultId,
      files.map((f) => ({ name: f.localName, fileId: f.fileId, base: f.revision })));
    try {
      if (uploads.length) await opts.api.uploadFiles(opts.device.token, uploads);
      for (const r of records) acceptRevision(state, r.fileId, r.revision, r.ciphertext, r.name);
      await opts.stateStore.put(opts.device.vaultId, state);
      await opts.api.purgeHistory(opts.device.token, opts.device.vaultId, auth.accessSecret);
    } catch (error) {
      return error instanceof SyncApiError && error.status === 409 ? 'conflict' : 'offline';
    }
    return 'ok';
  } finally {
    auth.keys.accessSecret.fill(0);
  }
}

export interface RotateOptions extends ChangeOptions {
  deviceStore: DeviceStore;
  master: string;
  commit?: (change: LocalChange) => Promise<boolean>;
}

export interface RotateResult {
  phrase: string;
  vaultId: string;
  token: string;
  /** False when the switch worked but the old vault could not be removed. */
  oldVaultDeleted: boolean;
}

/** Bring everything from the old vault here, create and verify the new vault,
 *  and only then delete the old one. Any failure before the switch leaves this
 *  device on the old, complete vault. */
export async function rotateSyncVault(opts: RotateOptions): Promise<RotateResult> {
  const { api, device, stateStore, storage } = opts;
  const old = await accessOf(opts.phrase);
  if (old.vaultId !== device.vaultId) throw new Error('Wrong phrase.');
  const newPhrase = generateSyncPhrase();
  const next = await accessOf(newPhrase);
  try {
    // Folders that only exist in the cloud must be here before the old vault goes.
    const synced = await syncOnce(opts);
    if (synced.status !== 'ok' || synced.skipped) throw new Error('Not everything is synced.');
    const state = (await stateStore.get(device.vaultId)) ?? emptyState();

    await api.createVault(next.vaultId, next.accessSecret);
    const token = await api.joinVault(next.vaultId, next.accessSecret);
    const { uploads, records } = await sealTracked(storage, next.keys.wrapKey, next.vaultId,
      tracked(state).map((f) => ({ name: f.localName, fileId: toHex(randomFileId()), base: 0 })));
    if (uploads.length) await api.uploadFiles(token, uploads);

    const remote = await api.listFiles(token);
    if (remote.length !== uploads.length) throw new Error('New vault is incomplete.');
    for (const r of records) {
      const version = await api.downloadFile(token, r.fileId, r.revision);
      const item = await openItem(next.keys.wrapKey, { vaultId: fromHex(next.vaultId), fileId: fromHex(r.fileId), revision: r.revision }, version.ciphertext);
      if (item.token !== r.token || item.name !== r.name) throw new Error('New vault is incomplete.');
    }

    // Another device may have uploaded since the sync above.
    for (const f of await api.listFiles(device.token)) {
      if (state.files[f.id]?.revision !== f.revision) throw new Error('The old vault changed.');
    }

    const nextState = emptyState();
    for (const r of records) acceptRevision(nextState, r.fileId, r.revision, r.ciphertext, r.name);
    await stateStore.put(next.vaultId, nextState);
    await opts.deviceStore.put({ vaultId: next.vaultId, token, wrapKey: next.keys.wrapKey });
    // From here the new phrase must reach the user, so a failed delete is reported, not thrown.
    let oldVaultDeleted = true;
    try {
      await api.deleteVault(device.token, device.vaultId, old.accessSecret);
    } catch {
      oldVaultDeleted = false;
    }
    await stateStore.clear(device.vaultId);
    return { phrase: newPhrase, vaultId: next.vaultId, token, oldVaultDeleted };
  } finally {
    old.keys.accessSecret.fill(0);
    next.keys.accessSecret.fill(0);
  }
}

export async function deleteCloudVault(opts: ChangeOptions): Promise<void> {
  const auth = await accessOf(opts.phrase);
  if (auth.vaultId !== opts.device.vaultId) throw new Error('Wrong phrase.');
  try {
    await opts.api.deleteVault(opts.device.token, opts.device.vaultId, auth.accessSecret);
    await opts.stateStore.clear(opts.device.vaultId);
  } finally {
    auth.keys.accessSecret.fill(0);
  }
}
