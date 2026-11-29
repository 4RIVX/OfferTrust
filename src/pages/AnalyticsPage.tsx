import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '../components/AppShell';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import type { AnalyticsOverview, CompensationAnalytics } from '../shared/types';

export function AnalyticsPage() {
  const { profile } = useAuth();
  const [overview, setOverview] = useState<AnalyticsOverview | null>(null);
  const [comp, setComp] = useState<CompensationAnalytics | null>(null);
  const [companyFilter, setCompanyFilter] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [locationFilter, setLocationFilter] = useState('');
  const [levelFilter, setLevelFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (companyFilter.trim()) params.set('company', companyFilter.trim());
      if (roleFilter.trim()) params.set('role', roleFilter.trim());
      if (locationFilter.trim()) params.set('location', locationFilter.trim());
      if (levelFilter) params.set('experienceLevel', levelFilter);

      const [ovRes, compRes] = await Promise.all([
        apiFetch<{ overview: AnalyticsOverview }>('/api/analytics/overview'),
        apiFetch<{ compensation: CompensationAnalytics }>(
          `/api/analytics/compensation?${params.toString()}`,
        ),
      ]);
      setOverview(ovRes.overview);
      setComp(compRes.compensation);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load compensation analytics.');
    } finally {
      setLoading(false);
    }
  }, [companyFilter, roleFilter, locationFilter, levelFilter]);

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics, profile?.uid]);

  const maxBucket = Math.max(1, ...(comp?.distributionBuckets.map((b) => b.count) || [1]));

  return (
    <AppShell
      title="Transparency & Compensation Analytics"
      breadcrumb="Analytics / Anonymized Benchmarks"
    >
      <div className="space-y-6">
        <p className="text-sm text-slate-600">
          All compensation benchmarks are strictly aggregated and anonymized. Individual candidate
          identities and private salaries are never exposed through analytics endpoints.
        </p>

        {error && (
          <div
            role="alert"
            className="p-4 text-sm text-red-800 bg-red-50 border border-red-200 rounded-xl"
          >
            {error}
          </div>
        )}

        {overview && (
          <section className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">Participating Companies</p>
              <p className="text-2xl font-bold text-slate-950 tabular-nums mt-1">
                {overview.totalParticipatingCompanies}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">Submitted / Verified Offers</p>
              <p className="text-2xl font-bold text-slate-950 tabular-nums mt-1">
                {overview.totalSubmittedOffers} / {overview.totalVerifiedOffers}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">Pending / Rejected</p>
              <p className="text-2xl font-bold text-slate-950 tabular-nums mt-1">
                {overview.pendingVerification} / {overview.rejectedOffers}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">Avg. Verification Time</p>
              <p className="text-2xl font-bold text-emerald-800 tabular-nums mt-1">
                {overview.averageVerificationHours !== null
                  ? `${overview.averageVerificationHours}h`
                  : 'N/A'}
              </p>
            </div>
          </section>
        )}

        {/* Filters */}
        <section className="bg-white border border-slate-200 rounded-xl p-5">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void loadAnalytics();
            }}
            className="grid grid-cols-1 sm:grid-cols-5 gap-3"
          >
            <div>
              <label htmlFor="an-co" className="block text-xs font-medium text-slate-700 mb-1">
                Company
              </label>
              <input
                id="an-co"
                value={companyFilter}
                onChange={(e) => setCompanyFilter(e.target.value)}
                placeholder="All companies"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label htmlFor="an-role" className="block text-xs font-medium text-slate-700 mb-1">
                Role
              </label>
              <input
                id="an-role"
                value={roleFilter}
                onChange={(e) => setRoleFilter(e.target.value)}
                placeholder="Backend Engineer"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label htmlFor="an-loc" className="block text-xs font-medium text-slate-700 mb-1">
                Location
              </label>
              <input
                id="an-loc"
                value={locationFilter}
                onChange={(e) => setLocationFilter(e.target.value)}
                placeholder="San Francisco"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label htmlFor="an-lvl" className="block text-xs font-medium text-slate-700 mb-1">
                Experience Level
              </label>
              <select
                id="an-lvl"
                value={levelFilter}
                onChange={(e) => setLevelFilter(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="">All Levels</option>
                <option value="ENTRY">Entry</option>
                <option value="MID">Mid</option>
                <option value="SENIOR">Senior</option>
                <option value="LEAD">Lead</option>
                <option value="EXECUTIVE">Executive</option>
              </select>
            </div>
            <div className="flex items-end">
              <button
                type="submit"
                className="w-full px-4 py-2 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800"
              >
                Apply Filters
              </button>
            </div>
          </form>
        </section>

        {loading ? (
          <div className="p-8 bg-white border border-slate-200 rounded-xl text-sm text-slate-500">
            Computing aggregated compensation benchmarks...
          </div>
        ) : (
          comp && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Role Aggregates */}
              <section className="lg:col-span-7 min-w-0 bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
                  <h2 className="text-base font-semibold text-slate-950">
                    Average & Median CTC by Role
                  </h2>
                  <span className="text-xs text-slate-500">
                    Min cohort: {comp.privacyCohortThreshold} offers
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                        <th className="py-3 px-4">Role Title</th>
                        <th className="py-3 px-4">Currency</th>
                        <th className="py-3 px-4 text-right">Count</th>
                        <th className="py-3 px-4 text-right">Avg CTC</th>
                        <th className="py-3 px-4 text-right">Median CTC</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {comp.byRole.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-6 px-4 text-sm text-slate-500 text-center">
                            No compensation records match the active filters.
                          </td>
                        </tr>
                      ) : (
                        comp.byRole.map((row) => (
                          <tr key={`${row.roleTitle}::${row.currency}`}>
                            <td className="py-3 px-4 font-medium text-slate-900">
                              {row.roleTitle}
                            </td>
                            <td className="py-3 px-4 font-mono text-xs text-slate-600">
                              {row.currency}
                            </td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums">
                              {row.offerCount}
                            </td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums">
                              {row.suppressed || row.averageCtc === null ? (
                                <span className="text-xs font-sans text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">
                                  Protected (n &lt; {comp.privacyCohortThreshold})
                                </span>
                              ) : (
                                `${row.currency} ${row.averageCtc.toLocaleString()}`
                              )}
                            </td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums">
                              {row.suppressed || row.medianCtc === null ? (
                                <span className="text-xs font-sans text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">
                                  Protected (n &lt; {comp.privacyCohortThreshold})
                                </span>
                              ) : (
                                `${row.currency} ${row.medianCtc.toLocaleString()}`
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* Distribution & Fixed vs Variable */}
              <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-6">
                <h2 className="text-base font-semibold text-slate-950">
                  Salary Distribution by Currency
                </h2>
                {comp.byCurrency && comp.byCurrency.length > 0 ? (
                  <div className="space-y-6">
                    {comp.byCurrency.map((curGroup) => {
                      const groupMax = Math.max(
                        1,
                        ...curGroup.distributionBuckets.map((b) => b.count),
                      );
                      return (
                        <div
                          key={curGroup.currency}
                          className="space-y-4 pt-4 first:pt-0 border-t first:border-t-0 border-slate-200"
                        >
                          <div className="flex items-center justify-between text-xs font-semibold text-slate-900">
                            <span>{curGroup.currency} Cohort</span>
                            <span className="font-mono tabular-nums text-slate-500">
                              {curGroup.offerCount} {curGroup.offerCount === 1 ? 'offer' : 'offers'}
                            </span>
                          </div>
                          {curGroup.suppressed ? (
                            <p className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg p-3">
                              Protected (n &lt; {comp.privacyCohortThreshold}): distribution and mix
                              suppressed to safeguard individual compensation privacy.
                            </p>
                          ) : (
                            <>
                              <div className="space-y-3">
                                {curGroup.distributionBuckets.map((b) => (
                                  <div key={b.label}>
                                    <div className="flex justify-between text-xs text-slate-700 mb-1">
                                      <span>{b.label}</span>
                                      <span className="font-mono tabular-nums">
                                        {b.count} offers
                                      </span>
                                    </div>
                                    <div className="h-2.5 bg-slate-100 rounded-full overflow-hidden">
                                      <div
                                        className="h-full bg-slate-900 rounded-full"
                                        style={{
                                          width: `${Math.round((b.count / groupMax) * 100)}%`,
                                        }}
                                      />
                                    </div>
                                  </div>
                                ))}
                              </div>
                              <div>
                                <h3 className="text-xs font-semibold text-slate-900 mb-1.5">
                                  Fixed vs. Variable Mix ({curGroup.currency})
                                </h3>
                                <div className="flex justify-between text-xs text-slate-700 font-mono tabular-nums mb-1.5">
                                  <span>
                                    Fixed: {curGroup.fixedVsVariableRatio.fixedPercent ?? 0}%
                                  </span>
                                  <span>
                                    Variable: {curGroup.fixedVsVariableRatio.variablePercent ?? 0}%
                                  </span>
                                </div>
                                <div className="h-3 bg-amber-500 rounded-full overflow-hidden flex">
                                  <div
                                    className="h-full bg-slate-900"
                                    style={{
                                      width: `${curGroup.fixedVsVariableRatio.fixedPercent ?? 0}%`,
                                    }}
                                  />
                                </div>
                              </div>
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : comp.distributionBuckets.length > 0 ? (
                  <>
                    <div className="space-y-3">
                      {comp.distributionBuckets.map((b) => (
                        <div key={b.label}>
                          <div className="flex justify-between text-xs text-slate-700 mb-1">
                            <span>{b.label}</span>
                            <span className="font-mono tabular-nums">{b.count} offers</span>
                          </div>
                          <div className="h-2.5 bg-slate-100 rounded-full overflow-hidden">
                            <div
                              className="h-full bg-slate-900 rounded-full"
                              style={{ width: `${Math.round((b.count / maxBucket) * 100)}%` }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="pt-4 border-t border-slate-200">
                      <h3 className="text-sm font-semibold text-slate-950 mb-2">
                        Fixed vs. Variable Mix
                      </h3>
                      <div className="flex justify-between text-xs text-slate-700 font-mono tabular-nums mb-1.5">
                        <span>Fixed: {comp.fixedVsVariableRatio.fixedPercent ?? 0}%</span>
                        <span>Variable: {comp.fixedVsVariableRatio.variablePercent ?? 0}%</span>
                      </div>
                      <div className="h-3 bg-amber-500 rounded-full overflow-hidden flex">
                        <div
                          className="h-full bg-slate-900"
                          style={{ width: `${comp.fixedVsVariableRatio.fixedPercent ?? 0}%` }}
                        />
                      </div>
                    </div>
                  </>
                ) : (
                  <p className="text-xs text-slate-500">
                    No cohorts meet the minimum anonymity threshold ({comp.privacyCohortThreshold}{' '}
                    offers) for distribution reporting.
                  </p>
                )}
              </section>
            </div>
          )
        )}
      </div>
    </AppShell>
  );
}
