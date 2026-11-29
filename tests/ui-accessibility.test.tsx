// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { fireEvent, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { StatusBadge } from '../src/components/StatusBadge';
import { UnauthorizedPage } from '../src/pages/UnauthorizedPage';
import { OfferTrustAssistant } from '../src/components/OfferTrustAssistant';
import { UploadOfferPage } from '../src/pages/UploadOfferPage';
import { LoginPage } from '../src/pages/LoginPage';
import { ConsentRequestsPage } from '../src/pages/ConsentRequestsPage';
import { AdminDashboardPage } from '../src/pages/AdminDashboardPage';
import { CandidateDashboardPage } from '../src/pages/CandidateDashboardPage';
import { CompanyDashboardPage } from '../src/pages/CompanyDashboardPage';
import { CoordinatorDashboardPage } from '../src/pages/CoordinatorDashboardPage';
import { HrDashboardPage } from '../src/pages/HrDashboardPage';

const mockAuthState = {
  profile: {
    uid: 'u_test_cand',
    email: 'cand@example.com',
    displayName: 'Test Candidate',
    role: 'CANDIDATE',
    onboardingState: 'VERIFIED',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
  },
  isDemo: true,
  demoPersonas: [],
  loginWithGoogle: vi.fn(),
  loginAsDemo: vi.fn(),
  logout: vi.fn(),
};

vi.mock('../src/context/AuthContext', () => ({
  useAuth: () => mockAuthState,
  useOptionalAuth: () => null,
}));

vi.mock('../src/lib/api', () => ({
  apiFetch: vi.fn(async (path: string) => {
    if (path === '/api/assistant/guidance') {
      return {
        role: 'CANDIDATE',
        summary: 'You have 1 offer(s): 1 verified, 0 awaiting verification.',
        advisoryNotice:
          'Advisory guidance only. OfferTrust Assistant never auto-approves offers, exposes unconsented compensation, or issues blacklist decisions.',
        items: [
          {
            title: 'Upload your first offer letter',
            detail: 'Submit a PDF offer letter to generate a SHA-256 fingerprint.',
            priority: 'high',
            actionLabel: 'Upload Offer',
            actionTo: '/offers/upload',
          },
        ],
      };
    }
    if (path === '/api/consent') return { consentRequests: [] };
    if (path === '/api/admin/overview') {
      return {
        stats: {
          totalUsers: 0,
          pendingOrgVerifications: 0,
          totalOffers: 0,
          openFraudReports: 0,
          activeBlacklistRecords: 0,
          pendingAppeals: 0,
        },
      };
    }
    if (path.startsWith('/api/admin/audit-logs')) return { auditLogs: [] };
    if (path === '/api/candidates/me/offers') return { offers: [] };
    if (path === '/api/audit-logs/me') return { auditLogs: [] };
    if (path === '/api/analytics/overview') {
      return {
        overview: {
          totalParticipatingCompanies: 0,
          verifiedCompanies: 0,
          totalSubmittedOffers: 0,
          totalVerifiedOffers: 0,
          pendingVerification: 0,
          rejectedOffers: 0,
          duplicateDetections: 0,
          activeInvestigations: 0,
          averageVerificationHours: null,
        },
      };
    }
    if (path === '/api/organizations') {
      return {
        organizations: [
          {
            id: 'org_test',
            name: 'Test Organization',
            domain: 'test.example',
            verificationStatus: 'PENDING',
          },
        ],
      };
    }
    if (path === '/api/organizations/members') return { members: [] };
    if (path === '/api/offers' || path.startsWith('/api/offers?')) return { offers: [] };
    return {};
  }),
}));

afterEach(() => vi.restoreAllMocks());

describe('OfferTrust UI & Accessibility Tests', () => {
  it('StatusBadge always renders explicit human-readable text alongside status styling', () => {
    const { getByText } = render(
      <div>
        <StatusBadge status="VERIFIED" />
        <StatusBadge status="PENDING" />
        <StatusBadge status="REJECTED" />
      </div>,
    );
    expect(getByText('Verified')).toBeInTheDocument();
    expect(getByText('Pending')).toBeInTheDocument();
    expect(getByText('Rejected')).toBeInTheDocument();
  });

  it('UnauthorizedPage uses semantic main landmark, heading, and accessible navigation links', () => {
    const { getByRole } = render(
      <MemoryRouter>
        <UnauthorizedPage />
      </MemoryRouter>,
    );
    expect(getByRole('main')).toBeInTheDocument();
    expect(getByRole('heading', { name: /access denied/i })).toBeInTheDocument();
    expect(getByRole('link', { name: /return home/i })).toHaveAttribute('href', '/');
    expect(getByRole('link', { name: /switch account/i })).toHaveAttribute('href', '/login');
  });

  it('OfferTrustAssistant exposes accessible toggle button, dialog region, and close control', async () => {
    const { getByRole, findByText } = render(
      <MemoryRouter>
        <OfferTrustAssistant />
      </MemoryRouter>,
    );
    const toggleBtn = getByRole('button', { name: /toggle offertrust assistant/i });
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
    expect(await findByText(/advisory guidance only/i)).toBeInTheDocument();

    const closeBtn = getByRole('button', { name: /close offertrust assistant/i });
    fireEvent.click(closeBtn);
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
  });

  it('UploadOfferPage provides accessible landmarks, labeled PDF input, AI consent checkbox, and submit control', () => {
    const { getByRole, getByLabelText } = render(
      <MemoryRouter>
        <UploadOfferPage />
      </MemoryRouter>,
    );
    expect(getByRole('main')).toBeInTheDocument();
    expect(getByRole('heading', { name: /private offer document upload/i })).toBeInTheDocument();
    const consentCheckbox = getByLabelText(/optional ai extraction consent/i) as HTMLInputElement;
    expect(consentCheckbox).toBeInTheDocument();
    expect(consentCheckbox.checked).toBe(false);
    fireEvent.click(consentCheckbox);
    expect(consentCheckbox.checked).toBe(true);
    expect(getByRole('button', { name: /generate & upload sample pdf/i })).toBeInTheDocument();
  });

  it('LoginPage provides a primary heading and labeled sign-in action', () => {
    const { getByRole } = render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );

    expect(getByRole('heading', { level: 1, name: /sign in to offertrust/i })).toBeInTheDocument();
    expect(getByRole('button', { name: /continue with google/i })).toBeInTheDocument();
  });

  it('ConsentRequestsPage renders its empty state after loading', async () => {
    const { findByText, getByRole } = render(
      <MemoryRouter>
        <ConsentRequestsPage />
      </MemoryRouter>,
    );

    expect(getByRole('main')).toBeInTheDocument();
    expect(await findByText(/no compensation access requests found/i)).toBeInTheDocument();
  });

  it('UploadOfferPage associates validation messages with invalid form fields', async () => {
    const { getByRole, getByLabelText, findByText } = render(
      <MemoryRouter>
        <UploadOfferPage />
      </MemoryRouter>,
    );

    fireEvent.click(getByRole('button', { name: /submit for verification/i }));

    const companyField = getByLabelText(/company name/i);
    expect(await findByText(/company name is required/i)).toBeInTheDocument();
    expect(companyField).toHaveAttribute('aria-invalid', 'true');
    expect(companyField).toHaveAttribute('aria-describedby', 'offer-company-error');
  });

  it.each([
    ['LoginPage', <LoginPage />, /sign in to offertrust/i],
    ['ConsentRequestsPage', <ConsentRequestsPage />, /no compensation access requests found/i],
    ['UploadOfferPage', <UploadOfferPage />, /private offer document upload/i],
    ['AdminDashboardPage', <AdminDashboardPage />, 'Users'],
    [
      'CandidateDashboardPage',
      <CandidateDashboardPage />,
      /you have not submitted any recruitment offers yet/i,
    ],
    ['CompanyDashboardPage', <CompanyDashboardPage />, 'Test Organization'],
    ['CoordinatorDashboardPage', <CoordinatorDashboardPage />, 'Test Organization'],
    ['HrDashboardPage', <HrDashboardPage />, /no matching offers found/i],
  ])('%s has no axe accessibility violations', async (_pageName, page, readyText) => {
    const { container, findByText } = render(<MemoryRouter>{page}</MemoryRouter>);
    await findByText(readyText);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);

    const results = await axe(container);
    expect(results.violations).toEqual([]);
  });
});
