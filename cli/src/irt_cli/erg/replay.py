"""Exact Python port of v2.9.6 firmware physics (magnet.c, power.c) and ERG loop (resistance.c)."""

from __future__ import annotations

import bisect
import math
from dataclasses import dataclass
from typing import Sequence

from ..protocol import (
    ERG_DIAG_FLAG_ACCEL_REJECT,
    ERG_DIAG_FLAG_DEADBAND_HOLD,
    ERG_DIAG_FLAG_OFFSET_UPDATED,
    ERG_DIAG_FLAG_PM_PAIRED,
    ERG_DIAG_FLAG_PM_VALID,
    ERG_DIAG_FLAG_POWER_LIMITED,
    ERG_DIAG_FLAG_SERVO_MOVING,
    ERG_DIAG_FLAG_SPEED_LOW,
)
from .ingest import BP_PAGE_STANDARD_POWER, RideLog
from .pm import PmPowerWindow, reconstruct_pm_series

# Exact firmware constants (magnet.h, magnet.c, power.c, resistance.c, irt_common.h)
MAGNET_POSITION_OFF = 2000
MAGNET_POSITION_MIN_RESISTANCE = 1600
MAGNET_POSITION_MAX_RESISTANCE = 800
MAG_LUT_STEP = 25

MAG_V_PK0_LARGE_MPS = 7.195
MAG_V_PK0_SMALL_MPS = 9.790
MAG_ALPHA_AL = 0.0040
MAG_ADJUST_GAIN = 0.5
MAG_ADJUST_DEADBAND_WATTS = 2.0
MAG_GAP_OFFSET_UNINIT = -1
MAG_K_GAP_MIN = 0.25
MAG_K_GAP_MAX = 2.50

ROLLER_INERTIA_KG = 11.2
THERMAL_C_DRUM = 2383.0
THERMAL_H0 = 1.14
THERMAL_H1 = 0.504
THERMAL_MAX_DELTA_T = 120.0

PM_OFFSET_GAIN = 0.5
MAX_PM_UPDATE_ACCEL_MPS2 = 0.6
MIN_PM_AVG_SPAN_S = 1.0
MIN_PM_UPDATE_WATTS = 20.0
PM_OFFSET_CLAMP_WATTS = 200.0
AVG_RESET_SERVO_THRESHOLD = 12
MIN_THRESHOLD_MOVE = 2

# Phase 19D-Fast EMA (d2v)^2 standing freeze gate constants (exact match to erg_diag.h)
ERG_STANDING_EMA_ALPHA = 0.20
ERG_STANDING_ASSERT_THRESH_SQ = 0.04      # (0.20 m/s)^2
ERG_STANDING_RELEASE_THRESH_SQ = 0.0225   # (0.15 m/s)^2
ERG_STANDING_MAX_DT_S = 0.50

# target_power_e enum (irt_common.h)
TARGET_AT_POWER = 0
TARGET_SPEED_TOO_LOW = 1
TARGET_SPEED_TOO_HIGH = 2
TARGET_UNDETERMINED = 3

# resistance_mode_t wire values (page 0xF1 bits[7:6] of byte 4)
MODE_PERCENT = 0
MODE_STANDARD = 1
MODE_ERG = 2
MODE_SIM = 3

# Exact v2.9.6 33-point LUTs (0.1 W resolution, positions 800..1600 step 25)
MAG_LUT_A10: tuple[int, ...] = (
    5997, 5879, 5748, 5601, 5438, 5259, 5062, 4849, 4619, 4374, 4114,
    3843, 3563, 3277, 2989, 2702, 2420, 2146, 1885, 1638, 1408, 1197,
    1004,  832,  678,  543,  425,  323,  235,  161,   98,   45,    0,
)

MAG_LUT_SMALL_A10: tuple[int, ...] = (
    5245, 5139, 5038, 4951, 4849, 4669, 4438, 4183, 3895, 3570, 3215,
    2857, 2526, 2224, 1936, 1664, 1412, 1170,  938,  731,  564,  426,
     302,  203,  140,  105,   77,   57,   41,   31,   20,   10,    0,
)


def _select_spec(magnet_type: str) -> tuple[tuple[int, ...], float, int]:
    mt = magnet_type.lower()
    if mt == "small":
        return MAG_LUT_SMALL_A10, MAG_V_PK0_SMALL_MPS, MAGNET_POSITION_MAX_RESISTANCE
    if mt == "large":
        return MAG_LUT_A10, MAG_V_PK0_LARGE_MPS, MAGNET_POSITION_MAX_RESISTANCE
    raise ValueError(f"Unknown magnet_type {magnet_type!r}; expected 'large' or 'small'")


def magnet_k_gap(gap_offset: int) -> float:
    """Exact port of `magnet_k_gap()` in magnet.c."""
    if gap_offset == 0 or gap_offset == MAG_GAP_OFFSET_UNINIT:
        return 1.0
    k = 1.0 + (float(gap_offset) / 1000.0)
    if k < MAG_K_GAP_MIN:
        return MAG_K_GAP_MIN
    if k > MAG_K_GAP_MAX:
        return MAG_K_GAP_MAX
    return k


def eddy_a_of_x(position: int | float, magnet_type: str = "large") -> float:
    """Exact port of `eddy_a_of_x()` in magnet.c."""
    lut, _, max_res_pos = _select_spec(magnet_type)
    pos = float(position)
    if pos >= MAGNET_POSITION_MIN_RESISTANCE:
        return 0.0
    if pos <= max_res_pos:
        return float(lut[0]) * 0.1

    offset = pos - float(max_res_pos)
    idx = int(offset // MAG_LUT_STEP)
    if idx >= len(lut) - 1:
        return float(lut[-1]) * 0.1
    rem = offset - (idx * MAG_LUT_STEP)
    a0 = float(lut[idx])
    a1 = float(lut[idx + 1])
    a10 = a0 + ((a1 - a0) * (rem / float(MAG_LUT_STEP)))
    return a10 * 0.1


def eddy_speed_factor(
    speed_mps: float,
    drum_delta_t: float = 0.0,
    magnet_type: str = "large",
) -> float:
    """Exact port of `eddy_speed_factor()` in magnet.c."""
    if not (speed_mps > 0.0) or not math.isfinite(speed_mps):
        return 0.0
    _, v_pk0, _ = _select_spec(magnet_type)
    dt_c = drum_delta_t if (math.isfinite(drum_delta_t) and drum_delta_t > 0.0) else 0.0
    v_pk = v_pk0 * (1.0 + (MAG_ALPHA_AL * dt_c))
    v2 = speed_mps * speed_mps
    return v2 / ((v_pk * v_pk) + v2)


def magnet_watts_thermal(
    speed_mps: float,
    position: int | float,
    drum_delta_t: float = 0.0,
    *,
    magnet_type: str = "large",
    k_gap: float = 1.0,
) -> float:
    """Exact port of `magnet_watts_thermal()` in magnet.c."""
    if (
        not math.isfinite(speed_mps)
        or not (speed_mps > 0.0)
        or position >= MAGNET_POSITION_MIN_RESISTANCE
    ):
        return 0.0
    return k_gap * eddy_a_of_x(position, magnet_type) * eddy_speed_factor(speed_mps, drum_delta_t, magnet_type)


def magnet_position_thermal(
    speed_mps: float,
    mag_watts: float,
    drum_delta_t: float = 0.0,
    *,
    magnet_type: str = "large",
    k_gap: float = 1.0,
) -> tuple[int, int]:
    """Exact port of `magnet_position_thermal()` in magnet.c.

    Returns ``(user_servo_pos, target_power_e)``.
    """
    lut, _, max_res_pos = _select_spec(magnet_type)

    if not math.isfinite(mag_watts) or not (mag_watts > 0.0):
        flag = TARGET_SPEED_TOO_HIGH if (math.isfinite(mag_watts) and mag_watts < 0.0) else TARGET_AT_POWER
        return MAGNET_POSITION_MIN_RESISTANCE, flag

    denom = k_gap * eddy_speed_factor(speed_mps, drum_delta_t, magnet_type)
    if not (denom > 0.0):
        return max_res_pos, TARGET_SPEED_TOO_LOW

    a_target10 = (mag_watts / denom) * 10.0
    if a_target10 > float(lut[0]):
        return max_res_pos, TARGET_SPEED_TOO_LOW

    lo = 0
    hi = len(lut) - 1
    while (hi - lo) > 1:
        mid = (lo + hi) >> 1
        if float(lut[mid]) >= a_target10:
            lo = mid
        else:
            hi = mid

    a_lo = float(lut[lo])
    a_hi = float(lut[hi])
    span = a_lo - a_hi
    frac = (a_lo - a_target10) / span
    if frac < 0.0:
        frac = 0.0
    elif frac > 1.0:
        frac = 1.0

    pos = max_res_pos + (lo * MAG_LUT_STEP) + int((frac * float(MAG_LUT_STEP)) + 0.5)
    if pos < max_res_pos:
        pos = max_res_pos
    elif pos > MAGNET_POSITION_MIN_RESISTANCE:
        pos = MAGNET_POSITION_MIN_RESISTANCE

    return pos, TARGET_AT_POWER


def magnet_position_adjust(
    pm_watts: float,
    target_watts: float,
    speed_mps: float,
    current_x: int,
    drum_delta_t: float,
    accel_mps2: float,
    *,
    magnet_type: str = "large",
    k_gap: float = 1.0,
) -> tuple[int, int]:
    """Exact port of `magnet_position_adjust()` in magnet.c.

    Returns ``(new_user_servo_pos, target_power_e)``.
    """
    _, _, max_res_pos = _select_spec(magnet_type)

    if not math.isfinite(speed_mps) or not (speed_mps > 0.0):
        return max_res_pos, TARGET_SPEED_TOO_LOW

    steady_pm = pm_watts - (ROLLER_INERTIA_KG * speed_mps * accel_mps2)
    err = target_watts - steady_pm

    if abs(err) <= MAG_ADJUST_DEADBAND_WATTS:
        clamped_x = current_x
        if clamped_x < max_res_pos:
            clamped_x = max_res_pos
        elif clamped_x > MAGNET_POSITION_MIN_RESISTANCE:
            clamped_x = MAGNET_POSITION_MIN_RESISTANCE

        if clamped_x <= max_res_pos and err > 0.0:
            limit = TARGET_SPEED_TOO_LOW
        elif clamped_x >= MAGNET_POSITION_MIN_RESISTANCE and err < 0.0:
            limit = TARGET_SPEED_TOO_HIGH
        else:
            limit = TARGET_AT_POWER
        return clamped_x, limit

    p_mag_new = magnet_watts_thermal(
        speed_mps, current_x, drum_delta_t, magnet_type=magnet_type, k_gap=k_gap
    ) + (MAG_ADJUST_GAIN * err)
    return magnet_position_thermal(
        speed_mps, p_mag_new, drum_delta_t, magnet_type=magnet_type, k_gap=k_gap
    )


def power_magoff(speed_mps: float, ca_drag: float, ca_rr: float) -> float:
    """Exact port of `power_magoff()` in power.c."""
    if not math.isfinite(speed_mps) or not (speed_mps > 0.0):
        return 0.0
    if not math.isfinite(ca_drag) or not math.isfinite(ca_rr):
        return 0.0
    watts = ((ca_drag * speed_mps * speed_mps) + ca_rr) * speed_mps
    return watts if watts > 0.0 else 0.0


def thermal_step(drum_delta_t: float, speed_mps: float, p_mag: float, dt_s: float) -> float:
    """Exact port of `power_thermal_update_from_pmag()` in power.c."""
    if not (dt_s > 0.0) or not math.isfinite(dt_s):
        return drum_delta_t
    v_safe = speed_mps if (math.isfinite(speed_mps) and speed_mps > 0.0) else 0.0
    p_safe = p_mag if (math.isfinite(p_mag) and p_mag > 0.0) else 0.0
    dt_prev = drum_delta_t if (math.isfinite(drum_delta_t) and drum_delta_t > 0.0) else 0.0
    cooling = (THERMAL_H0 + (THERMAL_H1 * v_safe)) * dt_prev
    dt_next = dt_prev + (dt_s * (p_safe - cooling)) / THERMAL_C_DRUM
    if not (dt_next > 0.0):
        return 0.0
    if dt_next > THERMAL_MAX_DELTA_T:
        return THERMAL_MAX_DELTA_T
    return dt_next


def _clamp_user_servo_pos(user_pos: int) -> int:
    """Clamp an already user-space servo position (from Page 0xF1 / CSV) to [0, MAGNET_POSITION_OFF]."""
    if user_pos < 0:
        return 0
    if user_pos > MAGNET_POSITION_OFF:
        return MAGNET_POSITION_OFF
    return int(user_pos)


def _quantize_speed_mmps(speed_mps: float) -> int:
    """Exact match to `erg_diag_quantize_speed_mmps()` in erg_diag.c."""
    if not math.isfinite(speed_mps):
        return 0
    val = speed_mps * 1000.0
    if val <= 0.0:
        return 0
    if val >= 65535.0:
        return 65535
    return int(val + 0.5)


@dataclass
class ReplayConfig:
    """Configuration for offline v2.9.6 firmware physics and ERG loop replay."""

    ca_drag: float = 0.015728
    ca_rr: float = 15.018
    magnet_type: str = "large"
    gap_offset: int = 0
    k_gap: float | None = None
    servo_offset: int = 0
    initial_drum_delta_t_c: float = 0.0
    adjust_seconds: int = 3
    average_seconds: int = 3
    min_adjust_speed_mps: float = 4.1
    enable_standing_freeze: bool = False

    @property
    def effective_k_gap(self) -> float:
        if self.k_gap is not None:
            return self.k_gap
        return magnet_k_gap(self.gap_offset)

    @classmethod
    def from_ride_log(
        cls,
        log: RideLog,
        *,
        magnet_type_override: str = "auto",
        enable_standing_freeze: bool = False,
    ) -> ReplayConfig:
        meta = log.meta
        if magnet_type_override in ("large", "small"):
            mt = magnet_type_override
        else:
            mt = meta.magnet_type if meta.magnet_type_known else "large"
        return cls(
            ca_drag=meta.ca_drag,
            ca_rr=meta.ca_rr,
            magnet_type=mt,
            gap_offset=meta.gap_offset,
            k_gap=meta.k_gap,
            servo_offset=meta.servo_offset,
            initial_drum_delta_t_c=meta.initial_drum_delta_t_c,
            adjust_seconds=max(1, meta.adjust_seconds),
            average_seconds=max(1, meta.average_seconds),
            min_adjust_speed_mps=meta.min_adjust_speed_mps,
            enable_standing_freeze=enable_standing_freeze,
        )


@dataclass(frozen=True)
class ReplayPoint:
    """Single timestamped snapshot of firmware physics and ERG state."""

    t_s: float
    speed_mps: float
    servo_pos: int
    target_watts: float | None
    resistance_mode: int | None
    drum_delta_t_c: float
    p_base_w: float
    p_mag_w: float
    p_model_steady_w: float
    pm_offset_w: float
    pm_avg_w: float | None
    accel_mps2: float
    gate_flags: int
    erg_path: str
    commanded_servo_pos: int | None
    power_limit: int
    standing_freeze: bool
    is_adjust_tick: bool


def _speed_window_stats(
    speed_times: Sequence[float],
    speed_vals: Sequence[float],
    t_now: float,
    span_s: float,
    age_s: float,
) -> tuple[bool, float, float]:
    """Compute time-aligned average speed and linear acceleration over `[t_end - span_s, t_end]`."""
    t_end = t_now - max(0.0, age_s)
    t_start = t_end - max(0.25, span_s)
    hi = bisect.bisect_right(speed_times, t_end)
    lo = bisect.bisect_left(speed_times, t_start, 0, hi)
    if hi - lo < 2:
        if hi > 0 and (t_end - speed_times[hi - 1]) <= 2.0:
            return True, speed_vals[hi - 1], 0.0
        return False, 0.0, 0.0

    vs = speed_vals[lo:hi]
    ts = speed_times[lo:hi]
    avg_v = sum(vs) / len(vs)
    dt = ts[-1] - ts[0]
    accel = (vs[-1] - vs[0]) / dt if dt > 0.1 else 0.0
    return True, avg_v, accel


class FirmwareReplayEngine:
    """Stateful v2.9.6 firmware physics and ERG loop replay engine."""

    def __init__(self, config: ReplayConfig) -> None:
        self.config = config
        self.drum_delta_t: float = max(0.0, config.initial_drum_delta_t_c)
        self.pm_offset_watts: float = 0.0
        self.servo_ramping: bool = False
        self.pm_ref_servo_pos: int = MAGNET_POSITION_OFF
        self.power_limit: int = TARGET_AT_POWER
        self._ema_d2v_sq: float = 0.0
        self._v_prev1_mmps: int = 0
        self._v_prev2_mmps: int = 0
        self._standing_sample_count: int = 0
        self._standing_active: bool = False

    def magnet_watts(self, speed_mps: float, user_servo_pos: int) -> float:
        return magnet_watts_thermal(
            speed_mps,
            user_servo_pos,
            self.drum_delta_t,
            magnet_type=self.config.magnet_type,
            k_gap=self.config.effective_k_gap,
        )

    def step_thermal(self, speed_mps: float, user_servo_pos: int, dt_s: float) -> float:
        p_mag = self.magnet_watts(speed_mps, user_servo_pos)
        self.drum_delta_t = thermal_step(self.drum_delta_t, speed_mps, p_mag, dt_s)
        return self.drum_delta_t

    def reset_standing_detector(self) -> None:
        """Exact match to `erg_standing_gate_reset()` in erg_diag.c."""
        self._ema_d2v_sq = 0.0
        self._v_prev1_mmps = 0
        self._v_prev2_mmps = 0
        self._standing_sample_count = 0
        self._standing_active = False

    def update_standing_detector(
        self,
        speed_mps: float,
        dt_s: float = 0.25,
        min_speed_mps: float | None = None,
    ) -> bool:
        """Exact port of `erg_standing_gate_update()` in erg_diag.c (Phase 19D-Fast).

        Always computes and returns the observe-only standing telemetry flag regardless of
        `config.enable_standing_freeze` (which only gates whether `pm_offset_watts` updates
        are frozen during `evaluate_adjust()`).
        """
        min_spd = self.config.min_adjust_speed_mps if min_speed_mps is None else min_speed_mps
        if (
            not math.isfinite(speed_mps)
            or not (speed_mps > 0.0)
            or (speed_mps < min_spd)
            or not math.isfinite(dt_s)
            or not (dt_s > 0.0)
            or (dt_s > ERG_STANDING_MAX_DT_S)
        ):
            self.reset_standing_detector()
            return False

        v_mmps = _quantize_speed_mmps(speed_mps)
        if self._standing_sample_count == 0:
            self._v_prev1_mmps = v_mmps
            self._standing_sample_count = 1
        elif self._standing_sample_count == 1:
            self._v_prev2_mmps = self._v_prev1_mmps
            self._v_prev1_mmps = v_mmps
            self._standing_sample_count = 2
        else:
            d2v_mmps = v_mmps - (2 * self._v_prev1_mmps) + self._v_prev2_mmps
            d2v = float(d2v_mmps) * 0.001
            d2v_sq = d2v * d2v
            self._ema_d2v_sq += ERG_STANDING_EMA_ALPHA * (d2v_sq - self._ema_d2v_sq)
            self._v_prev2_mmps = self._v_prev1_mmps
            self._v_prev1_mmps = v_mmps

            if not self._standing_active and self._ema_d2v_sq > ERG_STANDING_ASSERT_THRESH_SQ:
                self._standing_active = True
            elif self._standing_active and self._ema_d2v_sq < ERG_STANDING_RELEASE_THRESH_SQ:
                self._standing_active = False

        return self._standing_active

    def evaluate_adjust(
        self,
        *,
        speed_avg_mps: float,
        user_servo_pos: int,
        mode: int,
        target_watts: float | None,
        pm_paired: bool,
        allow_pm_update: bool,
        servo_moving: bool,
        pm_avg_watts: float | None,
        pm_span_s: float,
        pm_speed_mps: float | None,
        accel_mps2: float,
        paused: bool = False,
        standing_freeze: bool = False,
    ) -> tuple[int, str, int | None, int]:
        """Execute one `calc_avg_magoff_watts` + `adjust_to_target` cycle.

        Returns ``(gate_flags, erg_path, commanded_servo_pos, power_limit)``.
        """
        cfg = self.config
        k_gap = cfg.effective_k_gap
        gate_flags = 0

        if pm_paired:
            gate_flags |= ERG_DIAG_FLAG_PM_PAIRED
        if servo_moving or self.servo_ramping:
            gate_flags |= ERG_DIAG_FLAG_SERVO_MOVING

        if paused:
            return gate_flags, "paused", None, self.power_limit

        if not pm_paired:
            self.pm_offset_watts = 0.0

        pm_valid = False
        base_pm = power_magoff(speed_avg_mps, cfg.ca_drag, cfg.ca_rr)

        if pm_paired and allow_pm_update and not self.servo_ramping and not servo_moving:
            if (
                pm_avg_watts is not None
                and pm_span_s >= MIN_PM_AVG_SPAN_S
                and pm_speed_mps is not None
            ):
                if pm_speed_mps < cfg.min_adjust_speed_mps:
                    gate_flags |= ERG_DIAG_FLAG_SPEED_LOW
                if abs(accel_mps2) > MAX_PM_UPDATE_ACCEL_MPS2:
                    gate_flags |= ERG_DIAG_FLAG_ACCEL_REJECT

                if (
                    pm_speed_mps >= cfg.min_adjust_speed_mps
                    and pm_avg_watts >= MIN_PM_UPDATE_WATTS
                    and abs(accel_mps2) <= MAX_PM_UPDATE_ACCEL_MPS2
                ):
                    base_pm = power_magoff(pm_speed_mps, cfg.ca_drag, cfg.ca_rr)
                    steady_pm = pm_avg_watts - (ROLLER_INERTIA_KG * pm_speed_mps * accel_mps2)
                    p_mag_now = self.magnet_watts(pm_speed_mps, user_servo_pos)
                    model_watts = base_pm + self.pm_offset_watts + p_mag_now
                    pm_err = steady_pm - model_watts

                    freeze_offset = standing_freeze and cfg.enable_standing_freeze
                    if not freeze_offset:
                        if abs(pm_err) > MAG_ADJUST_DEADBAND_WATTS:
                            self.pm_offset_watts += PM_OFFSET_GAIN * pm_err
                            gate_flags |= ERG_DIAG_FLAG_OFFSET_UPDATED

                        if self.pm_offset_watts > PM_OFFSET_CLAMP_WATTS:
                            self.pm_offset_watts = PM_OFFSET_CLAMP_WATTS
                        elif self.pm_offset_watts < -PM_OFFSET_CLAMP_WATTS:
                            self.pm_offset_watts = -PM_OFFSET_CLAMP_WATTS

                        if base_pm + self.pm_offset_watts < 0.0:
                            self.pm_offset_watts = -base_pm

                    self.pm_ref_servo_pos = user_servo_pos
                    pm_valid = True
                    gate_flags |= ERG_DIAG_FLAG_PM_VALID

        magoff_watts = max(0.0, power_magoff(speed_avg_mps, cfg.ca_drag, cfg.ca_rr) + self.pm_offset_watts)

        if speed_avg_mps < cfg.min_adjust_speed_mps:
            gate_flags |= ERG_DIAG_FLAG_SPEED_LOW | ERG_DIAG_FLAG_POWER_LIMITED
            self.power_limit = TARGET_SPEED_TOO_LOW
            return gate_flags, "model_ff", MAGNET_POSITION_MIN_RESISTANCE, self.power_limit

        use_pm_adjust = (
            pm_valid
            and abs(self.pm_offset_watts) < PM_OFFSET_CLAMP_WATTS
            and (base_pm + self.pm_offset_watts) > 0.0
        )

        if mode == MODE_ERG and target_watts is not None:
            if use_pm_adjust and pm_avg_watts is not None and pm_speed_mps is not None:
                steady_pm = pm_avg_watts - (ROLLER_INERTIA_KG * pm_speed_mps * accel_mps2)
                err = target_watts - steady_pm
                cmd_pos, limit = magnet_position_adjust(
                    pm_avg_watts,
                    target_watts,
                    pm_speed_mps,
                    user_servo_pos,
                    self.drum_delta_t,
                    accel_mps2,
                    magnet_type=cfg.magnet_type,
                    k_gap=k_gap,
                )
                self.power_limit = limit
                if limit != TARGET_AT_POWER:
                    gate_flags |= ERG_DIAG_FLAG_POWER_LIMITED
                if abs(err) <= MAG_ADJUST_DEADBAND_WATTS:
                    gate_flags |= ERG_DIAG_FLAG_DEADBAND_HOLD
                    return gate_flags, "deadband_hold", cmd_pos, limit
                return gate_flags, "pm_path", cmd_pos, limit

            mag_req = max(0.0, target_watts - magoff_watts)
            cmd_pos, limit = magnet_position_thermal(
                speed_avg_mps,
                mag_req,
                self.drum_delta_t,
                magnet_type=cfg.magnet_type,
                k_gap=k_gap,
            )
            self.power_limit = limit
            if limit != TARGET_AT_POWER:
                gate_flags |= ERG_DIAG_FLAG_POWER_LIMITED
            return gate_flags, "model_ff", cmd_pos, limit

        return gate_flags, "model_ff", None, self.power_limit

    def replay(self, log: RideLog) -> list[ReplayPoint]:
        """Replay v2.9.6 physics and ERG loop over a full ingested RideLog."""
        if not log.speed_samples:
            return []

        cfg = self.config
        speed_times = [t for t, _ in log.speed_samples]
        speed_vals = [v for _, v in log.speed_samples]

        extra_times = [t for t, _ in log.extra_samples]
        f7_times = [t for t, _ in log.erg_diag_f7]

        # Prepare PM feeder (exact ANT+ 0x10 windowing when present, else reconstructed series).
        bp10_pkts = [p for p in log.pm_packets if p.page == BP_PAGE_STANDARD_POWER]
        use_bp10 = len(bp10_pkts) >= 2
        pm_series = [] if use_bp10 else reconstruct_pm_series(log.pm_packets, zero_offset_hz=log.meta.ctf_zero_offset_hz)
        pm_idx = 0
        pm_win = PmPowerWindow()

        trace: list[ReplayPoint] = []
        last_t: float | None = None
        last_adjust_t: float | None = None
        prev_target: float | None = None
        prev_mode: int | None = None
        prev_servo: int | None = None

        for t_s, v_inst in log.speed_samples:
            # Advance PM window up to t_s.
            if use_bp10:
                while pm_idx < len(bp10_pkts) and bp10_pkts[pm_idx].t_s <= t_s:
                    pkt = bp10_pkts[pm_idx]
                    if pkt.event_count is not None and pkt.accum_power is not None:
                        pm_win.push_bp10(
                            pkt.t_s,
                            pkt.event_count,
                            pkt.accum_power,
                            pkt.instant_power_w or 0.0,
                        )
                    pm_idx += 1
            else:
                while pm_idx < len(pm_series) and pm_series[pm_idx].t_s <= t_s:
                    s = pm_series[pm_idx]
                    pm_win.push_sample(s.t_s, s.power_w)
                    pm_idx += 1

            # Latest 0xF1 extra telemetry (ZOH).
            # Page 0xF1 (and CSV actual_servo) already broadcast user-space servo position
            # from firmware `resistance_servo_position()` — do NOT subtract servo_offset again.
            ex_idx = bisect.bisect_right(extra_times, t_s) - 1
            if ex_idx >= 0:
                ex = log.extra_samples[ex_idx][1]
                user_servo = _clamp_user_servo_pos(ex.servo_position)
                mode: int | None = ex.resistance_mode
                target_w: float | None = float(ex.target) if mode == MODE_ERG else None
                pm_paired = ex.power_meter_connected
            else:
                user_servo = MAGNET_POSITION_OFF
                mode = None
                target_w = None
                pm_paired = False

            # Detect servo motion & ramp settling (matching resistance_poll).
            servo_moving = prev_servo is not None and abs(user_servo - prev_servo) > MIN_THRESHOLD_MOVE
            if servo_moving and abs(user_servo - self.pm_ref_servo_pos) > AVG_RESET_SERVO_THRESHOLD:
                self.servo_ramping = True
            elif self.servo_ramping and not servo_moving:
                self.servo_ramping = False
                self.pm_ref_servo_pos = user_servo
                pm_win.reset()
            prev_servo = user_servo

            # Integrate virtual drum thermal ODE (or adopt logged 0xF7 drum_delta_t_c if fresh).
            raw_dt_s = (t_s - last_t) if last_t is not None else 0.25
            if last_t is not None:
                dt_s = max(0.0, min(5.0, raw_dt_s))
                self.step_thermal(v_inst, user_servo, dt_s)
            last_t = t_s

            standing_freeze = self.update_standing_detector(v_inst, raw_dt_s)
            if f7_times:
                f7_idx = bisect.bisect_right(f7_times, t_s) - 1
                if f7_idx >= 0 and (t_s - f7_times[f7_idx]) <= 1.5:
                    standing_freeze = standing_freeze or log.erg_diag_f7[f7_idx][1].standing_freeze

            # Determine whether an adjust tick fires here.
            target_changed = (
                mode == MODE_ERG
                and target_w is not None
                and (prev_mode != MODE_ERG or prev_target != target_w)
            )
            timer_due = (
                mode in (MODE_ERG, MODE_SIM)
                and (last_adjust_t is None or (t_s - last_adjust_t) >= float(cfg.adjust_seconds) - 1e-6)
            )
            is_adjust_tick = target_changed or timer_due

            gate_flags = ERG_DIAG_FLAG_PM_PAIRED if pm_paired else 0
            erg_path = "model_ff"
            cmd_pos: int | None = None
            pm_avg_w: float | None = None
            accel_val = 0.0

            if is_adjust_tick and mode is not None:
                allow_pm_update = not target_changed
                _, v_avg, _ = _speed_window_stats(
                    speed_times, speed_vals, t_s, float(cfg.average_seconds), 0.0
                )
                pm_res = pm_win.query(t_s, float(cfg.average_seconds))
                pm_speed: float | None = None
                if pm_res.valid:
                    pm_avg_w = pm_res.avg_watts
                    ok_spd, pm_spd_val, accel_val = _speed_window_stats(
                        speed_times, speed_vals, t_s, pm_res.span_s, pm_res.age_s
                    )
                    if ok_spd:
                        pm_speed = pm_spd_val

                gate_flags, erg_path, cmd_pos, _ = self.evaluate_adjust(
                    speed_avg_mps=v_avg,
                    user_servo_pos=user_servo,
                    mode=mode,
                    target_watts=target_w,
                    pm_paired=pm_paired,
                    allow_pm_update=allow_pm_update,
                    servo_moving=servo_moving,
                    pm_avg_watts=pm_avg_w,
                    pm_span_s=pm_res.span_s if pm_res.valid else 0.0,
                    pm_speed_mps=pm_speed,
                    accel_mps2=accel_val,
                    paused=(v_inst < 0.1 and mode == MODE_ERG),
                    standing_freeze=standing_freeze,
                )
                last_adjust_t = t_s

            prev_mode = mode
            prev_target = target_w

            p_base = power_magoff(v_inst, cfg.ca_drag, cfg.ca_rr)
            p_mag = self.magnet_watts(v_inst, user_servo)
            p_model_steady = max(0.0, p_base + self.pm_offset_watts + p_mag)

            trace.append(
                ReplayPoint(
                    t_s=t_s,
                    speed_mps=v_inst,
                    servo_pos=user_servo,
                    target_watts=target_w,
                    resistance_mode=mode,
                    drum_delta_t_c=self.drum_delta_t,
                    p_base_w=p_base,
                    p_mag_w=p_mag,
                    p_model_steady_w=p_model_steady,
                    pm_offset_w=self.pm_offset_watts,
                    pm_avg_w=pm_avg_w,
                    accel_mps2=accel_val,
                    gate_flags=gate_flags,
                    erg_path=erg_path,
                    commanded_servo_pos=cmd_pos,
                    power_limit=self.power_limit,
                    standing_freeze=standing_freeze,
                    is_adjust_tick=is_adjust_tick,
                )
            )

        return trace


def replay_ride(
    log: RideLog,
    config: ReplayConfig | None = None,
    *,
    magnet_type_override: str = "auto",
) -> list[ReplayPoint]:
    """Convenience wrapper to replay v2.9.6 firmware physics and ERG state on a RideLog."""
    cfg = config or ReplayConfig.from_ride_log(log, magnet_type_override=magnet_type_override)
    engine = FirmwareReplayEngine(cfg)
    return engine.replay(log)
