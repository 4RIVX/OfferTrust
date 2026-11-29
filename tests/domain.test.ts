import { describe, expect, it } from 'vitest';
import {
  calculateTextSimilarity,
  canRolePerform,
  isConsentActive,
  normalizeDocumentText,
  redactOfferForViewer,
  validateCompensationBreakdown,
  validateOfferStatusTransition,
  validateVerificationTransition,
} from '../src/shared/domain.ts';
import { sha256Hex, validatePdfSignature } from '../server/security.ts';
import { buildMinimalPdfBuffer } from '../server/samplePdf.ts';
import type { ConsentRequest, Offer } from '../src/shared/types.ts';

describe('OfferTrust Core Domain Unit Tests', () => {
  it('validates compensation breakdown and flags discrepancy when fixed + variable > CTC', () => {
    const clean = validateCompensationBreakdown(180000, 150000, 30000);
    expect(clean.valid).toBe(true);
    expect(clean.hasDiscrepancyWarning).toBe(false);
    expect(clean.fixedRatioPercent).toBe(83);

    const discrepant = validateCompensationBreakdown(150000, 130000, 40000);
    expect(discrepant.valid).toBe(true);
    expect(discrepant.hasDiscrepancyWarning).toBe(true);
    expect(discrepant.discrepancyAmount).toBe(20000);
  });

  it('rejects negative compensation values', () => {
    const invalid = validateCompensationBreakdown(100000, -5000, 10000);
    expect(invalid.valid).toBe(false);
  });

  it('computes deterministic SHA-256 fingerprints and validates PDF magic bytes', () => {
    const pdf = buildMinimalPdfBuffer(['Acme Corp Offer', 'CTC USD 150000']);
    const hashA = sha256Hex(pdf);
    const hashB = sha256Hex(pdf);
    expect(hashA).toHaveLength(64);
    expect(hashA).toBe(hashB);

    expect(validatePdfSignature(pdf, 5 * 1024 * 1024).valid).toBe(true);
    expect(validatePdfSignature(Buffer.from('<html>not a pdf</html>'), 5 * 1024 * 1024).valid).toBe(false);
  });

  it('detects normalized document text similarity without false positives on distinct texts', () => {
    const a = normalizeDocumentText('Acme Cloud Systems Offer Letter Senior Engineer 185000');
    const b = normalizeDocumentText('Acme Cloud Systems Offer Letter Senior Engineer 185000 USD');
    const c = normalizeDocumentText('Helios Robotics Hardware Technician Austin Texas 90000');

    expect(calculateTextSimilarity(a, b)).toBeGreaterThan(0.8);
    expect(calculateTextSimilarity(a, c)).toBeLessThan(0.2);
  });

  it('enforces consent expiration and immediate revocation', () => {
    const activeConsent: ConsentRequest = {
      id: 'c1',
      offerId: 'o1',
      candidateUid: 'cand1',
      requestingHrUid: 'hr1',
      organizationId: 'org1',
      requestedFields: 'CTC',
      status: 'APPROVED',
      createdAt: '2026-11-01T00:00:00.000Z',
      expiresAt: '2027-01-01T00:00:00.000Z',
    };
    expect(isConsentActive(activeConsent, '2026-11-15T00:00:00.000Z')).toBe(true);
    expect(isConsentActive(activeConsent, '2027-02-01T00:00:00.000Z')).toBe(false);

    const revokedConsent: ConsentRequest = {
      ...activeConsent,
      status: 'REVOKED',
      revokedAt: '2026-11-10T00:00:00.000Z',
    };
    expect(isConsentActive(revokedConsent, '2026-11-15T00:00:00.000Z')).toBe(false);
  });

  it('redacts compensation unless viewer is owner, admin, issuing org, or has active consent', () => {
    const offer: Offer = {
      id: 'o1',
      internalOfferId: 'OT-2026-TEST1',
      externalOfferCode: 'EXT-1',
      candidateUid: 'cand1',
      candidateName: 'Maya Lin',
      organizationId: 'org_acme',
      companyName: 'Acme',
      jobTitle: 'Engineer',
      jobLocation: 'SF',
      experienceLevel: 'SENIOR',
      annualCtc: 190000,
      fixedCompensation: 160000,
      variableCompensation: 30000,
      currency: 'USD',
      compensationDiscrepancyWarning: false,
      joiningDate: '2027-01-10',
      expiryDate: '2026-12-20',
      offerStatus: 'OFFERED',
      verificationStatus: 'VERIFIED',
      duplicateFlag: false,
      similarityFlag: false,
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    };

    const unconsentedHrView = redactOfferForViewer(offer, 'hr_ext', 'HR', 'org_other', []);
    expect(unconsentedHrView.compensationRedacted).toBe(true);
    expect(unconsentedHrView.annualCtc).toBeNull();

    const approvedConsent: ConsentRequest = {
      id: 'c1',
      offerId: 'o1',
      candidateUid: 'cand1',
      requestingHrUid: 'hr_ext',
      organizationId: 'org_other',
      requestedFields: 'CTC',
      status: 'APPROVED',
      createdAt: '2026-11-01T00:00:00.000Z',
      expiresAt: '2027-12-01T00:00:00.000Z',
    };
    const consentedHrView = redactOfferForViewer(
      offer,
      'hr_ext',
      'HR',
      'org_other',
      [approvedConsent],
      '2026-11-15T00:00:00.000Z',
    );
    expect(consentedHrView.compensationRedacted).toBe(false);
    expect(consentedHrView.annualCtc).toBe(190000);

    const unverifiedSameOrgHr = redactOfferForViewer(
      offer,
      'hr_unverified',
      'HR',
      'org_acme',
      [],
      undefined,
      false,
    );
    expect(unverifiedSameOrgHr.compensationRedacted).toBe(true);
    expect(unverifiedSameOrgHr.annualCtc).toBeNull();

    const coordinatorView = redactOfferForViewer(
      offer,
      'coord_1',
      'PLACEMENT_COORDINATOR',
      undefined,
      [],
    );
    expect(coordinatorView.compensationRedacted).toBe(true);
    expect(coordinatorView.annualCtc).toBeNull();
    expect(coordinatorView.candidateUid).toBe('redacted');
    expect(coordinatorView.candidateName).toBe('Candidate (Protected)');
    expect(coordinatorView.externalOfferCode).toBe('REDACTED');
  });

  it('enforces valid offer lifecycle transitions and blocks candidate self-verification', () => {
    expect(validateOfferStatusTransition('OFFERED', 'ACCEPTED').allowed).toBe(true);
    expect(validateOfferStatusTransition('WITHDRAWN', 'ACCEPTED').allowed).toBe(false);

    const selfVerify = validateVerificationTransition({
      currentStatus: 'PENDING',
      nextStatus: 'VERIFIED',
      actorUid: 'cand1',
      actorRole: 'CANDIDATE',
      offerCandidateUid: 'cand1',
      offerOrgId: 'org_acme',
    });
    expect(selfVerify.allowed).toBe(false);

    const crossOrgVerify = validateVerificationTransition({
      currentStatus: 'PENDING',
      nextStatus: 'VERIFIED',
      actorUid: 'hr_other',
      actorRole: 'HR',
      actorOrgId: 'org_other',
      offerCandidateUid: 'cand1',
      offerOrgId: 'org_acme',
      canVerifyOffers: true,
    });
    expect(crossOrgVerify.allowed).toBe(false);
  });

  it('enforces role permission matrix boundaries', () => {
    expect(canRolePerform('CANDIDATE', 'UPLOAD_OFFER')).toBe(true);
    expect(canRolePerform('CANDIDATE', 'MANAGE_BLACKLIST')).toBe(false);
    expect(canRolePerform('PLATFORM_ADMIN', 'MANAGE_BLACKLIST')).toBe(true);
    expect(canRolePerform('HR', 'REQUEST_CONSENT')).toBe(true);
    expect(canRolePerform('PLACEMENT_COORDINATOR', 'VERIFY_OFFER')).toBe(false);
  });
});
