"""Repeatable CLI evaluator for a single calibration CSV or ANT+ JSONL file.

Computes F_rr, K_drag, M_eff, and k_gap / gap_offset from detected Mag-OFF and
Mag-ON coastdown segments (and optional steady-state warm-up windows when an
external power meter is present).

Examples:
    irt coastdown data/bench_2026/irt-cal-coastdown-2026-12-14_07-22-26.csv
    irt coastdown data/bench_2026/irt-ant-log-2026-12-18_09-57-51.jsonl --json
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Dict, List, Optional, Sequence

import numpy as np
from scipy.optimize import least_squares

from . import default_params_path
from .ingest import (
    MPS_TO_MPH,
    CoastdownSegment,
    SessionData,
    extract_coastdowns,
    extract_stable_windows,
    load_ant_jsonl,
    load_coastdown_csv,
)
from .models import EddyCurrentModel

DEFAULT_PARAMS_PATH = default_params_path()
DEFAULT_K_DRAG = 0.015728
DEFAULT_F_RR = 15.018
DEFAULT_M_EFF = 11.181


def load_reference_model(params_path: Path = DEFAULT_PARAMS_PATH) -> EddyCurrentModel:
    """Load the v2 eddy-current reference model from fitted_params.json."""
    if not params_path.exists():
        raise FileNotFoundError(
            f"Reference params not found at {params_path}. "
            "Pass --params <path/to/fitted_params.json>."
        )
    data = json.loads(params_path.read_text())
    base = data["base"]
    sel = data["selected_with_thermal"]
    return EddyCurrentModel(
        k_drag=float(base["k_drag"]),
        f_rr=float(base["f_rr"]),
        v_pk0=float(sel["v_pk0"]),
        alpha=float(sel["alpha"]),
        lut_a=np.asarray(sel["lut_a"], dtype=float),
        m_eff=float(sel.get("m_eff", DEFAULT_M_EFF)),
        vel_filter_s=float(sel.get("vel_filter_s", 1.5)),
        c_drum=sel.get("c_drum"),
        h0=sel.get("h0"),
        h1=sel.get("h1"),
    )


def load_session(path: Path) -> SessionData:
    """Auto-detect and load a Calibration Lab .csv or raw ANT+ .jsonl file."""
    suffix = path.suffix.lower()
    if suffix == ".csv":
        return load_coastdown_csv(path)
    if suffix == ".jsonl":
        return load_ant_jsonl(path)
    raise ValueError(f"Unsupported file extension '{path.suffix}'; expected .csv or .jsonl")


def _coastdown_intervals(
    segments: List[CoastdownSegment],
    min_dt: float = 0.35,
    min_v_mps: float = 1.8,
) -> Dict[str, np.ndarray]:
    """Build clean finite-difference energy-balance intervals from coastdown segments.

    On each interval [t_k, t_{k+1}] at constant servo:
        dKE = 0.5 * M_eff * (v_k^2 - v_{k+1}^2) = integral P_loss(v) dt
    """
    v_mid_list: List[float] = []
    ke_per_kg_list: List[float] = []
    dt_list: List[float] = []
    servo_list: List[int] = []
    seg_idx_list: List[int] = []

    for seg in segments:
        t = seg.t
        v = seg.speed_mps
        k = 0
        while k < len(t) - 1:
            j = k + 1
            while j < len(t) and float(t[j] - t[k]) < min_dt:
                j += 1
            if j >= len(t):
                break
            dt = float(t[j] - t[k])
            v0, v1 = float(v[k]), float(v[j])
            k = j
            if v1 < min_v_mps or v0 <= v1:
                continue
            ke_per_kg_list.append(0.5 * (v0 * v0 - v1 * v1))
            dt_list.append(dt)
            v_mid_list.append(0.5 * (v0 + v1))
            servo_list.append(seg.servo)
            seg_idx_list.append(seg.index)

    return {
        "v_mid": np.asarray(v_mid_list, dtype=float),
        "ke_per_kg": np.asarray(ke_per_kg_list, dtype=float),
        "dt": np.asarray(dt_list, dtype=float),
        "servo": np.asarray(servo_list, dtype=int),
        "seg_idx": np.asarray(seg_idx_list, dtype=int),
    }


def fit_base_from_mag_off_coasts(
    mag_off_segments: List[CoastdownSegment],
    m_eff: float,
    nominal_k_drag: float,
) -> Optional[Dict]:
    """Fit F_rr (1-param with nominal K_drag) and (K_drag, F_rr) (2-param) from Mag-OFF coasts."""
    iv = _coastdown_intervals(mag_off_segments)
    if len(iv["dt"]) < 3:
        return None

    v = iv["v_mid"]
    p_obs = m_eff * iv["ke_per_kg"] / iv["dt"]  # observed deceleration power (W)

    # 1-parameter F_rr fit (well-conditioned on 1-3 coastdowns)
    f_rr_1p = float(np.median((p_obs / v) - nominal_k_drag * v * v))
    p_pred_1p = (nominal_k_drag * v * v + f_rr_1p) * v
    rmse_1p = float(np.sqrt(np.mean((p_pred_1p - p_obs) ** 2)))

    # 2-parameter (K_drag, F_rr) least-squares fit
    X = np.column_stack([v ** 3, v])
    res = least_squares(
        lambda c: X @ c - p_obs,
        x0=[nominal_k_drag, max(1.0, f_rr_1p)],
        bounds=([0.0, 0.0], [1.0, 100.0]),
    )
    k_drag_2p, f_rr_2p = float(res.x[0]), float(res.x[1])
    rmse_2p = float(np.sqrt(np.mean(res.fun ** 2)))

    return {
        "n_segments": len(mag_off_segments),
        "n_intervals": int(len(iv["dt"])),
        "assumed_m_eff_kg": round(m_eff, 4),
        "f_rr_1param_n": round(f_rr_1p, 4),
        "f_rr_1param_k_drag_fixed": round(nominal_k_drag, 6),
        "f_rr_1param_rmse_w": round(rmse_1p, 2),
        "k_drag_2param": round(k_drag_2p, 6),
        "f_rr_2param_n": round(f_rr_2p, 4),
        "fit_2param_rmse_w": round(rmse_2p, 2),
    }


def estimate_meff(
    segments: List[CoastdownSegment],
    ref_model: EddyCurrentModel,
    k_drag: float,
    f_rr: float,
) -> Optional[Dict]:
    """Estimate M_eff (kg) using energy balance against the reference power model."""
    if not segments:
        return None
    iv = _coastdown_intervals(segments)
    if len(iv["dt"]) == 0:
        return None

    v = iv["v_mid"]
    srv = iv["servo"]
    p_base = (k_drag * v * v + f_rr) * v
    p_mag = ref_model.power_mag(v, srv, delta_t=0.0)
    p_tot = p_base + p_mag
    m_vals = (p_tot * iv["dt"]) / iv["ke_per_kg"]
    valid = (m_vals > 4.0) & (m_vals < 30.0)
    if not np.any(valid):
        return None

    off_mask = valid & (srv >= 1600)
    on_mask = valid & (srv < 1600)
    return {
        "m_eff_joint_kg": round(float(np.median(m_vals[valid])), 3),
        "m_eff_mag_off_kg": round(float(np.median(m_vals[off_mask])), 3) if np.any(off_mask) else None,
        "m_eff_mag_on_kg": round(float(np.median(m_vals[on_mask])), 3) if np.any(on_mask) else None,
        "n_intervals": int(np.sum(valid)),
    }


def estimate_k_gap(
    mag_on_segments: List[CoastdownSegment],
    ref_model: EddyCurrentModel,
    m_eff: float,
    k_drag: float,
    f_rr: float,
) -> Optional[Dict]:
    """Estimate k_gap and integer gap_offset (0.1% steps) from Mag-ON coastdowns."""
    iv = _coastdown_intervals(mag_on_segments)
    if len(iv["dt"]) == 0:
        return None

    v = iv["v_mid"]
    srv = iv["servo"]
    p_obs = m_eff * iv["ke_per_kg"] / iv["dt"]
    p_base = (k_drag * v * v + f_rr) * v
    p_mag_obs = p_obs - p_base
    p_mag_ref = ref_model.power_mag(v, srv, delta_t=0.0)

    good = p_mag_ref > 15.0
    if not np.any(good):
        return None

    ratios = p_mag_obs[good] / p_mag_ref[good]
    k_gap_median = float(np.median(ratios))
    k_gap_ls = float(np.dot(p_mag_ref[good], p_mag_obs[good]) / np.dot(p_mag_ref[good], p_mag_ref[good]))
    gap_offset = int(round((k_gap_median - 1.0) * 1000.0))

    return {
        "n_segments": len(mag_on_segments),
        "n_intervals": int(np.sum(good)),
        "k_gap_median": round(k_gap_median, 4),
        "k_gap_least_squares": round(k_gap_ls, 4),
        "gap_offset_steps": gap_offset,
        "gap_offset_pct": round((k_gap_median - 1.0) * 100.0, 2),
    }


def fit_base_from_pm_windows(
    sess: SessionData,
    m_eff: float,
    nominal_k_drag: float,
) -> Optional[Dict]:
    """Fit F_rr / K_drag from steady Mag-OFF windows when external PM data is present."""
    if not np.any(np.isfinite(sess.pm_watts)):
        return None
    windows = [
        w for w in extract_stable_windows(sess, window_s=5.0, step_s=5.0, max_dv_dt=0.10, max_speed_std=0.30)
        if w.servo >= 1600
    ]
    if len(windows) < 3:
        return None

    v = np.array([w.speed_mps for w in windows], dtype=float)
    dvdt = np.array([w.dv_dt_mps2 for w in windows], dtype=float)
    p = np.array([w.pm_watts for w in windows], dtype=float) - m_eff * v * dvdt

    f_rr_1p = float(np.median((p / v) - nominal_k_drag * v * v))
    X = np.column_stack([v ** 3, v])
    res = least_squares(lambda c: X @ c - p, x0=[nominal_k_drag, max(1.0, f_rr_1p)], bounds=([0.0, 0.0], [1.0, 100.0]))
    return {
        "n_windows": len(windows),
        "f_rr_1param_n": round(f_rr_1p, 4),
        "k_drag_2param": round(float(res.x[0]), 6),
        "f_rr_2param_n": round(float(res.x[1]), 4),
        "rmse_2param_w": round(float(np.sqrt(np.mean(res.fun ** 2))), 2),
    }


def analyze_file(
    path: Path,
    ref_model: EddyCurrentModel,
    m_eff_override: Optional[float] = None,
    k_drag_override: Optional[float] = None,
    f_rr_override: Optional[float] = None,
) -> Dict:
    sess = load_session(path)
    coastdowns = extract_coastdowns(sess)
    mag_off = [c for c in coastdowns if c.servo >= 1600]
    mag_on = [c for c in coastdowns if c.servo < 1600]

    nom_k_drag = k_drag_override if k_drag_override is not None else ref_model.k_drag
    nom_f_rr = f_rr_override if f_rr_override is not None else ref_model.f_rr
    nom_m_eff = m_eff_override if m_eff_override is not None else ref_model.m_eff

    base_coast = fit_base_from_mag_off_coasts(mag_off, m_eff=nom_m_eff, nominal_k_drag=nom_k_drag)
    base_pm = fit_base_from_pm_windows(sess, m_eff=nom_m_eff, nominal_k_drag=nom_k_drag)

    # Prefer the file's own Mag-OFF F_rr (when available) for evaluating k_gap on Mag-ON coasts
    eval_k_drag = nom_k_drag
    eval_f_rr = (
        f_rr_override
        if f_rr_override is not None
        else (base_coast["f_rr_1param_n"] if base_coast else nom_f_rr)
    )

    meff_res = estimate_meff(coastdowns, ref_model, k_drag=nom_k_drag, f_rr=nom_f_rr)
    k_gap_res = estimate_k_gap(mag_on, ref_model, m_eff=nom_m_eff, k_drag=eval_k_drag, f_rr=eval_f_rr)

    has_pm = bool(np.any(np.isfinite(sess.pm_watts)))
    temp_valid = sess.pcb_temp_c[np.isfinite(sess.pcb_temp_c)]

    return {
        "file": str(path),
        "format": path.suffix.lower().lstrip("."),
        "duration_s": round(float(sess.t[-1] - sess.t[0]), 2),
        "samples": int(len(sess.t)),
        "dropouts_fixed": int(sess.raw_meta.get("dropouts_fixed", 0)),
        "has_external_pm": has_pm,
        "pcb_temp_c_range": [float(np.min(temp_valid)), float(np.max(temp_valid))] if len(temp_valid) else None,
        "reference_defaults": {
            "k_drag": round(ref_model.k_drag, 6),
            "f_rr_n": round(ref_model.f_rr, 4),
            "m_eff_kg": round(ref_model.m_eff, 3),
            "v_pk0_mps": round(ref_model.v_pk0, 3),
        },
        "coastdowns": [
            {
                "index": c.index,
                "servo": c.servo,
                "mode": "mag_off" if c.servo >= 1600 else "mag_on",
                "v_start_mph": round(c.v_start_mph, 2),
                "v_end_mph": round(c.v_end_mph, 2),
                "duration_s": round(float(c.t[-1]), 2),
                "updates": int(len(c.t)),
            }
            for c in coastdowns
        ],
        "base_from_mag_off_coasts": base_coast,
        "base_from_pm_warmup_windows": base_pm,
        "inertia_check": meff_res,
        "k_gap_from_mag_on_coasts": k_gap_res,
    }


def print_report(result: Dict) -> None:
    ref = result["reference_defaults"]
    print(f"File: {result['file']} ({result['format'].upper()})")
    temp = result["pcb_temp_c_range"]
    temp_str = f"[{temp[0]:.0f}, {temp[1]:.0f}] °C" if temp else "n/a"
    print(
        f"  Duration: {result['duration_s']:.1f} s | Samples: {result['samples']} | "
        f"Dropouts fixed: {result['dropouts_fixed']} | External PM: {result['has_external_pm']} | "
        f"PCB Temp: {temp_str}"
    )

    coasts = result["coastdowns"]
    print(f"\nCoastdowns detected: {len(coasts)}")
    for c in coasts:
        print(
            f"  #{c['index']} [{c['mode']}] servo={c['servo']}: "
            f"{c['v_start_mph']:.1f} -> {c['v_end_mph']:.1f} mph "
            f"({c['duration_s']:.2f} s, {c['updates']} updates)"
        )

    print(
        f"\nReference v2 defaults: K_drag={ref['k_drag']:.6f}, "
        f"F_rr={ref['f_rr_n']:.3f} N, M_eff={ref['m_eff_kg']:.2f} kg"
    )

    bc = result["base_from_mag_off_coasts"]
    if bc:
        print(f"\nBase Resistance from Mag-OFF Coastdowns ({bc['n_segments']} segs, {bc['n_intervals']} intervals):")
        print(
            f"  1-param F_rr (fixed K_drag={bc['f_rr_1param_k_drag_fixed']:.6f}, M_eff={bc['assumed_m_eff_kg']:.2f} kg): "
            f"F_rr = {bc['f_rr_1param_n']:.3f} N  (RMSE = {bc['f_rr_1param_rmse_w']:.2f} W)"
        )
        print(
            f"  2-param fit: K_drag = {bc['k_drag_2param']:.6f}, "
            f"F_rr = {bc['f_rr_2param_n']:.3f} N  (RMSE = {bc['fit_2param_rmse_w']:.2f} W)"
        )
    else:
        print("\nBase Resistance from Mag-OFF Coastdowns: insufficient Mag-OFF segments")

    bp = result["base_from_pm_warmup_windows"]
    if bp:
        print(f"\nBase Resistance from Steady Mag-OFF PM Windows ({bp['n_windows']} windows):")
        print(
            f"  1-param F_rr: {bp['f_rr_1param_n']:.3f} N | "
            f"2-param: K_drag = {bp['k_drag_2param']:.6f}, F_rr = {bp['f_rr_2param_n']:.3f} N "
            f"(RMSE = {bp['rmse_2param_w']:.2f} W)"
        )

    mi = result["inertia_check"]
    if mi:
        print(f"\nInertia Check (vs reference model, {mi['n_intervals']} intervals):")
        print(
            f"  M_eff joint = {mi['m_eff_joint_kg']:.2f} kg"
            f" | Mag-OFF = {mi['m_eff_mag_off_kg'] if mi['m_eff_mag_off_kg'] is not None else 'n/a'}"
            f" | Mag-ON = {mi['m_eff_mag_on_kg'] if mi['m_eff_mag_on_kg'] is not None else 'n/a'}"
        )

    kg = result["k_gap_from_mag_on_coasts"]
    if kg:
        print(f"\nMagnetic Gap Scale from Mag-ON Coastdowns ({kg['n_segments']} segs, {kg['n_intervals']} intervals):")
        print(
            f"  k_gap = {kg['k_gap_median']:.4f}x (LS: {kg['k_gap_least_squares']:.4f}x) "
            f"-> gap_offset ≈ {kg['gap_offset_steps']:+d} ({kg['gap_offset_pct']:+.2f}%)"
        )
    else:
        print("\nMagnetic Gap Scale from Mag-ON Coastdowns: insufficient Mag-ON segments")


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        prog="irt coastdown",
        description="Analyze a single Inside Ride coastdown calibration CSV or ANT+ JSONL file.",
    )
    parser.add_argument("file", type=Path, help="Path to a .csv or .jsonl calibration file")
    parser.add_argument("--params", type=Path, default=DEFAULT_PARAMS_PATH, help="Path to fitted_params.json")
    parser.add_argument("--m-eff", type=float, default=None, help="Override assumed M_eff (kg)")
    parser.add_argument("--k-drag", type=float, default=None, help="Override nominal K_drag")
    parser.add_argument("--f-rr", type=float, default=None, help="Override nominal F_rr (N)")
    parser.add_argument("--json", action="store_true", help="Output JSON instead of human-readable report")
    args = parser.parse_args(list(argv) if argv is not None else None)

    ref_model = load_reference_model(args.params)
    result = analyze_file(
        args.file,
        ref_model=ref_model,
        m_eff_override=args.m_eff,
        k_drag_override=args.k_drag,
        f_rr_override=args.f_rr,
    )
    if args.json:
        print(json.dumps(result, indent=2))
    else:
        print_report(result)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
