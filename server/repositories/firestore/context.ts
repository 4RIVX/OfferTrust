import type { Firestore } from 'firebase-admin/firestore';
import { sanitizeText } from '../../security.ts';
import { DatabaseUnavailableError, RepositoryHttpError } from '../types.ts';

export interface FirestoreRepositoryContext {
  db: Firestore;
  col(name: string): FirebaseFirestore.CollectionReference;
  stripUndefined<T>(value: T): T;
  isProductionRecord<T extends { isDemo?: boolean }>(docData: T): T;
  isDemoMarked(docData: unknown): boolean;
  mapFirestoreError(err: unknown, context: string): never;
  sanitizeText(value: string): string;
}

export function createFirestoreRepositoryContext(db: Firestore): FirestoreRepositoryContext {
  return {
    db,
    col: (name) => db.collection(name),
    stripUndefined,
    isProductionRecord,
    isDemoMarked,
    mapFirestoreError,
    sanitizeText,
  };
}

export function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefined(v);
      }
    }
    return out as T;
  }
  return value;
}

export function isProductionRecord<T extends { isDemo?: boolean }>(docData: T): T {
  const { isDemo: _ignored, ...rest } = docData as T & { isDemo?: boolean };
  return { ...(rest as T), isDemo: false };
}

export function isDemoMarked(docData: unknown): boolean {
  return Boolean(
    docData && typeof docData === 'object' && (docData as { isDemo?: unknown }).isDemo === true,
  );
}

export function mapFirestoreError(err: unknown, context: string): never {
  if (err instanceof RepositoryHttpError || err instanceof DatabaseUnavailableError) {
    throw err;
  }
  const msg = err instanceof Error ? err.message : String(err);
  throw new DatabaseUnavailableError(`Firestore operation failed (${context}): ${msg}`);
}
