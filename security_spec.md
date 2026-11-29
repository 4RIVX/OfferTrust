# OfferTrust Security Rules Specification (Phase 0 TDD)

## 1. Data Invariants
1. Default-deny catch-all at the root of `/databases/{database}/documents`.
2. Users can never self-assign `PLATFORM_ADMIN` or `VERIFIED` onboarding status on profile creation or update.
3. Candidates cannot verify their own offers (`verificationStatus` cannot be set to `VERIFIED` by `candidateUid`).
4. `auditLogs` and `verificationEvents` are append-only: no ordinary user may update or delete any record.
5. `blacklistRecords` are strictly restricted to `PLATFORM_ADMIN` (never publicly listable or readable by unverified users).
6. `consentRequests` can only be approved, rejected, or revoked by `candidateUid == request.auth.uid`, and never modified after revocation.
7. Every document ID path variable is validated with `isValidId(id)` (`^[a-zA-Z0-9_\\-]+$`, max 128 chars).
8. Every `create` uses `hasAll` + `hasOnly` and validates server timestamp `request.time`.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Self-Privilege Escalation on User Create**: `{ uid: "u1", role: "PLATFORM_ADMIN", onboardingState: "VERIFIED" }` -> MUST return `PERMISSION_DENIED`.
2. **Shadow Field Injection on User Update**: `{ displayName: "Alice", isAdmin: true }` -> MUST return `PERMISSION_DENIED`.
3. **Candidate Self-Verifying Offer**: Candidate updates `/offers/off1` with `{ verificationStatus: "VERIFIED" }` -> MUST return `PERMISSION_DENIED`.
4. **Cross-Candidate Offer Read (IDOR)**: Candidate B calls `get(/offers/off_candidate_A)` -> MUST return `PERMISSION_DENIED`.
5. **HR Reading Unowned/Unapproved Offer Compensation**: HR from Org B calls `get(/offers/off_org_A)` -> MUST return `PERMISSION_DENIED`.
6. **HR Approving Own Consent Request**: Requesting HR updates `/consentRequests/cr1` with `{ status: "APPROVED" }` -> MUST return `PERMISSION_DENIED`.
7. **Audit Log Tampering**: Any non-admin attempts `update` or `delete` on `/auditLogs/log1` -> MUST return `PERMISSION_DENIED`.
8. **Blacklist Public Enumeration**: Candidate or HR calls `list` or `get` on `/blacklistRecords` -> MUST return `PERMISSION_DENIED`.
9. **Resource Poisoning via Oversized ID**: Path `/offers/<2000-char-string>` -> MUST return `PERMISSION_DENIED`.
10. **Unverified Email Spoofing**: Request with matching admin email but `request.auth.token.email_verified == false` -> MUST return `PERMISSION_DENIED`.
11. **Terminal State Mutation**: Modifying an `auditLogs` or `verificationEvents` record or changing a `REVOKED` consent back to `APPROVED` -> MUST return `PERMISSION_DENIED`.
12. **Blanket Collection Scraping**: Unscoped `list` query on `/users` or `/offers` by an ordinary user -> MUST return `PERMISSION_DENIED`.
