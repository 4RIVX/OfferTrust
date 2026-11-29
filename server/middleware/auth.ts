import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import type { UserProfile, UserRole } from '../../src/shared/types.ts';
import { verifyDemoToken } from '../security.ts';
import type { OfferTrustStore } from '../store.ts';

let firebaseProjectId = '';
try {
  const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (fs.existsSync(cfgPath)) {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { projectId?: string };
    if (parsed.projectId && parsed.projectId !== 'remixed-project-id') {
      firebaseProjectId = parsed.projectId;
    }
  }
} catch {
  firebaseProjectId = '';
}

function getFirebaseAdminAuth() {
  if (!firebaseProjectId) return null;
  const app = getApps().length
    ? getApp()
    : initializeApp({ projectId: firebaseProjectId });
  return getAuth(app);
}

export interface AuthenticatedContext {
  uid: string;
  email: string;
  emailVerified: boolean;
  displayName: string;
  isDemo: boolean;
  profile: UserProfile | null;
}

export interface AuthenticatedRequest extends Request {
  authContext?: AuthenticatedContext;
}

const BOOTSTRAPPED_ADMIN_EMAIL = 'arivumathi224@gmail.com';

export function createAuthMiddleware(store: OfferTrustStore) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required.', code: 'UNAUTHORIZED' });
      return;
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      res.status(401).json({ error: 'Invalid authorization token.', code: 'UNAUTHORIZED' });
      return;
    }

    if (token.startsWith('demo.')) {
      const demoPayload = verifyDemoToken(token);
      if (!demoPayload) {
        res.status(401).json({ error: 'Invalid or expired demo session token.', code: 'INVALID_TOKEN' });
        return;
      }
      const profile = store.data.users.find((u) => u.uid === demoPayload.uid && u.isDemo) ?? null;
      if (!profile) {
        res.status(401).json({ error: 'Demo user profile not found.', code: 'UNAUTHORIZED' });
        return;
      }
      req.authContext = {
        uid: profile.uid,
        email: profile.email,
        emailVerified: true,
        displayName: profile.displayName,
        isDemo: true,
        profile,
      };
      next();
      return;
    }

    try {
      const adminAuth = getFirebaseAdminAuth();
      if (!adminAuth) {
        res.status(503).json({
          error: 'Firebase authentication is not initialized on this server.',
          code: 'AUTH_UNAVAILABLE',
        });
        return;
      }
      const decoded = await adminAuth.verifyIdToken(token);
      const email = decoded.email ?? '';
      const emailVerified = Boolean(decoded.email_verified);
      let profile = store.data.users.find((u) => u.uid === decoded.uid && !u.isDemo) ?? null;

      if (!profile && email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL && emailVerified) {
        const now = new Date().toISOString();
        profile = {
          uid: decoded.uid,
          email,
          displayName: decoded.name || 'Platform Administrator',
          role: 'PLATFORM_ADMIN',
          onboardingState: 'VERIFIED',
          isDemo: false,
          createdAt: now,
          updatedAt: now,
        };
        store.data.users.push(profile);
        await store.save();
      }

      req.authContext = {
        uid: decoded.uid,
        email,
        emailVerified,
        displayName: decoded.name || email.split('@')[0] || 'User',
        isDemo: false,
        profile,
      };
      next();
    } catch {
      res.status(401).json({ error: 'Invalid or expired Firebase ID token.', code: 'INVALID_TOKEN' });
    }
  };
}

export function requireProfile(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  if (!req.authContext?.profile) {
    res.status(403).json({
      error: 'Complete onboarding profile setup before accessing this resource.',
      code: 'PROFILE_REQUIRED',
    });
    return;
  }
  if (req.authContext.profile.onboardingState === 'SUSPENDED') {
    res.status(403).json({
      error: 'Account is currently suspended pending compliance review.',
      code: 'ACCOUNT_SUSPENDED',
    });
    return;
  }
  next();
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const profile = req.authContext?.profile;
    if (!profile) {
      res.status(403).json({ error: 'User profile required.', code: 'FORBIDDEN' });
      return;
    }
    if (!allowedRoles.includes(profile.role)) {
      res.status(403).json({
        error: `Access denied. Required role: ${allowedRoles.join(' or ')}.`,
        code: 'ROLE_FORBIDDEN',
      });
      return;
    }
    next();
  };
}
