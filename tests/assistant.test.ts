import { describe, expect, it } from 'vitest';
import { buildGuidance } from '../server/assistant.ts';
import type { ConsentRequest, Offer, UserProfile, UserRole } from '../src/shared/types.ts';

const now = Date.parse('2026-11-29T12:00:00.000Z');
const dayMs = 24 * 60 * 60 * 1000;

function makeProfile(role: UserRole, overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    uid: 'user_1',
    email: 'user@example.com',
    displayName: 'Test User',
    role,
    onboardingState: 'VERIFIED',
    organizationId: 'org_acme',
    createdAt: new Date(now - 30 * dayMs).toISOString(),
    updatedAt: new Date(now - dayMs).toISOString(),
    ...overrides,
  };
}

function makeOffer(overrides: Partial<Offer> = {}): Offer {
  return {
    id: 'offer_1',
    internalOfferId: 'OT-2026-TEST1',
    externalOfferCode: 'EXT-1',
    candidateUid: 'candidate_1',
    candidateName: 'Candidate One',
    organizationId: 'org_acme',
    companyName: 'Acme Cloud',
    jobTitle: 'Backend Engineer',
    jobLocation: 'Remote',
    experienceLevel: 'SENIOR',
    annualCtc: 180000,
    fixedCompensation: 150000,
    variableCompensation: 30000,
    currency: 'USD',
    compensationDiscrepancyWarning: false,
    joiningDate: '2027-01-10',
    expiryDate: '2026-12-20',
    offerStatus: 'OFFERED',
    verificationStatus: 'VERIFIED',
    duplicateFlag: false,
    similarityFlag: false,
    createdAt: new Date(now - dayMs).toISOString(),
    updatedAt: new Date(now - dayMs).toISOString(),
    ...overrides,
  };
}

function makeConsent(overrides: Partial<ConsentRequest> = {}): ConsentRequest {
  return {
    id: 'consent_1',
    offerId: 'offer_1',
    candidateUid: 'candidate_1',
    requestingHrUid: 'hr_1',
    organizationId: 'org_acme',
    requestedFields: 'compensation',
    status: 'APPROVED',
    createdAt: new Date(now - dayMs).toISOString(),
    expiresAt: new Date(now + dayMs).toISOString(),
    ...overrides,
  };
}

describe('buildGuidance', () => {
  it('builds candidate guidance when no offers exist', () => {
    const result = buildGuidance(makeProfile('CANDIDATE'), {}, now);

    expect(result.summary).toBe(
      'You have 0 offer(s): 0 verified, 0 awaiting verification, and 0 pending compensation consent request(s).',
    );
    expect(result.items).toEqual([
      expect.objectContaining({
        title: 'Upload your first offer letter',
        priority: 'high',
        actionTo: '/offers/upload',
      }),
    ]);
  });

  it('orders candidate stale and expiring guidance by priority and honors the exact time boundaries', () => {
    const result = buildGuidance(
      makeProfile('CANDIDATE'),
      {
        offers: [
          makeOffer({
            id: 'stale',
            verificationStatus: 'PENDING',
            createdAt: new Date(now - 8 * dayMs).toISOString(),
          }),
          makeOffer({
            id: 'at-seven-days',
            verificationStatus: 'UNDER_REVIEW',
            createdAt: new Date(now - 7 * dayMs).toISOString(),
          }),
          makeOffer({ id: 'verified', verificationStatus: 'VERIFIED' }),
        ],
        consents: [
          makeConsent({
            id: 'pending',
            status: 'PENDING',
            expiresAt: new Date(now + dayMs).toISOString(),
          }),
          makeConsent({
            id: 'expires-at-48-hours',
            expiresAt: new Date(now + 48 * 60 * 60 * 1000).toISOString(),
          }),
          makeConsent({
            id: 'expires-after-48-hours',
            expiresAt: new Date(now + 48 * 60 * 60 * 1000 + 1).toISOString(),
          }),
        ],
      },
      now,
    );

    expect(result.items.map((item) => item.title)).toEqual([
      '1 compensation access request(s) pending',
      '1 offer(s) awaiting verification for over 7 days',
      '1 compensation consent(s) expiring soon',
      'Verification in progress',
    ]);
  });

  it('warns about duplicate fingerprints and ignores revoked or expired consent grants', () => {
    const result = buildGuidance(
      makeProfile('CANDIDATE'),
      {
        offers: [makeOffer({ duplicateFlag: true })],
        consents: [
          makeConsent({ id: 'active', expiresAt: new Date(now + dayMs).toISOString() }),
          makeConsent({
            id: 'revoked',
            revokedAt: new Date(now - dayMs).toISOString(),
            expiresAt: new Date(now + dayMs).toISOString(),
          }),
          makeConsent({ id: 'expired', expiresAt: new Date(now - dayMs).toISOString() }),
        ],
      },
      now,
    );

    expect(result.items.map((item) => item.title)).toEqual([
      'Duplicate document fingerprint detected',
      '1 compensation consent(s) expiring soon',
    ]);
    expect(result.items[0].priority).toBe('medium');
  });

  it('builds verified HR guidance with stale work and expiring consent in priority order', () => {
    const result = buildGuidance(
      makeProfile('HR'),
      {
        organizationMembership: { verified: true, organizationName: 'Acme Cloud' },
        offers: [
          makeOffer({
            id: 'stale',
            verificationStatus: 'PENDING',
            createdAt: new Date(now - 8 * dayMs).toISOString(),
          }),
          makeOffer({ id: 'recent', verificationStatus: 'UNDER_REVIEW' }),
        ],
        consents: [
          makeConsent({ id: 'expiring' }),
          makeConsent({ id: 'pending', status: 'PENDING' }),
        ],
      },
      now,
    );

    expect(result.summary).toContain(
      'Verified HR for Acme Cloud: 2 org offer(s) awaiting verification, 1 active candidate consent(s).',
    );
    expect(result.items.map((item) => item.title)).toEqual([
      '2 organization offer(s) awaiting review',
      '1 offer(s) awaiting review for over 7 days',
      '1 consent(s) expiring soon',
      'Consent-gated compensation policy',
    ]);
  });

  it('does not disclose organization offer counts to unverified HR members', () => {
    const result = buildGuidance(
      makeProfile('HR'),
      {
        organizationMembership: { verified: false },
        offers: [makeOffer({ verificationStatus: 'PENDING' })],
        consents: [],
      },
      now,
    );

    expect(result.summary).toContain('membership is pending verification');
    expect(result.summary).not.toContain('1 org offer');
    expect(result.items.map((item) => item.title)).toEqual(['Organization verification required']);
  });

  it('builds company-admin guidance for a verified organization', () => {
    const result = buildGuidance(
      makeProfile('COMPANY_ADMIN'),
      {
        organizationMembership: { verified: true, organizationName: 'Acme Cloud' },
        offers: [makeOffer({ verificationStatus: 'PENDING' }), makeOffer({ id: 'verified' })],
      },
      now,
    );

    expect(result.summary).toBe(
      'Acme Cloud is verified: 2 total offer(s), 1 awaiting verification.',
    );
    expect(result.items.map((item) => item.priority)).toEqual(['high', 'info']);
    expect(result.items[0].title).toBe('1 offer(s) awaiting verification');
  });

  it('does not include company offer details until organization membership is verified', () => {
    const result = buildGuidance(
      makeProfile('COMPANY_ADMIN'),
      {
        organizationMembership: { verified: false },
        offers: [makeOffer({ verificationStatus: 'PENDING' })],
      },
      now,
    );

    expect(result.summary).toContain('company verification is pending');
    expect(result.summary).not.toContain('1 total offer');
    expect(result.items.map((item) => item.title)).toEqual(['Complete organization verification']);
  });

  it('builds placement-coordinator aggregate guidance and includes the n < 3 suppression notice', () => {
    const result = buildGuidance(
      makeProfile('PLACEMENT_COORDINATOR'),
      {
        analyticsInputs: {
          organizations: [],
          offers: [makeOffer({ verificationStatus: 'PENDING' })],
          investigations: [],
          verificationRequests: [],
          verificationEvents: [],
        },
      },
      now,
    );

    expect(result.summary).toBe(
      'Cohort overview: 0 verified of 1 submitted offers across 0 verified companies.',
    );
    expect(result.items.map((item) => item.priority)).toEqual(['medium', 'info']);
    expect(
      result.items.find((item) => item.title === 'Privacy-preserving cohort analytics')?.detail,
    ).toContain('small cohorts (n < 3)');
  });

  it('builds platform-admin governance guidance from counts and unverified evidence', () => {
    const result = buildGuidance(
      makeProfile('PLATFORM_ADMIN'),
      {
        adminStats: { openFraudReports: 2, pendingOrgVerifications: 1, pendingAppeals: 1 },
        evidenceRecords: [
          {
            id: 'evidence_1',
            investigationId: 'investigation_1',
            submittedByUid: 'user_2',
            evidenceType: 'document',
            summary: 'Evidence summary',
            verifiedByAdmin: false,
            createdAt: new Date(now - dayMs).toISOString(),
          },
        ],
      },
      now,
    );

    expect(result.summary).toBe(
      'Governance queue: 2 open fraud report(s), 1 unverified evidence item(s), 1 pending org(s), 1 pending appeal(s).',
    );
    expect(result.items.map((item) => item.priority)).toEqual(['high', 'high', 'medium']);
    expect(result.items[0].title).toBe('1 evidence item(s) require independent verification');
  });
});
