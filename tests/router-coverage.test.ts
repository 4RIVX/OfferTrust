import type { AddressInfo } from 'node:net';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { loadServerConfig } from '../server/config.ts';
import { InMemoryRepository } from '../server/repositories/inMemoryRepository.ts';
import { InMemoryPrivateStorageAdapter } from '../server/storage.ts';

async function startTestServer(app: ReturnType<typeof createApp>['app']) {
  let server!: ReturnType<typeof app.listen>;
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
    server.once('error', reject);
  });
  const address = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

describe('extracted API routers', () => {
  let baseUrl = '';
  let server: ReturnType<ReturnType<typeof createApp>['app']['listen']>;
  let candidateToken = '';
  let hrToken = '';
  let companyAdminToken = '';
  let coordinatorToken = '';
  let adminToken = '';

  async function request(
    path: string,
    options: { token?: string; method?: string; body?: unknown } = {},
  ) {
    const headers: Record<string, string> = {};
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    return fetch(`${baseUrl}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  }

  async function createVerifiedEvidence() {
    const reportResponse = await request('/api/fraud/reports', {
      token: candidateToken,
      method: 'POST',
      body: {
        category: 'FAKE_OFFER_LETTER',
        relatedOfferId: 'offer_demo_1',
        description: 'A report used to exercise the evidence and decision routes.',
      },
    });
    expect(reportResponse.status).toBe(201);
    const report = (await reportResponse.json()) as { investigation: { id: string } };

    const evidenceResponse = await request(
      `/api/investigations/${report.investigation.id}/evidence`,
      {
        token: candidateToken,
        method: 'POST',
        body: { evidenceType: 'EMAIL_HEADER', summary: 'Header mismatch in the sender domain.' },
      },
    );
    expect(evidenceResponse.status).toBe(201);
    const evidence = (await evidenceResponse.json()) as { evidenceRecord: { id: string } };

    const verificationResponse = await request(
      `/api/evidence/${evidence.evidenceRecord.id}/verify`,
      {
        token: adminToken,
        method: 'POST',
      },
    );
    expect(verificationResponse.status).toBe(200);
    return {
      investigationId: report.investigation.id,
      evidenceRecordId: evidence.evidenceRecord.id,
    };
  }

  beforeAll(async () => {
    const storage = new InMemoryPrivateStorageAdapter();
    const demoRepository = new InMemoryRepository({ isDemo: true, storage });
    const config = {
      ...loadServerConfig({ databaseDriver: 'memory', storageDriver: 'local' }),
      enableDemoMode: true,
    };
    const { app } = createApp({
      config,
      repository: new InMemoryRepository({ isDemo: false, storage }),
      demoRepository,
      storage,
      disableRateLimit: true,
    });
    const started = await startTestServer(app);
    server = started.server;
    baseUrl = started.baseUrl;

    const login = async (uid: string) => {
      const response = await request('/api/auth/demo-session', { method: 'POST', body: { uid } });
      expect(response.status).toBe(200);
      return ((await response.json()) as { token: string }).token;
    };
    candidateToken = await login('demo_candidate_1');
    hrToken = await login('demo_hr_1');
    companyAdminToken = await login('demo_company_admin_1');
    coordinatorToken = await login('demo_coordinator_1');
    adminToken = await login('demo_admin_1');
  });

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('requires authentication on each extracted router', async () => {
    const protectedRequests = [
      { path: '/api/consent' },
      { path: '/api/investigations' },
      { path: '/api/blacklist' },
      { path: '/api/blacklist/appeals' },
      { path: '/api/organizations' },
      { path: '/api/organizations', method: 'POST' },
      { path: '/api/organizations/org_helios_robotics/verify', method: 'POST' },
      { path: '/api/organizations/members' },
      { path: '/api/organizations/members', method: 'POST' },
      { path: '/api/organizations/members/member-id', method: 'PATCH' },
      { path: '/api/notifications' },
      { path: '/api/notifications/notif_demo_1/read', method: 'PATCH' },
      { path: '/api/admin/overview' },
      { path: '/api/analytics/overview' },
      { path: '/api/assistant/guidance' },
    ];
    for (const { path, method } of protectedRequests) {
      expect((await request(path, { method })).status, `${method ?? 'GET'} ${path}`).toBe(401);
    }
  });

  it('covers consent listing, creation, transitions, wrong roles, and schema errors', async () => {
    expect((await request('/api/consent', { token: candidateToken })).status).toBe(200);
    expect((await request('/api/consent', { token: hrToken })).status).toBe(200);
    expect(
      (
        await request('/api/consent/request', {
          token: candidateToken,
          method: 'POST',
          body: { offerId: 'offer_demo_2', requestedFields: 'Annual CTC', expiryHours: 24 },
        })
      ).status,
    ).toBe(403);

    const invalid = await request('/api/consent/request', {
      token: hrToken,
      method: 'POST',
      body: { offerId: 'bad id', requestedFields: 'x', expiryHours: 900 },
    });
    expect(invalid.status).toBe(400);

    const created = await request('/api/consent/request', {
      token: hrToken,
      method: 'POST',
      body: { offerId: 'offer_demo_2', requestedFields: 'Annual CTC', expiryHours: 24 },
    });
    expect(created.status).toBe(201);
    const first = (await created.json()) as { consentRequest: { id: string } };
    expect(
      (
        await request(`/api/consent/${first.consentRequest.id}/approve`, {
          token: hrToken,
          method: 'POST',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(`/api/consent/${first.consentRequest.id}/approve`, {
          token: candidateToken,
          method: 'POST',
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await request(`/api/consent/${first.consentRequest.id}/revoke`, {
          token: candidateToken,
          method: 'POST',
        })
      ).status,
    ).toBe(200);

    const second = await request('/api/consent/request', {
      token: hrToken,
      method: 'POST',
      body: { offerId: 'offer_demo_2', requestedFields: 'Annual CTC', expiryHours: 12 },
    });
    const secondBody = (await second.json()) as { consentRequest: { id: string } };
    expect(
      (
        await request(`/api/consent/${secondBody.consentRequest.id}/reject`, {
          token: candidateToken,
          method: 'POST',
        })
      ).status,
    ).toBe(200);
  });

  it('covers fraud reporting and investigation authorization, validation, and evidence workflows', async () => {
    const invalidReport = await request('/api/fraud/reports', {
      token: candidateToken,
      method: 'POST',
      body: { category: 'INVALID', relatedOfferId: 'bad id', description: 'short' },
    });
    expect(invalidReport.status).toBe(400);

    const reportResponse = await request('/api/fraud/reports', {
      token: candidateToken,
      method: 'POST',
      body: {
        category: 'FAKE_OFFER_LETTER',
        relatedOfferId: 'offer_demo_1',
        description: 'The offer details do not match the issuing company records.',
      },
    });
    expect(reportResponse.status).toBe(201);
    const report = (await reportResponse.json()) as {
      report: { id: string };
      investigation: { id: string };
    };
    expect((await request('/api/fraud/reports', { token: candidateToken })).status).toBe(200);
    expect((await request('/api/investigations', { token: candidateToken })).status).toBe(403);
    expect((await request('/api/investigations', { token: adminToken })).status).toBe(200);

    expect(
      (
        await request(`/api/fraud/reports/${report.report.id}`, {
          token: candidateToken,
          method: 'PATCH',
          body: { status: 'RESOLVED', findings: 'Reviewed evidence.' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(`/api/fraud/reports/${report.report.id}`, {
          token: adminToken,
          method: 'PATCH',
          body: { status: 'INVALID', findings: 'bad' },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(`/api/fraud/reports/${report.report.id}`, {
          token: adminToken,
          method: 'PATCH',
          body: { status: 'DECISION_PENDING', findings: 'Verified company records were reviewed.' },
        })
      ).status,
    ).toBe(200);

    expect(
      (
        await request(`/api/investigations/${report.investigation.id}/evidence`, {
          token: hrToken,
          method: 'POST',
          body: { evidenceType: 'EMAIL_HEADER', summary: 'Unauthorized user attempt.' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(`/api/investigations/${report.investigation.id}/evidence`, {
          token: candidateToken,
          method: 'POST',
          body: { evidenceType: 'x', summary: 'bad' },
        })
      ).status,
    ).toBe(400);

    const form = new FormData();
    form.append('evidenceType', 'EMAIL_HEADER');
    form.append('summary', 'Captured sender headers show a domain mismatch.');
    form.append(
      'file',
      new Blob([new Uint8Array([1, 2, 3])], { type: 'application/octet-stream' }),
      'headers.bin',
    );
    const evidenceResponse = await fetch(
      `${baseUrl}/api/investigations/${report.investigation.id}/evidence`,
      { method: 'POST', headers: { Authorization: `Bearer ${candidateToken}` }, body: form },
    );
    expect(evidenceResponse.status).toBe(201);
    const evidence = (await evidenceResponse.json()) as { evidenceRecord: { id: string } };
    expect(
      (
        await request(`/api/evidence/${evidence.evidenceRecord.id}/verify`, {
          token: candidateToken,
          method: 'POST',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(`/api/evidence/${evidence.evidenceRecord.id}/verify`, {
          token: adminToken,
          method: 'POST',
        })
      ).status,
    ).toBe(200);
    const download = await request(`/api/evidence/${evidence.evidenceRecord.id}/download`, {
      token: adminToken,
    });
    expect(download.status).toBe(200);
    expect((await download.arrayBuffer()).byteLength).toBe(3);
  });

  it('covers blacklist decisions with verified evidence and rejects invalid requests', async () => {
    expect((await request('/api/blacklist', { token: adminToken })).status).toBe(200);
    expect((await request('/api/blacklist', { token: candidateToken })).status).toBe(403);
    expect(
      (
        await request('/api/blacklist/decisions', {
          token: adminToken,
          method: 'POST',
          body: { entityType: 'NOPE' },
        })
      ).status,
    ).toBe(400);

    const { investigationId, evidenceRecordId } = await createVerifiedEvidence();
    const decision = await request('/api/blacklist/decisions', {
      token: adminToken,
      method: 'POST',
      body: {
        entityType: 'CANDIDATE',
        targetEntityId: 'demo_candidate_1',
        investigationId,
        evidenceRecordId,
        reason: 'Verified report evidence supports this review decision.',
        status: 'UNDER_INVESTIGATION',
      },
    });
    expect(decision.status).toBe(201);
    expect(decision.headers.get('content-type')).toContain('application/json');
  });

  it('covers appeal submission, resolution, wrong roles, and validation errors', async () => {
    expect((await request('/api/blacklist/appeals', { token: candidateToken })).status).toBe(200);
    expect(
      (
        await request('/api/blacklist/appeals', {
          token: candidateToken,
          method: 'POST',
          body: { targetRecordId: 'bad id', targetType: 'NOPE', statement: 'short' },
        })
      ).status,
    ).toBe(400);

    const { investigationId, evidenceRecordId } = await createVerifiedEvidence();
    const blacklistResponse = await request('/api/blacklist/decisions', {
      token: adminToken,
      method: 'POST',
      body: {
        entityType: 'CANDIDATE',
        targetEntityId: 'demo_candidate_1',
        investigationId,
        evidenceRecordId,
        reason: 'Verified report evidence supports this candidate review.',
        status: 'CONFIRMED',
      },
    });
    expect(blacklistResponse.status).toBe(201);
    const blacklist = (await blacklistResponse.json()) as { blacklistRecord: { id: string } };

    const submitted = await request('/api/blacklist/appeals', {
      token: candidateToken,
      method: 'POST',
      body: {
        targetRecordId: blacklist.blacklistRecord.id,
        targetType: 'BLACKLIST',
        statement: 'The cited evidence does not identify my account or offer.',
      },
    });
    expect(submitted.status).toBe(201);
    const appeal = (await submitted.json()) as { appeal: { id: string } };
    expect(
      (
        await request(`/api/blacklist/appeals/${appeal.appeal.id}`, {
          token: candidateToken,
          method: 'PATCH',
          body: { status: 'UPHELD', resolutionNote: 'Reviewed.' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(`/api/blacklist/appeals/${appeal.appeal.id}`, {
          token: adminToken,
          method: 'PATCH',
          body: { status: 'INVALID', resolutionNote: 'Reviewed.' },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(`/api/blacklist/appeals/${appeal.appeal.id}`, {
          token: adminToken,
          method: 'PATCH',
          body: {
            status: 'UPHELD',
            resolutionNote: 'The appeal was reviewed by an administrator.',
          },
        })
      ).status,
    ).toBe(200);
  });

  it('covers analytics endpoints for authenticated profiles', async () => {
    const overview = await request('/api/analytics/overview', { token: coordinatorToken });
    expect(overview.status).toBe(200);
    expect(await overview.json()).toHaveProperty('overview');
    const compensation = await request('/api/analytics/compensation?currency=USD', {
      token: candidateToken,
    });
    expect(compensation.status).toBe(200);
    expect(await compensation.json()).toHaveProperty('compensation');
  });

  it('builds assistant responses for each supported role', async () => {
    for (const token of [
      candidateToken,
      hrToken,
      companyAdminToken,
      coordinatorToken,
      adminToken,
    ]) {
      const response = await request('/api/assistant/guidance', { token });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        advisoryNotice: expect.stringContaining('Advisory guidance only.'),
        items: expect.any(Array),
      });
    }
  });

  it('covers demo auth routes and candidate profile retrieval', async () => {
    const personas = await request('/api/demo/personas');
    expect(personas.status).toBe(200);
    expect(((await personas.json()) as { personas: unknown[] }).personas.length).toBeGreaterThan(0);
    expect((await request('/api/auth/me', { token: candidateToken })).status).toBe(200);
    expect((await request('/api/auth/session', { token: candidateToken })).status).toBe(200);
    expect((await request('/api/candidates/me', { token: candidateToken })).status).toBe(200);
    expect(
      (
        await request('/api/auth/profile', {
          token: candidateToken,
          method: 'POST',
          body: { displayName: 'Cannot onboard a demo persona', role: 'CANDIDATE' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await request('/api/auth/demo-session', {
          method: 'POST',
          body: { uid: 'not_a_demo_persona' },
        })
      ).status,
    ).toBe(404);
  });

  it('allows demo reset only for demo sessions', async () => {
    const storage = new InMemoryPrivateStorageAdapter();
    const demoRepository = new InMemoryRepository({ isDemo: true, storage });
    const config = {
      ...loadServerConfig({ databaseDriver: 'memory', storageDriver: 'local' }),
      enableDemoMode: true,
    };
    const { app } = createApp({
      config,
      repository: new InMemoryRepository({ isDemo: false, storage }),
      demoRepository,
      storage,
      disableRateLimit: true,
    });
    const started = await startTestServer(app);
    try {
      const login = await fetch(`${started.baseUrl}/api/auth/demo-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uid: 'demo_candidate_1' }),
      });
      const { token } = (await login.json()) as { token: string };
      const reset = await fetch(`${started.baseUrl}/api/demo/reset`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(reset.status).toBe(200);
      expect(await reset.json()).toEqual({ reset: true });
    } finally {
      await new Promise<void>((resolve) => started.server.close(() => resolve()));
    }
  });

  it('covers organization visibility, verification, membership permissions, and edge cases', async () => {
    expect(
      (
        await request('/api/organizations', {
          token: candidateToken,
          method: 'POST',
          body: {},
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await request('/api/organizations/org_helios_robotics/verify', {
          token: candidateToken,
          method: 'POST',
          body: { decision: 'VERIFIED' },
        })
      ).status,
    ).toBe(403);
    expect((await request('/api/organizations/members', { token: candidateToken })).status).toBe(
      403,
    );
    expect(
      (
        await request('/api/organizations/members', {
          token: candidateToken,
          method: 'POST',
          body: {},
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await request('/api/organizations/members/member-id', {
          token: candidateToken,
          method: 'PATCH',
          body: {},
        })
      ).status,
    ).toBe(403);

    const candidateOrganizations = (await (
      await request('/api/organizations', { token: candidateToken })
    ).json()) as { organizations: Array<{ id: string }> };
    expect(candidateOrganizations.organizations.map(({ id }) => id)).not.toContain(
      'org_helios_robotics',
    );
    const adminOrganizations = (await (
      await request('/api/organizations', { token: adminToken })
    ).json()) as { organizations: Array<{ id: string }> };
    expect(adminOrganizations.organizations.map(({ id }) => id)).toContain('org_helios_robotics');

    const invalidOrganization = await request('/api/organizations', {
      token: companyAdminToken,
      method: 'POST',
      body: { name: 'x' },
    });
    expect(invalidOrganization.status).toBe(400);
    const createdOrganization = await request('/api/organizations', {
      token: companyAdminToken,
      method: 'POST',
      body: {
        name: 'Coverage Test Company',
        domain: 'coverage.example.test',
        registrationNumber: 'COV-2026-01',
        industry: 'Software',
        headquarters: 'Seattle, WA',
        verificationDocSummary: 'Corporate registration documentation submitted for review.',
      },
    });
    expect(createdOrganization.status).toBe(201);
    expect(
      ((await createdOrganization.json()) as { organization: { verificationStatus: string } })
        .organization.verificationStatus,
    ).toBe('PENDING');

    expect(
      (
        await request('/api/organizations/org_helios_robotics/verify', {
          token: adminToken,
          method: 'POST',
          body: { decision: 'INVALID' },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request('/api/organizations/missing_org/verify', {
          token: adminToken,
          method: 'POST',
          body: { decision: 'VERIFIED' },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await request('/api/organizations/org_helios_robotics/verify', {
          token: adminToken,
          method: 'POST',
          body: { decision: 'VERIFIED' },
        })
      ).status,
    ).toBe(200);

    const companyMembers = (await (
      await request('/api/organizations/members', { token: companyAdminToken })
    ).json()) as { members: Array<{ id: string }> };
    expect(companyMembers.members.map(({ id }) => id)).toContain('org_acme_cloud_demo_hr_1');
    const allMembers = (await (
      await request('/api/organizations/members', { token: adminToken })
    ).json()) as { members: Array<{ id: string }> };
    expect(allMembers.members.map(({ id }) => id)).toContain('org_vertex_fintech_demo_hr_2');
    const invalidMember = await request('/api/organizations/members', {
      token: companyAdminToken,
      method: 'POST',
      body: { userEmail: 'not-an-email' },
    });
    expect(invalidMember.status).toBe(400);

    const addMember = async (token: string, extra: Record<string, unknown> = {}) =>
      request('/api/organizations/members', {
        token,
        method: 'POST',
        body: {
          userEmail: 'new.hr@coverage.example.test',
          displayName: 'Coverage HR Member',
          memberRole: 'HR',
          canVerifyOffers: true,
          canIssueOffers: false,
          ...extra,
        },
      });
    expect((await addMember(adminToken)).status).toBe(400);
    const addedMemberResponse = await addMember(companyAdminToken);
    expect(addedMemberResponse.status).toBe(201);
    const addedMember = (await addedMemberResponse.json()) as { member: { id: string } };

    expect(
      (
        await request('/api/organizations/members/missing_member', {
          token: companyAdminToken,
          method: 'PATCH',
          body: { canIssueOffers: false },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await request('/api/organizations/members/org_vertex_fintech_demo_hr_2', {
          token: companyAdminToken,
          method: 'PATCH',
          body: { canIssueOffers: false },
        })
      ).status,
    ).toBe(403);
    const updatedMember = await request(`/api/organizations/members/${addedMember.member.id}`, {
      token: companyAdminToken,
      method: 'PATCH',
      body: { canIssueOffers: true, status: 'REVOKED' },
    });
    expect(updatedMember.status).toBe(200);
    expect(((await updatedMember.json()) as { member: { status: string } }).member.status).toBe(
      'REVOKED',
    );

    expect(
      (
        await request('/api/organizations/members/org_acme_cloud_demo_company_admin_1', {
          token: adminToken,
          method: 'PATCH',
          body: { status: 'PENDING' },
        })
      ).status,
    ).toBe(200);
    const inactiveMembers = (await (
      await request('/api/organizations/members', { token: companyAdminToken })
    ).json()) as { members: Array<{ id: string }> };
    expect(inactiveMembers.members.map(({ id }) => id)).toEqual([
      'org_acme_cloud_demo_company_admin_1',
    ]);
    expect((await addMember(companyAdminToken, { userEmail: 'pending@example.test' })).status).toBe(
      403,
    );
    expect(
      (
        await request('/api/organizations/members/org_acme_cloud_demo_company_admin_1', {
          token: adminToken,
          method: 'PATCH',
          body: { status: 'ACTIVE' },
        })
      ).status,
    ).toBe(200);
  });

  it('covers notification ownership and administrator overview authorization', async () => {
    expect(
      (
        await request('/api/notifications/notif_demo_1/read', {
          method: 'PATCH',
        })
      ).status,
    ).toBe(401);
    const candidateNotifications = (await (
      await request('/api/notifications', { token: candidateToken })
    ).json()) as { notifications: Array<{ id: string; read: boolean; recipientUid: string }> };
    expect(candidateNotifications.notifications.map(({ id }) => id)).toContain('notif_demo_1');
    expect(candidateNotifications.notifications.length).toBeGreaterThanOrEqual(2);
    expect(
      candidateNotifications.notifications.every(
        ({ recipientUid }) => recipientUid === 'demo_candidate_1',
      ),
    ).toBe(true);
    const hrNotifications = (await (
      await request('/api/notifications', { token: hrToken })
    ).json()) as { notifications: Array<{ recipientUid: string }> };
    expect(hrNotifications.notifications.length).toBeGreaterThan(0);
    expect(
      hrNotifications.notifications.every(({ recipientUid }) => recipientUid === 'demo_hr_1'),
    ).toBe(true);

    const markedRead = await request('/api/notifications/notif_demo_1/read', {
      token: candidateToken,
      method: 'PATCH',
    });
    expect(markedRead.status).toBe(200);
    expect(
      ((await markedRead.json()) as { notification: { read: boolean } }).notification.read,
    ).toBe(true);
    expect(
      (
        await request('/api/notifications/notif_demo_1/read', {
          token: hrToken,
          method: 'PATCH',
        })
      ).status,
    ).toBe(404);

    expect((await request('/api/admin/overview', { token: candidateToken })).status).toBe(403);
    const overview = await request('/api/admin/overview', { token: adminToken });
    expect(overview.status).toBe(200);
    expect(await overview.json()).toHaveProperty('stats.totalUsers');
  });

  it('covers production auth onboarding, profile updates, and disabled demo routes', async () => {
    const storage = new InMemoryPrivateStorageAdapter();
    const repository = new InMemoryRepository({ isDemo: false, storage });
    const config = {
      ...loadServerConfig({ databaseDriver: 'memory', storageDriver: 'local' }),
      enableDemoMode: false,
    };
    const identities: Record<string, Partial<DecodedIdToken>> = {
      unprofiled: {
        uid: 'unprofiled_user',
        email: 'unprofiled@example.test',
        email_verified: true,
        name: 'Unprofiled User',
      },
      candidate: {
        uid: 'onboard_candidate',
        email: 'candidate@example.test',
        email_verified: true,
        name: 'Candidate Example',
      },
      hr: {
        uid: 'onboard_hr',
        email: 'hr@example.test',
        email_verified: true,
        name: 'HR Example',
      },
      hr2: {
        uid: 'onboard_hr_2',
        email: 'hr2@example.test',
        email_verified: true,
        name: 'Second HR',
      },
      unverified: {
        uid: 'unverified_user',
        email: 'unverified@example.test',
        email_verified: false,
        name: 'Unverified User',
      },
    };
    const { app } = createApp({
      config,
      repository,
      demoRepository: null,
      storage,
      disableRateLimit: true,
      verifyFirebaseToken: async (token) => identities[token] as DecodedIdToken,
    });
    const started = await startTestServer(app);
    const prodRequest = (path: string, token: string, method = 'GET', body?: unknown) =>
      fetch(`${started.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });

    try {
      expect((await prodRequest('/api/auth/me', 'unprofiled')).status).toBe(200);
      expect((await prodRequest('/api/auth/session', 'unprofiled')).status).toBe(200);
      expect((await prodRequest('/api/candidates/me', 'unprofiled')).status).toBe(403);
      expect((await prodRequest('/api/auth/session', 'unverified')).status).toBe(403);
      expect((await prodRequest('/api/demo/personas', 'unprofiled')).status).toBe(200);
      expect(
        (
          (await (await prodRequest('/api/demo/personas', 'unprofiled')).json()) as {
            personas: unknown[];
          }
        ).personas,
      ).toEqual([]);
      expect(
        (
          await prodRequest('/api/auth/demo-session', 'unprofiled', 'POST', {
            uid: 'demo_candidate_1',
          })
        ).status,
      ).toBe(403);
      expect((await prodRequest('/api/demo/reset', 'unprofiled', 'POST')).status).toBe(403);

      expect((await prodRequest('/api/auth/profile', 'candidate', 'POST', {})).status).toBe(400);
      expect(
        (
          await prodRequest('/api/auth/profile', 'candidate', 'POST', {
            displayName: 'Admin Escalation',
            role: 'PLATFORM_ADMIN',
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await prodRequest('/api/auth/profile', 'hr', 'POST', {
            displayName: 'HR Example',
            role: 'HR',
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await prodRequest('/api/auth/profile', 'candidate', 'POST', {
            displayName: 'Candidate Example',
            role: 'CANDIDATE',
          })
        ).status,
      ).toBe(201);
      expect(
        (
          await prodRequest('/api/auth/profile', 'hr', 'POST', {
            displayName: 'HR Example',
            role: 'HR',
            organizationName: 'Example Company',
          })
        ).status,
      ).toBe(201);
      expect(
        (
          await prodRequest('/api/auth/profile', 'hr2', 'POST', {
            displayName: 'Second HR',
            role: 'HR',
            organizationName: 'Example Company',
          })
        ).status,
      ).toBe(201);

      expect(
        (
          await prodRequest('/api/candidates/me', 'candidate', 'PATCH', {
            phone: '+1-555-0100',
            headline: 'Updated headline',
          })
        ).status,
      ).toBe(200);
      expect((await prodRequest('/api/candidates/me', 'candidate')).status).toBe(200);
      expect(
        (await prodRequest('/api/candidates/me', 'candidate', 'PATCH', { phone: 4 })).status,
      ).toBe(400);
    } finally {
      await new Promise<void>((resolve) => started.server.close(() => resolve()));
    }
  });
});
