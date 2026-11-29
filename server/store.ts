import fs from 'node:fs';
import path from 'node:path';
import type {
  Appeal,
  AuditLog,
  BlacklistRecord,
  ConsentRequest,
  EvidenceRecord,
  FraudReport,
  Investigation,
  NotificationItem,
  Offer,
  OfferDocument,
  Organization,
  OrganizationMember,
  UserProfile,
  VerificationEvent,
  VerificationRequest,
} from '../src/shared/types.ts';
import { normalizeDocumentText } from '../src/shared/domain.ts';
import { buildMinimalPdfBuffer } from './samplePdf.ts';
import { sha256Hex } from './security.ts';
import type { PrivateDocumentStorageAdapter } from './storage.ts';

export interface OfferTrustDatabase {
  users: UserProfile[];
  organizations: Organization[];
  organizationMembers: OrganizationMember[];
  offers: Offer[];
  offerDocuments: OfferDocument[];
  verificationRequests: VerificationRequest[];
  verificationEvents: VerificationEvent[];
  consentRequests: ConsentRequest[];
  fraudReports: FraudReport[];
  investigations: Investigation[];
  evidenceRecords: EvidenceRecord[];
  blacklistRecords: BlacklistRecord[];
  appeals: Appeal[];
  notifications: NotificationItem[];
  auditLogs: AuditLog[];
}

export class OfferTrustStore {
  private readonly dbPath: string;
  private state: OfferTrustDatabase;
  private readonly storage: PrivateDocumentStorageAdapter;

  constructor(storage: PrivateDocumentStorageAdapter, dataDir?: string) {
    this.storage = storage;
    const dir = path.resolve(dataDir ?? path.resolve(process.cwd(), '.offertrust_data'));
    fs.mkdirSync(dir, { recursive: true });
    this.dbPath = path.join(dir, 'offertrust-db.json');
    this.state = this.loadOrInitialize();
  }

  private loadOrInitialize(): OfferTrustDatabase {
    if (fs.existsSync(this.dbPath)) {
      try {
        const raw = fs.readFileSync(this.dbPath, 'utf8');
        const parsed = JSON.parse(raw) as OfferTrustDatabase;
        if (parsed && Array.isArray(parsed.users) && Array.isArray(parsed.offers)) {
          return parsed;
        }
      } catch {
        // Re-initialize on corrupt file
      }
    }
    const seeded = this.createSeedData();
    this.persistSync(seeded);
    return seeded;
  }

  private persistSync(snapshot: OfferTrustDatabase = this.state): void {
    const tmpPath = `${this.dbPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(snapshot, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.dbPath);
  }

  async save(): Promise<void> {
    this.persistSync(this.state);
  }

  get data(): OfferTrustDatabase {
    return this.state;
  }

  async resetDemoData(): Promise<void> {
    const nonDemoUsers = this.state.users.filter((u) => !u.isDemo);
    const nonDemoOrgs = this.state.organizations.filter((o) => !o.isDemo);
    const nonDemoMembers = this.state.organizationMembers.filter((m) => !m.isDemo);
    const nonDemoOffers = this.state.offers.filter((o) => !o.isDemo);
    const nonDemoDocs = this.state.offerDocuments.filter((d) => !d.isDemo);
    const nonDemoVReqs = this.state.verificationRequests.filter((v) => !v.isDemo);
    const nonDemoVEvents = this.state.verificationEvents.filter((v) => !v.isDemo);
    const nonDemoConsents = this.state.consentRequests.filter((c) => !c.isDemo);
    const nonDemoFraud = this.state.fraudReports.filter((f) => !f.isDemo);
    const nonDemoInv = this.state.investigations.filter((i) => !i.isDemo);
    const nonDemoEv = this.state.evidenceRecords.filter((e) => !e.isDemo);
    const nonDemoBl = this.state.blacklistRecords.filter((b) => !b.isDemo);
    const nonDemoAppeals = this.state.appeals.filter((a) => !a.isDemo);
    const nonDemoNotifs = this.state.notifications.filter((n) => !n.isDemo);
    const nonDemoLogs = this.state.auditLogs.filter((l) => !l.isDemo);

    const seed = this.createSeedData();
    this.state = {
      users: [...nonDemoUsers, ...seed.users],
      organizations: [...nonDemoOrgs, ...seed.organizations],
      organizationMembers: [...nonDemoMembers, ...seed.organizationMembers],
      offers: [...nonDemoOffers, ...seed.offers],
      offerDocuments: [...nonDemoDocs, ...seed.offerDocuments],
      verificationRequests: [...nonDemoVReqs, ...seed.verificationRequests],
      verificationEvents: [...nonDemoVEvents, ...seed.verificationEvents],
      consentRequests: [...nonDemoConsents, ...seed.consentRequests],
      fraudReports: [...nonDemoFraud, ...seed.fraudReports],
      investigations: [...nonDemoInv, ...seed.investigations],
      evidenceRecords: [...nonDemoEv, ...seed.evidenceRecords],
      blacklistRecords: [...nonDemoBl, ...seed.blacklistRecords],
      appeals: [...nonDemoAppeals, ...seed.appeals],
      notifications: [...nonDemoNotifs, ...seed.notifications],
      auditLogs: [...nonDemoLogs, ...seed.auditLogs],
    };
    await this.save();
  }

  private createSeedData(): OfferTrustDatabase {
    const now = '2026-11-20T10:00:00.000Z';
    const futureExpiry = '2027-02-28T23:59:59.000Z';

    const pdf1 = buildMinimalPdfBuffer([
      'ACME CLOUD SYSTEMS INC. - OFFICIAL EMPLOYMENT OFFER',
      'Offer ID: OFR-2026-ACME-9041',
      'Candidate: Maya Lin',
      'Role: Senior Backend Engineer | Location: San Francisco, CA',
      'Annual CTC: USD 185,000 (Fixed: USD 155,000 | Variable: USD 30,000)',
      'Joining Date: 2027-01-12 | Expiry Date: 2026-12-20',
      'Authorized Signatory: Elena Rostova, Talent Acquisition Lead',
    ]);
    const pdf1Sha = sha256Hex(pdf1);
    const pdf1Key = 'demo_doc_acme_9041.pdf';
    void this.storage.putPrivateObject(pdf1Key, pdf1);

    const pdf2 = buildMinimalPdfBuffer([
      'VERTEX FINTECH LABS - OFFER OF EMPLOYMENT',
      'Offer ID: OFR-2026-VRTX-4418',
      'Candidate: Maya Lin',
      'Role: Staff Platform Engineer | Location: New York, NY',
      'Annual CTC: USD 210,000 (Fixed: USD 175,000 | Variable: USD 35,000)',
      'Joining Date: 2027-01-25 | Expiry Date: 2026-12-30',
      'Authorized Signatory: Marcus Vance, Director of People Operations',
    ]);
    const pdf2Sha = sha256Hex(pdf2);
    const pdf2Key = 'demo_doc_vertex_4418.pdf';
    void this.storage.putPrivateObject(pdf2Key, pdf2);

    const pdf3 = buildMinimalPdfBuffer([
      'HELIOS ROBOTICS CORP - CONDITIONAL OFFER',
      'Offer ID: OFR-2026-HELI-1102',
      'Candidate: Maya Lin',
      'Role: Distributed Systems Engineer | Location: Austin, TX',
      'Annual CTC: USD 168,000 (Fixed: USD 148,000 | Variable: USD 20,000)',
      'Joining Date: 2027-02-02 | Expiry Date: 2026-12-22',
      'Authorized Signatory: Hiring Committee',
    ]);
    const pdf3Sha = sha256Hex(pdf3);
    const pdf3Key = 'demo_doc_helios_1102.pdf';
    void this.storage.putPrivateObject(pdf3Key, pdf3);

    const users: UserProfile[] = [
      {
        uid: 'demo_candidate_1',
        email: 'maya.lin@demo.offertrust.io',
        displayName: 'Maya Lin',
        role: 'CANDIDATE',
        onboardingState: 'VERIFIED',
        location: 'San Francisco, CA',
        headline: 'Distributed Systems & Backend Engineer',
        phone: '+1-415-555-0142',
        isDemo: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        uid: 'demo_hr_1',
        email: 'elena.rostova@acmecloud.demo',
        displayName: 'Elena Rostova',
        role: 'HR',
        onboardingState: 'VERIFIED',
        organizationId: 'org_acme_cloud',
        location: 'San Francisco, CA',
        headline: 'Talent Acquisition Lead, Acme Cloud Systems',
        isDemo: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        uid: 'demo_hr_2',
        email: 'marcus.vance@vertexfintech.demo',
        displayName: 'Marcus Vance',
        role: 'HR',
        onboardingState: 'VERIFIED',
        organizationId: 'org_vertex_fintech',
        location: 'New York, NY',
        headline: 'Director of People Operations, Vertex FinTech',
        isDemo: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        uid: 'demo_company_admin_1',
        email: 'david.park@acmecloud.demo',
        displayName: 'David Park',
        role: 'COMPANY_ADMIN',
        onboardingState: 'VERIFIED',
        organizationId: 'org_acme_cloud',
        location: 'San Francisco, CA',
        headline: 'VP of People & Compliance, Acme Cloud Systems',
        isDemo: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        uid: 'demo_coordinator_1',
        email: 'priya.nair@pacifictech.edu.demo',
        displayName: 'Prof. Priya Nair',
        role: 'PLACEMENT_COORDINATOR',
        onboardingState: 'VERIFIED',
        organizationId: 'org_pacific_institute',
        location: 'Seattle, WA',
        headline: 'Director of Career & Placement Integrity',
        isDemo: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        uid: 'demo_admin_1',
        email: 'arjun.mehta@trust.offertrust.io',
        displayName: 'Arjun Mehta',
        role: 'PLATFORM_ADMIN',
        onboardingState: 'VERIFIED',
        location: 'New York, NY',
        headline: 'Principal Trust & Governance Administrator',
        isDemo: true,
        createdAt: now,
        updatedAt: now,
      },
    ];

    const organizations: Organization[] = [
      {
        id: 'org_acme_cloud',
        name: 'Acme Cloud Systems',
        domain: 'acmecloud.demo',
        registrationNumber: 'US-DE-8841209',
        industry: 'Cloud Infrastructure',
        headquarters: 'San Francisco, CA',
        verificationStatus: 'VERIFIED',
        adminUid: 'demo_company_admin_1',
        verificationDocSummary: 'Delaware Certificate of Good Standing & Domain DKIM Proof verified.',
        isDemo: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'org_vertex_fintech',
        name: 'Vertex FinTech Labs',
        domain: 'vertexfintech.demo',
        registrationNumber: 'US-NY-5519044',
        industry: 'Financial Technology',
        headquarters: 'New York, NY',
        verificationStatus: 'VERIFIED',
        adminUid: 'demo_hr_2',
        verificationDocSummary: 'NY Business Registry & Authorized Signatory Attestation verified.',
        isDemo: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'org_helios_robotics',
        name: 'Helios Robotics Corp',
        domain: 'heliosrobotics.demo',
        registrationNumber: 'US-TX-9021147',
        industry: 'Autonomous Robotics',
        headquarters: 'Austin, TX',
        verificationStatus: 'PENDING',
        adminUid: 'demo_admin_1',
        verificationDocSummary: 'Submitted corporate charter; awaiting domain ownership review.',
        isDemo: true,
        createdAt: now,
        updatedAt: now,
      },
    ];

    const organizationMembers: OrganizationMember[] = [
      {
        id: 'org_acme_cloud_demo_company_admin_1',
        organizationId: 'org_acme_cloud',
        userUid: 'demo_company_admin_1',
        userName: 'David Park',
        userEmail: 'david.park@acmecloud.demo',
        memberRole: 'COMPANY_ADMIN',
        canVerifyOffers: true,
        canIssueOffers: true,
        status: 'ACTIVE',
        isDemo: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'org_acme_cloud_demo_hr_1',
        organizationId: 'org_acme_cloud',
        userUid: 'demo_hr_1',
        userName: 'Elena Rostova',
        userEmail: 'elena.rostova@acmecloud.demo',
        memberRole: 'HR',
        canVerifyOffers: true,
        canIssueOffers: true,
        status: 'ACTIVE',
        isDemo: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'org_vertex_fintech_demo_hr_2',
        organizationId: 'org_vertex_fintech',
        userUid: 'demo_hr_2',
        userName: 'Marcus Vance',
        userEmail: 'marcus.vance@vertexfintech.demo',
        memberRole: 'HR',
        canVerifyOffers: true,
        canIssueOffers: true,
        status: 'ACTIVE',
        isDemo: true,
        createdAt: now,
        updatedAt: now,
      },
    ];

    const offers: Offer[] = [
      {
        id: 'offer_demo_1',
        internalOfferId: 'OT-2026-ACME9041',
        externalOfferCode: 'OFR-2026-ACME-9041',
        candidateUid: 'demo_candidate_1',
        candidateName: 'Maya Lin',
        organizationId: 'org_acme_cloud',
        companyName: 'Acme Cloud Systems',
        jobTitle: 'Senior Backend Engineer',
        jobLocation: 'San Francisco, CA',
        experienceLevel: 'SENIOR',
        annualCtc: 185000,
        fixedCompensation: 155000,
        variableCompensation: 30000,
        currency: 'USD',
        compensationDiscrepancyWarning: false,
        joiningDate: '2027-01-12',
        expiryDate: '2026-12-20',
        offerStatus: 'ACCEPTED',
        verificationStatus: 'VERIFIED',
        documentId: 'doc_demo_1',
        documentSha256: pdf1Sha,
        duplicateFlag: false,
        similarityFlag: false,
        issuedByHrUid: 'demo_hr_1',
        isDemo: true,
        createdAt: '2026-11-21T09:00:00.000Z',
        updatedAt: '2026-11-21T14:30:00.000Z',
      },
      {
        id: 'offer_demo_2',
        internalOfferId: 'OT-2026-VRTX4418',
        externalOfferCode: 'OFR-2026-VRTX-4418',
        candidateUid: 'demo_candidate_1',
        candidateName: 'Maya Lin',
        organizationId: 'org_vertex_fintech',
        companyName: 'Vertex FinTech Labs',
        jobTitle: 'Staff Platform Engineer',
        jobLocation: 'New York, NY',
        experienceLevel: 'LEAD',
        annualCtc: 210000,
        fixedCompensation: 175000,
        variableCompensation: 35000,
        currency: 'USD',
        compensationDiscrepancyWarning: false,
        joiningDate: '2027-01-25',
        expiryDate: '2026-12-30',
        offerStatus: 'OFFERED',
        verificationStatus: 'PENDING',
        documentId: 'doc_demo_2',
        documentSha256: pdf2Sha,
        duplicateFlag: false,
        similarityFlag: false,
        issuedByHrUid: 'demo_hr_2',
        isDemo: true,
        createdAt: '2026-11-24T11:15:00.000Z',
        updatedAt: '2026-11-24T11:15:00.000Z',
      },
      {
        id: 'offer_demo_3',
        internalOfferId: 'OT-2026-HELI1102',
        externalOfferCode: 'OFR-2026-HELI-1102',
        candidateUid: 'demo_candidate_1',
        candidateName: 'Maya Lin',
        organizationId: 'org_helios_robotics',
        companyName: 'Helios Robotics Corp',
        jobTitle: 'Distributed Systems Engineer',
        jobLocation: 'Austin, TX',
        experienceLevel: 'MID',
        annualCtc: 168000,
        fixedCompensation: 148000,
        variableCompensation: 20000,
        currency: 'USD',
        compensationDiscrepancyWarning: false,
        joiningDate: '2027-02-02',
        expiryDate: '2026-12-22',
        offerStatus: 'OFFERED',
        verificationStatus: 'UNDER_REVIEW',
        documentId: 'doc_demo_3',
        documentSha256: pdf3Sha,
        duplicateFlag: false,
        similarityFlag: false,
        isDemo: true,
        createdAt: '2026-11-25T16:00:00.000Z',
        updatedAt: '2026-11-25T17:10:00.000Z',
      },
    ];

    const offerDocuments: OfferDocument[] = [
      {
        id: 'doc_demo_1',
        offerId: 'offer_demo_1',
        ownerUid: 'demo_candidate_1',
        originalFileName: 'Acme_Cloud_Offer_Maya_Lin.pdf',
        mimeType: 'application/pdf',
        sizeBytes: pdf1.length,
        sha256: pdf1Sha,
        storageKey: pdf1Key,
        normalizedText: normalizeDocumentText(
          'Acme Cloud Systems Inc official employment offer OFR-2026-ACME-9041 Maya Lin Senior Backend Engineer 185000',
        ),
        extractedSummary: 'Acme Cloud Systems Inc. offer OFR-2026-ACME-9041 for Senior Backend Engineer.',
        isDemo: true,
        createdAt: '2026-11-21T09:00:00.000Z',
      },
      {
        id: 'doc_demo_2',
        offerId: 'offer_demo_2',
        ownerUid: 'demo_candidate_1',
        originalFileName: 'Vertex_FinTech_Offer_Maya_Lin.pdf',
        mimeType: 'application/pdf',
        sizeBytes: pdf2.length,
        sha256: pdf2Sha,
        storageKey: pdf2Key,
        normalizedText: normalizeDocumentText(
          'Vertex FinTech Labs offer of employment OFR-2026-VRTX-4418 Maya Lin Staff Platform Engineer 210000',
        ),
        extractedSummary: 'Vertex FinTech Labs offer OFR-2026-VRTX-4418 for Staff Platform Engineer.',
        isDemo: true,
        createdAt: '2026-11-24T11:15:00.000Z',
      },
      {
        id: 'doc_demo_3',
        offerId: 'offer_demo_3',
        ownerUid: 'demo_candidate_1',
        originalFileName: 'Helios_Robotics_Offer_Maya_Lin.pdf',
        mimeType: 'application/pdf',
        sizeBytes: pdf3.length,
        sha256: pdf3Sha,
        storageKey: pdf3Key,
        normalizedText: normalizeDocumentText(
          'Helios Robotics Corp conditional offer OFR-2026-HELI-1102 Maya Lin Distributed Systems Engineer 168000',
        ),
        extractedSummary: 'Helios Robotics Corp offer OFR-2026-HELI-1102 for Distributed Systems Engineer.',
        isDemo: true,
        createdAt: '2026-11-25T16:00:00.000Z',
      },
    ];

    const verificationRequests: VerificationRequest[] = [
      {
        id: 'vreq_demo_1',
        offerId: 'offer_demo_1',
        candidateUid: 'demo_candidate_1',
        organizationId: 'org_acme_cloud',
        status: 'VERIFIED',
        stage: 'FINAL_DECISION',
        isDemo: true,
        createdAt: '2026-11-21T09:00:00.000Z',
        updatedAt: '2026-11-21T14:30:00.000Z',
      },
      {
        id: 'vreq_demo_2',
        offerId: 'offer_demo_2',
        candidateUid: 'demo_candidate_1',
        organizationId: 'org_vertex_fintech',
        status: 'PENDING',
        stage: 'COMPANY_MATCH',
        isDemo: true,
        createdAt: '2026-11-24T11:15:00.000Z',
        updatedAt: '2026-11-24T11:15:00.000Z',
      },
      {
        id: 'vreq_demo_3',
        offerId: 'offer_demo_3',
        candidateUid: 'demo_candidate_1',
        organizationId: 'org_helios_robotics',
        status: 'UNDER_REVIEW',
        stage: 'COMPANY_MATCH',
        isDemo: true,
        createdAt: '2026-11-25T16:00:00.000Z',
        updatedAt: '2026-11-25T17:10:00.000Z',
      },
    ];

    const verificationEvents: VerificationEvent[] = [
      {
        id: 'vevt_demo_1',
        offerId: 'offer_demo_1',
        reviewerUid: 'demo_hr_1',
        reviewerName: 'Elena Rostova',
        previousStatus: 'PENDING',
        newStatus: 'VERIFIED',
        reason: 'Offer ID OFR-2026-ACME-9041 and compensation breakdown confirmed against official HR ledger.',
        isDemo: true,
        createdAt: '2026-11-21T14:30:00.000Z',
      },
    ];

    const consentRequests: ConsentRequest[] = [
      {
        id: 'consent_demo_1',
        offerId: 'offer_demo_1',
        candidateUid: 'demo_candidate_1',
        candidateName: 'Maya Lin',
        requestingHrUid: 'demo_hr_2',
        requestingHrName: 'Marcus Vance',
        organizationId: 'org_vertex_fintech',
        organizationName: 'Vertex FinTech Labs',
        requestedFields: 'Verified Annual CTC, Fixed Compensation, Variable Compensation',
        status: 'PENDING',
        createdAt: '2026-11-26T08:30:00.000Z',
        expiresAt: futureExpiry,
        isDemo: true,
      },
    ];

    const fraudReports: FraudReport[] = [
      {
        id: 'fraud_demo_1',
        category: 'IMPERSONATED_COMPANY',
        relatedOfferId: 'offer_demo_3',
        description:
          'Third-party recruiter sent an unverified PDF referencing Helios Robotics Corp with mismatched signatory domain.',
        supportingEvidence: 'Email header DKIM mismatch reported by candidate.',
        reporterUid: 'demo_candidate_1',
        reporterName: 'Maya Lin',
        status: 'UNDER_INVESTIGATION',
        isDemo: true,
        createdAt: '2026-11-26T12:00:00.000Z',
        updatedAt: '2026-11-26T13:15:00.000Z',
      },
    ];

    const investigations: Investigation[] = [
      {
        id: 'inv_demo_1',
        fraudReportId: 'fraud_demo_1',
        assignedAdminUid: 'demo_admin_1',
        status: 'UNDER_INVESTIGATION',
        findings: 'Awaiting corporate signatory attestation from Helios Robotics Corp HR leadership.',
        isDemo: true,
        createdAt: '2026-11-26T13:15:00.000Z',
        updatedAt: '2026-11-26T13:15:00.000Z',
      },
    ];

    const evidenceRecords: EvidenceRecord[] = [
      {
        id: 'ev_demo_1',
        investigationId: 'inv_demo_1',
        submittedByUid: 'demo_admin_1',
        evidenceType: 'DOMAIN_SPF_DKIM_LOG',
        summary: 'Verified sender domain helios-recruit-portal.example failed SPF/DKIM against heliosrobotics.demo.',
        verifiedByAdmin: true,
        isDemo: true,
        createdAt: '2026-11-26T13:30:00.000Z',
      },
    ];

    const blacklistRecords: BlacklistRecord[] = [
      {
        id: 'bl_demo_1',
        entityType: 'HR',
        targetEntityId: 'ext_recruiter_spoof_09',
        targetLabel: 'Unverified External Recruiter (spoofed helios-recruit-portal)',
        investigationId: 'inv_demo_1',
        evidenceRecordId: 'ev_demo_1',
        reviewerUid: 'demo_admin_1',
        reason: 'Confirmed domain impersonation in offer correspondence supported by verified SPF/DKIM forensic log.',
        status: 'CONFIRMED',
        isDemo: true,
        createdAt: '2026-11-27T09:00:00.000Z',
        updatedAt: '2026-11-27T09:00:00.000Z',
      },
    ];

    const appeals: Appeal[] = [
      {
        id: 'appeal_demo_1',
        targetRecordId: 'bl_demo_1',
        targetType: 'BLACKLIST',
        appellantUid: 'demo_hr_2',
        statement: 'Requesting secondary domain verification audit for legacy agency relay.',
        status: 'UNDER_REVIEW',
        isDemo: true,
        createdAt: '2026-11-27T15:00:00.000Z',
        updatedAt: '2026-11-27T15:30:00.000Z',
      },
    ];

    const notifications: NotificationItem[] = [
      {
        id: 'notif_demo_1',
        recipientUid: 'demo_candidate_1',
        title: 'Offer Verified by Acme Cloud Systems',
        message: 'Your offer OT-2026-ACME9041 has been verified by Elena Rostova.',
        read: false,
        isDemo: true,
        createdAt: '2026-11-21T14:30:00.000Z',
      },
      {
        id: 'notif_demo_2',
        recipientUid: 'demo_candidate_1',
        title: 'Compensation Access Request Received',
        message: 'Marcus Vance (Vertex FinTech Labs) requested time-limited access to your verified compensation.',
        read: false,
        isDemo: true,
        createdAt: '2026-11-26T08:30:00.000Z',
      },
    ];

    const auditLogs: AuditLog[] = [
      {
        id: 'audit_demo_1',
        actorUid: 'demo_candidate_1',
        actorRole: 'CANDIDATE',
        action: 'OFFER_UPLOADED',
        targetEntity: 'offer:offer_demo_1',
        correlationId: 'cor_demo_1001',
        metadataSummary: `SHA-256 ${pdf1Sha.slice(0, 16)}... stored in private vault`,
        isDemo: true,
        createdAt: '2026-11-21T09:00:00.000Z',
      },
      {
        id: 'audit_demo_2',
        actorUid: 'demo_hr_1',
        actorRole: 'HR',
        action: 'OFFER_VERIFICATION_DECISION',
        targetEntity: 'offer:offer_demo_1',
        correlationId: 'cor_demo_1002',
        metadataSummary: 'Transitioned PENDING -> VERIFIED',
        isDemo: true,
        createdAt: '2026-11-21T14:30:00.000Z',
      },
      {
        id: 'audit_demo_3',
        actorUid: 'demo_hr_2',
        actorRole: 'HR',
        action: 'COMPENSATION_ACCESS_REQUESTED',
        targetEntity: 'consent:consent_demo_1',
        correlationId: 'cor_demo_1003',
        metadataSummary: 'Requested compensation details for offer_demo_1',
        isDemo: true,
        createdAt: '2026-11-26T08:30:00.000Z',
      },
      {
        id: 'audit_demo_4',
        actorUid: 'demo_admin_1',
        actorRole: 'PLATFORM_ADMIN',
        action: 'BLACKLIST_DECISION_RECORDED',
        targetEntity: 'blacklist:bl_demo_1',
        correlationId: 'cor_demo_1004',
        metadataSummary: 'Confirmed with verified evidence ev_demo_1',
        isDemo: true,
        createdAt: '2026-11-27T09:00:00.000Z',
      },
    ];

    return {
      users,
      organizations,
      organizationMembers,
      offers,
      offerDocuments,
      verificationRequests,
      verificationEvents,
      consentRequests,
      fraudReports,
      investigations,
      evidenceRecords,
      blacklistRecords,
      appeals,
      notifications,
      auditLogs,
    };
  }
}
