# OfferTrust Security Rules Specification

## 1. Data Invariants
1. Default-deny catch-all at the root of `/databases/{database}/documents`.
2. Backend Express API (Firebase Admin SDK) is the sole authoritative writer across all business collections (`allow create, update, delete: if false;` in `firestore.rules`).
3. Zero hardcoded admin email addresses in `firestore.rules` (Platform Admin privileges come strictly from server-provisioned `PLATFORM_ADMIN` profiles and `BOOTSTRAP_ADMIN_EMAILS`).
4. `blacklistRecords`, `investigations`, and `evidenceRecords` are strictly restricted to verified `PLATFORM_ADMIN` users.
5. `offers` reads require verified email ownership (`candidateUid`), `PLATFORM_ADMIN`, active organization membership, or an active unexpired/unrevoked `offerConsentGrants/{offerId}_{uid}` grant.
6. Every document ID path variable is validated with `isValidId(id)` (`^[a-zA-Z0-9_\\-]+$`, max 128 chars).

## 2. Adversarial Invariants (Verified via Firestore Emulator)
1. **Direct Client Privilege Escalation on `/users/{uid}`**: Client `setDoc` with `{ role: "PLATFORM_ADMIN" }` -> `PERMISSION_DENIED`.
2. **Direct Client Offer Self-Verification**: Client `updateDoc` on `/offers/{id}` with `{ verificationStatus: "VERIFIED" }` -> `PERMISSION_DENIED`.
3. **Cross-Candidate Offer Read (IDOR)**: Candidate B reads `/offers/offer_A` -> `PERMISSION_DENIED`.
4. **HR Unconsented Offer Read**: External HR reads `/offers/offer_A` without active grant -> `PERMISSION_DENIED`.
5. **Consented Read & Revocation Cut-Off**: External HR reads `/offers/offer_A` while `offerConsentGrants` is `APPROVED` and unexpired -> allowed; immediately returns `PERMISSION_DENIED` once revoked or expired.
6. **Blacklist Public Enumeration**: Candidate or HR reads/lists `/blacklistRecords` -> `PERMISSION_DENIED`.
7. **Audit Log Tampering**: Client updates or deletes `/auditLogs/{id}` -> `PERMISSION_DENIED`.
8. **Unverified Email Spoofing**: User with `email_verified == false` attempts any collection read/write -> `PERMISSION_DENIED`.
