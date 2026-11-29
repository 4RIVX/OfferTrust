import { Router } from 'express';
import type { NextFunction, Response } from 'express';
import {
  isConsentActive,
  matchesOfferSearch,
  paginateItems,
  redactOfferForViewer,
  sortOffersNewestFirst,
  validateCompensationBreakdown,
} from '../../src/shared/domain.ts';
import type { OfferSearchField } from '../../src/shared/domain.ts';
import type { Offer, OfferDocument, Organization } from '../../src/shared/types.ts';
import {
  createOfferSchema,
  updateOfferStatusSchema,
  verifyOfferDecisionSchema,
} from '../../src/shared/schemas.ts';
import { type AuthenticatedRequest, requireProfile, requireRole } from '../middleware/auth.ts';
import { generateInternalOfferId, generateSafeId, sanitizeText } from '../security.ts';
import type { RouteDependencies } from './types.ts';

export function createOffersRouter(dependencies: RouteDependencies) {
  const { authenticate, helpers } = dependencies;
  const { repoFor, parsePagination, buildAudit, isVerifiedActiveOrgMember } = helpers;
  const router = Router();

  router.get(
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

  router.post(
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
          if (origDoc && origDoc.offerId !== 'pending_link') duplicateOfOfferId = origDoc.offerId;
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

  router.get(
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
              const activeConsentOfferIds = new Set(
                consents
                  .filter(
                    (consent) =>
                      consent.requestingHrUid === profile.uid && isConsentActive(consent),
                  )
                  .map((consent) => consent.offerId),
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
        const paged = visible.map((offer) =>
          redactOfferForViewer(
            offer,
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

  router.get(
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
            (consent) =>
              consent.offerId === offer.id &&
              consent.requestingHrUid === profile.uid &&
              isConsentActive(consent),
          );
        const hasConsentThread =
          verifiedOrgMember &&
          consents.some(
            (consent) => consent.offerId === offer.id && consent.requestingHrUid === profile.uid,
          );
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
          res
            .status(403)
            .json({ error: 'You are not authorized to access this offer.', code: 'FORBIDDEN' });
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

  router.patch(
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

  router.post(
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

  router.get(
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

  return router;
}
