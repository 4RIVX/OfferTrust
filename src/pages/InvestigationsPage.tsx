import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '../components/AppShell';
import { StatusBadge } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import type { EvidenceRecord, FraudReport, Investigation } from '../shared/types';

export function InvestigationsPage() {
  const { profile } = useAuth();
  const [investigations, setInvestigations] = useState<Investigation[]>([]);
  const [evidence, setEvidence] = useState<EvidenceRecord[]>([]);
  const [reports, setReports] = useState<FraudReport[]>([]);
  const [selectedInvId, setSelectedInvId] = useState('');
  const [status, setStatus] = useState<
    'UNDER_INVESTIGATION' | 'EVIDENCE_REQUESTED' | 'DECISION_PENDING' | 'RESOLVED'
  >('DECISION_PENDING');
  const [findings, setFindings] = useState('');
  const [evType, setEvType] = useState('HR_ATTESTATION_LOG');
  const [evSummary, setEvSummary] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setError(null);
    try {
      const res = await apiFetch<{
        investigations: Investigation[];
        evidenceRecords: EvidenceRecord[];
        fraudReports: FraudReport[];
      }>('/api/investigations');
      setInvestigations(res.investigations);
      setEvidence(res.evidenceRecords);
      setReports(res.fraudReports);
      setSelectedInvId((prev) =>
        prev && res.investigations.some((i) => i.id === prev)
          ? prev
          : res.investigations[0]?.id || '',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load investigations.');
    }
  }, []);

  useEffect(() => {
    setMessage(null);
    void loadAll();
  }, [loadAll, profile?.uid]);

  const activeInv = investigations.find((i) => i.id === selectedInvId) || investigations[0];
  const activeReport = activeInv
    ? reports.find((r) => r.id === activeInv.fraudReportId)
    : undefined;
  const activeEvidence = activeInv
    ? evidence.filter((e) => e.investigationId === activeInv.id)
    : [];

  const handleUpdateInvestigation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeReport) return;
    setError(null);
    setMessage(null);
    try {
      await apiFetch<{ report: FraudReport; investigation: Investigation | null }>(
        `/api/fraud/reports/${activeReport.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ status, findings }),
        },
      );
      setFindings('');
      setMessage('Investigation findings updated.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update failed.');
    }
  };

  const handleAddEvidence = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeInv) return;
    setError(null);
    setMessage(null);
    try {
      await apiFetch<{ evidenceRecord: EvidenceRecord }>(
        `/api/investigations/${activeInv.id}/evidence`,
        {
          method: 'POST',
          body: JSON.stringify({
            evidenceType: evType,
            summary: evSummary,
            verifiedByAdmin: true,
          }),
        },
      );
      setEvSummary('');
      setMessage('Verified evidence record attached to investigation.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to attach evidence.');
    }
  };

  return (
    <AppShell title="Investigation Management" breadcrumb="Platform Admin / Investigations">
      <div className="space-y-6">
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

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h2 className="text-base font-semibold text-slate-950">Active Cases</h2>
            </div>
            <div className="divide-y divide-slate-200">
              {investigations.map((inv) => {
                const rep = reports.find((r) => r.id === inv.fraudReportId);
                return (
                  <button
                    key={inv.id}
                    type="button"
                    onClick={() => setSelectedInvId(inv.id)}
                    className={`w-full text-left p-4 hover:bg-slate-50 ${
                      activeInv?.id === inv.id ? 'bg-slate-100' : ''
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-slate-900">
                        {inv.id}
                      </span>
                      <StatusBadge status={inv.status} />
                    </div>
                    <p className="text-xs text-slate-600 mt-1">
                      {rep ? rep.category.replace(/_/g, ' ') : inv.fraudReportId}
                    </p>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="lg:col-span-7 space-y-6">
            {activeInv && (
              <>
                <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="text-base font-semibold text-slate-950">Case {activeInv.id}</h2>
                    <StatusBadge status={activeInv.status} />
                  </div>
                  {activeReport && (
                    <p className="text-sm text-slate-700 bg-slate-50 p-3 rounded-lg border border-slate-200">
                      {activeReport.description}
                    </p>
                  )}
                  <p className="text-xs text-slate-600">
                    Current Findings: {activeInv.findings || 'None recorded yet.'}
                  </p>

                  <form
                    onSubmit={handleUpdateInvestigation}
                    className="space-y-3 pt-3 border-t border-slate-200"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label
                          htmlFor="inv-status"
                          className="block text-xs font-medium text-slate-700 mb-1"
                        >
                          Workflow Stage
                        </label>
                        <select
                          id="inv-status"
                          value={status}
                          onChange={(e) => setStatus(e.target.value as typeof status)}
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                        >
                          <option value="UNDER_INVESTIGATION">Under Investigation</option>
                          <option value="EVIDENCE_REQUESTED">Evidence Requested</option>
                          <option value="DECISION_PENDING">Decision Pending</option>
                          <option value="RESOLVED">Resolved</option>
                        </select>
                      </div>
                    </div>
                    <div>
                      <label
                        htmlFor="inv-findings"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        Investigation Findings Note
                      </label>
                      <textarea
                        id="inv-findings"
                        rows={2}
                        required
                        value={findings}
                        onChange={(e) => setFindings(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                    <button
                      type="submit"
                      className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800"
                    >
                      Save Case Status
                    </button>
                  </form>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
                  <h3 className="text-base font-semibold text-slate-950">
                    Verified Evidence Ledger
                  </h3>
                  {activeEvidence.map((ev) => (
                    <div
                      key={ev.id}
                      className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs"
                    >
                      <p className="font-semibold text-slate-900">
                        {ev.evidenceType} · <span className="font-mono">{ev.id}</span>
                      </p>
                      <p className="text-slate-700 mt-1">{ev.summary}</p>
                    </div>
                  ))}

                  <form
                    onSubmit={handleAddEvidence}
                    className="space-y-3 pt-3 border-t border-slate-200"
                  >
                    <div>
                      <label
                        htmlFor="ev-type"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        Evidence Type
                      </label>
                      <input
                        id="ev-type"
                        required
                        value={evType}
                        onChange={(e) => setEvType(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="ev-sum"
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        Verified Evidence Summary
                      </label>
                      <textarea
                        id="ev-sum"
                        rows={2}
                        required
                        value={evSummary}
                        onChange={(e) => setEvSummary(e.target.value)}
                        placeholder="Signed employer confirmation denying issuance of offer..."
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                    <button
                      type="submit"
                      className="px-4 py-2 text-xs font-semibold text-white bg-emerald-800 rounded-lg hover:bg-emerald-700"
                    >
                      Attach Verified Evidence
                    </button>
                  </form>
                </div>
              </>
            )}
          </section>
        </div>
      </div>
    </AppShell>
  );
}
