import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { buildMinimalPdfBuffer } from '../server/samplePdf.ts';

describe('OfferTrust API Integration & Security Tests', () => {
  let baseUrl = '';
  let server: ReturnType<ReturnType<typeof createApp>['app']['listen']>;
  let tmpDir = '';

  let candidateToken = '';
  let hrAcmeToken = '';
  let hrVertexToken = '';
  let coordinatorToken = '';
  let adminToken = '';

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'offertrust-test-'));
    const { app } = createApp({
      dataDir: path.join(tmpDir, 'data'),
      storageDir: path.join(tmpDir, 'vault'),
      disableRateLimit: true,
    });
    await new Promise<void>((resolve, reject) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
      server.once('error', reject);
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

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
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('responds healthy on /api/health and rejects unauthenticated protected calls', async () => {
    const health = await fetch(`${baseUrl}/api/health`);
    expect(health.status).toBe(200);

    const unauthOffers = await fetch(`${baseUrl}/api/offers`);
    expect(unauthOffers.status).toBe(401);
  });

  it('blocks privilege escalation and unauthorized role access across endpoints', async () => {
    // Candidate cannot access Platform Admin endpoints or Blacklist
    const adminOverview = await fetch(`${baseUrl}/api/admin/overview`, {
      headers: { Authorization: `Bearer ${candidateToken}` },
    });
    expect(adminOverview.status).toBe(403);

    const blacklistRes = await fetch(`${baseUrl}/api/blacklist`, {
      headers: { Authorization: `Bearer ${candidateToken}` },
    });
    expect(blacklistRes.status).toBe(403);

    // Candidate cannot verify own offer
    const selfVerify = await fetch(`${baseUrl}/api/offers/offer_demo_2/verify`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${candidateToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ decision: 'VERIFIED', reason: 'Self verification attempt' }),
    });
    expect(selfVerify.status).toBe(403);

    // HR from Acme cannot verify Vertex FinTech's offer (cross-org boundary)
    const crossOrgVerify = await fetch(`${baseUrl}/api/offers/offer_demo_2/verify`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${hrAcmeToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ decision: 'VERIFIED', reason: 'Cross organization attempt' }),
    });
    expect(crossOrgVerify.status).toBe(403);

    // HR from Vertex cannot download Acme's private offer document
    const unauthDownload = await fetch(`${baseUrl}/api/documents/doc_demo_1/download`, {
      headers: { Authorization: `Bearer ${hrVertexToken}` },
    });
    expect(unauthDownload.status).toBe(403);
  });

  it('validates PDF magic bytes, detects SHA-256 duplicates, and executes full verification', async () => {
    // Reject spoofed non-PDF file
    const badForm = new FormData();
    badForm.append('file', new Blob(['#!/bin/sh\necho bad'], { type: 'application/pdf' }), 'fake.pdf');
    const badRes = await fetch(`${baseUrl}/api/documents/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${candidateToken}` },
      body: badForm,
    });
    expect(badRes.status).toBe(400);

    // Upload genuine PDF
    const pdfBuf = buildMinimalPdfBuffer([
      'ACME CLOUD SYSTEMS - OFFER LETTER',
      'Offer ID: OFR-2026-NEW-7721',
      'Candidate: Maya Lin',
      'Role: Security Architect',
      'Annual CTC: USD 195000',
    ]);
    const goodForm = new FormData();
    goodForm.append('file', new Blob([new Uint8Array(pdfBuf)], { type: 'application/pdf' }), 'offer.pdf');
    const up1 = await fetch(`${baseUrl}/api/documents/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${candidateToken}` },
      body: goodForm,
    });
    expect(up1.status).toBe(201);
    const up1Json = (await up1.json()) as { document: { id: string; duplicateDetected: boolean } };
    expect(up1Json.document.duplicateDetected).toBe(false);

    // Re-upload identical PDF -> SHA-256 duplicate detection triggers
    const dupForm = new FormData();
    dupForm.append('file', new Blob([new Uint8Array(pdfBuf)], { type: 'application/pdf' }), 'offer-copy.pdf');
    const up2 = await fetch(`${baseUrl}/api/documents/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${candidateToken}` },
      body: dupForm,
    });
    expect(up2.status).toBe(201);
    const up2Json = (await up2.json()) as { document: { duplicateDetected: boolean } };
    expect(up2Json.document.duplicateDetected).toBe(true);

    // Submit offer linked to uploaded document
    const createOfferRes = await fetch(`${baseUrl}/api/offers`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${candidateToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        companyName: 'Acme Cloud Systems',
        jobTitle: 'Security Architect',
        jobLocation: 'San Francisco, CA',
        annualCtc: 195000,
        fixedCompensation: 165000,
        variableCompensation: 30000,
        joiningDate: '2027-03-01',
        expiryDate: '2026-12-31',
        externalOfferCode: 'OFR-2026-NEW-7721',
        documentId: up1Json.document.id,
      }),
    });
    expect(createOfferRes.status).toBe(201);
    const created = (await createOfferRes.json()) as { offer: { id: string; verificationStatus: string } };
    expect(created.offer.verificationStatus).toBe('PENDING');

    // Reject re-linking an already linked documentId
    const relinkRes = await fetch(`${baseUrl}/api/offers`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${candidateToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        companyName: 'Acme Cloud Systems',
        jobTitle: 'Security Architect',
        jobLocation: 'San Francisco, CA',
        annualCtc: 195000,
        fixedCompensation: 165000,
        variableCompensation: 30000,
        joiningDate: '2027-03-01',
        expiryDate: '2026-12-31',
        externalOfferCode: 'OFR-2026-NEW-7722',
        documentId: up1Json.document.id,
      }),
    });
    expect(relinkRes.status).toBe(400);

    // Authorized Acme HR verifies offer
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
    // Vertex HR initially sees redacted compensation on Acme offer_demo_1
    const beforeRes = await fetch(`${baseUrl}/api/offers/offer_demo_1`, {
      headers: { Authorization: `Bearer ${hrVertexToken}` },
    });
    expect(beforeRes.status).toBe(200);
    const beforeJson = (await beforeRes.json()) as {
      offer: { annualCtc: number | null; compensationRedacted: boolean };
    };
    expect(beforeJson.offer.compensationRedacted).toBe(true);
    expect(beforeJson.offer.annualCtc).toBeNull();

    // Candidate approves consent_demo_1
    const approveRes = await fetch(`${baseUrl}/api/consent/consent_demo_1/approve`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${candidateToken}` },
    });
    expect(approveRes.status).toBe(200);

    // Vertex HR can now read verified compensation
    const duringRes = await fetch(`${baseUrl}/api/offers/offer_demo_1`, {
      headers: { Authorization: `Bearer ${hrVertexToken}` },
    });
    const duringJson = (await duringRes.json()) as {
      offer: { annualCtc: number | null; compensationRedacted: boolean };
    };
    expect(duringJson.offer.compensationRedacted).toBe(false);
    expect(duringJson.offer.annualCtc).toBe(185000);

    // Candidate revokes consent immediately
    const revokeRes = await fetch(`${baseUrl}/api/consent/consent_demo_1/revoke`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${candidateToken}` },
    });
    expect(revokeRes.status).toBe(200);

    // Vertex HR immediately loses compensation access
    const afterRes = await fetch(`${baseUrl}/api/offers/offer_demo_1`, {
      headers: { Authorization: `Bearer ${hrVertexToken}` },
    });
    const afterJson = (await afterRes.json()) as {
      offer: { annualCtc: number | null; compensationRedacted: boolean };
    };
    expect(afterJson.offer.compensationRedacted).toBe(true);
    expect(afterJson.offer.annualCtc).toBeNull();
  });

  it('enforces evidence-based blacklisting, appeals, and append-only audit logs', async () => {
    // Reject blacklist decision without verified evidence
    const badBl = await fetch(`${baseUrl}/api/blacklist/decisions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        entityType: 'HR',
        targetEntityId: 'rogue_1',
        investigationId: 'inv_demo_1',
        evidenceRecordId: 'nonexistent_ev',
        reason: 'Trying without valid evidence record',
        status: 'CONFIRMED',
      }),
    });
    expect(badBl.status).toBe(400);

    // Valid blacklist decision using verified evidence ev_demo_1 targeting demo_hr_2
    const goodBl = await fetch(`${baseUrl}/api/blacklist/decisions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        entityType: 'HR',
        targetEntityId: 'demo_hr_2',
        investigationId: 'inv_demo_1',
        evidenceRecordId: 'ev_demo_1',
        reason: 'Confirmed forged signatory header supported by verified forensic evidence.',
        status: 'CONFIRMED',
      }),
    });
    expect(goodBl.status).toBe(201);
    const blJson = (await goodBl.json()) as { blacklistRecord: { id: string } };

    // Unrelated candidate cannot appeal another user's blacklist record (IDOR protection)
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

    // Non-existent target record returns 404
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

    // Authorized subject submits appeal & admin upholds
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

    // Verify audit logs recorded
    const auditRes = await fetch(`${baseUrl}/api/admin/audit-logs`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(auditRes.status).toBe(200);
    const auditJson = (await auditRes.json()) as { auditLogs: Array<{ action: string }> };
    expect(auditJson.auditLogs.some((a) => a.action === 'APPEAL_RESOLVED')).toBe(true);
  });

  it('redacts candidate PII for placement coordinators, safeguards pagination, and rounds small analytics cohorts', async () => {
    const coordOffersRes = await fetch(`${baseUrl}/api/offers?page=bad&limit=nan`, {
      headers: { Authorization: `Bearer ${coordinatorToken}` },
    });
    expect(coordOffersRes.status).toBe(200);
    const coordOffersJson = (await coordOffersRes.json()) as {
      page: number;
      limit: number;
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
        byRole: Array<{ averageCtc: number; medianCtc: number; offerCount: number }>;
      };
    };
    expect(compJson.compensation.byRole.length).toBeGreaterThan(0);
    for (const row of compJson.compensation.byRole) {
      if (row.offerCount < 3) {
        expect(row.averageCtc % 5000).toBe(0);
        expect(row.medianCtc % 5000).toBe(0);
      }
    }
  });
});
