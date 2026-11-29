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
