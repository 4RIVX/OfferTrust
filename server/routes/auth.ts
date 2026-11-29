import { Router } from 'express';
import type { NextFunction, Response } from 'express';
import { onboardingSchema, profileUpdateSchema } from '../../src/shared/schemas.ts';
import type { Organization, OrganizationMember, UserProfile } from '../../src/shared/types.ts';
import {
  type AuthenticatedRequest,
  requireProfile,
  requireVerifiedEmail,
} from '../middleware/auth.ts';
import { generateSafeId, sanitizeText, signDemoToken } from '../security.ts';
import type { RouteDependencies } from './types.ts';

export function createAuthRouter(dependencies: RouteDependencies) {
  const { config, productionRepo, demoRepo, authenticate, helpers } = dependencies;
  const { repoFor, buildAudit } = helpers;
  const router = Router();

  router.get('/api/demo/personas', async (_req, res: Response, next: NextFunction) => {
    try {
      if (!config.enableDemoMode || !demoRepo) {
        res.json({ personas: [], demoModeEnabled: false });
        return;
      }
      const users = await demoRepo.listUsers();
      const personas = users
        .filter((user) => user.isDemo)
        .map((user) => ({
          uid: user.uid,
          displayName: user.displayName,
          email: user.email,
          role: user.role,
          headline: user.headline,
          organizationId: user.organizationId,
        }));
      res.json({ personas, demoModeEnabled: true });
    } catch (err) {
      next(err);
    }
  });

  router.post('/api/auth/demo-session', async (req, res: Response, next: NextFunction) => {
    try {
      if (!config.enableDemoMode || !demoRepo) {
        res.status(403).json({
          error: 'Demo sandbox mode is disabled in this environment.',
          code: 'DEMO_MODE_DISABLED',
        });
        return;
      }
      const uid = typeof req.body?.uid === 'string' ? req.body.uid.trim() : '';
      const persona = uid ? await demoRepo.getUserByUid(uid) : null;
      if (!persona || !persona.isDemo) {
        res.status(404).json({ error: 'Demo persona not found.', code: 'NOT_FOUND' });
        return;
      }
      const token = signDemoToken(persona.uid, persona.email, 43200, config.sessionSigningSecret);
      await demoRepo.appendAuditLog(
        buildAudit({
          actorUid: persona.uid,
          actorRole: persona.role,
          action: 'DEMO_SESSION_STARTED',
          targetEntity: `user:${persona.uid}`,
          metadataSummary: `Demo persona sign-in as ${persona.role}`,
          isDemo: true,
        }),
      );
      res.json({ token, user: persona });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/api/demo/reset',
    authenticate,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        if (!req.authContext?.isDemo || !demoRepo?.resetDemoData) {
          res
            .status(403)
            .json({ error: 'Reset is restricted to demo sessions.', code: 'FORBIDDEN' });
          return;
        }
        await demoRepo.resetDemoData();
        res.json({ reset: true });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/api/auth/me', authenticate, (req: AuthenticatedRequest, res: Response) => {
    const ctx = req.authContext!;
    res.json({
      uid: ctx.uid,
      email: ctx.email,
      emailVerified: ctx.emailVerified,
      displayName: ctx.displayName,
      isDemo: ctx.isDemo,
      profile: ctx.profile,
    });
  });

  router.get(
    '/api/auth/session',
    authenticate,
    requireVerifiedEmail,
    (req: AuthenticatedRequest, res: Response) => {
      const ctx = req.authContext!;
      res.json({
        uid: ctx.uid,
        email: ctx.email,
        emailVerified: ctx.emailVerified,
        displayName: ctx.displayName,
        isDemo: ctx.isDemo,
        profile: ctx.profile,
      });
    },
  );

  router.post(
    '/api/auth/profile',
    authenticate,
    requireVerifiedEmail,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        if (ctx.isDemo) {
          res
            .status(403)
            .json({ error: 'Demo personas cannot change role assignments.', code: 'FORBIDDEN' });
          return;
        }

        const parsed = onboardingSchema.parse(req.body);
        if (parsed.role === 'PLATFORM_ADMIN') {
          res
            .status(403)
            .json({ error: 'Cannot self-assign Platform Admin role.', code: 'FORBIDDEN' });
          return;
        }

        const now = new Date().toISOString();
        const isOrgRole = parsed.role === 'HR' || parsed.role === 'COMPANY_ADMIN';
        if (isOrgRole && (!parsed.organizationName || parsed.organizationName.length < 2)) {
          res.status(400).json({
            error: 'Organization name is required for HR and Company Admin onboarding.',
            code: 'ORG_REQUIRED',
          });
          return;
        }

        const onboardingState = parsed.role === 'CANDIDATE' ? 'VERIFIED' : 'VERIFICATION_PENDING';
        const newProfile: UserProfile = {
          uid: ctx.uid,
          email: ctx.email.toLowerCase(),
          displayName: sanitizeText(parsed.displayName),
          role: parsed.role,
          onboardingState,
          phone: parsed.phone ? sanitizeText(parsed.phone) : undefined,
          location: parsed.location ? sanitizeText(parsed.location) : undefined,
          headline: parsed.headline ? sanitizeText(parsed.headline) : undefined,
          isDemo: false,
          createdAt: now,
          updatedAt: now,
        };

        let newOrg: Organization | undefined;
        let newMember: OrganizationMember | undefined;
        if (isOrgRole && parsed.organizationName) {
          const newOrgId = generateSafeId('org');
          newOrg = {
            id: newOrgId,
            name: sanitizeText(parsed.organizationName),
            domain: sanitizeText(parsed.organizationDomain || 'pending-verification.org'),
            verificationStatus: 'PENDING',
            adminUid: ctx.uid,
            verificationDocSummary: 'Submitted during onboarding; awaiting administrative review.',
            isDemo: false,
            createdAt: now,
            updatedAt: now,
          };
          newMember = {
            id: `${newOrgId}_${ctx.uid}`,
            organizationId: newOrgId,
            userUid: ctx.uid,
            userName: sanitizeText(parsed.displayName),
            userEmail: ctx.email.toLowerCase(),
            memberRole: parsed.role as 'HR' | 'COMPANY_ADMIN',
            canVerifyOffers: parsed.role === 'COMPANY_ADMIN',
            canIssueOffers: parsed.role === 'COMPANY_ADMIN',
            status: 'PENDING',
            isDemo: false,
            createdAt: now,
            updatedAt: now,
          };
        }

        const result = await productionRepo.onboardUser({
          profile: newProfile,
          existingOrgName: isOrgRole ? parsed.organizationName : undefined,
          newOrg,
          newMember,
          buildMember: isOrgRole
            ? (matchedOrgId: string) => ({
                id: `${matchedOrgId}_${ctx.uid}`,
                organizationId: matchedOrgId,
                userUid: ctx.uid,
                userName: sanitizeText(parsed.displayName),
                userEmail: ctx.email.toLowerCase(),
                memberRole: parsed.role as 'HR' | 'COMPANY_ADMIN',
                canVerifyOffers: false,
                canIssueOffers: false,
                status: 'PENDING',
                isDemo: false,
                createdAt: now,
                updatedAt: now,
              })
            : undefined,
          audit: buildAudit({
            actorUid: ctx.uid,
            actorRole: newProfile.role,
            action: 'USER_ONBOARDED',
            targetEntity: `user:${ctx.uid}`,
            metadataSummary: `Role=${newProfile.role}, OnboardingState=${newProfile.onboardingState}`,
            isDemo: false,
          }),
        });
        res.status(201).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/api/candidates/me',
    authenticate,
    requireProfile,
    (req: AuthenticatedRequest, res: Response) => {
      res.json({ profile: req.authContext!.profile });
    },
  );

  router.patch(
    '/api/candidates/me',
    authenticate,
    requireProfile,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const parsed = profileUpdateSchema.parse(req.body);
        const profile = ctx.profile!;
        const updated = await repo.updateUserProfile(
          profile.uid,
          {
            displayName: parsed.displayName ? sanitizeText(parsed.displayName) : undefined,
            phone: parsed.phone !== undefined ? sanitizeText(parsed.phone) : undefined,
            location: parsed.location !== undefined ? sanitizeText(parsed.location) : undefined,
            headline: parsed.headline !== undefined ? sanitizeText(parsed.headline) : undefined,
          },
          buildAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: 'PROFILE_UPDATED',
            targetEntity: `user:${profile.uid}`,
            isDemo: ctx.isDemo,
          }),
        );
        res.json({ profile: updated });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
