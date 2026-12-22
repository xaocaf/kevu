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
  /** The device that asked for the list. */
  current?: boolean;
}

export interface CloudFileInfo {
  id: string;
  revision: number;
  updatedAt: string;
}

export interface CloudFileVersion {
  revision: number;
  ciphertext: string;
  deleted: boolean;
}

export interface CloudUpload {
  fileId: string;
  baseRevision: number;
  ciphertext: string;
  deleted: boolean;
}

export interface SyncApi {
  createVault(vaultId: string, accessSecret: string): Promise<void>;
  joinVault(vaultId: string, accessSecret: string): Promise<string>;
  listDevices(token: string): Promise<DeviceInfo[]>;
  revokeDevice(token: string, deviceId: string): Promise<void>;
  listFiles(token: string): Promise<CloudFileInfo[]>;
  downloadFile(token: string, fileId: string, revision: number): Promise<CloudFileVersion>;
  uploadFiles(token: string, files: CloudUpload[]): Promise<Record<string, number>>;
  purgeHistory(token: string, vaultId: string, accessSecret: string): Promise<void>;
  deleteVault(token: string, vaultId: string, accessSecret: string): Promise<void>;
}

export class HttpSyncApi implements SyncApi {
  constructor(private readonly base = '') {}

  private async post(path: string, body: unknown, token?: string): Promise<Record<string, unknown>> {
    const res = await fetch(`${this.base}${path}`, {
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

  async listFiles(token: string): Promise<CloudFileInfo[]> {
    const data = await this.post('/api/file/list', {}, token);
    if (!Array.isArray(data['files'])) throw new SyncApiError(500, 'Request failed.');
    return data['files'] as CloudFileInfo[];
  }

  async downloadFile(token: string, fileId: string, revision: number): Promise<CloudFileVersion> {
    return await this.post('/api/file/download', { fileId, revision }, token) as unknown as CloudFileVersion;
  }

  async uploadFiles(token: string, files: CloudUpload[]): Promise<Record<string, number>> {
    if (files.length === 1) {
      const data = await this.post('/api/file/upload', files[0]!, token);
      return data['revisions'] as Record<string, number>;
    }
    const data = await this.post('/api/file/batch', { files }, token);
    return data['revisions'] as Record<string, number>;
  }

  async purgeHistory(token: string, vaultId: string, accessSecret: string): Promise<void> {
    await this.post('/api/vault/purge', { vaultId, accessSecret }, token);
  }

  async deleteVault(token: string, vaultId: string, accessSecret: string): Promise<void> {
    await this.post('/api/vault/delete', { vaultId, accessSecret }, token);
  }
}
