import { useState } from 'react';
import { RotateCcw, ShieldCheck } from 'lucide-react';
import { AppShell } from '../components/AppShell';
import { useAuth } from '../context/AuthContext';

export function SettingsPage() {
  const { profile, isDemo, resetDemoWorkspace } = useAuth();
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleReset = async () => {
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      await resetDemoWorkspace();
      setMessage('Isolated synthetic demonstration workspace reset to initial state.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reset demonstration workspace.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppShell title="Settings & Security Posture" breadcrumb="Account / Settings">
      <div className="max-w-3xl space-y-6">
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
            id="settings-error"
            role="alert"
            className="p-4 text-sm text-red-800 bg-red-50 border border-red-200 rounded-xl"
          >
            {error}
          </div>
        )}

        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-emerald-700" aria-hidden="true" />
            <h2 className="text-base font-semibold text-slate-950">
              Session & Authorization Context
            </h2>
          </div>
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
            <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
              <dt className="text-xs text-slate-500">Account UID</dt>
              <dd className="font-mono text-xs text-slate-900 mt-1">{profile?.uid}</dd>
            </div>
            <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
              <dt className="text-xs text-slate-500">Server-Validated Role</dt>
              <dd className="font-mono text-xs text-slate-900 mt-1">{profile?.role}</dd>
            </div>
            <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
              <dt className="text-xs text-slate-500">Onboarding Status</dt>
              <dd className="font-mono text-xs text-slate-900 mt-1">{profile?.onboardingState}</dd>
            </div>
            <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
              <dt className="text-xs text-slate-500">Environment Isolation</dt>
              <dd className="font-mono text-xs text-slate-900 mt-1">
                {isDemo ? 'Synthetic Demo Sandbox' : 'Production Firebase Auth'}
              </dd>
            </div>
          </dl>
        </section>

        {isDemo && (
          <section className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-950">Reset Demonstration Data</h2>
              <p className="text-sm text-slate-600 mt-1">
                Restore synthetic demo offers, consent requests, fraud reports, and blacklist
                records to baseline state without touching real user data.
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              aria-describedby={error ? 'settings-error' : undefined}
              onClick={() => void handleReset()}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-slate-900 border border-slate-300 rounded-lg hover:bg-slate-100 disabled:opacity-60 shrink-0"
            >
              <RotateCcw className="w-4 h-4" aria-hidden="true" />
              {busy ? 'Resetting...' : 'Reset Demo Sandbox'}
            </button>
          </section>
        )}
      </div>
    </AppShell>
  );
}
