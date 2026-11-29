import React, { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  BarChart3,
  Bell,
  Building2,
  CheckSquare,
  FilePlus2,
  FileSearch,
  Gavel,
  LayoutDashboard,
  LockKeyhole,
  LogOut,
  Menu,
  Scale,
  Settings,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import type { UserRole } from '../shared/types';
import { OfferTrustAssistant } from './OfferTrustAssistant';

interface NavItem {
  label: string;
  to: string;
  icon: typeof LayoutDashboard;
  roles: UserRole[];
}

const NAV_ITEMS: NavItem[] = [
  {
    label: 'Candidate Dashboard',
    to: '/dashboard/candidate',
    icon: LayoutDashboard,
    roles: ['CANDIDATE'],
  },
  {
    label: 'Upload Offer',
    to: '/offers/upload',
    icon: FilePlus2,
    roles: ['CANDIDATE'],
  },
  {
    label: 'HR Workspace',
    to: '/dashboard/hr',
    icon: CheckSquare,
    roles: ['HR'],
  },
  {
    label: 'Company Workspace',
    to: '/dashboard/company',
    icon: Building2,
    roles: ['COMPANY_ADMIN'],
  },
  {
    label: 'Org Verification',
    to: '/organization/verification',
    icon: ShieldCheck,
    roles: ['COMPANY_ADMIN', 'PLATFORM_ADMIN'],
  },
  {
    label: 'Placement Overview',
    to: '/dashboard/coordinator',
    icon: UserCheck,
    roles: ['PLACEMENT_COORDINATOR'],
  },
  {
    label: 'Admin Governance',
    to: '/dashboard/admin',
    icon: ShieldCheck,
    roles: ['PLATFORM_ADMIN'],
  },
  {
    label: 'Compensation Consent',
    to: '/consent',
    icon: LockKeyhole,
    roles: ['CANDIDATE', 'HR', 'COMPANY_ADMIN', 'PLATFORM_ADMIN'],
  },
  {
    label: 'Fraud Reports',
    to: '/fraud',
    icon: ShieldAlert,
    roles: ['CANDIDATE', 'HR', 'COMPANY_ADMIN', 'PLACEMENT_COORDINATOR', 'PLATFORM_ADMIN'],
  },
  {
    label: 'Investigations',
    to: '/investigations',
    icon: FileSearch,
    roles: ['PLATFORM_ADMIN'],
  },
  {
    label: 'Blacklist Governance',
    to: '/blacklist',
    icon: Gavel,
    roles: ['PLATFORM_ADMIN'],
  },
  {
    label: 'Appeals',
    to: '/appeals',
    icon: Scale,
    roles: ['CANDIDATE', 'HR', 'COMPANY_ADMIN', 'PLATFORM_ADMIN'],
  },
  {
    label: 'Analytics',
    to: '/analytics',
    icon: BarChart3,
    roles: ['CANDIDATE', 'HR', 'COMPANY_ADMIN', 'PLACEMENT_COORDINATOR', 'PLATFORM_ADMIN'],
  },
  {
    label: 'Notifications',
    to: '/notifications',
    icon: Bell,
    roles: ['CANDIDATE', 'HR', 'COMPANY_ADMIN', 'PLACEMENT_COORDINATOR', 'PLATFORM_ADMIN'],
  },
  {
    label: 'Profile',
    to: '/profile',
    icon: UserCheck,
    roles: ['CANDIDATE', 'HR', 'COMPANY_ADMIN', 'PLACEMENT_COORDINATOR', 'PLATFORM_ADMIN'],
  },
  {
    label: 'Settings',
    to: '/settings',
    icon: Settings,
    roles: ['CANDIDATE', 'HR', 'COMPANY_ADMIN', 'PLACEMENT_COORDINATOR', 'PLATFORM_ADMIN'],
  },
];

export function AppShell({
  title,
  breadcrumb,
  actions,
  children,
}: {
  title: string;
  breadcrumb?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  const { profile, isDemo, demoPersonas, loginDemoPersona, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [switchingDemo, setSwitchingDemo] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);

  const visibleNav = profile ? NAV_ITEMS.filter((item) => item.roles.includes(profile.role)) : [];

  const handleDemoSwitch = async (uid: string) => {
    setSwitchError(null);
    setSwitchingDemo(true);
    try {
      await loginDemoPersona(uid);
    } catch (err) {
      setSwitchError(err instanceof Error ? err.message : 'Unable to switch demo account.');
    } finally {
      setSwitchingDemo(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col lg:flex-row">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:text-slate-900 focus:shadow-lg"
      >
        Skip to main content
      </a>
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 bg-slate-950 text-slate-100 shrink-0 border-r border-slate-800">
        <div className="px-6 py-5 border-b border-slate-800">
          <Link to="/" className="text-lg font-bold tracking-tight text-white whitespace-nowrap">
            OfferTrust
          </Link>
        </div>

        <nav
          className="flex-1 px-3 py-4 space-y-1 overflow-y-auto"
          aria-label="Workspace navigation"
        >
          {visibleNav.map((item) => {
            const active = location.pathname === item.to;
            const Icon = item.icon;
            return (
              <Link
                key={item.to}
                to={item.to}
                className={`flex items-center gap-3 px-3 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-300 hover:bg-slate-900 hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-800 space-y-3">
          {isDemo && demoPersonas.length > 0 && (
            <div>
              <label
                htmlFor="sidebar-demo-role"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Switch Demo Account
              </label>
              <select
                id="sidebar-demo-role"
                value={profile?.uid || ''}
                disabled={switchingDemo}
                onChange={(e) => void handleDemoSwitch(e.target.value)}
                className="w-full px-2.5 py-2 text-xs bg-slate-900 text-slate-100 border border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500 disabled:opacity-60"
              >
                {demoPersonas.map((p) => (
                  <option key={p.uid} value={p.uid}>
                    {p.displayName} ({p.role.replace(/_/g, ' ')})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            <div className="min-w-0">
              <p className="text-sm font-medium text-white truncate">{profile?.displayName}</p>
              <p className="text-xs text-slate-300 truncate">{profile?.role.replace(/_/g, ' ')}</p>
            </div>
            <button
              type="button"
              onClick={() => {
                void logout().then(() => navigate('/login'));
              }}
              aria-label="Sign out"
              className="p-2 text-slate-300 hover:text-white hover:bg-slate-800 rounded-lg transition-colors"
            >
              <LogOut className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/60"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative w-72 max-w-[85vw] bg-slate-950 text-slate-100 flex flex-col h-full z-10">
            <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
              <Link
                to="/"
                onClick={() => setMobileMenuOpen(false)}
                className="text-lg font-bold text-white"
              >
                OfferTrust
              </Link>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation menu"
                className="p-2 text-slate-300 hover:text-white rounded-lg"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1 overflow-y-auto" aria-label="Mobile navigation">
              {visibleNav.map((item) => {
                const active = location.pathname === item.to;
                const Icon = item.icon;
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    onClick={() => setMobileMenuOpen(false)}
                    className={`flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg ${
                      active ? 'bg-slate-800 text-white' : 'text-slate-300 hover:bg-slate-900'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </nav>
            <div className="p-4 border-t border-slate-800 space-y-3">
              {isDemo && demoPersonas.length > 0 && (
                <div>
                  <label
                    htmlFor="mobile-demo-role"
                    className="block text-xs font-medium text-slate-300 mb-1.5"
                  >
                    Switch Demo Account
                  </label>
                  <select
                    id="mobile-demo-role"
                    value={profile?.uid || ''}
                    disabled={switchingDemo}
                    onChange={(e) => {
                      setMobileMenuOpen(false);
                      void handleDemoSwitch(e.target.value);
                    }}
                    className="w-full px-2.5 py-2 text-xs bg-slate-900 text-slate-100 border border-slate-700 rounded-lg disabled:opacity-60"
                  >
                    {demoPersonas.map((p) => (
                      <option key={p.uid} value={p.uid}>
                        {p.displayName} ({p.role.replace(/_/g, ' ')})
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  void logout().then(() => navigate('/login'));
                }}
                className="w-full flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium bg-slate-800 text-white rounded-lg"
              >
                <LogOut className="w-4 h-4" aria-hidden="true" />
                Sign Out
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="bg-white border-b border-slate-200 px-4 sm:px-8 py-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 text-slate-700 hover:bg-slate-100 rounded-lg"
            >
              <Menu className="w-5 h-5" aria-hidden="true" />
            </button>
            <div className="min-w-0">
              {breadcrumb && <p className="text-xs text-slate-500 truncate">{breadcrumb}</p>}
              <h1
                tabIndex={-1}
                className="text-lg sm:text-xl font-semibold text-slate-900 truncate"
              >
                {title}
              </h1>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            {actions}
            <OfferTrustAssistant />
            {isDemo && (
              <span className="hidden sm:inline-block text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded whitespace-nowrap">
                Isolated Demo Sandbox
              </span>
            )}
          </div>
        </header>

        <main id="main" tabIndex={-1} className="flex-1 p-4 sm:p-8 max-w-7xl w-full mx-auto">
          {switchError && (
            <div
              role="alert"
              className="mb-4 p-3 text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg"
            >
              {switchError}
            </div>
          )}
          {children}
        </main>
      </div>
    </div>
  );
}
