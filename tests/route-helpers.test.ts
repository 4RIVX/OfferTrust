import type { Request } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { createRouteHelpers } from '../server/lib/routeHelpers.ts';
import { RepositoryHttpError, type OfferTrustRepository } from '../server/repositories/types.ts';

function makeHelpers(
  productionRepo: OfferTrustRepository = {} as OfferTrustRepository,
  demoRepo: OfferTrustRepository | null = {} as OfferTrustRepository,
) {
  return createRouteHelpers({
    productionRepo,
    demoRepo,
    generateCorrelationId: () => 'cor_test',
    generateSafeId: (prefix) => `${prefix}_test`,
    sanitizeText: (value) => value.replace(/[<>]/g, ''),
  });
}

describe('createRouteHelpers', () => {
  it('clamps invalid page numbers and oversized limits while flooring valid values', () => {
    const { parsePagination } = makeHelpers();
    expect(parsePagination({ page: '-2', limit: '10000' } as Request['query'], 20, 50)).toEqual({
      page: 1,
      limit: 50,
      offset: 0,
    });
    expect(parsePagination({ page: '2.8', limit: '7.9' } as Request['query'], 20, 50)).toEqual({
      page: 2,
      limit: 7,
      offset: 7,
    });
    expect(parsePagination({ page: 'NaN', limit: '0' } as Request['query'], 20, 50)).toEqual({
      page: 1,
      limit: 20,
      offset: 0,
    });
  });

  it('selects the correct repository and rejects demo access when disabled', () => {
    const productionRepo = {} as OfferTrustRepository;
    const demoRepo = {} as OfferTrustRepository;
    const helpers = makeHelpers(productionRepo, demoRepo);
    expect(helpers.repoFor()).toBe(productionRepo);
    expect(helpers.repoFor({ isDemo: false })).toBe(productionRepo);
    expect(helpers.repoFor({ isDemo: true })).toBe(demoRepo);

    expect(() => makeHelpers(productionRepo, null).repoFor({ isDemo: true })).toThrowError(
      RepositoryHttpError,
    );
  });

  it('creates bounded audit metadata and caches analytics inputs', async () => {
    const analyticsInputs = { offers: [] };
    const getAnalyticsInputs = vi.fn().mockResolvedValue(analyticsInputs);
    const repo = { getAnalyticsInputs } as unknown as OfferTrustRepository;
    const helpers = makeHelpers(repo);

    const audit = helpers.buildAudit({
      actorUid: 'user_1',
      actorRole: 'CANDIDATE',
      action: 'TEST',
      targetEntity: 'offer:1',
      metadataSummary: `<${'a'.repeat(500)}>`,
      isDemo: false,
    });
    expect(audit).toMatchObject({ id: 'audit_test', correlationId: 'cor_test', isDemo: false });
    expect(audit.metadataSummary).toHaveLength(480);

    await expect(helpers.getCachedAnalyticsInputs(repo)).resolves.toBe(analyticsInputs);
    await expect(helpers.getCachedAnalyticsInputs(repo)).resolves.toBe(analyticsInputs);
    expect(getAnalyticsInputs).toHaveBeenCalledOnce();
  });

  it('clears a failed analytics cache entry so a later request can retry', async () => {
    const getAnalyticsInputs = vi
      .fn()
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValueOnce({ offers: [] });
    const repo = { getAnalyticsInputs } as unknown as OfferTrustRepository;
    const helpers = makeHelpers(repo);

    await expect(helpers.getCachedAnalyticsInputs(repo)).rejects.toThrow('temporary failure');
    await expect(helpers.getCachedAnalyticsInputs(repo)).resolves.toEqual({ offers: [] });
    expect(getAnalyticsInputs).toHaveBeenCalledTimes(2);
  });
});
