import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { LockKeyhole, Search, ShieldCheck } from 'lucide-react';
import hrAvatar from '../assets/images/avatar-hr.webp';
import { AppShell } from '../components/AppShell';
import { StatusBadge } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import type { ConsentRequest, Offer } from '../shared/types';

export function HrDashboardPage() {
  const { profile } = useAuth();
  const [query, setQuery] = useState('');
  const [offers, setOffers] = useState<Offer[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fetchOffers = useCallback(async (searchQuery: string) => {
    setLoading(true);
    setError(null);
    try {
      const qs = searchQuery.trim() ? `?q=${encodeURIComponent(searchQuery.trim())}` : '';
      const res = await apiFetch<{ offers: Offer[] }>(`/api/offers${qs}`);
      setOffers(res.offers);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load HR offers.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setQuery('');
    setMessage(null);
    void fetchOffers('');
  }, [fetchOffers, profile?.uid]);

  const handleRequestConsent = async (offerId: string) => {
    setMessage(null);
    setError(null);
    try {
      await apiFetch<{ consentRequest: ConsentRequest }>('/api/consent/request', {
        method: 'POST',
        body: JSON.stringify({
          offerId,
          requestedFields: 'Verified Annual CTC, Fixed Compensation, Variable Compensation',
          expiryHours: 72,
        }),
      });
      setMessage('Compensation access request dispatched to candidate.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to request consent.');
    }
  };

  return (
    <AppShell
      title="HR Verification Workspace"
      breadcrumb={`HR Professional · ${profile?.displayName}`}
    >
      <div className="space-y-6">
        {/* HR Search & Profile Strip */}
        <section className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            {profile?.uid === 'demo_hr_1' ? (
              <img
                src={hrAvatar}
                alt={profile.displayName}
                referrerPolicy="no-referrer"
                width={1024}
                height={1024}
                loading="lazy"
                decoding="async"
                className="w-12 h-12 rounded-lg object-cover border border-slate-200"
              />
            ) : (
              <div
                aria-hidden="true"
                className="w-12 h-12 rounded-lg bg-slate-900 text-white font-semibold text-sm flex items-center justify-center border border-slate-200"
              >
                {(profile?.displayName || 'HR')
                  .split(' ')
                  .map((p) => p[0])
                  .slice(0, 2)
                  .join('')
                  .toUpperCase()}
              </div>
            )}
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold text-slate-950">{profile?.displayName}</h2>
                <StatusBadge status={profile?.onboardingState || 'VERIFIED'} />
              </div>
              <p className="text-xs text-slate-600 mt-0.5">
                {profile?.headline || 'Authorized HR Verifier'} · Organization ID:{' '}
                <span className="font-mono">{profile?.organizationId || 'Unassigned'}</span>
              </p>
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void fetchOffers(query);
            }}
            className="flex items-center gap-2 w-full md:w-auto"
          >
            <label htmlFor="hr-search-input" className="sr-only">
              Search candidate name, offer ID, or company
            </label>
            <div className="relative flex-1 md:w-72">
              <Search
                className="w-4 h-4 text-slate-600 absolute left-3 top-1/2 -translate-y-1/2"
                aria-hidden="true"
              />
              <input
                id="hr-search-input"
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search Offer ID or candidate..."
                className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <button
              type="submit"
              className="px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap"
            >
              Search
            </button>
          </form>
        </section>

        {profile && profile.onboardingState !== 'VERIFIED' && (
          <div
            role="status"
            className="p-4 text-sm text-amber-900 bg-amber-50 border border-amber-200 rounded-xl"
          >
            Your HR organization membership is currently{' '}
            <strong>{profile.onboardingState.replace(/_/g, ' ')}</strong>. Offer verification,
            compensation consent requests, and organization rosters unlock once your Company Admin
            or Platform Admin activates your membership.
          </div>
        )}

        {message && (
          <div
            role="status"
            className="p-4 text-sm text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-xl"
          >
            {message}
          </div>
        )}
        {error && (
          <div
            role="alert"
            className="p-4 text-sm text-red-800 bg-red-50 border border-red-200 rounded-xl"
          >
            {error}
          </div>
        )}

        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-950">
                Candidate & Organization Offer Ledger
              </h2>
              <p className="text-xs text-slate-500">
                External compensation remains redacted until explicit candidate consent is active.
              </p>
            </div>
            <Link to="/consent" className="text-xs font-medium text-slate-900 hover:underline">
              View Consent Requests
            </Link>
          </div>

          {loading ? (
            <div className="p-8 text-sm text-slate-500">Loading authorized offers...</div>
          ) : offers.length === 0 ? (
            <div className="p-8 text-sm text-slate-600">
              No matching offers found. Search by Offer ID (e.g. OT-2026) or candidate name to
              verify status or request compensation consent.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                    <th className="py-3 px-4">Candidate & Role</th>
                    <th className="py-3 px-4">Issuing Company</th>
                    <th className="py-3 px-4">Offer ID</th>
                    <th className="py-3 px-4 text-right">Compensation</th>
                    <th className="py-3 px-4">Verification</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-sm">
                  {offers.map((offer) => (
                    <tr key={offer.id} className="hover:bg-slate-50">
                      <td className="py-3.5 px-4">
                        <p className="font-semibold text-slate-900">{offer.candidateName}</p>
                        <p className="text-xs text-slate-500">{offer.jobTitle}</p>
                      </td>
                      <td className="py-3.5 px-4 text-slate-700">{offer.companyName}</td>
                      <td className="py-3.5 px-4 font-mono text-xs text-slate-700">
                        {offer.internalOfferId}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums">
                        {offer.compensationRedacted ? (
                          <span className="inline-flex items-center gap-1 text-xs text-amber-800">
                            <LockKeyhole className="w-3.5 h-3.5" aria-hidden="true" />
                            Private
                          </span>
                        ) : (
                          <span className="text-slate-900 font-semibold">
                            {offer.currency} {offer.annualCtc?.toLocaleString()}
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        <StatusBadge status={offer.verificationStatus} />
                      </td>
                      <td className="py-3.5 px-4 text-right whitespace-nowrap space-x-3">
                        {offer.compensationRedacted && (
                          <button
                            type="button"
                            onClick={() => void handleRequestConsent(offer.id)}
                            className="text-xs font-medium text-amber-900 hover:underline"
                          >
                            Request Consent
                          </button>
                        )}
                        <Link
                          to={`/offers/${offer.id}`}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-slate-900 hover:underline"
                        >
                          <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                          Review
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </AppShell>
  );
}
