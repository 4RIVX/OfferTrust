import { Router } from 'express';
import type { NextFunction, Response } from 'express';
import { type AuthenticatedRequest, requireProfile, requireRole } from '../middleware/auth.ts';
import type { RouteDependencies } from './types.ts';

export function createAdminRouter(dependencies: RouteDependencies) {
  const { authenticate, helpers } = dependencies;
  const { repoFor } = helpers;
  const router = Router();

  router.get(
    '/api/admin/overview',
    authenticate,
    requireProfile,
    requireRole('PLATFORM_ADMIN'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const repo = repoFor(req.authContext!);
        const stats = await repo.getAdminOverviewStats();
        res.json({ stats });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
