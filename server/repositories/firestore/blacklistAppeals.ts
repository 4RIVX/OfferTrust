import type {
  Appeal,
  AuditLog,
  BlacklistRecord,
  EvidenceRecord,
  Offer,
  OrganizationMember,
  UserRole,
} from '../../../src/shared/types.ts';
import { RepositoryHttpError } from '../types.ts';
import type { FirestoreRepositoryContext } from './context.ts';

export async function listBlacklistRecords(
  context: FirestoreRepositoryContext,
): Promise<BlacklistRecord[]> {
  try {
    const snap = await context.col('blacklistRecords').get();
    return snap.docs
      .map((d) => d.data() as BlacklistRecord)
      .filter((b) => !context.isDemoMarked(b))
      .map(context.isProductionRecord)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (err) {
    context.mapFirestoreError(err, 'listBlacklistRecords');
  }
}

export async function createBlacklistDecision(
  context: FirestoreRepositoryContext,
  params: { record: BlacklistRecord; audit: AuditLog },
): Promise<BlacklistRecord> {
  try {
    return await context.db.runTransaction(async (tx) => {
      const invSnap = await tx.get(
        context.col('investigations').doc(params.record.investigationId),
      );
      const evSnap = await tx.get(
        context.col('evidenceRecords').doc(params.record.evidenceRecordId),
      );

      const invValid = invSnap.exists && !context.isDemoMarked(invSnap.data());
      const ev =
        evSnap.exists && !context.isDemoMarked(evSnap.data())
          ? (evSnap.data() as EvidenceRecord)
          : null;

      if (
        !invValid ||
        !ev ||
        ev.investigationId !== params.record.investigationId ||
        !ev.verifiedByAdmin
      ) {
        throw new RepositoryHttpError(
          400,
          'VERIFIED_EVIDENCE_REQUIRED',
          'Blacklist decisions require an active investigation and verified supporting evidence.',
        );
      }

      const saved: BlacklistRecord = { ...params.record, isDemo: false };
      tx.set(context.col('blacklistRecords').doc(saved.id), context.stripUndefined(saved));
      tx.set(
        context.col('auditLogs').doc(params.audit.id),
        context.stripUndefined({ ...params.audit, isDemo: false }),
      );
      return saved;
    });
  } catch (err) {
    context.mapFirestoreError(err, 'createBlacklistDecision');
  }
}

export async function listAppeals(
  context: FirestoreRepositoryContext,
  appellantUid?: string,
): Promise<Appeal[]> {
  try {
    const snap = appellantUid
      ? await context.col('appeals').where('appellantUid', '==', appellantUid).get()
      : await context.col('appeals').get();
    return snap.docs
      .map((d) => d.data() as Appeal)
      .filter((a) => !context.isDemoMarked(a))
      .map(context.isProductionRecord)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (err) {
    context.mapFirestoreError(err, 'listAppeals');
  }
}

export async function createAppeal(
  context: FirestoreRepositoryContext,
  params: {
    appeal: Appeal;
    actorUid: string;
    actorRole: UserRole;
    actorOrgId?: string;
    isVerifiedOrgMember: boolean;
    audit: AuditLog;
  },
): Promise<Appeal> {
  try {
    return await context.db.runTransaction(async (tx) => {
      const now = new Date().toISOString();
      let targetBlacklistRef: FirebaseFirestore.DocumentReference | null = null;

      if (params.appeal.targetType === 'BLACKLIST') {
        const blRef = context.col('blacklistRecords').doc(params.appeal.targetRecordId);
        const blSnap = await tx.get(blRef);
        if (!blSnap.exists || context.isDemoMarked(blSnap.data())) {
          throw new RepositoryHttpError(404, 'NOT_FOUND', 'Referenced blacklist record not found.');
        }
        const bl = context.isProductionRecord(blSnap.data() as BlacklistRecord);
        let orgMembers: OrganizationMember[] = [];
        if (params.actorRole === 'COMPANY_ADMIN' && params.actorOrgId) {
          const membersSnap = await tx.get(
            context.col('organizationMembers').where('organizationId', '==', params.actorOrgId),
          );
          orgMembers = membersSnap.docs
            .map((d) => d.data() as OrganizationMember)
            .filter((m) => !context.isDemoMarked(m));
        }

        const isSubjectUser = bl.targetEntityId === params.actorUid;
        const isSubjectCompanyAdmin =
          params.actorRole === 'COMPANY_ADMIN' &&
          params.isVerifiedOrgMember &&
          Boolean(params.actorOrgId) &&
          ((bl.entityType === 'COMPANY' && bl.targetEntityId === params.actorOrgId) ||
            (bl.entityType === 'HR' && orgMembers.some((m) => m.userUid === bl.targetEntityId)));

        if (!isSubjectUser && !isSubjectCompanyAdmin && params.actorRole !== 'PLATFORM_ADMIN') {
          throw new RepositoryHttpError(
            403,
            'FORBIDDEN',
            'You are not authorized to file an appeal against this enforcement record.',
          );
        }
        targetBlacklistRef = blRef;
      } else {
        const offerSnap = await tx.get(context.col('offers').doc(params.appeal.targetRecordId));
        if (!offerSnap.exists || context.isDemoMarked(offerSnap.data())) {
          throw new RepositoryHttpError(404, 'NOT_FOUND', 'Referenced offer record not found.');
        }
        const offer = context.isProductionRecord(offerSnap.data() as Offer);
        if (offer.verificationStatus !== 'REJECTED') {
          throw new RepositoryHttpError(
            400,
            'INVALID_STATE',
            'Offer rejection appeals can only be submitted for rejected offers.',
          );
        }
        const isOwnerOrOrg =
          offer.candidateUid === params.actorUid ||
          (params.isVerifiedOrgMember &&
            Boolean(params.actorOrgId) &&
            offer.organizationId === params.actorOrgId);
        if (!isOwnerOrOrg && params.actorRole !== 'PLATFORM_ADMIN') {
          throw new RepositoryHttpError(
            403,
            'FORBIDDEN',
            'You are not authorized to appeal this offer verification decision.',
          );
        }
      }

      const savedAppeal: Appeal = { ...params.appeal, isDemo: false };
      tx.set(context.col('appeals').doc(savedAppeal.id), context.stripUndefined(savedAppeal));
      if (targetBlacklistRef) {
        tx.update(targetBlacklistRef, { status: 'APPEALED', updatedAt: now });
      }
      tx.set(
        context.col('auditLogs').doc(params.audit.id),
        context.stripUndefined({ ...params.audit, isDemo: false }),
      );
      return savedAppeal;
    });
  } catch (err) {
    context.mapFirestoreError(err, 'createAppeal');
  }
}

export async function resolveAppeal(
  context: FirestoreRepositoryContext,
  params: {
    appealId: string;
    status: 'UNDER_REVIEW' | 'UPHELD' | 'DENIED';
    resolutionNote: string;
    audit: AuditLog;
  },
): Promise<Appeal | null> {
  try {
    return await context.db.runTransaction(async (tx) => {
      const appealRef = context.col('appeals').doc(params.appealId);
      const appealSnap = await tx.get(appealRef);
      if (!appealSnap.exists || context.isDemoMarked(appealSnap.data())) return null;

      const appeal = context.isProductionRecord(appealSnap.data() as Appeal);
      let blSnap: FirebaseFirestore.DocumentSnapshot | null = null;
      if (appeal.targetType === 'BLACKLIST' && params.status === 'UPHELD') {
        blSnap = await tx.get(context.col('blacklistRecords').doc(appeal.targetRecordId));
      }

      const now = new Date().toISOString();
      const updatedAppeal: Appeal = {
        ...appeal,
        status: params.status,
        resolutionNote: params.resolutionNote,
        updatedAt: now,
      };
      tx.set(appealRef, context.stripUndefined(updatedAppeal));

      if (blSnap && blSnap.exists && !context.isDemoMarked(blSnap.data())) {
        tx.update(blSnap.ref, { status: 'OVERTURNED', updatedAt: now });
      }

      tx.set(
        context.col('auditLogs').doc(params.audit.id),
        context.stripUndefined({ ...params.audit, isDemo: false }),
      );
      return updatedAppeal;
    });
  } catch (err) {
    context.mapFirestoreError(err, 'resolveAppeal');
  }
}
