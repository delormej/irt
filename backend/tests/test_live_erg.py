"""Tests for the Phase 20 live streaming ERG/PM analysis engine."""

from __future__ import annotations

import json
import math
import sys

import numpy as np
import pytest

from irt_cloud.analysis import load_eddy_model
from irt_cloud.analysis.live_erg import (
    LiveErgAnalyzer,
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
    analyzer = LiveErgAnalyzer(ride_id="empty-ride")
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
    analyzer = LiveErgAnalyzer(ride_id="single")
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
    analyzer = LiveErgAnalyzer(ride_id="small-auto", magnet_type="large")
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
    analyzer = LiveErgAnalyzer(ride_id="hex-only")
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
    analyzer = LiveErgAnalyzer(ride_id="ble-ride")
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
    analyzer = LiveErgAnalyzer(ride_id="steady-zones", metadata=meta)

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
    analyzer = LiveErgAnalyzer(ride_id="step-test")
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
    analyzer = LiveErgAnalyzer(ride_id="dist-test")
    for t_s in range(0, 25):
        ms = t_s * 1000
        analyzer.process_record(_pkt(ms, "trainer", 0x10, {"speedMps": 8.5}))
        analyzer.process_record(
            _pkt(ms, "trainer", 0xF1, {"servoPosition": 1200, "resistanceMode": 2, "target": 200})
        )
        analyzer.process_record(_pkt(ms, "power_meter", 0x10, {"instantPowerW": 200.0, "cadenceRpm": 85}))

    # Shift marker disturbance at t=25 s: power drops to 160 W, returns to 200 W by t=30 s
    analyzer.process_record({"v": 1, "type": "marker", "elapsedMs": 25_000, "label": "shift_event"})
    for t_s in range(25, 40):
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

    analyzer = LiveErgAnalyzer(ride_id="rls-conv", magnet_type="large")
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
    analyzer = LiveErgAnalyzer(ride_id="lag-a2", magnet_type="large")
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
    analyzer = LiveErgAnalyzer(ride_id="thermal-alerts")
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


def _encode_ftms_2ad2(speed_mps: float, power_w: int, cadence_rpm: float = 90.0) -> str:
    speed_raw = int(round(speed_mps * 3.6 * 100.0)) & 0xFFFF
    cad_raw = int(round(cadence_rpm * 2.0)) & 0xFFFF
    return (
        (0x0044).to_bytes(2, "little")
        + speed_raw.to_bytes(2, "little")
        + cad_raw.to_bytes(2, "little")
        + int(power_w).to_bytes(2, "little", signed=True)
    ).hex()


def _encode_cps_2a63(power_w: int) -> str:
    return ((0).to_bytes(2, "little") + int(power_w).to_bytes(2, "little", signed=True)).hex()


def _ble_notify(elapsed_ms: int, char_uuid: str, hex_str: str, decoded: str = "") -> dict:
    rec: dict = {
        "v": 1,
        "type": "ble",
        "tsMs": 1_700_000_000_000 + elapsed_ms,
        "elapsedMs": elapsed_ms,
        "dir": "NOTIFY",
        "serviceUuid": "00001826-0000-1000-8000-00805f9b34fb"
        if "2ad2" in char_uuid.lower()
        else "00001818-0000-1000-8000-00805f9b34fb",
        "charUuid": char_uuid,
        "hex": hex_str,
    }
    if decoded:
        rec["decoded"] = decoded
    return rec


def test_background_flush_burst_after_gap_does_not_poison_metrics() -> None:
    model = load_eddy_model("large")
    analyzer = LiveErgAnalyzer(ride_id="dec31-burst", magnet_type="large")
    ftms_uuid = "00002ad2-0000-1000-8000-00805f9b34fb"
    cps_uuid = "00002a63-0000-1000-8000-00805f9b34fb"

    # 80 s of healthy BLE riding with varying servo so PM lag correlation is well-defined
    dt_drum = 0.0
    for t_s in range(0, 80):
        ms = t_s * 1000
        v = 8.5
        servo = 1050.0 if (t_s % 20) < 10 else 1350.0
        if t_s > 0:
            p_mag_prev = float(model.power_mag(v, prev_servo, dt_drum))
            cool = (model.h0 + model.h1 * v) * dt_drum
            dt_drum = max(0.0, min(120.0, dt_drum + 1.0 * (p_mag_prev - cool) / model.c_drum))
        prev_servo = servo
        p_model = float(model.power_base(v) + model.power_mag(v, servo, dt_drum))
        analyzer.process_record(
            _ble_notify(ms, ftms_uuid, _encode_ftms_2ad2(v, int(round(p_model))))
        )
        analyzer.process_record(
            _ble_notify(ms, "e8990002", "", decoded=f"servo={int(servo)} target={int(round(p_model))}")
        )
        analyzer.process_record(_ble_notify(ms, cps_uuid, _encode_cps_2a63(int(round(p_model)))))

    baseline = analyzer.summary()
    base_a3 = {entry.name: entry for entry in baseline.model_comparison_a3}
    base_raw_rmse = base_a3["raw_model"].rmse_w
    base_rls_updates = baseline.rls_theta.update_count
    base_steady_samples = baseline.baseline_a0.steady_samples
    base_packets = baseline.total_packets
    assert base_raw_rmse is not None and base_raw_rmse < 5.0
    assert baseline.pm_lag_a2_corr is not None and baseline.pm_lag_a2_corr > 0.85

    # Simulate Android Chrome 211.3 s suspension followed by 25 buffered 0x2AD2 packets in 100 ms
    # (215-234 W) paired against 1 stale 154 W PM reading (Dec 31 ride 59c84222).
    resume_ms = 80_000 + 211_300
    for i in range(25):
        ms = resume_ms + i * 4
        burst_p = 215 + (i % 20)
        analyzer.process_record(_ble_notify(ms, ftms_uuid, _encode_ftms_2ad2(9.2, burst_p)))
    analyzer.process_record(_ble_notify(resume_ms + 100, cps_uuid, _encode_cps_2a63(154)))

    after = analyzer.summary()
    after_a3 = {entry.name: entry for entry in after.model_comparison_a3}
    # Raw packets/lines are still counted
    assert after.total_packets == base_packets + 26
    assert after.total_lines == baseline.total_lines + 26
    # Quarantined burst must not poison RMSE, RLS updates, steady metrics, or lag correlation
    assert after.rls_theta.update_count == base_rls_updates
    assert after.baseline_a0.steady_samples == base_steady_samples
    assert after_a3["raw_model"].rmse_w == pytest.approx(base_raw_rmse, abs=0.01)
    assert after.pm_lag_a2_corr is not None and after.pm_lag_a2_corr > 0.85


def test_dense_burst_without_gap_is_quarantined() -> None:
    model = load_eddy_model("large")
    analyzer = LiveErgAnalyzer(ride_id="dense-no-gap", magnet_type="large")
    ftms_uuid = "00002ad2-0000-1000-8000-00805f9b34fb"
    cps_uuid = "00002a63-0000-1000-8000-00805f9b34fb"

    dt_drum = 0.0
    for t_s in range(0, 60):
        ms = t_s * 1000
        v = 8.5
        servo = 1050.0 if (t_s % 20) < 10 else 1350.0
        if t_s > 0:
            p_mag_prev = float(model.power_mag(v, prev_servo, dt_drum))
            cool = (model.h0 + model.h1 * v) * dt_drum
            dt_drum = max(0.0, min(120.0, dt_drum + 1.0 * (p_mag_prev - cool) / model.c_drum))
        prev_servo = servo
        p_model = float(model.power_base(v) + model.power_mag(v, servo, dt_drum))
        analyzer.process_record(_ble_notify(ms, ftms_uuid, _encode_ftms_2ad2(v, int(round(p_model)))))
        analyzer.process_record(_ble_notify(ms, "e8990002", "", decoded=f"servo={int(servo)}"))
        analyzer.process_record(_ble_notify(ms, cps_uuid, _encode_cps_2a63(int(round(p_model)))))

    baseline = analyzer.summary()
    assert baseline.pm_lag_a2_corr is not None and baseline.pm_lag_a2_corr > 0.85

    # Sudden dense burst arriving only 0.5 s after last healthy packet (no >3 s gap)
    # Keep speed steady at 8.5 m/s so _RLS_MAX_ABS_DVDT does not mask the burst,
    # and interleave a stale 0x2A63 (120 W) packet between 0x2AD2 #1 and #4!
    burst_ms = 59_500
    base_rls_updates = baseline.rls_theta.update_count
    base_steady_samples = baseline.baseline_a0.steady_samples
    base_c0 = baseline.rls_theta.c0_w
    base_kappa = baseline.rls_theta.kappa
    base_raw_rmse = {e.name: e for e in baseline.model_comparison_a3}["raw_model"].rmse_w
    analyzer.process_record(_ble_notify(burst_ms + 0, ftms_uuid, _encode_ftms_2ad2(8.5, 230)))
    analyzer.process_record(_ble_notify(burst_ms + 2, cps_uuid, _encode_cps_2a63(120)))
    for i in range(1, 25):
        analyzer.process_record(_ble_notify(burst_ms + i * 4, ftms_uuid, _encode_ftms_2ad2(8.5, 230)))

    after = analyzer.summary()
    after_a3 = {entry.name: entry for entry in after.model_comparison_a3}
    assert after.total_packets == baseline.total_packets + 26
    assert after.rls_theta.update_count == base_rls_updates
    assert after.rls_theta.c0_w == pytest.approx(base_c0, abs=1e-6)
    assert after.rls_theta.kappa == pytest.approx(base_kappa, abs=1e-6)
    assert after.baseline_a0.steady_samples == base_steady_samples
    assert after_a3["raw_model"].rmse_w == pytest.approx(base_raw_rmse, abs=0.01)
    assert after.pm_lag_a2_corr is not None and after.pm_lag_a2_corr > 0.85


def test_legitimate_4hz_ant_packets_are_not_quarantined() -> None:
    model = load_eddy_model("large")
    analyzer = LiveErgAnalyzer(ride_id="ant-4hz", magnet_type="large")
    # 4 Hz trainer 0x10 speed + 0xF1 + PM 0x10 (dt = 250 ms)
    for i in range(160):  # 40 s
        ms = i * 250
        v = 8.5
        servo = 1200.0
        p_model = float(model.power_base(v) + model.power_mag(v, servo, 0.0))
        analyzer.process_record(_pkt(ms, "trainer", 0x10, {"speedMps": v}))
        analyzer.process_record(
            _pkt(ms, "trainer", 0xF1, {"servoPosition": servo, "resistanceMode": 2, "target": p_model})
        )
        analyzer.process_record(_pkt(ms, "power_meter", 0x10, {"instantPowerW": p_model, "cadenceRpm": 90}))

    summary = analyzer.summary()
    assert summary.rls_theta.update_count > 100
    assert summary.baseline_a0.steady_samples > 60


def test_stale_f7_target_servo_does_not_override_live_f1_servo() -> None:
    model = load_eddy_model("small")
    analyzer = LiveErgAnalyzer(ride_id="stale-f7", magnet_type="small")
    ftms_uuid = "00002ad2-0000-1000-8000-00805f9b34fb"
    admin_uuid = "e8990003-0000-1000-8000-00805f9b34fb"

    # Real 0xF1 framed BLE Admin notification: servo=2000 (0x07D0), mode=3 (sim/non-ERG), target=129
    f1_hex = "00 61 F1 D0 07 81 C0 D4 AA 97"
    # Stale frozen 0xF7 notification reporting seq=83 servo=800
    f7_hex = "00 63 F7 20 03 0D 94 15 14 53"
    f7_dec = "Data Page #99 · ERG Context (0xF7) seq=83 servo=800 dT=6.5C v=5.52m/s model_ff FREEZE"

    analyzer.process_record(_ble_notify(0, ftms_uuid, _encode_ftms_2ad2(7.0, 140)))
    analyzer.process_record(
        {
            "v": 1,
            "type": "ble",
            "elapsedMs": 100,
            "dir": "NOTIFY",
            "serviceUuid": "e8990001",
            "charUuid": admin_uuid,
            "hex": f1_hex,
            "decoded": "Data Page #97 · Extra Info (0xF1)",
        }
    )
    analyzer.process_record(
        {
            "v": 1,
            "type": "ble",
            "elapsedMs": 500,
            "dir": "NOTIFY",
            "serviceUuid": "e8990001",
            "charUuid": admin_uuid,
            "hex": f7_hex,
            "decoded": f7_dec,
        }
    )

    snap = analyzer.snapshot()
    expected_mag_off = float(model.power_base(7.0) + model.power_mag(7.0, 2000.0, 0.0))
    assert snap.telemetry.servo_pos == pytest.approx(2000.0, abs=0.1)
    assert snap.telemetry.erg_target_w is None
    assert snap.telemetry.model_watts == pytest.approx(expected_mag_off, abs=1.0)

    # Also verify ANT+ 0xF1 record with targetServoPosition never overwrites live servoPosition
    analyzer.process_record(
        _pkt(1000, "trainer", 0xF1, {"targetServoPosition": 800, "resistanceMode": 3})
    )
    assert analyzer.snapshot().telemetry.servo_pos == pytest.approx(2000.0, abs=0.1)


def test_in_burst_skips_servo_erg_cadence_and_pm_mutations() -> None:
    analyzer = LiveErgAnalyzer(ride_id="burst-no-mutate", magnet_type="large")
    ftms_uuid = "00002ad2-0000-1000-8000-00805f9b34fb"
    cps_uuid = "00002a63-0000-1000-8000-00805f9b34fb"

    for t_s in range(0, 10):
        ms = t_s * 1000
        analyzer.process_record(_ble_notify(ms, ftms_uuid, _encode_ftms_2ad2(8.5, 200, cadence_rpm=85)))
        analyzer.process_record(_ble_notify(ms, "e8990002", "", decoded="servo=1200 target=200"))
        analyzer.process_record(_ble_notify(ms, cps_uuid, _encode_cps_2a63(200)))

    before = analyzer.snapshot()
    # Gap > 3 s followed by burst containing oscillating servo, step target, cadence jump, and bogus power
    resume_ms = 20_000
    for i in range(10):
        ms = resume_ms + i * 5
        analyzer.process_record(_ble_notify(ms, ftms_uuid, _encode_ftms_2ad2(9.5, 450, cadence_rpm=130)))
        analyzer.process_record(
            _ble_notify(ms, "e8990002", "", decoded=f"servo={900 if i % 2 == 0 else 1400} target={350}")
        )
        analyzer.process_record(_ble_notify(ms, cps_uuid, _encode_cps_2a63(50)))

    after = analyzer.snapshot()
    assert after.telemetry.servo_pos == pytest.approx(before.telemetry.servo_pos, abs=0.1)
    assert after.telemetry.erg_target_w == pytest.approx(before.telemetry.erg_target_w, abs=0.1)
    assert after.telemetry.trainer_watts == pytest.approx(before.telemetry.trainer_watts, abs=0.1)
    assert after.telemetry.pm_watts == pytest.approx(before.telemetry.pm_watts, abs=0.1)
    assert after.telemetry.cadence_rpm == pytest.approx(before.telemetry.cadence_rpm, abs=0.1)
    assert after.metrics.step_count == before.metrics.step_count
    assert after.metrics.disturbance_count == before.metrics.disturbance_count
    assert after.metrics.servo_moves_per_min is not None
    assert after.metrics.servo_moves_per_min == pytest.approx(0.0, abs=0.1)


def test_ble_tx_records_do_not_mutate_state_or_trigger_burst() -> None:
    analyzer = LiveErgAnalyzer(ride_id="ble-tx-ignore", magnet_type="large")
    ftms_uuid = "00002ad2-0000-1000-8000-00805f9b34fb"
    cps_uuid = "00002a63-0000-1000-8000-00805f9b34fb"
    admin_uuid = "e8990002-0000-1000-8000-00805f9b34fb"

    analyzer.process_record(_ble_notify(0, ftms_uuid, _encode_ftms_2ad2(8.0, 180, cadence_rpm=85)))
    analyzer.process_record(_ble_notify(250, cps_uuid, _encode_cps_2a63(182)))
    before = analyzer.snapshot()

    # Outgoing BLE TX writes (including dense bursts after a gap) must be ignored
    for i in range(10):
        ms = 10_000 + i * 5
        analyzer.process_record(
            {
                "v": 1,
                "type": "ble",
                "elapsedMs": ms,
                "dir": "TX",
                "serviceUuid": "e8990001",
                "charUuid": admin_uuid,
                "hex": _encode_ftms_2ad2(14.0, 500, cadence_rpm=120),
                "decoded": "servo=500 target=450 speed=14.0 power=500",
            }
        )

    after = analyzer.snapshot()
    assert after.telemetry.speed_mps == pytest.approx(before.telemetry.speed_mps, abs=0.01)
    assert after.telemetry.trainer_watts == pytest.approx(before.telemetry.trainer_watts, abs=0.1)
    assert after.telemetry.pm_watts == pytest.approx(before.telemetry.pm_watts, abs=0.1)
    assert after.telemetry.servo_pos == before.telemetry.servo_pos
    assert after.telemetry.erg_target_w == before.telemetry.erg_target_w
    assert not analyzer._in_burst
