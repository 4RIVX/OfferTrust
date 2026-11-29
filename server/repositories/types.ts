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
import type { OfferSearchField } from '../../src/shared/domain.ts';

export interface OfferListFilter {
  candidateUid?: string;
  organizationId?: string;
  status?: string;
  search?: string;
  searchFields?: readonly OfferSearchField[];
  limit?: number;
  offset?: number;
}

export type OfferCountFilter = Omit<OfferListFilter, 'limit' | 'offset'>;

export interface ConsentRequestListFilter {
  candidateUid?: string;
  organizationId?: string;
  requestingHrUid?: string;
  offerId?: string;
  limit?: number;
}

export interface OfferConsentGrant {
  id: string; // `${offerId}_${requestingHrUid}`
  offerId: string;
  candidateUid: string;
  requestingHrUid: string;
  organizationId: string;
  status: 'APPROVED' | 'REJECTED' | 'REVOKED' | 'EXPIRED' | 'PENDING';
  expiresAtMs: number;
  revokedAt?: string;
  updatedAt: string;
}

export interface OfferTrustDatabase {
  users: UserProfile[];
  organizations: Organization[];
  organizationMembers: OrganizationMember[];
  offers: Offer[];
  offerDocuments: OfferDocument[];
  verificationRequests: VerificationRequest[];
  verificationEvents: VerificationEvent[];
  consentRequests: ConsentRequest[];
  offerConsentGrants?: OfferConsentGrant[];
  fraudReports: FraudReport[];
  investigations: Investigation[];
  evidenceRecords: EvidenceRecord[];
  blacklistRecords: BlacklistRecord[];
  appeals: Appeal[];
  notifications: NotificationItem[];
  auditLogs: AuditLog[];
}

export class DatabaseUnavailableError extends Error {
  readonly code = 'DATABASE_UNAVAILABLE';
  constructor(message: string) {
    super(message);
    this.name = 'DatabaseUnavailableError';
  }
}

export class RepositoryHttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'RepositoryHttpError';
    this.status = status;
    this.code = code;
  }
}

export interface DatabaseHealthReport {
  ok: boolean;
  driver: 'firestore' | 'memory';
  projectId?: string;
  databaseId?: string;
  latencyMs: number;
  message?: string;
}

export interface OfferTrustRepository {
  readonly driverName: 'firestore' | 'memory';
  readonly isDemoRepository: boolean;

  checkHealth(): Promise<DatabaseHealthReport>;

  // Users
  getUserByUid(uid: string): Promise<UserProfile | null>;
  findUserByEmail(email: string): Promise<UserProfile | null>;
  listUsers(): Promise<UserProfile[]>;
  bootstrapPlatformAdmin(profile: UserProfile, audit: AuditLog): Promise<UserProfile>;
  onboardUser(params: {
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
  }>;
  updateUserProfile(
    uid: string,
    patch: Partial<Pick<UserProfile, 'displayName' | 'phone' | 'location' | 'headline'>>,
    audit: AuditLog,
  ): Promise<UserProfile | null>;

  // Organizations & Members
  getOrganizationById(id: string): Promise<Organization | null>;
  findOrganizationByName(name: string): Promise<Organization | null>;
  listOrganizations(): Promise<Organization[]>;
  upsertOrganization(params: {
    adminUid: string;
    canUpdateExisting: boolean;
    existingOrgId?: string;
    orgPayload: Organization;
    adminMember: OrganizationMember;
    audit: AuditLog;
  }): Promise<{ organization: Organization; updated: boolean }>;
  verifyOrganizationDecision(params: {
    orgId: string;
    decision: 'VERIFIED' | 'REJECTED' | 'SUSPENDED' | 'UNDER_REVIEW';
    audit: AuditLog;
  }): Promise<Organization | null>;
  getOrgMember(organizationId: string, userUid: string): Promise<OrganizationMember | null>;
  getOrgMemberById(memberId: string): Promise<OrganizationMember | null>;
  listOrgMembers(organizationId?: string): Promise<OrganizationMember[]>;
  upsertOrgMember(params: {
    organizationId: string;
    userEmail: string;
    displayName: string;
    memberRole: 'HR' | 'COMPANY_ADMIN';
    canVerifyOffers: boolean;
    canIssueOffers: boolean;
    fallbackUid: string;
    audit: AuditLog;
  }): Promise<OrganizationMember>;
  updateOrgMember(params: {
    memberId: string;
    patch: {
      canVerifyOffers?: boolean;
      canIssueOffers?: boolean;
      status?: 'PENDING' | 'ACTIVE' | 'REVOKED';
    };
    audit: AuditLog;
  }): Promise<OrganizationMember | null>;

  // Offer Documents
  createOfferDocument(params: {
    doc: OfferDocument;
    adminNotifications: NotificationItem[];
    audit: AuditLog;
  }): Promise<OfferDocument>;
  getOfferDocumentById(docId: string): Promise<OfferDocument | null>;
  listOfferDocuments(): Promise<OfferDocument[]>;
  findDocumentBySha256(sha256: string): Promise<OfferDocument | null>;

  // Offers & Verifications
  createOfferWithDocument(params: {
    offer: Offer;
    verificationRequest: VerificationRequest;
    documentId?: string;
    actorUid: string;
    audit: AuditLog;
  }): Promise<{
    offer: Offer;
    offerDocument: OfferDocument | null;
    verificationRequest: VerificationRequest;
  }>;
  getOfferById(offerId: string): Promise<Offer | null>;
  listOffers(filter?: OfferListFilter): Promise<Offer[]>;
  countOffers(filter?: OfferCountFilter): Promise<number>;
  updateOfferLifecycleStatus(params: {
    offerId: string;
    nextStatus: OfferStatus;
    actorUid: string;
    actorRole: UserRole;
    actorOrgId?: string;
    audit: AuditLog;
  }): Promise<Offer>;
  verifyOfferDecision(params: {
    offerId: string;
    decision: 'UNDER_REVIEW' | 'VERIFIED' | 'REJECTED';
    reason: string;
    actor: UserProfile;
    eventId: string;
    notificationId: string;
    audit: AuditLog;
  }): Promise<{ offer: Offer; event: VerificationEvent }>;
  listVerificationRequests(): Promise<VerificationRequest[]>;
  listVerificationEvents(offerId?: string): Promise<VerificationEvent[]>;

  // Consent
  listConsentRequests(filter?: ConsentRequestListFilter): Promise<ConsentRequest[]>;
  getConsentRequestById(consentId: string): Promise<ConsentRequest | null>;
  createConsentRequest(params: {
    consent: ConsentRequest;
    notification: NotificationItem;
    audit: AuditLog;
  }): Promise<ConsentRequest>;
  transitionConsentStatus(params: {
    consentId: string;
    candidateUid: string;
    action: 'APPROVED' | 'REJECTED' | 'REVOKED';
    notification?: NotificationItem;
    audit: AuditLog;
  }): Promise<ConsentRequest>;

  // Fraud, Investigations, Evidence, Blacklist, Appeals
  createFraudReportWithInvestigation(params: {
    report: FraudReport;
    investigation: Investigation;
    notifications: NotificationItem[];
    audit: AuditLog;
  }): Promise<FraudReport>;
  listFraudReports(reporterUid?: string): Promise<FraudReport[]>;
  updateFraudReportAndInvestigation(params: {
    reportId: string;
    status: FraudReportStatus;
    findings: string;
    audit: AuditLog;
  }): Promise<{ report: FraudReport; investigation: Investigation | null } | null>;
  listInvestigationsBundle(): Promise<{
    investigations: Investigation[];
    evidenceRecords: EvidenceRecord[];
    fraudReports: FraudReport[];
  }>;
  addEvidenceRecord(params: {
    evidence: EvidenceRecord;
    audit: AuditLog;
  }): Promise<EvidenceRecord | null>;
  listBlacklistRecords(): Promise<BlacklistRecord[]>;
  createBlacklistDecision(params: {
    record: BlacklistRecord;
    audit: AuditLog;
  }): Promise<BlacklistRecord>;
  listAppeals(appellantUid?: string): Promise<Appeal[]>;
  createAppeal(params: {
    appeal: Appeal;
    actorUid: string;
    actorRole: UserRole;
    actorOrgId?: string;
    isVerifiedOrgMember: boolean;
    audit: AuditLog;
  }): Promise<Appeal>;
  resolveAppeal(params: {
    appealId: string;
    status: 'UNDER_REVIEW' | 'UPHELD' | 'DENIED';
    resolutionNote: string;
    audit: AuditLog;
  }): Promise<Appeal | null>;

  // Notifications & Audit Logs
  listNotifications(recipientUid: string): Promise<NotificationItem[]>;
  markNotificationRead(notifId: string, recipientUid: string): Promise<NotificationItem | null>;
  appendAuditLog(audit: AuditLog): Promise<void>;
  listAuditLogs(options: {
    actorUid?: string;
    targetEntity?: string;
    limit?: number;
    offset?: number;
  }): Promise<AuditLog[]>;
  countAuditLogs(options: { actorUid?: string; targetEntity?: string }): Promise<number>;

  // Analytics & Admin Overview
  getAnalyticsInputs(): Promise<{
    organizations: Organization[];
    offers: Offer[];
    investigations: Investigation[];
    verificationRequests: VerificationRequest[];
    verificationEvents: VerificationEvent[];
  }>;
  getAdminOverviewStats(): Promise<{
    totalUsers: number;
    pendingOrgVerifications: number;
    totalOffers: number;
    openFraudReports: number;
    activeBlacklistRecords: number;
    pendingAppeals: number;
  }>;

  // Optional demo sandbox reset
  resetDemoData?(): Promise<void>;
}
