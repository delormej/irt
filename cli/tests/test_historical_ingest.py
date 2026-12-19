"""Comprehensive unit & integration tests for `historical_ingest.py`."""

from __future__ import annotations

import datetime as dt_mod
import math
import sys
from pathlib import Path

import pytest

np = pytest.importorskip("numpy")

_HISTORICAL_DIR = Path(__file__).resolve().parents[1] / "scripts" / "historical"
if str(_HISTORICAL_DIR) not in sys.path:
    sys.path.insert(0, str(_HISTORICAL_DIR))

from historical_ingest import (
    BenchPhysicsBundle,
    HistoricalIngestError,
    ThermalRecording,
    _parse_timestamps,
    extract_historical_coastdowns,
    extract_historical_stable_windows,
    ingest_historical_corpus,
    load_bench_physics,
    load_historical_csv,
    load_historical_xlsx_ride,
    load_thermal_drum_tire_xlsx,
)
from irt_cli.model import default_research_dir

RESEARCH_DIR = default_research_dir()


# ---------------------------------------------------------------------------
# Unit tests: Timestamp parsing
# ---------------------------------------------------------------------------

def test_timestamps_midnight_wrap_hms():
    raw = ["23:59:58.000", "23:59:59.000", "00:00:00.000", "00:00:01.000"]
    t, ts_ms, syn, bwd, n_bwd = _parse_timestamps(raw)
    assert not syn
    assert not bwd
    assert n_bwd == 0
    np.testing.assert_allclose(t, [0.0, 1.0, 2.0, 3.0], atol=1e-6)
    np.testing.assert_allclose(ts_ms, [0.0, 1000.0, 2000.0, 3000.0], atol=1e-3)


def test_timestamps_hour_wrap_mmss():
    raw = ["59:58.5", "59:59.5", "00:00.5", "00:01.5"]
    t, _, syn, bwd, _ = _parse_timestamps(raw)
    assert not syn
    assert not bwd
    np.testing.assert_allclose(t, [0.0, 1.0, 2.0, 3.0], atol=1e-6)


def test_timestamps_all_zero_synthesizes_1hz():
    raw = ["0:00:00.000", "0:00:00.000", "0:00:00.000", "0:00:00.000"]
    t, _, syn, bwd, _ = _parse_timestamps(raw)
    assert syn
    assert not bwd
    np.testing.assert_allclose(t, [0.0, 1.0, 2.0, 3.0])


def test_timestamps_decimal_minutes():
    raw = ["0", "0.0166667", "0.0333333", "0.05"]
    t, _, syn, bwd, _ = _parse_timestamps(raw)
    assert not syn
    assert not bwd
    np.testing.assert_allclose(t, [0.0, 1.0, 2.0, 3.0], atol=1e-3)


def test_timestamps_iso8601_utc():
    raw = [
        "2014-01-15T02:19:45.000Z",
        "2014-01-15T02:19:46.000Z",
        "2014-01-15T02:19:48.000Z",
    ]
    t, ts_ms, syn, bwd, _ = _parse_timestamps(raw)
    assert not syn
    assert not bwd
    np.testing.assert_allclose(t, [0.0, 1.0, 3.0], atol=1e-6)
    assert ts_ms[0] > 1.3e12  # real epoch ms in 2014


def test_timestamps_excel_serial_and_time():
    # Excel serial fraction of day (1s = 1/86400)
    raw_serial = [0.5, 0.5 + 1 / 86400.0, 0.5 + 2 / 86400.0]
    t, _, syn, bwd, _ = _parse_timestamps(raw_serial, is_excel=True)
    assert not syn
    assert not bwd
    np.testing.assert_allclose(t, [0.0, 1.0, 2.0], atol=1e-4)

    # Python datetime.time with midnight wrap
    raw_time = [dt_mod.time(23, 59, 59), dt_mod.time(0, 0, 0), dt_mod.time(0, 0, 1)]
    t2, _, syn2, bwd2, _ = _parse_timestamps(raw_time, is_excel=True)
    assert not syn2
    assert not bwd2
    np.testing.assert_allclose(t2, [0.0, 1.0, 2.0], atol=1e-6)


def test_timestamps_backward_jump_detected():
    raw = ["10:00:00.000", "10:00:01.000", "10:00:02.000", "09:59:55.000", "09:59:56.000"]
    _, _, syn, bwd, n_bwd = _parse_timestamps(raw)
    assert not syn
    assert bwd
    assert n_bwd == 1


# ---------------------------------------------------------------------------
# Unit tests: Synthetic CSV schemas, footers, glitches, rejections
# ---------------------------------------------------------------------------

def test_synthetic_csv_quoted_multikv_footer_and_glitch_masks(tmp_path: Path):
    csv_file = tmp_path / "180lb_large_mag_test.csv"
    lines = [
        "event_time, ref_speed_mph, emotion_speed_mps, emotion_speed_mph, emotion_power, quarq_power, calc_power, servo_pos, flywheel, temperature, ref_torque, ref_wheel_rev",
        # emotion_speed_mps is all-zero -> must fall back to emotion_speed_mph * 0.44704
        "10:00:00.000, 0, 0, 15.0, 150, 160, 0, 2000, 100, 25, 0, 0",
        "10:00:01.000, 0, 0, 15.0, 150, 9001, 0, 8192, 110, 255, 0, 0",  # PM spike, bad servo, temp=255
        "10:00:02.000, 0, 0, 75.0, 150, -50, 0, 100, 120, 0, 0, 0",       # speed>27m/s, neg PM, low servo, temp=0
        "10:00:03.000, 0, 0, INF, 150, #VALUE!, 0, 1200, 130, 28, 0, 0",  # INF / #VALUE!
        '"FirmwareRev","0.9.9"',
        '"ServoOffset","150"',
        '"Description","Test ride","TotalWeight","175.4","TirePressure","100psi"',
    ]
    csv_file.write_text("\n".join(lines), encoding="utf-8")

    sess = load_historical_csv(csv_file)
    assert sess.raw_meta["source_format"] == "IRT_V2_12COL"
    assert sess.raw_meta["speed_source"] == "emotion_speed_mph"
    assert sess.raw_meta["magnet_type"] == "big"
    assert not sess.raw_meta["is_kurt_rig"]

    # Row 0 valid
    assert math.isclose(sess.speed_mps[0], 15.0 * 0.44704, rel_tol=1e-5)
    assert sess.pm_watts[0] == 160.0
    assert sess.servo[0] == 2000.0
    assert sess.pcb_temp_c[0] == 25.0

    # Row 1 glitches masked
    assert np.isnan(sess.pm_watts[1])
    assert np.isnan(sess.servo[1])
    assert np.isnan(sess.pcb_temp_c[1])

    # Row 2 glitches masked
    assert np.isnan(sess.speed_mps[2])
    assert np.isnan(sess.pm_watts[2])
    assert np.isnan(sess.servo[2])
    assert np.isnan(sess.pcb_temp_c[2])

    # Row 3 INF / #VALUE! masked, valid servo/temp preserved
    assert np.isnan(sess.speed_mps[3])
    assert np.isnan(sess.pm_watts[3])
    assert sess.servo[3] == 1200.0
    assert sess.pcb_temp_c[3] == 28.0

    # Footer mapped into fec_settings and raw_meta
    assert sess.fec_settings["firmwareRev"] == "0.9.9"
    assert sess.fec_settings["servoOffset"] == 150.0
    assert sess.fec_settings["weightLb"] == 175.4
    assert sess.fec_settings["tirePressure"] == "100psi"
    assert sess.raw_meta["footer_meta"]["Description"] == "Test ride"


def test_synthetic_csv_backward_jump_sorted(tmp_path: Path):
    csv_file = tmp_path / "backward.csv"
    lines = [
        "event_time, bike_speed_mps, emotion_speed_mps, emotion_speed_mph, emotion_power, quarq_power, calc_power, servo_pos, flywheel, temperature",
        "10:00:05.000, 0, 8.0, 0, 150, 155, 0, 1200, 100, 26",
        "10:00:06.000, 0, 8.1, 0, 150, 156, 0, 1200, 110, 26",
        "10:00:01.000, 0, 7.0, 0, 130, 135, 0, 2000, 50, 25",
        "10:00:02.000, 0, 7.1, 0, 130, 136, 0, 2000, 60, 25",
    ]
    csv_file.write_text("\n".join(lines), encoding="utf-8")
    sess = load_historical_csv(csv_file)
    assert sess.raw_meta["had_backward_jumps"] is True
    assert np.all(np.diff(sess.t) >= 0)
    np.testing.assert_allclose(sess.t, [0.0, 1.0, 4.0, 5.0])
    np.testing.assert_allclose(sess.speed_mps, [7.0, 7.1, 8.0, 8.1])


def test_synthetic_reject_non_timeseries_csv(tmp_path: Path):
    pivot = tmp_path / "pivot.csv"
    pivot.write_text("Row Labels,Average of quarq_power\n10,120\nGrand Total,120\n", encoding="utf-8")
    with pytest.raises(HistoricalIngestError):
        load_historical_csv(pivot)

    servo_tbl = tmp_path / "Servo_Pos.csv"
    servo_tbl.write_text("7,2100\n7,1500\n7,825\n", encoding="utf-8")
    with pytest.raises(HistoricalIngestError):
        load_historical_csv(servo_tbl)

    reg_tbl = tmp_path / "reg.csv"
    reg_tbl.write_text("Slope,Intercept\n23.5,-30.1\n", encoding="utf-8")
    with pytest.raises(HistoricalIngestError):
        load_historical_csv(reg_tbl)


# ---------------------------------------------------------------------------
# Integration tests against real `research/` CSV schema families
# ---------------------------------------------------------------------------

@pytest.mark.skipif(not RESEARCH_DIR.exists(), reason="research/ corpus not present")
def test_real_csv_all_schema_families():
    # 1. IRT_V2_12COL with || SUMMARY_INFO || footer
    s1 = load_historical_csv(RESEARCH_DIR / "Ride Logs/Jason/irt_1.2.5379_20141007-172054-4.csv")
    assert s1.raw_meta["source_format"] == "IRT_V2_12COL"
    assert s1.raw_meta["tier"] == "GOLD"
    assert s1.fec_settings["firmwareRev"] == "0.9.6"
    assert s1.fec_settings["weightLb"] == 178.0

    # 2. IRT_V2_12COL with multi-KV QUOTED_KV footer
    s2 = load_historical_csv(RESEARCH_DIR / "Ride Logs/Jason/irt_1.2.3_20141113-163058-8.csv")
    assert s2.fec_settings["firmwareRev"] == "0.9.9"
    assert s2.fec_settings["servoOffset"] == 150.0
    assert s2.fec_settings["weightLb"] == 175.4

    # 3. IRT_V1_10COL with # comments
    s3 = load_historical_csv(RESEARCH_DIR / "TR Testing/results/20140617/spindown_1.csv")
    assert s3.raw_meta["source_format"] == "IRT_V1_10COL"
    assert s3.raw_meta["tier"] == "SILVER"
    assert len(s3.t) >= 490

    # 4. IRT_V1_10COL with ANT+ PM spike > 2500 W masked
    s4 = load_historical_csv(RESEARCH_DIR / "TR Testing/results/20140617/log-20140617-155934-7.csv")
    assert float(np.nanmax(s4.pm_watts)) <= 2500.0

    # 5. IRT_V2_12COL_WITH_TITLE
    s5 = load_historical_csv(RESEARCH_DIR / "Ride Logs/20140624-speed-mag-test.csv")
    assert s5.raw_meta["source_format"] == "IRT_V2_12COL_WITH_TITLE"
    assert s5.raw_meta["tier"] == "GOLD"
    assert s5.raw_meta["temp_delta_c"] >= 2.0

    # 6. IRT_V2_13COL_CORRECTED_SPEED (all-zero timestamps -> 1 Hz synthesized)
    s6 = load_historical_csv(RESEARCH_DIR / "Ride Logs/Jason/irt_1.0.0_20141014-181814-5.csv")
    assert s6.raw_meta["source_format"] == "IRT_V2_13COL_CORRECTED_SPEED"
    assert s6.raw_meta["synthesized_1hz"] is True
    assert s6.raw_meta["speed_source"] == "corrected speed"
    assert s6.raw_meta["tier"] == "GOLD"

    # 7. IRT_TRUNCATED_8COL (decimal minutes)
    s7 = load_historical_csv(RESEARCH_DIR / "Ride Logs/Will/20141008_will_wong_fixed.csv")
    assert s7.raw_meta["source_format"] == "IRT_TRUNCATED_8COL"
    assert s7.t[-1] > 3500.0  # ~68.6 min * 60 ~ 4119 s

    # 8. IRT_V2_12COL_TRAILING_COMMAS
    s8 = load_historical_csv(RESEARCH_DIR / "Ride Logs/Payton/log-20140708.csv")
    assert s8.raw_meta["source_format"] == "IRT_V2_12COL_TRAILING_COMMAS"
    assert s8.raw_meta["tier"] == "GOLD"

    # 9. GARMIN_TCX_4COL & trailing commas
    s9 = load_historical_csv(RESEARCH_DIR / "Ride Logs/Jonathan Rosenberg/activity_612219153-kelowna.csv")
    assert s9.raw_meta["source_format"] == "GARMIN_TCX_4COL_TRAILING_COMMAS"
    assert s9.raw_meta["tier"] == "SILVER"

    # 10. TRAINERROAD_EXPORT
    s10 = load_historical_csv(RESEARCH_DIR / "TR Testing/reid-6-23-2014/mount-hope-1013736.csv")
    assert s10.raw_meta["source_format"] == "TRAINERROAD_EXPORT"
    assert s10.raw_meta["tier"] == "SILVER"
    assert s10.raw_meta["valid_pm_samples"] > 4000

    # 11. Kurt rig flagged separately with non-standard servo preserved
    s_kurt = load_historical_csv(RESEARCH_DIR / "Kurt/irt_1.2.3_20141106-092002-6.csv")
    assert s_kurt.raw_meta["is_kurt_rig"] is True
    assert s_kurt.raw_meta["distinct_servos"] >= 10


# ---------------------------------------------------------------------------
# Integration tests: Excel ride logs, Thermal, Bench Physics
# ---------------------------------------------------------------------------

@pytest.mark.skipif(not RESEARCH_DIR.exists(), reason="research/ corpus not present")
def test_real_excel_ride_logs_and_traps():
    # Trap 1: 180lb_small_mag_after_zeroing_no_mag.xlsx (1482 rows, overflow row masked)
    s1 = load_historical_xlsx_ride(
        RESEARCH_DIR / "TR Testing/results/180lb_small_mag_after_zeroing_no_mag.xlsx",
        "180lb_small_mag_after_zeroing_n",
    )
    assert len(s1.t) == 1482
    assert float(np.nanmax(s1.pm_watts)) <= 2500.0
    assert float(np.nanmax(s1.pcb_temp_c)) < 250.0

    # Trap 2: log-20140707-194705-6.xlsx (1492 rows)
    s2 = load_historical_xlsx_ride(
        RESEARCH_DIR / "Ride Logs/log-20140707-194705-6.xlsx",
        "log-20140707-194705-6",
    )
    assert len(s2.t) == 1492
    assert s2.raw_meta["tier"] == "GOLD"

    # Trap 3: tim_SP Level 0.xlsx (970 rows)
    s3 = load_historical_xlsx_ride(
        RESEARCH_DIR / "Ride Logs/tim_SP Level 0.xlsx",
        "activity_430226859",
        extra_meta={"default_servo": 2107.0},
    )
    assert len(s3.t) == 970
    assert s3.raw_meta["valid_pm_samples"] >= 900

    # Thermal-drift Excel log: 2014-07-03 Testing New Model - off by 30 watts.xlsx
    s4 = load_historical_xlsx_ride(
        RESEARCH_DIR / "Ride Logs/2014-07-03 Testing New Model - off by 30 watts.xlsx",
        "log-20140703-210823-5",
    )
    assert len(s4.t) == 2181
    assert s4.raw_meta["temp_delta_c"] >= 7.0
    assert s4.raw_meta["distinct_servos"] >= 50

    # Legacy mag_level mapping + bike_speed_mps coverage selection
    s5 = load_historical_xlsx_ride(
        RESEARCH_DIR / "Ride Logs/20140106-ridelog.xlsx",
        "20140106-ridelog",
        extra_meta={"mag_level_sheet": "Sheet2"},
    )
    assert s5.raw_meta["speed_source"] == "bike_speed_mps"
    assert s5.raw_meta["distinct_servos"] == 10
    assert s5.raw_meta["valid_pm_samples"] > 4000

    # ANT+ spikes masked in payton-20140814-Calibration Data.xlsx
    s6 = load_historical_xlsx_ride(
        RESEARCH_DIR / "Ride Logs/Payton/payton-20140814-Calibration Data.xlsx",
        "raw",
    )
    assert float(np.nanmin(s6.pm_watts)) >= 0.0
    assert float(np.nanmax(s6.pm_watts)) <= 2500.0


@pytest.mark.skipif(not RESEARCH_DIR.exists(), reason="research/ corpus not present")
def test_load_thermal_drum_tire_xlsx():
    tr = load_thermal_drum_tire_xlsx(RESEARCH_DIR / "Tire Drum Temp Recordings.xlsx")
    assert isinstance(tr, ThermalRecording)
    assert tr.date == "2014-10-22"
    assert len(tr.elapsed_min) == 21
    assert tr.elapsed_min[0] == 0.0
    assert tr.elapsed_min[-1] == 51.0
    assert math.isclose(tr.ambient_temp_c, (65.0 - 32.0) * 5.0 / 9.0, abs_tol=1e-4)
    assert math.isclose(tr.rider_weight_kg, 173.9 * 0.45359237, abs_tol=1e-3)
    # 70.2 F -> 21.222 C; 67.7 F -> 19.833 C
    assert math.isclose(tr.drum_temp_c[0], (70.2 - 32.0) * 5.0 / 9.0, abs_tol=1e-4)
    assert math.isclose(tr.tire_temp_c[0], (67.7 - 32.0) * 5.0 / 9.0, abs_tol=1e-4)
    assert any(n and "19.5mph" in n for n in tr.notes)
    assert any(n and "Level 1" in n for n in tr.notes)


@pytest.mark.skipif(not RESEARCH_DIR.exists(), reason="research/ corpus not present")
def test_load_bench_physics():
    bp = load_bench_physics(RESEARCH_DIR)
    assert isinstance(bp, BenchPhysicsBundle)

    # Outrunner: 11 measured rows (R7..R17), extrapolated R18 excluded
    assert len(bp.outrunner_points) == 11
    assert all(p.volts == 25.0 for p in bp.outrunner_points)
    assert max(p.power_w for p in bp.outrunner_points) == pytest.approx(242.5, abs=0.1)

    # Torque balance: 3 speeds x 3 mag levels = 9 points
    assert len(bp.torque_balance_points) == 9
    p_10_m3 = next(p for p in bp.torque_balance_points if p.speed_mph == 10.0 and p.mag_level == 3)
    assert p_10_m3.torque_in_lb == pytest.approx(6.5)
    assert p_10_m3.torque_nm == pytest.approx(6.5 * 0.112984829, rel=1e-5)
    assert 75.0 < p_10_m3.power_w < 85.0  # ~79.3 W at drum

    # Visual matrices
    assert bp.visual_big_mag.magnet_type == "big"
    assert bp.visual_big_mag.rider_weight_lb == 220.0
    assert len(bp.visual_big_mag.servos) == 17
    assert len(bp.visual_big_mag.speeds_mph) == 5
    assert len(bp.visual_big_mag.points) == 62

    assert bp.visual_small_mag.magnet_type == "small"
    assert len(bp.visual_small_mag.servos) == 13
    assert len(bp.visual_small_mag.points) == 41

    # Geometry constants from Crr Calcs (v4.2).xlsx
    g = bp.geometry
    assert g.jm_measured == pytest.approx(0.0154, abs=1e-6)
    assert g.jm_apparent == pytest.approx(0.018547, abs=1e-5)
    assert g.m_eff_kg == pytest.approx(79.124, abs=0.05)
    assert g.drum_circumference_m == pytest.approx(0.26, abs=1e-4)
    assert g.flywheel_circumference_m == pytest.approx(0.40, abs=1e-4)
    assert g.wheel_circumference_m == pytest.approx(2.107, abs=1e-4)


# ---------------------------------------------------------------------------
# Integration test: 1 Hz extraction & full corpus ingestion
# ---------------------------------------------------------------------------

@pytest.mark.skipif(not RESEARCH_DIR.exists(), reason="research/ corpus not present")
def test_1hz_window_and_coastdown_extraction():
    s = load_historical_csv(RESEARCH_DIR / "TR Testing/results/20140618/180lb_large_mag_range_adjust_speed.csv")
    wins = extract_historical_stable_windows(s)
    cds = extract_historical_coastdowns(s)
    assert len(wins) > 100
    assert len(cds) >= 4
    assert all(w.n_samples >= 4 for w in wins)
    assert all(cd.v_start_mph > cd.v_end_mph for cd in cds)


@pytest.mark.skipif(not RESEARCH_DIR.exists(), reason="research/ corpus not present")
def test_full_corpus_ingestion():
    corpus = ingest_historical_corpus(RESEARCH_DIR)
    st = corpus.stats
    assert st["total_emotion_sessions"] >= 95
    assert st["gold_sessions"] >= 45
    assert st["kurt_sessions"] == 1
    assert st["skipped_duplicates"] == 6
    assert st["skipped_superseded"] == 3
    assert st["total_stable_windows"] > 30000
    assert st["total_coastdowns"] > 100
    assert st["thermal_drift_sessions"] >= 15
    assert st["bench_total_points"] == 123
    assert corpus.thermal_recording is not None
    assert corpus.bench_physics is not None
    # No REJECT sessions or Kurt sessions inside corpus.sessions
    assert all(s.raw_meta["tier"] in ("GOLD", "SILVER") for s in corpus.sessions)
    assert all(not s.raw_meta["is_kurt_rig"] for s in corpus.sessions)
