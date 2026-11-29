import type {
  AuditLog,
  ConsentRequest,
  NotificationItem,
  Offer,
} from '../../../src/shared/types.ts';
import type { ConsentRequestListFilter, OfferConsentGrant } from '../types.ts';
import { RepositoryHttpError } from '../types.ts';
import type { FirestoreRepositoryContext } from './context.ts';

export async function listConsentRequests(
  context: FirestoreRepositoryContext,
  filter?: ConsentRequestListFilter,
): Promise<ConsentRequest[]> {
  try {
    let items: ConsentRequest[];

    const loadByField = async (
      field: 'candidateUid' | 'organizationId' | 'requestingHrUid' | 'offerId',
      value: string,
    ) => {
      let query: FirebaseFirestore.Query = context.col('consentRequests').where(field, '==', value);
      if (filter?.limit !== undefined) {
        query = query.orderBy('createdAt', 'desc').limit(filter.limit);
      }
      const snap = await query.get();
      return snap.docs
        .map((d) => d.data() as ConsentRequest)
        .filter((c) => !context.isDemoMarked(c))
        .map(context.isProductionRecord);
    };

    if (filter?.candidateUid) {
      items = await loadByField('candidateUid', filter.candidateUid);
    } else if (filter?.offerId) {
      items = await loadByField('offerId', filter.offerId);
    } else if (filter?.organizationId && filter.requestingHrUid && filter.limit !== undefined) {
      const [organizationRequests, hrRequests] = await Promise.all([
        loadByField('organizationId', filter.organizationId),
        loadByField('requestingHrUid', filter.requestingHrUid),
      ]);
      items = Array.from(
        new Map(
          [...organizationRequests, ...hrRequests].map((request) => [request.id, request]),
        ).values(),
      );
    } else if (filter?.requestingHrUid && filter.limit !== undefined) {
      items = await loadByField('requestingHrUid', filter.requestingHrUid);
    } else {
      let query: FirebaseFirestore.Query = context.col('consentRequests');
      if (filter?.limit !== undefined) {
        query = query.orderBy('createdAt', 'desc').limit(filter.limit);
      }
      const snap = await query.get();
      items = snap.docs
        .map((d) => d.data() as ConsentRequest)
        .filter((c) => !context.isDemoMarked(c))
        .map(context.isProductionRecord);
    }

    if (filter?.organizationId && filter?.requestingHrUid) {
      items = items.filter(
        (c) =>
          c.organizationId === filter.organizationId ||
          c.requestingHrUid === filter.requestingHrUid,
      );
    } else if (filter?.requestingHrUid) {
      items = items.filter((c) => c.requestingHrUid === filter.requestingHrUid);
    }

    const sorted = items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return filter?.limit === undefined ? sorted : sorted.slice(0, filter.limit);
  } catch (err) {
    context.mapFirestoreError(err, 'listConsentRequests');
  }
}

export async function getConsentRequestById(
  context: FirestoreRepositoryContext,
  consentId: string,
): Promise<ConsentRequest | null> {
  try {
    const snap = await context.col('consentRequests').doc(consentId).get();
    if (!snap.exists || context.isDemoMarked(snap.data())) return null;
    return context.isProductionRecord(snap.data() as ConsentRequest);
  } catch (err) {
    context.mapFirestoreError(err, 'getConsentRequestById');
  }
}

export async function createConsentRequest(
  context: FirestoreRepositoryContext,
  params: {
    consent: ConsentRequest;
    notification: NotificationItem;
    audit: AuditLog;
  },
): Promise<ConsentRequest> {
  try {
    return await context.db.runTransaction(async (tx) => {
      const offerSnap = await tx.get(context.col('offers').doc(params.consent.offerId));
      if (!offerSnap.exists || context.isDemoMarked(offerSnap.data())) {
        throw new RepositoryHttpError(404, 'NOT_FOUND', 'Target offer not found.');
      }
      const offer = offerSnap.data() as Offer;
      if (offer.candidateUid === params.consent.requestingHrUid) {
        throw new RepositoryHttpError(
          400,
          'INVALID_TARGET',
          'Cannot request consent for your own offer.',
        );
      }

      const savedConsent: ConsentRequest = { ...params.consent, isDemo: false };
      tx.set(
        context.col('consentRequests').doc(savedConsent.id),
        context.stripUndefined(savedConsent),
      );

      const grant: OfferConsentGrant = {
        id: `${savedConsent.offerId}_${savedConsent.requestingHrUid}`,
        offerId: savedConsent.offerId,
        candidateUid: savedConsent.candidateUid,
        requestingHrUid: savedConsent.requestingHrUid,
        organizationId: savedConsent.organizationId,
        status: savedConsent.status,
        expiresAtMs: Date.parse(savedConsent.expiresAt),
        updatedAt: savedConsent.createdAt,
      };
      tx.set(context.col('offerConsentGrants').doc(grant.id), context.stripUndefined(grant));
      tx.set(
        context.col('notifications').doc(params.notification.id),
        context.stripUndefined({ ...params.notification, isDemo: false }),
      );
      tx.set(
        context.col('auditLogs').doc(params.audit.id),
        context.stripUndefined({ ...params.audit, isDemo: false }),
      );
      return savedConsent;
    });
  } catch (err) {
    context.mapFirestoreError(err, 'createConsentRequest');
  }
}

export async function transitionConsentStatus(
  context: FirestoreRepositoryContext,
  params: {
    consentId: string;
    candidateUid: string;
    action: 'APPROVED' | 'REJECTED' | 'REVOKED';
    notification?: NotificationItem;
    audit: AuditLog;
  },
): Promise<ConsentRequest> {
  try {
    return await context.db.runTransaction(async (tx) => {
      const ref = context.col('consentRequests').doc(params.consentId);
      const snap = await tx.get(ref);
      if (!snap.exists || context.isDemoMarked(snap.data())) {
        throw new RepositoryHttpError(404, 'NOT_FOUND', 'Consent request not found.');
      }
      const consent = context.isProductionRecord(snap.data() as ConsentRequest);
      if (consent.candidateUid !== params.candidateUid) {
        throw new RepositoryHttpError(
          403,
          'FORBIDDEN',
          'Only the owning candidate can manage compensation consent.',
        );
      }

      const now = new Date().toISOString();
      const updated: ConsentRequest = { ...consent };
      if (params.action === 'APPROVED' || params.action === 'REJECTED') {
        if (consent.status !== 'PENDING') {
          throw new RepositoryHttpError(
            400,
            'INVALID_STATE',
            `Cannot ${params.action.toLowerCase()} consent from state ${consent.status}.`,
          );
        }
        updated.status = params.action;
      } else {
        if (consent.status !== 'APPROVED') {
          throw new RepositoryHttpError(
            400,
            'INVALID_STATE',
            'Only active approved consent can be revoked.',
          );
        }
        updated.status = 'REVOKED';
        updated.revokedAt = now;
      }

      tx.set(ref, context.stripUndefined(updated));
      const grantId = `${updated.offerId}_${updated.requestingHrUid}`;
      const grant: OfferConsentGrant = {
        id: grantId,
        offerId: updated.offerId,
        candidateUid: updated.candidateUid,
        requestingHrUid: updated.requestingHrUid,
        organizationId: updated.organizationId,
        status: updated.status,
        expiresAtMs: Date.parse(updated.expiresAt),
        revokedAt: updated.revokedAt,
        updatedAt: now,
      };
      tx.set(context.col('offerConsentGrants').doc(grantId), context.stripUndefined(grant));

      if (params.notification) {
        tx.set(
          context.col('notifications').doc(params.notification.id),
          context.stripUndefined({ ...params.notification, isDemo: false }),
        );
      }
      tx.set(
        context.col('auditLogs').doc(params.audit.id),
        context.stripUndefined({ ...params.audit, isDemo: false }),
      );
      return updated;
    });
  } catch (err) {
    context.mapFirestoreError(err, 'transitionConsentStatus');
  }
}
