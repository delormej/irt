# Multi-stage production image built from repository root:
#   docker build -f backend/Dockerfile -t irt-emotion-api .
# Used directly by Cloud Build (`cloudbuild.yaml`) for zero-secret E2E CI/CD.

# Stage 1: Build Vite PWA bundle (with mirrored DFU firmware release .zips if reachable)
FROM node:22-slim AS pwa-builder
WORKDIR /pwa
COPY pwa/package.json pwa/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY pwa/ ./
RUN node scripts/fetch-github-releases.mjs || true
ARG GIT_SHA=
ARG GIT_COMMIT_COUNT=
ENV GIT_SHA=${GIT_SHA} \
    GIT_COMMIT_COUNT=${GIT_COMMIT_COUNT}
RUN npm run build

# Stage 2: FastAPI backend + irt_cli.model physics + built PWA static assets
FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PYTHONPATH=/app/src:/app/cli/src \
    IRT_PWA_DIST_DIR=/app/pwa_dist

WORKDIR /app

COPY backend/requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt

COPY backend/src/irt_cloud /app/src/irt_cloud
COPY backend/main.py /app/main.py
COPY cli/src/irt_cli/__init__.py /app/cli/src/irt_cli/__init__.py
COPY cli/src/irt_cli/model /app/cli/src/irt_cli/model
COPY --from=pwa-builder /pwa/dist /app/pwa_dist

# Run as non-root user for defense-in-depth on Cloud Run.
RUN useradd --create-home --uid 10001 appuser && chown -R appuser:appuser /app
USER appuser

EXPOSE 8080

CMD ["python3", "main.py"]
