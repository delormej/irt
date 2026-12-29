# Local / container build from repository root:
#   docker build -f backend/Dockerfile -t irt-emotion-api .
# Note: Cloud Run deployment script uses `--no-build --base-image=python313 --run-upload`
# with vendored wheels + Procfile instead of building this Dockerfile via Cloud Build.
FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PYTHONPATH=/app/src:/app/cli/src

WORKDIR /app

COPY backend/requirements.txt /app/requirements.txt
RUN pip install --upgrade pip && pip install -r /app/requirements.txt

COPY backend/src/irt_cloud /app/src/irt_cloud
COPY backend/main.py /app/main.py
COPY cli/src/irt_cli/__init__.py /app/cli/src/irt_cli/__init__.py
COPY cli/src/irt_cli/model /app/cli/src/irt_cli/model

# Run as non-root user for defense-in-depth.
RUN useradd --create-home --uid 10001 appuser && chown -R appuser:appuser /app
USER appuser

EXPOSE 8080

CMD ["sh", "-c", "exec uvicorn main:app --host 0.0.0.0 --port ${PORT:-8080}"]
