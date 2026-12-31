#!/usr/bin/env bash
set -euo pipefail

# Reproducible Cloud Run deployment script for irt-emotion-api.
# Uses `--no-build --base-image=python313 --run-upload` so Cloud Build API is not required.
# Note: `gcloud alpha run deploy` with `--no-build --base-image=python313` ignores Dockerfile
# and runs `Procfile` against the vendored Linux x86_64 wheels in ./vendor.
#
# Prerequisites (must already exist in the target GCP project):
#   - GCS bucket: $GCS_BUCKET (default: irt-emotion-cloud-rides)
#   - Secret Manager secret: $SECRET_API_TOKEN (default: irt-api-token)
#   - Runtime service account with object access to $GCS_BUCKET and
#     secretAccessor on $SECRET_API_TOKEN.
#
# Usage:
#   PROJECT_ID="my-gcp-project" ./backend/scripts/deploy_cloud_run.sh

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
REPO_ROOT="$(cd "${BACKEND_DIR}/.." && pwd)"

PROJECT_ID="${PROJECT_ID:-${GOOGLE_CLOUD_PROJECT:-}}"
BILLING_PROJECT="${BILLING_PROJECT:-${PROJECT_ID}}"
REGION="${REGION:-us-east1}"
SERVICE_NAME="${SERVICE_NAME:-irt-emotion-api}"
GCS_BUCKET="${GCS_BUCKET:-irt-emotion-cloud-rides}"
ALLOWED_ORIGINS="${ALLOWED_ORIGINS:-https://irt-emotion.cloud.run,https://delormej.github.io,http://localhost:5173,http://127.0.0.1:5173}"
SECRET_API_TOKEN="${SECRET_API_TOKEN:-irt-api-token}"

if [[ -z "${PROJECT_ID}" ]]; then
  echo "Error: PROJECT_ID (or GOOGLE_CLOUD_PROJECT) must be set." >&2
  exit 2
fi

# Vendor Linux x86_64 Python 3.13 wheels + cli/src/irt_cli/model (no openant/bleak)
# and stage the built PWA bundle into backend/pwa_dist for same-origin hosting.
VENDOR_DIR="${BACKEND_DIR}/vendor"
PWA_STAGE_DIR="${BACKEND_DIR}/pwa_dist"
cleanup() {
  rm -rf "${VENDOR_DIR}" "${PWA_STAGE_DIR}"
}
trap cleanup EXIT

rm -rf "${VENDOR_DIR}" "${PWA_STAGE_DIR}"
mkdir -p "${VENDOR_DIR}/cli_src/irt_cli"

python3 -m pip install \
  --target "${VENDOR_DIR}" \
  --platform manylinux_2_28_x86_64 \
  --platform manylinux2014_x86_64 \
  --implementation cp \
  --python-version 3.13 \
  --only-binary=:all: \
  -r "${BACKEND_DIR}/requirements.txt" \
  --quiet

cp "${REPO_ROOT}/cli/src/irt_cli/__init__.py" "${VENDOR_DIR}/cli_src/irt_cli/__init__.py"
cp -R "${REPO_ROOT}/cli/src/irt_cli/model" "${VENDOR_DIR}/cli_src/irt_cli/model"

(
  cd "${REPO_ROOT}/pwa"
  if [[ ! -d node_modules ]]; then
    npm ci --prefer-offline --no-audit --no-fund
  fi
  node scripts/fetch-github-releases.mjs || true
  npm run build
)
cp -R "${REPO_ROOT}/pwa/dist" "${PWA_STAGE_DIR}"

BILLING_ARGS=()
if [[ -n "${BILLING_PROJECT}" ]]; then
  BILLING_ARGS=(--billing-project="${BILLING_PROJECT}")
fi

# Use semicolon delimiter so comma-separated IRT_ALLOWED_ORIGINS is preserved verbatim.
CLOUDSDK_CORE_INTERACTIVE_UX_STYLE=OFF gcloud alpha run deploy "${SERVICE_NAME}" \
  --quiet \
  --project="${PROJECT_ID}" \
  "${BILLING_ARGS[@]}" \
  --region="${REGION}" \
  --source="${BACKEND_DIR}" \
  --no-build \
  --base-image=python313 \
  --run-upload \
  --labels=managed-by=antigravity \
  --allow-unauthenticated \
  --concurrency=80 \
  --timeout=3600 \
  --memory=1Gi \
  --cpu=1 \
  --min-instances=0 \
  --max-instances=4 \
  --update-env-vars="^;^PYTHONPATH=./vendor:./vendor/cli_src:./src:.;IRT_STORAGE_BACKEND=gcs;IRT_GCS_BUCKET=${GCS_BUCKET};IRT_REGION=${REGION};IRT_PWA_DIST_DIR=./pwa_dist;IRT_ALLOWED_ORIGINS=${ALLOWED_ORIGINS}" \
  --set-secrets="IRT_API_TOKEN=${SECRET_API_TOKEN}:latest"

SERVICE_URL="$(gcloud run services describe "${SERVICE_NAME}" \
  --quiet \
  --project="${PROJECT_ID}" \
  "${BILLING_ARGS[@]}" \
  --region="${REGION}" \
  --format='value(status.url)')"

echo "Deployed ${SERVICE_NAME} in ${REGION}: ${SERVICE_URL}"
echo "Health check: ${SERVICE_URL}/healthz"
