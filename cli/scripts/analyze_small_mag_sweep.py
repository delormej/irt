#!/usr/bin/env python3
"""Analyze a Phase 13B small-magnet (17x10 mm) calibration sweep log (BLE or ANT+ JSONL).

Auto-detects BLE GATT JSONL (`type == "ble"`) and ANT+ packet JSONL (`type == "packet"`),
extracts Mag-OFF & Mag-ON hold windows with exact crank-torque power (when present) and
rotational inertia (`M_eff = 11.2 kg`), runs the 1-state virtual drum thermal ODE, detects
any servo clamping or inner-rim peak/droop (`800..900`), fits `v_pk0` and a strictly
decreasing `MAG_LUT_SMALL_A10` (`x_peak..1600`, step 25, x10), and predicts `v2.6.0`
Mag-ON `1100` (`8.0 -> 4.0 m/s`) spin-down duration and `k_gap` band consistency.

Usage:
    cd cli && uv run python scripts/analyze_small_mag_sweep.py ../data/<log>.jsonl
"""

from __future__ import annotations

import argparse
import json
import math
import struct
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

import numpy as np
from scipy.optimize import least_squares

MPH_TO_MPS = 0.44704
MPS_TO_MPH = 1.0 / MPH_TO_MPS
ALPHA_AL = 0.0040
THERMAL_C_DRUM = 2383.0
THERMAL_H0 = 1.14
THERMAL_H1 = 0.504
THERMAL_MAX_DT_C = 120.0
DEFAULT_M_EFF = 11.2
FW_DEFAULT_K_DRAG = 0.015728
FW_NOMINAL_F_RR = 15.018

PROVISIONAL_LUT_X = np.arange(900, 1601, 25, dtype=float)
PROVISIONAL_LUT_A = (
    np.array(
        [
            4000, 3947, 3881, 3800, 3701, 3582, 3440, 3274, 3084, 2870,
            2635, 2384, 2124, 1862, 1605, 1362, 1136,  934,  755,  601,
             471,  362,  272,  199,  140,   92,   54,   24,    0,
        ],
        dtype=float,
    )
    / 10.0
)
PROVISIONAL_V_PK0 = 8.458


def load_sweep_jsonl(path: Path) -> dict[str, Any]:
    """Load either a BLE GATT JSONL or ANT+ packet JSONL log into unified arrays."""
    session: dict[str, Any] = {}
    markers: list[tuple[float, str, dict[str, Any] | None]] = []
    spd_pts: list[tuple[float, float, float]] = []  # (t, speed_mps, trainer_w)
    srv_pts: list[tuple[float, int, int]] = []  # (t, servo, fw_revs)
    pm_inst_pts: list[tuple[float, float]] = []  # (t, watts)
    pm_tq_raw: list[tuple[float, int, int, int, str]] = []  # (t, cnt/rev, t_ticks, accum_tq, kind)
    spindown_p01: list[tuple[float, int, float | None, int]] = []
    transport = "unknown"

    with path.open() as f:
        for line in f:
            obj = json.loads(line)
            tp = obj.get("type")
            if tp == "session":
                session = obj
                transport = obj.get("transport", "ant")
                continue
            if tp == "marker":
                markers.append((obj["elapsedMs"] / 1000.0, obj["label"], obj.get("details")))
                continue
            if tp == "ble":
                transport = "ble"
                t = obj["elapsedMs"] / 1000.0
                raw = bytes.fromhex(obj["hex"])
                cu, d = obj.get("charUuid"), obj.get("dir")
                if cu == "e8990003-efd1-41bf-408c-e54bbbc844c4" and d == "NOTIFY" and len(raw) >= 10:
                    pg = raw[2:10]
                    if pg[0] == 0xF1:
                        sv = struct.unpack_from("<H", pg, 1)[0]
                        fw = struct.unpack_from("<H", pg, 5)[0]
                        srv_pts.append((t, sv, fw))
                    elif pg[0] == 0x01:
                        temp_c = (pg[3] * 0.5 - 25.0) if pg[3] != 0xFF else None
                        sd_ms = struct.unpack_from("<H", pg, 6)[0]
                        spindown_p01.append((t, pg[1], temp_c, sd_ms))
                elif cu == "0x2AD2" and d == "NOTIFY" and len(raw) >= 4:
                    flags = struct.unpack_from("<H", raw, 0)[0]
                    off = 2
                    spd_mps = math.nan
                    if (flags & 0x0001) == 0 and off + 2 <= len(raw):
                        spd_mps = struct.unpack_from("<H", raw, off)[0] * 0.01 / 3.6
                        off += 2
                    if (flags & 0x0002) and off + 2 <= len(raw):
                        off += 2
                    if (flags & 0x0004) and off + 2 <= len(raw):
                        off += 2
                    if (flags & 0x0008) and off + 2 <= len(raw):
                        off += 2
                    if (flags & 0x0010) and off + 3 <= len(raw):
                        off += 3
                    if (flags & 0x0020) and off + 2 <= len(raw):
                        off += 2
                    tr_w = math.nan
                    if (flags & 0x0040) and off + 2 <= len(raw):
                        tr_w = float(struct.unpack_from("<h", raw, off)[0])
                    if not math.isnan(spd_mps):
                        spd_pts.append((t, spd_mps, tr_w))
                elif cu == "0x2A63" and d == "NOTIFY" and len(raw) >= 4:
                    flags = struct.unpack_from("<H", raw, 0)[0]
                    pwr = float(struct.unpack_from("<h", raw, 2)[0])
                    pm_inst_pts.append((t, pwr))
                    off = 4
                    if flags & 0x0001:
                        off += 1
                    tq = struct.unpack_from("<H", raw, off)[0] if (flags & 0x0004 and off + 2 <= len(raw)) else None
                    if flags & 0x0004:
                        off += 2
                    if flags & 0x0010:
                        off += 6
                    if (flags & 0x0020) and tq is not None and off + 4 <= len(raw):
                        cr_rev, cr_t1024 = struct.unpack_from("<HH", raw, off)
                        pm_tq_raw.append((t, cr_rev, cr_t1024, tq, "ble_cps"))
            elif tp == "packet" and obj.get("dir") == "RX":
                transport = "ant"
                t = obj["elapsedMs"] / 1000.0
                src, pg, dec = obj.get("src"), obj.get("page"), obj.get("decoded") or {}
                if src == "trainer":
                    if pg == 16 and "speedMps" in dec:
                        spd_pts.append((t, float(dec["speedMps"]), math.nan))
                    elif pg == 25 and "instantPowerW" in dec and spd_pts:
                        t_prev, v_prev, _ = spd_pts[-1]
                        if abs(t - t_prev) < 0.35:
                            spd_pts[-1] = (t_prev, v_prev, float(dec["instantPowerW"]))
                    elif pg == 241 and "servoPosition" in dec:
                        srv_pts.append((t, int(dec["servoPosition"]), int(dec.get("flywheelRevs", 0))))
                    elif pg == 1 and "spinDownTimeMs" in dec:
                        spindown_p01.append(
                            (
                                t,
                                0x80 if dec.get("spinDownSuccess") else 0x00,
                                dec.get("temperatureC"),
                                int(dec["spinDownTimeMs"]),
                            )
                        )
                elif src == "power_meter":
                    if pg == 16 and "instantPowerW" in dec:
                        pm_inst_pts.append((t, float(dec["instantPowerW"])))
                    elif pg == 18 and "accumulatedTorqueRaw" in dec:
                        pm_tq_raw.append(
                            (
                                t,
                                int(dec["eventCount"]),
                                int(dec["periodTicks"]),
                                int(dec["accumulatedTorqueRaw"]),
                                "ant_p18",
                            )
                        )

    # Derive exact crank-torque power series when available
    tq_t: list[float] = []
    tq_w: list[float] = []
    prev = None
    for row in pm_tq_raw:
        t, cnt, t_ticks, tq, kind = row
        if prev is not None and cnt != prev[1] and kind == prev[4]:
            if kind == "ble_cps":
                drev = (cnt - prev[1]) & 0xFFFF
                dt_ticks = (t_ticks - prev[2]) & 0xFFFF
                dtq = (tq - prev[3]) & 0xFFFF
                if 0 < drev <= 5 and dt_ticks > 0 and (t - prev[0]) < 4.0:
                    w = (2.0 * math.pi * (dtq / 32.0)) / (dt_ticks / 1024.0)
                    if 0.0 <= w <= 1500.0:
                        tq_t.append(0.5 * (prev[0] + t))
                        tq_w.append(w)
            else:
                de = (cnt - prev[1]) & 0xFF
                dper = (t_ticks - prev[2]) & 0xFFFF
                dtq = (tq - prev[3]) & 0xFFFF
                if 0 < de <= 5 and dper > 0 and (t - prev[0]) < 4.0:
                    w = (2.0 * math.pi * 64.0 * dtq) / dper
                    if 0.0 <= w <= 1500.0:
                        tq_t.append(0.5 * (prev[0] + t))
                        tq_w.append(w)
        prev = row

    return {
        "transport": transport,
        "session": session,
        "markers": markers,
        "spindown_p01": spindown_p01,
        "spd_t": np.array([x[0] for x in spd_pts], dtype=float),
        "spd_v": np.array([x[1] for x in spd_pts], dtype=float),
        "spd_trw": np.array([x[2] for x in spd_pts], dtype=float),
        "srv_t": np.array([x[0] for x in srv_pts], dtype=float),
        "srv_x": np.array([x[1] for x in srv_pts], dtype=int),
        "pm_inst_t": np.array([x[0] for x in pm_inst_pts], dtype=float),
        "pm_inst_w": np.array([x[1] for x in pm_inst_pts], dtype=float),
        "pm_tq_t": np.array(tq_t, dtype=float),
        "pm_tq_w": np.array(tq_w, dtype=float),
    }


def extract_holds(
    data: dict[str, Any],
    *,
    m_eff: float,
    max_dvdt: float,
    min_dur_s: float = 6.0,
) -> tuple[list[dict[str, Any]], list[tuple[str, int, int]]]:
    """Extract clean settled hold/rest windows from calibration markers."""
    cal_markers = [
        m
        for m in data["markers"]
        if m[1] in ("calibration_start", "calibration_step", "calibration_complete", "calibration_abort")
    ]
    runs: list[list[tuple[float, str, dict[str, Any] | None]]] = []
    cur: list[tuple[float, str, dict[str, Any] | None]] = []
    for m in cal_markers:
        if m[1] == "calibration_start":
            if cur:
                runs.append(cur)
            cur = [m]
        else:
            cur.append(m)
    if cur:
        runs.append(cur)

    spd_t, spd_v, spd_trw = data["spd_t"], data["spd_v"], data["spd_trw"]
    srv_t, srv_x = data["srv_t"], data["srv_x"]
    use_tq = len(data["pm_tq_t"]) >= 10
    pm_t = data["pm_tq_t"] if use_tq else data["pm_inst_t"]
    pm_w = data["pm_tq_w"] if use_tq else data["pm_inst_w"]

    holds: list[dict[str, Any]] = []
    clamped_steps: list[tuple[str, int, int]] = []

    for run in runs:
        for i, m in enumerate(run):
            if m[1] in ("calibration_complete", "calibration_abort"):
                continue
            det = m[2] or {}
            t0 = m[0]
            t1 = run[i + 1][0] if i + 1 < len(run) else (t0 + 15.0)
            dur = t1 - t0
            phase = det.get("phase", "")
            step_id = str(det.get("stepId", f"step_{i}"))
            tgt_sv = det.get("targetServo")
            # Strictly exclude transient spin-up and coastdown steps from steady-state fitting
            # (critical for BLE logs, where 1 Hz 0x2AD2/0xF1 severely undersamples coastdowns).
            if dur < min_dur_s or phase in ("spinup", "coastdown") or tgt_sv is None:
                continue

            m_srv = (srv_t >= t0) & (srv_t < t1)
            if int(np.sum(m_srv)) < 2:
                continue
            sv_vals = srv_x[m_srv]
            t_vals = srv_t[m_srv]
            act_sv = int(np.median(sv_vals[len(sv_vals) // 2 :]))
            if abs(act_sv - int(tgt_sv)) >= 20:
                clamped_steps.append((step_id, int(tgt_sv), act_sv))

            t_sv_reached = float(t_vals[np.where(sv_vals == act_sv)[0][0]])
            if step_id == "tire_warmup":
                t_start = t0 + 15.0
            elif phase in ("rest", "cooldown"):
                t_start = max(t_sv_reached + 5.0, t0 + 6.0)
            else:
                t_start = max(t_sv_reached + 2.0, t0 + (2.0 if dur <= 9.0 else 3.0))
            t_end = t1 - 0.35

            m_spd = (spd_t >= t_start) & (spd_t <= t_end)
            if int(np.sum(m_spd)) < 3:
                continue
            ts = spd_t[m_spd]
            vs = spd_v[m_spd]
            trws = spd_trw[m_spd]

            # Trim leading ramp samples if speed is still accelerating rapidly
            k0 = 0
            while len(ts) - k0 > 3:
                dt_head = max(float(ts[k0 + 1] - ts[k0]), 0.1)
                if abs(float(vs[k0 + 1] - vs[k0]) / dt_head) > 0.35:
                    k0 += 1
                else:
                    break
            ts, vs, trws = ts[k0:], vs[k0:], trws[k0:]
            if len(ts) < 3:
                continue

            ta, tb = float(ts[0]), float(ts[-1])
            m_pm = (pm_t >= ta) & (pm_t <= tb)
            if int(np.sum(m_pm)) < 3:
                continue

            dvdt = float(np.polyfit(ts - ts[0], vs, 1)[0])
            v_mean = float(np.mean(vs))
            pm_mean = float(np.mean(pm_w[m_pm]))
            p_acc = m_eff * v_mean * dvdt
            p_ss = pm_mean - p_acc
            holds.append(
                {
                    "step_id": step_id,
                    "phase": phase,
                    "tgt_sv": int(tgt_sv),
                    "act_sv": act_sv,
                    "t_mid": 0.5 * (ta + tb),
                    "dur": tb - ta,
                    "v": v_mean,
                    "v_mph": v_mean * MPS_TO_MPH,
                    "dvdt": dvdt,
                    "pm_w": pm_mean,
                    "p_acc": p_acc,
                    "p_ss": p_ss,
                    "tr_w": float(np.nanmean(trws)) if np.any(~np.isnan(trws)) else math.nan,
                    "clean": abs(dvdt) <= max_dvdt,
                }
            )
    return holds, clamped_steps


def simulate_thermal_series(
    spd_t: np.ndarray,
    spd_v: np.ndarray,
    srv_t: np.ndarray,
    srv_x: np.ndarray,
    lut_x: np.ndarray,
    lut_a: np.ndarray,
    v_pk0: float,
    k_gap: float = 1.0,
) -> np.ndarray:
    """Integrate the firmware 1-state virtual drum thermal ODE over the full session."""
    idx_srv = np.clip(np.searchsorted(srv_t, spd_t, side="right") - 1, 0, len(srv_x) - 1)
    sv_grid = srv_x[idx_srv]
    dT = np.zeros(len(spd_t), dtype=float)
    for k in range(1, len(spd_t)):
        dt_s = min(max(float(spd_t[k] - spd_t[k - 1]), 0.0), 3.0)
        vk = max(0.0, float(spd_v[k - 1]))
        svk = int(sv_grid[k - 1])
        ak = 0.0 if svk >= 1600 else float(np.interp(svk, lut_x, lut_a, left=lut_a[0], right=0.0))
        vpke = v_pk0 * (1.0 + ALPHA_AL * dT[k - 1])
        pm = k_gap * ak * (vk * vk) / (vpke * vpke + vk * vk) if vk > 0.0 else 0.0
        cool = (THERMAL_H0 + THERMAL_H1 * vk) * dT[k - 1]
        dT[k] = min(max(dT[k - 1] + dt_s * (pm - cool) / THERMAL_C_DRUM, 0.0), THERMAL_MAX_DT_C)
    return dT


def fit_joint_physical(
    holds: list[dict[str, Any]],
    data: dict[str, Any],
    fixed_k_drag: float | None = None,
) -> dict[str, Any]:
    """Jointly fit base drag, tire warm-up slope, cold v_pk0, and per-servo A(x)."""
    clean = [h for h in holds if h["clean"]]
    servos = sorted({h["act_sv"] for h in clean if h["act_sv"] < 1600})
    sidx = {s: i for i, s in enumerate(servos)}
    v_all = np.array([h["v"] for h in clean], dtype=float)
    p_all = np.array([h["p_ss"] for h in clean], dtype=float)
    t_all = np.array([h["t_mid"] for h in clean], dtype=float)
    sv_all = np.array([h["act_sv"] for h in clean], dtype=int)
    t_ref = float(np.median(t_all))

    dT_grid = np.zeros(len(data["spd_t"]), dtype=float)
    k_d = fixed_k_drag if fixed_k_drag is not None else 0.025
    frr0, frr_sl, vpk = 15.2, 0.0, 9.5
    amps = np.full(len(servos), 200.0, dtype=float)
    err = np.zeros_like(p_all)

    for _ in range(4):
        dT_h = np.interp(t_all, data["spd_t"], dT_grid)

        def resid(p: np.ndarray) -> np.ndarray:
            if fixed_k_drag is None:
                kd_i, frr_i, sl_i, vpk_i = p[0], p[1], p[2], p[3]
                a_i = p[4:]
            else:
                kd_i = fixed_k_drag
                frr_i, sl_i, vpk_i = p[0], p[1], p[2]
                a_i = p[3:]
            frr_t = frr_i + sl_i * (t_all - t_ref) / 1000.0
            pb = (kd_i * v_all * v_all + frr_t) * v_all
            vpke = vpk_i * (1.0 + ALPHA_AL * dT_h)
            sf = (v_all * v_all) / (vpke * vpke + v_all * v_all)
            a_vec = np.array([0.0 if s >= 1600 else a_i[sidx[s]] for s in sv_all], dtype=float)
            return pb + a_vec * sf - p_all

        if fixed_k_drag is None:
            x0 = [k_d, frr0, frr_sl, vpk] + amps.tolist()
            lb = [0.0, 8.0, -4.0, 3.0] + [0.0] * len(servos)
            ub = [0.1, 25.0, 4.0, 22.0] + [2000.0] * len(servos)
        else:
            x0 = [frr0, frr_sl, vpk] + amps.tolist()
            lb = [8.0, -4.0, 3.0] + [0.0] * len(servos)
            ub = [25.0, 4.0, 22.0] + [2000.0] * len(servos)

        res = least_squares(resid, x0=x0, bounds=(lb, ub), max_nfev=15000)
        if fixed_k_drag is None:
            k_d, frr0, frr_sl, vpk = [float(x) for x in res.x[:4]]
            amps = np.array(res.x[4:], dtype=float)
        else:
            k_d = float(fixed_k_drag)
            frr0, frr_sl, vpk = [float(x) for x in res.x[:3]]
            amps = np.array(res.x[3:], dtype=float)
        err = res.fun

        lx = np.array(servos + [1600], dtype=float)
        ly = np.append(amps, 0.0)
        dT_grid = simulate_thermal_series(
            data["spd_t"], data["spd_v"], data["srv_t"], data["srv_x"], lx, ly, vpk
        )

    return {
        "k_drag": k_d,
        "f_rr_mid": frr0,
        "f_rr_slope_per_1000s": frr_sl,
        "t_ref": t_ref,
        "v_pk0": vpk,
        "servos": servos,
        "amps": {s: float(amps[i]) for i, s in enumerate(servos)},
        "rmse_w": float(np.sqrt(np.mean(err**2))),
        "max_err_w": float(np.max(np.abs(err))),
        "dT_grid": dT_grid,
        "clean_holds": clean,
        "residuals": err,
    }


def fit_monotonic_lut(amps: dict[int, float]) -> dict[str, Any]:
    """Detect empirical peak x_peak and fit strictly decreasing 25-tick LUT over x_peak..1600."""
    xs = sorted(amps.keys())
    peak_sv = max(xs, key=lambda s: amps[s])
    # Snap x_peak to 25-tick grid in [800, 1000]
    x_peak = int(round(peak_sv / 25.0) * 25)
    x_peak = max(800, min(1000, x_peak))

    # Fit generalized logistic on strictly decreasing branch >= x_peak plus anchor (1600, 0)
    fit_x = np.array([s for s in xs if s >= x_peak] + [1600], dtype=float)
    fit_y = np.array([amps[s] for s in xs if s >= x_peak] + [0.0], dtype=float)
    lut_x = np.arange(x_peak, 1601, 25, dtype=float)

    def glog(x: np.ndarray, a_max: float, x0: float, s: float, nu: float) -> np.ndarray:
        def sig(z: np.ndarray | float) -> np.ndarray | float:
            return np.power(1.0 + np.exp(np.clip((z - x0) / s, -40.0, 40.0)), -nu)

        s0 = sig(float(x_peak))
        s1 = sig(1600.0)
        return np.maximum(0.0, a_max * (sig(x) - s1) / max(float(s0 - s1), 1e-9))

    a_peak = float(amps[peak_sv])
    res = least_squares(
        lambda p: glog(fit_x, *p) - fit_y,
        x0=[a_peak, 1100.0, 100.0, 1.0],
        bounds=([a_peak * 0.90, 800.0, 20.0, 0.2], [a_peak * 1.15, 1350.0, 300.0, 5.0]),
        max_nfev=10000,
    )
    lut_a = glog(lut_x, *res.x)
    lut_a[-1] = 0.0
    lut_a10 = np.round(lut_a * 10.0).astype(int)
    for i in range(len(lut_a10) - 2, -1, -1):
        if lut_a10[i] <= lut_a10[i + 1]:
            lut_a10[i] = lut_a10[i + 1] + 1

    droop_below = {s: amps[s] - amps[peak_sv] for s in xs if s < peak_sv}
    return {
        "x_peak": x_peak,
        "measured_peak_sv": peak_sv,
        "droop_below_peak": droop_below,
        "lut_x": lut_x,
        "lut_a10": lut_a10,
        "lut_a": lut_a10 / 10.0,
        "logistic_params": [float(v) for v in res.x],
        "lut_fit_rmse_w": float(np.sqrt(np.mean(res.fun**2))),
    }


def rk4_mag_on_spindown_ms(
    a1100: float,
    v_pk0: float,
    *,
    k_drag: float = FW_DEFAULT_K_DRAG,
    f_rr: float = FW_NOMINAL_F_RR,
    m_eff: float = DEFAULT_M_EFF,
    v_hi: float = 8.0,
    v_lo: float = 4.0,
) -> float:
    """Compute nominal cold Mag-ON spin-down time (ms) from v_hi -> v_lo at servo 1100."""
    vs = np.linspace(v_lo, v_hi, 20000)
    f_tot = k_drag * vs * vs + f_rr + (a1100 * vs) / (v_pk0 * v_pk0 + vs * vs)
    return float(m_eff * np.trapezoid(1.0 / f_tot, vs) * 1000.0)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("log_path", type=Path, help="Path to BLE or ANT+ JSONL sweep log")
    parser.add_argument("--m-eff", type=float, default=DEFAULT_M_EFF, help="Effective inertia (kg)")
    parser.add_argument("--dvdt-max", type=float, default=0.15, help="Max |dv/dt| (m/s^2) for clean holds")
    args = parser.parse_args()

    data = load_sweep_jsonl(args.log_path)
    sess = data["session"]
    print(f"Log: {args.log_path} (transport={data['transport']})")
    if data["transport"] == "ble":
        print(
            "NOTE: BLE 0x2AD2/0xF1 is 1 Hz; coastdown steps are strictly excluded from all fits "
            "(only steady-state holds and on-device Page 0x01 spin-down results are used)."
        )
    print(
        f"FW: {(sess.get('productInfo') or {}).get('swRevision')} | "
        f"fecSettings: {sess.get('fecSettings')} | fecMagCal: {sess.get('fecMagCal')}"
    )
    print(
        f"Samples: speed={len(data['spd_t'])}, servo={len(data['srv_t'])}, "
        f"pm_inst={len(data['pm_inst_t'])}, pm_torque={len(data['pm_tq_t'])}"
    )

    if data["spindown_p01"]:
        print("\n=== PRE-SWEEP / IN-SESSION SPIN-DOWN RESULTS (Page 0x01) ===")
        for t, flags, temp_c, sd_ms in data["spindown_p01"]:
            print(f"  t={t:6.1f}s flags=0x{flags:02X} temp={temp_c} C spindown_ms={sd_ms}")

    sv_counts = Counter(int(x) for x in data["srv_x"])
    print("\nActual servos observed:", sorted(sv_counts.items()))

    holds, clamped = extract_holds(data, m_eff=args.m_eff, max_dvdt=args.dvdt_max)
    if clamped:
        print(f"\nWARNING: {len(clamped)} hold(s) had actual_servo != target_servo (likely magnet_type clamping):")
        for sid, tgt, act in clamped:
            print(f"  {sid:22s}: target={tgt} -> actual={act}")

    clean_n = sum(1 for h in holds if h["clean"])
    print(f"\nExtracted {len(holds)} holds ({clean_n} clean with |dv/dt| <= {args.dvdt_max:.2f} m/s^2)")

    # Consecutive Mag-OFF holds check
    moff_base = [h for h in holds if h["clean"] and h["step_id"].startswith("mag_off_hold_")]
    if len(moff_base) >= 3:
        v1 = np.array([h["v"] for h in moff_base])
        p1 = np.array([h["p_ss"] for h in moff_base])
        X1 = np.column_stack([v1**3, v1])
        c1 = np.linalg.lstsq(X1, p1, rcond=None)[0]
        rmse1 = float(np.sqrt(np.mean((X1 @ c1 - p1) ** 2)))
        print(
            f"\n=== MAG-OFF BASELINE BLOCK (n={len(moff_base)}) ===\n"
            f"  K_drag={c1[0]:.6f} N*s^2/m^2, F_rr={c1[1]:.3f} N, RMSE={rmse1:.2f} W"
        )

    # Joint physical fit (free K_drag) and firmware-default K_drag fit
    fit_phys = fit_joint_physical(holds, data, fixed_k_drag=None)
    fit_fwk = fit_joint_physical(holds, data, fixed_k_drag=FW_DEFAULT_K_DRAG)

    print("\n=== JOINT PHYSICAL FIT (Free K_drag, Pure Smythe alpha=1.0, Thermal ODE) ===")
    print(
        f"  K_drag={fit_phys['k_drag']:.6f}, F_rr(t={fit_phys['t_ref']:.0f}s)={fit_phys['f_rr_mid']:.3f} N "
        f"(slope {fit_phys['f_rr_slope_per_1000s']:+.3f} N/1000s)"
    )
    print(
        f"  v_pk0={fit_phys['v_pk0']:.4f} m/s ({fit_phys['v_pk0']*MPS_TO_MPH:.2f} mph) | "
        f"RMSE={fit_phys['rmse_w']:.2f} W, max|err|={fit_phys['max_err_w']:.1f} W"
    )
    print("  Per-servo A(x):")
    peak_a = max(fit_phys["amps"].values())
    for s in fit_phys["servos"]:
        a = fit_phys["amps"][s]
        print(f"    servo={s:4d}: A={a:6.2f} W ({a/peak_a*100:5.1f}% of peak)")

    print(
        f"\n  [Reference: Fixed K_drag={FW_DEFAULT_K_DRAG:.6f}] "
        f"v_pk0={fit_fwk['v_pk0']:.4f} m/s, RMSE={fit_fwk['rmse_w']:.2f} W, max|err|={fit_fwk['max_err_w']:.1f} W"
    )

    lut_info = fit_monotonic_lut(fit_phys["amps"])
    a1100 = float(np.interp(1100.0, lut_info["lut_x"], lut_info["lut_a"]))
    t_nom_ms = rk4_mag_on_spindown_ms(a1100, fit_phys["v_pk0"], m_eff=args.m_eff)
    t_phys_ms = rk4_mag_on_spindown_ms(
        a1100,
        fit_phys["v_pk0"],
        k_drag=fit_phys["k_drag"],
        f_rr=fit_phys["f_rr_mid"],
        m_eff=args.m_eff,
    )

    print("\n=== FITTED MONOTONIC LUT (PHYSICAL FIT) ===")
    print(
        f"  Measured peak servo: {lut_info['measured_peak_sv']} -> x_peak={lut_info['x_peak']} "
        f"({len(lut_info['lut_a10'])} pts, logistic RMSE={lut_info['lut_fit_rmse_w']:.2f} W)"
    )
    if lut_info["droop_below_peak"]:
        print(f"  Inner-rim droop below peak: {lut_info['droop_below_peak']}")
    elif lut_info["x_peak"] >= 900:
        print("  NOTE: Peak hit the lower measured bound (>=900); run unclamped 800..875 holds to verify true x_peak.")
    print(
        f"  MAG_SMALL_V_PK0_MPS             = {fit_phys['v_pk0']:.3f}f\n"
        f"  MAG_SMALL_MAX_RES_POS           = {lut_info['x_peak']}u\n"
        f"  MAG_SMALL_TARGET_TIME_MAG_ON_MS = {int(round(t_nom_ms / 5.0) * 5)}u  "
        f"(nominal RK4 8->4 m/s: {t_nom_ms:.0f} ms; this-roller baseline: {t_phys_ms:.0f} ms)"
    )
    print(f"  MAG_LUT_SMALL_A10[{len(lut_info['lut_a10'])}] = {lut_info['lut_a10'].tolist()}")

    # Residual matrix (Pred - Obs, W) using smooth LUT + physical fit
    dT_lut = simulate_thermal_series(
        data["spd_t"],
        data["spd_v"],
        data["srv_t"],
        data["srv_x"],
        lut_info["lut_x"],
        lut_info["lut_a"],
        fit_phys["v_pk0"],
    )
    grid: dict[tuple[int, int], list[float]] = defaultdict(list)
    errs: list[float] = []
    for h in fit_phys["clean_holds"]:
        dT_h = float(np.interp(h["t_mid"], data["spd_t"], dT_lut))
        frr_t = fit_phys["f_rr_mid"] + fit_phys["f_rr_slope_per_1000s"] * (h["t_mid"] - fit_phys["t_ref"]) / 1000.0
        pb = (fit_phys["k_drag"] * h["v"] ** 2 + frr_t) * h["v"]
        ak = 0.0 if h["act_sv"] >= 1600 else float(np.interp(h["act_sv"], lut_info["lut_x"], lut_info["lut_a"], left=lut_info["lut_a"][0], right=0.0))
        vpke = fit_phys["v_pk0"] * (1.0 + ALPHA_AL * dT_h)
        pred = pb + ak * (h["v"] ** 2) / (vpke**2 + h["v"] ** 2)
        e = pred - h["p_ss"]
        errs.append(e)
        spd_grp = int(round(h["v_mph"] / 5.0) * 5)
        grid[(h["act_sv"], spd_grp)].append(e)

    err_arr = np.array(errs)
    print(f"\n=== SMOOTH LUT RESIDUAL MATRIX (Pred - Obs, W; RMSE={np.sqrt(np.mean(err_arr**2)):.2f} W) ===")
    spds = sorted({k[1] for k in grid})
    svs = sorted({k[0] for k in grid})
    print(f"{'servo':>6} | " + " | ".join(f"{s:>6d} mph" for s in spds))
    for s in svs:
        cells = [
            f"{np.mean(grid[(s, sp)]):+10.1f}" if (s, sp) in grid else "         -"
            for sp in spds
        ]
        print(f"{s:6d} | " + " | ".join(cells))


if __name__ == "__main__":
    main()
