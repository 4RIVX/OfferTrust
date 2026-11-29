import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import type {
  Appeal,
  AuditLog,
  BlacklistRecord,
  ConsentRequest,
  EvidenceRecord,
  FraudReport,
  FraudReportStatus,
  Investigation,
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
} from '../../src/shared/types.ts';
import type { ConsentRequestListFilter, OfferCountFilter, OfferListFilter } from './types.ts';
import {
  type DatabaseHealthReport,
  type OfferTrustRepository,
  RepositoryHttpError,
} from './types.ts';
import {
  createFirestoreRepositoryContext,
  isDemoMarked,
  isProductionRecord,
  mapFirestoreError,
  stripUndefined,
  type FirestoreRepositoryContext,
} from './firestore/context.ts';
import {
  appendAuditLog as appendAuditLogInFirestore,
  countAuditLogs as countAuditLogsInFirestore,
  listAuditLogs as listAuditLogsInFirestore,
} from './firestore/auditLogs.ts';
import {
  listNotifications as listNotificationsInFirestore,
  markNotificationRead as markNotificationReadInFirestore,
} from './firestore/notifications.ts';
import { getAnalyticsInputs as getAnalyticsInputsFromFirestore } from './firestore/analytics.ts';
import {
  createConsentRequest as createConsentRequestInFirestore,
  getConsentRequestById as getConsentRequestByIdFromFirestore,
  listConsentRequests as listConsentRequestsFromFirestore,
  transitionConsentStatus as transitionConsentStatusInFirestore,
} from './firestore/consents.ts';
import {
  findOrganizationByName as findOrganizationByNameInFirestore,
  getOrgMember as getOrgMemberFromFirestore,
  getOrgMemberById as getOrgMemberByIdFromFirestore,
  getOrganizationById as getOrganizationByIdFromFirestore,
  listOrgMembers as listOrgMembersFromFirestore,
  listOrganizations as listOrganizationsFromFirestore,
  onboardUser as onboardUserInFirestore,
  updateOrgMember as updateOrgMemberInFirestore,
  upsertOrgMember as upsertOrgMemberInFirestore,
  upsertOrganization as upsertOrganizationInFirestore,
  verifyOrganizationDecision as verifyOrganizationDecisionInFirestore,
} from './firestore/organizations.ts';
import {
  countOffers as countOffersInFirestore,
  createOfferDocument as createOfferDocumentInFirestore,
  createOfferWithDocument as createOfferWithDocumentInFirestore,
  findDocumentBySha256 as findDocumentBySha256InFirestore,
  getOfferById as getOfferByIdFromFirestore,
  getOfferDocumentById as getOfferDocumentByIdFromFirestore,
  listOfferDocuments as listOfferDocumentsFromFirestore,
  listOffers as listOffersFromFirestore,
  listVerificationEvents as listVerificationEventsFromFirestore,
  listVerificationRequests as listVerificationRequestsFromFirestore,
  updateOfferLifecycleStatus as updateOfferLifecycleStatusInFirestore,
  verifyOfferDecision as verifyOfferDecisionInFirestore,
} from './firestore/offers.ts';

export function getOrInitFirebaseAdminApp(projectId: string): App {
  if (getApps().length > 0) {
    return getApp();
  }
  return initializeApp({ projectId });
}

export class FirestoreRepository implements OfferTrustRepository {
  readonly driverName = 'firestore' as const;
  readonly isDemoRepository = false;
  private readonly db: Firestore;
  private readonly context: FirestoreRepositoryContext;
  private readonly projectId: string;
  private readonly databaseId: string;

  constructor(options: {
    projectId: string;
    firestoreDatabaseId?: string;
    firestoreInstance?: Firestore;
  }) {
    if (!options.projectId && !options.firestoreInstance) {
      throw new Error('Firebase projectId is required to initialize FirestoreRepository.');
    }
    this.projectId = options.projectId;
    this.databaseId = options.firestoreDatabaseId || '(default)';
    if (options.firestoreInstance) {
      this.db = options.firestoreInstance;
    } else {
      const app = getOrInitFirebaseAdminApp(options.projectId);
      this.db =
        options.firestoreDatabaseId && options.firestoreDatabaseId !== '(default)'
          ? getFirestore(app, options.firestoreDatabaseId)
          : getFirestore(app);
    }
    this.context = createFirestoreRepositoryContext(this.db);
  }

  private col(name: string) {
    return this.db.collection(name);
  }

  async checkHealth(): Promise<DatabaseHealthReport> {
    const start = Date.now();
    try {
      await this.col('organizations').limit(1).get();
      return {
        ok: true,
        driver: 'firestore',
        projectId: this.projectId,
        databaseId: this.databaseId,
        latencyMs: Date.now() - start,
        message: 'Cloud Firestore connection healthy.',
      };
    } catch (err) {
      return {
        ok: false,
        driver: 'firestore',
        projectId: this.projectId,
        databaseId: this.databaseId,
        latencyMs: Date.now() - start,
        message: `Firestore health check failed: ${err instanceof Error ? err.message : 'unavailable'}`,
      };
    }
  }

  async getUserByUid(uid: string): Promise<UserProfile | null> {
    try {
      const snap = await this.col('users').doc(uid).get();
      if (!snap.exists) return null;
      const data = snap.data() as UserProfile;
      if (isDemoMarked(data)) return null;
      return isProductionRecord(data);
    } catch (err) {
      mapFirestoreError(err, 'getUserByUid');
    }
  }

  async findUserByEmail(email: string): Promise<UserProfile | null> {
    try {
      const target = email.trim().toLowerCase();
      const snap = await this.col('users').where('email', '==', target).limit(5).get();
      for (const doc of snap.docs) {
        const data = doc.data() as UserProfile;
        if (!isDemoMarked(data)) return isProductionRecord(data);
      }
      // Fallback exact check in case email case differed
      const allSnap = await this.col('users').get();
      for (const doc of allSnap.docs) {
        const data = doc.data() as UserProfile;
        if (!isDemoMarked(data) && data.email.toLowerCase() === target) {
          return isProductionRecord(data);
        }
      }
      return null;
    } catch (err) {
      mapFirestoreError(err, 'findUserByEmail');
    }
  }

  async listUsers(): Promise<UserProfile[]> {
    try {
      const snap = await this.col('users').get();
      return snap.docs
        .map((d) => d.data() as UserProfile)
        .filter((d) => !isDemoMarked(d))
        .map(isProductionRecord);
    } catch (err) {
      mapFirestoreError(err, 'listUsers');
    }
  }

  async bootstrapPlatformAdmin(profile: UserProfile, audit: AuditLog): Promise<UserProfile> {
    try {
      return await this.db.runTransaction(async (tx) => {
        const userRef = this.col('users').doc(profile.uid);
        const snap = await tx.get(userRef);
        if (snap.exists) {
          return isProductionRecord(snap.data() as UserProfile);
        }
        const savedProfile = stripUndefined({ ...profile, isDemo: false });
        const savedAudit = stripUndefined({ ...audit, isDemo: false });
        tx.set(userRef, savedProfile);
        tx.set(this.col('auditLogs').doc(savedAudit.id), savedAudit);
        return savedProfile;
      });
    } catch (err) {
      mapFirestoreError(err, 'bootstrapPlatformAdmin');
    }
  }

  async onboardUser(params: {
    profile: UserProfile;
    existingOrgName?: string;
    newOrg?: Organization;
    newMember?: OrganizationMember;
    buildMemberId?: (orgId: string) => string;
    buildMember?: (orgId: string) => OrganizationMember;
    audit: AuditLog;
  }): Promise<{
    profile: UserProfile;
    organization: Organization | null;
    member: OrganizationMember | null;
  }> {
    return onboardUserInFirestore(this.context, params);
  }

  async updateUserProfile(
    uid: string,
    patch: Partial<Pick<UserProfile, 'displayName' | 'phone' | 'location' | 'headline'>>,
    audit: AuditLog,
  ): Promise<UserProfile | null> {
    try {
      return await this.db.runTransaction(async (tx) => {
        const ref = this.col('users').doc(uid);
        const snap = await tx.get(ref);
        if (!snap.exists) return null;
        const current = snap.data() as UserProfile;
        if (isDemoMarked(current)) return null;

        const updated: UserProfile = {
          ...isProductionRecord(current),
          ...(patch.displayName !== undefined ? { displayName: patch.displayName } : {}),
          ...(patch.phone !== undefined ? { phone: patch.phone } : {}),
          ...(patch.location !== undefined ? { location: patch.location } : {}),
          ...(patch.headline !== undefined ? { headline: patch.headline } : {}),
          updatedAt: new Date().toISOString(),
        };

        tx.set(ref, stripUndefined(updated));
        tx.set(this.col('auditLogs').doc(audit.id), stripUndefined({ ...audit, isDemo: false }));
        return updated;
      });
    } catch (err) {
      mapFirestoreError(err, 'updateUserProfile');
    }
  }

  async getOrganizationById(id: string): Promise<Organization | null> {
    return getOrganizationByIdFromFirestore(this.context, id);
  }

  async findOrganizationByName(name: string): Promise<Organization | null> {
    return findOrganizationByNameInFirestore(this.context, name);
  }

  async listOrganizations(): Promise<Organization[]> {
    return listOrganizationsFromFirestore(this.context);
  }

  async upsertOrganization(params: {
    adminUid: string;
    canUpdateExisting: boolean;
    existingOrgId?: string;
    orgPayload: Organization;
    adminMember: OrganizationMember;
    audit: AuditLog;
  }): Promise<{ organization: Organization; updated: boolean }> {
    return upsertOrganizationInFirestore(this.context, params);
  }

  async verifyOrganizationDecision(params: {
    orgId: string;
    decision: 'VERIFIED' | 'REJECTED' | 'SUSPENDED' | 'UNDER_REVIEW';
    audit: AuditLog;
  }): Promise<Organization | null> {
    return verifyOrganizationDecisionInFirestore(this.context, params);
  }

  async getOrgMember(organizationId: string, userUid: string): Promise<OrganizationMember | null> {
    return getOrgMemberFromFirestore(this.context, organizationId, userUid);
  }

  async getOrgMemberById(memberId: string): Promise<OrganizationMember | null> {
    return getOrgMemberByIdFromFirestore(this.context, memberId);
  }

  async listOrgMembers(organizationId?: string): Promise<OrganizationMember[]> {
    return listOrgMembersFromFirestore(this.context, organizationId);
  }

  async upsertOrgMember(params: {
    organizationId: string;
    userEmail: string;
    displayName: string;
    memberRole: 'HR' | 'COMPANY_ADMIN';
    canVerifyOffers: boolean;
    canIssueOffers: boolean;
    fallbackUid: string;
    audit: AuditLog;
  }): Promise<OrganizationMember> {
    return upsertOrgMemberInFirestore(this.context, params);
  }

  async updateOrgMember(params: {
    memberId: string;
    patch: {
      canVerifyOffers?: boolean;
      canIssueOffers?: boolean;
      status?: 'PENDING' | 'ACTIVE' | 'REVOKED';
    };
    audit: AuditLog;
  }): Promise<OrganizationMember | null> {
    return updateOrgMemberInFirestore(this.context, params);
  }

  async createOfferDocument(params: {
    doc: OfferDocument;
    adminNotifications: NotificationItem[];
    audit: AuditLog;
  }): Promise<OfferDocument> {
    return createOfferDocumentInFirestore(this.context, params);
  }

  async getOfferDocumentById(docId: string): Promise<OfferDocument | null> {
    return getOfferDocumentByIdFromFirestore(this.context, docId);
  }

  async listOfferDocuments(): Promise<OfferDocument[]> {
    return listOfferDocumentsFromFirestore(this.context);
  }

  async findDocumentBySha256(sha256: string): Promise<OfferDocument | null> {
    return findDocumentBySha256InFirestore(this.context, sha256);
  }

  async createOfferWithDocument(params: {
    offer: Offer;
    verificationRequest: VerificationRequest;
    documentId?: string;
    actorUid: string;
    audit: AuditLog;
  }): Promise<{
    offer: Offer;
    offerDocument: OfferDocument | null;
    verificationRequest: VerificationRequest;
  }> {
    return createOfferWithDocumentInFirestore(this.context, params);
  }

  async getOfferById(offerId: string): Promise<Offer | null> {
    return getOfferByIdFromFirestore(this.context, offerId);
  }

  async listOffers(filter?: OfferListFilter): Promise<Offer[]> {
    return listOffersFromFirestore(this.context, filter);
  }

  async countOffers(filter?: OfferCountFilter): Promise<number> {
    return countOffersInFirestore(this.context, filter);
  }

  async updateOfferLifecycleStatus(params: {
    offerId: string;
    nextStatus: OfferStatus;
    actorUid: string;
    actorRole: UserRole;
    actorOrgId?: string;
    audit: AuditLog;
  }): Promise<Offer> {
    return updateOfferLifecycleStatusInFirestore(this.context, params);
  }

  async verifyOfferDecision(params: {
    offerId: string;
    decision: 'UNDER_REVIEW' | 'VERIFIED' | 'REJECTED';
    reason: string;
    actor: UserProfile;
    eventId: string;
    notificationId: string;
    audit: AuditLog;
  }): Promise<{ offer: Offer; event: VerificationEvent }> {
    return verifyOfferDecisionInFirestore(this.context, params);
  }

  async listVerificationRequests(): Promise<VerificationRequest[]> {
    return listVerificationRequestsFromFirestore(this.context);
  }

  async listVerificationEvents(offerId?: string): Promise<VerificationEvent[]> {
    return listVerificationEventsFromFirestore(this.context, offerId);
  }

  async listConsentRequests(filter?: ConsentRequestListFilter): Promise<ConsentRequest[]> {
    return listConsentRequestsFromFirestore(this.context, filter);
  }

  async getConsentRequestById(consentId: string): Promise<ConsentRequest | null> {
    return getConsentRequestByIdFromFirestore(this.context, consentId);
  }

  async createConsentRequest(params: {
    consent: ConsentRequest;
    notification: NotificationItem;
    audit: AuditLog;
  }): Promise<ConsentRequest> {
    return createConsentRequestInFirestore(this.context, params);
  }

  async transitionConsentStatus(params: {
    consentId: string;
    candidateUid: string;
    action: 'APPROVED' | 'REJECTED' | 'REVOKED';
    notification?: NotificationItem;
    audit: AuditLog;
  }): Promise<ConsentRequest> {
    return transitionConsentStatusInFirestore(this.context, params);
  }

  async createFraudReportWithInvestigation(params: {
    report: FraudReport;
    investigation: Investigation;
    notifications: NotificationItem[];
    audit: AuditLog;
  }): Promise<FraudReport> {
    try {
      return await this.db.runTransaction(async (tx) => {
        const savedReport: FraudReport = { ...params.report, isDemo: false };
        const savedInv: Investigation = { ...params.investigation, isDemo: false };
        tx.set(this.col('fraudReports').doc(savedReport.id), stripUndefined(savedReport));
        tx.set(this.col('investigations').doc(savedInv.id), stripUndefined(savedInv));
        for (const notif of params.notifications) {
          tx.set(
            this.col('notifications').doc(notif.id),
            stripUndefined({ ...notif, isDemo: false }),
          );
        }
        tx.set(
          this.col('auditLogs').doc(params.audit.id),
          stripUndefined({ ...params.audit, isDemo: false }),
        );
        return savedReport;
      });
    } catch (err) {
      mapFirestoreError(err, 'createFraudReportWithInvestigation');
    }
  }

  async listFraudReports(reporterUid?: string): Promise<FraudReport[]> {
    try {
      const snap = reporterUid
        ? await this.col('fraudReports').where('reporterUid', '==', reporterUid).get()
        : await this.col('fraudReports').get();
      return snap.docs
        .map((d) => d.data() as FraudReport)
        .filter((r) => !isDemoMarked(r))
        .map(isProductionRecord)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    } catch (err) {
      mapFirestoreError(err, 'listFraudReports');
    }
  }

  async updateFraudReportAndInvestigation(params: {
    reportId: string;
    status: FraudReportStatus;
    findings: string;
    audit: AuditLog;
  }): Promise<{ report: FraudReport; investigation: Investigation | null } | null> {
    try {
      return await this.db.runTransaction(async (tx) => {
        const reportRef = this.col('fraudReports').doc(params.reportId);
        const reportSnap = await tx.get(reportRef);
        if (!reportSnap.exists || isDemoMarked(reportSnap.data())) return null;

        const invSnap = await tx.get(
          this.col('investigations').where('fraudReportId', '==', params.reportId).limit(1),
        );

        const now = new Date().toISOString();
        const updatedReport: FraudReport = {
          ...isProductionRecord(reportSnap.data() as FraudReport),
          status: params.status,
          updatedAt: now,
        };
        tx.set(reportRef, stripUndefined(updatedReport));

        let updatedInv: Investigation | null = null;
        if (!invSnap.empty) {
          const invDoc = invSnap.docs[0];
          const invStatus: Investigation['status'] =
            params.status === 'REPORT_SUBMITTED' || params.status === 'APPEALED'
              ? 'UNDER_INVESTIGATION'
              : params.status;
          updatedInv = {
            ...isProductionRecord(invDoc.data() as Investigation),
            status: invStatus,
            findings: params.findings,
            updatedAt: now,
          };
          tx.set(invDoc.ref, stripUndefined(updatedInv));
        }

        tx.set(
          this.col('auditLogs').doc(params.audit.id),
          stripUndefined({ ...params.audit, isDemo: false }),
        );
        return { report: updatedReport, investigation: updatedInv };
      });
    } catch (err) {
      mapFirestoreError(err, 'updateFraudReportAndInvestigation');
    }
  }

  async listInvestigationsBundle(): Promise<{
    investigations: Investigation[];
    evidenceRecords: EvidenceRecord[];
    fraudReports: FraudReport[];
  }> {
    try {
      const [invSnap, evSnap, repSnap] = await Promise.all([
        this.col('investigations').get(),
        this.col('evidenceRecords').get(),
        this.col('fraudReports').get(),
      ]);
      return {
        investigations: invSnap.docs
          .map((d) => d.data() as Investigation)
          .filter((x) => !isDemoMarked(x))
          .map(isProductionRecord)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
        evidenceRecords: evSnap.docs
          .map((d) => d.data() as EvidenceRecord)
          .filter((x) => !isDemoMarked(x))
          .map(isProductionRecord)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
        fraudReports: repSnap.docs
          .map((d) => d.data() as FraudReport)
          .filter((x) => !isDemoMarked(x))
          .map(isProductionRecord)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      };
    } catch (err) {
      mapFirestoreError(err, 'listInvestigationsBundle');
    }
  }

  async addEvidenceRecord(params: {
    evidence: EvidenceRecord;
    audit: AuditLog;
  }): Promise<EvidenceRecord | null> {
    try {
      return await this.db.runTransaction(async (tx) => {
        const invSnap = await tx.get(
          this.col('investigations').doc(params.evidence.investigationId),
        );
        if (!invSnap.exists || isDemoMarked(invSnap.data())) return null;

        const saved: EvidenceRecord = { ...params.evidence, isDemo: false };
        tx.set(this.col('evidenceRecords').doc(saved.id), stripUndefined(saved));
        tx.set(
          this.col('auditLogs').doc(params.audit.id),
          stripUndefined({ ...params.audit, isDemo: false }),
        );
        return saved;
      });
    } catch (err) {
      mapFirestoreError(err, 'addEvidenceRecord');
    }
  }

  async listBlacklistRecords(): Promise<BlacklistRecord[]> {
    try {
      const snap = await this.col('blacklistRecords').get();
      return snap.docs
        .map((d) => d.data() as BlacklistRecord)
        .filter((b) => !isDemoMarked(b))
        .map(isProductionRecord)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    } catch (err) {
      mapFirestoreError(err, 'listBlacklistRecords');
    }
  }

  async createBlacklistDecision(params: {
    record: BlacklistRecord;
    audit: AuditLog;
  }): Promise<BlacklistRecord> {
    try {
      return await this.db.runTransaction(async (tx) => {
        const invSnap = await tx.get(this.col('investigations').doc(params.record.investigationId));
        const evSnap = await tx.get(
          this.col('evidenceRecords').doc(params.record.evidenceRecordId),
        );

        const invValid = invSnap.exists && !isDemoMarked(invSnap.data());
        const ev =
          evSnap.exists && !isDemoMarked(evSnap.data()) ? (evSnap.data() as EvidenceRecord) : null;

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
        tx.set(this.col('blacklistRecords').doc(saved.id), stripUndefined(saved));
        tx.set(
          this.col('auditLogs').doc(params.audit.id),
          stripUndefined({ ...params.audit, isDemo: false }),
        );
        return saved;
      });
    } catch (err) {
      mapFirestoreError(err, 'createBlacklistDecision');
    }
  }

  async listAppeals(appellantUid?: string): Promise<Appeal[]> {
    try {
      const snap = appellantUid
        ? await this.col('appeals').where('appellantUid', '==', appellantUid).get()
        : await this.col('appeals').get();
      return snap.docs
        .map((d) => d.data() as Appeal)
        .filter((a) => !isDemoMarked(a))
        .map(isProductionRecord)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    } catch (err) {
      mapFirestoreError(err, 'listAppeals');
    }
  }

  async createAppeal(params: {
    appeal: Appeal;
    actorUid: string;
    actorRole: UserRole;
    actorOrgId?: string;
    isVerifiedOrgMember: boolean;
    audit: AuditLog;
  }): Promise<Appeal> {
    try {
      return await this.db.runTransaction(async (tx) => {
        const now = new Date().toISOString();
        let targetBlacklistRef: FirebaseFirestore.DocumentReference | null = null;

        if (params.appeal.targetType === 'BLACKLIST') {
          const blRef = this.col('blacklistRecords').doc(params.appeal.targetRecordId);
          const blSnap = await tx.get(blRef);
          if (!blSnap.exists || isDemoMarked(blSnap.data())) {
            throw new RepositoryHttpError(
              404,
              'NOT_FOUND',
              'Referenced blacklist record not found.',
            );
          }
          const bl = isProductionRecord(blSnap.data() as BlacklistRecord);
          let orgMembers: OrganizationMember[] = [];
          if (params.actorRole === 'COMPANY_ADMIN' && params.actorOrgId) {
            const membersSnap = await tx.get(
              this.col('organizationMembers').where('organizationId', '==', params.actorOrgId),
            );
            orgMembers = membersSnap.docs
              .map((d) => d.data() as OrganizationMember)
              .filter((m) => !isDemoMarked(m));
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
          const offerSnap = await tx.get(this.col('offers').doc(params.appeal.targetRecordId));
          if (!offerSnap.exists || isDemoMarked(offerSnap.data())) {
            throw new RepositoryHttpError(404, 'NOT_FOUND', 'Referenced offer record not found.');
          }
          const offer = isProductionRecord(offerSnap.data() as Offer);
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
        tx.set(this.col('appeals').doc(savedAppeal.id), stripUndefined(savedAppeal));
        if (targetBlacklistRef) {
          tx.update(targetBlacklistRef, { status: 'APPEALED', updatedAt: now });
        }
        tx.set(
          this.col('auditLogs').doc(params.audit.id),
          stripUndefined({ ...params.audit, isDemo: false }),
        );
        return savedAppeal;
      });
    } catch (err) {
      mapFirestoreError(err, 'createAppeal');
    }
  }

  async resolveAppeal(params: {
    appealId: string;
    status: 'UNDER_REVIEW' | 'UPHELD' | 'DENIED';
    resolutionNote: string;
    audit: AuditLog;
  }): Promise<Appeal | null> {
    try {
      return await this.db.runTransaction(async (tx) => {
        const appealRef = this.col('appeals').doc(params.appealId);
        const appealSnap = await tx.get(appealRef);
        if (!appealSnap.exists || isDemoMarked(appealSnap.data())) return null;

        const appeal = isProductionRecord(appealSnap.data() as Appeal);
        let blSnap: FirebaseFirestore.DocumentSnapshot | null = null;
        if (appeal.targetType === 'BLACKLIST' && params.status === 'UPHELD') {
          blSnap = await tx.get(this.col('blacklistRecords').doc(appeal.targetRecordId));
        }

        const now = new Date().toISOString();
        const updatedAppeal: Appeal = {
          ...appeal,
          status: params.status,
          resolutionNote: params.resolutionNote,
          updatedAt: now,
        };
        tx.set(appealRef, stripUndefined(updatedAppeal));

        if (blSnap && blSnap.exists && !isDemoMarked(blSnap.data())) {
          tx.update(blSnap.ref, { status: 'OVERTURNED', updatedAt: now });
        }

        tx.set(
          this.col('auditLogs').doc(params.audit.id),
          stripUndefined({ ...params.audit, isDemo: false }),
        );
        return updatedAppeal;
      });
    } catch (err) {
      mapFirestoreError(err, 'resolveAppeal');
    }
  }

  async listNotifications(recipientUid: string): Promise<NotificationItem[]> {
    return listNotificationsInFirestore(this.context, recipientUid);
  }

  async markNotificationRead(
    notifId: string,
    recipientUid: string,
  ): Promise<NotificationItem | null> {
    return markNotificationReadInFirestore(this.context, notifId, recipientUid);
  }

  async appendAuditLog(audit: AuditLog): Promise<void> {
    return appendAuditLogInFirestore(this.context, audit);
  }

  async listAuditLogs(options: {
    actorUid?: string;
    targetEntity?: string;
    limit?: number;
    offset?: number;
  }): Promise<AuditLog[]> {
    return listAuditLogsInFirestore(this.context, options);
  }

  async countAuditLogs(options: { actorUid?: string; targetEntity?: string }): Promise<number> {
    return countAuditLogsInFirestore(this.context, options);
  }

  async getAnalyticsInputs() {
    return getAnalyticsInputsFromFirestore(this.context);
  }

  async getAdminOverviewStats() {
    try {
      const [userSnap, orgSnap, offerSnap, repSnap, blSnap, appSnap] = await Promise.all([
        this.col('users').get(),
        this.col('organizations').get(),
        this.col('offers').get(),
        this.col('fraudReports').get(),
        this.col('blacklistRecords').get(),
        this.col('appeals').get(),
      ]);

      const users = userSnap.docs.filter((d) => !isDemoMarked(d.data()));
      const orgs = orgSnap.docs
        .map((d) => d.data() as Organization)
        .filter((x) => !isDemoMarked(x));
      const offers = offerSnap.docs.filter((d) => !isDemoMarked(d.data()));
      const reports = repSnap.docs
        .map((d) => d.data() as FraudReport)
        .filter((x) => !isDemoMarked(x));
      const blacklist = blSnap.docs
        .map((d) => d.data() as BlacklistRecord)
        .filter((x) => !isDemoMarked(x));
      const appeals = appSnap.docs.map((d) => d.data() as Appeal).filter((x) => !isDemoMarked(x));

      return {
        totalUsers: users.length,
        pendingOrgVerifications: orgs.filter((o) => o.verificationStatus !== 'VERIFIED').length,
        totalOffers: offers.length,
        openFraudReports: reports.filter((r) => r.status !== 'RESOLVED').length,
        activeBlacklistRecords: blacklist.filter((b) => b.status === 'CONFIRMED').length,
        pendingAppeals: appeals.filter(
          (a) => a.status === 'SUBMITTED' || a.status === 'UNDER_REVIEW',
        ).length,
      };
    } catch (err) {
      mapFirestoreError(err, 'getAdminOverviewStats');
    }
  }
}
