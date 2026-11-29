// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { StatusBadge } from '../src/components/StatusBadge';
import { UnauthorizedPage } from '../src/pages/UnauthorizedPage';

describe('OfferTrust UI & Accessibility Tests', () => {
  it('StatusBadge always renders explicit human-readable text alongside status styling', () => {
    render(
      <div>
        <StatusBadge status="VERIFIED" />
        <StatusBadge status="PENDING" />
        <StatusBadge status="REJECTED" />
      </div>,
    );
    expect(screen.getByText('Verified')).toBeInTheDocument();
    expect(screen.getByText('Pending')).toBeInTheDocument();
    expect(screen.getByText('Rejected')).toBeInTheDocument();
  });

  it('UnauthorizedPage uses semantic main landmark, heading, and accessible navigation links', () => {
    render(
      <MemoryRouter>
        <UnauthorizedPage />
      </MemoryRouter>,
    );
    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /access denied/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /return home/i })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: /switch account/i })).toHaveAttribute('href', '/login');
  });
});
