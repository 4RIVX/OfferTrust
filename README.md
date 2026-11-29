# OfferTrust

**Verified Offers. Transparent Hiring. Trusted Recruitment.**

OfferTrust is a full-stack recruitment offer verification platform connecting candidates, HR professionals, companies, placement coordinators, and platform administrators to prevent fake offer letters, duplicate offer submissions, misleading compensation claims, and unauthorized access to confidential recruitment records.

## Architecture Overview

- **Frontend (`/src`)**: React 19, TypeScript, Vite, Tailwind CSS v4, React Router, React Hook Form, Zod, Lucide React.
- **Backend (`/server.ts`, `/server/*`)**: Express.js REST API, Helmet security headers, strict CORS, rate limiting, centralized error handling, role-based authorization middleware (`CANDIDATE`, `HR`, `COMPANY_ADMIN`, `PLACEMENT_COORDINATOR`, `PLATFORM_ADMIN`).
- **Authentication & Database**: Firebase Authentication (Google Sign-In) with server-side `firebase-admin/auth` ID token verification (`verifyIdToken`), Cloud Firestore security rules (`firestore.rules`, `firebase-blueprint.json`, `firestore.indexes.json`), and a persistent server store (`.offertrust_data/offertrust-db.json`) with isolated synthetic demo mode (`isDemo: true`).
- **Private Document Vault (`/server/storage.ts`)**: Pluggable `PrivateDocumentStorageAdapter` supporting a local private vault outside `public/`/`dist/` (`.private_vault/`) and Google Cloud Storage (`GcsPrivateStorageAdapter`) via authenticated `/api/documents/:id/download` streaming—never public URLs.
- **Document Processing & Advisory AI (`/server/geminiExtractor.ts`)**: PDF signature validation (`%PDF-`), SHA-256 cryptographic fingerprinting, text extraction (`pdf-parse`), exact & normalized similarity duplicate detection, and server-side Gemini structured extraction validated with Zod (`gemini-4-hydrogen`) strictly as advisory evidence.

## Quick Start

1. **Install dependencies**:
   ```bash
   npm install
   ```
2. **Configure environment**:
   Copy `.env.example` to `.env` and supply `GEMINI_API_KEY` (and optional storage/CORS settings).
3. **Run development server**:
   ```bash
   npm run dev
   ```
   Server binds to `0.0.0.0:3000` (or `PORT` env var) and serves both `/api/*` and the Vite React client.
4. **Run automated tests & security checks**:
   ```bash
   npm test
   npm run test:rules
   npm run lint
   ```
5. **Build and run production server**:
   ```bash
   npm run build
   NODE_ENV=production npm start
   ```

## Core Roles & Workflows

- **Candidate**: Upload PDF offer letters, track 5-stage verification progress, update offer acceptance lifecycle separately from verification status, approve/time-limit/revoke compensation consent, submit fraud reports, and file appeals.
- **HR**: Request explicit time-limited compensation access (never granted by default), view redacted vs consented compensation, issue company offers, verify authentic offers, and flag suspicious letters.
- **Company Admin**: Manage organization profile, submit registration/domain verification, manage authorized HR staff, and issue/verify organization offers.
- **Placement Coordinator**: Monitor anonymized cohort analytics and verification progress while respecting candidate compensation privacy.
- **Platform Admin**: Review organization verifications, investigate fraud reports, record verified evidence, make restricted evidence-based blacklist decisions, adjudicate appeals, and inspect the append-only audit log.

## Additional Documentation

- [SECURITY.md](./SECURITY.md) — RBAC, Firestore rules, private document handling, and audit controls.
- [DEPLOYMENT.md](./DEPLOYMENT.md) — Cloud Run deployment, private GCS bucket setup, and environment variables.
- [TESTING.md](./TESTING.md) — Automated unit, integration, authorization, UI/accessibility, and rules tests.
