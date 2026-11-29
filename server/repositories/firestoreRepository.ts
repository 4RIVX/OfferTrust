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
import type { DatabaseHealthReport, OfferTrustRepository } from './types.ts';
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
import {
  addEvidenceRecord as addEvidenceRecordInFirestore,
  createFraudReportWithInvestigation as createFraudReportWithInvestigationInFirestore,
  listFraudReports as listFraudReportsFromFirestore,
  listInvestigationsBundle as listInvestigationsBundleFromFirestore,
  updateFraudReportAndInvestigation as updateFraudReportAndInvestigationInFirestore,
} from './firestore/investigations.ts';
import {
  createAppeal as createAppealInFirestore,
  createBlacklistDecision as createBlacklistDecisionInFirestore,
  listAppeals as listAppealsFromFirestore,
  listBlacklistRecords as listBlacklistRecordsFromFirestore,
  resolveAppeal as resolveAppealInFirestore,
} from './firestore/blacklistAppeals.ts';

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
    return createFraudReportWithInvestigationInFirestore(this.context, params);
  }

  async listFraudReports(reporterUid?: string): Promise<FraudReport[]> {
    return listFraudReportsFromFirestore(this.context, reporterUid);
  }

  async updateFraudReportAndInvestigation(params: {
    reportId: string;
    status: FraudReportStatus;
    findings: string;
    audit: AuditLog;
  }): Promise<{ report: FraudReport; investigation: Investigation | null } | null> {
    return updateFraudReportAndInvestigationInFirestore(this.context, params);
  }

  async listInvestigationsBundle(): Promise<{
    investigations: Investigation[];
    evidenceRecords: EvidenceRecord[];
    fraudReports: FraudReport[];
  }> {
    return listInvestigationsBundleFromFirestore(this.context);
  }

  async addEvidenceRecord(params: {
    evidence: EvidenceRecord;
    audit: AuditLog;
  }): Promise<EvidenceRecord | null> {
    return addEvidenceRecordInFirestore(this.context, params);
  }

  async listBlacklistRecords(): Promise<BlacklistRecord[]> {
    return listBlacklistRecordsFromFirestore(this.context);
  }

  async createBlacklistDecision(params: {
    record: BlacklistRecord;
    audit: AuditLog;
  }): Promise<BlacklistRecord> {
    return createBlacklistDecisionInFirestore(this.context, params);
  }

  async listAppeals(appellantUid?: string): Promise<Appeal[]> {
    return listAppealsFromFirestore(this.context, appellantUid);
  }

  async createAppeal(params: {
    appeal: Appeal;
    actorUid: string;
    actorRole: UserRole;
    actorOrgId?: string;
    isVerifiedOrgMember: boolean;
    audit: AuditLog;
  }): Promise<Appeal> {
    return createAppealInFirestore(this.context, params);
  }

  async resolveAppeal(params: {
    appealId: string;
    status: 'UNDER_REVIEW' | 'UPHELD' | 'DENIED';
    resolutionNote: string;
    audit: AuditLog;
  }): Promise<Appeal | null> {
    return resolveAppealInFirestore(this.context, params);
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
