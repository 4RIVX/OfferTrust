import type {
  AuditLog,
  Organization,
  OrganizationMember,
  UserProfile,
} from '../../../src/shared/types.ts';
import { RepositoryHttpError } from '../types.ts';
import type { FirestoreRepositoryContext } from './context.ts';

export async function onboardUser(
  context: FirestoreRepositoryContext,
  params: {
    profile: UserProfile;
    existingOrgName?: string;
    newOrg?: Organization;
    newMember?: OrganizationMember;
    buildMemberId?: (orgId: string) => string;
    buildMember?: (orgId: string) => OrganizationMember;
    audit: AuditLog;
  },
): Promise<{
  profile: UserProfile;
  organization: Organization | null;
  member: OrganizationMember | null;
}> {
  try {
    return await context.db.runTransaction(async (tx) => {
      const userRef = context.col('users').doc(params.profile.uid);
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
        const orgSnap = await tx.get(context.col('organizations'));
        for (const d of orgSnap.docs) {
          const data = d.data() as Organization;
          if (
            !context.isDemoMarked(data) &&
            data.name.toLowerCase() === params.existingOrgName.trim().toLowerCase()
          ) {
            matchedOrg = context.isProductionRecord(data);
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
        tx.set(context.col('organizations').doc(createdOrg.id), context.stripUndefined(createdOrg));
      }
      if (createdMember) {
        tx.set(
          context.col('organizationMembers').doc(createdMember.id),
          context.stripUndefined(createdMember),
        );
      }
      tx.set(userRef, context.stripUndefined(profileToSave));
      tx.set(
        context.col('auditLogs').doc(params.audit.id),
        context.stripUndefined({ ...params.audit, isDemo: false }),
      );

      return {
        profile: profileToSave,
        organization: createdOrg,
        member: createdMember,
      };
    });
  } catch (err) {
    context.mapFirestoreError(err, 'onboardUser');
  }
}

export async function getOrganizationById(
  context: FirestoreRepositoryContext,
  id: string,
): Promise<Organization | null> {
  try {
    const snap = await context.col('organizations').doc(id).get();
    if (!snap.exists) return null;
    const data = snap.data() as Organization;
    if (context.isDemoMarked(data)) return null;
    return context.isProductionRecord(data);
  } catch (err) {
    context.mapFirestoreError(err, 'getOrganizationById');
  }
}

export async function findOrganizationByName(
  context: FirestoreRepositoryContext,
  name: string,
): Promise<Organization | null> {
  try {
    const target = name.trim().toLowerCase();
    const snap = await context.col('organizations').get();
    for (const doc of snap.docs) {
      const data = doc.data() as Organization;
      if (!context.isDemoMarked(data) && data.name.toLowerCase() === target) {
        return context.isProductionRecord(data);
      }
    }
    return null;
  } catch (err) {
    context.mapFirestoreError(err, 'findOrganizationByName');
  }
}

export async function listOrganizations(
  context: FirestoreRepositoryContext,
): Promise<Organization[]> {
  try {
    const snap = await context.col('organizations').get();
    return snap.docs
      .map((d) => d.data() as Organization)
      .filter((d) => !context.isDemoMarked(d))
      .map(context.isProductionRecord)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (err) {
    context.mapFirestoreError(err, 'listOrganizations');
  }
}

export async function upsertOrganization(
  context: FirestoreRepositoryContext,
  params: {
    adminUid: string;
    canUpdateExisting: boolean;
    existingOrgId?: string;
    orgPayload: Organization;
    adminMember: OrganizationMember;
    audit: AuditLog;
  },
): Promise<{ organization: Organization; updated: boolean }> {
  try {
    return await context.db.runTransaction(async (tx) => {
      const existingSnap =
        params.canUpdateExisting && params.existingOrgId
          ? await tx.get(context.col('organizations').doc(params.existingOrgId))
          : null;
      const userRef = context.col('users').doc(params.adminUid);
      const userSnap = await tx.get(userRef);
      const memberRef = context.col('organizationMembers').doc(params.adminMember.id);
      const memberSnap = await tx.get(memberRef);

      if (existingSnap?.exists) {
        const existing = existingSnap.data() as Organization;
        if (!context.isDemoMarked(existing)) {
          if (existing.verificationStatus === 'SUSPENDED') {
            throw new RepositoryHttpError(
              403,
              'ORG_SUSPENDED',
              'Suspended organizations cannot re-submit verification without Platform Admin review.',
            );
          }
          if (existing.adminUid === params.adminUid && existing.verificationStatus !== 'VERIFIED') {
            const updatedOrg: Organization = {
              ...context.isProductionRecord(existing),
              name: params.orgPayload.name,
              domain: params.orgPayload.domain,
              registrationNumber: params.orgPayload.registrationNumber,
              industry: params.orgPayload.industry,
              headquarters: params.orgPayload.headquarters,
              verificationDocSummary: params.orgPayload.verificationDocSummary,
              verificationStatus: 'PENDING',
              updatedAt: params.orgPayload.updatedAt,
            };
            tx.set(existingSnap.ref, context.stripUndefined(updatedOrg));
            tx.set(
              context.col('auditLogs').doc(params.audit.id),
              context.stripUndefined({ ...params.audit, isDemo: false }),
            );
            return { organization: updatedOrg, updated: true };
          }
        }
      }

      const createdOrg: Organization = { ...params.orgPayload, isDemo: false };
      tx.set(context.col('organizations').doc(createdOrg.id), context.stripUndefined(createdOrg));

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
        tx.set(memberRef, context.stripUndefined({ ...params.adminMember, isDemo: false }));
      }

      tx.set(
        context.col('auditLogs').doc(params.audit.id),
        context.stripUndefined({ ...params.audit, isDemo: false }),
      );
      return { organization: createdOrg, updated: false };
    });
  } catch (err) {
    context.mapFirestoreError(err, 'upsertOrganization');
  }
}

export async function verifyOrganizationDecision(
  context: FirestoreRepositoryContext,
  params: {
    orgId: string;
    decision: 'VERIFIED' | 'REJECTED' | 'SUSPENDED' | 'UNDER_REVIEW';
    audit: AuditLog;
  },
): Promise<Organization | null> {
  try {
    return await context.db.runTransaction(async (tx) => {
      const orgRef = context.col('organizations').doc(params.orgId);
      const orgSnap = await tx.get(orgRef);
      if (!orgSnap.exists) return null;
      const rawOrg = orgSnap.data() as Organization;
      if (context.isDemoMarked(rawOrg)) return null;

      const orgUsersSnap = await tx.get(
        context.col('users').where('organizationId', '==', params.orgId),
      );
      const orgMembersSnap = await tx.get(
        context.col('organizationMembers').where('organizationId', '==', params.orgId),
      );
      const adminUserSnap = await tx.get(context.col('users').doc(rawOrg.adminUid));

      const now = new Date().toISOString();
      const updatedOrg: Organization = {
        ...context.isProductionRecord(rawOrg),
        verificationStatus: params.decision,
        updatedAt: now,
      };
      tx.set(orgRef, context.stripUndefined(updatedOrg));

      if (params.decision === 'VERIFIED') {
        for (const doc of orgUsersSnap.docs) {
          const u = doc.data() as UserProfile;
          if (
            !context.isDemoMarked(u) &&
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
          tx.set(
            context.col('organizationMembers').doc(newMember.id),
            context.stripUndefined(newMember),
          );
        }
      } else if (params.decision === 'REJECTED' || params.decision === 'SUSPENDED') {
        for (const doc of orgMembersSnap.docs) {
          const m = doc.data() as OrganizationMember;
          if (!context.isDemoMarked(m) && m.status === 'ACTIVE') {
            tx.update(doc.ref, { status: 'REVOKED', updatedAt: now });
          }
        }
        for (const doc of orgUsersSnap.docs) {
          const u = doc.data() as UserProfile;
          if (!context.isDemoMarked(u) && u.role !== 'PLATFORM_ADMIN') {
            tx.update(doc.ref, {
              onboardingState: params.decision === 'SUSPENDED' ? 'SUSPENDED' : 'REJECTED',
              updatedAt: now,
            });
          }
        }
      }

      tx.set(
        context.col('auditLogs').doc(params.audit.id),
        context.stripUndefined({ ...params.audit, isDemo: false }),
      );
      return updatedOrg;
    });
  } catch (err) {
    context.mapFirestoreError(err, 'verifyOrganizationDecision');
  }
}

export async function getOrgMember(
  context: FirestoreRepositoryContext,
  organizationId: string,
  userUid: string,
): Promise<OrganizationMember | null> {
  try {
    const snap = await context.col('organizationMembers').doc(`${organizationId}_${userUid}`).get();
    if (snap.exists) {
      const m = snap.data() as OrganizationMember;
      if (!context.isDemoMarked(m) && m.status === 'ACTIVE') {
        return context.isProductionRecord(m);
      }
      return null;
    }
    const querySnap = await context
      .col('organizationMembers')
      .where('organizationId', '==', organizationId)
      .where('userUid', '==', userUid)
      .limit(3)
      .get();
    for (const doc of querySnap.docs) {
      const m = doc.data() as OrganizationMember;
      if (!context.isDemoMarked(m) && m.status === 'ACTIVE') {
        return context.isProductionRecord(m);
      }
    }
    return null;
  } catch (err) {
    context.mapFirestoreError(err, 'getOrgMember');
  }
}

export async function getOrgMemberById(
  context: FirestoreRepositoryContext,
  memberId: string,
): Promise<OrganizationMember | null> {
  try {
    const snap = await context.col('organizationMembers').doc(memberId).get();
    if (!snap.exists) return null;
    const m = snap.data() as OrganizationMember;
    if (context.isDemoMarked(m)) return null;
    return context.isProductionRecord(m);
  } catch (err) {
    context.mapFirestoreError(err, 'getOrgMemberById');
  }
}

export async function listOrgMembers(
  context: FirestoreRepositoryContext,
  organizationId?: string,
): Promise<OrganizationMember[]> {
  try {
    const snap = organizationId
      ? await context.col('organizationMembers').where('organizationId', '==', organizationId).get()
      : await context.col('organizationMembers').get();
    return snap.docs
      .map((d) => d.data() as OrganizationMember)
      .filter((m) => !context.isDemoMarked(m))
      .map(context.isProductionRecord)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (err) {
    context.mapFirestoreError(err, 'listOrgMembers');
  }
}

export async function upsertOrgMember(
  context: FirestoreRepositoryContext,
  params: {
    organizationId: string;
    userEmail: string;
    displayName: string;
    memberRole: 'HR' | 'COMPANY_ADMIN';
    canVerifyOffers: boolean;
    canIssueOffers: boolean;
    fallbackUid: string;
    audit: AuditLog;
  },
): Promise<OrganizationMember> {
  try {
    return await context.db.runTransaction(async (tx) => {
      const orgRef = context.col('organizations').doc(params.organizationId);
      const orgSnap = await tx.get(orgRef);
      if (!orgSnap.exists || context.isDemoMarked(orgSnap.data())) {
        throw new RepositoryHttpError(404, 'ORG_NOT_FOUND', 'Organization not found.');
      }
      const org = context.isProductionRecord(orgSnap.data() as Organization);

      const usersSnap = await tx.get(
        context.col('users').where('email', '==', params.userEmail.trim().toLowerCase()),
      );
      const matchedUserDoc = usersSnap.docs.find((d) => !context.isDemoMarked(d.data()));
      const existingUser = matchedUserDoc
        ? context.isProductionRecord(matchedUserDoc.data() as UserProfile)
        : null;

      const userUid = existingUser?.uid || params.fallbackUid;
      const memberId = `${params.organizationId}_${userUid}`;
      const memberRef = context.col('organizationMembers').doc(memberId);
      const memberSnap = await tx.get(memberRef);
      const now = new Date().toISOString();

      let member: OrganizationMember;
      if (memberSnap.exists && !context.isDemoMarked(memberSnap.data())) {
        const prev = context.isProductionRecord(memberSnap.data() as OrganizationMember);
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

      tx.set(memberRef, context.stripUndefined(member));

      if (matchedUserDoc && org.verificationStatus === 'VERIFIED') {
        tx.update(matchedUserDoc.ref, {
          organizationId: params.organizationId,
          onboardingState: 'VERIFIED',
          updatedAt: now,
        });
      }

      tx.set(
        context.col('auditLogs').doc(params.audit.id),
        context.stripUndefined({
          ...params.audit,
          targetEntity: `orgMember:${member.id}`,
          isDemo: false,
        }),
      );
      return member;
    });
  } catch (err) {
    context.mapFirestoreError(err, 'upsertOrgMember');
  }
}

export async function updateOrgMember(
  context: FirestoreRepositoryContext,
  params: {
    memberId: string;
    patch: {
      canVerifyOffers?: boolean;
      canIssueOffers?: boolean;
      status?: 'PENDING' | 'ACTIVE' | 'REVOKED';
    };
    audit: AuditLog;
  },
): Promise<OrganizationMember | null> {
  try {
    return await context.db.runTransaction(async (tx) => {
      const memberRef = context.col('organizationMembers').doc(params.memberId);
      const memberSnap = await tx.get(memberRef);
      if (!memberSnap.exists || context.isDemoMarked(memberSnap.data())) return null;

      const member = context.isProductionRecord(memberSnap.data() as OrganizationMember);
      const userRef = context.col('users').doc(member.userUid);
      const userSnap = await tx.get(userRef);
      const orgRef = context.col('organizations').doc(member.organizationId);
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
      tx.set(memberRef, context.stripUndefined(updated));

      if (userSnap.exists && !context.isDemoMarked(userSnap.data())) {
        const userData = userSnap.data() as UserProfile;
        const orgData = orgSnap.exists ? (orgSnap.data() as Organization) : null;
        if (updated.status === 'ACTIVE' && orgData?.verificationStatus === 'VERIFIED') {
          tx.update(userRef, { onboardingState: 'VERIFIED', updatedAt: now });
        } else if (updated.status === 'REVOKED' && userData.uid !== orgData?.adminUid) {
          tx.update(userRef, { onboardingState: 'VERIFICATION_PENDING', updatedAt: now });
        }
      }

      tx.set(
        context.col('auditLogs').doc(params.audit.id),
        context.stripUndefined({ ...params.audit, isDemo: false }),
      );
      return updated;
    });
  } catch (err) {
    context.mapFirestoreError(err, 'updateOrgMember');
  }
}
