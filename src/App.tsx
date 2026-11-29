import React, { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AdminDashboardPage } from './pages/AdminDashboardPage';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { AppealsPage } from './pages/AppealsPage';
import { BlacklistPage } from './pages/BlacklistPage';
import { CandidateDashboardPage } from './pages/CandidateDashboardPage';
import { CandidateProfilePage } from './pages/CandidateProfilePage';
import { CompanyDashboardPage } from './pages/CompanyDashboardPage';
import { ConsentRequestsPage } from './pages/ConsentRequestsPage';
import { CoordinatorDashboardPage } from './pages/CoordinatorDashboardPage';
import { FraudReportingPage } from './pages/FraudReportingPage';
import { HrDashboardPage } from './pages/HrDashboardPage';
import { InvestigationsPage } from './pages/InvestigationsPage';
import { LandingPage } from './pages/LandingPage';
import { LoginPage } from './pages/LoginPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { NotificationsPage } from './pages/NotificationsPage';
import { OfferDetailsPage } from './pages/OfferDetailsPage';
import { OnboardingPage } from './pages/OnboardingPage';
import { OrganizationVerificationPage } from './pages/OrganizationVerificationPage';
import { SettingsPage } from './pages/SettingsPage';
import { UnauthorizedPage } from './pages/UnauthorizedPage';
import { UploadOfferPage } from './pages/UploadOfferPage';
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
                <ProtectedRoute allowedRoles={['CANDIDATE', 'HR', 'COMPANY_ADMIN', 'PLATFORM_ADMIN']}>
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
                <ProtectedRoute allowedRoles={['CANDIDATE', 'HR', 'COMPANY_ADMIN', 'PLATFORM_ADMIN']}>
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
        </BrowserRouter>
      </AuthProvider>
    </ErrorBoundary>
  );
}
