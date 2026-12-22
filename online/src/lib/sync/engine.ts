/** Offline-first sync loop. A failed/empty/undecryptable download never
 *  overwrites or deletes local data. */

import { decrypt, encrypt } from '../../crypto/vault';
import { WrongPassword } from '../../crypto/errors';
import type { KdfParams } from '../../crypto/kdf';
import { parsePlaintext, serialize } from '../../core/store';
import { commitToStorage, type FileRec, type LocalChange, type Op, type Storage } from '../../core/storage';
import type { Login } from '../../core/types';
import { SyncApiError, type SyncApi } from './api';
import type { DeviceRecord, DeviceStore } from './deviceStore';
import { handleSyncError } from './devices';
import { openItem, randomFileId, sealItem, type EnvelopeContext, type SyncItem } from '../crypto/envelope';
import { mergeFolder, sameLogins, type FolderSnapshot } from './merge';
import { acceptRevision, backupLocalFiles, emptyState, type SyncState, type SyncStateStore } from './state';

export type SyncStatus = 'ok' | 'offline' | 'unauthorized' | 'needs-password';

export interface SyncResult {
  status: SyncStatus;
  /** Folders that are now the same here and in the cloud. */
  synced: number;
  conflicts: number;
  /** Cloud or local folders that could not be synced this time. */
  skipped: number;
  /** Local folders with their own password; they stay on this device. */
  ownPassword: number;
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
  /** Applies a local change, or returns false if the files changed meanwhile.
   *  The app passes the backend's queue so an open vault stays up to date. */
  commit?: (change: LocalChange) => Promise<boolean>;
  params?: Partial<KdfParams>;
}

interface Opened {
  logins: Login[];
  kevu: boolean;
  /** Opened with the cloud password instead of this device's master. */
  foreign: boolean;
}

const MAX_PASSES = 3;
const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (hex: string) => new Uint8Array(Buffer.from(hex, 'hex'));

function freeName(taken: Set<string>, stem: string): string {
  let name = stem;
  for (let n = 2; taken.has(name); n++) name = `${stem} (${n})`;
  return name;
}

const localFiles = async (storage: Storage): Promise<Map<string, FileRec>> =>
  new Map((await storage.list('files')).filter((r) => !r.name.startsWith('.')).map((r) => [r.name, r]));

const trackedNames = (state: SyncState): Set<string> =>
  new Set(Object.values(state.files).map((f) => f.localName).filter((n): n is string => !!n));

export async function syncOnce(opts: SyncOptions): Promise<SyncResult> {
  let conflicts = 0;
  for (let n = 1; ; n++) {
    const { result, retry } = await syncPass(opts);
    conflicts += result.conflicts;
    if (!retry || n === MAX_PASSES || result.status !== 'ok') return { ...result, conflicts };
  }
}

async function syncPass(opts: SyncOptions): Promise<{ result: SyncResult; retry: boolean }> {
  const { device, api, deviceStore, stateStore, storage, master, cloudPassword, params } = opts;
  const commit = opts.commit ?? ((change: LocalChange) => commitToStorage(storage, change));
  const vaultBytes = fromHex(device.vaultId);
  const ctx = (fileId: string, revision: number): EnvelopeContext => ({
    vaultId: vaultBytes, fileId: fromHex(fileId), revision,
  });
  const result: SyncResult = { status: 'ok', synced: 0, conflicts: 0, skipped: 0, ownPassword: 0 };
  let retry = false;
  const done = (status: SyncStatus) => ({ result: { ...result, status }, retry });

  const cache = new Map<string, Opened>();
  const open = async (token: string): Promise<Opened> => {
    const hit = cache.get(token);
    if (hit) return hit;
    let plain: string;
    let foreign = false;
    try {
      plain = await decrypt(token, master);
    } catch (error) {
      if (!(error instanceof WrongPassword) || !cloudPassword) throw error;
      plain = await decrypt(token, cloudPassword);
      foreign = true;
    }
    const parsed = parsePlaintext(plain);
    const opened = { logins: parsed.logins, kevu: parsed.kind === 'kevu', foreign };
    cache.set(token, opened);
    return opened;
  };
  const close = async (logins: Login[], password: string): Promise<string> => {
    const token = await encrypt(serialize(logins), password, { enforcePolicy: false, params });
    cache.set(token, { logins, kevu: true, foreign: password !== master });
    return token;
  };

  let cloud: Array<{ id: string; revision: number }>;
  try {
    cloud = await api.listFiles(device.token);
  } catch (error) {
    return done(await handleSyncError(error, deviceStore) ? 'unauthorized' : 'offline');
  }

  const stored = await stateStore.get(device.vaultId);
  const state = stored ?? emptyState();
  if (!stored && (await localFiles(storage)).size) await backupLocalFiles(storage);

  /** Saved after every folder, so an interrupted sync keeps what it finished. */
  const remember = async (fileId: string, revision: number, ciphertext: string, localName?: string): Promise<void> => {
    acceptRevision(state, fileId, revision, ciphertext, localName);
    await stateStore.put(device.vaultId, state);
  };
  /** Local names whose cloud file is known but unfinished: never upload them as new files. */
  const held = new Set<string>();

  // Known files first, so renames free their old names before new files need one.
  const ordered = [...cloud].sort((x, y) => Number(!state.files[x.id]) - Number(!state.files[y.id]));
  for (const file of ordered) {
    const seen = state.files[file.id];
    if (seen && file.revision < seen.revision) { result.skipped++; continue; }

    let baseItem: SyncItem | null = null;
    if (seen) {
      try { baseItem = await openItem(device.wrapKey, ctx(file.id, seen.revision), seen.ciphertext); }
      catch { baseItem = null; }
    }

    let remoteItem: SyncItem;
    let remoteCipher: string;
    if (seen && baseItem && file.revision === seen.revision) {
      remoteItem = baseItem;
      remoteCipher = seen.ciphertext;
    } else {
      try {
        const version = await api.downloadFile(device.token, file.id, file.revision);
        if (!version?.ciphertext) { result.skipped++; continue; }
        remoteCipher = version.ciphertext;
        remoteItem = await openItem(device.wrapKey, ctx(file.id, file.revision), remoteCipher);
      } catch (error) {
        if (await handleSyncError(error, deviceStore)) return done('unauthorized');
        result.skipped++;
        continue;
      }
    }

    const locals = await localFiles(storage);
    const trackedName = baseItem?.deleted ? undefined : seen?.localName;

    // Deleted in the cloud and not present here as this file: nothing to do locally.
    if (remoteItem.deleted && !trackedName) {
      await remember(file.id, file.revision, remoteCipher);
      continue;
    }

    let localRec = trackedName ? locals.get(trackedName) : undefined;
    if (localRec && remoteItem === baseItem && localRec.name === baseItem.name && localRec.token === baseItem.token) {
      result.synced++;
      continue;
    }

    let remote: FolderSnapshot;
    let remoteOpened: Opened;
    try {
      remoteOpened = await open(remoteItem.token);
      remote = { name: remoteItem.name, deleted: remoteItem.deleted, logins: remoteOpened.logins };
    } catch (error) {
      if (error instanceof WrongPassword) return done('needs-password');
      held.add(trackedName ?? remoteItem.name);
      result.skipped++;
      continue;
    }

    let base: FolderSnapshot | null = null;
    if (trackedName && baseItem) {
      try { base = { name: baseItem.name, deleted: false, logins: (await open(baseItem.token)).logins }; }
      catch { base = null; }
    }

    if (!localRec) {
      const tracked = trackedNames(state);
      if (!trackedName) {
        const sameName = locals.get(remoteItem.name);
        if (sameName && !tracked.has(sameName.name)) localRec = sameName;
      } else if (base && baseItem) {
        // The local folder is gone: it was either renamed or deleted here.
        const untracked = [...locals.values()].filter((r) => !tracked.has(r.name));
        localRec = untracked.find((r) => r.token === baseItem.token);
        const ids = base.logins.map((l) => l.id);
        for (const rec of localRec || !ids.length ? [] : untracked) {
          const has = await open(rec.token).then((o) => new Set(o.logins.map((l) => l.id)), () => null);
          if (has && ids.every((id) => has.has(id))) { localRec = rec; break; }
        }
      }
    }

    let local: FolderSnapshot;
    let localOpened: Opened | null = null;
    if (localRec) {
      try {
        localOpened = await open(localRec.token);
        local = { name: localRec.name, deleted: false, logins: localOpened.logins };
      } catch {
        held.add(localRec.name);
        result.skipped++;
        continue;
      }
    } else if (base) {
      local = { ...base, deleted: true };
    } else {
      local = { name: remote.name, logins: [], deleted: false };
    }

    const merged = mergeFolder(local, remote, base);
    if (!merged.deleted) {
      const taken = new Set(locals.keys());
      if (localRec) taken.delete(localRec.name);
      merged.name = freeName(taken, merged.name);
    }

    // The cloud copy keeps the password it already uses; the local copy uses this device's master.
    const asRemote = sameLogins(merged.logins, remote.logins);
    const asLocal = !!localRec && !!localOpened?.kevu && !localOpened.foreign && sameLogins(merged.logins, localOpened.logins);
    let cloudToken = remoteItem.token;
    if (!asRemote) {
      cloudToken = asLocal && !remoteOpened.foreign
        ? localRec!.token
        : await close(merged.logins, remoteOpened.foreign ? cloudPassword! : master);
    }

    let revision = file.revision;
    let envelope = remoteCipher;
    if (!asRemote || merged.name !== remote.name || merged.deleted !== remote.deleted) {
      revision++;
      envelope = await sealItem(device.wrapKey, ctx(file.id, revision), {
        name: merged.name, token: cloudToken, deleted: merged.deleted,
      });
      try {
        await api.uploadFiles(device.token, [{ fileId: file.id, baseRevision: file.revision, ciphertext: envelope, deleted: merged.deleted }]);
      } catch (error) {
        if (await handleSyncError(error, deviceStore)) return done('unauthorized');
        if (error instanceof SyncApiError && error.status === 409) retry = true;
        held.add(localRec?.name ?? merged.name);
        result.skipped++;
        continue;
      }
    }

    const ops: Op[] = [];
    const change: LocalChange = { expect: localRec ? [{ name: localRec.name, token: localRec.token }] : [], ops, loaded: [] };
    if (merged.deleted) {
      if (localRec) {
        const trash = freeName(new Set((await storage.list('trash')).map((r) => r.name)), localRec.name);
        ops.push({ t: 'del', area: 'files', name: localRec.name },
          { t: 'put', area: 'trash', rec: { name: trash, token: localRec.token, mtime: Date.now() } });
        change.loaded.push({ name: localRec.name, logins: null });
      }
    } else {
      const token = !remoteOpened.foreign ? cloudToken : asLocal ? localRec!.token : await close(merged.logins, master);
      if (localRec?.name !== merged.name) {
        change.expect.push({ name: merged.name, token: null });
        if (localRec) {
          ops.push({ t: 'del', area: 'files', name: localRec.name });
          change.loaded.push({ name: localRec.name, logins: null });
        }
      }
      if (localRec?.name !== merged.name || localRec.token !== token) {
        ops.push({ t: 'put', area: 'files', rec: { name: merged.name, token, mtime: Date.now() } });
        change.loaded.push({ name: merged.name, logins: merged.logins });
      }
    }
    if (ops.length && !(await commit(change))) {
      // Edited here while syncing. The cloud has the merge; merge again with the newer local copy.
      retry = true;
      held.add(localRec?.name ?? merged.name);
      result.skipped++;
      continue;
    }
    await remember(file.id, revision, envelope, merged.deleted ? undefined : merged.name);
    result.synced++;
    result.conflicts += merged.conflicts.length + (merged.folderConflict ? 1 : 0);
  }

  const tracked = trackedNames(state);
  for (const rec of (await localFiles(storage)).values()) {
    if (tracked.has(rec.name) || held.has(rec.name)) continue;
    try {
      const opened = await open(rec.token);
      if (opened.foreign) { result.ownPassword++; continue; }
      let token = rec.token;
      if (!opened.kevu) {
        // Imported text gets stable login ids before it is shared.
        token = await close(opened.logins, master);
        const ok = await commit({
          expect: [{ name: rec.name, token: rec.token }],
          ops: [{ t: 'put', area: 'files', rec: { name: rec.name, token, mtime: Date.now() } }],
          loaded: [{ name: rec.name, logins: opened.logins }],
        });
        if (!ok) { retry = true; result.skipped++; continue; }
      }
      const fileId = toHex(randomFileId());
      const cloudToken = cloudPassword && cloudPassword !== master ? await close(opened.logins, cloudPassword) : token;
      const envelope = await sealItem(device.wrapKey, ctx(fileId, 1), { name: rec.name, token: cloudToken, deleted: false });
      await api.uploadFiles(device.token, [{ fileId, baseRevision: 0, ciphertext: envelope, deleted: false }]);
      await remember(fileId, 1, envelope, rec.name);
      result.synced++;
    } catch (error) {
      if (error instanceof WrongPassword) { result.ownPassword++; continue; }
      if (await handleSyncError(error, deviceStore)) return done('unauthorized');
      result.skipped++;
    }
  }

  await stateStore.put(device.vaultId, state);
  return done('ok');
}
