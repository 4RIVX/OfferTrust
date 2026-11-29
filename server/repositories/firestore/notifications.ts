import type { NotificationItem } from '../../../src/shared/types.ts';
import type { FirestoreRepositoryContext } from './context.ts';

export async function listNotifications(
  context: FirestoreRepositoryContext,
  recipientUid: string,
): Promise<NotificationItem[]> {
  try {
    const snap = await context.col('notifications').where('recipientUid', '==', recipientUid).get();
    return snap.docs
      .map((d) => d.data() as NotificationItem)
      .filter((n) => !context.isDemoMarked(n))
      .map(context.isProductionRecord)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (err) {
    context.mapFirestoreError(err, 'listNotifications');
  }
}

export async function markNotificationRead(
  context: FirestoreRepositoryContext,
  notifId: string,
  recipientUid: string,
): Promise<NotificationItem | null> {
  try {
    return await context.db.runTransaction(async (tx) => {
      const ref = context.col('notifications').doc(notifId);
      const snap = await tx.get(ref);
      if (!snap.exists || context.isDemoMarked(snap.data())) return null;
      const notif = context.isProductionRecord(snap.data() as NotificationItem);
      if (notif.recipientUid !== recipientUid) return null;
      const updated = { ...notif, read: true };
      tx.update(ref, { read: true });
      return updated;
    });
  } catch (err) {
    context.mapFirestoreError(err, 'markNotificationRead');
  }
}
