"""Physics models for Phase 2 bake-off: Current Firmware vs. New Eddy-Current Model."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Dict, Optional, Tuple

import numpy as np

from . import default_params_path

# Aluminum electrical resistivity temperature coefficient (1/K)
ALPHA_AL = 0.0040

# Firmware magnet.h constants
MAGNET_POSITION_OFF = 2000
MAGNET_POSITION_MIN_RESISTANCE = 1600
MAGNET_POSITION_MAX_RESISTANCE = 800
LUT_STEP = 25
LUT_POSITIONS = np.arange(MAGNET_POSITION_MAX_RESISTANCE, MAGNET_POSITION_MIN_RESISTANCE + 1, LUT_STEP, dtype=float)  # 33 pts

MAGNET_TYPE_LARGE = "large"
MAGNET_TYPE_SMALL = "small"
LARGE_V_PK0_MPS = 7.195
LARGE_TARGET_TIME_MAG_ON_MS = 1140


@dataclass(frozen=True)
class MagnetSpec:
    """Magnet-type geometry, cold rollover speed, Mag-ON timing, and LUT descriptor.

    ``v_pk0`` is a fixed hardware-variant ROM constant coupled to ``lut_a10``
    (not persisted in roller flash or Page ``0xF5`` on FW ``>= 2.9.4``).
    """

    magnet_type: str
    max_res_pos: int
    min_res_pos: int
    step: int
    v_pk0: float
    target_time_mag_on_ms: int
    lut_a10: Tuple[int, ...]
    lut_a: np.ndarray
    lut_positions: np.ndarray


def _build_magnet_spec(
    *,
    magnet_type: str,
    max_res_pos: int,
    min_res_pos: int,
    step: int,
    v_pk0: float,
    target_time_mag_on_ms: int,
    lut_a10: Tuple[int, ...],
    lut_positions: np.ndarray,
) -> MagnetSpec:
    if len(lut_a10) != len(lut_positions) or len(lut_a10) < 2:
        raise ValueError(
            f"Invalid {magnet_type} LUT lengths: lut_a10={len(lut_a10)}, "
            f"lut_positions={len(lut_positions)}"
        )
    if float(lut_positions[0]) != float(max_res_pos) or float(lut_positions[-1]) != float(min_res_pos):
        raise ValueError(
            f"Invalid {magnet_type} LUT bounds: expected {max_res_pos}..{min_res_pos}, "
            f"got {lut_positions[0]}..{lut_positions[-1]}"
        )
    lut_a = np.array([v / 10.0 for v in lut_a10], dtype=float)
    return MagnetSpec(
        magnet_type=magnet_type,
        max_res_pos=int(max_res_pos),
        min_res_pos=int(min_res_pos),
        step=int(step),
        v_pk0=float(v_pk0),
        target_time_mag_on_ms=int(target_time_mag_on_ms),
        lut_a10=lut_a10,
        lut_a=lut_a,
        lut_positions=np.asarray(lut_positions, dtype=float),
    )


def _load_magnet_specs() -> Dict[str, MagnetSpec]:
    data = json.loads(default_params_path().read_text())
    large_data = data["selected_with_thermal"]
    large_lut_a10 = tuple(int(round(float(v) * 10.0)) for v in large_data["lut_a"])
    large_spec = _build_magnet_spec(
        magnet_type=MAGNET_TYPE_LARGE,
        max_res_pos=MAGNET_POSITION_MAX_RESISTANCE,
        min_res_pos=MAGNET_POSITION_MIN_RESISTANCE,
        step=LUT_STEP,
        v_pk0=LARGE_V_PK0_MPS,
        target_time_mag_on_ms=LARGE_TARGET_TIME_MAG_ON_MS,
        lut_a10=large_lut_a10,
        lut_positions=np.asarray(large_data["lut_positions"], dtype=float),
    )

    small_data = data.get("small_magnet") or data["small_magnet_provisional"]
    small_lut_a10 = tuple(int(v) for v in small_data["lut_a10"])
    small_spec = _build_magnet_spec(
        magnet_type=str(small_data["magnet_type"]),
        max_res_pos=int(small_data["max_res_pos"]),
        min_res_pos=int(small_data["min_res_pos"]),
        step=int(small_data["step"]),
        v_pk0=float(small_data["v_pk0"]),
        target_time_mag_on_ms=int(small_data["target_time_mag_on_ms"]),
        lut_a10=small_lut_a10,
        lut_positions=np.asarray(small_data["lut_positions"], dtype=float),
    )
    return {
        MAGNET_TYPE_LARGE: large_spec,
        MAGNET_TYPE_SMALL: small_spec,
    }


MAGNET_SPECS: Dict[str, MagnetSpec] = _load_magnet_specs()


def get_magnet_spec(magnet_type: str = MAGNET_TYPE_LARGE) -> MagnetSpec:
    """Return the :class:`MagnetSpec` for ``"large"`` or ``"small"``."""
    spec = MAGNET_SPECS.get(magnet_type)
    if spec is None:
        raise ValueError(
            f"Unknown magnet_type {magnet_type!r}; expected one of {tuple(MAGNET_SPECS.keys())}"
        )
    return spec


@dataclass
class CurrentFirmwareModel:
    """Exact offline replica of irt/firmware/emotion/libraries/power.c + magnet.c."""

    ca_drag: float = 0.024406
    ca_rr: float = 18.127
    gap_offset: int = 0
    low_speed_mps: float = 6.705
    high_speed_mps: float = 11.176
    root_position: int = 1454
    low_factors: Tuple[float, float, float, float] = (
        1.27516039631e-06,
        -0.00401345920329,
        3.58655403892,
        -645.523540742,
    )
    high_factors: Tuple[float, float, float, float] = (
        2.19872670294e-06,
        -0.00686992504214,
        6.03431060782,
        -998.115074474,
    )
    min_speed_mps: float = 7.1 * 0.440704  # magnet.h MIN_SPEED_MPS

    def power_magoff(self, v: np.ndarray) -> np.ndarray:
        v = np.asarray(v, dtype=float)
        return (self.ca_drag * v * v + self.ca_rr) * v

    def magnet_watts_scalar(self, v: float, pos: float) -> float:
        if pos >= MAGNET_POSITION_MIN_RESISTANCE or v < self.min_speed_mps:
            return 0.0
        linear_pos = 0.0
        if pos < MAGNET_POSITION_MAX_RESISTANCE:
            pos = float(MAGNET_POSITION_MAX_RESISTANCE)
        elif pos > self.root_position:
            linear_pos = pos
            pos = float(self.root_position)

        frac = (v - self.low_speed_mps) / (self.high_speed_mps - self.low_speed_mps)
        c = [self.low_factors[i] + frac * (self.high_factors[i] - self.low_factors[i]) for i in range(4)]
        w = ((c[0] * pos + c[1]) * pos + c[2]) * pos + c[3]
        if linear_pos > 0.0:
            w = ((MAGNET_POSITION_MIN_RESISTANCE - linear_pos) / (MAGNET_POSITION_MIN_RESISTANCE - self.root_position)) * w
        if self.gap_offset != 0 and self.gap_offset != -1:
            w = w + (self.gap_offset / 100.0) * v
        return max(0.0, w)

    def predict(self, v: np.ndarray, servo: np.ndarray) -> np.ndarray:
        v = np.asarray(v, dtype=float)
        servo = np.asarray(servo, dtype=float)
        p_base = self.power_magoff(v)
        p_mag = np.array([self.magnet_watts_scalar(float(vi), float(si)) for vi, si in zip(v, servo)])
        return np.maximum(0.0, p_base + p_mag)


def smooth_speed_causal(t: np.ndarray, v: np.ndarray, window_s: float) -> np.ndarray:
    """Causal moving-average (boxcar) filter matching what nRF51 firmware can run in real time."""
    if window_s <= 0.0:
        return v.copy()
    dt = float(np.median(np.diff(t)))
    n = max(1, int(round(window_s / dt)))
    if n <= 1:
        return v.copy()
    out = np.empty_like(v)
    csum = np.cumsum(np.insert(v, 0, 0.0))
    for i in range(len(v)):
        lo = max(0, i - n + 1)
        out[i] = (csum[i + 1] - csum[lo]) / (i - lo + 1)
    return out


def compute_accel_power(t: np.ndarray, v: np.ndarray, m_eff: float, window_s: float = 0.75) -> np.ndarray:
    """Compute discrete inertial power P_accel = 0.5 * M_eff * (v_k^2 - v_{k-1}^2) / dt."""
    if m_eff == 0.0:
        return np.zeros_like(v)
    vf = smooth_speed_causal(t, v, window_s)
    dt = np.diff(t)
    dv2 = np.diff(vf * vf)
    p_acc = np.zeros_like(v)
    p_acc[1:] = 0.5 * m_eff * dv2 / np.maximum(dt, 1e-3)
    return p_acc


@dataclass
class EddyCurrentModel:
    """New separable eddy-current + inertia + optional 1-state virtual drum thermal model.

    ``v_pk0`` is a fixed hardware-variant ROM constant coupled to ``lut_a10``
    (not persisted in roller flash or Page ``0xF5`` on FW ``>= 2.9.4``).
    """

    k_drag: float
    f_rr: float
    v_pk0: float
    alpha: float
    lut_a: np.ndarray              # Values at lut_positions (default 33 pts: 800..1600 step 25)
    m_eff: float = 0.0
    k_gap: float = 1.0
    vel_filter_s: float = 0.75
    max_res_pos: int = MAGNET_POSITION_MAX_RESISTANCE
    lut_step: int = LUT_STEP
    # Optional thermal ODE parameters
    c_drum: Optional[float] = None  # J/K
    h0: Optional[float] = None      # W/K (still-air cooling)
    h1: Optional[float] = None      # W/(K * m/s) (convective cooling)
    alpha_al: float = ALPHA_AL

    @property
    def lut_positions(self) -> np.ndarray:
        """Servo positions corresponding to each entry of ``lut_a``."""
        return self.max_res_pos + np.arange(len(self.lut_a), dtype=float) * self.lut_step

    def a_of_x(self, servo: np.ndarray) -> np.ndarray:
        """Piecewise-linear interpolation on this model's LUT (exact firmware behavior)."""
        x = np.asarray(servo, dtype=float)
        out = np.interp(x, self.lut_positions, self.lut_a, left=self.lut_a[0], right=0.0)
        out = np.where(x >= MAGNET_POSITION_MIN_RESISTANCE, 0.0, out)
        return out

    def power_base(self, v: np.ndarray) -> np.ndarray:
        v = np.asarray(v, dtype=float)
        return (self.k_drag * v * v + self.f_rr) * v

    def speed_factor(self, v: np.ndarray, delta_t: float | np.ndarray = 0.0) -> np.ndarray:
        v = np.asarray(v, dtype=float)
        v_pk = self.v_pk0 * (1.0 + self.alpha_al * delta_t)
        return (v * v) / np.power(v_pk * v_pk + v * v, self.alpha)

    def power_mag(self, v: np.ndarray, servo: np.ndarray, delta_t: float | np.ndarray = 0.0) -> np.ndarray:
        return self.k_gap * self.a_of_x(servo) * self.speed_factor(v, delta_t)

    def simulate_thermal(self, t: np.ndarray, v: np.ndarray, servo: np.ndarray, delta_t0: float = 0.0) -> np.ndarray:
        """Integrate 1-state virtual drum temperature rise dT/dt = (P_mag - (h0 + h1*v)*dT) / C_drum."""
        dT = np.zeros(len(t), dtype=float)
        dT[0] = delta_t0
        if self.c_drum is None or self.h0 is None or self.h1 is None:
            return dT
        a_arr = self.a_of_x(servo)
        for i in range(1, len(t)):
            dt = max(0.0, t[i] - t[i - 1])
            dt_prev = dT[i - 1]
            v_prev = max(0.0, float(v[i - 1]))
            v_pk = self.v_pk0 * (1.0 + self.alpha_al * dt_prev)
            p_mag = self.k_gap * a_arr[i - 1] * (v_prev * v_prev) / ((v_pk * v_pk + v_prev * v_prev) ** self.alpha)
            cool = (self.h0 + self.h1 * v_prev) * dt_prev
            dT[i] = max(0.0, dt_prev + dt * (p_mag - cool) / self.c_drum)
        return dT

    def predict(
        self,
        t: np.ndarray,
        v: np.ndarray,
        servo: np.ndarray,
        use_inertia: bool = True,
        use_thermal: bool = True,
        delta_t0: float = 0.0,
    ) -> Tuple[np.ndarray, np.ndarray]:
        """Predict total power (W) and return (p_total, delta_t_trace)."""
        if use_thermal and self.c_drum is not None:
            dT = self.simulate_thermal(t, v, servo, delta_t0=delta_t0)
        else:
            dT = np.zeros_like(v)
        p_base = self.power_base(v)
        p_mag = self.power_mag(v, servo, dT)
        p_acc = compute_accel_power(t, v, self.m_eff, self.vel_filter_s) if use_inertia else np.zeros_like(v)
        p_tot = np.maximum(0.0, p_base + p_mag + p_acc)
        return p_tot, dT
