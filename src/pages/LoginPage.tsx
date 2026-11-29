import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, KeyRound, ShieldCheck, UserCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import type { UserRole } from '../shared/types';

export function LoginPage() {
  const { loginWithGoogle, loginDemoPersona, demoPersonas } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [busyUid, setBusyUid] = useState<string | null>(null);

  const roleHome: Record<UserRole, string> = {
    CANDIDATE: '/dashboard/candidate',
    HR: '/dashboard/hr',
    COMPANY_ADMIN: '/dashboard/company',
    PLACEMENT_COORDINATOR: '/dashboard/coordinator',
    PLATFORM_ADMIN: '/dashboard/admin',
  };

  const handleGoogleLogin = async () => {
    setError(null);
    setBusyUid('google');
    try {
      const loggedProfile = await loginWithGoogle();
      navigate(loggedProfile ? roleHome[loggedProfile.role] : '/onboarding');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google sign-in could not be completed.');
    } finally {
      setBusyUid(null);
    }
  };

  const handleDemoLogin = async (uid: string) => {
    setError(null);
    setBusyUid(uid);
    try {
      const user = await loginDemoPersona(uid);
      navigate(roleHome[user.role]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start demo session.');
    } finally {
      setBusyUid(null);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="bg-white border-b border-slate-200 px-6 py-4 flex items-center justify-between">
        <Link to="/" className="text-lg font-bold tracking-tight text-slate-950">
          OfferTrust
        </Link>
        <Link to="/" className="text-sm font-medium text-slate-600 hover:text-slate-950">
          Back to Overview
        </Link>
      </header>

      <main className="flex-1 flex items-center justify-center p-6">
        <div className="max-w-4xl w-full grid grid-cols-1 lg:grid-cols-12 gap-8">
          {/* Production Google Authentication */}
          <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-8 flex flex-col justify-between">
            <div>
              <div className="flex items-center gap-2 text-slate-900 mb-3">
                <ShieldCheck className="w-5 h-5" aria-hidden="true" />
                <h1 className="text-xl font-bold">Sign in to OfferTrust</h1>
              </div>
              <p className="text-sm text-slate-600 leading-relaxed mb-6">
                Authenticate with your verified Google account to manage recruitment offers,
                organization verification, and compensation sharing consents in Cloud Firestore.
              </p>

              {error && (
                <div
                  id="login-error"
                  role="alert"
                  className="mb-4 p-3 text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg"
                >
                  {error}
                </div>
              )}

              <button
                type="button"
                disabled={busyUid !== null}
                aria-describedby={error ? 'login-error' : undefined}
                onClick={() => void handleGoogleLogin()}
                className="w-full inline-flex items-center justify-center gap-2.5 px-4 py-3 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60 transition-colors"
              >
                <KeyRound className="w-4 h-4" aria-hidden="true" />
                {busyUid === 'google' ? 'Signing in...' : 'Continue with Google'}
              </button>
            </div>

            <div className="mt-8 pt-6 border-t border-slate-200 text-xs text-slate-500 space-y-1.5">
              <p>New HR or Company Admin accounts begin in Verification Pending state.</p>
              <p>Roles are enforced strictly server-side on every protected API endpoint.</p>
            </div>
          </section>

          {/* Isolated Demonstration Sandbox */}
          <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-8">
            <div className="flex items-center gap-2 text-slate-900 mb-2">
              <UserCheck className="w-5 h-5" aria-hidden="true" />
              <h2 className="text-lg font-bold">Demonstration Environment</h2>
            </div>
            <p className="text-sm text-slate-600 mb-5">
              Sign in as a synthetic stakeholder persona to evaluate end-to-end workflows. Demo
              accounts remain strictly isolated from production user data and obey full RBAC
              authorization.
            </p>

            <div className="space-y-2.5">
              {demoPersonas.map((persona) => (
                <button
                  key={persona.uid}
                  type="button"
                  disabled={busyUid !== null}
                  aria-describedby={error ? 'login-error' : undefined}
                  onClick={() => void handleDemoLogin(persona.uid)}
                  className="w-full text-left p-3.5 border border-slate-200 rounded-lg hover:border-slate-400 hover:bg-slate-50 transition-colors flex items-center justify-between gap-4 disabled:opacity-60"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900 truncate">
                      {persona.displayName}
                    </p>
                    <p className="text-xs text-slate-500 truncate">
                      {persona.role.replace(/_/g, ' ')} · {persona.email}
                    </p>
                  </div>
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 shrink-0">
                    {busyUid === persona.uid ? 'Starting...' : 'Enter'}
                    <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </span>
                </button>
              ))}
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
