import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '../components/AppShell';
import { StatusBadge } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import type { Organization } from '../shared/types';

export function OrganizationVerificationPage() {
  const { profile } = useAuth();
  const [orgs, setOrgs] = useState<Organization[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [domain, setDomain] = useState('');
  const [regNumber, setRegNumber] = useState('');
  const [industry, setIndustry] = useState('');
  const [hq, setHq] = useState('');
  const [docSummary, setDocSummary] = useState('');

  const loadOrgs = useCallback(async () => {
    setError(null);
    try {
      const res = await apiFetch<{ organizations: Organization[] }>('/api/organizations');
      setOrgs(res.organizations);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load organizations.');
    }
  }, []);

  useEffect(() => {
    setMessage(null);
    void loadOrgs();
  }, [loadOrgs, profile?.uid]);

  const handleSubmitOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      await apiFetch<{ organization: Organization }>('/api/organizations', {
        method: 'POST',
        body: JSON.stringify({
          name,
          domain,
          registrationNumber: regNumber,
          industry,
          headquarters: hq,
          verificationDocSummary: docSummary,
        }),
      });
      setName('');
      setDomain('');
      setRegNumber('');
      setIndustry('');
      setHq('');
      setDocSummary('');
      setMessage('Organization verification package submitted for Platform Admin review.');
      await loadOrgs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Submission failed.');
    }
  };

  const handleVerifyOrg = async (
    orgId: string,
    decision: 'VERIFIED' | 'REJECTED' | 'SUSPENDED',
  ) => {
    setError(null);
    setMessage(null);
    try {
      await apiFetch<{ organization: Organization }>(`/api/organizations/${orgId}/verify`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      setMessage(`Organization ${orgId} updated to ${decision}.`);
      await loadOrgs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Decision failed.');
    }
  };

  return (
    <AppShell title="Organization Verification" breadcrumb="Organizations / Verification Workflow">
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

        {(profile?.role === 'COMPANY_ADMIN' || profile?.role === 'PLATFORM_ADMIN') && (
          <section className="bg-white border border-slate-200 rounded-xl p-6">
            <h2 className="text-base font-semibold text-slate-950 mb-4">
              Submit Organization Verification Documents
            </h2>
            <form onSubmit={handleSubmitOrg} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="org-v-name"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Legal Entity Name
                </label>
                <input
                  id="org-v-name"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label
                  htmlFor="org-v-domain"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Official Corporate Domain
                </label>
                <input
                  id="org-v-domain"
                  required
                  value={domain}
                  onChange={(e) => setDomain(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label
                  htmlFor="org-v-reg"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Corporate Registration Number
                </label>
                <input
                  id="org-v-reg"
                  required
                  value={regNumber}
                  onChange={(e) => setRegNumber(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label
                  htmlFor="org-v-ind"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Industry & Headquarters
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    id="org-v-ind"
                    required
                    placeholder="Industry"
                    value={industry}
                    onChange={(e) => setIndustry(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                  <input
                    aria-label="Headquarters"
                    required
                    placeholder="City, Country"
                    value={hq}
                    onChange={(e) => setHq(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div className="sm:col-span-2">
                <label
                  htmlFor="org-v-doc"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Verification Evidence Summary (Registry Extract / Domain Attestation)
                </label>
                <textarea
                  id="org-v-doc"
                  rows={2}
                  required
                  value={docSummary}
                  onChange={(e) => setDocSummary(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="sm:col-span-2">
                <button
                  type="submit"
                  className="px-5 py-2 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800"
                >
                  Submit for Verification
                </button>
              </div>
            </form>
          </section>
        )}

        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200">
            <h2 className="text-base font-semibold text-slate-950">Registered Organizations</h2>
          </div>
          <div className="divide-y divide-slate-200">
            {orgs.map((org) => (
              <div
                key={org.id}
                className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
              >
                <div>
                  <div className="flex items-center gap-2.5">
                    <h3 className="text-sm font-semibold text-slate-950">{org.name}</h3>
                    <StatusBadge status={org.verificationStatus} />
                  </div>
                  <p className="text-xs text-slate-600 mt-1">
                    {org.domain} · Reg: {org.registrationNumber || 'N/A'} ·{' '}
                    {org.headquarters || 'Global'}
                  </p>
                  {org.verificationDocSummary && (
                    <p className="text-xs text-slate-500 mt-1">{org.verificationDocSummary}</p>
                  )}
                </div>

                {profile?.role === 'PLATFORM_ADMIN' && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleVerifyOrg(org.id, 'VERIFIED')}
                      className="px-3 py-1.5 text-xs font-semibold text-white bg-emerald-800 rounded-lg hover:bg-emerald-700"
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleVerifyOrg(org.id, 'REJECTED')}
                      className="px-3 py-1.5 text-xs font-semibold text-red-800 border border-red-200 bg-red-50 rounded-lg hover:bg-red-100"
                    >
                      Reject
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      </div>
    </AppShell>
  );
}
