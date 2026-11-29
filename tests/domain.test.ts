import { describe, expect, it, vi } from 'vitest';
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
import { computeAnalyticsOverview, computeCompensationAnalytics } from '../server/analytics.ts';
import { loadServerConfig, validateServerConfig, type ServerConfig } from '../server/config.ts';
import { sha256Hex, validatePdfSignature } from '../server/security.ts';
import { buildMinimalPdfBuffer } from '../server/samplePdf.ts';
import { GcsPrivateStorageAdapter, StorageUnavailableError } from '../server/storage.ts';
import type {
  ConsentRequest,
  Offer,
  Organization,
  VerificationEvent,
  VerificationRequest,
} from '../src/shared/types.ts';

function makeOffer(overrides: Partial<Offer>): Offer {
  return {
    id: 'o1',
    internalOfferId: 'OT-2026-TEST1',
    externalOfferCode: 'EXT-1',
    candidateUid: 'cand1',
    candidateName: 'Maya Lin',
    organizationId: 'org_acme',
    companyName: 'Acme Cloud',
    jobTitle: 'Backend Engineer',
    jobLocation: 'San Francisco',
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
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeBaseProdConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    nodeEnv: 'production',
    isProduction: true,
    isTest: false,
    port: 8080,
    databaseDriver: 'firestore',
    storageDriver: 'gcs',
    gcsBucketName: 'offertrust-private-vault',
    sessionSigningSecret: 'a-very-long-random-production-secret-32chars',
    bootstrapAdminEmails: ['admin@offertrust.org'],
    allowedCorsOrigins: ['https://offertrust.example.com'],
    appUrl: 'https://offertrust.example.com',
    maxPdfUploadBytes: 5 * 1024 * 1024,
    enableDemoMode: true,
    checkRevokedTokens: true,
    firebase: {
      projectId: 'data-blend-vc62s',
      firestoreDatabaseId: 'ai-studio-db8ae481-3793-430e-8784-4f30045b0e1c',
    },
    ...overrides,
  };
}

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
    expect(validatePdfSignature(Buffer.from('<html>not a pdf</html>'), 5 * 1024 * 1024).valid).toBe(
      false,
    );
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
    const offer = makeOffer({
      annualCtc: 190000,
      fixedCompensation: 160000,
      variableCompensation: 30000,
    });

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

describe('OfferTrust Analytics Accuracy & Privacy Suppression Tests', () => {
  it('computes real verification duration from timestamps and returns null when no offers are decided', () => {
    const orgs: Organization[] = [
      {
        id: 'org1',
        name: 'Acme',
        domain: 'acme.com',
        verificationStatus: 'VERIFIED',
        adminUid: 'a1',
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z',
      },
    ];

    const pendingOnly = computeAnalyticsOverview({
      organizations: orgs,
      offers: [makeOffer({ id: 'o_pend', verificationStatus: 'PENDING' })],
      investigations: [],
      verificationRequests: [],
      verificationEvents: [],
    });
    expect(pendingOnly.averageVerificationHours).toBeNull();
    expect(pendingOnly.decidedOfferCount).toBe(0);

    const offers: Offer[] = [
      makeOffer({
        id: 'o1',
        verificationStatus: 'VERIFIED',
        createdAt: '2026-11-01T00:00:00.000Z',
      }),
      makeOffer({
        id: 'o2',
        verificationStatus: 'REJECTED',
        createdAt: '2026-11-02T00:00:00.000Z',
      }),
    ];
    const reqs: VerificationRequest[] = [
      {
        id: 'vr1',
        offerId: 'o1',
        candidateUid: 'cand1',
        status: 'VERIFIED',
        stage: 'FINAL_DECISION',
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T02:00:00.000Z',
      },
      {
        id: 'vr2',
        offerId: 'o2',
        candidateUid: 'cand2',
        status: 'REJECTED',
        stage: 'FINAL_DECISION',
        createdAt: '2026-11-02T00:00:00.000Z',
        updatedAt: '2026-11-02T04:00:00.000Z',
      },
    ];
    const events: VerificationEvent[] = [
      {
        id: 've1',
        offerId: 'o1',
        reviewerUid: 'hr1',
        previousStatus: 'PENDING',
        newStatus: 'VERIFIED',
        reason: 'Verified',
        createdAt: '2026-11-01T02:00:00.000Z',
      },
      {
        id: 've2',
        offerId: 'o2',
        reviewerUid: 'hr1',
        previousStatus: 'PENDING',
        newStatus: 'REJECTED',
        reason: 'Mismatch',
        createdAt: '2026-11-02T04:00:00.000Z',
      },
    ];

    const decided = computeAnalyticsOverview({
      organizations: orgs,
      offers,
      investigations: [],
      verificationRequests: reqs,
      verificationEvents: events,
    });
    expect(decided.averageVerificationHours).toBe(3);
    expect(decided.decidedOfferCount).toBe(2);
  });

  it('groups compensation strictly by currency and suppresses cohorts smaller than 3', () => {
    const offers: Offer[] = [
      // 3 USD Backend Engineer offers -> exposed
      makeOffer({
        id: 'u1',
        jobTitle: 'Backend Engineer',
        currency: 'USD',
        annualCtc: 160000,
        fixedCompensation: 140000,
        variableCompensation: 20000,
      }),
      makeOffer({
        id: 'u2',
        jobTitle: 'Backend Engineer',
        currency: 'USD',
        annualCtc: 180000,
        fixedCompensation: 150000,
        variableCompensation: 30000,
      }),
      makeOffer({
        id: 'u3',
        jobTitle: 'Backend Engineer',
        currency: 'USD',
        annualCtc: 200000,
        fixedCompensation: 160000,
        variableCompensation: 40000,
      }),
      // 2 INR Backend Engineer offers -> separate currency group AND suppressed (n < 3)
      makeOffer({
        id: 'i1',
        jobTitle: 'Backend Engineer',
        currency: 'INR',
        annualCtc: 3200000,
        fixedCompensation: 2800000,
        variableCompensation: 400000,
      }),
      makeOffer({
        id: 'i2',
        jobTitle: 'Backend Engineer',
        currency: 'INR',
        annualCtc: 3600000,
        fixedCompensation: 3100000,
        variableCompensation: 500000,
      }),
    ];

    const result = computeCompensationAnalytics(offers);
    expect(result.privacyCohortThreshold).toBe(3);

    const usdRole = result.byRole.find(
      (r) => r.roleTitle === 'Backend Engineer' && r.currency === 'USD',
    );
    const inrRole = result.byRole.find(
      (r) => r.roleTitle === 'Backend Engineer' && r.currency === 'INR',
    );

    expect(usdRole).toBeDefined();
    expect(usdRole?.suppressed).toBe(false);
    expect(usdRole?.averageCtc).toBe(180000);
    expect(usdRole?.medianCtc).toBe(180000);

    expect(inrRole).toBeDefined();
    expect(inrRole?.suppressed).toBe(true);
    expect(inrRole?.averageCtc).toBeNull();
    expect(inrRole?.medianCtc).toBeNull();

    const inrCur = result.byCurrency.find((c) => c.currency === 'INR');
    expect(inrCur?.suppressed).toBe(true);
    expect(inrCur?.distributionBuckets).toEqual([]);
    expect(inrCur?.fixedVsVariableRatio).toEqual({ fixedPercent: null, variablePercent: null });
  });
});

describe('OfferTrust Production Configuration & Private GCS Validation Tests', () => {
  it('rejects insecure or incomplete production configurations cleanly', () => {
    expect(() =>
      validateServerConfig(makeBaseProdConfig({ storageDriver: 'gcs', gcsBucketName: '' })),
    ).toThrow(/GCS_BUCKET_NAME/);

    expect(() => validateServerConfig(makeBaseProdConfig({ databaseDriver: 'memory' }))).toThrow(
      /DATABASE_DRIVER/,
    );

    expect(() =>
      validateServerConfig(makeBaseProdConfig({ sessionSigningSecret: 'too-short' })),
    ).toThrow(/SESSION_SIGNING_SECRET/);

    expect(() => validateServerConfig(makeBaseProdConfig({ allowedCorsOrigins: ['*'] }))).toThrow(
      /ALLOWED_CORS_ORIGINS/,
    );

    expect(() =>
      validateServerConfig(makeBaseProdConfig({ bootstrapAdminEmails: ['not-an-email'] })),
    ).toThrow(/BOOTSTRAP_ADMIN_EMAILS/);

    expect(() => validateServerConfig(makeBaseProdConfig())).not.toThrow();
    expect(loadServerConfig().bootstrapAdminEmails).not.toContain('arivumathi224@gmail.com');
  });

  it('verifies GCS bucket health, hardening warnings, and fail-closed StorageUnavailableError', async () => {
    expect(() => new GcsPrivateStorageAdapter('')).toThrow(/GCS_BUCKET_NAME/);

    const mockBucket = {
      exists: vi.fn().mockResolvedValue([true]),
      getMetadata: vi.fn().mockResolvedValue([
        {
          iamConfiguration: {
            uniformBucketLevelAccess: { enabled: true },
            publicAccessPrevention: 'enforced',
          },
        },
      ]),
      file: vi.fn().mockReturnValue({
        save: vi.fn().mockRejectedValue(new Error('permission denied')),
        exists: vi.fn().mockRejectedValue(new Error('network timeout')),
        download: vi.fn(),
      }),
    } as unknown as ConstructorParameters<typeof GcsPrivateStorageAdapter>[1];

    const adapter = new GcsPrivateStorageAdapter('offertrust-private-vault', mockBucket);
    const health = await adapter.checkHealth();
    expect(health.ok).toBe(true);
    expect(health.uniformBucketLevelAccess).toBe(true);
    expect(health.publicAccessPrevention).toBe('enforced');

    await expect(adapter.putPrivateObject('safe-doc.pdf', Buffer.from('%PDF-1.4'))).rejects.toThrow(
      StorageUnavailableError,
    );
    await expect(adapter.exists('safe-doc.pdf')).rejects.toThrow(StorageUnavailableError);
    await expect(() =>
      adapter.putPrivateObject('../escape.pdf', Buffer.from('%PDF')),
    ).rejects.toThrow();
  });
});
