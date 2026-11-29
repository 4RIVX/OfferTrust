import type { DecodedIdToken } from 'firebase-admin/auth';
import type { NextFunction, Response } from 'express';
import type { ServerConfig } from '../server/config.ts';
import { describe, expect, it, vi } from 'vitest';
import type { UserProfile, UserRole } from '../src/shared/types.ts';
import {
  createAuthMiddleware,
  requireProfile,
  requireRole,
  requireVerifiedEmail,
} from '../server/middleware/auth.ts';
import {
  DatabaseUnavailableError,
  type OfferTrustRepository,
} from '../server/repositories/types.ts';
import { signDemoToken } from '../server/security.ts';

const signingSecret = 'test-session-signing-secret-32-chars';

function makeConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  const baseConfig: ServerConfig = {
    nodeEnv: 'test',
    isProduction: false,
    isTest: true,
    port: 3000,
    databaseDriver: 'memory',
    storageDriver: 'local',
    gcsBucketName: '',
    sessionSigningSecret: signingSecret,
    bootstrapAdminEmails: [],
    allowedCorsOrigins: [],
    appUrl: 'http://localhost:3000',
    maxPdfUploadBytes: 1024,
    enableDemoMode: true,
    checkRevokedTokens: true,
    firebase: { projectId: '', firestoreDatabaseId: '' },
  };
  return {
    ...baseConfig,
    ...overrides,
    firebase: { ...baseConfig.firebase, ...overrides.firebase },
  };
}

function makeProfile(
  role: UserRole = 'CANDIDATE',
  overrides: Partial<UserProfile> = {},
): UserProfile {
  return {
    uid: 'user_1',
    email: 'user@example.com',
    displayName: 'Test User',
    role,
    onboardingState: 'VERIFIED',
    isDemo: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeHarness(
  options: {
    config?: Partial<ServerConfig>;
    productionRepo?: Partial<OfferTrustRepository>;
    demoRepo?: Partial<OfferTrustRepository>;
    verifyFirebaseToken?: (idToken: string, checkRevoked: boolean) => Promise<DecodedIdToken>;
  } = {},
) {
  const productionRepo = {
    getUserByUid: vi.fn().mockResolvedValue(null),
    bootstrapPlatformAdmin: vi.fn(async (profile: UserProfile) => profile),
    ...options.productionRepo,
  } as unknown as OfferTrustRepository;
  const demoRepo = {
    getUserByUid: vi.fn().mockResolvedValue(null),
    ...options.demoRepo,
  } as unknown as OfferTrustRepository;
  const config = makeConfig(options.config);
  const middleware = createAuthMiddleware({
    productionRepo,
    demoRepo,
    config,
    verifyFirebaseToken: options.verifyFirebaseToken,
  });
  return { middleware, productionRepo, demoRepo, config };
}

async function invoke(middleware: ReturnType<typeof createAuthMiddleware>, authorization?: string) {
  const req = {
    headers: authorization === undefined ? {} : { authorization },
  } as Parameters<typeof middleware>[0];
  const status = vi.fn().mockReturnThis();
  const json = vi.fn();
  const res = { status, json } as unknown as Response;
  const next = vi.fn() as unknown as NextFunction;
  await middleware(req, res, next);
  return { req, res, status, json, next };
}

describe('createAuthMiddleware', () => {
  it.each([
    [undefined, 'Authentication required.'],
    ['bearer token', 'Authentication required.'],
    ['Bearer   ', 'Invalid authorization token.'],
  ])('rejects malformed authorization header %s', async (authorization, error) => {
    const { middleware } = makeHarness();
    const result = await invoke(middleware, authorization);
    expect(result.status).toHaveBeenCalledWith(401);
    expect(result.json).toHaveBeenCalledWith(expect.objectContaining({ error }));
    expect(result.next).not.toHaveBeenCalled();
  });

  it('rejects demo tokens when demo mode is disabled or the token is invalid', async () => {
    const disabled = makeHarness({ config: { enableDemoMode: false } });
    const denied = await invoke(disabled.middleware, 'Bearer demo.invalid');
    expect(denied.status).toHaveBeenCalledWith(403);
    expect(denied.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'DEMO_MODE_DISABLED' }),
    );

    const enabled = makeHarness();
    const invalid = await invoke(enabled.middleware, 'Bearer demo.invalid');
    expect(invalid.status).toHaveBeenCalledWith(401);
    expect(invalid.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'INVALID_TOKEN' }));
  });

  it('rejects a valid demo token when its persona no longer exists', async () => {
    const { middleware, config } = makeHarness();
    const token = signDemoToken('user_1', 'user@example.com', 3600, config.sessionSigningSecret);
    const result = await invoke(middleware, `Bearer ${token}`);
    expect(result.status).toHaveBeenCalledWith(401);
    expect(result.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'UNAUTHORIZED' }));
  });

  it('attaches the existing demo persona and continues', async () => {
    const profile = makeProfile();
    const { middleware, config, demoRepo } = makeHarness({
      demoRepo: { getUserByUid: vi.fn().mockResolvedValue(profile) },
    });
    const token = signDemoToken(profile.uid, profile.email, 3600, config.sessionSigningSecret);

    const result = await invoke(middleware, `Bearer ${token}`);

    expect(result.req.authContext).toMatchObject({ uid: profile.uid, isDemo: true, profile });
    expect(result.next).toHaveBeenCalledOnce();
    expect(demoRepo.getUserByUid).toHaveBeenCalledWith(profile.uid);
  });

  it('reports unavailable Firebase auth and invalid Firebase tokens', async () => {
    const unavailable = makeHarness();
    const unavailableResult = await invoke(unavailable.middleware, 'Bearer firebase-token');
    expect(unavailableResult.status).toHaveBeenCalledWith(503);
    expect(unavailableResult.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'AUTH_UNAVAILABLE' }),
    );

    const invalid = makeHarness({
      verifyFirebaseToken: vi.fn().mockRejectedValue(new Error('bad')),
    });
    const invalidResult = await invoke(invalid.middleware, 'Bearer firebase-token');
    expect(invalidResult.status).toHaveBeenCalledWith(401);
    expect(invalidResult.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'INVALID_TOKEN' }),
    );
  });

  it('bootstraps a configured verified admin and attaches the auth context', async () => {
    const profile = makeProfile('PLATFORM_ADMIN', { isDemo: false });
    const bootstrapPlatformAdmin = vi.fn().mockResolvedValue(profile);
    const verifyFirebaseToken = vi.fn().mockResolvedValue({
      uid: profile.uid,
      email: ' ADMIN@example.com ',
      email_verified: true,
      name: profile.displayName,
    } as unknown as DecodedIdToken);
    const { middleware, productionRepo } = makeHarness({
      config: { bootstrapAdminEmails: ['admin@example.com'] },
      productionRepo: { bootstrapPlatformAdmin },
      verifyFirebaseToken,
    });

    const result = await invoke(middleware, 'Bearer valid-token');

    expect(verifyFirebaseToken).toHaveBeenCalledWith('valid-token', true);
    expect(productionRepo.bootstrapPlatformAdmin).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'PLATFORM_ADMIN', email: 'admin@example.com' }),
      expect.objectContaining({ action: 'BOOTSTRAP_ADMIN_PROVISIONED' }),
    );
    expect(result.req.authContext).toMatchObject({
      profile,
      email: 'ADMIN@example.com',
      isDemo: false,
    });
    expect(result.next).toHaveBeenCalledOnce();
  });

  it('continues for an unprovisioned Firebase user with a safe display-name fallback', async () => {
    const verifyFirebaseToken = vi.fn().mockResolvedValue({
      uid: 'firebase_user',
      email: '',
      email_verified: false,
    } as unknown as DecodedIdToken);
    const { middleware } = makeHarness({ verifyFirebaseToken });

    const result = await invoke(middleware, 'Bearer valid-token');

    expect(result.req.authContext).toMatchObject({
      uid: 'firebase_user',
      email: '',
      emailVerified: false,
      displayName: 'User',
      profile: null,
    });
    expect(result.next).toHaveBeenCalledOnce();
  });

  it('translates database outages to 503 and forwards unexpected repository errors', async () => {
    const unavailable = makeHarness({
      verifyFirebaseToken: vi
        .fn()
        .mockResolvedValue({ uid: 'user_1' } as unknown as DecodedIdToken),
      productionRepo: {
        getUserByUid: vi.fn().mockRejectedValue(new DatabaseUnavailableError('offline')),
      },
    });
    const outage = await invoke(unavailable.middleware, 'Bearer valid-token');
    expect(outage.status).toHaveBeenCalledWith(503);
    expect(outage.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'DATABASE_UNAVAILABLE' }),
    );

    const failure = new Error('unexpected');
    const unexpected = makeHarness({
      verifyFirebaseToken: vi
        .fn()
        .mockResolvedValue({ uid: 'user_1' } as unknown as DecodedIdToken),
      productionRepo: { getUserByUid: vi.fn().mockRejectedValue(failure) },
    });
    const forwarded = await invoke(unexpected.middleware, 'Bearer valid-token');
    expect(forwarded.next).toHaveBeenCalledWith(failure);
  });
});

describe('auth guards', () => {
  function makeRequest(profile: UserProfile | null, emailVerified = true) {
    return {
      authContext: {
        uid: 'user_1',
        email: 'user@example.com',
        emailVerified,
        displayName: 'Test User',
        isDemo: false,
        profile,
      },
    } as Parameters<typeof requireProfile>[0];
  }

  function makeResponse() {
    const status = vi.fn().mockReturnThis();
    const json = vi.fn();
    return { res: { status, json } as unknown as Response, status, json };
  }

  it('requires verified email and an active onboarding profile', () => {
    const next = vi.fn();
    const unverifiedResponse = makeResponse();
    requireVerifiedEmail(makeRequest(makeProfile(), false), unverifiedResponse.res, next);
    expect(unverifiedResponse.status).toHaveBeenCalledWith(403);

    const missingProfileResponse = makeResponse();
    requireProfile(makeRequest(null), missingProfileResponse.res, next);
    expect(missingProfileResponse.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'PROFILE_REQUIRED' }),
    );

    const suspendedResponse = makeResponse();
    requireProfile(
      makeRequest(makeProfile('CANDIDATE', { onboardingState: 'SUSPENDED' })),
      suspendedResponse.res,
      next,
    );
    expect(suspendedResponse.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'ACCOUNT_SUSPENDED' }),
    );

    requireProfile(makeRequest(makeProfile()), makeResponse().res, next);
    expect(next).toHaveBeenCalledOnce();
  });

  it('requires an authenticated profile with an allowed role', () => {
    const next = vi.fn();
    const noProfile = makeResponse();
    requireRole('PLATFORM_ADMIN')(makeRequest(null), noProfile.res, next);
    expect(noProfile.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'FORBIDDEN' }));

    const denied = makeResponse();
    requireRole('PLATFORM_ADMIN')(makeRequest(makeProfile()), denied.res, next);
    expect(denied.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'ROLE_FORBIDDEN' }));

    requireRole('CANDIDATE')(makeRequest(makeProfile()), makeResponse().res, next);
    expect(next).toHaveBeenCalledOnce();
  });
});
