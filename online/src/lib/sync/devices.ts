import { SyncApiError, type DeviceInfo, type SyncApi } from './api';
import type { DeviceStore } from './deviceStore';
import { forgetDevice } from './session';

export function isUnauthorized(error: unknown): boolean {
  return error instanceof SyncApiError && error.status === 401;
}

/** A 401 drops only the device session; local encrypted vault files are untouched. */
export async function handleSyncError(error: unknown, store: DeviceStore): Promise<boolean> {
  if (!isUnauthorized(error)) return false;
  await forgetDevice(store);
  return true;
}

export async function listSyncDevices(store: DeviceStore, api: SyncApi): Promise<DeviceInfo[]> {
  const device = await store.get();
  if (!device) return [];
  try {
    return await api.listDevices(device.token);
  } catch (error) {
    await handleSyncError(error, store);
    throw error;
  }
}

export async function revokeSyncDevice(store: DeviceStore, api: SyncApi, deviceId: string): Promise<boolean> {
  const device = await store.get();
  if (!device) return false;
  try {
    await api.revokeDevice(device.token, deviceId);
    return true;
  } catch (error) {
    await handleSyncError(error, store);
    throw error;
  }
}
