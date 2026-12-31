"""FastAPI application factory for the IRT Cloud Run backend."""

from __future__ import annotations

import asyncio
import csv
import gzip
import hashlib
import io
import json
import logging
import math
import re
import secrets
import time
import zlib
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal, Optional

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response

from irt_cloud import __version__
from irt_cloud.auth import (
    AuthError,
    RateLimiter,
    extract_bearer_token,
    validate_ride_id,
    verify_api_token,
)
from irt_cloud.config import Settings, load_settings
from irt_cloud.schemas import (
    AuthVerifyResponse,
    CalibrationAnalyzeResponse,
    CalibrationAnalyzeRideRequest,
    ChunkUploadResponse,
    CreateRideRequest,
    CreateRideResponse,
    FinalizeRideRequest,
    FinalizeRideResponse,
    FleetAnalyticsResponse,
    FleetRidePoint,
    HealthResponse,
    ImportRideResponse,
    LiveAnalysisSnapshot,
    RideListResponse,
    RideManifest,
    RideSummaryReport,
    RideUserMetadata,
)
from irt_cloud.storage import StorageBackend, build_storage_backend

logger = logging.getLogger(__name__)

RIDE_INDEX_PREFIX = "_rides"
IMPORT_HASH_PREFIX = "_import_hashes"
WS_AUTH_TIMEOUT_S = 5.0
WS_FLUSH_LINE_THRESHOLD = 25
WS_FLUSH_INTERVAL_S = 5.0
WS_SNAPSHOT_INTERVAL_S = 1.0
WS_SNAPSHOT_LINE_THRESHOLD = 4
WS_CLOSE_UNAUTHORIZED = 4401

_SAFE_FILENAME_RE = re.compile(r"[^A-Za-z0-9._-]+")
_FILENAME_TS_RE = re.compile(
    r"(?P<y>20\d{2})[-_]?(?P<mo>\d{2})[-_]?(?P<d>\d{2})[_T-]?(?P<h>\d{2})[-_:]?(?P<mi>\d{2})[-_:]?(?P<s>\d{2})"
)


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _utc_iso(dt: Optional[datetime] = None) -> str:
    return (dt or _utc_now()).isoformat().replace("+00:00", "Z")


def _ride_index_path(ride_id: str) -> str:
    return f"{RIDE_INDEX_PREFIX}/{ride_id}.json"


def _import_hash_path(sha256: str) -> str:
    return f"{IMPORT_HASH_PREFIX}/{sha256}.json"


def _sanitize_filename(filename: Optional[str]) -> str:
    base = Path(filename or "upload.csv").name
    cleaned = _SAFE_FILENAME_RE.sub("_", base).strip("._")
    if not cleaned:
        return "upload.csv"
    return cleaned[:120]


def _client_rate_key(host: Optional[str], headers: Any, settings: Settings) -> str:
    if settings.is_cloud_run:
        xff = headers.get("x-forwarded-for", "")
        if xff:
            parts = [p.strip() for p in xff.split(",") if p.strip()]
            if parts:
                # Rightmost entry appended by Google Front End cannot be spoofed by client.
                return parts[-1]
    return host or "unknown"


def _safe_gzip_decompress(data: bytes, max_bytes: int) -> bytes:
    """Decompress gzip payload with a strict output-size ceiling against zip bombs."""
    decomp = zlib.decompressobj(16 + zlib.MAX_WBITS)
    chunks: list[bytes] = []
    total = 0
    try:
        out = decomp.decompress(data, max_bytes + 1)
        total += len(out)
        if total > max_bytes:
            raise HTTPException(status_code=413, detail="Decompressed payload exceeds limit.")
        chunks.append(out)
        if decomp.unconsumed_tail:
            raise HTTPException(status_code=413, detail="Decompressed payload exceeds limit.")
        tail = decomp.flush()
        total += len(tail)
        if total > max_bytes:
            raise HTTPException(status_code=413, detail="Decompressed payload exceeds limit.")
        chunks.append(tail)
    except zlib.error as exc:
        raise HTTPException(status_code=400, detail="Invalid gzip payload.") from exc
    return b"".join(chunks)


def _normalize_lines(raw_lines: list[str]) -> list[str]:
    cleaned: list[str] = []
    for line in raw_lines:
        if not isinstance(line, str):
            continue
        stripped = line.rstrip("\r\n")
        if stripped:
            cleaned.append(stripped)
    return cleaned


def _encode_chunk_gz(lines: list[str]) -> tuple[bytes, int]:
    """Encode lines into lossless UTF-8 JSONL + gzip bytes. Returns (gz_bytes, raw_bytes)."""
    raw_bytes = ("\n".join(lines) + "\n").encode("utf-8") if lines else b""
    gz_bytes = gzip.compress(raw_bytes, compresslevel=6)
    return gz_bytes, len(raw_bytes)


def _is_marker_line(line: str) -> bool:
    return '"marker"' in line or '"type":"marker"' in line or '"type": "marker"' in line


def _load_live_analyzer_factory() -> Any:
    from irt_cloud.analysis.live_erg import LiveErgAnalyzer

    return LiveErgAnalyzer


def _run_ride_summary_analysis(
    *,
    ride_id: str,
    raw_jsonl: str,
    magnet_type: Literal["large", "small"],
    metadata: Any,
) -> RideSummaryReport:
    from irt_cloud.analysis.live_erg import analyze_ride_jsonl_summary

    return analyze_ride_jsonl_summary(
        ride_id=ride_id,
        raw_jsonl=raw_jsonl,
        magnet_type=magnet_type,
        metadata=metadata,
    )


def _run_calibration_analysis(
    *,
    data: bytes,
    filename: str,
    cal_id: str,
    storage_prefix: str,
    magnet_type: Optional[Literal["large", "small"]],
    mode: Literal["coastdown", "full"],
) -> CalibrationAnalyzeResponse:
    from irt_cloud.analysis.calibration_api import analyze_calibration_bytes

    return analyze_calibration_bytes(
        data=data,
        filename=filename,
        cal_id=cal_id,
        storage_prefix=storage_prefix,
        magnet_type=magnet_type,
        mode=mode,
    )


def _load_ride_manifest(storage: StorageBackend, ride_id: str) -> Optional[RideManifest]:
    if not validate_ride_id(ride_id):
        return None
    index = storage.get_json(_ride_index_path(ride_id))
    if not index:
        return None
    storage_prefix = index.get("storage_prefix")
    if not isinstance(storage_prefix, str):
        return None
    raw = storage.get_json(f"{storage_prefix}/manifest.json")
    if not raw:
        return None
    return RideManifest.model_validate(raw)


def _save_ride_manifest(storage: StorageBackend, manifest: RideManifest) -> None:
    storage.put_json(f"{manifest.storage_prefix}/manifest.json", manifest.model_dump())


def _assemble_raw_jsonl(storage: StorageBackend, manifest: RideManifest) -> bytes:
    """Concatenate all stored gzipped chunks losslessly in chunk-index order."""
    chunk_paths = sorted(storage.list_paths(f"{manifest.storage_prefix}/chunks/", limit=50_000))
    if not chunk_paths:
        existing = storage.get_bytes(f"{manifest.storage_prefix}/raw.jsonl")
        return existing or b""
    parts: list[bytes] = []
    for path in chunk_paths:
        gz_data = storage.get_bytes(path)
        if not gz_data:
            continue
        raw = gzip.decompress(gz_data)
        if raw and not raw.endswith(b"\n"):
            raw += b"\n"
        parts.append(raw)
    return b"".join(parts)


def _persist_chunk(
    storage: StorageBackend,
    manifest: RideManifest,
    lines: list[str],
    *,
    explicit_chunk_index: Optional[int] = None,
) -> tuple[int, int, int]:
    """Persist one gzipped chunk and update ride manifest.

    Returns `(chunk_index, compressed_bytes, raw_bytes)`.
    """
    existing_chunks = storage.list_paths(f"{manifest.storage_prefix}/chunks/", limit=50_000)
    if explicit_chunk_index is not None:
        if explicit_chunk_index < 0 or explicit_chunk_index > 999_999:
            raise HTTPException(status_code=400, detail="chunk_index out of range.")
        chunk_index = explicit_chunk_index
    else:
        chunk_index = max(manifest.chunk_count, len(existing_chunks))
        while f"{manifest.storage_prefix}/chunks/chunk-{chunk_index:06d}.jsonl.gz" in existing_chunks:
            chunk_index += 1

    chunk_path = f"{manifest.storage_prefix}/chunks/chunk-{chunk_index:06d}.jsonl.gz"
    already_existed = chunk_path in existing_chunks
    gz_bytes, raw_bytes = _encode_chunk_gz(lines)
    storage.put_bytes(chunk_path, gz_bytes, content_type="application/gzip")

    if not already_existed:
        manifest.chunk_count = max(manifest.chunk_count, len(existing_chunks)) + 1
    manifest.line_count += len(lines)
    manifest.raw_bytes += raw_bytes
    manifest.compressed_bytes += len(gz_bytes)
    manifest.updated_at = _utc_iso()
    _save_ride_manifest(storage, manifest)
    return chunk_index, len(gz_bytes), raw_bytes


def _parse_iso_to_utc(raw: Any) -> Optional[datetime]:
    if not isinstance(raw, str):
        return None
    text = raw.strip()
    if not text:
        return None
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _extract_timestamp_from_filename(filename: str) -> Optional[datetime]:
    m = _FILENAME_TS_RE.search(filename)
    if not m:
        return None
    try:
        return datetime(
            int(m.group("y")),
            int(m.group("mo")),
            int(m.group("d")),
            int(m.group("h")),
            int(m.group("mi")),
            int(m.group("s")),
            tzinfo=timezone.utc,
        )
    except ValueError:
        return None


def _parse_optional_finite_float(raw: Any) -> Optional[float]:
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, str):
        raw = raw.strip()
        if not raw:
            return None
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return None
    return val if math.isfinite(val) else None


def _looks_like_calibration_csv(raw_text: str, filename: str) -> bool:
    name_l = filename.lower()
    if name_l.endswith(".gz"):
        name_l = name_l[:-3]
    if name_l.endswith(".csv"):
        return True
    for line in raw_text.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        low = stripped.lower()
        return not low.startswith("{") and "elapsed_s" in low and "roller_speed_mps" in low
    return False


def _convert_calibration_csv_to_jsonl(raw_text: str, filename: str) -> tuple[bytes, datetime, int]:
    """Convert a Calibration Lab CSV into canonical JSONL compatible with LiveErgAnalyzer & load_ant_jsonl."""
    reader = csv.DictReader(io.StringIO(raw_text))
    fieldnames = {h.strip() for h in (reader.fieldnames or []) if isinstance(h, str)}
    if "elapsed_s" not in fieldnames or "roller_speed_mps" not in fieldnames:
        raise HTTPException(
            status_code=400,
            detail="CSV must include 'elapsed_s' and 'roller_speed_mps' columns.",
        )

    rows: list[dict[str, str]] = []
    first_ts_ms: Optional[float] = None
    for row in reader:
        if not isinstance(row, dict):
            continue
        elapsed_s = _parse_optional_finite_float(row.get("elapsed_s"))
        speed_mps = _parse_optional_finite_float(row.get("roller_speed_mps"))
        if elapsed_s is None or speed_mps is None:
            continue
        rows.append(row)
        if first_ts_ms is None:
            cand_ts = _parse_optional_finite_float(row.get("timestamp_ms"))
            if cand_ts is not None and cand_ts > 1_000_000_000_000:
                first_ts_ms = cand_ts

    if not rows:
        raise HTTPException(status_code=400, detail="CSV contains no valid telemetry rows.")

    if first_ts_ms is not None:
        started_dt = datetime.fromtimestamp(first_ts_ms / 1000.0, tz=timezone.utc)
    else:
        started_dt = _extract_timestamp_from_filename(filename) or _utc_now()

    started_ms = int(started_dt.timestamp() * 1000)
    lines: list[str] = [
        json.dumps(
            {
                "v": 1,
                "type": "session",
                "startedAt": _utc_iso(started_dt),
                "startedMs": started_ms,
                "transport": "ant",
                "sourceFilename": filename,
            },
            separators=(",", ":"),
        )
    ]

    for row in rows:
        elapsed_s = float(row["elapsed_s"])
        elapsed_ms = int(round(max(0.0, elapsed_s) * 1000.0))
        ts_ms = _parse_optional_finite_float(row.get("timestamp_ms"))
        row_ts = int(round(ts_ms)) if ts_ms is not None else started_ms + elapsed_ms
        speed_mps = float(row["roller_speed_mps"])

        lines.append(
            json.dumps(
                {
                    "v": 1,
                    "type": "packet",
                    "tsMs": row_ts,
                    "elapsedMs": elapsed_ms,
                    "dir": "RX",
                    "src": "trainer",
                    "page": 16,
                    "decoded": {"speedMps": speed_mps},
                },
                separators=(",", ":"),
            )
        )

        roller_watts = _parse_optional_finite_float(row.get("roller_watts"))
        if roller_watts is not None:
            lines.append(
                json.dumps(
                    {
                        "v": 1,
                        "type": "packet",
                        "tsMs": row_ts,
                        "elapsedMs": elapsed_ms,
                        "dir": "RX",
                        "src": "trainer",
                        "page": 25,
                        "decoded": {"instantPowerW": roller_watts},
                    },
                    separators=(",", ":"),
                )
            )

        actual_servo = _parse_optional_finite_float(row.get("actual_servo"))
        pcb_temp_c = _parse_optional_finite_float(row.get("pcb_temp_c"))
        target_power_w = _parse_optional_finite_float(row.get("target_power_w"))
        if actual_servo is not None or pcb_temp_c is not None or (target_power_w is not None and target_power_w > 0):
            dec241: dict[str, Any] = {}
            if actual_servo is not None:
                dec241["servoPosition"] = actual_servo
            if pcb_temp_c is not None:
                dec241["temperature"] = pcb_temp_c
            if target_power_w is not None and target_power_w > 0:
                dec241["resistanceMode"] = 2
                dec241["ergTargetW"] = target_power_w
            lines.append(
                json.dumps(
                    {
                        "v": 1,
                        "type": "packet",
                        "tsMs": row_ts,
                        "elapsedMs": elapsed_ms,
                        "dir": "RX",
                        "src": "trainer",
                        "page": 241,
                        "decoded": dec241,
                    },
                    separators=(",", ":"),
                )
            )

        pm_watts = _parse_optional_finite_float(row.get("pm_watts"))
        if pm_watts is not None:
            dec_pm: dict[str, Any] = {"instantPowerW": pm_watts}
            pm_cad = _parse_optional_finite_float(row.get("pm_cadence"))
            if pm_cad is not None:
                dec_pm["cadenceRpm"] = pm_cad
            lines.append(
                json.dumps(
                    {
                        "v": 1,
                        "type": "packet",
                        "tsMs": row_ts,
                        "elapsedMs": elapsed_ms,
                        "dir": "RX",
                        "src": "power_meter",
                        "page": 16,
                        "decoded": dec_pm,
                    },
                    separators=(",", ":"),
                )
            )

    normalized_bytes = ("\n".join(lines) + "\n").encode("utf-8")
    return normalized_bytes, started_dt, len(lines)


def _inspect_jsonl_import(
    raw_text: str,
    filename: str,
) -> tuple[bytes, datetime, Literal["ant", "ble", "mixed"], Literal["large", "small"], Optional[RideUserMetadata], Optional[dict[str, Any]], int]:
    """Validate and inspect an uploaded JSONL telemetry file."""
    lines = _normalize_lines(raw_text.splitlines())
    if not lines:
        raise HTTPException(status_code=400, detail="Uploaded file contains no lines.")

    valid_lines = 0
    saw_ant = False
    saw_ble = False
    session_transport: Optional[str] = None
    started_dt: Optional[datetime] = None
    magnet_type: Literal["large", "small"] = "large"
    magnet_explicit = False
    session_meta: Optional[dict[str, Any]] = None
    merged_meta: dict[str, Any] = {}

    for line in lines:
        try:
            obj = json.loads(line)
        except ValueError:
            continue
        if not isinstance(obj, dict):
            continue
        valid_lines += 1

        rec_type = obj.get("type")
        if rec_type == "packet":
            saw_ant = True
        elif rec_type == "ble":
            saw_ble = True
        elif rec_type in ("session", "meta"):
            if rec_type == "session" and session_meta is None:
                session_meta = obj
            if isinstance(obj.get("transport"), str):
                t_val = obj["transport"].strip().lower()
                if t_val in ("ant", "ble", "mixed") and session_transport is None:
                    session_transport = t_val
            if started_dt is None:
                started_dt = _parse_iso_to_utc(obj.get("startedAt"))
            if started_dt is None:
                s_ms = _parse_optional_finite_float(obj.get("startedMs"))
                if s_ms is not None and s_ms > 1_000_000_000_000:
                    started_dt = datetime.fromtimestamp(s_ms / 1000.0, tz=timezone.utc)

            mag_cal = obj.get("fecMagCal")
            if isinstance(mag_cal, dict):
                mt = mag_cal.get("magnetType")
                ver = _parse_optional_finite_float(mag_cal.get("version"))
                if mt == "small" or (ver is not None and ver >= 4):
                    magnet_type = "small"
                    magnet_explicit = True
                elif mt == "large":
                    magnet_type = "large"
                    magnet_explicit = True

            raw_meta = obj.get("rideMetadata") or obj.get("metadata")
            if isinstance(raw_meta, dict):
                for k, v in raw_meta.items():
                    if v is not None:
                        merged_meta[k] = v
                if not magnet_explicit and raw_meta.get("magnetType") in ("large", "small"):
                    magnet_type = raw_meta["magnetType"]

    if valid_lines == 0:
        raise HTTPException(status_code=400, detail="Uploaded file contains no valid JSON object lines.")

    if started_dt is None:
        started_dt = _extract_timestamp_from_filename(filename) or _utc_now()

    if saw_ant and saw_ble:
        transport: Literal["ant", "ble", "mixed"] = "mixed"
    elif saw_ble or session_transport == "ble":
        transport = "ble"
    elif session_transport == "mixed":
        transport = "mixed"
    else:
        transport = "ant"

    metadata: Optional[RideUserMetadata] = None
    if merged_meta:
        try:
            metadata = RideUserMetadata.model_validate(merged_meta)
        except Exception:
            metadata = None

    normalized_bytes = ("\n".join(lines) + "\n").encode("utf-8")
    return normalized_bytes, started_dt, transport, magnet_type, metadata, session_meta, len(lines)


def _finalize_ride_storage(
    storage: StorageBackend,
    manifest: RideManifest,
    *,
    raw_bytes: Optional[bytes] = None,
) -> FinalizeRideResponse:
    if raw_bytes is None:
        raw_bytes = _assemble_raw_jsonl(storage, manifest)
    raw_text = raw_bytes.decode("utf-8", errors="replace")
    raw_jsonl_path = f"{manifest.storage_prefix}/raw.jsonl"
    storage.put_bytes(raw_jsonl_path, raw_bytes, content_type="application/x-ndjson")

    summary = _run_ride_summary_analysis(
        ride_id=manifest.ride_id,
        raw_jsonl=raw_text,
        magnet_type=manifest.magnet_type,
        metadata=manifest.metadata,
    )
    summary_path = f"{manifest.storage_prefix}/analysis/summary.json"
    storage.put_json(summary_path, summary.model_dump())

    now_iso = _utc_iso()
    manifest.status = "finalized"
    manifest.finalized_at = now_iso
    manifest.updated_at = now_iso
    manifest.summary_available = True
    manifest.raw_bytes = len(raw_bytes)
    if summary.magnet_type != manifest.magnet_type:
        manifest.magnet_type = summary.magnet_type
    if summary.total_lines > 0:
        manifest.line_count = max(manifest.line_count, summary.total_lines)
    _save_ride_manifest(storage, manifest)

    return FinalizeRideResponse(
        ride_id=manifest.ride_id,
        manifest=manifest,
        summary=summary,
        raw_jsonl_path=raw_jsonl_path,
        summary_path=summary_path,
    )


def create_app(
    settings: Optional[Settings] = None,
    storage: Optional[StorageBackend] = None,
) -> FastAPI:
    """Create and configure the FastAPI application."""
    cfg = settings if settings is not None else load_settings()
    store = storage if storage is not None else build_storage_backend(cfg)
    auth_limiter = RateLimiter(
        max_requests=cfg.auth_rate_limit_requests,
        window_seconds=cfg.auth_rate_limit_window_seconds,
    )
    rest_analyzers: dict[str, Any] = {}

    app = FastAPI(title="IRT Emotion Cloud API", version=__version__)
    app.state.settings = cfg
    app.state.storage = store
    app.state.auth_limiter = auth_limiter

    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(cfg.allowed_origins),
        allow_credentials=False,
        allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type"],
    )

    @app.middleware("http")
    async def security_headers_middleware(request: Request, call_next: Any) -> Response:
        response: Response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        if request.url.path.startswith("/api/v1/auth/"):
            response.headers["Cache-Control"] = "no-store"
            response.headers["Pragma"] = "no-cache"
        return response

    def require_api_token(
        request: Request,
        authorization: Optional[str] = Header(default=None, alias="Authorization"),
    ) -> None:
        client_key = _client_rate_key(
            request.client.host if request.client else None,
            request.headers,
            cfg,
        )
        if auth_limiter.is_limited(client_key):
            raise HTTPException(status_code=429, detail="Too many failed authentication attempts.")
        try:
            token = extract_bearer_token(authorization)
        except AuthError as exc:
            auth_limiter.record_failure(client_key)
            raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
        if not verify_api_token(token, cfg):
            auth_limiter.record_failure(client_key)
            raise HTTPException(status_code=401, detail="Invalid API token.")

    def require_ride(ride_id: str) -> RideManifest:
        manifest = _load_ride_manifest(store, ride_id)
        if manifest is None:
            raise HTTPException(status_code=404, detail="Ride not found.")
        return manifest

    # -------------------------------------------------------------------------
    # Health & Auth Verify
    # -------------------------------------------------------------------------

    @app.get("/healthz", response_model=HealthResponse)
    async def healthz() -> HealthResponse:
        return HealthResponse(
            status="ok",
            service="irt-emotion-api",
            version=__version__,
            storage_backend=cfg.storage_backend,
            region=cfg.region,
        )

    @app.get(
        "/api/v1/auth/verify",
        response_model=AuthVerifyResponse,
        dependencies=[Depends(require_api_token)],
    )
    async def auth_verify() -> AuthVerifyResponse:
        return AuthVerifyResponse(ok=True, service="irt-emotion-api", version=__version__)

    # -------------------------------------------------------------------------
    # Ride CRUD, chunks, raw, analysis, summary, finalize
    # -------------------------------------------------------------------------

    @app.post(
        "/api/v1/rides",
        response_model=CreateRideResponse,
        dependencies=[Depends(require_api_token)],
    )
    async def create_ride(body: CreateRideRequest) -> CreateRideResponse:
        now = _utc_now()
        date_prefix = now.strftime("%Y/%m/%d")
        ride_id = f"ride_{now.strftime('%Y%m%dT%H%M%SZ')}_{secrets.token_hex(4)}"
        storage_prefix = f"rides/{date_prefix}/{ride_id}"
        now_iso = _utc_iso(now)
        client_name = (body.client_name or "pwa").strip() or "pwa"

        manifest = RideManifest(
            ride_id=ride_id,
            client_name=client_name,
            status="streaming",
            transport=body.transport,
            magnet_type=body.magnet_type,
            created_at=body.started_at or now_iso,
            updated_at=now_iso,
            date_prefix=date_prefix,
            storage_prefix=storage_prefix,
            metadata=body.metadata,
        )
        _save_ride_manifest(store, manifest)
        store.put_json(
            _ride_index_path(ride_id),
            {
                "ride_id": ride_id,
                "client_name": client_name,
                "storage_prefix": storage_prefix,
                "created_at": manifest.created_at,
            },
        )
        if body.session_meta is not None:
            store.put_json(f"{storage_prefix}/session_meta.json", body.session_meta)

        return CreateRideResponse(
            ride_id=ride_id,
            manifest=manifest,
            ws_path=f"/api/v1/rides/{ride_id}/stream",
        )

    @app.post(
        "/api/v1/rides/import",
        response_model=ImportRideResponse,
        dependencies=[Depends(require_api_token)],
    )
    async def import_ride(request: Request) -> ImportRideResponse:
        content_type = request.headers.get("content-type", "").lower()
        if "multipart/form-data" not in content_type:
            raise HTTPException(
                status_code=415,
                detail="Expected 'multipart/form-data' upload with a 'file' field.",
            )

        form = await request.form()
        upload = form.get("file")
        if upload is None or not hasattr(upload, "read"):
            raise HTTPException(status_code=400, detail="Multipart request must include a 'file' field.")

        raw_bytes = await upload.read()
        if len(raw_bytes) > cfg.max_upload_bytes:
            raise HTTPException(status_code=413, detail="Uploaded file exceeds maximum size.")
        if not raw_bytes:
            raise HTTPException(status_code=400, detail="Uploaded file is empty.")

        safe_filename = _sanitize_filename(getattr(upload, "filename", "ride.jsonl"))

        raw_mag = form.get("magnet_type")
        override_magnet: Optional[Literal["large", "small"]] = None
        if raw_mag in ("large", "small"):
            override_magnet = raw_mag  # type: ignore[assignment]
        elif raw_mag not in (None, ""):
            raise HTTPException(status_code=400, detail="Invalid magnet_type; expected 'large' or 'small'.")

        raw_transport = form.get("transport")
        override_transport: Optional[Literal["ant", "ble", "mixed"]] = None
        if raw_transport in ("ant", "ble", "mixed"):
            override_transport = raw_transport  # type: ignore[assignment]
        elif raw_transport not in (None, ""):
            raise HTTPException(status_code=400, detail="Invalid transport; expected 'ant', 'ble', or 'mixed'.")

        raw_client_name = form.get("client_name")
        client_name = (
            raw_client_name.strip()
            if isinstance(raw_client_name, str) and raw_client_name.strip()
            else "import"
        )

        raw_dedup = form.get("deduplicate")
        deduplicate = True
        if isinstance(raw_dedup, str) and raw_dedup.strip().lower() in ("false", "0", "no"):
            deduplicate = False

        if safe_filename.lower().endswith(".gz") or raw_bytes[:2] == b"\x1f\x8b":
            decompressed = _safe_gzip_decompress(raw_bytes, cfg.max_upload_bytes)
        else:
            decompressed = raw_bytes

        raw_text = decompressed.decode("utf-8", errors="replace")
        if _looks_like_calibration_csv(raw_text, safe_filename):
            normalized_bytes, started_dt, line_count = _convert_calibration_csv_to_jsonl(
                raw_text,
                safe_filename,
            )
            detected_transport: Literal["ant", "ble", "mixed"] = "ant"
            detected_magnet: Literal["large", "small"] = "large"
            metadata: Optional[RideUserMetadata] = None
            session_meta: Optional[dict[str, Any]] = None
        else:
            (
                normalized_bytes,
                started_dt,
                detected_transport,
                detected_magnet,
                metadata,
                session_meta,
                line_count,
            ) = _inspect_jsonl_import(raw_text, safe_filename)

        content_sha256 = hashlib.sha256(normalized_bytes).hexdigest()

        if deduplicate:
            hash_entry = store.get_json(_import_hash_path(content_sha256))
            existing_ride_id = hash_entry.get("ride_id") if isinstance(hash_entry, dict) else None
            if isinstance(existing_ride_id, str):
                existing = _load_ride_manifest(store, existing_ride_id)
                if existing is not None:
                    existing_summary_raw = store.get_json(f"{existing.storage_prefix}/analysis/summary.json")
                    if existing_summary_raw is not None:
                        return ImportRideResponse(
                            ride_id=existing.ride_id,
                            manifest=existing,
                            summary=RideSummaryReport.model_validate(existing_summary_raw),
                            raw_jsonl_path=f"{existing.storage_prefix}/raw.jsonl",
                            summary_path=f"{existing.storage_prefix}/analysis/summary.json",
                            deduplicated=True,
                            source_filename=existing.source_filename or safe_filename,
                        )

        date_prefix = started_dt.strftime("%Y/%m/%d")
        ride_id = f"ride_{started_dt.strftime('%Y%m%dT%H%M%SZ')}_{secrets.token_hex(4)}"
        storage_prefix = f"rides/{date_prefix}/{ride_id}"
        now_iso = _utc_iso()

        manifest = RideManifest(
            ride_id=ride_id,
            client_name=client_name,
            status="streaming",
            transport=override_transport or detected_transport,
            magnet_type=override_magnet or detected_magnet,
            created_at=_utc_iso(started_dt),
            updated_at=now_iso,
            date_prefix=date_prefix,
            storage_prefix=storage_prefix,
            chunk_count=0,
            line_count=line_count,
            raw_bytes=len(normalized_bytes),
            compressed_bytes=0,
            metadata=metadata,
            source_filename=safe_filename,
            content_sha256=content_sha256,
        )
        _save_ride_manifest(store, manifest)
        store.put_json(
            _ride_index_path(ride_id),
            {
                "ride_id": ride_id,
                "client_name": client_name,
                "storage_prefix": storage_prefix,
                "created_at": manifest.created_at,
            },
        )
        if session_meta is not None:
            store.put_json(f"{storage_prefix}/session_meta.json", session_meta)
        store.put_json(
            _import_hash_path(content_sha256),
            {
                "ride_id": ride_id,
                "source_filename": safe_filename,
                "created_at": manifest.created_at,
            },
        )

        finalized = _finalize_ride_storage(store, manifest, raw_bytes=normalized_bytes)
        return ImportRideResponse(
            ride_id=finalized.ride_id,
            manifest=finalized.manifest,
            summary=finalized.summary,
            raw_jsonl_path=finalized.raw_jsonl_path,
            summary_path=finalized.summary_path,
            deduplicated=False,
            source_filename=safe_filename,
        )

    @app.get(
        "/api/v1/rides",
        response_model=RideListResponse,
        dependencies=[Depends(require_api_token)],
    )
    async def list_rides(limit: int = Query(default=50, ge=1, le=200)) -> RideListResponse:
        index_paths = store.list_paths(f"{RIDE_INDEX_PREFIX}/", limit=500)
        manifests: list[RideManifest] = []
        for idx_path in index_paths:
            idx = store.get_json(idx_path)
            if not idx or not isinstance(idx.get("storage_prefix"), str):
                continue
            raw = store.get_json(f"{idx['storage_prefix']}/manifest.json")
            if not raw:
                continue
            manifests.append(RideManifest.model_validate(raw))
        manifests.sort(key=lambda m: m.created_at, reverse=True)
        return RideListResponse(rides=manifests[:limit])

    @app.get(
        "/api/v1/rides/{ride_id}",
        response_model=RideManifest,
        dependencies=[Depends(require_api_token)],
    )
    async def get_ride(ride_id: str) -> RideManifest:
        return require_ride(ride_id)

    @app.post(
        "/api/v1/rides/{ride_id}/chunks",
        response_model=ChunkUploadResponse,
        dependencies=[Depends(require_api_token)],
    )
    async def upload_ride_chunk(ride_id: str, request: Request) -> ChunkUploadResponse:
        manifest = require_ride(ride_id)
        content_type = request.headers.get("content-type", "").lower()
        content_encoding = request.headers.get("content-encoding", "").lower()
        raw_body = await request.body()
        if len(raw_body) > cfg.max_upload_bytes:
            raise HTTPException(status_code=413, detail="Chunk payload exceeds maximum size.")

        if content_encoding == "gzip" or "application/gzip" in content_type or raw_body[:2] == b"\x1f\x8b":
            decompressed = _safe_gzip_decompress(raw_body, cfg.max_upload_bytes)
            text = decompressed.decode("utf-8", errors="replace")
            lines = _normalize_lines(text.splitlines())
            explicit_idx = None
        elif "application/json" in content_type:
            try:
                payload = json.loads(raw_body.decode("utf-8"))
            except (ValueError, UnicodeDecodeError) as exc:
                raise HTTPException(status_code=400, detail="Invalid JSON chunk body.") from exc
            if not isinstance(payload, dict) or not isinstance(payload.get("lines"), list):
                raise HTTPException(status_code=400, detail="JSON body must contain a 'lines' array.")
            lines = _normalize_lines([str(item) for item in payload["lines"]])
            raw_idx = payload.get("chunk_index")
            if raw_idx is None:
                explicit_idx = None
            elif isinstance(raw_idx, int) and not isinstance(raw_idx, bool):
                explicit_idx = raw_idx
            else:
                raise HTTPException(status_code=400, detail="chunk_index must be an integer.")
        else:
            text = raw_body.decode("utf-8", errors="replace")
            lines = _normalize_lines(text.splitlines())
            explicit_idx = None

        chunk_index, compressed_bytes, _ = _persist_chunk(
            store,
            manifest,
            lines,
            explicit_chunk_index=explicit_idx,
        )

        snapshot: Optional[LiveAnalysisSnapshot] = None
        if lines:
            try:
                analyzer = rest_analyzers.get(ride_id)
                if analyzer is None:
                    analyzer_cls = _load_live_analyzer_factory()
                    analyzer = analyzer_cls(
                        ride_id=ride_id,
                        magnet_type=manifest.magnet_type,
                        metadata=manifest.metadata,
                    )
                    if len(rest_analyzers) > 64:
                        rest_analyzers.pop(next(iter(rest_analyzers)))
                    rest_analyzers[ride_id] = analyzer
                for line in lines:
                    analyzer.process_line(line)
                snapshot = analyzer.snapshot()
                store.put_json(
                    f"{manifest.storage_prefix}/analysis/live_latest.json",
                    snapshot.model_dump(),
                )
            except ImportError:
                logger.debug("LiveErgAnalyzer unavailable; skipping incremental REST analysis.")

        return ChunkUploadResponse(
            ride_id=ride_id,
            chunk_index=chunk_index,
            lines_accepted=len(lines),
            compressed_bytes=compressed_bytes,
            analysis=snapshot,
        )

    @app.get(
        "/api/v1/rides/{ride_id}/raw",
        dependencies=[Depends(require_api_token)],
    )
    async def get_ride_raw(ride_id: str) -> Response:
        manifest = require_ride(ride_id)
        raw = store.get_bytes(f"{manifest.storage_prefix}/raw.jsonl")
        if raw is None:
            raw = _assemble_raw_jsonl(store, manifest)
        return Response(content=raw, media_type="application/x-ndjson")

    @app.get(
        "/api/v1/rides/{ride_id}/analysis",
        response_model=LiveAnalysisSnapshot,
        dependencies=[Depends(require_api_token)],
    )
    async def get_ride_analysis(ride_id: str) -> LiveAnalysisSnapshot:
        manifest = require_ride(ride_id)
        raw = store.get_json(f"{manifest.storage_prefix}/analysis/live_latest.json")
        if raw is None:
            raise HTTPException(status_code=404, detail="Live analysis not yet available.")
        return LiveAnalysisSnapshot.model_validate(raw)

    @app.get(
        "/api/v1/rides/{ride_id}/summary",
        response_model=RideSummaryReport,
        dependencies=[Depends(require_api_token)],
    )
    async def get_ride_summary(ride_id: str) -> RideSummaryReport:
        manifest = require_ride(ride_id)
        raw = store.get_json(f"{manifest.storage_prefix}/analysis/summary.json")
        if raw is None:
            raise HTTPException(status_code=404, detail="Ride summary not yet available.")
        return RideSummaryReport.model_validate(raw)

    @app.post(
        "/api/v1/rides/{ride_id}/finalize",
        response_model=FinalizeRideResponse,
        dependencies=[Depends(require_api_token)],
    )
    async def finalize_ride(
        ride_id: str,
        body: Optional[FinalizeRideRequest] = None,
    ) -> FinalizeRideResponse:
        del body
        manifest = require_ride(ride_id)
        result = _finalize_ride_storage(store, manifest)
        rest_analyzers.pop(ride_id, None)
        return result

    # -------------------------------------------------------------------------
    # WebSocket Live Streaming Endpoint (first-frame API token auth ONLY)
    # -------------------------------------------------------------------------

    @app.websocket("/api/v1/rides/{ride_id}/stream")
    async def stream_ride(websocket: WebSocket, ride_id: str) -> None:
        await websocket.accept()
        client_key = _client_rate_key(
            websocket.client.host if websocket.client else None,
            websocket.headers,
            cfg,
        )
        if auth_limiter.is_limited(client_key):
            await websocket.send_json(
                {"type": "error", "code": "rate_limited", "message": "Too many failed auth attempts."}
            )
            await websocket.close(code=WS_CLOSE_UNAUTHORIZED)
            return

        try:
            raw_auth = await asyncio.wait_for(websocket.receive_text(), timeout=WS_AUTH_TIMEOUT_S)
        except (asyncio.TimeoutError, WebSocketDisconnect):
            auth_limiter.record_failure(client_key)
            await websocket.close(code=WS_CLOSE_UNAUTHORIZED)
            return

        try:
            auth_msg = json.loads(raw_auth)
        except ValueError:
            auth_limiter.record_failure(client_key)
            await websocket.send_json({"type": "error", "code": "unauthorized", "message": "Invalid auth frame."})
            await websocket.close(code=WS_CLOSE_UNAUTHORIZED)
            return

        if not isinstance(auth_msg, dict) or auth_msg.get("type") != "auth":
            auth_limiter.record_failure(client_key)
            await websocket.send_json({"type": "error", "code": "unauthorized", "message": "First frame must be auth."})
            await websocket.close(code=WS_CLOSE_UNAUTHORIZED)
            return

        token = auth_msg.get("token")
        if not isinstance(token, str) or not verify_api_token(token, cfg):
            auth_limiter.record_failure(client_key)
            await websocket.send_json({"type": "error", "code": "unauthorized", "message": "Invalid API token."})
            await websocket.close(code=WS_CLOSE_UNAUTHORIZED)
            return

        manifest = _load_ride_manifest(store, ride_id)
        if manifest is None:
            await websocket.send_json({"type": "error", "code": "not_found", "message": "Ride not found."})
            await websocket.close(code=WS_CLOSE_UNAUTHORIZED)
            return

        await websocket.send_json({"type": "auth_ok", "ride_id": ride_id})

        analyzer_cls = _load_live_analyzer_factory()
        analyzer = analyzer_cls(
            ride_id=ride_id,
            magnet_type=manifest.magnet_type,
            metadata=manifest.metadata,
        )

        buffer: list[str] = []
        pending_chunk_index: Optional[int] = None
        new_lines_since_push = 0
        marker_seen_since_push = False
        last_flush_at = time.monotonic()
        last_push_at = time.monotonic()

        def flush_buffer() -> Optional[dict[str, Any]]:
            nonlocal buffer, pending_chunk_index, last_flush_at
            if not buffer:
                return None
            lines_to_save = buffer
            explicit_idx = pending_chunk_index
            buffer = []
            pending_chunk_index = None
            chunk_idx, _, _ = _persist_chunk(
                store,
                manifest,
                lines_to_save,
                explicit_chunk_index=explicit_idx,
            )
            snapshot = analyzer.snapshot()
            store.put_json(
                f"{manifest.storage_prefix}/analysis/live_latest.json",
                snapshot.model_dump(),
            )
            last_flush_at = time.monotonic()
            return {
                "type": "ack",
                "chunk_index": chunk_idx,
                "lines_accepted": len(lines_to_save),
                "total_lines": manifest.line_count,
            }

        async def push_snapshot_if_due(*, force: bool = False) -> None:
            nonlocal new_lines_since_push, marker_seen_since_push, last_push_at
            now_mono = time.monotonic()
            should_push = force or (
                new_lines_since_push > 0
                and (
                    (now_mono - last_push_at) >= WS_SNAPSHOT_INTERVAL_S
                    or new_lines_since_push >= WS_SNAPSHOT_LINE_THRESHOLD
                    or marker_seen_since_push
                )
            )
            if not should_push:
                return
            snapshot = analyzer.snapshot()
            await websocket.send_json({"type": "analysis", "snapshot": snapshot.model_dump()})
            new_lines_since_push = 0
            marker_seen_since_push = False
            last_push_at = now_mono

        try:
            while True:
                try:
                    raw_msg = await asyncio.wait_for(websocket.receive_text(), timeout=1.0)
                except asyncio.TimeoutError:
                    now_mono = time.monotonic()
                    if buffer and (now_mono - last_flush_at) >= WS_FLUSH_INTERVAL_S:
                        ack = flush_buffer()
                        if ack:
                            await websocket.send_json(ack)
                    await push_snapshot_if_due(force=False)
                    continue

                try:
                    msg = json.loads(raw_msg)
                except ValueError:
                    await websocket.send_json({"type": "error", "code": "bad_frame", "message": "Invalid JSON frame."})
                    continue

                if not isinstance(msg, dict):
                    await websocket.send_json({"type": "error", "code": "bad_frame", "message": "Frame must be a JSON object."})
                    continue

                msg_type = msg.get("type")

                if msg_type == "ping":
                    await websocket.send_json({"type": "pong", "ts": int(time.time())})
                    continue

                if msg_type in ("line", "lines"):
                    if msg_type == "line":
                        raw_item = msg.get("line")
                        incoming = [raw_item] if isinstance(raw_item, str) else []
                    else:
                        raw_items = msg.get("lines")
                        incoming = [str(item) for item in raw_items] if isinstance(raw_items, list) else []
                        raw_cidx = msg.get("chunk_index")
                        if isinstance(raw_cidx, int) and not isinstance(raw_cidx, bool) and pending_chunk_index is None:
                            pending_chunk_index = raw_cidx

                    lines = _normalize_lines(incoming)
                    for line in lines:
                        buffer.append(line)
                        if analyzer.process_line(line):
                            new_lines_since_push += 1
                        if _is_marker_line(line):
                            marker_seen_since_push = True
                            new_lines_since_push += 1

                    now_mono = time.monotonic()
                    if len(buffer) >= WS_FLUSH_LINE_THRESHOLD or (
                        buffer and (now_mono - last_flush_at) >= WS_FLUSH_INTERVAL_S
                    ):
                        ack = flush_buffer()
                        if ack:
                            await websocket.send_json(ack)
                    await push_snapshot_if_due(force=False)
                    continue

                if msg_type == "flush":
                    ack = flush_buffer()
                    if ack:
                        await websocket.send_json(ack)
                    else:
                        snapshot = analyzer.snapshot()
                        store.put_json(
                            f"{manifest.storage_prefix}/analysis/live_latest.json",
                            snapshot.model_dump(),
                        )
                    await push_snapshot_if_due(force=True)
                    continue

                if msg_type == "finalize":
                    ack = flush_buffer()
                    if ack:
                        await websocket.send_json(ack)
                    finalized = _finalize_ride_storage(store, manifest)
                    rest_analyzers.pop(ride_id, None)
                    await websocket.send_json(
                        {"type": "finalized", "summary": finalized.summary.model_dump()}
                    )
                    continue

                await websocket.send_json({"type": "error", "code": "unknown_type", "message": f"Unknown frame type: {msg_type!r}"})
        except WebSocketDisconnect:
            pass
        finally:
            if buffer:
                try:
                    flush_buffer()
                except Exception:
                    logger.exception("Failed to flush buffered WebSocket chunk on disconnect for %s", ride_id)

    # -------------------------------------------------------------------------
    # Cross-Ride Fleet Analytics
    # -------------------------------------------------------------------------

    def _mean_or_none(values: list[float]) -> Optional[float]:
        if not values:
            return None
        return round(sum(values) / len(values), 4)

    def _std_or_none(values: list[float]) -> Optional[float]:
        if len(values) < 2:
            return None
        mean = sum(values) / len(values)
        var = sum((v - mean) ** 2 for v in values) / len(values)
        return round(var ** 0.5, 4)

    @app.get(
        "/api/v1/analytics/fleet",
        response_model=FleetAnalyticsResponse,
        dependencies=[Depends(require_api_token)],
    )
    async def get_fleet_analytics(limit: int = Query(default=25, ge=1, le=100)) -> FleetAnalyticsResponse:
        index_paths = store.list_paths(f"{RIDE_INDEX_PREFIX}/", limit=500)
        manifests: list[RideManifest] = []
        for idx_path in index_paths:
            idx = store.get_json(idx_path)
            if not idx or not isinstance(idx.get("storage_prefix"), str):
                continue
            raw = store.get_json(f"{idx['storage_prefix']}/manifest.json")
            if not raw:
                continue
            manifests.append(RideManifest.model_validate(raw))

        manifests.sort(key=lambda m: m.created_at, reverse=True)
        selected = list(reversed(manifests[:limit]))  # chronological oldest -> newest

        points: list[FleetRidePoint] = []
        finalized_count = 0
        pm_count = 0
        total_duration_s = 0.0
        biases: list[float] = []
        rmses: list[float] = []
        within5s: list[float] = []
        settles: list[float] = []
        lags: list[float] = []
        c0_vals: list[float] = []
        kappa_vals: list[float] = []
        latest_theta = None

        for m in selected:
            if m.status == "finalized":
                finalized_count += 1
            raw_summary = store.get_json(f"{m.storage_prefix}/analysis/summary.json")
            if not raw_summary:
                points.append(
                    FleetRidePoint(
                        ride_id=m.ride_id,
                        created_at=m.created_at,
                        client_name=m.client_name,
                        transport=m.transport,
                        magnet_type=m.magnet_type,
                    )
                )
                continue

            summary = RideSummaryReport.model_validate(raw_summary)
            total_duration_s += summary.duration_s
            if summary.has_pm_data:
                pm_count += 1
            b0 = summary.baseline_a0
            if b0.steady_bias_w is not None:
                biases.append(b0.steady_bias_w)
            if b0.steady_rmse_3s_w is not None:
                rmses.append(b0.steady_rmse_3s_w)
            if b0.within_5w_pct is not None:
                within5s.append(b0.within_5w_pct)
            if b0.mean_step_settle_t5_s is not None:
                settles.append(b0.mean_step_settle_t5_s)
            if summary.pm_lag_a2_s is not None:
                lags.append(summary.pm_lag_a2_s)
            theta = summary.rls_theta
            if theta.update_count > 0:
                c0_vals.append(theta.c0_w)
                kappa_vals.append(theta.kappa)
                latest_theta = theta

            points.append(
                FleetRidePoint(
                    ride_id=m.ride_id,
                    created_at=m.created_at,
                    client_name=m.client_name,
                    transport=m.transport,
                    magnet_type=m.magnet_type,
                    duration_s=summary.duration_s,
                    has_pm_data=summary.has_pm_data,
                    steady_bias_w=b0.steady_bias_w,
                    steady_rmse_3s_w=b0.steady_rmse_3s_w,
                    within_5w_pct=b0.within_5w_pct,
                    within_10w_pct=b0.within_10w_pct,
                    cross_zone_spread_w=b0.cross_zone_spread_w,
                    mean_step_settle_t5_s=b0.mean_step_settle_t5_s,
                    pm_lag_s=summary.pm_lag_a2_s,
                    rls_c0_w=theta.c0_w if theta.update_count > 0 else None,
                    rls_delta_f_n=theta.delta_f_n if theta.update_count > 0 else None,
                    rls_kappa=theta.kappa if theta.update_count > 0 else None,
                    rls_updates=theta.update_count,
                    rider_floor_3s_std_w=summary.rider_floor_a9_3s_std_w,
                )
            )

        return FleetAnalyticsResponse(
            total_rides=len(points),
            finalized_rides=finalized_count,
            pm_rides=pm_count,
            total_duration_s=round(total_duration_s, 2),
            mean_steady_bias_w=_mean_or_none(biases),
            mean_steady_rmse_3s_w=_mean_or_none(rmses),
            mean_within_5w_pct=_mean_or_none(within5s),
            mean_step_settle_t5_s=_mean_or_none(settles),
            mean_pm_lag_s=_mean_or_none(lags),
            latest_rls_theta=latest_theta,
            theta_drift_c0_std_w=_std_or_none(c0_vals),
            theta_drift_kappa_std=_std_or_none(kappa_vals),
            rides=points,
        )

    # -------------------------------------------------------------------------
    # Hosted Calibration Analysis API
    # -------------------------------------------------------------------------

    @app.post(
        "/api/v1/calibration/analyze",
        response_model=CalibrationAnalyzeResponse,
        dependencies=[Depends(require_api_token)],
    )
    async def analyze_calibration(request: Request) -> CalibrationAnalyzeResponse:
        content_type = request.headers.get("content-type", "").lower()
        magnet_type: Optional[Literal["large", "small"]] = None
        mode: Literal["coastdown", "full"] = "coastdown"

        if "multipart/form-data" in content_type:
            form = await request.form()
            upload = form.get("file")
            if upload is None or not hasattr(upload, "read"):
                raise HTTPException(status_code=400, detail="Multipart request must include a 'file' field.")
            raw_bytes = await upload.read()
            if len(raw_bytes) > cfg.max_upload_bytes:
                raise HTTPException(status_code=413, detail="Uploaded file exceeds maximum size.")
            safe_filename = _sanitize_filename(getattr(upload, "filename", "calibration.csv"))

            raw_mag = form.get("magnet_type")
            if raw_mag in ("large", "small"):
                magnet_type = raw_mag  # type: ignore[assignment]
            elif raw_mag not in (None, ""):
                raise HTTPException(status_code=400, detail="Invalid magnet_type; expected 'large' or 'small'.")

            raw_mode = form.get("mode")
            if raw_mode in ("coastdown", "full"):
                mode = raw_mode  # type: ignore[assignment]
            elif raw_mode not in (None, ""):
                raise HTTPException(status_code=400, detail="Invalid mode; expected 'coastdown' or 'full'.")
        elif "application/json" in content_type:
            try:
                body = await request.json()
                req = CalibrationAnalyzeRideRequest.model_validate(body)
            except Exception as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc
            manifest = require_ride(req.ride_id)
            raw_bytes = store.get_bytes(f"{manifest.storage_prefix}/raw.jsonl") or _assemble_raw_jsonl(
                store, manifest
            )
            if not raw_bytes:
                raise HTTPException(status_code=400, detail="Ride contains no telemetry data.")
            safe_filename = _sanitize_filename(f"{req.ride_id}.jsonl")
            magnet_type = req.magnet_type or manifest.magnet_type
            mode = req.mode
        else:
            raise HTTPException(
                status_code=415,
                detail="Expected 'multipart/form-data' or 'application/json'.",
            )

        now = _utc_now()
        cal_id = f"cal_{now.strftime('%Y%m%dT%H%M%SZ')}_{secrets.token_hex(4)}"
        storage_prefix = f"calibrations/{now.strftime('%Y/%m/%d')}/{cal_id}"
        store.put_bytes(
            f"{storage_prefix}/input/{safe_filename}",
            raw_bytes,
            content_type="text/csv" if safe_filename.lower().endswith(".csv") else "application/x-ndjson",
        )

        result = _run_calibration_analysis(
            data=raw_bytes,
            filename=safe_filename,
            cal_id=cal_id,
            storage_prefix=storage_prefix,
            magnet_type=magnet_type,
            mode=mode,
        )
        store.put_json(f"{storage_prefix}/result.json", result.model_dump())
        return result

    @app.exception_handler(AuthError)
    async def auth_error_handler(_: Request, exc: AuthError) -> JSONResponse:
        return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})

    # -------------------------------------------------------------------------
    # Optional same-origin PWA static hosting (registered after all API/WS routes)
    # -------------------------------------------------------------------------
    if cfg.pwa_dist_dir:
        dist_root = Path(cfg.pwa_dist_dir).resolve()
        index_file = dist_root / "index.html"
        if index_file.is_file():
            no_cache_names = {"index.html", "sw.js", "registerSW.js", "manifest.webmanifest"}

            def _cache_control_for(rel_path: str) -> str:
                if rel_path.startswith("assets/"):
                    return "public, max-age=31536000, immutable"
                name = Path(rel_path).name
                if name in no_cache_names or (name.startswith("workbox-") and name.endswith(".js")):
                    return "no-cache"
                return "public, max-age=3600"

            @app.get("/", include_in_schema=False)
            async def serve_pwa_root() -> FileResponse:
                return FileResponse(index_file, headers={"Cache-Control": "no-cache"})

            @app.get("/{full_path:path}", include_in_schema=False)
            async def serve_pwa_path(full_path: str) -> FileResponse:
                if full_path == "api" or full_path.startswith("api/"):
                    raise HTTPException(status_code=404, detail="Not Found")
                if ".." in Path(full_path).parts:
                    raise HTTPException(status_code=404, detail="Not Found")
                candidate = (dist_root / full_path).resolve()
                if not candidate.is_relative_to(dist_root):
                    raise HTTPException(status_code=404, detail="Not Found")
                if full_path and candidate.is_file():
                    return FileResponse(
                        candidate,
                        headers={"Cache-Control": _cache_control_for(full_path)},
                    )
                if "." in Path(full_path).name:
                    raise HTTPException(status_code=404, detail="Not Found")
                return FileResponse(index_file, headers={"Cache-Control": "no-cache"})

    return app
