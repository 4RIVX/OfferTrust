import type {
  Investigation,
  Offer,
  Organization,
  VerificationEvent,
  VerificationRequest,
} from '../../../src/shared/types.ts';
import type { FirestoreRepositoryContext } from './context.ts';

async function countQuery(query: FirebaseFirestore.Query): Promise<number> {
  const result = await query.count().get();
  return result.data().count;
}

async function countWithoutDemo(query: FirebaseFirestore.Query): Promise<number> {
  const [total, demo] = await Promise.all([
    countQuery(query),
    countQuery(query.where('isDemo', '==', true)),
  ]);
  return total - demo;
}

export async function getAnalyticsInputs(context: FirestoreRepositoryContext): Promise<{
  organizations: Organization[];
  offers: Offer[];
  investigations: Investigation[];
  verificationRequests: VerificationRequest[];
  verificationEvents: VerificationEvent[];
}> {
  try {
    const [orgSnap, offerSnap, invSnap, vReqSnap, vEvtSnap] = await Promise.all([
      context.col('organizations').select('verificationStatus', 'isDemo').get(),
      context
        .col('offers')
        .select(
          'id',
          'verificationStatus',
          'duplicateFlag',
          'similarityFlag',
          'createdAt',
          'updatedAt',
          'isDemo',
        )
        .get(),
      context.col('investigations').select('status', 'isDemo').get(),
      context
        .col('verificationRequests')
        .select('offerId', 'createdAt', 'updatedAt', 'isDemo')
        .get(),
      context.col('verificationEvents').select('offerId', 'newStatus', 'createdAt', 'isDemo').get(),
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
    const [
      totalUsers,
      totalOrganizations,
      verifiedOrganizations,
      totalOffers,
      totalReports,
      resolvedReports,
      activeBlacklistRecords,
      pendingAppeals,
    ] = await Promise.all([
      countWithoutDemo(context.col('users')),
      countWithoutDemo(context.col('organizations')),
      countWithoutDemo(context.col('organizations').where('verificationStatus', '==', 'VERIFIED')),
      countWithoutDemo(context.col('offers')),
      countWithoutDemo(context.col('fraudReports')),
      countWithoutDemo(context.col('fraudReports').where('status', '==', 'RESOLVED')),
      countWithoutDemo(context.col('blacklistRecords').where('status', '==', 'CONFIRMED')),
      countWithoutDemo(context.col('appeals').where('status', 'in', ['SUBMITTED', 'UNDER_REVIEW'])),
    ]);

    return {
      totalUsers,
      pendingOrgVerifications: totalOrganizations - verifiedOrganizations,
      totalOffers,
      openFraudReports: totalReports - resolvedReports,
      activeBlacklistRecords,
      pendingAppeals,
    };
  } catch (err) {
    context.mapFirestoreError(err, 'getAdminOverviewStats');
  }
}
