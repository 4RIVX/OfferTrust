import type { ConsentRequest, Offer, OfferStatus, UserRole, VerificationStatus } from './types.ts';

export interface CompensationValidationResult {
  valid: boolean;
  totalComponentCompensation: number;
  discrepancyAmount: number;
  hasDiscrepancyWarning: boolean;
  warningMessage: string | null;
  fixedRatioPercent: number;
}

export type OfferSearchField =
  'internalOfferId' | 'externalOfferCode' | 'companyName' | 'jobTitle' | 'candidateName';

export function matchesOfferSearch(
  offer: Pick<Offer, OfferSearchField>,
  search: string,
  fields: readonly OfferSearchField[] = [
    'internalOfferId',
    'externalOfferCode',
    'companyName',
    'jobTitle',
    'candidateName',
  ],
): boolean {
  const normalizedSearch = search.trim().toLowerCase();
  return (
    !normalizedSearch ||
    fields.some((field) => offer[field].toLowerCase().includes(normalizedSearch))
  );
}

export function sortOffersNewestFirst(offers: readonly Offer[]): Offer[] {
  return [...offers].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function paginateItems<T>(items: readonly T[], limit: number, offset: number): T[] {
  return items.slice(offset, offset + limit);
}

export function validateCompensationBreakdown(
  annualCtc: number,
  fixedCompensation: number,
  variableCompensation: number,
): CompensationValidationResult {
  if (
    !Number.isFinite(annualCtc) ||
    !Number.isFinite(fixedCompensation) ||
    !Number.isFinite(variableCompensation) ||
    annualCtc < 0 ||
    fixedCompensation < 0 ||
    variableCompensation < 0
  ) {
    return {
      valid: false,
      totalComponentCompensation: 0,
      discrepancyAmount: 0,
      hasDiscrepancyWarning: true,
      warningMessage: 'Compensation values must be non-negative numbers.',
      fixedRatioPercent: 0,
    };
  }

  const totalComponentCompensation = fixedCompensation + variableCompensation;
  const discrepancyAmount = Math.max(0, totalComponentCompensation - annualCtc);
  const hasDiscrepancyWarning = totalComponentCompensation > annualCtc;
  const fixedRatioPercent =
    annualCtc > 0 ? Math.min(100, Math.round((fixedCompensation / annualCtc) * 100)) : 0;

  return {
    valid: true,
    totalComponentCompensation,
    discrepancyAmount,
    hasDiscrepancyWarning,
    warningMessage: hasDiscrepancyWarning
      ? `Fixed + Variable (${totalComponentCompensation.toLocaleString()}) exceeds declared Annual CTC (${annualCtc.toLocaleString()}) by ${discrepancyAmount.toLocaleString()}.`
      : null,
    fixedRatioPercent,
  };
}

const ALLOWED_OFFER_TRANSITIONS: Record<OfferStatus, OfferStatus[]> = {
  OFFERED: ['ACCEPTED', 'DECLINED', 'WITHDRAWN'],
  ACCEPTED: ['JOINED', 'WITHDRAWN', 'DECLINED'],
  DECLINED: [],
  WITHDRAWN: [],
  JOINED: [],
};

export function validateOfferStatusTransition(
  currentStatus: OfferStatus,
  nextStatus: OfferStatus,
): { allowed: boolean; reason?: string } {
  if (currentStatus === nextStatus) {
    return { allowed: true };
  }
  const allowedTargets = ALLOWED_OFFER_TRANSITIONS[currentStatus] || [];
  if (!allowedTargets.includes(nextStatus)) {
    return {
      allowed: false,
      reason: `Cannot transition offer lifecycle status from ${currentStatus} to ${nextStatus}.`,
    };
  }
  return { allowed: true };
}

export function validateVerificationTransition(params: {
  currentStatus: VerificationStatus;
  nextStatus: VerificationStatus;
  actorUid: string;
  actorRole: UserRole;
  actorOrgId?: string;
  offerCandidateUid: string;
  offerOrgId?: string;
  canVerifyOffers?: boolean;
}): { allowed: boolean; reason?: string } {
  const {
    currentStatus,
    nextStatus,
    actorUid,
    actorRole,
    actorOrgId,
    offerCandidateUid,
    offerOrgId,
    canVerifyOffers,
  } = params;

  if (actorUid === offerCandidateUid) {
    return { allowed: false, reason: 'Candidates cannot verify or finalize their own offers.' };
  }

  if (actorRole === 'CANDIDATE' || actorRole === 'PLACEMENT_COORDINATOR') {
    return { allowed: false, reason: 'Your role is not authorized to verify recruitment offers.' };
  }

  if (actorRole === 'HR' || actorRole === 'COMPANY_ADMIN') {
    if (!offerOrgId || !actorOrgId || actorOrgId !== offerOrgId) {
      return {
        allowed: false,
        reason:
          'Cross-organization offer verification is prohibited without explicit authorization.',
      };
    }
    if (actorRole === 'HR' && !canVerifyOffers) {
      return {
        allowed: false,
        reason: 'HR user does not hold offer verification permission for this organization.',
      };
    }
  }

  if (currentStatus === 'VERIFIED' && nextStatus !== 'VERIFIED' && actorRole !== 'PLATFORM_ADMIN') {
    return {
      allowed: false,
      reason: 'Only a Platform Administrator can overturn an already verified offer.',
    };
  }

  return { allowed: true };
}

export function isConsentActive(
  consent: Pick<ConsentRequest, 'status' | 'expiresAt' | 'revokedAt'>,
  nowIso: string = new Date().toISOString(),
): boolean {
  if (consent.status !== 'APPROVED') return false;
  if (consent.revokedAt) return false;
  const nowMs = Date.parse(nowIso);
  const expMs = Date.parse(consent.expiresAt);
  if (Number.isNaN(nowMs) || Number.isNaN(expMs)) return false;
  return expMs > nowMs;
}

export function normalizeDocumentText(rawText: string): string {
  return rawText
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function calculateTextSimilarity(textA: string, textB: string): number {
  const normA = normalizeDocumentText(textA);
  const normB = normalizeDocumentText(textB);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;

  const tokensA = new Set(normA.split(' ').filter((w) => w.length > 2));
  const tokensB = new Set(normB.split(' ').filter((w) => w.length > 2));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;

  let intersection = 0;
  for (const token of tokensA) {
    if (tokensB.has(token)) intersection++;
  }
  const union = tokensA.size + tokensB.size - intersection;
  return union === 0 ? 0 : Number((intersection / union).toFixed(4));
}

export function redactOfferForViewer(
  offer: Offer,
  viewerUid: string,
  viewerRole: UserRole,
  viewerOrgId: string | undefined,
  consents: ConsentRequest[],
  nowIso: string = new Date().toISOString(),
  hasVerifiedOrgMembership: boolean = true,
): Offer {
  const isCandidateOwner = offer.candidateUid === viewerUid;
  const isPlatformAdmin = viewerRole === 'PLATFORM_ADMIN';
  const isIssuingOrgAdminOrVerifier =
    hasVerifiedOrgMembership &&
    (viewerRole === 'COMPANY_ADMIN' || viewerRole === 'HR') &&
    Boolean(viewerOrgId) &&
    offer.organizationId === viewerOrgId;

  const hasActiveConsent = consents.some(
    (c) =>
      c.offerId === offer.id &&
      (c.requestingHrUid === viewerUid ||
        (hasVerifiedOrgMembership && viewerOrgId && c.organizationId === viewerOrgId)) &&
      isConsentActive(c, nowIso),
  );

  const sanitizedBase: Offer =
    viewerRole === 'PLACEMENT_COORDINATOR'
      ? {
          ...offer,
          candidateUid: 'redacted',
          candidateName: 'Candidate (Protected)',
          externalOfferCode: 'REDACTED',
        }
      : offer;

  if (isCandidateOwner || isPlatformAdmin || isIssuingOrgAdminOrVerifier || hasActiveConsent) {
    return {
      ...sanitizedBase,
      compensationRedacted: false,
    };
  }

  return {
    ...sanitizedBase,
    annualCtc: null,
    fixedCompensation: null,
    variableCompensation: null,
    compensationRedacted: true,
    aiExtraction: sanitizedBase.aiExtraction
      ? {
          ...sanitizedBase.aiExtraction,
          annualCtc: null,
          fixedCompensation: null,
          variableCompensation: null,
        }
      : undefined,
  };
}

export type PermissionAction =
  | 'UPLOAD_OFFER'
  | 'VERIFY_OFFER'
  | 'ISSUE_OFFER'
  | 'REQUEST_CONSENT'
  | 'APPROVE_CONSENT'
  | 'SUBMIT_FRAUD_REPORT'
  | 'MANAGE_INVESTIGATION'
  | 'MANAGE_BLACKLIST'
  | 'SUBMIT_APPEAL'
  | 'RESOLVE_APPEAL'
  | 'VIEW_AUDIT_LOGS'
  | 'VIEW_ANALYTICS'
  | 'MANAGE_ORG';

const ROLE_PERMISSION_MATRIX: Record<UserRole, PermissionAction[]> = {
  CANDIDATE: [
    'UPLOAD_OFFER',
    'APPROVE_CONSENT',
    'SUBMIT_FRAUD_REPORT',
    'SUBMIT_APPEAL',
    'VIEW_ANALYTICS',
  ],
  HR: [
    'VERIFY_OFFER',
    'ISSUE_OFFER',
    'REQUEST_CONSENT',
    'SUBMIT_FRAUD_REPORT',
    'SUBMIT_APPEAL',
    'VIEW_ANALYTICS',
  ],
  COMPANY_ADMIN: [
    'VERIFY_OFFER',
    'ISSUE_OFFER',
    'REQUEST_CONSENT',
    'SUBMIT_FRAUD_REPORT',
    'SUBMIT_APPEAL',
    'VIEW_ANALYTICS',
    'MANAGE_ORG',
  ],
  PLACEMENT_COORDINATOR: ['VIEW_ANALYTICS', 'SUBMIT_FRAUD_REPORT'],
  PLATFORM_ADMIN: [
    'VERIFY_OFFER',
    'SUBMIT_FRAUD_REPORT',
    'MANAGE_INVESTIGATION',
    'MANAGE_BLACKLIST',
    'RESOLVE_APPEAL',
    'VIEW_AUDIT_LOGS',
    'VIEW_ANALYTICS',
    'MANAGE_ORG',
  ],
};

export function canRolePerform(role: UserRole, action: PermissionAction): boolean {
  return ROLE_PERMISSION_MATRIX[role]?.includes(action) ?? false;
}
