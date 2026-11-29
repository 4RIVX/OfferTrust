import type { NextFunction, Request, Response } from 'express';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import type { UserProfile, UserRole } from '../../src/shared/types.ts';
import type { ServerConfig } from '../config.ts';
import { getOrInitFirebaseAdminApp } from '../repositories/firestoreRepository.ts';
import { DatabaseUnavailableError, type OfferTrustRepository } from '../repositories/types.ts';
import { generateCorrelationId, generateSafeId, verifyDemoToken } from '../security.ts';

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

export type FirebaseTokenVerifier = (
  idToken: string,
  checkRevoked: boolean,
) => Promise<DecodedIdToken>;

export interface AuthMiddlewareOptions {
  productionRepo: OfferTrustRepository;
  demoRepo: OfferTrustRepository | null;
  config: ServerConfig;
  verifyFirebaseToken?: FirebaseTokenVerifier;
}

export function createAuthMiddleware(options: AuthMiddlewareOptions) {
  const { productionRepo, demoRepo, config, verifyFirebaseToken } = options;

  const verifyIdTokenFn: FirebaseTokenVerifier | null = verifyFirebaseToken
    ? verifyFirebaseToken
    : config.firebase.projectId
      ? async (idToken: string, checkRevoked: boolean) => {
          const app = getOrInitFirebaseAdminApp(config.firebase.projectId);
          return getAuth(app).verifyIdToken(idToken, checkRevoked);
        }
      : null;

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
      if (!config.enableDemoMode || !demoRepo) {
        res.status(403).json({
          error: 'Demo sandbox mode is disabled in this environment.',
          code: 'DEMO_MODE_DISABLED',
        });
        return;
      }
      const demoPayload = verifyDemoToken(token, config.sessionSigningSecret);
      if (!demoPayload) {
        res
          .status(401)
          .json({ error: 'Invalid or expired demo session token.', code: 'INVALID_TOKEN' });
        return;
      }
      const profile = await demoRepo.getUserByUid(demoPayload.uid);
      if (!profile || !profile.isDemo) {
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

    if (!verifyIdTokenFn) {
      res.status(503).json({
        error: 'Firebase authentication is not initialized on this server.',
        code: 'AUTH_UNAVAILABLE',
      });
      return;
    }

    let decoded: DecodedIdToken;
    try {
      decoded = await verifyIdTokenFn(token, config.checkRevokedTokens);
    } catch {
      res
        .status(401)
        .json({ error: 'Invalid or expired Firebase ID token.', code: 'INVALID_TOKEN' });
      return;
    }

    const email = (decoded.email ?? '').trim();
    const emailVerified = Boolean(decoded.email_verified);

    try {
      let profile = await productionRepo.getUserByUid(decoded.uid);

      if (
        !profile &&
        email &&
        emailVerified &&
        config.bootstrapAdminEmails.includes(email.toLowerCase())
      ) {
        const now = new Date().toISOString();
        const bootstrapProfile: UserProfile = {
          uid: decoded.uid,
          email: email.toLowerCase(),
          displayName: decoded.name || 'Platform Administrator',
          role: 'PLATFORM_ADMIN',
          onboardingState: 'VERIFIED',
          isDemo: false,
          createdAt: now,
          updatedAt: now,
        };
        profile = await productionRepo.bootstrapPlatformAdmin(bootstrapProfile, {
          id: generateSafeId('audit'),
          actorUid: decoded.uid,
          actorRole: 'PLATFORM_ADMIN',
          action: 'BOOTSTRAP_ADMIN_PROVISIONED',
          targetEntity: `user:${decoded.uid}`,
          correlationId: generateCorrelationId(),
          metadataSummary: 'Provisioned via BOOTSTRAP_ADMIN_EMAILS configuration',
          isDemo: false,
          createdAt: now,
        });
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
    } catch (err) {
      if (err instanceof DatabaseUnavailableError) {
        res.status(503).json({
          error: 'Authoritative database is temporarily unavailable.',
          code: 'DATABASE_UNAVAILABLE',
        });
        return;
      }
      next(err);
    }
  };
}

export function requireVerifiedEmail(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): void {
  if (!req.authContext?.emailVerified) {
    res.status(403).json({
      error: 'A verified email address is required to access OfferTrust.',
      code: 'EMAIL_NOT_VERIFIED',
    });
    return;
  }
  next();
}

export function requireProfile(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  if (!req.authContext?.emailVerified) {
    res.status(403).json({
      error: 'A verified email address is required to access OfferTrust.',
      code: 'EMAIL_NOT_VERIFIED',
    });
    return;
  }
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
