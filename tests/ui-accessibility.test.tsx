// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { StatusBadge } from '../src/components/StatusBadge';
import { UnauthorizedPage } from '../src/pages/UnauthorizedPage';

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
});
