import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import multer from 'multer';
import {
  calculateTextSimilarity,
  isConsentActive,
  matchesOfferSearch,
  normalizeDocumentText,
  paginateItems,
  redactOfferForViewer,
  sortOffersNewestFirst,
  validateCompensationBreakdown,
} from '../src/shared/domain.ts';
import type { OfferSearchField } from '../src/shared/domain.ts';
import {
  appealSchema,
  blacklistDecisionSchema,
  consentRequestSchema,
  createOfferSchema,
  evidenceRecordSchema,
  fraudReportSchema,
  investigationUpdateSchema,
  onboardingSchema,
  organizationCreateSchema,
  orgMemberSchema,
  profileUpdateSchema,
  resolveAppealSchema,
  updateOfferStatusSchema,
  verifyOfferDecisionSchema,
} from '../src/shared/schemas.ts';
import type {
  AuditLog,
  Investigation,
  Offer,
  OfferDocument,
  Organization,
  OrganizationMember,
  UserProfile,
  UserRole,
} from '../src/shared/types.ts';
import { computeAnalyticsOverview, computeCompensationAnalytics } from './analytics.ts';
import { loadServerConfig, validateServerConfig, type ServerConfig } from './config.ts';
import { analyzeOfferWithGemini, extractPdfText, redactPiiForAi } from './geminiExtractor.ts';
import {
  type AuthenticatedRequest,
  createAuthMiddleware,
  type FirebaseTokenVerifier,
  requireProfile,
  requireRole,
  requireVerifiedEmail,
} from './middleware/auth.ts';
import { FirestoreRepository } from './repositories/firestoreRepository.ts';
import { InMemoryRepository } from './repositories/inMemoryRepository.ts';
import {
  DatabaseUnavailableError,
  type OfferTrustRepository,
  RepositoryHttpError,
} from './repositories/types.ts';
import {
  generateCorrelationId,
  generateInternalOfferId,
  generateSafeId,
  sanitizeText,
  sha256Hex,
  signDemoToken,
  validatePdfSignature,
} from './security.ts';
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
  type AnalyticsInputs = Awaited<ReturnType<OfferTrustRepository['getAnalyticsInputs']>>;
  const analyticsCache = new WeakMap<
    OfferTrustRepository,
    { expiresAt: number; value: Promise<AnalyticsInputs> }
  >();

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

  function repoFor(ctx?: { isDemo: boolean }): OfferTrustRepository {
    if (ctx?.isDemo) {
      if (!demoRepo) {
        throw new RepositoryHttpError(
          403,
          'DEMO_MODE_DISABLED',
          'Demo sandbox mode is disabled in this environment.',
        );
      }
      return demoRepo;
    }
    return productionRepo;
  }

  function parsePagination(query: Request['query'], defaultLimit: number, maximumLimit: number) {
    const rawPage = Number(query.page);
    const rawLimit = Number(query.limit);
    const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
    const limit =
      Number.isFinite(rawLimit) && rawLimit >= 1
        ? Math.min(maximumLimit, Math.floor(rawLimit))
        : defaultLimit;
    return { page, limit, offset: (page - 1) * limit };
  }

  async function getCachedAnalyticsInputs(repo: OfferTrustRepository): Promise<AnalyticsInputs> {
    const cached = analyticsCache.get(repo);
    if (cached && cached.expiresAt > Date.now()) return cached.value;

    const value = repo.getAnalyticsInputs();
    analyticsCache.set(repo, { expiresAt: Date.now() + 60_000, value });
    try {
      return await value;
    } catch (error) {
      analyticsCache.delete(repo);
      throw error;
    }
  }

  function buildAudit(params: {
    actorUid: string;
    actorRole: UserRole;
    action: string;
    targetEntity: string;
    metadataSummary?: string;
    isDemo: boolean;
  }): AuditLog {
    return {
      id: generateSafeId('audit'),
      actorUid: params.actorUid,
      actorRole: params.actorRole,
      action: params.action,
      targetEntity: params.targetEntity,
      correlationId: generateCorrelationId(),
      metadataSummary: params.metadataSummary
        ? sanitizeText(params.metadataSummary).slice(0, 480)
        : undefined,
      isDemo: params.isDemo,
      createdAt: new Date().toISOString(),
    };
  }

  async function isVerifiedActiveOrgMember(
    repo: OfferTrustRepository,
    profile: UserProfile,
  ): Promise<{ verified: boolean; member: OrganizationMember | null; org: Organization | null }> {
    if (profile.onboardingState !== 'VERIFIED' || !profile.organizationId) {
      return { verified: false, member: null, org: null };
    }
    const [org, member] = await Promise.all([
      repo.getOrganizationById(profile.organizationId),
      repo.getOrgMember(profile.organizationId, profile.uid),
    ]);
    if (!org || org.verificationStatus !== 'VERIFIED' || !member || member.status !== 'ACTIVE') {
      return { verified: false, member, org };
    }
    return { verified: true, member, org };
  }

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

  // Public Demo Persona Directory (isolated synthetic personas)
  app.get('/api/demo/personas', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      if (!config.enableDemoMode || !demoRepo) {
        res.json({ personas: [], demoModeEnabled: false });
        return;
      }
      const users = await demoRepo.listUsers();
      const personas = users
        .filter((u) => u.isDemo)
        .map((u) => ({
          uid: u.uid,
          displayName: u.displayName,
          email: u.email,
          role: u.role,
          headline: u.headline,
          organizationId: u.organizationId,
        }));
      res.json({ personas, demoModeEnabled: true });
    } catch (err) {
      next(err);
    }
  });

  // Issue isolated HMAC token for demo persona
  app.post('/api/auth/demo-session', async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!config.enableDemoMode || !demoRepo) {
        res.status(403).json({
          error: 'Demo sandbox mode is disabled in this environment.',
          code: 'DEMO_MODE_DISABLED',
        });
        return;
      }
      const uid = typeof req.body?.uid === 'string' ? req.body.uid.trim() : '';
      const persona = uid ? await demoRepo.getUserByUid(uid) : null;
      if (!persona || !persona.isDemo) {
        res.status(404).json({ error: 'Demo persona not found.', code: 'NOT_FOUND' });
        return;
      }
      const token = signDemoToken(persona.uid, persona.email, 43200, config.sessionSigningSecret);
      await demoRepo.appendAuditLog(
        buildAudit({
          actorUid: persona.uid,
          actorRole: persona.role,
          action: 'DEMO_SESSION_STARTED',
          targetEntity: `user:${persona.uid}`,
          metadataSummary: `Demo persona sign-in as ${persona.role}`,
          isDemo: true,
        }),
      );
      res.json({ token, user: persona });
    } catch (err) {
      next(err);
    }
  });

  app.post(
    '/api/demo/reset',
    authenticate,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        if (!req.authContext?.isDemo || !demoRepo?.resetDemoData) {
          res
            .status(403)
            .json({ error: 'Reset is restricted to demo sessions.', code: 'FORBIDDEN' });
          return;
        }
        await demoRepo.resetDemoData();
        res.json({ reset: true });
      } catch (err) {
        next(err);
      }
    },
  );

  // Auth endpoints
  app.get('/api/auth/me', authenticate, (req: AuthenticatedRequest, res: Response) => {
    const ctx = req.authContext!;
    res.json({
      uid: ctx.uid,
      email: ctx.email,
      emailVerified: ctx.emailVerified,
      displayName: ctx.displayName,
      isDemo: ctx.isDemo,
      profile: ctx.profile,
    });
  });

  app.get(
    '/api/auth/session',
    authenticate,
    requireVerifiedEmail,
    (req: AuthenticatedRequest, res: Response) => {
      const ctx = req.authContext!;
      res.json({
        uid: ctx.uid,
        email: ctx.email,
        emailVerified: ctx.emailVerified,
        displayName: ctx.displayName,
        isDemo: ctx.isDemo,
        profile: ctx.profile,
      });
    },
  );

  app.post(
    '/api/auth/profile',
    authenticate,
    requireVerifiedEmail,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        if (ctx.isDemo) {
          res.status(403).json({
            error: 'Demo personas cannot change role assignments.',
            code: 'FORBIDDEN',
          });
          return;
        }

        const parsed = onboardingSchema.parse(req.body);
        if (parsed.role === 'PLATFORM_ADMIN') {
          res.status(403).json({
            error: 'Cannot self-assign Platform Admin role.',
            code: 'FORBIDDEN',
          });
          return;
        }

        const now = new Date().toISOString();
        const isOrgRole = parsed.role === 'HR' || parsed.role === 'COMPANY_ADMIN';

        if (isOrgRole && (!parsed.organizationName || parsed.organizationName.length < 2)) {
          res.status(400).json({
            error: 'Organization name is required for HR and Company Admin onboarding.',
            code: 'ORG_REQUIRED',
          });
          return;
        }

        const onboardingState = parsed.role === 'CANDIDATE' ? 'VERIFIED' : 'VERIFICATION_PENDING';

        const newProfile: UserProfile = {
          uid: ctx.uid,
          email: ctx.email.toLowerCase(),
          displayName: sanitizeText(parsed.displayName),
          role: parsed.role,
          onboardingState,
          phone: parsed.phone ? sanitizeText(parsed.phone) : undefined,
          location: parsed.location ? sanitizeText(parsed.location) : undefined,
          headline: parsed.headline ? sanitizeText(parsed.headline) : undefined,
          isDemo: false,
          createdAt: now,
          updatedAt: now,
        };

        let newOrg: Organization | undefined;
        let newMember: OrganizationMember | undefined;

        if (isOrgRole && parsed.organizationName) {
          const newOrgId = generateSafeId('org');
          newOrg = {
            id: newOrgId,
            name: sanitizeText(parsed.organizationName),
            domain: sanitizeText(parsed.organizationDomain || 'pending-verification.org'),
            verificationStatus: 'PENDING',
            adminUid: ctx.uid,
            verificationDocSummary: 'Submitted during onboarding; awaiting administrative review.',
            isDemo: false,
            createdAt: now,
            updatedAt: now,
          };
          newMember = {
            id: `${newOrgId}_${ctx.uid}`,
            organizationId: newOrgId,
            userUid: ctx.uid,
            userName: sanitizeText(parsed.displayName),
            userEmail: ctx.email.toLowerCase(),
            memberRole: parsed.role as 'HR' | 'COMPANY_ADMIN',
            canVerifyOffers: parsed.role === 'COMPANY_ADMIN',
            canIssueOffers: parsed.role === 'COMPANY_ADMIN',
            status: 'PENDING',
            isDemo: false,
            createdAt: now,
            updatedAt: now,
          };
        }

        const result = await productionRepo.onboardUser({
          profile: newProfile,
          existingOrgName: isOrgRole ? parsed.organizationName : undefined,
          newOrg,
          newMember,
          buildMember: isOrgRole
            ? (matchedOrgId: string) => ({
                id: `${matchedOrgId}_${ctx.uid}`,
                organizationId: matchedOrgId,
                userUid: ctx.uid,
                userName: sanitizeText(parsed.displayName),
                userEmail: ctx.email.toLowerCase(),
                memberRole: parsed.role as 'HR' | 'COMPANY_ADMIN',
                canVerifyOffers: false,
                canIssueOffers: false,
                status: 'PENDING',
                isDemo: false,
                createdAt: now,
                updatedAt: now,
              })
            : undefined,
          audit: buildAudit({
            actorUid: ctx.uid,
            actorRole: newProfile.role,
            action: 'USER_ONBOARDED',
            targetEntity: `user:${ctx.uid}`,
            metadataSummary: `Role=${newProfile.role}, OnboardingState=${newProfile.onboardingState}`,
            isDemo: false,
          }),
        });

        res.status(201).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  // Candidate profile & offers
  app.get(
    '/api/candidates/me',
    authenticate,
    requireProfile,
    (req: AuthenticatedRequest, res: Response) => {
      res.json({ profile: req.authContext!.profile });
    },
  );

  app.patch(
    '/api/candidates/me',
    authenticate,
    requireProfile,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const parsed = profileUpdateSchema.parse(req.body);
        const profile = ctx.profile!;

        const updated = await repo.updateUserProfile(
          profile.uid,
          {
            displayName: parsed.displayName ? sanitizeText(parsed.displayName) : undefined,
            phone: parsed.phone !== undefined ? sanitizeText(parsed.phone) : undefined,
            location: parsed.location !== undefined ? sanitizeText(parsed.location) : undefined,
            headline: parsed.headline !== undefined ? sanitizeText(parsed.headline) : undefined,
          },
          buildAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: 'PROFILE_UPDATED',
            targetEntity: `user:${profile.uid}`,
            isDemo: ctx.isDemo,
          }),
        );

        res.json({ profile: updated });
      } catch (err) {
        next(err);
      }
    },
  );

  app.get(
    '/api/candidates/me/offers',
    authenticate,
    requireProfile,
    requireRole('CANDIDATE'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const offers = await repo.listOffers({ candidateUid: ctx.uid });
        res.json({ offers });
      } catch (err) {
        next(err);
      }
    },
  );

  // Protected Private Document Upload + Hashing + Duplicate Check + AI Extraction
  app.post(
    '/api/documents/upload',
    authenticate,
    requireProfile,
    upload.single('file'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        if (!req.file) {
          res.status(400).json({ error: 'A PDF file is required.', code: 'FILE_REQUIRED' });
          return;
        }
        if (
          req.file.mimetype &&
          !['application/pdf', 'application/x-pdf', 'application/octet-stream'].includes(
            req.file.mimetype,
          )
        ) {
          res.status(400).json({
            error: 'Unsupported content type. Only PDF offer letters are permitted.',
            code: 'INVALID_MIME_TYPE',
          });
          return;
        }

        const sigResult = validatePdfSignature(req.file.buffer, maxUploadBytes);
        if (!sigResult.valid) {
          res.status(400).json({ error: sigResult.reason, code: 'INVALID_PDF' });
          return;
        }

        const sha256 = sha256Hex(req.file.buffer);
        // Use efficient hash lookup instead of loading entire collection
        const exactDuplicate = await repo.findDocumentBySha256(sha256);

        let extractedText = '';
        try {
          extractedText = await extractPdfText(req.file.buffer);
        } catch {
          extractedText = '';
        }
        const normalizedText = normalizeDocumentText(extractedText);

        // Similarity detection remains advisory; only load docs if needed
        let highestSimilarity = 0;
        let similarDocId: string | undefined;
        if (!exactDuplicate && normalizedText.length > 20) {
          const existingDocs = await repo.listOfferDocuments();
          for (const doc of existingDocs) {
            if (!doc.normalizedText) continue;
            const sim = calculateTextSimilarity(normalizedText, doc.normalizedText);
            if (sim > highestSimilarity) {
              highestSimilarity = sim;
              similarDocId = doc.id;
            }
          }
        }

        const storageKey = `${generateSafeId('offerdoc')}.pdf`;
        await storage.putPrivateObject(storageKey, req.file.buffer);

        const aiConsentGranted = req.body?.aiConsent === true || req.body?.aiConsent === 'true';
        const aiResult = aiConsentGranted
          ? await analyzeOfferWithGemini(redactPiiForAi(extractedText))
          : {
              extraction: null,
              status: 'SKIPPED_NO_CONSENT' as const,
              errorMessage: 'AI analysis skipped: explicit AI-processing consent was not granted.',
            };

        const docId = generateSafeId('doc');
        const now = new Date().toISOString();
        const newDoc: OfferDocument = {
          id: docId,
          offerId: 'pending_link',
          ownerUid: profile.uid,
          originalFileName: sanitizeText(req.file.originalname || 'offer-letter.pdf').slice(0, 180),
          mimeType: 'application/pdf',
          sizeBytes: req.file.size,
          sha256,
          storageKey,
          normalizedText: normalizedText.slice(0, 8000),
          extractedSummary: extractedText.slice(0, 1400),
          aiExtraction: aiResult.extraction ?? undefined,
          duplicateOfDocumentId: exactDuplicate?.id,
          similarityScore: highestSimilarity >= 0.72 ? highestSimilarity : undefined,
          isDemo: ctx.isDemo,
          createdAt: now,
        };

        const adminNotifications = exactDuplicate
          ? (await repo.listUsers())
              .filter((u) => u.role === 'PLATFORM_ADMIN')
              .map((admin) => ({
                id: generateSafeId('notif'),
                recipientUid: admin.uid,
                title: 'Duplicate Document Hash Detected',
                message: `Uploaded document ${docId} matches SHA-256 of existing document ${exactDuplicate.id}. Review recommended.`,
                read: false,
                isDemo: ctx.isDemo,
                createdAt: now,
              }))
          : [];

        const savedDoc = await repo.createOfferDocument({
          doc: newDoc,
          adminNotifications,
          audit: buildAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: 'DOCUMENT_UPLOADED',
            targetEntity: `document:${docId}`,
            metadataSummary: `SHA-256=${sha256.slice(0, 16)}..., duplicate=${Boolean(exactDuplicate)}, similarity=${highestSimilarity}`,
            isDemo: ctx.isDemo,
          }),
        });

        const isDup = Boolean(savedDoc.duplicateOfDocumentId);
        res.status(201).json({
          document: {
            id: savedDoc.id,
            originalFileName: savedDoc.originalFileName,
            sizeBytes: savedDoc.sizeBytes,
            sha256: savedDoc.sha256,
            duplicateDetected: isDup,
            duplicateOfDocumentId: savedDoc.duplicateOfDocumentId ?? null,
            similarityWarning: highestSimilarity >= 0.72,
            similarityScore: highestSimilarity,
            similarDocumentId: highestSimilarity >= 0.72 ? (similarDocId ?? null) : null,
            extractedTextPreview: extractedText.slice(0, 400),
            aiStatus: aiResult.status,
            aiError: aiResult.errorMessage ?? null,
            aiExtraction: aiResult.extraction,
          },
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // Protected private document download (never public URLs)
  app.get(
    '/api/documents/:id/download',
    authenticate,
    requireProfile,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const docId = String(req.params.id || '');
        const docRecord = await repo.getOfferDocumentById(docId);

        if (!docRecord) {
          res.status(404).json({ error: 'Document not found.', code: 'NOT_FOUND' });
          return;
        }

        const linkedOffer =
          docRecord.offerId && docRecord.offerId !== 'pending_link'
            ? await repo.getOfferById(docRecord.offerId)
            : ((await repo.listOffers()).find((o) => o.documentId === docRecord.id) ?? null);

        const isOwner =
          docRecord.ownerUid === profile.uid || linkedOffer?.candidateUid === profile.uid;
        const isAdmin = profile.role === 'PLATFORM_ADMIN';

        let isAuthorizedOrgReviewer = false;
        if (
          (profile.role === 'HR' || profile.role === 'COMPANY_ADMIN') &&
          profile.organizationId &&
          linkedOffer?.organizationId &&
          profile.organizationId === linkedOffer.organizationId
        ) {
          const membership = await isVerifiedActiveOrgMember(repo, profile);
          isAuthorizedOrgReviewer = membership.verified;
        }

        if (!isOwner && !isAdmin && !isAuthorizedOrgReviewer) {
          await repo.appendAuditLog(
            buildAudit({
              actorUid: profile.uid,
              actorRole: profile.role,
              action: 'UNAUTHORIZED_DOCUMENT_ACCESS_BLOCKED',
              targetEntity: `document:${docId}`,
              isDemo: ctx.isDemo,
            }),
          );
          res.status(403).json({
            error: 'You are not authorized to download this confidential document.',
            code: 'FORBIDDEN',
          });
          return;
        }

        const pdfBytes = await storage.getPrivateObject(docRecord.storageKey);
        if (!pdfBytes) {
          res
            .status(404)
            .json({ error: 'Document file missing in private vault.', code: 'FILE_MISSING' });
          return;
        }

        await repo.appendAuditLog(
          buildAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: 'DOCUMENT_DOWNLOADED',
            targetEntity: `document:${docId}`,
            isDemo: ctx.isDemo,
          }),
        );

        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${docRecord.originalFileName.replace(/"/g, '')}"`,
        );
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'no-store');
        res.send(pdfBytes);
      } catch (err) {
        next(err);
      }
    },
  );

  // Offers CRUD & Multi-stage Verification
  app.post(
    '/api/offers',
    authenticate,
    requireProfile,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        if (!['CANDIDATE', 'HR', 'COMPANY_ADMIN'].includes(profile.role)) {
          res
            .status(403)
            .json({ error: 'Your role cannot submit or issue offers.', code: 'FORBIDDEN' });
          return;
        }

        const parsed = createOfferSchema.parse(req.body);
        const compValidation = validateCompensationBreakdown(
          parsed.annualCtc,
          parsed.fixedCompensation,
          parsed.variableCompensation,
        );
        if (!compValidation.valid) {
          res
            .status(400)
            .json({ error: compValidation.warningMessage, code: 'INVALID_COMPENSATION' });
          return;
        }
        if (compValidation.hasDiscrepancyWarning && !parsed.acknowledgeDiscrepancy) {
          res.status(400).json({
            error: compValidation.warningMessage,
            code: 'COMPENSATION_DISCREPANCY_CONFIRMATION_REQUIRED',
          });
          return;
        }

        const now = new Date().toISOString();
        const offerId = generateSafeId('offer');
        const internalOfferId = generateInternalOfferId();

        const isCompanyIssuance = profile.role === 'HR' || profile.role === 'COMPANY_ADMIN';
        let issuingOrg: Organization | null = null;
        if (isCompanyIssuance) {
          const membership = await isVerifiedActiveOrgMember(repo, profile);
          if (!membership.verified || !membership.member || !membership.org) {
            res.status(403).json({
              error: 'Verified organization membership is required to issue official offers.',
              code: 'FORBIDDEN',
            });
            return;
          }
          if (!membership.member.canIssueOffers) {
            res.status(403).json({
              error: 'You lack offer issuance permission for this organization.',
              code: 'FORBIDDEN',
            });
            return;
          }
          issuingOrg = membership.org;
        }

        const matchedOrg = isCompanyIssuance
          ? issuingOrg
          : parsed.organizationId
            ? await repo.getOrganizationById(parsed.organizationId)
            : await repo.findOrganizationByName(parsed.companyName);

        let linkedDoc: OfferDocument | null = null;
        if (parsed.documentId) {
          linkedDoc = await repo.getOfferDocumentById(parsed.documentId);
          if (!linkedDoc || linkedDoc.ownerUid !== profile.uid) {
            res.status(400).json({
              error: 'Referenced document was not found for your account.',
              code: 'INVALID_DOCUMENT',
            });
            return;
          }
          if (linkedDoc.offerId !== 'pending_link') {
            res.status(400).json({
              error: 'Document is already linked to an offer submission.',
              code: 'DOCUMENT_ALREADY_LINKED',
            });
            return;
          }
        }

        let duplicateOfOfferId: string | undefined;
        let duplicateFlag = false;
        if (linkedDoc?.duplicateOfDocumentId) {
          duplicateFlag = true;
          const origDoc = await repo.getOfferDocumentById(linkedDoc.duplicateOfDocumentId);
          if (origDoc && origDoc.offerId !== 'pending_link') {
            duplicateOfOfferId = origDoc.offerId;
          }
        }

        const candidateUid =
          isCompanyIssuance && parsed.candidateUid ? parsed.candidateUid : profile.uid;
        const candidateProfile = await repo.getUserByUid(candidateUid);
        if (
          isCompanyIssuance &&
          parsed.candidateUid &&
          candidateProfile &&
          candidateProfile.role !== 'CANDIDATE'
        ) {
          res.status(400).json({
            error: 'Target candidateUid belongs to a non-candidate account.',
            code: 'INVALID_CANDIDATE',
          });
          return;
        }

        const verificationStatus =
          isCompanyIssuance && issuingOrg?.verificationStatus === 'VERIFIED'
            ? 'VERIFIED'
            : 'PENDING';

        const newOffer: Offer = {
          id: offerId,
          internalOfferId,
          externalOfferCode: sanitizeText(parsed.externalOfferCode),
          candidateUid,
          candidateName: sanitizeText(
            parsed.candidateName || candidateProfile?.displayName || profile.displayName,
          ),
          organizationId: isCompanyIssuance ? profile.organizationId : matchedOrg?.id,
          companyName: sanitizeText(parsed.companyName),
          jobTitle: sanitizeText(parsed.jobTitle),
          jobLocation: sanitizeText(parsed.jobLocation),
          experienceLevel: parsed.experienceLevel,
          annualCtc: parsed.annualCtc,
          fixedCompensation: parsed.fixedCompensation,
          variableCompensation: parsed.variableCompensation,
          currency: sanitizeText(parsed.currency).toUpperCase(),
          compensationDiscrepancyWarning: compValidation.hasDiscrepancyWarning,
          joiningDate: sanitizeText(parsed.joiningDate),
          expiryDate: sanitizeText(parsed.expiryDate),
          offerStatus: 'OFFERED',
          verificationStatus,
          documentId: linkedDoc?.id,
          documentSha256: linkedDoc?.sha256,
          duplicateFlag,
          duplicateOfOfferId,
          similarityFlag: Boolean(linkedDoc?.similarityScore && linkedDoc.similarityScore >= 0.72),
          similarityScore: linkedDoc?.similarityScore,
          aiExtraction: linkedDoc?.aiExtraction,
          issuedByHrUid: isCompanyIssuance ? profile.uid : undefined,
          isDemo: ctx.isDemo,
          createdAt: now,
          updatedAt: now,
        };

        const vReq = {
          id: generateSafeId('vreq'),
          offerId,
          candidateUid,
          organizationId: newOffer.organizationId,
          status: newOffer.verificationStatus,
          stage: (newOffer.verificationStatus === 'VERIFIED'
            ? 'FINAL_DECISION'
            : 'COMPANY_MATCH') as 'FINAL_DECISION' | 'COMPANY_MATCH',
          isDemo: ctx.isDemo,
          createdAt: now,
          updatedAt: now,
        };

        const created = await repo.createOfferWithDocument({
          offer: newOffer,
          verificationRequest: vReq,
          documentId: parsed.documentId,
          actorUid: profile.uid,
          audit: buildAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: isCompanyIssuance ? 'OFFICIAL_OFFER_ISSUED' : 'OFFER_SUBMITTED',
            targetEntity: `offer:${offerId}`,
            metadataSummary: `InternalID=${internalOfferId}, Duplicate=${duplicateFlag}`,
            isDemo: ctx.isDemo,
          }),
        });

        res.status(201).json({
          offer: created.offer,
          offerDocument: created.offerDocument
            ? {
                id: created.offerDocument.id,
                offerId: created.offerDocument.offerId,
                ownerUid: created.offerDocument.ownerUid,
                originalFileName: created.offerDocument.originalFileName,
                mimeType: created.offerDocument.mimeType,
                sizeBytes: created.offerDocument.sizeBytes,
                sha256: created.offerDocument.sha256,
                storageKey: created.offerDocument.storageKey,
                extractedSummary: created.offerDocument.extractedSummary,
                duplicateOfDocumentId: created.offerDocument.duplicateOfDocumentId,
                similarityScore: created.offerDocument.similarityScore,
                createdAt: created.offerDocument.createdAt,
              }
            : null,
          verificationRequest: created.verificationRequest,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // Paginated, role-scoped offers list with privacy redaction
  app.get(
    '/api/offers',
    authenticate,
    requireProfile,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const { page, limit, offset } = parsePagination(req.query, 20, 50);
        const search = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
        const statusFilter =
          typeof req.query.verificationStatus === 'string' ? req.query.verificationStatus : '';
        const searchFields: readonly OfferSearchField[] =
          profile.role === 'PLACEMENT_COORDINATOR'
            ? ['internalOfferId', 'companyName', 'jobTitle']
            : ['internalOfferId', 'externalOfferCode', 'companyName', 'jobTitle', 'candidateName'];

        const [membership, consents] = await Promise.all([
          profile.role === 'HR' || profile.role === 'COMPANY_ADMIN'
            ? isVerifiedActiveOrgMember(repo, profile)
            : Promise.resolve({ verified: false, member: null, org: null }),
          profile.role === 'CANDIDATE'
            ? repo.listConsentRequests({ candidateUid: profile.uid })
            : profile.role === 'HR' || profile.role === 'COMPANY_ADMIN'
              ? repo.listConsentRequests({
                  organizationId: profile.organizationId,
                  requestingHrUid: profile.uid,
                })
              : Promise.resolve([]),
        ]);

        const verifiedOrgMember = membership.verified;
        let visible: Offer[] = [];
        let total = 0;
        const searchFilter = search ? { search, searchFields } : {};

        if (profile.role === 'CANDIDATE') {
          const filters = {
            candidateUid: profile.uid,
            status: statusFilter || undefined,
            ...searchFilter,
          };
          const [offers, count] = await Promise.all([
            repo.listOffers({ ...filters, limit, offset }),
            repo.countOffers(filters),
          ]);
          visible = offers;
          total = count;
        } else if (profile.role === 'PLATFORM_ADMIN') {
          const filters = { status: statusFilter || undefined, ...searchFilter };
          const [offers, count] = await Promise.all([
            repo.listOffers({ ...filters, limit, offset }),
            repo.countOffers(filters),
          ]);
          visible = offers;
          total = count;
        } else if (profile.role === 'HR' || profile.role === 'COMPANY_ADMIN') {
          if (!verifiedOrgMember) {
            visible = [];
          } else {
            const ownOrgFilter = {
              organizationId: profile.organizationId,
              status: statusFilter || undefined,
              ...searchFilter,
            };

            if (search) {
              visible = await repo.listOffers(ownOrgFilter);

              // Include cross-org offers ONLY where active consent exists
              const activeConsentOfferIds = new Set(
                consents
                  .filter((c) => c.requestingHrUid === profile.uid && isConsentActive(c))
                  .map((c) => c.offerId),
              );
              if (activeConsentOfferIds.size > 0) {
                const consentedOffers = await Promise.all(
                  [...activeConsentOfferIds].map((id) => repo.getOfferById(id)),
                );
                const consentedCrossOrg = consentedOffers.filter((offer): offer is Offer =>
                  Boolean(
                    offer &&
                    offer.organizationId !== profile.organizationId &&
                    (!statusFilter || offer.verificationStatus === statusFilter) &&
                    matchesOfferSearch(offer, search, searchFields),
                  ),
                );
                visible = sortOffersNewestFirst([...visible, ...consentedCrossOrg]);
              }
              total = visible.length;
              visible = paginateItems(visible, limit, offset);
            } else {
              const [offers, count] = await Promise.all([
                repo.listOffers({ ...ownOrgFilter, limit, offset }),
                repo.countOffers(ownOrgFilter),
              ]);
              visible = offers;
              total = count;
            }
          }
        } else if (profile.role === 'PLACEMENT_COORDINATOR') {
          if (profile.onboardingState === 'VERIFIED') {
            const filters = { status: statusFilter || undefined, ...searchFilter };
            const [offers, count] = await Promise.all([
              repo.listOffers({ ...filters, limit, offset }),
              repo.countOffers(filters),
            ]);
            visible = offers;
            total = count;
          }
        }

        const paged = visible.map((o) =>
          redactOfferForViewer(
            o,
            profile.uid,
            profile.role,
            verifiedOrgMember ? profile.organizationId : undefined,
            consents,
            undefined,
            verifiedOrgMember,
          ),
        );

        res.json({ offers: paged, total, page, limit });
      } catch (err) {
        next(err);
      }
    },
  );

  app.get(
    '/api/offers/:id',
    authenticate,
    requireProfile,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const offerId = String(req.params.id || '');
        const offer = await repo.getOfferById(offerId);

        if (!offer) {
          res.status(404).json({ error: 'Offer not found.', code: 'NOT_FOUND' });
          return;
        }

        const [membership, consents] = await Promise.all([
          profile.role === 'HR' || profile.role === 'COMPANY_ADMIN'
            ? isVerifiedActiveOrgMember(repo, profile)
            : Promise.resolve({ verified: false, member: null, org: null }),
          repo.listConsentRequests({ offerId: offer.id }),
        ]);

        const verifiedOrgMember = membership.verified;
        const hasActiveConsent =
          verifiedOrgMember &&
          consents.some(
            (c) =>
              c.offerId === offer.id && c.requestingHrUid === profile.uid && isConsentActive(c),
          );
        const hasConsentThread =
          verifiedOrgMember &&
          consents.some((c) => c.offerId === offer.id && c.requestingHrUid === profile.uid);
        const isOwner = offer.candidateUid === profile.uid;
        const isAdmin = profile.role === 'PLATFORM_ADMIN';
        const isSameOrg =
          verifiedOrgMember &&
          Boolean(profile.organizationId && offer.organizationId === profile.organizationId);
        const isCoordinator =
          profile.role === 'PLACEMENT_COORDINATOR' && profile.onboardingState === 'VERIFIED';

        if (
          !isOwner &&
          !isAdmin &&
          !isSameOrg &&
          !hasActiveConsent &&
          !hasConsentThread &&
          !isCoordinator
        ) {
          res.status(403).json({
            error: 'You are not authorized to access this offer.',
            code: 'FORBIDDEN',
          });
          return;
        }

        const redacted = redactOfferForViewer(
          offer,
          profile.uid,
          profile.role,
          verifiedOrgMember ? profile.organizationId : undefined,
          consents,
          undefined,
          verifiedOrgMember,
        );
        const canSeeDocumentMeta = isOwner || isAdmin || isSameOrg;
        const [events, docMeta] = await Promise.all([
          canSeeDocumentMeta ? repo.listVerificationEvents(offer.id) : Promise.resolve([]),
          canSeeDocumentMeta && offer.documentId
            ? repo.getOfferDocumentById(offer.documentId)
            : Promise.resolve(null),
        ]);

        res.json({
          offer: redacted,
          verificationEvents: events,
          document: docMeta
            ? {
                id: docMeta.id,
                originalFileName: docMeta.originalFileName,
                sizeBytes: docMeta.sizeBytes,
                sha256: docMeta.sha256,
                duplicateOfDocumentId: docMeta.duplicateOfDocumentId,
                similarityScore: docMeta.similarityScore,
                createdAt: docMeta.createdAt,
              }
            : null,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.patch(
    '/api/offers/:id/status',
    authenticate,
    requireProfile,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const offerId = String(req.params.id || '');
        const parsed = updateOfferStatusSchema.parse(req.body);

        const membership =
          profile.role === 'HR' || profile.role === 'COMPANY_ADMIN'
            ? await isVerifiedActiveOrgMember(repo, profile)
            : { verified: false };

        const offer = await repo.updateOfferLifecycleStatus({
          offerId,
          nextStatus: parsed.offerStatus,
          actorUid: profile.uid,
          actorRole: profile.role,
          actorOrgId: membership.verified ? profile.organizationId : undefined,
          audit: buildAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: 'OFFER_LIFECYCLE_UPDATED',
            targetEntity: `offer:${offerId}`,
            isDemo: ctx.isDemo,
          }),
        });

        res.json({ offer });
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/offers/:id/verify',
    authenticate,
    requireProfile,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const offerId = String(req.params.id || '');
        const parsed = verifyOfferDecisionSchema.parse(req.body);

        const result = await repo.verifyOfferDecision({
          offerId,
          decision: parsed.decision,
          reason: parsed.reason,
          actor: profile,
          eventId: generateSafeId('vevt'),
          notificationId: generateSafeId('notif'),
          audit: buildAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: 'OFFER_VERIFICATION_DECISION',
            targetEntity: `offer:${offerId}`,
            isDemo: ctx.isDemo,
          }),
        });

        res.json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  app.get(
    '/api/offers/:id/history',
    authenticate,
    requireProfile,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const offerId = String(req.params.id || '');
        const offer = await repo.getOfferById(offerId);
        if (!offer) {
          res.status(404).json({ error: 'Offer not found.', code: 'NOT_FOUND' });
          return;
        }
        const membership =
          profile.role === 'HR' || profile.role === 'COMPANY_ADMIN'
            ? await isVerifiedActiveOrgMember(repo, profile)
            : { verified: false };
        const isAllowed =
          offer.candidateUid === profile.uid ||
          profile.role === 'PLATFORM_ADMIN' ||
          (membership.verified &&
            profile.organizationId &&
            offer.organizationId === profile.organizationId);
        if (!isAllowed) {
          res.status(403).json({ error: 'Access denied to offer history.', code: 'FORBIDDEN' });
          return;
        }
        const [events, logs] = await Promise.all([
          repo.listVerificationEvents(offer.id),
          repo.listAuditLogs({ targetEntity: `offer:${offer.id}` }),
        ]);
        res.json({ verificationEvents: events, auditLogs: logs });
      } catch (err) {
        next(err);
      }
    },
  );

  // Consent-based compensation sharing
  app.get(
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

  app.post(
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

  app.post(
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

  app.post(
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

  app.post(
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

  // Fraud reporting & Investigation workflow
  app.post(
    '/api/fraud/reports',
    authenticate,
    requireProfile,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const parsed = fraudReportSchema.parse(req.body);
        const now = new Date().toISOString();

        const reportId = generateSafeId('fraud');
        const admins = (await repo.listUsers()).filter((u) => u.role === 'PLATFORM_ADMIN');
        const assignedAdminUid = admins[0]?.uid || 'platform_admin_queue';

        const investigationData: Investigation = {
          id: generateSafeId('inv'),
          fraudReportId: reportId,
          assignedAdminUid,
          status: 'UNDER_INVESTIGATION',
          findings: 'Case opened from fraud report submission. Awaiting verified evidence review.',
          isDemo: ctx.isDemo,
          createdAt: now,
          updatedAt: now,
        };

        const report = await repo.createFraudReportWithInvestigation({
          report: {
            id: reportId,
            category: parsed.category,
            relatedOfferId: sanitizeText(parsed.relatedOfferId),
            description: sanitizeText(parsed.description),
            supportingEvidence: parsed.supportingEvidence
              ? sanitizeText(parsed.supportingEvidence)
              : undefined,
            reporterUid: profile.uid,
            reporterName: profile.displayName,
            status: 'REPORT_SUBMITTED',
            isDemo: ctx.isDemo,
            createdAt: now,
            updatedAt: now,
          },
          investigation: investigationData,
          notifications: admins.map((admin) => ({
            id: generateSafeId('notif'),
            recipientUid: admin.uid,
            title: 'New Fraud Report Submitted',
            message: `Category ${parsed.category} reported on ${parsed.relatedOfferId}.`,
            read: false,
            isDemo: ctx.isDemo,
            createdAt: now,
          })),
          audit: buildAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: 'FRAUD_REPORT_SUBMITTED',
            targetEntity: `fraud:${reportId}`,
            metadataSummary: `Category=${parsed.category}, Offer=${parsed.relatedOfferId}`,
            isDemo: ctx.isDemo,
          }),
        });

        res.status(201).json({
          report,
          investigation: investigationData,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  app.get(
    '/api/fraud/reports',
    authenticate,
    requireProfile,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const visible =
          profile.role === 'PLATFORM_ADMIN'
            ? await repo.listFraudReports()
            : await repo.listFraudReports(profile.uid);
        res.json({ reports: visible });
      } catch (err) {
        next(err);
      }
    },
  );

  app.patch(
    '/api/fraud/reports/:id',
    authenticate,
    requireProfile,
    requireRole('PLATFORM_ADMIN'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const parsed = investigationUpdateSchema.parse(req.body);
        const reportId = String(req.params.id || '');

        const result = await repo.updateFraudReportAndInvestigation({
          reportId,
          status: parsed.status,
          findings: sanitizeText(parsed.findings),
          audit: buildAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: 'INVESTIGATION_UPDATED',
            targetEntity: `fraud:${reportId}`,
            metadataSummary: `Status=${parsed.status}`,
            isDemo: ctx.isDemo,
          }),
        });

        if (!result) {
          res.status(404).json({ error: 'Fraud report not found.', code: 'NOT_FOUND' });
          return;
        }
        res.json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  // Admin investigations & evidence
  app.get(
    '/api/investigations',
    authenticate,
    requireProfile,
    requireRole('PLATFORM_ADMIN'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const repo = repoFor(req.authContext!);
        const bundle = await repo.listInvestigationsBundle();
        res.json(bundle);
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/investigations/:id/evidence',
    authenticate,
    requireProfile,
    upload.single('file'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const invId = String(req.params.id || '');

        const bundle = await repo.listInvestigationsBundle();
        const investigation = bundle.investigations.find((i) => i.id === invId);
        if (!investigation) {
          res.status(404).json({ error: 'Investigation not found.', code: 'NOT_FOUND' });
          return;
        }
        const linkedReport = bundle.fraudReports.find((r) => r.id === investigation.fraudReportId);
        const isReporter = linkedReport?.reporterUid === profile.uid;
        if (profile.role !== 'PLATFORM_ADMIN' && !isReporter) {
          res.status(403).json({
            error:
              'Only Platform Admins or the fraud report submitter can attach investigation evidence.',
            code: 'FORBIDDEN',
          });
          return;
        }

        const parsed = evidenceRecordSchema.parse(req.body);
        const evId = generateSafeId('ev');

        let attachmentSha256: string | undefined;
        let attachmentStorageKey: string | undefined;
        let attachmentFileName: string | undefined;
        let attachmentSizeBytes: number | undefined;

        if (req.file) {
          if (!req.file.buffer || req.file.buffer.length === 0) {
            res.status(400).json({ error: 'Uploaded evidence file is empty.', code: 'EMPTY_FILE' });
            return;
          }
          const cleanName = sanitizeText(req.file.originalname || 'evidence.bin').slice(0, 180);
          const extMatch = cleanName.match(/\.[a-zA-Z0-9]{1,8}$/);
          const safeExt = extMatch ? extMatch[0].toLowerCase() : '.bin';
          attachmentSha256 = sha256Hex(req.file.buffer);
          attachmentStorageKey = `${generateSafeId('evfile')}${safeExt}`;
          attachmentFileName = cleanName;
          attachmentSizeBytes = req.file.size;
          await storage.putPrivateObject(attachmentStorageKey, req.file.buffer);
        }

        const ev = await repo.addEvidenceRecord({
          evidence: {
            id: evId,
            investigationId: invId,
            submittedByUid: profile.uid,
            evidenceType: sanitizeText(parsed.evidenceType),
            summary: sanitizeText(parsed.summary),
            attachmentSha256,
            attachmentStorageKey,
            attachmentFileName,
            attachmentSizeBytes,
            verifiedByAdmin: false,
            isDemo: ctx.isDemo,
            createdAt: new Date().toISOString(),
          },
          audit: buildAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: 'EVIDENCE_RECORD_ADDED',
            targetEntity: `investigation:${invId}`,
            metadataSummary: `Evidence=${evId}, Verified=false, HasFile=${Boolean(req.file)}${attachmentSha256 ? `, SHA256=${attachmentSha256.slice(0, 16)}...` : ''}`,
            isDemo: ctx.isDemo,
          }),
        });

        if (!ev) {
          res.status(404).json({ error: 'Investigation not found.', code: 'NOT_FOUND' });
          return;
        }
        res.status(201).json({ evidenceRecord: ev });
      } catch (err) {
        next(err);
      }
    },
  );

  // Private evidence file download (Platform Admin only)
  app.get(
    '/api/evidence/:id/download',
    authenticate,
    requireProfile,
    requireRole('PLATFORM_ADMIN'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const evidenceId = String(req.params.id || '');
        const bundle = await repo.listInvestigationsBundle();
        const evidence = bundle.evidenceRecords.find((e) => e.id === evidenceId);
        if (!evidence || !evidence.attachmentStorageKey) {
          res.status(404).json({ error: 'Evidence attachment not found.', code: 'NOT_FOUND' });
          return;
        }
        const fileBytes = await storage.getPrivateObject(evidence.attachmentStorageKey);
        if (!fileBytes) {
          res
            .status(404)
            .json({ error: 'Evidence file missing in private vault.', code: 'FILE_MISSING' });
          return;
        }
        await repo.appendAuditLog(
          buildAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: 'EVIDENCE_DOWNLOADED',
            targetEntity: `evidence:${evidenceId}`,
            isDemo: ctx.isDemo,
          }),
        );
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${(evidence.attachmentFileName || 'evidence.bin').replace(/"/g, '')}"`,
        );
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'no-store');
        res.send(fileBytes);
      } catch (err) {
        next(err);
      }
    },
  );

  // Separate admin evidence verification step (submitter cannot self-verify)
  app.post(
    '/api/evidence/:id/verify',
    authenticate,
    requireProfile,
    requireRole('PLATFORM_ADMIN'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const evidenceId = String(req.params.id || '');
        const bundle = await repo.listInvestigationsBundle();
        const evidence = bundle.evidenceRecords.find((e) => e.id === evidenceId);
        if (!evidence) {
          res.status(404).json({ error: 'Evidence record not found.', code: 'NOT_FOUND' });
          return;
        }
        if (evidence.submittedByUid === profile.uid) {
          res.status(403).json({
            error:
              'The submitter of evidence cannot verify their own submission. A separate admin must verify.',
            code: 'SELF_VERIFICATION_BLOCKED',
          });
          return;
        }
        if (evidence.verifiedByAdmin) {
          res.status(400).json({
            error: 'This evidence record has already been verified.',
            code: 'ALREADY_VERIFIED',
          });
          return;
        }
        const now = new Date().toISOString();
        const updatedEvidence = {
          ...evidence,
          verifiedByAdmin: true,
          verifiedByAdminUid: profile.uid,
          verifiedAt: now,
        };
        await repo.addEvidenceRecord({
          evidence: updatedEvidence,
          audit: buildAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: 'EVIDENCE_VERIFIED',
            targetEntity: `evidence:${evidenceId}`,
            metadataSummary: `Investigation=${evidence.investigationId}, Verifier=${profile.uid}`,
            isDemo: ctx.isDemo,
          }),
        });
        res.json({ evidenceRecord: updatedEvidence });
      } catch (err) {
        next(err);
      }
    },
  );

  // Blacklist (strictly restricted — never public!)
  app.get(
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

  app.post(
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

  // Appeals
  app.get(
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

  app.post(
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

  app.patch(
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

  // Organizations & Members
  app.get(
    '/api/organizations',
    authenticate,
    requireProfile,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const orgs = await repo.listOrganizations();
        const visible =
          profile.role === 'PLATFORM_ADMIN'
            ? orgs
            : orgs.filter(
                (o) =>
                  o.verificationStatus === 'VERIFIED' ||
                  o.id === profile.organizationId ||
                  o.adminUid === profile.uid,
              );
        res.json({ organizations: visible });
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/organizations',
    authenticate,
    requireProfile,
    requireRole('COMPANY_ADMIN', 'PLATFORM_ADMIN'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const parsed = organizationCreateSchema.parse(req.body);
        const now = new Date().toISOString();
        const orgId = generateSafeId('org');

        const orgPayload: Organization = {
          id: orgId,
          name: sanitizeText(parsed.name),
          domain: sanitizeText(parsed.domain),
          registrationNumber: sanitizeText(parsed.registrationNumber),
          industry: sanitizeText(parsed.industry),
          headquarters: sanitizeText(parsed.headquarters),
          verificationStatus: 'PENDING',
          adminUid: profile.uid,
          verificationDocSummary: sanitizeText(parsed.verificationDocSummary),
          isDemo: ctx.isDemo,
          createdAt: now,
          updatedAt: now,
        };

        const adminMember: OrganizationMember = {
          id: `${orgId}_${profile.uid}`,
          organizationId: orgId,
          userUid: profile.uid,
          userName: profile.displayName,
          userEmail: profile.email,
          memberRole: 'COMPANY_ADMIN',
          canVerifyOffers: true,
          canIssueOffers: true,
          status: profile.onboardingState === 'VERIFIED' ? 'ACTIVE' : 'PENDING',
          isDemo: ctx.isDemo,
          createdAt: now,
          updatedAt: now,
        };

        const result = await repo.upsertOrganization({
          adminUid: profile.uid,
          canUpdateExisting: profile.role === 'COMPANY_ADMIN' && Boolean(profile.organizationId),
          existingOrgId: profile.organizationId,
          orgPayload,
          adminMember,
          audit: buildAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: 'ORGANIZATION_VERIFICATION_SUBMITTED',
            targetEntity: `org:${profile.organizationId || orgId}`,
            isDemo: ctx.isDemo,
          }),
        });

        res.status(result.updated ? 200 : 201).json({ organization: result.organization });
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/organizations/:id/verify',
    authenticate,
    requireProfile,
    requireRole('PLATFORM_ADMIN'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const orgId = String(req.params.id || '');
        const decision = req.body?.decision;
        if (!['VERIFIED', 'REJECTED', 'SUSPENDED', 'UNDER_REVIEW'].includes(decision)) {
          res.status(400).json({ error: 'Invalid verification decision.', code: 'INVALID_INPUT' });
          return;
        }

        const organization = await repo.verifyOrganizationDecision({
          orgId,
          decision,
          audit: buildAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: 'ORGANIZATION_VERIFICATION_DECISION',
            targetEntity: `org:${orgId}`,
            metadataSummary: `Decision=${decision}`,
            isDemo: ctx.isDemo,
          }),
        });

        if (!organization) {
          res.status(404).json({ error: 'Organization not found.', code: 'NOT_FOUND' });
          return;
        }
        res.json({ organization });
      } catch (err) {
        next(err);
      }
    },
  );

  app.get(
    '/api/organizations/members',
    authenticate,
    requireProfile,
    requireRole('COMPANY_ADMIN', 'HR', 'PLATFORM_ADMIN'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;

        if (profile.role === 'PLATFORM_ADMIN') {
          const all = await repo.listOrgMembers();
          res.json({ members: all });
          return;
        }

        const membership = await isVerifiedActiveOrgMember(repo, profile);
        const orgMembers = profile.organizationId
          ? await repo.listOrgMembers(profile.organizationId)
          : [];
        const visible = membership.verified
          ? orgMembers
          : orgMembers.filter((m) => m.userUid === profile.uid);
        res.json({ members: visible });
      } catch (err) {
        next(err);
      }
    },
  );

  app.post(
    '/api/organizations/members',
    authenticate,
    requireProfile,
    requireRole('COMPANY_ADMIN', 'PLATFORM_ADMIN'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const parsed = orgMemberSchema.parse(req.body);

        if (profile.role !== 'PLATFORM_ADMIN') {
          const membership = await isVerifiedActiveOrgMember(repo, profile);
          if (!membership.verified) {
            res.status(403).json({
              error: 'Organization must be verified before adding authorized HR staff.',
              code: 'ORG_UNVERIFIED',
            });
            return;
          }
        }

        const targetOrgId =
          profile.role === 'PLATFORM_ADMIN' && typeof req.body.organizationId === 'string'
            ? req.body.organizationId
            : profile.organizationId;

        if (!targetOrgId) {
          res.status(400).json({ error: 'Organization ID required.', code: 'ORG_REQUIRED' });
          return;
        }

        const member = await repo.upsertOrgMember({
          organizationId: targetOrgId,
          userEmail: sanitizeText(parsed.userEmail).toLowerCase(),
          displayName: sanitizeText(parsed.displayName),
          memberRole: parsed.memberRole,
          canVerifyOffers: parsed.canVerifyOffers,
          canIssueOffers: parsed.canIssueOffers,
          fallbackUid: generateSafeId('hr'),
          audit: buildAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: 'ORG_MEMBER_ADDED',
            targetEntity: `orgMember:${targetOrgId}`,
            metadataSummary: `Email=${parsed.userEmail}, Role=${parsed.memberRole}`,
            isDemo: ctx.isDemo,
          }),
        });

        res.status(201).json({ member });
      } catch (err) {
        next(err);
      }
    },
  );

  app.patch(
    '/api/organizations/members/:id',
    authenticate,
    requireProfile,
    requireRole('COMPANY_ADMIN', 'PLATFORM_ADMIN'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const repo = repoFor(ctx);
        const profile = ctx.profile!;
        const memberId = String(req.params.id || '');

        if (profile.role !== 'PLATFORM_ADMIN') {
          const membership = await isVerifiedActiveOrgMember(repo, profile);
          if (!membership.verified) {
            res.status(403).json({
              error: 'Organization must be verified before updating member permissions.',
              code: 'ORG_UNVERIFIED',
            });
            return;
          }
        }

        const existing = await repo.getOrgMemberById(memberId);
        if (!existing) {
          res.status(404).json({ error: 'Organization member not found.', code: 'NOT_FOUND' });
          return;
        }
        if (
          profile.role !== 'PLATFORM_ADMIN' &&
          existing.organizationId !== profile.organizationId
        ) {
          res.status(403).json({
            error: 'Cannot modify members of another organization.',
            code: 'FORBIDDEN',
          });
          return;
        }

        const updated = await repo.updateOrgMember({
          memberId,
          patch: {
            canVerifyOffers:
              typeof req.body?.canVerifyOffers === 'boolean' ? req.body.canVerifyOffers : undefined,
            canIssueOffers:
              typeof req.body?.canIssueOffers === 'boolean' ? req.body.canIssueOffers : undefined,
            status: ['ACTIVE', 'REVOKED', 'PENDING'].includes(req.body?.status)
              ? req.body.status
              : undefined,
          },
          audit: buildAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: 'ORG_MEMBER_UPDATED',
            targetEntity: `orgMember:${memberId}`,
            isDemo: ctx.isDemo,
          }),
        });

        res.json({ member: updated });
      } catch (err) {
        next(err);
      }
    },
  );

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

        interface GuidanceItem {
          title: string;
          detail: string;
          priority: 'high' | 'medium' | 'info';
          actionLabel?: string;
          actionTo?: string;
        }

        const items: GuidanceItem[] = [];
        let summary = '';
        const currentTime = Date.now();
        const stalePendingBefore = currentTime - 7 * 24 * 60 * 60 * 1000;
        const expiringSoonAt = currentTime + 48 * 60 * 60 * 1000;

        if (profile.role === 'CANDIDATE') {
          const [offers, consents] = await Promise.all([
            repo.listOffers({ candidateUid: profile.uid }),
            repo.listConsentRequests({ candidateUid: profile.uid }),
          ]);
          const pendingOffers = offers.filter(
            (o) => o.verificationStatus === 'PENDING' || o.verificationStatus === 'UNDER_REVIEW',
          );
          const verifiedOffers = offers.filter((o) => o.verificationStatus === 'VERIFIED');
          const flaggedDuplicates = offers.filter((o) => o.duplicateFlag);
          const pendingConsents = consents.filter((c) => c.status === 'PENDING');
          const stalePendingOffers = pendingOffers.filter(
            (offer) => Date.parse(offer.createdAt) < stalePendingBefore,
          );
          const expiringConsents = consents.filter(
            (consent) =>
              isConsentActive(consent) && Date.parse(consent.expiresAt) <= expiringSoonAt,
          );

          summary = `You have ${offers.length} offer(s): ${verifiedOffers.length} verified, ${pendingOffers.length} awaiting verification, and ${pendingConsents.length} pending compensation consent request(s).`;

          if (offers.length === 0) {
            items.push({
              title: 'Upload your first offer letter',
              detail:
                'Submit a PDF offer letter to generate a SHA-256 fingerprint, run duplicate checks, and start 5-stage verification.',
              priority: 'high',
              actionLabel: 'Upload Offer',
              actionTo: '/offers/upload',
            });
          }
          if (pendingConsents.length > 0) {
            items.push({
              title: `${pendingConsents.length} compensation access request(s) pending`,
              detail:
                'External HR teams cannot view your compensation until you explicitly approve time-limited consent. You can revoke access at any time.',
              priority: 'high',
              actionLabel: 'Review Consent',
              actionTo: '/consent',
            });
          }
          if (flaggedDuplicates.length > 0) {
            items.push({
              title: 'Duplicate document fingerprint detected',
              detail: `${flaggedDuplicates.length} offer(s) matched an existing SHA-256 hash. Ensure you have not submitted the same letter twice.`,
              priority: 'medium',
              actionLabel: 'View Offers',
              actionTo: '/dashboard/candidate',
            });
          }
          if (pendingOffers.length > 0) {
            items.push({
              title: 'Verification in progress',
              detail: `${pendingOffers.length} offer(s) are awaiting issuing-company HR verification. You can track lifecycle status separately.`,
              priority: 'info',
              actionLabel: 'Track Progress',
              actionTo: '/dashboard/candidate',
            });
          }
          if (stalePendingOffers.length > 0) {
            items.push({
              title: `${stalePendingOffers.length} offer(s) awaiting verification for over 7 days`,
              detail: 'These pending offers may need follow-up with the issuing organization.',
              priority: 'high',
              actionLabel: 'Review Offers',
              actionTo: '/dashboard/candidate',
            });
          }
          if (expiringConsents.length > 0) {
            items.push({
              title: `${expiringConsents.length} compensation consent(s) expiring soon`,
              detail:
                'Review active compensation access grants that expire within the next 48 hours.',
              priority: 'medium',
              actionLabel: 'Manage Consent',
              actionTo: '/consent',
            });
          }
        } else if (profile.role === 'HR') {
          const [membership, consents] = await Promise.all([
            isVerifiedActiveOrgMember(repo, profile),
            repo.listConsentRequests({
              organizationId: profile.organizationId,
              requestingHrUid: profile.uid,
            }),
          ]);
          const activeConsents = consents.filter((c) => isConsentActive(c));
          const pendingConsents = consents.filter((c) => c.status === 'PENDING');
          const orgOffers =
            membership.verified && profile.organizationId
              ? await repo.listOffers({ organizationId: profile.organizationId })
              : [];
          const awaitingVerification = orgOffers.filter(
            (o) => o.verificationStatus === 'PENDING' || o.verificationStatus === 'UNDER_REVIEW',
          );
          const stalePendingOffers = awaitingVerification.filter(
            (offer) => Date.parse(offer.createdAt) < stalePendingBefore,
          );
          const expiringConsents = activeConsents.filter(
            (consent) => Date.parse(consent.expiresAt) <= expiringSoonAt,
          );

          if (!membership.verified) {
            summary =
              'Your organization membership is pending verification. Cross-company compensation and official issuance are restricted until verified.';
            items.push({
              title: 'Organization verification required',
              detail:
                'Ask your Company Admin or Platform Admin to verify your organization and activate your HR permissions.',
              priority: 'high',
              actionLabel: 'HR Workspace',
              actionTo: '/dashboard/hr',
            });
          } else {
            summary = `Verified HR for ${membership.org?.name || 'your organization'}: ${awaitingVerification.length} org offer(s) awaiting verification, ${activeConsents.length} active candidate consent(s).`;
            if (awaitingVerification.length > 0) {
              items.push({
                title: `${awaitingVerification.length} organization offer(s) awaiting review`,
                detail:
                  'Verify or reject offers issued under your organization after checking candidate details and SHA-256 document integrity.',
                priority: 'high',
                actionLabel: 'Review Offers',
                actionTo: '/dashboard/hr',
              });
            }
            items.push({
              title: 'Consent-gated compensation policy',
              detail: `You have ${activeConsents.length} active and ${pendingConsents.length} pending consent request(s). Cross-company compensation remains redacted without active candidate approval.`,
              priority: 'info',
              actionLabel: 'Manage Consent',
              actionTo: '/consent',
            });
            if (stalePendingOffers.length > 0) {
              items.push({
                title: `${stalePendingOffers.length} offer(s) awaiting review for over 7 days`,
                detail: 'Prioritize older pending verification work to prevent avoidable delays.',
                priority: 'high',
                actionLabel: 'Review Offers',
                actionTo: '/dashboard/hr',
              });
            }
            if (expiringConsents.length > 0) {
              items.push({
                title: `${expiringConsents.length} consent(s) expiring soon`,
                detail:
                  'Compensation access ends automatically when these candidate-approved grants expire.',
                priority: 'medium',
                actionLabel: 'Manage Consent',
                actionTo: '/consent',
              });
            }
          }
        } else if (profile.role === 'COMPANY_ADMIN') {
          const membership = await isVerifiedActiveOrgMember(repo, profile);
          const orgOffers =
            membership.verified && profile.organizationId
              ? await repo.listOffers({ organizationId: profile.organizationId })
              : [];
          const awaitingVerification = orgOffers.filter(
            (o) => o.verificationStatus === 'PENDING' || o.verificationStatus === 'UNDER_REVIEW',
          );

          if (!membership.verified) {
            summary =
              'Your company verification is pending. Complete organization verification to authorize HR staff and verify offers.';
            items.push({
              title: 'Complete organization verification',
              detail:
                'Submit your corporate domain and registration details for Platform Admin review.',
              priority: 'high',
              actionLabel: 'Org Verification',
              actionTo: '/organization/verification',
            });
          } else {
            summary = `${membership.org?.name || 'Organization'} is verified: ${orgOffers.length} total offer(s), ${awaitingVerification.length} awaiting verification.`;
            if (awaitingVerification.length > 0) {
              items.push({
                title: `${awaitingVerification.length} offer(s) awaiting verification`,
                detail: 'Review pending candidate-submitted offers claiming your organization.',
                priority: 'high',
                actionLabel: 'Company Workspace',
                actionTo: '/dashboard/company',
              });
            }
            items.push({
              title: 'Manage authorized HR staff',
              detail:
                'Audit active HR permissions (canVerifyOffers / canIssueOffers) in your organization workspace.',
              priority: 'info',
              actionLabel: 'Manage Team',
              actionTo: '/dashboard/company',
            });
          }
        } else if (profile.role === 'PLACEMENT_COORDINATOR') {
          const inputs = await getCachedAnalyticsInputs(repo);
          const overview = computeAnalyticsOverview(inputs);
          summary = `Cohort overview: ${overview.totalVerifiedOffers} verified of ${overview.totalSubmittedOffers} submitted offers across ${overview.verifiedCompanies} verified companies.`;
          items.push({
            title: 'Privacy-preserving cohort analytics',
            detail:
              'Individual candidate identities and small cohorts (n < 3) are automatically suppressed to protect compensation privacy.',
            priority: 'info',
            actionLabel: 'View Analytics',
            actionTo: '/analytics',
          });
          if (overview.pendingVerification > 0) {
            items.push({
              title: `${overview.pendingVerification} offer(s) pending verification`,
              detail: 'Monitor overall verification turnaround times on your Placement Overview.',
              priority: 'medium',
              actionLabel: 'Placement Overview',
              actionTo: '/dashboard/coordinator',
            });
          }
        } else if (profile.role === 'PLATFORM_ADMIN') {
          const [stats, bundle] = await Promise.all([
            repo.getAdminOverviewStats(),
            repo.listInvestigationsBundle(),
          ]);
          const unverifiedEvidence = bundle.evidenceRecords.filter((e) => !e.verifiedByAdmin);
          summary = `Governance queue: ${stats.openFraudReports} open fraud report(s), ${unverifiedEvidence.length} unverified evidence item(s), ${stats.pendingOrgVerifications} pending org(s), ${stats.pendingAppeals} pending appeal(s).`;

          if (unverifiedEvidence.length > 0) {
            items.push({
              title: `${unverifiedEvidence.length} evidence item(s) require independent verification`,
              detail:
                'Blacklist decisions require independently verified evidence with a SHA-256 attachment or forensic log. Self-verification is blocked.',
              priority: 'high',
              actionLabel: 'Investigations',
              actionTo: '/investigations',
            });
          }
          if (stats.pendingOrgVerifications > 0) {
            items.push({
              title: `${stats.pendingOrgVerifications} organization(s) awaiting verification`,
              detail:
                'Verify corporate domain and registration details before granting HR issuance privileges.',
              priority: 'high',
              actionLabel: 'Verify Orgs',
              actionTo: '/organization/verification',
            });
          }
          if (stats.pendingAppeals > 0) {
            items.push({
              title: `${stats.pendingAppeals} appeal(s) awaiting adjudication`,
              detail:
                'Review appellant statements and supporting evidence before upholding or denying.',
              priority: 'medium',
              actionLabel: 'Review Appeals',
              actionTo: '/appeals',
            });
          }
        }

        const priorityRank = { high: 0, medium: 1, info: 2 };
        items.sort((a, b) => priorityRank[a.priority] - priorityRank[b.priority]);

        res.json({
          role: profile.role,
          summary,
          advisoryNotice,
          items,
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
        const offers = await repo.listOffers();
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
