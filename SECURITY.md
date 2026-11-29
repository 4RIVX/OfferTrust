# OfferTrust Security Architecture

## 1. Identity & Server-Validated RBAC

- **Authentication**: Firebase Authentication (Google Sign-In) issues short-lived ID tokens verified on the server via `firebase-admin/auth` (`verifyIdToken`).
- **Isolated Demo Mode**: Demo accounts (`isDemo: true`) authenticate with HMAC-SHA256 signed tokens scoped strictly to demo records (`uid.startsWith('demo_')`) and cannot access or mutate real production data.
- **No Client-Trusted Roles**: Every protected route derives `req.authContext` from the verified token and server-side user record. Frontend role headers or profile payloads cannot elevate privileges (`PLATFORM_ADMIN` and `PLACEMENT_COORDINATOR` cannot be self-assigned; `HR` and `COMPANY_ADMIN` remain unverified until approved by a `PLATFORM_ADMIN` or verified `COMPANY_ADMIN`).

## 2. Confidential Document Vault

- **Magic-Byte & Size Validation**: Every upload is checked for `%PDF-` magic bytes, MIME type, filename sanitization, and `MAX_PDF_UPLOAD_BYTES` (default 5 MB) prior to storage.
- **No Public URLs & No Firestore Blobs**: PDF binaries are stored outside `public/` and `dist/` (`.private_vault/` locally, or private GCS `private-offers/` bucket in production) and streamed only after server-side ownership/authorization checks (`GET /api/documents/:id/download`) with `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.
- **SHA-256 Fingerprinting & Duplicate Detection**: Cryptographic hashes and normalized text Jaccard similarity detect recycled or forged letters before manual adjudication.

## 3. Consent-First Compensation Privacy

- Compensation fields (`annualCtc`, `fixedCompensation`, `variableCompensation`) are masked (`compensationRedacted: true`) by default to external HR and Placement Coordinators (who also receive redacted candidate identifiers).
- Access requires an explicit `ConsentRequest` approved by the candidate with an expiration window (`expiresAt`) and instant revocation (`POST /api/consent/:id/revoke`).

## 4. Advisory AI Boundary

- `@google/genai` runs strictly server-side (`server/geminiExtractor.ts`) using `GEMINI_API_KEY`.
- Gemini output is schema-validated with Zod and treated purely as advisory extraction + anomaly signals (`aiExtraction` / `anomalyWarnings`). It never auto-verifies offers or auto-blacklists companies/users.

## 5. Firestore Rules & Audit Integrity

- `/firestore.rules` enforces default-deny, owner/role isolation, immutable `createdAt`/`uid` ownership fields, explicit field-level validation, and no client deletion of audit logs (`auditLogs`), verified evidence (`evidenceRecords`), or blacklist entries (`blacklistRecords`).
- Platform actions append structured events to `auditLogs` and surface evidence-backed appeals (`POST /api/blacklist/appeals`, `PATCH /api/blacklist/appeals/:id`).
