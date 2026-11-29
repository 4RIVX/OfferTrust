import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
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
import type {
  ConsentRequestListFilter,
  OfferCountFilter,
  OfferListFilter,
} from './types.ts';
import { sanitizeText } from '../security.ts';
import {
  type DatabaseHealthReport,
  DatabaseUnavailableError,
  type OfferConsentGrant,
  type OfferTrustRepository,
  RepositoryHttpError,
} from './types.ts';

function stripUndefined<T>(value: T): T {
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

function isProductionRecord<T extends { isDemo?: boolean }>(docData: T): T {
  const { isDemo: _ignored, ...rest } = docData as T & { isDemo?: boolean };
  return { ...(rest as T), isDemo: false };
}

function isDemoMarked(docData: unknown): boolean {
  return Boolean(
    docData && typeof docData === 'object' && (docData as { isDemo?: unknown }).isDemo === true,
  );
}

function mapFirestoreError(err: unknown, context: string): never {
  if (err instanceof RepositoryHttpError || err instanceof DatabaseUnavailableError) {
    throw err;
  }
  const msg = err instanceof Error ? err.message : String(err);
  throw new DatabaseUnavailableError(`Firestore operation failed (${context}): ${msg}`);
}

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
    try {
      return await this.db.runTransaction(async (tx) => {
        const userRef = this.col('users').doc(params.profile.uid);
        const existingUserSnap = await tx.get(userRef);
        if (existingUserSnap.exists) {
          throw new RepositoryHttpError(
            409,
            'PROFILE_EXISTS',
            'Profile already exists. Role changes require Platform Administrator approval.',
          );
        }

        let matchedOrg: Organization | null = null;
        if (params.existingOrgName) {
          const orgSnap = await tx.get(this.col('organizations'));
          for (const d of orgSnap.docs) {
            const data = d.data() as Organization;
            if (
              !isDemoMarked(data) &&
              data.name.toLowerCase() === params.existingOrgName.trim().toLowerCase()
            ) {
              matchedOrg = isProductionRecord(data);
              break;
            }
          }
        }

        const profileToSave: UserProfile = {
          ...params.profile,
          isDemo: false,
        };

        let createdOrg: Organization | null = null;
        let createdMember: OrganizationMember | null = null;

        if (params.existingOrgName) {
          if (matchedOrg && params.buildMember) {
            profileToSave.organizationId = matchedOrg.id;
            createdMember = {
              ...params.buildMember(matchedOrg.id),
              isDemo: false,
            };
          } else if (params.newOrg) {
            createdOrg = { ...params.newOrg, isDemo: false };
            profileToSave.organizationId = createdOrg.id;
            if (params.newMember) {
              createdMember = { ...params.newMember, isDemo: false };
            }
          }
        }

        if (createdOrg) {
          tx.set(this.col('organizations').doc(createdOrg.id), stripUndefined(createdOrg));
        }
        if (createdMember) {
          tx.set(
            this.col('organizationMembers').doc(createdMember.id),
            stripUndefined(createdMember),
          );
        }
        tx.set(userRef, stripUndefined(profileToSave));
        tx.set(
          this.col('auditLogs').doc(params.audit.id),
          stripUndefined({ ...params.audit, isDemo: false }),
        );

        return {
          profile: profileToSave,
          organization: createdOrg,
          member: createdMember,
        };
      });
    } catch (err) {
      mapFirestoreError(err, 'onboardUser');
    }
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
    try {
      const snap = await this.col('organizations').doc(id).get();
      if (!snap.exists) return null;
      const data = snap.data() as Organization;
      if (isDemoMarked(data)) return null;
      return isProductionRecord(data);
    } catch (err) {
      mapFirestoreError(err, 'getOrganizationById');
    }
  }

  async findOrganizationByName(name: string): Promise<Organization | null> {
    try {
      const target = name.trim().toLowerCase();
      const snap = await this.col('organizations').get();
      for (const doc of snap.docs) {
        const data = doc.data() as Organization;
        if (!isDemoMarked(data) && data.name.toLowerCase() === target) {
          return isProductionRecord(data);
        }
      }
      return null;
    } catch (err) {
      mapFirestoreError(err, 'findOrganizationByName');
    }
  }

  async listOrganizations(): Promise<Organization[]> {
    try {
      const snap = await this.col('organizations').get();
      return snap.docs
        .map((d) => d.data() as Organization)
        .filter((d) => !isDemoMarked(d))
        .map(isProductionRecord)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    } catch (err) {
      mapFirestoreError(err, 'listOrganizations');
    }
  }

  async upsertOrganization(params: {
    adminUid: string;
    canUpdateExisting: boolean;
    existingOrgId?: string;
    orgPayload: Organization;
    adminMember: OrganizationMember;
    audit: AuditLog;
  }): Promise<{ organization: Organization; updated: boolean }> {
    try {
      return await this.db.runTransaction(async (tx) => {
        const existingSnap =
          params.canUpdateExisting && params.existingOrgId
            ? await tx.get(this.col('organizations').doc(params.existingOrgId))
            : null;
        const userRef = this.col('users').doc(params.adminUid);
        const userSnap = await tx.get(userRef);
        const memberRef = this.col('organizationMembers').doc(params.adminMember.id);
        const memberSnap = await tx.get(memberRef);

        if (existingSnap?.exists) {
          const existing = existingSnap.data() as Organization;
          if (!isDemoMarked(existing)) {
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
              const updatedOrg: Organization = {
                ...isProductionRecord(existing),
                name: params.orgPayload.name,
                domain: params.orgPayload.domain,
                registrationNumber: params.orgPayload.registrationNumber,
                industry: params.orgPayload.industry,
                headquarters: params.orgPayload.headquarters,
                verificationDocSummary: params.orgPayload.verificationDocSummary,
                verificationStatus: 'PENDING',
                updatedAt: params.orgPayload.updatedAt,
              };
              tx.set(existingSnap.ref, stripUndefined(updatedOrg));
              tx.set(
                this.col('auditLogs').doc(params.audit.id),
                stripUndefined({ ...params.audit, isDemo: false }),
              );
              return { organization: updatedOrg, updated: true };
            }
          }
        }

        const createdOrg: Organization = { ...params.orgPayload, isDemo: false };
        tx.set(this.col('organizations').doc(createdOrg.id), stripUndefined(createdOrg));

        if (userSnap.exists) {
          const userData = userSnap.data() as UserProfile;
          if (!userData.organizationId) {
            tx.update(userRef, {
              organizationId: createdOrg.id,
              updatedAt: createdOrg.updatedAt,
            });
          }
        }

        if (!memberSnap.exists) {
          tx.set(memberRef, stripUndefined({ ...params.adminMember, isDemo: false }));
        }

        tx.set(
          this.col('auditLogs').doc(params.audit.id),
          stripUndefined({ ...params.audit, isDemo: false }),
        );
        return { organization: createdOrg, updated: false };
      });
    } catch (err) {
      mapFirestoreError(err, 'upsertOrganization');
    }
  }

  async verifyOrganizationDecision(params: {
    orgId: string;
    decision: 'VERIFIED' | 'REJECTED' | 'SUSPENDED' | 'UNDER_REVIEW';
    audit: AuditLog;
  }): Promise<Organization | null> {
    try {
      return await this.db.runTransaction(async (tx) => {
        const orgRef = this.col('organizations').doc(params.orgId);
        const orgSnap = await tx.get(orgRef);
        if (!orgSnap.exists) return null;
        const rawOrg = orgSnap.data() as Organization;
        if (isDemoMarked(rawOrg)) return null;

        const orgUsersSnap = await tx.get(
          this.col('users').where('organizationId', '==', params.orgId),
        );
        const orgMembersSnap = await tx.get(
          this.col('organizationMembers').where('organizationId', '==', params.orgId),
        );
        const adminUserSnap = await tx.get(this.col('users').doc(rawOrg.adminUid));

        const now = new Date().toISOString();
        const updatedOrg: Organization = {
          ...isProductionRecord(rawOrg),
          verificationStatus: params.decision,
          updatedAt: now,
        };
        tx.set(orgRef, stripUndefined(updatedOrg));

        if (params.decision === 'VERIFIED') {
          for (const doc of orgUsersSnap.docs) {
            const u = doc.data() as UserProfile;
            if (
              !isDemoMarked(u) &&
              u.uid === updatedOrg.adminUid &&
              (u.onboardingState === 'VERIFICATION_PENDING' || u.onboardingState === 'SUSPENDED')
            ) {
              tx.update(doc.ref, { onboardingState: 'VERIFIED', updatedAt: now });
            }
          }
          const adminMemberDoc = orgMembersSnap.docs.find(
            (d) => (d.data() as OrganizationMember).userUid === updatedOrg.adminUid,
          );
          if (adminMemberDoc) {
            tx.update(adminMemberDoc.ref, { status: 'ACTIVE', updatedAt: now });
          } else {
            const adminUser = adminUserSnap.exists
              ? (adminUserSnap.data() as UserProfile)
              : undefined;
            const newMember: OrganizationMember = {
              id: `${updatedOrg.id}_${updatedOrg.adminUid}`,
              organizationId: updatedOrg.id,
              userUid: updatedOrg.adminUid,
              userName: adminUser?.displayName || 'Organization Admin',
              userEmail: adminUser?.email || '',
              memberRole: 'COMPANY_ADMIN',
              canVerifyOffers: true,
              canIssueOffers: true,
              status: 'ACTIVE',
              isDemo: false,
              createdAt: now,
              updatedAt: now,
            };
            tx.set(this.col('organizationMembers').doc(newMember.id), stripUndefined(newMember));
          }
        } else if (params.decision === 'REJECTED' || params.decision === 'SUSPENDED') {
          for (const doc of orgMembersSnap.docs) {
            const m = doc.data() as OrganizationMember;
            if (!isDemoMarked(m) && m.status === 'ACTIVE') {
              tx.update(doc.ref, { status: 'REVOKED', updatedAt: now });
            }
          }
          for (const doc of orgUsersSnap.docs) {
            const u = doc.data() as UserProfile;
            if (!isDemoMarked(u) && u.role !== 'PLATFORM_ADMIN') {
              tx.update(doc.ref, {
                onboardingState: params.decision === 'SUSPENDED' ? 'SUSPENDED' : 'REJECTED',
                updatedAt: now,
              });
            }
          }
        }

        tx.set(
          this.col('auditLogs').doc(params.audit.id),
          stripUndefined({ ...params.audit, isDemo: false }),
        );
        return updatedOrg;
      });
    } catch (err) {
      mapFirestoreError(err, 'verifyOrganizationDecision');
    }
  }

  async getOrgMember(organizationId: string, userUid: string): Promise<OrganizationMember | null> {
    try {
      const snap = await this.col('organizationMembers').doc(`${organizationId}_${userUid}`).get();
      if (snap.exists) {
        const m = snap.data() as OrganizationMember;
        if (!isDemoMarked(m) && m.status === 'ACTIVE') {
          return isProductionRecord(m);
        }
        return null;
      }
      const querySnap = await this.col('organizationMembers')
        .where('organizationId', '==', organizationId)
        .where('userUid', '==', userUid)
        .limit(3)
        .get();
      for (const doc of querySnap.docs) {
        const m = doc.data() as OrganizationMember;
        if (!isDemoMarked(m) && m.status === 'ACTIVE') {
          return isProductionRecord(m);
        }
      }
      return null;
    } catch (err) {
      mapFirestoreError(err, 'getOrgMember');
    }
  }

  async getOrgMemberById(memberId: string): Promise<OrganizationMember | null> {
    try {
      const snap = await this.col('organizationMembers').doc(memberId).get();
      if (!snap.exists) return null;
      const m = snap.data() as OrganizationMember;
      if (isDemoMarked(m)) return null;
      return isProductionRecord(m);
    } catch (err) {
      mapFirestoreError(err, 'getOrgMemberById');
    }
  }

  async listOrgMembers(organizationId?: string): Promise<OrganizationMember[]> {
    try {
      const snap = organizationId
        ? await this.col('organizationMembers').where('organizationId', '==', organizationId).get()
        : await this.col('organizationMembers').get();
      return snap.docs
        .map((d) => d.data() as OrganizationMember)
        .filter((m) => !isDemoMarked(m))
        .map(isProductionRecord)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    } catch (err) {
      mapFirestoreError(err, 'listOrgMembers');
    }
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
    try {
      return await this.db.runTransaction(async (tx) => {
        const orgRef = this.col('organizations').doc(params.organizationId);
        const orgSnap = await tx.get(orgRef);
        if (!orgSnap.exists || isDemoMarked(orgSnap.data())) {
          throw new RepositoryHttpError(404, 'ORG_NOT_FOUND', 'Organization not found.');
        }
        const org = isProductionRecord(orgSnap.data() as Organization);

        const usersSnap = await tx.get(
          this.col('users').where('email', '==', params.userEmail.trim().toLowerCase()),
        );
        const matchedUserDoc = usersSnap.docs.find((d) => !isDemoMarked(d.data()));
        const existingUser = matchedUserDoc
          ? isProductionRecord(matchedUserDoc.data() as UserProfile)
          : null;

        const userUid = existingUser?.uid || params.fallbackUid;
        const memberId = `${params.organizationId}_${userUid}`;
        const memberRef = this.col('organizationMembers').doc(memberId);
        const memberSnap = await tx.get(memberRef);
        const now = new Date().toISOString();

        let member: OrganizationMember;
        if (memberSnap.exists && !isDemoMarked(memberSnap.data())) {
          const prev = isProductionRecord(memberSnap.data() as OrganizationMember);
          member = {
            ...prev,
            memberRole: params.memberRole,
            canVerifyOffers: params.canVerifyOffers,
            canIssueOffers: params.canIssueOffers,
            status: 'ACTIVE',
            updatedAt: now,
          };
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
            isDemo: false,
            createdAt: now,
            updatedAt: now,
          };
        }

        tx.set(memberRef, stripUndefined(member));

        if (matchedUserDoc && org.verificationStatus === 'VERIFIED') {
          tx.update(matchedUserDoc.ref, {
            organizationId: params.organizationId,
            onboardingState: 'VERIFIED',
            updatedAt: now,
          });
        }

        tx.set(
          this.col('auditLogs').doc(params.audit.id),
          stripUndefined({
            ...params.audit,
            targetEntity: `orgMember:${member.id}`,
            isDemo: false,
          }),
        );
        return member;
      });
    } catch (err) {
      mapFirestoreError(err, 'upsertOrgMember');
    }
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
    try {
      return await this.db.runTransaction(async (tx) => {
        const memberRef = this.col('organizationMembers').doc(params.memberId);
        const memberSnap = await tx.get(memberRef);
        if (!memberSnap.exists || isDemoMarked(memberSnap.data())) return null;

        const member = isProductionRecord(memberSnap.data() as OrganizationMember);
        const userRef = this.col('users').doc(member.userUid);
        const userSnap = await tx.get(userRef);
        const orgRef = this.col('organizations').doc(member.organizationId);
        const orgSnap = await tx.get(orgRef);

        const now = new Date().toISOString();
        const updated: OrganizationMember = {
          ...member,
          ...(typeof params.patch.canVerifyOffers === 'boolean'
            ? { canVerifyOffers: params.patch.canVerifyOffers }
            : {}),
          ...(typeof params.patch.canIssueOffers === 'boolean'
            ? { canIssueOffers: params.patch.canIssueOffers }
            : {}),
          ...(params.patch.status ? { status: params.patch.status } : {}),
          updatedAt: now,
        };
        tx.set(memberRef, stripUndefined(updated));

        if (userSnap.exists && !isDemoMarked(userSnap.data())) {
          const userData = userSnap.data() as UserProfile;
          const orgData = orgSnap.exists ? (orgSnap.data() as Organization) : null;
          if (updated.status === 'ACTIVE' && orgData?.verificationStatus === 'VERIFIED') {
            tx.update(userRef, { onboardingState: 'VERIFIED', updatedAt: now });
          } else if (updated.status === 'REVOKED' && userData.uid !== orgData?.adminUid) {
            tx.update(userRef, { onboardingState: 'VERIFICATION_PENDING', updatedAt: now });
          }
        }

        tx.set(
          this.col('auditLogs').doc(params.audit.id),
          stripUndefined({ ...params.audit, isDemo: false }),
        );
        return updated;
      });
    } catch (err) {
      mapFirestoreError(err, 'updateOrgMember');
    }
  }

  async createOfferDocument(params: {
    doc: OfferDocument;
    adminNotifications: NotificationItem[];
    audit: AuditLog;
  }): Promise<OfferDocument> {
    try {
      return await this.db.runTransaction(async (tx) => {
        const dupSnap = await tx.get(
          this.col('offerDocuments').where('sha256', '==', params.doc.sha256).limit(5),
        );
        const existingDup = dupSnap.docs
          .map((d) => d.data() as OfferDocument)
          .find((d) => !isDemoMarked(d) && d.id !== params.doc.id);

        const docToSave: OfferDocument = {
          ...params.doc,
          duplicateOfDocumentId: params.doc.duplicateOfDocumentId ?? existingDup?.id,
          isDemo: false,
        };
        tx.set(this.col('offerDocuments').doc(docToSave.id), stripUndefined(docToSave));
        for (const notif of params.adminNotifications) {
          tx.set(
            this.col('notifications').doc(notif.id),
            stripUndefined({ ...notif, isDemo: false }),
          );
        }
        tx.set(
          this.col('auditLogs').doc(params.audit.id),
          stripUndefined({ ...params.audit, isDemo: false }),
        );
        return docToSave;
      });
    } catch (err) {
      mapFirestoreError(err, 'createOfferDocument');
    }
  }

  async getOfferDocumentById(docId: string): Promise<OfferDocument | null> {
    try {
      const snap = await this.col('offerDocuments').doc(docId).get();
      if (!snap.exists || isDemoMarked(snap.data())) return null;
      return isProductionRecord(snap.data() as OfferDocument);
    } catch (err) {
      mapFirestoreError(err, 'getOfferDocumentById');
    }
  }

  async listOfferDocuments(): Promise<OfferDocument[]> {
    try {
      const snap = await this.col('offerDocuments').get();
      return snap.docs
        .map((d) => d.data() as OfferDocument)
        .filter((d) => !isDemoMarked(d))
        .map(isProductionRecord);
    } catch (err) {
      mapFirestoreError(err, 'listOfferDocuments');
    }
  }

  async findDocumentBySha256(sha256: string): Promise<OfferDocument | null> {
    try {
      const snap = await this.col('offerDocuments').where('sha256', '==', sha256).limit(5).get();
      for (const doc of snap.docs) {
        const data = doc.data() as OfferDocument;
        if (!isDemoMarked(data)) return isProductionRecord(data);
      }
      return null;
    } catch (err) {
      mapFirestoreError(err, 'findDocumentBySha256');
    }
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
    try {
      return await this.db.runTransaction(async (tx) => {
        let linkedDoc: OfferDocument | null = null;
        if (params.documentId) {
          const docRef = this.col('offerDocuments').doc(params.documentId);
          const docSnap = await tx.get(docRef);
          if (!docSnap.exists || isDemoMarked(docSnap.data())) {
            throw new RepositoryHttpError(
              400,
              'INVALID_DOCUMENT',
              'Referenced document was not found for your account.',
            );
          }
          const rawDoc = isProductionRecord(docSnap.data() as OfferDocument);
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

        tx.set(this.col('offers').doc(savedOffer.id), stripUndefined(savedOffer));
        tx.set(this.col('verificationRequests').doc(savedVReq.id), stripUndefined(savedVReq));
        tx.set(
          this.col('auditLogs').doc(params.audit.id),
          stripUndefined({ ...params.audit, isDemo: false }),
        );

        return {
          offer: savedOffer,
          offerDocument: linkedDoc,
          verificationRequest: savedVReq,
        };
      });
    } catch (err) {
      mapFirestoreError(err, 'createOfferWithDocument');
    }
  }

  async getOfferById(offerId: string): Promise<Offer | null> {
    try {
      const snap = await this.col('offers').doc(offerId).get();
      if (!snap.exists || isDemoMarked(snap.data())) return null;
      return isProductionRecord(snap.data() as Offer);
    } catch (err) {
      mapFirestoreError(err, 'getOfferById');
    }
  }

  private buildOffersQuery(filter?: OfferCountFilter): FirebaseFirestore.Query {
    let query: FirebaseFirestore.Query = this.col('offers');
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

  async listOffers(filter?: OfferListFilter): Promise<Offer[]> {
    try {
      let query = this.buildOffersQuery(filter).orderBy('createdAt', 'desc');
      if (!filter?.search && filter?.limit !== undefined) {
        query = query.offset(filter.offset ?? 0).limit(filter.limit);
      }

      const snap = await query.get();
      let items = snap.docs
        .map((d) => d.data() as Offer)
        .filter((o) => !isDemoMarked(o))
        .map(isProductionRecord);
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
      mapFirestoreError(err, 'listOffers');
    }
  }

  async countOffers(filter?: OfferCountFilter): Promise<number> {
    try {
      if (filter?.search) {
        return (await this.listOffers(filter)).length;
      }
      const result = await this.buildOffersQuery(filter).count().get();
      return result.data().count;
    } catch (err) {
      mapFirestoreError(err, 'countOffers');
    }
  }

  async updateOfferLifecycleStatus(params: {
    offerId: string;
    nextStatus: OfferStatus;
    actorUid: string;
    actorRole: UserRole;
    actorOrgId?: string;
    audit: AuditLog;
  }): Promise<Offer> {
    try {
      return await this.db.runTransaction(async (tx) => {
        const offerRef = this.col('offers').doc(params.offerId);
        const snap = await tx.get(offerRef);
        if (!snap.exists || isDemoMarked(snap.data())) {
          throw new RepositoryHttpError(404, 'NOT_FOUND', 'Offer not found.');
        }

        const offer = isProductionRecord(snap.data() as Offer);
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
        tx.set(offerRef, stripUndefined(updated));
        tx.set(
          this.col('auditLogs').doc(params.audit.id),
          stripUndefined({
            ...params.audit,
            metadataSummary: `${previous} -> ${updated.offerStatus}`,
            isDemo: false,
          }),
        );
        return updated;
      });
    } catch (err) {
      mapFirestoreError(err, 'updateOfferLifecycleStatus');
    }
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
    try {
      return await this.db.runTransaction(async (tx) => {
        const offerRef = this.col('offers').doc(params.offerId);
        const offerSnap = await tx.get(offerRef);
        if (!offerSnap.exists || isDemoMarked(offerSnap.data())) {
          throw new RepositoryHttpError(404, 'NOT_FOUND', 'Offer not found.');
        }
        const offer = isProductionRecord(offerSnap.data() as Offer);

        let verifiedOrgId: string | undefined;
        let canVerifyOffers = false;

        let actorOrgSnap: FirebaseFirestore.DocumentSnapshot | null = null;
        let memberSnap: FirebaseFirestore.DocumentSnapshot | null = null;
        if (
          (params.actor.role === 'HR' || params.actor.role === 'COMPANY_ADMIN') &&
          params.actor.organizationId
        ) {
          actorOrgSnap = await tx.get(this.col('organizations').doc(params.actor.organizationId));
          memberSnap = await tx.get(
            this.col('organizationMembers').doc(
              `${params.actor.organizationId}_${params.actor.uid}`,
            ),
          );
        }
        const vReqSnap = await tx.get(
          this.col('verificationRequests').where('offerId', '==', offer.id).limit(1),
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
            actorOrgSnap?.exists && !isDemoMarked(actorOrgSnap.data())
              ? (actorOrgSnap.data() as Organization)
              : null;
          const member =
            memberSnap?.exists && !isDemoMarked(memberSnap.data())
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
          rejectionReason: params.decision === 'REJECTED' ? sanitizeText(params.reason) : undefined,
          updatedAt: now,
        };

        tx.set(offerRef, stripUndefined(updatedOffer));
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
          reason: sanitizeText(params.reason),
          isDemo: false,
          createdAt: now,
        };
        tx.set(this.col('verificationEvents').doc(event.id), stripUndefined(event));

        const notif: NotificationItem = {
          id: params.notificationId,
          recipientUid: offer.candidateUid,
          title: `Offer Verification ${params.decision}`,
          message: `Offer ${offer.internalOfferId} (${offer.companyName}) updated from ${previousStatus} to ${params.decision}.`,
          read: false,
          isDemo: false,
          createdAt: now,
        };
        tx.set(this.col('notifications').doc(notif.id), stripUndefined(notif));

        tx.set(
          this.col('auditLogs').doc(params.audit.id),
          stripUndefined({
            ...params.audit,
            metadataSummary: `${previousStatus} -> ${params.decision}: ${params.reason}`,
            isDemo: false,
          }),
        );

        return { offer: updatedOffer, event };
      });
    } catch (err) {
      mapFirestoreError(err, 'verifyOfferDecision');
    }
  }

  async listVerificationRequests(): Promise<VerificationRequest[]> {
    try {
      const snap = await this.col('verificationRequests').get();
      return snap.docs
        .map((d) => d.data() as VerificationRequest)
        .filter((v) => !isDemoMarked(v))
        .map(isProductionRecord);
    } catch (err) {
      mapFirestoreError(err, 'listVerificationRequests');
    }
  }

  async listVerificationEvents(offerId?: string): Promise<VerificationEvent[]> {
    try {
      const snap = offerId
        ? await this.col('verificationEvents').where('offerId', '==', offerId).get()
        : await this.col('verificationEvents').get();
      return snap.docs
        .map((d) => d.data() as VerificationEvent)
        .filter((e) => !isDemoMarked(e))
        .map(isProductionRecord)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    } catch (err) {
      mapFirestoreError(err, 'listVerificationEvents');
    }
  }

  async listConsentRequests(filter?: ConsentRequestListFilter): Promise<ConsentRequest[]> {
    try {
      let items: ConsentRequest[];

      const loadByField = async (
        field: 'candidateUid' | 'organizationId' | 'requestingHrUid' | 'offerId',
        value: string,
      ) => {
        let query: FirebaseFirestore.Query = this.col('consentRequests').where(field, '==', value);
        if (filter?.limit !== undefined) {
          query = query.orderBy('createdAt', 'desc').limit(filter.limit);
        }
        const snap = await query.get();
        return snap.docs
          .map((d) => d.data() as ConsentRequest)
          .filter((c) => !isDemoMarked(c))
          .map(isProductionRecord);
      };

      if (filter?.candidateUid) {
        items = await loadByField('candidateUid', filter.candidateUid);
      } else if (filter?.offerId) {
        items = await loadByField('offerId', filter.offerId);
      } else if (
        filter?.organizationId &&
        filter.requestingHrUid &&
        filter.limit !== undefined
      ) {
        const [organizationRequests, hrRequests] = await Promise.all([
          loadByField('organizationId', filter.organizationId),
          loadByField('requestingHrUid', filter.requestingHrUid),
        ]);
        items = Array.from(
          new Map([...organizationRequests, ...hrRequests].map((request) => [request.id, request])).values(),
        );
      } else if (filter?.requestingHrUid && filter.limit !== undefined) {
        items = await loadByField('requestingHrUid', filter.requestingHrUid);
      } else {
        let query: FirebaseFirestore.Query = this.col('consentRequests');
        if (filter?.limit !== undefined) {
          query = query.orderBy('createdAt', 'desc').limit(filter.limit);
        }
        const snap = await query.get();
        items = snap.docs
          .map((d) => d.data() as ConsentRequest)
          .filter((c) => !isDemoMarked(c))
          .map(isProductionRecord);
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
      mapFirestoreError(err, 'listConsentRequests');
    }
  }

  async getConsentRequestById(consentId: string): Promise<ConsentRequest | null> {
    try {
      const snap = await this.col('consentRequests').doc(consentId).get();
      if (!snap.exists || isDemoMarked(snap.data())) return null;
      return isProductionRecord(snap.data() as ConsentRequest);
    } catch (err) {
      mapFirestoreError(err, 'getConsentRequestById');
    }
  }

  async createConsentRequest(params: {
    consent: ConsentRequest;
    notification: NotificationItem;
    audit: AuditLog;
  }): Promise<ConsentRequest> {
    try {
      return await this.db.runTransaction(async (tx) => {
        const offerSnap = await tx.get(this.col('offers').doc(params.consent.offerId));
        if (!offerSnap.exists || isDemoMarked(offerSnap.data())) {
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
        tx.set(this.col('consentRequests').doc(savedConsent.id), stripUndefined(savedConsent));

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
        tx.set(this.col('offerConsentGrants').doc(grant.id), stripUndefined(grant));
        tx.set(
          this.col('notifications').doc(params.notification.id),
          stripUndefined({ ...params.notification, isDemo: false }),
        );
        tx.set(
          this.col('auditLogs').doc(params.audit.id),
          stripUndefined({ ...params.audit, isDemo: false }),
        );
        return savedConsent;
      });
    } catch (err) {
      mapFirestoreError(err, 'createConsentRequest');
    }
  }

  async transitionConsentStatus(params: {
    consentId: string;
    candidateUid: string;
    action: 'APPROVED' | 'REJECTED' | 'REVOKED';
    notification?: NotificationItem;
    audit: AuditLog;
  }): Promise<ConsentRequest> {
    try {
      return await this.db.runTransaction(async (tx) => {
        const ref = this.col('consentRequests').doc(params.consentId);
        const snap = await tx.get(ref);
        if (!snap.exists || isDemoMarked(snap.data())) {
          throw new RepositoryHttpError(404, 'NOT_FOUND', 'Consent request not found.');
        }
        const consent = isProductionRecord(snap.data() as ConsentRequest);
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

        tx.set(ref, stripUndefined(updated));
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
        tx.set(this.col('offerConsentGrants').doc(grantId), stripUndefined(grant));

        if (params.notification) {
          tx.set(
            this.col('notifications').doc(params.notification.id),
            stripUndefined({ ...params.notification, isDemo: false }),
          );
        }
        tx.set(
          this.col('auditLogs').doc(params.audit.id),
          stripUndefined({ ...params.audit, isDemo: false }),
        );
        return updated;
      });
    } catch (err) {
      mapFirestoreError(err, 'transitionConsentStatus');
    }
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
    try {
      const snap = await this.col('notifications').where('recipientUid', '==', recipientUid).get();
      return snap.docs
        .map((d) => d.data() as NotificationItem)
        .filter((n) => !isDemoMarked(n))
        .map(isProductionRecord)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    } catch (err) {
      mapFirestoreError(err, 'listNotifications');
    }
  }

  async markNotificationRead(
    notifId: string,
    recipientUid: string,
  ): Promise<NotificationItem | null> {
    try {
      return await this.db.runTransaction(async (tx) => {
        const ref = this.col('notifications').doc(notifId);
        const snap = await tx.get(ref);
        if (!snap.exists || isDemoMarked(snap.data())) return null;
        const notif = isProductionRecord(snap.data() as NotificationItem);
        if (notif.recipientUid !== recipientUid) return null;
        const updated = { ...notif, read: true };
        tx.update(ref, { read: true });
        return updated;
      });
    } catch (err) {
      mapFirestoreError(err, 'markNotificationRead');
    }
  }

  async appendAuditLog(audit: AuditLog): Promise<void> {
    try {
      const saved = stripUndefined({ ...audit, isDemo: false });
      await this.col('auditLogs').doc(saved.id).set(saved);
    } catch (err) {
      mapFirestoreError(err, 'appendAuditLog');
    }
  }

  async listAuditLogs(options: {
    actorUid?: string;
    targetEntity?: string;
    limit?: number;
    offset?: number;
  }): Promise<AuditLog[]> {
    try {
      let query: FirebaseFirestore.Query = this.col('auditLogs');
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
        .filter((a) => !isDemoMarked(a))
        .map(isProductionRecord);
    } catch (err) {
      mapFirestoreError(err, 'listAuditLogs');
    }
  }

  async countAuditLogs(options: { actorUid?: string; targetEntity?: string }): Promise<number> {
    try {
      let query: FirebaseFirestore.Query = this.col('auditLogs');
      if (options.actorUid) {
        query = query.where('actorUid', '==', options.actorUid);
      }
      if (options.targetEntity) {
        query = query.where('targetEntity', '==', options.targetEntity);
      }
      const result = await query.count().get();
      return result.data().count;
    } catch (err) {
      mapFirestoreError(err, 'countAuditLogs');
    }
  }

  async getAnalyticsInputs() {
    try {
      const [orgSnap, offerSnap, invSnap, vReqSnap, vEvtSnap] = await Promise.all([
        this.col('organizations').get(),
        this.col('offers').get(),
        this.col('investigations').get(),
        this.col('verificationRequests').get(),
        this.col('verificationEvents').get(),
      ]);
      return {
        organizations: orgSnap.docs
          .map((d) => d.data() as Organization)
          .filter((x) => !isDemoMarked(x))
          .map(isProductionRecord),
        offers: offerSnap.docs
          .map((d) => d.data() as Offer)
          .filter((x) => !isDemoMarked(x))
          .map(isProductionRecord),
        investigations: invSnap.docs
          .map((d) => d.data() as Investigation)
          .filter((x) => !isDemoMarked(x))
          .map(isProductionRecord),
        verificationRequests: vReqSnap.docs
          .map((d) => d.data() as VerificationRequest)
          .filter((x) => !isDemoMarked(x))
          .map(isProductionRecord),
        verificationEvents: vEvtSnap.docs
          .map((d) => d.data() as VerificationEvent)
          .filter((x) => !isDemoMarked(x))
          .map(isProductionRecord),
      };
    } catch (err) {
      mapFirestoreError(err, 'getAnalyticsInputs');
    }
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
