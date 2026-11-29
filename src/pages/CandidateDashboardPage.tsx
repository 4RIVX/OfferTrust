import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Download, FilePlus2, LockKeyhole, ShieldAlert } from 'lucide-react';
import candidateAvatar from '../assets/images/avatar-candidate.webp';
import { AppShell } from '../components/AppShell';
import { StatusBadge } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import { apiFetch, downloadPrivateDocument } from '../lib/api';
import type { AuditLog, Offer } from '../shared/types';

export function CandidateDashboardPage() {
  const { profile } = useAuth();
  const [offers, setOffers] = useState<Offer[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    Promise.all([
      apiFetch<{ offers: Offer[] }>('/api/candidates/me/offers'),
      apiFetch<{ auditLogs: AuditLog[] }>('/api/audit-logs/me'),
    ])
      .then(([offerRes, auditRes]) => {
        if (!active) return;
        setOffers(offerRes.offers);
        setAuditLogs(auditRes.auditLogs.slice(0, 6));
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load candidate dashboard.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [profile?.uid]);

  const handleDownload = async (documentId: string, fileName: string) => {
    setError(null);
    try {
      await downloadPrivateDocument(documentId, fileName);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to download private document.');
    }
  };

  const totalOffers = offers.length;
  const verifiedOffers = offers.filter((o) => o.verificationStatus === 'VERIFIED').length;
  const pendingOffers = offers.filter(
    (o) => o.verificationStatus === 'PENDING' || o.verificationStatus === 'UNDER_REVIEW',
  ).length;
  const rejectedOffers = offers.filter((o) => o.verificationStatus === 'REJECTED').length;

  return (
    <AppShell
      title="Candidate Dashboard"
      breadcrumb={`Welcome back, ${profile?.displayName ?? 'Candidate'}`}
      actions={
        <Link
          to="/offers/upload"
          className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap"
        >
          <FilePlus2 className="w-4 h-4" aria-hidden="true" />
          Upload Offer
        </Link>
      }
    >
      {error && (
        <div
          role="alert"
          className="mb-6 p-4 text-sm text-red-800 bg-red-50 border border-red-200 rounded-xl"
        >
          {error}
        </div>
      )}

      {/* Summary Welcome Banner */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 mb-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <img
            src={candidateAvatar}
            alt={profile?.displayName || 'Candidate portrait'}
            referrerPolicy="no-referrer"
            width={1024}
            height={1024}
            loading="lazy"
            decoding="async"
            className="w-12 h-12 rounded-lg object-cover border border-slate-200 shrink-0"
          />
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-base font-semibold text-slate-950">{profile?.displayName}</h2>
              <StatusBadge status={profile?.onboardingState || 'VERIFIED'} />
            </div>
            <p className="text-sm text-slate-600 mt-0.5">
              {profile?.headline || 'Recruitment Candidate'} ·{' '}
              {profile?.location || 'Location not set'}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Link
            to="/consent"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200 whitespace-nowrap"
          >
            <LockKeyhole className="w-3.5 h-3.5" aria-hidden="true" />
            Manage Consent
          </Link>
          <Link
            to="/fraud"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200 whitespace-nowrap"
          >
            <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
            Report Fraud
          </Link>
        </div>
      </section>

      {/* Metrics Grid */}
      <section
        aria-label="Offer summary counts"
        className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-8"
      >
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Total Offers</p>
          <p className="text-3xl font-bold text-slate-950 tabular-nums mt-1">{totalOffers}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Verified Offers</p>
          <p className="text-3xl font-bold text-emerald-800 tabular-nums mt-1">{verifiedOffers}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Pending Verification</p>
          <p className="text-3xl font-bold text-amber-800 tabular-nums mt-1">{pendingOffers}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">Rejected Offers</p>
          <p className="text-3xl font-bold text-red-800 tabular-nums mt-1">{rejectedOffers}</p>
        </div>
      </section>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Offers Table */}
        <section className="xl:col-span-8 min-w-0 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-950">Submitted Offer Letters</h2>
            <span className="text-xs text-slate-500 tabular-nums">
              {offers.length} {offers.length === 1 ? 'record' : 'records'}
            </span>
          </div>

          {loading ? (
            <div className="p-8 text-sm text-slate-500">Loading your offer ledger...</div>
          ) : offers.length === 0 ? (
            <div className="p-10 text-center">
              <p className="text-sm text-slate-600 mb-4">
                You have not submitted any recruitment offers yet.
              </p>
              <Link
                to="/offers/upload"
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-slate-900 rounded-lg"
              >
                Upload Your First Offer
              </Link>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                    <th className="py-3 px-4">Company & Role</th>
                    <th className="py-3 px-4">Offer ID</th>
                    <th className="py-3 px-4 text-right">Annual CTC</th>
                    <th className="py-3 px-4">Offer Status</th>
                    <th className="py-3 px-4">Verification</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-sm">
                  {offers.map((offer) => (
                    <tr key={offer.id} className="hover:bg-slate-50">
                      <td className="py-3.5 px-4">
                        <Link
                          to={`/offers/${offer.id}`}
                          className="font-semibold text-slate-900 hover:underline"
                        >
                          {offer.companyName}
                        </Link>
                        <p className="text-xs text-slate-500">
                          {offer.jobTitle} · {offer.jobLocation}
                        </p>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-xs text-slate-700 tabular-nums">
                        {offer.internalOfferId}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-900">
                        {offer.annualCtc !== null
                          ? `${offer.currency} ${offer.annualCtc.toLocaleString()}`
                          : 'Redacted'}
                      </td>
                      <td className="py-3.5 px-4">
                        <StatusBadge status={offer.offerStatus} />
                      </td>
                      <td className="py-3.5 px-4">
                        <StatusBadge status={offer.verificationStatus} />
                      </td>
                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          {offer.documentId && (
                            <button
                              type="button"
                              onClick={() =>
                                void handleDownload(
                                  offer.documentId!,
                                  `${offer.internalOfferId}.pdf`,
                                )
                              }
                              aria-label={`Download PDF for ${offer.internalOfferId}`}
                              className="p-1.5 text-slate-600 hover:text-slate-950 hover:bg-slate-100 rounded"
                            >
                              <Download className="w-4 h-4" aria-hidden="true" />
                            </button>
                          )}
                          <Link
                            to={`/offers/${offer.id}`}
                            className="text-xs font-medium text-slate-900 hover:underline"
                          >
                            Details
                          </Link>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Latest Activity */}
        <section className="xl:col-span-4 bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="text-base font-semibold text-slate-950 mb-4">Latest Audit Activity</h2>
          {auditLogs.length === 0 ? (
            <p className="text-sm text-slate-500">No recent audit events recorded.</p>
          ) : (
            <ul className="space-y-4">
              {auditLogs.map((log) => (
                <li key={log.id} className="pb-3 border-b border-slate-100 last:border-0 last:pb-0">
                  <p className="text-xs font-semibold text-slate-900">
                    {log.action.replace(/_/g, ' ')}
                  </p>
                  <p className="text-xs text-slate-600 mt-0.5">
                    {log.metadataSummary || log.targetEntity}
                  </p>
                  <p className="text-[11px] text-slate-600 font-mono tabular-nums mt-1">
                    {new Date(log.createdAt).toLocaleString()}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </AppShell>
  );
}
