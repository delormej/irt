"""Environment-driven configuration for the IRT Cloud Run backend."""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal, Optional

logger = logging.getLogger(__name__)

StorageBackendName = Literal["gcs", "local", "memory"]

DEFAULT_ALLOWED_ORIGINS = (
    "https://irt-emotion.cloud.run",
    "https://delormej.github.io",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
)
DEFAULT_REGION = "us-west4"
DEFAULT_LOCAL_STORAGE_DIR = str(Path(__file__).resolve().parents[2] / ".local_storage")
DEFAULT_PWA_DIST_DIR = Path(__file__).resolve().parents[2] / "pwa_dist"


@dataclass(frozen=True)
class Settings:
    """Runtime settings loaded from environment variables."""

    storage_backend: StorageBackendName = "local"
    gcs_bucket: str = ""
    local_storage_dir: str = DEFAULT_LOCAL_STORAGE_DIR
    region: str = DEFAULT_REGION
    api_tokens: tuple[str, ...] = field(default=(), repr=False)
    allowed_origins: tuple[str, ...] = DEFAULT_ALLOWED_ORIGINS
    pwa_dist_dir: Optional[str] = None
    auth_rate_limit_requests: int = 30
    auth_rate_limit_window_seconds: int = 60
    max_upload_bytes: int = 25 * 1024 * 1024
    is_cloud_run: bool = False


def _parse_origins(raw: str) -> tuple[str, ...]:
    return tuple(item.strip().rstrip("/") for item in raw.split(",") if item.strip())


def _parse_api_tokens(raw: str) -> tuple[str, ...]:
    return tuple(item.strip() for item in raw.split(",") if item.strip())


def _read_positive_int(env_name: str, default: int) -> int:
    raw = os.environ.get(env_name, "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError as exc:
        raise RuntimeError(f"Environment variable {env_name!r} must be an integer, got {raw!r}.") from exc
    if value <= 0:
        raise RuntimeError(f"Environment variable {env_name!r} must be > 0, got {value}.")
    return value


def load_settings() -> Settings:
    """Load runtime configuration from environment variables with fail-closed Cloud Run guards."""
    is_cloud_run = bool(os.environ.get("K_SERVICE", "").strip())
    gcs_bucket = os.environ.get("IRT_GCS_BUCKET", "").strip()

    raw_backend = os.environ.get("IRT_STORAGE_BACKEND", "").strip().lower()
    if not raw_backend:
        storage_backend: StorageBackendName = "gcs" if gcs_bucket else "local"
    elif raw_backend in ("gcs", "local", "memory"):
        storage_backend = raw_backend  # type: ignore[assignment]
    else:
        raise RuntimeError(
            f"Invalid IRT_STORAGE_BACKEND={raw_backend!r}; expected 'gcs', 'local', or 'memory'."
        )

    if storage_backend == "gcs" and not gcs_bucket:
        raise RuntimeError("IRT_GCS_BUCKET must be set when IRT_STORAGE_BACKEND='gcs'.")

    local_storage_dir = os.environ.get("IRT_LOCAL_STORAGE_DIR", "").strip() or DEFAULT_LOCAL_STORAGE_DIR
    region = os.environ.get("IRT_REGION", "").strip() or DEFAULT_REGION

    api_tokens = _parse_api_tokens(os.environ.get("IRT_API_TOKEN", ""))
    if not api_tokens:
        if is_cloud_run:
            raise RuntimeError(
                "Missing required secret environment variable 'IRT_API_TOKEN' in Cloud Run (K_SERVICE is set)."
            )
        logger.warning(
            "IRT_API_TOKEN is not set; all authenticated endpoints will fail closed (401)."
        )

    raw_origins = os.environ.get("IRT_ALLOWED_ORIGINS")
    allowed_origins = DEFAULT_ALLOWED_ORIGINS if raw_origins is None else _parse_origins(raw_origins)

    raw_pwa_dist = os.environ.get("IRT_PWA_DIST_DIR", "").strip()
    if raw_pwa_dist:
        pwa_dist_dir: Optional[str] = raw_pwa_dist
    elif (DEFAULT_PWA_DIST_DIR / "index.html").is_file():
        pwa_dist_dir = str(DEFAULT_PWA_DIST_DIR)
    else:
        pwa_dist_dir = None

    return Settings(
        storage_backend=storage_backend,
        gcs_bucket=gcs_bucket,
        local_storage_dir=local_storage_dir,
        region=region,
        api_tokens=api_tokens,
        allowed_origins=allowed_origins,
        pwa_dist_dir=pwa_dist_dir,
        auth_rate_limit_requests=_read_positive_int("IRT_AUTH_RATE_LIMIT_REQUESTS", 30),
        auth_rate_limit_window_seconds=_read_positive_int("IRT_AUTH_RATE_LIMIT_WINDOW_SECONDS", 60),
        is_cloud_run=is_cloud_run,
    )
