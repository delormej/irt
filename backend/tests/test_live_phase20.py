"""Tests for the Phase 20 live streaming ERG/PM analysis engine."""

from __future__ import annotations

import json
import math
import sys

import numpy as np
import pytest

from irt_cloud.analysis import load_eddy_model
from irt_cloud.analysis.live_phase20 import (
    LivePhase20Analyzer,
    analyze_ride_jsonl_summary,
)
from irt_cloud.schemas import RideUserMetadata


def _pkt(
    elapsed_ms: int,
    src: str,
    page: int,
    decoded: dict,
    *,
    direction: str = "RX",
    hex_str: str = "",
) -> dict:
    rec = {
        "v": 1,
        "type": "packet",
        "tsMs": 1_700_000_000_000 + elapsed_ms,
        "elapsedMs": elapsed_ms,
        "dir": direction,
        "ch": 0 if src == "trainer" else 1,
        "src": src,
        "page": page,
        "hex": hex_str,
    }
    if decoded is not None:
        rec["decoded"] = decoded
    return rec


def _hex_bytes(*vals: int) -> str:
    return bytes(vals).hex().upper()


def _encode_page_10_trainer(speed_mps: float) -> str:
    raw = int(round(speed_mps * 1000.0)) & 0xFFFF
    return _hex_bytes(0x10, 0x19, 0x00, 0x00, raw & 0xFF, (raw >> 8) & 0xFF, 0x00, 0x30)


def _encode_page_19_trainer(power_w: int, cadence_rpm: int) -> str:
    p = power_w & 0x0FFF
    return _hex_bytes(0x19, 0x01, cadence_rpm & 0xFF, 0x00, 0x00, p & 0xFF, (p >> 8) & 0x0F, 0x00)


def _encode_page_f1(servo: int, target: int, mode: int, temp_c: int, pm_conn: bool) -> str:
    t_lo = target & 0xFF
    t_hi = ((target >> 8) & 0x3F) | ((mode & 0x03) << 6)
    byte7 = (temp_c & 0x7F) | (0x80 if pm_conn else 0x00)
    return _hex_bytes(0xF1, servo & 0xFF, (servo >> 8) & 0xFF, t_lo, t_hi, 0x00, 0x00, byte7)


def _encode_page_10_pm(power_w: int, cadence_rpm: int) -> str:
    return _hex_bytes(
        0x10,
        0x01,
        0xFF,
        cadence_rpm & 0xFF,
        0x00,
        0x00,
        power_w & 0xFF,
        (power_w >> 8) & 0xFF,
    )


def test_no_hardware_deps_imported() -> None:
    assert not any(name == "openant" or name.startswith("openant.") for name in sys.modules)
    assert not any(name == "bleak" or name.startswith("bleak.") for name in sys.modules)


def test_malformed_lines_and_empty_summary() -> None:
    analyzer = LivePhase20Analyzer(ride_id="empty-ride")
    assert analyzer.process_line("") is False
    assert analyzer.process_line("   \n") is False
    assert analyzer.process_line("{bad json") is False
    assert analyzer.process_line("[1, 2, 3]") is False
    assert analyzer.process_line("null") is False
    assert analyzer.process_line('{"no_type": 1}') is False

    snap = analyzer.snapshot()
    assert snap.lines_processed == 0
    assert snap.packet_count == 0
    assert snap.telemetry.elapsed_s == 0.0
    assert any(f.category == "metadata" for f in snap.feedback)

    summary = analyzer.summary()
    assert summary.ride_id == "empty-ride"
    assert summary.has_pm_data is False
    assert summary.model_comparison_a3 == []
    assert summary.rider_floor_a9_3s_std_w is None
    # Verify strict JSON serialization (no NaN/Inf)
    json.dumps(summary.model_dump(), allow_nan=False)


def test_single_sample_and_non_finite_guards() -> None:
    analyzer = LivePhase20Analyzer(ride_id="single")
    assert analyzer.process_record(
        _pkt(1000, "trainer", 0x10, {"speedMps": float("nan")})
    )
    assert analyzer.process_record(
        _pkt(1000, "trainer", 0xF1, {"servoPosition": 1200, "resistanceMode": 2, "target": 200})
    )
    assert analyzer.process_record(
        _pkt(1000, "power_meter", 0x10, {"instantPowerW": float("inf"), "cadenceRpm": 90})
    )
    snap = analyzer.snapshot()
    assert snap.telemetry.speed_mps is None
    assert snap.telemetry.pm_watts is None
    assert snap.telemetry.zone == "light"
    assert snap.telemetry.erg_target_w == 200.0
    json.dumps(snap.model_dump(), allow_nan=False)


def test_session_auto_detects_small_magnet() -> None:
    analyzer = LivePhase20Analyzer(ride_id="small-auto", magnet_type="large")
    analyzer.process_record(
        {
            "v": 1,
            "type": "session",
            "startedMs": 1_700_000_000_000,
            "fecMagCal": {"gapOffset": 0, "kGap": 1.0, "uninitialized": False, "magnetType": "small"},
        }
    )
    analyzer.process_record(_pkt(0, "trainer", 0x10, {"speedMps": 9.0}))
    analyzer.process_record(
        _pkt(0, "trainer", 0xF1, {"servoPosition": 1000, "resistanceMode": 2, "target": 250})
    )
    snap = analyzer.snapshot()
    small_model = load_eddy_model("small")
    large_model = load_eddy_model("large")
    expected_small = float(small_model.power_base(9.0) + small_model.power_mag(9.0, 1000.0, 0.0))
    expected_large = float(large_model.power_base(9.0) + large_model.power_mag(9.0, 1000.0, 0.0))
    assert abs(expected_small - expected_large) > 20.0
    assert snap.telemetry.model_watts == pytest.approx(expected_small, abs=0.5)
    assert analyzer.summary().magnet_type == "small"


def test_hex_fallback_and_non_erg_mode_safety() -> None:
    analyzer = LivePhase20Analyzer(ride_id="hex-only")
    # Standard mode (mode=1) with target=5 must NOT set erg_target_w to 5 W
    analyzer.process_record(
        _pkt(0, "trainer", 0x10, None, hex_str=_encode_page_10_trainer(8.5))
    )
    analyzer.process_record(
        _pkt(0, "trainer", 0x19, None, hex_str=_encode_page_19_trainer(180, 88))
    )
    analyzer.process_record(
        _pkt(0, "trainer", 0xF1, None, hex_str=_encode_page_f1(1300, 5, mode=1, temp_c=31, pm_conn=True))
    )
    analyzer.process_record(
        _pkt(0, "power_meter", 0x10, None, hex_str=_encode_page_10_pm(182, 89))
    )
    snap = analyzer.snapshot()
    assert snap.telemetry.speed_mps == pytest.approx(8.5, abs=0.01)
    assert snap.telemetry.trainer_watts == pytest.approx(180.0, abs=0.1)
    assert snap.telemetry.servo_pos == pytest.approx(1300.0, abs=0.1)
    assert snap.telemetry.erg_target_w is None
    assert snap.telemetry.pm_watts == pytest.approx(182.0, abs=0.1)
    assert snap.telemetry.cadence_rpm == pytest.approx(89.0, abs=0.1)
    assert snap.telemetry.pm_paired is True

    # Switching to ERG mode (mode=2) sets erg_target_w
    analyzer.process_record(
        _pkt(1000, "trainer", 0xF1, None, hex_str=_encode_page_f1(1200, 225, mode=2, temp_c=32, pm_conn=True))
    )
    assert analyzer.snapshot().telemetry.erg_target_w == pytest.approx(225.0, abs=0.1)


def test_ble_event_parsing() -> None:
    analyzer = LivePhase20Analyzer(ride_id="ble-ride")
    # FTMS 0x2AD2: flags = 0x0044 (bit 2 cadence + bit 6 power, bit 0 = 0 => speed present)
    # speed = 3240 (32.40 km/h = 9.0 m/s), cadence = 180 (90 rpm), power = 210 W
    ftms_hex = (
        (0x0044).to_bytes(2, "little")
        + (3240).to_bytes(2, "little")
        + (180).to_bytes(2, "little")
        + (210).to_bytes(2, "little", signed=True)
    ).hex()
    # CPS 0x2A63: flags=0, power=215 W
    cps_hex = ((0).to_bytes(2, "little") + (215).to_bytes(2, "little", signed=True)).hex()

    analyzer.process_record(
        {
            "v": 1,
            "type": "ble",
            "elapsedMs": 1000,
            "dir": "NOTIFY",
            "serviceUuid": "00001826-0000-1000-8000-00805f9b34fb",
            "charUuid": "00002ad2-0000-1000-8000-00805f9b34fb",
            "hex": ftms_hex,
        }
    )
    analyzer.process_record(
        {
            "v": 1,
            "type": "ble",
            "elapsedMs": 1000,
            "dir": "NOTIFY",
            "serviceUuid": "00001818-0000-1000-8000-00805f9b34fb",
            "charUuid": "00002a63-0000-1000-8000-00805f9b34fb",
            "hex": cps_hex,
        }
    )
    analyzer.process_record(
        {
            "v": 1,
            "type": "ble",
            "elapsedMs": 2000,
            "dir": "NOTIFY",
            "serviceUuid": "e8990001",
            "charUuid": "e8990002",
            "hex": "",
            "decoded": "servo=1250 target=210",
        }
    )
    snap = analyzer.snapshot()
    assert snap.telemetry.speed_mps == pytest.approx(9.0, abs=0.02)
    assert snap.telemetry.cadence_rpm == pytest.approx(90.0, abs=0.5)
    assert snap.telemetry.trainer_watts == pytest.approx(210.0, abs=0.5)
    assert snap.telemetry.pm_watts == pytest.approx(215.0, abs=0.5)
    assert snap.telemetry.servo_pos == pytest.approx(1250.0, abs=0.5)
    assert snap.telemetry.erg_target_w == pytest.approx(210.0, abs=0.5)


def test_steady_tracking_and_cross_zone_spread() -> None:
    meta = RideUserMetadata(pmZeroOffsetDone=True, magnetType="large")
    analyzer = LivePhase20Analyzer(ride_id="steady-zones", metadata=meta)

    # First 60 s: mag_off zone (servo 1700), target 150 W, PM steady at 152 W (+2 W bias)
    for t_s in range(0, 60):
        ms = t_s * 1000
        analyzer.process_record(_pkt(ms, "trainer", 0x10, {"speedMps": 7.5}))
        analyzer.process_record(
            _pkt(ms, "trainer", 0xF1, {"servoPosition": 1700, "resistanceMode": 2, "target": 150})
        )
        pm = 152.0 + (1.0 if t_s % 2 == 0 else -1.0)
        analyzer.process_record(_pkt(ms, "power_meter", 0x10, {"instantPowerW": pm, "cadenceRpm": 90}))

    # Next 60 s: step to 250 W in high zone (servo 1050), settle in 1 s, PM steady at 246 W (-4 W bias)
    for t_s in range(60, 120):
        ms = t_s * 1000
        analyzer.process_record(_pkt(ms, "trainer", 0x10, {"speedMps": 9.0}))
        analyzer.process_record(
            _pkt(ms, "trainer", 0xF1, {"servoPosition": 1050, "resistanceMode": 2, "target": 250})
        )
        pm = 246.0 + (0.5 if t_s % 2 == 0 else -0.5)
        analyzer.process_record(_pkt(ms, "power_meter", 0x10, {"instantPowerW": pm, "cadenceRpm": 90}))

    summary = analyzer.summary()
    m = summary.baseline_a0
    assert m.steady_samples > 60
    assert m.within_5w_pct == pytest.approx(100.0, abs=0.1)
    assert m.within_10w_pct == pytest.approx(100.0, abs=0.1)
    assert summary.zone_biases_w["mag_off"] == pytest.approx(2.0, abs=0.5)
    assert summary.zone_biases_w["high"] == pytest.approx(-4.0, abs=0.5)
    assert m.cross_zone_spread_w == pytest.approx(6.0, abs=0.8)
    assert summary.rider_floor_a9_3s_std_w is not None
    assert summary.rider_floor_a9_3s_std_w < 1.0
    assert any(f.id == "tracking-ok" for f in summary.feedback)
    assert not any(f.id == "meta-pm-zero-offset" for f in summary.feedback)


def test_erg_step_overshoot_and_settle_t5() -> None:
    analyzer = LivePhase20Analyzer(ride_id="step-test")
    # Warm-up at 150 W
    for t_s in range(0, 20):
        ms = t_s * 1000
        analyzer.process_record(_pkt(ms, "trainer", 0x10, {"speedMps": 8.0}))
        analyzer.process_record(
            _pkt(ms, "trainer", 0xF1, {"servoPosition": 1350, "resistanceMode": 2, "target": 150})
        )
        analyzer.process_record(_pkt(ms, "power_meter", 0x10, {"instantPowerW": 150.0, "cadenceRpm": 85}))

    # Step up to 250 W at t=20 s; overshoot to 270 W, then settle to 250 W at t=26 s
    for t_s in range(20, 45):
        ms = t_s * 1000
        analyzer.process_record(_pkt(ms, "trainer", 0x10, {"speedMps": 8.5}))
        analyzer.process_record(
            _pkt(ms, "trainer", 0xF1, {"servoPosition": 1150, "resistanceMode": 2, "target": 250})
        )
        if t_s < 23:
            pm = 270.0
        elif t_s < 26:
            pm = 262.0
        else:
            pm = 250.0
        analyzer.process_record(_pkt(ms, "power_meter", 0x10, {"instantPowerW": pm, "cadenceRpm": 85}))

    summary = analyzer.summary()
    assert len(summary.steps) == 1
    st = summary.steps[0]
    assert st.from_w == 150.0
    assert st.to_w == 250.0
    assert st.delta_w == 100.0
    assert st.settled is True
    assert st.settle_t5_s is not None
    assert 5.0 <= st.settle_t5_s <= 12.0
    assert st.overshoot_w is not None and st.overshoot_w > 5.0


def test_disturbance_detection_and_recovery() -> None:
    analyzer = LivePhase20Analyzer(ride_id="dist-test")
    for t_s in range(0, 25):
        ms = t_s * 1000
        analyzer.process_record(_pkt(ms, "trainer", 0x10, {"speedMps": 8.5}))
        analyzer.process_record(
            _pkt(ms, "trainer", 0xF1, {"servoPosition": 1200, "resistanceMode": 2, "target": 200})
        )
        analyzer.process_record(_pkt(ms, "power_meter", 0x10, {"instantPowerW": 200.0, "cadenceRpm": 85}))

    # Shift marker disturbance at t=25 s: power drops to 160 W, returns to 200 W by t=30 s
    analyzer.process_record({"v": 1, "type": "marker", "elapsedMs": 25_000, "label": "shift_event"})
    for t_s in range(25, 36):
        ms = t_s * 1000
        pm = 160.0 if t_s < 28 else 200.0
        analyzer.process_record(_pkt(ms, "power_meter", 0x10, {"instantPowerW": pm, "cadenceRpm": 85}))

    # Cadence jump disturbance at t=40 s (85 -> 100 rpm)
    for t_s in range(40, 50):
        ms = t_s * 1000
        pm = 230.0 if t_s < 43 else 200.0
        analyzer.process_record(_pkt(ms, "power_meter", 0x10, {"instantPowerW": pm, "cadenceRpm": 100}))

    summary = analyzer.summary()
    assert summary.marker_count == 1
    assert len(summary.disturbances) == 2
    assert summary.disturbances[0].kind == "shift"
    assert summary.disturbances[0].recovered is True
    assert summary.disturbances[0].recovery_s is not None and summary.disturbances[0].recovery_s > 0.0
    assert summary.disturbances[1].kind == "cadence"
    assert summary.disturbances[1].recovered is True


def test_rls_theta_convergence_with_outliers() -> None:
    model = load_eddy_model("large")
    true_c0 = 14.0
    true_df = 1.8
    true_kappa = 0.08
    rng = np.random.default_rng(42)

    analyzer = LivePhase20Analyzer(ride_id="rls-conv", magnet_type="large")
    dt_drum = 0.0
    dt = 0.5
    # Excitation across speeds and servo positions so [1, v, P_mag] is well-conditioned
    n_steps = 900
    for i in range(n_steps):
        t = i * dt
        ms = int(round(t * 1000.0))
        v = 6.0 + 4.5 * (0.5 + 0.5 * math.sin(2.0 * math.pi * t / 45.0))
        servo = 950.0 + 450.0 * (0.5 + 0.5 * math.cos(2.0 * math.pi * t / 30.0))
        # Match analyzer's exact thermal integration for synthetic ground truth
        if i > 0:
            p_mag_prev = float(model.power_mag(v_prev, s_prev, dt_drum))
            cool = (model.h0 + model.h1 * v_prev) * dt_drum
            dt_drum = max(0.0, min(120.0, dt_drum + dt * (p_mag_prev - cool) / model.c_drum))
        v_prev, s_prev = v, servo

        p_base = float(model.power_base(v))
        p_mag = float(model.power_mag(v, servo, dt_drum))
        p_true = p_base + p_mag + true_c0 + true_df * v + true_kappa * p_mag + float(rng.normal(0.0, 1.5))
        # Inject occasional huge outliers to verify Huber robustness
        if i % 75 == 10:
            p_true += 120.0

        analyzer.process_record(_pkt(ms, "trainer", 0x10, {"speedMps": v}))
        analyzer.process_record(
            _pkt(ms, "trainer", 0xF1, {"servoPosition": servo, "resistanceMode": 2, "target": 250})
        )
        analyzer.process_record(_pkt(ms, "power_meter", 0x10, {"instantPowerW": p_true, "cadenceRpm": 90}))

    summary = analyzer.summary()
    rls = summary.rls_theta
    assert rls.update_count > 100
    assert rls.trace_p <= 500.0
    assert rls.rmse_corrected_w is not None and rls.rmse_raw_w is not None
    assert rls.rmse_corrected_w < rls.rmse_raw_w * 0.5
    # Verify fitted total residual is far smaller than raw/constant offset in A3
    a3 = {entry.name: entry for entry in summary.model_comparison_a3}
    assert set(a3.keys()) == {"raw_model", "constant_offset_c0", "rls_3param"}
    assert a3["rls_3param"].rmse_w < a3["constant_offset_c0"].rmse_w
    assert a3["constant_offset_c0"].rmse_w < a3["raw_model"].rmse_w
    # Verify kappa and total model prediction accuracy
    assert abs(rls.kappa - true_kappa) < 0.06
    assert any(f.category == "model" for f in summary.feedback)


def test_pm_lag_estimation_a2() -> None:
    model = load_eddy_model("large")
    analyzer = LivePhase20Analyzer(ride_id="lag-a2", magnet_type="large")
    true_lag_s = 1.5
    dt = 0.5
    n_steps = 160  # 80 s

    # Build a strongly varying model power timeline
    ts = np.arange(n_steps) * dt
    servos = np.where((ts % 20.0) < 10.0, 1000.0, 1450.0)
    speeds = np.full(n_steps, 9.0)
    p_models = np.array(
        [float(model.power_base(v) + model.power_mag(v, s, 0.0)) for v, s in zip(speeds, servos)]
    )

    for i in range(n_steps):
        t = float(ts[i])
        ms = int(round(t * 1000.0))
        analyzer.process_record(_pkt(ms, "trainer", 0x10, {"speedMps": float(speeds[i])}))
        analyzer.process_record(
            _pkt(ms, "trainer", 0xF1, {"servoPosition": float(servos[i]), "resistanceMode": 2, "target": 250})
        )
        # PM observes model power delayed by true_lag_s
        pm_w = float(np.interp(t - true_lag_s, ts, p_models))
        analyzer.process_record(_pkt(ms, "power_meter", 0x10, {"instantPowerW": pm_w, "cadenceRpm": 90}))

    summary = analyzer.summary()
    assert summary.pm_lag_a2_s == pytest.approx(true_lag_s, abs=0.51)
    assert summary.pm_lag_a2_corr is not None and summary.pm_lag_a2_corr > 0.85


def test_thermal_ode_missing_pm_and_servo_chatter_feedback() -> None:
    analyzer = LivePhase20Analyzer(ride_id="thermal-alerts")
    # High resistance at 11 m/s with no PM packets for 200 s and oscillating servo (>30 moves/min)
    for t_s in range(0, 200):
        ms = t_s * 1000
        servo = 900.0 if t_s % 2 == 0 else 920.0
        analyzer.process_record(_pkt(ms, "trainer", 0x10, {"speedMps": 11.0}))
        analyzer.process_record(
            _pkt(ms, "trainer", 0xF1, {"servoPosition": servo, "resistanceMode": 2, "target": 350})
        )

    snap = analyzer.snapshot()
    assert 15.0 <= snap.telemetry.drum_delta_t_c <= 120.0
    assert snap.metrics.servo_moves_per_min is not None and snap.metrics.servo_moves_per_min > 30.0
    fb_ids = {f.id for f in snap.feedback}
    assert "pm-missing-stream" in fb_ids
    assert "servo-chatter" in fb_ids
    assert "thermal-heating" in fb_ids


def test_analyze_ride_jsonl_summary_end_to_end() -> None:
    lines = [
        json.dumps({"v": 1, "type": "session", "startedMs": 1_700_000_000_000}),
        "{corrupt line",
        json.dumps(_pkt(0, "trainer", 0x10, {"speedMps": 8.0})),
        json.dumps(_pkt(0, "trainer", 0xF1, {"servoPosition": 1200, "resistanceMode": 2, "target": 200})),
        json.dumps(_pkt(0, "power_meter", 0x10, {"instantPowerW": 200.0, "cadenceRpm": 90})),
        json.dumps({"v": 1, "type": "session_end", "elapsedMs": 10_000, "packetCount": 3}),
    ]
    report = analyze_ride_jsonl_summary("e2e-1", "\n".join(lines))
    assert report.ride_id == "e2e-1"
    assert report.total_lines == 5
    assert report.has_pm_data is True
    assert report.duration_s == pytest.approx(10.0, abs=0.01)
    json.dumps(report.model_dump(), allow_nan=False)
