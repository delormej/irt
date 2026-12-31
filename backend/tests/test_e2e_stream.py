"""End-to-end integration tests for IRT Cloud API (Option #1 Shared Bearer API Token)."""

from __future__ import annotations

import csv
import gzip
import io
import json
import sys
from pathlib import Path
from typing import Any, List

import pytest
from fastapi.testclient import TestClient

from irt_cloud.analysis import load_eddy_model
from irt_cloud.app import WS_CLOSE_UNAUTHORIZED, create_app
from irt_cloud.config import Settings
from irt_cloud.schemas import LiveAnalysisSnapshot, RideSummaryReport
from irt_cloud.storage import LocalStorageBackend

PRIMARY_TOKEN = "tok-primary-test-123"
SECONDARY_TOKEN = "tok-secondary-rotated-456"
ORIGIN = "https://delormej.github.io"


def _make_settings(storage_dir: Path) -> Settings:
    return Settings(
        storage_backend="local",
        local_storage_dir=str(storage_dir),
        region="us-east1",
        api_tokens=(PRIMARY_TOKEN, SECONDARY_TOKEN),
        allowed_origins=(ORIGIN, "http://localhost:5173"),
        auth_rate_limit_requests=30,
        auth_rate_limit_window_seconds=60,
    )


def _hex(*vals: int) -> str:
    return bytes(vals).hex().upper()


def _enc_fe_page_10(speed_mps: float) -> str:
    raw = int(round(speed_mps * 1000.0)) & 0xFFFF
    return _hex(0x10, 0x19, 0x00, 0x00, raw & 0xFF, (raw >> 8) & 0xFF, 0x00, 0x30)


def _enc_fe_page_19(power_w: int, cadence_rpm: int) -> str:
    p = power_w & 0x0FFF
    return _hex(0x19, 0x01, cadence_rpm & 0xFF, 0x00, 0x00, p & 0xFF, (p >> 8) & 0x0F, 0x00)


def _enc_fe_page_f1(servo: int, target_w: int, mode: int, temp_c: int, pm_conn: bool) -> str:
    t_lo = target_w & 0xFF
    t_hi = ((target_w >> 8) & 0x3F) | ((mode & 0x03) << 6)
    byte7 = (temp_c & 0x7F) | (0x80 if pm_conn else 0x00)
    return _hex(0xF1, servo & 0xFF, (servo >> 8) & 0xFF, t_lo, t_hi, 0x00, 0x00, byte7)


def _enc_pm_page_10(power_w: int, cadence_rpm: int) -> str:
    return _hex(
        0x10,
        0x01,
        0xFF,
        cadence_rpm & 0xFF,
        0x00,
        0x00,
        power_w & 0xFF,
        (power_w >> 8) & 0xFF,
    )


def _pkt(elapsed_ms: int, src: str, page: int, hex_str: str) -> str:
    return json.dumps(
        {
            "v": 1,
            "type": "packet",
            "tsMs": 1_700_000_000_000 + elapsed_ms,
            "elapsedMs": elapsed_ms,
            "dir": "RX",
            "ch": 0 if src == "trainer" else 1,
            "src": src,
            "page": page,
            "hex": hex_str,
        }
    )


def _build_synthetic_ride_lines() -> List[str]:
    """Generate a synthetic Phase 20 ANT+ JSONL ride: steady 150 W (PM 155 W), step to 220 W, shift marker."""
    lines: List[str] = [
        json.dumps(
            {
                "v": 1,
                "type": "session",
                "startedMs": 1_700_000_000_000,
                "rideMetadata": {
                    "bike": "Road Test",
                    "tire": "GP5000 28c",
                    "tirePressurePsi": 80,
                    "riderWeightKg": 74.5,
                    "pmModel": "Assioma Duo",
                    "pmZeroOffsetDone": True,
                    "roomTempC": 20.5,
                    "controller": "PWA",
                    "magnetType": "large",
                },
                "fecMagCal": {
                    "gapOffset": 0,
                    "kGap": 1.0,
                    "magnetType": "large",
                    "uninitialized": False,
                },
            }
        )
    ]

    for sec in range(0, 36):
        ms = sec * 1000
        lines.append(_pkt(ms, "trainer", 0x10, _enc_fe_page_10(8.5)))
        lines.append(_pkt(ms + 100, "trainer", 0x19, _enc_fe_page_19(150, 90)))
        lines.append(_pkt(ms + 200, "trainer", 0xF1, _enc_fe_page_f1(1350, 150, 2, 26, True)))
        lines.append(_pkt(ms + 300, "power_meter", 0x10, _enc_pm_page_10(155, 90)))

    for sec in range(36, 71):
        ms = sec * 1000
        dt_step = sec - 36
        if dt_step < 2:
            pm_w = 185 + dt_step * 20
        elif dt_step == 2:
            pm_w = 224
        else:
            pm_w = 220
        lines.append(_pkt(ms, "trainer", 0x10, _enc_fe_page_10(9.5)))
        lines.append(_pkt(ms + 100, "trainer", 0x19, _enc_fe_page_19(220, 92)))
        lines.append(_pkt(ms + 200, "trainer", 0xF1, _enc_fe_page_f1(1100, 220, 2, 27, True)))
        lines.append(_pkt(ms + 300, "power_meter", 0x10, _enc_pm_page_10(pm_w, 92)))

        if sec == 55:
            lines.append(
                json.dumps(
                    {
                        "v": 1,
                        "type": "marker",
                        "tsMs": 1_700_000_000_000 + ms + 500,
                        "elapsedMs": ms + 500,
                        "label": "shift_event",
                        "details": {"gear": "50x15"},
                    }
                )
            )

    return lines


def _build_coastdown_csv(f_rr: float = 16.0, k_gap: float = 1.05, magnet_type: str = "large") -> bytes:
    model = load_eddy_model(magnet_type)
    k_drag = float(model.k_drag)
    m_eff = float(model.m_eff)
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        [
            "timestamp_ms",
            "elapsed_s",
            "roller_speed_mps",
            "actual_servo",
            "pm_watts",
            "pm_cadence",
            "roller_watts",
            "pcb_temp_c",
        ]
    )
    t_cur = 0.0
    base_ms = 1_700_000_000_000
    for servo, v_start in [(2000, 12.5), (1100, 12.5)]:
        for _ in range(8):
            writer.writerow([int(base_ms + t_cur * 1000), round(t_cur, 3), round(v_start, 4), servo, "", "", "", 27])
            t_cur += 0.25
        v = v_start
        t_rel = 0.0
        while v > 0.4 and t_rel < 40.0:
            t_row = t_cur + t_rel
            writer.writerow([int(base_ms + t_row * 1000), round(t_row, 3), round(v, 4), servo, "", "", "", 27])
            for _ in range(10):
                p_loss = (k_drag * v * v + f_rr) * v + k_gap * float(model.power_mag(v, servo, 0.0))
                v = max(0.0, v - (p_loss / max(m_eff * max(v, 0.2), 1e-6)) * 0.025)
                if v <= 0.4:
                    break
            t_rel += 0.25
        t_cur += 25.0
    return buf.getvalue().encode("utf-8")


def test_no_cryptography_or_hardware_deps_imported() -> None:
    assert not any(name == "cryptography" or name.startswith("cryptography.") for name in sys.modules)
    assert not any(name == "openant" or name.startswith("openant.") for name in sys.modules)
    assert not any(name == "bleak" or name.startswith("bleak.") for name in sys.modules)


def test_e2e_bearer_auth_ws_stream_fallback_and_calibration(tmp_path: Path) -> None:
    storage_dir = tmp_path / "storage"
    store = LocalStorageBackend(storage_dir)
    cfg = _make_settings(storage_dir)
    app = create_app(settings=cfg, storage=store)
    client = TestClient(app)

    # 1. Health check (unauthenticated)
    health = client.get("/healthz")
    assert health.status_code == 200
    assert health.json() == {
        "status": "ok",
        "service": "irt-emotion-api",
        "version": "0.1.0",
        "storage_backend": "local",
        "region": "us-east1",
    }

    # 2. Shared Bearer API token verification (primary, rotated secondary, missing, wrong)
    missing = client.get("/api/v1/auth/verify")
    assert missing.status_code == 401
    assert missing.headers.get("cache-control") == "no-store"

    wrong = client.get("/api/v1/auth/verify", headers={"Authorization": "Bearer nope-wrong"})
    assert wrong.status_code == 401
    assert wrong.headers.get("cache-control") == "no-store"

    ok1 = client.get("/api/v1/auth/verify", headers={"Authorization": f"Bearer {PRIMARY_TOKEN}"})
    assert ok1.status_code == 200
    assert ok1.headers.get("cache-control") == "no-store"
    assert ok1.json() == {"ok": True, "service": "irt-emotion-api", "version": "0.1.0"}

    ok2 = client.get("/api/v1/auth/verify", headers={"Authorization": f"Bearer {SECONDARY_TOKEN}"})
    assert ok2.status_code == 200
    assert ok2.json()["ok"] is True

    auth_primary = {"Authorization": f"Bearer {PRIMARY_TOKEN}"}
    auth_secondary = {"Authorization": f"Bearer {SECONDARY_TOKEN}"}

    # 3. Create Ride 1 with client_name
    ride1_resp = client.post(
        "/api/v1/rides",
        headers=auth_primary,
        json={
            "transport": "ant",
            "magnet_type": "large",
            "client_name": "Garage Laptop",
            "metadata": {"bike": "Road Test", "magnetType": "large", "pmZeroOffsetDone": True},
        },
    )
    assert ride1_resp.status_code == 200
    ride1 = ride1_resp.json()
    ride1_id = ride1["ride_id"]
    ws_path = ride1["ws_path"]
    assert ws_path == f"/api/v1/rides/{ride1_id}/stream"
    assert ride1["manifest"]["client_name"] == "Garage Laptop"
    storage_prefix_1 = ride1["manifest"]["storage_prefix"]

    # 4a. WS without auth frame MUST be rejected (4401)
    with client.websocket_connect(ws_path) as ws_unauth:
        ws_unauth.send_json({"type": "lines", "lines": ['{"type":"marker","label":"bad"}']})
        err = ws_unauth.receive_json()
        assert err["type"] == "error"
        assert err["code"] == "unauthorized"
        close = ws_unauth.receive()
        assert close["type"] == "websocket.close"
        assert close["code"] == WS_CLOSE_UNAUTHORIZED

    # 4b. WS with query-param token MUST still be rejected if first frame is not auth (4401)
    with client.websocket_connect(f"{ws_path}?token={PRIMARY_TOKEN}") as ws_qs:
        ws_qs.send_json({"type": "ping"})
        err = ws_qs.receive_json()
        assert err["type"] == "error"
        assert err["code"] == "unauthorized"
        close = ws_qs.receive()
        assert close["type"] == "websocket.close"
        assert close["code"] == WS_CLOSE_UNAUTHORIZED

    # 5. Authenticated WS streaming of synthetic ANT+ JSONL ride
    ride_lines = _build_synthetic_ride_lines()
    seen_ack = False
    seen_analysis: List[dict[str, Any]] = []
    finalized_frame: dict[str, Any] | None = None

    with client.websocket_connect(ws_path) as ws:
        ws.send_json({"type": "auth", "token": PRIMARY_TOKEN})
        auth_ok = ws.receive_json()
        assert auth_ok == {"type": "auth_ok", "ride_id": ride1_id}
        assert "device_id" not in auth_ok

        ws.send_json({"type": "ping"})
        pong = ws.receive_json()
        assert pong["type"] == "pong"
        assert isinstance(pong["ts"], int)

        mid = len(ride_lines) // 2
        ws.send_json({"type": "lines", "lines": ride_lines[:mid], "chunk_index": 0})
        ws.send_json({"type": "lines", "lines": ride_lines[mid:], "chunk_index": 1})
        ws.send_json({"type": "flush"})

        while True:
            msg = ws.receive_json()
            if msg["type"] == "ack":
                seen_ack = True
                assert isinstance(msg["chunk_index"], int)
                assert msg["lines_accepted"] > 0
                assert msg["total_lines"] > 0
            elif msg["type"] == "analysis":
                seen_analysis.append(msg["snapshot"])
                if msg["snapshot"]["lines_processed"] == len(ride_lines):
                    break
            else:
                pytest.fail(f"Unexpected WS message before finalize: {msg}")

        assert seen_ack is True
        assert seen_analysis
        latest_snap = LiveAnalysisSnapshot.model_validate(seen_analysis[-1])
        assert latest_snap.lines_processed == len(ride_lines)
        assert latest_snap.marker_count == 1
        assert latest_snap.packet_count > 100
        assert latest_snap.metrics.steady_samples > 0
        assert latest_snap.metrics.step_count >= 1
        assert latest_snap.rls_theta.update_count > 0
        assert latest_snap.feedback

        ws.send_json({"type": "finalize"})
        while True:
            msg = ws.receive_json()
            if msg["type"] in ("ack", "analysis"):
                continue
            if msg["type"] == "finalized":
                finalized_frame = msg
                break
            pytest.fail(f"Unexpected WS message during finalize: {msg}")

    assert finalized_frame is not None
    ws_summary = RideSummaryReport.model_validate(finalized_frame["summary"])
    assert ws_summary.ride_id == ride1_id
    assert ws_summary.has_pm_data is True
    assert ws_summary.marker_count == 1
    assert ws_summary.baseline_a0.steady_samples > 0
    assert len(ws_summary.steps) >= 1
    assert ws_summary.steps[0].from_w == pytest.approx(150.0)
    assert ws_summary.steps[0].to_w == pytest.approx(220.0)
    assert ws_summary.rls_theta.update_count > 0
    assert [m.name for m in ws_summary.model_comparison_a3] == [
        "raw_model",
        "constant_offset_c0",
        "rls_3param",
    ]
    assert len(ws_summary.disturbances) >= 1

    # 6. Verify gzipped chunks persisted losslessly in local storage
    chunk_paths = store.list_paths(f"{storage_prefix_1}/chunks/")
    assert len(chunk_paths) >= 1
    assert all(p.endswith(".jsonl.gz") for p in chunk_paths)
    reconstructed_lines: List[str] = []
    for cp in chunk_paths:
        gz_bytes = store.get_bytes(cp)
        assert gz_bytes is not None
        reconstructed_lines.extend(gzip.decompress(gz_bytes).decode("utf-8").splitlines())
    assert reconstructed_lines == ride_lines

    # 7. Verify REST endpoints accessible with rotated secondary token too
    rides_resp = client.get("/api/v1/rides", headers=auth_secondary)
    assert rides_resp.status_code == 200
    assert any(r["ride_id"] == ride1_id and r["status"] == "finalized" for r in rides_resp.json()["rides"])

    raw_resp = client.get(f"/api/v1/rides/{ride1_id}/raw", headers=auth_primary)
    assert raw_resp.status_code == 200
    assert raw_resp.headers["content-type"].startswith("application/x-ndjson")
    assert raw_resp.text.splitlines() == ride_lines

    analysis_resp = client.get(f"/api/v1/rides/{ride1_id}/analysis", headers=auth_primary)
    assert analysis_resp.status_code == 200
    assert LiveAnalysisSnapshot.model_validate(analysis_resp.json()).lines_processed == len(ride_lines)

    summary_resp = client.get(f"/api/v1/rides/{ride1_id}/summary", headers=auth_secondary)
    assert summary_resp.status_code == 200
    rest_summary = RideSummaryReport.model_validate(summary_resp.json())
    assert rest_summary.ride_id == ride1_id
    assert rest_summary.steps == ws_summary.steps

    # 8. HTTP chunk fallback on Ride 2 (JSON + gzip chunks)
    ride2_resp = client.post(
        "/api/v1/rides",
        headers=auth_secondary,
        json={"transport": "ble", "magnet_type": "small", "client_name": "Phone BLE"},
    )
    assert ride2_resp.status_code == 200
    ride2_id = ride2_resp.json()["ride_id"]

    c0 = client.post(
        f"/api/v1/rides/{ride2_id}/chunks",
        headers=auth_secondary,
        json={"chunk_index": 0, "lines": ride_lines[:10]},
    )
    assert c0.status_code == 200
    assert c0.json()["chunk_index"] == 0
    assert c0.json()["lines_accepted"] == 10
    assert c0.json()["analysis"] is not None

    gz_payload = gzip.compress(("\n".join(ride_lines[10:20]) + "\n").encode("utf-8"))
    c1 = client.post(
        f"/api/v1/rides/{ride2_id}/chunks",
        headers={**auth_secondary, "Content-Type": "application/gzip", "Content-Encoding": "gzip"},
        content=gz_payload,
    )
    assert c1.status_code == 200
    assert c1.json()["lines_accepted"] == 10

    fin2 = client.post(f"/api/v1/rides/{ride2_id}/finalize", headers=auth_secondary)
    assert fin2.status_code == 200
    assert fin2.json()["manifest"]["status"] == "finalized"
    assert fin2.json()["summary"]["total_lines"] == 20

    # 9a. Calibration analyze via multipart CSV upload
    csv_bytes = _build_coastdown_csv(f_rr=16.0, k_gap=1.05, magnet_type="large")
    cal_csv = client.post(
        "/api/v1/calibration/analyze",
        headers=auth_primary,
        files={"file": ("e2e-coast.csv", csv_bytes, "text/csv")},
        data={"magnet_type": "large", "mode": "coastdown"},
    )
    assert cal_csv.status_code == 200
    cal_csv_data = cal_csv.json()
    assert cal_csv_data["mode"] == "coastdown"
    assert cal_csv_data["magnet_type"] == "large"
    assert cal_csv_data["recommended_settings"]["rr"] == pytest.approx(16.0, abs=0.8)
    assert cal_csv_data["recommended_settings"]["k_gap"] == pytest.approx(1.05, abs=0.06)
    cal_csv_prefix = cal_csv_data["storage_prefix"]
    assert store.exists(f"{cal_csv_prefix}/input/e2e-coast.csv")
    assert store.exists(f"{cal_csv_prefix}/result.json")

    # 9b. Calibration analyze via JSON referencing uploaded Ride 1
    cal_ride = client.post(
        "/api/v1/calibration/analyze",
        headers=auth_secondary,
        json={"ride_id": ride1_id, "magnet_type": "large", "mode": "coastdown"},
    )
    assert cal_ride.status_code == 200
    cal_ride_data = cal_ride.json()
    assert cal_ride_data["source_name"] == f"{ride1_id}.jsonl"
    cal_ride_prefix = cal_ride_data["storage_prefix"]
    assert store.exists(f"{cal_ride_prefix}/input/{ride1_id}.jsonl")
    assert store.exists(f"{cal_ride_prefix}/result.json")

    # 10. Cross-ride fleet analytics endpoint
    assert client.get("/api/v1/analytics/fleet").status_code == 401
    fleet_resp = client.get("/api/v1/analytics/fleet?limit=10", headers=auth_primary)
    assert fleet_resp.status_code == 200
    fleet = fleet_resp.json()
    assert fleet["total_rides"] == 2
    assert fleet["finalized_rides"] == 2
    assert len(fleet["rides"]) == 2
    assert fleet["rides"][0]["ride_id"] == ride1_id
    assert fleet["rides"][1]["ride_id"] == ride2_id
    assert fleet["rides"][0]["created_at"] <= fleet["rides"][1]["created_at"]
    assert fleet["total_duration_s"] > 0

    # 11. Finalize syncs manifest.magnet_type when 0xF5 reports 'small' after create_ride defaulted to 'large'
    ride3_resp = client.post(
        "/api/v1/rides",
        headers=auth_primary,
        json={"transport": "ble", "magnet_type": "large", "client_name": "Pixel 10"},
    )
    assert ride3_resp.status_code == 200
    ride3_id = ride3_resp.json()["ride_id"]
    f5_line = json.dumps(
        {
            "v": 1,
            "type": "ble",
            "elapsedMs": 100,
            "dir": "NOTIFY",
            "serviceUuid": "e8990001",
            "charUuid": "e8990003-0000-1000-8000-00805f9b34fb",
            "hex": "00 0A F5 E8 FF 02 FF FF 01 01",
            "decoded": "Data Page #10 · Mag Cal (0xF5)",
        }
    )
    up = client.post(
        f"/api/v1/rides/{ride3_id}/chunks",
        headers=auth_primary,
        json={"chunk_index": 0, "lines": [f5_line]},
    )
    assert up.status_code == 200
    fin3 = client.post(f"/api/v1/rides/{ride3_id}/finalize", headers=auth_primary)
    assert fin3.status_code == 200
    assert fin3.json()["summary"]["magnet_type"] == "small"
    assert fin3.json()["manifest"]["magnet_type"] == "small"
    persisted_manifest = store.get_json(f"{fin3.json()['manifest']['storage_prefix']}/manifest.json")
    assert persisted_manifest["magnet_type"] == "small"
