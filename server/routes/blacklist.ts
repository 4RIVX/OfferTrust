import { Router } from 'express';
import type { NextFunction, Response } from 'express';
import { blacklistDecisionSchema } from '../../src/shared/schemas.ts';
import { type AuthenticatedRequest, requireProfile, requireRole } from '../middleware/auth.ts';
import { generateSafeId, sanitizeText } from '../security.ts';
import type { RouteDependencies } from './types.ts';

export function createBlacklistRouter(dependencies: RouteDependencies) {
  const { authenticate, helpers } = dependencies;
  const { repoFor, buildAudit } = helpers;
  const router = Router();

  router.get(
    '/api/blacklist',
    authenticate,
    requireProfile,
    requireRole('PLATFORM_ADMIN'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const repo = repoFor(req.authContext!);
        const records = await repo.listBlacklistRecords();
        res.json({ blacklistRecords: records });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/api/blacklist/decisions',
    authenticate,
    requireProfile,
    requireRole('PLATFORM_ADMIN'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const parsed = blacklistDecisionSchema.parse(req.body);
        const now = new Date().toISOString();
        const blId = generateSafeId('bl');

        // Verify that referenced evidence exists and has been independently verified
        const bundle = await repo.listInvestigationsBundle();
        const referencedEvidence = bundle.evidenceRecords.find(
          (e) => e.id === parsed.evidenceRecordId,
        );
        if (!referencedEvidence) {
          res.status(400).json({
            error: 'Referenced evidence record does not exist.',
            code: 'EVIDENCE_NOT_FOUND',
          });
          return;
        }
        if (!referencedEvidence.verifiedByAdmin) {
          res.status(400).json({
            error:
              'Blacklist decisions require evidence that has been independently verified by an admin. Submit and verify evidence before making a blacklist decision.',
            code: 'EVIDENCE_NOT_VERIFIED',
          });
          return;
        }
        if (referencedEvidence.investigationId !== parsed.investigationId) {
          res.status(400).json({
            error: 'Evidence record does not belong to the referenced investigation.',
            code: 'EVIDENCE_INVESTIGATION_MISMATCH',
          });
          return;
        }

        const record = await repo.createBlacklistDecision({
          record: {
            id: blId,
            entityType: parsed.entityType,
            targetEntityId: parsed.targetEntityId,
            targetLabel: parsed.targetLabel
              ? sanitizeText(parsed.targetLabel)
              : parsed.targetEntityId,
            investigationId: parsed.investigationId,
            evidenceRecordId: parsed.evidenceRecordId,
            reviewerUid: profile.uid,
            reason: sanitizeText(parsed.reason),
            status: parsed.status,
            isDemo: ctx.isDemo,
            createdAt: now,
            updatedAt: now,
          },
          audit: buildAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: 'BLACKLIST_DECISION_RECORDED',
            targetEntity: `blacklist:${blId}`,
            metadataSummary: `Entity=${parsed.entityType}:${parsed.targetEntityId}, Status=${parsed.status}`,
            isDemo: ctx.isDemo,
          }),
        });

        res.status(201).json({ blacklistRecord: record });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
