import React, { Suspense, useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AuthProvider, useAuth } from './context/AuthContext';
const AdminDashboardPage = React.lazy(() =>
  import('./pages/AdminDashboardPage').then((module) => ({ default: module.AdminDashboardPage })),
);
const AnalyticsPage = React.lazy(() =>
  import('./pages/AnalyticsPage').then((module) => ({ default: module.AnalyticsPage })),
);
const AppealsPage = React.lazy(() =>
  import('./pages/AppealsPage').then((module) => ({ default: module.AppealsPage })),
);
const BlacklistPage = React.lazy(() =>
  import('./pages/BlacklistPage').then((module) => ({ default: module.BlacklistPage })),
);
const CandidateDashboardPage = React.lazy(() =>
  import('./pages/CandidateDashboardPage').then((module) => ({
    default: module.CandidateDashboardPage,
  })),
);
const CandidateProfilePage = React.lazy(() =>
  import('./pages/CandidateProfilePage').then((module) => ({
    default: module.CandidateProfilePage,
  })),
);
const CompanyDashboardPage = React.lazy(() =>
  import('./pages/CompanyDashboardPage').then((module) => ({
    default: module.CompanyDashboardPage,
  })),
);
const ConsentRequestsPage = React.lazy(() =>
  import('./pages/ConsentRequestsPage').then((module) => ({ default: module.ConsentRequestsPage })),
);
const CoordinatorDashboardPage = React.lazy(() =>
  import('./pages/CoordinatorDashboardPage').then((module) => ({
    default: module.CoordinatorDashboardPage,
  })),
);
const FraudReportingPage = React.lazy(() =>
  import('./pages/FraudReportingPage').then((module) => ({ default: module.FraudReportingPage })),
);
const HrDashboardPage = React.lazy(() =>
  import('./pages/HrDashboardPage').then((module) => ({ default: module.HrDashboardPage })),
);
const InvestigationsPage = React.lazy(() =>
  import('./pages/InvestigationsPage').then((module) => ({ default: module.InvestigationsPage })),
);
const LandingPage = React.lazy(() =>
  import('./pages/LandingPage').then((module) => ({ default: module.LandingPage })),
);
const LoginPage = React.lazy(() =>
  import('./pages/LoginPage').then((module) => ({ default: module.LoginPage })),
);
const NotFoundPage = React.lazy(() =>
  import('./pages/NotFoundPage').then((module) => ({ default: module.NotFoundPage })),
);
const NotificationsPage = React.lazy(() =>
  import('./pages/NotificationsPage').then((module) => ({ default: module.NotificationsPage })),
);
const OfferDetailsPage = React.lazy(() =>
  import('./pages/OfferDetailsPage').then((module) => ({ default: module.OfferDetailsPage })),
);
const OnboardingPage = React.lazy(() =>
  import('./pages/OnboardingPage').then((module) => ({ default: module.OnboardingPage })),
);
const OrganizationVerificationPage = React.lazy(() =>
  import('./pages/OrganizationVerificationPage').then((module) => ({
    default: module.OrganizationVerificationPage,
  })),
);
const SettingsPage = React.lazy(() =>
  import('./pages/SettingsPage').then((module) => ({ default: module.SettingsPage })),
);
const UnauthorizedPage = React.lazy(() =>
  import('./pages/UnauthorizedPage').then((module) => ({ default: module.UnauthorizedPage })),
);
const UploadOfferPage = React.lazy(() =>
  import('./pages/UploadOfferPage').then((module) => ({ default: module.UploadOfferPage })),
);
import type { UserRole } from './shared/types';

function RoleRedirectBridge() {
  const { pendingRedirect, clearPendingRedirect } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    if (!pendingRedirect) return;
    if (location.pathname === pendingRedirect) {
      clearPendingRedirect();
    } else {
      navigate(pendingRedirect, { replace: true });
    }
  }, [pendingRedirect, location.pathname, clearPendingRedirect, navigate]);

  return null;
}

const ROUTE_TITLES: Record<string, string> = {
  '/': 'OfferTrust — Verified Offers. Transparent Hiring. Trusted Recruitment.',
  '/login': 'Sign In | OfferTrust',
  '/onboarding': 'Complete Your Profile | OfferTrust',
  '/unauthorized': 'Access Denied | OfferTrust',
  '/dashboard/candidate': 'Candidate Dashboard | OfferTrust',
  '/offers/upload': 'Upload Offer | OfferTrust',
  '/profile': 'Profile | OfferTrust',
  '/dashboard/hr': 'HR Workspace | OfferTrust',
  '/dashboard/company': 'Company Workspace | OfferTrust',
  '/organization/verification': 'Organization Verification | OfferTrust',
  '/dashboard/coordinator': 'Placement Overview | OfferTrust',
  '/consent': 'Compensation Consent | OfferTrust',
  '/fraud': 'Fraud Reports | OfferTrust',
  '/investigations': 'Investigations | OfferTrust',
  '/blacklist': 'Blacklist Governance | OfferTrust',
  '/appeals': 'Appeals | OfferTrust',
  '/analytics': 'Analytics | OfferTrust',
  '/dashboard/admin': 'Admin Dashboard | OfferTrust',
  '/notifications': 'Notifications | OfferTrust',
  '/settings': 'Settings | OfferTrust',
};

function RouteMetadata() {
  const { pathname } = useLocation();

  useEffect(() => {
    document.title =
      ROUTE_TITLES[pathname] ||
      (pathname.startsWith('/offers/')
        ? 'Offer Details | OfferTrust'
        : 'Page Not Found | OfferTrust');

    const focusHeading = () => {
      const heading = document.querySelector<HTMLElement>('header h1, #main h1, main h1');
      if (!heading) return false;
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
      return true;
    };

    if (focusHeading()) return;
    const observer = new MutationObserver(() => {
      if (focusHeading()) observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [pathname]);

  return null;
}

function ProtectedRoute({
  allowedRoles,
  children,
}: {
  allowedRoles?: UserRole[];
  children: React.ReactNode;
}) {
  const { loading, pendingRedirect, isAuthenticated, profile } = useAuth();

  if (loading || pendingRedirect) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-600">
        Verifying session...
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  if (!profile) {
    return <Navigate to="/onboarding" replace />;
  }

  if (allowedRoles && !allowedRoles.includes(profile.role)) {
    return <Navigate to="/unauthorized" replace />;
  }

  return <>{children}</>;
}

function RequireAuthOnly({ children }: { children: React.ReactNode }) {
  const { loading, isAuthenticated, profile } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-600">
        Verifying session...
      </div>
    );
  }
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  if (profile) {
    const roleHome: Record<UserRole, string> = {
      CANDIDATE: '/dashboard/candidate',
      HR: '/dashboard/hr',
      COMPANY_ADMIN: '/dashboard/company',
      PLACEMENT_COORDINATOR: '/dashboard/coordinator',
      PLATFORM_ADMIN: '/dashboard/admin',
    };
    return <Navigate to={roleHome[profile.role]} replace />;
  }
  return <>{children}</>;
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <BrowserRouter>
          <RoleRedirectBridge />
          <RouteMetadata />
          <Suspense
            fallback={
              <div
                role="status"
                className="min-h-screen flex items-center justify-center text-sm text-slate-600"
              >
                Loading page…
              </div>
            }
          >
            <Routes>
              <Route path="/" element={<LandingPage />} />
              <Route path="/login" element={<LoginPage />} />
              <Route
                path="/onboarding"
                element={
                  <RequireAuthOnly>
                    <OnboardingPage />
                  </RequireAuthOnly>
                }
              />
              <Route path="/unauthorized" element={<UnauthorizedPage />} />

              <Route
                path="/dashboard/candidate"
                element={
                  <ProtectedRoute allowedRoles={['CANDIDATE']}>
                    <CandidateDashboardPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/offers/upload"
                element={
                  <ProtectedRoute allowedRoles={['CANDIDATE']}>
                    <UploadOfferPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/offers/:id"
                element={
                  <ProtectedRoute>
                    <OfferDetailsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/profile"
                element={
                  <ProtectedRoute>
                    <CandidateProfilePage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/dashboard/hr"
                element={
                  <ProtectedRoute allowedRoles={['HR']}>
                    <HrDashboardPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/dashboard/company"
                element={
                  <ProtectedRoute allowedRoles={['COMPANY_ADMIN']}>
                    <CompanyDashboardPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/organization/verification"
                element={
                  <ProtectedRoute allowedRoles={['COMPANY_ADMIN', 'PLATFORM_ADMIN']}>
                    <OrganizationVerificationPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/dashboard/coordinator"
                element={
                  <ProtectedRoute allowedRoles={['PLACEMENT_COORDINATOR']}>
                    <CoordinatorDashboardPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/consent"
                element={
                  <ProtectedRoute
                    allowedRoles={['CANDIDATE', 'HR', 'COMPANY_ADMIN', 'PLATFORM_ADMIN']}
                  >
                    <ConsentRequestsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/fraud"
                element={
                  <ProtectedRoute>
                    <FraudReportingPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/investigations"
                element={
                  <ProtectedRoute allowedRoles={['PLATFORM_ADMIN']}>
                    <InvestigationsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/blacklist"
                element={
                  <ProtectedRoute allowedRoles={['PLATFORM_ADMIN']}>
                    <BlacklistPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/appeals"
                element={
                  <ProtectedRoute
                    allowedRoles={['CANDIDATE', 'HR', 'COMPANY_ADMIN', 'PLATFORM_ADMIN']}
                  >
                    <AppealsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/analytics"
                element={
                  <ProtectedRoute>
                    <AnalyticsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/dashboard/admin"
                element={
                  <ProtectedRoute allowedRoles={['PLATFORM_ADMIN']}>
                    <AdminDashboardPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/notifications"
                element={
                  <ProtectedRoute>
                    <NotificationsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/settings"
                element={
                  <ProtectedRoute>
                    <SettingsPage />
                  </ProtectedRoute>
                }
              />
              <Route path="*" element={<NotFoundPage />} />
            </Routes>
          </Suspense>
        </BrowserRouter>
      </AuthProvider>
    </ErrorBoundary>
  );
}
