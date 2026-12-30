"""Tests for Phase 20.4a offline ERG pipeline: ingest, PM, v2.9.6 replay, events, metrics, report, CLI."""

from __future__ import annotations

import csv
import json
import math
import struct
from pathlib import Path

import pytest

from irt_cli.cli import main as cli_main
from irt_cli.erg import (
    FirmwareReplayEngine,
    PmPacket,
    PmPowerWindow,
    PmSample,
    ReplayConfig,
    RideLog,
    SessionMeta,
    aggregate_fleet_baseline,
    compute_baseline_metrics,
    detect_ride_events,
    detect_standing_segments,
    eddy_a_of_x,
    eddy_speed_factor,
    format_fleet_markdown,
    format_ride_markdown,
    load_ride_log,
    magnet_k_gap,
    magnet_position_adjust,
    magnet_position_thermal,
    magnet_watts_thermal,
    metrics_to_dict,
    power_magoff,
    reconstruct_ble_cps,
    reconstruct_bp10,
    reconstruct_bp12,
    reconstruct_bp20_ctf,
    reconstruct_pm_series,
    replay_ride,
    sliding_pm_mean,
    thermal_step,
)
from irt_cli.erg.ingest import (
    BP_PAGE_CRANK_TORQUE,
    BP_PAGE_CTF_MAIN,
    BP_PAGE_STANDARD_POWER,
    PM_PAGE_BLE_CPS,
)
from irt_cli.erg.replay import (
    MAG_LUT_A10,
    MAG_LUT_SMALL_A10,
    MAGNET_POSITION_MAX_RESISTANCE,
    MAGNET_POSITION_MIN_RESISTANCE,
    MAGNET_POSITION_OFF,
    MODE_ERG,
    ROLLER_INERTIA_KG,
    TARGET_AT_POWER,
    TARGET_SPEED_TOO_HIGH,
    TARGET_SPEED_TOO_LOW,
)
from irt_cli.protocol import (
    ERG_DIAG_FLAG_ACCEL_REJECT,
    ERG_DIAG_FLAG_DEADBAND_HOLD,
    ERG_DIAG_FLAG_OFFSET_UPDATED,
    ERG_DIAG_FLAG_PM_PAIRED,
    ERG_DIAG_FLAG_PM_VALID,
    ERG_DIAG_FLAG_POWER_LIMITED,
    ERG_DIAG_FLAG_SERVO_MOVING,
    ERG_DIAG_FLAG_SPEED_LOW,
    IrtExtraInfo,
)


def _f32(x: float) -> float:
    """Round a Python float to IEEE-754 single precision (matches nRF51 C float32)."""
    return struct.unpack("<f", struct.pack("<f", x))[0]


def _hex(bs: bytes | list[int]) -> str:
    return " ".join(f"{b:02X}" for b in bs)


# ---------------------------------------------------------------------------
# 1. Ingest tests (ANT+ JSONL, BLE JSONL, Calibration Lab CSV)
# ---------------------------------------------------------------------------


def test_ingest_ant_jsonl_all_pages_and_markers(tmp_path: Path):
    p = tmp_path / "sample_ant.jsonl"
    # Build synthetic ANT+ JSONL with FE-C 0x10/0x19/0x1A/0x31, IRT F1/F4/F5/F6/F7,
    # ANT+ BP 0x10/0x12/0x20/0x01, and markers.
    records = [
        {
            "v": 1,
            "type": "session",
            "startedAt": "2026-12-30T12:00:00.000Z",
            "startedMs": 1798632000000,
            "trainer": {"deviceId": 14927, "deviceType": 17},
            "powerMeter": {"deviceId": 40894, "deviceType": 11},
            "productInfo": {"swRevision": "2.9.6", "serialNumber": 12345},
            "fecSettings": {"drag": 0.015728, "rr": 13.5, "servoOffset": 40, "settingsFlags": 256},
            "fecPowerAdjust": {
                "powerMeterId": 40894,
                "adjustSeconds": 3,
                "averageSeconds": 3,
                "servoSmoothingSteps": 4,
                "minAdjustSpeedMps": 36,
            },
            "fecMagCal": {
                "gapOffset": -50,
                "kGap": 0.95,
                "version": 2,
                "drumDeltaTC": 3.5,
                "magnetType": "small",
            },
        },
        # FE-C 0x10 speed = 8.500 m/s (0x2134)
        {
            "v": 1, "type": "packet", "tsMs": 1798632001000, "elapsedMs": 1000,
            "dir": "RX", "ch": 0, "src": "trainer", "page": 16,
            "hex": _hex([0x10, 0x19, 0x04, 0x00, 0x34, 0x21, 0xFF, 0x30]),
        },
        # Isolated 0.0 m/s dropout surrounded by 8.5 m/s -> should be interpolated
        {
            "v": 1, "type": "packet", "tsMs": 1798632002000, "elapsedMs": 2000,
            "dir": "RX", "ch": 0, "src": "trainer", "page": 16,
            "hex": _hex([0x10, 0x19, 0x08, 0x00, 0x00, 0x00, 0xFF, 0x30]),
        },
        {
            "v": 1, "type": "packet", "tsMs": 1798632003000, "elapsedMs": 3000,
            "dir": "RX", "ch": 0, "src": "trainer", "page": 16,
            "hex": _hex([0x10, 0x19, 0x0C, 0x00, 0x34, 0x21, 0xFF, 0x30]),
        },
        # FE-C 0x19 instant_power = 250 W (0x00FA)
        {
            "v": 1, "type": "packet", "tsMs": 1798632001250, "elapsedMs": 1250,
            "dir": "RX", "ch": 0, "src": "trainer", "page": 25,
            "hex": _hex([0x19, 0x05, 0xFF, 0x10, 0x01, 0xFA, 0x00, 0x30]),
        },
        # FE-C 0x1A trainer torque
        {
            "v": 1, "type": "packet", "tsMs": 1798632001500, "elapsedMs": 1500,
            "dir": "RX", "ch": 0, "src": "trainer", "page": 26,
            "hex": _hex([0x1A, 0x0A, 0x05, 0x00, 0x04, 0x40, 0x01, 0x30]),
        },
        # FE-C 0x31 target power TX = 250.0 W (raw 1000 = 0x03E8)
        {
            "v": 1, "type": "packet", "tsMs": 1798632001600, "elapsedMs": 1600,
            "dir": "TX", "ch": 0, "src": "trainer", "page": 49,
            "hex": _hex([0x31, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xE8, 0x03]),
        },
        # IRT 0xF1 servo=1240, target=250, mode=2 (ERG), pm_connected=True
        {
            "v": 1, "type": "packet", "tsMs": 1798632001750, "elapsedMs": 1750,
            "dir": "RX", "ch": 0, "src": "trainer", "page": 241,
            "hex": _hex([0xF1, 0xD8, 0x04, 0xFA, 0x80, 0x10, 0x00, 0x99]),
        },
        # IRT 0xF4 boot diagnostics
        {
            "v": 1, "type": "packet", "tsMs": 1798632001800, "elapsedMs": 1800,
            "dir": "RX", "ch": 0, "src": "trainer", "page": 244,
            "hex": _hex([0xF4, 0x03, 0x10, 0x00, 0x00, 0x00, 0x64, 0x00]),
        },
        # IRT 0xF5 mag cal (gap_offset=-50, ver=2, dT=5.0 C, small)
        {
            "v": 1, "type": "packet", "tsMs": 1798632001850, "elapsedMs": 1850,
            "dir": "RX", "ch": 0, "src": "trainer", "page": 245,
            "hex": _hex([0xF5, 0xCE, 0xFF, 0x02, 0xFF, 0xFF, 0x0A, 0x01]),
        },
        # IRT 0xF6 & 0xF7 Shared Golden Vector 1
        {
            "v": 1, "type": "packet", "tsMs": 1798632002000, "elapsedMs": 2000,
            "dir": "RX", "ch": 0, "src": "trainer", "page": 246,
            "hex": _hex([0xF6, 0xF8, 0x00, 0xFC, 0x00, 0x06, 0x07, 0x2A]),
        },
        {
            "v": 1, "type": "packet", "tsMs": 1798632002050, "elapsedMs": 2050,
            "dir": "RX", "ch": 0, "src": "trainer", "page": 247,
            "hex": _hex([0xF7, 0xD3, 0x04, 0x25, 0x02, 0x21, 0x01, 0x2A]),
        },
        # ANT+ BP 0x10, 0x12, 0x20, 0x01
        {
            "v": 1, "type": "packet", "tsMs": 1798632001100, "elapsedMs": 1100,
            "dir": "RX", "ch": 1, "src": "power_meter", "page": 16,
            "hex": _hex([0x10, 0x01, 0xFF, 0x5A, 0xFA, 0x00, 0xFA, 0x00]),
        },
        {
            "v": 1, "type": "packet", "tsMs": 1798632001350, "elapsedMs": 1350,
            "dir": "RX", "ch": 1, "src": "power_meter", "page": 18,
            "hex": _hex([0x12, 0x01, 0x01, 0x5A, 0x00, 0x08, 0x00, 0x02]),
        },
        {
            "v": 1, "type": "packet", "tsMs": 1798632001400, "elapsedMs": 1400,
            "dir": "RX", "ch": 1, "src": "power_meter", "page": 1,
            "hex": _hex([0x01, 0x10, 0x01, 0xFF, 0xFF, 0xFF, 0x02, 0x00]),
        },
        {
            "v": 1, "type": "packet", "tsMs": 1798632001450, "elapsedMs": 1450,
            "dir": "RX", "ch": 1, "src": "power_meter", "page": 32,
            "hex": _hex([0x20, 0x01, 0x00, 0xC8, 0x03, 0xE8, 0x01, 0xF4]),
        },
        # Marker
        {
            "v": 1, "type": "marker", "tsMs": 1798632002500, "elapsedMs": 2500,
            "label": "shift_event", "details": {"gear_ratio": 3.12},
        },
        {
            "v": 1, "type": "session_end", "endedAt": "2026-12-30T12:00:05.000Z",
            "endedMs": 1798632005000, "elapsedMs": 5000, "packetCount": 14,
        },
    ]
    p.write_text("\n".join(json.dumps(r) for r in records) + "\n", encoding="utf-8")

    log = load_ride_log(p)
    assert log.meta.format == "ant_jsonl"
    assert log.meta.fw_revision == "2.9.6"
    assert log.meta.magnet_type == "small"
    assert log.meta.k_gap == pytest.approx(0.95)
    assert log.meta.min_adjust_speed_mps == pytest.approx(3.6)
    assert log.meta.initial_drum_delta_t_c == pytest.approx(3.5)
    assert log.meta.ctf_zero_offset_hz == pytest.approx(512.0)

    # Speed dropout at t=2.0s was linearly interpolated back to 8.5 m/s
    assert len(log.speed_samples) == 3
    assert log.speed_samples[1][1] == pytest.approx(8.5)
    assert log.trainer_power_samples == [(1.25, 250.0)]
    assert len(log.torque_samples) == 1
    assert log.target_power_cmds == [(1.6, 250.0)]
    assert len(log.extra_samples) == 1
    assert log.extra_samples[0][1].servo_position == 1240
    assert log.extra_samples[0][1].resistance_mode == 2
    assert len(log.erg_diag_f6) == 1
    assert log.erg_diag_f6[0][1].model_steady_watts == 248
    assert log.erg_diag_f6[0][1].adjust_seq == 42
    assert len(log.erg_diag_f7) == 1
    assert log.erg_diag_f7[0][1].target_servo_pos == 1235
    assert log.erg_diag_f7[0][1].erg_path == "pm_path"
    assert len(log.pm_packets) == 3
    assert len(log.markers) == 1
    assert log.markers[0].label == "shift_event"


def test_ingest_ble_jsonl_ftms_cps_admin(tmp_path: Path):
    p = tmp_path / "sample_ble.jsonl"
    records = [
        {
            "v": 1, "type": "session", "startedAt": "2026-12-30T12:00:00.000Z",
            "startedMs": 1798632000000, "transport": "ble",
            "productInfo": {"swRevision": "2.9.6"},
            "fecMagCal": {"gapOffset": 0, "kGap": 1.0, "magnetType": "large"},
        },
        # FTMS 0x2AD2: flags=0x0060, speed=26.81 km/h (0x0A79), res=0, power=138 W (0x008A)
        {
            "v": 1, "type": "ble", "tsMs": 1798632001000, "elapsedMs": 1000,
            "dir": "NOTIFY", "serviceUuid": "0x1826", "charUuid": "0x2AD2",
            "hex": "60 00 79 0A 00 00 8A 00",
        },
        # BLE CPS 0x2A63: flags=0x082F, power=178 W (0x00B2), crank_revs=62082, crank_time=0xDCAE
        {
            "v": 1, "type": "ble", "tsMs": 1798632001100, "elapsedMs": 1100,
            "dir": "NOTIFY", "serviceUuid": "0x1818", "charUuid": "0x2A63",
            "hex": "2F 08 B2 00 68 D8 19 82 F2 AE DC B0 C7",
        },
        # BLE Admin 10-byte envelope wrapping 0xF1 and 0xF6
        {
            "v": 1, "type": "ble", "tsMs": 1798632001200, "elapsedMs": 1200,
            "dir": "NOTIFY",
            "serviceUuid": "e8990001-efd1-41bf-408c-e54bbbc844c4",
            "charUuid": "e8990003-efd1-41bf-408c-e54bbbc844c4",
            "hex": "00 01 F1 D0 07 FA 80 10 00 97",
        },
        {
            "v": 1, "type": "ble", "tsMs": 1798632001300, "elapsedMs": 1300,
            "dir": "NOTIFY",
            "serviceUuid": "e8990001-efd1-41bf-408c-e54bbbc844c4",
            "charUuid": "e8990003-efd1-41bf-408c-e54bbbc844c4",
            "hex": "00 02 F6 F6 FF FF FF F4 A1 FF",
        },
        # 10-byte BLE Admin ACK_OK (0x01) and error (0x82) envelopes -> must be skipped cleanly
        {
            "v": 1, "type": "ble", "tsMs": 1798632001350, "elapsedMs": 1350,
            "dir": "NOTIFY",
            "serviceUuid": "e8990001-efd1-41bf-408c-e54bbbc844c4",
            "charUuid": "e8990003-efd1-41bf-408c-e54bbbc844c4",
            "hex": "01 03 F1 D0 07 FA 80 10 00 97",
        },
        {
            "v": 1, "type": "ble", "tsMs": 1798632001360, "elapsedMs": 1360,
            "dir": "NOTIFY",
            "serviceUuid": "e8990001-efd1-41bf-408c-e54bbbc844c4",
            "charUuid": "e8990003-efd1-41bf-408c-e54bbbc844c4",
            "hex": "82 04 F6 F8 00 FC 00 06 07 2A",
        },
        # FTMS Control Point 0x2AD9 TX opcode 0x05 -> Set Target Power = 225 W (0x00E1)
        {
            "v": 1, "type": "ble", "tsMs": 1798632001400, "elapsedMs": 1400,
            "dir": "TX", "serviceUuid": "0x1826", "charUuid": "0x2AD9",
            "hex": "05 E1 00",
        },
        # FTMS Status 0x2ADA NOTIFY opcode 0x08 -> Target Power Changed = 240 W (0x00F0)
        {
            "v": 1, "type": "ble", "tsMs": 1798632001500, "elapsedMs": 1500,
            "dir": "NOTIFY", "serviceUuid": "0x1826", "charUuid": "0x2ADA",
            "hex": "08 F0 00",
        },
    ]
    p.write_text("\n".join(json.dumps(r) for r in records) + "\n", encoding="utf-8")

    log = load_ride_log(p)
    assert log.meta.format == "ble_jsonl"
    assert len(log.speed_samples) == 1
    assert log.speed_samples[0][1] == pytest.approx(26.81 / 3.6, rel=1e-4)
    assert log.trainer_power_samples == [(1.0, 138.0)]
    assert len(log.pm_packets) == 1
    assert log.pm_packets[0].instant_power_w == pytest.approx(178.0)
    assert log.pm_packets[0].ble_crank_revs == 62082
    # ACK/error envelopes were NOT misparsed as extra 0xF1 or 0xF6 frames
    assert len(log.extra_samples) == 1
    assert log.extra_samples[0][1].target == 250
    assert len(log.erg_diag_f6) == 1
    assert log.erg_diag_f6[0][1].model_steady_watts == -10
    assert log.erg_diag_f6[0][1].avg_pm_watts is None
    assert log.target_power_cmds == [(1.4, 225.0), (1.5, 240.0)]


def test_ingest_ride_metadata_fallback_and_canonical_precedence(tmp_path: Path):
    p = tmp_path / "ride_meta_fallback.jsonl"
    records = [
        {
            "v": 1,
            "type": "session",
            "startedAt": "2026-12-30T12:00:00.000Z",
            "startedMs": 1798632000000,
            "trainer": {"deviceId": 14927, "deviceType": 17},
            "powerMeter": None,
            "rideMetadata": {
                "magnetType": "small",
                "servoOffset": 351,
                "kGap": 0.912,
                "powerAdjustSeconds": 2,
                "powerAverageSeconds": 4,
                "rollerFirmware": "2.9.6",
                "pmAntId": 40894,
            },
        },
        # Later canonical fecMagCal overrides kGap but preserves other rideMetadata fallbacks
        {
            "v": 1,
            "type": "meta",
            "tsMs": 1798632002000,
            "elapsedMs": 2000,
            "trainer": {"deviceId": 14927, "deviceType": 17},
            "powerMeter": None,
            "fecMagCal": {"gapOffset": -50, "kGap": 0.95, "magnetType": "large"},
        },
    ]
    p.write_text("\n".join(json.dumps(r) for r in records) + "\n", encoding="utf-8")

    log = load_ride_log(p)
    assert log.meta.magnet_type == "large"  # overridden by canonical fecMagCal
    assert log.meta.k_gap == pytest.approx(0.95)
    assert log.meta.servo_offset == 351  # from rideMetadata fallback
    assert log.meta.adjust_seconds == 2
    assert log.meta.average_seconds == 4
    assert log.meta.fw_revision == "2.9.6"
    assert log.meta.pm_id == 40894


def test_ingest_cal_csv(tmp_path: Path):
    p = tmp_path / "cal_erg.csv"
    with p.open("w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        w.writerow([
            "timestamp_ms", "elapsed_s", "protocol_id", "step_index", "step_id", "phase",
            "target_servo", "actual_servo", "flywheel_ticks", "roller_speed_mps",
            "roller_speed_mph", "roller_watts", "pm_watts", "pm_cadence", "pcb_temp_c",
            "target_power_w",
        ])
        w.writerow([1000, 0.25, "erg_check", 0, "step_150", "erg", "", 1300, 100, 8.0, 17.9, 150, 152, 88, 24, 150])
        w.writerow([1250, 0.50, "erg_check", 1, "step_200", "erg", "", 1150, 135, 8.1, 18.1, 200, 198, 90, 24, 200])

    log = load_ride_log(p)
    assert log.meta.format == "cal_csv"
    assert len(log.speed_samples) == 2
    assert len(log.extra_samples) == 2
    assert log.extra_samples[0][1].target == 150
    assert log.extra_samples[1][1].target == 200
    assert len(log.pm_packets) == 2
    assert len(log.markers) == 2


# ---------------------------------------------------------------------------
# 2. PM reconstruction & sliding window tests
# ---------------------------------------------------------------------------


def test_pm_bp10_rollover_and_dropout():
    pkts = [
        # Start near uint8 & uint16 rollover
        PmPacket(t_s=0.0, page=BP_PAGE_STANDARD_POWER, event_count=254, accum_power=65400, instant_power_w=200.0, cadence_rpm=90.0),
        # +2 events (254 -> 0), +400 W accum (65400 -> 264) => 200.0 W
        PmPacket(t_s=0.5, page=BP_PAGE_STANDARD_POWER, event_count=0, accum_power=(65400 + 400) & 0xFFFF, instant_power_w=195.0, cadence_rpm=90.0),
        # 0 event delta -> fallback to instant_power_w (210.0)
        PmPacket(t_s=0.75, page=BP_PAGE_STANDARD_POWER, event_count=0, accum_power=(65400 + 400) & 0xFFFF, instant_power_w=210.0, cadence_rpm=90.0),
        # +3 events (0 -> 3), +750 W => 250.0 W
        PmPacket(t_s=1.5, page=BP_PAGE_STANDARD_POWER, event_count=3, accum_power=(65400 + 1150) & 0xFFFF, instant_power_w=245.0, cadence_rpm=92.0),
        # >8.0 s dropout -> resets to instant_power_w (180.0)
        PmPacket(t_s=12.0, page=BP_PAGE_STANDARD_POWER, event_count=40, accum_power=5000, instant_power_w=180.0, cadence_rpm=85.0),
    ]
    samples = reconstruct_bp10(pkts)
    assert len(samples) == 5
    assert samples[0].power_w == pytest.approx(200.0)
    assert samples[1].power_w == pytest.approx(200.0)
    assert samples[1].source == "bp_10_accum"
    assert samples[2].power_w == pytest.approx(210.0)
    assert samples[2].source == "bp_10_instant"
    assert samples[3].power_w == pytest.approx(250.0)
    assert samples[4].power_w == pytest.approx(180.0)


def test_pm_bp12_crank_torque_rollover():
    # 90 rpm => 1 rev takes 60/90 = 2/3 s => 2048 * 2/3 = 1365.33 ticks; use 1024 ticks (0.5 s => 120 rpm).
    # Torque = 20 Nm => 20 * 32 = 640 raw ticks per event.
    # Power = 20 Nm * (2*pi*2 rad/s) = 80*pi = 251.3274 W.
    p0 = PmPacket(t_s=0.0, page=BP_PAGE_CRANK_TORQUE, event_count=255, period_ticks=65000, accum_torque_raw=65200, cadence_rpm=None)
    p1 = PmPacket(
        t_s=0.5, page=BP_PAGE_CRANK_TORQUE, event_count=0,
        period_ticks=(65000 + 1024) & 0xFFFF,
        accum_torque_raw=(65200 + 640) & 0xFFFF,
        cadence_rpm=None,
    )
    samples = reconstruct_bp12([p0, p1])
    assert len(samples) == 1
    assert samples[0].cadence_rpm == pytest.approx(120.0, abs=1e-4)
    assert samples[0].power_w == pytest.approx(80.0 * math.pi, abs=1e-3)


def test_pm_bp20_ctf_reconstruction():
    # Slope = 200 (20.0 Hz/Nm), zero_offset = 500 Hz.
    # 1 rev in 0.6665 s (1333 ticks @ 2000 Hz) => cadence = 90.0225 rpm.
    # Torque = 25 Nm => freq above offset = 500 Hz => total freq = 1000 Hz => ticks = 666.5 -> 667 ticks.
    p0 = PmPacket(t_s=0.0, page=BP_PAGE_CTF_MAIN, event_count=10, ctf_slope=200, ctf_timestamp_2000=65000, ctf_torque_ticks=65000)
    p_dup = PmPacket(t_s=0.25, page=BP_PAGE_CTF_MAIN, event_count=10, ctf_slope=200, ctf_timestamp_2000=65000, ctf_torque_ticks=65000)
    p1 = PmPacket(
        t_s=0.67, page=BP_PAGE_CTF_MAIN, event_count=11, ctf_slope=200,
        ctf_timestamp_2000=(65000 + 1333) & 0xFFFF,
        ctf_torque_ticks=(65000 + 667) & 0xFFFF,
    )
    samples = reconstruct_bp20_ctf([p0, p_dup, p1], zero_offset_hz=500.0)
    assert len(samples) == 1
    assert samples[0].cadence_rpm == pytest.approx(60.0 / (1333 * 0.0005), rel=1e-4)
    expected_tf = (667.0 / (1333 * 0.0005)) - 500.0
    expected_w = (expected_tf / 20.0) * samples[0].cadence_rpm * (math.pi / 30.0)
    assert samples[0].power_w == pytest.approx(expected_w, abs=1e-3)


def test_pm_ble_cps_crank_cadence_rollover():
    p0 = PmPacket(t_s=0.0, page=PM_PAGE_BLE_CPS, instant_power_w=200.0, ble_crank_revs=65535, ble_crank_event_time_1024=65000)
    # +1 rev in 683/1024 s (~0.667 s => ~90 rpm)
    p1 = PmPacket(t_s=1.0, page=PM_PAGE_BLE_CPS, instant_power_w=210.0, ble_crank_revs=0, ble_crank_event_time_1024=(65000 + 683) & 0xFFFF)
    samples = reconstruct_ble_cps([p0, p1])
    assert len(samples) == 2
    assert samples[1].power_w == pytest.approx(210.0)
    assert samples[1].cadence_rpm == pytest.approx(60.0 / (683.0 / 1024.0), abs=0.05)


def test_pm_ble_cps_and_ctf_coasting_zero_cadence_timeout():
    # BLE CPS: pedaling at t=0..1 s, then frozen crank revs for 4 s (coasting) -> drops to 0 rpm at >= 3 s
    cps_pkts = [
        PmPacket(t_s=0.0, page=PM_PAGE_BLE_CPS, instant_power_w=200.0, ble_crank_revs=100, ble_crank_event_time_1024=1000),
        PmPacket(t_s=1.0, page=PM_PAGE_BLE_CPS, instant_power_w=200.0, ble_crank_revs=101, ble_crank_event_time_1024=1683),
        PmPacket(t_s=2.0, page=PM_PAGE_BLE_CPS, instant_power_w=0.0, ble_crank_revs=101, ble_crank_event_time_1024=1683),
        PmPacket(t_s=3.0, page=PM_PAGE_BLE_CPS, instant_power_w=0.0, ble_crank_revs=101, ble_crank_event_time_1024=1683),
        PmPacket(t_s=4.0, page=PM_PAGE_BLE_CPS, instant_power_w=0.0, ble_crank_revs=101, ble_crank_event_time_1024=1683),
        PmPacket(t_s=5.0, page=PM_PAGE_BLE_CPS, instant_power_w=0.0, ble_crank_revs=101, ble_crank_event_time_1024=1683),
        # Resume pedaling
        PmPacket(t_s=6.0, page=PM_PAGE_BLE_CPS, instant_power_w=180.0, ble_crank_revs=102, ble_crank_event_time_1024=2366),
    ]
    cps_samples = reconstruct_ble_cps(cps_pkts)
    assert cps_samples[1].cadence_rpm == pytest.approx(60.0 / (683.0 / 1024.0), abs=0.1)
    assert cps_samples[2].cadence_rpm == pytest.approx(cps_samples[1].cadence_rpm)  # 1 s elapsed (< 3 s)
    assert cps_samples[3].cadence_rpm == pytest.approx(cps_samples[1].cadence_rpm)  # 2 s elapsed (< 3 s)
    assert cps_samples[4].cadence_rpm == pytest.approx(0.0)  # 3.0 s elapsed -> timeout!
    assert cps_samples[5].cadence_rpm == pytest.approx(0.0)  # 4.0 s elapsed -> stays 0
    assert cps_samples[6].cadence_rpm == pytest.approx(60.0 / (683.0 / 1024.0), abs=0.1)

    # CTF 0x20: event_count stays at 10 while timestamp advances in 1 s (2000-tick) increments past 6000 ticks
    ctf_pkts = [
        PmPacket(t_s=0.0, page=BP_PAGE_CTF_MAIN, event_count=10, ctf_slope=200, ctf_timestamp_2000=1000, ctf_torque_ticks=500),
        PmPacket(t_s=1.0, page=BP_PAGE_CTF_MAIN, event_count=10, ctf_slope=200, ctf_timestamp_2000=3000, ctf_torque_ticks=500),
        PmPacket(t_s=2.0, page=BP_PAGE_CTF_MAIN, event_count=10, ctf_slope=200, ctf_timestamp_2000=5000, ctf_torque_ticks=500),
        PmPacket(t_s=3.5, page=BP_PAGE_CTF_MAIN, event_count=10, ctf_slope=200, ctf_timestamp_2000=8000, ctf_torque_ticks=500),
    ]
    ctf_samples = reconstruct_bp20_ctf(ctf_pkts, zero_offset_hz=500.0)
    assert len(ctf_samples) == 1
    assert ctf_samples[0].t_s == pytest.approx(3.5)
    assert ctf_samples[0].power_w == pytest.approx(0.0)
    assert ctf_samples[0].cadence_rpm == pytest.approx(0.0)


def test_pm_power_window_matches_firmware_semantics():
    win = PmPowerWindow()
    # Push 17 samples at 4 Hz (0.0 .. 4.0 s) at constant 240 W with uint8/uint16 rollover
    accum = 65000
    evt = 250
    for i in range(17):
        t = i * 0.25
        win.push_bp10(t, evt, accum, 240.0)
        evt = (evt + 1) & 0xFF
        accum = (accum + 240) & 0xFFFF

    # Query 3 s window at t=4.0 s -> should span 3.0 s, avg = 240.0 W, age = 0.0 s
    res = win.query(4.0, 3.0)
    assert res.valid is True
    assert res.avg_watts == pytest.approx(240.0)
    assert res.span_s == pytest.approx(3.0)
    assert res.age_s == pytest.approx(0.0)

    # Stale query (> 2.0 s after newest packet) -> invalid
    stale = win.query(6.5, 3.0)
    assert stale.valid is False

    # Dropout gap > 8.0 s auto-resets FIFO
    win.push_bp10(15.0, 10, 1000, 180.0)
    assert win.sample_count == 1
    assert win.query(15.0, 3.0).valid is False

    win.push_bp10(15.5, 12, 1400, 200.0)
    res2 = win.query(15.5, 3.0)
    assert res2.valid is True
    assert res2.avg_watts == pytest.approx(200.0)
    assert res2.span_s == pytest.approx(0.5)


# ---------------------------------------------------------------------------
# 3. v2.9.6 Firmware Physics & Replay Parity Tests (<= 0.1 W vs C float32)
# ---------------------------------------------------------------------------


def _c_float32_eddy_a_of_x(pos: int, lut: tuple[int, ...]) -> float:
    if pos >= 1600:
        return 0.0
    if pos <= 800:
        return _f32(_f32(float(lut[0])) * _f32(0.1))
    offset = pos - 800
    idx = offset // 25
    rem = offset - idx * 25
    a0 = _f32(float(lut[idx]))
    a1 = _f32(float(lut[idx + 1]))
    frac = _f32(_f32(float(rem)) / _f32(25.0))
    a10 = _f32(a0 + _f32(_f32(a1 - a0) * frac))
    return _f32(a10 * _f32(0.1))


def _c_float32_magnet_watts(v: float, pos: int, dt_c: float, k_gap: float, v_pk0: float, lut: tuple[int, ...]) -> float:
    if v <= 0.0 or pos >= 1600:
        return 0.0
    vf = _f32(v)
    dtf = _f32(max(0.0, dt_c))
    v_pk = _f32(_f32(v_pk0) * _f32(_f32(1.0) + _f32(_f32(0.0040) * dtf)))
    v2 = _f32(vf * vf)
    sf = _f32(v2 / _f32(_f32(v_pk * v_pk) + v2))
    a = _c_float32_eddy_a_of_x(pos, lut)
    return _f32(_f32(_f32(k_gap) * a) * sf)


@pytest.mark.parametrize(
    "magnet_type,v_pk0,lut",
    [
        ("large", 7.195, MAG_LUT_A10),
        ("small", 9.790, MAG_LUT_SMALL_A10),
    ],
)
def test_replay_magnet_watts_parity_within_0_1w(magnet_type: str, v_pk0: float, lut: tuple[int, ...]):
    """Verify <= 0.1 W parity against float32 magnet.c across speeds, positions, temps, and k_gap."""
    speeds = [1.0, 3.0, 6.8, 8.33, 11.176, 15.0]
    positions = [700, 800, 812, 950, 1100, 1150, 1235, 1454, 1587, 1600, 2000]
    temps = [0.0, 15.0, 25.0, 45.0]
    gap_offsets = [-200, -1, 0, 120, 200]

    max_err = 0.0
    for gap_off in gap_offsets:
        k_gap = magnet_k_gap(gap_off)
        for dt_c in temps:
            for v in speeds:
                for pos in positions:
                    py_w = magnet_watts_thermal(v, pos, dt_c, magnet_type=magnet_type, k_gap=k_gap)
                    c_w = _c_float32_magnet_watts(v, pos, dt_c, k_gap, v_pk0, lut)
                    err = abs(py_w - c_w)
                    max_err = max(max_err, err)
                    assert err <= 0.1, f"{magnet_type} v={v} pos={pos} dT={dt_c} gap={gap_off}: py={py_w} c={c_w}"

    assert max_err < 1e-3


def test_replay_power_magoff_and_thermal_ode_parity():
    # power_magoff parity vs power.c float32
    ca_drag, ca_rr = 0.015728, 15.018
    for v in (0.0, -1.0, 4.0, 8.33, 12.0, 15.0):
        py_p = power_magoff(v, ca_drag, ca_rr)
        if v <= 0.0:
            assert py_p == 0.0
        else:
            vf = _f32(v)
            c_p = _f32(_f32(_f32(_f32(ca_drag) * vf * vf) + _f32(ca_rr)) * vf)
            assert abs(py_p - c_p) <= 0.1

    # Virtual drum thermal ODE parity: 200 W magnetic power at 8.33 m/s for 600 s (4 Hz steps)
    dt_py = 0.0
    dt_c = _f32(0.0)
    for _ in range(2400):
        dt_py = thermal_step(dt_py, 8.33, 200.0, 0.25)
        cool_c = _f32(_f32(_f32(1.14) + _f32(_f32(0.504) * _f32(8.33))) * dt_c)
        dt_c = _f32(dt_c + _f32(_f32(_f32(0.25) * _f32(_f32(200.0) - cool_c)) / _f32(2383.0)))
    assert abs(dt_py - dt_c) < 0.01
    assert 20.0 < dt_py < 38.0


def test_replay_magnet_inversion_and_adjust_matches_cutest():
    """Mirror test_magnet.c roundtrip, saturation, deadband, inertia strip, and convergence tests."""
    # Roundtrip across 800..1600 within <= 1 tick
    for mt in ("large", "small"):
        for v in (4.1, 6.705, 9.0, 11.176):
            for x in range(800, 1601, 17):
                w = magnet_watts_thermal(v, x, 12.5, magnet_type=mt, k_gap=1.0)
                pos, flag = magnet_position_thermal(v, w, 12.5, magnet_type=mt, k_gap=1.0)
                assert flag == TARGET_AT_POWER
                assert abs(pos - x) <= 1

    # Saturation flags
    assert magnet_position_thermal(9.0, -10.0) == (MAGNET_POSITION_MIN_RESISTANCE, TARGET_SPEED_TOO_HIGH)
    assert magnet_position_thermal(9.0, 0.0) == (MAGNET_POSITION_MIN_RESISTANCE, TARGET_AT_POWER)
    assert magnet_position_thermal(0.0, 50.0) == (MAGNET_POSITION_MAX_RESISTANCE, TARGET_SPEED_TOO_LOW)

    # Deadband & inertia subtraction (exact test_magnet.c case)
    v = 9.0
    x = 1150
    assert magnet_position_adjust(201.5, 200.0, v, x, 0.0, 0.0) == (x, TARGET_AT_POWER)
    pm_with_inertia = 200.0 + ROLLER_INERTIA_KG * v * 0.5
    assert magnet_position_adjust(pm_with_inertia, 200.0, v, x, 0.0, 0.5) == (x, TARGET_AT_POWER)

    # Convergence under 1.4x plant mismatch (exact test_magnet.c case)
    cur_x = 1350
    for _ in range(12):
        pm_w = 120.0 + 1.4 * magnet_watts_thermal(v, cur_x, 0.0)
        cur_x, _ = magnet_position_adjust(pm_w, 260.0, v, cur_x, 0.0, 0.0)
    final_w = 120.0 + 1.4 * magnet_watts_thermal(v, cur_x, 0.0)
    assert abs(final_w - 260.0) <= 2.5


def test_replay_engine_gates_and_offset_updates():
    cfg = ReplayConfig(ca_drag=0.015728, ca_rr=15.018, magnet_type="large", min_adjust_speed_mps=4.1)
    eng = FirmwareReplayEngine(cfg)

    v = 8.5
    x = 1200
    base = power_magoff(v, cfg.ca_drag, cfg.ca_rr)
    p_mag = magnet_watts_thermal(v, x, 0.0)
    expected_model = base + p_mag

    # 1. Valid steady PM update (+20 W above model) -> offset updates by +10 W, path=pm_path
    flags, path, cmd_x, limit = eng.evaluate_adjust(
        speed_avg_mps=v, user_servo_pos=x, mode=MODE_ERG, target_watts=expected_model + 30.0,
        pm_paired=True, allow_pm_update=True, servo_moving=False,
        pm_avg_watts=expected_model + 20.0, pm_span_s=3.0, pm_speed_mps=v, accel_mps2=0.0,
    )
    assert flags & ERG_DIAG_FLAG_PM_PAIRED
    assert flags & ERG_DIAG_FLAG_PM_VALID
    assert flags & ERG_DIAG_FLAG_OFFSET_UPDATED
    assert path == "pm_path"
    assert eng.pm_offset_watts == pytest.approx(10.0, abs=0.05)
    assert cmd_x is not None and cmd_x < x
    assert limit == TARGET_AT_POWER

    # 2. Accel reject (|a| > 0.6) -> offset frozen, model_ff fallback
    offset_before = eng.pm_offset_watts
    flags2, path2, _, _ = eng.evaluate_adjust(
        speed_avg_mps=v, user_servo_pos=x, mode=MODE_ERG, target_watts=250.0,
        pm_paired=True, allow_pm_update=True, servo_moving=False,
        pm_avg_watts=300.0, pm_span_s=3.0, pm_speed_mps=v, accel_mps2=0.85,
    )
    assert flags2 & ERG_DIAG_FLAG_ACCEL_REJECT
    assert not (flags2 & ERG_DIAG_FLAG_PM_VALID)
    assert path2 == "model_ff"
    assert eng.pm_offset_watts == pytest.approx(offset_before)

    # 3. Deadband hold (|target - steady_pm| <= 2 W)
    flags3, path3, cmd3, _ = eng.evaluate_adjust(
        speed_avg_mps=v, user_servo_pos=x, mode=MODE_ERG, target_watts=250.0,
        pm_paired=True, allow_pm_update=True, servo_moving=False,
        pm_avg_watts=251.0, pm_span_s=3.0, pm_speed_mps=v, accel_mps2=0.0,
    )
    assert flags3 & ERG_DIAG_FLAG_DEADBAND_HOLD
    assert path3 == "deadband_hold"
    assert cmd3 == x

    # 4. Observe-only default (enable_standing_freeze=False): standing_freeze=True still updates offset
    eng.pm_offset_watts = 0.0
    flags4_obs, _, _, _ = eng.evaluate_adjust(
        speed_avg_mps=v, user_servo_pos=x, mode=MODE_ERG, target_watts=250.0,
        pm_paired=True, allow_pm_update=True, servo_moving=False,
        pm_avg_watts=expected_model + 20.0, pm_span_s=3.0, pm_speed_mps=v, accel_mps2=0.0,
        standing_freeze=True,
    )
    assert flags4_obs & ERG_DIAG_FLAG_OFFSET_UPDATED
    assert eng.pm_offset_watts == pytest.approx(10.0, abs=0.05)

    # 4a. Freeze-enabled (enable_standing_freeze=True): freezes offset update AND clamping even if base+offset < 0
    eng_freeze = FirmwareReplayEngine(
        ReplayConfig(
            ca_drag=0.015728,
            ca_rr=15.018,
            magnet_type="large",
            min_adjust_speed_mps=4.1,
            enable_standing_freeze=True,
        )
    )
    eng_freeze.pm_offset_watts = -(base + 25.0)
    offset_pre_stand = eng_freeze.pm_offset_watts
    flags4, _, _, _ = eng_freeze.evaluate_adjust(
        speed_avg_mps=v, user_servo_pos=x, mode=MODE_ERG, target_watts=250.0,
        pm_paired=True, allow_pm_update=True, servo_moving=False,
        pm_avg_watts=290.0, pm_span_s=3.0, pm_speed_mps=v, accel_mps2=0.0,
        standing_freeze=True,
    )
    assert not (flags4 & ERG_DIAG_FLAG_OFFSET_UPDATED)
    assert eng_freeze.pm_offset_watts == pytest.approx(offset_pre_stand)
    eng.pm_offset_watts = 0.0

    # 4b. model_ff clamps negative (target - magoff) to 0.0 -> servo=1600, TARGET_AT_POWER
    flags4b, path4b, cmd4b, limit4b = eng.evaluate_adjust(
        speed_avg_mps=v, user_servo_pos=x, mode=MODE_ERG, target_watts=50.0,
        pm_paired=False, allow_pm_update=False, servo_moving=False,
        pm_avg_watts=None, pm_span_s=0.0, pm_speed_mps=None, accel_mps2=0.0,
    )
    assert path4b == "model_ff"
    assert cmd4b == MAGNET_POSITION_MIN_RESISTANCE
    assert limit4b == TARGET_AT_POWER
    assert not (flags4b & ERG_DIAG_FLAG_POWER_LIMITED)

    # 5. Low speed -> TARGET_SPEED_TOO_LOW, servo=1600
    flags5, _, cmd5, limit5 = eng.evaluate_adjust(
        speed_avg_mps=3.0, user_servo_pos=x, mode=MODE_ERG, target_watts=250.0,
        pm_paired=True, allow_pm_update=True, servo_moving=False,
        pm_avg_watts=200.0, pm_span_s=3.0, pm_speed_mps=3.0, accel_mps2=0.0,
    )
    assert flags5 & ERG_DIAG_FLAG_SPEED_LOW
    assert flags5 & ERG_DIAG_FLAG_POWER_LIMITED
    assert cmd5 == MAGNET_POSITION_MIN_RESISTANCE
    assert limit5 == TARGET_SPEED_TOO_LOW

    # 6. Paused path
    _, path6, cmd6, _ = eng.evaluate_adjust(
        speed_avg_mps=0.0, user_servo_pos=MAGNET_POSITION_OFF, mode=MODE_ERG, target_watts=250.0,
        pm_paired=True, allow_pm_update=True, servo_moving=False,
        pm_avg_watts=None, pm_span_s=0.0, pm_speed_mps=None, accel_mps2=0.0,
        paused=True,
    )
    assert path6 == "paused"
    assert cmd6 is None


def test_replay_does_not_double_subtract_servo_offset():
    """Regression test (P0 #2): 0xF1 servo_position is already user-space; servo_offset must not be subtracted again."""
    meta = SessionMeta(
        name="offset_regression.jsonl",
        source_path="/tmp/offset_regression.jsonl",
        format="ant_jsonl",
        duration_s=2.0,
        ca_drag=0.015728,
        ca_rr=15.018,
        servo_offset=351,
        magnet_type="large",
        magnet_type_known=True,
        k_gap=1.0,
    )
    log = RideLog(meta=meta)
    v = 8.5
    user_pos = 1200
    for k in range(3):
        t = float(k) * 0.25
        log.speed_samples.append((t, v))
        log.extra_samples.append(
            (
                t,
                IrtExtraInfo(
                    servo_position=user_pos,
                    target=220,
                    resistance_mode=MODE_ERG,
                    flywheel_revs=k * 30,
                    temperature=24,
                    power_meter_connected=False,
                ),
            )
        )

    trace = replay_ride(log)
    assert len(trace) == 3
    expected_mag_w = magnet_watts_thermal(v, user_pos, 0.0, magnet_type="large", k_gap=1.0)
    expected_base_w = power_magoff(v, 0.015728, 15.018)
    wrong_double_sub_w = magnet_watts_thermal(v, user_pos - 351, 0.0, magnet_type="large", k_gap=1.0)

    assert trace[0].servo_pos == user_pos
    assert trace[0].p_mag_w == pytest.approx(expected_mag_w, abs=1e-4)
    assert trace[0].p_model_steady_w == pytest.approx(expected_base_w + expected_mag_w, abs=1e-4)
    assert abs(trace[0].p_mag_w - wrong_double_sub_w) > 50.0


def test_replay_standing_gate_matches_erg_diag_c():
    """Verify Phase 19D-Fast standing gate hysteresis (alpha=0.20, assert>0.04, release<0.0225, reset on dt>0.50/low speed)."""
    cfg = ReplayConfig(min_adjust_speed_mps=4.1, enable_standing_freeze=True)
    eng = FirmwareReplayEngine(cfg)

    # Smooth 4-Hz cruising: stays inactive
    for _ in range(10):
        assert eng.update_standing_detector(8.5, dt_s=0.25) is False

    # Alternating +/-0.25 m/s oscillation -> |d2v| = 1.0 m/s -> d2v^2 = 1.0 -> asserts quickly
    osc = [8.5, 8.75, 8.5, 8.75, 8.5, 8.75]
    states = [eng.update_standing_detector(v, dt_s=0.25) for v in osc]
    assert states[-1] is True

    # Feed steady speed -> EMA decays with (1 - 0.20) per step until < 0.0225
    released = False
    for _ in range(40):
        if not eng.update_standing_detector(8.5, dt_s=0.25):
            released = True
            break
    assert released is True

    # Re-trigger, then verify reset on dt_s > 0.50 and on v < min_speed
    for v in osc:
        eng.update_standing_detector(v, dt_s=0.25)
    assert eng._standing_active is True
    assert eng.update_standing_detector(8.5, dt_s=0.51) is False
    assert eng._ema_d2v_sq == 0.0

    for v in osc:
        eng.update_standing_detector(v, dt_s=0.25)
    assert eng._standing_active is True
    assert eng.update_standing_detector(3.0, dt_s=0.25) is False
    assert eng._ema_d2v_sq == 0.0


def test_ingest_raw_stream_f8_f9_and_standing_validation(tmp_path: Path):
    p = tmp_path / "phase19b_stream.jsonl"
    started_ms = 1798632000000
    records = [
        {
            "v": 1, "type": "session", "startedAt": "2026-12-30T12:00:00.000Z",
            "startedMs": started_ms, "transport": "ble",
            "productInfo": {"swRevision": "2.9.7"},
        },
        # Raw stream JSONL line format (0xF8 with BOTH elapsedMs and epoch t_ms, and 0xF9 with elapsed t_ms)
        {
            "v": 1, "type": "stream", "src": "trainer_admin_stream",
            "elapsedMs": 1000, "t_ms": started_ms + 1000, "page": 248,
            "hex": "F8 07 83 03 E1 00 E4 00 FF FF",
        },
        {
            "v": 1, "type": "stream", "src": "trainer_admin_stream",
            "t_ms": 1250, "page": 249,
            "hex": "F9 13 04 00 00 10 E0 40",
        },
        # Raw e8990003 BLE NOTIFY lines whose first byte is 0xF8 / 0xF9 (no 0x00 envelope)
        {
            "v": 1, "type": "ble", "tsMs": started_ms + 1500, "elapsedMs": 1500,
            "dir": "NOTIFY",
            "serviceUuid": "e8990001-efd1-41bf-408c-e54bbbc844c4",
            "charUuid": "e8990003-efd1-41bf-408c-e54bbbc844c4",
            "hex": "F8 08 02 00 E0 00 E2 00",
        },
        {
            "v": 1, "type": "ble", "tsMs": started_ms + 1600, "elapsedMs": 1600,
            "dir": "NOTIFY",
            "serviceUuid": "e8990001-efd1-41bf-408c-e54bbbc844c4",
            "charUuid": "e8990003-efd1-41bf-408c-e54bbbc844c4",
            "hex": "F9 14 02 00 20 E0",
        },
        # Continuous 0xF7 standing_freeze=True at t=30..50 s, while rider tapped "Not standing"
        # at t=35 s (span 30..35 s) -> entire continuous 30..50 s diag_f7 episode must be suppressed!
        {
            "v": 1, "type": "ble", "tsMs": started_ms + 30000, "elapsedMs": 30000,
            "dir": "NOTIFY",
            "serviceUuid": "e8990001-efd1-41bf-408c-e54bbbc844c4",
            "charUuid": "e8990003-efd1-41bf-408c-e54bbbc844c4",
            "hex": "00 01 F7 D0 07 00 80 0C 11 01",
        },
        {
            "v": 1, "type": "ble", "tsMs": started_ms + 50000, "elapsedMs": 50000,
            "dir": "NOTIFY",
            "serviceUuid": "e8990001-efd1-41bf-408c-e54bbbc844c4",
            "charUuid": "e8990003-efd1-41bf-408c-e54bbbc844c4",
            "hex": "00 02 F7 D0 07 00 80 0C 11 02",
        },
        # Confirmed standing_validation marker at 10..22 s
        {
            "v": 1, "type": "marker", "tsMs": started_ms + 22500, "elapsedMs": 22500,
            "label": "standing_validation",
            "details": {
                "verdict": "confirmed_no_tap",
                "startTsMs": started_ms + 10000,
                "endTsMs": started_ms + 22000,
                "durationS": 12.0,
                "peakSurgeG": 0.42,
                "meanSurgeG": 0.24,
                "peakD2vMps": 0.28,
                "meanCadenceRpm": 64.5,
                "fwStandingFlag": True,
                "source": "accel_and_fw",
            },
        },
        # Rejected standing_validation marker covering only [30..35 s] -> suppresses entire 30..50 s episode!
        {
            "v": 1, "type": "marker", "tsMs": started_ms + 35500, "elapsedMs": 35500,
            "label": "standing_validation",
            "details": {
                "verdict": "rejected_not_standing",
                "startTsMs": started_ms + 30000,
                "endTsMs": started_ms + 35000,
                "durationS": 5.0,
                "peakSurgeG": 0.19,
                "meanSurgeG": 0.11,
                "peakD2vMps": 0.21,
                "meanCadenceRpm": 86.0,
                "fwStandingFlag": True,
                "source": "fw_only",
            },
        },
    ]
    p.write_text("\n".join(json.dumps(r) for r in records) + "\n", encoding="utf-8")

    log = load_ride_log(p)
    assert len(log.raw_ticks_f8) == 2
    assert log.raw_ticks_f8[0][0] == pytest.approx(1.0)
    assert log.raw_ticks_f8[0][1].intervals_rtc == (225, 228, 65535)
    assert log.raw_ticks_f8[1][1].intervals_rtc == (224, 226)
    # Stream event with both elapsedMs and epoch t_ms populates RideEvent.ts_ms from t_ms
    f8_events = [e for e in log.events if e.kind == "irt_f8"]
    assert f8_events[0].ts_ms == started_ms + 1000
    assert f8_events[0].t_s == pytest.approx(1.0)

    assert len(log.raw_accel_f9) == 2
    assert log.raw_accel_f9[0][0] == pytest.approx(1.25)
    assert log.raw_accel_f9[0][1].samples_g == pytest.approx((0.0, 0.25, -0.5, 1.0))
    assert log.raw_accel_f9[1][1].samples_g == pytest.approx((0.5, -0.5))

    assert len(log.standing_validations) == 2
    sv_ok = log.standing_validations[0]
    assert sv_ok.verdict == "confirmed_no_tap"
    assert sv_ok.start_t_s == pytest.approx(10.0)
    assert sv_ok.end_t_s == pytest.approx(22.0)
    assert sv_ok.duration_s == pytest.approx(12.0)
    assert sv_ok.peak_surge_g == pytest.approx(0.42)
    assert sv_ok.mean_surge_g == pytest.approx(0.24)
    assert sv_ok.peak_d2v_mps == pytest.approx(0.28)
    assert sv_ok.mean_cadence_rpm == pytest.approx(64.5)
    assert sv_ok.fw_standing_flag is True
    assert sv_ok.source == "accel_and_fw"

    # detect_standing_segments includes confirmed (10..22 s) and suppresses the ENTIRE
    # overlapping 30..50 s diag_f7 AND heuristic episodes (not just [30..35 s])!
    grid_t = [float(i) for i in range(61)]
    grid_cad = [62.0 if 30 <= i <= 50 else 88.0 for i in range(61)]
    grid_pm3 = [220.0 for _ in range(61)]
    segs = detect_standing_segments(log, grid_t, grid_cad, grid_pm3, t_end=60.0, grid_dt_s=1.0)
    assert len(segs) == 1
    assert segs[0].source == "standing_validation"
    assert segs[0].t_start == pytest.approx(10.0)
    assert segs[0].t_end == pytest.approx(22.0)


def test_replay_standing_observe_only_vs_freeze_enabled():
    """Default observe-only computes standing_freeze telemetry while updating pm_offset_watts;
    enable_standing_freeze=True freezes pm_offset_watts while standing_freeze is active."""
    meta = SessionMeta(
        name="standing_ab.jsonl",
        source_path="/tmp/standing_ab.jsonl",
        format="ant_jsonl",
        duration_s=12.0,
        ca_drag=0.015728,
        ca_rr=15.018,
        magnet_type="large",
        magnet_type_known=True,
        k_gap=1.0,
        adjust_seconds=3,
        average_seconds=3,
    )
    log = RideLog(meta=meta)
    v_base = 8.5
    servo = 1200
    expected_w = power_magoff(v_base, meta.ca_drag, meta.ca_rr) + magnet_watts_thermal(v_base, servo, 0.0)

    # 4 Hz speed samples oscillating +/-0.25 m/s so standing gate asserts quickly,
    # with PM reading +24 W above model (standing loss).
    for k in range(49):
        t = k * 0.25
        v = v_base + (0.25 if (k % 2 == 1) else 0.0)
        log.speed_samples.append((t, v))
        log.extra_samples.append(
            (
                t,
                IrtExtraInfo(
                    servo_position=servo,
                    target=int(round(expected_w)),
                    resistance_mode=MODE_ERG,
                    flywheel_revs=(k * 35) & 0xFFFF,
                    temperature=24,
                    power_meter_connected=True,
                ),
            )
        )
        log.pm_packets.append(
            PmPacket(t_s=t, page=0, instant_power_w=expected_w + 24.0, cadence_rpm=65.0)
        )

    # 1. Default observe-only (enable_standing_freeze=False)
    cfg_obs = ReplayConfig.from_ride_log(log)
    assert cfg_obs.enable_standing_freeze is False
    trace_obs = replay_ride(log, config=cfg_obs)
    assert any(pt.standing_freeze for pt in trace_obs)
    assert trace_obs[-1].pm_offset_w > 10.0

    # 2. Counterfactual freeze-enabled (enable_standing_freeze=True)
    cfg_frz = ReplayConfig.from_ride_log(log, enable_standing_freeze=True)
    trace_frz = replay_ride(log, config=cfg_frz)
    assert any(pt.standing_freeze for pt in trace_frz)
    assert trace_frz[-1].pm_offset_w == pytest.approx(0.0)


# ---------------------------------------------------------------------------
# 4. Synthetic Event Detection, Known-Answer Metrics, Report & CLI Tests
# ---------------------------------------------------------------------------


def _build_synthetic_erg_ride() -> RideLog:
    """Create a 240 s synthetic ERG ride with exact known metrics.

    Timeline:
    - 0..90 s: target = 160 W, steady PM = 161 W (+1 W bias), speed = 8.0 m/s, cadence = 85 rpm, servo = 1350.
    - 90..180 s: step to target = 260 W (+100 W step):
      - 90..94 s: PM ramps 161 -> 275 W (peak overshoot = +15 W at 93-95 s)
      - 96..180 s: PM settles at 264 W (+4 W bias, within +-5 W!) -> T5 settle ~ 6.0-8.0 s
      - At t=135 s: same-gear cadence jump 85 -> 100 rpm (speed 8.0 -> 9.41 m/s, constant gear ratio)
        with brief PM spike to 280 W for 2 s, then back to 264 W by t=139 s!
      - At t=160 s: gear upshift (cadence 100 -> 85 rpm at constant speed 9.41 m/s -> development +17.6%)
    - 180..200 s: coast (PM = 0 W, cadence = 0 rpm, speed drops 9.41 -> 4 m/s).
    - 200..210 s: sprint (PM = 450 W, speed rises 4 -> 10 m/s).
    - 210..240 s: target = 260 W steady again at 264 W.
    """
    meta = SessionMeta(
        name="synthetic_erg_ride.jsonl",
        source_path="/tmp/synthetic_erg_ride.jsonl",
        format="ant_jsonl",
        duration_s=240.0,
        fw_revision="2.9.6",
        magnet_type="large",
        magnet_type_known=True,
    )
    log = RideLog(meta=meta)

    for k in range(241):
        t = float(k)
        if t < 90.0:
            target = 160
            pm_w = 161.0
            cad = 85.0
            spd = 8.0
            srv = 1350 if (k % 20) else 1355  # occasional moves
        elif t < 180.0:
            target = 260
            srv = 1100
            if t < 135.0:
                cad = 85.0
                spd = 8.0
            elif t < 160.0:
                cad = 100.0
                spd = 8.0 * (100.0 / 85.0)  # same gear -> constant development
            else:
                cad = 85.0
                spd = 8.0 * (100.0 / 85.0)  # upshift -> higher development
            if t < 93.0:
                pm_w = 161.0 + (275.0 - 161.0) * ((t - 90.0) / 3.0)
            elif t < 95.0:
                pm_w = 275.0  # overshoot = +15 W
            elif t < 97.0:
                pm_w = 264.0
            elif 135.0 <= t <= 137.0:
                pm_w = 280.0  # disturbance excursion
            else:
                pm_w = 264.0
        elif t < 200.0:
            target = 260
            pm_w = 0.0
            cad = 0.0
            spd = max(4.0, 8.0 - 0.2 * (t - 180.0))
            srv = 1600
        elif t < 210.0:
            target = 260
            pm_w = 450.0
            cad = 110.0
            spd = 4.0 + 0.6 * (t - 200.0)
            srv = 1100
        else:
            target = 260
            pm_w = 264.0
            cad = 90.0
            spd = 8.5
            srv = 1100

        log.speed_samples.append((t, spd))
        log.extra_samples.append(
            (
                t,
                IrtExtraInfo(
                    servo_position=srv,
                    target=target,
                    resistance_mode=MODE_ERG,
                    flywheel_revs=(k * 100) & 0xFFFF,
                    temperature=25,
                    power_meter_connected=True,
                ),
            )
        )
        log.pm_packets.append(
            PmPacket(
                t_s=t,
                page=0,  # CSV-style direct PM samples
                instant_power_w=pm_w,
                cadence_rpm=cad,
            )
        )
    return log


def test_events_and_metrics_known_synthetic_answers():
    log = _build_synthetic_erg_ride()
    evts = detect_ride_events(log)

    # Exactly 1 ERG step: 160 -> 260 W at t=90 s
    assert len(evts.erg_steps) == 1
    assert evts.erg_steps[0].t_s == pytest.approx(90.0)
    assert evts.erg_steps[0].delta_w == pytest.approx(100.0)

    # Coast and sprint detected
    assert len(evts.coasts) >= 1
    assert len(evts.sprints) >= 1
    # Cadence disturbance near t=135 s and gear shift near t=160 s detected
    assert any(d.kind == "cadence_change" and abs(d.t_s - 135.0) <= 6.0 for d in evts.disturbances)
    assert any(d.kind == "gear_shift" and abs(d.t_s - 160.0) <= 6.0 for d in evts.disturbances)
    # Multiple steady intervals detected
    assert len(evts.steady_intervals) >= 2

    m = compute_baseline_metrics(log)
    assert m.n_steady_samples > 100
    # Steady errors are +1 W in 160 W band and +4 W in 260 W band -> both well within +-5 W
    assert m.pct_within_5w is not None and m.pct_within_5w >= 95.0
    assert m.pct_within_10w is not None and m.pct_within_10w >= 98.0
    assert m.steady_bias_pm_target_w is not None
    assert 1.5 <= m.steady_bias_pm_target_w <= 3.5

    # Cross-zone bias spread between 150-199 W (+1 W) and >=250 W (+4 W + ~0.47 W from 3 s disturbance)
    assert m.cross_zone_bias_spread_w is not None
    assert m.cross_zone_bias_spread_w == pytest.approx(3.47, abs=0.25)

    # Step response: T5 settle within ~5..10 s, peak overshoot near 10..15 W (3 s mean)
    assert m.n_steps == 1
    assert m.median_t5_settle_s is not None and 4.0 <= m.median_t5_settle_s <= 10.0
    assert m.median_overshoot_w is not None and 5.0 <= m.median_overshoot_w <= 16.0

    # Servo moves/min > 0
    assert m.servo_moves_per_min is not None and m.servo_moves_per_min > 0.0

    # Fleet aggregation and Markdown/JSON reports
    fleet = aggregate_fleet_baseline([m, m])
    assert fleet.n_rides == 2
    assert fleet.n_erg_rides == 2
    assert fleet.steady_bias_pm_target_w == pytest.approx(m.steady_bias_pm_target_w, abs=0.05)

    md_ride = format_ride_markdown(m)
    assert "Steady 3 s RMSE" in md_ride
    assert "ERG Step Responses" in md_ride

    md_fleet = format_fleet_markdown([m], fleet)
    assert "Fleet Summary (§9 Acceptance Table)" in md_fleet

    payload = metrics_to_dict([m], fleet)
    assert len(payload["rides"]) == 1
    assert payload["fleet"]["n_rides"] == 2


def test_cli_erg_baseline_end_to_end(tmp_path: Path, capsys: pytest.CaptureFixture[str]):
    # Write a minimal ANT+ JSONL file with 60 s of steady ERG riding
    log_path = tmp_path / "ride.jsonl"
    out_md = tmp_path / "report.md"
    out_json = tmp_path / "report.json"

    lines = [
        json.dumps({
            "v": 1, "type": "session", "startedAt": "2026-12-30T12:00:00Z", "startedMs": 1000000,
            "productInfo": {"swRevision": "2.9.6"},
            "fecMagCal": {"gapOffset": 0, "kGap": 1.0, "magnetType": "large"},
        })
    ]
    accum = 0
    for i in range(61):
        t_ms = i * 1000
        # Speed 8.0 m/s = 8000 = 0x1F40
        lines.append(json.dumps({
            "v": 1, "type": "packet", "tsMs": 1000000 + t_ms, "elapsedMs": t_ms,
            "dir": "RX", "ch": 0, "src": "trainer", "page": 16,
            "hex": _hex([0x10, 0x19, i & 0xFF, 0, 0x40, 0x1F, 0xFF, 0x30]),
        }))
        # Extra 0xF1: servo=1200 (0x04B0), target=200 (0x00C8), mode=2 (0x80), pm_connected=True
        lines.append(json.dumps({
            "v": 1, "type": "packet", "tsMs": 1000000 + t_ms, "elapsedMs": t_ms,
            "dir": "RX", "ch": 0, "src": "trainer", "page": 241,
            "hex": _hex([0xF1, 0xB0, 0x04, 0xC8, 0x80, 0, 0, 0x99]),
        }))
        # PM 0x10: 202 W constant (+2 W bias)
        accum = (accum + 202) & 0xFFFF
        lines.append(json.dumps({
            "v": 1, "type": "packet", "tsMs": 1000000 + t_ms, "elapsedMs": t_ms,
            "dir": "RX", "ch": 1, "src": "power_meter", "page": 16,
            "hex": _hex([0x10, i & 0xFF, 0xFF, 90, accum & 0xFF, (accum >> 8) & 0xFF, 202, 0]),
        }))
    log_path.write_text("\n".join(lines) + "\n", encoding="utf-8")

    rc = cli_main(["erg", "baseline", str(log_path), "--out", str(out_md)])
    assert rc == 0
    captured = capsys.readouterr().out
    assert "Phase 20 — A0 Baseline ERG Performance Report" in captured
    assert "+2.00 W" in captured
    assert out_md.exists()

    rc_json = cli_main(["erg", "baseline", str(log_path), "--json", "--out", str(out_json), "--magnet-type", "small"])
    assert rc_json == 0
    parsed = json.loads(capsys.readouterr().out)
    assert parsed["rides"][0]["magnet_type"] == "small"
    assert parsed["rides"][0]["steady_bias_pm_target_w"] == pytest.approx(2.0)
    assert parsed["rides"][0]["steady_rmse_3s_w"] == pytest.approx(2.0)
    assert parsed["rides"][0]["pct_within_5w"] == pytest.approx(100.0)
    assert out_json.exists()

    # Missing file returns exit code 2 cleanly
    rc_missing = cli_main(["erg", "baseline", str(tmp_path / "does_not_exist.jsonl")])
    assert rc_missing == 2
