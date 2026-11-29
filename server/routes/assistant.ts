import { Router } from 'express';
import type { NextFunction, Response } from 'express';
import { buildGuidance, type AssistantGuidanceData } from '../assistant.ts';
import { type AuthenticatedRequest, requireProfile } from '../middleware/auth.ts';
import type { RouteDependencies } from './types.ts';

const ASSISTANT_LIST_LIMIT = 100;

export function createAssistantRouter(dependencies: RouteDependencies) {
  const { authenticate, helpers } = dependencies;
  const { repoFor, getCachedAnalyticsInputs, isVerifiedActiveOrgMember } = helpers;
  const router = Router();

  router.get(
    '/api/assistant/guidance',
    authenticate,
    requireProfile,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const advisoryNotice =
          'Advisory guidance only. OfferTrust Assistant never auto-approves offers, exposes unconsented compensation, or issues blacklist decisions.';
        const data: AssistantGuidanceData = {};
        const now = Date.now();

        if (profile.role === 'CANDIDATE') {
          const [offers, consents] = await Promise.all([
            repo.listOffers({ candidateUid: profile.uid, limit: ASSISTANT_LIST_LIMIT }),
            repo.listConsentRequests({ candidateUid: profile.uid, limit: ASSISTANT_LIST_LIMIT }),
          ]);
          data.offers = offers;
          data.consents = consents;
        } else if (profile.role === 'HR') {
          const [membership, consents] = await Promise.all([
            isVerifiedActiveOrgMember(repo, profile),
            repo.listConsentRequests({
              organizationId: profile.organizationId,
              requestingHrUid: profile.uid,
              limit: ASSISTANT_LIST_LIMIT,
            }),
          ]);
          const offers =
            membership.verified && profile.organizationId
              ? await repo.listOffers({
                  organizationId: profile.organizationId,
                  limit: ASSISTANT_LIST_LIMIT,
                })
              : [];
          data.organizationMembership = {
            verified: membership.verified,
            organizationName: membership.org?.name,
          };
          data.consents = consents;
          data.offers = offers;
        } else if (profile.role === 'COMPANY_ADMIN') {
          const membership = await isVerifiedActiveOrgMember(repo, profile);
          const offers =
            membership.verified && profile.organizationId
              ? await repo.listOffers({
                  organizationId: profile.organizationId,
                  limit: ASSISTANT_LIST_LIMIT,
                })
              : [];
          data.organizationMembership = {
            verified: membership.verified,
            organizationName: membership.org?.name,
          };
          data.offers = offers;
        } else if (profile.role === 'PLACEMENT_COORDINATOR') {
          data.analyticsInputs = await getCachedAnalyticsInputs(repo);
        } else if (profile.role === 'PLATFORM_ADMIN') {
          const [stats, bundle] = await Promise.all([
            repo.getAdminOverviewStats(),
            repo.listInvestigationsBundle(),
          ]);
          data.adminStats = stats;
          data.evidenceRecords = bundle.evidenceRecords;
        }

        const guidance = buildGuidance(profile, data, now);

        res.json({
          role: profile.role,
          summary: guidance.summary,
          advisoryNotice,
          items: guidance.items,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
