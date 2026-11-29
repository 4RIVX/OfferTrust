import { Link } from 'react-router-dom';
import { ShieldAlert } from 'lucide-react';
import { useOptionalAuth } from '../context/AuthContext';
import type { UserRole } from '../shared/types';

const ROLE_HOME: Record<UserRole, string> = {
  CANDIDATE: '/dashboard/candidate',
  HR: '/dashboard/hr',
  COMPANY_ADMIN: '/dashboard/company',
  PLACEMENT_COORDINATOR: '/dashboard/coordinator',
  PLATFORM_ADMIN: '/dashboard/admin',
};

export function UnauthorizedPage() {
  const auth = useOptionalAuth();
  const profile = auth?.profile ?? null;
  const dashboardPath = profile ? ROLE_HOME[profile.role] : '/';

  return (
    <main className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-8 text-center">
        <ShieldAlert className="w-10 h-10 text-red-700 mx-auto mb-4" aria-hidden="true" />
        <h1 className="text-xl font-bold text-slate-950 mb-2">Access Denied</h1>
        <p className="text-sm text-slate-600 mb-6">
          Your account role does not hold permission to view this section. All authorization
          boundaries are verified server-side.
        </p>
        <div className="flex items-center justify-center gap-3">
          <Link
            to={dashboardPath}
            className="px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800"
          >
            {profile ? 'Go to My Dashboard' : 'Return Home'}
          </Link>
          <Link
            to="/login"
            className="px-4 py-2 text-sm font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-100"
          >
            Switch Account
          </Link>
        </div>
      </div>
    </main>
  );
}
