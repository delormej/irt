"""Quantitative validation of the separable eddy-current model against the 2014 historical corpus.

Validates:
  1. Pure Bench Physics (`BenchPhysicsBundle`):
     - Visual Recordings.xlsx [Big Magnet] & [Small Magnet]
     - Outrunner Power (modified).xlsx
     - SmallMag-Balance Test (Jennifer).xlsx
     - Normalized LUT shape A(x)/A(1100): 2026 vs. 2014 Big Mag vs. 2014 Small Mag
  2. Multi-Rider / Multi-Unit Generalization across deduplicated GOLD historical sessions:
     - Head-to-head bake-off: CurrentFirmwareModel (default & fitted base) vs.
       2026 EddyCurrentModel (zero-shot mag, +k_gap, +k_gap & dx_servo)
  3. Coastdown Inertia (M_eff) Cross-Check:
     - Historical mag-off coastdowns paired with same-session mag-off steady-state windows
     - Comparison against Crr Calcs (v4.2).xlsx (Jm/r^2, Jm_app/r^2) and 2026 fitted_params.json

Outputs:
  - irt/python/model_v2/output/historical_eddy_validation.json
  - irt/python/model_v2/output/historical_eddy_validation.md
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np
from scipy.optimize import least_squares

# Allow running directly as a script from cli/scripts/historical/
THIS_DIR = Path(__file__).resolve().parent
CLI_SRC_DIR = THIS_DIR.parents[1] / "src"
for _p in (THIS_DIR, CLI_SRC_DIR):
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))

from historical_ingest import (
    BenchPhysicsBundle,
    HistoricalCorpus,
    VisualMatrix,
    ingest_historical_corpus,
)
from irt_cli.model import default_output_dir, default_params_path, default_research_dir
from irt_cli.model.ingest import MPH_TO_MPS, MPS_TO_MPH, CoastdownSegment, SessionData, StableWindow
from irt_cli.model.models import (
    LUT_POSITIONS,
    MAGNET_POSITION_MIN_RESISTANCE,
    CurrentFirmwareModel,
    EddyCurrentModel,
)

# Known near-duplicate session pairs to drop (keep the cleaner/canonical twin)
NEAR_DUPLICATE_DROPS = {
    "2014-07-09-Power Data.xlsx[raw]": "20140709-speed+steps1-6_servo.csv",
    "2014-07-08 Payton power data.xlsx[raw]": "log-20140708.csv",
    "irt_1.2.3_20141119-155821-4.csv": "irt_1.2.3_20141119_fixed.csv",
    # Additional exact-window-count twins found in corpus (for coastdowns / non-GOLD)
    "irt_1.2.5372_20140916-182742-2.csv": "20140916-149_5lbs.csv",
    "weber-reid-Calibration Data.xlsx[raw]": "log-20140801-211956-9.csv",
}


# ---------------------------------------------------------------------------
# 1. Pure Bench Physics Fitting
# ---------------------------------------------------------------------------

def fit_separable_eddy_bench(
    v_mps: np.ndarray,
    levels: np.ndarray,
    p_mag: np.ndarray,
    *,
    fixed_alpha: Optional[float] = None,
    alpha_bounds: Tuple[float, float] = (0.70, 1.05),
) -> Dict[str, Any]:
    """Fit P_mag(level, v) = A(level) * v^2 / (v_pk^2 + v^2)^alpha via unweighted least squares.

    Only levels with >= 2 speed measurements constrain (v_pk, alpha). Single-speed levels
    are excluded from the nonlinear fit so they don't add 0-residual DoF, then their A(level)
    is computed directly from the fitted (v_pk, alpha).
    """
    v_mps = np.asarray(v_mps, dtype=float)
    levels = np.asarray(levels)
    p_mag = np.asarray(p_mag, dtype=float)

    all_levels = sorted(set(levels.tolist()))
    fit_levels = [lv for lv in all_levels if int(np.sum(levels == lv)) >= 2]
    single_levels = [lv for lv in all_levels if int(np.sum(levels == lv)) == 1]

    fit_mask = np.isin(levels, fit_levels)
    v_fit = v_mps[fit_mask]
    p_fit = p_mag[fit_mask]
    lv_to_idx = {lv: i for i, lv in enumerate(fit_levels)}
    idx_fit = np.array([lv_to_idx[lv] for lv in levels[fit_mask]], dtype=int)

    def speed_factor(v: np.ndarray, v_pk: float, alpha: float) -> np.ndarray:
        return (v * v) / np.power(v_pk * v_pk + v * v, alpha)

    def solve_amps_closed_form(v: np.ndarray, idx: np.ndarray, p: np.ndarray, sf: np.ndarray, n_lv: int) -> np.ndarray:
        amps = np.zeros(n_lv, dtype=float)
        for i in range(n_lv):
            m = idx == i
            denom = float(np.dot(sf[m], sf[m]))
            if denom > 0.0:
                amps[i] = max(0.0, float(np.dot(sf[m], p[m]) / denom))
        return amps

    def residuals(params: np.ndarray) -> np.ndarray:
        v_pk = float(params[0])
        alpha = float(fixed_alpha) if fixed_alpha is not None else float(params[1])
        sf = speed_factor(v_fit, v_pk, alpha)
        amps = solve_amps_closed_form(v_fit, idx_fit, p_fit, sf, len(fit_levels))
        return amps[idx_fit] * sf - p_fit

    # Multi-start over v_pk to guarantee global optimum (variable projection makes it 1D/2D!)
    best_res = None
    v_pk_starts = [4.0, 7.5, 12.0, 20.0]
    if fixed_alpha is not None:
        for vp0 in v_pk_starts:
            r = least_squares(residuals, x0=[vp0], bounds=([1.0], [60.0]), max_nfev=5000)
            if best_res is None or r.cost < best_res.cost:
                best_res = r
        v_pk_opt = float(best_res.x[0])
        alpha_opt = float(fixed_alpha)
    else:
        for vp0 in v_pk_starts:
            for a0 in (0.75, 0.90, 1.00):
                r = least_squares(
                    residuals,
                    x0=[vp0, a0],
                    bounds=([1.0, alpha_bounds[0]], [60.0, alpha_bounds[1]]),
                    max_nfev=5000,
                )
                if best_res is None or r.cost < best_res.cost:
                    best_res = r
        v_pk_opt = float(best_res.x[0])
        alpha_opt = float(best_res.x[1])

    sf_fit = speed_factor(v_fit, v_pk_opt, alpha_opt)
    amps_fit = solve_amps_closed_form(v_fit, idx_fit, p_fit, sf_fit, len(fit_levels))
    pred_fit = amps_fit[idx_fit] * sf_fit
    err_fit = pred_fit - p_fit

    rmse_w = float(np.sqrt(np.mean(err_fit ** 2)))
    mae_w = float(np.mean(np.abs(err_fit)))
    mean_p = float(np.mean(p_fit))
    max_p = float(np.max(p_fit))
    rmse_pct_mean = (rmse_w / mean_p * 100.0) if mean_p > 0 else float("nan")
    rmse_pct_max = (rmse_w / max_p * 100.0) if max_p > 0 else float("nan")

    # Compute A(level) for all levels (including single-speed levels)
    amps_dict: Dict[str, float] = {}
    per_level: Dict[str, Dict[str, Any]] = {}
    for i, lv in enumerate(fit_levels):
        m = idx_fit == i
        lv_key = str(int(lv)) if isinstance(lv, (int, np.integer)) else str(lv)
        amps_dict[lv_key] = float(amps_fit[i])
        per_level[lv_key] = {
            "A": float(amps_fit[i]),
            "n": int(np.sum(m)),
            "rmse_w": float(np.sqrt(np.mean(err_fit[m] ** 2))),
            "max_abs_err_w": float(np.max(np.abs(err_fit[m]))),
            "p_min_w": float(np.min(p_fit[m])),
            "p_max_w": float(np.max(p_fit[m])),
        }
    for lv in single_levels:
        m = levels == lv
        sf_s = speed_factor(v_mps[m], v_pk_opt, alpha_opt)
        a_s = max(0.0, float(p_mag[m][0] / sf_s[0]))
        lv_key = str(int(lv)) if isinstance(lv, (int, np.integer)) else str(lv)
        amps_dict[lv_key] = a_s
        per_level[lv_key] = {
            "A": a_s,
            "n": 1,
            "rmse_w": 0.0,
            "max_abs_err_w": 0.0,
            "p_min_w": float(p_mag[m][0]),
            "p_max_w": float(p_mag[m][0]),
            "single_speed_only": True,
        }

    # Check if either bound was hit
    hit_alpha_bound = (
        fixed_alpha is None
        and (abs(alpha_opt - alpha_bounds[0]) < 1e-4 or abs(alpha_opt - alpha_bounds[1]) < 1e-4)
    )
    hit_vpk_bound = abs(v_pk_opt - 1.0) < 1e-4 or abs(v_pk_opt - 60.0) < 1e-4

    return {
        "n_fit_points": int(len(v_fit)),
        "n_total_mag_on_points": int(len(v_mps)),
        "n_fit_levels": int(len(fit_levels)),
        "v_pk_mps": v_pk_opt,
        "v_pk_mph": v_pk_opt * MPS_TO_MPH,
        "alpha": alpha_opt,
        "fixed_alpha": fixed_alpha is not None,
        "hit_alpha_bound": bool(hit_alpha_bound),
        "hit_vpk_bound": bool(hit_vpk_bound),
        "rmse_w": rmse_w,
        "mae_w": mae_w,
        "rmse_pct_of_mean": rmse_pct_mean,
        "rmse_pct_of_max": rmse_pct_max,
        "mean_p_mag_w": mean_p,
        "max_p_mag_w": max_p,
        "amps": amps_dict,
        "per_level": per_level,
    }


def _extract_visual_mag_on(vm: VisualMatrix) -> Tuple[np.ndarray, np.ndarray, np.ndarray, Dict[str, Any]]:
    """Subtract servo=2107 mag-off baseline at each speed and return (v_mps, servos, p_mag, meta)."""
    base_idx = int(np.where(vm.servos == 2107)[0][0])
    base_watts = vm.watts[base_idx, :]  # shape (n_speeds,)

    v_list, srv_list, pmag_list, ptot_list = [], [], [], []
    for r_idx, srv in enumerate(vm.servos):
        if int(srv) >= MAGNET_POSITION_MIN_RESISTANCE:
            continue
        for c_idx, mph in enumerate(vm.speeds_mph):
            w = float(vm.watts[r_idx, c_idx])
            wb = float(base_watts[c_idx])
            if math.isfinite(w) and math.isfinite(wb):
                v_list.append(float(mph) * MPH_TO_MPS)
                srv_list.append(int(srv))
                pmag_list.append(max(0.0, w - wb))
                ptot_list.append(w)

    meta = {
        "magnet_type": vm.magnet_type,
        "rider_weight_lb": vm.rider_weight_lb,
        "total_matrix_points": len(vm.points),
        "max_total_watts": float(np.nanmax(vm.watts)),
        "max_mag_watts": float(max(pmag_list)) if pmag_list else 0.0,
        "speeds_mph": [float(s) for s in vm.speeds_mph],
        "baseline_2107_watts": {str(int(s)): float(w) for s, w in zip(vm.speeds_mph, base_watts)},
    }
    return np.array(v_list), np.array(srv_list, dtype=int), np.array(pmag_list), meta


def validate_bench_physics(
    bp: BenchPhysicsBundle,
    params_2026: Dict[str, Any],
) -> Dict[str, Any]:
    """Run Section 1 pure bench physics validation across all 4 bench datasets."""
    results: Dict[str, Any] = {}

    # 1a. Visual Recordings [Big Magnet]
    v_big, s_big, p_big, meta_big = _extract_visual_mag_on(bp.visual_big_mag)
    results["visual_big_mag"] = {
        "meta": meta_big,
        "smythe_alpha1": fit_separable_eddy_bench(v_big, s_big, p_big, fixed_alpha=1.0),
        "free_alpha": fit_separable_eddy_bench(v_big, s_big, p_big, fixed_alpha=None),
    }

    # 1b. Visual Recordings [Small Magnet]
    v_sml, s_sml, p_sml, meta_sml = _extract_visual_mag_on(bp.visual_small_mag)
    results["visual_small_mag"] = {
        "meta": meta_sml,
        "smythe_alpha1": fit_separable_eddy_bench(v_sml, s_sml, p_sml, fixed_alpha=1.0),
        "free_alpha": fit_separable_eddy_bench(v_sml, s_sml, p_sml, fixed_alpha=None),
    }

    # 1c. Outrunner Power (modified).xlsx
    # Group mag=0 baseline by rounded speed
    out_base: Dict[float, float] = {}
    for pt in bp.outrunner_points:
        if pt.mag_level == 0:
            out_base[round(pt.roller_speed_mph, 3)] = pt.power_w
    v_out, lv_out, p_out = [], [], []
    for pt in bp.outrunner_points:
        if pt.mag_level > 0:
            wb = out_base[round(pt.roller_speed_mph, 3)]
            v_out.append(pt.roller_speed_mps)
            lv_out.append(pt.mag_level)
            p_out.append(max(0.0, pt.power_w - wb))
    results["outrunner"] = {
        "meta": {
            "total_points": len(bp.outrunner_points),
            "mag_on_points": len(v_out),
            "speeds_mph": sorted({round(pt.roller_speed_mph, 2) for pt in bp.outrunner_points}),
            "mag0_baseline_w": {str(k): v for k, v in sorted(out_base.items())},
        },
        "smythe_alpha1": fit_separable_eddy_bench(np.array(v_out), np.array(lv_out), np.array(p_out), fixed_alpha=1.0),
        "free_alpha": fit_separable_eddy_bench(np.array(v_out), np.array(lv_out), np.array(p_out), fixed_alpha=None),
    }

    # 1d. SmallMag-Balance Test (Jennifer).xlsx (pure torque balance, no rolling resistance)
    v_bal = np.array([pt.speed_mps for pt in bp.torque_balance_points])
    lv_bal = np.array([pt.mag_level for pt in bp.torque_balance_points], dtype=int)
    p_bal = np.array([pt.power_w for pt in bp.torque_balance_points])
    results["torque_balance"] = {
        "meta": {
            "total_points": len(bp.torque_balance_points),
            "speeds_mph": sorted({pt.speed_mph for pt in bp.torque_balance_points}),
            "mag_levels": sorted({pt.mag_level for pt in bp.torque_balance_points}),
            "drum_radius_m": bp.geometry.drum_radius_m,
        },
        "smythe_alpha1": fit_separable_eddy_bench(v_bal, lv_bal, p_bal, fixed_alpha=1.0),
        "free_alpha": fit_separable_eddy_bench(v_bal, lv_bal, p_bal, fixed_alpha=None),
    }

    # Reference 2026 parameters
    results["reference_2026"] = {
        "eddy_smythe": {
            "v_pk_mps": params_2026["eddy_smythe"]["v_pk"],
            "v_pk_mph": params_2026["eddy_smythe"]["v_pk"] * MPS_TO_MPH,
            "alpha": params_2026["eddy_smythe"]["alpha"],
            "rmse_w": params_2026["eddy_smythe"]["rmse"],
        },
        "eddy_free": {
            "v_pk_mps": params_2026["eddy_free"]["v_pk"],
            "v_pk_mph": params_2026["eddy_free"]["v_pk"] * MPS_TO_MPH,
            "alpha": params_2026["eddy_free"]["alpha"],
            "rmse_w": params_2026["eddy_free"]["rmse"],
        },
        "selected_no_thermal": {
            "v_pk0_mps": params_2026["selected_no_thermal"]["v_pk0"],
            "v_pk0_mph": params_2026["selected_no_thermal"]["v_pk0"] * MPS_TO_MPH,
            "alpha": params_2026["selected_no_thermal"]["alpha"],
        },
        "selected_with_thermal": {
            "v_pk0_mps": params_2026["selected_with_thermal"]["v_pk0"],
            "v_pk0_mph": params_2026["selected_with_thermal"]["v_pk0"] * MPS_TO_MPH,
            "alpha": params_2026["selected_with_thermal"]["alpha"],
        },
    }

    # Normalized LUT shape comparison: A(x) / A(1100)
    lut_pos_2026 = np.array(params_2026["selected_no_thermal"]["lut_positions"], dtype=float)
    lut_a_2026 = np.array(params_2026["selected_no_thermal"]["lut_a"], dtype=float)
    a1100_2026_lut = float(np.interp(1100.0, lut_pos_2026, lut_a_2026))
    a1100_2026_meas = float(params_2026["eddy_smythe"]["amps"]["1100"])

    amps_big = results["visual_big_mag"]["smythe_alpha1"]["amps"]
    amps_sml = results["visual_small_mag"]["smythe_alpha1"]["amps"]
    a1100_big = float(amps_big["1100"])
    a1100_sml = float(amps_sml["1100"])

    compare_servos = [1500, 1450, 1400, 1300, 1200, 1150, 1100, 1050, 1000, 900, 800, 700]
    lut_rows = []
    diffs_big_vs_2026 = []
    diffs_sml_vs_2026 = []
    for srv in compare_servos:
        skey = str(srv)
        r_2026_lut = float(np.interp(float(srv), lut_pos_2026, lut_a_2026) / a1100_2026_lut) if srv >= 800 else None
        r_2026_meas = (
            float(params_2026["eddy_smythe"]["amps"][skey]) / a1100_2026_meas
            if skey in params_2026["eddy_smythe"]["amps"]
            else None
        )
        r_big = float(amps_big[skey]) / a1100_big if skey in amps_big else None
        r_sml = float(amps_sml[skey]) / a1100_sml if skey in amps_sml else None
        if r_2026_lut is not None and r_big is not None and srv != 1100:
            diffs_big_vs_2026.append(r_big - r_2026_lut)
        if r_2026_lut is not None and r_sml is not None and srv != 1100:
            diffs_sml_vs_2026.append(r_sml - r_2026_lut)
        lut_rows.append({
            "servo": srv,
            "norm_2026_lut": r_2026_lut,
            "norm_2026_meas": r_2026_meas,
            "norm_2014_big_mag": r_big,
            "norm_2014_small_mag": r_sml,
            "A_2014_big_mag": float(amps_big[skey]) if skey in amps_big else None,
            "A_2014_small_mag": float(amps_sml[skey]) if skey in amps_sml else None,
        })

    # Check if 2014 Big Mag vs 2026 LUT difference is explained by a servo offset dx_servo!
    common_big_srvs = np.array([s for s in compare_servos if s >= 800 and str(s) in amps_big], dtype=float)
    y_big_norm = np.array([float(amps_big[str(int(s))]) / a1100_big for s in common_big_srvs])
    def resid_shift_big(p: np.ndarray) -> np.ndarray:
        scale, dx = float(p[0]), float(p[1])
        pred = scale * np.interp(common_big_srvs + dx, lut_pos_2026, lut_a_2026, left=lut_a_2026[0], right=0.0) / a1100_2026_lut
        return pred - y_big_norm
    res_shift_big = least_squares(resid_shift_big, x0=[1.0, 0.0], bounds=([0.3, -250.0], [3.0, 250.0]))

    common_sml_srvs = np.array([s for s in compare_servos if s >= 800 and str(s) in amps_sml], dtype=float)
    y_sml_norm = np.array([float(amps_sml[str(int(s))]) / a1100_sml for s in common_sml_srvs])
    def resid_shift_sml(p: np.ndarray) -> np.ndarray:
        scale, dx = float(p[0]), float(p[1])
        pred = scale * np.interp(common_sml_srvs + dx, lut_pos_2026, lut_a_2026, left=lut_a_2026[0], right=0.0) / a1100_2026_lut
        return pred - y_sml_norm
    res_shift_sml = least_squares(resid_shift_sml, x0=[1.0, 0.0], bounds=([0.3, -250.0], [3.0, 250.0]))

    results["lut_shape_comparison"] = {
        "a1100_2026_lut": a1100_2026_lut,
        "a1100_2014_big_mag": a1100_big,
        "a1100_2014_small_mag": a1100_sml,
        "rms_diff_big_vs_2026": float(np.sqrt(np.mean(np.square(diffs_big_vs_2026)))),
        "rms_diff_small_vs_2026": float(np.sqrt(np.mean(np.square(diffs_sml_vs_2026)))),
        "big_mag_shift_fit": {
            "scale": float(res_shift_big.x[0]),
            "dx_servo": float(res_shift_big.x[1]),
            "rms_after_shift": float(np.sqrt(np.mean(res_shift_big.fun ** 2))),
        },
        "small_mag_shift_fit": {
            "scale": float(res_shift_sml.x[0]),
            "dx_servo": float(res_shift_sml.x[1]),
            "rms_after_shift": float(np.sqrt(np.mean(res_shift_sml.fun ** 2))),
        },
        "rows": lut_rows,
    }

    return results


# ---------------------------------------------------------------------------
# 2. Multi-Rider / Multi-Unit Generalization across GOLD Sessions
# ---------------------------------------------------------------------------

def _metrics(pred: np.ndarray, obs: np.ndarray) -> Dict[str, float]:
    err = pred - obs
    return {
        "n": int(len(obs)),
        "rmse": float(np.sqrt(np.mean(err ** 2))),
        "mae": float(np.mean(np.abs(err))),
        "bias": float(np.mean(err)),
    }


def _eval_lut_shifted(
    servo: np.ndarray,
    lut_pos: np.ndarray,
    lut_a: np.ndarray,
    dx_servo: float = 0.0,
) -> np.ndarray:
    """Evaluate 2026 LUT at servo + dx_servo, keeping mag-off (servo >= 1600) strictly 0."""
    x = np.asarray(servo, dtype=float)
    raw = np.interp(x + dx_servo, lut_pos, lut_a, left=lut_a[0], right=0.0)
    return np.where(x >= MAGNET_POSITION_MIN_RESISTANCE, 0.0, raw)


def run_gold_session_bakeoff(
    corpus: HistoricalCorpus,
    params_2026: Dict[str, Any],
    *,
    min_mag_on_windows: int = 20,
    min_mag_on_servos: int = 2,
) -> Dict[str, Any]:
    """Run head-to-head bake-off across deduplicated GOLD historical sessions."""
    sel = params_2026["selected_no_thermal"]
    v_pk0 = float(sel["v_pk0"])
    alpha = float(sel["alpha"])
    lut_pos = np.array(sel["lut_positions"], dtype=float)
    lut_a = np.array(sel["lut_a"], dtype=float)

    fw_default = CurrentFirmwareModel()

    # Group windows by session
    wins_by_sess: Dict[str, List[StableWindow]] = {}
    for w in corpus.stable_windows:
        wins_by_sess.setdefault(w.session, []).append(w)

    gold_sessions = [s for s in corpus.sessions if s.raw_meta.get("tier") == "GOLD"]
    dropped_dups: List[Dict[str, str]] = []
    dedup_golds: List[SessionData] = []
    for s in gold_sessions:
        if s.name in NEAR_DUPLICATE_DROPS:
            dropped_dups.append({"dropped": s.name, "kept_twin": NEAR_DUPLICATE_DROPS[s.name]})
        else:
            dedup_golds.append(s)

    per_session: List[Dict[str, Any]] = []
    excluded_low_windows: List[Dict[str, Any]] = []

    for s in dedup_golds:
        wins = wins_by_sess.get(s.name, [])
        mag_wins = [w for w in wins if w.servo < MAGNET_POSITION_MIN_RESISTANCE]
        mag_servos = sorted({w.servo for w in mag_wins})
        if len(mag_wins) < min_mag_on_windows or len(mag_servos) < min_mag_on_servos:
            excluded_low_windows.append({
                "session": s.name,
                "rider": s.raw_meta.get("rider", "unknown"),
                "n_total": len(wins),
                "n_mag_on": len(mag_wins),
                "n_mag_servos": len(mag_servos),
            })
            continue

        v = np.array([w.speed_mps for w in wins], dtype=float)
        srv = np.array([w.servo for w in wins], dtype=float)
        pm = np.array([w.pm_watts for w in wins], dtype=float)
        mag_mask = srv < MAGNET_POSITION_MIN_RESISTANCE
        off_mask = ~mag_mask

        # Precompute stock FW magnet power for each window
        p_mag_fw = np.array([fw_default.magnet_watts_scalar(float(vi), float(si)) for vi, si in zip(v, srv)])
        sf_2026 = (v * v) / np.power(v_pk0 * v_pk0 + v * v, alpha)
        a_2026_0 = _eval_lut_shifted(srv, lut_pos, lut_a, dx_servo=0.0)
        p_mag_2026_0 = a_2026_0 * sf_2026

        # (a1) CurrentFirmwareModel default
        pred_fw_def = np.maximum(0.0, fw_default.power_magoff(v) + p_mag_fw)

        # (a2) CurrentFirmwareModel + per-session (k_drag, f_rr)
        def res_fw_base(p: np.ndarray) -> np.ndarray:
            kd, frr = float(p[0]), float(p[1])
            return np.maximum(0.0, (kd * v * v + frr) * v + p_mag_fw) - pm

        fit_a2 = least_squares(res_fw_base, x0=[0.02, 16.0], bounds=([0.0, 0.0], [0.15, 60.0]))
        pred_fw_fit = np.maximum(0.0, (fit_a2.x[0] * v * v + fit_a2.x[1]) * v + p_mag_fw)

        # (b) 2026 Eddy (zero-shot mag) + per-session (k_drag, f_rr)
        def res_eddy_b(p: np.ndarray) -> np.ndarray:
            kd, frr = float(p[0]), float(p[1])
            return np.maximum(0.0, (kd * v * v + frr) * v + p_mag_2026_0) - pm

        fit_b = least_squares(res_eddy_b, x0=[0.02, 16.0], bounds=([0.0, 0.0], [0.15, 60.0]))
        pred_eddy_b = np.maximum(0.0, (fit_b.x[0] * v * v + fit_b.x[1]) * v + p_mag_2026_0)

        # (c) 2026 Eddy + per-session (k_drag, f_rr, k_gap)
        def res_eddy_c(p: np.ndarray) -> np.ndarray:
            kd, frr, kg = float(p[0]), float(p[1]), float(p[2])
            return np.maximum(0.0, (kd * v * v + frr) * v + kg * p_mag_2026_0) - pm

        fit_c = least_squares(res_eddy_c, x0=[0.02, 16.0, 1.0], bounds=([0.0, 0.0, 0.1], [0.15, 60.0, 3.0]))
        pred_eddy_c = np.maximum(0.0, (fit_c.x[0] * v * v + fit_c.x[1]) * v + fit_c.x[2] * p_mag_2026_0)

        # (d) 2026 Eddy + per-session (k_drag, f_rr, k_gap, dx_servo)
        # Multi-start over dx_servo to avoid local minima in piecewise-linear LUT
        def res_eddy_d(p: np.ndarray) -> np.ndarray:
            kd, frr, kg, dx = float(p[0]), float(p[1]), float(p[2]), float(p[3])
            a_sh = _eval_lut_shifted(srv, lut_pos, lut_a, dx_servo=dx)
            return np.maximum(0.0, (kd * v * v + frr) * v + kg * a_sh * sf_2026) - pm

        best_d = None
        for dx0 in (-120.0, -40.0, 0.0, 40.0, 120.0):
            r = least_squares(
                res_eddy_d,
                x0=[float(fit_c.x[0]), float(fit_c.x[1]), float(fit_c.x[2]), dx0],
                bounds=([0.0, 0.0, 0.1, -300.0], [0.15, 60.0, 3.0, 300.0]),
                max_nfev=3000,
            )
            if best_d is None or r.cost < best_d.cost:
                best_d = r
        a_sh_opt = _eval_lut_shifted(srv, lut_pos, lut_a, dx_servo=float(best_d.x[3]))
        pred_eddy_d = np.maximum(0.0, (best_d.x[0] * v * v + best_d.x[1]) * v + best_d.x[2] * a_sh_opt * sf_2026)

        per_session.append({
            "session": s.name,
            "rider": s.raw_meta.get("rider", "unknown"),
            "magnet_type": s.raw_meta.get("magnet_type", "unknown"),
            "weight_kg": s.fec_settings.get("weightKg"),
            "servo_offset_meta": s.fec_settings.get("servoOffset"),
            "n_total": int(len(wins)),
            "n_mag_off": int(np.sum(off_mask)),
            "n_mag_on": int(np.sum(mag_mask)),
            "n_mag_servos": len(mag_servos),
            "mag_servos": [int(x) for x in mag_servos],
            "speed_min_mph": float(np.min(v) * MPS_TO_MPH),
            "speed_max_mph": float(np.max(v) * MPS_TO_MPH),
            "models": {
                "fw_default": {
                    "all": _metrics(pred_fw_def, pm),
                    "mag_on": _metrics(pred_fw_def[mag_mask], pm[mag_mask]),
                },
                "fw_fitted_base": {
                    "all": _metrics(pred_fw_fit, pm),
                    "mag_on": _metrics(pred_fw_fit[mag_mask], pm[mag_mask]),
                    "k_drag": float(fit_a2.x[0]),
                    "f_rr": float(fit_a2.x[1]),
                },
                "eddy_zeroshot": {
                    "all": _metrics(pred_eddy_b, pm),
                    "mag_on": _metrics(pred_eddy_b[mag_mask], pm[mag_mask]),
                    "k_drag": float(fit_b.x[0]),
                    "f_rr": float(fit_b.x[1]),
                },
                "eddy_kgap": {
                    "all": _metrics(pred_eddy_c, pm),
                    "mag_on": _metrics(pred_eddy_c[mag_mask], pm[mag_mask]),
                    "k_drag": float(fit_c.x[0]),
                    "f_rr": float(fit_c.x[1]),
                    "k_gap": float(fit_c.x[2]),
                },
                "eddy_kgap_dx": {
                    "all": _metrics(pred_eddy_d, pm),
                    "mag_on": _metrics(pred_eddy_d[mag_mask], pm[mag_mask]),
                    "k_drag": float(best_d.x[0]),
                    "f_rr": float(best_d.x[1]),
                    "k_gap": float(best_d.x[2]),
                    "dx_servo": float(best_d.x[3]),
                },
            },
        })

    # Aggregate summary across all qualifying sessions and by rider / magnet_type
    model_keys = ["fw_default", "fw_fitted_base", "eddy_zeroshot", "eddy_kgap", "eddy_kgap_dx"]

    def summarize_group(rows: List[Dict[str, Any]]) -> Dict[str, Any]:
        out: Dict[str, Any] = {
            "n_sessions": len(rows),
            "total_windows": int(sum(r["n_total"] for r in rows)),
            "total_mag_on_windows": int(sum(r["n_mag_on"] for r in rows)),
            "models": {},
        }
        for mk in model_keys:
            all_rmses = np.array([r["models"][mk]["all"]["rmse"] for r in rows], dtype=float)
            on_rmses = np.array([r["models"][mk]["mag_on"]["rmse"] for r in rows], dtype=float)
            all_ns = np.array([r["n_total"] for r in rows], dtype=float)
            on_ns = np.array([r["n_mag_on"] for r in rows], dtype=float)
            out["models"][mk] = {
                "all_median_rmse": float(np.median(all_rmses)),
                "all_mean_rmse": float(np.mean(all_rmses)),
                "all_iqr_rmse": [float(np.percentile(all_rmses, 25)), float(np.percentile(all_rmses, 75))],
                "all_pooled_rmse": float(np.sqrt(np.sum(all_ns * all_rmses ** 2) / np.sum(all_ns))),
                "mag_on_median_rmse": float(np.median(on_rmses)),
                "mag_on_mean_rmse": float(np.mean(on_rmses)),
                "mag_on_iqr_rmse": [float(np.percentile(on_rmses, 25)), float(np.percentile(on_rmses, 75))],
                "mag_on_pooled_rmse": float(np.sqrt(np.sum(on_ns * on_rmses ** 2) / np.sum(on_ns))),
            }
        kgaps = np.array([r["models"]["eddy_kgap"]["k_gap"] for r in rows], dtype=float)
        dxs = np.array([r["models"]["eddy_kgap_dx"]["dx_servo"] for r in rows], dtype=float)
        kgaps_d = np.array([r["models"]["eddy_kgap_dx"]["k_gap"] for r in rows], dtype=float)
        out["k_gap_summary"] = {
            "median": float(np.median(kgaps)),
            "mean": float(np.mean(kgaps)),
            "min": float(np.min(kgaps)),
            "max": float(np.max(kgaps)),
            "iqr": [float(np.percentile(kgaps, 25)), float(np.percentile(kgaps, 75))],
        }
        out["dx_servo_summary"] = {
            "median": float(np.median(dxs)),
            "mean": float(np.mean(dxs)),
            "min": float(np.min(dxs)),
            "max": float(np.max(dxs)),
            "iqr": [float(np.percentile(dxs, 25)), float(np.percentile(dxs, 75))],
            "k_gap_with_dx_median": float(np.median(kgaps_d)),
        }
        return out

    by_rider: Dict[str, Any] = {}
    for rider in sorted({r["rider"] for r in per_session}):
        by_rider[rider] = summarize_group([r for r in per_session if r["rider"] == rider])

    by_magnet: Dict[str, Any] = {}
    for mtype in sorted({r["magnet_type"] for r in per_session}):
        by_magnet[mtype] = summarize_group([r for r in per_session if r["magnet_type"] == mtype])

    return {
        "total_gold_before_dedup": len(gold_sessions),
        "dropped_near_duplicates": dropped_dups,
        "total_gold_after_dedup": len(dedup_golds),
        "qualifying_sessions": len(per_session),
        "excluded_low_windows": excluded_low_windows,
        "overall": summarize_group(per_session),
        "by_rider": by_rider,
        "by_magnet_type": by_magnet,
        "per_session": sorted(per_session, key=lambda r: (r["rider"], r["session"])),
    }


# ---------------------------------------------------------------------------
# 3. Coastdown Inertia (M_eff) Cross-Check
# ---------------------------------------------------------------------------

def run_coastdown_inertia_crosscheck(
    corpus: HistoricalCorpus,
    params_2026: Dict[str, Any],
    *,
    min_off_windows: int = 10,
    min_speed_span_mps: float = 2.0,
    max_coastdown_pm_w: float = 15.0,
) -> Dict[str, Any]:
    """Estimate M_eff from historical mag-off coastdowns paired with same-session mag-off windows."""
    bp = corpus.bench_physics
    assert bp is not None
    geom = bp.geometry
    r_d = geom.drum_radius_m

    m_eff_jm_measured = geom.jm_measured / (r_d * r_d)
    m_eff_jm_apparent = geom.jm_apparent / (r_d * r_d)

    wins_by_sess: Dict[str, List[StableWindow]] = {}
    for w in corpus.stable_windows:
        wins_by_sess.setdefault(w.session, []).append(w)

    cds_by_sess: Dict[str, List[CoastdownSegment]] = {}
    for cd in corpus.coastdowns:
        cds_by_sess.setdefault(cd.session, []).append(cd)

    per_segment: List[Dict[str, Any]] = []
    per_session_rows: List[Dict[str, Any]] = []
    skipped_pm_pedaling = 0

    for s in corpus.sessions:
        if s.name in NEAR_DUPLICATE_DROPS:
            continue
        cds = cds_by_sess.get(s.name, [])
        if not cds:
            continue

        # Mag-off coastdowns: servo >= 1600, or servo == -1 if session has no mag-on activity
        off_cds = [cd for cd in cds if cd.servo >= MAGNET_POSITION_MIN_RESISTANCE]
        if not off_cds:
            continue

        off_wins = [w for w in wins_by_sess.get(s.name, []) if w.servo >= MAGNET_POSITION_MIN_RESISTANCE]
        if len(off_wins) < min_off_windows:
            continue

        v_off = np.array([w.speed_mps for w in off_wins], dtype=float)
        p_off = np.array([w.pm_watts for w in off_wins], dtype=float)
        v_span = float(np.max(v_off) - np.min(v_off))
        if v_span < min_speed_span_mps:
            continue

        # Fit P_base(v) = (K_drag * v^2 + F_rr) * v on mag-off steady windows
        X = np.column_stack([v_off ** 3, v_off])
        fit_b = least_squares(lambda c: X @ c - p_off, x0=[0.02, 16.0], bounds=([0.0, 0.0], [0.15, 60.0]))
        k_drag, f_rr = float(fit_b.x[0]), float(fit_b.x[1])
        base_rmse = float(np.sqrt(np.mean(fit_b.fun ** 2)))

        sess_num = 0.0
        sess_den = 0.0
        sess_seg_meffs: List[float] = []

        for cd in off_cds:
            # Verify true zero-pedaling coastdown using PM watts during segment
            m_t = (s.t >= cd.t_abs[0]) & (s.t <= cd.t_abs[-1])
            pm_slice = s.pm_watts[m_t]
            finite_pm = pm_slice[np.isfinite(pm_slice)]
            med_pm = float(np.median(finite_pm)) if len(finite_pm) > 0 else float("nan")
            if math.isfinite(med_pm) and med_pm > max_coastdown_pm_w:
                skipped_pm_pedaling += 1
                continue

            v = cd.speed_mps
            t = cd.t
            seg_num = 0.0
            seg_den = 0.0
            interval_meffs: List[float] = []
            for i in range(len(v) - 1):
                dt = float(t[i + 1] - t[i])
                if dt <= 0.1 or v[i] <= v[i + 1] or v[i + 1] < 1.5:
                    continue
                p1 = (k_drag * v[i] ** 2 + f_rr) * v[i]
                p2 = (k_drag * v[i + 1] ** 2 + f_rr) * v[i + 1]
                p_avg = 0.5 * (p1 + p2)
                d_ke = 0.5 * (v[i] ** 2 - v[i + 1] ** 2)
                ke_rate = d_ke / dt
                if ke_rate < 1.0:
                    continue
                m_i = p_avg / ke_rate
                interval_meffs.append(m_i)
                seg_num += p_avg * dt
                seg_den += d_ke

            if seg_den > 0.0 and len(interval_meffs) >= 2:
                m_seg = seg_num / seg_den
                # Filter out physically impossible corrupted speed traces (< 3 kg or > 30 kg)
                if 3.0 <= m_seg <= 30.0:
                    sess_num += seg_num
                    sess_den += seg_den
                    sess_seg_meffs.append(m_seg)
                    per_segment.append({
                        "session": s.name,
                        "rider": s.raw_meta.get("rider", "unknown"),
                        "weight_kg": s.fec_settings.get("weightKg"),
                        "seg_index": cd.index,
                        "servo": cd.servo,
                        "v_start_mph": cd.v_start_mph,
                        "v_end_mph": cd.v_end_mph,
                        "n_intervals": len(interval_meffs),
                        "median_pm_w": med_pm if math.isfinite(med_pm) else None,
                        "m_eff_energy_kg": float(m_seg),
                        "m_eff_interval_median_kg": float(np.median(interval_meffs)),
                    })

        if sess_seg_meffs:
            per_session_rows.append({
                "session": s.name,
                "rider": s.raw_meta.get("rider", "unknown"),
                "weight_kg": s.fec_settings.get("weightKg"),
                "n_off_windows": len(off_wins),
                "v_span_mps": v_span,
                "k_drag": k_drag,
                "f_rr": f_rr,
                "base_rmse_w": base_rmse,
                "n_clean_coastdowns": len(sess_seg_meffs),
                "m_eff_session_kg": float(sess_num / sess_den),
                "m_eff_seg_median_kg": float(np.median(sess_seg_meffs)),
            })

    seg_vals = np.array([r["m_eff_energy_kg"] for r in per_segment], dtype=float)
    sess_vals = np.array([r["m_eff_session_kg"] for r in per_session_rows], dtype=float)

    return {
        "n_sessions": len(per_session_rows),
        "n_clean_segments": len(per_segment),
        "skipped_pedaling_segments": skipped_pm_pedaling,
        "segment_stats": {
            "median_kg": float(np.median(seg_vals)) if len(seg_vals) else float("nan"),
            "mean_kg": float(np.mean(seg_vals)) if len(seg_vals) else float("nan"),
            "std_kg": float(np.std(seg_vals)) if len(seg_vals) else float("nan"),
            "iqr_kg": [float(np.percentile(seg_vals, 25)), float(np.percentile(seg_vals, 75))] if len(seg_vals) else [],
            "min_kg": float(np.min(seg_vals)) if len(seg_vals) else float("nan"),
            "max_kg": float(np.max(seg_vals)) if len(seg_vals) else float("nan"),
        },
        "session_stats": {
            "median_kg": float(np.median(sess_vals)) if len(sess_vals) else float("nan"),
            "mean_kg": float(np.mean(sess_vals)) if len(sess_vals) else float("nan"),
            "std_kg": float(np.std(sess_vals)) if len(sess_vals) else float("nan"),
            "iqr_kg": [float(np.percentile(sess_vals, 25)), float(np.percentile(sess_vals, 75))] if len(sess_vals) else [],
        },
        "reference_comparisons": {
            "crr_calcs_jm_measured_n_m_s2": geom.jm_measured,
            "crr_calcs_jm_apparent_n_m_s2": geom.jm_apparent,
            "drum_radius_m": r_d,
            "crr_calcs_m_eff_from_jm_measured_kg": m_eff_jm_measured,
            "crr_calcs_m_eff_from_jm_apparent_kg": m_eff_jm_apparent,
            "model_2026_m_eff_mag_off_kg": params_2026["inertia"]["m_eff_mag_off"],
            "model_2026_m_eff_mag_1100_kg": params_2026["inertia"]["m_eff_mag_1100"],
            "model_2026_m_eff_joint_kg": params_2026["inertia"]["m_eff_joint"],
        },
        "per_session": sorted(per_session_rows, key=lambda r: (r["rider"], r["session"])),
        "per_segment": per_segment,
    }


# ---------------------------------------------------------------------------
# Markdown Report Rendering
# ---------------------------------------------------------------------------

def render_markdown(report: Dict[str, Any]) -> str:
    b = report["bench_physics"]
    g = report["gold_bakeoff"]
    c = report["coastdown_inertia"]
    ref26 = b["reference_2026"]

    lines: List[str] = [
        "# Historical Eddy-Current & Bench Physics Validation (2014 vs. 2026)",
        "",
        "Rigorous quantitative validation of the separable eddy-current model "
        r"$P_{\text{mag}}(x, v) = A(x)\frac{v^2}{(v_{\text{pk}}^2 + v^2)^\alpha}$ "
        "against the 2014 `research/` corpus (`BenchPhysicsBundle`, deduplicated GOLD sessions, and mag-off coastdowns).",
        "",
        "---",
        "",
        "## 1. Pure Bench Physics Validation (`BenchPhysicsBundle`)",
        "",
        "### 1a. Independent Fits of $(v_{\\text{pk}}, \\alpha)$ vs. 2026 `fitted_params.json`",
        "",
        "| Dataset | Fit Mode | Pts (Fit/Tot) | $v_{\\text{pk}}$ (m/s) | $v_{\\text{pk}}$ (mph) | $\\alpha$ | RMSE (W) | RMSE (% mean) | RMSE (% max) |",
        "|---|---|---:|---:|---:|---:|---:|---:|---:|",
    ]

    bench_rows = [
        ("Visual Recordings [Big Magnet] (≤1,142 W)", "visual_big_mag"),
        ("Visual Recordings [Small Magnet] (≤764 W)", "visual_small_mag"),
        ("Outrunner Power (brushless motor)", "outrunner"),
        ("SmallMag-Balance Test (pure torque)", "torque_balance"),
    ]
    for label, key in bench_rows:
        for mode_label, mkey in (("Smythe ($\\alpha=1.0$)", "smythe_alpha1"), ("Free $\\alpha \\in [0.7, 1.05]$", "free_alpha")):
            r = b[key][mkey]
            bound_flag = " *" if r["hit_alpha_bound"] else ""
            lines.append(
                f"| {label} | {mode_label} | {r['n_fit_points']}/{r['n_total_mag_on_points']} "
                f"| {r['v_pk_mps']:.3f} | {r['v_pk_mph']:.2f} | {r['alpha']:.3f}{bound_flag} "
                f"| **{r['rmse_w']:.2f}** | {r['rmse_pct_of_mean']:.2f}% | {r['rmse_pct_of_max']:.2f}% |"
            )

    lines.extend([
        f"| **2026 `eddy_smythe` (reference)** | Smythe ($\\alpha=1.0$) | 298 | {ref26['eddy_smythe']['v_pk_mps']:.3f} | {ref26['eddy_smythe']['v_pk_mph']:.2f} | 1.000 | **{ref26['eddy_smythe']['rmse_w']:.2f}** | — | — |",
        f"| **2026 `eddy_free` (reference)** | Free $\\alpha$ | 298 | {ref26['eddy_free']['v_pk_mps']:.3f} | {ref26['eddy_free']['v_pk_mph']:.2f} | {ref26['eddy_free']['alpha']:.3f} * | **{ref26['eddy_free']['rmse_w']:.2f}** | — | — |",
        f"| **2026 `selected_with_thermal`** | Smythe ($\\alpha=1.0$, cold) | 298 | {ref26['selected_with_thermal']['v_pk0_mps']:.3f} | {ref26['selected_with_thermal']['v_pk0_mph']:.2f} | 1.000 | — | — | — |",
        "",
        "*`*` indicates $\\alpha$ hit the optimization bound (`0.70` or `1.05`).*",
        "",
        "### 1b. Normalized LUT Shape $A(x)/A(1100)$: 2026 vs. 2014 Big Mag vs. 2014 Small Mag",
        "",
        "| Servo | 2026 LUT $A/A_{1100}$ | 2026 Meas $A/A_{1100}$ | 2014 Big Mag $A/A_{1100}$ | 2014 Small Mag $A/A_{1100}$ |",
        "|---:|---:|---:|---:|---:|",
    ])
    lut = b["lut_shape_comparison"]
    def _fmt(x: Optional[float]) -> str:
        return f"{x:.3f}" if x is not None else "—"

    for row in lut["rows"]:
        lines.append(
            f"| {row['servo']} | {_fmt(row['norm_2026_lut'])} | {_fmt(row['norm_2026_meas'])} "
            f"| {_fmt(row['norm_2014_big_mag'])} | {_fmt(row['norm_2014_small_mag'])} |"
        )

    sh_big = lut["big_mag_shift_fit"]
    sh_sml = lut["small_mag_shift_fit"]
    lines.extend([
        "",
        f"- **Shape RMS diff vs. 2026 LUT (unshifted):** Big Mag = `{lut['rms_diff_big_vs_2026']:.4f}`, Small Mag = `{lut['rms_diff_small_vs_2026']:.4f}`.",
        f"- **After allowing `(scale, dx_servo)` shift:** Big Mag RMS drops to `{sh_big['rms_after_shift']:.4f}` (`scale={sh_big['scale']:.3f}`, `dx={sh_big['dx_servo']:+.1f}`), "
        f"Small Mag RMS drops to `{sh_sml['rms_after_shift']:.4f}` (`scale={sh_sml['scale']:.3f}`, `dx={sh_sml['dx_servo']:+.1f}`).",
        "",
        "---",
        "",
        "## 2. Multi-Rider / Multi-Unit Generalization across GOLD Historical Sessions",
        "",
        f"- GOLD sessions before dedup: **{g['total_gold_before_dedup']}** → dropped **{len(g['dropped_near_duplicates'])}** near-duplicates → **{g['total_gold_after_dedup']}** unique GOLD sessions.",
        f"- Qualifying sessions (≥20 mag-on windows across ≥2 mag-on servos): **{g['qualifying_sessions']}** "
        f"({g['overall']['total_windows']} total windows, {g['overall']['total_mag_on_windows']} mag-on windows).",
        "",
        "### 2a. Overall Bake-Off Across All Qualifying GOLD Sessions",
        "",
        "| Model | Per-Session Free Params | All-Win Median RMSE (W) | All-Win Mean RMSE (W) | All-Win Pooled RMSE (W) | Mag-On Median RMSE (W) | Mag-On Mean RMSE (W) | Mag-On Pooled RMSE (W) |",
        "|---|---|---:|---:|---:|---:|---:|---:|",
    ])

    model_labels = [
        ("fw_default", "CurrentFirmwareModel (default)", "0"),
        ("fw_fitted_base", "CurrentFirmwareModel (fitted base)", "2 (`K_drag, F_rr`)"),
        ("eddy_zeroshot", "2026 Eddy (zero-shot magnet)", "2 (`K_drag, F_rr`)"),
        ("eddy_kgap", "2026 Eddy (+ scalar `k_gap`)", "3 (`K_drag, F_rr, k_gap`)"),
        ("eddy_kgap_dx", "2026 Eddy (+ `k_gap` + `dx_servo`)", "4 (`K_drag, F_rr, k_gap, dx`)"),
    ]
    ov = g["overall"]["models"]
    for mk, mlabel, npar in model_labels:
        m = ov[mk]
        lines.append(
            f"| {mlabel} | {npar} | **{m['all_median_rmse']:.2f}** | {m['all_mean_rmse']:.2f} | {m['all_pooled_rmse']:.2f} "
            f"| **{m['mag_on_median_rmse']:.2f}** | {m['mag_on_mean_rmse']:.2f} | {m['mag_on_pooled_rmse']:.2f} |"
        )

    kg = g["overall"]["k_gap_summary"]
    dx = g["overall"]["dx_servo_summary"]
    lines.extend([
        "",
        f"- **Fitted `k_gap` distribution (Model c):** median = `{kg['median']:.3f}`, IQR = `[{kg['iqr'][0]:.3f}, {kg['iqr'][1]:.3f}]`, range = `[{kg['min']:.3f}, {kg['max']:.3f}]`.",
        f"- **Fitted `dx_servo` distribution (Model d):** median = `{dx['median']:+.1f}`, IQR = `[{dx['iqr'][0]:+.1f}, {dx['iqr'][1]:+.1f}]`, range = `[{dx['min']:+.1f}, {dx['max']:+.1f}]` (with median `k_gap = {dx['k_gap_with_dx_median']:.3f}`).",
        "",
        "### 2b. Breakdown by Rider (Mag-On Median RMSE, W)",
        "",
        "| Rider | Sessions | Mag-On Wins | FW Default | FW Fitted Base | 2026 Eddy Zero-Shot | 2026 Eddy + `k_gap` | 2026 Eddy + `k_gap, dx` | Median `k_gap` | Median `dx` |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ])
    for rider, grp in g["by_rider"].items():
        gm = grp["models"]
        lines.append(
            f"| {rider} | {grp['n_sessions']} | {grp['total_mag_on_windows']} "
            f"| {gm['fw_default']['mag_on_median_rmse']:.2f} "
            f"| {gm['fw_fitted_base']['mag_on_median_rmse']:.2f} "
            f"| {gm['eddy_zeroshot']['mag_on_median_rmse']:.2f} "
            f"| **{gm['eddy_kgap']['mag_on_median_rmse']:.2f}** "
            f"| **{gm['eddy_kgap_dx']['mag_on_median_rmse']:.2f}** "
            f"| {grp['k_gap_summary']['median']:.3f} "
            f"| {grp['dx_servo_summary']['median']:+.1f} |"
        )

    lines.extend([
        "",
        "### 2c. Breakdown by Magnet Type (Mag-On Median RMSE, W)",
        "",
        "| Magnet Type | Sessions | Mag-On Wins | FW Default | FW Fitted Base | 2026 Eddy Zero-Shot | 2026 Eddy + `k_gap` | 2026 Eddy + `k_gap, dx` | Median `k_gap` | Median `dx` |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ])
    for mtype, grp in g["by_magnet_type"].items():
        gm = grp["models"]
        lines.append(
            f"| {mtype} | {grp['n_sessions']} | {grp['total_mag_on_windows']} "
            f"| {gm['fw_default']['mag_on_median_rmse']:.2f} "
            f"| {gm['fw_fitted_base']['mag_on_median_rmse']:.2f} "
            f"| {gm['eddy_zeroshot']['mag_on_median_rmse']:.2f} "
            f"| **{gm['eddy_kgap']['mag_on_median_rmse']:.2f}** "
            f"| **{gm['eddy_kgap_dx']['mag_on_median_rmse']:.2f}** "
            f"| {grp['k_gap_summary']['median']:.3f} "
            f"| {grp['dx_servo_summary']['median']:+.1f} |"
        )

    lines.extend([
        "",
        "### 2d. Per-Session Results (All Qualifying GOLD Sessions)",
        "",
        "| Session | Rider | Mag | Wins (On/Tot) | FW Base (W) | Eddy 0-shot (W) | Eddy +`k_gap` (W) | Eddy +`k_gap,dx` (W) | `k_gap` | `dx` |",
        "|---|---|---|---:|---:|---:|---:|---:|---:|---:|",
    ])
    for r in g["per_session"]:
        m = r["models"]
        lines.append(
            f"| `{r['session']}` | {r['rider']} | {r['magnet_type']} | {r['n_mag_on']}/{r['n_total']} "
            f"| {m['fw_fitted_base']['mag_on']['rmse']:.1f} "
            f"| {m['eddy_zeroshot']['mag_on']['rmse']:.1f} "
            f"| {m['eddy_kgap']['mag_on']['rmse']:.1f} "
            f"| {m['eddy_kgap_dx']['mag_on']['rmse']:.1f} "
            f"| {m['eddy_kgap']['k_gap']:.3f} "
            f"| {m['eddy_kgap_dx']['dx_servo']:+.0f} |"
        )

    # Section 3: Coastdown Inertia
    cs = c["segment_stats"]
    css = c["session_stats"]
    rc = c["reference_comparisons"]
    lines.extend([
        "",
        "---",
        "",
        "## 3. Coastdown Inertia ($M_{\\text{eff}}$) Cross-Check",
        "",
        f"- Qualifying historical sessions (mag-off coastdowns + ≥10 mag-off steady windows spanning ≥2 m/s): **{c['n_sessions']}** sessions, **{c['n_clean_segments']}** clean zero-pedaling coastdowns (`{c['skipped_pedaling_segments']}` soft-pedaling segments excluded).",
        "",
        "| Source | $M_{\\text{eff}}$ (kg) | Notes |",
        "|---|---:|---|",
        f"| **2014 Historical Coastdowns (per-segment median)** | **{cs['median_kg']:.3f}** | IQR `[{cs['iqr_kg'][0]:.2f}, {cs['iqr_kg'][1]:.2f}]` kg, mean `{cs['mean_kg']:.2f} ± {cs['std_kg']:.2f}` kg (n={c['n_clean_segments']}) |",
        f"| **2014 Historical Coastdowns (per-session median)** | **{css['median_kg']:.3f}** | IQR `[{css['iqr_kg'][0]:.2f}, {css['iqr_kg'][1]:.2f}]` kg, mean `{css['mean_kg']:.2f} ± {css['std_kg']:.2f}` kg (n={c['n_sessions']}) |",
        f"| `Crr Calcs (v4.2).xlsx`: $J_m / r_d^2$ ($J_m = {rc['crr_calcs_jm_measured_n_m_s2']:.4f}$) | **{rc['crr_calcs_m_eff_from_jm_measured_kg']:.3f}** | Roller drums + flywheel alone ($r_d = {rc['drum_radius_m']*100:.4f}$ cm) |",
        f"| `Crr Calcs (v4.2).xlsx`: $J_{{m,\\text{{app}}}} / r_d^2$ ($J_{{m,\\text{{app}}}} = {rc['crr_calcs_jm_apparent_n_m_s2']:.5f}$) | **{rc['crr_calcs_m_eff_from_jm_apparent_kg']:.3f}** | Roller drums + flywheel + bike wheels |",
        f"| **2026 `fitted_params.json` (mag-off)** | **{rc['model_2026_m_eff_mag_off_kg']:.3f}** | 3 mag-off coastdowns |",
        f"| **2026 `fitted_params.json` (joint)** | **{rc['model_2026_m_eff_joint_kg']:.3f}** | 3 mag-off + 2 servo=1100 coastdowns |",
        "",
    ])

    return "\n".join(lines)


def main() -> int:
    research_dir = default_research_dir()
    out_dir = default_output_dir()
    params_path = default_params_path()

    params_2026 = json.loads(params_path.read_text(encoding="utf-8"))
    corpus = ingest_historical_corpus(research_dir)
    assert corpus.bench_physics is not None

    bench_res = validate_bench_physics(corpus.bench_physics, params_2026)
    gold_res = run_gold_session_bakeoff(corpus, params_2026)
    coast_res = run_coastdown_inertia_crosscheck(corpus, params_2026)

    report = {
        "bench_physics": bench_res,
        "gold_bakeoff": gold_res,
        "coastdown_inertia": coast_res,
    }

    json_path = out_dir / "historical_eddy_validation.json"
    md_path = out_dir / "historical_eddy_validation.md"
    json_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    md_path.write_text(render_markdown(report), encoding="utf-8")

    print(f"Wrote {json_path}")
    print(f"Wrote {md_path}")
    print()
    print(render_markdown(report))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
