#!/usr/bin/env python3
"""Analyze a small-magnet (17x10 mm) ANT+ JSONL ride or sweep log.

Reusable for both the 2026-12-22 provisional ride validation and the upcoming
Phase 13B small-magnet calibration sweep (`small_mag_sweep.json`).

Requires only Python stdlib + NumPy (no SciPy dependency).

Usage:
    python3 cli/scripts/analyze_small_mag_ride.py
    python3 cli/scripts/analyze_small_mag_ride.py data/bench_2026/<sweep>.jsonl
    python3 cli/scripts/analyze_small_mag_ride.py <log>.jsonl --t-start 0 --dvdt-max 0.08
"""

from __future__ import annotations

import argparse
import json
import math
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

import numpy as np

# Firmware Phase 13C constants (irt/firmware/emotion/libraries/magnet.c, magnet.h,
# power.c, irt_common.h).
MAG_LUT_SMALL_A10 = [
    4902, 4873, 4818, 4726, 4611, 4453, 4258, 4034, 3775, 3480, 3161,
    2836, 2520, 2227, 1954, 1692, 1436, 1180,  935,  712,  525,  382,
     279,  207,  155,  117,   88,   65,   48,   34,   21,   10,    0,
]
MAG_LUT_LARGE_A10 = [
    5997, 5879, 5748, 5601, 5438, 5259, 5062, 4849, 4619, 4374, 4114,
    3843, 3563, 3277, 2989, 2702, 2420, 2146, 1885, 1638, 1408, 1197,
    1004,  832,  678,  543,  425,  323,  235,  161,   98,   45,    0,
]
SMALL_X_PEAK = 800
LARGE_X_PEAK = 800
SMALL_V_PK0_MPS = 9.377
LARGE_V_PK0_MPS = 7.195

ALPHA_AL = 0.0040
THERMAL_C_DRUM = 2383.0
THERMAL_H0 = 1.14
THERMAL_H1 = 0.504
THERMAL_MAX_DT_C = 120.0
DEFAULT_ROLLER_INERTIA_KG = 11.2
MPS_TO_MPH = 2.23693629

DEFAULT_LOG = (
    Path(__file__).resolve().parents[2]
    / "data"
    / "bench_2026"
    / "irt-ant-log-2026-12-22_08-26-07.jsonl"
)


def lut_a(pos: float, lut: list[int], x_peak: int) -> float:
    if pos >= 1600:
        return 0.0
    if pos <= x_peak:
        return lut[0] * 0.1
    off = pos - x_peak
    idx = int(off // 25)
    rem = off - idx * 25
    return (lut[idx] + (lut[idx + 1] - lut[idx]) * (rem / 25.0)) * 0.1


def vec_lut(
    svs: np.ndarray,
    lut: list[int],
    x_peak: int,
    dx: float = 0.0,
    scale: float = 1.0,
    center: float = 1200.0,
) -> np.ndarray:
    x = center + scale * (svs - center) + dx
    return np.array([lut_a(float(xi), lut, x_peak) for xi in x], dtype=float)


def s_fac(v: float, v_pk0: float, dt_c: float = 0.0) -> float:
    if v <= 0.0:
        return 0.0
    v_pk = v_pk0 * (1.0 + ALPHA_AL * max(0.0, dt_c))
    return (v * v) / (v_pk * v_pk + v * v)


def vec_sfac(v: np.ndarray, v_pk0: float, dt_c: np.ndarray) -> np.ndarray:
    v_pk = v_pk0 * (1.0 + ALPHA_AL * np.maximum(0.0, dt_c))
    return (v * v) / (v_pk * v_pk + v * v)


def p_base(v: float, drag: float, rr: float) -> float:
    return (drag * v * v + rr) * v if v > 0.0 else 0.0


def load_log(path: Path) -> dict[str, Any]:
    state: dict[str, Any] = {
        "speed": None,
        "tr_p": None,
        "tr_lim": None,
        "servo": None,
        "target": None,
        "mode": None,
        "temp": None,
        "pm_p": None,
        "pm_cad": None,
        "drag": 0.015728,
        "rr": 15.142,
        "servo_offset": 0,
        "k_gap": 1.0,
        "v_pk0": SMALL_V_PK0_MPS,
        "drum_dt_rep": 0.0,
        "mag_type": "small",
    }
    session: dict[str, Any] | None = None
    markers: list[tuple[float, str, dict[str, Any] | None]] = []
    config_events: list[tuple[float, str, Any]] = []
    samples: list[dict[str, Any]] = []
    p16: list[tuple[float, float]] = []
    pm18: list[tuple[float, int, int, int, int]] = []
    spindown_p2: list[tuple[float, dict[str, Any]]] = []
    packet_count = 0
    first_t: float | None = None
    last_t: float | None = None
    last_cal: dict[str, Any] | None = None
    last_set: dict[str, Any] | None = None
    drum_dt_sim = 0.0
    last_move_dir = 0
    last_big_sv: int | None = None

    with path.open() as f:
        for line in f:
            obj = json.loads(line)
            tp = obj.get("type")
            if tp == "session":
                session = obj
            if tp == "marker":
                markers.append((obj["elapsedMs"] / 1000.0, obj["label"], obj.get("details")))
                continue
            if tp in ("session", "meta"):
                e = obj.get("elapsedMs", 0) / 1000.0
                if obj.get("fecSettings"):
                    fs = obj["fecSettings"]
                    if fs != last_set:
                        config_events.append((e, "SETTINGS", fs))
                        last_set = fs
                    state["drag"] = fs["drag"]
                    state["rr"] = fs["rr"]
                    state["servo_offset"] = fs["servoOffset"]
                if obj.get("fecMagCal"):
                    mc = obj["fecMagCal"]
                    if last_cal is None or {k: v for k, v in mc.items() if k != "drumDeltaTC"} != {
                        k: v for k, v in last_cal.items() if k != "drumDeltaTC"
                    }:
                        config_events.append((e, "MAG_CAL", mc))
                    last_cal = mc
                    state["k_gap"] = mc["kGap"]
                    state["v_pk0"] = mc["vPk0Mps"]
                    state["drum_dt_rep"] = mc["drumDeltaTC"]
                    state["mag_type"] = mc.get("magnetType", "small")
                continue
            if tp != "packet":
                continue
            packet_count += 1
            if obj.get("dir") != "RX":
                continue

            t = obj["elapsedMs"] / 1000.0
            if first_t is None:
                first_t = t
            if last_t is not None and state["speed"] is not None and state["servo"] is not None:
                dt_s = min(max(t - last_t, 0.0), 2.0)
                active_lut = MAG_LUT_SMALL_A10 if state["mag_type"] == "small" else MAG_LUT_LARGE_A10
                active_xp = SMALL_X_PEAK if state["mag_type"] == "small" else LARGE_X_PEAK
                pmag_sim = (
                    state["k_gap"]
                    * lut_a(state["servo"], active_lut, active_xp)
                    * s_fac(state["speed"], state["v_pk0"], drum_dt_sim)
                )
                cooling = (THERMAL_H0 + THERMAL_H1 * max(0.0, state["speed"])) * drum_dt_sim
                drum_dt_sim = min(
                    max(drum_dt_sim + dt_s * (pmag_sim - cooling) / THERMAL_C_DRUM, 0.0),
                    THERMAL_MAX_DT_C,
                )
            last_t = t

            src, pg, d = obj.get("src"), obj.get("page"), obj.get("decoded")
            if not d:
                continue
            if src == "trainer":
                if pg == 16:
                    state["speed"] = d["speedMps"]
                    p16.append((t, d["speedMps"]))
                elif pg == 25:
                    state["tr_p"] = d["instantPowerW"]
                    state["tr_lim"] = d["targetPowerLimit"]
                elif pg == 2:
                    spindown_p2.append((t, d))
                elif pg == 241:
                    sv = d["servoPosition"]
                    if last_big_sv is None:
                        last_big_sv = sv
                    if abs(sv - last_big_sv) >= 30:
                        last_move_dir = -1 if sv < last_big_sv else 1
                        last_big_sv = sv
                    state["servo"] = sv
                    state["target"] = d["target"]
                    state["mode"] = d["resistanceMode"]
                    state["temp"] = d["temperature"]
                    if state["speed"] is not None:
                        samples.append(
                            {
                                "t": t,
                                "v": state["speed"],
                                "servo": sv,
                                "target": state["target"],
                                "mode": state["mode"],
                                "tr_p": state["tr_p"],
                                "tr_lim": state["tr_lim"],
                                "pm_p": state["pm_p"],
                                "pm_cad": state["pm_cad"],
                                "drag": state["drag"],
                                "rr": state["rr"],
                                "servo_offset": state["servo_offset"],
                                "k_gap": state["k_gap"],
                                "v_pk0": state["v_pk0"],
                                "mag_type": state["mag_type"],
                                "dt_sim": drum_dt_sim,
                                "dt_rep": state["drum_dt_rep"],
                                "temp": state["temp"],
                                "move_dir": last_move_dir,
                            }
                        )
                elif pg == 242:
                    state["drag"] = d["drag"]
                    state["rr"] = d["rr"]
                    state["servo_offset"] = d["servoOffset"]
                elif pg == 245:
                    state["k_gap"] = d["kGap"]
                    state["v_pk0"] = d["vPk0Mps"]
                    state["drum_dt_rep"] = d["drumDeltaTC"]
                    if "magnetType" in d:
                        state["mag_type"] = d["magnetType"]
            elif src == "power_meter":
                if pg == 16:
                    state["pm_p"] = d["instantPowerW"]
                    state["pm_cad"] = d["cadenceRpm"]
                elif pg == 18:
                    pm18.append(
                        (
                            t,
                            d["eventCount"],
                            d["periodTicks"],
                            d["accumulatedTorqueRaw"],
                            d["cadenceRpm"],
                        )
                    )

    # Deduplicate PM Page 18 by eventCount for low-noise torque power
    ded: list[tuple[float, int, int, int, int]] = []
    for row in pm18:
        if not ded or row[1] != ded[-1][1]:
            ded.append(row)
    p18_t_list: list[float] = []
    p18_w_list: list[float] = []
    for i in range(1, len(ded)):
        t0, e0, per0, tq0, _ = ded[i - 1]
        t1, e1, per1, tq1, _ = ded[i]
        de = (e1 - e0) & 0xFF
        dtq = (tq1 - tq0) & 0xFFFF
        dper = (per1 - per0) & 0xFFFF
        if de == 0 or de > 5 or dper == 0 or (t1 - t0) > 4.0:
            continue
        w = (2.0 * math.pi * 64.0 * dtq) / dper
        if 0.0 <= w <= 1500.0:
            p18_t_list.append(0.5 * (t0 + t1))
            p18_w_list.append(w)

    return {
        "session": session,
        "packet_count": packet_count,
        "duration_s": (last_t - first_t) if first_t is not None and last_t is not None else 0.0,
        "markers": markers,
        "config_events": config_events,
        "samples": samples,
        "p16_t": np.array([x[0] for x in p16], dtype=float),
        "p16_v": np.array([x[1] for x in p16], dtype=float),
        "p18_t": np.array(p18_t_list, dtype=float),
        "p18_w": np.array(p18_w_list, dtype=float),
        "spindown_p2": spindown_p2,
    }


def extract_steady(
    data: dict[str, Any],
    t_start: float,
    window_s: float,
    dvdt_max: float,
    sv_span_max: float,
    min_speed_mph: float,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    samples = data["samples"]
    p16_t, p16_v = data["p16_t"], data["p16_v"]
    p18_t, p18_w = data["p18_t"], data["p18_w"]
    sv_t = np.array([s["t"] for s in samples], dtype=float)
    sv_x = np.array([s["servo"] for s in samples], dtype=float)
    min_v = min_speed_mph / MPS_TO_MPH

    mag_on: list[dict[str, Any]] = []
    mag_off: list[dict[str, Any]] = []
    for s in samples:
        t = s["t"]
        if t < t_start or s["v"] is None or s["v"] < min_v:
            continue
        i0 = int(np.searchsorted(sv_t, t - window_s))
        i1 = int(np.searchsorted(sv_t, t + window_s))
        if i1 - i0 < 2 or float(np.max(sv_x[i0:i1]) - np.min(sv_x[i0:i1])) > sv_span_max:
            continue
        v0 = int(np.searchsorted(p16_t, t - window_s))
        v1 = int(np.searchsorted(p16_t, t + window_s))
        if v1 - v0 < 4:
            continue
        vt = p16_t[v0:v1] - t
        vv = p16_v[v0:v1]
        dvdt = float(np.polyfit(vt, vv, 1)[0])
        if abs(dvdt) > dvdt_max:
            continue
        j0 = int(np.searchsorted(p18_t, t - window_s))
        j1 = int(np.searchsorted(p18_t, t + window_s))
        if j1 - j0 < 2:
            continue
        pm_m = float(np.mean(p18_w[j0:j1]))
        if pm_m < 20.0:
            continue
        rec = dict(s)
        rec["v_m"] = float(np.mean(vv))
        rec["dvdt"] = dvdt
        rec["pm_m"] = pm_m
        rec["sv_mean"] = float(np.mean(sv_x[i0:i1]))
        if rec["sv_mean"] >= 1595.0:
            mag_off.append(rec)
        else:
            mag_on.append(rec)
    return mag_on, mag_off


def print_header(title: str) -> None:
    print(f"\n=== {title} ===")


def analyze_spindowns(data: dict[str, Any], m_eff: float) -> None:
    sd_markers = [(t, d) for t, lbl, d in data["markers"] if lbl == "spindown_result" and d]
    if not sd_markers:
        return
    print_header("SPINDOWN CALIBRATIONS")
    p16_t, p16_v = data["p16_t"], data["p16_v"]
    last_rr = data["samples"][-1]["rr"] if data["samples"] else 15.486
    last_drag = data["samples"][-1]["drag"] if data["samples"] else 0.015728

    mag_off_ms: list[int] = []
    for m_t, det in sd_markers:
        mode = det.get("mode")
        ms = det.get("spinDownTimeMs")
        temp = det.get("temperatureC")
        win_mask = (p16_t >= m_t - 10.0) & (p16_t <= m_t + 0.2) & (p16_v > 0)
        ts = p16_t[win_mask]
        vs = p16_v[win_mask]
        peak_mph = float(vs.max() * MPS_TO_MPH) if len(vs) else 0.0
        extra = ""
        if len(vs) >= 4:
            pi = int(np.argmax(vs))
            cts, cvs = ts[pi:], vs[pi:]
            hi_edge, lo_edge = (10.0, 2.0) if mode == "mag_off" else (8.0, 2.0)
            sub = (cvs >= lo_edge) & (cvs <= (10.5 if mode == "mag_on" else 11.5))
            if int(np.sum(sub)) >= 3:
                coef = np.polyfit(cvs[sub], cts[sub], 2)
                poly_ms = (float(np.polyval(coef, lo_edge)) - float(np.polyval(coef, hi_edge))) * 1000.0
                extra = f", polyfit {hi_edge:.0f}->{lo_edge:.0f}={poly_ms:.0f} ms"
        if mode == "mag_off" and det.get("spinDownSuccess") and isinstance(ms, (int, float)):
            mag_off_ms.append(int(ms))
        print(f"  t={m_t:6.1f}s {mode:7s} ok={det.get('spinDownSuccess')} reported={ms} ms temp={temp} C peak={peak_mph:.1f} mph{extra}")

    if mag_off_ms:
        vs_off = np.linspace(2.0, 10.0, 10000)
        integ = float(np.trapezoid(1.0 / (last_drag * vs_off**2 + last_rr), vs_off))
        m_est = (np.mean(mag_off_ms) / 1000.0) / integ
        print(f"  Mag-OFF mean={np.mean(mag_off_ms):.0f} ms -> implied M_eff={m_est:.2f} kg (using rr={last_rr:.3f}, drag={last_drag:.6f}; FW={m_eff:.1f} kg)")

    vs_on = np.linspace(2.0, 8.0, 10000)
    k_last = data["samples"][-1]["k_gap"] if data["samples"] else 1.0
    for k_t, desc in [(1.0, "k=1.000"), (k_last, f"k={k_last:.3f}")]:
        a1100 = lut_a(1100, MAG_LUT_SMALL_A10, SMALL_X_PEAK)
        t_ms = m_eff * float(
            np.trapezoid(
                1.0 / (last_drag * vs_on**2 + last_rr + (k_t * a1100) * vs_on / (SMALL_V_PK0_MPS**2 + vs_on**2)),
                vs_on,
            )
        ) * 1000.0
        print(f"  Predicted Mag-ON 8->2 m/s (M_eff={m_eff:.1f}, Small LUT, {desc}): {t_ms:.0f} ms")


def fit_k(
    sv_arr: np.ndarray,
    v_arr: np.ndarray,
    dt_arr: np.ndarray,
    pmag_obs: np.ndarray,
    lut: list[int],
    x_peak: int,
    v_pk0: float,
    dx: float = 0.0,
    scale: float = 1.0,
    use_dt: bool = True,
) -> tuple[float, float, float]:
    a = vec_lut(sv_arr, lut, x_peak, dx=dx, scale=scale)
    s = vec_sfac(v_arr, v_pk0, dt_arr if use_dt else np.zeros_like(dt_arr))
    f = a * s
    denom = float(np.dot(f, f))
    if denom < 1e-6:
        return 1.0, 999.0, 999.0
    k = float(np.dot(f, pmag_obs) / denom)
    err = k * f - pmag_obs
    return k, float(np.sqrt(np.mean(err**2))), float(np.max(np.abs(err)))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("log_path", nargs="?", type=Path, default=DEFAULT_LOG, help="Path to ANT+ JSONL log")
    parser.add_argument("--t-start", type=float, default=None, help="Ignore samples before this elapsed second")
    parser.add_argument("--window-s", type=float, default=3.0, help="Half-window (s) for steady-state averaging")
    parser.add_argument("--dvdt-max", type=float, default=0.06, help="Max |dv/dt| (m/s^2) for steady-state filter")
    parser.add_argument("--sv-span-max", type=float, default=25.0, help="Max servo tick span inside window")
    parser.add_argument("--min-speed-mph", type=float, default=9.0, help="Minimum speed (mph) for steady-state filter")
    parser.add_argument("--m-eff", type=float, default=DEFAULT_ROLLER_INERTIA_KG, help="Effective roller inertia (kg)")
    parser.add_argument("--use-inertia", action="store_true", help="Include M_eff * v * dv/dt in steady-state residuals")
    args = parser.parse_args()

    data = load_log(args.log_path)
    sess = data["session"] or {}
    print(f"Log: {args.log_path}")
    print(f"Duration: {data['duration_s']:.1f} s ({data['duration_s']/60:.2f} min), packets={data['packet_count']}")
    print(f"FW: {(sess.get('productInfo') or {}).get('swRevision')}, PM: {(sess.get('powerMeter') or {}).get('deviceId')}, initial magCal: {sess.get('fecMagCal')}")

    print_header("CONFIG & CALIBRATION EVENTS")
    for t, kind, val in data["config_events"]:
        print(f"  [{t:7.1f}s] {kind}: {val}")
    for t, lbl, det in data["markers"]:
        if lbl != "spindown_result":
            print(f"  [{t:7.1f}s] MARKER {lbl}: {det}")

    # Default t_start: just after last spindown_result marker (if any), else 0.0
    sd_times = [t for t, lbl, _ in data["markers"] if lbl == "spindown_result"]
    t_start = args.t_start if args.t_start is not None else (max(sd_times) + 12.0 if sd_times else 0.0)

    analyze_spindowns(data, args.m_eff)

    # Servo coverage & ERG tracking
    print_header("MODE / LIMIT / SERVO COVERAGE (v > 3 m/s)")
    moving = [s for s in data["samples"] if s["v"] is not None and s["v"] > 3.0]
    print("  Modes:", dict(Counter(s["mode"] for s in moving)))
    print("  Target limits:", dict(Counter(s["tr_lim"] for s in moving)))
    hist: Counter[str] = Counter()
    for s in moving:
        sv = s["servo"]
        hist["2000 (off)" if sv >= 1900 else f"{int(round(sv / 50.0) * 50):4d}"] += 1
    for k in sorted(hist):
        print(f"    {k}: {hist[k]:4d}")

    # Steady ERG tracking (mode == 2, settled > 15 s)
    p18_t, p18_w = data["p18_t"], data["p18_w"]
    erg_errs: list[float] = []
    erg_steps: list[int] = []
    prev_tg: int | None = None
    tg_start = 0.0
    for i, s in enumerate(data["samples"]):
        if s["mode"] != 2 or not s["target"] or s["target"] <= 0 or s["v"] is None or s["v"] < 5.0:
            prev_tg = None
            continue
        if s["target"] != prev_tg:
            prev_tg = s["target"]
            tg_start = s["t"]
        if s["t"] - tg_start >= 15.0:
            j0 = int(np.searchsorted(p18_t, s["t"] - 2.0))
            j1 = int(np.searchsorted(p18_t, s["t"] + 2.0))
            if j1 > j0:
                erg_errs.append(float(np.mean(p18_w[j0:j1])) - s["target"])
            if i > 0 and data["samples"][i - 1]["mode"] == 2 and data["samples"][i - 1]["target"] == s["target"]:
                erg_steps.append(abs(s["servo"] - data["samples"][i - 1]["servo"]))
    if erg_errs:
        ee = np.array(erg_errs)
        es = np.array(erg_steps)
        print_header("ERG TRACKING ACCURACY (mode=2, settled >=15s)")
        print(f"  n={len(ee)}, PM-Target bias={ee.mean():+.2f} W, RMSE={np.sqrt(np.mean(ee**2)):.2f} W, ±5W={np.mean(np.abs(ee)<=5)*100:.1f}%, ±10W={np.mean(np.abs(ee)<=10)*100:.1f}%")
        print(f"  Servo |Δx| per p241: median={np.median(es):.1f}, p90={np.percentile(es,90):.1f}, p99={np.percentile(es,99):.1f}, max={es.max():.0f}")

    # Steady-state model validation
    mag_on, mag_off = extract_steady(data, t_start, args.window_s, args.dvdt_max, args.sv_span_max, args.min_speed_mph)
    print_header(f"STEADY-STATE DATASET (t >= {t_start:.1f}s, |dv/dt| <= {args.dvdt_max}, Δservo <= {args.sv_span_max:.0f})")
    print(f"  Mag-ON: n={len(mag_on)}, Mag-OFF (>=1595): n={len(mag_off)}")

    if mag_off:
        for label, sub in [
            ("servo >= 1900 (2000)", [r for r in mag_off if r["sv_mean"] >= 1900]),
            ("servo 1595..1605", [r for r in mag_off if 1595 <= r["sv_mean"] <= 1605]),
        ]:
            if not sub:
                continue
            errs = np.array([
                p_base(r["v_m"], r["drag"], r["rr"]) + (args.m_eff * r["v_m"] * r["dvdt"] if args.use_inertia else 0.0) - r["pm_m"]
                for r in sub
            ])
            vs = [r["v_m"] * MPS_TO_MPH for r in sub]
            print(f"  Baseline {label:22s}: n={len(sub):3d}, v={min(vs):.1f}-{max(vs):.1f} mph, model-PM mean={errs.mean():+.2f} W, RMSE={np.sqrt(np.mean(errs**2)):.2f} W")

    if not mag_on:
        print("  No steady Mag-ON points found.")
        return

    sv_arr = np.array([r["sv_mean"] for r in mag_on])
    v_arr = np.array([r["v_m"] for r in mag_on])
    a_arr = np.array([r["dvdt"] for r in mag_on])
    dt_arr = np.array([r["dt_sim"] for r in mag_on])
    pm_arr = np.array([r["pm_m"] for r in mag_on])
    pb_arr = np.array([p_base(r["v_m"], r["drag"], r["rr"]) for r in mag_on])
    if args.use_inertia:
        pb_arr = pb_arr + args.m_eff * v_arr * a_arr
    pmag_obs = pm_arr - pb_arr
    k_fw = float(mag_on[-1]["k_gap"])
    vpk_fw = float(mag_on[-1]["v_pk0"])

    print_header(f"MODEL BAKE-OFF (n={len(mag_on)}, v={v_arr.min()*MPS_TO_MPH:.1f}..{v_arr.max()*MPS_TO_MPH:.1f} mph, servo={sv_arr.min():.0f}..{sv_arr.max():.0f})")
    print(f"  Simulated virtual drum ΔT: min={dt_arr.min():.1f} C, max={dt_arr.max():.1f} C, mean={dt_arr.mean():.1f} C")
    for desc, kg, udt in [
        (f"FW as-ridden (k={k_fw:.3f}, v_pk0={vpk_fw:.3f}, ΔT_sim)", k_fw, True),
        (f"FW cold      (k={k_fw:.3f}, v_pk0={vpk_fw:.3f}, ΔT=0)", k_fw, False),
        (f"FW nominal   (k=1.000, v_pk0={vpk_fw:.3f}, ΔT_sim)", 1.0, True),
    ]:
        e = kg * vec_lut(sv_arr, MAG_LUT_SMALL_A10, SMALL_X_PEAK) * vec_sfac(v_arr, vpk_fw, dt_arr if udt else np.zeros_like(dt_arr)) - pmag_obs
        print(f"  {desc:48s}: bias={e.mean():+6.2f} W, RMSE={np.sqrt(np.mean(e**2)):5.2f} W, max={np.max(np.abs(e)):5.1f} W")

    k_only, rmse_ko, mx_ko = fit_k(sv_arr, v_arr, dt_arr, pmag_obs, MAG_LUT_SMALL_A10, SMALL_X_PEAK, SMALL_V_PK0_MPS)
    print(f"  {'Small LUT fit: k only (ΔT_sim)':48s}: RMSE={rmse_ko:5.2f} W, max={mx_ko:5.1f} W | k={k_only:.3f}")

    best_kdx = (999.0, 999.0, 1.0, 0)
    for dx in range(-150, 201, 5):
        k, rmse, mx = fit_k(sv_arr, v_arr, dt_arr, pmag_obs, MAG_LUT_SMALL_A10, SMALL_X_PEAK, SMALL_V_PK0_MPS, dx=dx)
        if rmse < best_kdx[0]:
            best_kdx = (rmse, mx, k, dx)
    print(f"  {'Small LUT fit: k + dx (ΔT_sim)':48s}: RMSE={best_kdx[0]:5.2f} W, max={best_kdx[1]:5.1f} W | k={best_kdx[2]:.3f}, dx={best_kdx[3]:+d}")

    best_sc = (999.0, 999.0, 1.0, 0, 1.0)
    for sc in np.arange(0.8, 2.01, 0.05):
        for dx in range(-100, 151, 10):
            k, rmse, mx = fit_k(sv_arr, v_arr, dt_arr, pmag_obs, MAG_LUT_SMALL_A10, SMALL_X_PEAK, SMALL_V_PK0_MPS, dx=dx, scale=float(sc))
            if rmse < best_sc[0]:
                best_sc = (rmse, mx, k, dx, float(sc))
    print(f"  {'Small LUT fit: k + dx + x_scale (ΔT_sim)':48s}: RMSE={best_sc[0]:5.2f} W, max={best_sc[1]:5.1f} W | k={best_sc[2]:.3f}, dx={best_sc[3]:+d}, scale={best_sc[4]:.2f}")

    k_lg, rmse_lg, mx_lg = fit_k(sv_arr, v_arr, dt_arr, pmag_obs, MAG_LUT_LARGE_A10, LARGE_X_PEAK, LARGE_V_PK0_MPS)
    print(f"  {'Large LUT fit: k only (ΔT_sim)':48s}: RMSE={rmse_lg:5.2f} W, max={mx_lg:5.1f} W | k={k_lg:.3f}")

    best_lg = (999.0, 999.0, 1.0, 0)
    for dx in range(-100, 201, 5):
        k, rmse, mx = fit_k(sv_arr, v_arr, dt_arr, pmag_obs, MAG_LUT_LARGE_A10, LARGE_X_PEAK, LARGE_V_PK0_MPS, dx=dx)
        if rmse < best_lg[0]:
            best_lg = (rmse, mx, k, dx)
    print(f"  {'Large LUT fit: k + dx (ΔT_sim)':48s}: RMSE={best_lg[0]:5.2f} W, max={best_lg[1]:5.1f} W | k={best_lg[2]:.3f}, dx={best_lg[3]:+d}")

    # Per-servo empirical A(x) table
    print_header(f"PER-SERVO BIN BREAKDOWN (k={k_fw:.3f}, v_pk0={vpk_fw:.3f}, ΔT_sim)")
    print(f"{'servo':>6} {'n':>4} {'v_mph':>5} {'dT_c':>5} {'MagObs':>7} {'MagFW':>7} {'Err(W)':>7} {'RMSE':>6} {'A_obs':>7} {'A_fw':>7} {'Ratio':>6}")
    bins: dict[int, list[int]] = defaultdict(list)
    for i, sv in enumerate(sv_arr):
        bins[int(round(sv / 25.0) * 25)].append(i)
    sf_fw = vec_sfac(v_arr, vpk_fw, dt_arr)
    a_fw_arr = vec_lut(sv_arr, MAG_LUT_SMALL_A10, SMALL_X_PEAK)
    for b in sorted(bins):
        idx = bins[b]
        if len(idx) < 3:
            continue
        obs = pmag_obs[idx]
        pred = k_fw * a_fw_arr[idx] * sf_fw[idx]
        err = pred - obs
        a_obs = float(np.mean(obs / sf_fw[idx]))
        a_fw = float(np.mean(a_fw_arr[idx]))
        ratio = a_obs / a_fw if a_fw > 10.0 else float("nan")
        print(
            f"{b:6d} {len(idx):4d} {np.mean(v_arr[idx])*MPS_TO_MPH:5.1f} {np.mean(dt_arr[idx]):5.1f} "
            f"{np.mean(obs):7.1f} {np.mean(pred):7.1f} {np.mean(err):+7.1f} {np.sqrt(np.mean(err**2)):6.1f} "
            f"{a_obs:7.1f} {a_fw:7.1f} {ratio:6.3f}"
        )


if __name__ == "__main__":
    main()
