# OfferTrust Deployment Guide (Google Cloud Run)

## 1. Prerequisites

- Google Cloud Project (`data-blend-vc62s` or target deployment project)
- Enabled APIs: Cloud Run, Artifact Registry, Cloud Storage, Firebase Authentication, Cloud Firestore, Secret Manager / Gemini API
- Firebase configuration in `/firebase-applet-config.json` (or `FIREBASE_PROJECT_ID` / `FIRESTORE_DATABASE_ID` env vars)
- Deployed `/firestore.rules` and `/firestore.indexes.json`

## 2. Cloud Run Runtime Service Account IAM Permissions

Grant the Cloud Run runtime service account least-privilege access to Firestore and the private GCS bucket:

```bash
# Cloud Firestore authoritative data access
gcloud projects add-iam-policy-binding <PROJECT_ID> \
  --member="serviceAccount:<CLOUD_RUN_SERVICE_ACCOUNT>" \
  --role="roles/datastore.user"

# Firebase Auth ID token verification (if checking revoked tokens or managing claims)
gcloud projects add-iam-policy-binding <PROJECT_ID> \
  --member="serviceAccount:<CLOUD_RUN_SERVICE_ACCOUNT>" \
  --role="roles/firebaseauth.viewer"

# Private GCS bucket object read/write access + bucket metadata health checks
gcloud storage buckets add-iam-policy-binding gs://<GCS_BUCKET_NAME> \
  --member="serviceAccount:<CLOUD_RUN_SERVICE_ACCOUNT>" \
  --role="roles/storage.objectAdmin"

gcloud storage buckets add-iam-policy-binding gs://<GCS_BUCKET_NAME> \
  --member="serviceAccount:<CLOUD_RUN_SERVICE_ACCOUNT>" \
  --role="roles/storage.legacyBucketReader"
```

> **Preview Sandbox Note**: If running the preview server in an external sandbox environment where the runtime service account (`ais-sandbox@...`) lacks `roles/datastore.user` on `data-blend-vc62s`, `/api/health` will surface Firestore `PERMISSION_DENIED` (`503`) cleanly while the isolated demo sandbox remains usable for UI walkthroughs, and local testing can run against the Firestore Emulator (`npm run test:emulator`).

## 3. Private Google Cloud Storage Bucket Setup (Mandatory in Production)

OfferTrust never exposes offer letters via public URLs (`allUsers` / `allAuthenticatedUsers` must never be granted access). When `STORAGE_DRIVER=gcs` is configured without `GCS_BUCKET_NAME`, startup fails fast with zero fallback to local disk.

```bash
gcloud storage buckets create gs://offertrust-private-vault \
  --location=us-central1 \
  --uniform-bucket-level-access \
  --public-access-prevention
```

## 4. Environment Variables

Configure all variables in Cloud Run (never commit `.env` or secrets):

| Variable                        | Required in Production | Description                                                           |
| :------------------------------ | :--------------------- | :-------------------------------------------------------------------- |
| `PORT`                          | Auto by Cloud Run      | Server listening port (`0.0.0.0:$PORT`, defaults to `3000`)           |
| `NODE_ENV`                      | Yes (`production`)     | Enforces production hardening and serves built `dist/` SPA            |
| `DATABASE_DRIVER`               | Yes (`firestore`)      | Authoritative Cloud Firestore repository (`firebase-admin/firestore`) |
| `FIREBASE_PROJECT_ID`           | Optional override      | Overrides `projectId` from `firebase-applet-config.json`              |
| `FIRESTORE_DATABASE_ID`         | Optional override      | Overrides `firestoreDatabaseId` from `firebase-applet-config.json`    |
| `STORAGE_DRIVER`                | Yes (`gcs`)            | Private Google Cloud Storage adapter                                  |
| `GCS_BUCKET_NAME`               | Yes                    | Private GCS bucket name (fail-closed if missing)                      |
| `GEMINI_API_KEY`                | Yes                    | Server-side Gemini API key (Secret Manager)                           |
| `SESSION_SIGNING_SECRET`        | Yes if demo enabled    | 32+ character random HMAC secret (Secret Manager)                     |
| `BOOTSTRAP_ADMIN_EMAILS`        | Recommended            | Comma-separated verified emails provisioned as `PLATFORM_ADMIN`       |
| `ALLOWED_CORS_ORIGINS`          | Yes                    | Exact comma-separated allowed browser origins (no `*` wildcards)      |
| `ENABLE_DEMO_MODE`              | Recommended (`false`)  | Disables demo sandbox endpoints and tokens in production              |
| `FIREBASE_CHECK_REVOKED_TOKENS` | Recommended (`true`)   | Verifies Firebase ID tokens against revocation list                   |
| `MAX_PDF_UPLOAD_BYTES`          | Optional               | Max PDF upload size in bytes (default `5242880` = 5 MB)               |

## 5. Deploy Firestore Rules & Indexes

```bash
firebase deploy --only firestore:rules,firestore:indexes
```

## 6. Build & Deploy to Cloud Run

1. **Install cleanly, verify, and build production bundle (`dist/` + `server.js`)**:
   ```bash
   npm ci
   npm run lint
   npm test
   npm run test:rules
   npm run test:emulator
   npm run build
   ```
2. **Deploy to Cloud Run**:
   `package.json` requires Node.js `>=24.12.0`. This source deployment uses Cloud Run buildpacks (the project has no Dockerfile), which select Node from `package.json`'s `engines`; `npm start` runs the self-contained backend bundle (`server.js`), and `npm ci --omit=dev` installs its production runtime dependencies.
   ```bash
   gcloud run deploy offertrust \
     --source . \
     --region us-central1 \
     --allow-unauthenticated \
     --set-env-vars="NODE_ENV=production,DATABASE_DRIVER=firestore,STORAGE_DRIVER=gcs,GCS_BUCKET_NAME=offertrust-private-vault,ENABLE_DEMO_MODE=false,FIREBASE_CHECK_REVOKED_TOKENS=true,BOOTSTRAP_ADMIN_EMAILS=admin@yourdomain.com,ALLOWED_CORS_ORIGINS=https://your-service-url.a.run.app" \
     --set-secrets="GEMINI_API_KEY=GEMINI_API_KEY:latest,SESSION_SIGNING_SECRET=SESSION_SIGNING_SECRET:latest"
   ```
