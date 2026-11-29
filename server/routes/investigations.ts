import { Router } from 'express';
import type { NextFunction, Response } from 'express';
import {
  evidenceRecordSchema,
  fraudReportSchema,
  investigationUpdateSchema,
} from '../../src/shared/schemas.ts';
import type { Investigation } from '../../src/shared/types.ts';
import { type AuthenticatedRequest, requireProfile, requireRole } from '../middleware/auth.ts';
import { generateSafeId, sanitizeText, sha256Hex } from '../security.ts';
import type { RouteDependencies } from './types.ts';

export function createInvestigationsRouter(dependencies: RouteDependencies) {
  const { authenticate, upload, storage, helpers } = dependencies;
  const { repoFor, buildAudit } = helpers;
  const router = Router();

  router.post(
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

  router.get(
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

  router.patch(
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

  router.get(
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

  router.post(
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

  router.get(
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

  router.post(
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

  return router;
}
