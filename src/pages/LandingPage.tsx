import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, CheckCircle2, FileCheck2, LockKeyhole, ShieldCheck } from 'lucide-react';
import heroImage from '../assets/images/hero-trust-architecture.webp';
import vaultImage from '../assets/images/verification-vault.webp';
import { useAuth } from '../context/AuthContext';
import type { UserRole } from '../shared/types';

export function LandingPage() {
  const { isAuthenticated, profile, loginDemoPersona, demoPersonas } = useAuth();
  const navigate = useNavigate();
  const [busyDemo, setBusyDemo] = useState(false);
  const [demoError, setDemoError] = useState<string | null>(null);

  const handleQuickDemo = async () => {
    setDemoError(null);
    const candidate = demoPersonas.find((p) => p.role === 'CANDIDATE');
    if (!candidate) {
      navigate('/login');
      return;
    }
    setBusyDemo(true);
    try {
      await loginDemoPersona(candidate.uid);
      navigate('/dashboard/candidate');
    } catch (err) {
      setDemoError(err instanceof Error ? err.message : 'Unable to launch demo session.');
    } finally {
      setBusyDemo(false);
    }
  };

  const roleHome: Record<UserRole, string> = {
    CANDIDATE: '/dashboard/candidate',
    HR: '/dashboard/hr',
    COMPANY_ADMIN: '/dashboard/company',
    PLACEMENT_COORDINATOR: '/dashboard/coordinator',
    PLATFORM_ADMIN: '/dashboard/admin',
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:text-slate-900 focus:shadow-lg"
      >
        Skip to main content
      </a>
      {/* Top Bar Contract: Brand wordmark — 4 concise links — 1 primary CTA */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-6 py-4 flex items-center justify-between gap-8">
          <Link
            to="/"
            className="text-xl font-bold tracking-tight text-slate-950 whitespace-nowrap shrink-0"
          >
            OfferTrust
          </Link>

          <nav
            className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600"
            aria-label="Primary navigation"
          >
            <a
              href="#verification"
              className="hover:text-slate-950 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Verification
            </a>
            <a
              href="#consent"
              className="hover:text-slate-950 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Consent Privacy
            </a>
            <a
              href="#governance"
              className="hover:text-slate-950 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Governance
            </a>
            <Link
              to="/login"
              className="hover:text-slate-950 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Sign In
            </Link>
          </nav>

          <div className="shrink-0">
            {isAuthenticated && profile ? (
              <Link
                to={roleHome[profile.role]}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                Open Workspace
              </Link>
            ) : (
              <button
                type="button"
                disabled={busyDemo}
                onClick={() => void handleQuickDemo()}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
              >
                {busyDemo ? 'Launching...' : 'Launch Demo'}
              </button>
            )}
          </div>
        </div>
      </header>

      <main id="main" tabIndex={-1}>
        {/* Hero Split Section */}
        <section className="max-w-7xl mx-auto px-6 pt-12 pb-16 lg:pt-16 lg:pb-20">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
            <div className="lg:col-span-6 flex flex-col justify-center">
              <p className="text-sm font-medium text-emerald-800 mb-3">
                Verified Offers · Transparent Hiring · Trusted Recruitment
              </p>
              <h1
                className="font-bold tracking-tight text-slate-950 mb-5"
                style={{
                  fontSize: 'clamp(2.25rem, 4vw, 3.5rem)',
                  lineHeight: 1.08,
                  textWrap: 'balance',
                }}
              >
                Recruitment offer verification built on hash-based integrity checks and explicit
                consent.
              </h1>
              <p className="text-base sm:text-lg text-slate-600 leading-relaxed max-w-xl mb-8">
                OfferTrust connects candidates, employers, HR teams, and placement offices in one
                accountable ledger. Detect altered offer PDFs, prevent duplicate submissions, and
                keep compensation private until a candidate explicitly grants access.
              </p>

              <div className="flex flex-wrap items-center gap-4">
                <button
                  type="button"
                  disabled={busyDemo}
                  onClick={() => void handleQuickDemo()}
                  className="inline-flex items-center gap-2 px-6 py-3 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60 transition-colors whitespace-nowrap"
                >
                  {busyDemo ? 'Launching Demo...' : 'Explore Interactive Demo'}
                  <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </button>
                <Link
                  to="/login"
                  className="inline-flex items-center gap-2 px-6 py-3 text-sm font-semibold text-slate-900 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap"
                >
                  Sign In with Google
                </Link>
              </div>
              {demoError && (
                <div
                  role="alert"
                  className="mt-4 p-3 text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg"
                >
                  {demoError}
                </div>
              )}
            </div>

            <div className="lg:col-span-6">
              <div className="h-full min-h-[320px] rounded-xl overflow-hidden border border-slate-200 bg-slate-900 relative">
                <img
                  src={heroImage}
                  alt="Modern enterprise headquarters atrium representing institutional hiring trust"
                  referrerPolicy="no-referrer"
                  width={1376}
                  height={768}
                  loading="eager"
                  fetchPriority="high"
                  decoding="async"
                  className="w-full h-full object-cover"
                />
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-slate-950/85 via-slate-950/40 to-transparent p-6 text-white">
                  <p className="text-xs font-medium text-slate-200 mb-1">
                    Institutional Trust Architecture
                  </p>
                  <p className="text-sm font-semibold">
                    Private PDF vaults · SHA-256 integrity checks · Role-isolated APIs
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Full-width 4-column capability strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-12">
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs font-medium text-slate-500 mb-1">01. Verification Pipeline</p>
              <p className="text-2xl font-bold text-slate-950 tabular-nums mb-1">5 Stages</p>
              <p className="text-sm text-slate-600">
                Magic-byte check, SHA-256 hash, AI extraction, org match, and human sign-off.
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs font-medium text-slate-500 mb-1">02. Document Vault</p>
              <p className="text-2xl font-bold text-slate-950 tabular-nums mb-1">
                Zero Public URLs
              </p>
              <p className="text-sm text-slate-600">
                Confidential PDFs stream strictly through authenticated server endpoints.
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs font-medium text-slate-500 mb-1">03. Compensation Privacy</p>
              <p className="text-2xl font-bold text-slate-950 tabular-nums mb-1">Consent-First</p>
              <p className="text-sm text-slate-600">
                Time-limited HR access grants with instant candidate revocation.
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs font-medium text-slate-500 mb-1">04. Fraud Governance</p>
              <p className="text-2xl font-bold text-slate-950 tabular-nums mb-1">Evidence-Led</p>
              <p className="text-sm text-slate-600">
                No automated blacklisting; every enforcement decision supports formal appeals.
              </p>
            </div>
          </div>
        </section>

        {/* Verification Engine Section */}
        <section id="verification" className="bg-white border-y border-slate-200 py-16">
          <div className="max-w-7xl mx-auto px-6 grid grid-cols-1 lg:grid-cols-12 gap-12 items-center">
            <div className="lg:col-span-5">
              <div className="rounded-xl overflow-hidden border border-slate-200 bg-slate-100 aspect-[4/3]">
                <img
                  src={vaultImage}
                  alt="Recruitment offer document undergoing integrity verification in a secure vault"
                  referrerPolicy="no-referrer"
                  width={1200}
                  height={896}
                  loading="lazy"
                  decoding="async"
                  className="w-full h-full object-cover"
                />
              </div>
            </div>

            <div className="lg:col-span-7 space-y-6">
              <div>
                <p className="text-sm font-medium text-slate-500 mb-2">Offer Verification Engine</p>
                <h2 className="text-2xl sm:text-3xl font-bold text-slate-950 tracking-tight">
                  Multi-stage validation that separates AI assistance from verified proof
                </h2>
              </div>

              <div className="space-y-4">
                <div className="flex gap-4">
                  <FileCheck2
                    className="w-5 h-5 text-slate-900 shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                  <div>
                    <h3 className="text-base font-semibold text-slate-900">
                      01. Signature Validation and SHA-256 Fingerprinting
                    </h3>
                    <p className="text-sm text-slate-600">
                      Every upload validates real %PDF- magic bytes, enforces size boundaries,
                      computes a cryptographic SHA-256 digest, and detects exact or textually
                      similar submissions for human review.
                    </p>
                  </div>
                </div>

                <div className="flex gap-4">
                  <ShieldCheck
                    className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                  <div>
                    <h3 className="text-base font-semibold text-slate-900">
                      02. Server-Side Gemini Extraction and Organization Match
                    </h3>
                    <p className="text-sm text-slate-600">
                      Structured compensation, offer IDs, and anomaly warnings are extracted
                      server-side and schema-validated, then cross-checked by verified company HR
                      signatories.
                    </p>
                  </div>
                </div>

                <div className="flex gap-4">
                  <CheckCircle2
                    className="w-5 h-5 text-slate-900 shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                  <div>
                    <h3 className="text-base font-semibold text-slate-900">
                      03. Separate Offer Lifecycle and Verification Status
                    </h3>
                    <p className="text-sm text-slate-600">
                      Candidate acceptance status (Offered, Accepted, Declined, Withdrawn, Joined)
                      stays strictly independent from audit verification status.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Privacy & Governance */}
        <section id="consent" className="max-w-7xl mx-auto px-6 py-16">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
            <div className="bg-white border border-slate-200 rounded-xl p-8">
              <LockKeyhole className="w-6 h-6 text-slate-900 mb-4" aria-hidden="true" />
              <h2 className="text-xl font-bold text-slate-950 mb-2">
                Consent-Based Compensation Sharing
              </h2>
              <p className="text-sm text-slate-600 leading-relaxed mb-4">
                Candidate compensation figures remain redacted across HR lookups and public
                analytics by default. External HR teams must request time-limited access, which
                candidates can approve, reject, or revoke instantaneously.
              </p>
              <p className="text-xs text-slate-500">
                Server-side redaction · Expiry enforcement · Immediate revocation audit trail
              </p>
            </div>

            <div id="governance" className="bg-white border border-slate-200 rounded-xl p-8">
              <ShieldCheck className="w-6 h-6 text-slate-900 mb-4" aria-hidden="true" />
              <h2 className="text-xl font-bold text-slate-950 mb-2">
                Evidence-Based Fraud and Appeals Governance
              </h2>
              <p className="text-sm text-slate-600 leading-relaxed mb-4">
                Structured fraud reports open formal administrator investigations requiring verified
                supporting evidence before any enforcement decision. Blacklist records remain
                non-public and include a transparent appeals workflow.
              </p>
              <p className="text-xs text-slate-500">
                Append-only audit logs · Zero automated blacklisting · Formal appeals review
              </p>
            </div>
          </div>
        </section>
      </main>

      <footer className="bg-white border-t border-slate-200 py-8">
        <div className="max-w-7xl mx-auto px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
          <p>OfferTrust · Verified Offers. Transparent Hiring. Trusted Recruitment.</p>
          <div className="flex items-center gap-6">
            <Link to="/login" className="hover:text-slate-900">
              Sign In
            </Link>
            <a href="#verification" className="hover:text-slate-900">
              Verification Engine
            </a>
            <a href="#consent" className="hover:text-slate-900">
              Privacy Architecture
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
