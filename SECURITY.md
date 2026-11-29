# OfferTrust Security Architecture

## 1. Identity & Server-Validated RBAC

- **Authentication**: Firebase Authentication (Google Sign-In) issues short-lived ID tokens verified on the server via `firebase-admin/auth` (`verifyIdToken`, optionally checking token revocation via `FIREBASE_CHECK_REVOKED_TOKENS=true`).
- **Verified Email Requirement**: Unverified email accounts (`email_verified !== true`) are blocked across protected onboarding, session, and business endpoints (`403 EMAIL_NOT_VERIFIED`).
- **Bootstrap Admin Governance**: Platform administrators are provisioned from `BOOTSTRAP_ADMIN_EMAILS` only when `email_verified === true` and audited (`BOOTSTRAP_ADMIN_PROVISIONED`). Zero admin emails are hardcoded in source code or `firestore.rules`.
- **Isolated Demo Mode**: Demo accounts (`isDemo: true`) operate in a segregated `InMemoryRepository` sandbox authenticated via HMAC-SHA256 tokens signed with `SESSION_SIGNING_SECRET` (minimum 32 characters enforced in production). Production deployments must set `ENABLE_DEMO_MODE=false`; this disables demo routes and rejects `demo.*` bearer tokens completely.
- **No Client-Trusted Roles**: Every protected route derives `req.authContext` from the verified token and authoritative Firestore user document.

## 2. Authoritative Firestore Persistence & Fail-Closed Configuration

- **Single Authoritative Writer**: All business mutations execute inside the Express backend using `FirestoreRepository` (`firebase-admin/firestore`) with Firestore `runTransaction` for multi-record state changes (offer + document linking, organization rejection revoking members, consent grants, fraud investigations, evidence-backed blacklisting, and appeals).
- **No Frontend Direct Writes**: Client-side Firestore writes are disabled across the frontend and blocked (`allow create, update, delete: if false;`) in `firestore.rules`.
- **Startup Production Guards**: `validateServerConfig` fails fast at startup if production runs without `DATABASE_DRIVER=firestore`, `STORAGE_DRIVER=gcs` with `GCS_BUCKET_NAME`, a strong `SESSION_SIGNING_SECRET` (when demo mode is active), or if `ALLOWED_CORS_ORIGINS` contains `*`.

## 3. Confidential Document Vault

- **Magic-Byte, MIME, & Size Validation**: Every upload checks `%PDF-` magic bytes, allowed PDF MIME types, filename sanitization, and `MAX_PDF_UPLOAD_BYTES` (default 5 MB) prior to storage.
- **Private GCS Bucket & Authenticated Streaming**: PDF binaries are stored outside `public/`/`dist/` in private Google Cloud Storage (`private-offers/<key>`) with uniform bucket-level access and public access prevention verified by `/api/health`. Downloads stream strictly through `GET /api/documents/:id/download` with `Cache-Control: no-store` and `X-Content-Type-Options: nosniff` after ownership/organization authorization checks. Zero public or signed URLs are exposed.
- **No Silent Storage Fallback**: Missing `GCS_BUCKET_NAME` or unreachable Cloud Storage throws `StorageUnavailableError` (`503`) rather than falling back to ephemeral local disk.

## 4. Consent-First Privacy & Cohort Suppression

- Compensation fields (`annualCtc`, `fixedCompensation`, `variableCompensation`) are masked (`compensationRedacted: true`) by default to external HR and Placement Coordinators.
- Access requires an explicit `ConsentRequest` / `OfferConsentGrant` approved by the candidate with an expiration timestamp and instant server-side revocation (`POST /api/consent/:id/revoke`).
- Aggregated analytics enforce currency separation and suppress cohorts smaller than `n = 3` (`suppressed: true`, `null` averages/medians/buckets).

## 5. Advisory AI Boundary & Evidence-Backed Enforcement

- `@google/genai` runs strictly server-side (`server/geminiExtractor.ts`) using `GEMINI_API_KEY`.
- Gemini output is Zod-validated and strictly advisory; offers are never auto-verified and entities are never auto-blacklisted. Blacklisting requires an active `Investigation` and an admin-verified `EvidenceRecord`.

## 6. Firebase Web API Key

- The Firebase Web API key is a public client identifier, not an authorization secret. Configure it with `VITE_FIREBASE_API_KEY` rather than committing it to source control.
- The Firebase Web API key must be restricted in Google Cloud Console by the production application’s HTTP referrers and limited to the Firebase APIs the client needs. Keep Firebase Authentication and Firestore authorization controls enabled; referrer restrictions are defense in depth, not access control.

## 7. Firestore Rules Invariants

- Rules use a default-deny catch-all, deny all client-side writes, and contain no hardcoded administrator emails; privileged access comes from server-provisioned profiles.
- Sensitive investigation, evidence, and blacklist collections are restricted to verified Platform Administrators. Offer reads require verified ownership, authorized organization membership, an administrator role, or an active, unexpired, unrevoked `offerConsentGrants/{offerId}_{uid}` grant.
- Every document ID path variable is validated against `^[a-zA-Z0-9_-]+$` with a maximum length of 128 characters.
- A valid consent grant permits an external HR read only until it is revoked or expires; revocation immediately removes access.
- Emulator adversarial checks cover role escalation through `/users/{uid}`, offer self-verification, cross-candidate reads, unconsented HR reads, consent revocation/expiry cut-off, blacklist enumeration, audit-log tampering, and reads or writes by users with unverified email.
