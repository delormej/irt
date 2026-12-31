"""Live streaming ERG/PM analysis engine."""

from __future__ import annotations

import json
import math
import re
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Deque, Dict, List, Literal, Optional, Tuple

import numpy as np

from ..schemas import (
    DisturbanceEventSummary,
    LiveAnalysisSnapshot,
    LiveFeedbackItem,
    LiveRlsTheta,
    LiveRollingMetrics,
    LiveTelemetryState,
    ModelComparisonEntry,
    RideSummaryReport,
    RideUserMetadata,
    StepEventSummary,
)
from . import load_eddy_model

ZoneName = Literal["mag_off", "light", "high"]

# ANT+ page constants (matching pwa/src/ant/irtProtocol.ts)
_PAGE_GENERAL_FE_DATA = 0x10
_PAGE_SPECIFIC_TRAINER_DATA = 0x19
_PAGE_IRT_EXTRA_INFO = 0xF1
_PAGE_IRT_MAG_CAL = 0xF5
_PAGE_BIKE_POWER_ONLY = 0x10

# Zone boundaries (servo ticks)
_ZONE_MAG_OFF_MIN = 1600.0
_ZONE_LIGHT_MIN = 1180.0

# ERG tracking thresholds
_STEP_MIN_DELTA_W = 20.0
_STEP_SETTLE_BAND_W = 5.0
_STEP_SETTLE_HOLD_S = 5.0
_STEADY_SETTLE_WAIT_S = 15.0
_STEADY_MIN_SPEED_MPS = 2.0
_PM_3S_WINDOW_S = 3.0
_SERVO_MOVE_THRESHOLD = 2.0
_CADENCE_JUMP_RPM = 8.0
_DISTURBANCE_COOLDOWN_S = 5.0
_DISTURBANCE_TIMEOUT_S = 60.0
_DISTURBANCE_MARKERS = frozenset({"shift", "shift_event", "cadence", "stand", "sit", "sprint"})

# Thermal ODE safety clamps
_MAX_DT_S = 10.0
_MAX_DELTA_T_C = 120.0

# Background-flush burst quarantine (e.g. Android Chrome tab suspension flush)
_BURST_GAP_S = 3.0
_BURST_WINDOW_S = 0.25
_BURST_MIN_PACKETS = 5
_BURST_COOLDOWN_S = 1.0

# Gated Huber-weighted RLS configuration
_RLS_LAMBDA = 0.995
_RLS_HUBER_DELTA_W = 15.0
_RLS_TRACE_CAP = 500.0
_RLS_MIN_SPEED_MPS = 3.0
_RLS_MIN_PM_W = 25.0
_RLS_MAX_SERVO = 1990.0
_RLS_MAX_ABS_DVDT = 0.25
_RLS_MIN_DT_S = 0.2
_RLS_BOUNDS = (
    (-60.0, 60.0),   # c0_w
    (-8.0, 8.0),     # delta_f_n
    (-0.25, 0.25),   # kappa
)
_RLS_INITIAL_P_DIAG = (400.0, 16.0, 0.04)  # trace = 416.0 <= 500.0

# Cross-correlation PM lag (A2) configuration
_LAG_GRID_DT_S = 0.5
_LAG_MIN_S = -1.0
_LAG_MAX_S = 4.0
_LAG_LIVE_WINDOW_S = 120.0
_LAG_MIN_GRID_POINTS = 24
_LAG_MIN_STD_W = 5.0
_LAG_MIN_CORR = 0.1

_BLE_KV_RE = re.compile(
    r"(?P<key>speed|speedMps|power|powerW|instantPowerW|pm|pmWatts|cadence|cadenceRpm|servo|servoPosition|target|erg|ergTargetW)\s*[=:]\s*(?P<val>-?\d+(?:\.\d+)?)",
    re.IGNORECASE,
)


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _to_float(val: Any) -> Optional[float]:
    if val is None or isinstance(val, bool):
        return None
    try:
        out = float(val)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(out):
        return None
    return out


def _clamp(val: float, lo: float, hi: float) -> float:
    if val < lo:
        return lo
    if val > hi:
        return hi
    return val


def _u16_le(data: bytes, offset: int) -> int:
    return data[offset] | (data[offset + 1] << 8)


def _s16_le(data: bytes, offset: int) -> int:
    raw = _u16_le(data, offset)
    return raw - 0x10000 if raw >= 0x8000 else raw


def _parse_hex_bytes(hex_str: Any) -> Optional[bytes]:
    if not isinstance(hex_str, str):
        return None
    cleaned = hex_str.strip().replace(" ", "").replace(":", "").replace("-", "")
    if cleaned.lower().startswith("0x"):
        cleaned = cleaned[2:]
    if not cleaned or len(cleaned) % 2 != 0:
        return None
    try:
        return bytes.fromhex(cleaned)
    except ValueError:
        return None


def _decode_trainer_page_from_hex(page: Optional[int], data: bytes) -> Dict[str, Any]:
    if len(data) < 8:
        return {}
    pg = data[0] if page is None else page
    if pg == _PAGE_GENERAL_FE_DATA:
        return {
            "speedMps": _u16_le(data, 4) / 1000.0,
            "feState": (data[7] >> 4) & 0x07,
        }
    if pg == _PAGE_SPECIFIC_TRAINER_DATA:
        cad_raw = data[2]
        out: Dict[str, Any] = {
            "instantPowerW": ((data[6] & 0x0F) << 8) | data[5],
        }
        if cad_raw != 0xFF:
            out["cadenceRpm"] = cad_raw
        return out
    if pg == _PAGE_IRT_EXTRA_INFO:
        return {
            "page": pg,
            "servoPosition": _u16_le(data, 1),
            "target": data[3] | ((data[4] & 0x3F) << 8),
            "resistanceMode": (data[4] >> 6) & 0x03,
            "flywheelRevs": _u16_le(data, 5),
            "temperature": data[7] & 0x7F,
            "powerMeterConnected": (data[7] & 0x80) != 0,
        }
    if pg == _PAGE_IRT_MAG_CAL:
        raw_gap = _u16_le(data, 1)
        gap_offset = raw_gap - 0x10000 if raw_gap >= 0x8000 else raw_gap
        uninit = gap_offset == -1
        k_gap = 1.0 if gap_offset in (0, -1) else _clamp(1.0 + gap_offset / 1000.0, 0.25, 2.5)
        raw_mt = data[7] & 0xFF
        out = {
            "gapOffset": gap_offset,
            "kGap": k_gap,
            "uninitialized": uninit,
        }
        if raw_mt == 0x00:
            out["magnetType"] = "large"
        elif raw_mt == 0x01:
            out["magnetType"] = "small"
        if data[6] != 0xFF:
            out["drumDeltaTC"] = data[6] * 0.5
        return out
    return {}


def _decode_pm_page_from_hex(page: Optional[int], data: bytes) -> Dict[str, Any]:
    if len(data) < 8:
        return {}
    pg = data[0] if page is None else page
    if pg == _PAGE_BIKE_POWER_ONLY:
        out: Dict[str, Any] = {
            "page": pg,
            "instantPowerW": _u16_le(data, 6),
        }
        if data[3] != 0xFF:
            out["cadenceRpm"] = data[3]
        return out
    return {}


def _decode_ble_hex(char_uuid: str, data: bytes) -> Dict[str, Any]:
    uuid_l = char_uuid.lower()
    out: Dict[str, Any] = {}
    if "2ad2" in uuid_l and len(data) >= 2:
        # FTMS Indoor Bike Data (Bluetooth SIG GATT spec)
        flags = _u16_le(data, 0)
        idx = 2
        if (flags & 0x0001) == 0 and idx + 2 <= len(data):
            out["speedMps"] = (_u16_le(data, idx) * 0.01) / 3.6
            idx += 2
        if (flags & 0x0002) != 0 and idx + 2 <= len(data):
            idx += 2  # average speed
        if (flags & 0x0004) != 0 and idx + 2 <= len(data):
            out["cadenceRpm"] = _u16_le(data, idx) * 0.5
            idx += 2
        if (flags & 0x0008) != 0 and idx + 2 <= len(data):
            idx += 2  # average cadence
        if (flags & 0x0010) != 0 and idx + 3 <= len(data):
            idx += 3  # total distance
        if (flags & 0x0020) != 0 and idx + 2 <= len(data):
            idx += 2  # resistance level
        if (flags & 0x0040) != 0 and idx + 2 <= len(data):
            out["instantPowerW"] = float(_s16_le(data, idx))
            idx += 2
    elif "2a63" in uuid_l and len(data) >= 4:
        # Cycling Power Measurement
        out["pmWatts"] = float(_s16_le(data, 2))
    return out


def _classify_zone(servo: Optional[float]) -> Optional[ZoneName]:
    if servo is None or not math.isfinite(servo):
        return None
    if servo >= _ZONE_MAG_OFF_MIN:
        return "mag_off"
    if servo >= _ZONE_LIGHT_MIN:
        return "light"
    return "high"


@dataclass
class _WelfordState:
    count: int = 0
    mean: float = 0.0
    m2: float = 0.0

    def update(self, x: float) -> None:
        self.count += 1
        delta = x - self.mean
        self.mean += delta / self.count
        delta2 = x - self.mean
        self.m2 += delta * delta2


@dataclass
class _ActiveStep:
    summary: StepEventSummary
    direction: float
    max_excursion_w: float = 0.0
    hold_start_t: Optional[float] = None


@dataclass
class _ActiveDisturbance:
    summary: DisturbanceEventSummary


@dataclass
class _AnalyzerCheckpoint:
    drum_delta_t_c: float
    speed_mps: Optional[float]
    speed_smooth_mps: Optional[float]
    last_speed_t: Optional[float]
    dv_dt_mps2: float
    servo_pos: Optional[float]
    prev_servo_for_move: Optional[float]
    servo_moves: int
    erg_target_w: Optional[float]
    pm_watts: Optional[float]
    trainer_watts: Optional[float]
    model_watts: Optional[float]
    pm_cadence_rpm: Optional[float]
    trainer_cadence_rpm: Optional[float]
    last_pm_cad_t: Optional[float]
    pcb_temp_c: Optional[float]
    pm_paired: Optional[bool]
    has_pm_data: bool
    last_pm_t: Optional[float]
    pm_3s_buf: List[Tuple[float, float]]
    pm_3s: Optional[float]
    steady_samples: int
    steady_sum_e: float
    steady_sum_e2: float
    steady_within_5: int
    steady_within_10: int
    zone_sums: Dict[str, List[float]]
    target_welford: Dict[int, Tuple[int, float, float]]
    steps_len: int
    last_step_t: Optional[float]
    active_step: Optional[Tuple[StepEventSummary, float, float, Optional[float], bool, Optional[float], Optional[float]]]
    disturbances_len: int
    last_disturbance_t: Optional[float]
    active_disturbance: Optional[Tuple[DisturbanceEventSummary, bool, Optional[float]]]
    theta: np.ndarray
    cov_p: np.ndarray
    rls_updates: int
    rls_last_t: Optional[float]
    rls_sum_raw_e2: float
    rls_sum_corr_e2: float
    rls_samples_len: int
    model_hist_len: int
    model_hist_last_w: Optional[float]
    pm_hist_len: int
    pm_hist_last_w: Optional[float]


class LiveErgAnalyzer:
    """Streaming ERG/PM telemetry analyzer with physics replay and RLS θ estimation."""

    def __init__(
        self,
        ride_id: str,
        magnet_type: str = "large",
        metadata: RideUserMetadata | None = None,
    ) -> None:
        self.ride_id = ride_id
        mt = (magnet_type or "large").strip().lower()
        if mt not in ("large", "small"):
            mt = "large"
        self.magnet_type: Literal["large", "small"] = "small" if mt == "small" else "large"
        self.metadata: Optional[RideUserMetadata] = metadata
        self._model = load_eddy_model(self.magnet_type)
        self._k_gap_override: Optional[float] = None

        # Session bookkeeping
        self._started_ms: Optional[float] = None
        self._elapsed_s: float = 0.0
        self._duration_s: float = 0.0
        self._lines_processed: int = 0
        self._packet_count: int = 0
        self._marker_count: int = 0
        self._fec_settings: Dict[str, Any] = {}
        self._fec_mag_cal: Dict[str, Any] = {}
        self._magnet_explicit_from_mag_cal: bool = False

        # Live telemetry state
        self._speed_mps: Optional[float] = None
        self._speed_smooth_mps: Optional[float] = None
        self._last_speed_t: Optional[float] = None
        self._dv_dt_mps2: float = 0.0
        self._servo_pos: Optional[float] = None
        self._target_servo_pos: Optional[float] = None
        self._prev_servo_for_move: Optional[float] = None
        self._servo_moves: int = 0
        self._erg_target_w: Optional[float] = None
        self._pm_watts: Optional[float] = None
        self._trainer_watts: Optional[float] = None
        self._model_watts: Optional[float] = None
        self._pm_cadence_rpm: Optional[float] = None
        self._trainer_cadence_rpm: Optional[float] = None
        self._last_pm_cad_t: Optional[float] = None
        self._pcb_temp_c: Optional[float] = None
        self._pm_paired: Optional[bool] = None
        self._drum_delta_t_c: float = 0.0

        # Trainer / PM presence tracking
        self._trainer_seen: bool = False
        self._first_trainer_t: Optional[float] = None
        self._has_pm_data: bool = False
        self._last_pm_t: Optional[float] = None

        # 3-second rolling PM buffer
        self._pm_3s_buf: Deque[Tuple[float, float]] = deque()
        self._pm_3s: Optional[float] = None

        # Steady-window accumulators
        self._steady_samples: int = 0
        self._steady_sum_e: float = 0.0
        self._steady_sum_e2: float = 0.0
        self._steady_within_5: int = 0
        self._steady_within_10: int = 0
        self._zone_sums: Dict[str, List[float]] = {
            "mag_off": [0.0, 0.0],
            "light": [0.0, 0.0],
            "high": [0.0, 0.0],
        }
        self._target_welford: Dict[int, _WelfordState] = {}

        # Step detector state
        self._steps: List[StepEventSummary] = []
        self._active_step: Optional[_ActiveStep] = None
        self._last_step_t: Optional[float] = None

        # Disturbance detector state
        self._disturbances: List[DisturbanceEventSummary] = []
        self._active_disturbance: Optional[_ActiveDisturbance] = None
        self._last_disturbance_t: Optional[float] = None

        # Online gated Huber-weighted RLS state: theta = [c0_w, delta_f_n, kappa]
        self._theta = np.zeros(3, dtype=float)
        self._cov_p = np.diag(_RLS_INITIAL_P_DIAG).astype(float)
        self._rls_updates: int = 0
        self._rls_last_t: Optional[float] = None
        self._rls_sum_raw_e2: float = 0.0
        self._rls_sum_corr_e2: float = 0.0
        # Store bounded gated samples for A3 summary comparison: (y_raw, v, p_mag)
        self._rls_samples: List[Tuple[float, float, float]] = []
        self._rls_samples_max: int = 10000

        # PM lag cross-correlation histories (A2)
        self._model_hist_t: List[float] = []
        self._model_hist_w: List[float] = []
        self._pm_hist_t: List[float] = []
        self._pm_hist_w: List[float] = []
        self._lag_hist_max: int = 20000
        self._last_lag_compute_t: Optional[float] = None
        self._cached_lag_s: Optional[float] = None
        self._cached_lag_corr: Optional[float] = None

        # Background-flush burst quarantine state
        self._last_telemetry_t: Optional[float] = None
        self._burst_until_t: float = -1.0
        self._in_burst: bool = False
        self._speed_arrival_times: List[float] = []
        self._checkpoints: Deque[Tuple[float, _AnalyzerCheckpoint]] = deque()

    def _set_magnet_type(self, magnet_type: str) -> None:
        mt = magnet_type.strip().lower()
        if mt not in ("large", "small"):
            return
        typed_mt: Literal["large", "small"] = "small" if mt == "small" else "large"
        if typed_mt == self.magnet_type:
            return
        self.magnet_type = typed_mt
        self._model = load_eddy_model(self.magnet_type)
        if self._k_gap_override is not None:
            self._model.k_gap = self._k_gap_override

    def _extract_elapsed_s(self, record: Dict[str, Any]) -> float:
        em = _to_float(record.get("elapsedMs"))
        if em is None:
            em = _to_float(record.get("elapsed_ms"))
        if em is not None:
            return max(0.0, em / 1000.0)
        ts_ms = _to_float(record.get("tsMs"))
        if ts_ms is None:
            ts_ms = _to_float(record.get("ts_ms"))
        if ts_ms is not None:
            if self._started_ms is None:
                self._started_ms = ts_ms
                return 0.0
            return max(0.0, (ts_ms - self._started_ms) / 1000.0)
        return self._elapsed_s

    def _advance_time(self, t: float) -> float:
        if t < self._elapsed_s:
            return 0.0
        dt = _clamp(t - self._elapsed_s, 0.0, _MAX_DT_S)
        if dt > 0.0:
            self._integrate_thermal(dt)
            self._elapsed_s = t
            if t > self._duration_s:
                self._duration_s = t
        return dt

    def _integrate_thermal(self, dt: float) -> None:
        c_drum = self._model.c_drum
        h0 = self._model.h0
        h1 = self._model.h1
        if c_drum is None or h0 is None or h1 is None or c_drum <= 0.0:
            return
        if self._speed_mps is None or self._servo_pos is None:
            return
        v_pos = max(0.0, self._speed_mps)
        p_mag = float(self._model.power_mag(v_pos, self._servo_pos, self._drum_delta_t_c))
        if not math.isfinite(p_mag):
            return
        cool = (h0 + h1 * v_pos) * self._drum_delta_t_c
        next_dt = self._drum_delta_t_c + dt * (p_mag - cool) / c_drum
        if math.isfinite(next_dt):
            self._drum_delta_t_c = _clamp(next_dt, 0.0, _MAX_DELTA_T_C)

    def _compute_model_components(self) -> Tuple[Optional[float], Optional[float], Optional[float]]:
        """Return (p_base, p_mag, p_model) or (None, None, None) if speed/servo unavailable."""
        if self._speed_mps is None or self._servo_pos is None:
            return None, None, None
        v_pos = max(0.0, self._speed_mps)
        p_base = float(self._model.power_base(v_pos))
        p_mag = float(self._model.power_mag(v_pos, self._servo_pos, self._drum_delta_t_c))
        if not (math.isfinite(p_base) and math.isfinite(p_mag)):
            return None, None, None
        p_total = max(0.0, p_base + p_mag)
        return p_base, p_mag, p_total

    def _append_model_history(self, t: float, p_model: float) -> None:
        if self._speed_mps is None:
            return
        p_inert = self._model.m_eff * max(0.0, self._speed_mps) * self._dv_dt_mps2
        p_total_dyn = p_model + (p_inert if math.isfinite(p_inert) else 0.0)
        if not math.isfinite(p_total_dyn):
            return
        if self._model_hist_t and t <= self._model_hist_t[-1]:
            self._model_hist_w[-1] = p_total_dyn
            return
        self._model_hist_t.append(t)
        self._model_hist_w.append(p_total_dyn)
        if len(self._model_hist_t) > self._lag_hist_max:
            trim = len(self._model_hist_t) - self._lag_hist_max
            del self._model_hist_t[:trim]
            del self._model_hist_w[:trim]

    def _append_pm_history(self, t: float, pm_w: float) -> None:
        if self._pm_hist_t and t <= self._pm_hist_t[-1]:
            self._pm_hist_w[-1] = pm_w
            return
        self._pm_hist_t.append(t)
        self._pm_hist_w.append(pm_w)
        if len(self._pm_hist_t) > self._lag_hist_max:
            trim = len(self._pm_hist_t) - self._lag_hist_max
            del self._pm_hist_t[:trim]
            del self._pm_hist_w[:trim]

    def _capture_checkpoint(self, t: float) -> None:
        while self._checkpoints and (t - self._checkpoints[0][0]) > _BURST_WINDOW_S:
            self._checkpoints.popleft()
        active_step = None
        if self._active_step is not None:
            s = self._active_step.summary
            active_step = (
                s,
                self._active_step.direction,
                self._active_step.max_excursion_w,
                self._active_step.hold_start_t,
                s.settled,
                s.settle_t5_s,
                s.overshoot_w,
            )
        active_dist = None
        if self._active_disturbance is not None:
            d = self._active_disturbance.summary
            active_dist = (d, d.recovered, d.recovery_s)
        cp = _AnalyzerCheckpoint(
            drum_delta_t_c=self._drum_delta_t_c,
            speed_mps=self._speed_mps,
            speed_smooth_mps=self._speed_smooth_mps,
            last_speed_t=self._last_speed_t,
            dv_dt_mps2=self._dv_dt_mps2,
            servo_pos=self._servo_pos,
            prev_servo_for_move=self._prev_servo_for_move,
            servo_moves=self._servo_moves,
            erg_target_w=self._erg_target_w,
            pm_watts=self._pm_watts,
            trainer_watts=self._trainer_watts,
            model_watts=self._model_watts,
            pm_cadence_rpm=self._pm_cadence_rpm,
            trainer_cadence_rpm=self._trainer_cadence_rpm,
            last_pm_cad_t=self._last_pm_cad_t,
            pcb_temp_c=self._pcb_temp_c,
            pm_paired=self._pm_paired,
            has_pm_data=self._has_pm_data,
            last_pm_t=self._last_pm_t,
            pm_3s_buf=list(self._pm_3s_buf),
            pm_3s=self._pm_3s,
            steady_samples=self._steady_samples,
            steady_sum_e=self._steady_sum_e,
            steady_sum_e2=self._steady_sum_e2,
            steady_within_5=self._steady_within_5,
            steady_within_10=self._steady_within_10,
            zone_sums={k: [v[0], v[1]] for k, v in self._zone_sums.items()},
            target_welford={k: (v.count, v.mean, v.m2) for k, v in self._target_welford.items()},
            steps_len=len(self._steps),
            last_step_t=self._last_step_t,
            active_step=active_step,
            disturbances_len=len(self._disturbances),
            last_disturbance_t=self._last_disturbance_t,
            active_disturbance=active_dist,
            theta=self._theta.copy(),
            cov_p=self._cov_p.copy(),
            rls_updates=self._rls_updates,
            rls_last_t=self._rls_last_t,
            rls_sum_raw_e2=self._rls_sum_raw_e2,
            rls_sum_corr_e2=self._rls_sum_corr_e2,
            rls_samples_len=len(self._rls_samples),
            model_hist_len=len(self._model_hist_t),
            model_hist_last_w=self._model_hist_w[-1] if self._model_hist_w else None,
            pm_hist_len=len(self._pm_hist_t),
            pm_hist_last_w=self._pm_hist_w[-1] if self._pm_hist_w else None,
        )
        self._checkpoints.append((t, cp))

    def _restore_checkpoint(self, cp: _AnalyzerCheckpoint) -> None:
        self._drum_delta_t_c = cp.drum_delta_t_c
        self._speed_mps = cp.speed_mps
        self._speed_smooth_mps = cp.speed_smooth_mps
        self._last_speed_t = cp.last_speed_t
        self._dv_dt_mps2 = cp.dv_dt_mps2
        self._servo_pos = cp.servo_pos
        self._prev_servo_for_move = cp.prev_servo_for_move
        self._servo_moves = cp.servo_moves
        self._erg_target_w = cp.erg_target_w
        self._pm_watts = cp.pm_watts
        self._trainer_watts = cp.trainer_watts
        self._model_watts = cp.model_watts
        self._pm_cadence_rpm = cp.pm_cadence_rpm
        self._trainer_cadence_rpm = cp.trainer_cadence_rpm
        self._last_pm_cad_t = cp.last_pm_cad_t
        self._pcb_temp_c = cp.pcb_temp_c
        self._pm_paired = cp.pm_paired
        self._has_pm_data = cp.has_pm_data
        self._last_pm_t = cp.last_pm_t
        self._pm_3s_buf = deque(cp.pm_3s_buf)
        self._pm_3s = cp.pm_3s
        self._steady_samples = cp.steady_samples
        self._steady_sum_e = cp.steady_sum_e
        self._steady_sum_e2 = cp.steady_sum_e2
        self._steady_within_5 = cp.steady_within_5
        self._steady_within_10 = cp.steady_within_10
        self._zone_sums = {k: [v[0], v[1]] for k, v in cp.zone_sums.items()}
        self._target_welford = {
            k: _WelfordState(count=c, mean=m, m2=m2) for k, (c, m, m2) in cp.target_welford.items()
        }
        del self._steps[cp.steps_len :]
        self._last_step_t = cp.last_step_t
        if cp.active_step is not None:
            s, direction, max_exc, hold_t, settled, settle_t5, overshoot = cp.active_step
            s.settled = settled
            s.settle_t5_s = settle_t5
            s.overshoot_w = overshoot
            self._active_step = _ActiveStep(
                summary=s,
                direction=direction,
                max_excursion_w=max_exc,
                hold_start_t=hold_t,
            )
        else:
            self._active_step = None
        del self._disturbances[cp.disturbances_len :]
        self._last_disturbance_t = cp.last_disturbance_t
        if cp.active_disturbance is not None:
            d, recovered, recovery_s = cp.active_disturbance
            d.recovered = recovered
            d.recovery_s = recovery_s
            self._active_disturbance = _ActiveDisturbance(summary=d)
        else:
            self._active_disturbance = None
        self._theta = cp.theta.copy()
        self._cov_p = cp.cov_p.copy()
        self._rls_updates = cp.rls_updates
        self._rls_last_t = cp.rls_last_t
        self._rls_sum_raw_e2 = cp.rls_sum_raw_e2
        self._rls_sum_corr_e2 = cp.rls_sum_corr_e2
        del self._rls_samples[cp.rls_samples_len :]
        del self._model_hist_t[cp.model_hist_len :]
        del self._model_hist_w[cp.model_hist_len :]
        if cp.model_hist_len > 0 and cp.model_hist_last_w is not None:
            self._model_hist_w[-1] = cp.model_hist_last_w
        del self._pm_hist_t[cp.pm_hist_len :]
        del self._pm_hist_w[cp.pm_hist_len :]
        if cp.pm_hist_len > 0 and cp.pm_hist_last_w is not None:
            self._pm_hist_w[-1] = cp.pm_hist_last_w

    def _trim_history_from(self, start_t: float) -> None:
        while self._model_hist_t and self._model_hist_t[-1] >= start_t:
            self._model_hist_t.pop()
            self._model_hist_w.pop()
        while self._pm_hist_t and self._pm_hist_t[-1] >= start_t:
            self._pm_hist_t.pop()
            self._pm_hist_w.pop()

    def _enter_burst_quarantine(self, t: float, trim_from_t: Optional[float] = None) -> None:
        if trim_from_t is not None and self._checkpoints:
            rollback_cp: Optional[_AnalyzerCheckpoint] = None
            for cp_t, cp in self._checkpoints:
                if cp_t >= trim_from_t:
                    rollback_cp = cp
                    break
            if rollback_cp is not None:
                self._restore_checkpoint(rollback_cp)
        self._checkpoints.clear()
        self._burst_until_t = max(self._burst_until_t, t + _BURST_COOLDOWN_S)
        self._in_burst = True
        self._pm_3s_buf.clear()
        self._dv_dt_mps2 = 0.0
        self._speed_smooth_mps = None
        if trim_from_t is not None:
            self._trim_history_from(trim_from_t)

    def _record_telemetry_arrival(self, t: float) -> None:
        if self._last_telemetry_t is not None and t > self._last_telemetry_t:
            if (t - self._last_telemetry_t) > _BURST_GAP_S:
                self._enter_burst_quarantine(t)
        if self._last_telemetry_t is None or t > self._last_telemetry_t:
            self._last_telemetry_t = t
        self._in_burst = t <= self._burst_until_t

    def _record_trainer_speed_arrival(self, t: float) -> None:
        if self._speed_arrival_times and t < self._speed_arrival_times[-1]:
            if (self._speed_arrival_times[-1] - t) > _BURST_WINDOW_S:
                return
            idx = len(self._speed_arrival_times)
            while idx > 0 and self._speed_arrival_times[idx - 1] > t:
                idx -= 1
            self._speed_arrival_times.insert(idx, t)
        else:
            self._speed_arrival_times.append(t)
        latest_t = self._speed_arrival_times[-1]
        while self._speed_arrival_times and (latest_t - self._speed_arrival_times[0]) > _BURST_WINDOW_S:
            self._speed_arrival_times.pop(0)
        if len(self._speed_arrival_times) >= _BURST_MIN_PACKETS:
            trim_from_t = None if self._in_burst else self._speed_arrival_times[0]
            self._enter_burst_quarantine(latest_t, trim_from_t=trim_from_t)

    def _apply_erg_mode_and_target(self, t: float, dec: Dict[str, Any]) -> None:
        # Determine resistance mode carefully so standard level (0..9) or sim mode is never treated as ERG watts
        mode = dec.get("resistanceMode")
        if mode is None:
            mode = dec.get("trainerMode")
        is_erg_mode = mode == 2 or (isinstance(mode, str) and mode.strip().lower() == "erg")
        is_non_erg_mode = (
            (isinstance(mode, int) and not isinstance(mode, bool) and mode in (0, 1, 3))
            or (
                isinstance(mode, str)
                and mode.strip().lower() in ("standard", "resistance", "simulation", "sim", "basic")
            )
        )

        explicit_erg: Optional[float] = None
        for key in ("ergTargetW", "targetPowerW", "targetPower", "watts"):
            val = _to_float(dec.get(key))
            if val is not None:
                explicit_erg = val
                break

        if explicit_erg is not None:
            self._update_erg_target(t, explicit_erg)
        elif is_erg_mode:
            tgt = _to_float(dec.get("target"))
            if tgt is not None:
                self._update_erg_target(t, tgt)
        elif is_non_erg_mode:
            self._erg_target_w = None

    def _update_speed(self, t: float, v: float) -> None:
        if v < 0.0 or v > 60.0:
            return
        if self._in_burst:
            self._speed_mps = v
            self._speed_smooth_mps = v
            self._dv_dt_mps2 = 0.0
            self._last_speed_t = t
            return
        if self._last_speed_t is not None and t > self._last_speed_t:
            dt = t - self._last_speed_t
            if dt >= 0.05:
                prev_sm = self._speed_smooth_mps if self._speed_smooth_mps is not None else v
                alpha = _clamp(dt / 0.75, 0.1, 1.0)
                new_sm = prev_sm + alpha * (v - prev_sm)
                raw_dvdt = (new_sm - prev_sm) / max(dt, 0.25)
                self._dv_dt_mps2 = _clamp(raw_dvdt, -10.0, 10.0)
                self._speed_smooth_mps = new_sm
        else:
            self._speed_smooth_mps = v
        self._speed_mps = v
        self._last_speed_t = t

    def _update_servo(self, servo: float) -> None:
        if servo < 0.0 or servo > 3000.0:
            return
        if self._prev_servo_for_move is not None:
            if abs(servo - self._prev_servo_for_move) >= _SERVO_MOVE_THRESHOLD:
                self._servo_moves += 1
                self._prev_servo_for_move = servo
        else:
            self._prev_servo_for_move = servo
        self._servo_pos = servo

    def _update_erg_target(self, t: float, new_target: float) -> None:
        if new_target < 0.0 or new_target > 4000.0:
            return
        prev_target = self._erg_target_w
        self._erg_target_w = new_target
        if prev_target is None or prev_target <= 0.0 or new_target <= 0.0:
            if self._last_step_t is None and new_target > 0.0:
                self._last_step_t = t
            return
        delta_w = new_target - prev_target
        if abs(delta_w) >= _STEP_MIN_DELTA_W:
            # Finalize any previously open step as unsettled
            self._active_step = None
            step = StepEventSummary(
                index=len(self._steps),
                t_s=round(t, 3),
                from_w=round(prev_target, 2),
                to_w=round(new_target, 2),
                delta_w=round(delta_w, 2),
                settle_t5_s=None,
                overshoot_w=0.0,
                settled=False,
            )
            self._steps.append(step)
            self._active_step = _ActiveStep(
                summary=step,
                direction=1.0 if delta_w > 0.0 else -1.0,
            )
            self._last_step_t = t

    def _start_disturbance(
        self,
        t: float,
        kind: Literal["cadence", "shift", "marker"],
        target_w: float,
        detail: Optional[str] = None,
    ) -> None:
        if self._last_disturbance_t is not None and (t - self._last_disturbance_t) < _DISTURBANCE_COOLDOWN_S:
            return
        ev = DisturbanceEventSummary(
            index=len(self._disturbances),
            t_s=round(t, 3),
            kind=kind,
            target_w=round(target_w, 2),
            detail=detail,
            recovery_s=None,
            recovered=False,
        )
        self._disturbances.append(ev)
        self._active_disturbance = _ActiveDisturbance(summary=ev)
        self._last_disturbance_t = t

    def _update_cadence(self, t: float, cadence_rpm: float, from_pm: bool) -> None:
        if cadence_rpm < 0.0 or cadence_rpm > 250.0:
            return
        if from_pm:
            prev_cad = self._pm_cadence_rpm
            prev_t = self._last_pm_cad_t
            self._pm_cadence_rpm = cadence_rpm
            self._last_pm_cad_t = t
            if (
                prev_cad is not None
                and prev_t is not None
                and (t - prev_t) <= 5.0
                and abs(cadence_rpm - prev_cad) >= _CADENCE_JUMP_RPM
                and self._erg_target_w is not None
                and self._erg_target_w > 0.0
                and (self._last_step_t is None or (t - self._last_step_t) >= 3.0)
            ):
                self._start_disturbance(
                    t,
                    kind="cadence",
                    target_w=self._erg_target_w,
                    detail=f"cadence {prev_cad:.0f}->{cadence_rpm:.0f} rpm",
                )
        else:
            self._trainer_cadence_rpm = cadence_rpm

    def _apply_mag_cal(self, mag_cal: Dict[str, Any]) -> None:
        self._fec_mag_cal.update(mag_cal)
        mt = mag_cal.get("magnetType")
        if isinstance(mt, str) and mt.lower() in ("large", "small"):
            self._magnet_explicit_from_mag_cal = True
            self._set_magnet_type(mt)
        if not mag_cal.get("uninitialized", False):
            k_gap = _to_float(mag_cal.get("kGap"))
            if k_gap is not None and 0.25 <= k_gap <= 2.5:
                self._k_gap_override = k_gap
                self._model.k_gap = k_gap
        drum_dt = _to_float(mag_cal.get("drumDeltaTC"))
        if drum_dt is not None and self._elapsed_s <= 2.0 and self._drum_delta_t_c == 0.0:
            self._drum_delta_t_c = _clamp(drum_dt, 0.0, _MAX_DELTA_T_C)

    def _update_pm_sample(self, t: float, pm_w: float) -> None:
        if pm_w < 0.0 or pm_w > 3500.0:
            return
        self._has_pm_data = True
        self._last_pm_t = t
        self._pm_watts = pm_w
        if self._in_burst:
            return
        self._append_pm_history(t, pm_w)

        # Update 3 s rolling PM mean
        self._pm_3s_buf.append((t, pm_w))
        while self._pm_3s_buf and (t - self._pm_3s_buf[0][0]) > _PM_3S_WINDOW_S:
            self._pm_3s_buf.popleft()
        pm_3s = sum(w for _, w in self._pm_3s_buf) / len(self._pm_3s_buf)
        self._pm_3s = pm_3s

        # Update active step tracking
        if self._active_step is not None:
            astep = self._active_step
            err_step = pm_3s - astep.summary.to_w
            excursion = astep.direction * err_step
            if excursion > astep.max_excursion_w:
                astep.max_excursion_w = excursion
                astep.summary.overshoot_w = round(astep.max_excursion_w, 2)
            if abs(err_step) <= _STEP_SETTLE_BAND_W:
                if astep.hold_start_t is None:
                    astep.hold_start_t = t
                elif (t - astep.hold_start_t) >= _STEP_SETTLE_HOLD_S:
                    astep.summary.settled = True
                    astep.summary.settle_t5_s = round(max(0.0, astep.hold_start_t - astep.summary.t_s), 2)
                    self._active_step = None
            else:
                astep.hold_start_t = None

        # Update active disturbance tracking
        if self._active_disturbance is not None:
            adist = self._active_disturbance
            if t > adist.summary.t_s:
                if abs(pm_3s - adist.summary.target_w) <= _STEP_SETTLE_BAND_W:
                    adist.summary.recovered = True
                    adist.summary.recovery_s = round(t - adist.summary.t_s, 2)
                    self._active_disturbance = None
                elif (t - adist.summary.t_s) > _DISTURBANCE_TIMEOUT_S:
                    self._active_disturbance = None

        # Update steady-state metrics
        if (
            self._speed_mps is not None
            and self._speed_mps > _STEADY_MIN_SPEED_MPS
            and self._erg_target_w is not None
            and self._erg_target_w > 0.0
            and (self._last_step_t is None or (t - self._last_step_t) >= _STEADY_SETTLE_WAIT_S)
            and self._active_disturbance is None
        ):
            e = pm_3s - self._erg_target_w
            self._steady_samples += 1
            self._steady_sum_e += e
            self._steady_sum_e2 += e * e
            if abs(e) <= 5.0:
                self._steady_within_5 += 1
            if abs(e) <= 10.0:
                self._steady_within_10 += 1
            zone = _classify_zone(self._servo_pos)
            if zone is not None:
                self._zone_sums[zone][0] += e
                self._zone_sums[zone][1] += 1.0
            tgt_key = int(round(self._erg_target_w))
            wf = self._target_welford.get(tgt_key)
            if wf is None:
                wf = _WelfordState()
                self._target_welford[tgt_key] = wf
            wf.update(pm_3s)

        # Online gated Huber-weighted RLS update
        self._maybe_update_rls(t, pm_w)

    def _maybe_update_rls(self, t: float, pm_w: float) -> None:
        if self._speed_mps is None or self._servo_pos is None:
            return
        v = self._speed_mps
        servo = self._servo_pos
        if (
            v <= _RLS_MIN_SPEED_MPS
            or pm_w <= _RLS_MIN_PM_W
            or servo >= _RLS_MAX_SERVO
            or abs(self._dv_dt_mps2) >= _RLS_MAX_ABS_DVDT
        ):
            return
        if self._rls_last_t is not None and (t - self._rls_last_t) < _RLS_MIN_DT_S:
            return
        _, p_mag, p_model = self._compute_model_components()
        if p_mag is None or p_model is None:
            return

        y = pm_w - p_model
        if not math.isfinite(y):
            return
        phi = np.array([1.0, v, p_mag], dtype=float)
        r_prior = y - float(phi @ self._theta)
        abs_r = abs(r_prior)
        w = 1.0 if abs_r <= _RLS_HUBER_DELTA_W else _RLS_HUBER_DELTA_W / max(abs_r, 1e-9)

        p_phi = self._cov_p @ phi
        denom = (_RLS_LAMBDA / w) + float(phi @ p_phi)
        if not math.isfinite(denom) or denom <= 1e-12:
            return

        k_gain = p_phi / denom
        theta_next = self._theta + k_gain * r_prior
        for idx, (lo, hi) in enumerate(_RLS_BOUNDS):
            theta_next[idx] = _clamp(float(theta_next[idx]), lo, hi)

        p_next = (self._cov_p - np.outer(k_gain, p_phi)) / _RLS_LAMBDA
        p_next = 0.5 * (p_next + p_next.T)
        if not (np.all(np.isfinite(theta_next)) and np.all(np.isfinite(p_next))):
            return
        diag = np.maximum(np.diag(p_next), 1e-9)
        np.fill_diagonal(p_next, diag)
        tr = float(np.trace(p_next))
        if tr > _RLS_TRACE_CAP and tr > 0.0:
            p_next = p_next * (_RLS_TRACE_CAP / tr)

        self._theta = theta_next
        self._cov_p = p_next
        self._rls_updates += 1
        self._rls_last_t = t

        r_post = y - float(phi @ self._theta)
        self._rls_sum_raw_e2 += y * y
        self._rls_sum_corr_e2 += r_post * r_post
        if len(self._rls_samples) < self._rls_samples_max:
            self._rls_samples.append((y, v, p_mag))

    def process_line(self, raw_line: str) -> bool:
        """Parse one JSONL line safely and process it; returns False on blank/malformed lines."""
        if not isinstance(raw_line, str):
            return False
        stripped = raw_line.strip()
        if not stripped:
            return False
        try:
            record = json.loads(stripped)
        except (ValueError, TypeError):
            return False
        if not isinstance(record, dict):
            return False
        return self.process_record(record)

    def process_record(self, record: Dict[str, Any]) -> bool:
        """Process a single decoded ``antRecorder.ts`` JSONL record dict."""
        if not isinstance(record, dict):
            return False
        rec_type = record.get("type")
        if not isinstance(rec_type, str):
            return False

        self._lines_processed += 1

        if rec_type in ("session", "meta"):
            self._handle_session_or_meta(record)
            return True

        t = self._extract_elapsed_s(record)
        self._advance_time(t)

        if rec_type == "packet":
            self._handle_packet(record, t)
        elif rec_type == "ble":
            self._handle_ble(record, t)
        elif rec_type == "marker":
            self._handle_marker(record, t)
        elif rec_type == "session_end":
            self._duration_s = max(self._duration_s, t)
        else:
            return True

        _, _, p_model = self._compute_model_components()
        self._model_watts = p_model
        return True

    def _handle_session_or_meta(self, record: Dict[str, Any]) -> None:
        started_ms = _to_float(record.get("startedMs"))
        if started_ms is not None and self._started_ms is None:
            self._started_ms = started_ms
        if isinstance(record.get("fecSettings"), dict):
            self._fec_settings.update(record["fecSettings"])
        if isinstance(record.get("fecMagCal"), dict):
            self._apply_mag_cal(record["fecMagCal"])
        raw_meta = record.get("rideMetadata") or record.get("metadata")
        if isinstance(raw_meta, dict):
            merged: Dict[str, Any] = {}
            if self.metadata is not None:
                merged.update(self.metadata.model_dump(exclude_none=True))
            merged.update({k: v for k, v in raw_meta.items() if v is not None})
            try:
                self.metadata = RideUserMetadata.model_validate(merged)
                if not self._magnet_explicit_from_mag_cal:
                    self._set_magnet_type(self.metadata.magnetType)
            except Exception:
                pass
        em = _to_float(record.get("elapsedMs"))
        if em is not None:
            self._advance_time(max(0.0, em / 1000.0))

    def _handle_packet(self, record: Dict[str, Any], t: float) -> None:
        self._packet_count += 1
        direction = record.get("dir", "RX")
        if direction != "RX":
            return
        self._record_telemetry_arrival(t)

        src = record.get("src")
        if src is None:
            src = record.get("source")
        if not src:
            dev_type = record.get("device_type")
            if dev_type == 17 or (isinstance(dev_type, str) and dev_type.strip().lower() == "fec"):
                src = "trainer"
            elif dev_type == 11 or (
                isinstance(dev_type, str) and dev_type.strip().lower() in ("bp", "bike_power")
            ):
                src = "power_meter"
        raw_page = record.get("page")
        page: Optional[int] = None
        if isinstance(raw_page, (int, float)) and not isinstance(raw_page, bool) and math.isfinite(raw_page):
            page = int(raw_page)
        dec_raw = record.get("decoded")
        dec: Dict[str, Any] = dict(dec_raw) if isinstance(dec_raw, dict) else {}

        raw_hex = record.get("hex")
        if raw_hex is None:
            raw_hex = record.get("raw_hex")
        raw_bytes = _parse_hex_bytes(raw_hex)
        if raw_bytes is not None and len(raw_bytes) >= 8:
            if page is None:
                page = raw_bytes[0]
            fallback: Dict[str, Any] = {}
            if src == "trainer":
                fallback = _decode_trainer_page_from_hex(page, raw_bytes)
            elif src == "power_meter":
                fallback = _decode_pm_page_from_hex(page, raw_bytes)
            for k, v in fallback.items():
                dec.setdefault(k, v)

        if src == "trainer":
            if page == _PAGE_IRT_MAG_CAL:
                self._apply_mag_cal(dec)
                return

            self._trainer_seen = True
            if self._first_trainer_t is None:
                self._first_trainer_t = t

            if self._in_burst:
                if page == _PAGE_GENERAL_FE_DATA and _to_float(dec.get("speedMps")) is not None:
                    self._record_trainer_speed_arrival(t)
                return

            self._capture_checkpoint(t)

            if page == _PAGE_GENERAL_FE_DATA:
                speed = _to_float(dec.get("speedMps"))
                if speed is not None:
                    self._record_trainer_speed_arrival(t)
                    if self._in_burst:
                        return
                    self._update_speed(t, speed)
                    _, _, p_model = self._compute_model_components()
                    if p_model is not None:
                        self._append_model_history(t, p_model)

            elif page == _PAGE_SPECIFIC_TRAINER_DATA:
                tw = _to_float(dec.get("instantPowerW"))
                if tw is not None and 0.0 <= tw <= 4000.0:
                    self._trainer_watts = tw
                cad = _to_float(dec.get("cadenceRpm"))
                if cad is not None:
                    self._update_cadence(t, cad, from_pm=False)

            elif page == _PAGE_IRT_EXTRA_INFO:
                target_srv = _to_float(dec.get("targetServoPosition"))
                if target_srv is not None:
                    self._target_servo_pos = target_srv
                srv = _to_float(dec.get("servoPosition"))
                if srv is not None:
                    self._update_servo(srv)
                    _, _, p_model = self._compute_model_components()
                    if p_model is not None:
                        self._append_model_history(t, p_model)

                temp = _to_float(dec.get("temperature"))
                if temp is not None:
                    self._pcb_temp_c = temp

                if "powerMeterConnected" in dec and isinstance(dec["powerMeterConnected"], bool):
                    self._pm_paired = dec["powerMeterConnected"]
                elif "pmPaired" in dec and isinstance(dec["pmPaired"], bool):
                    self._pm_paired = dec["pmPaired"]

                self._apply_erg_mode_and_target(t, dec)

        elif src == "power_meter":
            if self._in_burst:
                return
            self._capture_checkpoint(t)
            if page == _PAGE_BIKE_POWER_ONLY or "instantPowerW" in dec:
                pm_w = _to_float(dec.get("instantPowerW"))
                if pm_w is not None:
                    self._update_pm_sample(t, pm_w)
                cad = _to_float(dec.get("cadenceRpm"))
                if cad is not None:
                    self._update_cadence(t, cad, from_pm=True)

    def _handle_ble(self, record: Dict[str, Any], t: float) -> None:
        self._packet_count += 1
        direction = record.get("dir", "NOTIFY")
        if isinstance(direction, str) and direction.upper() in ("TX", "WRITE"):
            return

        raw_bytes = _parse_hex_bytes(record.get("hex"))
        char_uuid = record.get("charUuid")
        char_uuid_l = char_uuid.lower() if isinstance(char_uuid, str) else ""
        dec_raw = record.get("decoded")
        admin_page: Optional[int] = None
        admin_dec: Dict[str, Any] = {}
        if (
            raw_bytes is not None
            and "e8990003" in char_uuid_l
            and len(raw_bytes) >= 10
            and raw_bytes[0] == 0x00
        ):
            page_bytes = raw_bytes[2:10]
            admin_page = page_bytes[0]
            admin_dec = _decode_trainer_page_from_hex(admin_page, page_bytes)
            if admin_page == _PAGE_IRT_MAG_CAL and admin_dec:
                self._apply_mag_cal(admin_dec)
                return

        is_f7 = admin_page == 0xF7 or (isinstance(dec_raw, str) and "0xf7" in dec_raw.lower())

        dec: Dict[str, Any] = {}
        if isinstance(dec_raw, dict):
            dec = dict(dec_raw)
        elif isinstance(dec_raw, str):
            s = dec_raw.strip()
            if s.startswith("{"):
                try:
                    parsed = json.loads(s)
                    if isinstance(parsed, dict):
                        dec = parsed
                except (ValueError, TypeError):
                    pass
            if not dec:
                for m in _BLE_KV_RE.finditer(s):
                    k = m.group("key").lower()
                    val = _to_float(m.group("val"))
                    if val is None:
                        continue
                    if k in ("speed", "speedmps"):
                        dec["speedMps"] = val
                    elif k in ("power", "powerw", "instantpowerw"):
                        dec["instantPowerW"] = val
                    elif k in ("pm", "pmwatts"):
                        dec["pmWatts"] = val
                    elif k in ("cadence", "cadencerpm"):
                        dec["cadenceRpm"] = val
                    elif k in ("servo", "servoposition"):
                        if is_f7:
                            dec["targetServoPosition"] = val
                        else:
                            dec["servoPosition"] = val
                    elif k in ("target", "erg", "ergtargetw"):
                        dec["ergTargetW"] = val

        if raw_bytes is not None and isinstance(char_uuid, str):
            for k, v in _decode_ble_hex(char_uuid, raw_bytes).items():
                dec.setdefault(k, v)
        if admin_page == _PAGE_IRT_EXTRA_INFO and admin_dec:
            for k, v in admin_dec.items():
                dec.setdefault(k, v)

        if not dec:
            return
        self._record_telemetry_arrival(t)

        speed = _to_float(dec.get("speedMps") if "speedMps" in dec else dec.get("speed_mps"))
        if speed is not None:
            self._trainer_seen = True
            if self._first_trainer_t is None:
                self._first_trainer_t = t

        if self._in_burst:
            if speed is not None:
                self._record_trainer_speed_arrival(t)
            return

        self._capture_checkpoint(t)

        if speed is not None:
            self._record_trainer_speed_arrival(t)
            if self._in_burst:
                return
            self._update_speed(t, speed)

        target_srv = _to_float(dec.get("targetServoPosition"))
        if target_srv is not None:
            self._target_servo_pos = target_srv

        srv = None if is_f7 else _to_float(dec.get("servoPosition") if "servoPosition" in dec else dec.get("servo"))
        if srv is not None:
            self._update_servo(srv)

        if admin_page == _PAGE_IRT_EXTRA_INFO:
            temp = _to_float(dec.get("temperature"))
            if temp is not None:
                self._pcb_temp_c = temp
            if "powerMeterConnected" in dec and isinstance(dec["powerMeterConnected"], bool):
                self._pm_paired = dec["powerMeterConnected"]

        tw = _to_float(dec.get("instantPowerW") if "instantPowerW" in dec else dec.get("trainerWatts"))
        if tw is not None and 0.0 <= tw <= 4000.0:
            self._trainer_watts = tw

        self._apply_erg_mode_and_target(t, dec)

        cad = _to_float(dec.get("cadenceRpm") if "cadenceRpm" in dec else dec.get("cadence"))
        if cad is not None:
            self._update_cadence(t, cad, from_pm=("pmWatts" in dec or "pm_watts" in dec))

        pm_w = _to_float(dec.get("pmWatts") if "pmWatts" in dec else dec.get("pm_watts"))
        if pm_w is not None:
            self._update_pm_sample(t, pm_w)

        if speed is not None or srv is not None:
            _, _, p_model = self._compute_model_components()
            if p_model is not None:
                self._append_model_history(t, p_model)

    def _handle_marker(self, record: Dict[str, Any], t: float) -> None:
        self._marker_count += 1
        label = record.get("label")
        if not isinstance(label, str):
            return
        label_l = label.strip().lower()
        is_dist = label_l in _DISTURBANCE_MARKERS or label_l.startswith("shift")
        if is_dist and self._erg_target_w is not None and self._erg_target_w > 0.0:
            if "shift" in label_l:
                kind: Literal["cadence", "shift", "marker"] = "shift"
            elif "cadence" in label_l:
                kind = "cadence"
            else:
                kind = "marker"
            self._start_disturbance(t, kind=kind, target_w=self._erg_target_w, detail=label.strip())

    def _estimate_pm_lag(self, window_s: Optional[float]) -> Tuple[Optional[float], Optional[float]]:
        if len(self._model_hist_t) < 6 or len(self._pm_hist_t) < 6:
            return None, None
        t_start = max(self._model_hist_t[0], self._pm_hist_t[0])
        t_end = min(self._model_hist_t[-1], self._pm_hist_t[-1])
        if window_s is not None and (t_end - t_start) > window_s:
            t_start = t_end - window_s
        if (t_end - t_start) < _LAG_MIN_GRID_POINTS * _LAG_GRID_DT_S:
            return None, None

        grid = np.arange(t_start, t_end + 1e-9, _LAG_GRID_DT_S, dtype=float)
        if len(grid) < _LAG_MIN_GRID_POINTS:
            return None, None

        m_sig = np.interp(grid, self._model_hist_t, self._model_hist_w)
        p_sig = np.interp(grid, self._pm_hist_t, self._pm_hist_w)
        if not (np.all(np.isfinite(m_sig)) and np.all(np.isfinite(p_sig))):
            return None, None
        if float(np.std(m_sig)) < _LAG_MIN_STD_W or float(np.std(p_sig)) < _LAG_MIN_STD_W:
            return None, None

        m_dm = m_sig - np.mean(m_sig)
        p_dm = p_sig - np.mean(p_sig)

        k_min = int(round(_LAG_MIN_S / _LAG_GRID_DT_S))
        k_max = int(round(_LAG_MAX_S / _LAG_GRID_DT_S))

        best_k: Optional[int] = None
        best_r = -2.0
        n = len(grid)
        for k in range(k_min, k_max + 1):
            if k >= 0:
                if n - k < _LAG_MIN_GRID_POINTS // 2:
                    continue
                a = m_dm[: n - k]
                b = p_dm[k:]
            else:
                if n + k < _LAG_MIN_GRID_POINTS // 2:
                    continue
                a = m_dm[-k:]
                b = p_dm[: n + k]
            denom = float(np.linalg.norm(a) * np.linalg.norm(b))
            if denom <= 1e-9 or not math.isfinite(denom):
                continue
            r = float(np.dot(a, b) / denom)
            if math.isfinite(r) and r > best_r:
                best_r = r
                best_k = k

        if best_k is None or best_r < _LAG_MIN_CORR:
            return None, None
        return round(best_k * _LAG_GRID_DT_S, 2), round(best_r, 3)

    def _compute_zone_biases(self) -> Dict[str, float]:
        out: Dict[str, float] = {}
        for z in ("mag_off", "light", "high"):
            total_e, cnt = self._zone_sums[z]
            if cnt > 0.0:
                out[z] = round(total_e / cnt, 2)
        return out

    def _compute_metrics(self) -> LiveRollingMetrics:
        n = self._steady_samples
        bias: Optional[float] = None
        rmse: Optional[float] = None
        w5: Optional[float] = None
        w10: Optional[float] = None
        if n > 0:
            bias = round(self._steady_sum_e / n, 2)
            rmse = round(math.sqrt(max(0.0, self._steady_sum_e2 / n)), 2)
            w5 = round(100.0 * self._steady_within_5 / n, 1)
            w10 = round(100.0 * self._steady_within_10 / n, 1)

        z_biases = self._compute_zone_biases()
        spread: Optional[float] = None
        if len(z_biases) >= 2:
            spread = round(max(z_biases.values()) - min(z_biases.values()), 2)

        moves_per_min: Optional[float] = None
        if self._elapsed_s >= 5.0:
            moves_per_min = round(self._servo_moves / (self._elapsed_s / 60.0), 1)

        settled_t5 = [s.settle_t5_s for s in self._steps if s.settled and s.settle_t5_s is not None]
        latest_t5 = settled_t5[-1] if settled_t5 else None
        mean_t5 = round(sum(settled_t5) / len(settled_t5), 2) if settled_t5 else None
        latest_over = self._steps[-1].overshoot_w if self._steps else None

        recovered = [d.recovery_s for d in self._disturbances if d.recovered and d.recovery_s is not None]
        latest_rec = recovered[-1] if recovered else None

        return LiveRollingMetrics(
            steady_samples=n,
            steady_bias_w=bias,
            steady_rmse_3s_w=rmse,
            within_5w_pct=w5,
            within_10w_pct=w10,
            cross_zone_spread_w=spread,
            servo_moves_per_min=moves_per_min,
            step_count=len(self._steps),
            latest_step_settle_t5_s=latest_t5,
            mean_step_settle_t5_s=mean_t5,
            latest_step_overshoot_w=latest_over,
            disturbance_count=len(self._disturbances),
            latest_disturbance_recovery_s=latest_rec,
        )

    def _compute_rls_theta(self) -> LiveRlsTheta:
        rmse_raw: Optional[float] = None
        rmse_corr: Optional[float] = None
        if self._rls_updates > 0:
            rmse_raw = round(math.sqrt(max(0.0, self._rls_sum_raw_e2 / self._rls_updates)), 2)
            rmse_corr = round(math.sqrt(max(0.0, self._rls_sum_corr_e2 / self._rls_updates)), 2)
        return LiveRlsTheta(
            c0_w=round(float(self._theta[0]), 3),
            delta_f_n=round(float(self._theta[1]), 4),
            kappa=round(float(self._theta[2]), 5),
            trace_p=round(float(np.trace(self._cov_p)), 3),
            update_count=self._rls_updates,
            rmse_raw_w=rmse_raw,
            rmse_corrected_w=rmse_corr,
        )

    def _compute_model_comparison_a3(self) -> List[ModelComparisonEntry]:
        if not self._rls_samples:
            return []
        arr = np.asarray(self._rls_samples, dtype=float)
        y = arr[:, 0]
        v = arr[:, 1]
        p_mag = arr[:, 2]
        n = int(len(y))

        def _entry(name: str, resid: np.ndarray) -> ModelComparisonEntry:
            return ModelComparisonEntry(
                name=name,
                n_samples=n,
                bias_w=round(float(np.mean(resid)), 2),
                rmse_w=round(float(np.sqrt(np.mean(resid * resid))), 2),
                mae_w=round(float(np.mean(np.abs(resid))), 2),
            )

        c0_mean = float(np.mean(y))
        theta_pred = self._theta[0] + self._theta[1] * v + self._theta[2] * p_mag
        return [
            _entry("raw_model", y),
            _entry("constant_offset_c0", y - c0_mean),
            _entry("rls_3param", y - theta_pred),
        ]

    def _compute_rider_floor_a9(self) -> Optional[float]:
        total_n = 0
        total_m2 = 0.0
        for wf in self._target_welford.values():
            if wf.count >= 2:
                total_n += wf.count - 1
                total_m2 += wf.m2
        if total_n <= 0:
            return None
        return round(math.sqrt(max(0.0, total_m2 / total_n)), 2)

    def _build_feedback(
        self,
        metrics: LiveRollingMetrics,
        rls: LiveRlsTheta,
    ) -> List[LiveFeedbackItem]:
        items: List[LiveFeedbackItem] = []

        # Metadata reminder
        if self.metadata is None or self.metadata.pmZeroOffsetDone is not True:
            items.append(
                LiveFeedbackItem(
                    id="meta-pm-zero-offset",
                    severity="info",
                    category="metadata",
                    message="Confirm power meter zero-offset before riding for accurate ERG validation.",
                )
            )

        # Missing PM stream warning
        if (
            self._trainer_seen
            and self._first_trainer_t is not None
            and (self._elapsed_s - self._first_trainer_t) >= 15.0
            and not self._has_pm_data
        ):
            items.append(
                LiveFeedbackItem(
                    id="pm-missing-stream",
                    severity="alert",
                    category="pm",
                    message="Trainer connected for >15 s without external power meter packets.",
                )
            )

        # Tracking quality
        if metrics.steady_samples >= 5 and metrics.steady_rmse_3s_w is not None and metrics.steady_bias_w is not None:
            rmse = metrics.steady_rmse_3s_w
            bias = metrics.steady_bias_w
            if rmse <= 5.0 and abs(bias) <= 3.0:
                items.append(
                    LiveFeedbackItem(
                        id="tracking-ok",
                        severity="ok",
                        category="tracking",
                        message=f"On target (bias {bias:+.1f} W, 3 s RMSE {rmse:.1f} W).",
                    )
                )
            elif rmse <= 10.0 and abs(bias) <= 6.0:
                items.append(
                    LiveFeedbackItem(
                        id="tracking-warn",
                        severity="info",
                        category="tracking",
                        message=f"Slightly off target (bias {bias:+.1f} W, 3 s RMSE {rmse:.1f} W).",
                    )
                )
            else:
                items.append(
                    LiveFeedbackItem(
                        id="tracking-alert",
                        severity="warn",
                        category="tracking",
                        message=f"Large error in steady ERG tracking (bias {bias:+.1f} W, 3 s RMSE {rmse:.1f} W).",
                    )
                )

        # Step settle quality
        if metrics.latest_step_settle_t5_s is not None:
            t5 = metrics.latest_step_settle_t5_s
            if t5 <= 3.0:
                items.append(
                    LiveFeedbackItem(
                        id="step-fast",
                        severity="ok",
                        category="step",
                        message=f"Fast step settle (t5 = {t5:.1f} s).",
                    )
                )
            elif t5 <= 8.0:
                items.append(
                    LiveFeedbackItem(
                        id="step-moderate",
                        severity="info",
                        category="step",
                        message=f"Moderate step settle (t5 = {t5:.1f} s).",
                    )
                )
            else:
                items.append(
                    LiveFeedbackItem(
                        id="step-slow",
                        severity="warn",
                        category="step",
                        message=f"Slow step settle (t5 = {t5:.1f} s > 8 s).",
                    )
                )

        # Model bias / RLS theta suggestion
        if rls.update_count >= 10 and (
            abs(rls.c0_w) >= 8.0 or abs(rls.kappa) >= 0.05 or abs(rls.delta_f_n) >= 1.5
        ):
            severity: Literal["info", "warn"] = (
                "warn" if (abs(rls.c0_w) >= 15.0 or abs(rls.kappa) >= 0.10) else "info"
            )
            items.append(
                LiveFeedbackItem(
                    id="model-rls-bias",
                    severity=severity,
                    category="model",
                    message=(
                        f"RLS model correction suggested: c0={rls.c0_w:+.1f} W, "
                        f"dF={rls.delta_f_n:+.2f} N, kappa={rls.kappa:+.3f} "
                        f"({rls.update_count} updates)."
                    ),
                )
            )

        # Servo chatter warning
        if metrics.servo_moves_per_min is not None and metrics.servo_moves_per_min > 30.0:
            items.append(
                LiveFeedbackItem(
                    id="servo-chatter",
                    severity="warn",
                    category="servo",
                    message=f"High servo activity ({metrics.servo_moves_per_min:.0f} moves/min); check for hunting/chatter.",
                )
            )

        # Thermal drift note
        if self._drum_delta_t_c >= 15.0:
            items.append(
                LiveFeedbackItem(
                    id="thermal-heating",
                    severity="info",
                    category="thermal",
                    message=f"Virtual drum ΔT = {self._drum_delta_t_c:.1f} °C; thermal compensation active.",
                )
            )

        return items

    def _current_telemetry(self) -> LiveTelemetryState:
        cad = self._pm_cadence_rpm if self._pm_cadence_rpm is not None else self._trainer_cadence_rpm
        return LiveTelemetryState(
            elapsed_s=round(self._elapsed_s, 3),
            speed_mps=round(self._speed_mps, 3) if self._speed_mps is not None else None,
            servo_pos=round(self._servo_pos, 1) if self._servo_pos is not None else None,
            erg_target_w=round(self._erg_target_w, 1) if self._erg_target_w is not None else None,
            pm_watts=round(self._pm_watts, 1) if self._pm_watts is not None else None,
            trainer_watts=round(self._trainer_watts, 1) if self._trainer_watts is not None else None,
            model_watts=round(self._model_watts, 1) if self._model_watts is not None else None,
            cadence_rpm=round(cad, 1) if cad is not None else None,
            drum_delta_t_c=round(self._drum_delta_t_c, 2),
            pm_paired=self._pm_paired,
            zone=_classify_zone(self._servo_pos),
        )

    def snapshot(self) -> LiveAnalysisSnapshot:
        """Build a point-in-time live ERG telemetry and metrics snapshot."""
        if (
            self._has_pm_data
            and (self._last_lag_compute_t is None or (self._elapsed_s - self._last_lag_compute_t) >= 2.0)
        ):
            lag_s, lag_corr = self._estimate_pm_lag(window_s=_LAG_LIVE_WINDOW_S)
            self._cached_lag_s = lag_s
            self._cached_lag_corr = lag_corr
            self._last_lag_compute_t = self._elapsed_s

        metrics = self._compute_metrics()
        rls = self._compute_rls_theta()
        feedback = self._build_feedback(metrics, rls)
        return LiveAnalysisSnapshot(
            ride_id=self.ride_id,
            updated_at=_utc_now_iso(),
            lines_processed=self._lines_processed,
            packet_count=self._packet_count,
            marker_count=self._marker_count,
            telemetry=self._current_telemetry(),
            metrics=metrics,
            rls_theta=rls,
            pm_lag_s=self._cached_lag_s,
            feedback=feedback,
        )

    def summary(self) -> RideSummaryReport:
        """Build the finalized ride summary report."""
        metrics = self._compute_metrics()
        rls = self._compute_rls_theta()
        lag_s, lag_corr = self._estimate_pm_lag(window_s=None)
        feedback = self._build_feedback(metrics, rls)
        return RideSummaryReport(
            ride_id=self.ride_id,
            generated_at=_utc_now_iso(),
            magnet_type=self.magnet_type,
            duration_s=round(self._duration_s, 2),
            total_lines=self._lines_processed,
            total_packets=self._packet_count,
            marker_count=self._marker_count,
            has_pm_data=self._has_pm_data,
            baseline_a0=metrics,
            pm_lag_a2_s=lag_s,
            pm_lag_a2_corr=lag_corr,
            rls_theta=rls,
            model_comparison_a3=self._compute_model_comparison_a3(),
            rider_floor_a9_3s_std_w=self._compute_rider_floor_a9(),
            zone_biases_w=self._compute_zone_biases(),
            steps=list(self._steps),
            disturbances=list(self._disturbances),
            feedback=feedback,
            metadata=self.metadata,
        )


def analyze_ride_jsonl_summary(
    ride_id: str,
    raw_jsonl: str,
    magnet_type: str = "large",
    metadata: RideUserMetadata | None = None,
) -> RideSummaryReport:
    """Replay a complete JSONL ride log and return its :class:`RideSummaryReport`."""
    analyzer = LiveErgAnalyzer(ride_id=ride_id, magnet_type=magnet_type, metadata=metadata)
    for line in raw_jsonl.splitlines():
        analyzer.process_line(line)
    return analyzer.summary()
