# IRT Cloud Backend — Architectural Decision Records

This document records the architectural decisions, security model, storage schema, analysis design, and operational runbook for the Inside Ride e-Motion hosted backend (`backend/`), covering **Phase 12** (hosted calibration API) and **Phase 20** (live ERG/PM ride streaming and analysis).

---

## ADR-001: FastAPI on Cloud Run Reusing `irt_cli.model` Without Hardware or Crypto Dependencies

**Status:** Accepted  
**Context:** The full nonlinear physics and calibration fitting stack (`EddyCurrentModel`, `analyze_coastdown.py`, `analyze.py`) already lives in `cli/src/irt_cli/model` and relies on `numpy` and `scipy`. The `cli` package also declares hardware I/O dependencies (`openant`, `bleak`, PyUSB) unsuitable for serverless containers.

**Decision:** Deploy a standalone **FastAPI + Uvicorn + WebSockets** service (`irt-emotion-api`, package `irt-cloud` in `backend/`) on **Google Cloud Run** in `us-west4` (GCP project `irt-emotion-cloud`) that imports `irt_cli.model` directly via `PYTHONPATH` / vendored source staging without installing `openant`, `bleak`, or `cryptography`.

**Rationale:**
- Single source of truth for physics, eddy-current LUTs (`fitted_params.json`), small/large magnet specs, and coastdown math — zero drift between CLI and backend.
- Pure-stdlib `hmac.compare_digest` bearer-token verification removes native crypto dependencies (`cryptography`), keeping the container/vendor bundle lean and fast to deploy via Cloud Run `--no-build --base-image=python313 --run-upload`.
- Cloud Run supports long-lived WebSocket connections (`--timeout=3600`, `--concurrency=80`), scales to zero (`--min-instances=0`) for near-zero idle cost, and handles bursty calibration fits (`1 vCPU / 1 GiB`).

**Alternatives Considered:**
- *Porting `scipy.optimize` coastdown/Smythe fits to TypeScript in the PWA:* Rejected due to maintenance cost and risk of divergence from CLI validation results.
- *Installing full `irt-cli` package in the container:* Rejected because of unnecessary USB/BLE dependencies and larger attack surface.
- *Cloud Functions (2nd gen):* Rejected because persistent bidirectional WebSockets for live telemetry streaming are awkward outside Cloud Run services.

**Trade-offs:**
- Requires vendoring Linux x86_64 Python 3.13 wheels plus `cli/src/irt_cli/model` (and `__init__.py`) into gitignored `backend/vendor/` during `--no-build` deploys (cleaned up automatically on exit).
- Warm REST analyzers and failed-auth rate limiter buckets are per-instance; Cloud Run scaling limits (`--max-instances=4`) keep state locality predictable while persistent truth always lives in GCS.

---

## ADR-002: Shared Bearer API Token (`IRT_API_TOKEN`)

**Status:** Accepted (Option #1)  
**Context:** The IRT PWA is publicly hosted on GitHub Pages (`https://delormej.github.io/irt/`), so no secrets may be embedded in the JS bundle. At the same time, this backend serves a single owner/lab workflow where minimal operational friction and zero auth-database state are high priorities.

**Decision:** Authenticate all REST and WebSocket endpoints with a **Shared Bearer API Token** configured via the `IRT_API_TOKEN` environment variable (backed by Secret Manager secret `irt-api-token` in Cloud Run):
1. **No secrets in the PWA bundle:** The user pastes the API URL, token, and optional `client_name` (e.g., `"Garage Laptop"`) into the PWA Cloud Sync card; `localStorage` stores it locally in the browser only.
2. **REST authentication:** Every `/api/v1/*` request requires `Authorization: Bearer <token>`. Verification runs constant-time `hmac.compare_digest` across **all** configured tokens without early return (`verify_api_token`).
3. **Token rotation without downtime:** `IRT_API_TOKEN` accepts a **comma-separated list** of valid tokens (e.g., `new-token,old-token`). Add a new token in Secret Manager, roll out a revision, update clients, then remove the old token.
4. **Connection verification endpoint:** `GET /api/v1/auth/verify` lets the PWA validate credentials immediately on save and returns `{ "ok": true, "service": "irt-emotion-api", "version": "0.1.0" }`.
5. **First-frame WebSocket authentication ONLY:** Clients must send `{"type":"auth","token":"<api_token>"}` as the first frame within 5 s. Query-string tokens (`?token=...`) are ignored and rejected with close code `4401`. Successful auth replies with `{"type":"auth_ok","ride_id":"..."}`.
6. **Fail-closed defaults & hardening:**
   - Cloud Run (`K_SERVICE` set) refuses to boot if `IRT_API_TOKEN` is missing or empty.
   - Local dev logs a warning and fails closed (`401`) on all authenticated routes when unset.
   - HTTPS-only in production (Cloud Run managed TLS).
   - `Cache-Control: no-store` and `Pragma: no-cache` on `/api/v1/auth/*`, plus `X-Content-Type-Options: nosniff` globally.
   - Bounded sliding-window failed-auth `RateLimiter` (`30` failures / `60 s` per client IP; rightmost `X-Forwarded-For` entry on Cloud Run) returning HTTP `429` or WS `4401` (`code: "rate_limited"`).

**Rationale:**
- Simplest, zero-dependency, zero-state security model that keeps the public PWA bundle secret-free while protecting all ride data and compute endpoints.
- Supports smooth zero-downtime key rotation via comma-separated Secret Manager values.
- First-frame WS auth prevents token leakage into Cloud Run HTTP access logs, browser history, or proxy referer headers.

**Alternatives Considered:**
- *Device-bound ECDSA P-256 pairing codes + Web Crypto IndexedDB keystore + challenge-response HS256 JWTs:* Passed over for now because the extra complexity (admin bootstrap secret, `mint_pairing_code.py`, `#pair=` deep links, `cryptography` native dependency, IndexedDB `CryptoKey` lifecycle, and GCS device registry) outweighed the benefit for a single-owner lab service. Can be layered back in later if multi-user/untrusted device onboarding is needed.
- *OAuth / Google Sign-In / Firebase Auth:* Rejected to avoid third-party auth SDK weight, consent screens, and extra GCP services.

**Trade-offs:**
- Shared token has no per-device revocation; rotating out a lost/compromised device requires updating the token in Secret Manager and re-entering it on remaining trusted browsers.
- Rides are tagged with an informational `client_name` string rather than isolated per-cryptographic-device identity.

---

## ADR-003: GCS Persistent Object Layout & `StorageBackend` Abstraction

**Status:** Accepted  
**Context:** The backend needs durable storage for incremental ride telemetry chunks, lossless reconstructed JSONL logs, live/final Phase 20 analysis outputs, and Phase 12 calibration artifacts — without provisioning a relational database or Firestore.

**Decision:** Define an abstract [`StorageBackend`](file:///home/antigravity/delormej/irt/backend/src/irt_cloud/storage.py) with three implementations (`GCSStorageBackend`, `LocalStorageBackend`, `InMemoryStorageBackend`), all enforcing strict POSIX path-traversal validation (`validate_storage_path`, `validate_storage_prefix`). Persist all objects in `gs://irt-emotion-cloud-rides` using this layout:

```text
_rides/
  <ride_id>.json                       # ride_id -> {ride_id, client_name, storage_prefix, created_at}
_import_hashes/
  <sha256>.json                        # Normalized content SHA-256 -> existing imported ride_id (dedup)
rides/
  YYYY/MM/DD/<ride_id>/
    manifest.json                      # Status, client_name, transport, counts, bytes, metadata
    session_meta.json                  # Optional PWA SessionMetadata snapshot
    chunks/
      chunk-000000.jsonl.gz            # Gzipped JSONL chunks (lossless)
      chunk-000001.jsonl.gz
    raw.jsonl                          # Lossless concatenated JSONL written on finalize
    analysis/
      live_latest.json                 # Latest LiveAnalysisSnapshot
      summary.json                     # Final RideSummaryReport
calibrations/
  YYYY/MM/DD/<cal_id>/
    input/<sanitized_filename>         # Original uploaded CSV or ride JSONL
    result.json                        # Serialized CalibrationAnalyzeResponse
```

**Rationale:**
- Zero database operations/cost; writing small gzipped chunks during a ride keeps memory low and survives mid-ride disconnects.
- Assembling `raw.jsonl` on finalize enables single-file downloads and direct compatibility with CLI tools.
- Date-partitioned prefixes (`YYYY/MM/DD/<id>`) simplify lifecycle management and manual inspection.

**Alternatives Considered:**
- *Firestore for metadata + GCS for blobs:* Rejected to minimize moving parts and permissions; low ride counts fit cleanly in indexed GCS objects.
- *Appending directly to a single GCS object:* Not natively supported (GCS objects are immutable).

**Trade-offs:**
- Listing rides reads index entries and manifests (`O(N)` GETs, bounded by `limit <= 200`), which is fast for personal/lab archives but would benefit from a database if archives grew into thousands of rides.

---

## ADR-004: Live Phase 20 Analysis Engine

**Status:** Accepted  
**Context:** During ERG validation rides (Phase 20), riders need real-time feedback on tracking accuracy, step settle time, disturbance recovery, servo chatter, drum heating, and residual model bias without waiting for post-ride Python scripts.

**Decision:** Implement [`LiveErgAnalyzer`](file:///home/antigravity/delormej/irt/backend/src/irt_cloud/analysis/live_erg.py) consuming `antRecorder.ts` JSONL records (decoded fields **and** raw ANT+/BLE hex fallbacks) and maintaining:
- **Online virtual drum thermal ODE** integrating `ΔT_drum` using `EddyCurrentModel` (`c_drum`, `h0`, `h1`, clamped `dt <= 10 s`, `ΔT <= 120 °C`).
- **§10 rolling steady-state metrics** (after 15 s post-step settle wait and with no active disturbance): bias, 3 s rolling PM RMSE, `% within ±5 W / ±10 W`, cross-zone spread (`mag_off >= 1600`, `light >= 1180`, `high < 1180`), and servo moves/min (`|Δservo| >= 2`).
- **Step & disturbance detection:** ERG target steps `|ΔW| >= 20 W` track overshoot and `t5` (first time `|PM_3s - target| <= 5 W` held for 5 s). Disturbances trigger on `cadence` jumps `>= 8 rpm` or `shift`/`cadence`/`stand`/`sit`/`sprint` markers and track recovery back within `±5 W`.
- **Gated Huber-weighted Recursive Least Squares (RLS):** estimates `θ = [c0_w, delta_f_n, kappa]` against `y = PM - P_model` with forgetting factor `λ = 0.995`, Huber threshold `15 W`, box bounds, covariance trace cap `500`, and gating (`v > 3 m/s`, `PM > 25 W`, `servo < 1990`, `|dv/dt| < 0.25 m/s²`, `dt >= 0.2 s`).
- **A2 PM lag cross-correlation:** resamples `P_model + P_inertia` and `PM` onto a 0.5 s grid over `[-1.0 s, +4.0 s]` (120 s rolling window live; full ride on summary).
- **A3 model comparison & A9 rider floor:** compares `raw_model`, `constant_offset_c0`, and `rls_3param` on gated samples; pools within-target Welford variance of `PM_3s` to quantify irreducible rider variability.
- **Actionable feedback items:** emits categorized `info`/`ok`/`warn`/`alert` messages (missing PM zero-offset confirmation, >15 s missing PM stream, tracking error tiers, step settle speed, RLS bias suggestion, servo chatter `> 30 moves/min`, drum heating `ΔT >= 15 °C`).

**Rationale:**
- Online `O(1)`-per-packet updates (3×3 RLS, bounded buffers) run effortlessly on 1 vCPU while streaming at full ANT+/BLE packet rates.
- Dual decoded + raw hex parsing guards against sparse client logs and ensures BLE (`0x2AD2`/`0x2A63`) and ANT+ (`0x10`/`0x19`/`0xF1`/`0xF5`/PM `0x10`) streams are handled uniformly.

**Trade-offs:**
- If a WebSocket reconnects mid-ride onto a fresh Cloud Run instance, the live analyzer starts from the new connection's packets; however, finalization always replays the **complete** reconstructed `raw.jsonl` so `summary.json` is exact regardless of reconnects.

---

## ADR-005: Phase 12 Calibration Analysis API

**Status:** Accepted  
**Context:** Calibration Lab CSVs and ANT+ JSONL sweep logs require `numpy`/`scipy` processing to fit `F_rr`, `K_drag`, `m_eff`, `k_gap` / `gap_offset`, and (when external PM data is present) Smythe eddy-current parameters.

**Decision:** Expose a unified `POST /api/v1/calibration/analyze` endpoint supporting both:
- `multipart/form-data` uploads (`.csv` or `.jsonl` file, optional `magnet_type` and `mode` fields), and
- `application/json` (`CalibrationAnalyzeRideRequest`: `{ ride_id, magnet_type?, mode }`) analyzing any stored ride.

Both paths persist the raw input and JSON result under `calibrations/YYYY/MM/DD/<cal_id>/` and delegate to [`analyze_calibration_bytes`](file:///home/antigravity/delormej/irt/backend/src/irt_cloud/analysis/calibration_api.py), which wraps `irt_cli.model.analyze_coastdown.analyze_file` and (when `mode="full"` and PM windows suffice) `irt_cli.model.analyze.fit_base_curve` / `fit_eddy_current`. Non-finite floats (`NaN`/`Inf`) and numpy scalars are sanitized recursively before JSON serialization.

**Rationale:**
- Single canonical endpoint avoids route duplication and lets both the Calibration Lab CSV uploader and the Ride History "Analyze" button share identical schemas and storage semantics.
- Malformed JSONL lines are dropped with a warning rather than aborting the entire analysis.

**Trade-offs:**
- Runs synchronously in the request path (acceptable for typical seconds-long coastdown/sweep files inside Cloud Run's timeout); very large multi-hour full fits could move to async jobs if ever needed.

---

## ADR-006: PWA Auto-Streaming Architecture

**Status:** Accepted  
**Context:** Riders connect via WebUSB ANT+ or Web Bluetooth FTMS/Admin, and the PWA must stream telemetry transparently without blocking riding UI or losing packets on flaky garage Wi-Fi.

**Decision:**
- Persist non-bundle user settings (`apiUrl`, `apiToken`, `clientName`, `autoStreamEnabled`, `rideMetadata`) in browser `localStorage` via [`cloudConfigStorage.ts`](file:///home/antigravity/delormej/irt/pwa/src/cloud/cloudConfigStorage.ts).
- Expose an observer subscription (`subscribeRawLogLine`) wired from `AntSessionRecorder` and trainer hooks into [`useCloudStream`](file:///home/antigravity/delormej/irt/pwa/src/cloud/useCloudStream.ts).
- Verify backend URL & token via `GET /api/v1/auth/verify` in [`CloudClient`](file:///home/antigravity/delormej/irt/pwa/src/cloud/cloudClient.ts) (`Authorization: Bearer <token>` on every REST call).
- Encapsulate transport resilience inside [`CloudStreamManager`](file:///home/antigravity/delormej/irt/pwa/src/cloud/cloudStreamManager.ts):
  - **WebSocket-first** (`wss://.../api/v1/rides/{ride_id}/stream`) with `{ type: 'auth', token }` as the first frame (never in the URL query string).
  - Buffers JSONL lines (capped at `10,000` lines), flushes batches every `1 s` or `15` lines.
  - **Exponential backoff reconnect** (`1 s` base, capped at `30 s`).
  - **Automatic HTTP chunk fallback** (`POST /api/v1/rides/{ride_id}/chunks`) whenever the WebSocket is unavailable/reconnecting, re-queuing failed batches at the front with restored `chunk_index` ordering.
  - Clean drain + `POST /api/v1/rides/{ride_id}/finalize` on stop or device disconnect.
- Surface telemetry in two UI locations using domain naming (no phase labels in app code):
  - [`LiveErgAnalysisCard`](file:///home/antigravity/delormej/irt/pwa/src/components/LiveErgAnalysisCard.tsx) renders live tracking, step settle, RLS `θ`, PM lag, and feedback on both the **Live Ride** screen (and Calibration Lab) and the **Cloud Console** tab.
  - [`CloudConsoleView`](file:///home/antigravity/delormej/irt/pwa/src/components/CloudConsoleView.tsx) provides a dedicated **Cloud Console** tab with live feedback + quick markers, cross-ride fleet analytics (`GET /api/v1/analytics/fleet`), inline SVG tracking/drift trend charts, interactive ride report inspection, drag-and-drop multi-file local log import (`POST /api/v1/rides/import` for `.jsonl`, `.jsonl.gz`, and Calibration Lab `.csv` with SHA-256 deduplication), calibration fitting, and connection settings (`CloudSyncCard`).

**Rationale:**
- Observer decoupling keeps `AntSessionRecorder` unaware of cloud networking; disabling auto-stream or leaving the backend unconfigured imposes zero network overhead.
- HTTP chunk fallback ensures no ride data is lost even through restrictive proxies or temporary WS drops.

**Trade-offs:**
- No automatic key exchange or refresh tokens; users simply paste the rotated token when rotating `irt-api-token`.

---

## ADR-007: Same-Origin PWA Hosting on Cloud Run (Branch Testing)

**Status:** Accepted  
**Context:** A single free `.cloud.run` domain (`https://irt-emotion.cloud.run`) maps to one Cloud Run service rather than a GCS bucket + API path split. To test the Phase 12 / Phase 20 stack end-to-end without merging into `master` (which continues to publish the public standalone PWA to GitHub Pages), we want the Cloud Run service to also serve the built Vite PWA bundle.

**Decision:**
- Stage `pwa/dist` into gitignored `backend/pwa_dist/` during `backend/scripts/deploy_cloud_run.sh` (included in Cloud Run source upload via `backend/.gcloudignore`).
- Configure `IRT_PWA_DIST_DIR=./pwa_dist` in Cloud Run. FastAPI registers `/` and `/{full_path:path}` **after** all `/api/v1/*`, `/healthz`, and WebSocket routes:
  - `/api/*` misses return JSON `404` (never HTML).
  - Path traversal (`..`) and escapes outside `dist_root` return `404`.
  - Hashed `assets/*` files are served with `Cache-Control: public, max-age=31536000, immutable`; `index.html`, `sw.js`, `registerSW.js`, `manifest.webmanifest`, and `workbox-*.js` use `Cache-Control: no-cache`; other static assets use `public, max-age=3600`.
- In `pwa/src/cloud/cloudConfigStorage.ts`, `defaultApiUrl()` automatically defaults the **Backend URL** to `window.location.origin` when served over HTTP(S) from a non-`*.github.io`, non-Vite-dev (`localhost:5173`) host.

**Rationale:**
- Zero extra GCP cost (no Load Balancer), single origin (no CORS preflight), frontend/backend revisions stay locked together, and repeat opens load instantaneously from the Vite PWA Service Worker cache.
- Leaves `master` and GitHub Pages completely unaffected until ready to merge.

**Trade-offs:**
- Uncached first visits wake Cloud Run (`--min-instances=0`, ~2–4 s cold start).
- `localStorage` is per-origin, so settings/custom workouts saved on `delormej.github.io/irt` do not carry over automatically to `irt-emotion.cloud.run`.

---

## ADR-008: Automated Cloud Run CI/CD via Cloud Build (Read-Only GitHub CI)

**Status:** Accepted (supersedes earlier GitHub Actions + WIF draft)
**Context:** A security and complexity audit compared GitHub Actions + Workload Identity Federation (WIF) against Google Cloud Build. Although neither shares `IRT_API_TOKEN` across platforms, Cloud Build keeps all build/deploy authority strictly inside GCP with fewer moving parts and lower third-party CI supply-chain exposure.

**Decision:**
- Build and deploy end-to-end inside GCP using [`cloudbuild.yaml`](../cloudbuild.yaml) and a multi-stage [`backend/Dockerfile`](../backend/Dockerfile) (Stage 1: `node:22-slim` builds `pwa/dist`; Stage 2: `python:3.13-slim` installs `backend/requirements.txt` and copies `backend/`, `cli/src/irt_cli/model/`, and `pwa/dist`).
- Keep root [`.dockerignore`](../.dockerignore) strict so VCS, secrets, local venvs, firmware, docs, and datasets never enter the build context.
- Store images in Artifact Registry (`us-west4-docker.pkg.dev/irt-emotion-cloud/irt-emotion-api/irt-emotion-api`) with [`backend/ar-cleanup-policy.json`](../backend/ar-cleanup-policy.json) (`keepCount: 2`, pruning older tagged/untagged images to stay within the 0.5 GB Always Free storage tier).
- Use `logging: CLOUD_LOGGING_ONLY` so Cloud Build does not create an extra GCS log bucket.
- Keep GitHub Actions ([`.github/workflows/ci-cloud.yml`](../.github/workflows/ci-cloud.yml)) **strictly read-only** (`permissions: { contents: read }`, zero `id-token: write`, zero GCP auth) running `backend` pytest, `cli` pytest, and `pwa` tests/build.
- Retain `backend/scripts/deploy_cloud_run.sh` for manual `--no-build --run-upload` fallback if ever needed.

**Rationale:**
- Zero third-party GitHub Actions hold GCP deploy permissions.
- Eliminates WIF pools, OIDC provider conditions, GitHub repo variables, and cross-platform `manylinux` wheel vendoring.
- Cloud Build offers 2,500 Always Free `e2-standard-2` build-minutes/month, and Artifact Registry offers 0.5 GB Always Free storage/month.

**Trade-offs:**
- Connecting `delormej/irt` to Cloud Build requires a one-time interactive GitHub App OAuth step in the GCP Console ([Cloud Build Triggers](https://console.cloud.google.com/cloud-build/triggers?project=irt-emotion-cloud&utm_source=antigravity)).
- Firmware-release mirroring triggers on branch push/manual trigger rather than a native GitHub `release: published` webhook.

---

## Bearer Auth & Live Streaming Sequence

```mermaid
sequenceDiagram
    autonumber
    actor Rider
    participant PWA as PWA (Browser)
    participant API as FastAPI (irt-emotion-api)
    participant GCS as GCS Bucket

    Rider->>PWA: Enter API URL, Bearer API Token, & Client Name
    PWA->>API: GET /api/v1/auth/verify (Authorization: Bearer <token>)
    API->>API: RateLimiter + constant-time hmac.compare_digest
    API-->>PWA: {"ok": true, "service": "irt-emotion-api", "version": "0.1.0"}

    PWA->>API: POST /api/v1/rides (Authorization: Bearer <token>)
    API->>GCS: Store manifest.json & _rides/<ride_id>.json
    API-->>PWA: {ride_id, manifest, ws_path}

    PWA->>API: WS connect /api/v1/rides/{ride_id}/stream
    PWA->>API: {"type": "auth", "token": "<api_token>"} (first frame)
    API-->>PWA: {"type": "auth_ok", "ride_id"}

    loop During ride (1 s / 15 lines)
        PWA->>API: {"type": "lines", "lines": [...], "chunk_index": N}
        API->>GCS: Put chunks/chunk-00000N.jsonl.gz & analysis/live_latest.json
        API-->>PWA: {"type": "ack", "chunk_index", "lines_accepted", "total_lines"}
        API-->>PWA: {"type": "analysis", "snapshot": LiveAnalysisSnapshot}
        Note over PWA,API: If WS drops -> HTTP POST /api/v1/rides/{ride_id}/chunks
    end

    PWA->>API: {"type": "finalize"} or POST /api/v1/rides/{ride_id}/finalize
    API->>GCS: Write raw.jsonl, analysis/summary.json, update manifest.json
    API-->>PWA: {"type": "finalized", "summary": RideSummaryReport}
```

---

## Cloud Run Deployment & Operations Runbook

### 1. One-Time Privileged GCP Setup (project `irt-emotion-cloud`, region `us-west4`)

Run as a project owner/admin:

```bash
PROJECT_ID="irt-emotion-cloud"
REGION="us-west4"
BUCKET="irt-emotion-cloud-rides"
SECRET="irt-api-token"

# Enable required APIs (Cloud Build API is NOT required when using --no-build --run-upload)
gcloud services enable \
  run.googleapis.com \
  secretmanager.googleapis.com \
  storage.googleapis.com \
  --project="${PROJECT_ID}"

# Create persistent GCS bucket (uniform bucket-level access, no public access)
gcloud storage buckets create "gs://${BUCKET}" \
  --project="${PROJECT_ID}" \
  --location="${REGION}" \
  --uniform-bucket-level-access \
  --public-access-prevention

# Create Secret Manager secret for IRT_API_TOKEN (never commit this value)
gcloud secrets create "${SECRET}" --replication-policy="automatic" --project="${PROJECT_ID}"
python3 -c 'import secrets; print(secrets.token_urlsafe(32), end="")' \
  | gcloud secrets versions add "${SECRET}" --data-file=- --project="${PROJECT_ID}"

# Grant the Cloud Run runtime service account least-privilege access
PROJECT_NUMBER="$(gcloud projects describe "${PROJECT_ID}" --format='value(projectNumber)')"
RUNTIME_SA="${PROJECT_NUMBER}-compute@developer.gserviceaccount.com"

gcloud storage buckets add-iam-policy-binding "gs://${BUCKET}" \
  --member="serviceAccount:${RUNTIME_SA}" \
  --role="roles/storage.objectAdmin"

gcloud secrets add-iam-policy-binding "${SECRET}" \
  --project="${PROJECT_ID}" \
  --member="serviceAccount:${RUNTIME_SA}" \
  --role="roles/secretmanager.secretAccessor"
```

*(Prefer a dedicated service account instead of the default compute SA for tighter least-privilege isolation in production.)*

### 2. Deploying Updates (`--no-build --base-image=python313 --run-upload`)

```bash
PROJECT_ID="irt-emotion-cloud" ./backend/scripts/deploy_cloud_run.sh
```

The script:
1. Installs Linux x86_64 Python 3.13 binary wheels from `backend/requirements.txt` into gitignored `backend/vendor/` (no `openant`, `bleak`, or direct `cryptography` dependency — `cryptography` is only pulled transitively by `google-auth`).
2. Copies `cli/src/irt_cli/__init__.py` and `cli/src/irt_cli/model/` into `backend/vendor/cli_src/irt_cli/`.
3. Deploys `irt-emotion-api` to `us-west4` using `gcloud alpha run deploy --no-build --base-image=python313 --run-upload` (ignoring `Dockerfile` and running `Procfile` against `./vendor`).
4. Cleans up `backend/vendor/` automatically on exit.

Verify deployment:

```bash
SERVICE_URL="https://<service-url>"
curl -fsS "${SERVICE_URL}/healthz"

TOKEN="$(gcloud secrets versions access latest --secret=irt-api-token --project=irt-emotion-cloud)"
curl -fsS -H "Authorization: Bearer ${TOKEN}" "${SERVICE_URL}/api/v1/auth/verify"
```

### 3. Rotating `IRT_API_TOKEN` (Zero Downtime)

1. Generate a new token (`python3 -c 'import secrets; print(secrets.token_urlsafe(32))'`).
2. Add a new Secret Manager version containing **`<new-token>,<old-token>`** so both tokens are accepted simultaneously.
3. Deploy a new Cloud Run revision (or update the service) so `latest` is picked up.
4. Paste `<new-token>` into each browser's Cloud Sync card and click verify.
5. Add a final Secret Manager version containing only **`<new-token>`** and roll the revision again to invalidate `<old-token>`.
