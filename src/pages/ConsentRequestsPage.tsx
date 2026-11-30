import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { LockKeyhole } from 'lucide-react';
import { AppShell } from '../components/AppShell';
import { StatusBadge } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import type { ConsentRequest } from '../shared/types';

export function ConsentRequestsPage() {
  const { profile } = useAuth();
  const [requests, setRequests] = useState<ConsentRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadConsent = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ consentRequests: ConsentRequest[] }>('/api/consent');
      setRequests(res.consentRequests);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load consent records.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setMessage(null);
    void loadConsent();
  }, [loadConsent, profile?.uid]);

  const handleAction = async (id: string, action: 'approve' | 'reject' | 'revoke') => {
    setMessage(null);
    setError(null);
    try {
      await apiFetch<{ consentRequest: ConsentRequest }>(`/api/consent/${id}/${action}`, {
        method: 'POST',
      });
      setMessage(
        action === 'revoke'
          ? 'Compensation access revoked immediately. Future queries are now blocked.'
          : `Consent request ${action === 'approve' ? 'approved' : 'rejected'}.`,
      );
      await loadConsent();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Consent update failed.');
    }
  };

  return (
    <AppShell title="Compensation Sharing & Consent" breadcrumb="Privacy / Consent Ledger">
      <div className="space-y-6">
        <section className="bg-white border border-slate-200 rounded-xl p-6 flex items-start gap-3">
          <LockKeyhole className="w-5 h-5 text-slate-900 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <h2 className="text-base font-semibold text-slate-950">
              Privacy-First Compensation Governance
            </h2>
            <p className="text-sm text-slate-600 mt-1">
              Compensation figures are never shared with external HR teams without explicit,
              time-limited approval. Revocation terminates server-side access immediately.
            </p>
          </div>
        </section>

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
            id="consent-error"
            role="alert"
            className="p-4 text-sm text-red-800 bg-red-50 border border-red-200 rounded-xl"
          >
            {error}
          </div>
        )}

        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-950">Consent Requests</h2>
            <span className="text-xs text-slate-500 tabular-nums">
              {requests.length} {requests.length === 1 ? 'record' : 'records'}
            </span>
          </div>

          {loading ? (
            <div className="p-8 text-sm text-slate-500">Loading consent records...</div>
          ) : requests.length === 0 ? (
            <div className="p-8 text-sm text-slate-600">No compensation access requests found.</div>
          ) : (
            <div className="divide-y divide-slate-200">
              {requests.map((req) => (
                <div
                  key={req.id}
                  className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="text-sm font-semibold text-slate-950">
                        {req.requestingHrName || req.requestingHrUid} (
                        {req.organizationName || req.organizationId})
                      </span>
                      <StatusBadge status={req.status} />
                    </div>
                    <p className="text-xs text-slate-600">
                      Candidate: {req.candidateName || req.candidateUid} · Requested:{' '}
                      {req.requestedFields}
                    </p>
                    <p className="text-xs text-slate-500 font-mono tabular-nums">
                      Offer: {req.offerId} · Expires: {new Date(req.expiresAt).toLocaleString()}
                      {req.revokedAt
                        ? ` · Revoked: ${new Date(req.revokedAt).toLocaleString()}`
                        : ''}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <Link
                      to={`/offers/${req.offerId}`}
                      className="px-3 py-1.5 text-xs font-medium text-slate-800 border border-slate-300 rounded-lg hover:bg-slate-100"
                    >
                      View Offer
                    </Link>

                    {profile?.role === 'CANDIDATE' && req.status === 'PENDING' && (
                      <>
                        <button
                          type="button"
                          aria-describedby={error ? 'consent-error' : undefined}
                          onClick={() => void handleAction(req.id, 'approve')}
                          className="px-3.5 py-1.5 text-xs font-semibold text-white bg-emerald-800 rounded-lg hover:bg-emerald-700"
                        >
                          Approve Access
                        </button>
                        <button
                          type="button"
                          aria-describedby={error ? 'consent-error' : undefined}
                          onClick={() => void handleAction(req.id, 'reject')}
                          className="px-3.5 py-1.5 text-xs font-semibold text-red-800 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100"
                        >
                          Reject
                        </button>
                      </>
                    )}

                    {profile?.role === 'CANDIDATE' && req.status === 'APPROVED' && (
                      <button
                        type="button"
                        aria-describedby={error ? 'consent-error' : undefined}
                        onClick={() => void handleAction(req.id, 'revoke')}
                        className="px-3.5 py-1.5 text-xs font-semibold text-red-800 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100"
                      >
                        Revoke Immediately
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </AppShell>
  );
}
