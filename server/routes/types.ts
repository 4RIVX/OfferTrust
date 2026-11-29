import type { RequestHandler } from 'express';
import type { ServerConfig } from '../config.ts';
import type { createAuthMiddleware } from '../middleware/auth.ts';
import type { createRouteHelpers } from '../lib/routeHelpers.ts';
import type { OfferTrustRepository } from '../repositories/types.ts';
import type { PrivateDocumentStorageAdapter } from '../storage.ts';

export interface UploadMiddleware {
  single(fieldName: string): RequestHandler;
}

export interface RouteDependencies {
  config: ServerConfig;
  productionRepo: OfferTrustRepository;
  demoRepo: OfferTrustRepository | null;
  storage: PrivateDocumentStorageAdapter;
  authenticate: ReturnType<typeof createAuthMiddleware>;
  upload: UploadMiddleware;
  maxUploadBytes: number;
  helpers: ReturnType<typeof createRouteHelpers>;
}
