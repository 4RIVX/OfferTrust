import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { StatusBadge } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import type { AnalyticsOverview, Offer, Organization } from '../shared/types';

export function CoordinatorDashboardPage() {
  const { profile } = useAuth();
  const [overview, setOverview] = useState<AnalyticsOverview | null>(null);
  const [orgs, setOrgs] = useState<Organization[]>([]);
  const [offers, setOffers] = useState<Offer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    Promise.all([
      apiFetch<{ overview: AnalyticsOverview }>('/api/analytics/overview'),
      apiFetch<{ organizations: Organization[] }>('/api/organizations'),
      apiFetch<{ offers: Offer[] }>('/api/offers'),
    ])
      .then(([ov, or, of]) => {
        if (!active) return;
        setOverview(ov.overview);
        setOrgs(or.organizations);
        setOffers(of.offers);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load placement overview.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [profile?.uid]);

  return (
    <AppShell title="Placement Coordinator Overview" breadcrumb="Placement Integrity / Analytics">
      <div className="space-y-6">
        {error && (
          <div
            role="alert"
            className="p-4 text-sm text-red-800 bg-red-50 border border-red-200 rounded-xl"
          >
            {error}
          </div>
        )}
        {loading && (
          <div className="p-6 bg-white border border-slate-200 rounded-xl text-sm text-slate-500">
            Loading placement overview...
          </div>
        )}
        {overview && (
          <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs font-medium text-slate-500">Participating Companies</p>
              <p className="text-2xl font-bold text-slate-950 tabular-nums mt-1">
                {overview.totalParticipatingCompanies}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs font-medium text-slate-500">Verified Offers</p>
              <p className="text-2xl font-bold text-emerald-800 tabular-nums mt-1">
                {overview.totalVerifiedOffers}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs font-medium text-slate-500">Pending Review</p>
              <p className="text-2xl font-bold text-amber-800 tabular-nums mt-1">
                {overview.pendingVerification}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs font-medium text-slate-500">Duplicate Detections</p>
              <p className="text-2xl font-bold text-slate-950 tabular-nums mt-1">
                {overview.duplicateDetections}
              </p>
            </div>
          </section>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6">
            <h2 className="text-base font-semibold text-slate-950 mb-4">Participating Companies</h2>
            <div className="space-y-3">
              {orgs.map((org) => (
                <div
                  key={org.id}
                  className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100 last:border-0"
                >
                  <div>
                    <p className="text-sm font-medium text-slate-900">{org.name}</p>
                    <p className="text-xs text-slate-500">
                      {org.industry} · {org.headquarters}
                    </p>
                  </div>
                  <StatusBadge status={org.verificationStatus} />
                </div>
              ))}
            </div>
          </section>

          <section className="lg:col-span-7 min-w-0 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
              <h2 className="text-base font-semibold text-slate-950">
                Verification Progress (Privacy-Redacted)
              </h2>
              <Link
                to="/analytics"
                className="text-xs font-medium text-slate-900 hover:underline whitespace-nowrap shrink-0"
              >
                Full Analytics
              </Link>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                    <th className="py-3 px-4">Offer ID</th>
                    <th className="py-3 px-4">Company</th>
                    <th className="py-3 px-4">Role</th>
                    <th className="py-3 px-4">Verification</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {offers.map((o) => (
                    <tr key={o.id}>
                      <td className="py-3 px-4 font-mono text-xs">{o.internalOfferId}</td>
                      <td className="py-3 px-4 font-medium">{o.companyName}</td>
                      <td className="py-3 px-4 text-slate-600">{o.jobTitle}</td>
                      <td className="py-3 px-4">
                        <StatusBadge status={o.verificationStatus} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </div>
    </AppShell>
  );
}
