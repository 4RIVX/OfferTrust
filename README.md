# OfferTrust

[![CI](https://github.com/4RIVX/OfferTrust/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/4RIVX/OfferTrust/actions/workflows/ci.yml)

**Verified Offers. Transparent Hiring. Trusted Recruitment.**

> Secure AI-powered recruitment offer verification platform featuring duplicate detection, consent-based compensation sharing, fraud investigation, and evidence-backed accountability.

---

## 1. Chosen Vertical & Target Personas

- **Chosen Vertical**: **Recruitment and Hiring Technology (HRTech / Trust & Verification)**
- **Target Personas**:
  - **Candidates**: Job seekers who receive recruitment offer letters, need hash-based integrity checks and duplicate detection, and want strict control over who can view their compensation details.
  - **HR Professionals**: Verified recruiters and talent acquisition specialists who issue official offers, verify candidate-submitted letters for their organization, and request time-limited consent to view competing compensation.
  - **Company Administrators**: Organization owners who complete corporate domain/registration verification and manage authorized HR staff permissions (`canVerifyOffers`, `canIssueOffers`).
  - **Placement Coordinators**: University or institutional placement officers who monitor anonymized cohort verification progress and compensation trends without accessing individual candidate PII.
  - **Platform Administrators**: Trust & safety moderators who verify organizations, review fraud reports, independently verify forensic evidence, adjudicate evidence-backed blacklist decisions, and resolve appeals.

---

## 2. Problem Being Solved

Modern recruitment suffers from four interrelated trust failures:

1. **Forged and Tampered Offer Letters**: Unverified PDFs with inflated compensation or impersonated company branding circulate during salary negotiations and campus placements.
2. **Duplicate & Recycled Submissions**: Identical or slightly modified offer letters are submitted multiple times across teams or cohorts without detection.
3. **Unauthorized Compensation & PII Exposure**: Cross-company HR teams or third parties can gain visibility into candidate names, offer metadata, and confidential salary breakdowns without explicit candidate consent.
4. **Unaccountable Blacklisting**: Ad-hoc accusations or automated AI flags can unfairly harm candidates or recruiters without verified evidence, dual-control review, or an appeal process.

---

## 3. Solution Approach & Context-Aware Decision Logic

OfferTrust enforces **zero-trust, role-aware, and consent-gated** business logic across both the backend API and Firestore security rules:

- **Context-Aware RBAC & Organization Verification**:
  - Every API route enforces Firebase ID token verification (`email_verified == true`) and role checks (`CANDIDATE`, `HR`, `COMPANY_ADMIN`, `PLACEMENT_COORDINATOR`, `PLATFORM_ADMIN`).
  - `HR` and `COMPANY_ADMIN` users cannot issue or verify offers until their organization is `VERIFIED` and their `OrganizationMember` record is `ACTIVE` with explicit `canIssueOffers` / `canVerifyOffers` flags.
  - Self-verification is blocked: candidates cannot verify their own offers, and cross-organization verification is prohibited.
- **Consent-Gated Privacy & Cross-Company Isolation**:
  - HR search (`GET /api/offers`) is strictly scoped to the HR user's own organization. Cross-organization offers are discoverable **only** when the candidate has granted an active, non-expired, non-revoked consent (`isConsentActive`).
  - Revoking consent immediately terminates cross-company visibility and redacts compensation (`annualCtc: null`, `compensationRedacted: true`).
  - Placement Coordinators see anonymized cohort metrics only; cohorts with `n < 3` are automatically suppressed.
- **Evidence-Backed Accountability (No Auto-Blacklisting)**:
  - Evidence submissions (`POST /api/investigations/:id/evidence`) always start as `verifiedByAdmin: false`, support private file uploads with SHA-256 fingerprints, and must be independently verified via `POST /api/evidence/:id/verify` (submitter self-verification is blocked).
  - Blacklist decisions (`POST /api/blacklist/decisions`) are rejected unless backed by an independently verified evidence record belonging to the target investigation.
- **Role-Aware OfferTrust Assistant (`GET /api/assistant/guidance` & Header Drawer)**:
  - Dynamically inspects only the authenticated user's permitted workspace state to surface contextual guidance:
    - **Candidate**: Offer verification progress, duplicate warnings, and pending consent requests.
    - **HR**: Organization verification status, pending org reviews, and consent-gated compensation policy.
    - **Company Admin**: Offers awaiting verification and HR team permission governance.
    - **Placement Coordinator**: Anonymized cohort verification summary respecting `n < 3` suppression.
    - **Platform Admin**: Open fraud reports, unverified evidence awaiting review, pending orgs, and appeals.

## Challenge Expectations Mapped to Features

| Challenge expectation                           | OfferTrust feature                                                                                                                                                                                 |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Detect forged or tampered offer letters         | PDF signature validation, SHA-256 integrity fingerprints, AI-extracted anomaly warnings, and verified-company review. Hashes provide integrity and duplicate detection, not proof of authenticity. |
| Identify duplicate or recycled submissions      | Transactional SHA-256 duplicate checks plus advisory normalized-text similarity checks.                                                                                                            |
| Protect compensation and personal information   | Role- and organization-scoped APIs, default compensation redaction, explicit time-limited consent, and immediate revocation.                                                                       |
| Make fraud decisions accountable and appealable | Investigations with independently verified evidence, administrator-only decisions, audit records, and a formal appeals process; AI flags never trigger automatic enforcement.                      |

### Assistant Role × State → Action

| Role                  | Workspace state                                                | Suggested next action                                                                   |
| --------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Candidate             | No offers submitted                                            | Upload an offer letter for integrity checks and verification.                           |
| Candidate             | Consent request pending                                        | Review the request and approve, reject, or leave compensation hidden.                   |
| Candidate             | Offer verification pending                                     | Track verification progress and respond to organization requests.                       |
| HR                    | Organization or membership unverified                          | Ask an administrator to complete organization verification before reviewing offers.     |
| HR                    | Offer awaiting review                                          | Review the offer and record a verification decision.                                    |
| HR                    | Active consent available                                       | View only the candidate-approved compensation until consent expires or is revoked.      |
| Company Admin         | Offers awaiting verification or team permissions incomplete    | Review offers and manage explicit HR permissions.                                       |
| Placement Coordinator | Verified cohort data available                                 | Review anonymized metrics; cohorts smaller than three remain suppressed.                |
| Platform Admin        | Organization, evidence, investigation, or appeal awaits review | Review the corresponding record and act only under the evidence and dual-control rules. |

---

## 4. How the Solution Works (End-to-End Workflow)

1. **Authentication & Onboarding**: Users sign in via Firebase Authentication (Google Sign-In with verified email) or use the isolated Demo Sandbox (`InMemoryRepository`). Organization roles enter `VERIFICATION_PENDING` until a Platform Admin approves their organization.
2. **Private Document Upload & Hashing**: Candidates or verified HR upload a PDF offer letter (`POST /api/documents/upload`). The backend validates `%PDF-` magic bytes, computes a SHA-256 fingerprint, runs a Firestore transactional duplicate check (`findDocumentBySha256`), extracts text (`pdf-parse`), and stores the file in a private GCS bucket (never via public URLs; served only via authenticated `GET /api/documents/:id/download`).
3. **Offer Creation & 5-Stage Verification**: The offer is linked atomically (`createOfferWithDocument`) to prevent concurrent re-linking races. Verified HR/Company Admins verify or reject offers with immutable `VerificationEvent` and `AuditLog` records.
4. **Consent-Based Compensation Sharing**: External HR requests time-limited access (`POST /api/consent/request`). Candidates approve, reject, or immediately revoke consent (`POST /api/consent/:id/revoke`).
5. **Fraud Reporting, Evidence Verification & Appeals**: Any authenticated user can submit a fraud report, creating an `Investigation`. Evidence (with optional private file + SHA-256 hash) is attached unverified, verified by an independent Platform Admin, and used to support `CONFIRMED` blacklist decisions or `APPEAL` resolutions.

---

## 5. AI Integration & Its Limitations

- **Gemini Document Extraction (`/server/geminiExtractor.ts`)**: Uses the configurable `GEMINI_MODEL` (default `gemini-3.5-flash-lite`) on the backend to extract structured offer fields (company, role, CTC breakdown, dates) and flag potential anomalies. [Google lists this stable model ID](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite).
- **Role-Aware OfferTrust Assistant (`/api/assistant/guidance`, `src/components/OfferTrustAssistant.tsx`)**: Provides context-aware next-step guidance tailored to each role's permitted state.
- **Strict Non-Authoritative Guardrails**:
  - AI output is **advisory only** (validated with Zod).
  - AI **never** auto-approves or auto-rejects offers, **never** bypasses consent redaction, and **never** issues blacklist decisions.
  - When `GEMINI_API_KEY` is absent or unavailable, document upload and verification continue cleanly without blocking core workflows.

---

## 6. Assumptions & Limitations

- **Security & Privacy Assumptions**:
  - Production deployments require `NODE_ENV=production`, `DATABASE_DRIVER=firestore`, `STORAGE_DRIVER=gcs`, and a private `GCS_BUCKET_NAME` with **Uniform Bucket-Level Access** and **Public Access Prevention (`enforced`)**; startup fails fast otherwise.
  - Direct client writes to Firestore are denied by `firestore.rules`; all authoritative mutations occur server-side via `firebase-admin/firestore` transactions.
  - Demo sandbox data (`isDemo: true`) is strictly isolated in `InMemoryRepository` and can be disabled in production via `ENABLE_DEMO_MODE=false`.
- **Technical Assumptions & Limitations**:
  - Node.js `>=24.12.0` is required by the current Firebase SDK dependency tree.
  - Exact duplicate detection uses `O(1)` SHA-256 hash lookup + transactional uniqueness; optional normalized-text similarity comparison (`calculateTextSimilarity`) is advisory.
  - Live Cloud Run / GCS / Gemini runtime checks require GCP credentials and IAM permissions (`roles/datastore.user`, `roles/storage.objectAdmin`, `roles/storage.legacyBucketReader`).

---

## 7. Architecture Overview

- **Frontend (`/src`)**: React 19, TypeScript, Vite 8, Tailwind CSS v4, React Router, React Hook Form, Zod, Lucide React.
- **Backend (`server.ts`, `server/`)**: Express.js REST API, Helmet security headers, strict origin CORS policy, targeted rate limiting, centralized error handling (`503` on DB/Storage unavailability), and RBAC middleware.
  ```text
  server.ts — starts the HTTP server and serves the frontend
  server/
  ├── app.ts — configures Express middleware, mounts routers, and registers `/api/health`
  ├── assistant.ts — builds role-aware guidance from permitted workspace data
  ├── lib/
  │   └── routeHelpers.ts — shared route parsing and authorization helpers
  ├── middleware/
  │   └── auth.ts — authenticates requests and applies role checks
  ├── repositories/
  │   ├── demoSeed.ts — demo repository seed data
  │   ├── firestoreRepository.ts — production Firestore persistence
  │   ├── inMemoryRepository.ts — isolated demo and test persistence
  │   └── types.ts — repository contracts
  └── routes/
      ├── admin.ts — administrative overview endpoints
      ├── analytics.ts — analytics endpoints
      ├── appeals.ts — blacklist appeal endpoints
      ├── assistant.ts — assistant guidance endpoint
      ├── auditLogs.ts — audit log endpoints
      ├── auth.ts — authentication, session, and profile endpoints
      ├── blacklist.ts — blacklist decision endpoints
      ├── consent.ts — consent request and lifecycle endpoints
      ├── documents.ts — document upload and download endpoints
      ├── investigations.ts — fraud report, investigation, and evidence endpoints
      ├── notifications.ts — notification listing and read-state endpoints
      ├── offers.ts — offer creation, listing, and verification endpoints
      ├── organizations.ts — organization verification and membership endpoints
      └── types.ts — shared router dependency contract
  ```
- **Database & Storage**: Cloud Firestore (`FirestoreRepository`) with transactions + `GcsPrivateStorageAdapter` for private PDFs and evidence attachments.

---

## 8. Installation, Running, Testing & Deployment

1. **Install dependencies**:
   ```bash
   npm ci
   ```
2. **Configure environment**:
   Copy `.env.example` to `.env` and supply `VITE_FIREBASE_*` client configuration, `GEMINI_API_KEY`, `DATABASE_DRIVER`, `STORAGE_DRIVER`, `GCS_BUCKET_NAME`, `SESSION_SIGNING_SECRET`, `BOOTSTRAP_ADMIN_EMAILS`, and `ALLOWED_CORS_ORIGINS`. `VITE_FIREBASE_API_KEY` is a public client key; restrict its HTTP referrers in Google Cloud Console.
3. **Run development server**:
   ```bash
   npm run dev
   ```
   Binds to `0.0.0.0:3000` (or `PORT`) and serves both `/api/*` and the Vite React client.
4. **Run automated tests, rules lint, & Firestore Emulator verification**:
   ```bash
   npm run lint
   npm test
   npm run test:coverage
   npm run test:rules
   npm run test:emulator
   ```
   `npm run test:coverage` starts the Firestore Emulator and runs all tests with coverage enabled. The default `npm test` command excludes the emulator test. Non-emulator coverage is **60.38% lines** (60.30% statements, 53.07% branches, and 58.12% functions); emulator-backed coverage is **73.76% lines** (73.27% statements, 60.30% branches, and 82.67% functions). Thresholds are mode-specific: 58/58/51/56% without the emulator and 72/71/58/81% with it (lines/statements/branches/functions).
5. **Build and run production bundle**:
   ```bash
   npm run build
   NODE_ENV=production DATABASE_DRIVER=firestore STORAGE_DRIVER=gcs GCS_BUCKET_NAME=<bucket> npm start
   ```
   (`npm run build` outputs the frontend SPA in `dist/` and bundles the backend into `server.js` via `esbuild`.)

## Additional Documentation

- [SECURITY.md](./SECURITY.md) — RBAC, Firestore rules, private document handling, analytics suppression, and audit controls.
- [DEPLOYMENT.md](./DEPLOYMENT.md) — Cloud Run deployment, Cloud Firestore & GCS IAM setup, production validation, and environment variables.
- [TESTING.md](./TESTING.md) — Automated unit, API integration, concurrency, Firestore Emulator rules/persistence, UI/accessibility, and rules lint suites.
