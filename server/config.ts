import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_DEMO_SECRET = crypto.randomBytes(32).toString('hex');

export type DatabaseDriver = 'firestore' | 'memory';
export type StorageDriver = 'gcs' | 'local';

export interface FirebaseConfigSummary {
  projectId: string;
  firestoreDatabaseId: string;
}

export interface ServerConfig {
  nodeEnv: string;
  isProduction: boolean;
  isTest: boolean;
  port: number;
  databaseDriver: DatabaseDriver;
  storageDriver: StorageDriver;
  gcsBucketName: string;
  sessionSigningSecret: string;
  bootstrapAdminEmails: string[];
  allowedCorsOrigins: string[];
  appUrl: string;
  maxPdfUploadBytes: number;
  enableDemoMode: boolean;
  checkRevokedTokens: boolean;
  firebase: FirebaseConfigSummary;
}

const PLACEHOLDER_VALUES = new Set([
  '',
  'remixed-project-id',
  'remixed-firestore-database-id',
  'MY_APP_URL',
  'MY_GEMINI_API_KEY',
]);

export function loadFirebaseConfig(): FirebaseConfigSummary {
  let projectId = process.env.FIREBASE_PROJECT_ID?.trim() || '';
  let firestoreDatabaseId = process.env.FIRESTORE_DATABASE_ID?.trim() || '';

  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
        projectId?: string;
        firestoreDatabaseId?: string;
      };
      if (!projectId && parsed.projectId && !PLACEHOLDER_VALUES.has(parsed.projectId)) {
        projectId = parsed.projectId.trim();
      }
      if (
        !firestoreDatabaseId &&
        parsed.firestoreDatabaseId &&
        !PLACEHOLDER_VALUES.has(parsed.firestoreDatabaseId)
      ) {
        firestoreDatabaseId = parsed.firestoreDatabaseId.trim();
      }
    }
  } catch {
    // Handled by config validation
  }

  return {
    projectId: PLACEHOLDER_VALUES.has(projectId) ? '' : projectId,
    firestoreDatabaseId: PLACEHOLDER_VALUES.has(firestoreDatabaseId) ? '' : firestoreDatabaseId,
  };
}

function parseOrigins(rawList: string | undefined, appUrl: string): string[] {
  const candidates = [
    ...(rawList ? rawList.split(',') : []),
    appUrl,
  ]
    .map((v) => v.trim())
    .filter((v) => v.length > 0 && !PLACEHOLDER_VALUES.has(v));

  const normalized: string[] = [];
  for (const item of candidates) {
    if (item === '*') {
      normalized.push('*');
      continue;
    }
    try {
      const parsed = new URL(item);
      normalized.push(parsed.origin);
    } catch {
      normalized.push(item);
    }
  }
  return Array.from(new Set(normalized));
}

export function loadServerConfig(overrides?: {
  databaseDriver?: DatabaseDriver;
  storageDriver?: StorageDriver;
}): ServerConfig {
  const nodeEnv = (process.env.NODE_ENV || 'development').trim().toLowerCase();
  const isProduction = nodeEnv === 'production';
  const isTest = nodeEnv === 'test' || Boolean(process.env.VITEST);

  const envDbDriver = process.env.DATABASE_DRIVER?.trim().toLowerCase();
  const databaseDriver: DatabaseDriver =
    overrides?.databaseDriver ??
    (envDbDriver === 'memory'
      ? 'memory'
      : envDbDriver === 'firestore'
        ? 'firestore'
        : isTest
          ? 'memory'
          : 'firestore');

  const envStorageDriver = process.env.STORAGE_DRIVER?.trim().toLowerCase();
  const gcsBucketName = process.env.GCS_BUCKET_NAME?.trim() || '';
  const storageDriver: StorageDriver =
    overrides?.storageDriver ??
    (envStorageDriver === 'gcs'
      ? 'gcs'
      : envStorageDriver === 'local'
        ? 'local'
        : gcsBucketName
          ? 'gcs'
          : 'local');

  const appUrlRaw = process.env.APP_URL?.trim() || '';
  const appUrl = PLACEHOLDER_VALUES.has(appUrlRaw) ? '' : appUrlRaw;

  const bootstrapAdminEmails = (process.env.BOOTSTRAP_ADMIN_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

  const rawMaxBytes = Number(process.env.MAX_PDF_UPLOAD_BYTES || 5 * 1024 * 1024);
  const maxPdfUploadBytes =
    Number.isFinite(rawMaxBytes) && rawMaxBytes > 1024 ? rawMaxBytes : 5 * 1024 * 1024;

  const rawPort = Number(process.env.PORT || 3000);
  const port = isProduction && Number.isFinite(rawPort) && rawPort > 0 ? rawPort : 3000;

  const rawSessionSecret = process.env.SESSION_SIGNING_SECRET?.trim() || '';
  const sessionSigningSecret =
    rawSessionSecret.length > 0 ? rawSessionSecret : DEFAULT_DEMO_SECRET;

  return {
    nodeEnv,
    isProduction,
    isTest,
    port,
    databaseDriver,
    storageDriver,
    gcsBucketName,
    sessionSigningSecret,
    bootstrapAdminEmails,
    allowedCorsOrigins: parseOrigins(process.env.ALLOWED_CORS_ORIGINS, appUrl),
    appUrl,
    maxPdfUploadBytes,
    enableDemoMode: process.env.ENABLE_DEMO_MODE !== 'false',
    checkRevokedTokens: process.env.FIREBASE_CHECK_REVOKED_TOKENS === 'true',
    firebase: loadFirebaseConfig(),
  };
}

export function validateServerConfig(config: ServerConfig): void {
  if (config.storageDriver === 'gcs' && !config.gcsBucketName) {
    throw new Error(
      'Invalid configuration: GCS_BUCKET_NAME is required when STORAGE_DRIVER=gcs.',
    );
  }

  for (const email of config.bootstrapAdminEmails) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error(`Invalid BOOTSTRAP_ADMIN_EMAILS entry: "${email}".`);
    }
  }

  if (config.databaseDriver === 'firestore' && !config.firebase.projectId) {
    throw new Error(
      'Invalid configuration: Firebase projectId is missing or contains a placeholder in firebase-applet-config.json / FIREBASE_PROJECT_ID.',
    );
  }

  if (config.isProduction) {
    if (config.databaseDriver !== 'firestore') {
      throw new Error(
        'Insecure production configuration: DATABASE_DRIVER must be "firestore" in production.',
      );
    }

    if (
      config.storageDriver !== 'gcs' &&
      process.env.ALLOW_LOCAL_STORAGE_IN_PRODUCTION !== 'true'
    ) {
      if (process.env.STORAGE_DRIVER === 'gcs') {
        throw new Error(
          'Insecure production configuration: STORAGE_DRIVER=gcs with GCS_BUCKET_NAME is required in production.',
        );
      }
      console.warn(
        '[CONFIG ADVISORY] GCS_BUCKET_NAME not set. Using local private vault in production. Configure GCS_BUCKET_NAME in Cloud Run environment variables for scalable GCS document storage.',
      );
    }

    if (config.enableDemoMode) {
      if (config.sessionSigningSecret.length < 32) {
        throw new Error(
          'Insecure production configuration: SESSION_SIGNING_SECRET (minimum 32 characters) is required in production.',
        );
      }
    } else if (config.sessionSigningSecret && config.sessionSigningSecret.length < 32) {
      throw new Error(
        'Insecure production configuration: SESSION_SIGNING_SECRET must be at least 32 characters.',
      );
    }

    if (config.allowedCorsOrigins.includes('*')) {
      throw new Error(
        'Insecure production configuration: Wildcard "*" is not permitted in ALLOWED_CORS_ORIGINS.',
      );
    }
  }
}
