# Phase 12 — Hosted Calibration Analysis API

**Status:** Implemented (Merged to `master`, live at https://irt-emotion.cloud.run/)  
**Master Plan:** [master_plan.md](../master_plan.md)  
**Target Components:** `backend/` (`irt-cloud`, FastAPI on Cloud Run), `cli/` (`irt_cli.model`), `pwa/` (`pwa/src/cloud/`), GCS (`gs://irt-emotion-cloud-rides`)  
**Architecture Docs:** [docs/cloud-backend-decisions.md](../../docs/cloud-backend-decisions.md) · [backend/README.md](../../backend/README.md)

---

## Concept & Rationale

Keep the full `numpy`/`scipy` fitting pipeline (`irt_cli.model` — `analyze.py` and `analyze_coastdown.py`) in Python rather than porting nonlinear optimization to TypeScript.

Wrap `irt_cli.model` directly in a lightweight FastAPI service hosted on Google Cloud Run (`us-east1`) without hardware dependencies (`openant`, `bleak`), so the PWA can upload Calibration Lab CSV/JSONL logs or analyze previously streamed cloud rides with no local Python setup.

*(The lightweight 2-parameter linear coastdown math in `analyze_coastdown.py` remains an optional candidate for pure-TS in-browser execution.)*

---

## Implemented Scope

- **Hosted Calibration API (`POST /api/v1/calibration/analyze`):**
  - Accepts both `multipart/form-data` (`.csv` or `.jsonl` upload with optional `magnet_type` and `mode`) and `application/json` (`CalibrationAnalyzeRideRequest` referencing a stored `ride_id`).
  - Wraps `irt_cli.model.analyze_coastdown.analyze_file` (`mode="coastdown"`) and `irt_cli.model.analyze.fit_base_curve` / `fit_eddy_current` (`mode="full"` when external PM windows suffice).
  - Returns firmware-ready `recommended_settings` (`drag`, `rr`, `gap_offset`, `k_gap`, `m_eff`), sanitized `coastdown` and `eddy_fit` payloads, and actionable `warnings`.
  - Persists inputs and results under `calibrations/YYYY/MM/DD/<cal_id>/` in GCS (or local/memory backends for dev/tests).
- **Phase 20 Live Analysis Integration:**
  - The same backend hosts `WS /api/v1/rides/{ride_id}/stream` (plus HTTP chunk fallback `POST /api/v1/rides/{ride_id}/chunks`) backed by `LivePhase20Analyzer` (online thermal ODE, §10 rolling metrics, step/disturbance tracking, gated Huber-RLS `θ = [c0, δF, κ]`, A2 lag cross-correlation, A3 comparison, A9 rider floor, and live feedback).
  - Rides are stored losslessly as gzipped chunks and assembled into `raw.jsonl` on finalize, enabling one-click post-ride Phase 12 analysis from the PWA Cloud Sync card.
- **Shared Bearer API Token Security (Option #1):**
  - Single Secret Manager secret `irt-api-token` (`IRT_API_TOKEN`, comma-separated for zero-downtime rotation), constant-time `hmac.compare_digest` verification, brute-force failed-auth rate limiting, `Cache-Control: no-store` on `/api/v1/auth/*`, and first-frame WS auth (`4401` on query-string tokens or missing auth).
  - Pure-stdlib auth with zero `cryptography`, `openant`, or `bleak` dependencies in `backend/requirements.txt`.
- **Verification:**
  - Unit and end-to-end integration tests in `backend/tests/` (`test_auth.py`, `test_storage.py`, `test_live_phase20.py`, `test_calibration_api.py`, `test_e2e_stream.py`) and PWA Vitest suites under `pwa/src/cloud/`.

## Deployment

Deployed automatically on pushes to `master` (matching `backend/**`, `pwa/**`, `cli/src/irt_cli/model/**`, or `cloudbuild.yaml`) via GCP Cloud Build ([`cloudbuild.yaml`](../../cloudbuild.yaml)) and the multi-stage [`backend/Dockerfile`](../../backend/Dockerfile) to Cloud Run service `irt-emotion-api` (`us-east1`, https://irt-emotion.cloud.run/). Manual fallback: `gcloud builds submit --project=irt-emotion-cloud --region=us-east1 --config=cloudbuild.yaml .` (or `PROJECT_ID="irt-emotion-cloud" ./backend/scripts/deploy_cloud_run.sh`).
