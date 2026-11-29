import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import multer from 'multer';
import { computeAnalyticsOverview, computeCompensationAnalytics } from './analytics.ts';
import { buildGuidance, type AssistantGuidanceData } from './assistant.ts';
import { loadServerConfig, validateServerConfig, type ServerConfig } from './config.ts';
import { createRouteHelpers } from './lib/routeHelpers.ts';
import { createAuthRouter } from './routes/auth.ts';
import { createAppealsRouter } from './routes/appeals.ts';
import { createBlacklistRouter } from './routes/blacklist.ts';
import { createConsentRouter } from './routes/consent.ts';
import { createDocumentsRouter } from './routes/documents.ts';
import { createInvestigationsRouter } from './routes/investigations.ts';
import { createOrganizationsRouter } from './routes/organizations.ts';
import { createOffersRouter } from './routes/offers.ts';
import type { RouteDependencies } from './routes/types.ts';
import {
  type AuthenticatedRequest,
  createAuthMiddleware,
  type FirebaseTokenVerifier,
  requireProfile,
  requireRole,
} from './middleware/auth.ts';
import { FirestoreRepository } from './repositories/firestoreRepository.ts';
import { InMemoryRepository } from './repositories/inMemoryRepository.ts';
import {
  DatabaseUnavailableError,
  type OfferTrustRepository,
  RepositoryHttpError,
} from './repositories/types.ts';
import { generateCorrelationId, generateSafeId, sanitizeText } from './security.ts';
import {
  createStorageAdapter,
  LocalPrivateStorageAdapter,
  type PrivateDocumentStorageAdapter,
  StorageUnavailableError,
} from './storage.ts';

const ASSISTANT_LIST_LIMIT = 100;
const COMPENSATION_ANALYTICS_OFFER_LIMIT = 1000;

export interface CreateAppOptions {
  config?: ServerConfig;
  repository?: OfferTrustRepository;
  demoRepository?: OfferTrustRepository | null;
  storage?: PrivateDocumentStorageAdapter;
  storageDir?: string;
  verifyFirebaseToken?: FirebaseTokenVerifier;
  disableRateLimit?: boolean;
}

export function createApp(options: CreateAppOptions = {}) {
  const config = options.config ?? loadServerConfig();
  if (!options.repository && !options.storage) {
    validateServerConfig(config);
  }

  const storage: PrivateDocumentStorageAdapter =
    options.storage ??
    (options.storageDir
      ? new LocalPrivateStorageAdapter(options.storageDir)
      : createStorageAdapter(config));

  const productionRepo: OfferTrustRepository =
    options.repository ??
    (config.databaseDriver === 'firestore'
      ? new FirestoreRepository({
          projectId: config.firebase.projectId,
          firestoreDatabaseId: config.firebase.firestoreDatabaseId,
        })
      : new InMemoryRepository({ isDemo: false, storage }));

  const demoRepo: OfferTrustRepository | null =
    options.demoRepository !== undefined
      ? options.demoRepository
      : config.enableDemoMode
        ? new InMemoryRepository({ isDemo: true, storage })
        : null;

  const authenticate = createAuthMiddleware({
    productionRepo,
    demoRepo,
    config,
    verifyFirebaseToken: options.verifyFirebaseToken,
  });

  const app = express();
  const maxUploadBytes = config.maxPdfUploadBytes;
  const helpers = createRouteHelpers({
    productionRepo,
    demoRepo,
    generateCorrelationId,
    generateSafeId,
    sanitizeText,
  });
  const { repoFor, parsePagination, getCachedAnalyticsInputs, isVerifiedActiveOrgMember } = helpers;

  app.set('trust proxy', 1);
  app.use(compression());

  app.use(
    helmet({
      contentSecurityPolicy: false,
      frameguard: false,
      crossOriginEmbedderPolicy: false,
    }),
  );

  app.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (origin) {
      let originHost = '';
      try {
        originHost = new URL(origin).host;
      } catch {
        originHost = '';
      }
      const reqHost = req.get('host') || '';
      const isSameHost = Boolean(originHost && reqHost && originHost === reqHost);
      const isConfiguredOrigin = config.allowedCorsOrigins.includes(origin);
      const isDevLocalhost =
        !config.isProduction &&
        (origin.startsWith('http://localhost:') || origin.startsWith('http://127.0.0.1:'));

      if (!isSameHost && !isConfiguredOrigin && !isDevLocalhost) {
        return res.status(403).json({
          error: 'Origin not allowed by CORS policy.',
          code: 'CORS_FORBIDDEN',
        });
      }

      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type,X-Correlation-Id');
    }

    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    return next();
  });

  app.use(express.json({ limit: '1mb' }));

  if (!options.disableRateLimit) {
    app.use(
      '/api',
      rateLimit({
        windowMs: 60 * 1000,
        max: 240,
        standardHeaders: true,
        legacyHeaders: false,
        message: { error: 'Too many requests. Please wait a moment.', code: 'RATE_LIMITED' },
      }),
    );
    app.use(
      '/api/auth',
      rateLimit({
        windowMs: 60 * 1000,
        max: 30,
        standardHeaders: true,
        legacyHeaders: false,
        message: {
          error: 'Too many authentication attempts. Try again shortly.',
          code: 'RATE_LIMITED',
        },
      }),
    );
    app.use(
      '/api/documents/upload',
      rateLimit({
        windowMs: 60 * 1000,
        max: 20,
        standardHeaders: true,
        legacyHeaders: false,
        message: {
          error: 'Upload rate limit exceeded. Wait before retrying.',
          code: 'RATE_LIMITED',
        },
      }),
    );
    app.use(
      '/api/fraud/reports',
      rateLimit({
        windowMs: 60 * 1000,
        max: 20,
        standardHeaders: true,
        legacyHeaders: false,
        message: {
          error: 'Submission rate limit exceeded. Wait before retrying.',
          code: 'RATE_LIMITED',
        },
      }),
    );
  }

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxUploadBytes, files: 1 },
  });

  const routeDependencies: RouteDependencies = {
    config,
    productionRepo,
    demoRepo,
    storage,
    authenticate,
    upload,
    maxUploadBytes,
    helpers,
  };

  app.use(createAuthRouter(routeDependencies));
  app.use(createDocumentsRouter(routeDependencies));
  app.use(createOffersRouter(routeDependencies));

  // Health Check (verifies real DB + Private Storage accessibility)
  app.get('/api/health', async (_req: Request, res: Response) => {
    const [database, storageHealth] = await Promise.all([
      productionRepo.checkHealth(),
      storage.checkHealth(),
    ]);
    const ok = database.ok && storageHealth.ok;
    res.status(ok ? 200 : 503).json({
      status: ok ? 'ok' : 'degraded',
      service: 'offertrust-api',
      databaseDriver: productionRepo.driverName,
      storageDriver: storage.driverName,
      demoModeEnabled: config.enableDemoMode,
      checks: {
        database: {
          ok: database.ok,
          driver: database.driver,
          latencyMs: database.latencyMs,
          message: database.message,
        },
        storage: {
          ok: storageHealth.ok,
          driver: storageHealth.driver,
          uniformBucketLevelAccess: storageHealth.uniformBucketLevelAccess,
          publicAccessPrevention: storageHealth.publicAccessPrevention,
          message: storageHealth.message,
        },
      },
      timestamp: new Date().toISOString(),
    });
  });

  app.use(createConsentRouter(routeDependencies));

  app.use(createInvestigationsRouter(routeDependencies));

  app.use(createBlacklistRouter(routeDependencies));

  app.use(createAppealsRouter(routeDependencies));

  app.use(createOrganizationsRouter(routeDependencies));

  // Role-Aware OfferTrust Assistant (strictly advisory; respects RBAC & consent boundaries)
  app.get(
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

  // Analytics (real timestamps, multi-currency grouped, privacy cohort threshold >= 3)
  app.get(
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

  app.get(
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

  // Notifications
  app.get(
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

  app.patch(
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

  // Audit Logs (Admin sees all; ordinary users see only their own)
  app.get(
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

  app.get(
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

  app.get(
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

  // Centralized error handling middleware
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err && typeof err === 'object' && 'name' in err && err.name === 'ZodError') {
      res.status(400).json({
        error: 'Validation failed for submitted payload.',
        code: 'VALIDATION_ERROR',
        details: (err as { issues?: unknown }).issues,
      });
      return;
    }
    if (
      err &&
      typeof err === 'object' &&
      'code' in err &&
      (err as { code?: string }).code === 'LIMIT_FILE_SIZE'
    ) {
      res.status(413).json({
        error: 'Uploaded file exceeds maximum allowed size limit.',
        code: 'PAYLOAD_TOO_LARGE',
      });
      return;
    }
    if (err instanceof RepositoryHttpError) {
      res.status(err.status).json({
        error: err.message,
        code: err.code,
      });
      return;
    }
    if (err instanceof DatabaseUnavailableError) {
      res.status(503).json({
        error: 'Authoritative database service is temporarily unavailable.',
        code: err.code,
      });
      return;
    }
    if (err instanceof StorageUnavailableError) {
      res.status(503).json({
        error: 'Private document storage service is temporarily unavailable.',
        code: err.code,
      });
      return;
    }
    const message =
      !config.isProduction && err instanceof Error
        ? err.message
        : 'An unexpected internal error occurred.';
    res.status(500).json({ error: message, code: 'INTERNAL_ERROR' });
  });

  return { app, storage, productionRepo, demoRepo, config };
}
