import type {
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
