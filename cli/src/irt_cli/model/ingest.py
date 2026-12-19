"""Data ingestion, cleaning, alignment, and automatic regime detection for Phase 2."""

from __future__ import annotations

import csv
import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np

MPH_TO_MPS = 0.44704
MPS_TO_MPH = 1.0 / MPH_TO_MPS


@dataclass
class SessionData:
    name: str
    t: np.ndarray            # Uniform 4 Hz time grid (s), starting at 0
    ts_ms: np.ndarray        # Epoch timestamp (ms)
    speed_mps: np.ndarray    # Cleaned roller speed (m/s)
    servo: np.ndarray        # Actual servo position (int/float)
    pm_watts: np.ndarray     # Reference power meter watts (W)
    pm_cadence: np.ndarray   # Reference PM cadence (rpm)
    trainer_watts: np.ndarray  # Trainer-reported watts (W)
    pcb_temp_c: np.ndarray   # Trainer PCB temp (C)
    fec_settings: Dict = field(default_factory=dict)
    raw_meta: Dict = field(default_factory=dict)


@dataclass
class StableWindow:
    session: str
    t_start: float
    t_end: float
    servo: int
    speed_mps: float
    speed_mph: float
    speed_std_mps: float
    dv_dt_mps2: float
    pm_watts: float
    pm_watts_std: float
    cadence: float
    n_samples: int


@dataclass
class CoastdownSegment:
    session: str
    index: int
    servo: int
    t: np.ndarray          # Relative time from start of coast (s)
    t_abs: np.ndarray      # Absolute session time (s)
    speed_mps: np.ndarray  # Monotonically decreasing cleaned speed (m/s)
    v_start_mph: float
    v_end_mph: float


def _clean_speed_dropouts(t: np.ndarray, v: np.ndarray) -> Tuple[np.ndarray, int]:
    """Replace isolated 0.0 m/s packet dropouts with linear interpolation."""
    v = v.copy()
    n_fixed = 0
    n = len(v)
    for i in range(1, n - 1):
        if v[i] == 0.0 and v[i - 1] > 2.0 and v[i + 1] > 2.0:
            v[i] = 0.5 * (v[i - 1] + v[i + 1])
            n_fixed += 1
        elif v[i] == 0.0 and i < n - 2 and v[i - 1] > 2.0 and v[i + 1] == 0.0 and v[i + 2] > 2.0:
            v[i] = v[i - 1] + (v[i + 2] - v[i - 1]) / 3.0
            v[i + 1] = v[i - 1] + 2.0 * (v[i + 2] - v[i - 1]) / 3.0
            n_fixed += 2
    return v, n_fixed


def load_coastdown_csv(path: str | Path) -> SessionData:
    """Load a Phase 1 calibration CSV (already ~4 Hz)."""
    path = Path(path)
    ts_ms, t, v, srv, pm_w, cad, tr_w, temp = [], [], [], [], [], [], [], []
    with path.open() as f:
        for row in csv.DictReader(f):
            ts_ms.append(float(row["timestamp_ms"]))
            t.append(float(row["elapsed_s"]))
            v.append(float(row["roller_speed_mps"]))
            srv.append(float(row["actual_servo"]))
            pm_w.append(float(row["pm_watts"]) if row["pm_watts"] != "" else np.nan)
            cad.append(float(row["pm_cadence"]) if row["pm_cadence"] != "" else np.nan)
            tr_w.append(float(row["roller_watts"]) if row["roller_watts"] != "" else np.nan)
            temp.append(float(row["pcb_temp_c"]) if row["pcb_temp_c"] != "" else np.nan)

    t = np.asarray(t, dtype=float)
    v, n_fixed = _clean_speed_dropouts(t, np.asarray(v, dtype=float))
    return SessionData(
        name=path.name,
        t=t - t[0],
        ts_ms=np.asarray(ts_ms, dtype=float),
        speed_mps=v,
        servo=np.asarray(srv, dtype=float),
        pm_watts=np.asarray(pm_w, dtype=float),
        pm_cadence=np.asarray(cad, dtype=float),
        trainer_watts=np.asarray(tr_w, dtype=float),
        pcb_temp_c=np.asarray(temp, dtype=float),
        fec_settings={"drag": 0.024406, "rr": 18.127, "servoOffset": 40},
        raw_meta={"dropouts_fixed": n_fixed},
    )


def load_ant_jsonl(path: str | Path, dt: float = 0.25) -> SessionData:
    """Load raw ANT+ JSONL log and resample onto a synchronized uniform grid."""
    path = Path(path)
    fec_settings: Dict = {}
    started_ms: Optional[float] = None

    spd_t, spd_v = [], []
    srv_t, srv_v = [], []
    tmp_t, tmp_v = [], []
    trw_t, trw_v = [], []
    pm_t, pm_w, pm_c = [], [], []

    with path.open() as f:
        for line in f:
            obj = json.loads(line)
            typ = obj.get("type")
            if typ == "session":
                fec_settings = obj.get("fecSettings") or {}
                started_ms = obj.get("startedMs")
                continue
            if typ != "packet" or obj.get("dir") != "RX":
                continue

            ts = obj["elapsedMs"] / 1000.0
            dec = obj.get("decoded") or {}
            src = obj.get("src")
            pg = obj.get("page")

            if src == "trainer" and pg == 16 and "speedMps" in dec:
                spd_t.append(ts)
                spd_v.append(float(dec["speedMps"]))
            elif src == "trainer" and pg == 25 and "instantPowerW" in dec:
                trw_t.append(ts)
                trw_v.append(float(dec["instantPowerW"]))
            elif src == "trainer" and pg == 241:
                if "servoPosition" in dec:
                    srv_t.append(ts)
                    srv_v.append(float(dec["servoPosition"]))
                if "temperature" in dec:
                    tmp_t.append(ts)
                    tmp_v.append(float(dec["temperature"]))
            elif src == "power_meter" and pg == 16 and "instantPowerW" in dec:
                pm_t.append(ts)
                pm_w.append(float(dec["instantPowerW"]))
                pm_c.append(float(dec.get("cadenceRpm", np.nan)))

    spd_t = np.asarray(spd_t, dtype=float)
    spd_v, n_fixed = _clean_speed_dropouts(spd_t, np.asarray(spd_v, dtype=float))
    srv_t = np.asarray(srv_t, dtype=float)
    srv_v = np.asarray(srv_v, dtype=float)
    tmp_t = np.asarray(tmp_t, dtype=float)
    tmp_v = np.asarray(tmp_v, dtype=float)
    trw_t = np.asarray(trw_t, dtype=float)
    trw_v = np.asarray(trw_v, dtype=float)
    pm_t = np.asarray(pm_t, dtype=float)
    pm_w = np.asarray(pm_w, dtype=float)
    pm_c = np.asarray(pm_c, dtype=float)

    t_starts = [arr[0] for arr in (spd_t, srv_t, pm_t) if len(arr) > 0]
    t_ends = [arr[-1] for arr in (spd_t, srv_t, pm_t) if len(arr) > 0]
    if len(spd_t) == 0 or len(srv_t) == 0 or not t_starts:
        raise ValueError(f"{path.name}: missing trainer speed or servo packets")
    t_start = max(t_starts)
    t_end = min(t_ends)
    t_grid = np.arange(t_start, t_end, dt)

    # Speed: linear interpolation of cleaned 4 Hz trainer speed
    speed_grid = np.interp(t_grid, spd_t, spd_v)

    # Servo: zero-order hold (previous known servo position)
    idx_srv = np.clip(np.searchsorted(srv_t, t_grid, side="right") - 1, 0, len(srv_v) - 1)
    servo_grid = srv_v[idx_srv]

    # Temperature: ZOH (optional)
    if len(tmp_t) > 0:
        idx_tmp = np.clip(np.searchsorted(tmp_t, t_grid, side="right") - 1, 0, len(tmp_v) - 1)
        temp_grid = tmp_v[idx_tmp]
    else:
        temp_grid = np.full_like(t_grid, np.nan)

    # PM watts & cadence: linear interpolation (PM broadcasts ~1-2 Hz on page 16; optional)
    if len(pm_t) > 0:
        pm_w_grid = np.interp(t_grid, pm_t, pm_w)
        pm_c_grid = np.interp(t_grid, pm_t, pm_c)
    else:
        pm_w_grid = np.full_like(t_grid, np.nan)
        pm_c_grid = np.full_like(t_grid, np.nan)

    # Trainer watts: optional
    tr_w_grid = np.interp(t_grid, trw_t, trw_v) if len(trw_t) > 0 else np.full_like(t_grid, np.nan)

    base_ms = float(started_ms) if started_ms is not None else 0.0
    return SessionData(
        name=path.name,
        t=t_grid,
        ts_ms=base_ms + t_grid * 1000.0,
        speed_mps=speed_grid,
        servo=servo_grid,
        pm_watts=pm_w_grid,
        pm_cadence=pm_c_grid,
        trainer_watts=tr_w_grid,
        pcb_temp_c=temp_grid,
        fec_settings=fec_settings,
        raw_meta={"dropouts_fixed": n_fixed, "started_ms": started_ms},
    )


def extract_stable_windows(
    sess: SessionData,
    window_s: float = 6.0,
    step_s: float = 3.0,
    servo_margin_s: float = 3.0,
    max_dv_dt: float = 0.08,       # m/s^2 (~0.18 mph/s)
    max_speed_std: float = 0.25,   # m/s (~0.56 mph)
    min_speed_mps: float = 2.0,
    min_cadence: float = 40.0,
    min_pm_watts: float = 25.0,
) -> List[StableWindow]:
    """Automatically extract steady-state windows without relying on UI markers."""
    dt = float(np.median(np.diff(sess.t)))
    win_n = max(4, int(round(window_s / dt)))
    step_n = max(1, int(round(step_s / dt)))
    margin_n = int(round(servo_margin_s / dt))

    # Build mask of points away from servo transitions
    servo_changes = np.where(np.diff(sess.servo) != 0)[0]
    ok_servo = np.ones(len(sess.t), dtype=bool)
    for idx in servo_changes:
        lo = max(0, idx - margin_n)
        hi = min(len(sess.t), idx + margin_n + 2)
        ok_servo[lo:hi] = False

    windows: List[StableWindow] = []
    for i in range(0, len(sess.t) - win_n + 1, step_n):
        sl = slice(i, i + win_n)
        if not np.all(ok_servo[sl]):
            continue
        servos = sess.servo[sl]
        if np.max(servos) != np.min(servos):
            continue
        v = sess.speed_mps[sl]
        w = sess.pm_watts[sl]
        c = sess.pm_cadence[sl]
        if np.any(np.isnan(v)) or np.any(np.isnan(w)):
            continue
        if np.min(v) < min_speed_mps or np.mean(c) < min_cadence or np.min(w) < min_pm_watts:
            continue

        t_loc = sess.t[sl] - sess.t[i]
        # Linear slope of speed over window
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
                cadence=float(np.mean(c)),
                n_samples=win_n,
            )
        )
    return windows


def dedup_speed_updates(
    t: np.ndarray, v: np.ndarray, servo: np.ndarray
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Keep only timestamps where trainer speed actually changed (removes 4Hz ZOH repeats)."""
    keep = [0]
    for i in range(1, len(v)):
        if v[i] != v[i - 1]:
            keep.append(i)
    idx = np.asarray(keep, dtype=int)
    return t[idx], v[idx], servo[idx]


def extract_coastdowns(
    sess: SessionData,
    min_start_mph: float = 18.0,
    min_end_mph: float = 1.5,
    min_drop_mph: float = 12.0,
    min_initial_decel_mph_s: float = 1.8,
) -> List[CoastdownSegment]:
    """Automatically detect clean zero-pedaling coastdown curves from deduplicated speed updates.

    Uses speed-change timestamps rather than waiting for the ANT+ PM's 3-4s stale-value timeout,
    so fast mag-on coastdowns (3-4s total duration) are captured in full.
    """
    t_u, v_u, srv_u = dedup_speed_updates(sess.t, sess.speed_mps, sess.servo)
    segments: List[CoastdownSegment] = []
    n = len(t_u)
    i = 0
    seg_idx = 0
    while i < n - 3:
        # Look for a local speed peak above min_start_mph followed by sharp sustained drop
        if v_u[i] * MPS_TO_MPH >= min_start_mph and v_u[i + 1] < v_u[i]:
            # Check initial deceleration rate (skip tiny 0.1 mph jitter before actual coast)
            dt0 = max(t_u[i + 1] - t_u[i], 0.25)
            decel0 = (v_u[i] - v_u[i + 1]) * MPS_TO_MPH / dt0
            if decel0 < min_initial_decel_mph_s:
                i += 1
                continue

            # Walk forward while speed is strictly decreasing at constant servo
            j = i + 1
            while j < n - 1:
                if v_u[j] <= min_end_mph * MPH_TO_MPS:
                    break
                if v_u[j + 1] >= v_u[j]:
                    break
                if srv_u[j + 1] != srv_u[i]:
                    break
                j += 1

            drop_mph = (v_u[i] - v_u[j]) * MPS_TO_MPH
            # Drop the peak point itself (which may straddle the last pedal stroke)
            # and start from the first clearly coasting update (i + 1), if enough points remain.
            k_start = i + 1 if (j - i) >= 4 else i
            if drop_mph >= min_drop_mph and (j - k_start) >= 2:
                t_seg = t_u[k_start : j + 1]
                v_seg = v_u[k_start : j + 1]
                # Reject soft-pedaling decelerations where the rider is still actively pedaling
                # (Check if cadence drops below 20 rpm or if speed drops all the way to < 5 mph)
                m_seg = (sess.t >= t_seg[0]) & (sess.t <= t_seg[-1] + 2.0)
                min_cad = float(np.nanmin(sess.pm_cadence[m_seg])) if np.any(m_seg) else 0.0
                if min_cad > 20.0 and v_seg[-1] * MPS_TO_MPH > 5.5:
                    i = j + 1
                    continue
                segments.append(
                    CoastdownSegment(
                        session=sess.name,
                        index=seg_idx,
                        servo=int(round(float(srv_u[k_start]))),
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
