"""Phase 2 Offline Python Analysis & Model Bake-Off for Inside Ride e-Motion v2."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

import numpy as np
from scipy.optimize import least_squares, minimize

from . import default_bench_data_dir, default_output_dir
from .ingest import (
    MPH_TO_MPS,
    MPS_TO_MPH,
    CoastdownSegment,
    SessionData,
    StableWindow,
    extract_coastdowns,
    extract_stable_windows,
    load_ant_jsonl,
    load_coastdown_csv,
)
from .models import (
    ALPHA_AL,
    LUT_POSITIONS,
    CurrentFirmwareModel,
    EddyCurrentModel,
    compute_accel_power,
)


def fit_base_curve(windows: List[StableWindow], m_eff: float = 0.0) -> Tuple[float, float, float]:
    """Fit P_base(v) = (K_drag * v^2 + F_rr) * v on servo==2000 steady windows."""
    w2000 = [w for w in windows if w.servo >= 1600]
    v = np.array([w.speed_mps for w in w2000])
    dvdt = np.array([w.dv_dt_mps2 for w in w2000])
    p = np.array([w.pm_watts for w in w2000]) - m_eff * v * dvdt

    # Linear least squares in [v^3, v] with non-negativity
    X = np.column_stack([v ** 3, v])
    res = least_squares(lambda c: X @ c - p, x0=[0.025, 16.0], bounds=([0.0, 0.0], [1.0, 100.0]))
    k_drag, f_rr = float(res.x[0]), float(res.x[1])
    rmse = float(np.sqrt(np.mean(res.fun ** 2)))
    return k_drag, f_rr, rmse


def fit_eddy_current(
    windows: List[StableWindow],
    k_drag: float,
    f_rr: float,
    m_eff: float,
    fixed_alpha: float | None = None,
    thermal_scale_by_window: np.ndarray | None = None,
) -> Dict:
    """Jointly fit v_pk, alpha (or fixed), and per-servo amplitudes A(x)."""
    w_mag = [w for w in windows if w.servo < 1600]
    servos = sorted({w.servo for w in w_mag})
    srv_to_idx = {s: i for i, s in enumerate(servos)}

    v = np.array([w.speed_mps for w in w_mag])
    dvdt = np.array([w.dv_dt_mps2 for w in w_mag])
    s_idx = np.array([srv_to_idx[w.servo] for w in w_mag])
    p_base = (k_drag * v * v + f_rr) * v
    p_acc = m_eff * v * dvdt
    p_mag_obs = np.array([w.pm_watts for w in w_mag]) - p_base - p_acc

    # Equal-ish weighting per servo-speed cluster so 296 windows at 1150 don't drown out 900/1100/1300/1450
    counts = np.array([sum(1 for w in w_mag if w.servo == s) for s in servos], dtype=float)
    weights = np.array([1.0 / np.sqrt(counts[i]) for i in s_idx])
    if thermal_scale_by_window is not None:
        # Optional pre-known delta_T per window
        dT = thermal_scale_by_window
    else:
        dT = np.zeros_like(v)

    def unpack(params):
        if fixed_alpha is not None:
            v_pk = params[0]
            alpha = fixed_alpha
            amps = params[1:]
        else:
            v_pk = params[0]
            alpha = params[1]
            amps = params[2:]
        return v_pk, alpha, amps

    def residuals(params):
        v_pk, alpha, amps = unpack(params)
        v_pk_eff = v_pk * (1.0 + ALPHA_AL * dT)
        sf = (v * v) / np.power(v_pk_eff * v_pk_eff + v * v, alpha)
        pred = amps[s_idx] * sf
        return weights * (pred - p_mag_obs)

    if fixed_alpha is not None:
        x0 = [10.0] + [200.0] * len(servos)
        lb = [2.0] + [0.0] * len(servos)
        ub = [40.0] + [1e5] * len(servos)
    else:
        x0 = [7.0, 0.85] + [200.0] * len(servos)
        lb = [2.0, 0.70] + [0.0] * len(servos)
        ub = [40.0, 1.05] + [1e5] * len(servos)

    res = least_squares(residuals, x0=x0, bounds=(lb, ub), max_nfev=10000)
    v_pk, alpha, amps = unpack(res.x)
    v_pk_eff = v_pk * (1.0 + ALPHA_AL * dT)
    pred = amps[s_idx] * (v * v) / np.power(v_pk_eff * v_pk_eff + v * v, alpha)
    err = pred - p_mag_obs
    rmse_all = float(np.sqrt(np.mean(err ** 2)))

    per_servo = {}
    for i, s in enumerate(servos):
        mask = s_idx == i
        per_servo[s] = {
            "A": float(amps[i]),
            "n": int(np.sum(mask)),
            "rmse": float(np.sqrt(np.mean(err[mask] ** 2))),
            "bias": float(np.mean(err[mask])),
        }

    return {
        "v_pk": float(v_pk),
        "alpha": float(alpha),
        "amps": {s: float(amps[i]) for i, s in enumerate(servos)},
        "per_servo": per_servo,
        "rmse": rmse_all,
    }


def fit_lut_33(measured_amps: Dict[int, float]) -> Tuple[np.ndarray, Dict]:
    """Fit a smooth, strictly monotone engagement curve A(x) over 800..1600 and sample 33-pt LUT.

    Uses a shifted generalized logistic anchored to A(1600) = 0, informed by the physical
    magnet-over-drum engagement geometry (which saturates smoothly near 800 and decays to 0 at 1600).
    """
    # Physical 800/900 magnet saturation ratio prior (from historical position_force.csv: 54.65 / 48.05)
    hist_ratio_800_900 = 54.65 / 48.05

    xs = np.array(sorted(measured_amps.keys()), dtype=float)
    ys = np.array([measured_amps[int(x)] for x in xs], dtype=float)

    # Smooth logistic model with exact zero at x = 1600:
    # f(x) = A_max * (sig(x) - sig(1600)) / (sig(800) - sig(1600))
    # where sig(x) = 1 / (1 + exp((x - x0) / s))^nu
    def curve(x, a_max, x0, s, nu):
        def sig(z):
            return 1.0 / np.power(1.0 + np.exp(np.clip((z - x0) / s, -40, 40)), nu)
        s_end = sig(1600.0)
        s_beg = sig(800.0)
        return np.maximum(0.0, a_max * (sig(x) - s_end) / max(s_beg - s_end, 1e-9))

    a900 = measured_amps[900]

    def resid(p):
        pred = curve(xs, *p)
        r_meas = (pred - ys) / np.maximum(ys, 20.0)
        # Soft prior on 800/900 ratio from historical magnet geometry (prevents wild extrapolation)
        r_800 = 0.35 * ((curve(800.0, *p) / max(curve(900.0, *p), 1e-6)) - hist_ratio_800_900)
        return np.append(r_meas, r_800)

    res = least_squares(
        resid,
        x0=[a900 * hist_ratio_800_900, 1100.0, 95.0, 1.0],
        bounds=([a900 * 1.02, 850.0, 30.0, 0.3], [a900 * 1.6, 1350.0, 300.0, 4.0]),
        max_nfev=10000,
    )
    lut = curve(LUT_POSITIONS, *res.x)
    lut[-1] = 0.0  # Exact zero at 1600
    # Enforce strict non-increasing monotonicity
    for i in range(len(lut) - 2, -1, -1):
        if lut[i] < lut[i + 1]:
            lut[i] = lut[i + 1]

    # Check piecewise-linear interpolation error at midpoint positions vs continuous curve
    mid_x = LUT_POSITIONS[:-1] + 12.5
    mid_true = curve(mid_x, *res.x)
    mid_lin = 0.5 * (lut[:-1] + lut[1:])
    max_interp_pct = float(np.max(np.abs(mid_lin - mid_true) / np.maximum(mid_true, 1.0)) * 100.0)

    # Check fit error at measured servo positions
    meas_fit = {int(x): float(np.interp(x, LUT_POSITIONS, lut)) for x in xs}
    return lut, {
        "logistic_params": [float(v) for v in res.x],
        "hist_ratio_800_900": float(hist_ratio_800_900),
        "fitted_ratio_800_900": float(lut[0] / np.interp(900.0, LUT_POSITIONS, lut)),
        "max_mid_interp_pct": max_interp_pct,
        "measured_vs_lut": {int(x): {"measured": float(measured_amps[int(x)]), "lut": meas_fit[int(x)]} for x in xs},
    }


def estimate_meff_from_coastdowns(
    coastdowns: List[CoastdownSegment],
    model: EddyCurrentModel,
) -> Dict:
    """Estimate M_eff via energy balance dE = 0.5*M_eff*(v1^2 - v2^2) = P_avg * dt."""
    per_seg = []
    all_num_off, all_den_off = [], []
    all_num_1100, all_den_1100 = [], []

    for c in coastdowns:
        v = c.speed_mps
        t = c.t
        seg_vals = []
        for i in range(len(v) - 1):
            dt = t[i + 1] - t[i]
            if dt <= 0.1 or v[i] <= v[i + 1] or v[i + 1] < 1.5:
                continue
            v_mid = 0.5 * (v[i] + v[i + 1])
            # Trapezoidal average power over interval
            p1 = float(model.power_base(v[i]) + model.power_mag(v[i], c.servo))
            p2 = float(model.power_base(v[i + 1]) + model.power_mag(v[i + 1], c.servo))
            p_avg = 0.5 * (p1 + p2)
            ke_rate = 0.5 * (v[i] ** 2 - v[i + 1] ** 2) / dt  # m^2/s^3
            if ke_rate < 1.0:
                continue
            m_i = p_avg / ke_rate
            seg_vals.append(m_i)
            if c.servo >= 1600:
                all_num_off.append(p_avg * dt)
                all_den_off.append(0.5 * (v[i] ** 2 - v[i + 1] ** 2))
            elif c.servo == 1100:
                all_num_1100.append(p_avg * dt)
                all_den_1100.append(0.5 * (v[i] ** 2 - v[i + 1] ** 2))

        if seg_vals:
            per_seg.append({
                "session": c.session,
                "index": c.index,
                "servo": c.servo,
                "v_start_mph": c.v_start_mph,
                "v_end_mph": c.v_end_mph,
                "intervals": len(seg_vals),
                "m_eff_median": float(np.median(seg_vals)),
                "m_eff_mean": float(np.mean(seg_vals)),
            })

    m_off = float(np.sum(all_num_off) / np.sum(all_den_off)) if all_den_off else np.nan
    m_1100 = float(np.sum(all_num_1100) / np.sum(all_den_1100)) if all_den_1100 else np.nan
    m_joint = float((np.sum(all_num_off) + np.sum(all_num_1100)) / (np.sum(all_den_off) + np.sum(all_den_1100)))
    return {
        "m_eff_mag_off": m_off,
        "m_eff_mag_1100": m_1100,
        "m_eff_joint": m_joint,
        "per_segment": per_seg,
    }


def fit_thermal_model(
    s_therm: SessionData,
    base_model: EddyCurrentModel,
) -> Dict:
    """Fit 1-state virtual drum thermal ODE to the 15-min servo=1150 hold in 06-51-24.jsonl."""
    # Hold is ~455s..1354s; skip first 15s of servo transition/stabilization -> 470..1350s
    mask = (s_therm.t >= 470.0) & (s_therm.t <= 1350.0) & (s_therm.servo == 1150)
    t_h = s_therm.t[mask]
    v_h = s_therm.speed_mps[mask]
    w_h = s_therm.pm_watts[mask]

    # Measure empirical drift in 60s bins, speed-normalized using cold model
    p_cold_h = base_model.power_base(v_h) + base_model.power_mag(v_h, np.full_like(v_h, 1150.0), 0.0)
    p_base_h = base_model.power_base(v_h)
    p_mag_obs = w_h - p_base_h
    p_mag_cold = base_model.power_mag(v_h, np.full_like(v_h, 1150.0), 0.0)
    # Ratio of actual mag power to cold-model mag power (removes speed jitter)
    ratio = p_mag_obs / np.maximum(p_mag_cold, 1.0)

    # Bin into 30s intervals for clean drift curve & ODE fitting
    t0 = t_h[0]
    bins_t, bins_ratio, bins_pm, bins_v, bins_mag = [], [], [], [], []
    for bt in np.arange(t0, t_h[-1] - 15.0, 30.0):
        bm = (t_h >= bt) & (t_h < bt + 30.0)
        if np.sum(bm) >= 20:
            bins_t.append(float(np.mean(t_h[bm]) - t0))
            bins_ratio.append(float(np.mean(ratio[bm])))
            bins_pm.append(float(np.mean(w_h[bm])))
            bins_v.append(float(np.mean(v_h[bm])))
            bins_mag.append(float(np.mean(p_mag_obs[bm])))

    bins_t = np.array(bins_t)
    bins_ratio = np.array(bins_ratio)
    bins_pm = np.array(bins_pm)
    bins_v = np.array(bins_v)

    # Initial cold mag power (first 90s) vs hot mag power (last 180s)
    r_cold = float(np.mean(bins_ratio[:3]))
    r_hot = float(np.mean(bins_ratio[-6:]))
    mag_drift_pct = (r_hot - r_cold) / r_cold * 100.0
    total_drift_w = float(np.mean(bins_pm[-6:]) - np.mean(bins_pm[:3]))
    total_drift_pct = total_drift_w / float(np.mean(bins_pm[:3])) * 100.0

    # Fit (a1150_cold_scale, C_drum, h_eff) on the full 06-51-24 timeline
    # Note: since speed is ~constant (~6.8 m/s) during the soak, h0 and h1*v are collinear;
    # we parameterize h_total(v) = h0 + h1 * v with physically grounded split h0 = 0.25 * h_at_vref,
    # h1 = 0.75 * h_at_vref / v_ref (natural + forced convection on a spinning aluminum drum).
    v_ref = float(np.mean(v_h))

    def resid(params):
        a_scale, c_drum, h_ref = params
        h0 = 0.25 * h_ref
        h1 = 0.75 * h_ref / v_ref
        m_tmp = EddyCurrentModel(
            k_drag=base_model.k_drag,
            f_rr=base_model.f_rr,
            v_pk0=base_model.v_pk0,
            alpha=base_model.alpha,
            lut_a=base_model.lut_a * a_scale,
            m_eff=base_model.m_eff,
            c_drum=c_drum,
            h0=h0,
            h1=h1,
        )
        p_pred, _ = m_tmp.predict(s_therm.t, s_therm.speed_mps, s_therm.servo, use_inertia=True, use_thermal=True)
        # Compare 30s bin averages during hold
        pred_bins = []
        for bt in np.arange(t0, t_h[-1] - 15.0, 30.0):
            bm_full = (s_therm.t >= bt) & (s_therm.t < bt + 30.0)
            if np.sum(bm_full) >= 20:
                pred_bins.append(float(np.mean(p_pred[bm_full])))
        return np.array(pred_bins) - bins_pm

    res = least_squares(
        resid,
        x0=[1.04, 1400.0, 5.0],
        bounds=([0.90, 200.0, 1.0], [1.20, 10000.0, 40.0]),
        max_nfev=3000,
    )
    a_scale, c_drum, h_ref = [float(x) for x in res.x]
    h0 = 0.25 * h_ref
    h1 = 0.75 * h_ref / v_ref
    tau_s = c_drum / h_ref

    # Compute final dT at end of soak & after cooldown
    m_fit = EddyCurrentModel(
        k_drag=base_model.k_drag,
        f_rr=base_model.f_rr,
        v_pk0=base_model.v_pk0,
        alpha=base_model.alpha,
        lut_a=base_model.lut_a * a_scale,
        m_eff=base_model.m_eff,
        c_drum=c_drum,
        h0=h0,
        h1=h1,
    )
    p_pred_therm, dT_trace = m_fit.predict(s_therm.t, s_therm.speed_mps, s_therm.servo, use_inertia=True, use_thermal=True)
    p_pred_noth, _ = base_model.predict(s_therm.t, s_therm.speed_mps, s_therm.servo, use_inertia=True, use_thermal=False)

    rmse_hold_noth = float(np.sqrt(np.mean((p_pred_noth[mask] - w_h) ** 2)))
    rmse_hold_therm = float(np.sqrt(np.mean((p_pred_therm[mask] - w_h) ** 2)))
    bin_rmse_noth = float(np.sqrt(np.mean((
        np.array([np.mean(p_pred_noth[(s_therm.t >= bt) & (s_therm.t < bt + 30.0)]) for bt in np.arange(t0, t_h[-1] - 15.0, 30.0)])
        - bins_pm
    ) ** 2)))
    bin_rmse_therm = float(np.sqrt(np.mean(res.fun ** 2)))

    return {
        "a_cold_scale": a_scale,
        "c_drum_j_per_k": c_drum,
        "h0_w_per_k": h0,
        "h1_w_per_k_mps": h1,
        "h_at_15mph": h_ref,
        "tau_s": tau_s,
        "peak_dT_K": float(np.max(dT_trace)),
        "end_of_session_dT_K": float(dT_trace[-1]),
        "mag_drift_pct": mag_drift_pct,
        "total_drift_w": total_drift_w,
        "total_drift_pct": total_drift_pct,
        "rmse_hold_4hz_no_thermal": rmse_hold_noth,
        "rmse_hold_4hz_with_thermal": rmse_hold_therm,
        "rmse_hold_30s_no_thermal": bin_rmse_noth,
        "rmse_hold_30s_with_thermal": bin_rmse_therm,
        "bins_t_s": bins_t.tolist(),
        "bins_pm_w": bins_pm.tolist(),
        "bins_ratio": bins_ratio.tolist(),
        "dT_trace": dT_trace,
    }


def sweep_velocity_filter(
    sessions: List[SessionData],
    model: EddyCurrentModel,
    windows_s: List[float] = [0.25, 0.5, 0.75, 1.0, 1.25, 1.5],
) -> List[Dict]:
    """Sweep causal velocity filter window on active accelerations (surges) vs steady regimes."""
    results = []
    for ws in windows_s:
        m = EddyCurrentModel(
            k_drag=model.k_drag,
            f_rr=model.f_rr,
            v_pk0=model.v_pk0,
            alpha=model.alpha,
            lut_a=model.lut_a,
            m_eff=model.m_eff,
            vel_filter_s=ws,
        )
        surge_errs, stdy_errs = [], []
        for s in sessions:
            p_pred, _ = m.predict(s.t, s.speed_mps, s.servo, use_inertia=True, use_thermal=False)
            # Smooth 1s gradient just for regime classification (avoid ZOH staircase spikes)
            k = max(1, int(round(1.0 / float(np.median(np.diff(s.t))))))
            v_sm = np.convolve(s.speed_mps, np.ones(k) / k, mode="same")
            dvdt = np.gradient(v_sm, s.t)
            # Active pedaling mask (exclude PM stale-hold coastdowns where speed drops fast)
            valid = ~np.isnan(s.pm_watts) & (s.speed_mps > 2.0) & (s.pm_watts > 30) & (s.pm_cadence > 30)
            surge = valid & (dvdt > 0.20)
            stdy = valid & (np.abs(dvdt) < 0.06)
            if np.any(surge):
                surge_errs.append(p_pred[surge] - s.pm_watts[surge])
            if np.any(stdy):
                stdy_errs.append(p_pred[stdy] - s.pm_watts[stdy])
        de = np.concatenate(surge_errs)
        se = np.concatenate(stdy_errs)
        results.append({
            "window_s": ws,
            "surge_rmse": float(np.sqrt(np.mean(de ** 2))),
            "surge_mae": float(np.mean(np.abs(de))),
            "surge_bias": float(np.mean(de)),
            "steady_rmse": float(np.sqrt(np.mean(se ** 2))),
            "steady_mae": float(np.mean(np.abs(se))),
        })
    return results


def metrics(pred: np.ndarray, obs: np.ndarray) -> Dict[str, float]:
    err = pred - obs
    return {
        "n": int(len(err)),
        "rmse": float(np.sqrt(np.mean(err ** 2))),
        "mae": float(np.mean(np.abs(err))),
        "bias": float(np.mean(err)),
    }


def make_plots(
    out_dir: Path,
    s_coast: SessionData,
    s_therm: SessionData,
    s_sweep: SessionData,
    s_base: SessionData,
    all_windows: List[StableWindow],
    fw_model: CurrentFirmwareModel,
    m_noth: EddyCurrentModel,
    m_therm: EddyCurrentModel,
    therm_res: Dict,
    dT_sweep_init: float,
) -> None:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    out_dir.mkdir(parents=True, exist_ok=True)

    # 1. Speed Sweep & Model Fit Curves (P_total vs mph per servo)
    fig, ax = plt.subplots(figsize=(10, 6))
    colors = {2000: "#555555", 1450: "#1f77b4", 1300: "#2ca02c", 1150: "#ff7f0e", 1100: "#d62728", 900: "#9467bd"}
    v_plot_mph = np.linspace(4.0, 32.0, 200)
    v_plot_mps = v_plot_mph * MPH_TO_MPS

    for srv in [2000, 1450, 1300, 1150, 1100, 900]:
        ws = [w for w in all_windows if w.servo == srv]
        if not ws:
            continue
        ax.scatter(
            [w.speed_mph for w in ws],
            [w.pm_watts for w in ws],
            s=18,
            alpha=0.55,
            color=colors[srv],
            label=f"Measured srv={srv} (n={len(ws)})",
        )
        p_new = m_noth.power_base(v_plot_mps) + m_noth.power_mag(v_plot_mps, np.full_like(v_plot_mps, srv))
        p_old = fw_model.predict(v_plot_mps, np.full_like(v_plot_mps, srv))
        ax.plot(v_plot_mph, p_new, color=colors[srv], lw=2.0)
        ax.plot(v_plot_mph, p_old, color=colors[srv], lw=1.2, ls="--", alpha=0.6)

    ax.set_xlabel("Roller Speed (mph)")
    ax.set_ylabel("Power (W)")
    ax.set_title("Steady-State Power Curves: Solid = New Eddy-Current Model, Dashed = Current Firmware")
    ax.grid(True, alpha=0.3)
    ax.legend(fontsize=8, ncol=2)
    ax.set_ylim(0, 520)
    fig.tight_layout()
    fig.savefig(out_dir / "01_speed_sweep_fit.png", dpi=150)
    plt.close(fig)

    # 2. 33-point LUT A(x)
    fig, ax = plt.subplots(figsize=(8, 4.5))
    ax.plot(LUT_POSITIONS, m_noth.lut_a, "o-", lw=2, markersize=4, label="33-pt LUT A(x)")
    ax.set_xlabel("Servo Position (user units)")
    ax.set_ylabel("Engagement Amplitude A(x)")
    ax.set_title("Monotonic 33-Point Magnetic Engagement LUT A(x) (800..1600, step 25)")
    ax.invert_xaxis()
    ax.grid(True, alpha=0.3)
    ax.legend()
    fig.tight_layout()
    fig.savefig(out_dir / "02_lut_engagement.png", dpi=150)
    plt.close(fig)

    # 3. Thermal Soak (06-51-24.jsonl)
    fig, (ax1, ax2) = plt.subplots(2, 1, figsize=(10, 6.5), sharex=True)
    p_fw = fw_model.predict(s_therm.speed_mps, s_therm.servo)
    p_m1, _ = m_noth.predict(s_therm.t, s_therm.speed_mps, s_therm.servo, use_inertia=True, use_thermal=False)
    p_m2, dT = m_therm.predict(s_therm.t, s_therm.speed_mps, s_therm.servo, use_inertia=True, use_thermal=True)

    # Smooth 10s rolling mean for readable plot
    k = 40
    kern = np.ones(k) / k
    t_min = s_therm.t / 60.0
    ax1.plot(t_min, np.convolve(s_therm.pm_watts, kern, mode="same"), label="Reference PM (10s avg)", color="black", lw=2)
    ax1.plot(t_min, np.convolve(p_fw, kern, mode="same"), label="Current Firmware", color="#888888", ls="--", lw=1.3)
    ax1.plot(t_min, np.convolve(p_m1, kern, mode="same"), label="New Model (no thermal)", color="#1f77b4", lw=1.5)
    ax1.plot(t_min, np.convolve(p_m2, kern, mode="same"), label="New Model + Virtual Thermal", color="#d62728", lw=1.8)
    ax1.set_ylabel("Power (W)")
    ax1.set_title("15-Min Thermal Heat-Soak (servo=1150, ~15.2 mph): PCB Temp Flat at 19°C vs Virtual Drum ODE")
    ax1.legend(fontsize=8)
    ax1.grid(True, alpha=0.3)

    ax2.plot(t_min, dT, color="#d62728", lw=1.8, label="Virtual Drum ΔT (K)")
    ax2.plot(t_min, s_therm.pcb_temp_c - s_therm.pcb_temp_c[0], color="#555555", ls="--", label="PCB Temp ΔT (flat 0 K)")
    ax2.set_xlabel("Elapsed Time (min)")
    ax2.set_ylabel("Temperature Rise ΔT (K)")
    ax2.legend(fontsize=8)
    ax2.grid(True, alpha=0.3)
    fig.tight_layout()
    fig.savefig(out_dir / "03_thermal_soak.png", dpi=150)
    plt.close(fig)

    # 4. Dynamic Coastdowns + Spin-ups (coastdown.csv)
    fig, (ax1, ax2) = plt.subplots(2, 1, figsize=(10, 6.5), sharex=True)
    p_fw_c = fw_model.predict(s_coast.speed_mps, s_coast.servo)
    p_m1_c, _ = m_noth.predict(s_coast.t, s_coast.speed_mps, s_coast.servo, use_inertia=True, use_thermal=False)
    ax1.plot(s_coast.t, s_coast.pm_watts, label="Reference PM", color="black", lw=1.8)
    ax1.plot(s_coast.t, p_fw_c, label="Current Firmware (no inertia)", color="#888888", ls="--", lw=1.3)
    ax1.plot(s_coast.t, p_m1_c, label=f"New Model + Inertia (M_eff={m_noth.m_eff:.1f} kg)", color="#2ca02c", lw=1.7)
    ax1.set_ylabel("Power (W)")
    ax1.set_title("Coastdowns & Spin-Ups: Inertial Surge Tracking & Freewheel Zero-Clamp")
    ax1.legend(fontsize=8)
    ax1.grid(True, alpha=0.3)

    ax2.plot(s_coast.t, s_coast.speed_mps * MPS_TO_MPH, color="#1f77b4", lw=1.5, label="Roller Speed (mph)")
    ax2.set_xlabel("Elapsed Time (s)")
    ax2.set_ylabel("Speed (mph)")
    ax2.legend(fontsize=8)
    ax2.grid(True, alpha=0.3)
    fig.tight_layout()
    fig.savefig(out_dir / "04_coastdowns_inertia.png", dpi=150)
    plt.close(fig)


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        prog="irt analyze",
        description="Run full eddy-current, rotational inertia, and virtual drum thermal model fit.",
    )
    parser.add_argument(
        "--data-dir",
        type=Path,
        default=default_bench_data_dir(),
        help="Directory containing 2026 bench calibration .csv and .jsonl logs (default: data/bench_2026/)",
    )
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=default_output_dir(),
        help="Output directory for fitted_params.json and optional plots (default: plans/research/model-v2/)",
    )
    parser.add_argument(
        "--no-plots",
        action="store_true",
        help="Skip PNG plot generation (does not require matplotlib)",
    )
    args = parser.parse_args(list(argv) if argv is not None else None)
    data_dir: Path = args.data_dir
    out_dir: Path = args.out_dir

    s_coast = load_coastdown_csv(data_dir / "irt-cal-coastdown-2026-12-14_07-22-26.csv")
    s_therm = load_ant_jsonl(data_dir / "irt-ant-log-2026-12-15_06-51-24.jsonl")
    s_sweep = load_ant_jsonl(data_dir / "irt-ant-log-2026-12-15_07-17-19.jsonl")
    s_base = load_ant_jsonl(data_dir / "irt-ant-log-2026-12-15_07-34-17.jsonl")

    print("=== STEP 2.1: INGESTION & SANITY CHECKS ===")
    for s in [s_coast, s_therm, s_sweep, s_base]:
        print(
            f"  {s.name:42s} | dur={s.t[-1]-s.t[0]:6.1f}s | n={len(s.t):4d} | "
            f"dropouts_fixed={s.raw_meta['dropouts_fixed']} | "
            f"T=[{np.nanmin(s.pcb_temp_c):.0f},{np.nanmax(s.pcb_temp_c):.0f}]C"
        )

    # Extract stable windows (non-overlapping 5s windows for clean statistical independence)
    all_windows: List[StableWindow] = []
    for s in [s_therm, s_sweep, s_base]:
        all_windows.extend(extract_stable_windows(s, window_s=5.0, step_s=5.0, max_dv_dt=0.10, max_speed_std=0.30))

    # Use dedicated zero-pedaling coastdowns from coastdown.csv for M_eff
    coastdowns = extract_coastdowns(s_coast)
    print(f"\nExtracted {len(all_windows)} non-overlapping 5s stable windows and {len(coastdowns)} clean zero-pedaling coastdowns.")
    for c in coastdowns:
        print(f"  Coastdown {c.session} #{c.index}: servo={c.servo}, mph={c.v_start_mph:.1f}->{c.v_end_mph:.1f}, dur={c.t[-1]:.2f}s ({len(c.t)} updates)")

    # Iterative refinement of (K_drag, F_rr) -> (v_pk, alpha, A(x)) -> M_eff (3 passes converge to <0.1%)
    m_eff = 11.3
    for it in range(3):
        k_drag, f_rr, base_rmse = fit_base_curve(all_windows, m_eff=m_eff)
        fit_smythe = fit_eddy_current(all_windows, k_drag, f_rr, m_eff=m_eff, fixed_alpha=1.0)
        fit_free = fit_eddy_current(all_windows, k_drag, f_rr, m_eff=m_eff, fixed_alpha=None)
        lut_a, lut_info = fit_lut_33(fit_smythe["amps"])
        tmp_model = EddyCurrentModel(k_drag=k_drag, f_rr=f_rr, v_pk0=fit_smythe["v_pk"], alpha=fit_smythe["alpha"], lut_a=lut_a, m_eff=m_eff)
        meff_res = estimate_meff_from_coastdowns(coastdowns, tmp_model)
        m_eff = meff_res["m_eff_joint"]

    print("\n=== STEP 2.2: PARAMETER IDENTIFICATION ===")
    print(f"Base Curve P_base(v) = (K_drag*v^2 + F_rr)*v:")
    print(f"  Fitted:   K_drag = {k_drag:.6f}, F_rr = {f_rr:.4f} N  (RMSE = {base_rmse:.2f} W)")
    print(f"  Firmware: K_drag = 0.024406, F_rr = 18.1270 N")

    print(f"\nEffective Rotational Inertia M_eff (energy balance):")
    print(f"  Mag-OFF (2000) coastdowns: M_eff = {meff_res['m_eff_mag_off']:.2f} kg")
    print(f"  Mag-ON  (1100) coastdowns: M_eff = {meff_res['m_eff_mag_1100']:.2f} kg")
    print(f"  Joint across all coasts:   M_eff = {meff_res['m_eff_joint']:.2f} kg")
    for seg in meff_res["per_segment"]:
        print(f"    {seg['session']} #{seg['index']} srv={seg['servo']}: {seg['v_start_mph']:.1f}->{seg['v_end_mph']:.1f} mph ({seg['intervals']} intervals) -> M_eff={seg['m_eff_median']:.2f} kg")

    print(f"\nEddy-Current Speed Curve Comparison (Pure Smythe alpha=1.0 vs Free alpha):")
    print(f"  Pure Smythe (alpha=1.000): v_pk = {fit_smythe['v_pk']:.3f} m/s ({fit_smythe['v_pk']*MPS_TO_MPH:.2f} mph) | RMSE = {fit_smythe['rmse']:.2f} W")
    print(f"  Free alpha  (alpha={fit_free['alpha']:.3f}): v_pk = {fit_free['v_pk']:.3f} m/s ({fit_free['v_pk']*MPS_TO_MPH:.2f} mph) | RMSE = {fit_free['rmse']:.2f} W")
    print("  Per-servo fit (free alpha):")
    for s, info in sorted(fit_free["per_servo"].items()):
        print(f"    servo={s:4d}: A={info['A']:8.2f} | n={info['n']:3d} | RMSE={info['rmse']:5.2f} W | bias={info['bias']:+5.2f} W")

    # Select Pure Smythe (alpha=1.0) unless free alpha beats it by > 1.5 W
    # (alpha=1.0 eliminates powf() on Cortex-M0, gives exact closed-form inverse, and physical thermal sensitivity)
    best_fit = fit_free if (fit_smythe["rmse"] - fit_free["rmse"]) > 1.5 else fit_smythe
    lut_a, lut_info = fit_lut_33(best_fit["amps"])
    print(f"\nSelected eddy-current model: alpha={best_fit['alpha']:.4f}, v_pk={best_fit['v_pk']:.3f} m/s ({best_fit['v_pk']*MPS_TO_MPH:.2f} mph)")
    print(f"  33-pt LUT max midpoint interpolation error: {lut_info['max_mid_interp_pct']:.3f}% (target < 0.2%)")
    print(f"  A(800)/A(900) ratio: {lut_info['fitted_ratio_800_900']:.3f} (historical ref: {lut_info['hist_ratio_800_900']:.3f})")
    print("  Measured vs LUT:")
    for s, d in sorted(lut_info["measured_vs_lut"].items()):
        pct = (d["lut"] - d["measured"]) / d["measured"] * 100.0
        print(f"    servo={s:4d}: measured={d['measured']:8.2f}, lut={d['lut']:8.2f} ({pct:+.2f}%)")

    m_noth = EddyCurrentModel(
        k_drag=k_drag,
        f_rr=f_rr,
        v_pk0=best_fit["v_pk"],
        alpha=best_fit["alpha"],
        lut_a=lut_a,
        m_eff=m_eff,
        vel_filter_s=1.0,
    )

    # Velocity filter window sweep
    print("\nVelocity Filter Window Sweep (causal moving average):")
    filt_sweep = sweep_velocity_filter([s_coast, s_sweep, s_base, s_therm], m_noth)
    for r in filt_sweep:
        print(
            f"  W={r['window_s']:4.2f}s | Surge RMSE={r['surge_rmse']:5.2f} W (MAE={r['surge_mae']:5.2f} W, bias={r['surge_bias']:+5.1f} W) | "
            f"Steady RMSE={r['steady_rmse']:5.2f} W (MAE={r['steady_mae']:5.2f} W)"
        )
    best_w = min(filt_sweep, key=lambda r: r["surge_rmse"] + 0.5 * r["steady_rmse"])["window_s"]
    m_noth.vel_filter_s = best_w
    print(f"  -> Selected vel_filter_s = {best_w:.2f} s")

    # Thermal model fit on 06-51-24.jsonl
    therm_res = fit_thermal_model(s_therm, m_noth)
    print("\nThermal Heat-Soak Analysis (06-51-24.jsonl, 15 min @ servo=1150, ~15.2 mph):")
    print(f"  PCB temp sensor change: 0.0 °C (stuck at 19 °C throughout!)")
    print(f"  Measured total power drift: {therm_res['total_drift_w']:+.1f} W ({therm_res['total_drift_pct']:+.2f}%)")
    print(f"  Measured mag-only drift:    {therm_res['mag_drift_pct']:+.2f}%")
    print(
        f"  Fitted 1-state ODE: C_drum={therm_res['c_drum_j_per_k']:.0f} J/K, "
        f"h0={therm_res['h0_w_per_k']:.2f} W/K, h1={therm_res['h1_w_per_k_mps']:.3f} W/(K·m/s), "
        f"tau={therm_res['tau_s']:.0f} s, peak ΔT={therm_res['peak_dT_K']:.1f} K"
    )
    print(
        f"  30s-binned hold RMSE: no-thermal={therm_res['rmse_hold_30s_no_thermal']:.2f} W -> "
        f"with-thermal={therm_res['rmse_hold_30s_with_thermal']:.2f} W"
    )

    # Re-fit cold LUT using thermal state across BOTH 06-51-24 and 07-17-19!
    # 07-17-19 starts ~15s after 06-51-24 ended
    dT_sweep_init = therm_res["end_of_session_dT_K"] * np.exp(-15.0 / therm_res["tau_s"])
    m_therm_init = EddyCurrentModel(
        k_drag=k_drag,
        f_rr=f_rr,
        v_pk0=best_fit["v_pk"],
        alpha=best_fit["alpha"],
        lut_a=lut_a * therm_res["a_cold_scale"],
        m_eff=m_eff,
        vel_filter_s=best_w,
        c_drum=therm_res["c_drum_j_per_k"],
        h0=therm_res["h0_w_per_k"],
        h1=therm_res["h1_w_per_k_mps"],
    )
    # Simulate dT traces for each session to get exact cold-referenced A(x)
    dT_map = {
        s_therm.name: m_therm_init.simulate_thermal(s_therm.t, s_therm.speed_mps, s_therm.servo, delta_t0=0.0),
        s_sweep.name: m_therm_init.simulate_thermal(s_sweep.t, s_sweep.speed_mps, s_sweep.servo, delta_t0=dT_sweep_init),
        s_base.name: np.zeros_like(s_base.t),
    }
    sess_t_map = {s_therm.name: s_therm.t, s_sweep.name: s_sweep.t, s_base.name: s_base.t}
    w_mag = [w for w in all_windows if w.servo < 1600]
    win_dT = np.array([
        float(np.mean(dT_map[w.session][(sess_t_map[w.session] >= w.t_start) & (sess_t_map[w.session] <= w.t_end)]))
        for w in w_mag
    ])
    fit_cold = fit_eddy_current(
        all_windows, k_drag, f_rr, m_eff=m_eff,
        fixed_alpha=best_fit["alpha"], thermal_scale_by_window=win_dT
    )
    lut_cold, lut_cold_info = fit_lut_33(fit_cold["amps"])
    m_therm = EddyCurrentModel(
        k_drag=k_drag,
        f_rr=f_rr,
        v_pk0=fit_cold["v_pk"],
        alpha=fit_cold["alpha"],
        lut_a=lut_cold,
        m_eff=m_eff,
        vel_filter_s=best_w,
        c_drum=therm_res["c_drum_j_per_k"],
        h0=therm_res["h0_w_per_k"],
        h1=therm_res["h1_w_per_k_mps"],
    )

    # === STEP 2.3: MODEL BAKE-OFF ===
    fw_model = CurrentFirmwareModel(ca_drag=0.024406, ca_rr=18.127, gap_offset=0)
    print("\n=== STEP 2.3: MODEL BAKE-OFF REPORT ===")
    # Evaluate on 4 Hz samples across all sessions
    sessions_eval = [
        (s_therm, 0.0),
        (s_sweep, dT_sweep_init),
        (s_base, 0.0),
        (s_coast, 0.0),
    ]

    regimes = {
        "Low speed (<12 mph, steady)": [],
        "Mid speed (12-22 mph, steady)": [],
        "High speed (>22 mph, steady)": [],
        "Active surges (dv/dt > 0.20)": [],
        "Coasting (true 0 W, coast.csv)": [],
        "Thermal soak (cold 1st 2m)": [],
        "Thermal soak (hot last 5m)": [],
        "ALL steady-state windows": [],
        "ALL 4Hz pedaling samples": [],
    }

    for s, dt0 in sessions_eval:
        p0 = fw_model.predict(s.speed_mps, s.servo)
        p1, _ = m_noth.predict(s.t, s.speed_mps, s.servo, use_inertia=True, use_thermal=False)
        p2, _ = m_therm.predict(s.t, s.speed_mps, s.servo, use_inertia=True, use_thermal=True, delta_t0=dt0)
        obs = s.pm_watts
        k_sm = max(1, int(round(1.0 / float(np.median(np.diff(s.t))))))
        v_sm = np.convolve(s.speed_mps, np.ones(k_sm) / k_sm, mode="same")
        dvdt = np.gradient(v_sm, s.t)
        mph = s.speed_mps * MPS_TO_MPH
        valid = ~np.isnan(obs) & (s.speed_mps > 2.0) & (obs > 25.0) & (s.pm_cadence > 30.0)
        stdy = valid & (np.abs(dvdt) < 0.08)
        surge = valid & (dvdt > 0.20)

        def add(name, mask, obs_override=None):
            if np.any(mask):
                o = obs[mask] if obs_override is None else obs_override[mask]
                regimes[name].append((p0[mask], p1[mask], p2[mask], o))

        add("Low speed (<12 mph, steady)", stdy & (mph < 12.0))
        add("Mid speed (12-22 mph, steady)", stdy & (mph >= 12.0) & (mph <= 22.0))
        add("High speed (>22 mph, steady)", stdy & (mph > 22.0))
        add("Active surges (dv/dt > 0.20)", surge)
        add("ALL 4Hz pedaling samples", valid)
        if s.name == s_therm.name:
            add("Thermal soak (cold 1st 2m)", valid & (s.t >= 470.0) & (s.t <= 590.0))
            add("Thermal soak (hot last 5m)", valid & (s.t >= 1050.0) & (s.t <= 1350.0))
        if s.name == s_coast.name:
            # True coasting windows (inside the 5 detected zero-pedaling coastdowns, ground truth = 0 W)
            coast_mask = np.zeros(len(s.t), dtype=bool)
            for c in coastdowns:
                coast_mask |= (s.t >= c.t_abs[0] + 0.5) & (s.t <= c.t_abs[-1])
            add("Coasting (true 0 W, coast.csv)", coast_mask, obs_override=np.zeros_like(obs))

    # Also evaluate on the 5s steady-state windows
    p0_w, p1_w, p2_w, obs_w = [], [], [], []
    for s, dt0 in [(s_therm, 0.0), (s_sweep, dT_sweep_init), (s_base, 0.0)]:
        p0 = fw_model.predict(s.speed_mps, s.servo)
        p1, _ = m_noth.predict(s.t, s.speed_mps, s.servo, use_inertia=True, use_thermal=False)
        p2, _ = m_therm.predict(s.t, s.speed_mps, s.servo, use_inertia=True, use_thermal=True, delta_t0=dt0)
        for w in [x for x in all_windows if x.session == s.name]:
            m = (s.t >= w.t_start) & (s.t <= w.t_end)
            p0_w.append(np.mean(p0[m]))
            p1_w.append(np.mean(p1[m]))
            p2_w.append(np.mean(p2[m]))
            obs_w.append(w.pm_watts)
    regimes["ALL steady-state windows"].append((np.array(p0_w), np.array(p1_w), np.array(p2_w), np.array(obs_w)))

    bakeoff_summary = {}
    print(f"\n{'Regime':32s} | {'N':>5s} | {'Curr FW RMSE (Bias)':>20s} | {'New+Inert RMSE (Bias)':>22s} | {'New+Inert+Th RMSE (Bias)':>24s}")
    print("-" * 116)
    for name, chunks in regimes.items():
        if not chunks:
            continue
        a0 = np.concatenate([c[0] for c in chunks])
        a1 = np.concatenate([c[1] for c in chunks])
        a2 = np.concatenate([c[2] for c in chunks])
        ao = np.concatenate([c[3] for c in chunks])
        m0, m1, m2 = metrics(a0, ao), metrics(a1, ao), metrics(a2, ao)
        bakeoff_summary[name] = {"current_fw": m0, "new_inertia": m1, "new_inertia_thermal": m2}
        print(
            f"{name:32s} | {m0['n']:5d} | "
            f"{m0['rmse']:6.2f} W ({m0['bias']:+6.1f} W) | "
            f"{m1['rmse']:6.2f} W ({m1['bias']:+6.1f} W)   | "
            f"{m2['rmse']:6.2f} W ({m2['bias']:+6.1f} W)"
        )

    # Save outputs and optional plots
    out_dir.mkdir(parents=True, exist_ok=True)
    wrote_plots = False
    if not args.no_plots:
        try:
            make_plots(out_dir, s_coast, s_therm, s_sweep, s_base, all_windows, fw_model, m_noth, m_therm, therm_res, dT_sweep_init)
            wrote_plots = True
        except ModuleNotFoundError:
            print(
                "\nNote: matplotlib not installed — skipping PNG plots "
                "(install with `uv sync --extra plots` or pass `--no-plots`)."
            )

    export = {
        "base": {"k_drag": k_drag, "f_rr": f_rr, "rmse_w": base_rmse},
        "inertia": meff_res,
        "eddy_smythe": fit_smythe,
        "eddy_free": fit_free,
        "selected_no_thermal": {
            "v_pk0": m_noth.v_pk0,
            "alpha": m_noth.alpha,
            "m_eff": m_noth.m_eff,
            "vel_filter_s": m_noth.vel_filter_s,
            "lut_positions": LUT_POSITIONS.astype(int).tolist(),
            "lut_a": [round(float(x), 3) for x in m_noth.lut_a],
            "lut_info": lut_info,
        },
        "selected_with_thermal": {
            "v_pk0": m_therm.v_pk0,
            "alpha": m_therm.alpha,
            "m_eff": m_therm.m_eff,
            "vel_filter_s": m_therm.vel_filter_s,
            "c_drum": m_therm.c_drum,
            "h0": m_therm.h0,
            "h1": m_therm.h1,
            "alpha_al": ALPHA_AL,
            "lut_positions": LUT_POSITIONS.astype(int).tolist(),
            "lut_a": [round(float(x), 3) for x in m_therm.lut_a],
            "lut_info": lut_cold_info,
        },
        "thermal_soak": {k: v for k, v in therm_res.items() if k != "dT_trace"},
        "filter_sweep": filt_sweep,
        "bakeoff": bakeoff_summary,
    }
    (out_dir / "fitted_params.json").write_text(json.dumps(export, indent=2))
    label = "plots and fitted_params.json" if wrote_plots else "fitted_params.json"
    print(f"\nSaved {label} to {out_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
