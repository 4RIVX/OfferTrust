import { Router } from 'express';
import type { NextFunction, Response } from 'express';
import { computeAnalyticsOverview, computeCompensationAnalytics } from '../analytics.ts';
import { type AuthenticatedRequest, requireProfile } from '../middleware/auth.ts';
import type { RouteDependencies } from './types.ts';

const COMPENSATION_ANALYTICS_OFFER_LIMIT = 1000;

export function createAnalyticsRouter(dependencies: RouteDependencies) {
  const { authenticate, helpers } = dependencies;
  const { repoFor, getCachedAnalyticsInputs } = helpers;
  const router = Router();

  router.get(
    '/api/analytics/overview',
    authenticate,
    requireProfile,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const repo = repoFor(req.authContext!);
        const inputs = await getCachedAnalyticsInputs(repo);
        const overview = computeAnalyticsOverview(inputs);
        res.json({ overview });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/api/analytics/compensation',
    authenticate,
    requireProfile,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const repo = repoFor(req.authContext!);
        const offers = await repo.listOffers({ limit: COMPENSATION_ANALYTICS_OFFER_LIMIT });
        const compensation = computeCompensationAnalytics(offers, {
          company: typeof req.query.company === 'string' ? req.query.company : undefined,
          role: typeof req.query.role === 'string' ? req.query.role : undefined,
          location: typeof req.query.location === 'string' ? req.query.location : undefined,
          experienceLevel:
            typeof req.query.experienceLevel === 'string' ? req.query.experienceLevel : undefined,
          currency: typeof req.query.currency === 'string' ? req.query.currency : undefined,
        });
        res.json({ compensation });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
