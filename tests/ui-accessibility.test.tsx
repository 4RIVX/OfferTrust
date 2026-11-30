// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { fireEvent, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { apiFetch } from '../src/lib/api';
import { AppShell } from '../src/components/AppShell';
import { StatusBadge } from '../src/components/StatusBadge';
import { UnauthorizedPage } from '../src/pages/UnauthorizedPage';
import { OfferTrustAssistant } from '../src/components/OfferTrustAssistant';
import { UploadOfferPage } from '../src/pages/UploadOfferPage';
import { LoginPage } from '../src/pages/LoginPage';
import { ConsentRequestsPage } from '../src/pages/ConsentRequestsPage';
import { AppealsPage } from '../src/pages/AppealsPage';
import { BlacklistPage } from '../src/pages/BlacklistPage';
import { FraudReportingPage } from '../src/pages/FraudReportingPage';
import { SettingsPage } from '../src/pages/SettingsPage';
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
  loginDemoPersona: vi.fn(),
  loginAsDemo: vi.fn(),
  logout: vi.fn(),
  resetDemoWorkspace: vi.fn(),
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
    if (path === '/api/fraud/reports') return { reports: [] };
    if (path === '/api/blacklist/appeals') return { appeals: [] };
    if (path === '/api/blacklist') return { blacklistRecords: [] };
    if (path === '/api/investigations') return { investigations: [], evidenceRecords: [] };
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

afterEach(() => {
  mockAuthState.profile.role = 'CANDIDATE';
  vi.restoreAllMocks();
});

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

  it('FraudReportingPage links field validation errors to invalid controls', async () => {
    const { getByRole, getByLabelText, getByText, findByText } = render(
      <MemoryRouter>
        <FraudReportingPage />
      </MemoryRouter>,
    );

    fireEvent.click(getByRole('button', { name: /submit fraud report/i }));

    const descriptionField = getByLabelText(/detailed description/i);
    const descriptionError = await findByText(/at least 10 characters/i);
    expect(descriptionField).toHaveAttribute('aria-invalid', 'true');
    expect(descriptionField).toHaveAttribute('aria-describedby', 'fraud-desc-error');
    expect(descriptionError).toHaveAttribute('role', 'alert');
    expect(getByText(/correct the highlighted fields/i)).toHaveAttribute('role', 'alert');
  });

  it('AppealsPage links statement validation errors to the field', async () => {
    const { getByRole, getByLabelText, findByText } = render(
      <MemoryRouter>
        <AppealsPage />
      </MemoryRouter>,
    );

    fireEvent.click(getByRole('button', { name: /submit appeal/i }));

    const statementField = getByLabelText(/appeal statement/i);
    expect(await findByText(/appeal statement must be at least 10 characters/i)).toHaveAttribute(
      'role',
      'alert',
    );
    expect(statementField).toHaveAttribute('aria-invalid', 'true');
    expect(statementField).toHaveAttribute('aria-describedby', 'app-stmt-error');
  });

  it('BlacklistPage explains missing investigation and evidence references', async () => {
    const { getByRole, getByLabelText, findByText } = render(
      <MemoryRouter>
        <BlacklistPage />
      </MemoryRouter>,
    );

    fireEvent.click(getByRole('button', { name: /record blacklist decision/i }));

    const investigationField = getByLabelText(/investigation reference/i);
    expect(await findByText(/investigation reference is required/i)).toHaveAttribute(
      'role',
      'alert',
    );
    expect(investigationField).toHaveAttribute('aria-invalid', 'true');
    expect(investigationField).toHaveAttribute('aria-describedby', 'bl-inv-error');
    expect(getByLabelText(/verified evidence record/i)).toHaveAttribute(
      'aria-describedby',
      'bl-ev-error',
    );
  });

  it('LoginPage associates sign-in failures with the sign-in action', async () => {
    mockAuthState.loginWithGoogle.mockRejectedValueOnce(new Error('Google sign-in unavailable'));
    const { getByRole, findByRole } = render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );
    const loginButton = getByRole('button', { name: /continue with google/i });

    fireEvent.click(loginButton);

    expect(await findByRole('alert')).toHaveTextContent('Google sign-in unavailable');
    expect(loginButton).toHaveAttribute('aria-describedby', 'login-error');
  });

  it('SettingsPage associates reset failures with the reset action', async () => {
    mockAuthState.resetDemoWorkspace.mockRejectedValueOnce(
      new Error('Workspace reset unavailable'),
    );
    const { getByRole, findByRole } = render(
      <MemoryRouter>
        <SettingsPage />
      </MemoryRouter>,
    );
    const resetButton = getByRole('button', { name: /reset demo sandbox/i });

    fireEvent.click(resetButton);

    expect(await findByRole('alert')).toHaveTextContent('Workspace reset unavailable');
    expect(resetButton).toHaveAttribute('aria-describedby', 'settings-error');
  });

  it('ConsentRequestsPage associates action failures with the consent action', async () => {
    vi.mocked(apiFetch)
      .mockImplementationOnce(
        async () =>
          ({
            consentRequests: [
              {
                id: 'consent_test',
                candidateUid: 'u_test_cand',
                candidateName: 'Test Candidate',
                organizationId: 'org_test',
                organizationName: 'Test Organization',
                offerId: 'offer_test',
                requestingHrUid: 'hr_test',
                requestingHrName: 'Test HR',
                requestedFields: 'compensation',
                status: 'PENDING',
                requestedAt: '2026-11-01T00:00:00.000Z',
                expiresAt: '2026-12-01T00:00:00.000Z',
              },
            ],
          }) as never,
      )
      .mockRejectedValueOnce(new Error('Consent action unavailable'));
    const { getByRole, findByRole } = render(
      <MemoryRouter>
        <ConsentRequestsPage />
      </MemoryRouter>,
    );
    const approveButton = await findByRole('button', { name: /approve access/i });

    fireEvent.click(approveButton);

    expect(await findByRole('alert')).toHaveTextContent('Consent action unavailable');
    expect(approveButton).toHaveAttribute('aria-describedby', 'consent-error');
    expect(getByRole('main')).toBeInTheDocument();
  });

  it('ConsentRequestsPage approves and rejects pending requests', async () => {
    const makeRequest = (id: string, requestingHrName: string) => ({
      id,
      candidateUid: 'u_test_cand',
      candidateName: 'Test Candidate',
      organizationId: 'org_test',
      organizationName: 'Test Organization',
      offerId: 'offer_test',
      requestingHrUid: `hr_${id}`,
      requestingHrName,
      requestedFields: 'compensation',
      status: 'PENDING',
      createdAt: '2026-11-01T00:00:00.000Z',
      expiresAt: '2026-12-01T00:00:00.000Z',
    });
    const approveRequest = makeRequest('consent_approve', 'Approve HR');
    const rejectRequest = makeRequest('consent_reject', 'Reject HR');
    const approvedRequest = { ...approveRequest, status: 'APPROVED' };
    const rejectedRequest = { ...rejectRequest, status: 'REJECTED' };

    vi.mocked(apiFetch)
      .mockImplementationOnce(
        async () => ({ consentRequests: [approveRequest, rejectRequest] }) as never,
      )
      .mockImplementationOnce(async () => ({ consentRequest: approvedRequest }) as never)
      .mockImplementationOnce(
        async () => ({ consentRequests: [approvedRequest, rejectRequest] }) as never,
      )
      .mockImplementationOnce(async () => ({ consentRequest: rejectedRequest }) as never)
      .mockImplementationOnce(
        async () => ({ consentRequests: [approvedRequest, rejectedRequest] }) as never,
      );

    const { getAllByRole, getByRole, findByText } = render(
      <MemoryRouter>
        <ConsentRequestsPage />
      </MemoryRouter>,
    );

    await findByText('Approve HR (Test Organization)');
    fireEvent.click(getAllByRole('button', { name: /approve access/i })[0]);
    expect(await findByText('Consent request approved.')).toBeInTheDocument();
    expect(apiFetch).toHaveBeenCalledWith('/api/consent/consent_approve/approve', {
      method: 'POST',
    });

    fireEvent.click(getByRole('button', { name: 'Reject' }));
    expect(await findByText('Consent request rejected.')).toBeInTheDocument();
    expect(apiFetch).toHaveBeenCalledWith('/api/consent/consent_reject/reject', {
      method: 'POST',
    });
  });

  it('UploadOfferPage associates validation messages with invalid form fields', async () => {
    const { getByRole, getByLabelText, findByText } = render(
      <MemoryRouter>
        <UploadOfferPage />
      </MemoryRouter>,
    );

    fireEvent.click(getByRole('button', { name: /submit for verification/i }));

    const companyField = getByLabelText(/company name/i);
    const jobTitleField = getByLabelText(/job title/i);
    const jobLocationField = getByLabelText(/job location/i);

    expect(await findByText(/company name is required/i)).toBeInTheDocument();
    expect(await findByText(/job title is required/i)).toBeInTheDocument();
    expect(await findByText(/job location is required/i)).toBeInTheDocument();
    expect(companyField).toHaveAttribute('aria-invalid', 'true');
    expect(companyField).toHaveAttribute('aria-describedby', 'offer-company-error');
    expect(jobTitleField).toHaveAttribute('aria-invalid', 'true');
    expect(jobTitleField).toHaveAttribute('aria-describedby', 'offer-title-error');
    expect(jobLocationField).toHaveAttribute('aria-invalid', 'true');
    expect(jobLocationField).toHaveAttribute('aria-describedby', 'offer-location-error');
  });

  it('AppShell shows navigation entries for the authenticated role', () => {
    const renderShell = () => (
      <MemoryRouter>
        <AppShell title="Role-specific workspace">
          <p>Workspace content</p>
        </AppShell>
      </MemoryRouter>
    );
    mockAuthState.profile.role = 'CANDIDATE';
    const { getAllByRole, queryAllByRole, rerender } = render(renderShell());

    expect(getAllByRole('link', { name: 'Upload Offer' })).not.toHaveLength(0);
    expect(queryAllByRole('link', { name: 'Admin Governance' })).toHaveLength(0);

    mockAuthState.profile.role = 'PLATFORM_ADMIN';
    rerender(renderShell());

    expect(getAllByRole('link', { name: 'Admin Governance' })).not.toHaveLength(0);
    expect(queryAllByRole('link', { name: 'Upload Offer' })).toHaveLength(0);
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
