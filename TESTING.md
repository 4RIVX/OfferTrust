# OfferTrust Testing Guide

## Test Suites

1. **Pure Domain, Analytics, Config & Storage Unit Tests (`/tests/domain.test.ts`)**
   - Compensation discrepancy validation, `%PDF-` magic-byte verification, SHA-256 deterministic fingerprinting, normalized text Jaccard similarity, consent active/expired/revoked resolution, viewer-based compensation & coordinator PII redaction, and role permission matrix.
   - Analytics computation: real timestamp verification duration (`null` when 0 decided offers), multi-currency grouping, and strict `n < 3` privacy cohort suppression.
   - Production configuration guardrails (`validateServerConfig`) and `GcsPrivateStorageAdapter` health checks & fail-closed `StorageUnavailableError` behavior.
2. **API Integration, Concurrency & Security Tests (`/tests/api-security.test.ts`)**
   - Unauthenticated `401` and `email_verified=false` `403` enforcement.
   - Firebase ID token verification, dynamic `BOOTSTRAP_ADMIN_EMAILS`, privilege-escalation prevention, strict CORS blocking unauthorized `.run.app` origins, and `ENABLE_DEMO_MODE=false` lockout.
   - PDF validation, SHA-256 duplicate detection, concurrent `Promise.all` offer-document linking atomicity, cross-org verification denial, and authenticated document download isolation.
   - Candidate consent approval/revocation, full fraud -> investigation -> verified evidence -> blacklist -> appeal workflow, coordinator redaction, analytics `n < 3` suppression, and `503` service unavailability surfacing.
3. **Real Firebase Firestore Emulator Rules & Multi-Instance Persistence Tests (`/tests/firestore-emulator.test.ts`)**
   - Executes against the real local Cloud Firestore Emulator via `firebase emulators:exec --only firestore`.
   - Verifies `firestore.rules` with `@firebase/rules-unit-testing`: unauthenticated/unverified denial, client write denial on all collections, cross-candidate offer read IDOR denial, `offerConsentGrants` read access while active and immediate denial upon revocation, and admin-only `blacklistRecords` reads.
   - Verifies two independent `FirestoreRepository` server instances sharing the emulator persist onboarding/offers reliably and serialize concurrent offer-document transactions cleanly.
4. **React UI & Accessibility Tests (`/tests/ui-accessibility.test.tsx`)**
   - Renders `StatusBadge`, `UnauthorizedPage`, `OfferTrustAssistant`, and `UploadOfferPage` with `jsdom` + `@testing-library/react`, verifying semantic landmarks (`main`, headings), ARIA attributes (`aria-expanded`, `aria-label`), keyboard-accessible controls, and the opt-in AI extraction consent checkbox.
5. **Firestore Security Rules Linter & Structural Audit (`/firestore.rules.test.ts` & `eslint firestore.rules`)**
   - Verifies default-deny, zero hardcoded emails, server-only write lock, and all `firebase-blueprint.json` collection match blocks.

## Commands

```bash
# Run unit, API integration, UI accessibility, and rules structural suites
npm test

# Run Firebase security rules ESLint validator
npm run test:rules

# Run real Firestore Emulator security rules & persistence integration tests (requires JRE)
npm run test:emulator

# Run TypeScript typechecking
npm run lint
```
