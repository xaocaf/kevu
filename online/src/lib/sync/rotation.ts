/** Master-password changes and phrase rotation. The server only ever sees
 *  derived auth values, never the phrase or the master password. */

import { sealItem } from '../crypto/envelope';
import { generateSyncPhrase, syncPhraseToBytes } from '../crypto/syncPhrase';
import { deriveSyncKeys, type SyncKeys } from '../crypto/syncKdf';
import type { Storage } from '../../core/storage';
import type { SyncApi, CloudUpload } from './api';
import type { DeviceRecord, DeviceStore } from './deviceStore';
import { acceptRevision, emptyState, type SyncStateStore } from './state';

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

async function uploadsFrom(
  storage: Storage, wrapKey: CryptoKey, vaultId: string, revisionOf: (name: string) => number,
): Promise<{ uploads: CloudUpload[]; records: Array<{ name: string; fileId: string; revision: number; ciphertext: string }> }> {
  const uploads: CloudUpload[] = [];
  const records: Array<{ name: string; fileId: string; revision: number; ciphertext: string }> = [];
  for (const rec of (await storage.list('files')).filter((r) => !r.name.startsWith('.'))) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const fileId = toHex(bytes);
    const base = revisionOf(rec.name);
    const revision = base + 1;
    const ciphertext = await sealItem(wrapKey, { vaultId: fromHex(vaultId), fileId: fromHex(fileId), revision }, {
      name: rec.name, token: rec.token, deleted: false,
    });
    uploads.push({ fileId, baseRevision: base, ciphertext, deleted: false });
    records.push({ name: rec.name, fileId, revision, ciphertext });
  }
  return { uploads, records };
}

export interface ChangeOptions {
  api: SyncApi;
  device: DeviceRecord;
  stateStore: SyncStateStore;
  storage: Storage;
  phrase: string;
}

/** Re-encrypt every local folder (already under the new master), upload all in
 *  one batch, then purge old versions with the access secret from the phrase. */
export async function syncAfterMasterChange(opts: ChangeOptions): Promise<'ok' | 'offline'> {
  const auth = await accessOf(opts.phrase);
  if (auth.vaultId !== opts.device.vaultId) throw new Error('Wrong phrase.');
  const state = (await opts.stateStore.get(opts.device.vaultId)) ?? emptyState();
  const { uploads, records } = await uploadsFrom(opts.storage, opts.device.wrapKey, opts.device.vaultId, (name) => {
    const found = Object.values(state.files).find((f) => f.localName === name);
    return found?.revision ?? 0;
  });
  try {
    if (uploads.length) await opts.api.uploadFiles(opts.device.token, uploads);
    await opts.api.purgeHistory(opts.device.token, opts.device.vaultId, auth.accessSecret);
  } catch {
    return 'offline';
  }
  for (const record of records) acceptRevision(state, record.fileId, record.revision, record.ciphertext, record.name);
  await opts.stateStore.put(opts.device.vaultId, state);
  auth.keys.accessSecret.fill(0);
  return 'ok';
}

export interface RotateOptions extends ChangeOptions {
  deviceStore: DeviceStore;
}

/** Create the new vault first, verify it, then delete the old one. A failure
 *  before that deletion always leaves the old complete vault in place. */
export async function rotateSyncVault(opts: RotateOptions): Promise<{ phrase: string; vaultId: string; token: string }> {
  const old = await accessOf(opts.phrase);
  if (old.vaultId !== opts.device.vaultId) throw new Error('Wrong phrase.');
  const newPhrase = generateSyncPhrase();
  const next = await accessOf(newPhrase);
  try {
    await opts.api.createVault(next.vaultId, next.accessSecret);
    const token = await opts.api.joinVault(next.vaultId, next.accessSecret);
    const { uploads } = await uploadsFrom(opts.storage, next.keys.wrapKey, next.vaultId, () => 0);
    if (uploads.length) await opts.api.uploadFiles(token, uploads);

    const remote = await opts.api.listFiles(token);
    if (remote.length !== uploads.length) throw new Error('New vault is incomplete.');
    for (const upload of uploads) {
      const version = await opts.api.downloadFile(token, upload.fileId, 1);
      if (!version?.ciphertext) throw new Error('New vault is incomplete.');
    }

    const record: DeviceRecord = { vaultId: next.vaultId, token, wrapKey: next.keys.wrapKey };
    await opts.deviceStore.put(record);
    await opts.stateStore.clear(opts.device.vaultId);
    await opts.api.deleteVault(opts.device.token, opts.device.vaultId, old.accessSecret);
    return { phrase: newPhrase, vaultId: next.vaultId, token };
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
