import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User as FirebaseUser } from '@firebase/auth';
import { apiFetch, registerTokenGetter } from '../lib/api';
import { auth, signInWithGoogle, signOutFirebase } from '../lib/firebase';
import type { UserProfile, UserRole } from '../shared/types';

export interface DemoPersonaSummary {
  uid: string;
  displayName: string;
  email: string;
  role: UserRole;
  headline?: string;
  organizationId?: string;
}

interface AuthMeResponse {
  uid: string;
  email: string;
  emailVerified: boolean;
  displayName: string;
  isDemo: boolean;
  profile: UserProfile | null;
}

interface AuthContextValue {
  loading: boolean;
  isAuthenticated: boolean;
  isDemo: boolean;
  uid: string | null;
  email: string | null;
  displayName: string | null;
  profile: UserProfile | null;
  demoPersonas: DemoPersonaSummary[];
  pendingRedirect: string | null;
  clearPendingRedirect: () => void;
  loginWithGoogle: () => Promise<UserProfile | null>;
  loginDemoPersona: (uid: string) => Promise<UserProfile>;
  refreshProfile: () => Promise<void>;
  logout: () => Promise<void>;
  resetDemoWorkspace: () => Promise<void>;
}

const ROLE_HOME_ROUTES: Record<UserRole, string> = {
  CANDIDATE: '/dashboard/candidate',
  HR: '/dashboard/hr',
  COMPANY_ADMIN: '/dashboard/company',
  PLACEMENT_COORDINATOR: '/dashboard/coordinator',
  PLATFORM_ADMIN: '/dashboard/admin',
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [demoToken, setDemoTokenState] = useState<string | null>(null);
  const demoTokenRef = useRef<string | null>(null);
  const [authState, setAuthState] = useState<AuthMeResponse | null>(null);
  const [demoPersonas, setDemoPersonas] = useState<DemoPersonaSummary[]>([]);
  const [pendingRedirect, setPendingRedirect] = useState<string | null>(null);

  const clearPendingRedirect = useCallback(() => {
    setPendingRedirect(null);
  }, []);

  const setDemoToken = useCallback((token: string | null) => {
    demoTokenRef.current = token;
    setDemoTokenState(token);
  }, []);

  // Register synchronously so token getter never lags behind state updates
  registerTokenGetter(async () => {
    if (demoTokenRef.current) return demoTokenRef.current;
    if (auth?.currentUser) {
      return auth.currentUser.getIdToken();
    }
    return null;
  });

  useEffect(() => {
    fetch('/api/demo/personas')
      .then((res) => res.json())
      .then((data) => {
        if (Array.isArray(data?.personas)) {
          setDemoPersonas(data.personas);
        }
      })
      .catch(() => {
        // Non-fatal
      });
  }, []);

  const fetchMe = useCallback(async (): Promise<AuthMeResponse | null> => {
    try {
      const me = await apiFetch<AuthMeResponse>('/api/auth/me');
      setAuthState(me);
      return me;
    } catch {
      if (demoTokenRef.current) {
        setDemoToken(null);
      }
      setAuthState(null);
      return null;
    }
  }, [setDemoToken]);

  useEffect(() => {
    if (!auth) {
      setLoading(false);
      return;
    }

    const unsub = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      if (demoTokenRef.current) {
        await fetchMe();
        setLoading(false);
        return;
      }
      if (user) {
        await fetchMe();
      } else {
        setAuthState(null);
      }
      setLoading(false);
    });
    return () => unsub();
  }, [fetchMe]);

  const loginWithGoogle = useCallback(async (): Promise<UserProfile | null> => {
    setDemoToken(null);
    setPendingRedirect(null);
    setLoading(true);
    try {
      await signInWithGoogle();
      const me = await fetchMe();
      return me?.profile ?? null;
    } finally {
      setLoading(false);
    }
  }, [fetchMe, setDemoToken]);

  const loginDemoPersona = useCallback(
    async (uid: string) => {
      setLoading(true);
      try {
        if (auth?.currentUser) {
          await signOutFirebase();
        }
        const res = await fetch('/api/auth/demo-session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ uid }),
        });
        if (!res.ok) {
          throw new Error('Unable to start demo session');
        }
        const data = (await res.json()) as { token: string; user: UserProfile };
        setDemoToken(data.token);
        setPendingRedirect(ROLE_HOME_ROUTES[data.user.role]);
        setAuthState({
          uid: data.user.uid,
          email: data.user.email,
          emailVerified: true,
          displayName: data.user.displayName,
          isDemo: true,
          profile: data.user,
        });
        setLoading(false);
        return data.user;
      } catch (err) {
        setLoading(false);
        throw err;
      }
    },
    [setDemoToken],
  );

  const refreshProfile = useCallback(async () => {
    await fetchMe();
  }, [fetchMe]);

  const logout = useCallback(async () => {
    setDemoToken(null);
    setPendingRedirect(null);
    setAuthState(null);
    if (firebaseUser) {
      await signOutFirebase();
    }
  }, [firebaseUser, setDemoToken]);

  const resetDemoWorkspace = useCallback(async () => {
    if (!demoToken && !demoTokenRef.current) return;
    await apiFetch('/api/demo/reset', { method: 'POST' });
    await fetchMe();
  }, [demoToken, fetchMe]);

  return (
    <AuthContext.Provider
      value={{
        loading,
        isAuthenticated: Boolean(authState),
        isDemo: Boolean(authState?.isDemo),
        uid: authState?.uid ?? null,
        email: authState?.email ?? null,
        displayName: authState?.displayName ?? null,
        profile: authState?.profile ?? null,
        demoPersonas,
        pendingRedirect,
        clearPendingRedirect,
        loginWithGoogle,
        loginDemoPersona,
        refreshProfile,
        logout,
        resetDemoWorkspace,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

export function useOptionalAuth() {
  return useContext(AuthContext);
}
