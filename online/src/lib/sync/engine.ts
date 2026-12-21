/** Offline-first sync loop. A failed/empty/undecryptable download never
 *  overwrites or deletes local data. */

import { decrypt, encrypt } from '../../crypto/vault';
import { WrongPassword } from '../../crypto/errors';
import { parsePlaintext, serialize } from '../../core/store';
import type { Op, Storage } from '../../core/storage';
import type { Login } from '../../core/types';
import type { SyncApi } from './api';
import type { DeviceRecord, DeviceStore } from './deviceStore';
import { handleSyncError } from './devices';
import { openItem, randomFileId, sealItem, type EnvelopeContext } from '../crypto/envelope';
import { mergeFolder, type FolderSnapshot } from './merge';
import { acceptRevision, backupLocalFiles, emptyState, type SyncStateStore } from './state';

export type SyncStatus = 'ok' | 'offline' | 'unauthorized' | 'needs-password';

export interface SyncResult {
  status: SyncStatus;
  synced: number;
  conflicts: number;
  skipped: number;
}

export interface SyncOptions {
  device: DeviceRecord;
  api: SyncApi;
  deviceStore: DeviceStore;
  stateStore: SyncStateStore;
  storage: Storage;
  master: string;
  /** Used only when the cloud vault has a different master password. */
  cloudPassword?: string;
}

const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (hex: string) => new Uint8Array(Buffer.from(hex, 'hex'));
const failed = (status: SyncStatus, result: SyncResult): SyncResult => ({ ...result, status });

async function snapshot(ciphertext: string, ctx: EnvelopeContext, wrapKey: CryptoKey, password: string): Promise<FolderSnapshot | null> {
  const item = await openItem(wrapKey, ctx, ciphertext);
  const plain = await decrypt(item.token, password);
  return { name: item.name, deleted: item.deleted, logins: parsePlaintext(plain).logins };
}

export async function syncOnce(opts: SyncOptions): Promise<SyncResult> {
  const { device, api, deviceStore, stateStore, storage, master } = opts;
  const password = opts.cloudPassword ?? master;
  const vaultBytes = fromHex(device.vaultId);
  const ctx = (fileId: string, revision: number): EnvelopeContext => ({
    vaultId: vaultBytes, fileId: fromHex(fileId), revision,
  });
  const result: SyncResult = { status: 'ok', synced: 0, conflicts: 0, skipped: 0 };

  let cloud: Array<{ id: string; revision: number }>;
  try {
    cloud = await api.listFiles(device.token);
  } catch (error) {
    const unauthorized = await handleSyncError(error, deviceStore);
    return failed(unauthorized ? 'unauthorized' : 'offline', result);
  }

  const stored = await stateStore.get(device.vaultId);
  const state = stored ?? emptyState();
  const localFiles = (await storage.list('files')).filter((r) => !r.name.startsWith('.'));
  if (!stored && localFiles.length) await backupLocalFiles(storage);

  for (const file of cloud) {
    const seen = state.files[file.id];
    if (seen && file.revision < seen.revision) { result.skipped++; continue; }
    let remote: FolderSnapshot | null = null;
    let remoteName = '';
    try {
      const version = await api.downloadFile(device.token, file.id, file.revision);
      if (!version?.ciphertext) { result.skipped++; continue; }
      const item = await openItem(device.wrapKey, ctx(file.id, file.revision), version.ciphertext);
      remoteName = item.name;
      remote = await snapshot(version.ciphertext, ctx(file.id, file.revision), device.wrapKey, password);
    } catch (error) {
      if (error instanceof WrongPassword) return failed('needs-password', result);
      result.skipped++;
      continue;
    }
    if (!remote) { result.skipped++; continue; }

    let base: FolderSnapshot | null = null;
    if (seen) {
      try { base = await snapshot(seen.ciphertext, ctx(file.id, seen.revision), device.wrapKey, password); }
      catch { base = null; }
    }

    const localName = base?.name ?? seen?.localName ?? remoteName;
    const localRec = localFiles.find((r) => r.name === localName);
    let local: FolderSnapshot = { name: remoteName, logins: [], deleted: false };
    if (localRec) {
      try {
        local = { name: localRec.name, deleted: false, logins: parsePlaintext(await decrypt(localRec.token, master)).logins };
      } catch (error) {
        if (error instanceof WrongPassword) return failed('needs-password', result);
        result.skipped++;
        continue;
      }
    }

    const merged = mergeFolder(local, remote, base);
    const inner = await encrypt(serialize(merged.logins), master, { enforcePolicy: false });
    const revision = file.revision + 1;
    const envelope = await sealItem(device.wrapKey, ctx(file.id, revision), {
      name: merged.name, token: inner, deleted: merged.deleted,
    });
    try {
      await api.uploadFiles(device.token, [{ fileId: file.id, baseRevision: file.revision, ciphertext: envelope, deleted: merged.deleted }]);
    } catch (error) {
      const unauthorized = await handleSyncError(error, deviceStore);
      if (unauthorized) return failed('unauthorized', result);
      result.skipped++;
      continue;
    }

    const target = merged.deleted ? merged.name : localRec?.name ?? merged.name;
    if (merged.deleted) {
      if (localRec) await storage.commit([
        { t: 'del', area: 'files', name: localRec.name },
        { t: 'put', area: 'trash', rec: { name: target, token: inner, mtime: Date.now() } },
      ]);
    } else {
      const ops: Op[] = [];
      if (localRec && localRec.name !== merged.name) ops.push({ t: 'del', area: 'files', name: localRec.name });
      ops.push({ t: 'put', area: 'files', rec: { name: merged.name, token: inner, mtime: Date.now() } });
      await storage.commit(ops);
    }
    acceptRevision(state, file.id, revision, envelope, merged.name);
    result.synced++;
    result.conflicts += merged.conflicts.length + (merged.folderConflict ? 1 : 0);
  }

  const knownNames = new Set(Object.values(state.files).map((f) => f.localName).filter((n): n is string => !!n));
  for (const rec of localFiles) {
    if (knownNames.has(rec.name)) continue;
    try {
      const logins: Login[] = parsePlaintext(await decrypt(rec.token, master)).logins;
      const fileId = toHex(randomFileId());
      const inner = await encrypt(serialize(logins), master, { enforcePolicy: false });
      const envelope = await sealItem(device.wrapKey, ctx(fileId, 1), { name: rec.name, token: inner, deleted: false });
      await api.uploadFiles(device.token, [{ fileId, baseRevision: 0, ciphertext: envelope, deleted: false }]);
      acceptRevision(state, fileId, 1, envelope, rec.name);
      result.synced++;
    } catch (error) {
      if (error instanceof WrongPassword) return failed('needs-password', result);
      result.skipped++;
    }
  }

  await stateStore.put(device.vaultId, state);
  return result;
}
