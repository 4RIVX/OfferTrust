# OfferTrust Deployment Guide (Google Cloud Run)

## 1. Prerequisites

- Google Cloud Project (`data-blend-vc62s` or your target project)
- Enabled APIs: Cloud Run, Artifact Registry, Cloud Storage, Firebase Authentication, Cloud Firestore, Secret Manager / Gemini API
- Firebase configuration in `/firebase-applet-config.json` and deployed `/firestore.rules` + `/firestore.indexes.json`

## 2. Environment Variables

Configure all variables in Cloud Run (never commit `.env` or secrets):

| Variable | Required | Description |
| :--- | :--- | :--- |
| `PORT` | Auto by Cloud Run | Server listening port (defaults to `3000`) |
| `NODE_ENV` | Yes (`production`) | Serves built `dist/` SPA and enables production hardening |
| `GEMINI_API_KEY` | Yes | Server-side Gemini API key (stored in Secret Manager) |
| `SESSION_SIGNING_SECRET` | Recommended | 32+ byte random hex string for demo/session HMAC signing |
| `STORAGE_DRIVER` | Recommended (`gcs`) | `"local"` (dev/single-instance) or `"gcs"` (private Cloud Storage) |
| `GCS_BUCKET_NAME` | Required if `gcs` | Name of the private GCS bucket (no public ACLs) |
| `MAX_PDF_UPLOAD_BYTES` | Optional | Max PDF upload size in bytes (default `5242880` = 5 MB) |
| `ALLOWED_CORS_ORIGINS` | Recommended | Comma-separated production origin URLs (e.g. Cloud Run URL) |

## 3. Private Google Cloud Storage Bucket Setup (Mandatory for Production)

OfferTrust never exposes offer letters via public URLs (`allUsers` / `allAuthenticatedUsers` must never be granted access).

```bash
# 1. Create a private bucket with uniform bucket-level access and public access prevention
gcloud storage buckets create gs://offertrust-private-vault \
  --location=us-central1 \
  --uniform-bucket-level-access \
  --public-access-prevention

# 2. Grant the Cloud Run runtime service account least-privilege object read/write access
gcloud storage buckets add-iam-policy-binding gs://offertrust-private-vault \
  --member="serviceAccount:<CLOUD_RUN_SERVICE_ACCOUNT>" \
  --role="roles/storage.objectAdmin"
```

When `STORAGE_DRIVER=gcs` and `GCS_BUCKET_NAME=offertrust-private-vault` are set, `server/storage.ts` automatically acquires Workload Identity / metadata access tokens and streams PDFs exclusively through authenticated `/api/documents/:id/download` routes.

## 4. Deploy Firestore Rules & Indexes

```bash
firebase deploy --only firestore:rules,firestore:indexes
```

## 5. Build & Deploy to Cloud Run

1. **Build frontend bundle & verify server**:
   ```bash
   npm ci
   npm run build
   npm test
   npm run test:rules
   ```
2. **Deploy source to Cloud Run** (Cloud Buildpacks / `package.json` `"start": "node server.ts"` on Node 22):
   ```bash
   gcloud run deploy offertrust \
     --source . \
     --region us-central1 \
     --allow-unauthenticated \
     --set-env-vars="NODE_ENV=production,STORAGE_DRIVER=gcs,GCS_BUCKET_NAME=offertrust-private-vault" \
     --set-secrets="GEMINI_API_KEY=GEMINI_API_KEY:latest,SESSION_SIGNING_SECRET=SESSION_SIGNING_SECRET:latest"
   ```
   *Note: If deploying behind an external Dockerfile, use `node:22-slim`, run `npm ci && npm run build`, expose `$PORT`, and run `CMD ["node", "server.ts"]`.*
