import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import multer from 'multer';
import { loadServerConfig, validateServerConfig, type ServerConfig } from './config.ts';
import { createRouteHelpers } from './lib/routeHelpers.ts';
import { createAuthRouter } from './routes/auth.ts';
import { createAdminRouter } from './routes/admin.ts';
import { createAnalyticsRouter } from './routes/analytics.ts';
import { createAppealsRouter } from './routes/appeals.ts';
import { createAssistantRouter } from './routes/assistant.ts';
import { createAuditLogsRouter } from './routes/auditLogs.ts';
import { createBlacklistRouter } from './routes/blacklist.ts';
import { createConsentRouter } from './routes/consent.ts';
import { createDocumentsRouter } from './routes/documents.ts';
import { createInvestigationsRouter } from './routes/investigations.ts';
import { createNotificationsRouter } from './routes/notifications.ts';
import { createOrganizationsRouter } from './routes/organizations.ts';
import { createOffersRouter } from './routes/offers.ts';
import type { RouteDependencies } from './routes/types.ts';
import { createAuthMiddleware, type FirebaseTokenVerifier } from './middleware/auth.ts';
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
  app.set('trust proxy', 1);
  app.use(compression());

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: config.isProduction
          ? {
              defaultSrc: ["'self'"],
              scriptSrc: ["'self'", 'https://apis.google.com'],
              styleSrc: ["'self'", "'unsafe-inline'"],
              imgSrc: ["'self'", 'data:', 'blob:'],
              fontSrc: ["'self'", 'data:'],
              connectSrc: [
                "'self'",
                'https://identitytoolkit.googleapis.com',
                'https://securetoken.googleapis.com',
                'https://www.googleapis.com',
              ],
              frameSrc: ['https://accounts.google.com', 'https://*.firebaseapp.com'],
              objectSrc: ["'none'"],
              baseUri: ["'self'"],
              formAction: ["'self'"],
              frameAncestors: ["'none'"],
            }
          : {
              defaultSrc: ["'self'"],
              scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'", 'https://apis.google.com'],
              styleSrc: ["'self'", "'unsafe-inline'"],
              imgSrc: ["'self'", 'data:', 'blob:'],
              fontSrc: ["'self'", 'data:'],
              connectSrc: [
                "'self'",
                'ws:',
                'wss:',
                'https://identitytoolkit.googleapis.com',
                'https://securetoken.googleapis.com',
                'https://www.googleapis.com',
              ],
              frameSrc: ['https://accounts.google.com', 'https://*.firebaseapp.com'],
              objectSrc: ["'none'"],
              baseUri: ["'self'"],
              formAction: ["'self'"],
              frameAncestors: ["'none'"],
            },
      },
      frameguard: { action: 'deny' },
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

  app.use(createAssistantRouter(routeDependencies));

  app.use(createAnalyticsRouter(routeDependencies));

  app.use(createNotificationsRouter(routeDependencies));

  app.use(createAuditLogsRouter(routeDependencies));

  app.use(createAdminRouter(routeDependencies));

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
