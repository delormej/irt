"""Tests for the Phase 12 hosted calibration API wrapper."""

from __future__ import annotations

import csv
import io
import json
import sys
from typing import List, Tuple

import pytest

from irt_cloud.analysis import load_eddy_model
from irt_cloud.analysis.calibration_api import analyze_calibration_bytes


def _simulate_coastdown(
    *,
    v_start: float,
    servo: float,
    m_eff: float,
    k_drag: float,
    f_rr: float,
    k_gap: float,
    dt: float = 0.25,
    v_stop: float = 0.4,
    magnet_type: str = "large",
) -> List[Tuple[float, float]]:
    model = load_eddy_model(magnet_type)
    model.k_gap = k_gap
    out: List[Tuple[float, float]] = []
    v = v_start
    t = 0.0
    sub_dt = 0.025
    steps_per_sample = int(round(dt / sub_dt))
    while v > v_stop and t < 40.0:
        out.append((t, v))
        for _ in range(steps_per_sample):
            p_loss = (k_drag * v * v + f_rr) * v + float(model.power_mag(v, servo, 0.0))
            decel = p_loss / max(m_eff * max(v, 0.2), 1e-6)
            v = max(0.0, v - decel * sub_dt)
            if v <= v_stop:
                break
        t += dt
    out.append((t, max(0.0, v)))
    return out


def _build_coastdown_csv(
    *,
    f_rr: float = 16.5,
    k_gap: float = 1.08,
    m_eff: float = 11.181,
    magnet_type: str = "large",
) -> bytes:
    model = load_eddy_model(magnet_type)
    k_drag = float(model.k_drag)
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
    segments = [
        (2000, 12.5),
        (2000, 13.0),
        (1100, 12.5),
    ]
    for servo, v_start in segments:
        # 2 s lead-in at constant high speed so peak is cleanly detected
        for _ in range(8):
            writer.writerow([int(base_ms + t_cur * 1000), round(t_cur, 3), round(v_start, 4), servo, "", "", "", 28])
            t_cur += 0.25
        for t_rel, v in _simulate_coastdown(
            v_start=v_start,
            servo=servo,
            m_eff=m_eff,
            k_drag=k_drag,
            f_rr=f_rr,
            k_gap=k_gap,
            magnet_type=magnet_type,
        ):
            t_row = t_cur + t_rel
            writer.writerow([int(base_ms + t_row * 1000), round(t_row, 3), round(v, 4), servo, "", "", "", 28])
        t_cur += 25.0

    return buf.getvalue().encode("utf-8")


def _build_coastdown_and_pm_jsonl(
    *,
    f_rr: float = 15.018,
    k_gap: float = 0.94,
    include_steady_pm: bool = False,
) -> bytes:
    model = load_eddy_model("large")
    k_drag = float(model.k_drag)
    m_eff = float(model.m_eff)
    lines: List[str] = [
        json.dumps({"v": 1, "type": "session", "startedMs": 1_700_000_000_000, "fecSettings": {}}),
        "{this is intentionally malformed json",
    ]
    t_cur = 0.0

    def emit(t_s: float, v: float, servo: float, pm_w: float | None = None, cad: float = 0.0) -> None:
        ms = int(round(t_s * 1000.0))
        lines.append(
            json.dumps(
                {
                    "v": 1,
                    "type": "packet",
                    "elapsedMs": ms,
                    "dir": "RX",
                    "src": "trainer",
                    "page": 16,
                    "decoded": {"speedMps": round(v, 4)},
                }
            )
        )
        lines.append(
            json.dumps(
                {
                    "v": 1,
                    "type": "packet",
                    "elapsedMs": ms,
                    "dir": "RX",
                    "src": "trainer",
                    "page": 241,
                    "decoded": {"servoPosition": int(servo), "temperature": 29},
                }
            )
        )
        if pm_w is not None:
            lines.append(
                json.dumps(
                    {
                        "v": 1,
                        "type": "packet",
                        "elapsedMs": ms,
                        "dir": "RX",
                        "src": "power_meter",
                        "page": 16,
                        "decoded": {"instantPowerW": round(pm_w, 2), "cadenceRpm": cad},
                    }
                )
            )

    if include_steady_pm:
        # Mag-OFF steady windows across 4 speeds (14 s each to clear 3 s servo margins)
        for v_hold in (6.0, 8.0, 10.0, 12.0):
            p_hold = (k_drag * v_hold * v_hold + f_rr) * v_hold
            for _ in range(56):
                emit(t_cur, v_hold, 2000, pm_w=p_hold, cad=88.0)
                t_cur += 0.25
        # Mag-ON steady windows across 2 servos & 3 speeds (14 s each)
        for servo_hold in (1100, 1300):
            for v_hold in (7.0, 9.0, 11.0):
                p_hold = (k_drag * v_hold * v_hold + f_rr) * v_hold + k_gap * float(
                    model.power_mag(v_hold, servo_hold, 0.0)
                )
                for _ in range(56):
                    emit(t_cur, v_hold, servo_hold, pm_w=p_hold, cad=90.0)
                    t_cur += 0.25

    for servo, v_start in [(2000, 12.5), (1100, 12.5)]:
        for _ in range(8):
            emit(t_cur, v_start, servo, pm_w=0.0 if include_steady_pm else None, cad=0.0)
            t_cur += 0.25
        for t_rel, v in _simulate_coastdown(
            v_start=v_start,
            servo=servo,
            m_eff=m_eff,
            k_drag=k_drag,
            f_rr=f_rr,
            k_gap=k_gap,
        ):
            emit(t_cur + t_rel, v, servo, pm_w=0.0 if include_steady_pm else None, cad=0.0)
        t_cur += 25.0

    return ("\n".join(lines) + "\n").encode("utf-8")


def test_no_hardware_deps_imported() -> None:
    assert not any(name == "openant" or name.startswith("openant.") for name in sys.modules)
    assert not any(name == "bleak" or name.startswith("bleak.") for name in sys.modules)


def test_analyze_calibration_csv_recovers_frr_and_kgap() -> None:
    csv_bytes = _build_coastdown_csv(f_rr=16.5, k_gap=1.08, m_eff=11.181, magnet_type="large")
    resp = analyze_calibration_bytes(
        data=csv_bytes,
        filename="bench-coastdown.csv",
        cal_id="cal-001",
        storage_prefix="calibrations/2026/12/29/cal-001",
        magnet_type="large",
        mode="coastdown",
    )
    assert resp.cal_id == "cal-001"
    assert resp.source_name == "bench-coastdown.csv"
    assert resp.mode == "coastdown"
    assert resp.magnet_type == "large"
    assert resp.eddy_fit is None
    assert len(resp.coastdown["coastdowns"]) == 3
    assert resp.recommended_settings.rr == pytest.approx(16.5, abs=0.8)
    assert resp.recommended_settings.k_gap == pytest.approx(1.08, abs=0.06)
    assert resp.recommended_settings.gap_offset == pytest.approx(80, abs=60)
    assert resp.recommended_settings.m_eff is not None
    # Strictly JSON-serializable with no NaN/Inf
    json.dumps(resp.model_dump(), allow_nan=False)


def test_analyze_calibration_jsonl_skips_malformed_and_runs_full_fit() -> None:
    jsonl_bytes = _build_coastdown_and_pm_jsonl(f_rr=15.018, k_gap=0.94, include_steady_pm=True)
    resp = analyze_calibration_bytes(
        data=jsonl_bytes,
        filename="sweep-with-bad-line.jsonl",
        cal_id="cal-002",
        storage_prefix="calibrations/2026/12/29/cal-002",
        magnet_type="large",
        mode="full",
    )
    assert any("malformed" in w.lower() for w in resp.warnings)
    assert resp.coastdown["has_external_pm"] is True
    assert resp.recommended_settings.rr == pytest.approx(15.018, abs=0.8)
    assert resp.recommended_settings.k_gap == pytest.approx(0.94, abs=0.06)
    assert resp.eddy_fit is not None
    assert "base_fit" in resp.eddy_fit
    assert "eddy_smythe" in resp.eddy_fit
    assert resp.eddy_fit["base_fit"]["f_rr_n"] == pytest.approx(15.018, abs=0.8)
    json.dumps(resp.model_dump(), allow_nan=False)


def test_analyze_calibration_small_magnet_and_insufficient_full_windows() -> None:
    csv_bytes = _build_coastdown_csv(f_rr=15.5, k_gap=1.02, magnet_type="small")
    resp = analyze_calibration_bytes(
        data=csv_bytes,
        filename="small-coast.csv",
        cal_id="cal-003",
        storage_prefix="calibrations/2026/12/29/cal-003",
        magnet_type="small",
        mode="full",
    )
    assert resp.magnet_type == "small"
    assert resp.eddy_fit is None
    assert any("power meter" in w.lower() for w in resp.warnings)
    assert resp.recommended_settings.k_gap == pytest.approx(1.02, abs=0.08)


def test_analyze_calibration_empty_and_invalid_inputs() -> None:
    empty_csv = (
        "timestamp_ms,elapsed_s,roller_speed_mps,actual_servo,"
        "pm_watts,pm_cadence,roller_watts,pcb_temp_c\n"
    ).encode("utf-8")
    resp = analyze_calibration_bytes(
        data=empty_csv,
        filename="empty.csv",
        cal_id="cal-empty",
        storage_prefix="calibrations/empty",
    )
    assert resp.warnings
    json.dumps(resp.model_dump(), allow_nan=False)

    resp_bad_jsonl = analyze_calibration_bytes(
        data=b"{bad\n{also bad\n",
        filename="bad.jsonl",
        cal_id="cal-bad",
        storage_prefix="calibrations/bad",
    )
    assert len(resp_bad_jsonl.warnings) >= 1

    with pytest.raises(ValueError):
        analyze_calibration_bytes(
            data=b"hello",
            filename="notes.txt",
            cal_id="cal-txt",
            storage_prefix="calibrations/txt",
        )
