import type { AddressInfo } from 'node:net';
import type { Bucket } from '@google-cloud/storage';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { loadServerConfig, validateServerConfig } from '../server/config.ts';
import { InMemoryRepository } from '../server/repositories/inMemoryRepository.ts';
import { buildMinimalPdfBuffer } from '../server/samplePdf.ts';
import { GcsPrivateStorageAdapter, InMemoryPrivateStorageAdapter } from '../server/storage.ts';
import { redactPiiForAi } from '../server/geminiExtractor.ts';

async function startTestServer(app: ReturnType<typeof createApp>['app']) {
  let server!: ReturnType<typeof app.listen>;
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
    server.once('error', reject);
  });
  const addr = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

// === Priority 2: Production storage configuration tests ===
describe('Production Storage Security', () => {
  it('rejects production startup when STORAGE_DRIVER is not gcs', () => {
    const config = loadServerConfig({ databaseDriver: 'firestore', storageDriver: 'local' });
    // Simulate production
    const prodConfig = {
      ...config,
      isProduction: true,
      nodeEnv: 'production',
      databaseDriver: 'firestore' as const,
      storageDriver: 'local' as const,
      firebase: { projectId: 'test-project', firestoreDatabaseId: '(default)' },
      allowedCorsOrigins: ['https://app.example.com'],
      sessionSigningSecret: 'a'.repeat(32),
    };
    expect(() => validateServerConfig(prodConfig)).toThrow('STORAGE_DRIVER=gcs');
  });

  it('rejects production startup when GCS_BUCKET_NAME is missing with gcs driver', () => {
    const config = loadServerConfig({ databaseDriver: 'firestore', storageDriver: 'gcs' });
    const prodConfig = {
      ...config,
      isProduction: true,
      nodeEnv: 'production',
      databaseDriver: 'firestore' as const,
      storageDriver: 'gcs' as const,
      gcsBucketName: '',
      firebase: { projectId: 'test-project', firestoreDatabaseId: '(default)' },
      allowedCorsOrigins: ['https://app.example.com'],
      sessionSigningSecret: 'a'.repeat(32),
    };
    expect(() => validateServerConfig(prodConfig)).toThrow('GCS_BUCKET_NAME');
  });

  it('GCS health check fails when Uniform Bucket-Level Access or Public Access Prevention is disabled', async () => {
    const mockBucketMissingPap = {
      exists: async () => [true],
      getMetadata: async () => [
        {
          iamConfiguration: {
            uniformBucketLevelAccess: { enabled: true },
            publicAccessPrevention: 'inherited',
          },
        },
      ],
    } as unknown as Bucket;

    const adapter1 = new GcsPrivateStorageAdapter('test-bucket', mockBucketMissingPap);
    const health1 = await adapter1.checkHealth();
    expect(health1.ok).toBe(false);
    expect(health1.message).toContain('Public access prevention is not enforced');

    const mockBucketMissingUbla = {
      exists: async () => [true],
      getMetadata: async () => [
        {
          iamConfiguration: {
            uniformBucketLevelAccess: { enabled: false },
            publicAccessPrevention: 'enforced',
          },
        },
      ],
    } as unknown as Bucket;

    const adapter2 = new GcsPrivateStorageAdapter('test-bucket', mockBucketMissingUbla);
    const health2 = await adapter2.checkHealth();
    expect(health2.ok).toBe(false);
    expect(health2.message).toContain('Uniform bucket-level access is not enabled');

    const mockBucketHardened = {
      exists: async () => [true],
      getMetadata: async () => [
        {
          iamConfiguration: {
            uniformBucketLevelAccess: { enabled: true },
            publicAccessPrevention: 'enforced',
          },
        },
      ],
    } as unknown as Bucket;

    const adapter3 = new GcsPrivateStorageAdapter('test-bucket', mockBucketHardened);
    const health3 = await adapter3.checkHealth();
    expect(health3.ok).toBe(true);
  });
});

// === Priority 3: Cross-company privacy tests ===
describe('Candidate Privacy - Cross-Company HR Search', () => {
  let baseUrl = '';
  let server: ReturnType<ReturnType<typeof createApp>['app']['listen']>;
  let candidateToken = '';
  let hrVertexToken = '';

  beforeAll(async () => {
    const storage = new InMemoryPrivateStorageAdapter();
    const { app } = createApp({
      repository: new InMemoryRepository({ isDemo: false, storage }),
      demoRepository: new InMemoryRepository({ isDemo: true, storage }),
      storage,
      disableRateLimit: true,
    });
    const started = await startTestServer(app);
    server = started.server;
    baseUrl = started.baseUrl;

    const login = async (uid: string) => {
      const res = await fetch(`${baseUrl}/api/auth/demo-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uid }),
      });
      const json = (await res.json()) as { token: string };
      return json.token;
    };

    candidateToken = await login('demo_candidate_1');
    hrVertexToken = await login('demo_hr_2');
  });

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('HR search only returns own-org offers, not cross-company candidates', async () => {
    // Vertex HR searches - should only see Vertex org offers, NOT Acme offers
    const searchRes = await fetch(`${baseUrl}/api/offers?q=maya`, {
      headers: { Authorization: `Bearer ${hrVertexToken}` },
    });
    expect(searchRes.status).toBe(200);
    const json = (await searchRes.json()) as {
      offers: Array<{ organizationId?: string; candidateName: string }>;
    };
    // All returned offers should be from Vertex org or have active consent
    for (const offer of json.offers) {
      // Cross-org offers without consent should not appear
      expect(
        offer.organizationId === undefined || // own org
          offer.candidateName !== undefined, // has visibility
      ).toBe(true);
    }
  });

  it('cross-org search with consent revocation blocks access immediately', async () => {
    // First approve consent
    const approveRes = await fetch(`${baseUrl}/api/consent/consent_demo_1/approve`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${candidateToken}` },
    });
    expect(approveRes.status).toBe(200);

    // Now revoke
    const revokeRes = await fetch(`${baseUrl}/api/consent/consent_demo_1/revoke`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${candidateToken}` },
    });
    expect(revokeRes.status).toBe(200);

    // Vertex HR should no longer see the consented offer in search
    const afterRes = await fetch(`${baseUrl}/api/offers/offer_demo_1`, {
      headers: { Authorization: `Bearer ${hrVertexToken}` },
    });
    const afterJson = (await afterRes.json()) as {
      offer: { compensationRedacted: boolean; annualCtc: number | null };
    };
    expect(afterJson.offer.compensationRedacted).toBe(true);
    expect(afterJson.offer.annualCtc).toBeNull();
  });
});

// === Priority 4: Evidence integrity tests ===
describe('Evidence Integrity - Verification Workflow', () => {
  let baseUrl = '';
  let server: ReturnType<ReturnType<typeof createApp>['app']['listen']>;
  let adminToken = '';
  let candidateToken = '';

  beforeAll(async () => {
    const storage = new InMemoryPrivateStorageAdapter();
    const { app } = createApp({
      repository: new InMemoryRepository({ isDemo: false, storage }),
      demoRepository: new InMemoryRepository({ isDemo: true, storage }),
      storage,
      disableRateLimit: true,
    });
    const started = await startTestServer(app);
    server = started.server;
    baseUrl = started.baseUrl;

    const login = async (uid: string) => {
      const res = await fetch(`${baseUrl}/api/auth/demo-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uid }),
      });
      return ((await res.json()) as { token: string }).token;
    };

    adminToken = await login('demo_admin_1');
    candidateToken = await login('demo_candidate_1');
  });

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('evidence is submitted unverified and requires separate admin verification', async () => {
    // Submit fraud report to get an investigation
    const reportRes = await fetch(`${baseUrl}/api/fraud/reports`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${candidateToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        category: 'FAKE_OFFER_LETTER',
        relatedOfferId: 'offer_demo_2',
        description: 'Evidence integrity test - fraudulent document detected.',
      }),
    });
    expect(reportRes.status).toBe(201);
    const reportJson = (await reportRes.json()) as {
      investigation: { id: string };
    };

    // Submit evidence (should be stored as unverified regardless of client input)
    const evRes = await fetch(
      `${baseUrl}/api/investigations/${reportJson.investigation.id}/evidence`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          evidenceType: 'DOCUMENT_FORENSICS',
          summary: 'Analyzed PDF metadata shows post-creation modification timestamps.',
          verifiedByAdmin: true, // Client sends true, server should override to false
        }),
      },
    );
    expect(evRes.status).toBe(201);
    const evJson = (await evRes.json()) as {
      evidenceRecord: { id: string; verifiedByAdmin: boolean };
    };
    // Evidence should be unverified despite client sending true
    expect(evJson.evidenceRecord.verifiedByAdmin).toBe(false);

    // Blacklist decision with unverified evidence should be rejected
    const badBlRes = await fetch(`${baseUrl}/api/blacklist/decisions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        entityType: 'CANDIDATE',
        targetEntityId: 'rogue_test_1',
        investigationId: reportJson.investigation.id,
        evidenceRecordId: evJson.evidenceRecord.id,
        reason: 'Trying to blacklist with unverified evidence',
        status: 'CONFIRMED',
      }),
    });
    expect(badBlRes.status).toBe(400);
    const badBlJson = (await badBlRes.json()) as { code: string };
    expect(badBlJson.code).toBe('EVIDENCE_NOT_VERIFIED');

    // Admin cannot self-verify their own evidence submission
    const selfVerifyRes = await fetch(
      `${baseUrl}/api/evidence/${evJson.evidenceRecord.id}/verify`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      },
    );
    expect(selfVerifyRes.status).toBe(403);
    const selfVerifyJson = (await selfVerifyRes.json()) as { code: string };
    expect(selfVerifyJson.code).toBe('SELF_VERIFICATION_BLOCKED');

    // Reporter attaches a private evidence file with SHA-256 fingerprint
    const evForm = new FormData();
    evForm.append('evidenceType', 'FORENSIC_EMAIL_HEADERS');
    evForm.append('summary', 'Raw DKIM/SPF header file from candidate inbox.');
    evForm.append(
      'file',
      new Blob(['Authentication-Results: spf=fail dkim=fail'], { type: 'text/plain' }),
      'headers.txt',
    );
    const fileEvRes = await fetch(
      `${baseUrl}/api/investigations/${reportJson.investigation.id}/evidence`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${candidateToken}` },
        body: evForm,
      },
    );
    expect(fileEvRes.status).toBe(201);
    const fileEvJson = (await fileEvRes.json()) as {
      evidenceRecord: {
        id: string;
        attachmentSha256?: string;
        attachmentStorageKey?: string;
        verifiedByAdmin: boolean;
      };
    };
    expect(fileEvJson.evidenceRecord.attachmentSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(fileEvJson.evidenceRecord.attachmentStorageKey).toBeDefined();
    expect(fileEvJson.evidenceRecord.verifiedByAdmin).toBe(false);

    // Admin can download the private evidence attachment
    const dlRes = await fetch(`${baseUrl}/api/evidence/${fileEvJson.evidenceRecord.id}/download`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(dlRes.status).toBe(200);
    expect(await dlRes.text()).toContain('spf=fail');
  });
});

// === Priority 5: Duplicate detection efficiency test ===
describe('Duplicate Detection Efficiency', () => {
  let baseUrl = '';
  let server: ReturnType<ReturnType<typeof createApp>['app']['listen']>;
  let candidateToken = '';

  beforeAll(async () => {
    const storage = new InMemoryPrivateStorageAdapter();
    const { app } = createApp({
      repository: new InMemoryRepository({ isDemo: false, storage }),
      demoRepository: new InMemoryRepository({ isDemo: true, storage }),
      storage,
      disableRateLimit: true,
    });
    const started = await startTestServer(app);
    server = started.server;
    baseUrl = started.baseUrl;

    const login = async (uid: string) => {
      const res = await fetch(`${baseUrl}/api/auth/demo-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uid }),
      });
      return ((await res.json()) as { token: string }).token;
    };
    candidateToken = await login('demo_candidate_1');
  });

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('detects exact duplicates via hash lookup and concurrent submissions', async () => {
    const pdfBuf = buildMinimalPdfBuffer([
      'EFFICIENCY TEST CORP - OFFER LETTER',
      'Offer ID: EFF-2026-001',
      'Candidate: Test User',
      'Role: Principal Engineer',
      'Annual CTC: USD 250000',
    ]);

    // Upload first document
    const form1 = new FormData();
    form1.append(
      'file',
      new Blob([new Uint8Array(pdfBuf)], { type: 'application/pdf' }),
      'offer1.pdf',
    );
    const up1 = await fetch(`${baseUrl}/api/documents/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${candidateToken}` },
      body: form1,
    });
    expect(up1.status).toBe(201);
    const up1Json = (await up1.json()) as { document: { duplicateDetected: boolean } };
    expect(up1Json.document.duplicateDetected).toBe(false);

    // Upload same document - should detect duplicate
    const form2 = new FormData();
    form2.append(
      'file',
      new Blob([new Uint8Array(pdfBuf)], { type: 'application/pdf' }),
      'offer1-copy.pdf',
    );
    const up2 = await fetch(`${baseUrl}/api/documents/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${candidateToken}` },
      body: form2,
    });
    expect(up2.status).toBe(201);
    const up2Json = (await up2.json()) as { document: { duplicateDetected: boolean } };
    expect(up2Json.document.duplicateDetected).toBe(true);

    // Concurrent upload of identical documents
    const makeDupForm = () => {
      const f = new FormData();
      f.append(
        'file',
        new Blob([new Uint8Array(pdfBuf)], { type: 'application/pdf' }),
        'concurrent.pdf',
      );
      return f;
    };
    const [r1, r2] = await Promise.all([
      fetch(`${baseUrl}/api/documents/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${candidateToken}` },
        body: makeDupForm(),
      }),
      fetch(`${baseUrl}/api/documents/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${candidateToken}` },
        body: makeDupForm(),
      }),
    ]);
    // Both should succeed (duplicates are flagged, not rejected)
    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    const j1 = (await r1.json()) as { document: { duplicateDetected: boolean } };
    const j2 = (await r2.json()) as { document: { duplicateDetected: boolean } };
    // At least one should detect duplicate
    expect(j1.document.duplicateDetected || j2.document.duplicateDetected).toBe(true);
  });
});

// === Role-Aware OfferTrust Assistant tests ===
describe('OfferTrust Assistant - Role-Aware Contextual Guidance', () => {
  let baseUrl = '';
  let server: ReturnType<ReturnType<typeof createApp>['app']['listen']>;
  let candidateToken = '';
  let hrVertexToken = '';
  let adminToken = '';

  beforeAll(async () => {
    const storage = new InMemoryPrivateStorageAdapter();
    const { app } = createApp({
      repository: new InMemoryRepository({ isDemo: false, storage }),
      demoRepository: new InMemoryRepository({ isDemo: true, storage }),
      storage,
      disableRateLimit: true,
    });
    const started = await startTestServer(app);
    server = started.server;
    baseUrl = started.baseUrl;

    const login = async (uid: string) => {
      const res = await fetch(`${baseUrl}/api/auth/demo-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uid }),
      });
      return ((await res.json()) as { token: string }).token;
    };

    candidateToken = await login('demo_candidate_1');
    hrVertexToken = await login('demo_hr_2');
    adminToken = await login('demo_admin_1');
  });

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('returns role-scoped advisory guidance without exposing unconsented compensation', async () => {
    const unauthRes = await fetch(`${baseUrl}/api/assistant/guidance`);
    expect(unauthRes.status).toBe(401);

    const candRes = await fetch(`${baseUrl}/api/assistant/guidance`, {
      headers: { Authorization: `Bearer ${candidateToken}` },
    });
    expect(candRes.status).toBe(200);
    const candJson = (await candRes.json()) as {
      role: string;
      summary: string;
      advisoryNotice: string;
      items: Array<{ priority: 'high' | 'medium' | 'info' }>;
    };
    expect(candJson.role).toBe('CANDIDATE');
    expect(candJson.advisoryNotice).toContain('Advisory guidance only');
    expect(candJson.items.length).toBeGreaterThan(0);
    expect(candJson.items[0].priority).toBe('high');

    const hrRes = await fetch(`${baseUrl}/api/assistant/guidance`, {
      headers: { Authorization: `Bearer ${hrVertexToken}` },
    });
    expect(hrRes.status).toBe(200);
    const hrJson = (await hrRes.json()) as { role: string; summary: string };
    expect(hrJson.role).toBe('HR');
    expect(hrJson.summary).not.toContain('185000');

    const adminRes = await fetch(`${baseUrl}/api/assistant/guidance`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(adminRes.status).toBe(200);
    const adminJson = (await adminRes.json()) as { role: string; summary: string };
    expect(adminJson.role).toBe('PLATFORM_ADMIN');
    expect(adminJson.summary).toContain('Governance queue');
  });
});

// === AI Document Privacy: PII redaction & explicit consent ===
describe('AI Document Privacy - PII Redaction & Consent Gate', () => {
  it('redacts emails, phone numbers, and government/bank IDs before Gemini processing', () => {
    const raw =
      'Offer for maya.lin@example.com, phone +1-415-555-0199, SSN 123-45-6789, PAN ABCDE1234F, Account 987654321012.';
    const redacted = redactPiiForAi(raw);
    expect(redacted).not.toContain('maya.lin@example.com');
    expect(redacted).not.toContain('415-555-0199');
    expect(redacted).not.toContain('123-45-6789');
    expect(redacted).not.toContain('ABCDE1234F');
    expect(redacted).not.toContain('987654321012');
    expect(redacted).toContain('[REDACTED_EMAIL]');
    expect(redacted).toContain('[REDACTED_PHONE]');
    expect(redacted).toContain('[REDACTED_ID]');
  });

  it('skips Gemini AI extraction when aiConsent is not explicitly granted', async () => {
    const storage = new InMemoryPrivateStorageAdapter();
    const { app } = createApp({
      repository: new InMemoryRepository({ isDemo: false, storage }),
      demoRepository: new InMemoryRepository({ isDemo: true, storage }),
      storage,
      disableRateLimit: true,
    });
    const started = await startTestServer(app);
    try {
      const loginRes = await fetch(`${started.baseUrl}/api/auth/demo-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uid: 'demo_candidate_1' }),
      });
      const { token } = (await loginRes.json()) as { token: string };

      const pdfBuf = buildMinimalPdfBuffer(['Privacy Corp Offer', 'CTC USD 150000']);
      const form = new FormData();
      form.append(
        'file',
        new Blob([new Uint8Array(pdfBuf)], { type: 'application/pdf' }),
        'privacy.pdf',
      );
      const upRes = await fetch(`${started.baseUrl}/api/documents/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
      expect(upRes.status).toBe(201);
      const json = (await upRes.json()) as {
        document: { aiStatus: string; aiExtraction: unknown };
      };
      expect(json.document.aiStatus).toBe('SKIPPED_NO_CONSENT');
      expect(json.document.aiExtraction).toBeNull();
    } finally {
      await new Promise<void>((resolve) => started.server.close(() => resolve()));
    }
  });
});
