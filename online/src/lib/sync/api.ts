/** Client for the sync API in worker/. Calls happen only when sync is on. */

export class SyncApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'SyncApiError';
  }
}

export interface DeviceInfo {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  revoked: boolean;
}

export interface SyncApi {
  createVault(vaultId: string, accessSecret: string): Promise<void>;
  joinVault(vaultId: string, accessSecret: string): Promise<string>;
  listDevices(token: string): Promise<DeviceInfo[]>;
  revokeDevice(token: string, deviceId: string): Promise<void>;
}

export class HttpSyncApi implements SyncApi {
  private async post(path: string, body: unknown, token?: string): Promise<Record<string, unknown>> {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new SyncApiError(res.status, typeof data['error'] === 'string' ? data['error'] : 'Request failed.');
    return data;
  }

  async createVault(vaultId: string, accessSecret: string): Promise<void> {
    await this.post('/api/vault/create', { vaultId, accessSecret });
  }

  async joinVault(vaultId: string, accessSecret: string): Promise<string> {
    const data = await this.post('/api/vault/join', { vaultId, accessSecret });
    if (typeof data['token'] !== 'string') throw new SyncApiError(500, 'Request failed.');
    return data['token'];
  }

  async listDevices(token: string): Promise<DeviceInfo[]> {
    const data = await this.post('/api/device/list', {}, token);
    if (!Array.isArray(data['devices'])) throw new SyncApiError(500, 'Request failed.');
    return data['devices'] as DeviceInfo[];
  }

  async revokeDevice(token: string, deviceId: string): Promise<void> {
    await this.post('/api/device/revoke', { deviceId }, token);
  }
}
