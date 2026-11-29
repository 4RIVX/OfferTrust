import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import {
  syncOrganizationToFirestore,
  syncOrgMemberToFirestore,
  syncUserProfileToFirestore,
} from '../lib/firestoreSync';
import { onboardingSchema } from '../shared/schemas';
import type { Organization, OrganizationMember, UserProfile, UserRole } from '../shared/types';

type OnboardingFormValues = z.infer<typeof onboardingSchema>;

export function OnboardingPage() {
  const { displayName, email, refreshProfile, logout } = useAuth();
  const navigate = useNavigate();
  const [serverError, setServerError] = useState<string | null>(null);

  const {
    register,
    watch,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<OnboardingFormValues>({
    resolver: zodResolver(onboardingSchema),
    defaultValues: {
      displayName: displayName || '',
      role: 'CANDIDATE',
      organizationName: '',
      organizationDomain: '',
      location: '',
      headline: '',
    },
  });

  const selectedRole = watch('role');
  const needsOrg = selectedRole === 'HR' || selectedRole === 'COMPANY_ADMIN';

  const onSubmit = async (values: OnboardingFormValues) => {
    setServerError(null);
    try {
      const res = await apiFetch<{
        profile: UserProfile;
        organization?: Organization | null;
        member?: OrganizationMember | null;
      }>('/api/auth/profile', {
        method: 'POST',
        body: JSON.stringify(values),
      });
      await syncUserProfileToFirestore(res.profile);
      if (res.organization) {
        await syncOrganizationToFirestore(res.organization);
      }
      if (res.member) {
        await syncOrgMemberToFirestore(res.member);
      }
      await refreshProfile();

      const roleHome: Record<UserRole, string> = {
        CANDIDATE: '/dashboard/candidate',
        HR: '/dashboard/hr',
        COMPANY_ADMIN: '/dashboard/company',
        PLACEMENT_COORDINATOR: '/dashboard/coordinator',
        PLATFORM_ADMIN: '/dashboard/admin',
      };
      navigate(roleHome[res.profile.role]);
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Unable to save onboarding profile.');
    }
  };

  return (
    <main className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="max-w-xl w-full bg-white border border-slate-200 rounded-xl p-8">
        <div className="flex items-center justify-between gap-4 mb-6">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-slate-900" aria-hidden="true" />
            <h1 className="text-xl font-bold text-slate-950">Complete Your OfferTrust Profile</h1>
          </div>
          <button
            type="button"
            onClick={() => void logout().then(() => navigate('/login'))}
            className="text-xs font-medium text-slate-600 hover:text-slate-950"
          >
            Sign Out
          </button>
        </div>

        <p className="text-sm text-slate-600 mb-6">
          Signed in as <span className="font-medium text-slate-900">{email}</span>. Select your
          stakeholder role. HR and Company Administrator accounts require administrative
          organization verification before issuing or verifying offers.
        </p>

        {serverError && (
          <div role="alert" className="mb-4 p-3 text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg">
            {serverError}
          </div>
        )}

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          <div>
            <label htmlFor="onb-name" className="block text-sm font-medium text-slate-800 mb-1">
              Full Name
            </label>
            <input
              id="onb-name"
              type="text"
              {...register('displayName')}
              className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
            />
            {errors.displayName && (
              <p className="text-xs text-red-700 mt-1">{errors.displayName.message}</p>
            )}
          </div>

          <div>
            <label htmlFor="onb-role" className="block text-sm font-medium text-slate-800 mb-1">
              Account Role
            </label>
            <select
              id="onb-role"
              {...register('role')}
              className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-slate-900"
            >
              <option value="CANDIDATE">Candidate</option>
              <option value="HR">HR Professional (Requires Verification)</option>
              <option value="COMPANY_ADMIN">Company Administrator (Requires Verification)</option>
              <option value="PLACEMENT_COORDINATOR">Placement Coordinator (Requires Verification)</option>
            </select>
          </div>

          {needsOrg && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 bg-slate-50 border border-slate-200 rounded-lg">
              <div>
                <label htmlFor="onb-org" className="block text-xs font-medium text-slate-800 mb-1">
                  Organization Name
                </label>
                <input
                  id="onb-org"
                  type="text"
                  placeholder="Acme Cloud Systems"
                  {...register('organizationName')}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                />
              </div>
              <div>
                <label htmlFor="onb-domain" className="block text-xs font-medium text-slate-800 mb-1">
                  Corporate Domain
                </label>
                <input
                  id="onb-domain"
                  type="text"
                  placeholder="acmecloud.com"
                  {...register('organizationDomain')}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="onb-loc" className="block text-sm font-medium text-slate-800 mb-1">
                Location
              </label>
              <input
                id="onb-loc"
                type="text"
                placeholder="San Francisco, CA"
                {...register('location')}
                className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label htmlFor="onb-headline" className="block text-sm font-medium text-slate-800 mb-1">
                Professional Headline
              </label>
              <input
                id="onb-headline"
                type="text"
                placeholder="Senior Software Engineer"
                {...register('headline')}
                className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full px-4 py-2.5 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60 transition-colors"
          >
            {isSubmitting ? 'Creating Profile...' : 'Complete Registration'}
          </button>
        </form>
      </div>
    </main>
  );
}
