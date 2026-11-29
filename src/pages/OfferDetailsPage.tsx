import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { AlertTriangle, Download, LockKeyhole, ShieldCheck } from 'lucide-react';
import { AppShell } from '../components/AppShell';
import { StatusBadge } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import { apiFetch, downloadPrivateDocument } from '../lib/api';
import {
  syncConsentRequestToFirestore,
  syncVerificationEventToFirestore,
  updateFirestoreFields,
} from '../lib/firestoreSync';
import type {
  ConsentRequest,
  Offer,
  OfferStatus,
  VerificationEvent,
  VerificationStatus,
} from '../shared/types';

interface OfferDetailResponse {
  offer: Offer;
  verificationEvents: VerificationEvent[];
  document: {
    id: string;
    originalFileName: string;
    sizeBytes: number;
    sha256: string;
    duplicateOfDocumentId?: string;
    similarityScore?: number;
    createdAt: string;
  } | null;
}

export function OfferDetailsPage() {
  const { id } = useParams<{ id: string }>();
  const { profile, isDemo } = useAuth();
  const [data, setData] = useState<OfferDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [decision, setDecision] = useState<VerificationStatus>('VERIFIED');
  const [decisionReason, setDecisionReason] = useState('');

  const loadOffer = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<OfferDetailResponse>(`/api/offers/${id}`);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load offer details.');
    } finally {
      setLoading(false);
    }
  }, [id, profile?.uid]);

  useEffect(() => {
    void loadOffer();
  }, [loadOffer]);

  const handleDownload = async (documentId: string, fileName: string) => {
    setError(null);
    try {
      await downloadPrivateDocument(documentId, fileName);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to download private document.');
    }
  };

  const handleLifecycleChange = async (offerStatus: OfferStatus) => {
    if (!id) return;
    setActionMessage(null);
    setError(null);
    try {
      const res = await apiFetch<{ offer: Offer }>(`/api/offers/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ offerStatus }),
      });
      if (!isDemo) {
        await updateFirestoreFields('offers', id, {
          offerStatus: res.offer.offerStatus,
          updatedAt: res.offer.updatedAt,
        });
      }
      setActionMessage(`Offer lifecycle updated to ${offerStatus}.`);
      await loadOffer();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update offer lifecycle.');
    }
  };

  const handleVerifySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!id) return;
    setError(null);
    setActionMessage(null);
    try {
      const res = await apiFetch<{ offer: Offer; event: VerificationEvent }>(
        `/api/offers/${id}/verify`,
        {
          method: 'POST',
          body: JSON.stringify({ decision, reason: decisionReason }),
        },
      );
      if (!isDemo) {
        await updateFirestoreFields('offers', id, {
          verificationStatus: res.offer.verificationStatus,
          rejectionReason: res.offer.rejectionReason ?? '',
          updatedAt: res.offer.updatedAt,
        });
        await syncVerificationEventToFirestore(res.event);
      }
      setDecisionReason('');
      setActionMessage(`Verification decision (${decision}) recorded.`);
      await loadOffer();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification decision failed.');
    }
  };

  const handleRequestConsent = async () => {
    if (!id) return;
    setError(null);
    setActionMessage(null);
    try {
      const res = await apiFetch<{ consentRequest: ConsentRequest }>('/api/consent/request', {
        method: 'POST',
        body: JSON.stringify({
          offerId: id,
          requestedFields: 'Verified Annual CTC, Fixed Compensation, Variable Compensation',
          expiryHours: 72,
        }),
      });
      if (!isDemo && res.consentRequest) {
        await syncConsentRequestToFirestore(res.consentRequest);
      }
      setActionMessage('Compensation access request sent to the candidate.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to request compensation consent.');
    }
  };

  const offer = data?.offer;
  const isCandidateOwner = Boolean(offer && profile?.uid === offer.candidateUid);
  const canVerify =
    Boolean(offer && profile) &&
    profile!.uid !== offer!.candidateUid &&
    (profile!.role === 'PLATFORM_ADMIN' ||
      ((profile!.role === 'HR' || profile!.role === 'COMPANY_ADMIN') &&
        profile!.onboardingState === 'VERIFIED' &&
        profile!.organizationId === offer!.organizationId));

  return (
    <AppShell
      title={offer ? `${offer.companyName} — ${offer.jobTitle}` : 'Offer Details'}
      breadcrumb={`Offer Ledger / ${offer?.internalOfferId || id}`}
    >
      {loading && <div className="p-8 bg-white border border-slate-200 rounded-xl text-sm text-slate-600">Loading offer record...</div>}

      {error && (
        <div role="alert" className="mb-6 p-4 text-sm text-red-800 bg-red-50 border border-red-200 rounded-xl">
          {error}
        </div>
      )}

      {actionMessage && (
        <div role="status" className="mb-6 p-4 text-sm text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-xl">
          {actionMessage}
        </div>
      )}

      {offer && (
        <div className="space-y-6">
          {/* Header Overview */}
          <section className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div>
              <p className="text-xs font-mono text-slate-500">
                Internal ID: {offer.internalOfferId} · External Ref: {offer.externalOfferCode}
              </p>
              <h2 className="text-xl font-bold text-slate-950 mt-1">
                {offer.jobTitle} at {offer.companyName}
              </h2>
              <p className="text-sm text-slate-600 mt-0.5">
                Candidate: {offer.candidateName} · Location: {offer.jobLocation} · Joining:{' '}
                {offer.joiningDate}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="text-xs text-slate-500">
                <span className="block mb-1">Offer Lifecycle</span>
                <StatusBadge status={offer.offerStatus} />
              </div>
              <div className="text-xs text-slate-500">
                <span className="block mb-1">Verification</span>
                <StatusBadge status={offer.verificationStatus} />
              </div>
              {data?.document && (
                <button
                  type="button"
                  onClick={() =>
                    void handleDownload(data.document!.id, data.document!.originalFileName)
                  }
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800"
                >
                  <Download className="w-4 h-4" aria-hidden="true" />
                  Download Private PDF
                </button>
              )}
            </div>
          </section>

          {/* Duplicate or Rejection Banners */}
          {offer.duplicateFlag && (
            <div role="alert" className="p-4 bg-amber-50 border border-amber-200 rounded-xl flex items-start gap-3 text-sm text-amber-900">
              <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <p className="font-semibold">Exact SHA-256 Document Match Recorded</p>
                <p className="text-xs mt-0.5">
                  This PDF shares an identical hash with an earlier submission. An administrator or
                  company verifier must confirm whether this is a legitimate re-submission.
                </p>
              </div>
            </div>
          )}

          {offer.rejectionReason && (
            <div role="alert" className="p-4 bg-red-50 border border-red-200 rounded-xl text-sm text-red-900">
              <p className="font-semibold">Verification Rejection Reason</p>
              <p className="mt-1">{offer.rejectionReason}</p>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Compensation & Privacy */}
            <section className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-base font-semibold text-slate-950">Compensation Breakdown</h3>
                {offer.compensationRedacted && (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-800">
                    <LockKeyhole className="w-3.5 h-3.5" aria-hidden="true" />
                    Consent Required
                  </span>
                )}
              </div>

              {offer.compensationRedacted ? (
                <div className="p-5 bg-slate-50 border border-slate-200 rounded-lg space-y-3">
                  <p className="text-sm text-slate-700">
                    Candidate compensation details are private by default. Request explicit,
                    time-limited consent from {offer.candidateName} to inspect verified CTC.
                  </p>
                  {(profile?.role === 'HR' || profile?.role === 'COMPANY_ADMIN') &&
                    profile.onboardingState === 'VERIFIED' && (
                      <button
                        type="button"
                        onClick={() => void handleRequestConsent()}
                        className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800"
                      >
                        Request Compensation Access (72h)
                      </button>
                    )}
                </div>
              ) : (
                <dl className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="p-3 bg-slate-50 rounded-lg">
                    <dt className="text-xs text-slate-500">Annual CTC</dt>
                    <dd className="text-lg font-bold text-slate-950 font-mono tabular-nums mt-1">
                      {offer.currency} {offer.annualCtc?.toLocaleString()}
                    </dd>
                  </div>
                  <div className="p-3 bg-slate-50 rounded-lg">
                    <dt className="text-xs text-slate-500">Fixed Pay</dt>
                    <dd className="text-lg font-bold text-slate-950 font-mono tabular-nums mt-1">
                      {offer.currency} {offer.fixedCompensation?.toLocaleString()}
                    </dd>
                  </div>
                  <div className="p-3 bg-slate-50 rounded-lg">
                    <dt className="text-xs text-slate-500">Variable</dt>
                    <dd className="text-lg font-bold text-slate-950 font-mono tabular-nums mt-1">
                      {offer.currency} {offer.variableCompensation?.toLocaleString()}
                    </dd>
                  </div>
                </dl>
              )}

              {data?.document && (
                <div className="mt-5 pt-4 border-t border-slate-200 text-xs text-slate-600 space-y-1">
                  <p className="font-medium text-slate-900">Cryptographic Fingerprint (SHA-256)</p>
                  <p className="font-mono break-all text-[11px] bg-slate-50 p-2 rounded border border-slate-200">
                    {data.document.sha256}
                  </p>
                </div>
              )}
            </section>

            {/* Candidate Lifecycle OR Verifier Decision Panel */}
            <section className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-6 space-y-5">
              {isCandidateOwner && (
                <div>
                  <h3 className="text-base font-semibold text-slate-950 mb-2">
                    Manage Offer Decision
                  </h3>
                  <p className="text-xs text-slate-600 mb-4">
                    Updating your offer decision does not alter your verification audit history.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {(['ACCEPTED', 'DECLINED', 'WITHDRAWN', 'JOINED'] as OfferStatus[]).map((st) => (
                      <button
                        key={st}
                        type="button"
                        disabled={offer.offerStatus === 'WITHDRAWN' || offer.offerStatus === 'JOINED'}
                        onClick={() => void handleLifecycleChange(st)}
                        className="px-3.5 py-2 text-xs font-medium border border-slate-300 rounded-lg hover:bg-slate-100 disabled:opacity-40"
                      >
                        Mark {st.charAt(0) + st.slice(1).toLowerCase()}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {canVerify && (
                <form onSubmit={handleVerifySubmit} className="space-y-3">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-emerald-700" aria-hidden="true" />
                    <h3 className="text-base font-semibold text-slate-950">
                      Record Verification Decision
                    </h3>
                  </div>
                  <div>
                    <label htmlFor="verify-decision" className="block text-xs font-medium text-slate-700 mb-1">
                      Verification Outcome
                    </label>
                    <select
                      id="verify-decision"
                      value={decision}
                      onChange={(e) => setDecision(e.target.value as VerificationStatus)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                    >
                      <option value="UNDER_REVIEW">Under Review</option>
                      <option value="VERIFIED">Verified</option>
                      <option value="REJECTED">Rejected</option>
                      <option value="EXPIRED">Expired</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="verify-reason" className="block text-xs font-medium text-slate-700 mb-1">
                      Verification Reason / Audit Note
                    </label>
                    <textarea
                      id="verify-reason"
                      rows={3}
                      required
                      value={decisionReason}
                      onChange={(e) => setDecisionReason(e.target.value)}
                      placeholder="Confirmed external offer ID and compensation against official company HR ledger..."
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>
                  <button
                    type="submit"
                    className="px-4 py-2 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800"
                  >
                    Submit Verification Decision
                  </button>
                </form>
              )}

              {!isCandidateOwner && !canVerify && (
                <p className="text-sm text-slate-600">
                  Read-only verification view. Only the issuing organization&apos;s authorized HR
                  signatories or Platform Administrators may finalize verification.
                </p>
              )}
            </section>
          </div>

          {/* Verification Audit Trail */}
          <section className="bg-white border border-slate-200 rounded-xl p-6">
            <h3 className="text-base font-semibold text-slate-950 mb-4">Verification Audit Trail</h3>
            {data.verificationEvents.length === 0 ? (
              <p className="text-sm text-slate-500">
                Offer is queued in initial review; no reviewer transitions recorded yet.
              </p>
            ) : (
              <div className="space-y-3">
                {data.verificationEvents.map((ev) => (
                  <div key={ev.id} className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900">
                        {ev.previousStatus} → {ev.newStatus}
                      </span>
                      <span className="text-xs text-slate-500 font-mono tabular-nums">
                        {ev.reviewerName || ev.reviewerUid} · {new Date(ev.createdAt).toLocaleString()}
                      </span>
                    </div>
                    <p className="text-slate-700 text-xs mt-1">{ev.reason}</p>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </AppShell>
  );
}
