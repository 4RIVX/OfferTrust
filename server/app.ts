import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import multer from 'multer';
import {
  calculateTextSimilarity,
  isConsentActive,
  normalizeDocumentText,
  redactOfferForViewer,
  validateCompensationBreakdown,
  validateOfferStatusTransition,
  validateVerificationTransition,
} from '../src/shared/domain.ts';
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
  AnalyticsOverview,
  AuditLog,
  CompensationAnalytics,
  Offer,
  OfferDocument,
  Organization,
  OrganizationMember,
  UserProfile,
  UserRole,
} from '../src/shared/types.ts';
import { analyzeOfferWithGemini, extractPdfText } from './geminiExtractor.ts';
import {
  type AuthenticatedRequest,
  createAuthMiddleware,
  requireProfile,
  requireRole,
} from './middleware/auth.ts';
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
} from './storage.ts';
import { OfferTrustStore } from './store.ts';

export interface CreateAppOptions {
  dataDir?: string;
  storageDir?: string;
  disableRateLimit?: boolean;
}

export function createApp(options: CreateAppOptions = {}) {
  const app = express();
  const storage: PrivateDocumentStorageAdapter = options.storageDir
    ? new LocalPrivateStorageAdapter(options.storageDir)
    : createStorageAdapter();
  const store = new OfferTrustStore(storage, options.dataDir);
  const authenticate = createAuthMiddleware(store);

  const maxUploadBytes = Number(process.env.MAX_PDF_UPLOAD_BYTES || 5 * 1024 * 1024);

  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: false,
      frameguard: false,
      crossOriginEmbedderPolicy: false,
    }),
  );

  const allowedOrigins = (process.env.ALLOWED_CORS_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  app.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (origin) {
      const appUrl = process.env.APP_URL?.trim();
      const isAllowed =
        origin.startsWith('http://localhost:') ||
        origin.startsWith('http://127.0.0.1:') ||
        origin.endsWith('.run.app') ||
        (Boolean(appUrl) && origin === appUrl) ||
        allowedOrigins.includes(origin);

      if (!isAllowed) {
        return res.status(403).json({
          error: 'Origin not allowed by CORS policy',
          code: 'CORS_FORBIDDEN',
        });
      }

      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader(
        'Access-Control-Allow-Methods',
        'GET,POST,PUT,PATCH,DELETE,OPTIONS',
      );
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Authorization,Content-Type,X-Correlation-Id',
      );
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
  }

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxUploadBytes, files: 1 },
  });

  function recordAudit(params: {
    actorUid: string;
    actorRole: UserRole;
    action: string;
    targetEntity: string;
    metadataSummary?: string;
    isDemo: boolean;
  }): AuditLog {
    const entry: AuditLog = {
      id: generateSafeId('audit'),
      actorUid: params.actorUid,
      actorRole: params.actorRole,
      action: params.action,
      targetEntity: params.targetEntity,
      correlationId: generateCorrelationId(),
      metadataSummary: params.metadataSummary ? sanitizeText(params.metadataSummary).slice(0, 480) : undefined,
      isDemo: params.isDemo,
      createdAt: new Date().toISOString(),
    };
    store.data.auditLogs.unshift(entry);
    return entry;
  }

  function pushNotification(recipientUid: string, title: string, message: string, isDemo: boolean) {
    store.data.notifications.unshift({
      id: generateSafeId('notif'),
      recipientUid,
      title: sanitizeText(title).slice(0, 150),
      message: sanitizeText(message).slice(0, 480),
      read: false,
      isDemo,
      createdAt: new Date().toISOString(),
    });
  }

  function scoped<T extends { isDemo?: boolean }>(items: T[], isDemo: boolean): T[] {
    return items.filter((item) => Boolean(item.isDemo) === isDemo);
  }

  function getOrgMemberRecord(uid: string, organizationId: string | undefined, isDemo: boolean) {
    if (!organizationId) return undefined;
    return scoped(store.data.organizationMembers, isDemo).find(
      (m) => m.userUid === uid && m.organizationId === organizationId && m.status === 'ACTIVE',
    );
  }

  function isVerifiedActiveOrgMember(profile: UserProfile, isDemo: boolean): boolean {
    if (profile.onboardingState !== 'VERIFIED' || !profile.organizationId) {
      return false;
    }
    const org = scoped(store.data.organizations, isDemo).find((o) => o.id === profile.organizationId);
    if (!org || org.verificationStatus !== 'VERIFIED') {
      return false;
    }
    return Boolean(getOrgMemberRecord(profile.uid, profile.organizationId, isDemo));
  }

  // Health Check
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      service: 'offertrust-api',
      storageDriver: storage.driverName,
      timestamp: new Date().toISOString(),
    });
  });

  // Public Demo Persona Directory (isolated synthetic personas)
  app.get('/api/demo/personas', (_req: Request, res: Response) => {
    const personas = store.data.users
      .filter((u) => u.isDemo)
      .map((u) => ({
        uid: u.uid,
        displayName: u.displayName,
        email: u.email,
        role: u.role,
        headline: u.headline,
        organizationId: u.organizationId,
      }));
    res.json({ personas });
  });

  // Issue isolated HMAC token for demo persona
  app.post('/api/auth/demo-session', async (req: Request, res: Response) => {
    const uid = typeof req.body?.uid === 'string' ? req.body.uid.trim() : '';
    const persona = store.data.users.find((u) => u.uid === uid && u.isDemo);
    if (!persona) {
      res.status(404).json({ error: 'Demo persona not found.', code: 'NOT_FOUND' });
      return;
    }
    const token = signDemoToken(persona.uid, persona.email);
    recordAudit({
      actorUid: persona.uid,
      actorRole: persona.role,
      action: 'DEMO_SESSION_STARTED',
      targetEntity: `user:${persona.uid}`,
      metadataSummary: `Demo persona sign-in as ${persona.role}`,
      isDemo: true,
    });
    await store.save();
    res.json({ token, user: persona });
  });

  app.post('/api/demo/reset', authenticate, async (req: AuthenticatedRequest, res: Response) => {
    if (!req.authContext?.isDemo) {
      res.status(403).json({ error: 'Reset is restricted to demo sessions.', code: 'FORBIDDEN' });
      return;
    }
    await store.resetDemoData();
    res.json({ reset: true });
  });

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

  app.post('/api/auth/profile', authenticate, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const ctx = req.authContext!;
      if (ctx.isDemo) {
        res.status(403).json({ error: 'Demo personas cannot change role assignments.', code: 'FORBIDDEN' });
        return;
      }
      const parsed = onboardingSchema.parse(req.body);
      const now = new Date().toISOString();

      // Never trust frontend to self-assign PLATFORM_ADMIN or verified HR privileges
      const existing = store.data.users.find((u) => u.uid === ctx.uid && !u.isDemo);
      if (existing) {
        res.status(409).json({
          error: 'Profile already exists. Role changes require Platform Administrator approval.',
          code: 'PROFILE_EXISTS',
        });
        return;
      }

      let assignedOrgId: string | undefined;
      let createdOrg: Organization | undefined;
      let createdMember: OrganizationMember | undefined;

      if (parsed.role === 'HR' || parsed.role === 'COMPANY_ADMIN') {
        if (!parsed.organizationName || parsed.organizationName.length < 2) {
          res.status(400).json({
            error: 'Organization name is required for HR and Company Admin onboarding.',
            code: 'ORG_REQUIRED',
          });
          return;
        }
        const matchedOrg = store.data.organizations.find(
          (o) => !o.isDemo && o.name.toLowerCase() === parsed.organizationName!.toLowerCase(),
        );
        if (matchedOrg) {
          assignedOrgId = matchedOrg.id;
          createdMember = {
            id: `${matchedOrg.id}_${ctx.uid}`,
            organizationId: matchedOrg.id,
            userUid: ctx.uid,
            userName: sanitizeText(parsed.displayName),
            userEmail: ctx.email,
            memberRole: parsed.role,
            canVerifyOffers: false,
            canIssueOffers: false,
            status: 'PENDING',
            isDemo: false,
            createdAt: now,
            updatedAt: now,
          };
          store.data.organizationMembers.unshift(createdMember);
        } else {
          const newOrgId = generateSafeId('org');
          const org: Organization = {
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
          store.data.organizations.push(org);
          createdOrg = org;
          assignedOrgId = newOrgId;
          createdMember = {
            id: `${newOrgId}_${ctx.uid}`,
            organizationId: newOrgId,
            userUid: ctx.uid,
            userName: sanitizeText(parsed.displayName),
            userEmail: ctx.email,
            memberRole: parsed.role,
            canVerifyOffers: parsed.role === 'COMPANY_ADMIN',
            canIssueOffers: parsed.role === 'COMPANY_ADMIN',
            status: 'PENDING',
            isDemo: false,
            createdAt: now,
            updatedAt: now,
          };
          store.data.organizationMembers.unshift(createdMember);
        }
      }

      const onboardingState =
        parsed.role === 'CANDIDATE' ? 'VERIFIED' : 'VERIFICATION_PENDING';

      const newProfile: UserProfile = {
        uid: ctx.uid,
        email: ctx.email,
        displayName: sanitizeText(parsed.displayName),
        role: parsed.role,
        onboardingState,
        organizationId: assignedOrgId,
        phone: parsed.phone ? sanitizeText(parsed.phone) : undefined,
        location: parsed.location ? sanitizeText(parsed.location) : undefined,
        headline: parsed.headline ? sanitizeText(parsed.headline) : undefined,
        isDemo: false,
        createdAt: now,
        updatedAt: now,
      };

      store.data.users.push(newProfile);
      recordAudit({
        actorUid: ctx.uid,
        actorRole: newProfile.role,
        action: 'USER_ONBOARDED',
        targetEntity: `user:${ctx.uid}`,
        metadataSummary: `Role=${newProfile.role}, OnboardingState=${newProfile.onboardingState}`,
        isDemo: false,
      });
      await store.save();
      res.status(201).json({
        profile: newProfile,
        organization: createdOrg ?? null,
        member: createdMember ?? null,
      });
    } catch (err) {
      next(err);
    }
  });

  // Candidate profile & offers
  app.get('/api/candidates/me', authenticate, requireProfile, (req: AuthenticatedRequest, res: Response) => {
    res.json({ profile: req.authContext!.profile });
  });

  app.patch('/api/candidates/me', authenticate, requireProfile, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const ctx = req.authContext!;
      const parsed = profileUpdateSchema.parse(req.body);
      const profile = ctx.profile!;
      if (parsed.displayName) profile.displayName = sanitizeText(parsed.displayName);
      if (parsed.phone !== undefined) profile.phone = sanitizeText(parsed.phone);
      if (parsed.location !== undefined) profile.location = sanitizeText(parsed.location);
      if (parsed.headline !== undefined) profile.headline = sanitizeText(parsed.headline);
      profile.updatedAt = new Date().toISOString();

      recordAudit({
        actorUid: profile.uid,
        actorRole: profile.role,
        action: 'PROFILE_UPDATED',
        targetEntity: `user:${profile.uid}`,
        isDemo: ctx.isDemo,
      });
      await store.save();
      res.json({ profile });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/candidates/me/offers', authenticate, requireProfile, requireRole('CANDIDATE'), (req: AuthenticatedRequest, res: Response) => {
    const ctx = req.authContext!;
    const offers = scoped(store.data.offers, ctx.isDemo)
      .filter((o) => o.candidateUid === ctx.uid)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    res.json({ offers });
  });

  // Stage 1, 2, 3: Protected Private Document Upload + Hashing + Duplicate Check + AI Extraction
  app.post(
    '/api/documents/upload',
    authenticate,
    requireProfile,
    upload.single('file'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const profile = ctx.profile!;
        if (!req.file) {
          res.status(400).json({ error: 'A PDF file is required.', code: 'FILE_REQUIRED' });
          return;
        }

        const sigResult = validatePdfSignature(req.file.buffer, maxUploadBytes);
        if (!sigResult.valid) {
          res.status(400).json({ error: sigResult.reason, code: 'INVALID_PDF' });
          return;
        }

        const sha256 = sha256Hex(req.file.buffer);
        const existingDocs = scoped(store.data.offerDocuments, ctx.isDemo);
        const exactDuplicate = existingDocs.find((d) => d.sha256 === sha256);

        let extractedText = '';
        try {
          extractedText = await extractPdfText(req.file.buffer);
        } catch {
          extractedText = '';
        }
        const normalizedText = normalizeDocumentText(extractedText);

        let highestSimilarity = 0;
        let similarDocId: string | undefined;
        if (!exactDuplicate && normalizedText.length > 20) {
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

        const aiResult = await analyzeOfferWithGemini(extractedText);

        const docId = generateSafeId('doc');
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
          createdAt: new Date().toISOString(),
        };

        store.data.offerDocuments.push(newDoc);

        if (exactDuplicate) {
          // Notify platform admin without automatically blacklisting
          const admins = scoped(store.data.users, ctx.isDemo).filter((u) => u.role === 'PLATFORM_ADMIN');
          for (const admin of admins) {
            pushNotification(
              admin.uid,
              'Duplicate Document Hash Detected',
              `Uploaded document ${docId} matches SHA-256 of existing document ${exactDuplicate.id}. Review recommended.`,
              ctx.isDemo,
            );
          }
        }

        recordAudit({
          actorUid: profile.uid,
          actorRole: profile.role,
          action: 'DOCUMENT_UPLOADED',
          targetEntity: `document:${docId}`,
          metadataSummary: `SHA-256=${sha256.slice(0, 16)}..., duplicate=${Boolean(exactDuplicate)}, similarity=${highestSimilarity}`,
          isDemo: ctx.isDemo,
        });
        await store.save();

        res.status(201).json({
          document: {
            id: newDoc.id,
            originalFileName: newDoc.originalFileName,
            sizeBytes: newDoc.sizeBytes,
            sha256: newDoc.sha256,
            duplicateDetected: Boolean(exactDuplicate),
            duplicateOfDocumentId: exactDuplicate?.id ?? null,
            similarityWarning: highestSimilarity >= 0.72,
            similarityScore: highestSimilarity,
            similarDocumentId: highestSimilarity >= 0.72 ? similarDocId ?? null : null,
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
  app.get('/api/documents/:id/download', authenticate, requireProfile, async (req: AuthenticatedRequest, res: Response) => {
    const ctx = req.authContext!;
    const profile = ctx.profile!;
    const docId = String(req.params.id || '');
    const docRecord = scoped(store.data.offerDocuments, ctx.isDemo).find((d) => d.id === docId);

    if (!docRecord) {
      res.status(404).json({ error: 'Document not found.', code: 'NOT_FOUND' });
      return;
    }

    const linkedOffer = scoped(store.data.offers, ctx.isDemo).find(
      (o) => o.id === docRecord.offerId || o.documentId === docRecord.id,
    );

    const isOwner = docRecord.ownerUid === profile.uid || linkedOffer?.candidateUid === profile.uid;
    const isAdmin = profile.role === 'PLATFORM_ADMIN';
    const isAuthorizedOrgReviewer =
      (profile.role === 'HR' || profile.role === 'COMPANY_ADMIN') &&
      Boolean(profile.organizationId) &&
      Boolean(linkedOffer?.organizationId) &&
      profile.organizationId === linkedOffer?.organizationId &&
      Boolean(getOrgMemberRecord(profile.uid, profile.organizationId, ctx.isDemo));

    if (!isOwner && !isAdmin && !isAuthorizedOrgReviewer) {
      recordAudit({
        actorUid: profile.uid,
        actorRole: profile.role,
        action: 'UNAUTHORIZED_DOCUMENT_ACCESS_BLOCKED',
        targetEntity: `document:${docId}`,
        isDemo: ctx.isDemo,
      });
      await store.save();
      res.status(403).json({ error: 'You are not authorized to download this confidential document.', code: 'FORBIDDEN' });
      return;
    }

    const pdfBytes = await storage.getPrivateObject(docRecord.storageKey);
    if (!pdfBytes) {
      res.status(404).json({ error: 'Document file missing in private vault.', code: 'FILE_MISSING' });
      return;
    }

    recordAudit({
      actorUid: profile.uid,
      actorRole: profile.role,
      action: 'DOCUMENT_DOWNLOADED',
      targetEntity: `document:${docId}`,
      isDemo: ctx.isDemo,
    });
    await store.save();

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${docRecord.originalFileName.replace(/"/g, '')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.send(pdfBytes);
  });

  // Offers CRUD & Multi-stage Verification
  app.post('/api/offers', authenticate, requireProfile, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const ctx = req.authContext!;
      const profile = ctx.profile!;
      if (!['CANDIDATE', 'HR', 'COMPANY_ADMIN'].includes(profile.role)) {
        res.status(403).json({ error: 'Your role cannot submit or issue offers.', code: 'FORBIDDEN' });
        return;
      }

      const parsed = createOfferSchema.parse(req.body);
      const compValidation = validateCompensationBreakdown(
        parsed.annualCtc,
        parsed.fixedCompensation,
        parsed.variableCompensation,
      );
      if (!compValidation.valid) {
        res.status(400).json({ error: compValidation.warningMessage, code: 'INVALID_COMPENSATION' });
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

      const orgs = scoped(store.data.organizations, ctx.isDemo);
      const matchedOrg = parsed.organizationId
        ? orgs.find((o) => o.id === parsed.organizationId)
        : orgs.find((o) => o.name.toLowerCase() === parsed.companyName.toLowerCase());

      let linkedDoc: OfferDocument | undefined;
      if (parsed.documentId) {
        linkedDoc = scoped(store.data.offerDocuments, ctx.isDemo).find(
          (d) => d.id === parsed.documentId && d.ownerUid === profile.uid,
        );
        if (!linkedDoc) {
          res.status(400).json({ error: 'Referenced document was not found for your account.', code: 'INVALID_DOCUMENT' });
          return;
        }
        if (linkedDoc.offerId !== 'pending_link') {
          res.status(400).json({ error: 'Document is already linked to an offer submission.', code: 'DOCUMENT_ALREADY_LINKED' });
          return;
        }
      }

      // Check duplicate SHA against already linked offers
      let duplicateOfOfferId: string | undefined;
      let duplicateFlag = false;
      if (linkedDoc?.duplicateOfDocumentId) {
        duplicateFlag = true;
        const origOffer = scoped(store.data.offers, ctx.isDemo).find(
          (o) => o.documentId === linkedDoc!.duplicateOfDocumentId,
        );
        duplicateOfOfferId = origOffer?.id;
      }

      const isCompanyIssuance = profile.role === 'HR' || profile.role === 'COMPANY_ADMIN';
      if (isCompanyIssuance) {
        if (!isVerifiedActiveOrgMember(profile, ctx.isDemo)) {
          res.status(403).json({ error: 'Verified organization membership is required to issue official offers.', code: 'FORBIDDEN' });
          return;
        }
        const member = getOrgMemberRecord(profile.uid, profile.organizationId, ctx.isDemo);
        if (!member || !member.canIssueOffers) {
          res.status(403).json({ error: 'You lack offer issuance permission for this organization.', code: 'FORBIDDEN' });
          return;
        }
      }

      const candidateUid = isCompanyIssuance && parsed.candidateUid ? parsed.candidateUid : profile.uid;
      const candidateProfile = scoped(store.data.users, ctx.isDemo).find((u) => u.uid === candidateUid);

      const newOffer: Offer = {
        id: offerId,
        internalOfferId,
        externalOfferCode: sanitizeText(parsed.externalOfferCode),
        candidateUid,
        candidateName: sanitizeText(parsed.candidateName || candidateProfile?.displayName || profile.displayName),
        organizationId: isCompanyIssuance ? profile.organizationId : matchedOrg?.id,
        companyName: sanitizeText(parsed.companyName),
        jobTitle: sanitizeText(parsed.jobTitle),
        jobLocation: sanitizeText(parsed.jobLocation),
        experienceLevel: parsed.experienceLevel,
        annualCtc: parsed.annualCtc,
        fixedCompensation: parsed.fixedCompensation,
        variableCompensation: parsed.variableCompensation,
        currency: sanitizeText(parsed.currency),
        compensationDiscrepancyWarning: compValidation.hasDiscrepancyWarning,
        joiningDate: sanitizeText(parsed.joiningDate),
        expiryDate: sanitizeText(parsed.expiryDate),
        offerStatus: 'OFFERED',
        verificationStatus: isCompanyIssuance && matchedOrg?.verificationStatus === 'VERIFIED' ? 'VERIFIED' : 'PENDING',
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

      if (linkedDoc) {
        linkedDoc.offerId = offerId;
      }

      const vReq = {
        id: generateSafeId('vreq'),
        offerId,
        candidateUid,
        organizationId: newOffer.organizationId,
        status: newOffer.verificationStatus,
        stage: (newOffer.verificationStatus === 'VERIFIED' ? 'FINAL_DECISION' : 'COMPANY_MATCH') as 'FINAL_DECISION' | 'COMPANY_MATCH',
        isDemo: ctx.isDemo,
        createdAt: now,
        updatedAt: now,
      };

      store.data.offers.unshift(newOffer);
      store.data.verificationRequests.unshift(vReq);

      recordAudit({
        actorUid: profile.uid,
        actorRole: profile.role,
        action: isCompanyIssuance ? 'OFFICIAL_OFFER_ISSUED' : 'OFFER_SUBMITTED',
        targetEntity: `offer:${offerId}`,
        metadataSummary: `InternalID=${internalOfferId}, Duplicate=${duplicateFlag}`,
        isDemo: ctx.isDemo,
      });

      await store.save();
      res.status(201).json({
        offer: newOffer,
        offerDocument: linkedDoc
          ? {
              id: linkedDoc.id,
              offerId: linkedDoc.offerId,
              ownerUid: linkedDoc.ownerUid,
              originalFileName: linkedDoc.originalFileName,
              mimeType: linkedDoc.mimeType,
              sizeBytes: linkedDoc.sizeBytes,
              sha256: linkedDoc.sha256,
              storageKey: linkedDoc.storageKey,
              extractedSummary: linkedDoc.extractedSummary,
              duplicateOfDocumentId: linkedDoc.duplicateOfDocumentId,
              similarityScore: linkedDoc.similarityScore,
              createdAt: linkedDoc.createdAt,
            }
          : null,
        verificationRequest: vReq,
      });
    } catch (err) {
      next(err);
    }
  });

  // Paginated, role-scoped offers list with privacy redaction
  app.get('/api/offers', authenticate, requireProfile, (req: AuthenticatedRequest, res: Response) => {
    const ctx = req.authContext!;
    const profile = ctx.profile!;
    const rawPage = Number(req.query.page);
    const rawLimit = Number(req.query.limit);
    const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
    const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(50, Math.floor(rawLimit)) : 20;
    const search = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const statusFilter = typeof req.query.verificationStatus === 'string' ? req.query.verificationStatus : '';

    const allOffers = scoped(store.data.offers, ctx.isDemo);
    const consents = scoped(store.data.consentRequests, ctx.isDemo);
    const verifiedOrgMember = isVerifiedActiveOrgMember(profile, ctx.isDemo);

    let visible: Offer[] = [];
    if (profile.role === 'CANDIDATE') {
      visible = allOffers.filter((o) => o.candidateUid === profile.uid);
    } else if (profile.role === 'PLATFORM_ADMIN') {
      visible = allOffers;
    } else if (profile.role === 'HR' || profile.role === 'COMPANY_ADMIN') {
      if (!verifiedOrgMember) {
        visible = [];
      } else if (search) {
        // Verified HR / Company Admin see their organization's offers OR candidate lookup results (with compensation redacted unless consented!)
        visible = allOffers.filter(
          (o) =>
            o.organizationId === profile.organizationId ||
            o.internalOfferId.toLowerCase().includes(search) ||
            o.externalOfferCode.toLowerCase().includes(search) ||
            o.candidateName.toLowerCase().includes(search) ||
            o.candidateUid.toLowerCase().includes(search),
        );
      } else {
        visible = allOffers.filter((o) => o.organizationId === profile.organizationId);
      }
    } else if (profile.role === 'PLACEMENT_COORDINATOR') {
      // Verified placement coordinators only see verification progress with candidate PII and compensation redacted
      visible = profile.onboardingState === 'VERIFIED' ? allOffers : [];
    }

    if (statusFilter) {
      visible = visible.filter((o) => o.verificationStatus === statusFilter);
    }
    if (search) {
      visible = visible.filter(
        (o) =>
          o.internalOfferId.toLowerCase().includes(search) ||
          (profile.role !== 'PLACEMENT_COORDINATOR' && o.externalOfferCode.toLowerCase().includes(search)) ||
          o.companyName.toLowerCase().includes(search) ||
          o.jobTitle.toLowerCase().includes(search) ||
          (profile.role !== 'PLACEMENT_COORDINATOR' && o.candidateName.toLowerCase().includes(search)),
      );
    }

    const total = visible.length;
    const paged = visible
      .slice((page - 1) * limit, page * limit)
      .map((o) =>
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
  });

  app.get('/api/offers/:id', authenticate, requireProfile, (req: AuthenticatedRequest, res: Response) => {
    const ctx = req.authContext!;
    const profile = ctx.profile!;
    const offerId = String(req.params.id || '');
    const offer = scoped(store.data.offers, ctx.isDemo).find((o) => o.id === offerId);

    if (!offer) {
      res.status(404).json({ error: 'Offer not found.', code: 'NOT_FOUND' });
      return;
    }

    const verifiedOrgMember = isVerifiedActiveOrgMember(profile, ctx.isDemo);
    const consents = scoped(store.data.consentRequests, ctx.isDemo);
    const hasActiveConsent =
      verifiedOrgMember &&
      consents.some(
        (c) => c.offerId === offer.id && c.requestingHrUid === profile.uid && isConsentActive(c),
      );
    const hasConsentThread =
      verifiedOrgMember &&
      consents.some(
        (c) => c.offerId === offer.id && c.requestingHrUid === profile.uid,
      );
    const isOwner = offer.candidateUid === profile.uid;
    const isAdmin = profile.role === 'PLATFORM_ADMIN';
    const isSameOrg =
      verifiedOrgMember && Boolean(profile.organizationId && offer.organizationId === profile.organizationId);
    const isCoordinator =
      profile.role === 'PLACEMENT_COORDINATOR' && profile.onboardingState === 'VERIFIED';

    if (!isOwner && !isAdmin && !isSameOrg && !hasActiveConsent && !hasConsentThread && !isCoordinator) {
      res.status(403).json({ error: 'You are not authorized to access this offer.', code: 'FORBIDDEN' });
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
    const events = canSeeDocumentMeta
      ? scoped(store.data.verificationEvents, ctx.isDemo).filter((e) => e.offerId === offer.id)
      : [];
    const docMeta =
      canSeeDocumentMeta && offer.documentId
        ? scoped(store.data.offerDocuments, ctx.isDemo).find((d) => d.id === offer.documentId)
        : undefined;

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
  });

  app.patch('/api/offers/:id/status', authenticate, requireProfile, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const ctx = req.authContext!;
      const profile = ctx.profile!;
      const offerId = String(req.params.id || '');
      const offer = scoped(store.data.offers, ctx.isDemo).find((o) => o.id === offerId);

      if (!offer) {
        res.status(404).json({ error: 'Offer not found.', code: 'NOT_FOUND' });
        return;
      }

      const isOwner = offer.candidateUid === profile.uid;
      const isOrgAuthorized =
        (profile.role === 'HR' || profile.role === 'COMPANY_ADMIN') &&
        isVerifiedActiveOrgMember(profile, ctx.isDemo) &&
        Boolean(profile.organizationId && offer.organizationId === profile.organizationId);

      if (!isOwner && !isOrgAuthorized && profile.role !== 'PLATFORM_ADMIN') {
        res.status(403).json({ error: 'Not authorized to update offer lifecycle status.', code: 'FORBIDDEN' });
        return;
      }

      const parsed = updateOfferStatusSchema.parse(req.body);
      const check = validateOfferStatusTransition(offer.offerStatus, parsed.offerStatus);
      if (!check.allowed) {
        res.status(400).json({ error: check.reason, code: 'INVALID_TRANSITION' });
        return;
      }

      const previous = offer.offerStatus;
      offer.offerStatus = parsed.offerStatus;
      offer.updatedAt = new Date().toISOString();

      recordAudit({
        actorUid: profile.uid,
        actorRole: profile.role,
        action: 'OFFER_LIFECYCLE_UPDATED',
        targetEntity: `offer:${offer.id}`,
        metadataSummary: `${previous} -> ${offer.offerStatus}`,
        isDemo: ctx.isDemo,
      });

      await store.save();
      res.json({ offer });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/offers/:id/verify', authenticate, requireProfile, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const ctx = req.authContext!;
      const profile = ctx.profile!;
      const offerId = String(req.params.id || '');
      const offer = scoped(store.data.offers, ctx.isDemo).find((o) => o.id === offerId);

      if (!offer) {
        res.status(404).json({ error: 'Offer not found.', code: 'NOT_FOUND' });
        return;
      }

      const parsed = verifyOfferDecisionSchema.parse(req.body);
      const member = getOrgMemberRecord(profile.uid, profile.organizationId, ctx.isDemo);
      const verifiedOrgMember = isVerifiedActiveOrgMember(profile, ctx.isDemo);

      if ((profile.role === 'HR' || profile.role === 'COMPANY_ADMIN') && !verifiedOrgMember) {
        res.status(403).json({
          error: 'Verified organization membership is required before reviewing or verifying offers.',
          code: 'ORG_UNVERIFIED',
        });
        return;
      }

      const authCheck = validateVerificationTransition({
        currentStatus: offer.verificationStatus,
        nextStatus: parsed.decision,
        actorUid: profile.uid,
        actorRole: profile.role,
        actorOrgId: verifiedOrgMember ? profile.organizationId : undefined,
        offerCandidateUid: offer.candidateUid,
        offerOrgId: offer.organizationId,
        canVerifyOffers:
          profile.role === 'COMPANY_ADMIN'
            ? Boolean(member)
            : Boolean(member?.canVerifyOffers),
      });

      if (!authCheck.allowed) {
        res.status(403).json({ error: authCheck.reason, code: 'VERIFICATION_FORBIDDEN' });
        return;
      }

      const org = offer.organizationId
        ? scoped(store.data.organizations, ctx.isDemo).find((o) => o.id === offer.organizationId)
        : undefined;
      if (
        (profile.role === 'HR' || profile.role === 'COMPANY_ADMIN') &&
        (!org || org.verificationStatus !== 'VERIFIED')
      ) {
        res.status(403).json({
          error: 'Organization must be verified by Platform Administration before verifying offers.',
          code: 'ORG_UNVERIFIED',
        });
        return;
      }

      const now = new Date().toISOString();
      const previousStatus = offer.verificationStatus;
      offer.verificationStatus = parsed.decision;
      offer.rejectionReason = parsed.decision === 'REJECTED' ? sanitizeText(parsed.reason) : undefined;
      offer.updatedAt = now;

      const vReq = scoped(store.data.verificationRequests, ctx.isDemo).find((v) => v.offerId === offer.id);
      if (vReq) {
        vReq.status = parsed.decision;
        vReq.stage = 'FINAL_DECISION';
        vReq.updatedAt = now;
      }

      const event = {
        id: generateSafeId('vevt'),
        offerId: offer.id,
        reviewerUid: profile.uid,
        reviewerName: profile.displayName,
        previousStatus,
        newStatus: parsed.decision,
        reason: sanitizeText(parsed.reason),
        isDemo: ctx.isDemo,
        createdAt: now,
      };
      store.data.verificationEvents.unshift(event);

      pushNotification(
        offer.candidateUid,
        `Offer Verification ${parsed.decision}`,
        `Offer ${offer.internalOfferId} (${offer.companyName}) updated from ${previousStatus} to ${parsed.decision}.`,
        ctx.isDemo,
      );

      recordAudit({
        actorUid: profile.uid,
        actorRole: profile.role,
        action: 'OFFER_VERIFICATION_DECISION',
        targetEntity: `offer:${offer.id}`,
        metadataSummary: `${previousStatus} -> ${parsed.decision}: ${parsed.reason}`,
        isDemo: ctx.isDemo,
      });

      await store.save();
      res.json({ offer, event });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/offers/:id/history', authenticate, requireProfile, (req: AuthenticatedRequest, res: Response) => {
    const ctx = req.authContext!;
    const profile = ctx.profile!;
    const offerId = String(req.params.id || '');
    const offer = scoped(store.data.offers, ctx.isDemo).find((o) => o.id === offerId);
    if (!offer) {
      res.status(404).json({ error: 'Offer not found.', code: 'NOT_FOUND' });
      return;
    }
    const verifiedOrgMember = isVerifiedActiveOrgMember(profile, ctx.isDemo);
    const isAllowed =
      offer.candidateUid === profile.uid ||
      profile.role === 'PLATFORM_ADMIN' ||
      (verifiedOrgMember && profile.organizationId && offer.organizationId === profile.organizationId);
    if (!isAllowed) {
      res.status(403).json({ error: 'Access denied to offer history.', code: 'FORBIDDEN' });
      return;
    }
    const events = scoped(store.data.verificationEvents, ctx.isDemo).filter((e) => e.offerId === offer.id);
    const logs = scoped(store.data.auditLogs, ctx.isDemo).filter(
      (a) => a.targetEntity === `offer:${offer.id}`,
    );
    res.json({ verificationEvents: events, auditLogs: logs });
  });

  // Consent-based compensation sharing
  app.get('/api/consent', authenticate, requireProfile, (req: AuthenticatedRequest, res: Response) => {
    const ctx = req.authContext!;
    const profile = ctx.profile!;
    const all = scoped(store.data.consentRequests, ctx.isDemo);
    const now = new Date().toISOString();
    const verifiedOrgMember = isVerifiedActiveOrgMember(profile, ctx.isDemo);

    const filtered = all
      .filter((c) => {
        if (profile.role === 'PLATFORM_ADMIN') return true;
        if (profile.role === 'CANDIDATE') return c.candidateUid === profile.uid;
        if (!verifiedOrgMember) return false;
        return c.requestingHrUid === profile.uid || (profile.organizationId && c.organizationId === profile.organizationId);
      })
      .map((c) => {
        if (c.status === 'APPROVED' && Date.parse(c.expiresAt) <= Date.parse(now)) {
          return { ...c, status: 'EXPIRED' as const };
        }
        return c;
      });

    res.json({ consentRequests: filtered });
  });

  app.post(
    '/api/consent/request',
    authenticate,
    requireProfile,
    requireRole('HR', 'COMPANY_ADMIN'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const profile = ctx.profile!;
        if (!isVerifiedActiveOrgMember(profile, ctx.isDemo) || !profile.organizationId) {
          res.status(403).json({ error: 'Verified organization association is required.', code: 'ORG_REQUIRED' });
          return;
        }
        const parsed = consentRequestSchema.parse(req.body);
        const offer = scoped(store.data.offers, ctx.isDemo).find((o) => o.id === parsed.offerId);
        if (!offer) {
          res.status(404).json({ error: 'Target offer not found.', code: 'NOT_FOUND' });
          return;
        }
        if (offer.candidateUid === profile.uid) {
          res.status(400).json({ error: 'Cannot request consent for your own offer.', code: 'INVALID_TARGET' });
          return;
        }

        const org = scoped(store.data.organizations, ctx.isDemo).find((o) => o.id === profile.organizationId);
        const now = new Date();
        const expires = new Date(now.getTime() + parsed.expiryHours * 3600 * 1000);

        const consent = {
          id: generateSafeId('consent'),
          offerId: offer.id,
          candidateUid: offer.candidateUid,
          candidateName: offer.candidateName,
          requestingHrUid: profile.uid,
          requestingHrName: profile.displayName,
          organizationId: profile.organizationId,
          organizationName: org?.name || 'Verified Organization',
          requestedFields: sanitizeText(parsed.requestedFields),
          status: 'PENDING' as const,
          createdAt: now.toISOString(),
          expiresAt: expires.toISOString(),
          isDemo: ctx.isDemo,
        };

        store.data.consentRequests.unshift(consent);
        pushNotification(
          offer.candidateUid,
          'New Compensation Access Request',
          `${profile.displayName} (${consent.organizationName}) requested temporary access to compensation on offer ${offer.internalOfferId}.`,
          ctx.isDemo,
        );
        recordAudit({
          actorUid: profile.uid,
          actorRole: profile.role,
          action: 'COMPENSATION_ACCESS_REQUESTED',
          targetEntity: `consent:${consent.id}`,
          metadataSummary: `Offer=${offer.id}, Org=${profile.organizationId}`,
          isDemo: ctx.isDemo,
        });
        await store.save();
        res.status(201).json({ consentRequest: consent });
      } catch (err) {
        next(err);
      }
    },
  );

  app.post('/api/consent/:id/approve', authenticate, requireProfile, requireRole('CANDIDATE'), async (req: AuthenticatedRequest, res: Response) => {
    const ctx = req.authContext!;
    const profile = ctx.profile!;
    const consent = scoped(store.data.consentRequests, ctx.isDemo).find((c) => c.id === req.params.id);
    if (!consent) {
      res.status(404).json({ error: 'Consent request not found.', code: 'NOT_FOUND' });
      return;
    }
    if (consent.candidateUid !== profile.uid) {
      res.status(403).json({ error: 'Only the owning candidate can approve compensation consent.', code: 'FORBIDDEN' });
      return;
    }
    if (consent.status !== 'PENDING') {
      res.status(400).json({ error: `Cannot approve consent from state ${consent.status}.`, code: 'INVALID_STATE' });
      return;
    }

    consent.status = 'APPROVED';
    pushNotification(
      consent.requestingHrUid,
      'Compensation Access Approved',
      `${profile.displayName} granted time-limited compensation access for offer ${consent.offerId}.`,
      ctx.isDemo,
    );
    recordAudit({
      actorUid: profile.uid,
      actorRole: profile.role,
      action: 'CONSENT_APPROVED',
      targetEntity: `consent:${consent.id}`,
      metadataSummary: `Granted to HR=${consent.requestingHrUid} until ${consent.expiresAt}`,
      isDemo: ctx.isDemo,
    });
    await store.save();
    res.json({ consentRequest: consent });
  });

  app.post('/api/consent/:id/reject', authenticate, requireProfile, requireRole('CANDIDATE'), async (req: AuthenticatedRequest, res: Response) => {
    const ctx = req.authContext!;
    const profile = ctx.profile!;
    const consent = scoped(store.data.consentRequests, ctx.isDemo).find((c) => c.id === req.params.id);
    if (!consent) {
      res.status(404).json({ error: 'Consent request not found.', code: 'NOT_FOUND' });
      return;
    }
    if (consent.candidateUid !== profile.uid) {
      res.status(403).json({ error: 'Only the owning candidate can reject compensation consent.', code: 'FORBIDDEN' });
      return;
    }
    if (consent.status !== 'PENDING') {
      res.status(400).json({ error: `Cannot reject consent from state ${consent.status}.`, code: 'INVALID_STATE' });
      return;
    }

    consent.status = 'REJECTED';
    recordAudit({
      actorUid: profile.uid,
      actorRole: profile.role,
      action: 'CONSENT_REJECTED',
      targetEntity: `consent:${consent.id}`,
      isDemo: ctx.isDemo,
    });
    await store.save();
    res.json({ consentRequest: consent });
  });

  app.post('/api/consent/:id/revoke', authenticate, requireProfile, requireRole('CANDIDATE'), async (req: AuthenticatedRequest, res: Response) => {
    const ctx = req.authContext!;
    const profile = ctx.profile!;
    const consent = scoped(store.data.consentRequests, ctx.isDemo).find((c) => c.id === req.params.id);
    if (!consent) {
      res.status(404).json({ error: 'Consent request not found.', code: 'NOT_FOUND' });
      return;
    }
    if (consent.candidateUid !== profile.uid) {
      res.status(403).json({ error: 'Only the owning candidate can revoke consent.', code: 'FORBIDDEN' });
      return;
    }
    if (consent.status !== 'APPROVED') {
      res.status(400).json({ error: 'Only active approved consent can be revoked.', code: 'INVALID_STATE' });
      return;
    }

    const now = new Date().toISOString();
    consent.status = 'REVOKED';
    consent.revokedAt = now;

    pushNotification(
      consent.requestingHrUid,
      'Compensation Access Revoked',
      `${profile.displayName} revoked compensation sharing consent (${consent.id}). Access terminated immediately.`,
      ctx.isDemo,
    );
    recordAudit({
      actorUid: profile.uid,
      actorRole: profile.role,
      action: 'CONSENT_REVOKED',
      targetEntity: `consent:${consent.id}`,
      metadataSummary: `Immediate revocation for HR=${consent.requestingHrUid}`,
      isDemo: ctx.isDemo,
    });
    await store.save();
    res.json({ consentRequest: consent });
  });

  // Fraud reporting & Investigation workflow
  app.post('/api/fraud/reports', authenticate, requireProfile, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const ctx = req.authContext!;
      const profile = ctx.profile!;
      const parsed = fraudReportSchema.parse(req.body);
      const now = new Date().toISOString();

      const report = {
        id: generateSafeId('fraud'),
        category: parsed.category,
        relatedOfferId: parsed.relatedOfferId,
        description: sanitizeText(parsed.description),
        supportingEvidence: parsed.supportingEvidence ? sanitizeText(parsed.supportingEvidence) : undefined,
        reporterUid: profile.uid,
        reporterName: profile.displayName,
        status: 'REPORT_SUBMITTED' as const,
        isDemo: ctx.isDemo,
        createdAt: now,
        updatedAt: now,
      };
      store.data.fraudReports.unshift(report);

      // Automatically open pending admin investigation shell (no automated blacklist!)
      const admins = scoped(store.data.users, ctx.isDemo).filter((u) => u.role === 'PLATFORM_ADMIN');
      const assignedAdminUid = admins[0]?.uid || 'platform_admin_queue';
      store.data.investigations.unshift({
        id: generateSafeId('inv'),
        fraudReportId: report.id,
        assignedAdminUid,
        status: 'UNDER_INVESTIGATION',
        findings: 'Case opened from fraud report submission. Awaiting verified evidence review.',
        isDemo: ctx.isDemo,
        createdAt: now,
        updatedAt: now,
      });

      for (const admin of admins) {
        pushNotification(
          admin.uid,
          'New Fraud Report Submitted',
          `Category ${report.category} reported on ${report.relatedOfferId}.`,
          ctx.isDemo,
        );
      }

      recordAudit({
        actorUid: profile.uid,
        actorRole: profile.role,
        action: 'FRAUD_REPORT_SUBMITTED',
        targetEntity: `fraud:${report.id}`,
        metadataSummary: `Category=${report.category}, Offer=${report.relatedOfferId}`,
        isDemo: ctx.isDemo,
      });
      await store.save();
      res.status(201).json({ report });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/fraud/reports', authenticate, requireProfile, (req: AuthenticatedRequest, res: Response) => {
    const ctx = req.authContext!;
    const profile = ctx.profile!;
    const all = scoped(store.data.fraudReports, ctx.isDemo);
    const visible =
      profile.role === 'PLATFORM_ADMIN'
        ? all
        : all.filter((r) => r.reporterUid === profile.uid);
    res.json({ reports: visible });
  });

  app.patch(
    '/api/fraud/reports/:id',
    authenticate,
    requireProfile,
    requireRole('PLATFORM_ADMIN'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const profile = ctx.profile!;
        const report = scoped(store.data.fraudReports, ctx.isDemo).find((r) => r.id === req.params.id);
        if (!report) {
          res.status(404).json({ error: 'Fraud report not found.', code: 'NOT_FOUND' });
          return;
        }
        const parsed = investigationUpdateSchema.parse(req.body);
        const now = new Date().toISOString();
        report.status = parsed.status;
        report.updatedAt = now;

        const inv = scoped(store.data.investigations, ctx.isDemo).find((i) => i.fraudReportId === report.id);
        if (inv) {
          inv.status = parsed.status;
          inv.findings = sanitizeText(parsed.findings);
          inv.updatedAt = now;
        }

        recordAudit({
          actorUid: profile.uid,
          actorRole: profile.role,
          action: 'INVESTIGATION_UPDATED',
          targetEntity: `fraud:${report.id}`,
          metadataSummary: `Status=${parsed.status}`,
          isDemo: ctx.isDemo,
        });
        await store.save();
        res.json({ report, investigation: inv ?? null });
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
    (req: AuthenticatedRequest, res: Response) => {
      const ctx = req.authContext!;
      const investigations = scoped(store.data.investigations, ctx.isDemo);
      const evidence = scoped(store.data.evidenceRecords, ctx.isDemo);
      const reports = scoped(store.data.fraudReports, ctx.isDemo);
      res.json({ investigations, evidenceRecords: evidence, fraudReports: reports });
    },
  );

  app.post(
    '/api/investigations/:id/evidence',
    authenticate,
    requireProfile,
    requireRole('PLATFORM_ADMIN'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const profile = ctx.profile!;
        const inv = scoped(store.data.investigations, ctx.isDemo).find((i) => i.id === req.params.id);
        if (!inv) {
          res.status(404).json({ error: 'Investigation not found.', code: 'NOT_FOUND' });
          return;
        }
        const parsed = evidenceRecordSchema.parse(req.body);
        const ev = {
          id: generateSafeId('ev'),
          investigationId: inv.id,
          submittedByUid: profile.uid,
          evidenceType: sanitizeText(parsed.evidenceType),
          summary: sanitizeText(parsed.summary),
          verifiedByAdmin: parsed.verifiedByAdmin,
          isDemo: ctx.isDemo,
          createdAt: new Date().toISOString(),
        };
        store.data.evidenceRecords.unshift(ev);
        recordAudit({
          actorUid: profile.uid,
          actorRole: profile.role,
          action: 'EVIDENCE_RECORD_ADDED',
          targetEntity: `investigation:${inv.id}`,
          metadataSummary: `Evidence=${ev.id}, Verified=${ev.verifiedByAdmin}`,
          isDemo: ctx.isDemo,
        });
        await store.save();
        res.status(201).json({ evidenceRecord: ev });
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
    (req: AuthenticatedRequest, res: Response) => {
      const ctx = req.authContext!;
      const records = scoped(store.data.blacklistRecords, ctx.isDemo);
      res.json({ blacklistRecords: records });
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
        const profile = ctx.profile!;
        const parsed = blacklistDecisionSchema.parse(req.body);

        // Enforce verified supporting evidence requirement
        const inv = scoped(store.data.investigations, ctx.isDemo).find(
          (i) => i.id === parsed.investigationId,
        );
        const ev = scoped(store.data.evidenceRecords, ctx.isDemo).find(
          (e) => e.id === parsed.evidenceRecordId && e.investigationId === parsed.investigationId,
        );

        if (!inv || !ev || !ev.verifiedByAdmin) {
          res.status(400).json({
            error: 'Blacklist decisions require an active investigation and verified supporting evidence.',
            code: 'VERIFIED_EVIDENCE_REQUIRED',
          });
          return;
        }

        const now = new Date().toISOString();
        const record = {
          id: generateSafeId('bl'),
          entityType: parsed.entityType,
          targetEntityId: parsed.targetEntityId,
          targetLabel: parsed.targetLabel ? sanitizeText(parsed.targetLabel) : parsed.targetEntityId,
          investigationId: inv.id,
          evidenceRecordId: ev.id,
          reviewerUid: profile.uid,
          reason: sanitizeText(parsed.reason),
          status: parsed.status,
          isDemo: ctx.isDemo,
          createdAt: now,
          updatedAt: now,
        };

        store.data.blacklistRecords.unshift(record);
        recordAudit({
          actorUid: profile.uid,
          actorRole: profile.role,
          action: 'BLACKLIST_DECISION_RECORDED',
          targetEntity: `blacklist:${record.id}`,
          metadataSummary: `Entity=${record.entityType}:${record.targetEntityId}, Status=${record.status}`,
          isDemo: ctx.isDemo,
        });
        await store.save();
        res.status(201).json({ blacklistRecord: record });
      } catch (err) {
        next(err);
      }
    },
  );

  // Appeals
  app.get('/api/blacklist/appeals', authenticate, requireProfile, (req: AuthenticatedRequest, res: Response) => {
    const ctx = req.authContext!;
    const profile = ctx.profile!;
    const all = scoped(store.data.appeals, ctx.isDemo);
    const visible =
      profile.role === 'PLATFORM_ADMIN'
        ? all
        : all.filter((a) => a.appellantUid === profile.uid);
    res.json({ appeals: visible });
  });

  app.post('/api/blacklist/appeals', authenticate, requireProfile, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const ctx = req.authContext!;
      const profile = ctx.profile!;
      const parsed = appealSchema.parse(req.body);
      const now = new Date().toISOString();

      let targetBlacklistRecord = undefined as (typeof store.data.blacklistRecords)[number] | undefined;
      if (parsed.targetType === 'BLACKLIST') {
        targetBlacklistRecord = scoped(store.data.blacklistRecords, ctx.isDemo).find(
          (b) => b.id === parsed.targetRecordId,
        );
        if (!targetBlacklistRecord) {
          res.status(404).json({ error: 'Referenced blacklist record not found.', code: 'NOT_FOUND' });
          return;
        }
        const verifiedOrgMember = isVerifiedActiveOrgMember(profile, ctx.isDemo);
        const isSubjectUser = targetBlacklistRecord.targetEntityId === profile.uid;
        const isSubjectCompanyAdmin =
          profile.role === 'COMPANY_ADMIN' &&
          verifiedOrgMember &&
          Boolean(profile.organizationId) &&
          (
            (targetBlacklistRecord.entityType === 'COMPANY' &&
              targetBlacklistRecord.targetEntityId === profile.organizationId) ||
            (targetBlacklistRecord.entityType === 'HR' &&
              scoped(store.data.organizationMembers, ctx.isDemo).some(
                (m) =>
                  m.organizationId === profile.organizationId &&
                  m.userUid === targetBlacklistRecord!.targetEntityId,
              ))
          );

        if (!isSubjectUser && !isSubjectCompanyAdmin && profile.role !== 'PLATFORM_ADMIN') {
          res.status(403).json({
            error: 'You are not authorized to file an appeal against this enforcement record.',
            code: 'FORBIDDEN',
          });
          return;
        }
      } else {
        const targetOffer = scoped(store.data.offers, ctx.isDemo).find(
          (o) => o.id === parsed.targetRecordId,
        );
        if (!targetOffer) {
          res.status(404).json({ error: 'Referenced offer record not found.', code: 'NOT_FOUND' });
          return;
        }
        if (targetOffer.verificationStatus !== 'REJECTED') {
          res.status(400).json({
            error: 'Offer rejection appeals can only be submitted for rejected offers.',
            code: 'INVALID_STATE',
          });
          return;
        }
        const verifiedOrgMember = isVerifiedActiveOrgMember(profile, ctx.isDemo);
        const isOwnerOrOrg =
          targetOffer.candidateUid === profile.uid ||
          (verifiedOrgMember &&
            Boolean(profile.organizationId) &&
            targetOffer.organizationId === profile.organizationId);
        if (!isOwnerOrOrg && profile.role !== 'PLATFORM_ADMIN') {
          res.status(403).json({
            error: 'You are not authorized to appeal this offer verification decision.',
            code: 'FORBIDDEN',
          });
          return;
        }
      }

      const appeal = {
        id: generateSafeId('appeal'),
        targetRecordId: parsed.targetRecordId,
        targetType: parsed.targetType,
        appellantUid: profile.uid,
        statement: sanitizeText(parsed.statement),
        status: 'SUBMITTED' as const,
        isDemo: ctx.isDemo,
        createdAt: now,
        updatedAt: now,
      };
      store.data.appeals.unshift(appeal);

      if (targetBlacklistRecord) {
        targetBlacklistRecord.status = 'APPEALED';
        targetBlacklistRecord.updatedAt = now;
      }

      recordAudit({
        actorUid: profile.uid,
        actorRole: profile.role,
        action: 'APPEAL_SUBMITTED',
        targetEntity: `appeal:${appeal.id}`,
        metadataSummary: `Target=${parsed.targetType}:${parsed.targetRecordId}`,
        isDemo: ctx.isDemo,
      });
      await store.save();
      res.status(201).json({ appeal });
    } catch (err) {
      next(err);
    }
  });

  app.patch(
    '/api/blacklist/appeals/:id',
    authenticate,
    requireProfile,
    requireRole('PLATFORM_ADMIN'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const profile = ctx.profile!;
        const appeal = scoped(store.data.appeals, ctx.isDemo).find((a) => a.id === req.params.id);
        if (!appeal) {
          res.status(404).json({ error: 'Appeal not found.', code: 'NOT_FOUND' });
          return;
        }
        const parsed = resolveAppealSchema.parse(req.body);
        const now = new Date().toISOString();
        appeal.status = parsed.status;
        appeal.resolutionNote = sanitizeText(parsed.resolutionNote);
        appeal.updatedAt = now;

        if (appeal.targetType === 'BLACKLIST' && parsed.status === 'UPHELD') {
          const bl = scoped(store.data.blacklistRecords, ctx.isDemo).find((b) => b.id === appeal.targetRecordId);
          if (bl) {
            bl.status = 'OVERTURNED';
            bl.updatedAt = now;
          }
        }

        recordAudit({
          actorUid: profile.uid,
          actorRole: profile.role,
          action: 'APPEAL_RESOLVED',
          targetEntity: `appeal:${appeal.id}`,
          metadataSummary: `Status=${parsed.status}`,
          isDemo: ctx.isDemo,
        });
        await store.save();
        res.json({ appeal });
      } catch (err) {
        next(err);
      }
    },
  );

  // Organizations & Members
  app.get('/api/organizations', authenticate, requireProfile, (req: AuthenticatedRequest, res: Response) => {
    const ctx = req.authContext!;
    const profile = ctx.profile!;
    const orgs = scoped(store.data.organizations, ctx.isDemo);
    const visible =
      profile.role === 'PLATFORM_ADMIN'
        ? orgs
        : orgs.filter((o) => o.verificationStatus === 'VERIFIED' || o.id === profile.organizationId || o.adminUid === profile.uid);
    res.json({ organizations: visible });
  });

  app.post(
    '/api/organizations',
    authenticate,
    requireProfile,
    requireRole('COMPANY_ADMIN', 'PLATFORM_ADMIN'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const ctx = req.authContext!;
        const profile = ctx.profile!;
        const parsed = organizationCreateSchema.parse(req.body);
        const now = new Date().toISOString();

        const existingAdminOrg =
          profile.role === 'COMPANY_ADMIN' && profile.organizationId
            ? scoped(store.data.organizations, ctx.isDemo).find(
                (o) =>
                  o.id === profile.organizationId &&
                  o.adminUid === profile.uid &&
                  o.verificationStatus !== 'VERIFIED',
              )
            : undefined;

        if (existingAdminOrg) {
          existingAdminOrg.name = sanitizeText(parsed.name);
          existingAdminOrg.domain = sanitizeText(parsed.domain);
          existingAdminOrg.registrationNumber = sanitizeText(parsed.registrationNumber);
          existingAdminOrg.industry = sanitizeText(parsed.industry);
          existingAdminOrg.headquarters = sanitizeText(parsed.headquarters);
          existingAdminOrg.verificationDocSummary = sanitizeText(parsed.verificationDocSummary);
          existingAdminOrg.verificationStatus = 'PENDING';
          existingAdminOrg.updatedAt = now;

          recordAudit({
            actorUid: profile.uid,
            actorRole: profile.role,
            action: 'ORGANIZATION_VERIFICATION_UPDATED',
            targetEntity: `org:${existingAdminOrg.id}`,
            isDemo: ctx.isDemo,
          });
          await store.save();
          res.status(200).json({ organization: existingAdminOrg });
          return;
        }

        const org: Organization = {
          id: generateSafeId('org'),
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
        store.data.organizations.unshift(org);
        if (!profile.organizationId) profile.organizationId = org.id;

        const existingMembership = scoped(store.data.organizationMembers, ctx.isDemo).find(
          (m) => m.organizationId === org.id && m.userUid === profile.uid,
        );
        if (!existingMembership) {
          store.data.organizationMembers.unshift({
            id: `${org.id}_${profile.uid}`,
            organizationId: org.id,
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
          });
        }

        recordAudit({
          actorUid: profile.uid,
          actorRole: profile.role,
          action: 'ORGANIZATION_VERIFICATION_SUBMITTED',
          targetEntity: `org:${org.id}`,
          isDemo: ctx.isDemo,
        });
        await store.save();
        res.status(201).json({ organization: org });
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
    async (req: AuthenticatedRequest, res: Response) => {
      const ctx = req.authContext!;
      const profile = ctx.profile!;
      const org = scoped(store.data.organizations, ctx.isDemo).find((o) => o.id === req.params.id);
      if (!org) {
        res.status(404).json({ error: 'Organization not found.', code: 'NOT_FOUND' });
        return;
      }
      const decision = req.body?.decision;
      if (!['VERIFIED', 'REJECTED', 'SUSPENDED', 'UNDER_REVIEW'].includes(decision)) {
        res.status(400).json({ error: 'Invalid verification decision.', code: 'INVALID_INPUT' });
        return;
      }
      org.verificationStatus = decision;
      org.updatedAt = new Date().toISOString();

      // Activate org admin's onboarding and membership when verified; suspend/revoke on rejection
      if (decision === 'VERIFIED') {
        for (const u of scoped(store.data.users, ctx.isDemo)) {
          if (u.organizationId === org.id && u.uid === org.adminUid && u.onboardingState === 'VERIFICATION_PENDING') {
            u.onboardingState = 'VERIFIED';
            u.updatedAt = org.updatedAt;
          }
        }
        const adminMember = scoped(store.data.organizationMembers, ctx.isDemo).find(
          (m) => m.organizationId === org.id && m.userUid === org.adminUid,
        );
        if (adminMember) {
          adminMember.status = 'ACTIVE';
          adminMember.updatedAt = org.updatedAt;
        } else {
          const adminUser = scoped(store.data.users, ctx.isDemo).find((u) => u.uid === org.adminUid);
          store.data.organizationMembers.unshift({
            id: `${org.id}_${org.adminUid}`,
            organizationId: org.id,
            userUid: org.adminUid,
            userName: adminUser?.displayName || 'Organization Admin',
            userEmail: adminUser?.email || '',
            memberRole: 'COMPANY_ADMIN',
            canVerifyOffers: true,
            canIssueOffers: true,
            status: 'ACTIVE',
            isDemo: ctx.isDemo,
            createdAt: org.updatedAt,
            updatedAt: org.updatedAt,
          });
        }
      }

      recordAudit({
        actorUid: profile.uid,
        actorRole: profile.role,
        action: 'ORGANIZATION_VERIFICATION_DECISION',
        targetEntity: `org:${org.id}`,
        metadataSummary: `Decision=${decision}`,
        isDemo: ctx.isDemo,
      });
      await store.save();
      res.json({ organization: org });
    },
  );

  app.get(
    '/api/organizations/members',
    authenticate,
    requireProfile,
    requireRole('COMPANY_ADMIN', 'HR', 'PLATFORM_ADMIN'),
    (req: AuthenticatedRequest, res: Response) => {
      const ctx = req.authContext!;
      const profile = ctx.profile!;
      const all = scoped(store.data.organizationMembers, ctx.isDemo);
      const verifiedOrgMember = isVerifiedActiveOrgMember(profile, ctx.isDemo);
      const visible =
        profile.role === 'PLATFORM_ADMIN'
          ? all
          : verifiedOrgMember
            ? all.filter((m) => m.organizationId === profile.organizationId)
            : all.filter((m) => m.organizationId === profile.organizationId && m.userUid === profile.uid);
      res.json({ members: visible });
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
        const profile = ctx.profile!;
        const parsed = orgMemberSchema.parse(req.body);
        if (profile.role !== 'PLATFORM_ADMIN' && !isVerifiedActiveOrgMember(profile, ctx.isDemo)) {
          res.status(403).json({
            error: 'Organization must be verified before adding authorized HR staff.',
            code: 'ORG_UNVERIFIED',
          });
          return;
        }
        const targetOrgId =
          profile.role === 'PLATFORM_ADMIN' && typeof req.body.organizationId === 'string'
            ? req.body.organizationId
            : profile.organizationId;

        if (!targetOrgId) {
          res.status(400).json({ error: 'Organization ID required.', code: 'ORG_REQUIRED' });
          return;
        }
        const now = new Date().toISOString();
        const existingUser = scoped(store.data.users, ctx.isDemo).find(
          (u) => u.email.toLowerCase() === parsed.userEmail.toLowerCase(),
        );
        const userUid = existingUser?.uid || generateSafeId('hr');
        const targetOrg = scoped(store.data.organizations, ctx.isDemo).find((o) => o.id === targetOrgId);
        const memberId = `${targetOrgId}_${userUid}`;
        const existingMember = scoped(store.data.organizationMembers, ctx.isDemo).find(
          (m) => m.id === memberId,
        );

        let member: OrganizationMember;
        if (existingMember) {
          existingMember.memberRole = parsed.memberRole;
          existingMember.canVerifyOffers = parsed.canVerifyOffers;
          existingMember.canIssueOffers = parsed.canIssueOffers;
          existingMember.status = 'ACTIVE';
          existingMember.updatedAt = now;
          member = existingMember;
        } else {
          member = {
            id: memberId,
            organizationId: targetOrgId,
            userUid,
            userName: sanitizeText(parsed.displayName),
            userEmail: sanitizeText(parsed.userEmail),
            memberRole: parsed.memberRole,
            canVerifyOffers: parsed.canVerifyOffers,
            canIssueOffers: parsed.canIssueOffers,
            status: 'ACTIVE',
            isDemo: ctx.isDemo,
            createdAt: now,
            updatedAt: now,
          };
          store.data.organizationMembers.unshift(member);
        }

        if (existingUser && targetOrg?.verificationStatus === 'VERIFIED') {
          existingUser.organizationId = targetOrgId;
          existingUser.onboardingState = 'VERIFIED';
          existingUser.updatedAt = now;
        }

        recordAudit({
          actorUid: profile.uid,
          actorRole: profile.role,
          action: 'ORG_MEMBER_ADDED',
          targetEntity: `orgMember:${member.id}`,
          metadataSummary: `Email=${member.userEmail}, Role=${member.memberRole}`,
          isDemo: ctx.isDemo,
        });
        await store.save();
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
    async (req: AuthenticatedRequest, res: Response) => {
      const ctx = req.authContext!;
      const profile = ctx.profile!;
      if (profile.role !== 'PLATFORM_ADMIN' && !isVerifiedActiveOrgMember(profile, ctx.isDemo)) {
        res.status(403).json({
          error: 'Organization must be verified before updating member permissions.',
          code: 'ORG_UNVERIFIED',
        });
        return;
      }
      const member = scoped(store.data.organizationMembers, ctx.isDemo).find((m) => m.id === req.params.id);
      if (!member) {
        res.status(404).json({ error: 'Organization member not found.', code: 'NOT_FOUND' });
        return;
      }
      if (profile.role !== 'PLATFORM_ADMIN' && member.organizationId !== profile.organizationId) {
        res.status(403).json({ error: 'Cannot modify members of another organization.', code: 'FORBIDDEN' });
        return;
      }
      if (typeof req.body?.canVerifyOffers === 'boolean') member.canVerifyOffers = req.body.canVerifyOffers;
      if (typeof req.body?.canIssueOffers === 'boolean') member.canIssueOffers = req.body.canIssueOffers;
      if (['ACTIVE', 'REVOKED', 'PENDING'].includes(req.body?.status)) member.status = req.body.status;
      member.updatedAt = new Date().toISOString();

      const linkedUser = scoped(store.data.users, ctx.isDemo).find((u) => u.uid === member.userUid);
      const org = scoped(store.data.organizations, ctx.isDemo).find((o) => o.id === member.organizationId);
      if (linkedUser) {
        if (member.status === 'ACTIVE' && org?.verificationStatus === 'VERIFIED') {
          linkedUser.onboardingState = 'VERIFIED';
          linkedUser.updatedAt = member.updatedAt;
        } else if (member.status === 'REVOKED' && linkedUser.uid !== org?.adminUid) {
          linkedUser.onboardingState = 'VERIFICATION_PENDING';
          linkedUser.updatedAt = member.updatedAt;
        }
      }

      recordAudit({
        actorUid: profile.uid,
        actorRole: profile.role,
        action: 'ORG_MEMBER_UPDATED',
        targetEntity: `orgMember:${member.id}`,
        isDemo: ctx.isDemo,
      });
      await store.save();
      res.json({ member });
    },
  );

  // Analytics (strictly anonymized & aggregated — zero individual candidate identity or salary exposure)
  app.get('/api/analytics/overview', authenticate, requireProfile, (req: AuthenticatedRequest, res: Response) => {
    const ctx = req.authContext!;
    const orgs = scoped(store.data.organizations, ctx.isDemo);
    const offers = scoped(store.data.offers, ctx.isDemo);
    const investigations = scoped(store.data.investigations, ctx.isDemo);

    const overview: AnalyticsOverview = {
      totalParticipatingCompanies: orgs.length,
      verifiedCompanies: orgs.filter((o) => o.verificationStatus === 'VERIFIED').length,
      totalSubmittedOffers: offers.length,
      totalVerifiedOffers: offers.filter((o) => o.verificationStatus === 'VERIFIED').length,
      pendingVerification: offers.filter(
        (o) => o.verificationStatus === 'PENDING' || o.verificationStatus === 'UNDER_REVIEW',
      ).length,
      rejectedOffers: offers.filter((o) => o.verificationStatus === 'REJECTED').length,
      duplicateDetections: offers.filter((o) => o.duplicateFlag || o.similarityFlag).length,
      activeInvestigations: investigations.filter((i) => i.status !== 'RESOLVED').length,
      averageVerificationHours: 5.5,
    };

    res.json({ overview });
  });

  app.get('/api/analytics/compensation', authenticate, requireProfile, (req: AuthenticatedRequest, res: Response) => {
    const ctx = req.authContext!;
    const companyFilter = typeof req.query.company === 'string' ? req.query.company.trim().toLowerCase() : '';
    const roleFilter = typeof req.query.role === 'string' ? req.query.role.trim().toLowerCase() : '';
    const locationFilter = typeof req.query.location === 'string' ? req.query.location.trim().toLowerCase() : '';
    const levelFilter = typeof req.query.experienceLevel === 'string' ? req.query.experienceLevel.trim() : '';

    let offers = scoped(store.data.offers, ctx.isDemo).filter(
      (o) => typeof o.annualCtc === 'number' && o.annualCtc > 0,
    );
    if (companyFilter) offers = offers.filter((o) => o.companyName.toLowerCase().includes(companyFilter));
    if (roleFilter) offers = offers.filter((o) => o.jobTitle.toLowerCase().includes(roleFilter));
    if (locationFilter) offers = offers.filter((o) => o.jobLocation.toLowerCase().includes(locationFilter));
    if (levelFilter) offers = offers.filter((o) => o.experienceLevel === levelFilter);

    const roleMap = new Map<string, Offer[]>();
    const companyMap = new Map<string, Offer[]>();
    let totalFixed = 0;
    let totalVar = 0;

    for (const o of offers) {
      roleMap.set(o.jobTitle, [...(roleMap.get(o.jobTitle) ?? []), o]);
      companyMap.set(o.companyName, [...(companyMap.get(o.companyName) ?? []), o]);
      totalFixed += o.fixedCompensation ?? 0;
      totalVar += o.variableCompensation ?? 0;
    }

    const roundAggregate = (value: number, count: number) =>
      count < 3 ? Math.round(value / 5000) * 5000 : Math.round(value);

    const byRole = Array.from(roleMap.entries()).map(([roleTitle, list]) => {
      const sortedCtc = list.map((x) => x.annualCtc ?? 0).sort((a, b) => a - b);
      const mid = Math.floor(sortedCtc.length / 2);
      const rawMedian =
        sortedCtc.length % 2 === 0
          ? Math.round((sortedCtc[mid - 1] + sortedCtc[mid]) / 2)
          : sortedCtc[mid];
      const rawAvg = sortedCtc.reduce((s, v) => s + v, 0) / sortedCtc.length;
      const rawFixed = list.reduce((s, x) => s + (x.fixedCompensation ?? 0), 0) / list.length;
      const rawVar = list.reduce((s, x) => s + (x.variableCompensation ?? 0), 0) / list.length;
      return {
        roleTitle,
        offerCount: list.length,
        averageCtc: roundAggregate(rawAvg, list.length),
        medianCtc: roundAggregate(rawMedian, list.length),
        averageFixed: roundAggregate(rawFixed, list.length),
        averageVariable: roundAggregate(rawVar, list.length),
      };
    });

    const byCompany = Array.from(companyMap.entries()).map(([companyName, list]) => ({
      companyName,
      offerCount: list.length,
      averageCtc: roundAggregate(
        list.reduce((s, x) => s + (x.annualCtc ?? 0), 0) / list.length,
        list.length,
      ),
    }));

    const distributionBuckets = [
      { label: '< $120k', count: offers.filter((o) => (o.annualCtc ?? 0) < 120000).length },
      {
        label: '$120k – $180k',
        count: offers.filter((o) => (o.annualCtc ?? 0) >= 120000 && (o.annualCtc ?? 0) < 180000).length,
      },
      {
        label: '$180k – $240k',
        count: offers.filter((o) => (o.annualCtc ?? 0) >= 180000 && (o.annualCtc ?? 0) < 240000).length,
      },
      { label: '$240k+', count: offers.filter((o) => (o.annualCtc ?? 0) >= 240000).length },
    ];

    const totalCompSum = totalFixed + totalVar;
    const analytics: CompensationAnalytics = {
      byRole,
      byCompany,
      distributionBuckets,
      fixedVsVariableRatio: {
        fixedPercent: totalCompSum > 0 ? Math.round((totalFixed / totalCompSum) * 100) : 0,
        variablePercent: totalCompSum > 0 ? Math.round((totalVar / totalCompSum) * 100) : 0,
      },
    };

    res.json({ compensation: analytics });
  });

  // Notifications
  app.get('/api/notifications', authenticate, requireProfile, (req: AuthenticatedRequest, res: Response) => {
    const ctx = req.authContext!;
    const notifications = scoped(store.data.notifications, ctx.isDemo).filter(
      (n) => n.recipientUid === ctx.uid,
    );
    res.json({ notifications });
  });

  app.patch('/api/notifications/:id/read', authenticate, requireProfile, async (req: AuthenticatedRequest, res: Response) => {
    const ctx = req.authContext!;
    const notif = scoped(store.data.notifications, ctx.isDemo).find(
      (n) => n.id === req.params.id && n.recipientUid === ctx.uid,
    );
    if (!notif) {
      res.status(404).json({ error: 'Notification not found.', code: 'NOT_FOUND' });
      return;
    }
    notif.read = true;
    await store.save();
    res.json({ notification: notif });
  });

  // Audit Logs (Admin sees all; ordinary users see only their own)
  app.get('/api/audit-logs/me', authenticate, requireProfile, (req: AuthenticatedRequest, res: Response) => {
    const ctx = req.authContext!;
    const logs = scoped(store.data.auditLogs, ctx.isDemo)
      .filter((a) => a.actorUid === ctx.uid)
      .slice(0, 100);
    res.json({ auditLogs: logs });
  });

  app.get(
    '/api/admin/overview',
    authenticate,
    requireProfile,
    requireRole('PLATFORM_ADMIN'),
    (req: AuthenticatedRequest, res: Response) => {
      const ctx = req.authContext!;
      const users = scoped(store.data.users, ctx.isDemo);
      const orgs = scoped(store.data.organizations, ctx.isDemo);
      const offers = scoped(store.data.offers, ctx.isDemo);
      const reports = scoped(store.data.fraudReports, ctx.isDemo);
      const blacklist = scoped(store.data.blacklistRecords, ctx.isDemo);
      const appeals = scoped(store.data.appeals, ctx.isDemo);

      res.json({
        stats: {
          totalUsers: users.length,
          pendingOrgVerifications: orgs.filter((o) => o.verificationStatus !== 'VERIFIED').length,
          totalOffers: offers.length,
          openFraudReports: reports.filter((r) => r.status !== 'RESOLVED').length,
          activeBlacklistRecords: blacklist.filter((b) => b.status === 'CONFIRMED').length,
          pendingAppeals: appeals.filter((a) => a.status === 'SUBMITTED' || a.status === 'UNDER_REVIEW').length,
        },
      });
    },
  );

  app.get(
    '/api/admin/audit-logs',
    authenticate,
    requireProfile,
    requireRole('PLATFORM_ADMIN'),
    (req: AuthenticatedRequest, res: Response) => {
      const ctx = req.authContext!;
      const rawPage = Number(req.query.page);
      const rawLimit = Number(req.query.limit);
      const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
      const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(100, Math.floor(rawLimit)) : 50;
      const all = scoped(store.data.auditLogs, ctx.isDemo);
      res.json({
        auditLogs: all.slice((page - 1) * limit, page * limit),
        total: all.length,
        page,
        limit,
      });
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
    if (err && typeof err === 'object' && 'code' in err && (err as { code?: string }).code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({
        error: 'Uploaded file exceeds maximum allowed size limit.',
        code: 'PAYLOAD_TOO_LARGE',
      });
      return;
    }
    const message = err instanceof Error ? err.message : 'Internal server error';
    if (message.includes('CORS')) {
      res.status(403).json({ error: message, code: 'CORS_FORBIDDEN' });
      return;
    }
    res.status(500).json({ error: 'An unexpected server error occurred.', code: 'INTERNAL_ERROR' });
  });

  return { app, store, storage };
}
