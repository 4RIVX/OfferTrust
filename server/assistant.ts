import { isConsentActive } from '../src/shared/domain.ts';
import type { ConsentRequest, EvidenceRecord, Offer, UserProfile } from '../src/shared/types.ts';
import { computeAnalyticsOverview } from './analytics.ts';

type AnalyticsInputs = Parameters<typeof computeAnalyticsOverview>[0];

export interface GuidanceItem {
  title: string;
  detail: string;
  priority: 'high' | 'medium' | 'info';
  actionLabel?: string;
  actionTo?: string;
}

export interface AssistantGuidanceData {
  offers?: Offer[];
  consents?: ConsentRequest[];
  organizationMembership?: { verified: boolean; organizationName?: string };
  analyticsInputs?: AnalyticsInputs;
  adminStats?: {
    openFraudReports: number;
    pendingOrgVerifications: number;
    pendingAppeals: number;
  };
  evidenceRecords?: EvidenceRecord[];
}

export function buildGuidance(
  profile: UserProfile,
  data: AssistantGuidanceData,
  now: number,
): { summary: string; items: GuidanceItem[] } {
  const items: GuidanceItem[] = [];
  let summary = '';
  const stalePendingBefore = now - 7 * 24 * 60 * 60 * 1000;
  const expiringSoonAt = now + 48 * 60 * 60 * 1000;
  const nowIso = new Date(now).toISOString();

  if (profile.role === 'CANDIDATE') {
    const offers = data.offers ?? [];
    const consents = data.consents ?? [];
    const pendingOffers = offers.filter(
      (offer) =>
        offer.verificationStatus === 'PENDING' || offer.verificationStatus === 'UNDER_REVIEW',
    );
    const verifiedOffers = offers.filter((offer) => offer.verificationStatus === 'VERIFIED');
    const flaggedDuplicates = offers.filter((offer) => offer.duplicateFlag);
    const pendingConsents = consents.filter((consent) => consent.status === 'PENDING');
    const stalePendingOffers = pendingOffers.filter(
      (offer) => Date.parse(offer.createdAt) < stalePendingBefore,
    );
    const expiringConsents = consents.filter(
      (consent) =>
        isConsentActive(consent, nowIso) && Date.parse(consent.expiresAt) <= expiringSoonAt,
    );

    summary = `You have ${offers.length} offer(s): ${verifiedOffers.length} verified, ${pendingOffers.length} awaiting verification, and ${pendingConsents.length} pending compensation consent request(s).`;

    if (offers.length === 0) {
      items.push({
        title: 'Upload your first offer letter',
        detail:
          'Submit a PDF offer letter to generate a SHA-256 fingerprint, run duplicate checks, and start 5-stage verification.',
        priority: 'high',
        actionLabel: 'Upload Offer',
        actionTo: '/offers/upload',
      });
    }
    if (pendingConsents.length > 0) {
      items.push({
        title: `${pendingConsents.length} compensation access request(s) pending`,
        detail:
          'External HR teams cannot view your compensation until you explicitly approve time-limited consent. You can revoke access at any time.',
        priority: 'high',
        actionLabel: 'Review Consent',
        actionTo: '/consent',
      });
    }
    if (flaggedDuplicates.length > 0) {
      items.push({
        title: 'Duplicate document fingerprint detected',
        detail: `${flaggedDuplicates.length} offer(s) matched an existing SHA-256 hash. Ensure you have not submitted the same letter twice.`,
        priority: 'medium',
        actionLabel: 'View Offers',
        actionTo: '/dashboard/candidate',
      });
    }
    if (pendingOffers.length > 0) {
      items.push({
        title: 'Verification in progress',
        detail: `${pendingOffers.length} offer(s) are awaiting issuing-company HR verification. You can track lifecycle status separately.`,
        priority: 'info',
        actionLabel: 'Track Progress',
        actionTo: '/dashboard/candidate',
      });
    }
    if (stalePendingOffers.length > 0) {
      items.push({
        title: `${stalePendingOffers.length} offer(s) awaiting verification for over 7 days`,
        detail: 'These pending offers may need follow-up with the issuing organization.',
        priority: 'high',
        actionLabel: 'Review Offers',
        actionTo: '/dashboard/candidate',
      });
    }
    if (expiringConsents.length > 0) {
      items.push({
        title: `${expiringConsents.length} compensation consent(s) expiring soon`,
        detail: 'Review active compensation access grants that expire within the next 48 hours.',
        priority: 'medium',
        actionLabel: 'Manage Consent',
        actionTo: '/consent',
      });
    }
  } else if (profile.role === 'HR') {
    const consents = data.consents ?? [];
    const membership = data.organizationMembership;
    const membershipVerified = membership?.verified ?? false;
    const activeConsents = consents.filter((consent) => isConsentActive(consent, nowIso));
    const pendingConsents = consents.filter((consent) => consent.status === 'PENDING');
    const orgOffers = membershipVerified ? (data.offers ?? []) : [];
    const awaitingVerification = orgOffers.filter(
      (offer) =>
        offer.verificationStatus === 'PENDING' || offer.verificationStatus === 'UNDER_REVIEW',
    );
    const stalePendingOffers = awaitingVerification.filter(
      (offer) => Date.parse(offer.createdAt) < stalePendingBefore,
    );
    const expiringConsents = activeConsents.filter(
      (consent) => Date.parse(consent.expiresAt) <= expiringSoonAt,
    );

    if (!membershipVerified) {
      summary =
        'Your organization membership is pending verification. Cross-company compensation and official issuance are restricted until verified.';
      items.push({
        title: 'Organization verification required',
        detail:
          'Ask your Company Admin or Platform Admin to verify your organization and activate your HR permissions.',
        priority: 'high',
        actionLabel: 'HR Workspace',
        actionTo: '/dashboard/hr',
      });
    } else {
      summary = `Verified HR for ${membership?.organizationName || 'your organization'}: ${awaitingVerification.length} org offer(s) awaiting verification, ${activeConsents.length} active candidate consent(s).`;
      if (awaitingVerification.length > 0) {
        items.push({
          title: `${awaitingVerification.length} organization offer(s) awaiting review`,
          detail:
            'Verify or reject offers issued under your organization after checking candidate details and SHA-256 document integrity.',
          priority: 'high',
          actionLabel: 'Review Offers',
          actionTo: '/dashboard/hr',
        });
      }
      items.push({
        title: 'Consent-gated compensation policy',
        detail: `You have ${activeConsents.length} active and ${pendingConsents.length} pending consent request(s). Cross-company compensation remains redacted without active candidate approval.`,
        priority: 'info',
        actionLabel: 'Manage Consent',
        actionTo: '/consent',
      });
      if (stalePendingOffers.length > 0) {
        items.push({
          title: `${stalePendingOffers.length} offer(s) awaiting review for over 7 days`,
          detail: 'Prioritize older pending verification work to prevent avoidable delays.',
          priority: 'high',
          actionLabel: 'Review Offers',
          actionTo: '/dashboard/hr',
        });
      }
      if (expiringConsents.length > 0) {
        items.push({
          title: `${expiringConsents.length} consent(s) expiring soon`,
          detail:
            'Compensation access ends automatically when these candidate-approved grants expire.',
          priority: 'medium',
          actionLabel: 'Manage Consent',
          actionTo: '/consent',
        });
      }
    }
  } else if (profile.role === 'COMPANY_ADMIN') {
    const membership = data.organizationMembership;
    const membershipVerified = membership?.verified ?? false;
    const orgOffers = membershipVerified ? (data.offers ?? []) : [];
    const awaitingVerification = orgOffers.filter(
      (offer) =>
        offer.verificationStatus === 'PENDING' || offer.verificationStatus === 'UNDER_REVIEW',
    );

    if (!membershipVerified) {
      summary =
        'Your company verification is pending. Complete organization verification to authorize HR staff and verify offers.';
      items.push({
        title: 'Complete organization verification',
        detail: 'Submit your corporate domain and registration details for Platform Admin review.',
        priority: 'high',
        actionLabel: 'Org Verification',
        actionTo: '/organization/verification',
      });
    } else {
      summary = `${membership?.organizationName || 'Organization'} is verified: ${orgOffers.length} total offer(s), ${awaitingVerification.length} awaiting verification.`;
      if (awaitingVerification.length > 0) {
        items.push({
          title: `${awaitingVerification.length} offer(s) awaiting verification`,
          detail: 'Review pending candidate-submitted offers claiming your organization.',
          priority: 'high',
          actionLabel: 'Company Workspace',
          actionTo: '/dashboard/company',
        });
      }
      items.push({
        title: 'Manage authorized HR staff',
        detail:
          'Audit active HR permissions (canVerifyOffers / canIssueOffers) in your organization workspace.',
        priority: 'info',
        actionLabel: 'Manage Team',
        actionTo: '/dashboard/company',
      });
    }
  } else if (profile.role === 'PLACEMENT_COORDINATOR') {
    const overview = computeAnalyticsOverview(
      data.analyticsInputs ?? {
        organizations: [],
        offers: [],
        investigations: [],
        verificationRequests: [],
        verificationEvents: [],
      },
    );
    summary = `Cohort overview: ${overview.totalVerifiedOffers} verified of ${overview.totalSubmittedOffers} submitted offers across ${overview.verifiedCompanies} verified companies.`;
    items.push({
      title: 'Privacy-preserving cohort analytics',
      detail:
        'Individual candidate identities and small cohorts (n < 3) are automatically suppressed to protect compensation privacy.',
      priority: 'info',
      actionLabel: 'View Analytics',
      actionTo: '/analytics',
    });
    if (overview.pendingVerification > 0) {
      items.push({
        title: `${overview.pendingVerification} offer(s) pending verification`,
        detail: 'Monitor overall verification turnaround times on your Placement Overview.',
        priority: 'medium',
        actionLabel: 'Placement Overview',
        actionTo: '/dashboard/coordinator',
      });
    }
  } else if (profile.role === 'PLATFORM_ADMIN') {
    const stats = data.adminStats ?? {
      openFraudReports: 0,
      pendingOrgVerifications: 0,
      pendingAppeals: 0,
    };
    const unverifiedEvidence = (data.evidenceRecords ?? []).filter(
      (evidence) => !evidence.verifiedByAdmin,
    );
    summary = `Governance queue: ${stats.openFraudReports} open fraud report(s), ${unverifiedEvidence.length} unverified evidence item(s), ${stats.pendingOrgVerifications} pending org(s), ${stats.pendingAppeals} pending appeal(s).`;

    if (unverifiedEvidence.length > 0) {
      items.push({
        title: `${unverifiedEvidence.length} evidence item(s) require independent verification`,
        detail:
          'Blacklist decisions require independently verified evidence with a SHA-256 attachment or forensic log. Self-verification is blocked.',
        priority: 'high',
        actionLabel: 'Investigations',
        actionTo: '/investigations',
      });
    }
    if (stats.pendingOrgVerifications > 0) {
      items.push({
        title: `${stats.pendingOrgVerifications} organization(s) awaiting verification`,
        detail:
          'Verify corporate domain and registration details before granting HR issuance privileges.',
        priority: 'high',
        actionLabel: 'Verify Orgs',
        actionTo: '/organization/verification',
      });
    }
    if (stats.pendingAppeals > 0) {
      items.push({
        title: `${stats.pendingAppeals} appeal(s) awaiting adjudication`,
        detail: 'Review appellant statements and supporting evidence before upholding or denying.',
        priority: 'medium',
        actionLabel: 'Review Appeals',
        actionTo: '/appeals',
      });
    }
  }

  const priorityRank = { high: 0, medium: 1, info: 2 };
  items.sort((a, b) => priorityRank[a.priority] - priorityRank[b.priority]);

  return { summary, items };
}
