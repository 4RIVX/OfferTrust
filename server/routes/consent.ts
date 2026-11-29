import { Router } from 'express';
import type { NextFunction, Response } from 'express';
import { consentRequestSchema } from '../../src/shared/schemas.ts';
import { type AuthenticatedRequest, requireProfile, requireRole } from '../middleware/auth.ts';
import { generateSafeId, sanitizeText } from '../security.ts';
import type { RouteDependencies } from './types.ts';

export function createConsentRouter(dependencies: RouteDependencies) {
  const { authenticate, helpers } = dependencies;
  const { repoFor, buildAudit, isVerifiedActiveOrgMember } = helpers;
  const router = Router();

  router.get(
    '/api/consent',
    authenticate,
    requireProfile,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const now = Date.now();

        let list;
        if (profile.role === 'PLATFORM_ADMIN') {
          list = await repo.listConsentRequests();
        } else if (profile.role === 'CANDIDATE') {
          list = await repo.listConsentRequests({ candidateUid: profile.uid });
        } else {
          const membership = await isVerifiedActiveOrgMember(repo, profile);
          list = membership.verified
            ? await repo.listConsentRequests({
                organizationId: profile.organizationId,
                requestingHrUid: profile.uid,
              })
            : [];
        }

        const normalized = list.map((c) => {
          if (c.status === 'APPROVED' && Date.parse(c.expiresAt) <= now) {
            return { ...c, status: 'EXPIRED' as const };
          }
          return c;
        });

        res.json({ consentRequests: normalized });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/api/consent/request',
    authenticate,
    requireProfile,
    requireRole('HR', 'COMPANY_ADMIN'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const membership = await isVerifiedActiveOrgMember(repo, profile);
        if (!membership.verified || !membership.org || !profile.organizationId) {
          res.status(403).json({
            error: 'Verified organization association is required.',
            code: 'ORG_REQUIRED',
          });
          return;
        }
        const parsed = consentRequestSchema.parse(req.body);
        const offer = await repo.getOfferById(parsed.offerId);
        if (!offer) {
          res.status(404).json({ error: 'Target offer not found.', code: 'NOT_FOUND' });
          return;
        }
        if (offer.candidateUid === profile.uid) {
          res.status(400).json({
            error: 'Cannot request consent for your own offer.',
            code: 'INVALID_TARGET',
          });
          return;
        }

        const now = new Date();
        const expires = new Date(now.getTime() + parsed.expiryHours * 3600 * 1000);
        const consentId = generateSafeId('consent');

        const consent = await repo.createConsentRequest({
          consent: {
            id: consentId,
            offerId: offer.id,
            candidateUid: offer.candidateUid,
            candidateName: offer.candidateName,
            requestingHrUid: profile.uid,
            requestingHrName: profile.displayName,
            organizationId: profile.organizationId,
            organizationName: membership.org.name,
            requestedFields: sanitizeText(parsed.requestedFields),
            status: 'PENDING',
            createdAt: now.toISOString(),
            expiresAt: expires.toISOString(),
            isDemo: ctx.isDemo,
          },
          notification: {
            id: generateSafeId('notif'),
            recipientUid: offer.candidateUid,
            title: 'New Compensation Access Request',
            message: `${profile.displayName} (${membership.org.name}) requested temporary access to compensation on offer ${offer.internalOfferId}.`,
            read: false,
            isDemo: ctx.isDemo,
            createdAt: now.toISOString(),
          },
          audit: buildAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: 'COMPENSATION_ACCESS_REQUESTED',
            targetEntity: `consent:${consentId}`,
            metadataSummary: `Offer=${offer.id}, Org=${profile.organizationId}`,
            isDemo: ctx.isDemo,
          }),
        });

        res.status(201).json({ consentRequest: consent });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/api/consent/:id/approve',
    authenticate,
    requireProfile,
    requireRole('CANDIDATE'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const consentId = String(req.params.id || '');
        const existing = await repo.getConsentRequestById(consentId);
        if (!existing) {
          res.status(404).json({ error: 'Consent request not found.', code: 'NOT_FOUND' });
          return;
        }

        const consent = await repo.transitionConsentStatus({
          consentId,
          candidateUid: profile.uid,
          action: 'APPROVED',
          notification: {
            id: generateSafeId('notif'),
            recipientUid: existing.requestingHrUid,
            title: 'Compensation Access Approved',
            message: `${profile.displayName} granted time-limited compensation access for offer ${existing.offerId}.`,
            read: false,
            isDemo: ctx.isDemo,
            createdAt: new Date().toISOString(),
          },
          audit: buildAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: 'CONSENT_APPROVED',
            targetEntity: `consent:${consentId}`,
            metadataSummary: `Granted to HR=${existing.requestingHrUid} until ${existing.expiresAt}`,
            isDemo: ctx.isDemo,
          }),
        });

        res.json({ consentRequest: consent });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/api/consent/:id/reject',
    authenticate,
    requireProfile,
    requireRole('CANDIDATE'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const consentId = String(req.params.id || '');

        const consent = await repo.transitionConsentStatus({
          consentId,
          candidateUid: profile.uid,
          action: 'REJECTED',
          audit: buildAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: 'CONSENT_REJECTED',
            targetEntity: `consent:${consentId}`,
            isDemo: ctx.isDemo,
          }),
        });

        res.json({ consentRequest: consent });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/api/consent/:id/revoke',
    authenticate,
    requireProfile,
    requireRole('CANDIDATE'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const consentId = String(req.params.id || '');
        const existing = await repo.getConsentRequestById(consentId);
        if (!existing) {
          res.status(404).json({ error: 'Consent request not found.', code: 'NOT_FOUND' });
          return;
        }

        const consent = await repo.transitionConsentStatus({
          consentId,
          candidateUid: profile.uid,
          action: 'REVOKED',
          notification: {
            id: generateSafeId('notif'),
            recipientUid: existing.requestingHrUid,
            title: 'Compensation Access Revoked',
            message: `${profile.displayName} revoked compensation sharing consent (${consentId}). Access terminated immediately.`,
            read: false,
            isDemo: ctx.isDemo,
            createdAt: new Date().toISOString(),
          },
          audit: buildAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: 'CONSENT_REVOKED',
            targetEntity: `consent:${consentId}`,
            metadataSummary: `Immediate revocation for HR=${existing.requestingHrUid}`,
            isDemo: ctx.isDemo,
          }),
        });

        res.json({ consentRequest: consent });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
