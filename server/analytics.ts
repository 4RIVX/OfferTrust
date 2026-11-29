import type {
  AnalyticsOverview,
  CompanyCompensationAggregate,
  CompensationAnalytics,
  CurrencyDistributionAggregate,
  Investigation,
  Offer,
  Organization,
  RoleCompensationAggregate,
  VerificationEvent,
  VerificationRequest,
} from '../src/shared/types.ts';

export const PRIVACY_COHORT_THRESHOLD = 3;

export function computeAnalyticsOverview(input: {
  organizations: Organization[];
  offers: Offer[];
  investigations: Investigation[];
  verificationRequests: VerificationRequest[];
  verificationEvents: VerificationEvent[];
}): AnalyticsOverview {
  const { organizations, offers, investigations, verificationRequests, verificationEvents } = input;

  const reqByOfferId = new Map<string, VerificationRequest>();
  for (const vr of verificationRequests) {
    reqByOfferId.set(vr.offerId, vr);
  }

  const decidedEventByOfferId = new Map<string, VerificationEvent>();
  const sortedEvents = [...verificationEvents].sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt),
  );
  for (const evt of sortedEvents) {
    if (
      (evt.newStatus === 'VERIFIED' || evt.newStatus === 'REJECTED') &&
      !decidedEventByOfferId.has(evt.offerId)
    ) {
      decidedEventByOfferId.set(evt.offerId, evt);
    }
  }

  const durationsHours: number[] = [];
  for (const offer of offers) {
    if (offer.verificationStatus !== 'VERIFIED' && offer.verificationStatus !== 'REJECTED') {
      continue;
    }
    const vReq = reqByOfferId.get(offer.id);
    const evt = decidedEventByOfferId.get(offer.id);
    const startMs = Date.parse(vReq?.createdAt || offer.createdAt);
    const endMs = Date.parse(evt?.createdAt || vReq?.updatedAt || offer.updatedAt);
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
      durationsHours.push((endMs - startMs) / 3_600_000);
    }
  }

  const averageVerificationHours =
    durationsHours.length > 0
      ? Math.round(
          (durationsHours.reduce((sum, h) => sum + h, 0) / durationsHours.length) * 10,
        ) / 10
      : null;

  return {
    totalParticipatingCompanies: organizations.length,
    verifiedCompanies: organizations.filter((o) => o.verificationStatus === 'VERIFIED').length,
    totalSubmittedOffers: offers.length,
    totalVerifiedOffers: offers.filter((o) => o.verificationStatus === 'VERIFIED').length,
    pendingVerification: offers.filter(
      (o) => o.verificationStatus === 'PENDING' || o.verificationStatus === 'UNDER_REVIEW',
    ).length,
    rejectedOffers: offers.filter((o) => o.verificationStatus === 'REJECTED').length,
    duplicateDetections: offers.filter((o) => o.duplicateFlag || o.similarityFlag).length,
    activeInvestigations: investigations.filter((i) => i.status !== 'RESOLVED').length,
    averageVerificationHours,
    decidedOfferCount: durationsHours.length,
  };
}

function buildCurrencyBuckets(
  currency: string,
  list: Offer[],
): Array<{ label: string; count: number }> {
  if (currency === 'INR') {
    return [
      { label: 'INR < 1.5M', count: list.filter((o) => (o.annualCtc ?? 0) < 1_500_000).length },
      {
        label: 'INR 1.5M – 3.0M',
        count: list.filter(
          (o) => (o.annualCtc ?? 0) >= 1_500_000 && (o.annualCtc ?? 0) < 3_000_000,
        ).length,
      },
      {
        label: 'INR 3.0M – 5.0M',
        count: list.filter(
          (o) => (o.annualCtc ?? 0) >= 3_000_000 && (o.annualCtc ?? 0) < 5_000_000,
        ).length,
      },
      { label: 'INR 5.0M+', count: list.filter((o) => (o.annualCtc ?? 0) >= 5_000_000).length },
    ];
  }
  return [
    { label: `${currency} < 120k`, count: list.filter((o) => (o.annualCtc ?? 0) < 120_000).length },
    {
      label: `${currency} 120k – 180k`,
      count: list.filter((o) => (o.annualCtc ?? 0) >= 120_000 && (o.annualCtc ?? 0) < 180_000)
        .length,
    },
    {
      label: `${currency} 180k – 240k`,
      count: list.filter((o) => (o.annualCtc ?? 0) >= 180_000 && (o.annualCtc ?? 0) < 240_000)
        .length,
    },
    {
      label: `${currency} 240k+`,
      count: list.filter((o) => (o.annualCtc ?? 0) >= 240_000).length,
    },
  ];
}

export function computeCompensationAnalytics(
  allOffers: Offer[],
  filters?: {
    company?: string;
    role?: string;
    location?: string;
    experienceLevel?: string;
    currency?: string;
  },
): CompensationAnalytics {
  const companyFilter = (filters?.company || '').trim().toLowerCase();
  const roleFilter = (filters?.role || '').trim().toLowerCase();
  const locationFilter = (filters?.location || '').trim().toLowerCase();
  const levelFilter = (filters?.experienceLevel || '').trim();
  const currencyFilter = (filters?.currency || '').trim().toUpperCase();

  let offers = allOffers.filter((o) => typeof o.annualCtc === 'number' && o.annualCtc > 0);
  if (companyFilter) {
    offers = offers.filter((o) => o.companyName.toLowerCase().includes(companyFilter));
  }
  if (roleFilter) {
    offers = offers.filter((o) => o.jobTitle.toLowerCase().includes(roleFilter));
  }
  if (locationFilter) {
    offers = offers.filter((o) => o.jobLocation.toLowerCase().includes(locationFilter));
  }
  if (levelFilter) {
    offers = offers.filter((o) => o.experienceLevel === levelFilter);
  }
  if (currencyFilter) {
    offers = offers.filter((o) => (o.currency || 'USD').toUpperCase() === currencyFilter);
  }

  const roleMap = new Map<string, { roleTitle: string; currency: string; list: Offer[] }>();
  const companyMap = new Map<string, { companyName: string; currency: string; list: Offer[] }>();
  const currencyMap = new Map<string, Offer[]>();

  for (const o of offers) {
    const cur = (o.currency || 'USD').toUpperCase();
    const roleKey = `${o.jobTitle}::${cur}`;
    const existingRole = roleMap.get(roleKey);
    if (existingRole) {
      existingRole.list.push(o);
    } else {
      roleMap.set(roleKey, { roleTitle: o.jobTitle, currency: cur, list: [o] });
    }

    const compKey = `${o.companyName}::${cur}`;
    const existingComp = companyMap.get(compKey);
    if (existingComp) {
      existingComp.list.push(o);
    } else {
      companyMap.set(compKey, { companyName: o.companyName, currency: cur, list: [o] });
    }

    const curList = currencyMap.get(cur) ?? [];
    curList.push(o);
    currencyMap.set(cur, curList);
  }

  const byRole: RoleCompensationAggregate[] = Array.from(roleMap.values()).map(
    ({ roleTitle, currency, list }) => {
      if (list.length < PRIVACY_COHORT_THRESHOLD) {
        return {
          roleTitle,
          currency,
          offerCount: list.length,
          suppressed: true,
          averageCtc: null,
          medianCtc: null,
          averageFixed: null,
          averageVariable: null,
        };
      }
      const sortedCtc = list.map((x) => x.annualCtc ?? 0).sort((a, b) => a - b);
      const mid = Math.floor(sortedCtc.length / 2);
      const medianCtc =
        sortedCtc.length % 2 === 0
          ? Math.round((sortedCtc[mid - 1] + sortedCtc[mid]) / 2)
          : sortedCtc[mid];
      const averageCtc = Math.round(
        sortedCtc.reduce((s, v) => s + v, 0) / sortedCtc.length,
      );
      const averageFixed = Math.round(
        list.reduce((s, x) => s + (x.fixedCompensation ?? 0), 0) / list.length,
      );
      const averageVariable = Math.round(
        list.reduce((s, x) => s + (x.variableCompensation ?? 0), 0) / list.length,
      );
      return {
        roleTitle,
        currency,
        offerCount: list.length,
        suppressed: false,
        averageCtc,
        medianCtc,
        averageFixed,
        averageVariable,
      };
    },
  );

  const byCompany: CompanyCompensationAggregate[] = Array.from(companyMap.values()).map(
    ({ companyName, currency, list }) => {
      if (list.length < PRIVACY_COHORT_THRESHOLD) {
        return {
          companyName,
          currency,
          offerCount: list.length,
          suppressed: true,
          averageCtc: null,
        };
      }
      return {
        companyName,
        currency,
        offerCount: list.length,
        suppressed: false,
        averageCtc: Math.round(
          list.reduce((s, x) => s + (x.annualCtc ?? 0), 0) / list.length,
        ),
      };
    },
  );

  const byCurrency: CurrencyDistributionAggregate[] = Array.from(currencyMap.entries()).map(
    ([currency, list]) => {
      if (list.length < PRIVACY_COHORT_THRESHOLD) {
        return {
          currency,
          offerCount: list.length,
          suppressed: true,
          distributionBuckets: [],
          fixedVsVariableRatio: { fixedPercent: null, variablePercent: null },
        };
      }
      const totalFixed = list.reduce((s, x) => s + (x.fixedCompensation ?? 0), 0);
      const totalVar = list.reduce((s, x) => s + (x.variableCompensation ?? 0), 0);
      const sum = totalFixed + totalVar;
      return {
        currency,
        offerCount: list.length,
        suppressed: false,
        distributionBuckets: buildCurrencyBuckets(currency, list),
        fixedVsVariableRatio: {
          fixedPercent: sum > 0 ? Math.round((totalFixed / sum) * 100) : 0,
          variablePercent: sum > 0 ? Math.round((totalVar / sum) * 100) : 0,
        },
      };
    },
  );

  const primaryCurrency =
    byCurrency.find((c) => c.currency === 'USD' && !c.suppressed) ||
    byCurrency.find((c) => !c.suppressed) ||
    byCurrency[0];

  return {
    byRole,
    byCompany,
    byCurrency,
    distributionBuckets:
      primaryCurrency && !primaryCurrency.suppressed ? primaryCurrency.distributionBuckets : [],
    fixedVsVariableRatio:
      primaryCurrency && !primaryCurrency.suppressed
        ? primaryCurrency.fixedVsVariableRatio
        : { fixedPercent: null, variablePercent: null },
    privacyCohortThreshold: PRIVACY_COHORT_THRESHOLD,
  };
}
