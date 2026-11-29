import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Building2, Plus, UserPlus } from 'lucide-react';
import { AppShell } from '../components/AppShell';
import { StatusBadge } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import {
  syncOfferToFirestore,
  syncOrgMemberToFirestore,
  syncVerificationRequestToFirestore,
  updateFirestoreFields,
} from '../lib/firestoreSync';
import { validateCompensationBreakdown } from '../shared/domain';
import type {
  Offer,
  Organization,
  OrganizationMember,
  VerificationRequest,
} from '../shared/types';

export function CompanyDashboardPage() {
  const { profile, isDemo } = useAuth();
  const [orgs, setOrgs] = useState<Organization[]>([]);
  const [members, setMembers] = useState<OrganizationMember[]>([]);
  const [offers, setOffers] = useState<Offer[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  // Add HR Member form state
  const [hrName, setHrName] = useState('');
  const [hrEmail, setHrEmail] = useState('');
  const [canVerifyOffers, setCanVerifyOffers] = useState(true);
  const [canIssueOffers, setCanIssueOffers] = useState(true);

  // Issue Official Offer form state
  const [candidateName, setCandidateName] = useState('');
  const [jobTitle, setJobTitle] = useState('');
  const [jobLocation, setJobLocation] = useState('');
  const [annualCtc, setAnnualCtc] = useState(175000);
  const [fixedComp, setFixedComp] = useState(150000);
  const [varComp, setVarComp] = useState(25000);
  const [ackDiscrepancy, setAckDiscrepancy] = useState(false);
  const [extCode, setExtCode] = useState(`OFR-2026-${Math.floor(1000 + Math.random() * 8999)}`);

  const compCheck = validateCompensationBreakdown(
    Number(annualCtc || 0),
    Number(fixedComp || 0),
    Number(varComp || 0),
  );

  const loadData = useCallback(async () => {
    setError(null);
    try {
      const [orgRes, memRes, offRes] = await Promise.all([
        apiFetch<{ organizations: Organization[] }>('/api/organizations'),
        apiFetch<{ members: OrganizationMember[] }>('/api/organizations/members'),
        apiFetch<{ offers: Offer[] }>('/api/offers'),
      ]);
      setOrgs(orgRes.organizations);
      setMembers(memRes.members);
      setOffers(offRes.offers);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load company workspace.');
    }
  }, [profile?.uid]);

  useEffect(() => {
    setMessage(null);
    void loadData();
  }, [loadData]);

  const myOrg = orgs.find((o) => o.id === profile?.organizationId) || orgs[0];
  const isOrgVerified = Boolean(myOrg && myOrg.verificationStatus === 'VERIFIED');

  const handleAddHr = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      const res = await apiFetch<{ member: OrganizationMember }>('/api/organizations/members', {
        method: 'POST',
        body: JSON.stringify({
          displayName: hrName,
          userEmail: hrEmail,
          memberRole: 'HR',
          canVerifyOffers,
          canIssueOffers,
        }),
      });
      if (!isDemo && res.member) {
        await syncOrgMemberToFirestore(res.member);
      }
      setHrName('');
      setHrEmail('');
      setMessage('Authorized HR member added to organization.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add HR employee.');
    }
  };

  const handleToggleMemberStatus = async (member: OrganizationMember) => {
    setError(null);
    try {
      const res = await apiFetch<{ member: OrganizationMember }>(
        `/api/organizations/members/${member.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            status: member.status === 'ACTIVE' ? 'REVOKED' : 'ACTIVE',
          }),
        },
      );
      if (!isDemo && res.member) {
        await updateFirestoreFields('organizationMembers', member.id, {
          status: res.member.status,
          updatedAt: res.member.updatedAt,
        });
      }
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update member.');
    }
  };

  const handleIssueOffer = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      const res = await apiFetch<{
        offer: Offer;
        verificationRequest?: VerificationRequest;
      }>('/api/offers', {
        method: 'POST',
        body: JSON.stringify({
          companyName: myOrg?.name || 'Verified Company',
          organizationId: myOrg?.id,
          candidateName,
          jobTitle,
          jobLocation,
          annualCtc: Number(annualCtc),
          fixedCompensation: Number(fixedComp),
          variableCompensation: Number(varComp),
          joiningDate: '2027-02-01',
          expiryDate: '2026-12-31',
          externalOfferCode: extCode,
          acknowledgeDiscrepancy: ackDiscrepancy,
        }),
      });
      if (!isDemo) {
        await syncOfferToFirestore(res.offer);
        if (res.verificationRequest) {
          await syncVerificationRequestToFirestore(res.verificationRequest);
        }
      }
      setCandidateName('');
      setJobTitle('');
      setJobLocation('');
      setAckDiscrepancy(false);
      setExtCode(`OFR-2026-${Math.floor(1000 + Math.random() * 8999)}`);
      setMessage(`Official offer ${res.offer.internalOfferId} issued.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to issue offer.');
    }
  };

  return (
    <AppShell title="Company Administration" breadcrumb="Organization / Governance & Issuance">
      <div className="space-y-6">
        {message && (
          <div role="status" className="p-4 text-sm text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-xl">
            {message}
          </div>
        )}
        {error && (
          <div role="alert" className="p-4 text-sm text-red-800 bg-red-50 border border-red-200 rounded-xl">
            {error}
          </div>
        )}

        {myOrg && !isOrgVerified && (
          <div role="status" className="p-4 text-sm text-amber-900 bg-amber-50 border border-amber-200 rounded-xl">
            Organization verification status is <strong>{myOrg.verificationStatus}</strong>. Official
            offer issuance and verification actions unlock once a Platform Administrator approves
            your organization verification package.
          </div>
        )}

        {/* Company Status */}
        <section className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <Building2 className="w-6 h-6 text-slate-900 shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <div className="flex items-center gap-2.5">
                <h2 className="text-lg font-bold text-slate-950">
                  {myOrg?.name || 'Organization Setup Required'}
                </h2>
                {myOrg && <StatusBadge status={myOrg.verificationStatus} />}
              </div>
              <p className="text-sm text-slate-600 mt-0.5">
                {myOrg
                  ? `${myOrg.domain} · Reg #${myOrg.registrationNumber || 'Pending'} · ${myOrg.headquarters || ''}`
                  : 'Submit organization verification documents to unlock official offer issuance.'}
              </p>
            </div>
          </div>
          <Link
            to="/organization/verification"
            className="px-4 py-2 text-xs font-semibold text-slate-900 border border-slate-300 rounded-lg hover:bg-slate-100 whitespace-nowrap"
          >
            Organization Verification
          </Link>
        </section>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Issue Official Offer */}
          <section className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-6">
            <h2 className="text-base font-semibold text-slate-950 mb-4 flex items-center gap-2">
              <Plus className="w-4 h-4" aria-hidden="true" />
              Issue Official Company Offer
            </h2>
            <form onSubmit={handleIssueOffer} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="co-cand" className="block text-xs font-medium text-slate-700 mb-1">
                    Candidate Name
                  </label>
                  <input
                    id="co-cand"
                    required
                    value={candidateName}
                    onChange={(e) => setCandidateName(e.target.value)}
                    placeholder="Jordan Blake"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label htmlFor="co-code" className="block text-xs font-medium text-slate-700 mb-1">
                    Official Offer Code
                  </label>
                  <input
                    id="co-code"
                    required
                    value={extCode}
                    onChange={(e) => setExtCode(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="co-title" className="block text-xs font-medium text-slate-700 mb-1">
                    Job Title
                  </label>
                  <input
                    id="co-title"
                    required
                    value={jobTitle}
                    onChange={(e) => setJobTitle(e.target.value)}
                    placeholder="Principal Security Engineer"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label htmlFor="co-loc" className="block text-xs font-medium text-slate-700 mb-1">
                    Location
                  </label>
                  <input
                    id="co-loc"
                    required
                    value={jobLocation}
                    onChange={(e) => setJobLocation(e.target.value)}
                    placeholder="Seattle, WA"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="co-ctc" className="block text-xs font-medium text-slate-700 mb-1">
                    Annual CTC
                  </label>
                  <input
                    id="co-ctc"
                    type="number"
                    value={annualCtc}
                    onChange={(e) => setAnnualCtc(Number(e.target.value))}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="co-fix" className="block text-xs font-medium text-slate-700 mb-1">
                    Fixed
                  </label>
                  <input
                    id="co-fix"
                    type="number"
                    value={fixedComp}
                    onChange={(e) => setFixedComp(Number(e.target.value))}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="co-var" className="block text-xs font-medium text-slate-700 mb-1">
                    Variable
                  </label>
                  <input
                    id="co-var"
                    type="number"
                    value={varComp}
                    onChange={(e) => setVarComp(Number(e.target.value))}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono tabular-nums"
                  />
                </div>
              </div>
              {compCheck.hasDiscrepancyWarning && (
                <div role="alert" className="p-3 bg-amber-50 border border-amber-200 rounded-lg space-y-2">
                  <p className="text-xs font-medium text-amber-900">{compCheck.warningMessage}</p>
                  <label className="inline-flex items-center gap-2 text-xs text-amber-900">
                    <input
                      type="checkbox"
                      checked={ackDiscrepancy}
                      onChange={(e) => setAckDiscrepancy(e.target.checked)}
                    />
                    <span>Acknowledge compensation discrepancy</span>
                  </label>
                </div>
              )}
              <button
                type="submit"
                disabled={Boolean(myOrg && !isOrgVerified)}
                className="px-4 py-2 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50"
              >
                Issue Official Offer
              </button>
            </form>
          </section>

          {/* HR Employee Management */}
          <section className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <h2 className="text-base font-semibold text-slate-950 flex items-center gap-2">
              <UserPlus className="w-4 h-4" aria-hidden="true" />
              Authorized HR Personnel
            </h2>

            <form onSubmit={handleAddHr} className="grid grid-cols-1 sm:grid-cols-2 gap-3 pb-4 border-b border-slate-200">
              <div>
                <label htmlFor="hr-add-name" className="block text-xs font-medium text-slate-700 mb-1">
                  HR Name
                </label>
                <input
                  id="hr-add-name"
                  required
                  value={hrName}
                  onChange={(e) => setHrName(e.target.value)}
                  placeholder="Nadia Sterling"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="hr-add-email" className="block text-xs font-medium text-slate-700 mb-1">
                  Corporate Email
                </label>
                <input
                  id="hr-add-email"
                  type="email"
                  required
                  value={hrEmail}
                  onChange={(e) => setHrEmail(e.target.value)}
                  placeholder="nadia@acmecloud.demo"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-4 text-xs text-slate-700">
                  <label className="inline-flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={canVerifyOffers}
                      onChange={(e) => setCanVerifyOffers(e.target.checked)}
                    />
                    Can Verify Offers
                  </label>
                  <label className="inline-flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={canIssueOffers}
                      onChange={(e) => setCanIssueOffers(e.target.checked)}
                    />
                    Can Issue Offers
                  </label>
                </div>
                <button
                  type="submit"
                  className="px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800"
                >
                  Authorize HR
                </button>
              </div>
            </form>

            <div className="space-y-2.5 max-h-60 overflow-y-auto">
              {members.map((m) => (
                <div
                  key={m.id}
                  className="flex items-center justify-between gap-3 p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs"
                >
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900 truncate">
                      {m.userName || m.userUid} · {m.memberRole}
                    </p>
                    <p className="text-slate-500 truncate">
                      {m.userEmail} · Verify: {m.canVerifyOffers ? 'Yes' : 'No'} · Issue:{' '}
                      {m.canIssueOffers ? 'Yes' : 'No'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <StatusBadge status={m.status} />
                    <button
                      type="button"
                      onClick={() => void handleToggleMemberStatus(m)}
                      className="px-2.5 py-1 border border-slate-300 rounded bg-white hover:bg-slate-100"
                    >
                      {m.status === 'ACTIVE' ? 'Revoke' : 'Activate'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>

        {/* Organization Offer History */}
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200">
            <h2 className="text-base font-semibold text-slate-950">Organization Offer History</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                  <th className="py-3 px-4">Offer ID</th>
                  <th className="py-3 px-4">Candidate</th>
                  <th className="py-3 px-4">Role</th>
                  <th className="py-3 px-4">Lifecycle</th>
                  <th className="py-3 px-4">Verification</th>
                  <th className="py-3 px-4 text-right">Inspect</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {offers.map((offer) => (
                  <tr key={offer.id}>
                    <td className="py-3 px-4 font-mono text-xs">{offer.internalOfferId}</td>
                    <td className="py-3 px-4 font-medium">{offer.candidateName}</td>
                    <td className="py-3 px-4 text-slate-600">{offer.jobTitle}</td>
                    <td className="py-3 px-4">
                      <StatusBadge status={offer.offerStatus} />
                    </td>
                    <td className="py-3 px-4">
                      <StatusBadge status={offer.verificationStatus} />
                    </td>
                    <td className="py-3 px-4 text-right">
                      <Link to={`/offers/${offer.id}`} className="text-xs font-semibold text-slate-900 hover:underline">
                        Open
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </AppShell>
  );
}
