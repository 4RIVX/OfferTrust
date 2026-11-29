import type { AuditLog } from '../../../src/shared/types.ts';
import type { FirestoreRepositoryContext } from './context.ts';

export async function appendAuditLog(
  context: FirestoreRepositoryContext,
  audit: AuditLog,
): Promise<void> {
  try {
    const saved = context.stripUndefined({ ...audit, isDemo: false });
    await context.col('auditLogs').doc(saved.id).set(saved);
  } catch (err) {
    context.mapFirestoreError(err, 'appendAuditLog');
  }
}

export async function listAuditLogs(
  context: FirestoreRepositoryContext,
  options: {
    actorUid?: string;
    targetEntity?: string;
    limit?: number;
    offset?: number;
  },
): Promise<AuditLog[]> {
  try {
    let query: FirebaseFirestore.Query = context.col('auditLogs');
    if (options.actorUid) {
      query = query.where('actorUid', '==', options.actorUid);
    }
    if (options.targetEntity) {
      query = query.where('targetEntity', '==', options.targetEntity);
    }
    const snap = await query
      .orderBy('createdAt', 'desc')
      .offset(options.offset ?? 0)
      .limit(options.limit ?? 100)
      .get();

    return snap.docs
      .map((d) => d.data() as AuditLog)
      .filter((a) => !context.isDemoMarked(a))
      .map(context.isProductionRecord);
  } catch (err) {
    context.mapFirestoreError(err, 'listAuditLogs');
  }
}

export async function countAuditLogs(
  context: FirestoreRepositoryContext,
  options: { actorUid?: string; targetEntity?: string },
): Promise<number> {
  try {
    let query: FirebaseFirestore.Query = context.col('auditLogs');
    if (options.actorUid) {
      query = query.where('actorUid', '==', options.actorUid);
    }
    if (options.targetEntity) {
      query = query.where('targetEntity', '==', options.targetEntity);
    }
    const result = await query.count().get();
    return result.data().count;
  } catch (err) {
    context.mapFirestoreError(err, 'countAuditLogs');
  }
}
