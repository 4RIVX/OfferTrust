import {
  matchesOfferSearch,
  paginateItems,
  sortOffersNewestFirst,
  validateOfferStatusTransition,
  validateVerificationTransition,
} from '../../../src/shared/domain.ts';
import type {
  AuditLog,
  NotificationItem,
  Offer,
  OfferDocument,
  OfferStatus,
  Organization,
  OrganizationMember,
  UserProfile,
  UserRole,
  VerificationEvent,
  VerificationRequest,
} from '../../../src/shared/types.ts';
import type { OfferCountFilter, OfferListFilter } from '../types.ts';
import { RepositoryHttpError } from '../types.ts';
import type { FirestoreRepositoryContext } from './context.ts';

export async function createOfferDocument(
  context: FirestoreRepositoryContext,
  params: {
    doc: OfferDocument;
    adminNotifications: NotificationItem[];
    audit: AuditLog;
  },
): Promise<OfferDocument> {
  try {
    return await context.db.runTransaction(async (tx) => {
      const dupSnap = await tx.get(
        context.col('offerDocuments').where('sha256', '==', params.doc.sha256).limit(5),
      );
      const existingDup = dupSnap.docs
        .map((d) => d.data() as OfferDocument)
        .find((d) => !context.isDemoMarked(d) && d.id !== params.doc.id);

      const docToSave: OfferDocument = {
        ...params.doc,
        duplicateOfDocumentId: params.doc.duplicateOfDocumentId ?? existingDup?.id,
        isDemo: false,
      };
      tx.set(context.col('offerDocuments').doc(docToSave.id), context.stripUndefined(docToSave));
      for (const notif of params.adminNotifications) {
        tx.set(
          context.col('notifications').doc(notif.id),
          context.stripUndefined({ ...notif, isDemo: false }),
        );
      }
      tx.set(
        context.col('auditLogs').doc(params.audit.id),
        context.stripUndefined({ ...params.audit, isDemo: false }),
      );
      return docToSave;
    });
  } catch (err) {
    context.mapFirestoreError(err, 'createOfferDocument');
  }
}

export async function getOfferDocumentById(
  context: FirestoreRepositoryContext,
  docId: string,
): Promise<OfferDocument | null> {
  try {
    const snap = await context.col('offerDocuments').doc(docId).get();
    if (!snap.exists || context.isDemoMarked(snap.data())) return null;
    return context.isProductionRecord(snap.data() as OfferDocument);
  } catch (err) {
    context.mapFirestoreError(err, 'getOfferDocumentById');
  }
}

export async function listOfferDocuments(
  context: FirestoreRepositoryContext,
): Promise<OfferDocument[]> {
  try {
    const snap = await context.col('offerDocuments').get();
    return snap.docs
      .map((d) => d.data() as OfferDocument)
      .filter((d) => !context.isDemoMarked(d))
      .map(context.isProductionRecord);
  } catch (err) {
    context.mapFirestoreError(err, 'listOfferDocuments');
  }
}

export async function findDocumentBySha256(
  context: FirestoreRepositoryContext,
  sha256: string,
): Promise<OfferDocument | null> {
  try {
    const snap = await context.col('offerDocuments').where('sha256', '==', sha256).limit(5).get();
    for (const doc of snap.docs) {
      const data = doc.data() as OfferDocument;
      if (!context.isDemoMarked(data)) return context.isProductionRecord(data);
    }
    return null;
  } catch (err) {
    context.mapFirestoreError(err, 'findDocumentBySha256');
  }
}

export async function createOfferWithDocument(
  context: FirestoreRepositoryContext,
  params: {
    offer: Offer;
    verificationRequest: VerificationRequest;
    documentId?: string;
    actorUid: string;
    audit: AuditLog;
  },
): Promise<{
  offer: Offer;
  offerDocument: OfferDocument | null;
  verificationRequest: VerificationRequest;
}> {
  try {
    return await context.db.runTransaction(async (tx) => {
      let linkedDoc: OfferDocument | null = null;
      if (params.documentId) {
        const docRef = context.col('offerDocuments').doc(params.documentId);
        const docSnap = await tx.get(docRef);
        if (!docSnap.exists || context.isDemoMarked(docSnap.data())) {
          throw new RepositoryHttpError(
            400,
            'INVALID_DOCUMENT',
            'Referenced document was not found for your account.',
          );
        }
        const rawDoc = context.isProductionRecord(docSnap.data() as OfferDocument);
        if (rawDoc.ownerUid !== params.actorUid) {
          throw new RepositoryHttpError(
            400,
            'INVALID_DOCUMENT',
            'Referenced document was not found for your account.',
          );
        }
        if (rawDoc.offerId !== 'pending_link') {
          throw new RepositoryHttpError(
            400,
            'DOCUMENT_ALREADY_LINKED',
            'Document is already linked to an offer submission.',
          );
        }
        linkedDoc = { ...rawDoc, offerId: params.offer.id };
        tx.update(docRef, { offerId: params.offer.id });
      }

      const savedOffer: Offer = { ...params.offer, isDemo: false };
      const savedVReq: VerificationRequest = { ...params.verificationRequest, isDemo: false };

      tx.set(context.col('offers').doc(savedOffer.id), context.stripUndefined(savedOffer));
      tx.set(
        context.col('verificationRequests').doc(savedVReq.id),
        context.stripUndefined(savedVReq),
      );
      tx.set(
        context.col('auditLogs').doc(params.audit.id),
        context.stripUndefined({ ...params.audit, isDemo: false }),
      );

      return {
        offer: savedOffer,
        offerDocument: linkedDoc,
        verificationRequest: savedVReq,
      };
    });
  } catch (err) {
    context.mapFirestoreError(err, 'createOfferWithDocument');
  }
}

export async function getOfferById(
  context: FirestoreRepositoryContext,
  offerId: string,
): Promise<Offer | null> {
  try {
    const snap = await context.col('offers').doc(offerId).get();
    if (!snap.exists || context.isDemoMarked(snap.data())) return null;
    return context.isProductionRecord(snap.data() as Offer);
  } catch (err) {
    context.mapFirestoreError(err, 'getOfferById');
  }
}

function buildOffersQuery(
  context: FirestoreRepositoryContext,
  filter?: OfferCountFilter,
): FirebaseFirestore.Query {
  let query: FirebaseFirestore.Query = context.col('offers');
  if (filter?.candidateUid) {
    query = query.where('candidateUid', '==', filter.candidateUid);
  }
  if (filter?.organizationId) {
    query = query.where('organizationId', '==', filter.organizationId);
  }
  if (filter?.status) {
    query = query.where('verificationStatus', '==', filter.status);
  }
  return query;
}

export async function listOffers(
  context: FirestoreRepositoryContext,
  filter?: OfferListFilter,
): Promise<Offer[]> {
  try {
    let query = buildOffersQuery(context, filter).orderBy('createdAt', 'desc');
    if (!filter?.search && filter?.limit !== undefined) {
      query = query.offset(filter.offset ?? 0).limit(filter.limit);
    }

    const snap = await query.get();
    let items = snap.docs
      .map((d) => d.data() as Offer)
      .filter((o) => !context.isDemoMarked(o))
      .map(context.isProductionRecord);
    if (filter?.search) {
      items = items.filter((offer) =>
        matchesOfferSearch(offer, filter.search!, filter.searchFields),
      );
    }
    const sorted = sortOffersNewestFirst(items);
    return filter?.search && filter.limit !== undefined
      ? paginateItems(sorted, filter.limit, filter.offset ?? 0)
      : sorted;
  } catch (err) {
    context.mapFirestoreError(err, 'listOffers');
  }
}

export async function countOffers(
  context: FirestoreRepositoryContext,
  filter?: OfferCountFilter,
): Promise<number> {
  try {
    if (filter?.search) {
      return (await listOffers(context, filter)).length;
    }
    const result = await buildOffersQuery(context, filter).count().get();
    return result.data().count;
  } catch (err) {
    context.mapFirestoreError(err, 'countOffers');
  }
}

export async function updateOfferLifecycleStatus(
  context: FirestoreRepositoryContext,
  params: {
    offerId: string;
    nextStatus: OfferStatus;
    actorUid: string;
    actorRole: UserRole;
    actorOrgId?: string;
    audit: AuditLog;
  },
): Promise<Offer> {
  try {
    return await context.db.runTransaction(async (tx) => {
      const offerRef = context.col('offers').doc(params.offerId);
      const snap = await tx.get(offerRef);
      if (!snap.exists || context.isDemoMarked(snap.data())) {
        throw new RepositoryHttpError(404, 'NOT_FOUND', 'Offer not found.');
      }

      const offer = context.isProductionRecord(snap.data() as Offer);
      const isOwner = offer.candidateUid === params.actorUid;
      const isOrgAuthorized =
        (params.actorRole === 'HR' || params.actorRole === 'COMPANY_ADMIN') &&
        Boolean(params.actorOrgId && offer.organizationId === params.actorOrgId);

      if (!isOwner && !isOrgAuthorized && params.actorRole !== 'PLATFORM_ADMIN') {
        throw new RepositoryHttpError(
          403,
          'FORBIDDEN',
          'Not authorized to update offer lifecycle status.',
        );
      }

      const check = validateOfferStatusTransition(offer.offerStatus, params.nextStatus);
      if (!check.allowed) {
        throw new RepositoryHttpError(
          400,
          'INVALID_TRANSITION',
          check.reason || 'Invalid offer lifecycle transition.',
        );
      }

      const previous = offer.offerStatus;
      const updated: Offer = {
        ...offer,
        offerStatus: params.nextStatus,
        updatedAt: new Date().toISOString(),
      };
      tx.set(offerRef, context.stripUndefined(updated));
      tx.set(
        context.col('auditLogs').doc(params.audit.id),
        context.stripUndefined({
          ...params.audit,
          metadataSummary: `${previous} -> ${updated.offerStatus}`,
          isDemo: false,
        }),
      );
      return updated;
    });
  } catch (err) {
    context.mapFirestoreError(err, 'updateOfferLifecycleStatus');
  }
}

export async function verifyOfferDecision(
  context: FirestoreRepositoryContext,
  params: {
    offerId: string;
    decision: 'UNDER_REVIEW' | 'VERIFIED' | 'REJECTED';
    reason: string;
    actor: UserProfile;
    eventId: string;
    notificationId: string;
    audit: AuditLog;
  },
): Promise<{ offer: Offer; event: VerificationEvent }> {
  try {
    return await context.db.runTransaction(async (tx) => {
      const offerRef = context.col('offers').doc(params.offerId);
      const offerSnap = await tx.get(offerRef);
      if (!offerSnap.exists || context.isDemoMarked(offerSnap.data())) {
        throw new RepositoryHttpError(404, 'NOT_FOUND', 'Offer not found.');
      }
      const offer = context.isProductionRecord(offerSnap.data() as Offer);

      let verifiedOrgId: string | undefined;
      let canVerifyOffers = false;

      let actorOrgSnap: FirebaseFirestore.DocumentSnapshot | null = null;
      let memberSnap: FirebaseFirestore.DocumentSnapshot | null = null;
      if (
        (params.actor.role === 'HR' || params.actor.role === 'COMPANY_ADMIN') &&
        params.actor.organizationId
      ) {
        actorOrgSnap = await tx.get(context.col('organizations').doc(params.actor.organizationId));
        memberSnap = await tx.get(
          context
            .col('organizationMembers')
            .doc(`${params.actor.organizationId}_${params.actor.uid}`),
        );
      }
      const vReqSnap = await tx.get(
        context.col('verificationRequests').where('offerId', '==', offer.id).limit(1),
      );

      if (params.actor.role === 'HR' || params.actor.role === 'COMPANY_ADMIN') {
        if (params.actor.onboardingState !== 'VERIFIED' || !params.actor.organizationId) {
          throw new RepositoryHttpError(
            403,
            'ORG_UNVERIFIED',
            'Verified organization membership is required before reviewing or verifying offers.',
          );
        }
        const actorOrg =
          actorOrgSnap?.exists && !context.isDemoMarked(actorOrgSnap.data())
            ? (actorOrgSnap.data() as Organization)
            : null;
        const member =
          memberSnap?.exists && !context.isDemoMarked(memberSnap.data())
            ? (memberSnap.data() as OrganizationMember)
            : null;

        if (
          !actorOrg ||
          actorOrg.verificationStatus !== 'VERIFIED' ||
          !member ||
          member.status !== 'ACTIVE'
        ) {
          throw new RepositoryHttpError(
            403,
            'ORG_UNVERIFIED',
            'Organization must be verified by Platform Administration before verifying offers.',
          );
        }
        verifiedOrgId = actorOrg.id;
        canVerifyOffers =
          params.actor.role === 'COMPANY_ADMIN' ? true : Boolean(member.canVerifyOffers);
      }

      const authCheck = validateVerificationTransition({
        currentStatus: offer.verificationStatus,
        nextStatus: params.decision,
        actorUid: params.actor.uid,
        actorRole: params.actor.role,
        actorOrgId: verifiedOrgId,
        offerCandidateUid: offer.candidateUid,
        offerOrgId: offer.organizationId,
        canVerifyOffers,
      });

      if (!authCheck.allowed) {
        throw new RepositoryHttpError(
          403,
          'VERIFICATION_FORBIDDEN',
          authCheck.reason || 'Not authorized to verify this offer.',
        );
      }

      const now = new Date().toISOString();
      const previousStatus = offer.verificationStatus;
      const updatedOffer: Offer = {
        ...offer,
        verificationStatus: params.decision,
        rejectionReason:
          params.decision === 'REJECTED' ? context.sanitizeText(params.reason) : undefined,
        updatedAt: now,
      };

      tx.set(offerRef, context.stripUndefined(updatedOffer));
      if (!vReqSnap.empty) {
        tx.update(vReqSnap.docs[0].ref, {
          status: params.decision,
          stage: 'FINAL_DECISION',
          updatedAt: now,
        });
      }

      const event: VerificationEvent = {
        id: params.eventId,
        offerId: offer.id,
        reviewerUid: params.actor.uid,
        reviewerName: params.actor.displayName,
        previousStatus,
        newStatus: params.decision,
        reason: context.sanitizeText(params.reason),
        isDemo: false,
        createdAt: now,
      };
      tx.set(context.col('verificationEvents').doc(event.id), context.stripUndefined(event));

      const notif: NotificationItem = {
        id: params.notificationId,
        recipientUid: offer.candidateUid,
        title: `Offer Verification ${params.decision}`,
        message: `Offer ${offer.internalOfferId} (${offer.companyName}) updated from ${previousStatus} to ${params.decision}.`,
        read: false,
        isDemo: false,
        createdAt: now,
      };
      tx.set(context.col('notifications').doc(notif.id), context.stripUndefined(notif));

      tx.set(
        context.col('auditLogs').doc(params.audit.id),
        context.stripUndefined({
          ...params.audit,
          metadataSummary: `${previousStatus} -> ${params.decision}: ${params.reason}`,
          isDemo: false,
        }),
      );

      return { offer: updatedOffer, event };
    });
  } catch (err) {
    context.mapFirestoreError(err, 'verifyOfferDecision');
  }
}

export async function listVerificationRequests(
  context: FirestoreRepositoryContext,
): Promise<VerificationRequest[]> {
  try {
    const snap = await context.col('verificationRequests').get();
    return snap.docs
      .map((d) => d.data() as VerificationRequest)
      .filter((v) => !context.isDemoMarked(v))
      .map(context.isProductionRecord);
  } catch (err) {
    context.mapFirestoreError(err, 'listVerificationRequests');
  }
}

export async function listVerificationEvents(
  context: FirestoreRepositoryContext,
  offerId?: string,
): Promise<VerificationEvent[]> {
  try {
    const snap = offerId
      ? await context.col('verificationEvents').where('offerId', '==', offerId).get()
      : await context.col('verificationEvents').get();
    return snap.docs
      .map((d) => d.data() as VerificationEvent)
      .filter((e) => !context.isDemoMarked(e))
      .map(context.isProductionRecord)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (err) {
    context.mapFirestoreError(err, 'listVerificationEvents');
  }
}
