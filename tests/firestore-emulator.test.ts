import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { deleteDoc, doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { loadServerConfig } from '../server/config.ts';
import { FirestoreRepository } from '../server/repositories/firestoreRepository.ts';
import { buildMinimalPdfBuffer } from '../server/samplePdf.ts';
import { InMemoryPrivateStorageAdapter } from '../server/storage.ts';

const EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '';

function parseEmulatorHost(raw: string): { host: string; port: number } {
  const [host, portStr] = raw.split(':');
  return { host: host || '127.0.0.1', port: Number(portStr) || 8787 };
}

describe.skipIf(!EMULATOR_HOST)(
  'OfferTrust Real Firestore Emulator Security Rules & Persistence Tests',
  () => {
    let testEnv: RulesTestEnvironment;
    const projectId = 'data-blend-vc62s';

    beforeAll(async () => {
      const { host, port } = parseEmulatorHost(EMULATOR_HOST);
      testEnv = await initializeTestEnvironment({
        projectId,
        firestore: {
          host,
          port,
          rules: fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8'),
        },
      });
    });

    beforeEach(async () => {
      await testEnv.clearFirestore();
    });

    afterAll(async () => {
      if (testEnv) {
        await testEnv.cleanup();
      }
    });

    it('enforces real Firestore security rules: denies direct client writes, enforces IDOR isolation, consent grant lifecycle, and admin-only blacklist reads', async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, 'users', 'cand_1'), {
          uid: 'cand_1',
          email: 'cand1@example.com',
          displayName: 'Candidate One',
          role: 'CANDIDATE',
          onboardingState: 'VERIFIED',
          createdAt: '2026-11-01T00:00:00.000Z',
          updatedAt: '2026-11-01T00:00:00.000Z',
        });
        await setDoc(doc(db, 'users', 'admin_1'), {
          uid: 'admin_1',
          email: 'admin@offertrust.org',
          displayName: 'Platform Admin',
          role: 'PLATFORM_ADMIN',
          onboardingState: 'VERIFIED',
          createdAt: '2026-11-01T00:00:00.000Z',
          updatedAt: '2026-11-01T00:00:00.000Z',
        });
        await setDoc(doc(db, 'offers', 'offer_1'), {
          id: 'offer_1',
          internalOfferId: 'OT-2026-E1',
          externalOfferCode: 'EXT-E1',
          candidateUid: 'cand_1',
          candidateName: 'Candidate One',
          organizationId: 'org_acme',
          companyName: 'Acme Corp',
          jobTitle: 'Backend Engineer',
          jobLocation: 'Remote',
          experienceLevel: 'SENIOR',
          annualCtc: 185000,
          fixedCompensation: 155000,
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
        });
        await setDoc(doc(db, 'blacklistRecords', 'bl_1'), {
          id: 'bl_1',
          entityType: 'HR',
          targetEntityId: 'rogue_1',
          investigationId: 'inv_1',
          evidenceRecordId: 'ev_1',
          reviewerUid: 'admin_1',
          reason: 'Confirmed forged documentation',
          status: 'CONFIRMED',
          createdAt: '2026-11-01T00:00:00.000Z',
          updatedAt: '2026-11-01T00:00:00.000Z',
        });
        await setDoc(doc(db, 'auditLogs', 'audit_1'), {
          id: 'audit_1',
          actorUid: 'admin_1',
          actorRole: 'PLATFORM_ADMIN',
          action: 'ORG_VERIFIED',
          targetEntity: 'org:org_acme',
          correlationId: 'corr_1234',
          createdAt: '2026-11-01T00:00:00.000Z',
        });
      });

      const unauthDb = testEnv.unauthenticatedContext().firestore();
      const cand1Db = testEnv
        .authenticatedContext('cand_1', { email: 'cand1@example.com', email_verified: true })
        .firestore();
      const cand2Db = testEnv
        .authenticatedContext('cand_2', { email: 'cand2@example.com', email_verified: true })
        .firestore();
      const unverifiedCand1Db = testEnv
        .authenticatedContext('cand_1', { email: 'cand1@example.com', email_verified: false })
        .firestore();
      const hrExtDb = testEnv
        .authenticatedContext('hr_ext', { email: 'hr@vertex.com', email_verified: true })
        .firestore();
      const adminDb = testEnv
        .authenticatedContext('admin_1', { email: 'admin@offertrust.org', email_verified: true })
        .firestore();

      // Unauthenticated and unverified-email reads fail
      await assertFails(getDoc(doc(unauthDb, 'offers', 'offer_1')));
      await assertFails(getDoc(doc(unverifiedCand1Db, 'offers', 'offer_1')));

      // Owner read succeeds; cross-candidate IDOR read fails
      await assertSucceeds(getDoc(doc(cand1Db, 'offers', 'offer_1')));
      await assertFails(getDoc(doc(cand2Db, 'offers', 'offer_1')));

      // All client direct writes fail (backend Admin SDK is authoritative sole writer)
      await assertFails(
        setDoc(doc(cand2Db, 'users', 'cand_2'), {
          uid: 'cand_2',
          role: 'PLATFORM_ADMIN',
          onboardingState: 'VERIFIED',
        }),
      );
      await assertFails(
        updateDoc(doc(cand1Db, 'offers', 'offer_1'), { verificationStatus: 'REJECTED' }),
      );
      await assertFails(deleteDoc(doc(adminDb, 'auditLogs', 'audit_1')));

      // Blacklist restricted to verified PLATFORM_ADMIN only
      await assertFails(getDoc(doc(cand1Db, 'blacklistRecords', 'bl_1')));
      await assertSucceeds(getDoc(doc(adminDb, 'blacklistRecords', 'bl_1')));

      // External HR cannot read offer_1 without active consent grant
      await assertFails(getDoc(doc(hrExtDb, 'offers', 'offer_1')));

      // Approved unexpired grant enables read
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'offerConsentGrants', 'offer_1_hr_ext'), {
          id: 'offer_1_hr_ext',
          offerId: 'offer_1',
          candidateUid: 'cand_1',
          requestingHrUid: 'hr_ext',
          organizationId: 'org_vertex',
          status: 'APPROVED',
          expiresAtMs: Date.now() + 3600_000,
          updatedAt: new Date().toISOString(),
        });
      });
      await assertSucceeds(getDoc(doc(hrExtDb, 'offers', 'offer_1')));

      // Immediate revocation blocks read immediately
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await updateDoc(doc(ctx.firestore(), 'offerConsentGrants', 'offer_1_hr_ext'), {
          status: 'REVOKED',
          revokedAt: new Date().toISOString(),
        });
      });
      await assertFails(getDoc(doc(hrExtDb, 'offers', 'offer_1')));
    });

    it('filters production records across repository reads, queries, analytics, notifications, and audit logs', async () => {
      const repo = new FirestoreRepository({ projectId, firestoreDatabaseId: '(default)' });
      const createdAt = '2026-11-28T12:00:00.000Z';
      const seed = async (collection: string, id: string, data: Record<string, unknown>) =>
        testEnv.withSecurityRulesDisabled(async (ctx) => {
          await setDoc(doc(ctx.firestore(), collection, id), data);
        });

      await Promise.all([
        seed('users', 'coverage_user', {
          uid: 'coverage_user',
          email: 'coverage@example.com',
          displayName: 'Coverage User',
          role: 'CANDIDATE',
          onboardingState: 'VERIFIED',
          createdAt,
          updatedAt: createdAt,
        }),
        seed('users', 'coverage_demo_user', {
          uid: 'coverage_demo_user',
          email: 'demo@example.com',
          displayName: 'Demo User',
          role: 'CANDIDATE',
          onboardingState: 'VERIFIED',
          isDemo: true,
          createdAt,
          updatedAt: createdAt,
        }),
        seed('organizations', 'org_coverage', {
          id: 'org_coverage',
          name: 'Coverage Corporation',
          domain: 'coverage.example',
          verificationStatus: 'PENDING',
          adminUid: 'coverage_user',
          createdAt,
          updatedAt: createdAt,
        }),
        seed('organizations', 'org_coverage_demo', {
          id: 'org_coverage_demo',
          name: 'Demo Corporation',
          verificationStatus: 'VERIFIED',
          adminUid: 'coverage_demo_user',
          isDemo: true,
          createdAt,
          updatedAt: createdAt,
        }),
        seed('organizationMembers', 'org_coverage_coverage_user', {
          id: 'org_coverage_coverage_user',
          organizationId: 'org_coverage',
          userUid: 'coverage_user',
          userName: 'Coverage User',
          userEmail: 'coverage@example.com',
          memberRole: 'HR',
          canVerifyOffers: true,
          canIssueOffers: false,
          status: 'ACTIVE',
          createdAt,
          updatedAt: createdAt,
        }),
        seed('offers', 'offer_coverage', {
          id: 'offer_coverage',
          internalOfferId: 'OT-2026-COVERAGE',
          externalOfferCode: 'COVERAGE-1',
          candidateUid: 'coverage_user',
          candidateName: 'Coverage User',
          organizationId: 'org_coverage',
          companyName: 'Coverage Corporation',
          jobTitle: 'Test Engineer',
          jobLocation: 'Remote',
          annualCtc: 100000,
          fixedCompensation: 80000,
          variableCompensation: 20000,
          currency: 'USD',
          joiningDate: '2027-01-01',
          expiryDate: '2026-12-31',
          offerStatus: 'OFFERED',
          verificationStatus: 'PENDING',
          duplicateFlag: false,
          createdAt,
          updatedAt: createdAt,
        }),
        seed('offerDocuments', 'doc_coverage', {
          id: 'doc_coverage',
          ownerUid: 'coverage_user',
          offerId: 'offer_coverage',
          originalFileName: 'coverage.pdf',
          sizeBytes: 123,
          sha256: 'coverage-sha256',
          storageKey: 'coverage.pdf',
          createdAt,
        }),
        seed('verificationRequests', 'vreq_coverage', {
          id: 'vreq_coverage',
          offerId: 'offer_coverage',
          candidateUid: 'coverage_user',
          organizationId: 'org_coverage',
          status: 'PENDING',
          stage: 'COMPANY_MATCH',
          createdAt,
          updatedAt: createdAt,
        }),
        seed('verificationEvents', 'vevent_coverage', {
          id: 'vevent_coverage',
          offerId: 'offer_coverage',
          reviewerUid: 'coverage_user',
          action: 'SUBMITTED',
          createdAt,
        }),
        seed('consentRequests', 'consent_coverage', {
          id: 'consent_coverage',
          offerId: 'offer_coverage',
          candidateUid: 'coverage_user',
          requestingHrUid: 'coverage_hr',
          organizationId: 'org_coverage',
          requestedFields: 'compensation',
          status: 'PENDING',
          createdAt,
          expiresAt: '2026-12-31T00:00:00.000Z',
        }),
        seed('fraudReports', 'report_coverage', {
          id: 'report_coverage',
          reporterUid: 'coverage_user',
          category: 'FAKE_OFFER_LETTER',
          summary: 'Coverage report',
          status: 'UNDER_INVESTIGATION',
          createdAt,
          updatedAt: createdAt,
        }),
        seed('investigations', 'inv_coverage', {
          id: 'inv_coverage',
          fraudReportId: 'report_coverage',
          status: 'UNDER_INVESTIGATION',
          findings: 'In progress',
          createdAt,
          updatedAt: createdAt,
        }),
        seed('evidenceRecords', 'evidence_coverage', {
          id: 'evidence_coverage',
          investigationId: 'inv_coverage',
          submittedByUid: 'coverage_user',
          evidenceType: 'document',
          summary: 'Coverage evidence',
          verifiedByAdmin: false,
          createdAt,
        }),
        seed('blacklistRecords', 'blacklist_coverage', {
          id: 'blacklist_coverage',
          entityType: 'CANDIDATE',
          targetEntityId: 'coverage_user',
          investigationId: 'inv_coverage',
          evidenceRecordId: 'evidence_coverage',
          reviewerUid: 'coverage_admin',
          reason: 'Coverage record',
          status: 'CONFIRMED',
          createdAt,
          updatedAt: createdAt,
        }),
        seed('appeals', 'appeal_coverage', {
          id: 'appeal_coverage',
          targetRecordId: 'blacklist_coverage',
          targetType: 'BLACKLIST',
          appellantUid: 'coverage_user',
          statement: 'Coverage appeal',
          status: 'SUBMITTED',
          createdAt,
          updatedAt: createdAt,
        }),
        seed('notifications', 'notification_coverage', {
          id: 'notification_coverage',
          recipientUid: 'coverage_user',
          title: 'Coverage notification',
          message: 'Testing unread state',
          read: false,
          createdAt,
        }),
        seed('auditLogs', 'audit_coverage', {
          id: 'audit_coverage',
          actorUid: 'coverage_user',
          actorRole: 'CANDIDATE',
          action: 'COVERAGE_TEST',
          targetEntity: 'offer:offer_coverage',
          correlationId: 'coverage-correlation',
          createdAt,
        }),
      ]);

      expect(await repo.checkHealth()).toMatchObject({ ok: true, driver: 'firestore' });
      expect(await repo.getUserByUid('coverage_user')).toMatchObject({
        uid: 'coverage_user',
        isDemo: false,
      });
      expect(await repo.getUserByUid('coverage_demo_user')).toBeNull();
      expect(await repo.findUserByEmail(' COVERAGE@EXAMPLE.COM ')).toMatchObject({
        uid: 'coverage_user',
      });
      expect(await repo.listUsers()).toHaveLength(1);

      expect(await repo.getOrganizationById('org_coverage')).toMatchObject({
        id: 'org_coverage',
        isDemo: false,
      });
      expect(await repo.findOrganizationByName(' coverage corporation ')).toMatchObject({
        id: 'org_coverage',
      });
      expect(await repo.listOrganizations()).toHaveLength(1);
      expect(await repo.getOrgMember('org_coverage', 'coverage_user')).toMatchObject({
        status: 'ACTIVE',
      });
      expect(await repo.getOrgMember('org_coverage', 'missing_user')).toBeNull();
      expect(await repo.getOrgMemberById('org_coverage_coverage_user')).not.toBeNull();
      expect(await repo.listOrgMembers('org_coverage')).toHaveLength(1);

      expect(await repo.getOfferById('offer_coverage')).toMatchObject({
        internalOfferId: 'OT-2026-COVERAGE',
      });
      expect(await repo.listOffers({ search: 'OT-2026-COVERAGE' })).toHaveLength(1);
      expect(await repo.countOffers()).toBe(1);
      expect(await repo.getOfferDocumentById('doc_coverage')).not.toBeNull();
      expect(await repo.findDocumentBySha256('coverage-sha256')).toMatchObject({
        id: 'doc_coverage',
      });
      expect(await repo.listOfferDocuments()).toHaveLength(1);
      expect(await repo.listVerificationRequests()).toHaveLength(1);
      expect(await repo.listVerificationEvents('offer_coverage')).toHaveLength(1);

      expect(await repo.getConsentRequestById('consent_coverage')).not.toBeNull();
      expect(await repo.listConsentRequests({ candidateUid: 'coverage_user' })).toHaveLength(1);
      expect(
        await repo.listConsentRequests({
          organizationId: 'org_coverage',
          requestingHrUid: 'coverage_hr',
        }),
      ).toHaveLength(1);
      expect(await repo.listFraudReports('coverage_user')).toHaveLength(1);
      expect(await repo.listInvestigationsBundle()).toMatchObject({
        investigations: [expect.objectContaining({ id: 'inv_coverage' })],
        evidenceRecords: [expect.objectContaining({ id: 'evidence_coverage' })],
        fraudReports: [expect.objectContaining({ id: 'report_coverage' })],
      });
      expect(await repo.listBlacklistRecords()).toHaveLength(1);
      expect(await repo.listAppeals('coverage_user')).toHaveLength(1);

      const newAppeal = await repo.createAppeal({
        appeal: {
          id: 'appeal_coverage_created',
          targetRecordId: 'blacklist_coverage',
          targetType: 'BLACKLIST',
          appellantUid: 'coverage_user',
          statement: 'Requesting review of the coverage record.',
          status: 'SUBMITTED',
          createdAt,
          updatedAt: createdAt,
        },
        actorUid: 'coverage_user',
        actorRole: 'CANDIDATE',
        isVerifiedOrgMember: false,
        audit: {
          id: 'audit_appeal_created',
          actorUid: 'coverage_user',
          actorRole: 'CANDIDATE',
          action: 'APPEAL_SUBMITTED',
          targetEntity: 'blacklist:blacklist_coverage',
          correlationId: 'appeal-created',
          createdAt,
        },
      });
      expect(newAppeal.status).toBe('SUBMITTED');

      const resolvedAppeal = await repo.resolveAppeal({
        appealId: newAppeal.id,
        status: 'UPHELD',
        resolutionNote: 'Review complete.',
        audit: {
          id: 'audit_appeal_resolved',
          actorUid: 'coverage_admin',
          actorRole: 'PLATFORM_ADMIN',
          action: 'APPEAL_RESOLVED',
          targetEntity: `appeal:${newAppeal.id}`,
          correlationId: 'appeal-resolved',
          createdAt,
        },
      });
      expect(resolvedAppeal).toMatchObject({
        status: 'UPHELD',
        resolutionNote: 'Review complete.',
      });

      const updatedReport = await repo.updateFraudReportAndInvestigation({
        reportId: 'report_coverage',
        status: 'RESOLVED',
        findings: 'Investigation completed.',
        audit: {
          id: 'audit_report_updated',
          actorUid: 'coverage_admin',
          actorRole: 'PLATFORM_ADMIN',
          action: 'INVESTIGATION_UPDATED',
          targetEntity: 'fraud:report_coverage',
          correlationId: 'report-updated',
          createdAt,
        },
      });
      expect(updatedReport).toMatchObject({
        report: { status: 'RESOLVED' },
        investigation: { status: 'RESOLVED', findings: 'Investigation completed.' },
      });

      expect(await repo.listNotifications('coverage_user')).toHaveLength(1);
      expect(await repo.markNotificationRead('notification_coverage', 'another_user')).toBeNull();
      expect(
        await repo.markNotificationRead('notification_coverage', 'coverage_user'),
      ).toMatchObject({
        read: true,
      });
      expect(await repo.listAuditLogs({ limit: 1, offset: 0 })).toHaveLength(1);
      expect(await repo.countAuditLogs({ actorUid: 'coverage_user' })).toBe(2);
      await repo.appendAuditLog({
        id: 'audit_coverage_appended',
        actorUid: 'coverage_user',
        actorRole: 'CANDIDATE',
        action: 'APPENDED',
        targetEntity: 'offer:offer_coverage',
        correlationId: 'coverage-appended',
        createdAt,
      });

      expect(await repo.getAnalyticsInputs()).toMatchObject({
        organizations: [expect.objectContaining({ verificationStatus: 'PENDING' })],
        offers: [expect.objectContaining({ id: 'offer_coverage' })],
      });
      expect(await repo.getAdminOverviewStats()).toEqual({
        totalUsers: 1,
        pendingOrgVerifications: 1,
        totalOffers: 1,
        openFraudReports: 0,
        activeBlacklistRecords: 0,
        pendingAppeals: 1,
      });
    });

    it('uses count aggregations and projects analytics inputs while excluding demo records', async () => {
      const repo = new FirestoreRepository({ projectId, firestoreDatabaseId: '(default)' });
      const createdAt = '2026-11-28T12:00:00.000Z';
      const seed = async (collection: string, id: string, data: Record<string, unknown>) =>
        testEnv.withSecurityRulesDisabled(async (ctx) => {
          await setDoc(doc(ctx.firestore(), collection, id), data);
        });

      await Promise.all([
        seed('users', 'live_user', { isDemo: false }),
        seed('users', 'demo_user', { isDemo: true }),
        seed('organizations', 'live_org', {
          id: 'live_org',
          name: 'Private Organization Name',
          verificationStatus: 'PENDING',
          isDemo: false,
        }),
        seed('organizations', 'demo_org', {
          id: 'demo_org',
          verificationStatus: 'PENDING',
          isDemo: true,
        }),
        seed('offers', 'live_offer', {
          id: 'live_offer',
          candidateName: 'Private Candidate Name',
          verificationStatus: 'PENDING',
          duplicateFlag: true,
          similarityFlag: false,
          createdAt,
          updatedAt: createdAt,
          isDemo: false,
        }),
        seed('offers', 'demo_offer', { verificationStatus: 'PENDING', isDemo: true }),
        seed('investigations', 'live_investigation', {
          status: 'UNDER_INVESTIGATION',
          isDemo: false,
        }),
        seed('investigations', 'demo_investigation', {
          status: 'UNDER_INVESTIGATION',
          isDemo: true,
        }),
        seed('verificationRequests', 'live_request', {
          offerId: 'live_offer',
          createdAt,
          updatedAt: createdAt,
          isDemo: false,
        }),
        seed('verificationRequests', 'demo_request', { offerId: 'demo_offer', isDemo: true }),
        seed('verificationEvents', 'live_event', {
          offerId: 'live_offer',
          newStatus: 'PENDING',
          createdAt,
          isDemo: false,
        }),
        seed('verificationEvents', 'demo_event', { offerId: 'demo_offer', isDemo: true }),
        seed('fraudReports', 'live_report', { status: 'UNDER_INVESTIGATION', isDemo: false }),
        seed('fraudReports', 'demo_report', { status: 'UNDER_INVESTIGATION', isDemo: true }),
        seed('blacklistRecords', 'live_blacklist', { status: 'CONFIRMED', isDemo: false }),
        seed('blacklistRecords', 'demo_blacklist', { status: 'CONFIRMED', isDemo: true }),
        seed('appeals', 'live_submitted_appeal', { status: 'SUBMITTED', isDemo: false }),
        seed('appeals', 'live_review_appeal', { status: 'UNDER_REVIEW', isDemo: false }),
        seed('appeals', 'demo_appeal', { status: 'SUBMITTED', isDemo: true }),
      ]);

      const inputs = await repo.getAnalyticsInputs();
      expect(inputs.organizations).toEqual([{ verificationStatus: 'PENDING', isDemo: false }]);
      expect(inputs.offers).toEqual([
        {
          id: 'live_offer',
          verificationStatus: 'PENDING',
          duplicateFlag: true,
          similarityFlag: false,
          createdAt,
          updatedAt: createdAt,
          isDemo: false,
        },
      ]);
      expect(inputs.investigations).toEqual([{ status: 'UNDER_INVESTIGATION', isDemo: false }]);
      expect(inputs.verificationRequests).toEqual([
        { offerId: 'live_offer', createdAt, updatedAt: createdAt, isDemo: false },
      ]);
      expect(inputs.verificationEvents).toEqual([
        { offerId: 'live_offer', newStatus: 'PENDING', createdAt, isDemo: false },
      ]);
      expect(await repo.getAdminOverviewStats()).toEqual({
        totalUsers: 1,
        pendingOrgVerifications: 1,
        totalOffers: 1,
        openFraudReports: 1,
        activeBlacklistRecords: 1,
        pendingAppeals: 2,
      });
    });

    it('persists authoritative state across two independent FirestoreRepository instances and handles concurrent transactions atomically', async () => {
      const repoA = new FirestoreRepository({ projectId, firestoreDatabaseId: '(default)' });
      const repoB = new FirestoreRepository({ projectId, firestoreDatabaseId: '(default)' });
      const storageA = new InMemoryPrivateStorageAdapter();
      const baseCfg = loadServerConfig({ databaseDriver: 'firestore', storageDriver: 'local' });

      const verifier = async (token: string): Promise<DecodedIdToken> => {
        if (token === 'cand_tok') {
          return {
            uid: 'emu_cand_1',
            email: 'cand@emu.test',
            email_verified: true,
            name: 'Emu Candidate',
          } as unknown as DecodedIdToken;
        }
        if (token === 'admin_tok') {
          return {
            uid: 'emu_admin_1',
            email: 'admin@emu.test',
            email_verified: true,
            name: 'Emu Admin',
          } as unknown as DecodedIdToken;
        }
        if (token === 'hr_tok') {
          return {
            uid: 'emu_hr_1',
            email: 'hr@acme.emu',
            email_verified: true,
            name: 'Emu HR',
          } as unknown as DecodedIdToken;
        }
        throw new Error('Bad token');
      };

      const appConfig = {
        ...baseCfg,
        enableDemoMode: false,
        bootstrapAdminEmails: ['admin@emu.test'],
      };

      const { app: appA } = createApp({
        config: appConfig,
        repository: repoA,
        demoRepository: null,
        storage: storageA,
        disableRateLimit: true,
        verifyFirebaseToken: verifier,
      });
      const { app: appB } = createApp({
        config: appConfig,
        repository: repoB,
        demoRepository: null,
        storage: storageA,
        disableRateLimit: true,
        verifyFirebaseToken: verifier,
      });

      const listenApp = async (targetApp: typeof appA) => {
        let srv!: ReturnType<typeof targetApp.listen>;
        await new Promise<void>((resolve, reject) => {
          srv = targetApp.listen(0, '127.0.0.1', () => resolve());
          srv.once('error', reject);
        });
        const addr = srv.address() as AddressInfo;
        return { srv, url: `http://127.0.0.1:${addr.port}` };
      };

      const { srv: srvA, url: urlA } = await listenApp(appA);
      const { srv: srvB, url: urlB } = await listenApp(appB);

      try {
        // 1. Onboard candidate on Instance A
        const onboardRes = await fetch(`${urlA}/api/auth/profile`, {
          method: 'POST',
          headers: { Authorization: 'Bearer cand_tok', 'Content-Type': 'application/json' },
          body: JSON.stringify({ displayName: 'Emu Candidate', role: 'CANDIDATE' }),
        });
        expect(onboardRes.status).toBe(201);

        // 2. Verify persisted profile immediately readable from completely separate Instance B
        const sessionB = await fetch(`${urlB}/api/auth/session`, {
          headers: { Authorization: 'Bearer cand_tok' },
        });
        expect(sessionB.status).toBe(200);
        const sessionJson = (await sessionB.json()) as { profile: { uid: string; role: string } };
        expect(sessionJson.profile.uid).toBe('emu_cand_1');
        expect(sessionJson.profile.role).toBe('CANDIDATE');

        // 3. Upload PDF and test concurrent offer creation transaction race on Firestore Emulator
        const pdfBuf = buildMinimalPdfBuffer(['Emulator Corp Offer', 'CTC USD 175000']);
        const form = new FormData();
        form.append(
          'file',
          new Blob([new Uint8Array(pdfBuf)], { type: 'application/pdf' }),
          'emu.pdf',
        );
        const uploadRes = await fetch(`${urlA}/api/documents/upload`, {
          method: 'POST',
          headers: { Authorization: 'Bearer cand_tok' },
          body: form,
        });
        expect(uploadRes.status).toBe(201);
        const uploadJson = (await uploadRes.json()) as { document: { id: string } };

        const payload = (code: string) => ({
          companyName: 'Emulator Corp',
          jobTitle: 'Staff Engineer',
          jobLocation: 'New York',
          annualCtc: 175000,
          fixedCompensation: 150000,
          variableCompensation: 25000,
          joiningDate: '2027-04-01',
          expiryDate: '2026-12-30',
          externalOfferCode: code,
          documentId: uploadJson.document.id,
        });

        const [tx1, tx2] = await Promise.all([
          fetch(`${urlA}/api/offers`, {
            method: 'POST',
            headers: { Authorization: 'Bearer cand_tok', 'Content-Type': 'application/json' },
            body: JSON.stringify(payload('EMU-1')),
          }),
          fetch(`${urlB}/api/offers`, {
            method: 'POST',
            headers: { Authorization: 'Bearer cand_tok', 'Content-Type': 'application/json' },
            body: JSON.stringify(payload('EMU-2')),
          }),
        ]);

        expect([tx1.status, tx2.status].sort()).toEqual([201, 400]);

        const winningOffer = (await (tx1.status === 201 ? tx1 : tx2).json()) as {
          offer: { id: string; documentId: string };
        };

        // 4. Instance B reads the offer created via Firestore transaction
        const offersOnB = await fetch(`${urlB}/api/offers/${winningOffer.offer.id}`, {
          headers: { Authorization: 'Bearer cand_tok' },
        });
        expect(offersOnB.status).toBe(200);
        const offerBJson = (await offersOnB.json()) as { offer: { companyName: string } };
        expect(offerBJson.offer.companyName).toBe('Emulator Corp');
      } finally {
        await Promise.all([
          new Promise<void>((resolve) => srvA.close(() => resolve())),
          new Promise<void>((resolve) => srvB.close(() => resolve())),
        ]);
      }
    });
  },
);
