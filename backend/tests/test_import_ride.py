"""Tests for POST /api/v1/rides/import (JSONL, gzipped JSONL, BLE, CSV, dedup, legacy aliases)."""

from __future__ import annotations

import gzip
import json
import math
from typing import Dict

from fastapi.testclient import TestClient

from irt_cloud.analysis import load_eddy_model
from irt_cloud.app import create_app
from irt_cloud.config import Settings
from irt_cloud.storage import InMemoryStorageBackend

TEST_TOKEN = "test-import-token-1234567890"


def _make_client() -> TestClient:
    settings = Settings(
        api_tokens=(TEST_TOKEN,),
        storage_backend="memory",
        is_cloud_run=False,
    )
    app = create_app(settings=settings, storage=InMemoryStorageBackend())
    return TestClient(app)


def _auth_headers() -> Dict[str, str]:
    return {"Authorization": f"Bearer {TEST_TOKEN}"}


def _build_ant_jsonl(*, started_at: str = "2026-11-15T14:30:00Z", started_ms: int = 1794753000000) -> str:
    lines = [
        json.dumps(
            {
                "v": 1,
                "type": "session",
                "startedAt": started_at,
                "startedMs": started_ms,
                "transport": "ant",
                "fecMagCal": {"version": 3, "magnetType": "large"},
                "rideMetadata": {"bike": "Domane", "magnetType": "large", "pmZeroOffsetDone": True},
            }
        )
    ]
    for i in range(40):
        el_ms = i * 500
        ts_ms = started_ms + el_ms
        lines.append(
            json.dumps(
                {
                    "v": 1,
                    "type": "packet",
                    "tsMs": ts_ms,
                    "elapsedMs": el_ms,
                    "dir": "RX",
                    "src": "trainer",
                    "page": 16,
                    "decoded": {"speedMps": 9.0},
                }
            )
        )
        lines.append(
            json.dumps(
                {
                    "v": 1,
                    "type": "packet",
                    "tsMs": ts_ms,
                    "elapsedMs": el_ms,
                    "dir": "RX",
                    "src": "trainer",
                    "page": 241,
                    "decoded": {"servoPosition": 1350, "resistanceMode": 2, "ergTargetW": 200},
                }
            )
        )
        lines.append(
            json.dumps(
                {
                    "v": 1,
                    "type": "packet",
                    "tsMs": ts_ms,
                    "elapsedMs": el_ms,
                    "dir": "RX",
                    "src": "power_meter",
                    "page": 16,
                    "decoded": {"instantPowerW": 201.0 + (i % 3), "cadenceRpm": 90},
                }
            )
        )
    return "\n".join(lines) + "\n"


def _build_coastdown_csv() -> str:
    model = load_eddy_model("large")
    dt = 0.25
    v = 15.0
    t = 0.0
    start_ms = 1794800000000
    rows = [
        "timestamp_ms,elapsed_s,protocol_id,step_index,step_id,phase,target_servo,actual_servo,"
        "flywheel_ticks,roller_speed_mps,roller_speed_mph,roller_watts,pm_watts,pm_cadence,pcb_temp_c,target_power_w"
    ]
    for _ in range(120):
        rows.append(
            f"{int(start_ms + t * 1000)},{t:.2f},coastdown,0,s0,coast,2000,2000,0,"
            f"{v:.4f},{v * 2.23694:.3f},0,,,24.5,0"
        )
        f_drag = model.k_drag * v * v
        f_rr = model.f_rr
        dv = -(f_drag + f_rr) / model.m_eff * dt
        v = max(0.5, v + dv)
        t += dt
        if v <= 1.0:
            break
    return "\n".join(rows) + "\n"


def test_import_requires_auth() -> None:
    client = _make_client()
    res = client.post(
        "/api/v1/rides/import",
        files={"file": ("ride.jsonl", _build_ant_jsonl().encode("utf-8"), "application/x-ndjson")},
    )
    assert res.status_code == 401


def test_import_ant_jsonl_preserves_timestamp_and_populates_fleet() -> None:
    client = _make_client()
    payload = _build_ant_jsonl().encode("utf-8")
    res = client.post(
        "/api/v1/rides/import",
        headers=_auth_headers(),
        files={"file": ("irt-ant-log-2026-11-15_14-30-00.jsonl", payload, "application/x-ndjson")},
        data={"client_name": "Bench Archive"},
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["deduplicated"] is False
    assert body["manifest"]["status"] == "finalized"
    assert body["manifest"]["created_at"] == "2026-11-15T14:30:00Z"
    assert body["manifest"]["source_filename"] == "irt-ant-log-2026-11-15_14-30-00.jsonl"
    assert body["manifest"]["client_name"] == "Bench Archive"
    assert body["manifest"]["transport"] == "ant"
    assert body["summary"]["has_pm_data"] is True
    assert body["summary"]["total_packets"] > 0

    rides = client.get("/api/v1/rides", headers=_auth_headers()).json()["rides"]
    assert any(r["ride_id"] == body["ride_id"] for r in rides)

    fleet = client.get("/api/v1/analytics/fleet", headers=_auth_headers()).json()
    assert fleet["total_rides"] == 1
    assert fleet["pm_rides"] == 1
    assert fleet["rides"][0]["created_at"] == "2026-11-15T14:30:00Z"


def test_import_gzip_and_deduplication() -> None:
    client = _make_client()
    raw = _build_ant_jsonl().encode("utf-8")
    gz = gzip.compress(raw)

    r1 = client.post(
        "/api/v1/rides/import",
        headers=_auth_headers(),
        files={"file": ("ride.jsonl.gz", gz, "application/gzip")},
    )
    assert r1.status_code == 200, r1.text
    id1 = r1.json()["ride_id"]
    assert r1.json()["deduplicated"] is False

    # Same uncompressed content sent again should deduplicate
    r2 = client.post(
        "/api/v1/rides/import",
        headers=_auth_headers(),
        files={"file": ("ride-copy.jsonl", raw, "application/x-ndjson")},
        data={"deduplicate": "true"},
    )
    assert r2.status_code == 200, r2.text
    assert r2.json()["deduplicated"] is True
    assert r2.json()["ride_id"] == id1

    # Disabling deduplication creates a new ride
    r3 = client.post(
        "/api/v1/rides/import",
        headers=_auth_headers(),
        files={"file": ("ride-dup.jsonl", raw, "application/x-ndjson")},
        data={"deduplicate": "false"},
    )
    assert r3.status_code == 200, r3.text
    assert r3.json()["deduplicated"] is False
    assert r3.json()["ride_id"] != id1


def test_import_ble_jsonl_detects_transport() -> None:
    client = _make_client()
    lines = [
        json.dumps({"v": 1, "type": "session", "startedAt": "2026-11-18T10:00:00Z", "transport": "ble"}),
        json.dumps(
            {
                "v": 1,
                "type": "ble",
                "elapsedMs": 1000,
                "dir": "NOTIFY",
                "charUuid": "2ad2",
                "decoded": "speed=9.2 m/s power=180 W cadence=88 rpm",
            }
        ),
    ]
    res = client.post(
        "/api/v1/rides/import",
        headers=_auth_headers(),
        files={"file": ("ble-ride.jsonl", ("\n".join(lines) + "\n").encode("utf-8"), "application/x-ndjson")},
    )
    assert res.status_code == 200, res.text
    assert res.json()["manifest"]["transport"] == "ble"
    assert res.json()["summary"]["total_packets"] == 1


def test_import_calibration_csv_and_run_coastdown_fit() -> None:
    client = _make_client()
    csv_bytes = _build_coastdown_csv().encode("utf-8")
    res = client.post(
        "/api/v1/rides/import",
        headers=_auth_headers(),
        files={"file": ("coastdown_20261116_080000.csv", csv_bytes, "text/csv")},
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["manifest"]["status"] == "finalized"
    assert body["summary"]["total_packets"] > 100

    # Verify the converted raw.jsonl works with hosted calibration fitting (load_ant_jsonl)
    cal = client.post(
        "/api/v1/calibration/analyze",
        headers=_auth_headers(),
        json={"ride_id": body["ride_id"], "mode": "coastdown", "magnet_type": "large"},
    )
    assert cal.status_code == 200, cal.text
    cal_body = cal.json()
    assert cal_body["recommended_settings"]["rr"] is not None
    assert math.isfinite(float(cal_body["recommended_settings"]["rr"]))


def test_import_legacy_cli_aliases() -> None:
    client = _make_client()
    lines = [
        json.dumps({"type": "packet", "elapsed_ms": 0, "device_type": 17, "page": 16, "decoded": {"speedMps": 8.5}}),
        json.dumps({"type": "packet", "elapsed_ms": 500, "source": "power_meter", "page": 16, "decoded": {"instantPowerW": 175.0}}),
        json.dumps({"type": "packet", "elapsed_ms": 1000, "device_type": "fec", "page": 241, "decoded": {"servoPosition": 1400}}),
    ]
    res = client.post(
        "/api/v1/rides/import",
        headers=_auth_headers(),
        files={"file": ("legacy_2026-10-01_12-00-00.jsonl", ("\n".join(lines) + "\n").encode("utf-8"), "application/x-ndjson")},
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["manifest"]["created_at"] == "2026-10-01T12:00:00Z"
    assert body["summary"]["has_pm_data"] is True
    assert body["summary"]["total_packets"] == 3


def test_import_validation_errors() -> None:
    client = _make_client()
    # Non-multipart body -> 415
    r_non_mp = client.post("/api/v1/rides/import", headers=_auth_headers(), data={"client_name": "x"})
    assert r_non_mp.status_code == 415

    # Multipart missing 'file' field -> 400
    r_missing = client.post(
        "/api/v1/rides/import",
        headers=_auth_headers(),
        files={"other": (None, "x")},
    )
    assert r_missing.status_code == 400

    # Empty file
    r_empty = client.post(
        "/api/v1/rides/import",
        headers=_auth_headers(),
        files={"file": ("empty.jsonl", b"", "application/x-ndjson")},
    )
    assert r_empty.status_code == 400

    # Invalid CSV missing required headers
    r_csv = client.post(
        "/api/v1/rides/import",
        headers=_auth_headers(),
        files={"file": ("bad.csv", b"foo,bar\n1,2\n", "text/csv")},
    )
    assert r_csv.status_code == 400
