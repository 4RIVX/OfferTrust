import {
  matchesOfferSearch,
  paginateItems,
  sortOffersNewestFirst,
  validateOfferStatusTransition,
  validateVerificationTransition,
} from '../../src/shared/domain.ts';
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
import { sanitizeText } from '../security.ts';
import type { PrivateDocumentStorageAdapter } from '../storage.ts';
import type { OfferCountFilter, OfferListFilter } from './types.ts';
import { createDemoSeedData } from './demoSeed.ts';
import {
  type DatabaseHealthReport,
  type OfferConsentGrant,
  type OfferTrustDatabase,
  type OfferTrustRepository,
  RepositoryHttpError,
} from './types.ts';

function cloneDb(db: OfferTrustDatabase): OfferTrustDatabase {
  return structuredClone(db);
}

export class InMemoryRepository implements OfferTrustRepository {
  readonly driverName = 'memory' as const;
  readonly isDemoRepository: boolean;
  private state: OfferTrustDatabase;
  private readonly storage?: PrivateDocumentStorageAdapter;
  private mutex: Promise<void> = Promise.resolve();

  constructor(options: {
    isDemo?: boolean;
    seed?: OfferTrustDatabase;
    storage?: PrivateDocumentStorageAdapter;
  } = {}) {
    this.isDemoRepository = Boolean(options.isDemo);
    this.storage = options.storage;
    if (options.seed) {
      this.state = cloneDb(options.seed);
    } else if (this.isDemoRepository) {
      this.state = createDemoSeedData(this.storage);
    } else {
      this.state = {
        users: [],
        organizations: [],
        organizationMembers: [],
        offers: [],
        offerDocuments: [],
        verificationRequests: [],
        verificationEvents: [],
        consentRequests: [],
        offerConsentGrants: [],
        fraudReports: [],
        investigations: [],
        evidenceRecords: [],
        blacklistRecords: [],
        appeals: [],
        notifications: [],
        auditLogs: [],
      };
    }
  }

  private async runTx<T>(fn: () => Promise<T> | T): Promise<T> {
    let release!: () => void;
    const prev = this.mutex;
    this.mutex = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  async resetDemoData(): Promise<void> {
    if (!this.isDemoRepository) {
      throw new RepositoryHttpError(403, 'FORBIDDEN', 'Reset is restricted to demo sandbox.');
    }
    await this.runTx(() => {
      this.state = createDemoSeedData(this.storage);
    });
  }

  async checkHealth(): Promise<DatabaseHealthReport> {
    const start = Date.now();
    return {
      ok: true,
      driver: 'memory',
      latencyMs: Date.now() - start,
      message: this.isDemoRepository
        ? 'Isolated synthetic demo repository ready.'
        : 'In-memory test repository ready.',
    };
  }

  async getUserByUid(uid: string): Promise<UserProfile | null> {
    const found = this.state.users.find((u) => u.uid === uid);
    return found ? structuredClone(found) : null;
  }

  async findUserByEmail(email: string): Promise<UserProfile | null> {
    const lower = email.trim().toLowerCase();
    const found = this.state.users.find((u) => u.email.toLowerCase() === lower);
    return found ? structuredClone(found) : null;
  }

  async listUsers(): Promise<UserProfile[]> {
    return structuredClone(this.state.users);
  }

  async bootstrapPlatformAdmin(profile: UserProfile, audit: AuditLog): Promise<UserProfile> {
    return this.runTx(() => {
      const existing = this.state.users.find((u) => u.uid === profile.uid);
      if (existing) return structuredClone(existing);
      const record = structuredClone({ ...profile, isDemo: this.isDemoRepository });
      this.state.users.push(record);
      this.state.auditLogs.unshift(structuredClone({ ...audit, isDemo: this.isDemoRepository }));
      return structuredClone(record);
    });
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
    return this.runTx(() => {
      const existing = this.state.users.find((u) => u.uid === params.profile.uid);
      if (existing) {
        throw new RepositoryHttpError(
          409,
          'PROFILE_EXISTS',
          'Profile already exists. Role changes require Platform Administrator approval.',
        );
      }

      let createdOrg: Organization | null = null;
      let createdMember: OrganizationMember | null = null;
      const profileToSave = structuredClone({
        ...params.profile,
        isDemo: this.isDemoRepository,
      });

      if (params.existingOrgName) {
        const matched = this.state.organizations.find(
          (o) => o.name.toLowerCase() === params.existingOrgName!.toLowerCase(),
        );
        if (matched && params.buildMember) {
          profileToSave.organizationId = matched.id;
          createdMember = structuredClone({
            ...params.buildMember(matched.id),
            isDemo: this.isDemoRepository,
          });
          this.state.organizationMembers.unshift(createdMember);
        } else if (params.newOrg) {
          createdOrg = structuredClone({
            ...params.newOrg,
            isDemo: this.isDemoRepository,
          });
          this.state.organizations.push(createdOrg);
          profileToSave.organizationId = createdOrg.id;
          if (params.newMember) {
            createdMember = structuredClone({
              ...params.newMember,
              isDemo: this.isDemoRepository,
            });
            this.state.organizationMembers.unshift(createdMember);
          }
        }
      }

      this.state.users.push(profileToSave);
      this.state.auditLogs.unshift(
        structuredClone({ ...params.audit, isDemo: this.isDemoRepository }),
      );

      return {
        profile: structuredClone(profileToSave),
        organization: createdOrg ? structuredClone(createdOrg) : null,
        member: createdMember ? structuredClone(createdMember) : null,
      };
    });
  }

  async updateUserProfile(
    uid: string,
    patch: Partial<Pick<UserProfile, 'displayName' | 'phone' | 'location' | 'headline'>>,
    audit: AuditLog,
  ): Promise<UserProfile | null> {
    return this.runTx(() => {
      const user = this.state.users.find((u) => u.uid === uid);
      if (!user) return null;
      if (patch.displayName !== undefined) user.displayName = patch.displayName;
      if (patch.phone !== undefined) user.phone = patch.phone;
      if (patch.location !== undefined) user.location = patch.location;
      if (patch.headline !== undefined) user.headline = patch.headline;
      user.updatedAt = new Date().toISOString();
      this.state.auditLogs.unshift(
        structuredClone({ ...audit, isDemo: this.isDemoRepository }),
      );
      return structuredClone(user);
    });
  }

  async getOrganizationById(id: string): Promise<Organization | null> {
    const found = this.state.organizations.find((o) => o.id === id);
    return found ? structuredClone(found) : null;
  }

  async findOrganizationByName(name: string): Promise<Organization | null> {
    const lower = name.trim().toLowerCase();
    const found = this.state.organizations.find((o) => o.name.toLowerCase() === lower);
    return found ? structuredClone(found) : null;
  }

  async listOrganizations(): Promise<Organization[]> {
    return structuredClone(this.state.organizations);
  }

  async upsertOrganization(params: {
    adminUid: string;
    canUpdateExisting: boolean;
    existingOrgId?: string;
    orgPayload: Organization;
    adminMember: OrganizationMember;
    audit: AuditLog;
  }): Promise<{ organization: Organization; updated: boolean }> {
    return this.runTx(() => {
      if (params.canUpdateExisting && params.existingOrgId) {
        const existing = this.state.organizations.find((o) => o.id === params.existingOrgId);
        if (existing) {
          if (existing.verificationStatus === 'SUSPENDED') {
            throw new RepositoryHttpError(
              403,
              'ORG_SUSPENDED',
              'Suspended organizations cannot re-submit verification without Platform Admin review.',
            );
          }
          if (
            existing.adminUid === params.adminUid &&
            existing.verificationStatus !== 'VERIFIED'
          ) {
            existing.name = params.orgPayload.name;
            existing.domain = params.orgPayload.domain;
            existing.registrationNumber = params.orgPayload.registrationNumber;
            existing.industry = params.orgPayload.industry;
            existing.headquarters = params.orgPayload.headquarters;
            existing.verificationDocSummary = params.orgPayload.verificationDocSummary;
            existing.verificationStatus = 'PENDING';
            existing.updatedAt = params.orgPayload.updatedAt;
            this.state.auditLogs.unshift(
              structuredClone({ ...params.audit, isDemo: this.isDemoRepository }),
            );
            return { organization: structuredClone(existing), updated: true };
          }
        }
      }

      const created = structuredClone({
        ...params.orgPayload,
        isDemo: this.isDemoRepository,
      });
      this.state.organizations.unshift(created);

      const adminUser = this.state.users.find((u) => u.uid === params.adminUid);
      if (adminUser && !adminUser.organizationId) {
        adminUser.organizationId = created.id;
        adminUser.updatedAt = created.updatedAt;
      }

      const existingMembership = this.state.organizationMembers.find(
        (m) => m.organizationId === created.id && m.userUid === params.adminUid,
      );
      if (!existingMembership) {
        this.state.organizationMembers.unshift(
          structuredClone({
            ...params.adminMember,
            isDemo: this.isDemoRepository,
          }),
        );
      }

      this.state.auditLogs.unshift(
        structuredClone({ ...params.audit, isDemo: this.isDemoRepository }),
      );
      return { organization: structuredClone(created), updated: false };
    });
  }

  async verifyOrganizationDecision(params: {
    orgId: string;
    decision: 'VERIFIED' | 'REJECTED' | 'SUSPENDED' | 'UNDER_REVIEW';
    audit: AuditLog;
  }): Promise<Organization | null> {
    return this.runTx(() => {
      const org = this.state.organizations.find((o) => o.id === params.orgId);
      if (!org) return null;

      const now = new Date().toISOString();
      org.verificationStatus = params.decision;
      org.updatedAt = now;

      if (params.decision === 'VERIFIED') {
        for (const u of this.state.users) {
          if (
            u.organizationId === org.id &&
            u.uid === org.adminUid &&
            (u.onboardingState === 'VERIFICATION_PENDING' || u.onboardingState === 'SUSPENDED')
          ) {
            u.onboardingState = 'VERIFIED';
            u.updatedAt = now;
          }
        }
        const adminMember = this.state.organizationMembers.find(
          (m) => m.organizationId === org.id && m.userUid === org.adminUid,
        );
        if (adminMember) {
          adminMember.status = 'ACTIVE';
          adminMember.updatedAt = now;
        } else {
          const adminUser = this.state.users.find((u) => u.uid === org.adminUid);
          this.state.organizationMembers.unshift({
            id: `${org.id}_${org.adminUid}`,
            organizationId: org.id,
            userUid: org.adminUid,
            userName: adminUser?.displayName || 'Organization Admin',
            userEmail: adminUser?.email || '',
            memberRole: 'COMPANY_ADMIN',
            canVerifyOffers: true,
            canIssueOffers: true,
            status: 'ACTIVE',
            isDemo: this.isDemoRepository,
            createdAt: now,
            updatedAt: now,
          });
        }
      } else if (params.decision === 'REJECTED' || params.decision === 'SUSPENDED') {
        for (const m of this.state.organizationMembers) {
          if (m.organizationId === org.id && m.status === 'ACTIVE') {
            m.status = 'REVOKED';
            m.updatedAt = now;
          }
        }
        for (const u of this.state.users) {
          if (u.organizationId === org.id && u.role !== 'PLATFORM_ADMIN') {
            u.onboardingState = params.decision === 'SUSPENDED' ? 'SUSPENDED' : 'REJECTED';
            u.updatedAt = now;
          }
        }
      }

      this.state.auditLogs.unshift(
        structuredClone({ ...params.audit, isDemo: this.isDemoRepository }),
      );
      return structuredClone(org);
    });
  }

  async getOrgMember(organizationId: string, userUid: string): Promise<OrganizationMember | null> {
    const found = this.state.organizationMembers.find(
      (m) => m.organizationId === organizationId && m.userUid === userUid && m.status === 'ACTIVE',
    );
    return found ? structuredClone(found) : null;
  }

  async getOrgMemberById(memberId: string): Promise<OrganizationMember | null> {
    const found = this.state.organizationMembers.find((m) => m.id === memberId);
    return found ? structuredClone(found) : null;
  }

  async listOrgMembers(organizationId?: string): Promise<OrganizationMember[]> {
    const list = organizationId
      ? this.state.organizationMembers.filter((m) => m.organizationId === organizationId)
      : this.state.organizationMembers;
    return structuredClone(list);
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
    return this.runTx(() => {
      const org = this.state.organizations.find((o) => o.id === params.organizationId);
      if (!org) {
        throw new RepositoryHttpError(404, 'ORG_NOT_FOUND', 'Organization not found.');
      }
      const now = new Date().toISOString();
      const existingUser = this.state.users.find(
        (u) => u.email.toLowerCase() === params.userEmail.toLowerCase(),
      );
      const userUid = existingUser?.uid || params.fallbackUid;
      const memberId = `${params.organizationId}_${userUid}`;
      const existingMember = this.state.organizationMembers.find((m) => m.id === memberId);

      let member: OrganizationMember;
      if (existingMember) {
        existingMember.memberRole = params.memberRole;
        existingMember.canVerifyOffers = params.canVerifyOffers;
        existingMember.canIssueOffers = params.canIssueOffers;
        existingMember.status = 'ACTIVE';
        existingMember.updatedAt = now;
        member = existingMember;
      } else {
        member = {
          id: memberId,
          organizationId: params.organizationId,
          userUid,
          userName: params.displayName,
          userEmail: params.userEmail,
          memberRole: params.memberRole,
          canVerifyOffers: params.canVerifyOffers,
          canIssueOffers: params.canIssueOffers,
          status: 'ACTIVE',
          isDemo: this.isDemoRepository,
          createdAt: now,
          updatedAt: now,
        };
        this.state.organizationMembers.unshift(member);
      }

      if (existingUser && org.verificationStatus === 'VERIFIED') {
        existingUser.organizationId = params.organizationId;
        existingUser.onboardingState = 'VERIFIED';
        existingUser.updatedAt = now;
      }

      this.state.auditLogs.unshift(
        structuredClone({
          ...params.audit,
          targetEntity: `orgMember:${member.id}`,
          isDemo: this.isDemoRepository,
        }),
      );
      return structuredClone(member);
    });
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
    return this.runTx(() => {
      const member = this.state.organizationMembers.find((m) => m.id === params.memberId);
      if (!member) return null;

      if (typeof params.patch.canVerifyOffers === 'boolean') {
        member.canVerifyOffers = params.patch.canVerifyOffers;
      }
      if (typeof params.patch.canIssueOffers === 'boolean') {
        member.canIssueOffers = params.patch.canIssueOffers;
      }
      if (params.patch.status) {
        member.status = params.patch.status;
      }
      member.updatedAt = new Date().toISOString();

      const linkedUser = this.state.users.find((u) => u.uid === member.userUid);
      const org = this.state.organizations.find((o) => o.id === member.organizationId);
      if (linkedUser) {
        if (member.status === 'ACTIVE' && org?.verificationStatus === 'VERIFIED') {
          linkedUser.onboardingState = 'VERIFIED';
          linkedUser.updatedAt = member.updatedAt;
        } else if (member.status === 'REVOKED' && linkedUser.uid !== org?.adminUid) {
          linkedUser.onboardingState = 'VERIFICATION_PENDING';
          linkedUser.updatedAt = member.updatedAt;
        }
      }

      this.state.auditLogs.unshift(
        structuredClone({ ...params.audit, isDemo: this.isDemoRepository }),
      );
      return structuredClone(member);
    });
  }

  async createOfferDocument(params: {
    doc: OfferDocument;
    adminNotifications: NotificationItem[];
    audit: AuditLog;
  }): Promise<OfferDocument> {
    return this.runTx(() => {
      const existingDup = this.state.offerDocuments.find(
        (d) => d.sha256 === params.doc.sha256 && d.id !== params.doc.id,
      );
      const doc = structuredClone({
        ...params.doc,
        duplicateOfDocumentId: params.doc.duplicateOfDocumentId ?? existingDup?.id,
        isDemo: this.isDemoRepository,
      });
      this.state.offerDocuments.push(doc);
      for (const notif of params.adminNotifications) {
        this.state.notifications.unshift(
          structuredClone({ ...notif, isDemo: this.isDemoRepository }),
        );
      }
      this.state.auditLogs.unshift(
        structuredClone({ ...params.audit, isDemo: this.isDemoRepository }),
      );
      return structuredClone(doc);
    });
  }

  async getOfferDocumentById(docId: string): Promise<OfferDocument | null> {
    const found = this.state.offerDocuments.find((d) => d.id === docId);
    return found ? structuredClone(found) : null;
  }

  async listOfferDocuments(): Promise<OfferDocument[]> {
    return structuredClone(this.state.offerDocuments);
  }

  async findDocumentBySha256(sha256: string): Promise<OfferDocument | null> {
    const found = this.state.offerDocuments.find((d) => d.sha256 === sha256);
    return found ? structuredClone(found) : null;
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
    return this.runTx(() => {
      const offer = structuredClone({ ...params.offer, isDemo: this.isDemoRepository });
      const vReq = structuredClone({
        ...params.verificationRequest,
        isDemo: this.isDemoRepository,
      });

      let linkedDoc: OfferDocument | null = null;
      if (params.documentId) {
        const doc = this.state.offerDocuments.find(
          (d) => d.id === params.documentId && d.ownerUid === params.actorUid,
        );
        if (!doc) {
          throw new RepositoryHttpError(
            400,
            'INVALID_DOCUMENT',
            'Referenced document was not found for your account.',
          );
        }
        if (doc.offerId !== 'pending_link') {
          throw new RepositoryHttpError(
            400,
            'DOCUMENT_ALREADY_LINKED',
            'Document is already linked to an offer submission.',
          );
        }
        doc.offerId = offer.id;
        linkedDoc = structuredClone(doc);
      }

      this.state.offers.unshift(offer);
      this.state.verificationRequests.unshift(vReq);
      this.state.auditLogs.unshift(
        structuredClone({ ...params.audit, isDemo: this.isDemoRepository }),
      );

      return {
        offer: structuredClone(offer),
        offerDocument: linkedDoc,
        verificationRequest: structuredClone(vReq),
      };
    });
  }

  async getOfferById(offerId: string): Promise<Offer | null> {
    const found = this.state.offers.find((o) => o.id === offerId);
    return found ? structuredClone(found) : null;
  }

  async listOffers(filter?: OfferListFilter): Promise<Offer[]> {
    let items = this.state.offers;
    if (filter?.candidateUid) {
      items = items.filter((o) => o.candidateUid === filter.candidateUid);
    }
    if (filter?.organizationId) {
      items = items.filter((o) => o.organizationId === filter.organizationId);
    }
    if (filter?.status) {
      items = items.filter((o) => o.verificationStatus === filter.status);
    }
    if (filter?.search) {
      items = items.filter((offer) =>
        matchesOfferSearch(offer, filter.search!, filter.searchFields),
      );
    }
    const sorted = sortOffersNewestFirst(items);
    return structuredClone(
      filter?.limit === undefined
        ? sorted
        : paginateItems(sorted, filter.limit, filter.offset ?? 0),
    );
  }

  async countOffers(filter?: OfferCountFilter): Promise<number> {
    return (await this.listOffers(filter)).length;
  }

  async updateOfferLifecycleStatus(params: {
    offerId: string;
    nextStatus: OfferStatus;
    actorUid: string;
    actorRole: UserRole;
    actorOrgId?: string;
    audit: AuditLog;
  }): Promise<Offer> {
    return this.runTx(() => {
      const offer = this.state.offers.find((o) => o.id === params.offerId);
      if (!offer) {
        throw new RepositoryHttpError(404, 'NOT_FOUND', 'Offer not found.');
      }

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
      offer.offerStatus = params.nextStatus;
      offer.updatedAt = new Date().toISOString();

      this.state.auditLogs.unshift(
        structuredClone({
          ...params.audit,
          metadataSummary: `${previous} -> ${offer.offerStatus}`,
          isDemo: this.isDemoRepository,
        }),
      );
      return structuredClone(offer);
    });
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
    return this.runTx(() => {
      const offer = this.state.offers.find((o) => o.id === params.offerId);
      if (!offer) {
        throw new RepositoryHttpError(404, 'NOT_FOUND', 'Offer not found.');
      }

      let verifiedOrgId: string | undefined;
      let canVerifyOffers = false;
      if (params.actor.role === 'HR' || params.actor.role === 'COMPANY_ADMIN') {
        if (params.actor.onboardingState !== 'VERIFIED' || !params.actor.organizationId) {
          throw new RepositoryHttpError(
            403,
            'ORG_UNVERIFIED',
            'Verified organization membership is required before reviewing or verifying offers.',
          );
        }
        const actorOrg = this.state.organizations.find(
          (o) => o.id === params.actor.organizationId,
        );
        const member = this.state.organizationMembers.find(
          (m) =>
            m.organizationId === params.actor.organizationId &&
            m.userUid === params.actor.uid &&
            m.status === 'ACTIVE',
        );
        if (!actorOrg || actorOrg.verificationStatus !== 'VERIFIED' || !member) {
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
      offer.verificationStatus = params.decision;
      offer.rejectionReason =
        params.decision === 'REJECTED' ? sanitizeText(params.reason) : undefined;
      offer.updatedAt = now;

      const vReq = this.state.verificationRequests.find((v) => v.offerId === offer.id);
      if (vReq) {
        vReq.status = params.decision;
        vReq.stage = 'FINAL_DECISION';
        vReq.updatedAt = now;
      }

      const event: VerificationEvent = {
        id: params.eventId,
        offerId: offer.id,
        reviewerUid: params.actor.uid,
        reviewerName: params.actor.displayName,
        previousStatus,
        newStatus: params.decision,
        reason: sanitizeText(params.reason),
        isDemo: this.isDemoRepository,
        createdAt: now,
      };
      this.state.verificationEvents.unshift(event);

      this.state.notifications.unshift({
        id: params.notificationId,
        recipientUid: offer.candidateUid,
        title: `Offer Verification ${params.decision}`,
        message: `Offer ${offer.internalOfferId} (${offer.companyName}) updated from ${previousStatus} to ${params.decision}.`,
        read: false,
        isDemo: this.isDemoRepository,
        createdAt: now,
      });

      this.state.auditLogs.unshift(
        structuredClone({
          ...params.audit,
          metadataSummary: `${previousStatus} -> ${params.decision}: ${params.reason}`,
          isDemo: this.isDemoRepository,
        }),
      );

      return { offer: structuredClone(offer), event: structuredClone(event) };
    });
  }

  async listVerificationRequests(): Promise<VerificationRequest[]> {
    return structuredClone(this.state.verificationRequests);
  }

  async listVerificationEvents(offerId?: string): Promise<VerificationEvent[]> {
    const items = offerId
      ? this.state.verificationEvents.filter((e) => e.offerId === offerId)
      : this.state.verificationEvents;
    return structuredClone(items);
  }

  async listConsentRequests(filter?: {
    candidateUid?: string;
    organizationId?: string;
    requestingHrUid?: string;
    offerId?: string;
  }): Promise<ConsentRequest[]> {
    let items = this.state.consentRequests;
    if (filter?.candidateUid) {
      items = items.filter((c) => c.candidateUid === filter.candidateUid);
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
    if (filter?.offerId) {
      items = items.filter((c) => c.offerId === filter.offerId);
    }
    return structuredClone(items);
  }

  async getConsentRequestById(consentId: string): Promise<ConsentRequest | null> {
    const found = this.state.consentRequests.find((c) => c.id === consentId);
    return found ? structuredClone(found) : null;
  }

  private upsertGrant(consent: ConsentRequest): void {
    const grants = this.state.offerConsentGrants ?? [];
    this.state.offerConsentGrants = grants;
    const grantId = `${consent.offerId}_${consent.requestingHrUid}`;
    const existing = grants.find((g) => g.id === grantId);
    const nextGrant: OfferConsentGrant = {
      id: grantId,
      offerId: consent.offerId,
      candidateUid: consent.candidateUid,
      requestingHrUid: consent.requestingHrUid,
      organizationId: consent.organizationId,
      status: consent.status,
      expiresAtMs: Date.parse(consent.expiresAt),
      revokedAt: consent.revokedAt,
      updatedAt: new Date().toISOString(),
    };
    if (existing) {
      Object.assign(existing, nextGrant);
    } else {
      grants.push(nextGrant);
    }
  }

  async createConsentRequest(params: {
    consent: ConsentRequest;
    notification: NotificationItem;
    audit: AuditLog;
  }): Promise<ConsentRequest> {
    return this.runTx(() => {
      const offer = this.state.offers.find((o) => o.id === params.consent.offerId);
      if (!offer) {
        throw new RepositoryHttpError(404, 'NOT_FOUND', 'Target offer not found.');
      }
      if (offer.candidateUid === params.consent.requestingHrUid) {
        throw new RepositoryHttpError(
          400,
          'INVALID_TARGET',
          'Cannot request consent for your own offer.',
        );
      }
      const consent = structuredClone({
        ...params.consent,
        isDemo: this.isDemoRepository,
      });
      this.state.consentRequests.unshift(consent);
      this.state.notifications.unshift(
        structuredClone({ ...params.notification, isDemo: this.isDemoRepository }),
      );
      this.state.auditLogs.unshift(
        structuredClone({ ...params.audit, isDemo: this.isDemoRepository }),
      );
      return structuredClone(consent);
    });
  }

  async transitionConsentStatus(params: {
    consentId: string;
    candidateUid: string;
    action: 'APPROVED' | 'REJECTED' | 'REVOKED';
    notification?: NotificationItem;
    audit: AuditLog;
  }): Promise<ConsentRequest> {
    return this.runTx(() => {
      const consent = this.state.consentRequests.find((c) => c.id === params.consentId);
      if (!consent) {
        throw new RepositoryHttpError(404, 'NOT_FOUND', 'Consent request not found.');
      }
      if (consent.candidateUid !== params.candidateUid) {
        throw new RepositoryHttpError(
          403,
          'FORBIDDEN',
          'Only the owning candidate can manage compensation consent.',
        );
      }
      if (params.action === 'APPROVED' || params.action === 'REJECTED') {
        if (consent.status !== 'PENDING') {
          throw new RepositoryHttpError(
            400,
            'INVALID_STATE',
            `Cannot ${params.action.toLowerCase()} consent from state ${consent.status}.`,
          );
        }
        consent.status = params.action;
      } else {
        if (consent.status !== 'APPROVED') {
          throw new RepositoryHttpError(
            400,
            'INVALID_STATE',
            'Only active approved consent can be revoked.',
          );
        }
        consent.status = 'REVOKED';
        consent.revokedAt = new Date().toISOString();
      }

      this.upsertGrant(consent);
      if (params.notification) {
        this.state.notifications.unshift(
          structuredClone({ ...params.notification, isDemo: this.isDemoRepository }),
        );
      }
      this.state.auditLogs.unshift(
        structuredClone({ ...params.audit, isDemo: this.isDemoRepository }),
      );
      return structuredClone(consent);
    });
  }

  async createFraudReportWithInvestigation(params: {
    report: FraudReport;
    investigation: Investigation;
    notifications: NotificationItem[];
    audit: AuditLog;
  }): Promise<FraudReport> {
    return this.runTx(() => {
      const report = structuredClone({ ...params.report, isDemo: this.isDemoRepository });
      const inv = structuredClone({
        ...params.investigation,
        isDemo: this.isDemoRepository,
      });
      this.state.fraudReports.unshift(report);
      this.state.investigations.unshift(inv);
      for (const notif of params.notifications) {
        this.state.notifications.unshift(
          structuredClone({ ...notif, isDemo: this.isDemoRepository }),
        );
      }
      this.state.auditLogs.unshift(
        structuredClone({ ...params.audit, isDemo: this.isDemoRepository }),
      );
      return structuredClone(report);
    });
  }

  async listFraudReports(reporterUid?: string): Promise<FraudReport[]> {
    const items = reporterUid
      ? this.state.fraudReports.filter((r) => r.reporterUid === reporterUid)
      : this.state.fraudReports;
    return structuredClone(items);
  }

  async updateFraudReportAndInvestigation(params: {
    reportId: string;
    status: FraudReportStatus;
    findings: string;
    audit: AuditLog;
  }): Promise<{ report: FraudReport; investigation: Investigation | null } | null> {
    return this.runTx(() => {
      const report = this.state.fraudReports.find((r) => r.id === params.reportId);
      if (!report) return null;

      const now = new Date().toISOString();
      report.status = params.status;
      report.updatedAt = now;

      const inv = this.state.investigations.find((i) => i.fraudReportId === report.id);
      if (inv) {
        inv.status =
          params.status === 'REPORT_SUBMITTED' || params.status === 'APPEALED'
            ? 'UNDER_INVESTIGATION'
            : params.status;
        inv.findings = params.findings;
        inv.updatedAt = now;
      }

      this.state.auditLogs.unshift(
        structuredClone({ ...params.audit, isDemo: this.isDemoRepository }),
      );
      return {
        report: structuredClone(report),
        investigation: inv ? structuredClone(inv) : null,
      };
    });
  }

  async listInvestigationsBundle(): Promise<{
    investigations: Investigation[];
    evidenceRecords: EvidenceRecord[];
    fraudReports: FraudReport[];
  }> {
    return {
      investigations: structuredClone(this.state.investigations),
      evidenceRecords: structuredClone(this.state.evidenceRecords),
      fraudReports: structuredClone(this.state.fraudReports),
    };
  }

  async addEvidenceRecord(params: {
    evidence: EvidenceRecord;
    audit: AuditLog;
  }): Promise<EvidenceRecord | null> {
    return this.runTx(() => {
      const inv = this.state.investigations.find((i) => i.id === params.evidence.investigationId);
      if (!inv) return null;
      const ev = structuredClone({ ...params.evidence, isDemo: this.isDemoRepository });
      this.state.evidenceRecords.unshift(ev);
      this.state.auditLogs.unshift(
        structuredClone({ ...params.audit, isDemo: this.isDemoRepository }),
      );
      return structuredClone(ev);
    });
  }

  async listBlacklistRecords(): Promise<BlacklistRecord[]> {
    return structuredClone(this.state.blacklistRecords);
  }

  async createBlacklistDecision(params: {
    record: BlacklistRecord;
    audit: AuditLog;
  }): Promise<BlacklistRecord> {
    return this.runTx(() => {
      const inv = this.state.investigations.find((i) => i.id === params.record.investigationId);
      const ev = this.state.evidenceRecords.find(
        (e) =>
          e.id === params.record.evidenceRecordId &&
          e.investigationId === params.record.investigationId,
      );
      if (!inv || !ev || !ev.verifiedByAdmin) {
        throw new RepositoryHttpError(
          400,
          'VERIFIED_EVIDENCE_REQUIRED',
          'Blacklist decisions require an active investigation and verified supporting evidence.',
        );
      }

      const record = structuredClone({ ...params.record, isDemo: this.isDemoRepository });
      this.state.blacklistRecords.unshift(record);
      this.state.auditLogs.unshift(
        structuredClone({ ...params.audit, isDemo: this.isDemoRepository }),
      );
      return structuredClone(record);
    });
  }

  async listAppeals(appellantUid?: string): Promise<Appeal[]> {
    const items = appellantUid
      ? this.state.appeals.filter((a) => a.appellantUid === appellantUid)
      : this.state.appeals;
    return structuredClone(items);
  }

  async createAppeal(params: {
    appeal: Appeal;
    actorUid: string;
    actorRole: UserRole;
    actorOrgId?: string;
    isVerifiedOrgMember: boolean;
    audit: AuditLog;
  }): Promise<Appeal> {
    return this.runTx(() => {
      const now = new Date().toISOString();
      let targetBlacklist: BlacklistRecord | undefined;

      if (params.appeal.targetType === 'BLACKLIST') {
        targetBlacklist = this.state.blacklistRecords.find(
          (b) => b.id === params.appeal.targetRecordId,
        );
        if (!targetBlacklist) {
          throw new RepositoryHttpError(404, 'NOT_FOUND', 'Referenced blacklist record not found.');
        }

        const isSubjectUser = targetBlacklist.targetEntityId === params.actorUid;
        const isSubjectCompanyAdmin =
          params.actorRole === 'COMPANY_ADMIN' &&
          params.isVerifiedOrgMember &&
          Boolean(params.actorOrgId) &&
          ((targetBlacklist.entityType === 'COMPANY' &&
            targetBlacklist.targetEntityId === params.actorOrgId) ||
            (targetBlacklist.entityType === 'HR' &&
              this.state.organizationMembers.some(
                (m) =>
                  m.organizationId === params.actorOrgId &&
                  m.userUid === targetBlacklist!.targetEntityId,
              )));

        if (!isSubjectUser && !isSubjectCompanyAdmin && params.actorRole !== 'PLATFORM_ADMIN') {
          throw new RepositoryHttpError(
            403,
            'FORBIDDEN',
            'You are not authorized to file an appeal against this enforcement record.',
          );
        }
      } else {
        const targetOffer = this.state.offers.find((o) => o.id === params.appeal.targetRecordId);
        if (!targetOffer) {
          throw new RepositoryHttpError(404, 'NOT_FOUND', 'Referenced offer record not found.');
        }
        if (targetOffer.verificationStatus !== 'REJECTED') {
          throw new RepositoryHttpError(
            400,
            'INVALID_STATE',
            'Offer rejection appeals can only be submitted for rejected offers.',
          );
        }
        const isOwnerOrOrg =
          targetOffer.candidateUid === params.actorUid ||
          (params.isVerifiedOrgMember &&
            Boolean(params.actorOrgId) &&
            targetOffer.organizationId === params.actorOrgId);
        if (!isOwnerOrOrg && params.actorRole !== 'PLATFORM_ADMIN') {
          throw new RepositoryHttpError(
            403,
            'FORBIDDEN',
            'You are not authorized to appeal this offer verification decision.',
          );
        }
      }

      const appeal = structuredClone({ ...params.appeal, isDemo: this.isDemoRepository });
      this.state.appeals.unshift(appeal);
      if (targetBlacklist) {
        targetBlacklist.status = 'APPEALED';
        targetBlacklist.updatedAt = now;
      }
      this.state.auditLogs.unshift(
        structuredClone({ ...params.audit, isDemo: this.isDemoRepository }),
      );
      return structuredClone(appeal);
    });
  }

  async resolveAppeal(params: {
    appealId: string;
    status: 'UNDER_REVIEW' | 'UPHELD' | 'DENIED';
    resolutionNote: string;
    audit: AuditLog;
  }): Promise<Appeal | null> {
    return this.runTx(() => {
      const appeal = this.state.appeals.find((a) => a.id === params.appealId);
      if (!appeal) return null;
      const now = new Date().toISOString();
      appeal.status = params.status;
      appeal.resolutionNote = params.resolutionNote;
      appeal.updatedAt = now;

      if (appeal.targetType === 'BLACKLIST' && params.status === 'UPHELD') {
        const bl = this.state.blacklistRecords.find((b) => b.id === appeal.targetRecordId);
        if (bl) {
          bl.status = 'OVERTURNED';
          bl.updatedAt = now;
        }
      }

      this.state.auditLogs.unshift(
        structuredClone({ ...params.audit, isDemo: this.isDemoRepository }),
      );
      return structuredClone(appeal);
    });
  }

  async listNotifications(recipientUid: string): Promise<NotificationItem[]> {
    return structuredClone(
      this.state.notifications.filter((n) => n.recipientUid === recipientUid),
    );
  }

  async markNotificationRead(notifId: string, recipientUid: string): Promise<NotificationItem | null> {
    return this.runTx(() => {
      const notif = this.state.notifications.find(
        (n) => n.id === notifId && n.recipientUid === recipientUid,
      );
      if (!notif) return null;
      notif.read = true;
      return structuredClone(notif);
    });
  }

  async appendAuditLog(audit: AuditLog): Promise<void> {
    await this.runTx(() => {
      this.state.auditLogs.unshift(
        structuredClone({ ...audit, isDemo: this.isDemoRepository }),
      );
    });
  }

  async listAuditLogs(options: {
    actorUid?: string;
    targetEntity?: string;
    limit?: number;
    offset?: number;
  }): Promise<AuditLog[]> {
    let logs = this.state.auditLogs;
    if (options.actorUid) {
      logs = logs.filter((a) => a.actorUid === options.actorUid);
    }
    if (options.targetEntity) {
      logs = logs.filter((a) => a.targetEntity === options.targetEntity);
    }
    const max = options.limit ?? 100;
    const offset = options.offset ?? 0;
    return structuredClone(logs.slice(offset, offset + max));
  }

  async countAuditLogs(options: { actorUid?: string; targetEntity?: string }): Promise<number> {
    let logs = this.state.auditLogs;
    if (options.actorUid) {
      logs = logs.filter((a) => a.actorUid === options.actorUid);
    }
    if (options.targetEntity) {
      logs = logs.filter((a) => a.targetEntity === options.targetEntity);
    }
    return logs.length;
  }

  async getAnalyticsInputs() {
    return {
      organizations: structuredClone(this.state.organizations),
      offers: structuredClone(this.state.offers),
      investigations: structuredClone(this.state.investigations),
      verificationRequests: structuredClone(this.state.verificationRequests),
      verificationEvents: structuredClone(this.state.verificationEvents),
    };
  }

  async getAdminOverviewStats() {
    return {
      totalUsers: this.state.users.length,
      pendingOrgVerifications: this.state.organizations.filter(
        (o) => o.verificationStatus !== 'VERIFIED',
      ).length,
      totalOffers: this.state.offers.length,
      openFraudReports: this.state.fraudReports.filter((r) => r.status !== 'RESOLVED').length,
      activeBlacklistRecords: this.state.blacklistRecords.filter((b) => b.status === 'CONFIRMED')
        .length,
      pendingAppeals: this.state.appeals.filter(
        (a) => a.status === 'SUBMITTED' || a.status === 'UNDER_REVIEW',
      ).length,
    };
  }
}
