"""Historical data ingestion for the Inside Ride e-Motion `research/` corpus.

Loads all valid historical CSV ride logs, unique Excel ride logs (including the
3 truncated-CSV supersets), the direct drum/tire thermal recording, and pure
bench physics datasets into `ingest.SessionData` and companion dataclasses.
"""

from __future__ import annotations

import csv
import datetime as dt_mod
import hashlib
import json
import math
import re
import sys
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

import numpy as np

# Support importing from installed `irt_cli.model` or running directly from `cli/scripts/historical/`.
try:
    from irt_cli.model import default_output_dir, default_research_dir
    from irt_cli.model.ingest import (
        MPH_TO_MPS,
        MPS_TO_MPH,
        CoastdownSegment,
        SessionData,
        StableWindow,
        _clean_speed_dropouts,
        dedup_speed_updates,
    )
except ImportError:
    _cli_src = Path(__file__).resolve().parents[2] / "src"
    if str(_cli_src) not in sys.path:
        sys.path.insert(0, str(_cli_src))
    from irt_cli.model import default_output_dir, default_research_dir
    from irt_cli.model.ingest import (  # type: ignore[no-redef]
        MPH_TO_MPS,
        MPS_TO_MPH,
        CoastdownSegment,
        SessionData,
        StableWindow,
        _clean_speed_dropouts,
        dedup_speed_updates,
    )

IN_LB_TO_NM = 0.112984829
LB_TO_KG = 0.45359237
KMH_TO_MPS = 1.0 / 3.6
DEFAULT_DRUM_CIRCUMFERENCE_M = 0.26
DEFAULT_DRUM_RADIUS_M = DEFAULT_DRUM_CIRCUMFERENCE_M / (2.0 * math.pi)

# Glitch mask thresholds (documented in research/audit_csv_report.md & audit_excel_report.md)
SERVO_MIN_VALID = 600.0
SERVO_MAX_VALID = 2200.0
TEMP_MIN_VALID = 0.0    # strictly greater than 0
TEMP_MAX_VALID = 250.0  # strictly less than 250 (255 is sentinel)
PM_MIN_VALID = 0.0
PM_MAX_VALID = 2500.0
SPEED_MIN_VALID = 0.0
SPEED_MAX_VALID = 27.0  # ~60.4 mph

NON_NUMERIC_TOKENS = frozenset({
    "", "inf", "-inf", "+inf", "infinity", "-infinity",
    "nan", "none", "null", "#value!", "#ref!", "#div/0!", "#n/a", "#name?", "#num!",
})

# Curated unique Excel ride logs (not duplicated in CSV, or superseding truncated CSVs).
# Tuple: (relative_path, sheet_name, extra_metadata)
UNIQUE_EXCEL_RIDE_SPECS: List[Tuple[str, str, Dict[str, Any]]] = [
    # 3 truncated-CSV traps (MUST prefer .xlsx over .csv)
    (
        "TR Testing/results/180lb_small_mag_after_zeroing_no_mag.xlsx",
        "180lb_small_mag_after_zeroing_n",
        {"supersedes_csv": "TR Testing/results/180lb_small_mag_after_zeroing_no_mag.csv", "rider_weight_lb": 180.0},
    ),
    (
        "Ride Logs/log-20140707-194705-6.xlsx",
        "log-20140707-194705-6",
        {"supersedes_csv": "Ride Logs/log-20140707-194705-6.csv"},
    ),
    (
        "Ride Logs/tim_SP Level 0.xlsx",
        "activity_430226859",
        {"supersedes_csv": "Ride Logs/SP Level 0.csv", "default_servo": 2107.0, "rider_weight_lb": 180.0},
    ),
    # Unique Excel-only 1 Hz ride logs
    ("Ride Logs/2014-07-09-Power Data.xlsx", "raw", {"rider_weight_lb": 180.0}),
    ("Ride Logs/2014-07-03 Testing New Model - off by 30 watts.xlsx", "log-20140703-210823-5", {}),
    ("Ride Logs/2014-07-01 Modeling Power Curve.xlsx", "log-20140701-144957-2", {}),
    ("Backup/20140520_OneDrive_backup/Rides/2014-04-24-log.xlsx", "log", {}),
    ("Ride Logs/20140106-ridelog.xlsx", "20140106-ridelog", {"mag_level_sheet": "Sheet2"}),
    ("Ride Logs/20140107-ridelog.xlsx", "log", {"rider_weight_lb": 176.0, "mag_level_map": {0: 2107.0}}),
    (
        "Ride Logs/20140108-new-servo-123pos-ridelog.xlsx",
        "20140108_log",
        {"rider_weight_lb": 176.0, "magnet_type": "big", "mag_level_map": {0: 2107.0, 1: 1300.0, 2: 1000.0, 3: 700.0}},
    ),
    (
        "Ride Logs/20140108-new-servo-123pos-ridelog.xlsx",
        "20140107_208lbs_log",
        {"rider_weight_lb": 208.0, "magnet_type": "big", "mag_level_map": {0: 2107.0}},
    ),
    ("Ride Logs/20140319-ridelog.xlsx", "20140319-ridelog", {"rider_weight_lb": 180.2}),
    ("Ride Logs/Payton/payton-20140814-Calibration Data.xlsx", "raw", {"rider_weight_lb": 163.7}),
    ("Ride Logs/2014-07-08 Payton power data.xlsx", "raw", {"rider_weight_lb": 163.7}),
    ("Ride Logs/weber-reid-Calibration Data.xlsx", "raw", {"rider_weight_lb": 188.7}),
    ("Ride Logs/log-20140707-205531-2.xlsx", "log-20140707-205531-2", {}),
]

# Truncated CSVs superseded by their richer .xlsx twins
SUPERSEDED_CSV_RELPATHS = frozenset({
    "TR Testing/results/180lb_small_mag_after_zeroing_no_mag.csv",
    "Ride Logs/log-20140707-194705-6.csv",
    "Ride Logs/SP Level 0.csv",
})


class HistoricalIngestError(ValueError):
    """Raised when a historical file cannot be parsed as a valid timeseries/dataset."""


@dataclass
class ThermalRecording:
    source_path: str
    date: Optional[str]
    elapsed_min: np.ndarray
    drum_temp_c: np.ndarray
    tire_temp_c: np.ndarray
    ambient_temp_c: float
    rider_weight_kg: float
    notes: List[Optional[str]]


@dataclass
class OutrunnerBenchPoint:
    photo_hz: float
    volts: float
    amps: float
    flywheel_speed_mps: float
    roller_speed_mph: float
    roller_speed_mps: float
    power_w: float
    mag_level: int
    delta_power_w: Optional[float]


@dataclass
class TorqueBalancePoint:
    speed_mph: float
    speed_mps: float
    mag_level: int
    torque_in_lb: float
    torque_nm: float
    power_w: float


@dataclass
class VisualMatrix:
    magnet_type: str
    rider_weight_lb: float
    servos: np.ndarray
    speeds_mph: np.ndarray
    watts: np.ndarray  # shape (len(servos), len(speeds_mph))
    points: List[Tuple[int, float, float]]  # (servo, speed_mph, watts)


@dataclass
class GeometryConstants:
    jm_measured: float
    jm_apparent: float
    m_eff_kg: float
    rider_weight_kg: float
    flywheel_mass_kg: float
    flywheel_circumference_m: float
    flywheel_dist_per_rev_m: float
    flywheel_wheel_ratio: float
    wheel_mass_kg: float
    wheel_circumference_m: float
    drum_circumference_m: float
    drum_radius_m: float
    rear_drum_separation_m: float
    gravity_mps2: float


@dataclass
class BenchPhysicsBundle:
    outrunner_points: List[OutrunnerBenchPoint]
    torque_balance_points: List[TorqueBalancePoint]
    visual_big_mag: VisualMatrix
    visual_small_mag: VisualMatrix
    geometry: GeometryConstants


@dataclass
class HistoricalCorpus:
    research_dir: str
    sessions: List[SessionData] = field(default_factory=list)
    kurt_sessions: List[SessionData] = field(default_factory=list)
    thermal_drift_sessions: List[SessionData] = field(default_factory=list)
    stable_windows: List[StableWindow] = field(default_factory=list)
    coastdowns: List[CoastdownSegment] = field(default_factory=list)
    thermal_recording: Optional[ThermalRecording] = None
    bench_physics: Optional[BenchPhysicsBundle] = None
    skipped_duplicates: List[str] = field(default_factory=list)
    skipped_superseded: List[str] = field(default_factory=list)
    rejected_files: List[Tuple[str, str]] = field(default_factory=list)
    stats: Dict[str, Any] = field(default_factory=dict)


# ---------------------------------------------------------------------------
# Generic parsing helpers
# ---------------------------------------------------------------------------

def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _parse_float(val: Any) -> float:
    """Safely parse numeric value or string token into float (or np.nan)."""
    if val is None:
        return np.nan
    if isinstance(val, (int, float, np.integer, np.floating)):
        fval = float(val)
        return fval if math.isfinite(fval) else np.nan
    s = str(val).strip()
    if s.lower() in NON_NUMERIC_TOKENS:
        return np.nan
    try:
        fval = float(s)
        return fval if math.isfinite(fval) else np.nan
    except ValueError:
        return np.nan


def _f_to_c(temp_f: float) -> float:
    return (temp_f - 32.0) * (5.0 / 9.0)


def _infer_rider(path: Path) -> str:
    """Infer rider name from directory hierarchy or filename."""
    parts = [p for p in path.parts]
    lower_parts = [p.lower() for p in parts]
    if "ride logs" in lower_parts:
        idx = lower_parts.index("ride logs")
        if idx + 1 < len(parts) - 1:
            sub = parts[idx + 1]
            if idx + 2 < len(parts) - 1 and sub.lower() == "eric saltzman":
                return f"{sub}/{parts[idx + 2]}"
            return sub
    if "kurt" in lower_parts:
        return "Kurt"
    if "tr testing" in lower_parts:
        return "TR Testing"
    stem = path.stem.lower()
    for name in ("payton", "jason", "reid", "jose", "will", "tariq", "tim", "leejonathan"):
        if name in stem:
            return name.capitalize()
    return "unknown"


def _infer_magnet_type(path: Path, explicit: Optional[str] = None) -> str:
    """Infer magnet type ('big', 'small', or 'unknown') from path/filename."""
    if explicit in ("big", "small", "unknown"):
        return explicit
    s = str(path).lower()
    if any(tok in s for tok in ("large_mag", "large mag", "big_mag", "big mag")):
        return "big"
    if any(tok in s for tok in ("small_mag", "small mag", "smallmag")):
        return "small"
    return "unknown"


def _is_kurt_path(path: Path) -> bool:
    return any("kurt" in p.lower() for p in path.parts)


def _parse_single_timestamp(raw: Any) -> Tuple[Optional[float], str]:
    """Parse a single timestamp cell into (seconds, kind).

    Kinds: 'hms', 'ms', 'iso', 'num', 'excel_time', 'zero', 'invalid'
    """
    if raw is None:
        return None, "invalid"

    if isinstance(raw, dt_mod.datetime):
        return raw.timestamp(), "iso"

    if isinstance(raw, dt_mod.time):
        secs = raw.hour * 3600.0 + raw.minute * 60.0 + raw.second + raw.microsecond / 1e6
        if secs == 0.0:
            return 0.0, "zero"
        return secs, "excel_time"

    if isinstance(raw, (int, float, np.integer, np.floating)):
        val = float(raw)
        if not math.isfinite(val):
            return None, "invalid"
        if val == 0.0:
            return 0.0, "zero"
        return val, "num"

    s = str(raw).strip()
    if not s or s.lower() in NON_NUMERIC_TOKENS:
        return None, "invalid"

    # ISO-8601 (e.g. 2014-01-15T02:19:45.000Z)
    if "T" in s and ("-" in s):
        iso_s = s[:-1] + "+00:00" if s.endswith("Z") else s
        try:
            parsed = dt_mod.datetime.fromisoformat(iso_s)
            return parsed.timestamp(), "iso"
        except ValueError:
            pass

    # HH:MM:SS.fff or MM:SS.s
    if ":" in s:
        parts = s.split(":")
        try:
            if len(parts) == 3:
                h, m, sec = float(parts[0]), float(parts[1]), float(parts[2])
                total = h * 3600.0 + m * 60.0 + sec
                return total, ("zero" if total == 0.0 else "hms")
            if len(parts) == 2:
                m, sec = float(parts[0]), float(parts[1])
                total = m * 60.0 + sec
                return total, ("zero" if total == 0.0 else "ms")
        except ValueError:
            return None, "invalid"

    # Plain numeric string (decimal minutes or integer ticks)
    try:
        val = float(s)
        if not math.isfinite(val):
            return None, "invalid"
        return val, ("zero" if val == 0.0 else "num")
    except ValueError:
        return None, "invalid"


def _parse_timestamps(
    raw_values: Sequence[Any],
    *,
    is_excel: bool = False,
    force_ticks_seconds: bool = False,
) -> Tuple[np.ndarray, np.ndarray, bool, bool, int]:
    """Parse a sequence of timestamps into (t_rel_s, ts_ms, synthesized_1hz, had_backward_jumps, n_backward_jumps).

    Handles:
    - All-zero timestamps -> uniform 1.0 Hz grid
    - HH:MM:SS.fff midnight wraps (+86400s)
    - MM:SS.s Excel hour wraps (+3600s)
    - ISO-8601 UTC (preserves real epoch ms in ts_ms)
    - Decimal minutes (~1/60 min step -> * 60)
    - Excel serial day fractions (0 < val < 1 -> * 86400)
    - Backward jumps detection
    """
    n = len(raw_values)
    if n == 0:
        return np.array([], dtype=float), np.array([], dtype=float), False, False, 0

    parsed_vals = np.full(n, np.nan, dtype=float)
    kinds: List[str] = []
    for i, rv in enumerate(raw_values):
        val, kind = _parse_single_timestamp(rv)
        if val is not None:
            parsed_vals[i] = val
        kinds.append(kind)

    non_zero_kinds = [k for k in kinds if k not in ("zero", "invalid")]
    valid_mask = np.isfinite(parsed_vals)

    # All-zero or all-invalid -> synthesize 1.0 Hz grid
    if not non_zero_kinds or not np.any(valid_mask) or np.nanmax(np.abs(parsed_vals)) == 0.0:
        t_syn = np.arange(n, dtype=float)
        return t_syn, t_syn * 1000.0, True, False, 0

    # Determine dominant non-zero timestamp kind
    kind_counts: Dict[str, int] = {}
    for k in non_zero_kinds:
        kind_counts[k] = kind_counts.get(k, 0) + 1
    dom_kind = max(kind_counts, key=kind_counts.get)  # type: ignore[arg-type]

    # Convert numeric representations if needed
    vals = parsed_vals.copy()
    if dom_kind == "num" and not force_ticks_seconds:
        finite = vals[valid_mask]
        diffs = np.diff(finite)
        pos_diffs = diffs[diffs > 0]
        med_diff = float(np.median(pos_diffs)) if len(pos_diffs) > 0 else 1.0
        if is_excel and np.nanmax(finite) <= 2.0 and med_diff < 1e-3:
            # Excel serial day fraction (1s = 1/86400 ~ 1.157e-5)
            vals = vals * 86400.0
            dom_kind = "excel_time"
        elif 0.005 <= med_diff <= 0.05:
            # Decimal minutes (1s = 1/60 ~ 0.01667 min)
            vals = vals * 60.0

    # Fill isolated NaN timestamps via linear interpolation over index
    if not np.all(np.isfinite(vals)):
        idx = np.arange(n, dtype=float)
        good = np.isfinite(vals)
        vals = np.interp(idx, idx[good], vals[good])

    # Unwrap legitimate midnight (86400s) or hour (3600s) wraps
    unwrapped = vals.copy()
    wrap_period: Optional[float] = None
    wrap_thresh: float = 0.0
    if dom_kind in ("hms", "excel_time"):
        wrap_period = 86400.0
        wrap_thresh = 43200.0
    elif dom_kind == "ms":
        wrap_period = 3600.0
        wrap_thresh = 1800.0

    offset = 0.0
    n_backward = 0
    for i in range(1, n):
        delta = (vals[i] + offset) - unwrapped[i - 1]
        if wrap_period is not None and delta < -wrap_thresh:
            offset += wrap_period
            delta = (vals[i] + offset) - unwrapped[i - 1]
        elif delta < -1e-6:
            n_backward += 1
        unwrapped[i] = vals[i] + offset

    t_rel = unwrapped - unwrapped[0]
    if dom_kind == "iso":
        ts_ms = unwrapped * 1000.0
    else:
        ts_ms = t_rel * 1000.0

    return t_rel, ts_ms, False, (n_backward > 0), n_backward


def _select_best_speed_mps(
    cols: Dict[str, np.ndarray],
) -> Tuple[np.ndarray, str]:
    """Select best speed channel in m/s using priority + coverage check.

    Prevents a sparse/buggy higher-priority channel (e.g. `emotion_speed_mps` with
    only 581 valid points vs `bike_speed_mps` with 4403 points) from shadowing a
    complete channel.
    """
    candidates: List[Tuple[str, float]] = [
        ("corrected speed", MPH_TO_MPS),
        ("emotion_speed_mps", 1.0),
        ("emotion_speed_mph", MPH_TO_MPS),
        ("bike_speed_mps", 1.0),
        ("ref_speed_mph", MPH_TO_MPS),
        ("speed", 1.0),
        ("kmh", KMH_TO_MPS),
        ("mph", MPH_TO_MPS),
        ("speed_mph", MPH_TO_MPS),
    ]
    n = 0
    for arr in cols.values():
        n = len(arr)
        break

    scored: List[Tuple[str, np.ndarray, int]] = []
    for key, scale in candidates:
        if key in cols:
            arr = cols[key] * scale
            active_cnt = int(
                np.sum(np.isfinite(arr) & (arr > 0.5) & (arr <= SPEED_MAX_VALID))
            )
            if active_cnt > 0:
                scored.append((key, arr, active_cnt))

    if not scored:
        return np.zeros(n, dtype=float), "none"

    max_active = max(cnt for _, _, cnt in scored)
    min_required = int(0.85 * max_active)
    for key, arr, cnt in scored:
        if cnt >= min_required:
            return arr, key

    # Fallback to the channel with the most active points
    best_key, best_arr, _ = max(scored, key=lambda x: x[2])
    return best_arr, best_key


def _apply_glitch_filters(
    speed_mps: np.ndarray,
    servo: np.ndarray,
    pm_watts: np.ndarray,
    pcb_temp_c: np.ndarray,
    *,
    is_kurt_rig: bool,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, int]:
    """Apply uniform physical sanity masks and dropout cleaning."""
    spd = speed_mps.astype(float, copy=True)
    srv = servo.astype(float, copy=True)
    pm = pm_watts.astype(float, copy=True)
    tmp = pcb_temp_c.astype(float, copy=True)

    # Speed mask: [0, 27.0] m/s (~60.4 mph)
    spd[(spd < SPEED_MIN_VALID) | (spd > SPEED_MAX_VALID)] = np.nan

    # Clean isolated 0.0 m/s dropouts on finite speed values
    t_dummy = np.arange(len(spd), dtype=float)
    spd, n_dropouts = _clean_speed_dropouts(t_dummy, spd)

    # Servo mask: [600, 2200] for e-Motion rollers; Kurt rig keeps positive values
    if is_kurt_rig:
        srv[srv <= 0] = np.nan
    else:
        srv[(srv < SERVO_MIN_VALID) | (srv > SERVO_MAX_VALID)] = np.nan

    # Temperature mask: (0, 250) C (excludes 0 and 255 sentinel / overflow)
    tmp[(tmp <= TEMP_MIN_VALID) | (tmp >= TEMP_MAX_VALID)] = np.nan

    # PM watts mask: [0, 2500] W
    pm[(pm < PM_MIN_VALID) | (pm > PM_MAX_VALID)] = np.nan

    return spd, srv, pm, tmp, n_dropouts


def _compute_session_metrics_and_tier(
    t: np.ndarray,
    speed_mps: np.ndarray,
    servo: np.ndarray,
    pm_watts: np.ndarray,
    pcb_temp_c: np.ndarray,
    *,
    is_kurt_rig: bool,
    has_coastdowns: bool = False,
) -> Dict[str, Any]:
    """Compute summary telemetry metrics and GOLD/SILVER/REJECT tier."""
    active = np.isfinite(speed_mps) & (speed_mps > 2.0)
    n_active = int(np.sum(active))

    valid_pm_mask = active & np.isfinite(pm_watts) & (pm_watts > 0.0)
    valid_pm_samples = int(np.sum(valid_pm_mask))

    valid_srv_mask = active & np.isfinite(servo)
    valid_servo_samples = int(np.sum(valid_srv_mask))

    if valid_servo_samples > 0:
        active_servos = np.round(servo[valid_srv_mask]).astype(int)
        distinct_servos = int(len(np.unique(active_servos)))
        has_mag_on = bool(np.any(active_servos < 1950))
    else:
        distinct_servos = 0
        has_mag_on = False

    # Temperature stats during active riding (fallback to all finite temps if none active)
    active_temps = pcb_temp_c[active & np.isfinite(pcb_temp_c)]
    if len(active_temps) == 0:
        active_temps = pcb_temp_c[np.isfinite(pcb_temp_c)]
    if len(active_temps) > 0:
        temp_min_c: Optional[float] = float(np.min(active_temps))
        temp_max_c: Optional[float] = float(np.max(active_temps))
        temp_delta_c: Optional[float] = float(temp_max_c - temp_min_c)
    else:
        temp_min_c = None
        temp_max_c = None
        temp_delta_c = None

    # Tier classification matching audit_csv_report.md
    if n_active < 10:
        tier = "REJECT"
    elif is_kurt_rig:
        tier = "SILVER"
    elif valid_pm_samples >= 20 and distinct_servos >= 2 and has_mag_on:
        tier = "GOLD"
    elif valid_pm_samples >= 20 or has_coastdowns:
        tier = "SILVER"
    else:
        tier = "REJECT"

    return {
        "tier": tier,
        "active_samples": n_active,
        "valid_pm_samples": valid_pm_samples,
        "valid_servo_samples": valid_servo_samples,
        "distinct_servos": distinct_servos,
        "temp_min_c": temp_min_c,
        "temp_max_c": temp_max_c,
        "temp_delta_c": temp_delta_c,
    }


def _map_footer_to_fec_settings(footer_meta: Dict[str, str]) -> Dict[str, Any]:
    """Map raw footer metadata keys into normalized `fec_settings`."""
    fec: Dict[str, Any] = {}
    key_map = {
        "servooffset": ("servoOffset", float),
        "crrslope": ("crrSlope", float),
        "crroffset": ("crrOffset", float),
        "crr": ("crr", float),
        "wheelsize": ("wheelSizeMm", float),
        "firmwarerev": ("firmwareRev", str),
        "emotionfirmwareversion": ("firmwareRev", str),
        "deviceid": ("deviceId", str),
        "emotiondeviceid": ("deviceId", str),
        "settings": ("settings", str),
        "tirepressure": ("tirePressure", str),
    }
    for k, v in footer_meta.items():
        lk = k.strip().lower()
        val_s = v.strip()
        if not val_s:
            continue
        if lk in ("weight", "totalweight"):
            m = re.search(r"[-+]?\d*\.?\d+", val_s)
            if m:
                num = float(m.group(0))
                if "lb" in val_s.lower() or num > 110.0:
                    fec["weightLb"] = num
                    fec["weightKg"] = round(num * LB_TO_KG, 3)
                else:
                    fec["weightKg"] = num
                    fec["weightLb"] = round(num / LB_TO_KG, 2)
        elif lk in key_map:
            dest, conv = key_map[lk]
            if conv is float:
                parsed = _parse_float(val_s)
                if math.isfinite(parsed):
                    fec[dest] = parsed
            else:
                fec[dest] = val_s
    return fec


# ---------------------------------------------------------------------------
# 1. CSV Ingestion
# ---------------------------------------------------------------------------

def _classify_csv_schema(
    header: List[str],
    *,
    had_title_banner: bool,
    had_trailing_empty: bool,
) -> str:
    """Classify CSV header into one of the documented schema families."""
    norm = [c.strip().lower() for c in header if c.strip() != ""]
    if not norm:
        return "UNKNOWN"

    # Non-timeseries rejections
    if any(tok in norm for tok in ("row labels", "grand total")) or (
        len(norm) >= 1 and norm[0].startswith("(multiple")
    ):
        return "EXCEL_PIVOT_SUMMARY"
    if norm[0] in ("slope", "intercept") or (len(norm) >= 2 and "slope" in norm and "intercept" in norm):
        return "SUMMARY_REGRESSION_TABLE"

    if norm[0] == "ticks" and "watts" in norm and "kmh" in norm:
        return "TRAINERROAD_EXPORT"

    if norm[:4] == ["time", "cadence", "speed", "watts"]:
        return "GARMIN_TCX_4COL_TRAILING_COMMAS" if had_trailing_empty else "GARMIN_TCX_4COL"

    if norm[0] == "event_time":
        if "corrected speed" in norm:
            return "IRT_V2_13COL_CORRECTED_SPEED"
        if len(norm) == 8 and "servo_pos" in norm and "flywheel" not in norm:
            return "IRT_TRUNCATED_8COL"
        if "bike_speed_mps" in norm and len(norm) == 10:
            return "IRT_V1_10COL"
        if "ref_speed_mph" in norm or len(norm) >= 12:
            if had_title_banner:
                return "IRT_V2_12COL_WITH_TITLE"
            if had_trailing_empty:
                return "IRT_V2_12COL_TRAILING_COMMAS"
            return "IRT_V2_12COL"
        return "IRT_V1_10COL"

    # Check for static 2-col Servo_Pos.csv (numeric-only rows like 7,2100)
    if len(norm) == 2 and all(math.isfinite(_parse_float(x)) for x in norm):
        return "SERVO_POS_TABLE"

    return "UNKNOWN"


def _is_footer_row(raw_line: str, row: List[str]) -> Optional[str]:
    """Detect start of footer metadata. Returns 'summary_info', 'quoted_kv', or None."""
    if not row:
        return None
    first = row[0].strip()
    if first == "|| SUMMARY_INFO ||":
        return "summary_info"
    # Quoted KV footer line like `"DeviceID","43727"` or 6-col `"Description","...","TotalWeight","175.4",...`
    stripped_line = raw_line.lstrip()
    if stripped_line.startswith('"') and len(row) >= 2:
        # Ensure first field is an alphabetic key (not a quoted timestamp)
        if re.match(r"^[A-Za-z][A-Za-z0-9_ ]*$", first):
            return "quoted_kv"
    return None


def _parse_footer_rows(lines: Sequence[str], start_idx: int, mode: str) -> Dict[str, str]:
    """Parse both QUOTED_KV (incl. multi-KV 6-col lines) and || SUMMARY_INFO || footers."""
    meta: Dict[str, str] = {}
    reader = csv.reader(lines[start_idx:])
    for row in reader:
        if not row:
            continue
        non_empty_first = row[0].strip()
        if not non_empty_first or non_empty_first == "|| SUMMARY_INFO ||":
            continue
        if mode == "quoted_kv":
            # Consume consecutive (key, value) pairs across the row (handles 2-col and 6-col lines)
            i = 0
            while i + 1 < len(row):
                k = row[i].strip()
                v = row[i + 1].strip()
                if k:
                    meta[k] = v
                i += 2
        else:
            # || SUMMARY_INFO || Key,Value,,,,,
            k = row[0].strip()
            v = row[1].strip() if len(row) > 1 else ""
            if k:
                meta[k] = v
    return meta


def load_historical_csv(path: str | Path) -> SessionData:
    """Load any valid historical Inside Ride / Garmin / TrainerRoad CSV into SessionData."""
    path = Path(path)
    if not path.exists():
        raise FileNotFoundError(f"CSV file not found: {path}")

    raw_text = path.read_text(encoding="utf-8-sig", errors="replace")
    all_lines = raw_text.splitlines()
    if not all_lines:
        raise HistoricalIngestError(f"Empty CSV file: {path}")

    # Scan up to 6 non-empty, non-comment lines to locate the true header
    header_idx: Optional[int] = None
    header_row: List[str] = []
    title_banner: Optional[str] = None
    non_comment_seen = 0

    for idx, line in enumerate(all_lines):
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        parsed_row = next(csv.reader([line]), [])
        non_empty = [c.strip() for c in parsed_row if c.strip() != ""]
        if not non_empty:
            continue

        first_l = non_empty[0].lower()
        if first_l in ("event_time", "time", "ticks"):
            header_idx = idx
            header_row = parsed_row
            break

        # Detect non-timeseries rejection headers early
        if first_l in ("row labels", "grand total", "slope") or first_l.startswith("(multiple"):
            schema = _classify_csv_schema(parsed_row, had_title_banner=False, had_trailing_empty=False)
            raise HistoricalIngestError(f"Non-timeseries CSV schema ({schema}): {path.name}")

        non_comment_seen += 1
        if non_comment_seen == 1:
            title_banner = non_empty[0]
        if non_comment_seen >= 6:
            break

    if header_idx is None:
        # Check if it's a static 2-col table like Servo_Pos.csv
        first_valid = next((l for l in all_lines if l.strip() and not l.strip().startswith("#")), "")
        first_parsed = next(csv.reader([first_valid]), []) if first_valid else []
        schema = _classify_csv_schema(first_parsed, had_title_banner=False, had_trailing_empty=False)
        raise HistoricalIngestError(f"Unrecognized/non-timeseries CSV schema ({schema}): {path.name}")

    had_trailing_empty = len(header_row) > 0 and header_row[-1].strip() == ""
    had_title_banner = title_banner is not None and not (
        header_row[0].strip().lower() == "ticks"
    )
    schema = _classify_csv_schema(
        header_row,
        had_title_banner=had_title_banner,
        had_trailing_empty=had_trailing_empty,
    )
    if schema in ("EXCEL_PIVOT_SUMMARY", "SERVO_POS_TABLE", "SUMMARY_REGRESSION_TABLE", "UNKNOWN"):
        raise HistoricalIngestError(f"Non-timeseries CSV schema ({schema}): {path.name}")

    # Build normalized column index map (ignoring trailing empty header cells)
    col_names: List[str] = [c.strip().lower() for c in header_row]
    while col_names and col_names[-1] == "":
        col_names.pop()
    col_idx: Dict[str, int] = {name: i for i, name in enumerate(col_names) if name}

    # Parse data rows until EOF or footer marker
    data_rows: List[List[str]] = []
    footer_meta: Dict[str, str] = {}
    for line_idx in range(header_idx + 1, len(all_lines)):
        raw_line = all_lines[line_idx]
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        row = next(csv.reader([raw_line]), [])
        if not any(c.strip() for c in row):
            continue

        footer_mode = _is_footer_row(raw_line, row)
        if footer_mode is not None:
            footer_meta = _parse_footer_rows(all_lines, line_idx, footer_mode)
            break

        data_rows.append(row)

    if not data_rows:
        raise HistoricalIngestError(f"No data rows in CSV: {path.name}")

    n = len(data_rows)
    # Extract raw time column
    time_col_name = "ticks" if schema == "TRAINERROAD_EXPORT" else (
        "time" if "time" in col_idx else "event_time"
    )
    t_idx = col_idx[time_col_name]
    raw_times = [r[t_idx].strip() if t_idx < len(r) else "" for r in data_rows]

    # Extract numeric columns
    numeric_cols: Dict[str, np.ndarray] = {}
    for cname, cidx in col_idx.items():
        if cname == time_col_name:
            continue
        arr = np.empty(n, dtype=float)
        for i, r in enumerate(data_rows):
            arr[i] = _parse_float(r[cidx]) if cidx < len(r) else np.nan
        numeric_cols[cname] = arr

    t_rel, ts_ms, synthesized_1hz, had_backward_jumps, n_backward = _parse_timestamps(
        raw_times,
        is_excel=False,
        force_ticks_seconds=(schema == "TRAINERROAD_EXPORT"),
    )

    # Sort if non-monotonic backward jumps occurred
    if had_backward_jumps:
        order = np.argsort(t_rel, kind="mergesort")
        t_rel = t_rel[order] - t_rel[order[0]]
        ts_ms = ts_ms[order]
        for k in list(numeric_cols.keys()):
            numeric_cols[k] = numeric_cols[k][order]

    raw_speed_mps, speed_source = _select_best_speed_mps(numeric_cols)
    raw_servo = numeric_cols.get("servo_pos", np.full(n, np.nan, dtype=float))
    raw_pm = numeric_cols.get(
        "quarq_power",
        numeric_cols.get("watts", np.full(n, np.nan, dtype=float)),
    )
    raw_cad = numeric_cols.get("cadence", np.full(n, np.nan, dtype=float))
    raw_trainer_w = numeric_cols.get("emotion_power", np.full(n, np.nan, dtype=float))
    raw_temp = numeric_cols.get("temperature", np.full(n, np.nan, dtype=float))

    is_kurt = _is_kurt_path(path)
    speed_mps, servo, pm_watts, pcb_temp_c, n_dropouts = _apply_glitch_filters(
        raw_speed_mps, raw_servo, raw_pm, raw_temp, is_kurt_rig=is_kurt
    )

    fec_settings = _map_footer_to_fec_settings(footer_meta)

    sess = SessionData(
        name=path.name,
        t=t_rel,
        ts_ms=ts_ms,
        speed_mps=speed_mps,
        servo=servo,
        pm_watts=pm_watts,
        pm_cadence=raw_cad,
        trainer_watts=raw_trainer_w,
        pcb_temp_c=pcb_temp_c,
        fec_settings=fec_settings,
        raw_meta={},
    )

    coastdowns = extract_historical_coastdowns(sess)
    metrics = _compute_session_metrics_and_tier(
        t_rel, speed_mps, servo, pm_watts, pcb_temp_c,
        is_kurt_rig=is_kurt,
        has_coastdowns=(len(coastdowns) > 0),
    )

    sess.raw_meta = {
        "source_format": schema,
        "source_path": str(path),
        "rider": _infer_rider(path),
        "magnet_type": _infer_magnet_type(path),
        "is_kurt_rig": is_kurt,
        "speed_source": speed_source,
        "synthesized_1hz": synthesized_1hz,
        "had_backward_jumps": had_backward_jumps,
        "n_backward_jumps": n_backward,
        "dropouts_fixed": n_dropouts,
        "coastdowns_detected": len(coastdowns),
        **metrics,
    }
    if title_banner:
        sess.raw_meta["title_banner"] = title_banner
    if footer_meta:
        sess.raw_meta["footer_meta"] = footer_meta

    return sess


# ---------------------------------------------------------------------------
# 2. Excel Ride Log Ingestion
# ---------------------------------------------------------------------------

def _load_mag_level_map_from_sheet(wb: Any, sheet_name: str) -> Dict[int, float]:
    """Read legacy `mag_level -> servo_pos` mapping from an auxiliary sheet (e.g. Sheet2)."""
    if sheet_name not in wb.sheetnames:
        return {}
    ws = wb[sheet_name]
    mapping: Dict[int, float] = {}
    level = 0
    for r_idx, row in enumerate(ws.iter_rows(values_only=True), 1):
        if r_idx == 1:
            continue
        if len(row) >= 2 and row[1] is not None:
            pos = _parse_float(row[1])
            if math.isfinite(pos) and SERVO_MIN_VALID <= pos <= SERVO_MAX_VALID:
                mapping[level] = pos
                level += 1
    return mapping


def load_historical_xlsx_ride(
    path: str | Path,
    sheet_name: Optional[str] = None,
    *,
    extra_meta: Optional[Dict[str, Any]] = None,
) -> SessionData:
    """Load a unique Excel-only 1 Hz ride log into SessionData."""
    import openpyxl

    path = Path(path)
    if not path.exists():
        raise FileNotFoundError(f"Excel file not found: {path}")

    extra_meta = dict(extra_meta or {})

    # Load mag_level mapping from auxiliary sheet if requested (requires non-read_only or separate pass)
    mag_level_map: Dict[int, float] = dict(extra_meta.get("mag_level_map") or {})
    mag_sheet = extra_meta.get("mag_level_sheet")

    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        if mag_sheet and not mag_level_map:
            mag_level_map = _load_mag_level_map_from_sheet(wb, mag_sheet)

        if sheet_name is None:
            # Pick first sheet whose first row looks like a ride-log header
            chosen = wb.sheetnames[0]
            for sn in wb.sheetnames:
                ws_try = wb[sn]
                first_row = next(ws_try.iter_rows(min_row=1, max_row=1, values_only=True), None)
                if first_row:
                    norm_try = [str(c).strip().lower() for c in first_row if c is not None]
                    if any(k in norm_try for k in ("event_time", "time")):
                        chosen = sn
                        break
            sheet_name = chosen

        if sheet_name not in wb.sheetnames:
            raise HistoricalIngestError(f"Sheet '{sheet_name}' not found in {path.name} (available: {wb.sheetnames})")

        ws = wb[sheet_name]
        rows_iter = ws.iter_rows(values_only=True)

        # Locate header row within first 5 rows
        header_row: Optional[Tuple[Any, ...]] = None
        for _ in range(5):
            row = next(rows_iter, None)
            if row is None:
                break
            norm = [str(c).strip().lower() if c is not None else "" for c in row]
            if any(k in norm for k in ("event_time", "time")):
                header_row = row
                break

        if header_row is None:
            raise HistoricalIngestError(f"No recognized ride-log header in {path.name}[{sheet_name}]")

        col_idx: Dict[str, int] = {}
        for idx, cell in enumerate(header_row):
            if cell is None:
                continue
            cname = str(cell).strip().lower()
            if cname and cname not in col_idx:
                col_idx[cname] = idx

        time_col = "event_time" if "event_time" in col_idx else "time"
        t_cidx = col_idx[time_col]

        # Collect only rows with a non-empty time cell (skips trailing empty/formula rows)
        raw_times: List[Any] = []
        raw_cols: Dict[str, List[float]] = {
            k: [] for k in col_idx if k != time_col
        }

        for row in rows_iter:
            if t_cidx >= len(row) or row[t_cidx] is None:
                continue
            t_val = row[t_cidx]
            if isinstance(t_val, str) and not t_val.strip():
                continue
            raw_times.append(t_val)
            for cname, cidx in col_idx.items():
                if cname == time_col:
                    continue
                val = row[cidx] if cidx < len(row) else None
                raw_cols[cname].append(_parse_float(val))
    finally:
        wb.close()

    n = len(raw_times)
    if n == 0:
        raise HistoricalIngestError(f"No data rows in {path.name}[{sheet_name}]")

    numeric_cols: Dict[str, np.ndarray] = {
        k: np.asarray(v, dtype=float) for k, v in raw_cols.items()
    }

    t_rel, ts_ms, synthesized_1hz, had_backward_jumps, n_backward = _parse_timestamps(
        raw_times, is_excel=True
    )

    if had_backward_jumps:
        order = np.argsort(t_rel, kind="mergesort")
        t_rel = t_rel[order] - t_rel[order[0]]
        ts_ms = ts_ms[order]
        for k in list(numeric_cols.keys()):
            numeric_cols[k] = numeric_cols[k][order]

    raw_speed_mps, speed_source = _select_best_speed_mps(numeric_cols)

    # Servo: prefer explicit `servo_pos`, else map `mag_level`, else optional `default_servo`
    mag_level_mapped = False
    if "servo_pos" in numeric_cols and np.any(np.isfinite(numeric_cols["servo_pos"])):
        raw_servo = numeric_cols["servo_pos"]
    elif "mag_level" in numeric_cols:
        ml = numeric_cols["mag_level"]
        raw_servo = np.full(n, np.nan, dtype=float)
        if mag_level_map:
            mag_level_mapped = True
            for lvl, srv_val in mag_level_map.items():
                raw_servo[np.isfinite(ml) & (np.round(ml) == lvl)] = srv_val
        else:
            # Default Level 0 -> 2107 if no custom mapping supplied
            raw_servo[np.isfinite(ml) & (np.round(ml) == 0)] = 2107.0
            mag_level_mapped = True
    elif "default_servo" in extra_meta:
        raw_servo = np.full(n, float(extra_meta["default_servo"]), dtype=float)
    else:
        raw_servo = np.full(n, np.nan, dtype=float)

    raw_pm = numeric_cols.get(
        "quarq_power",
        numeric_cols.get("watts", np.full(n, np.nan, dtype=float)),
    )
    raw_cad = numeric_cols.get("cadence", np.full(n, np.nan, dtype=float))
    raw_trainer_w = numeric_cols.get("emotion_power", np.full(n, np.nan, dtype=float))
    raw_temp = numeric_cols.get("temperature", np.full(n, np.nan, dtype=float))

    is_kurt = _is_kurt_path(path)
    speed_mps, servo, pm_watts, pcb_temp_c, n_dropouts = _apply_glitch_filters(
        raw_speed_mps, raw_servo, raw_pm, raw_temp, is_kurt_rig=is_kurt
    )

    fec_settings: Dict[str, Any] = {}
    if "rider_weight_lb" in extra_meta:
        w_lb = float(extra_meta["rider_weight_lb"])
        fec_settings["weightLb"] = w_lb
        fec_settings["weightKg"] = round(w_lb * LB_TO_KG, 3)

    sess_name = f"{path.name}[{sheet_name}]"
    sess = SessionData(
        name=sess_name,
        t=t_rel,
        ts_ms=ts_ms,
        speed_mps=speed_mps,
        servo=servo,
        pm_watts=pm_watts,
        pm_cadence=raw_cad,
        trainer_watts=raw_trainer_w,
        pcb_temp_c=pcb_temp_c,
        fec_settings=fec_settings,
        raw_meta={},
    )

    coastdowns = extract_historical_coastdowns(sess)
    metrics = _compute_session_metrics_and_tier(
        t_rel, speed_mps, servo, pm_watts, pcb_temp_c,
        is_kurt_rig=is_kurt,
        has_coastdowns=(len(coastdowns) > 0),
    )

    sess.raw_meta = {
        "source_format": "XLSX_RIDE_LOG",
        "source_path": str(path),
        "sheet_name": sheet_name,
        "rider": _infer_rider(path),
        "magnet_type": _infer_magnet_type(path, extra_meta.get("magnet_type")),
        "is_kurt_rig": is_kurt,
        "speed_source": speed_source,
        "synthesized_1hz": synthesized_1hz,
        "had_backward_jumps": had_backward_jumps,
        "n_backward_jumps": n_backward,
        "mag_level_mapped": mag_level_mapped,
        "dropouts_fixed": n_dropouts,
        "coastdowns_detected": len(coastdowns),
        **metrics,
    }
    if "supersedes_csv" in extra_meta:
        sess.raw_meta["supersedes_csv"] = extra_meta["supersedes_csv"]

    return sess


# ---------------------------------------------------------------------------
# 3. Direct Drum & Tire Thermal Recording
# ---------------------------------------------------------------------------

def load_thermal_drum_tire_xlsx(path: str | Path) -> ThermalRecording:
    """Parse `Tire Drum Temp Recordings.xlsx` (Sheet1) into Celsius ThermalRecording."""
    import openpyxl

    path = Path(path)
    if not path.exists():
        raise FileNotFoundError(f"Thermal Excel file not found: {path}")

    wb = openpyxl.load_workbook(path, data_only=True)
    try:
        ws = wb["Sheet1"]

        # Row 1 metadata: ['Total Weight', 173.9, 'Date', datetime(2014,10,22), 'Ambient Temp', '~65 F']
        weight_lb = _parse_float(ws.cell(1, 2).value)
        rider_weight_kg = weight_lb * LB_TO_KG if math.isfinite(weight_lb) else np.nan

        raw_date = ws.cell(1, 4).value
        if isinstance(raw_date, dt_mod.datetime):
            date_str: Optional[str] = raw_date.strftime("%Y-%m-%d")
        elif raw_date is not None:
            date_str = str(raw_date).strip()
        else:
            date_str = None

        raw_amb = str(ws.cell(1, 6).value or "")
        m_amb = re.search(r"[-+]?\d*\.?\d+", raw_amb)
        ambient_f = float(m_amb.group(0)) if m_amb else 65.0
        ambient_c = _f_to_c(ambient_f)

        # Data rows start after ['Time', 'Drum (F)', 'Tire (F)'] header (Row 3 -> Rows 4..24)
        times_min: List[float] = []
        drum_c: List[float] = []
        tire_c: List[float] = []
        notes: List[Optional[str]] = []

        t0_min: Optional[float] = None
        for r in range(4, ws.max_row + 1):
            t_cell = ws.cell(r, 1).value
            d_cell = ws.cell(r, 2).value
            ti_cell = ws.cell(r, 3).value
            note_cell = ws.cell(r, 4).value
            if t_cell is None or d_cell is None or ti_cell is None:
                continue

            if isinstance(t_cell, dt_mod.time):
                cur_min = t_cell.hour * 60.0 + t_cell.minute + t_cell.second / 60.0
            elif isinstance(t_cell, dt_mod.datetime):
                cur_min = t_cell.hour * 60.0 + t_cell.minute + t_cell.second / 60.0
            else:
                secs, _ = _parse_single_timestamp(t_cell)
                if secs is None:
                    continue
                cur_min = secs / 60.0

            if t0_min is None:
                t0_min = cur_min

            d_f = _parse_float(d_cell)
            ti_f = _parse_float(ti_cell)
            if not (math.isfinite(d_f) and math.isfinite(ti_f)):
                continue

            times_min.append(cur_min - t0_min)
            drum_c.append(_f_to_c(d_f))
            tire_c.append(_f_to_c(ti_f))
            notes.append(str(note_cell).strip() if note_cell is not None else None)
    finally:
        wb.close()

    return ThermalRecording(
        source_path=str(path),
        date=date_str,
        elapsed_min=np.asarray(times_min, dtype=float),
        drum_temp_c=np.asarray(drum_c, dtype=float),
        tire_temp_c=np.asarray(tire_c, dtype=float),
        ambient_temp_c=ambient_c,
        rider_weight_kg=rider_weight_kg,
        notes=notes,
    )


# ---------------------------------------------------------------------------
# 4. Bench Physics Ingestion
# ---------------------------------------------------------------------------

def _load_outrunner_bench(path: Path) -> List[OutrunnerBenchPoint]:
    """Parse `Crr/Outrunner Power (modified).xlsx` (motor-drive rows R7–R17, skipping extrapolated R18)."""
    import openpyxl

    wb = openpyxl.load_workbook(path, data_only=True)
    points: List[OutrunnerBenchPoint] = []
    try:
        ws = wb["Sheet1"]
        for r in range(5, ws.max_row + 1):
            hz = _parse_float(ws.cell(r, 1).value)
            volts = _parse_float(ws.cell(r, 2).value)
            amps = _parse_float(ws.cell(r, 3).value)
            fw_mps = _parse_float(ws.cell(r, 4).value)
            mph = _parse_float(ws.cell(r, 5).value)
            watts = _parse_float(ws.cell(r, 6).value)
            mag = _parse_float(ws.cell(r, 7).value)
            delta_w = _parse_float(ws.cell(r, 8).value)

            # Skip header rows and extrapolated R18 (missing raw Photo Hz / Volt / Amps)
            if not (math.isfinite(hz) and math.isfinite(volts) and math.isfinite(amps)):
                continue
            if not (math.isfinite(mph) and math.isfinite(watts) and math.isfinite(mag)):
                continue

            points.append(
                OutrunnerBenchPoint(
                    photo_hz=hz,
                    volts=volts,
                    amps=amps,
                    flywheel_speed_mps=fw_mps,
                    roller_speed_mph=mph,
                    roller_speed_mps=mph * MPH_TO_MPS,
                    power_w=watts,
                    mag_level=int(round(mag)),
                    delta_power_w=delta_w if math.isfinite(delta_w) else None,
                )
            )
    finally:
        wb.close()
    return points


def _load_torque_balance_bench(
    path: Path, drum_radius_m: float = DEFAULT_DRUM_RADIUS_M
) -> List[TorqueBalancePoint]:
    """Parse `Crr/SmallMag-Balance Test (Jennifer).xlsx` (in-lb -> N*m and W at drum)."""
    import openpyxl

    wb = openpyxl.load_workbook(path, data_only=True)
    points: List[TorqueBalancePoint] = []
    try:
        ws = wb["Sheet1"]
        # R2: [None, 'Mph', 'Mag 1', 'Mag 2', 'Mag 3']
        # R3..R5: [None, 10/18/20, t1, t2, t3]
        for r in range(3, ws.max_row + 1):
            mph = _parse_float(ws.cell(r, 2).value)
            if not math.isfinite(mph):
                continue
            mps = mph * MPH_TO_MPS
            omega_drum = mps / drum_radius_m
            for mag_level, col_i in ((1, 3), (2, 4), (3, 5)):
                t_in_lb = _parse_float(ws.cell(r, col_i).value)
                if not math.isfinite(t_in_lb):
                    continue
                t_nm = t_in_lb * IN_LB_TO_NM
                points.append(
                    TorqueBalancePoint(
                        speed_mph=mph,
                        speed_mps=mps,
                        mag_level=mag_level,
                        torque_in_lb=t_in_lb,
                        torque_nm=t_nm,
                        power_w=t_nm * omega_drum,
                    )
                )
    finally:
        wb.close()
    return points


def _load_visual_matrix(path: Path, sheet_name: str, magnet_type: str) -> VisualMatrix:
    """Parse `Big Magnet` or `Small Magnet` 2D servo x speed_mph -> watts matrix."""
    import openpyxl

    wb = openpyxl.load_workbook(path, data_only=True)
    try:
        ws = wb[sheet_name]

        # Extract rider weight from row 3 banner (e.g. 'Big Magnet, 220lb rider')
        banner = str(ws.cell(3, 1).value or "")
        m_wt = re.search(r"(\d+(?:\.\d+)?)\s*lb", banner, re.IGNORECASE)
        rider_weight_lb = float(m_wt.group(1)) if m_wt else 220.0

        # Row 5 holds speed columns (cols 2..6: 35, 30, 25, 20, 15)
        speed_cols: List[Tuple[int, float]] = []
        for c in range(2, 10):
            v = ws.cell(5, c).value
            if isinstance(v, (int, float)):
                speed_cols.append((c, float(v)))
            elif isinstance(v, str) and v.strip().lower() == "speed":
                break

        servos: List[int] = []
        matrix_rows: List[List[float]] = []
        points: List[Tuple[int, float, float]] = []

        for r in range(6, ws.max_row + 1):
            s_val = ws.cell(r, 1).value
            if isinstance(s_val, str) and "servo" in s_val.lower():
                break
            srv = _parse_float(s_val)
            if not math.isfinite(srv) or srv < SERVO_MIN_VALID or srv > SERVO_MAX_VALID:
                continue
            srv_int = int(round(srv))
            servos.append(srv_int)
            row_w: List[float] = []
            for c_idx, spd_mph in speed_cols:
                w = _parse_float(ws.cell(r, c_idx).value)
                row_w.append(w)
                if math.isfinite(w):
                    points.append((srv_int, spd_mph, w))
            matrix_rows.append(row_w)
    finally:
        wb.close()

    return VisualMatrix(
        magnet_type=magnet_type,
        rider_weight_lb=rider_weight_lb,
        servos=np.asarray(servos, dtype=int),
        speeds_mph=np.asarray([s for _, s in speed_cols], dtype=float),
        watts=np.asarray(matrix_rows, dtype=float),
        points=points,
    )


def _load_geometry_constants(path: Path) -> GeometryConstants:
    """Parse empirical inertia & geometry constants from `Crr/Crr Calcs (v4.2).xlsx`."""
    import openpyxl

    wb = openpyxl.load_workbook(path, data_only=True)
    try:
        ws_cd2 = wb["Coast Down(2)"]
        ws_calc = wb["Calculations"]

        def _find_fact(ws: Any, label_prefix: str, val_col: int) -> Optional[float]:
            needle = label_prefix.lower()
            for r in range(1, 30):
                lbl = ws.cell(r, 12).value
                if lbl is not None and str(lbl).strip().lower().startswith(needle):
                    v = _parse_float(ws.cell(r, val_col).value)
                    if math.isfinite(v):
                        return v
            return None

        # Jm measured (0.0154) is in Calculations R18 C13 and Coast Down(2) R19 C13
        jm_measured = _find_fact(ws_calc, "jm", 13)
        if jm_measured is None:
            jm_measured = _parse_float(ws_cd2.cell(19, 13).value)

        # Jm apparent (0.018547) is in Coast Down(2) R18 C13 (and R16 C1 has 0.018662)
        jm_apparent = _find_fact(ws_cd2, "jm", 13)
        if jm_apparent is None:
            jm_apparent = _parse_float(ws_cd2.cell(16, 1).value)

        m_eff_kg = _find_fact(ws_cd2, "meff", 15) or _find_fact(ws_calc, "meff", 15) or 79.123929
        rider_weight_kg = _find_fact(ws_cd2, "weight", 15) or 78.879649
        flywheel_mass_kg = _find_fact(ws_cd2, "flywheel mass", 15) or 1.033
        flywheel_circ_cm = _find_fact(ws_cd2, "flywheel circumference", 15) or 40.0
        flywheel_dist_per_rev_m = _find_fact(ws_cd2, "flywheel:distance per rev", 15) or 0.1115
        flywheel_wheel_ratio = _find_fact(ws_cd2, "flywheel:wheel ratio", 15) or 18.896861
        wheel_mass_kg = _find_fact(ws_cd2, "wheel + tire mass", 15) or 1.835
        wheel_circ_cm = _find_fact(ws_cd2, "wheel circumference", 15) or 210.7
        drum_circ_cm = _find_fact(ws_cd2, "roller drum circumference", 15) or 26.0
        rear_sep_cm = _find_fact(ws_cd2, "rear drum separation", 15) or 25.4
        gravity = _find_fact(ws_cd2, "gravity", 13) or 9.81
    finally:
        wb.close()

    drum_circ_m = drum_circ_cm / 100.0
    return GeometryConstants(
        jm_measured=float(jm_measured),
        jm_apparent=float(jm_apparent),
        m_eff_kg=float(m_eff_kg),
        rider_weight_kg=float(rider_weight_kg),
        flywheel_mass_kg=float(flywheel_mass_kg),
        flywheel_circumference_m=float(flywheel_circ_cm / 100.0),
        flywheel_dist_per_rev_m=float(flywheel_dist_per_rev_m),
        flywheel_wheel_ratio=float(flywheel_wheel_ratio),
        wheel_mass_kg=float(wheel_mass_kg),
        wheel_circumference_m=float(wheel_circ_cm / 100.0),
        drum_circumference_m=float(drum_circ_m),
        drum_radius_m=float(drum_circ_m / (2.0 * math.pi)),
        rear_drum_separation_m=float(rear_sep_cm / 100.0),
        gravity_mps2=float(gravity),
    )


def load_bench_physics(research_dir: str | Path) -> BenchPhysicsBundle:
    """Load all 4 pure bench physics & geometry workbooks from `research_dir`."""
    root = Path(research_dir)
    crr_calcs_path = root / "Crr" / "Crr Calcs (v4.2).xlsx"
    outrunner_path = root / "Crr" / "Outrunner Power (modified).xlsx"
    balance_path = root / "Crr" / "SmallMag-Balance Test (Jennifer).xlsx"
    visual_path = root / "TR Testing" / "results" / "Visual Recordings.xlsx"

    geometry = _load_geometry_constants(crr_calcs_path)
    outrunner_pts = _load_outrunner_bench(outrunner_path)
    balance_pts = _load_torque_balance_bench(balance_path, drum_radius_m=geometry.drum_radius_m)
    vis_big = _load_visual_matrix(visual_path, "Big Magnet", "big")
    vis_small = _load_visual_matrix(visual_path, "Small Magnet", "small")

    return BenchPhysicsBundle(
        outrunner_points=outrunner_pts,
        torque_balance_points=balance_pts,
        visual_big_mag=vis_big,
        visual_small_mag=vis_small,
        geometry=geometry,
    )


# ---------------------------------------------------------------------------
# 1 Hz-aware window & coastdown extraction (compatible with ingest.py)
# ---------------------------------------------------------------------------

def extract_historical_stable_windows(
    sess: SessionData,
    window_s: float = 6.0,
    step_s: float = 3.0,
    servo_margin_s: float = 3.0,
    max_dv_dt: float = 0.08,
    max_speed_std: float = 0.25,
    min_speed_mps: float = 2.0,
    min_cadence: float = 40.0,
    min_pm_watts: float = 25.0,
) -> List[StableWindow]:
    """Extract steady-state windows cleanly for 1 Hz–4 Hz historical sessions.

    Handles NaN servo glitches, missing cadence (NaN), and irregular dt gracefully.
    """
    if len(sess.t) < 4:
        return []

    diffs = np.diff(sess.t)
    pos_diffs = diffs[diffs > 0]
    if len(pos_diffs) == 0:
        return []
    dt = float(np.median(pos_diffs))
    if dt <= 0.0 or not math.isfinite(dt):
        return []

    win_n = max(4, int(round(window_s / dt)))
    step_n = max(1, int(round(step_s / dt)))
    margin_n = int(round(servo_margin_s / dt))
    if len(sess.t) < win_n:
        return []

    # Build mask of points away from valid servo transitions (treating NaN as invalid)
    srv = sess.servo
    finite_srv = np.isfinite(srv)
    ok_servo = finite_srv.copy()
    for idx in range(len(srv) - 1):
        if finite_srv[idx] and finite_srv[idx + 1] and srv[idx + 1] != srv[idx]:
            lo = max(0, idx - margin_n)
            hi = min(len(srv), idx + margin_n + 2)
            ok_servo[lo:hi] = False

    windows: List[StableWindow] = []
    for i in range(0, len(sess.t) - win_n + 1, step_n):
        sl = slice(i, i + win_n)
        if not np.all(ok_servo[sl]):
            continue
        servos = srv[sl]
        if float(np.max(servos)) != float(np.min(servos)):
            continue
        v = sess.speed_mps[sl]
        w = sess.pm_watts[sl]
        c = sess.pm_cadence[sl]
        if np.any(np.isnan(v)) or np.any(np.isnan(w)):
            continue
        if float(np.min(v)) < min_speed_mps or float(np.min(w)) < min_pm_watts:
            continue

        # Enforce min_cadence only when cadence is actually present
        finite_c = c[np.isfinite(c)]
        cad_mean = float(np.mean(finite_c)) if len(finite_c) > 0 else float("nan")
        if len(finite_c) > 0 and cad_mean < min_cadence:
            continue

        t_loc = sess.t[sl] - sess.t[i]
        span = float(t_loc[-1] - t_loc[0])
        if span <= 0.0 or span > window_s * 2.5:
            # Skip windows straddling large time gaps
            continue

        slope = float(np.polyfit(t_loc, v, 1)[0])
        v_std = float(np.std(v))
        if abs(slope) > max_dv_dt or v_std > max_speed_std:
            continue

        v_mean = float(np.mean(v))
        windows.append(
            StableWindow(
                session=sess.name,
                t_start=float(sess.t[i]),
                t_end=float(sess.t[i + win_n - 1]),
                servo=int(round(float(servos[0]))),
                speed_mps=v_mean,
                speed_mph=v_mean * MPS_TO_MPH,
                speed_std_mps=v_std,
                dv_dt_mps2=slope,
                pm_watts=float(np.mean(w)),
                pm_watts_std=float(np.std(w)),
                cadence=cad_mean,
                n_samples=win_n,
            )
        )
    return windows


def extract_historical_coastdowns(
    sess: SessionData,
    min_start_mph: float = 18.0,
    min_end_mph: float = 1.5,
    min_drop_mph: float = 12.0,
    min_initial_decel_mph_s: float = 1.8,
) -> List[CoastdownSegment]:
    """Detect zero-pedaling coastdowns cleanly on 1 Hz–4 Hz historical sessions.

    Filters NaN speeds before deduplication and safely handles missing cadence/servo.
    """
    valid = np.isfinite(sess.t) & np.isfinite(sess.speed_mps)
    if int(np.sum(valid)) < 4:
        return []

    t_v = sess.t[valid]
    v_v = sess.speed_mps[valid]
    srv_v = sess.servo[valid]

    t_u, v_u, srv_u = dedup_speed_updates(t_v, v_v, srv_v)
    segments: List[CoastdownSegment] = []
    n = len(t_u)
    i = 0
    seg_idx = 0

    while i < n - 3:
        if v_u[i] * MPS_TO_MPH >= min_start_mph and v_u[i + 1] < v_u[i]:
            dt0 = max(float(t_u[i + 1] - t_u[i]), 0.25)
            decel0 = float((v_u[i] - v_u[i + 1]) * MPS_TO_MPH / dt0)
            if decel0 < min_initial_decel_mph_s:
                i += 1
                continue

            j = i + 1
            srv_ref = srv_u[i]
            while j < n - 1:
                if v_u[j] <= min_end_mph * MPH_TO_MPS:
                    break
                if v_u[j + 1] >= v_u[j]:
                    break
                if (t_u[j + 1] - t_u[j]) > 5.0:
                    break
                # Require constant servo when servo is finite
                if math.isfinite(srv_ref) and math.isfinite(srv_u[j + 1]) and srv_u[j + 1] != srv_ref:
                    break
                j += 1

            drop_mph = float((v_u[i] - v_u[j]) * MPS_TO_MPH)
            k_start = i + 1 if (j - i) >= 4 else i
            if drop_mph >= min_drop_mph and (j - k_start) >= 2:
                t_seg = t_u[k_start : j + 1]
                v_seg = v_u[k_start : j + 1]

                # Reject soft-pedaling decelerations if cadence is available
                m_seg = (sess.t >= t_seg[0]) & (sess.t <= t_seg[-1] + 2.0)
                cad_slice = sess.pm_cadence[m_seg]
                finite_cad = cad_slice[np.isfinite(cad_slice)]
                if len(finite_cad) > 0:
                    min_cad = float(np.min(finite_cad))
                    if min_cad > 20.0 and v_seg[-1] * MPS_TO_MPH > 5.5:
                        i = j + 1
                        continue

                srv_val = srv_u[k_start]
                srv_int = int(round(float(srv_val))) if math.isfinite(srv_val) else -1

                segments.append(
                    CoastdownSegment(
                        session=sess.name,
                        index=seg_idx,
                        servo=srv_int,
                        t=t_seg - t_seg[0],
                        t_abs=t_seg,
                        speed_mps=v_seg,
                        v_start_mph=float(v_seg[0] * MPS_TO_MPH),
                        v_end_mph=float(v_seg[-1] * MPS_TO_MPH),
                    )
                )
                seg_idx += 1
                i = j + 1
                continue
        i += 1
    return segments


# ---------------------------------------------------------------------------
# 5. Full Corpus Ingestion
# ---------------------------------------------------------------------------

def ingest_historical_corpus(research_dir: str | Path) -> HistoricalCorpus:
    """Ingest the entire deduplicated historical `research/` corpus."""
    root = Path(research_dir).resolve()
    corpus = HistoricalCorpus(research_dir=str(root))

    # 1. CSV files (deduplicated by SHA-256, skipping truncated CSVs superseded by .xlsx)
    seen_hashes: Dict[str, str] = {}
    csv_files = sorted(root.rglob("*.csv"))

    for csv_path in csv_files:
        rel = csv_path.relative_to(root).as_posix()
        if rel in SUPERSEDED_CSV_RELPATHS:
            corpus.skipped_superseded.append(rel)
            continue

        digest = _sha256_file(csv_path)
        if digest in seen_hashes:
            corpus.skipped_duplicates.append(f"{rel} == {seen_hashes[digest]}")
            continue
        seen_hashes[digest] = rel

        try:
            sess = load_historical_csv(csv_path)
        except HistoricalIngestError as exc:
            corpus.rejected_files.append((rel, str(exc)))
            continue

        if sess.raw_meta.get("tier") == "REJECT":
            corpus.rejected_files.append((rel, "Tier REJECT (insufficient active speed/PM/coastdowns)"))
            continue

        if sess.raw_meta.get("is_kurt_rig"):
            corpus.kurt_sessions.append(sess)
        else:
            corpus.sessions.append(sess)

    # 2. Unique Excel ride logs (including the 3 truncated-CSV traps; skips the 14 CSV-dup Excel files)
    for rel, sheet_name, extra_meta in UNIQUE_EXCEL_RIDE_SPECS:
        xlsx_path = root / rel
        if not xlsx_path.exists():
            corpus.rejected_files.append((f"{rel}[{sheet_name}]", "Missing expected Excel ride log"))
            continue
        try:
            sess = load_historical_xlsx_ride(xlsx_path, sheet_name=sheet_name, extra_meta=extra_meta)
        except HistoricalIngestError as exc:
            corpus.rejected_files.append((f"{rel}[{sheet_name}]", str(exc)))
            continue

        if sess.raw_meta.get("tier") == "REJECT":
            corpus.rejected_files.append((f"{rel}[{sheet_name}]", "Tier REJECT"))
            continue

        if sess.raw_meta.get("is_kurt_rig"):
            corpus.kurt_sessions.append(sess)
        else:
            corpus.sessions.append(sess)

    # 3. Extract stable windows, coastdowns, and thermal-drift sessions across e-Motion sessions
    for sess in corpus.sessions:
        wins = extract_historical_stable_windows(sess)
        cds = extract_historical_coastdowns(sess)
        sess.raw_meta["stable_windows_count"] = len(wins)
        sess.raw_meta["coastdowns_count"] = len(cds)
        corpus.stable_windows.extend(wins)
        corpus.coastdowns.extend(cds)

        tdelta = sess.raw_meta.get("temp_delta_c")
        if tdelta is not None and tdelta >= 2.0:
            corpus.thermal_drift_sessions.append(sess)

    # 4. Direct drum & tire thermal recording
    thermal_path = root / "Tire Drum Temp Recordings.xlsx"
    if thermal_path.exists():
        corpus.thermal_recording = load_thermal_drum_tire_xlsx(thermal_path)

    # 5. Pure bench physics bundle
    corpus.bench_physics = load_bench_physics(root)

    # 6. Aggregate corpus statistics
    gold_sessions = [s for s in corpus.sessions if s.raw_meta.get("tier") == "GOLD"]
    silver_sessions = [s for s in corpus.sessions if s.raw_meta.get("tier") == "SILVER"]
    csv_sessions = [s for s in corpus.sessions if s.raw_meta.get("source_format") != "XLSX_RIDE_LOG"]
    xlsx_sessions = [s for s in corpus.sessions if s.raw_meta.get("source_format") == "XLSX_RIDE_LOG"]

    bp = corpus.bench_physics
    bench_total = (
        len(bp.outrunner_points)
        + len(bp.torque_balance_points)
        + len(bp.visual_big_mag.points)
        + len(bp.visual_small_mag.points)
        if bp is not None
        else 0
    )

    corpus.stats = {
        "total_emotion_sessions": len(corpus.sessions),
        "csv_sessions": len(csv_sessions),
        "xlsx_sessions": len(xlsx_sessions),
        "gold_sessions": len(gold_sessions),
        "silver_sessions": len(silver_sessions),
        "kurt_sessions": len(corpus.kurt_sessions),
        "thermal_drift_sessions": len(corpus.thermal_drift_sessions),
        "total_stable_windows": len(corpus.stable_windows),
        "total_coastdowns": len(corpus.coastdowns),
        "thermal_recording_points": (
            len(corpus.thermal_recording.elapsed_min) if corpus.thermal_recording else 0
        ),
        "bench_outrunner_points": len(bp.outrunner_points) if bp else 0,
        "bench_torque_balance_points": len(bp.torque_balance_points) if bp else 0,
        "bench_visual_big_mag_points": len(bp.visual_big_mag.points) if bp else 0,
        "bench_visual_small_mag_points": len(bp.visual_small_mag.points) if bp else 0,
        "bench_total_points": bench_total,
        "skipped_duplicates": len(corpus.skipped_duplicates),
        "skipped_superseded": len(corpus.skipped_superseded),
        "rejected_files": len(corpus.rejected_files),
    }
    return corpus


# ---------------------------------------------------------------------------
# 6. Summary Writers & CLI
# ---------------------------------------------------------------------------

def build_summary_dict(corpus: HistoricalCorpus) -> Dict[str, Any]:
    """Serialize corpus summary into a JSON-friendly dictionary."""
    session_rows = []
    for s in corpus.sessions:
        m = s.raw_meta
        session_rows.append({
            "name": s.name,
            "source_format": m.get("source_format"),
            "source_path": m.get("source_path"),
            "rider": m.get("rider"),
            "magnet_type": m.get("magnet_type"),
            "tier": m.get("tier"),
            "n_samples": int(len(s.t)),
            "active_samples": m.get("active_samples"),
            "valid_pm_samples": m.get("valid_pm_samples"),
            "valid_servo_samples": m.get("valid_servo_samples"),
            "distinct_servos": m.get("distinct_servos"),
            "temp_min_c": m.get("temp_min_c"),
            "temp_max_c": m.get("temp_max_c"),
            "temp_delta_c": m.get("temp_delta_c"),
            "stable_windows": m.get("stable_windows_count", 0),
            "coastdowns": m.get("coastdowns_count", 0),
            "speed_source": m.get("speed_source"),
            "synthesized_1hz": m.get("synthesized_1hz"),
            "fec_settings": s.fec_settings,
        })

    bp = corpus.bench_physics
    bench_summary = {
        "outrunner_points": len(bp.outrunner_points) if bp else 0,
        "torque_balance_points": len(bp.torque_balance_points) if bp else 0,
        "visual_big_mag_points": len(bp.visual_big_mag.points) if bp else 0,
        "visual_small_mag_points": len(bp.visual_small_mag.points) if bp else 0,
        "geometry": asdict(bp.geometry) if bp else None,
    }

    tr = corpus.thermal_recording
    thermal_summary = None
    if tr is not None:
        thermal_summary = {
            "source_path": tr.source_path,
            "date": tr.date,
            "n_points": int(len(tr.elapsed_min)),
            "duration_min": float(tr.elapsed_min[-1]) if len(tr.elapsed_min) else 0.0,
            "ambient_temp_c": round(tr.ambient_temp_c, 2),
            "rider_weight_kg": round(tr.rider_weight_kg, 3),
            "drum_min_c": round(float(np.min(tr.drum_temp_c)), 2),
            "drum_max_c": round(float(np.max(tr.drum_temp_c)), 2),
            "tire_min_c": round(float(np.min(tr.tire_temp_c)), 2),
            "tire_max_c": round(float(np.max(tr.tire_temp_c)), 2),
        }

    return {
        "research_dir": corpus.research_dir,
        "stats": corpus.stats,
        "thermal_recording": thermal_summary,
        "bench_physics": bench_summary,
        "kurt_sessions": [s.name for s in corpus.kurt_sessions],
        "skipped_duplicates": corpus.skipped_duplicates,
        "skipped_superseded": corpus.skipped_superseded,
        "rejected_files": [{"file": f, "reason": r} for f, r in corpus.rejected_files],
        "sessions": session_rows,
    }


def render_summary_markdown(summary: Dict[str, Any]) -> str:
    """Render a concise human-readable Markdown report of the ingested corpus."""
    st = summary["stats"]
    lines = [
        "# Historical Corpus Ingestion Summary",
        "",
        f"**Research directory:** `{summary['research_dir']}`",
        "",
        "## Corpus Totals",
        "",
        "| Metric | Count |",
        "|---|---:|",
        f"| Total e-Motion sessions ingested | **{st['total_emotion_sessions']}** ({st['csv_sessions']} CSV + {st['xlsx_sessions']} Excel) |",
        f"| GOLD sessions (speed + PM + multi-servo mag-on) | **{st['gold_sessions']}** |",
        f"| SILVER sessions (baseline / single-servo / coastdown) | **{st['silver_sessions']}** |",
        f"| Thermal-drift sessions (ΔT ≥ 2 °C) | **{st['thermal_drift_sessions']}** |",
        f"| Extracted steady-state windows | **{st['total_stable_windows']}** |",
        f"| Extracted coastdown segments | **{st['total_coastdowns']}** |",
        f"| Direct drum/tire thermal points | **{st['thermal_recording_points']}** |",
        f"| Bench physics points (total) | **{st['bench_total_points']}** (Outrunner={st['bench_outrunner_points']}, Balance={st['bench_torque_balance_points']}, Visual Big={st['bench_visual_big_mag_points']}, Visual Small={st['bench_visual_small_mag_points']}) |",
        f"| Kurt rig sessions (segregated) | {st['kurt_sessions']} |",
        f"| Exact SHA-256 duplicates skipped | {st['skipped_duplicates']} |",
        f"| Truncated CSVs superseded by `.xlsx` | {st['skipped_superseded']} |",
        f"| Rejected files | {st['rejected_files']} |",
        "",
    ]

    if summary.get("thermal_recording"):
        tr = summary["thermal_recording"]
        lines.extend([
            "## Direct Drum & Tire Thermal Recording",
            "",
            f"- Date: `{tr['date']}` | Weight: `{tr['rider_weight_kg']} kg` | Ambient: `{tr['ambient_temp_c']} °C` | Points: `{tr['n_points']}` over `{tr['duration_min']:.0f} min`",
            f"- Drum: `{tr['drum_min_c']} → {tr['drum_max_c']} °C` | Tire: `{tr['tire_min_c']} → {tr['tire_max_c']} °C`",
            "",
        ])

    if summary.get("bench_physics") and summary["bench_physics"].get("geometry"):
        g = summary["bench_physics"]["geometry"]
        lines.extend([
            "## Bench Physics & Geometry Constants (`Crr Calcs (v4.2).xlsx`)",
            "",
            f"- $J_m$ (measured): `{g['jm_measured']:.6f}` N·m·s² | $J_{{m,\\text{{app}}}}$: `{g['jm_apparent']:.6f}` N·m·s² | $M_{{\\text{{eff}}}}$: `{g['m_eff_kg']:.3f}` kg",
            f"- Drum circumference: `{g['drum_circumference_m']*100:.1f}` cm (radius `{g['drum_radius_m']*100:.4f}` cm) | Flywheel circumference: `{g['flywheel_circumference_m']*100:.1f}` cm | Wheel circumference: `{g['wheel_circumference_m']*100:.1f}` cm",
            "",
        ])

    lines.extend([
        "## Thermal-Drift Sessions (ΔT ≥ 2 °C)",
        "",
        "| Session | Format | Tier | Servos | Temp °C (ΔT) | Windows | Coastdowns |",
        "|---|---|---|---:|---|---:|---:|",
    ])
    for row in sorted(
        [r for r in summary["sessions"] if (r["temp_delta_c"] or 0.0) >= 2.0],
        key=lambda r: (-(r["temp_delta_c"] or 0.0), -r["stable_windows"]),
    ):
        lines.append(
            f"| `{row['name']}` | `{row['source_format']}` | {row['tier']} | {row['distinct_servos']} "
            f"| {row['temp_min_c']:.0f}→{row['temp_max_c']:.0f} (Δ{row['temp_delta_c']:.0f}) "
            f"| {row['stable_windows']} | {row['coastdowns']} |"
        )

    lines.extend([
        "",
        "## Top Sessions by Extracted Steady-State Windows",
        "",
        "| Session | Format | Tier | Rider | Magnet | Servos | Windows | Coastdowns |",
        "|---|---|---|---|---|---:|---:|---:|",
    ])
    for row in sorted(summary["sessions"], key=lambda r: (-r["stable_windows"], -r["coastdowns"]))[:25]:
        lines.append(
            f"| `{row['name']}` | `{row['source_format']}` | {row['tier']} | {row['rider']} "
            f"| {row['magnet_type']} | {row['distinct_servos']} | {row['stable_windows']} | {row['coastdowns']} |"
        )

    lines.append("")
    return "\n".join(lines)


def main(argv: Optional[Sequence[str]] = None) -> int:
    """CLI entrypoint to ingest `data/research/` (or `IRT_RESEARCH_DIR`) and write summaries."""
    default_research = default_research_dir()
    default_out_dir = default_output_dir()

    args = list(argv) if argv is not None else sys.argv[1:]
    research_dir = Path(args[0]) if len(args) >= 1 else default_research
    out_dir = Path(args[1]) if len(args) >= 2 else default_out_dir
    out_dir.mkdir(parents=True, exist_ok=True)

    corpus = ingest_historical_corpus(research_dir)
    summary = build_summary_dict(corpus)

    json_path = out_dir / "historical_corpus_summary.json"
    md_path = out_dir / "historical_corpus_summary.md"
    json_path.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    md_path.write_text(render_summary_markdown(summary), encoding="utf-8")

    st = corpus.stats
    print(
        f"Ingested {st['total_emotion_sessions']} e-Motion sessions "
        f"({st['gold_sessions']} GOLD, {st['silver_sessions']} SILVER; "
        f"{st['csv_sessions']} CSV, {st['xlsx_sessions']} XLSX), "
        f"{st['total_stable_windows']} stable windows, {st['total_coastdowns']} coastdowns, "
        f"{st['thermal_drift_sessions']} thermal-drift sessions, "
        f"{st['bench_total_points']} bench points, "
        f"{st['kurt_sessions']} Kurt rig sessions segregated."
    )
    print(f"Wrote {json_path}")
    print(f"Wrote {md_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
