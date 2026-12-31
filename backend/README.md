# IRT Cloud Backend (`irt-cloud`)

FastAPI service (`irt-emotion-api`) for **Phase 12** (hosted calibration analysis wrapping `irt_cli.model`) and **Phase 20** (live ERG/PM ride streaming, persistence, and online feedback/RLS analysis).

Designed for Google Cloud Run (`us-east1`, project `irt-emotion-cloud`) with Google Cloud Storage (`gs://irt-emotion-cloud-rides`) and **Option #1 Shared Bearer API Token (`IRT_API_TOKEN`)** auth — zero secrets embedded in the PWA bundle and zero native crypto/hardware dependencies.

## Local Development

```bash
cd backend
export IRT_API_TOKEN="dev-local-token-change-me"
uv run uvicorn main:app --reload --port 8080
```

When `K_SERVICE` is unset (local dev), the backend defaults to `IRT_STORAGE_BACKEND=local` storing objects under `backend/.local_storage/`. If `IRT_API_TOKEN` is unset locally, authenticated endpoints fail closed with `401`.

Verify locally:

```bash
curl -fsS http://localhost:8080/healthz
curl -fsS -H "Authorization: Bearer ${IRT_API_TOKEN}" http://localhost:8080/api/v1/auth/verify
```

## Running Tests

```bash
cd backend
uv run pytest -v
```

`pytest` adds `src` and `../cli/src` to `pythonpath` so `irt_cli.model` is reused directly without installing hardware-only dependencies (`openant`, `bleak`).

## Core API Routes

All `/api/v1/*` REST routes require `Authorization: Bearer <token>`.

- `GET /healthz` — unauthenticated service status, storage backend, and region
- `GET /api/v1/auth/verify` — verify Bearer API token (`Cache-Control: no-store`)
- `POST /api/v1/rides` — create a ride (optional `client_name`, `metadata`, `session_meta`)
- `POST /api/v1/rides/import` — single-request multipart upload of local `.jsonl`, `.jsonl.gz`, or Calibration Lab `.csv` logs with timestamp preservation, CSV conversion, SHA-256 deduplication (`_import_hashes/`), and immediate summary generation
- `GET /api/v1/rides` — list recent rides (`?limit=50`)
- `GET /api/v1/rides/{ride_id}` — fetch ride manifest
- `WS /api/v1/rides/{ride_id}/stream` — live telemetry stream (first-frame `{"type":"auth","token":"..."}` required; query-string tokens rejected with `4401`)
- `POST /api/v1/rides/{ride_id}/chunks` — HTTP chunk upload fallback (JSON `{chunk_index, lines}`, raw NDJSON, or gzip)
- `GET /api/v1/rides/{ride_id}/raw` — lossless reconstructed `raw.jsonl`
- `GET /api/v1/rides/{ride_id}/analysis` — latest `LiveAnalysisSnapshot`
- `GET /api/v1/rides/{ride_id}/summary` — finalized `RideSummaryReport`
- `POST /api/v1/rides/{ride_id}/finalize` — assemble `raw.jsonl` and generate final summary report
- `GET /api/v1/analytics/fleet` — cross-ride fleet analytics summary and chronological trend series (`?limit=25`)
- `POST /api/v1/calibration/analyze` — accepts `multipart/form-data` (`.csv`/`.jsonl` upload) or `application/json` (`CalibrationAnalyzeRideRequest` referencing a stored `ride_id`)

Batch upload local logs from the command line (stdlib-only, no extra packages):

```bash
export IRT_API_TOKEN="..."
python3 backend/scripts/upload_local_logs.py ~/Downloads/irt-*.jsonl data/bench_2026/
```

## Environment Variables

| Variable | Required in Cloud Run | Default | Purpose |
| --- | --- | --- | --- |
| `IRT_API_TOKEN` | Yes (fails to boot if missing) | `""` (fails closed `401`) | Shared Bearer API token(s); comma-separated list enables zero-downtime rotation |
| `IRT_STORAGE_BACKEND` | Yes | `gcs` if bucket set, else `local` | `gcs`, `local`, or `memory` |
| `IRT_GCS_BUCKET` | When `gcs` | `""` | Persistent GCS bucket name |
| `IRT_REGION` | No | `us-east1` | Reported region metadata |
| `IRT_ALLOWED_ORIGINS` | No | GitHub Pages + localhost Vite | Comma-separated CORS allowlist |
| `IRT_AUTH_RATE_LIMIT_REQUESTS` | No | `30` | Failed-auth attempts allowed per window per IP |
| `IRT_AUTH_RATE_LIMIT_WINDOW_SECONDS` | No | `60` | Sliding rate-limit window (seconds) |
| `IRT_PWA_DIST_DIR` | No | auto-detects `./pwa_dist` | Optional path to built Vite `pwa/dist` served at `/` |

## Cloud Run Deployment (`--no-build --base-image=python313 --run-upload`)

1. Ensure `gs://irt-emotion-cloud-rides`, Secret Manager secret `irt-api-token`, and runtime service account IAM bindings exist (see [docs/cloud-backend-decisions.md](../docs/cloud-backend-decisions.md#cloud-run-deployment--operations-runbook)).
2. Deploy with:

```bash
PROJECT_ID="irt-emotion-cloud" ./backend/scripts/deploy_cloud_run.sh
```

The script vendors Linux x86_64 Python 3.13 wheels from `backend/requirements.txt` plus `cli/src/irt_cli/__init__.py` and `cli/src/irt_cli/model/` into gitignored `backend/vendor/`, builds and stages `pwa/dist` into gitignored `backend/pwa_dist/` (both cleaned up on exit), and runs `gcloud alpha run deploy irt-emotion-api --no-build --base-image=python313 --run-upload`, executing `Procfile` without needing Cloud Build.

### Automated CI/CD (Cloud Build E2E)

Production deployments run inside GCP via [`cloudbuild.yaml`](../cloudbuild.yaml) and the multi-stage [`backend/Dockerfile`](./Dockerfile) (building `pwa/dist` + FastAPI + `irt_cli.model`), pushing to Artifact Registry with [`backend/ar-cleanup-policy.json`](./ar-cleanup-policy.json) (`keepCount: 2`). GitHub Actions ([`.github/workflows/ci-cloud.yml`](../.github/workflows/ci-cloud.yml)) stays strictly **read-only** (`contents: read`, zero GCP auth) and runs `backend`, `cli`, and `pwa` tests/builds.

Manual Cloud Build deploy:

```bash
gcloud builds submit --project=irt-emotion-cloud --region=us-east1 --config=cloudbuild.yaml .
```

See [ADR-008](../docs/cloud-backend-decisions.md#adr-008-automated-cloud-run-cicd-via-cloud-build-read-only-github-ci) for full setup details.

## Token Rotation

Update the `irt-api-token` secret to `<new-token>,<old-token>`, redeploy/update the Cloud Run revision, update your browsers in the PWA Cloud Console tab, then remove `<old-token>` from the secret and update the revision again.

## Security Hygiene

- Never commit `.env*`, service-account keys, API tokens, or `backend/vendor/`.
- Verify `openant`, `bleak`, and `cryptography` are absent from `backend/requirements.txt` and `backend/pyproject.toml`.
