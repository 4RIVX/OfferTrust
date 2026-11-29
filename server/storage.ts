import fs from 'node:fs';
import path from 'node:path';

export interface PrivateDocumentStorageAdapter {
  readonly driverName: 'local' | 'gcs';
  putPrivateObject(storageKey: string, data: Buffer): Promise<void>;
  getPrivateObject(storageKey: string): Promise<Buffer | null>;
  exists(storageKey: string): Promise<boolean>;
}

function validateStorageKey(storageKey: string): string {
  const clean = storageKey.replace(/[^a-zA-Z0-9._-]/g, '');
  if (!clean || clean.includes('..') || clean !== storageKey) {
    throw new Error('Invalid storage key format.');
  }
  return clean;
}

export class LocalPrivateStorageAdapter implements PrivateDocumentStorageAdapter {
  readonly driverName = 'local' as const;
  private readonly baseDir: string;

  constructor(baseDir: string = path.resolve(process.cwd(), '.private_vault')) {
    this.baseDir = path.resolve(baseDir);
    fs.mkdirSync(this.baseDir, { recursive: true });
  }

  private resolveSafePath(storageKey: string): string {
    const safeKey = validateStorageKey(storageKey);
    const resolved = path.resolve(this.baseDir, safeKey);
    if (!resolved.startsWith(this.baseDir + path.sep)) {
      throw new Error('Storage path traversal blocked.');
    }
    return resolved;
  }

  async putPrivateObject(storageKey: string, data: Buffer): Promise<void> {
    const targetPath = this.resolveSafePath(storageKey);
    await fs.promises.writeFile(targetPath, data, { mode: 0o600 });
  }

  async getPrivateObject(storageKey: string): Promise<Buffer | null> {
    const targetPath = this.resolveSafePath(storageKey);
    try {
      return await fs.promises.readFile(targetPath);
    } catch {
      return null;
    }
  }

  async exists(storageKey: string): Promise<boolean> {
    const targetPath = this.resolveSafePath(storageKey);
    return fs.existsSync(targetPath);
  }
}

/**
 * Cloud Run / Google Cloud Storage Private Bucket Adapter.
 * Uses Workload Identity / Application Default Credentials (metadata server)
 * and never exposes public URLs (all access mediated through authenticated /api/documents/:id/download).
 */
export class GcsPrivateStorageAdapter implements PrivateDocumentStorageAdapter {
  readonly driverName = 'gcs' as const;
  private readonly bucketName: string;

  constructor(bucketName: string) {
    if (!bucketName.trim()) {
      throw new Error('GCS_BUCKET_NAME is required when STORAGE_DRIVER=gcs');
    }
    this.bucketName = bucketName.trim();
  }

  private async getAccessToken(): Promise<string> {
    const metadataUrl =
      'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';
    const res = await fetch(metadataUrl, {
      headers: { 'Metadata-Flavor': 'Google' },
    });
    if (!res.ok) {
      throw new Error('Unable to acquire GCP metadata access token for Cloud Storage.');
    }
    const json = (await res.json()) as { access_token?: string };
    if (!json.access_token) {
      throw new Error('GCP metadata response missing access_token.');
    }
    return json.access_token;
  }

  async putPrivateObject(storageKey: string, data: Buffer): Promise<void> {
    const safeKey = validateStorageKey(storageKey);
    const token = await this.getAccessToken();
    const uploadUrl = `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(this.bucketName)}/o?uploadType=media&name=${encodeURIComponent(`private-offers/${safeKey}`)}`;
    const res = await fetch(uploadUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/pdf',
      },
      body: new Uint8Array(data),
    });
    if (!res.ok) {
      throw new Error(`GCS upload failed with status ${res.status}`);
    }
  }

  async getPrivateObject(storageKey: string): Promise<Buffer | null> {
    const safeKey = validateStorageKey(storageKey);
    const token = await this.getAccessToken();
    const downloadUrl = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(this.bucketName)}/o/${encodeURIComponent(`private-offers/${safeKey}`)}?alt=media`;
    const res = await fetch(downloadUrl, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`GCS download failed with status ${res.status}`);
    }
    const arr = await res.arrayBuffer();
    return Buffer.from(arr);
  }

  async exists(storageKey: string): Promise<boolean> {
    const obj = await this.getPrivateObject(storageKey);
    return obj !== null;
  }
}

export function createStorageAdapter(): PrivateDocumentStorageAdapter {
  const driver = process.env.STORAGE_DRIVER?.trim().toLowerCase();
  const bucket = process.env.GCS_BUCKET_NAME?.trim();
  if (driver === 'gcs' && bucket) {
    return new GcsPrivateStorageAdapter(bucket);
  }
  return new LocalPrivateStorageAdapter();
}
