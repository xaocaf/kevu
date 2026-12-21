import { syncPhraseToBytes } from '../crypto/syncPhrase';
import { deriveSyncKeys, type SyncKeys } from '../crypto/syncKdf';
import type { SyncApi } from './api';
import type { DeviceRecord, DeviceStore } from './deviceStore';

const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

async function keysFromPhrase(phrase: string): Promise<SyncKeys> {
  const ikm = syncPhraseToBytes(phrase);
  try {
    return await deriveSyncKeys(ikm);
  } finally {
    ikm.fill(0);
  }
}

export interface ConnectedDevice {
  vaultId: string;
  token: string;
}

/** Create a new cloud vault from a phrase. The phrase is never sent anywhere. */
export async function createVaultOnDevice(phrase: string, api: SyncApi, store: DeviceStore): Promise<ConnectedDevice> {
  const keys = await keysFromPhrase(phrase);
  const vaultId = toHex(keys.vaultId);
  const accessSecret = toHex(keys.accessSecret);
  try {
    await api.createVault(vaultId, accessSecret);
    const token = await api.joinVault(vaultId, accessSecret);
    const record: DeviceRecord = { vaultId, token, wrapKey: keys.wrapKey };
    await store.put(record);
    return { vaultId, token };
  } finally {
    keys.accessSecret.fill(0);
  }
}

/** Join an existing cloud vault. Nothing is stored locally if the phrase is wrong. */
export async function joinVaultOnDevice(phrase: string, api: SyncApi, store: DeviceStore): Promise<ConnectedDevice> {
  const keys = await keysFromPhrase(phrase);
  const vaultId = toHex(keys.vaultId);
  const accessSecret = toHex(keys.accessSecret);
  try {
    const token = await api.joinVault(vaultId, accessSecret);
    const record: DeviceRecord = { vaultId, token, wrapKey: keys.wrapKey };
    await store.put(record);
    return { vaultId, token };
  } finally {
    keys.accessSecret.fill(0);
  }
}

/** A 401 means this device was revoked or the vault is gone. Only the session is
 *  dropped; the encrypted local vault files are left untouched. */
export async function forgetDevice(store: DeviceStore): Promise<void> {
  await store.clear();
}
