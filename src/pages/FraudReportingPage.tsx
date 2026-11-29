import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '../components/AppShell';
import { StatusBadge } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import type { FraudCategory, FraudReport } from '../shared/types';

export function FraudReportingPage() {
  const { profile, isDemo } = useAuth();
  const [reports, setReports] = useState<FraudReport[]>([]);
  const [category, setCategory] = useState<FraudCategory>('FAKE_OFFER_LETTER');
  const [relatedOfferId, setRelatedOfferId] = useState(isDemo ? 'offer_demo_3' : '');
  const [description, setDescription] = useState('');
  const [supportingEvidence, setSupportingEvidence] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadReports = useCallback(async () => {
    setError(null);
    try {
      const res = await apiFetch<{ reports: FraudReport[] }>('/api/fraud/reports');
      setReports(res.reports);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load fraud reports.');
    }
  }, []);

  useEffect(() => {
    setMessage(null);
    setRelatedOfferId(isDemo ? 'offer_demo_3' : '');
    void loadReports();
  }, [isDemo, loadReports, profile?.uid]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      const res = await apiFetch<{ report: FraudReport }>('/api/fraud/reports', {
        method: 'POST',
        body: JSON.stringify({
          category,
          relatedOfferId,
          description,
          supportingEvidence,
        }),
      });
      setDescription('');
      setSupportingEvidence('');
      setMessage(
        `Fraud report ${res.report.id} submitted and routed for administrator investigation.`,
      );
      await loadReports();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit fraud report.');
    }
  };

  return (
    <AppShell title="Fraud Reporting" breadcrumb="Trust & Safety / Submit Report">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="text-base font-semibold text-slate-950 mb-4">Submit Fraud Report</h2>
          <p className="text-xs text-slate-600 mb-4">
            Reports open an administrator investigation. OfferTrust never triggers automated
            blacklisting from unverified allegations.
          </p>

          {message && (
            <div
              role="status"
              className="mb-4 p-3 text-xs text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg"
            >
              {message}
            </div>
          )}
          {error && (
            <div
              role="alert"
              className="mb-4 p-3 text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg"
            >
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="fraud-cat" className="block text-xs font-medium text-slate-700 mb-1">
                Report Category
              </label>
              <select
                id="fraud-cat"
                value={category}
                onChange={(e) => setCategory(e.target.value as FraudCategory)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="FAKE_OFFER_LETTER">Fake Offer Letter</option>
                <option value="MODIFIED_COMPENSATION">Modified Compensation Details</option>
                <option value="IMPERSONATED_COMPANY">Impersonated Company</option>
                <option value="FAKE_HR_IDENTITY">Fake HR Identity</option>
                <option value="DUPLICATE_OFFER">Duplicate Offer</option>
                <option value="MISLEADING_INFORMATION">Misleading Recruitment Information</option>
                <option value="OTHER">Other</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="fraud-offer"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Related Offer ID
              </label>
              <input
                id="fraud-offer"
                required
                value={relatedOfferId}
                onChange={(e) => setRelatedOfferId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
              />
            </div>

            <div>
              <label htmlFor="fraud-desc" className="block text-xs font-medium text-slate-700 mb-1">
                Detailed Description
              </label>
              <textarea
                id="fraud-desc"
                rows={4}
                required
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Describe the discrepancy, sender domain, or forged offer indicators..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label htmlFor="fraud-ev" className="block text-xs font-medium text-slate-700 mb-1">
                Supporting Evidence Summary
              </label>
              <textarea
                id="fraud-ev"
                rows={2}
                value={supportingEvidence}
                onChange={(e) => setSupportingEvidence(e.target.value)}
                placeholder="Email headers, hash reference, or company HR confirmation note..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <button
              type="submit"
              className="w-full px-4 py-2.5 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800"
            >
              Submit Fraud Report
            </button>
          </form>
        </section>

        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-950">Submitted Fraud Reports</h2>
            <span className="text-xs text-slate-500 tabular-nums">{reports.length} cases</span>
          </div>
          <div className="divide-y divide-slate-200">
            {reports.length === 0 ? (
              <div className="p-8 text-sm text-slate-500">No fraud reports filed yet.</div>
            ) : (
              reports.map((r) => (
                <div key={r.id} className="p-5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-slate-950">
                      {r.category.replace(/_/g, ' ')}
                    </span>
                    <StatusBadge status={r.status} />
                  </div>
                  <p className="text-sm text-slate-700">{r.description}</p>
                  {r.supportingEvidence && (
                    <p className="text-xs text-slate-600 bg-slate-50 p-2.5 rounded border border-slate-200">
                      Evidence: {r.supportingEvidence}
                    </p>
                  )}
                  <p className="text-xs text-slate-500 font-mono tabular-nums">
                    Report: {r.id} · Offer: {r.relatedOfferId} ·{' '}
                    {new Date(r.createdAt).toLocaleString()}
                  </p>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </AppShell>
  );
}
