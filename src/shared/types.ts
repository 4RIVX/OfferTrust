export const USER_ROLES = {
  CANDIDATE: 'CANDIDATE',
  HR: 'HR',
  COMPANY_ADMIN: 'COMPANY_ADMIN',
  PLACEMENT_COORDINATOR: 'PLACEMENT_COORDINATOR',
  PLATFORM_ADMIN: 'PLATFORM_ADMIN',
} as const;
export type UserRole = (typeof USER_ROLES)[keyof typeof USER_ROLES];

export const ONBOARDING_STATES = {
  PROFILE_INCOMPLETE: 'PROFILE_INCOMPLETE',
  VERIFICATION_PENDING: 'VERIFICATION_PENDING',
  VERIFIED: 'VERIFIED',
  REJECTED: 'REJECTED',
  SUSPENDED: 'SUSPENDED',
} as const;
export type OnboardingState = (typeof ONBOARDING_STATES)[keyof typeof ONBOARDING_STATES];

export const OFFER_STATUSES = {
  OFFERED: 'OFFERED',
  ACCEPTED: 'ACCEPTED',
  DECLINED: 'DECLINED',
  WITHDRAWN: 'WITHDRAWN',
  JOINED: 'JOINED',
} as const;
export type OfferStatus = (typeof OFFER_STATUSES)[keyof typeof OFFER_STATUSES];

export const VERIFICATION_STATUSES = {
  PENDING: 'PENDING',
  UNDER_REVIEW: 'UNDER_REVIEW',
  VERIFIED: 'VERIFIED',
  REJECTED: 'REJECTED',
  EXPIRED: 'EXPIRED',
  SUSPENDED: 'SUSPENDED',
} as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[keyof typeof VERIFICATION_STATUSES];

export const VERIFICATION_STAGES = {
  FILE_VALIDATION: 'FILE_VALIDATION',
  DUPLICATE_CHECK: 'DUPLICATE_CHECK',
  AI_EXTRACTION: 'AI_EXTRACTION',
  COMPANY_MATCH: 'COMPANY_MATCH',
  FINAL_DECISION: 'FINAL_DECISION',
} as const;
export type VerificationStage = (typeof VERIFICATION_STAGES)[keyof typeof VERIFICATION_STAGES];

export const CONSENT_STATUSES = {
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
  REVOKED: 'REVOKED',
  EXPIRED: 'EXPIRED',
} as const;
export type ConsentStatus = (typeof CONSENT_STATUSES)[keyof typeof CONSENT_STATUSES];

export const FRAUD_CATEGORIES = {
  FAKE_OFFER_LETTER: 'FAKE_OFFER_LETTER',
  MODIFIED_COMPENSATION: 'MODIFIED_COMPENSATION',
  IMPERSONATED_COMPANY: 'IMPERSONATED_COMPANY',
  FAKE_HR_IDENTITY: 'FAKE_HR_IDENTITY',
  DUPLICATE_OFFER: 'DUPLICATE_OFFER',
  MISLEADING_INFORMATION: 'MISLEADING_INFORMATION',
  OTHER: 'OTHER',
} as const;
export type FraudCategory = (typeof FRAUD_CATEGORIES)[keyof typeof FRAUD_CATEGORIES];

export const FRAUD_REPORT_STATUSES = {
  REPORT_SUBMITTED: 'REPORT_SUBMITTED',
  UNDER_INVESTIGATION: 'UNDER_INVESTIGATION',
  EVIDENCE_REQUESTED: 'EVIDENCE_REQUESTED',
  DECISION_PENDING: 'DECISION_PENDING',
  RESOLVED: 'RESOLVED',
  APPEALED: 'APPEALED',
} as const;
export type FraudReportStatus = (typeof FRAUD_REPORT_STATUSES)[keyof typeof FRAUD_REPORT_STATUSES];

export const BLACKLIST_ENTITY_TYPES = {
  CANDIDATE: 'CANDIDATE',
  HR: 'HR',
  COMPANY: 'COMPANY',
} as const;
export type BlacklistEntityType =
  (typeof BLACKLIST_ENTITY_TYPES)[keyof typeof BLACKLIST_ENTITY_TYPES];

export const BLACKLIST_STATUSES = {
  UNDER_INVESTIGATION: 'UNDER_INVESTIGATION',
  CONFIRMED: 'CONFIRMED',
  APPEALED: 'APPEALED',
  OVERTURNED: 'OVERTURNED',
  SUSPENDED: 'SUSPENDED',
} as const;
export type BlacklistStatus = (typeof BLACKLIST_STATUSES)[keyof typeof BLACKLIST_STATUSES];

export const APPEAL_STATUSES = {
  SUBMITTED: 'SUBMITTED',
  UNDER_REVIEW: 'UNDER_REVIEW',
  UPHELD: 'UPHELD',
  DENIED: 'DENIED',
} as const;
export type AppealStatus = (typeof APPEAL_STATUSES)[keyof typeof APPEAL_STATUSES];

export const EXPERIENCE_LEVELS = {
  ENTRY: 'ENTRY',
  MID: 'MID',
  SENIOR: 'SENIOR',
  LEAD: 'LEAD',
  EXECUTIVE: 'EXECUTIVE',
} as const;
export type ExperienceLevel = (typeof EXPERIENCE_LEVELS)[keyof typeof EXPERIENCE_LEVELS];

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  onboardingState: OnboardingState;
  organizationId?: string;
  phone?: string;
  location?: string;
  headline?: string;
  isDemo?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Organization {
  id: string;
  name: string;
  domain: string;
  registrationNumber?: string;
  industry?: string;
  headquarters?: string;
  verificationStatus: VerificationStatus;
  adminUid: string;
  verificationDocSummary?: string;
  isDemo?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface OrganizationMember {
  id: string;
  organizationId: string;
  userUid: string;
  userName?: string;
  userEmail?: string;
  memberRole: 'HR' | 'COMPANY_ADMIN';
  canVerifyOffers: boolean;
  canIssueOffers: boolean;
  status: 'PENDING' | 'ACTIVE' | 'REVOKED';
  isDemo?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AIExtractedOfferFields {
  companyName: string | null;
  candidateName: string | null;
  jobTitle: string | null;
  annualCtc: number | null;
  fixedCompensation: number | null;
  variableCompensation: number | null;
  offerId: string | null;
  joiningDate: string | null;
  expiryDate: string | null;
  issuingAuthority: string | null;
  anomalyWarnings: string[];
  disclaimer: string;
}

export interface Offer {
  id: string;
  internalOfferId: string;
  externalOfferCode: string;
  candidateUid: string;
  candidateName: string;
  organizationId?: string;
  companyName: string;
  jobTitle: string;
  jobLocation: string;
  experienceLevel: ExperienceLevel;
  annualCtc: number | null;
  fixedCompensation: number | null;
  variableCompensation: number | null;
  currency: string;
  compensationRedacted?: boolean;
  compensationDiscrepancyWarning: boolean;
  joiningDate: string;
  expiryDate: string;
  offerStatus: OfferStatus;
  verificationStatus: VerificationStatus;
  rejectionReason?: string;
  documentId?: string;
  documentSha256?: string;
  duplicateFlag: boolean;
  duplicateOfOfferId?: string;
  similarityFlag: boolean;
  similarityScore?: number;
  aiExtraction?: AIExtractedOfferFields;
  issuedByHrUid?: string;
  isDemo?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface OfferDocument {
  id: string;
  offerId: string;
  ownerUid: string;
  originalFileName: string;
  mimeType: 'application/pdf';
  sizeBytes: number;
  sha256: string;
  storageKey: string;
  normalizedText?: string;
  extractedSummary?: string;
  aiExtraction?: AIExtractedOfferFields;
  duplicateOfDocumentId?: string;
  similarityScore?: number;
  isDemo?: boolean;
  createdAt: string;
}

export interface VerificationRequest {
  id: string;
  offerId: string;
  candidateUid: string;
  organizationId?: string;
  status: VerificationStatus;
  stage: VerificationStage;
  isDemo?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface VerificationEvent {
  id: string;
  offerId: string;
  reviewerUid: string;
  reviewerName?: string;
  previousStatus: string;
  newStatus: string;
  reason: string;
  isDemo?: boolean;
  createdAt: string;
}

export interface ConsentRequest {
  id: string;
  offerId: string;
  candidateUid: string;
  candidateName?: string;
  requestingHrUid: string;
  requestingHrName?: string;
  organizationId: string;
  organizationName?: string;
  requestedFields: string;
  status: ConsentStatus;
  createdAt: string;
  expiresAt: string;
  revokedAt?: string;
  isDemo?: boolean;
}

export interface FraudReport {
  id: string;
  category: FraudCategory;
  relatedOfferId: string;
  description: string;
  supportingEvidence?: string;
  reporterUid: string;
  reporterName?: string;
  status: FraudReportStatus;
  isDemo?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Investigation {
  id: string;
  fraudReportId: string;
  assignedAdminUid: string;
  status: 'UNDER_INVESTIGATION' | 'EVIDENCE_REQUESTED' | 'DECISION_PENDING' | 'RESOLVED';
  findings?: string;
  isDemo?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface EvidenceRecord {
  id: string;
  investigationId: string;
  submittedByUid: string;
  evidenceType: string;
  summary: string;
  /** SHA-256 hash of the attached evidence file, if any */
  attachmentSha256?: string;
  /** Private storage key for the evidence attachment */
  attachmentStorageKey?: string;
  /** Original filename of the attached evidence */
  attachmentFileName?: string;
  /** Size of the attached evidence file in bytes */
  attachmentSizeBytes?: number;
  /** Whether an admin has reviewed and verified this evidence */
  verifiedByAdmin: boolean;
  /** UID of the admin who verified (separate from submitter) */
  verifiedByAdminUid?: string;
  /** Timestamp when admin verification occurred */
  verifiedAt?: string;
  isDemo?: boolean;
  createdAt: string;
}

export interface BlacklistRecord {
  id: string;
  entityType: BlacklistEntityType;
  targetEntityId: string;
  targetLabel?: string;
  investigationId: string;
  evidenceRecordId: string;
  reviewerUid: string;
  reason: string;
  status: BlacklistStatus;
  isDemo?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Appeal {
  id: string;
  targetRecordId: string;
  targetType: 'BLACKLIST' | 'OFFER_REJECTION';
  appellantUid: string;
  statement: string;
  status: AppealStatus;
  resolutionNote?: string;
  isDemo?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationItem {
  id: string;
  recipientUid: string;
  title: string;
  message: string;
  read: boolean;
  isDemo?: boolean;
  createdAt: string;
}

export interface AuditLog {
  id: string;
  actorUid: string;
  actorRole: UserRole;
  action: string;
  targetEntity: string;
  correlationId: string;
  metadataSummary?: string;
  isDemo?: boolean;
  createdAt: string;
}

export interface AnalyticsOverview {
  totalParticipatingCompanies: number;
  verifiedCompanies: number;
  totalSubmittedOffers: number;
  totalVerifiedOffers: number;
  pendingVerification: number;
  rejectedOffers: number;
  duplicateDetections: number;
  activeInvestigations: number;
  averageVerificationHours: number | null;
  decidedOfferCount?: number;
}

export interface RoleCompensationAggregate {
  roleTitle: string;
  currency: string;
  offerCount: number;
  suppressed: boolean;
  averageCtc: number | null;
  medianCtc: number | null;
  averageFixed: number | null;
  averageVariable: number | null;
}

export interface CompanyCompensationAggregate {
  companyName: string;
  currency: string;
  offerCount: number;
  suppressed: boolean;
  averageCtc: number | null;
}

export interface CurrencyDistributionAggregate {
  currency: string;
  offerCount: number;
  suppressed: boolean;
  distributionBuckets: Array<{ label: string; count: number }>;
  fixedVsVariableRatio: { fixedPercent: number | null; variablePercent: number | null };
}

export interface CompensationAnalytics {
  byRole: RoleCompensationAggregate[];
  byCompany: CompanyCompensationAggregate[];
  byCurrency: CurrencyDistributionAggregate[];
  distributionBuckets: Array<{ label: string; count: number }>;
  fixedVsVariableRatio: { fixedPercent: number | null; variablePercent: number | null };
  privacyCohortThreshold: number;
}

export interface ApiErrorBody {
  error: string;
  code: string;
  details?: unknown;
}
