import type { Request } from 'express';
import type {
  AuditLog,
  Organization,
  OrganizationMember,
  UserProfile,
  UserRole,
} from '../../src/shared/types.ts';
import { RepositoryHttpError, type OfferTrustRepository } from '../repositories/types.ts';

type AnalyticsInputs = Awaited<ReturnType<OfferTrustRepository['getAnalyticsInputs']>>;

export interface RouteHelperDependencies {
  productionRepo: OfferTrustRepository;
  demoRepo: OfferTrustRepository | null;
  generateCorrelationId: () => string;
  generateSafeId: (prefix: string) => string;
  sanitizeText: (value: string) => string;
}

export function createRouteHelpers({
  productionRepo,
  demoRepo,
  generateCorrelationId,
  generateSafeId,
  sanitizeText,
}: RouteHelperDependencies) {
  const analyticsCache = new WeakMap<
    OfferTrustRepository,
    { expiresAt: number; value: Promise<AnalyticsInputs> }
  >();

  function repoFor(ctx?: { isDemo: boolean }): OfferTrustRepository {
    if (ctx?.isDemo) {
      if (!demoRepo) {
        throw new RepositoryHttpError(
          403,
          'DEMO_MODE_DISABLED',
          'Demo sandbox mode is disabled in this environment.',
        );
      }
      return demoRepo;
    }
    return productionRepo;
  }

  function parsePagination(query: Request['query'], defaultLimit: number, maximumLimit: number) {
    const rawPage = Number(query.page);
    const rawLimit = Number(query.limit);
    const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
    const limit =
      Number.isFinite(rawLimit) && rawLimit >= 1
        ? Math.min(maximumLimit, Math.floor(rawLimit))
        : defaultLimit;
    return { page, limit, offset: (page - 1) * limit };
  }

  async function getCachedAnalyticsInputs(repo: OfferTrustRepository): Promise<AnalyticsInputs> {
    const cached = analyticsCache.get(repo);
    if (cached && cached.expiresAt > Date.now()) return cached.value;

    const value = repo.getAnalyticsInputs();
    analyticsCache.set(repo, { expiresAt: Date.now() + 60_000, value });
    try {
      return await value;
    } catch (error) {
      analyticsCache.delete(repo);
      throw error;
    }
  }

  function buildAudit(params: {
    actorUid: string;
    actorRole: UserRole;
    action: string;
    targetEntity: string;
    metadataSummary?: string;
    isDemo: boolean;
  }): AuditLog {
    return {
      id: generateSafeId('audit'),
      actorUid: params.actorUid,
      actorRole: params.actorRole,
      action: params.action,
      targetEntity: params.targetEntity,
      correlationId: generateCorrelationId(),
      metadataSummary: params.metadataSummary
        ? sanitizeText(params.metadataSummary).slice(0, 480)
        : undefined,
      isDemo: params.isDemo,
      createdAt: new Date().toISOString(),
    };
  }

  async function isVerifiedActiveOrgMember(
    repo: OfferTrustRepository,
    profile: UserProfile,
  ): Promise<{ verified: boolean; member: OrganizationMember | null; org: Organization | null }> {
    if (profile.onboardingState !== 'VERIFIED' || !profile.organizationId) {
      return { verified: false, member: null, org: null };
    }
    const [org, member] = await Promise.all([
      repo.getOrganizationById(profile.organizationId),
      repo.getOrgMember(profile.organizationId, profile.uid),
    ]);
    if (!org || org.verificationStatus !== 'VERIFIED' || !member || member.status !== 'ACTIVE') {
      return { verified: false, member, org };
    }
    return { verified: true, member, org };
  }

  return {
    repoFor,
    parsePagination,
    getCachedAnalyticsInputs,
    buildAudit,
    isVerifiedActiveOrgMember,
  };
}
