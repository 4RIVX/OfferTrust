import type {
  Appeal,
  BlacklistRecord,
  FraudReport,
  Investigation,
  Offer,
  Organization,
  VerificationEvent,
  VerificationRequest,
} from '../../../src/shared/types.ts';
import type { FirestoreRepositoryContext } from './context.ts';

export async function getAnalyticsInputs(context: FirestoreRepositoryContext): Promise<{
  organizations: Organization[];
  offers: Offer[];
  investigations: Investigation[];
  verificationRequests: VerificationRequest[];
  verificationEvents: VerificationEvent[];
}> {
  try {
    const [orgSnap, offerSnap, invSnap, vReqSnap, vEvtSnap] = await Promise.all([
      context.col('organizations').get(),
      context.col('offers').get(),
      context.col('investigations').get(),
      context.col('verificationRequests').get(),
      context.col('verificationEvents').get(),
    ]);
    return {
      organizations: orgSnap.docs
        .map((d) => d.data() as Organization)
        .filter((x) => !context.isDemoMarked(x))
        .map(context.isProductionRecord),
      offers: offerSnap.docs
        .map((d) => d.data() as Offer)
        .filter((x) => !context.isDemoMarked(x))
        .map(context.isProductionRecord),
      investigations: invSnap.docs
        .map((d) => d.data() as Investigation)
        .filter((x) => !context.isDemoMarked(x))
        .map(context.isProductionRecord),
      verificationRequests: vReqSnap.docs
        .map((d) => d.data() as VerificationRequest)
        .filter((x) => !context.isDemoMarked(x))
        .map(context.isProductionRecord),
      verificationEvents: vEvtSnap.docs
        .map((d) => d.data() as VerificationEvent)
        .filter((x) => !context.isDemoMarked(x))
        .map(context.isProductionRecord),
    };
  } catch (err) {
    context.mapFirestoreError(err, 'getAnalyticsInputs');
  }
}

export async function getAdminOverviewStats(context: FirestoreRepositoryContext): Promise<{
  totalUsers: number;
  pendingOrgVerifications: number;
  totalOffers: number;
  openFraudReports: number;
  activeBlacklistRecords: number;
  pendingAppeals: number;
}> {
  try {
    const [userSnap, orgSnap, offerSnap, repSnap, blSnap, appSnap] = await Promise.all([
      context.col('users').get(),
      context.col('organizations').get(),
      context.col('offers').get(),
      context.col('fraudReports').get(),
      context.col('blacklistRecords').get(),
      context.col('appeals').get(),
    ]);

    const users = userSnap.docs.filter((d) => !context.isDemoMarked(d.data()));
    const orgs = orgSnap.docs
      .map((d) => d.data() as Organization)
      .filter((x) => !context.isDemoMarked(x));
    const offers = offerSnap.docs.filter((d) => !context.isDemoMarked(d.data()));
    const reports = repSnap.docs
      .map((d) => d.data() as FraudReport)
      .filter((x) => !context.isDemoMarked(x));
    const blacklist = blSnap.docs
      .map((d) => d.data() as BlacklistRecord)
      .filter((x) => !context.isDemoMarked(x));
    const appeals = appSnap.docs
      .map((d) => d.data() as Appeal)
      .filter((x) => !context.isDemoMarked(x));

    return {
      totalUsers: users.length,
      pendingOrgVerifications: orgs.filter((o) => o.verificationStatus !== 'VERIFIED').length,
      totalOffers: offers.length,
      openFraudReports: reports.filter((r) => r.status !== 'RESOLVED').length,
      activeBlacklistRecords: blacklist.filter((b) => b.status === 'CONFIRMED').length,
      pendingAppeals: appeals.filter((a) => a.status === 'SUBMITTED' || a.status === 'UNDER_REVIEW')
        .length,
    };
  } catch (err) {
    context.mapFirestoreError(err, 'getAdminOverviewStats');
  }
}
