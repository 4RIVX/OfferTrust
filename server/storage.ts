import fs from 'node:fs';
import path from 'node:path';
import { Storage, type Bucket } from '@google-cloud/storage';
import { loadServerConfig, type ServerConfig } from './config.ts';

export class StorageUnavailableError extends Error {
  readonly code = 'STORAGE_UNAVAILABLE';

  constructor(message: string) {
    super(message);
    this.name = 'StorageUnavailableError';
  }
}

export interface StorageHealthReport {
  ok: boolean;
  driver: 'local' | 'gcs';
  bucketName?: string;
  uniformBucketLevelAccess?: boolean;
  publicAccessPrevention?: string;
  message?: string;
}

export interface PrivateDocumentStorageAdapter {
  readonly driverName: 'local' | 'gcs';
  putPrivateObject(storageKey: string, data: Buffer): Promise<void>;
  getPrivateObject(storageKey: string): Promise<Buffer | null>;
  exists(storageKey: string): Promise<boolean>;
  checkHealth(): Promise<StorageHealthReport>;
}

const SAFE_STORAGE_KEY_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,180}$/;

export function validateStorageKey(storageKey: string): string {
  const clean = storageKey.trim();
  if (
    !clean ||
    clean !== storageKey ||
    clean.includes('..') ||
    clean.includes('/') ||
    clean.includes('\\') ||
    !SAFE_STORAGE_KEY_REGEX.test(clean)
  ) {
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

  async checkHealth(): Promise<StorageHealthReport> {
    try {
      await fs.promises.access(this.baseDir, fs.constants.R_OK | fs.constants.W_OK);
      return {
        ok: true,
        driver: 'local',
        message: 'Local private vault directory accessible.',
      };
    } catch {
      return {
        ok: false,
        driver: 'local',
        message: 'Local private vault directory is not accessible.',
      };
    }
  }
}

export class InMemoryPrivateStorageAdapter implements PrivateDocumentStorageAdapter {
  readonly driverName = 'local' as const;
  private readonly objects = new Map<string, Buffer>();

  async putPrivateObject(storageKey: string, data: Buffer): Promise<void> {
    const safeKey = validateStorageKey(storageKey);
    this.objects.set(safeKey, Buffer.from(data));
  }

  async getPrivateObject(storageKey: string): Promise<Buffer | null> {
    const safeKey = validateStorageKey(storageKey);
    const item = this.objects.get(safeKey);
    return item ? Buffer.from(item) : null;
  }

  async exists(storageKey: string): Promise<boolean> {
    const safeKey = validateStorageKey(storageKey);
    return this.objects.has(safeKey);
  }

  async checkHealth(): Promise<StorageHealthReport> {
    return {
      ok: true,
      driver: 'local',
      message: 'In-memory private vault ready.',
    };
  }
}

/**
 * Cloud Run / Google Cloud Storage Private Bucket Adapter.
 * Uses @google-cloud/storage with Workload Identity / Application Default Credentials
 * and never exposes public URLs (all access mediated through authenticated /api/documents/:id/download).
 */
export class GcsPrivateStorageAdapter implements PrivateDocumentStorageAdapter {
  readonly driverName = 'gcs' as const;
  private readonly bucketName: string;
  private readonly bucket: Bucket;

  constructor(bucketName: string, bucketOverride?: Bucket) {
    if (!bucketName || !bucketName.trim()) {
      throw new Error('GCS_BUCKET_NAME is required when STORAGE_DRIVER=gcs.');
    }
    this.bucketName = bucketName.trim();
    if (bucketOverride) {
      this.bucket = bucketOverride;
    } else {
      const storage = new Storage();
      this.bucket = storage.bucket(this.bucketName);
    }
  }

  private getObjectName(storageKey: string): string {
    const safeKey = validateStorageKey(storageKey);
    return `private-offers/${safeKey}`;
  }

  async putPrivateObject(storageKey: string, data: Buffer): Promise<void> {
    const objectName = this.getObjectName(storageKey);
    const file = this.bucket.file(objectName);
    try {
      await file.save(data, {
        resumable: false,
        contentType: 'application/pdf',
        metadata: {
          contentType: 'application/pdf',
          cacheControl: 'no-store',
        },
      });
    } catch (err) {
      throw new StorageUnavailableError(
        `Private document upload to Cloud Storage failed: ${err instanceof Error ? err.message : 'unknown error'}`,
      );
    }
  }

  async getPrivateObject(storageKey: string): Promise<Buffer | null> {
    const objectName = this.getObjectName(storageKey);
    const file = this.bucket.file(objectName);
    try {
      const [exists] = await file.exists();
      if (!exists) return null;
      const [contents] = await file.download();
      return Buffer.isBuffer(contents) ? contents : Buffer.from(contents);
    } catch (err) {
      const statusCode =
        err && typeof err === 'object' && 'code' in err
          ? (err as { code?: unknown }).code
          : undefined;
      if (statusCode === 404) {
        return null;
      }
      throw new StorageUnavailableError(
        `Private document retrieval from Cloud Storage failed: ${err instanceof Error ? err.message : 'unknown error'}`,
      );
    }
  }

  async exists(storageKey: string): Promise<boolean> {
    const objectName = this.getObjectName(storageKey);
    try {
      const [exists] = await this.bucket.file(objectName).exists();
      return Boolean(exists);
    } catch (err) {
      throw new StorageUnavailableError(
        `Cloud Storage existence check failed: ${err instanceof Error ? err.message : 'unknown error'}`,
      );
    }
  }

  async checkHealth(): Promise<StorageHealthReport> {
    try {
      const [exists] = await this.bucket.exists();
      if (!exists) {
        return {
          ok: false,
          driver: 'gcs',
          bucketName: this.bucketName,
          message: `Configured GCS bucket "${this.bucketName}" does not exist or is unreachable.`,
        };
      }
      const [metadata] = await this.bucket.getMetadata();
      const iamConfig = (metadata?.iamConfiguration || {}) as {
        uniformBucketLevelAccess?: { enabled?: boolean };
        publicAccessPrevention?: string;
      };
      const uniform = Boolean(iamConfig.uniformBucketLevelAccess?.enabled);
      const pap = iamConfig.publicAccessPrevention || 'unspecified';
      const warningParts: string[] = [];
      if (!uniform) {
        warningParts.push('Uniform bucket-level access is not enabled');
      }
      if (pap !== 'enforced') {
        warningParts.push('Public access prevention is not enforced');
      }
      const securityOk = uniform && pap === 'enforced';
      return {
        ok: securityOk,
        driver: 'gcs',
        bucketName: this.bucketName,
        uniformBucketLevelAccess: uniform,
        publicAccessPrevention: pap,
        message: securityOk
          ? 'Private GCS bucket verified (uniform access & public access prevention enforced).'
          : `Bucket reachable but security controls are missing: ${warningParts.join('; ')}. Enable uniform bucket-level access and public access prevention.`,
      };
    } catch (err) {
      return {
        ok: false,
        driver: 'gcs',
        bucketName: this.bucketName,
        message: `GCS bucket health check failed: ${err instanceof Error ? err.message : 'permission or network error'}`,
      };
    }
  }
}

export function createStorageAdapter(configOverride?: ServerConfig): PrivateDocumentStorageAdapter {
  const config = configOverride ?? loadServerConfig();
  if (config.storageDriver === 'gcs') {
    if (!config.gcsBucketName) {
      throw new Error(
        'Invalid configuration: GCS_BUCKET_NAME is required when STORAGE_DRIVER=gcs.',
      );
    }
    return new GcsPrivateStorageAdapter(config.gcsBucketName);
  }
  return new LocalPrivateStorageAdapter();
}
