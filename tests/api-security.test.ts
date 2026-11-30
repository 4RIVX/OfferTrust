import type { AddressInfo } from 'node:net';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../server/app.ts';
import { loadServerConfig } from '../server/config.ts';
import { InMemoryRepository } from '../server/repositories/inMemoryRepository.ts';
import { DatabaseUnavailableError } from '../server/repositories/types.ts';
import { buildMinimalPdfBuffer } from '../server/samplePdf.ts';
import {
  InMemoryPrivateStorageAdapter,
  StorageUnavailableError,
  type PrivateDocumentStorageAdapter,
} from '../server/storage.ts';

async function startTestServer(app: ReturnType<typeof createApp>['app']) {
  let server!: ReturnType<typeof app.listen>;
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
    server.once('error', reject);
  });
  const addr = server.address() as AddressInfo;
  return {
    server,
    baseUrl: `http://127.0.0.1:${addr.port}`,
  };
}

describe('HTTP security headers', () => {
  const createSecurityTestApp = (isProduction: boolean) => {
    const storage = new InMemoryPrivateStorageAdapter();
    return createApp({
      config: {
        ...loadServerConfig(),
        nodeEnv: isProduction ? 'production' : 'development',
        isProduction,
      },
      repository: new InMemoryRepository({ isDemo: false, storage }),
      demoRepository: null,
      storage,
      disableRateLimit: true,
    }).app;
  };

  it('sets the strict production content security policy and denies framing', async () => {
    const { server, baseUrl } = await startTestServer(createSecurityTestApp(true));
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      const policy = response.headers.get('content-security-policy');

      expect(response.status).toBe(200);
      expect(policy).toContain("default-src 'self'");
      expect(policy).toContain("script-src 'self' https://apis.google.com");
      expect(policy).toContain("style-src 'self' 'unsafe-inline'");
      expect(policy).toContain("img-src 'self' data: blob:");
      expect(policy).toContain("font-src 'self' data:");
      expect(policy).toContain(
        "connect-src 'self' https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://www.googleapis.com",
      );
      expect(policy).toContain('frame-src https://accounts.google.com https://*.firebaseapp.com');
      expect(policy).toContain("object-src 'none'");
      expect(policy).toContain("base-uri 'self'");
      expect(policy).toContain("form-action 'self'");
      expect(policy).toContain("frame-ancestors 'none'");
      expect(response.headers.get('x-frame-options')).toBe('DENY');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('keeps development serving and permits Vite HMR websocket connections', async () => {
    const { server, baseUrl } = await startTestServer(createSecurityTestApp(false));
    try {
      const response = await fetch(`${baseUrl}/api/health`);

      expect(response.status).toBe(200);
      expect(response.headers.get('content-security-policy')).toContain('ws: wss:');
      expect(response.headers.get('x-frame-options')).toBe('DENY');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('OfferTrust API Integration & Security Tests (Demo Sandbox & RBAC)', () => {
  let baseUrl = '';
  let server: ReturnType<ReturnType<typeof createApp>['app']['listen']>;

  let candidateToken = '';
  let hrAcmeToken = '';
  let hrVertexToken = '';
  let coordinatorToken = '';
  let adminToken = '';
  let demoRepo: InMemoryRepository;

  beforeAll(async () => {
    const storage = new InMemoryPrivateStorageAdapter();
    demoRepo = new InMemoryRepository({ isDemo: true, storage });
    const { app } = createApp({
      repository: new InMemoryRepository({ isDemo: false, storage }),
      demoRepository: demoRepo,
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
    hrAcmeToken = await login('demo_hr_1');
    hrVertexToken = await login('demo_hr_2');
    coordinatorToken = await login('demo_coordinator_1');
    adminToken = await login('demo_admin_1');
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('responds on /api/health and rejects unauthenticated protected calls', async () => {
    const health = await fetch(`${baseUrl}/api/health`);
    expect(health.status).toBeGreaterThanOrEqual(200);
    const body = (await health.json()) as {
      status: string;
      database: { ok: boolean };
      storage: { ok: boolean };
    };
    expect(body.status).toBeDefined();

    const unauthOffers = await fetch(`${baseUrl}/api/offers`);
    expect(unauthOffers.status).toBe(401);
  });

  it('paginates candidate offers after applying candidate and status filters', async () => {
    const requestPage = (page: number, query = '') =>
      fetch(`${baseUrl}/api/offers?page=${page}&limit=1${query}`, {
        headers: { Authorization: `Bearer ${candidateToken}` },
      });
    const [pageOneResponse, pageTwoResponse] = await Promise.all([requestPage(1), requestPage(2)]);
    const pageOne = (await pageOneResponse.json()) as {
      offers: Array<{ id: string }>;
      total: number;
    };
    const pageTwo = (await pageTwoResponse.json()) as {
      offers: Array<{ id: string }>;
      total: number;
    };

    expect(pageOneResponse.status).toBe(200);
    expect(pageTwoResponse.status).toBe(200);
    expect(pageOne.total).toBe(3);
    expect(pageTwo.total).toBe(3);
    expect(pageOne.offers).toHaveLength(1);
    expect(pageTwo.offers).toHaveLength(1);
    expect(pageOne.offers[0].id).not.toBe(pageTwo.offers[0].id);

    const pendingResponse = await requestPage(1, '&verificationStatus=PENDING');
    const pendingPage = (await pendingResponse.json()) as {
      offers: Array<{ verificationStatus: string }>;
      total: number;
    };
    expect(pendingPage.total).toBe(1);
    expect(pendingPage.offers.every((offer) => offer.verificationStatus === 'PENDING')).toBe(true);
  });

  it('paginates administrator audit logs and returns the total count', async () => {
    const requestPage = (page: number) =>
      fetch(`${baseUrl}/api/admin/audit-logs?page=${page}&limit=1`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
    const [pageOneResponse, pageTwoResponse] = await Promise.all([requestPage(1), requestPage(2)]);
    const pageOne = (await pageOneResponse.json()) as {
      auditLogs: Array<{ id: string }>;
      total: number;
    };
    const pageTwo = (await pageTwoResponse.json()) as {
      auditLogs: Array<{ id: string }>;
      total: number;
    };

    expect(pageOneResponse.status).toBe(200);
    expect(pageTwoResponse.status).toBe(200);
    expect(pageOne.total).toBeGreaterThan(1);
    expect(pageTwo.total).toBe(pageOne.total);
    expect(pageOne.auditLogs).toHaveLength(1);
    expect(pageTwo.auditLogs).toHaveLength(1);
    expect(pageOne.auditLogs[0].id).not.toBe(pageTwo.auditLogs[0].id);
  });

  it('clamps an invalid page to one and caps an oversized offer page limit', async () => {
    const response = await fetch(`${baseUrl}/api/offers?page=0&limit=99999`, {
      headers: { Authorization: `Bearer ${coordinatorToken}` },
    });
    const body = (await response.json()) as { page: number; limit: number };

    expect(response.status).toBe(200);
    expect(body.page).toBe(1);
    expect(body.limit).toBe(50);
  });

  it('blocks privilege escalation and unauthorized role access across endpoints', async () => {
    const adminOverview = await fetch(`${baseUrl}/api/admin/overview`, {
      headers: { Authorization: `Bearer ${candidateToken}` },
    });
    expect(adminOverview.status).toBe(403);

    const blacklistRes = await fetch(`${baseUrl}/api/blacklist`, {
      headers: { Authorization: `Bearer ${candidateToken}` },
    });
    expect(blacklistRes.status).toBe(403);

    const selfVerify = await fetch(`${baseUrl}/api/offers/offer_demo_2/verify`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${candidateToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ decision: 'VERIFIED', reason: 'Self verification attempt' }),
    });
    expect(selfVerify.status).toBe(403);

    const crossOrgVerify = await fetch(`${baseUrl}/api/offers/offer_demo_2/verify`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${hrAcmeToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ decision: 'VERIFIED', reason: 'Cross organization attempt' }),
    });
    expect(crossOrgVerify.status).toBe(403);

    const unauthDownload = await fetch(`${baseUrl}/api/documents/doc_demo_1/download`, {
      headers: { Authorization: `Bearer ${hrVertexToken}` },
    });
    expect(unauthDownload.status).toBe(403);
  });

  it('validates PDF magic bytes, detects SHA-256 duplicates, prevents concurrent document re-linking, and executes verification', async () => {
    const badForm = new FormData();
    badForm.append(
      'file',
      new Blob(['#!/bin/sh\necho bad'], { type: 'application/pdf' }),
      'fake.pdf',
    );
    const badRes = await fetch(`${baseUrl}/api/documents/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${candidateToken}` },
      body: badForm,
    });
    expect(badRes.status).toBe(400);

    const pdfBuf = buildMinimalPdfBuffer([
      'ACME CLOUD SYSTEMS - OFFER LETTER',
      'Offer ID: OFR-2026-NEW-7721',
      'Candidate: Maya Lin',
      'Role: Security Architect',
      'Annual CTC: USD 195000',
    ]);
    const goodForm = new FormData();
    goodForm.append(
      'file',
      new Blob([new Uint8Array(pdfBuf)], { type: 'application/pdf' }),
      'offer.pdf',
    );
    const up1 = await fetch(`${baseUrl}/api/documents/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${candidateToken}` },
      body: goodForm,
    });
    expect(up1.status).toBe(201);
    const up1Json = (await up1.json()) as { document: { id: string; duplicateDetected: boolean } };
    expect(up1Json.document.duplicateDetected).toBe(false);

    const dupForm = new FormData();
    dupForm.append(
      'file',
      new Blob([new Uint8Array(pdfBuf)], { type: 'application/pdf' }),
      'offer-copy.pdf',
    );
    const up2 = await fetch(`${baseUrl}/api/documents/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${candidateToken}` },
      body: dupForm,
    });
    expect(up2.status).toBe(201);
    const up2Json = (await up2.json()) as { document: { duplicateDetected: boolean } };
    expect(up2Json.document.duplicateDetected).toBe(true);

    // Concurrent Promise.all attempt to link the same uploaded documentId -> exactly 1 succeeds (201), 1 fails (400)
    const offerPayload = (code: string) => ({
      companyName: 'Acme Cloud Systems',
      jobTitle: 'Security Architect',
      jobLocation: 'San Francisco, CA',
      annualCtc: 195000,
      fixedCompensation: 165000,
      variableCompensation: 30000,
      joiningDate: '2027-03-01',
      expiryDate: '2026-12-31',
      externalOfferCode: code,
      documentId: up1Json.document.id,
    });

    const [resA, resB] = await Promise.all([
      fetch(`${baseUrl}/api/offers`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${candidateToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(offerPayload('OFR-2026-NEW-7721')),
      }),
      fetch(`${baseUrl}/api/offers`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${candidateToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(offerPayload('OFR-2026-NEW-7722')),
      }),
    ]);

    const statuses = [resA.status, resB.status].sort();
    expect(statuses).toEqual([201, 400]);

    const winningRes = resA.status === 201 ? resA : resB;
    const created = (await winningRes.json()) as {
      offer: { id: string; verificationStatus: string };
    };
    expect(created.offer.verificationStatus).toBe('PENDING');

    const verifyRes = await fetch(`${baseUrl}/api/offers/${created.offer.id}/verify`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${hrAcmeToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        decision: 'VERIFIED',
        reason: 'Matched against Acme HR system of record.',
      }),
    });
    expect(verifyRes.status).toBe(200);
    const verifiedJson = (await verifyRes.json()) as { offer: { verificationStatus: string } };
    expect(verifiedJson.offer.verificationStatus).toBe('VERIFIED');
  });

  it('enforces consent-based compensation access, approval, and immediate revocation', async () => {
    const beforeRes = await fetch(`${baseUrl}/api/offers/offer_demo_1`, {
      headers: { Authorization: `Bearer ${hrVertexToken}` },
    });
    expect(beforeRes.status).toBe(200);
    const beforeJson = (await beforeRes.json()) as {
      offer: { annualCtc: number | null; compensationRedacted: boolean };
    };
    expect(beforeJson.offer.compensationRedacted).toBe(true);
    expect(beforeJson.offer.annualCtc).toBeNull();

    const searchBeforeConsent = await fetch(`${baseUrl}/api/offers?q=OFR-2026-ACME-9041`, {
      headers: { Authorization: `Bearer ${hrVertexToken}` },
    });
    const searchBeforeJson = (await searchBeforeConsent.json()) as {
      offers: Array<{ id: string }>;
    };
    expect(searchBeforeJson.offers.some((offer) => offer.id === 'offer_demo_1')).toBe(false);

    const approveRes = await fetch(`${baseUrl}/api/consent/consent_demo_1/approve`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${candidateToken}` },
    });
    expect(approveRes.status).toBe(200);

    const duringRes = await fetch(`${baseUrl}/api/offers/offer_demo_1`, {
      headers: { Authorization: `Bearer ${hrVertexToken}` },
    });
    const duringJson = (await duringRes.json()) as {
      offer: { annualCtc: number | null; compensationRedacted: boolean };
    };
    expect(duringJson.offer.compensationRedacted).toBe(false);
    expect(duringJson.offer.annualCtc).toBe(185000);

    const searchDuringConsent = await fetch(`${baseUrl}/api/offers?q=OFR-2026-ACME-9041`, {
      headers: { Authorization: `Bearer ${hrVertexToken}` },
    });
    const searchDuringJson = (await searchDuringConsent.json()) as {
      offers: Array<{ id: string; annualCtc: number | null }>;
    };
    expect(searchDuringJson.offers.find((offer) => offer.id === 'offer_demo_1')?.annualCtc).toBe(
      185000,
    );

    const revokeRes = await fetch(`${baseUrl}/api/consent/consent_demo_1/revoke`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${candidateToken}` },
    });
    expect(revokeRes.status).toBe(200);

    const afterRes = await fetch(`${baseUrl}/api/offers/offer_demo_1`, {
      headers: { Authorization: `Bearer ${hrVertexToken}` },
    });
    const afterJson = (await afterRes.json()) as {
      offer: { annualCtc: number | null; compensationRedacted: boolean };
    };
    expect(afterJson.offer.compensationRedacted).toBe(true);
    expect(afterJson.offer.annualCtc).toBeNull();

    const searchAfterRevocation = await fetch(`${baseUrl}/api/offers?q=OFR-2026-ACME-9041`, {
      headers: { Authorization: `Bearer ${hrVertexToken}` },
    });
    const searchAfterJson = (await searchAfterRevocation.json()) as {
      offers: Array<{ id: string }>;
    };
    expect(searchAfterJson.offers.some((offer) => offer.id === 'offer_demo_1')).toBe(false);
  });

  it('enforces fraud report -> investigation -> verified evidence -> blacklist -> appeal lifecycle & audit logs', async () => {
    // 1. Submit fraud report
    const reportRes = await fetch(`${baseUrl}/api/fraud/reports`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${candidateToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        category: 'FAKE_HR_IDENTITY',
        relatedOfferId: 'offer_demo_2',
        description: 'External recruiter email headers do not match verified corporate domain.',
        supportingEvidence: 'DKIM header mismatch report.',
      }),
    });
    expect(reportRes.status).toBe(201);
    const reportJson = (await reportRes.json()) as {
      report: { id: string };
      investigation: { id: string };
    };

    const missingInvestigationEvidence = await fetch(
      `${baseUrl}/api/investigations/inv_missing/evidence`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${candidateToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ evidenceType: 'DOMAIN_FORENSIC_LOG', summary: 'No investigation.' }),
      },
    );
    expect(missingInvestigationEvidence.status).toBe(404);

    const unauthorizedEvidence = await fetch(
      `${baseUrl}/api/investigations/${reportJson.investigation.id}/evidence`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${hrVertexToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ evidenceType: 'DOMAIN_FORENSIC_LOG', summary: 'Not the reporter.' }),
      },
    );
    expect(unauthorizedEvidence.status).toBe(403);

    const emptyEvidence = new FormData();
    emptyEvidence.append('evidenceType', 'DOMAIN_FORENSIC_LOG');
    emptyEvidence.append('summary', 'An empty attachment must be rejected.');
    emptyEvidence.append('file', new Blob([], { type: 'application/octet-stream' }), 'empty.bin');
    const emptyEvidenceResponse = await fetch(
      `${baseUrl}/api/investigations/${reportJson.investigation.id}/evidence`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${candidateToken}` },
        body: emptyEvidence,
      },
    );
    expect(emptyEvidenceResponse.status).toBe(400);
    expect(await emptyEvidenceResponse.json()).toMatchObject({ code: 'EMPTY_FILE' });

    // 2. Reject blacklist decision without verified evidence
    const badBl = await fetch(`${baseUrl}/api/blacklist/decisions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        entityType: 'HR',
        targetEntityId: 'rogue_1',
        investigationId: reportJson.investigation.id,
        evidenceRecordId: 'nonexistent_ev',
        reason: 'Trying without valid evidence record',
        status: 'CONFIRMED',
      }),
    });
    expect(badBl.status).toBe(400);

    // 3. Attach evidence (reporter submits unverified, admin verifies separately)
    const evRes = await fetch(
      `${baseUrl}/api/investigations/${reportJson.investigation.id}/evidence`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${candidateToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          evidenceType: 'DOMAIN_FORENSIC_LOG',
          summary: 'Verified corporate MX/DKIM mismatch log signed by security team.',
        }),
      },
    );
    expect(evRes.status).toBe(201);
    const evJson = (await evRes.json()) as {
      evidenceRecord: { id: string; verifiedByAdmin: boolean };
    };
    expect(evJson.evidenceRecord.verifiedByAdmin).toBe(false);

    // 3b. Separate admin verifies the evidence
    const verifyEvRes = await fetch(`${baseUrl}/api/evidence/${evJson.evidenceRecord.id}/verify`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(verifyEvRes.status).toBe(200);
    const verifyEvJson = (await verifyEvRes.json()) as {
      evidenceRecord: { verifiedByAdmin: boolean };
    };
    expect(verifyEvJson.evidenceRecord.verifiedByAdmin).toBe(true);

    // 4. Confirm blacklist decision backed by verified evidence
    const goodBl = await fetch(`${baseUrl}/api/blacklist/decisions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        entityType: 'HR',
        targetEntityId: 'demo_hr_2',
        investigationId: reportJson.investigation.id,
        evidenceRecordId: evJson.evidenceRecord.id,
        reason: 'Confirmed forged signatory header supported by verified forensic evidence.',
        status: 'CONFIRMED',
      }),
    });
    expect(goodBl.status).toBe(201);
    const blJson = (await goodBl.json()) as { blacklistRecord: { id: string } };

    // 5. IDOR check: unrelated candidate cannot appeal another user's blacklist record
    const unauthAppealRes = await fetch(`${baseUrl}/api/blacklist/appeals`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${candidateToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        targetRecordId: blJson.blacklistRecord.id,
        targetType: 'BLACKLIST',
        statement: 'Unauthorized third party attempting to mutate blacklist state.',
      }),
    });
    expect(unauthAppealRes.status).toBe(403);

    // 6. Non-existent target record returns 404
    const missingAppealRes = await fetch(`${baseUrl}/api/blacklist/appeals`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${hrVertexToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        targetRecordId: 'bl_does_not_exist',
        targetType: 'BLACKLIST',
        statement: 'Trying to appeal a non-existent record.',
      }),
    });
    expect(missingAppealRes.status).toBe(404);

    // 7. Subject submits appeal & admin upholds
    const appealRes = await fetch(`${baseUrl}/api/blacklist/appeals`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${hrVertexToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        targetRecordId: blJson.blacklistRecord.id,
        targetType: 'BLACKLIST',
        statement: 'Providing secondary cryptographic domain proof for review.',
      }),
    });
    expect(appealRes.status).toBe(201);
    const appealJson = (await appealRes.json()) as { appeal: { id: string } };

    const candidateAppeals = await fetch(`${baseUrl}/api/blacklist/appeals`, {
      headers: { Authorization: `Bearer ${candidateToken}` },
    });
    expect(candidateAppeals.status).toBe(200);
    expect((await candidateAppeals.json()).appeals).toEqual([]);

    const adminAppeals = await fetch(`${baseUrl}/api/blacklist/appeals`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(adminAppeals.status).toBe(200);
    expect((await adminAppeals.json()).appeals).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: appealJson.appeal.id })]),
    );

    const nonAdminResolution = await fetch(
      `${baseUrl}/api/blacklist/appeals/${appealJson.appeal.id}`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${hrVertexToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ status: 'UPHELD', resolutionNote: 'Not authorized.' }),
      },
    );
    expect(nonAdminResolution.status).toBe(403);

    const missingResolution = await fetch(`${baseUrl}/api/blacklist/appeals/appeal_missing`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ status: 'DENIED', resolutionNote: 'No appeal exists.' }),
    });
    expect(missingResolution.status).toBe(404);

    const resolveRes = await fetch(`${baseUrl}/api/blacklist/appeals/${appealJson.appeal.id}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        status: 'UPHELD',
        resolutionNote: 'Secondary proof confirmed; overturning blacklist decision.',
      }),
    });
    expect(resolveRes.status).toBe(200);

    const auditRes = await fetch(`${baseUrl}/api/admin/audit-logs`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(auditRes.status).toBe(200);
    const auditJson = (await auditRes.json()) as { auditLogs: Array<{ action: string }> };
    expect(auditJson.auditLogs.some((a) => a.action === 'APPEAL_RESOLVED')).toBe(true);
  });

  it('redacts candidate PII for placement coordinators and suppresses small analytics cohorts (n < 3)', async () => {
    const coordOffersRes = await fetch(`${baseUrl}/api/offers?page=bad&limit=nan`, {
      headers: { Authorization: `Bearer ${coordinatorToken}` },
    });
    expect(coordOffersRes.status).toBe(200);
    const coordOffersJson = (await coordOffersRes.json()) as {
      page: number;
      offers: Array<{
        candidateUid: string;
        candidateName: string;
        externalOfferCode: string;
        annualCtc: number | null;
      }>;
    };
    expect(coordOffersJson.page).toBe(1);
    expect(coordOffersJson.offers.length).toBeGreaterThan(0);
    for (const offer of coordOffersJson.offers) {
      expect(offer.candidateUid).toBe('redacted');
      expect(offer.candidateName).toBe('Candidate (Protected)');
      expect(offer.externalOfferCode).toBe('REDACTED');
      expect(offer.annualCtc).toBeNull();
    }

    const compRes = await fetch(`${baseUrl}/api/analytics/compensation?company=Vertex`, {
      headers: { Authorization: `Bearer ${coordinatorToken}` },
    });
    expect(compRes.status).toBe(200);
    const compJson = (await compRes.json()) as {
      compensation: {
        byRole: Array<{
          suppressed: boolean;
          averageCtc: number | null;
          medianCtc: number | null;
          offerCount: number;
        }>;
      };
    };
    expect(compJson.compensation.byRole.length).toBeGreaterThan(0);
    for (const row of compJson.compensation.byRole) {
      if (row.offerCount < 3) {
        expect(row.suppressed).toBe(true);
        expect(row.averageCtc).toBeNull();
        expect(row.medianCtc).toBeNull();
      }
    }
  });

  it('bounds assistant and compensation analytics repository reads', async () => {
    const listOffers = vi.spyOn(demoRepo, 'listOffers');
    const listConsentRequests = vi.spyOn(demoRepo, 'listConsentRequests');

    try {
      const candidateGuidance = await fetch(`${baseUrl}/api/assistant/guidance`, {
        headers: { Authorization: `Bearer ${candidateToken}` },
      });
      const hrGuidance = await fetch(`${baseUrl}/api/assistant/guidance`, {
        headers: { Authorization: `Bearer ${hrAcmeToken}` },
      });
      const compensationAnalytics = await fetch(`${baseUrl}/api/analytics/compensation`, {
        headers: { Authorization: `Bearer ${coordinatorToken}` },
      });

      expect(candidateGuidance.status).toBe(200);
      expect(hrGuidance.status).toBe(200);
      expect(compensationAnalytics.status).toBe(200);
      expect(listOffers).toHaveBeenCalledWith({ candidateUid: 'demo_candidate_1', limit: 100 });
      expect(listOffers).toHaveBeenCalledWith(
        expect.objectContaining({ organizationId: expect.any(String), limit: 100 }),
      );
      expect(listConsentRequests).toHaveBeenCalledWith({
        candidateUid: 'demo_candidate_1',
        limit: 100,
      });
      expect(listConsentRequests).toHaveBeenCalledWith(
        expect.objectContaining({ requestingHrUid: expect.any(String), limit: 100 }),
      );
      expect(listOffers).toHaveBeenCalledWith({ limit: 1000 });
    } finally {
      listOffers.mockRestore();
      listConsentRequests.mockRestore();
    }
  });
});

describe('OfferTrust Production Auth, Onboarding, CORS, Demo Isolation & Failure Handling Tests', () => {
  it('enforces Firebase ID token verification, email_verified, dynamic BOOTSTRAP_ADMIN_EMAILS, strict CORS, and disabled demo mode', async () => {
    const storage = new InMemoryPrivateStorageAdapter();
    const repo = new InMemoryRepository({ isDemo: false, storage });
    const baseCfg = loadServerConfig({ databaseDriver: 'memory', storageDriver: 'local' });

    const { app } = createApp({
      config: {
        ...baseCfg,
        enableDemoMode: false,
        bootstrapAdminEmails: ['chief-admin@offertrust.org'],
        allowedCorsOrigins: ['https://trusted.offertrust.org'],
      },
      repository: repo,
      demoRepository: null,
      storage,
      disableRateLimit: true,
      verifyFirebaseToken: async (token) => {
        if (token === 'token_unverified') {
          return {
            uid: 'u_unverified',
            email: 'chief-admin@offertrust.org',
            email_verified: false,
            name: 'Unverified Admin',
          } as unknown as DecodedIdToken;
        }
        if (token === 'token_bootstrap_admin') {
          return {
            uid: 'u_admin',
            email: 'chief-admin@offertrust.org',
            email_verified: true,
            name: 'Chief Admin',
          } as unknown as DecodedIdToken;
        }
        if (token === 'token_candidate') {
          return {
            uid: 'u_cand',
            email: 'cand@example.com',
            email_verified: true,
            name: 'Candidate One',
          } as unknown as DecodedIdToken;
        }
        throw new Error('Invalid Firebase token');
      },
    });

    const { server, baseUrl } = await startTestServer(app);
    try {
      // 1. Demo mode disabled rejects /api/auth/demo-session
      const demoAttempt = await fetch(`${baseUrl}/api/auth/demo-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uid: 'demo_admin_1' }),
      });
      expect(demoAttempt.status).toBe(403);

      // 2. Strict CORS blocks unauthorized *.run.app origin and allows configured origin
      const badCors = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: 'https://evil-tenant.run.app' },
      });
      expect(badCors.status).toBe(403);

      const goodCors = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: 'https://trusted.offertrust.org' },
      });
      expect(goodCors.status).toBe(200);
      expect(goodCors.headers.get('access-control-allow-origin')).toBe(
        'https://trusted.offertrust.org',
      );

      // 3. Unverified email cannot get bootstrap admin or complete onboarding
      const unverifiedSession = await fetch(`${baseUrl}/api/auth/session`, {
        headers: { Authorization: 'Bearer token_unverified' },
      });
      expect(unverifiedSession.status).toBe(403);

      // 4. Configured BOOTSTRAP_ADMIN_EMAILS with email_verified=true provisions PLATFORM_ADMIN dynamically
      const adminSession = await fetch(`${baseUrl}/api/auth/session`, {
        headers: { Authorization: 'Bearer token_bootstrap_admin' },
      });
      expect(adminSession.status).toBe(200);
      const adminJson = (await adminSession.json()) as {
        profile: { role: string; onboardingState: string } | null;
      };
      expect(adminJson.profile?.role).toBe('PLATFORM_ADMIN');
      expect(adminJson.profile?.onboardingState).toBe('VERIFIED');

      // 5. Verified candidate cannot self-assign PLATFORM_ADMIN or PLACEMENT_COORDINATOR on onboarding
      const escalateRes = await fetch(`${baseUrl}/api/auth/profile`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer token_candidate',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          displayName: 'Mallory',
          role: 'PLATFORM_ADMIN',
        }),
      });
      expect(escalateRes.status).toBe(403);

      // Valid candidate onboarding succeeds cleanly
      const validOnboard = await fetch(`${baseUrl}/api/auth/profile`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer token_candidate',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          displayName: 'Candidate One',
          role: 'CANDIDATE',
        }),
      });
      expect(validOnboard.status).toBe(201);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('surfaces clear 503 errors when Firestore or Cloud Storage backends fail', async () => {
    const baseRepo = new InMemoryRepository({ isDemo: false });
    vi.spyOn(baseRepo, 'checkHealth').mockResolvedValue({
      ok: false,
      driver: 'firestore',
      latencyMs: 1,
      message: '7 PERMISSION_DENIED',
    });
    vi.spyOn(baseRepo, 'getUserByUid').mockRejectedValue(
      new DatabaseUnavailableError('Firestore RPC unavailable'),
    );

    const failingStorage: PrivateDocumentStorageAdapter = {
      driverName: 'gcs',
      putPrivateObject: async () => {
        throw new StorageUnavailableError('GCS bucket permission denied');
      },
      getPrivateObject: async () => {
        throw new StorageUnavailableError('GCS bucket unavailable');
      },
      exists: async () => false,
      checkHealth: async () => ({
        ok: false,
        driver: 'gcs',
        bucketName: 'broken-bucket',
        message: 'Bucket does not exist',
      }),
    };

    const { app } = createApp({
      repository: baseRepo,
      demoRepository: new InMemoryRepository({
        isDemo: true,
        storage: new InMemoryPrivateStorageAdapter(),
      }),
      storage: failingStorage,
      disableRateLimit: true,
      verifyFirebaseToken: async () =>
        ({
          uid: 'u1',
          email: 'u1@example.com',
          email_verified: true,
          name: 'User One',
        }) as unknown as DecodedIdToken,
    });

    const { server, baseUrl } = await startTestServer(app);
    try {
      const health = await fetch(`${baseUrl}/api/health`);
      expect(health.status).toBe(503);

      const authRes = await fetch(`${baseUrl}/api/auth/session`, {
        headers: { Authorization: 'Bearer valid_tok' },
      });
      expect(authRes.status).toBe(503);
      const authBody = (await authRes.json()) as { code: string };
      expect(authBody.code).toBe('DATABASE_UNAVAILABLE');

      // Demo upload hitting failing storage adapter returns 503 STORAGE_UNAVAILABLE instead of silent fallback
      const login = await fetch(`${baseUrl}/api/auth/demo-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uid: 'demo_candidate_1' }),
      });
      const { token } = (await login.json()) as { token: string };
      const pdfBuf = buildMinimalPdfBuffer(['Test Offer']);
      const form = new FormData();
      form.append(
        'file',
        new Blob([new Uint8Array(pdfBuf)], { type: 'application/pdf' }),
        'test.pdf',
      );
      const uploadRes = await fetch(`${baseUrl}/api/documents/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
      expect(uploadRes.status).toBe(503);
      const uploadBody = (await uploadRes.json()) as { code: string };
      expect(uploadBody.code).toBe('STORAGE_UNAVAILABLE');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
