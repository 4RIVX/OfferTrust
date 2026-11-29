import { Router } from 'express';
import type { NextFunction, Response } from 'express';
import { type AuthenticatedRequest, requireProfile } from '../middleware/auth.ts';
import type { RouteDependencies } from './types.ts';

export function createNotificationsRouter(dependencies: RouteDependencies) {
  const { authenticate, helpers } = dependencies;
  const { repoFor } = helpers;
  const router = Router();

  router.get(
    '/api/notifications',
    authenticate,
    requireProfile,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const notifications = await repo.listNotifications(ctx.uid);
        res.json({ notifications });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/api/notifications/:id/read',
    authenticate,
    requireProfile,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const notif = await repo.markNotificationRead(String(req.params.id || ''), ctx.uid);
        if (!notif) {
          res.status(404).json({ error: 'Notification not found.', code: 'NOT_FOUND' });
          return;
        }
        res.json({ notification: notif });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
