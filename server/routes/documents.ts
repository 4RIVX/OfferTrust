import { Router } from 'express';
import type { NextFunction, Response } from 'express';
import { calculateTextSimilarity, normalizeDocumentText } from '../../src/shared/domain.ts';
import type { OfferDocument } from '../../src/shared/types.ts';
import { analyzeOfferWithGemini, extractPdfText, redactPiiForAi } from '../geminiExtractor.ts';
import { type AuthenticatedRequest, requireProfile } from '../middleware/auth.ts';
import { generateSafeId, sanitizeText, sha256Hex, validatePdfSignature } from '../security.ts';
import type { RouteDependencies } from './types.ts';

export function createDocumentsRouter(dependencies: RouteDependencies) {
  const { authenticate, upload, maxUploadBytes, storage, helpers } = dependencies;
  const { repoFor, buildAudit, isVerifiedActiveOrgMember } = helpers;
  const router = Router();

  router.post(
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
        const exactDuplicate = await repo.findDocumentBySha256(sha256);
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
          const existingDocs = await repo.listOfferDocuments();
          for (const doc of existingDocs) {
            if (!doc.normalizedText) continue;
            const similarity = calculateTextSimilarity(normalizedText, doc.normalizedText);
            if (similarity > highestSimilarity) {
              highestSimilarity = similarity;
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
              .filter((user) => user.role === 'PLATFORM_ADMIN')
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

  router.get(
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
            : ((await repo.listOffers()).find((offer) => offer.documentId === docRecord.id) ??
              null);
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

  return router;
}
