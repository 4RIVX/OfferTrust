import { z } from 'zod';

export const safeIdRegex = /^[a-zA-Z0-9_-]{1,128}$/;

export const onboardingSchema = z.object({
  displayName: z.string().trim().min(2, 'Full name is required').max(120),
  role: z.enum(['CANDIDATE', 'HR', 'COMPANY_ADMIN', 'PLACEMENT_COORDINATOR', 'PLATFORM_ADMIN']),
  organizationName: z.string().trim().max(160).optional(),
  organizationDomain: z.string().trim().max(120).optional(),
  phone: z.string().trim().max(32).optional(),
  location: z.string().trim().max(120).optional(),
  headline: z.string().trim().max(160).optional(),
});

export const profileUpdateSchema = z.object({
  displayName: z.string().trim().min(2).max(120).optional(),
  phone: z.string().trim().max(32).optional(),
  location: z.string().trim().max(120).optional(),
  headline: z.string().trim().max(160).optional(),
});

export const createOfferSchema = z.object({
  companyName: z.string().trim().min(2, 'Company name is required').max(160),
  organizationId: z.string().trim().max(128).optional(),
  jobTitle: z.string().trim().min(2, 'Job title is required').max(160),
  jobLocation: z.string().trim().min(2, 'Job location is required').max(120),
  experienceLevel: z.enum(['ENTRY', 'MID', 'SENIOR', 'LEAD', 'EXECUTIVE']).default('MID'),
  annualCtc: z.coerce.number().min(0, 'Annual CTC must be zero or positive').max(100000000),
  fixedCompensation: z.coerce
    .number()
    .min(0, 'Fixed compensation must be zero or positive')
    .max(100000000),
  variableCompensation: z.coerce
    .number()
    .min(0, 'Variable compensation must be zero or positive')
    .max(100000000),
  currency: z.string().trim().min(3).max(6).default('USD'),
  joiningDate: z.string().trim().min(4, 'Joining date is required').max(32),
  expiryDate: z.string().trim().min(4, 'Expiry date is required').max(32),
  externalOfferCode: z.string().trim().min(2, 'Offer identifier is required').max(64),
  candidateUid: z.string().trim().max(128).optional(),
  candidateName: z.string().trim().max(120).optional(),
  documentId: z.string().trim().max(128).optional(),
  acknowledgeDiscrepancy: z.boolean().optional(),
});

export const updateOfferStatusSchema = z.object({
  offerStatus: z.enum(['OFFERED', 'ACCEPTED', 'DECLINED', 'WITHDRAWN', 'JOINED']),
});

export const verifyOfferDecisionSchema = z.object({
  decision: z.enum(['UNDER_REVIEW', 'VERIFIED', 'REJECTED']),
  reason: z.string().trim().min(5, 'A clear decision reason (min 5 chars) is required').max(500),
});

export const consentRequestSchema = z.object({
  offerId: z.string().trim().regex(safeIdRegex, 'Invalid offer ID'),
  requestedFields: z.string().trim().min(3).max(240),
  expiryHours: z.coerce.number().int().min(1).max(720).default(72),
});

export const fraudReportSchema = z.object({
  category: z.enum([
    'FAKE_OFFER_LETTER',
    'MODIFIED_COMPENSATION',
    'IMPERSONATED_COMPANY',
    'FAKE_HR_IDENTITY',
    'DUPLICATE_OFFER',
    'MISLEADING_INFORMATION',
    'OTHER',
  ]),
  relatedOfferId: z.string().trim().regex(safeIdRegex, 'Invalid offer reference'),
  description: z
    .string()
    .trim()
    .min(10, 'Provide at least 10 characters describing the issue')
    .max(2000),
  supportingEvidence: z.string().trim().max(1000).optional(),
});

export const investigationUpdateSchema = z.object({
  status: z.enum(['UNDER_INVESTIGATION', 'EVIDENCE_REQUESTED', 'DECISION_PENDING', 'RESOLVED']),
  findings: z.string().trim().min(5).max(2000),
});

export const evidenceRecordSchema = z.object({
  evidenceType: z.string().trim().min(2).max(64),
  summary: z.string().trim().min(5).max(1000),
  /** Evidence is submitted unverified; admin verifies separately */
  verifiedByAdmin: z.boolean().default(false),
});

export const blacklistDecisionSchema = z.object({
  entityType: z.enum(['CANDIDATE', 'HR', 'COMPANY']),
  targetEntityId: z.string().trim().regex(safeIdRegex, 'Invalid target entity ID'),
  targetLabel: z.string().trim().min(2).max(160).optional(),
  investigationId: z.string().trim().regex(safeIdRegex, 'Investigation reference is required'),
  evidenceRecordId: z.string().trim().regex(safeIdRegex, 'Verified evidence record is required'),
  reason: z.string().trim().min(10, 'Decision reason must be at least 10 characters').max(1000),
  status: z.enum(['UNDER_INVESTIGATION', 'CONFIRMED', 'SUSPENDED', 'OVERTURNED']),
});

export const appealSchema = z.object({
  targetRecordId: z.string().trim().regex(safeIdRegex, 'Invalid target record ID'),
  targetType: z.enum(['BLACKLIST', 'OFFER_REJECTION']),
  statement: z.string().trim().min(10, 'Appeal statement must be at least 10 characters').max(2000),
});

export const resolveAppealSchema = z.object({
  status: z.enum(['UNDER_REVIEW', 'UPHELD', 'DENIED']),
  resolutionNote: z.string().trim().min(5).max(1000),
});

export const organizationCreateSchema = z.object({
  name: z.string().trim().min(2).max(160),
  domain: z.string().trim().min(3).max(120),
  registrationNumber: z.string().trim().min(2).max(80),
  industry: z.string().trim().min(2).max(80),
  headquarters: z.string().trim().min(2).max(120),
  verificationDocSummary: z.string().trim().min(10).max(500),
});

export const orgMemberSchema = z.object({
  userEmail: z.string().email().max(254),
  displayName: z.string().trim().min(2).max(120),
  memberRole: z.enum(['HR', 'COMPANY_ADMIN']),
  canVerifyOffers: z.boolean(),
  canIssueOffers: z.boolean(),
});

export const aiExtractedOfferSchema = z.object({
  companyName: z.string().nullable(),
  candidateName: z.string().nullable(),
  jobTitle: z.string().nullable(),
  annualCtc: z.number().nullable(),
  fixedCompensation: z.number().nullable(),
  variableCompensation: z.number().nullable(),
  offerId: z.string().nullable(),
  joiningDate: z.string().nullable(),
  expiryDate: z.string().nullable(),
  issuingAuthority: z.string().nullable(),
  anomalyWarnings: z.array(z.string()).default([]),
});
