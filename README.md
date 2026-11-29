# OfferTrust

**Verified Offers. Transparent Hiring. Trusted Recruitment.**

OfferTrust is a full-stack recruitment offer verification platform connecting candidates, HR professionals, companies, placement coordinators, and platform administrators to prevent fake offer letters, duplicate offer submissions, misleading compensation claims, and unauthorized access to confidential recruitment records.

## Architecture Overview

- **Frontend (`/src`)**: React 19, TypeScript, Vite, Tailwind CSS v4, React Router, React Hook Form, Zod, Lucide React.
- **Backend (`/server.ts`, `/server/*`)**: Express.js REST API, Helmet security headers, strict origin CORS policy, targeted rate limiting, centralized error handling (`DatabaseUnavailableError` / `StorageUnavailableError` -> `503`), and role-based authorization middleware (`CANDIDATE`, `HR`, `COMPANY_ADMIN`, `PLACEMENT_COORDINATOR`, `PLATFORM_ADMIN`).
- **Authentication & Authoritative Database**: Firebase Authentication (Google Sign-In) with server-side `firebase-admin/auth` ID token verification (`verifyIdToken`), Cloud Firestore (`firebase-admin/firestore`) as the sole authoritative backend persistence layer via `FirestoreRepository` with Firestore transactions, strict client write denial in `firestore.rules`, and isolated synthetic demo sandboxing (`InMemoryRepository`, `isDemo: true`) that never touches production data.
- **Private Document Vault (`/server/storage.ts`)**: `PrivateDocumentStorageAdapter` supporting Google Cloud Storage (`GcsPrivateStorageAdapter`) with uniform bucket-level access & public access prevention checks in production, and a local non-public vault directory in dev—strictly mediated via authenticated `/api/documents/:id/download` streaming with zero public URLs.
- **Document Processing & Advisory AI (`/server/geminiExtractor.ts`)**: PDF signature validation (`%PDF-`), SHA-256 cryptographic fingerprinting, text extraction (`pdf-parse`), exact & normalized similarity duplicate detection, and server-side Gemini structured extraction validated with Zod strictly as advisory evidence.
- **Analytics & Privacy Safeguards (`/server/analytics.ts`)**: Real verification duration computed from verification request/event timestamps (`null` when 0 decided offers), strict per-currency aggregation (`USD`, `INR`, etc.), and automatic cohort suppression (`suppressed: true`, `n < 3`) to protect individual compensation privacy.

## Quick Start

1. **Install dependencies**:
   ```bash
   npm ci
   ```
2. **Configure environment**:
   Copy `.env.example` to `.env` and supply `GEMINI_API_KEY`, `DATABASE_DRIVER`, `STORAGE_DRIVER`, `GCS_BUCKET_NAME`, `SESSION_SIGNING_SECRET`, `BOOTSTRAP_ADMIN_EMAILS`, and `ALLOWED_CORS_ORIGINS`.
3. **Run development server**:
   ```bash
   npm run dev
   ```
   Server binds to `0.0.0.0:3000` (or `PORT` env var) and serves both `/api/*` and the Vite React client.
4. **Run automated tests, rules checks, & Firestore Emulator verification**:
   ```bash
   npm test
   npm run test:rules
   npm run test:emulator
   npm run lint
   ```
5. **Build and run production bundle**:
   ```bash
   npm run build
   NODE_ENV=production npm start
   ```
   (`npm run build` outputs the frontend SPA in `dist/` and bundles the backend into `server.js` via `esbuild`.)

## Core Roles & Workflows

- **Candidate**: Upload PDF offer letters, track 5-stage verification progress, update offer acceptance lifecycle separately from verification status, approve/time-limit/revoke compensation consent, submit fraud reports, and file appeals.
- **HR**: Request explicit time-limited compensation access (never granted by default), view redacted vs consented compensation, issue company offers, verify authentic offers, and flag suspicious letters.
- **Company Admin**: Manage organization profile, submit registration/domain verification, manage authorized HR staff, and issue/verify organization offers.
- **Placement Coordinator**: Monitor anonymized cohort analytics and verification progress while respecting candidate compensation privacy (`n < 3` suppression and candidate PII redaction).
- **Platform Admin**: Review organization verifications, investigate fraud reports, record verified evidence, make restricted evidence-based blacklist decisions, adjudicate appeals, and inspect the append-only audit log.

## Additional Documentation

- [SECURITY.md](./SECURITY.md) — RBAC, Firestore rules, private document handling, analytics suppression, and audit controls.
- [DEPLOYMENT.md](./DEPLOYMENT.md) — Cloud Run deployment, Cloud Firestore & GCS IAM setup, production validation, and environment variables.
- [TESTING.md](./TESTING.md) — Automated unit, API integration, concurrency, Firestore Emulator rules/persistence, UI/accessibility, and rules lint suites.
