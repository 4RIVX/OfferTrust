import { Router } from 'express';
import type { NextFunction, Response } from 'express';
import { type AuthenticatedRequest, requireProfile, requireRole } from '../middleware/auth.ts';
import type { RouteDependencies } from './types.ts';

export function createAuditLogsRouter(dependencies: RouteDependencies) {
  const { authenticate, helpers } = dependencies;
  const { repoFor, parsePagination } = helpers;
  const router = Router();

  router.get(
    '/api/audit-logs/me',
    authenticate,
    requireProfile,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const auditLogs = await repo.listAuditLogs({ actorUid: ctx.uid, limit: 100 });
        res.json({ auditLogs });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/api/admin/audit-logs',
    authenticate,
    requireProfile,
    requireRole('PLATFORM_ADMIN'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const repo = repoFor(req.authContext!);
        const { page, limit, offset } = parsePagination(req.query, 50, 100);
        const [auditLogs, total] = await Promise.all([
          repo.listAuditLogs({ limit, offset }),
          repo.countAuditLogs({}),
        ]);
        res.json({
          auditLogs,
          total,
          page,
          limit,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
