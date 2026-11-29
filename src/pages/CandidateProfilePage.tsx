import { useEffect, useState } from 'react';
import { AppShell } from '../components/AppShell';
import { StatusBadge } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { updateFirestoreFields } from '../lib/firestoreSync';
import type { AuditLog, UserProfile } from '../shared/types';

export function CandidateProfilePage() {
  const { profile, isDemo, refreshProfile } = useAuth();
  const [displayName, setDisplayName] = useState(profile?.displayName || '');
  const [phone, setPhone] = useState(profile?.phone || '');
  const [location, setLocation] = useState(profile?.location || '');
  const [headline, setHeadline] = useState(profile?.headline || '');
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (profile) {
      setDisplayName(profile.displayName);
      setPhone(profile.phone || '');
      setLocation(profile.location || '');
      setHeadline(profile.headline || '');
    }
    let active = true;
    apiFetch<{ auditLogs: AuditLog[] }>('/api/audit-logs/me')
      .then((res) => {
        if (active) setAuditLogs(res.auditLogs);
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'Unable to load personal audit history.');
        }
      });
    return () => {
      active = false;
    };
  }, [profile]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSavedMessage(null);
    try {
      const updated = await apiFetch<{ profile: UserProfile }>('/api/candidates/me', {
        method: 'PATCH',
        body: JSON.stringify({ displayName, phone, location, headline }),
      });
      if (!isDemo && profile) {
        await updateFirestoreFields('users', profile.uid, {
          displayName: updated.profile.displayName,
          phone: updated.profile.phone ?? '',
          location: updated.profile.location ?? '',
          headline: updated.profile.headline ?? '',
          updatedAt: updated.profile.updatedAt,
        });
      }
      await refreshProfile();
      setSavedMessage('Profile updated successfully.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save profile.');
    }
  };

  return (
    <AppShell title="Profile & Account Integrity" breadcrumb="Account / Profile">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-base font-semibold text-slate-950">Stakeholder Profile</h2>
            <StatusBadge status={profile?.onboardingState || 'VERIFIED'} />
          </div>

          {savedMessage && (
            <div role="status" className="mb-4 p-3 text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg">
              {savedMessage}
            </div>
          )}
          {error && (
            <div role="alert" className="mb-4 p-3 text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg">
              {error}
            </div>
          )}

          <form onSubmit={handleSave} className="space-y-4">
            <div>
              <label htmlFor="prof-name" className="block text-sm font-medium text-slate-800 mb-1">
                Full Name
              </label>
              <input
                id="prof-name"
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label htmlFor="prof-email" className="block text-sm font-medium text-slate-800 mb-1">
                Verified Email (Read-only)
              </label>
              <input
                id="prof-email"
                type="email"
                value={profile?.email || ''}
                disabled
                className="w-full px-3.5 py-2 text-sm border border-slate-200 bg-slate-50 text-slate-500 rounded-lg"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="prof-phone" className="block text-sm font-medium text-slate-800 mb-1">
                  Phone
                </label>
                <input
                  id="prof-phone"
                  type="text"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="prof-loc" className="block text-sm font-medium text-slate-800 mb-1">
                  Location
                </label>
                <input
                  id="prof-loc"
                  type="text"
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            <div>
              <label htmlFor="prof-head" className="block text-sm font-medium text-slate-800 mb-1">
                Professional Headline
              </label>
              <input
                id="prof-head"
                type="text"
                value={headline}
                onChange={(e) => setHeadline(e.target.value)}
                className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <button
              type="submit"
              className="px-5 py-2.5 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800"
            >
              Save Profile Changes
            </button>
          </form>
        </section>

        <section className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="text-base font-semibold text-slate-950 mb-4">Personal Audit History</h2>
          {auditLogs.length === 0 ? (
            <p className="text-sm text-slate-500">No personal audit records available.</p>
          ) : (
            <div className="space-y-3 max-h-[480px] overflow-y-auto pr-1">
              {auditLogs.map((log) => (
                <div key={log.id} className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">{log.action}</span>
                    <span className="font-mono text-slate-500 tabular-nums">
                      {new Date(log.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <p className="text-slate-600 mt-1">{log.metadataSummary || log.targetEntity}</p>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </AppShell>
  );
}
