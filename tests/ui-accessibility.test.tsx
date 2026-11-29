// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { fireEvent, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { StatusBadge } from '../src/components/StatusBadge';
import { UnauthorizedPage } from '../src/pages/UnauthorizedPage';
import { OfferTrustAssistant } from '../src/components/OfferTrustAssistant';
import { UploadOfferPage } from '../src/pages/UploadOfferPage';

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
    return {};
  }),
}));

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
});
