// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('Firebase-free demo authentication', () => {
  it('renders AuthProvider without a Firebase key and explains Google sign-in is unavailable', async () => {
    vi.stubEnv('VITE_FIREBASE_API_KEY', '');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('No API server in test')));
    vi.resetModules();

    const { AuthProvider, useAuth } = await import('../src/context/AuthContext');
    const { LoginPage } = await import('../src/pages/LoginPage');

    function LoadingState() {
      const { loading } = useAuth();
      return <span>{loading ? 'loading' : 'demo-ready'}</span>;
    }

    render(
      <MemoryRouter>
        <AuthProvider>
          <LoadingState />
          <LoginPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('demo-ready')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /continue with google/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Google sign-in is not configured. Use a demo persona.',
    );
  });
});
