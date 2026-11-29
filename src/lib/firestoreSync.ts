import type {
  Appeal,
  ConsentRequest,
  EvidenceRecord,
  FraudReport,
  Investigation,
  Offer,
  OfferDocument,
  Organization,
  OrganizationMember,
  UserProfile,
  VerificationEvent,
  VerificationRequest,
  BlacklistRecord,
} from '../shared/types';
import { syncDocumentToFirestore, updateFirestoreFields } from './firebase';

export async function syncUserProfileToFirestore(profile: UserProfile): Promise<void> {
  await syncDocumentToFirestore('users', profile.uid, {
    uid: profile.uid,
    email: profile.email,
    displayName: profile.displayName,
    role: profile.role,
    onboardingState: profile.onboardingState,
    organizationId: profile.organizationId || undefined,
    phone: profile.phone || undefined,
    location: profile.location || undefined,
    headline: profile.headline || undefined,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  });
}

export async function syncOrganizationToFirestore(org: Organization): Promise<void> {
  await syncDocumentToFirestore('organizations', org.id, {
    id: org.id,
    name: org.name,
    domain: org.domain,
    registrationNumber: org.registrationNumber || undefined,
    industry: org.industry || undefined,
    headquarters: org.headquarters || undefined,
    verificationStatus: org.verificationStatus,
    adminUid: org.adminUid,
    verificationDocSummary: org.verificationDocSummary || undefined,
    createdAt: org.createdAt,
    updatedAt: org.updatedAt,
  });
}

export async function syncOrgMemberToFirestore(member: OrganizationMember): Promise<void> {
  await syncDocumentToFirestore('organizationMembers', member.id, {
    id: member.id,
    organizationId: member.organizationId,
    userUid: member.userUid,
    memberRole: member.memberRole,
    canVerifyOffers: member.canVerifyOffers,
    canIssueOffers: member.canIssueOffers,
    status: member.status,
    createdAt: member.createdAt,
    updatedAt: member.updatedAt,
  });
}

export async function syncOfferToFirestore(offer: Offer): Promise<void> {
  if (
    typeof offer.annualCtc !== 'number' ||
    typeof offer.fixedCompensation !== 'number' ||
    typeof offer.variableCompensation !== 'number'
  ) {
    return;
  }
  await syncDocumentToFirestore('offers', offer.id, {
    id: offer.id,
    internalOfferId: offer.internalOfferId,
    externalOfferCode: offer.externalOfferCode,
    candidateUid: offer.candidateUid,
    candidateName: offer.candidateName || undefined,
    organizationId: offer.organizationId || undefined,
    companyName: offer.companyName,
    jobTitle: offer.jobTitle,
    jobLocation: offer.jobLocation,
    experienceLevel: offer.experienceLevel,
    annualCtc: offer.annualCtc,
    fixedCompensation: offer.fixedCompensation,
    variableCompensation: offer.variableCompensation,
    currency: offer.currency,
    compensationDiscrepancyWarning: offer.compensationDiscrepancyWarning,
    joiningDate: offer.joiningDate,
    expiryDate: offer.expiryDate,
    offerStatus: offer.offerStatus,
    verificationStatus: offer.verificationStatus,
    rejectionReason: offer.rejectionReason || undefined,
    documentId: offer.documentId || undefined,
    documentSha256: offer.documentSha256 || undefined,
    duplicateFlag: offer.duplicateFlag,
    similarityFlag: offer.similarityFlag,
    issuedByHrUid: offer.issuedByHrUid || undefined,
    createdAt: offer.createdAt,
    updatedAt: offer.updatedAt,
  });
}

export async function syncOfferDocumentToFirestore(docRecord: OfferDocument): Promise<void> {
  await syncDocumentToFirestore('offerDocuments', docRecord.id, {
    id: docRecord.id,
    offerId: docRecord.offerId,
    ownerUid: docRecord.ownerUid,
    originalFileName: docRecord.originalFileName,
    mimeType: docRecord.mimeType,
    sizeBytes: docRecord.sizeBytes,
    sha256: docRecord.sha256,
    storageKey: docRecord.storageKey,
    extractedSummary: docRecord.extractedSummary || undefined,
    duplicateOfDocumentId: docRecord.duplicateOfDocumentId || undefined,
    similarityScore: docRecord.similarityScore,
    createdAt: docRecord.createdAt,
  });
}

export async function syncVerificationRequestToFirestore(req: VerificationRequest): Promise<void> {
  await syncDocumentToFirestore('verificationRequests', req.id, {
    id: req.id,
    offerId: req.offerId,
    candidateUid: req.candidateUid,
    organizationId: req.organizationId || undefined,
    status: req.status,
    stage: req.stage,
    createdAt: req.createdAt,
    updatedAt: req.updatedAt,
  });
}

export async function syncVerificationEventToFirestore(event: VerificationEvent): Promise<void> {
  await syncDocumentToFirestore('verificationEvents', event.id, {
    id: event.id,
    offerId: event.offerId,
    reviewerUid: event.reviewerUid,
    previousStatus: event.previousStatus,
    newStatus: event.newStatus,
    reason: event.reason,
    createdAt: event.createdAt,
  });
}

export async function syncConsentRequestToFirestore(consent: ConsentRequest): Promise<void> {
  await syncDocumentToFirestore('consentRequests', consent.id, {
    id: consent.id,
    offerId: consent.offerId,
    candidateUid: consent.candidateUid,
    requestingHrUid: consent.requestingHrUid,
    organizationId: consent.organizationId,
    requestedFields: consent.requestedFields,
    status: consent.status,
    createdAt: consent.createdAt,
    expiresAt: consent.expiresAt,
    revokedAt: consent.revokedAt || undefined,
  });
}

export async function syncFraudReportToFirestore(report: FraudReport): Promise<void> {
  await syncDocumentToFirestore('fraudReports', report.id, {
    id: report.id,
    category: report.category,
    relatedOfferId: report.relatedOfferId,
    description: report.description,
    supportingEvidence: report.supportingEvidence || undefined,
    reporterUid: report.reporterUid,
    status: report.status,
    createdAt: report.createdAt,
    updatedAt: report.updatedAt,
  });
}

export async function syncInvestigationToFirestore(inv: Investigation): Promise<void> {
  await syncDocumentToFirestore('investigations', inv.id, {
    id: inv.id,
    fraudReportId: inv.fraudReportId,
    assignedAdminUid: inv.assignedAdminUid,
    status: inv.status,
    findings: inv.findings || undefined,
    createdAt: inv.createdAt,
    updatedAt: inv.updatedAt,
  });
}

export async function syncEvidenceRecordToFirestore(ev: EvidenceRecord): Promise<void> {
  await syncDocumentToFirestore('evidenceRecords', ev.id, {
    id: ev.id,
    investigationId: ev.investigationId,
    submittedByUid: ev.submittedByUid,
    evidenceType: ev.evidenceType,
    summary: ev.summary,
    verifiedByAdmin: ev.verifiedByAdmin,
    createdAt: ev.createdAt,
  });
}

export async function syncBlacklistRecordToFirestore(bl: BlacklistRecord): Promise<void> {
  await syncDocumentToFirestore('blacklistRecords', bl.id, {
    id: bl.id,
    entityType: bl.entityType,
    targetEntityId: bl.targetEntityId,
    investigationId: bl.investigationId,
    evidenceRecordId: bl.evidenceRecordId,
    reviewerUid: bl.reviewerUid,
    reason: bl.reason,
    status: bl.status,
    createdAt: bl.createdAt,
    updatedAt: bl.updatedAt,
  });
}

export async function syncAppealToFirestore(appeal: Appeal): Promise<void> {
  await syncDocumentToFirestore('appeals', appeal.id, {
    id: appeal.id,
    targetRecordId: appeal.targetRecordId,
    targetType: appeal.targetType,
    appellantUid: appeal.appellantUid,
    statement: appeal.statement,
    status: appeal.status,
    resolutionNote: appeal.resolutionNote || undefined,
    createdAt: appeal.createdAt,
    updatedAt: appeal.updatedAt,
  });
}

export { updateFirestoreFields };
