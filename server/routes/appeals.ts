import { Router } from 'express';
import type { NextFunction, Response } from 'express';
import { appealSchema, resolveAppealSchema } from '../../src/shared/schemas.ts';
import { type AuthenticatedRequest, requireProfile, requireRole } from '../middleware/auth.ts';
import { generateSafeId, sanitizeText } from '../security.ts';
import type { RouteDependencies } from './types.ts';

export function createAppealsRouter(dependencies: RouteDependencies) {
  const { authenticate, helpers } = dependencies;
  const { repoFor, buildAudit, isVerifiedActiveOrgMember } = helpers;
  const router = Router();

  router.get(
    '/api/blacklist/appeals',
    authenticate,
    requireProfile,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const visible =
          profile.role === 'PLATFORM_ADMIN'
            ? await repo.listAppeals()
            : await repo.listAppeals(profile.uid);
        res.json({ appeals: visible });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/api/blacklist/appeals',
    authenticate,
    requireProfile,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const parsed = appealSchema.parse(req.body);
        const now = new Date().toISOString();
        const appealId = generateSafeId('appeal');

        const membership =
          profile.role === 'HR' || profile.role === 'COMPANY_ADMIN'
            ? await isVerifiedActiveOrgMember(repo, profile)
            : { verified: false };

        const appeal = await repo.createAppeal({
          appeal: {
            id: appealId,
            targetRecordId: parsed.targetRecordId,
            targetType: parsed.targetType,
            appellantUid: profile.uid,
            statement: sanitizeText(parsed.statement),
            status: 'SUBMITTED',
            isDemo: ctx.isDemo,
            createdAt: now,
            updatedAt: now,
          },
          actorUid: profile.uid,
          actorRole: profile.role,
          actorOrgId: profile.organizationId,
          isVerifiedOrgMember: membership.verified,
          audit: buildAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: 'APPEAL_SUBMITTED',
            targetEntity: `appeal:${appealId}`,
            metadataSummary: `Target=${parsed.targetType}:${parsed.targetRecordId}`,
            isDemo: ctx.isDemo,
          }),
        });

        res.status(201).json({ appeal });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/api/blacklist/appeals/:id',
    authenticate,
    requireProfile,
    requireRole('PLATFORM_ADMIN'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const parsed = resolveAppealSchema.parse(req.body);
        const appealId = String(req.params.id || '');

        const appeal = await repo.resolveAppeal({
          appealId,
          status: parsed.status,
          resolutionNote: sanitizeText(parsed.resolutionNote),
          audit: buildAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: 'APPEAL_RESOLVED',
            targetEntity: `appeal:${appealId}`,
            metadataSummary: `Status=${parsed.status}`,
            isDemo: ctx.isDemo,
          }),
        });

        if (!appeal) {
          res.status(404).json({ error: 'Appeal not found.', code: 'NOT_FOUND' });
          return;
        }
        res.json({ appeal });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
