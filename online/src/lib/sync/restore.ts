/** Restore a vault onto an empty device from its sync phrase. The phrase opens the
 *  cloud files; the master password must still open what is inside them. */

import { decrypt } from '../../crypto/vault';
import { freeName, type Storage } from '../../core/storage';
import { openItem } from '../crypto/envelope';
import type { SyncApi } from './api';
import type { DeviceRecord, DeviceStore } from './deviceStore';
import { acceptRevision, emptyState, type SyncStateStore } from './state';

const fromHex = (hex: string) => new Uint8Array(Buffer.from(hex, 'hex'));

export interface CloudFile {
  fileId: string;
  revision: number;
  ciphertext: string;
  name: string;
  token: string;
  deleted: boolean;
}

export interface CloudCopy {
  files: CloudFile[];
  /** Files that arrived damaged. Later syncs try them again. */
  damaged: number;
}

/** Downloads everything before anything is written. A network failure throws. */
export async function downloadVault(api: SyncApi, device: DeviceRecord): Promise<CloudCopy> {
  const out: CloudCopy = { files: [], damaged: 0 };
  for (const file of await api.listFiles(device.token)) {
    const version = await api.downloadFile(device.token, file.id, file.revision);
    try {
      const item = await openItem(device.wrapKey, {
        vaultId: fromHex(device.vaultId), fileId: fromHex(file.id), revision: file.revision,
      }, version.ciphertext);
      out.files.push({ fileId: file.id, revision: file.revision, ciphertext: version.ciphertext, ...item });
    } catch {
      out.damaged++;
    }
  }
  return out;
}

export interface RestoreOptions {
  copy: CloudCopy;
  device: DeviceRecord;
  deviceStore: DeviceStore;
  stateStore: SyncStateStore;
  storage: Storage;
}

/** Writes nothing unless the password opens at least one folder. */
export async function restoreVault(opts: RestoreOptions, password: string): Promise<boolean> {
  const live = opts.copy.files.filter((f) => !f.deleted);
  let opened = false;
  for (const file of live) {
    opened = await decrypt(file.token, password).then(() => true, () => false);
    if (opened) break;
  }
  if (!opened) return false;
  await connectRestored(opts);
  return true;
}

/** Stores the downloaded folders and connects the device last, so an interruption
 *  leaves either nothing or a complete vault. */
export async function connectRestored({ copy, device, deviceStore, stateStore, storage }: RestoreOptions): Promise<void> {
  const taken = new Set((await storage.list('files')).map((r) => r.name));
  const state = emptyState();
  const recs = [];
  for (const file of copy.files) {
    let localName: string | undefined;
    if (!file.deleted) {
      localName = freeName(taken, file.name);
      taken.add(localName);
      recs.push({ name: localName, token: file.token, mtime: Date.now() });
    }
    acceptRevision(state, file.fileId, file.revision, file.ciphertext, localName);
  }
  await storage.commit(recs.map((rec) => ({ t: 'put' as const, area: 'files' as const, rec })));
  await stateStore.put(device.vaultId, state);
  await deviceStore.put(device);
}
