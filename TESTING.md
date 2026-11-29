# OfferTrust Testing Guide

## Test Suites

1. **Pure Domain & Cryptographic Logic (`/tests/domain.test.ts`)**
   - PDF magic-byte (`%PDF-`) validation, malformed buffer rejection, size enforcement, SHA-256 deterministic hashing, filename sanitization, text normalization, Jaccard similarity duplicate scoring, consent active/expired/revoked state resolution, compensation redaction, and role route guards.
2. **Express API & RBAC Authorization Integration Tests (`/tests/api-security.test.ts`)**
   - Unauthenticated `401` enforcement across protected endpoints.
   - Server-side role validation & privilege-escalation prevention (`PLATFORM_ADMIN` and privileged roles blocked from self-assignment).
   - Valid PDF upload -> SHA-256 fingerprinting -> private storage persistence -> authorized download vs `403` cross-candidate access denial -> non-PDF signature rejection.
   - Candidate consent lifecycle: HR compensation redacted before approval, visible when active, immediately redacted upon revocation.
   - Company verification pending block on HR offer verification until Platform Admin approval, followed by verification, fraud reporting, admin evidence-based blacklisting, appeal creation, and audit log integrity.
3. **React UI & Accessibility Tests (`/tests/ui-accessibility.test.tsx`)**
   - Renders `LoginPage`, `UnauthorizedPage`, and `StatusBadge` with `jsdom` + `@testing-library/react`, asserting accessible headings, ARIA status labels, and explicit login/demo action controls.
4. **Firestore Security Rules Verification (`/firestore.rules.test.ts` & `eslint firestore.rules`)**
   - Static rules structure assertions + `@firebase/eslint-plugin-security-rules` validation across `firestore.rules`.

## Commands

```bash
# Run all Vitest unit, API integration, authorization, UI, and rules suites
npm test

# Run Firebase security rules ESLint validator
npm run test:rules

# Run TypeScript typechecking
npm run lint
```

## Latest Verified Execution

- `npm test` (`vitest run`): **4 test files passed, 21/21 tests passed**
  - `tests/domain.test.ts` (8 tests)
  - `firestore.rules.test.ts` (5 tests)
  - `tests/api-security.test.ts` (6 tests)
  - `tests/ui-accessibility.test.tsx` (2 tests)
- `npm run test:rules` (`eslint firestore.rules`): **Passed (0 errors, 0 warnings)**
- `npm run lint` (`tsc --noEmit`): **Passed (0 errors)**
- `npm run build` (`vite build`): **Passed**

