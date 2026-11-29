import { Router } from 'express';
import type { NextFunction, Response } from 'express';
import { organizationCreateSchema, orgMemberSchema } from '../../src/shared/schemas.ts';
import type { Organization, OrganizationMember } from '../../src/shared/types.ts';
import { type AuthenticatedRequest, requireProfile, requireRole } from '../middleware/auth.ts';
import { generateSafeId, sanitizeText } from '../security.ts';
import type { RouteDependencies } from './types.ts';

export function createOrganizationsRouter(dependencies: RouteDependencies) {
  const { authenticate, helpers } = dependencies;
  const { repoFor, buildAudit, isVerifiedActiveOrgMember } = helpers;
  const router = Router();

  router.get(
    '/api/organizations',
    authenticate,
    requireProfile,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const orgs = await repo.listOrganizations();
        const visible =
          profile.role === 'PLATFORM_ADMIN'
            ? orgs
            : orgs.filter(
                (o) =>
                  o.verificationStatus === 'VERIFIED' ||
                  o.id === profile.organizationId ||
                  o.adminUid === profile.uid,
              );
        res.json({ organizations: visible });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/api/organizations',
    authenticate,
    requireProfile,
    requireRole('COMPANY_ADMIN', 'PLATFORM_ADMIN'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const parsed = organizationCreateSchema.parse(req.body);
        const now = new Date().toISOString();
        const orgId = generateSafeId('org');

        const orgPayload: Organization = {
          id: orgId,
          name: sanitizeText(parsed.name),
          domain: sanitizeText(parsed.domain),
          registrationNumber: sanitizeText(parsed.registrationNumber),
          industry: sanitizeText(parsed.industry),
          headquarters: sanitizeText(parsed.headquarters),
          verificationStatus: 'PENDING',
          adminUid: profile.uid,
          verificationDocSummary: sanitizeText(parsed.verificationDocSummary),
          isDemo: ctx.isDemo,
          createdAt: now,
          updatedAt: now,
        };

        const adminMember: OrganizationMember = {
          id: `${orgId}_${profile.uid}`,
          organizationId: orgId,
          userUid: profile.uid,
          userName: profile.displayName,
          userEmail: profile.email,
          memberRole: 'COMPANY_ADMIN',
          canVerifyOffers: true,
          canIssueOffers: true,
          status: profile.onboardingState === 'VERIFIED' ? 'ACTIVE' : 'PENDING',
          isDemo: ctx.isDemo,
          createdAt: now,
          updatedAt: now,
        };

        const result = await repo.upsertOrganization({
          adminUid: profile.uid,
          canUpdateExisting: profile.role === 'COMPANY_ADMIN' && Boolean(profile.organizationId),
          existingOrgId: profile.organizationId,
          orgPayload,
          adminMember,
          audit: buildAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: 'ORGANIZATION_VERIFICATION_SUBMITTED',
            targetEntity: `org:${profile.organizationId || orgId}`,
            isDemo: ctx.isDemo,
          }),
        });

        res.status(result.updated ? 200 : 201).json({ organization: result.organization });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/api/organizations/:id/verify',
    authenticate,
    requireProfile,
    requireRole('PLATFORM_ADMIN'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const orgId = String(req.params.id || '');
        const decision = req.body?.decision;
        if (!['VERIFIED', 'REJECTED', 'SUSPENDED', 'UNDER_REVIEW'].includes(decision)) {
          res.status(400).json({ error: 'Invalid verification decision.', code: 'INVALID_INPUT' });
          return;
        }

        const organization = await repo.verifyOrganizationDecision({
          orgId,
          decision,
          audit: buildAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: 'ORGANIZATION_VERIFICATION_DECISION',
            targetEntity: `org:${orgId}`,
            metadataSummary: `Decision=${decision}`,
            isDemo: ctx.isDemo,
          }),
        });

        if (!organization) {
          res.status(404).json({ error: 'Organization not found.', code: 'NOT_FOUND' });
          return;
        }
        res.json({ organization });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/api/organizations/members',
    authenticate,
    requireProfile,
    requireRole('COMPANY_ADMIN', 'HR', 'PLATFORM_ADMIN'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;

        if (profile.role === 'PLATFORM_ADMIN') {
          const all = await repo.listOrgMembers();
          res.json({ members: all });
          return;
        }

        const membership = await isVerifiedActiveOrgMember(repo, profile);
        const orgMembers = profile.organizationId
          ? await repo.listOrgMembers(profile.organizationId)
          : [];
        const visible = membership.verified
          ? orgMembers
          : orgMembers.filter((m) => m.userUid === profile.uid);
        res.json({ members: visible });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/api/organizations/members',
    authenticate,
    requireProfile,
    requireRole('COMPANY_ADMIN', 'PLATFORM_ADMIN'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const parsed = orgMemberSchema.parse(req.body);

        if (profile.role !== 'PLATFORM_ADMIN') {
          const membership = await isVerifiedActiveOrgMember(repo, profile);
          if (!membership.verified) {
            res.status(403).json({
              error: 'Organization must be verified before adding authorized HR staff.',
              code: 'ORG_UNVERIFIED',
            });
            return;
          }
        }

        const targetOrgId =
          profile.role === 'PLATFORM_ADMIN' && typeof req.body.organizationId === 'string'
            ? req.body.organizationId
            : profile.organizationId;

        if (!targetOrgId) {
          res.status(400).json({ error: 'Organization ID required.', code: 'ORG_REQUIRED' });
          return;
        }

        const member = await repo.upsertOrgMember({
          organizationId: targetOrgId,
          userEmail: sanitizeText(parsed.userEmail).toLowerCase(),
          displayName: sanitizeText(parsed.displayName),
          memberRole: parsed.memberRole,
          canVerifyOffers: parsed.canVerifyOffers,
          canIssueOffers: parsed.canIssueOffers,
          fallbackUid: generateSafeId('hr'),
          audit: buildAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: 'ORG_MEMBER_ADDED',
            targetEntity: `orgMember:${targetOrgId}`,
            metadataSummary: `Email=${parsed.userEmail}, Role=${parsed.memberRole}`,
            isDemo: ctx.isDemo,
          }),
        });

        res.status(201).json({ member });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/api/organizations/members/:id',
    authenticate,
    requireProfile,
    requireRole('COMPANY_ADMIN', 'PLATFORM_ADMIN'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const memberId = String(req.params.id || '');

        if (profile.role !== 'PLATFORM_ADMIN') {
          const membership = await isVerifiedActiveOrgMember(repo, profile);
          if (!membership.verified) {
            res.status(403).json({
              error: 'Organization must be verified before updating member permissions.',
              code: 'ORG_UNVERIFIED',
            });
            return;
          }
        }

        const existing = await repo.getOrgMemberById(memberId);
        if (!existing) {
          res.status(404).json({ error: 'Organization member not found.', code: 'NOT_FOUND' });
          return;
        }
        if (
          profile.role !== 'PLATFORM_ADMIN' &&
          existing.organizationId !== profile.organizationId
        ) {
          res.status(403).json({
            error: 'Cannot modify members of another organization.',
            code: 'FORBIDDEN',
          });
          return;
        }

        const updated = await repo.updateOrgMember({
          memberId,
          patch: {
            canVerifyOffers:
              typeof req.body?.canVerifyOffers === 'boolean' ? req.body.canVerifyOffers : undefined,
            canIssueOffers:
              typeof req.body?.canIssueOffers === 'boolean' ? req.body.canIssueOffers : undefined,
            status: ['ACTIVE', 'REVOKED', 'PENDING'].includes(req.body?.status)
              ? req.body.status
              : undefined,
          },
          audit: buildAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: 'ORG_MEMBER_UPDATED',
            targetEntity: `orgMember:${memberId}`,
            isDemo: ctx.isDemo,
          }),
        });

        res.json({ member: updated });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
