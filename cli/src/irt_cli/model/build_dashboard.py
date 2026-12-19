"""Build a self-contained interactive HTML explorer for the Inside Ride e-Motion Phase 2 model.

Usage:
    uv run --extra analysis irt dashboard
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Dict, List, Optional, Sequence

import numpy as np

from . import default_bench_data_dir, default_output_dir, default_params_path
from .ingest import (
    MPS_TO_MPH,
    SessionData,
    extract_coastdowns,
    extract_stable_windows,
    load_ant_jsonl,
    load_coastdown_csv,
)


def downsample_session(sess: SessionData, bin_s: float) -> Dict[str, List[float]]:
    """Bin-average a 4 Hz SessionData cleanly to ~bin_s intervals."""
    dt = float(np.median(np.diff(sess.t)))
    step = max(1, int(round(bin_s / dt)))
    n = len(sess.t)

    t_out, v_out, srv_out, pm_out, tr_out, tmp_out = [], [], [], [], [], []
    for i in range(0, n, step):
        sl = slice(i, min(i + step, n))
        t_out.append(round(float(np.mean(sess.t[sl])), 2))
        v_out.append(round(float(np.mean(sess.speed_mps[sl])), 4))
        # Mode / median for discrete servo position
        srv_out.append(int(round(float(np.median(sess.servo[sl])))))
        pm_slice = sess.pm_watts[sl]
        pm_val = float(np.nanmean(pm_slice)) if np.any(~np.isnan(pm_slice)) else None
        pm_out.append(round(pm_val, 2) if pm_val is not None else None)
        tr_slice = sess.trainer_watts[sl]
        tr_val = float(np.nanmean(tr_slice)) if np.any(~np.isnan(tr_slice)) else None
        tr_out.append(round(tr_val, 2) if tr_val is not None else None)
        tmp_slice = sess.pcb_temp_c[sl]
        tmp_val = float(np.nanmean(tmp_slice)) if np.any(~np.isnan(tmp_slice)) else None
        tmp_out.append(round(tmp_val, 1) if tmp_val is not None else None)

    return {
        "name": sess.name,
        "t": t_out,
        "v": v_out,
        "servo": srv_out,
        "pm": pm_out,
        "trainer": tr_out,
        "temp": tmp_out,
    }


def build_payload(
    data_dir: Optional[Path] = None,
    params_path: Optional[Path] = None,
) -> Dict:
    bench_dir = data_dir or default_bench_data_dir()
    p_path = params_path or default_params_path()
    fitted = json.loads(p_path.read_text())

    s_coast = load_coastdown_csv(bench_dir / "irt-cal-coastdown-2026-12-14_07-22-26.csv")
    s_therm = load_ant_jsonl(bench_dir / "irt-ant-log-2026-12-15_06-51-24.jsonl")
    s_sweep = load_ant_jsonl(bench_dir / "irt-ant-log-2026-12-15_07-17-19.jsonl")
    s_base = load_ant_jsonl(bench_dir / "irt-ant-log-2026-12-15_07-34-17.jsonl")

    all_windows = []
    for s in [s_therm, s_sweep, s_base]:
        all_windows.extend(
            extract_stable_windows(
                s, window_s=5.0, step_s=5.0, max_dv_dt=0.10, max_speed_std=0.30
            )
        )

    coastdowns = extract_coastdowns(s_coast)
    coast_intervals = [
        {
            "index": c.index,
            "servo": c.servo,
            "t_start": round(float(c.t_abs[0] + 0.5), 2),
            "t_end": round(float(c.t_abs[-1]), 2),
            "v_start_mph": round(c.v_start_mph, 1),
            "v_end_mph": round(c.v_end_mph, 1),
        }
        for c in coastdowns
    ]

    # Compact steady-state windows array
    windows_data = [
        {
            "s": w.session,
            "t0": round(w.t_start, 2),
            "t1": round(w.t_end, 2),
            "tm": round(0.5 * (w.t_start + w.t_end), 2),
            "srv": int(w.servo),
            "v": round(w.speed_mps, 4),
            "mph": round(w.speed_mph, 3),
            "dvdt": round(w.dv_dt_mps2, 4),
            "pm": round(w.pm_watts, 2),
        }
        for w in all_windows
    ]

    # Full 4 Hz coastdown trace (428 samples) for exact inertial filter & surge dynamics
    coast_trace = {
        "name": s_coast.name,
        "t": [round(float(x), 3) for x in s_coast.t],
        "v": [round(float(x), 4) for x in s_coast.speed_mps],
        "servo": [int(round(float(x))) for x in s_coast.servo],
        "pm": [
            round(float(x), 2) if not np.isnan(x) else None
            for x in s_coast.pm_watts
        ],
        "cad": [
            round(float(x), 1) if not np.isnan(x) else None
            for x in s_coast.pm_cadence
        ],
        "coast_intervals": coast_intervals,
    }

    # Thermal soak trace downsampled cleanly to 1.0s (~1543 pts)
    therm_trace = downsample_session(s_therm, bin_s=1.0)
    # Sweep session downsampled to 2.0s (~500 pts) so virtual thermal ODE propagates to 07-17-19 windows live
    sweep_trace = downsample_session(s_sweep, bin_s=2.0)

    return {
        "fitted": fitted,
        "windows": windows_data,
        "therm_trace": therm_trace,
        "sweep_trace": sweep_trace,
        "coast_trace": coast_trace,
        "meta": {
            "n_windows": len(windows_data),
            "servos": sorted({w["srv"] for w in windows_data}),
            "therm_session": s_therm.name,
            "sweep_session": s_sweep.name,
            "base_session": s_base.name,
        },
    }


HTML_TEMPLATE = r"""<!DOCTYPE html>
<html lang="en" data-theme="dark">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Inside Ride e-Motion — Phase 2 Eddy-Current Power Model Explorer</title>
<script src="https://cdn.plot.ly/plotly-2.35.2.min.js"></script>
<style>
  :root[data-theme="dark"] {
    --bg: #0b1120;
    --bg-panel: #111827;
    --bg-card: #161f33;
    --bg-input: #1e293b;
    --border: #26334d;
    --text: #e2e8f0;
    --text-muted: #94a3b8;
    --accent: #38bdf8;
    --accent-hover: #0ea5e9;
    --good: #34d399;
    --warn: #fbbf24;
    --bad: #f87171;
    --plot-bg: #111827;
    --plot-paper: #161f33;
    --plot-grid: #243047;
    --plot-text: #cbd5e1;
  }
  :root[data-theme="light"] {
    --bg: #f1f5f9;
    --bg-panel: #ffffff;
    --bg-card: #ffffff;
    --bg-input: #f8fafc;
    --border: #cbd5e1;
    --text: #0f172a;
    --text-muted: #475569;
    --accent: #0284c7;
    --accent-hover: #0369a1;
    --good: #059669;
    --warn: #d97706;
    --bad: #dc2626;
    --plot-bg: #ffffff;
    --plot-paper: #ffffff;
    --plot-grid: #e2e8f0;
    --plot-text: #1e293b;
  }

  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    height: 100%;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, Helvetica, Arial, sans-serif;
    background: var(--bg);
    color: var(--text);
    font-size: 13px;
    line-height: 1.4;
  }

  .app-shell {
    display: grid;
    grid-template-columns: 330px 1fr;
    min-height: 100vh;
  }

  /* Sidebar */
  .sidebar {
    background: var(--bg-panel);
    border-right: 1px solid var(--border);
    padding: 14px 16px 24px;
    overflow-y: auto;
    max-height: 100vh;
    position: sticky;
    top: 0;
  }
  .sidebar-title {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 10px;
  }
  .sidebar-title h2 {
    margin: 0;
    font-size: 14px;
    font-weight: 700;
    letter-spacing: 0.02em;
    text-transform: uppercase;
    color: var(--accent);
  }
  .theme-btn {
    background: var(--bg-input);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 4px 9px;
    font-size: 11px;
    cursor: pointer;
    font-weight: 600;
  }
  .theme-btn:hover { border-color: var(--accent); }

  .preset-row {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
    margin-bottom: 12px;
  }
  .btn {
    background: var(--bg-input);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 7px 8px;
    font-size: 11.5px;
    font-weight: 600;
    cursor: pointer;
    text-align: center;
    transition: all 0.12s ease;
  }
  .btn:hover {
    border-color: var(--accent);
    color: var(--accent);
  }
  .btn.primary {
    background: rgba(56, 189, 248, 0.14);
    border-color: var(--accent);
    color: var(--accent);
  }

  .section {
    border-top: 1px solid var(--border);
    padding-top: 10px;
    margin-top: 10px;
  }
  .section-header {
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--text-muted);
    margin-bottom: 8px;
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .mini-links {
    font-size: 10.5px;
    text-transform: none;
    letter-spacing: 0;
    font-weight: 500;
  }
  .mini-links a {
    color: var(--accent);
    cursor: pointer;
    text-decoration: none;
    margin-left: 6px;
  }
  .mini-links a:hover { text-decoration: underline; }

  .toggle-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .toggle-item {
    display: flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
    user-select: none;
    font-size: 12.5px;
  }
  .toggle-item input {
    accent-color: var(--accent);
    width: 14px;
    height: 14px;
    cursor: pointer;
  }

  .servo-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 6px;
  }
  .servo-pill {
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 4px 7px;
    border-radius: 6px;
    background: var(--bg-input);
    border: 1px solid var(--border);
    cursor: pointer;
    font-size: 12px;
    font-weight: 600;
    user-select: none;
  }
  .servo-pill input {
    accent-color: var(--accent);
    margin: 0;
    cursor: pointer;
  }
  .swatch {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    display: inline-block;
    flex-shrink: 0;
  }

  .slider-row {
    margin-bottom: 8px;
  }
  .slider-label {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    font-size: 12px;
    margin-bottom: 2px;
  }
  .slider-name {
    font-weight: 600;
    color: var(--text);
  }
  .slider-unit {
    color: var(--text-muted);
    font-weight: 400;
    font-size: 11px;
  }
  .slider-val {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 12px;
    color: var(--accent);
    font-weight: 600;
  }
  input[type="range"] {
    width: 100%;
    accent-color: var(--accent);
    cursor: pointer;
    height: 5px;
    margin: 2px 0;
  }

  /* Main content */
  .main {
    padding: 16px 20px 28px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .header {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    flex-wrap: wrap;
    gap: 10px;
  }
  .header h1 {
    margin: 0;
    font-size: 20px;
    font-weight: 700;
    letter-spacing: -0.01em;
  }
  .header .subtitle {
    color: var(--text-muted);
    font-size: 12.5px;
    margin-top: 2px;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 10px;
    border-radius: 999px;
    font-size: 11.5px;
    font-weight: 600;
    background: var(--bg-card);
    border: 1px solid var(--border);
    color: var(--text-muted);
  }
  .badge strong { color: var(--accent); }

  /* KPI Cards */
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 12px;
  }
  .kpi-card {
    background: var(--bg-card);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 12px 14px;
  }
  .kpi-title {
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-muted);
    font-weight: 700;
  }
  .kpi-value {
    font-size: 24px;
    font-weight: 700;
    margin: 4px 0 2px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  }
  .kpi-sub {
    font-size: 11.5px;
    color: var(--text-muted);
  }
  .good { color: var(--good); }
  .warn { color: var(--warn); }
  .bad { color: var(--bad); }

  /* Tabs */
  .tabs-bar {
    display: flex;
    gap: 6px;
    border-bottom: 1px solid var(--border);
    padding-bottom: 0;
    flex-wrap: wrap;
  }
  .tab-btn {
    background: transparent;
    border: 1px solid transparent;
    border-bottom: 2px solid transparent;
    color: var(--text-muted);
    padding: 9px 14px;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    border-radius: 6px 6px 0 0;
    transition: all 0.12s ease;
  }
  .tab-btn:hover { color: var(--text); }
  .tab-btn.active {
    color: var(--accent);
    border-bottom-color: var(--accent);
    background: rgba(56, 189, 248, 0.07);
  }

  .tab-panel {
    display: none;
    flex-direction: column;
    gap: 14px;
  }
  .tab-panel.active {
    display: flex;
  }

  .card {
    background: var(--bg-card);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 12px 14px;
  }
  .chart-box {
    width: 100%;
    height: 430px;
  }
  .chart-box.short {
    height: 270px;
  }
  .two-col {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 14px;
  }

  .inline-bar {
    display: flex;
    align-items: center;
    gap: 16px;
    flex-wrap: wrap;
    background: var(--bg-card);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 10px 14px;
  }
  .inline-bar label {
    font-weight: 600;
    font-size: 12.5px;
    white-space: nowrap;
  }
  .inline-bar input[type="range"] {
    width: 240px;
  }
  .inline-readout {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    color: var(--accent);
    font-weight: 700;
    font-size: 13px;
  }
  .note {
    font-size: 11.5px;
    color: var(--text-muted);
  }

  @media (max-width: 1100px) {
    .app-shell { grid-template-columns: 1fr; }
    .sidebar { position: static; max-height: none; border-right: none; border-bottom: 1px solid var(--border); }
    .kpi-grid { grid-template-columns: repeat(2, 1fr); }
    .two-col { grid-template-columns: 1fr; }
  }
</style>
</head>
<body>
<div class="app-shell">
  <!-- LEFT SIDEBAR -->
  <aside class="sidebar">
    <div class="sidebar-title">
      <h2>Model Controls</h2>
      <button class="theme-btn" id="themeToggle" title="Toggle Dark/Light theme">Light Mode</button>
    </div>

    <div class="preset-row">
      <button class="btn primary" id="btnResetThermal">Reset: Fitted (With Thermal)</button>
      <button class="btn" id="btnResetNoThermal">Reset: Fitted (No Thermal)</button>
    </div>

    <div class="section">
      <div class="section-header">Display Toggles</div>
      <div class="toggle-list">
        <label class="toggle-item"><input type="checkbox" id="chkFW" checked /> Show Current Firmware (dashed)</label>
        <label class="toggle-item"><input type="checkbox" id="chkInertia" checked /> Show Inertia (M_eff · v · dv/dt)</label>
        <label class="toggle-item"><input type="checkbox" id="chkThermal" checked /> Show Virtual Thermal ODE</label>
      </div>
    </div>

    <div class="section">
      <div class="section-header">
        Servo Positions
        <span class="mini-links">
          <a id="srvAll">All</a>
          <a id="srvNone">None</a>
        </span>
      </div>
      <div class="servo-grid" id="servoContainer"></div>
    </div>

    <div class="section">
      <div class="section-header">Base &amp; Eddy-Current Parameters</div>
      <div class="slider-row">
        <div class="slider-label"><span class="slider-name">K_drag <span class="slider-unit">(N·s²/m²)</span></span><span class="slider-val" id="val_k_drag"></span></div>
        <input type="range" id="sl_k_drag" min="0.005" max="0.040" step="0.0002" />
      </div>
      <div class="slider-row">
        <div class="slider-label"><span class="slider-name">F_rr <span class="slider-unit">(N)</span></span><span class="slider-val" id="val_f_rr"></span></div>
        <input type="range" id="sl_f_rr" min="5.0" max="30.0" step="0.1" />
      </div>
      <div class="slider-row">
        <div class="slider-label"><span class="slider-name">v_pk0 <span class="slider-unit">(m/s)</span></span><span class="slider-val" id="val_v_pk0"></span></div>
        <input type="range" id="sl_v_pk0" min="3.0" max="15.0" step="0.05" />
      </div>
      <div class="slider-row">
        <div class="slider-label"><span class="slider-name">alpha <span class="slider-unit">(Smythe = 1.0)</span></span><span class="slider-val" id="val_alpha"></span></div>
        <input type="range" id="sl_alpha" min="0.50" max="1.20" step="0.01" />
      </div>
      <div class="slider-row">
        <div class="slider-label"><span class="slider-name">k_gap <span class="slider-unit">(gain trim)</span></span><span class="slider-val" id="val_k_gap"></span></div>
        <input type="range" id="sl_k_gap" min="0.70" max="1.30" step="0.005" />
      </div>
      <div class="slider-row">
        <div class="slider-label"><span class="slider-name">Manual ΔT <span class="slider-unit">(K, steady-state shift)</span></span><span class="slider-val" id="val_manual_dT"></span></div>
        <input type="range" id="sl_manual_dT" min="0" max="60" step="1" />
      </div>
    </div>

    <div class="section">
      <div class="section-header">Rotational Inertia</div>
      <div class="slider-row">
        <div class="slider-label"><span class="slider-name">M_eff <span class="slider-unit">(kg)</span></span><span class="slider-val" id="val_m_eff"></span></div>
        <input type="range" id="sl_m_eff" min="0.0" max="25.0" step="0.1" />
      </div>
      <div class="slider-row">
        <div class="slider-label"><span class="slider-name">vel_filter_s <span class="slider-unit">(s, causal boxcar)</span></span><span class="slider-val" id="val_vel_filter_s"></span></div>
        <input type="range" id="sl_vel_filter_s" min="0.25" max="3.0" step="0.25" />
      </div>
    </div>

    <div class="section">
      <div class="section-header">Virtual Drum Thermal ODE</div>
      <div class="slider-row">
        <div class="slider-label"><span class="slider-name">C_drum <span class="slider-unit">(J/K)</span></span><span class="slider-val" id="val_c_drum"></span></div>
        <input type="range" id="sl_c_drum" min="500" max="6000" step="50" />
      </div>
      <div class="slider-row">
        <div class="slider-label"><span class="slider-name">h0 <span class="slider-unit">(W/K, still air)</span></span><span class="slider-val" id="val_h0"></span></div>
        <input type="range" id="sl_h0" min="0.10" max="5.00" step="0.05" />
      </div>
      <div class="slider-row">
        <div class="slider-label"><span class="slider-name">h1 <span class="slider-unit">(W/K/(m/s), convective)</span></span><span class="slider-val" id="val_h1"></span></div>
        <input type="range" id="sl_h1" min="0.05" max="2.00" step="0.01" />
      </div>
    </div>
  </aside>

  <!-- MAIN AREA -->
  <main class="main">
    <div class="header">
      <div>
        <h1>Inside Ride e-Motion — Phase 2 Power Model Explorer</h1>
        <div class="subtitle">
          Separable Eddy-Current (Smythe) + Effective Rotational Inertia + 1-State Virtual Drum Thermal Model
        </div>
      </div>
      <div class="badge" id="lutBadge">Active LUT: <strong>Cold-Referenced (With Thermal)</strong></div>
    </div>

    <!-- LIVE KPI CARDS -->
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-title">Steady-State RMSE</div>
        <div class="kpi-value" id="kpiSsRmse">--</div>
        <div class="kpi-sub" id="kpiSsRmseSub">vs Current FW: --</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-title">Steady-State Bias</div>
        <div class="kpi-value" id="kpiSsBias">--</div>
        <div class="kpi-sub" id="kpiSsBiasSub">Model − Reference PM</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-title">Thermal Hold RMSE</div>
        <div class="kpi-value" id="kpiThRmse">--</div>
        <div class="kpi-sub" id="kpiThRmseSub">30s-binned &amp; 1Hz (06-51-24)</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-title">Peak Virtual ΔT &amp; τ</div>
        <div class="kpi-value" id="kpiPeakDt">--</div>
        <div class="kpi-sub" id="kpiPeakDtSub">Thermal time constant @ 15 mph</div>
      </div>
    </div>

    <!-- TABS -->
    <div class="tabs-bar">
      <button class="tab-btn active" data-tab="tab-speed">1. Power vs Speed (by Servo)</button>
      <button class="tab-btn" data-tab="tab-servo">2. Power vs Servo &amp; 33-pt LUT</button>
      <button class="tab-btn" data-tab="tab-thermal">3. Thermal Heat-Soak (06-51-24)</button>
      <button class="tab-btn" data-tab="tab-coast">4. Coastdowns &amp; Spin-Ups (coastdown.csv)</button>
    </div>

    <!-- TAB 1: Power vs Speed -->
    <section class="tab-panel active" id="tab-speed">
      <div class="card">
        <div id="chartPowerSpeed" class="chart-box"></div>
      </div>
      <div class="card">
        <div id="chartResiduals" class="chart-box short"></div>
      </div>
    </section>

    <!-- TAB 2: Power vs Servo & LUT -->
    <section class="tab-panel" id="tab-servo">
      <div class="inline-bar">
        <label for="sl_slice_mph">Inspect Speed:</label>
        <input type="range" id="sl_slice_mph" min="6" max="35" step="0.5" value="15" />
        <span class="inline-readout" id="val_slice_mph">15.0 mph (6.71 m/s)</span>
        <span class="note">Scatter points show measured steady-state windows within ±1.0 mph of selected speed.</span>
      </div>
      <div class="two-col">
        <div class="card">
          <div id="chartPowerServo" class="chart-box"></div>
        </div>
        <div class="card">
          <div id="chartLut" class="chart-box"></div>
        </div>
      </div>
    </section>

    <!-- TAB 3: Thermal Heat-Soak -->
    <section class="tab-panel" id="tab-thermal">
      <div class="card">
        <div id="chartThermalPower" class="chart-box"></div>
      </div>
      <div class="card">
        <div id="chartThermalDt" class="chart-box short"></div>
      </div>
    </section>

    <!-- TAB 4: Coastdowns & Spin-Ups -->
    <section class="tab-panel" id="tab-coast">
      <div class="card">
        <div id="chartCoastPower" class="chart-box"></div>
      </div>
      <div class="card">
        <div id="chartCoastSpeed" class="chart-box short"></div>
      </div>
    </section>
  </main>
</div>

<script>
const DATA = __PAYLOAD_JSON__;

// Constants matching models.py
const MPH_TO_MPS = 0.44704;
const MPS_TO_MPH = 1.0 / MPH_TO_MPS;
const ALPHA_AL = 0.0040;
const MAGNET_POS_MIN_RES = 1600;
const MAGNET_POS_MAX_RES = 800;
const LUT_STEP = 25;
const LUT_POSITIONS = DATA.fitted.selected_with_thermal.lut_positions;

const SERVO_COLORS = {
  900:  "#ef4444",
  1100: "#f97316",
  1150: "#eab308",
  1300: "#22c55e",
  1450: "#38bdf8",
  2000: "#a78bfa",
};

// Exact replica of CurrentFirmwareModel in models.py
const FW = {
  ca_drag: 0.024406,
  ca_rr: 18.127,
  gap_offset: 0,
  low_speed_mps: 6.705,
  high_speed_mps: 11.176,
  root_position: 1454,
  low_factors: [1.27516039631e-06, -0.00401345920329, 3.58655403892, -645.523540742],
  high_factors: [2.19872670294e-06, -0.00686992504214, 6.03431060782, -998.115074474],
  min_speed_mps: 7.1 * 0.440704,

  powerMagOff(v) {
    return (this.ca_drag * v * v + this.ca_rr) * v;
  },
  magnetWatts(v, pos) {
    if (pos >= MAGNET_POS_MIN_RES || v < this.min_speed_mps) return 0.0;
    let linearPos = 0.0;
    if (pos < MAGNET_POS_MAX_RES) {
      pos = MAGNET_POS_MAX_RES;
    } else if (pos > this.root_position) {
      linearPos = pos;
      pos = this.root_position;
    }
    const frac = (v - this.low_speed_mps) / (this.high_speed_mps - this.low_speed_mps);
    const c0 = this.low_factors[0] + frac * (this.high_factors[0] - this.low_factors[0]);
    const c1 = this.low_factors[1] + frac * (this.high_factors[1] - this.low_factors[1]);
    const c2 = this.low_factors[2] + frac * (this.high_factors[2] - this.low_factors[2]);
    const c3 = this.low_factors[3] + frac * (this.high_factors[3] - this.low_factors[3]);
    let w = ((c0 * pos + c1) * pos + c2) * pos + c3;
    if (linearPos > 0.0) {
      w = ((MAGNET_POS_MIN_RES - linearPos) / (MAGNET_POS_MIN_RES - this.root_position)) * w;
    }
    if (this.gap_offset !== 0 && this.gap_offset !== -1) {
      w += (this.gap_offset / 100.0) * v;
    }
    return Math.max(0.0, w);
  },
  predict(v, pos) {
    return Math.max(0.0, this.powerMagOff(v) + this.magnetWatts(v, pos));
  }
};

// Application State
const state = {
  k_drag: 0,
  f_rr: 0,
  v_pk0: 0,
  alpha: 1.0,
  k_gap: 1.0,
  m_eff: 0,
  vel_filter_s: 1.5,
  c_drum: 2383,
  h0: 1.14,
  h1: 0.504,
  manual_dT: 0,
  slice_mph: 15.0,
  showFW: true,
  showInertia: true,
  showThermal: true,
  activeLut: "with_thermal",
  activeTab: "tab-speed",
  selectedServos: new Set(DATA.meta.servos),
};

function getLut() {
  return state.activeLut === "with_thermal"
    ? DATA.fitted.selected_with_thermal.lut_a
    : DATA.fitted.selected_no_thermal.lut_a;
}

function getMeasuredVsLut() {
  return state.activeLut === "with_thermal"
    ? DATA.fitted.selected_with_thermal.lut_info.measured_vs_lut
    : DATA.fitted.selected_no_thermal.lut_info.measured_vs_lut;
}

function aOfX(servo, lut) {
  if (servo >= MAGNET_POS_MIN_RES) return 0.0;
  if (servo <= MAGNET_POS_MAX_RES) return lut[0];
  const fIdx = (servo - MAGNET_POS_MAX_RES) / LUT_STEP;
  const idx = Math.floor(fIdx);
  if (idx >= lut.length - 1) return lut[lut.length - 1];
  const frac = fIdx - idx;
  return lut[idx] + frac * (lut[idx + 1] - lut[idx]);
}

function powerBase(v) {
  return (state.k_drag * v * v + state.f_rr) * v;
}

function speedFactor(v, dT) {
  const vpk = state.v_pk0 * (1.0 + ALPHA_AL * dT);
  const v2 = v * v;
  return v2 / Math.pow(vpk * vpk + v2, state.alpha);
}

function powerMag(v, servo, dT, lut) {
  return state.k_gap * aOfX(servo, lut) * speedFactor(v, dT);
}

function smoothSpeedCausal(t, v, windowS) {
  const n = v.length;
  if (windowS <= 0 || n < 2) return v.slice();
  // Median dt
  const dts = [];
  for (let i = 1; i < Math.min(n, 50); i++) dts.push(t[i] - t[i - 1]);
  dts.sort((a, b) => a - b);
  const dt = dts[Math.floor(dts.length / 2)] || 0.25;
  const winN = Math.max(1, Math.round(windowS / dt));
  if (winN <= 1) return v.slice();

  const csum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) csum[i + 1] = csum[i] + v[i];
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - winN + 1);
    out[i] = (csum[i + 1] - csum[lo]) / (i - lo + 1);
  }
  return out;
}

function computeAccelPower(t, v, mEff, windowS) {
  const n = v.length;
  const out = new Array(n).fill(0);
  if (mEff === 0 || n < 2) return out;
  const vf = smoothSpeedCausal(t, v, windowS);
  for (let i = 1; i < n; i++) {
    const dt = Math.max(t[i] - t[i - 1], 1e-3);
    out[i] = 0.5 * mEff * (vf[i] * vf[i] - vf[i - 1] * vf[i - 1]) / dt;
  }
  return out;
}

function simulateThermal(t, v, servo, lut, deltaT0) {
  const n = t.length;
  const dT = new Array(n).fill(0);
  dT[0] = deltaT0;
  const cDrum = Math.max(state.c_drum, 1.0);
  for (let i = 1; i < n; i++) {
    const dt = Math.max(0.0, t[i] - t[i - 1]);
    const prev = dT[i - 1];
    const vp = Math.max(0.0, v[i - 1]);
    const pMag = powerMag(vp, servo[i - 1], prev, lut);
    const cool = (state.h0 + state.h1 * vp) * prev;
    dT[i] = Math.max(0.0, prev + dt * (pMag - cool) / cDrum);
  }
  return dT;
}

function predictTrace(trace, lut, useInertia, useThermal, deltaT0) {
  const n = trace.t.length;
  const dT = useThermal
    ? simulateThermal(trace.t, trace.v, trace.servo, lut, deltaT0)
    : new Array(n).fill(0);
  const pAcc = useInertia
    ? computeAccelPower(trace.t, trace.v, state.m_eff, state.vel_filter_s)
    : new Array(n).fill(0);
  const pTot = new Array(n);
  for (let i = 0; i < n; i++) {
    const pb = powerBase(trace.v[i]);
    const pm = powerMag(trace.v[i], trace.servo[i], dT[i], lut);
    pTot[i] = Math.max(0.0, pb + pm + pAcc[i]);
  }
  return { pTot, dT };
}

// Interpolate a trace's dT at a given timestamp
function interpAt(tArr, yArr, tQuery) {
  const n = tArr.length;
  if (tQuery <= tArr[0]) return yArr[0];
  if (tQuery >= tArr[n - 1]) return yArr[n - 1];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (tArr[mid] <= tQuery) lo = mid; else hi = mid;
  }
  const frac = (tQuery - tArr[lo]) / Math.max(tArr[hi] - tArr[lo], 1e-9);
  return yArr[lo] + frac * (yArr[hi] - yArr[lo]);
}

function getThemeColors() {
  const cs = getComputedStyle(document.documentElement);
  return {
    bg: cs.getPropertyValue("--plot-bg").trim(),
    paper: cs.getPropertyValue("--plot-paper").trim(),
    grid: cs.getPropertyValue("--plot-grid").trim(),
    text: cs.getPropertyValue("--plot-text").trim(),
    muted: cs.getPropertyValue("--text-muted").trim(),
    accent: cs.getPropertyValue("--accent").trim(),
  };
}

function baseLayout(title, xTitle, yTitle, extra = {}) {
  const c = getThemeColors();
  return Object.assign({
    title: { text: title, font: { size: 14, color: c.text }, x: 0.01, xanchor: "left" },
    paper_bgcolor: c.paper,
    plot_bgcolor: c.bg,
    font: { color: c.text, size: 11.5 },
    margin: { l: 56, r: 20, t: 40, b: 44 },
    hovermode: "closest",
    xaxis: { title: xTitle, gridcolor: c.grid, zerolinecolor: c.grid },
    yaxis: { title: yTitle, gridcolor: c.grid, zerolinecolor: c.grid },
    legend: { orientation: "h", y: -0.18, x: 0, font: { size: 11 } },
  }, extra);
}

const PLOT_CFG = { responsive: true, displaylogo: false, modeBarButtonsToRemove: ["lasso2d", "select2d"] };

// Compute thermal simulations + KPIs (fast, < 1ms)
function computeSimulationsAndKPIs() {
  const lut = getLut();
  // 1. Thermal soak (06-51-24)
  const thermSim = predictTrace(DATA.therm_trace, lut, state.showInertia, state.showThermal, 0.0);
  // Propagate end-of-soak dT across 15s gap to 07-17-19 sweep
  const vRef = 6.78;
  const hRef = Math.max(state.h0 + state.h1 * vRef, 0.1);
  const tauS = state.c_drum / hRef;
  const dTEnd = thermSim.dT[thermSim.dT.length - 1];
  const dTSweepInit = state.showThermal ? dTEnd * Math.exp(-15.0 / Math.max(tauS, 1.0)) : 0.0;
  const sweepSim = state.showThermal
    ? simulateThermal(DATA.sweep_trace.t, DATA.sweep_trace.v, DATA.sweep_trace.servo, lut, dTSweepInit)
    : null;

  // 2. Steady-state window predictions & KPIs
  let sumSq = 0, sumErr = 0, sumSqFw = 0, nWin = 0;
  const winPreds = new Array(DATA.windows.length);
  for (let i = 0; i < DATA.windows.length; i++) {
    const w = DATA.windows[i];
    let dT = state.manual_dT;
    if (state.showThermal) {
      if (w.s === DATA.meta.therm_session) {
        dT += interpAt(DATA.therm_trace.t, thermSim.dT, w.tm);
      } else if (w.s === DATA.meta.sweep_session && sweepSim) {
        dT += interpAt(DATA.sweep_trace.t, sweepSim, w.tm);
      }
    }
    const pAcc = state.showInertia ? state.m_eff * w.v * w.dvdt : 0.0;
    const pPred = Math.max(0.0, powerBase(w.v) + powerMag(w.v, w.srv, dT, lut) + pAcc);
    winPreds[i] = pPred;

    if (state.selectedServos.has(w.srv)) {
      const err = pPred - w.pm;
      sumSq += err * err;
      sumErr += err;
      const errFw = FW.predict(w.v, w.srv) - w.pm;
      sumSqFw += errFw * errFw;
      nWin++;
    }
  }
  const ssRmse = nWin > 0 ? Math.sqrt(sumSq / nWin) : NaN;
  const ssBias = nWin > 0 ? sumErr / nWin : NaN;
  const fwRmse = nWin > 0 ? Math.sqrt(sumSqFw / nWin) : NaN;

  // 3. Thermal hold RMSE (470..1350s, servo==1150, 30s-binned & 1Hz)
  const tr = DATA.therm_trace;
  let holdSq1Hz = 0, holdN1Hz = 0;
  const binsT = [], binsPm = [], binsPred = [], binsFw = [];
  for (let bt = 470; bt < 1335; bt += 30) {
    let sPm = 0, sPred = 0, sFw = 0, sT = 0, cnt = 0;
    for (let i = 0; i < tr.t.length; i++) {
      if (tr.t[i] >= bt && tr.t[i] < bt + 30 && tr.servo[i] === 1150 && tr.pm[i] !== null) {
        sPm += tr.pm[i];
        sPred += thermSim.pTot[i];
        sFw += FW.predict(tr.v[i], tr.servo[i]);
        sT += tr.t[i];
        cnt++;
        const e = thermSim.pTot[i] - tr.pm[i];
        holdSq1Hz += e * e;
        holdN1Hz++;
      }
    }
    if (cnt >= 10) {
      binsT.push(sT / cnt);
      binsPm.push(sPm / cnt);
      binsPred.push(sPred / cnt);
      binsFw.push(sFw / cnt);
    }
  }
  let binSq = 0;
  for (let i = 0; i < binsPm.length; i++) {
    const e = binsPred[i] - binsPm[i];
    binSq += e * e;
  }
  const thRmse30s = binsPm.length > 0 ? Math.sqrt(binSq / binsPm.length) : NaN;
  const thRmse1Hz = holdN1Hz > 0 ? Math.sqrt(holdSq1Hz / holdN1Hz) : NaN;
  let peakDt = 0;
  for (let i = 0; i < thermSim.dT.length; i++) {
    if (thermSim.dT[i] > peakDt) peakDt = thermSim.dT[i];
  }

  // Update KPI DOM
  const elSsRmse = document.getElementById("kpiSsRmse");
  elSsRmse.textContent = isNaN(ssRmse) ? "--" : `${ssRmse.toFixed(2)} W`;
  elSsRmse.className = "kpi-value " + (ssRmse < 7.0 ? "good" : ssRmse < 15.0 ? "warn" : "bad");
  document.getElementById("kpiSsRmseSub").textContent =
    isNaN(fwRmse) ? "Select ≥1 servo" : `n=${nWin} windows | Curr FW: ${fwRmse.toFixed(1)} W`;

  const elBias = document.getElementById("kpiSsBias");
  elBias.textContent = isNaN(ssBias) ? "--" : `${ssBias >= 0 ? "+" : ""}${ssBias.toFixed(2)} W`;
  elBias.className = "kpi-value " + (Math.abs(ssBias) < 2.0 ? "good" : Math.abs(ssBias) < 6.0 ? "warn" : "bad");
  document.getElementById("kpiSsBiasSub").textContent =
    state.manual_dT > 0 ? `Includes +${state.manual_dT} K manual ΔT` : "Model − Reference PM";

  const elTh = document.getElementById("kpiThRmse");
  elTh.textContent = isNaN(thRmse30s) ? "--" : `${thRmse30s.toFixed(2)} W`;
  elTh.className = "kpi-value " + (thRmse30s < 2.5 ? "good" : thRmse30s < 5.5 ? "warn" : "bad");
  document.getElementById("kpiThRmseSub").textContent =
    `30s-binned (1 Hz: ${thRmse1Hz.toFixed(2)} W)`;

  const elDt = document.getElementById("kpiPeakDt");
  elDt.textContent = state.showThermal ? `${peakDt.toFixed(1)} K` : "OFF";
  elDt.className = "kpi-value";
  document.getElementById("kpiPeakDtSub").textContent =
    `τ = ${tauS.toFixed(0)} s | h(15 mph) = ${hRef.toFixed(2)} W/K`;

  return { lut, thermSim, winPreds, binsT, binsPm, binsPred, binsFw, tauS, hRef };
}

// TAB 1: Power vs Speed + Residuals
function renderTabSpeed(ctx) {
  const { lut, winPreds } = ctx;
  const traces = [];
  const resTraces = [];
  const vGridMph = [];
  for (let mph = 5.0; mph <= 36.0; mph += 0.5) vGridMph.push(mph);

  const activeServos = DATA.meta.servos.filter(s => state.selectedServos.has(s));

  for (const srv of activeServos) {
    const col = SERVO_COLORS[srv] || "#94a3b8";
    const xScat = [], yScat = [], rScat = [], txtScat = [];
    for (let i = 0; i < DATA.windows.length; i++) {
      const w = DATA.windows[i];
      if (w.srv !== srv) continue;
      xScat.push(w.mph);
      yScat.push(w.pm);
      const err = winPreds[i] - w.pm;
      rScat.push(err);
      txtScat.push(`Servo ${srv} (${w.s.slice(-14, -6)})<br>Speed: ${w.mph.toFixed(1)} mph<br>PM: ${w.pm.toFixed(1)} W<br>Pred: ${winPreds[i].toFixed(1)} W<br>Err: ${err >= 0 ? "+" : ""}${err.toFixed(1)} W`);
    }

    // Measured scatter
    traces.push({
      x: xScat, y: yScat, text: txtScat, hoverinfo: "text",
      mode: "markers", type: "scatter",
      name: `PM ${srv}`,
      legendgroup: `s${srv}`,
      marker: { color: col, size: 6, opacity: 0.72, line: { width: 0.5, color: "#00000044" } },
    });

    // Live model curve (at manual_dT)
    const yMod = vGridMph.map(mph => {
      const v = mph * MPH_TO_MPS;
      return Math.max(0, powerBase(v) + powerMag(v, srv, state.manual_dT, lut));
    });
    traces.push({
      x: vGridMph, y: yMod,
      mode: "lines", type: "scatter",
      name: `Model ${srv}`,
      legendgroup: `s${srv}`,
      line: { color: col, width: 2.5 },
      hovertemplate: `Model ${srv} (ΔT=${state.manual_dT} K)<br>%{x:.1f} mph: %{y:.1f} W<extra></extra>`,
    });

    // Current firmware dashed
    if (state.showFW) {
      const yFw = vGridMph.map(mph => FW.predict(mph * MPH_TO_MPS, srv));
      traces.push({
        x: vGridMph, y: yFw,
        mode: "lines", type: "scatter",
        name: `FW ${srv}`,
        legendgroup: `s${srv}`,
        showlegend: false,
        line: { color: col, width: 1.4, dash: "dash" },
        opacity: 0.65,
        hovertemplate: `Current FW ${srv}<br>%{x:.1f} mph: %{y:.1f} W<extra></extra>`,
      });
    }

    // Residuals
    resTraces.push({
      x: xScat, y: rScat, text: txtScat, hoverinfo: "text",
      mode: "markers", type: "scatter",
      name: `Servo ${srv}`,
      marker: { color: col, size: 6, opacity: 0.78 },
    });
  }

  const dtNote = state.manual_dT > 0 ? ` (Curves at ΔT = +${state.manual_dT} K)` : "";
  Plotly.react(
    "chartPowerSpeed",
    traces,
    baseLayout(`Power vs Speed by Servo Position${dtNote}`, "Roller Speed (mph)", "Power (W)", {
      xaxis: { title: "Roller Speed (mph)", range: [4, 36], gridcolor: getThemeColors().grid },
    }),
    PLOT_CFG
  );

  const c = getThemeColors();
  Plotly.react(
    "chartResiduals",
    resTraces,
    baseLayout("Steady-State Residuals (Model − Reference PM)", "Roller Speed (mph)", "Error (W)", {
      xaxis: { title: "Roller Speed (mph)", range: [4, 36], gridcolor: c.grid },
      shapes: [
        { type: "rect", xref: "paper", x0: 0, x1: 1, y0: -10, y1: 10, fillcolor: "rgba(56,189,248,0.08)", line: { width: 0 } },
        { type: "line", xref: "paper", x0: 0, x1: 1, y0: 0, y1: 0, line: { color: c.muted, width: 1.2, dash: "dot" } },
      ],
    }),
    PLOT_CFG
  );
}

// TAB 2: Power vs Servo + 33-point LUT
function renderTabServo(ctx) {
  const { lut } = ctx;
  const mph = state.slice_mph;
  const v = mph * MPH_TO_MPS;
  const srvGrid = [];
  for (let s = 800; s <= 2000; s += 10) srvGrid.push(s);

  const yMod = srvGrid.map(s => Math.max(0, powerBase(v) + powerMag(v, s, state.manual_dT, lut)));
  const yBase = srvGrid.map(() => powerBase(v));

  const traces = [
    {
      x: srvGrid, y: yMod,
      mode: "lines", type: "scatter",
      name: `New Model (ΔT=${state.manual_dT} K)`,
      line: { color: "#38bdf8", width: 2.8 },
      hovertemplate: "Servo %{x}<br>New Model: %{y:.1f} W<extra></extra>",
    },
    {
      x: srvGrid, y: yBase,
      mode: "lines", type: "scatter",
      name: "Base P_base(v)",
      line: { color: "#a78bfa", width: 1.5, dash: "dot" },
      hovertemplate: "Base Power: %{y:.1f} W<extra></extra>",
    },
  ];

  if (state.showFW) {
    traces.push({
      x: srvGrid,
      y: srvGrid.map(s => FW.predict(v, s)),
      mode: "lines", type: "scatter",
      name: "Current Firmware",
      line: { color: "#94a3b8", width: 2.0, dash: "dash" },
      hovertemplate: "Servo %{x}<br>Current FW: %{y:.1f} W<extra></extra>",
    });
  }

  // Nearby measured steady-state windows within +-1.0 mph
  const mx = [], my = [], mtxt = [];
  for (const w of DATA.windows) {
    if (Math.abs(w.mph - mph) <= 1.0 && state.selectedServos.has(w.srv)) {
      mx.push(w.srv);
      my.push(w.pm);
      mtxt.push(`Servo ${w.srv}<br>Speed: ${w.mph.toFixed(1)} mph<br>PM: ${w.pm.toFixed(1)} W`);
    }
  }
  traces.push({
    x: mx, y: my, text: mtxt, hoverinfo: "text",
    mode: "markers", type: "scatter",
    name: `Measured PM (${(mph - 1).toFixed(1)}–${(mph + 1).toFixed(1)} mph)`,
    marker: { color: "#f97316", size: 7, opacity: 0.85 },
  });

  Plotly.react(
    "chartPowerServo",
    traces,
    baseLayout(`Power vs Servo Position @ ${mph.toFixed(1)} mph (${v.toFixed(2)} m/s)`, "Servo Position (800 = Max Mag, 1600+ = Off)", "Power (W)"),
    PLOT_CFG
  );

  // 33-point LUT chart
  const scaledLut = lut.map(a => a * state.k_gap);
  const measObj = getMeasuredVsLut();
  const measX = [], measY = [];
  for (const [k, val] of Object.entries(measObj)) {
    measX.push(Number(k));
    measY.push(val.measured * state.k_gap);
  }

  const lutTraces = [
    {
      x: LUT_POSITIONS, y: scaledLut,
      mode: "lines+markers", type: "scatter",
      name: `33-pt LUT k_gap·A(x) (step 25)`,
      line: { color: "#34d399", width: 2.4 },
      marker: { size: 5, color: "#34d399" },
      hovertemplate: "Servo %{x}<br>k_gap·A(x) = %{y:.2f} W<extra></extra>",
    },
    {
      x: measX, y: measY,
      mode: "markers", type: "scatter",
      name: "Measured Per-Servo A(x)",
      marker: { size: 10, color: "#f43f5e", symbol: "diamond" },
      hovertemplate: "Measured Servo %{x}<br>A = %{y:.2f} W<extra></extra>",
    },
  ];

  Plotly.react(
    "chartLut",
    lutTraces,
    baseLayout("33-Point Magnetic Engagement LUT A(x)", "Servo Position (800–1600, step 25)", "Engagement Amplitude k_gap·A(x) (W)"),
    PLOT_CFG
  );
}

// TAB 3: Thermal Heat-Soak (06-51-24)
function renderTabThermal(ctx) {
  const { thermSim, binsT, binsPm, binsPred, binsFw, tauS } = ctx;
  const tr = DATA.therm_trace;
  const c = getThemeColors();

  const pTraces = [
    {
      x: tr.t, y: tr.pm,
      mode: "lines", type: "scatter",
      name: "Reference PM (1 Hz)",
      line: { color: "#94a3b8", width: 1.0 },
      opacity: 0.45,
    },
    {
      x: tr.t, y: thermSim.pTot,
      mode: "lines", type: "scatter",
      name: state.showThermal ? "New Model + Thermal (1 Hz)" : "New Model (No Thermal, 1 Hz)",
      line: { color: "#38bdf8", width: 1.4 },
      opacity: 0.55,
    },
    {
      x: binsT, y: binsPm,
      mode: "lines+markers", type: "scatter",
      name: "Reference PM (30s bins)",
      line: { color: "#f97316", width: 2.4 },
      marker: { size: 6, color: "#f97316" },
    },
    {
      x: binsT, y: binsPred,
      mode: "lines+markers", type: "scatter",
      name: "Model Pred (30s bins)",
      line: { color: "#34d399", width: 2.6 },
      marker: { size: 5, color: "#34d399" },
    },
  ];

  if (state.showFW) {
    pTraces.push({
      x: binsT, y: binsFw,
      mode: "lines", type: "scatter",
      name: "Current Firmware (30s bins)",
      line: { color: "#cbd5e1", width: 1.8, dash: "dash" },
    });
  }

  Plotly.react(
    "chartThermalPower",
    pTraces,
    baseLayout("Thermal Heat-Soak (06-51-24.jsonl, 15-min Hold @ Servo 1150, ~15.2 mph)", "Elapsed Time (s)", "Power (W)", {
      shapes: [
        { type: "rect", yref: "paper", y0: 0, y1: 1, x0: 470, x1: 1350, fillcolor: "rgba(251,191,36,0.07)", line: { width: 0 } }
      ],
    }),
    PLOT_CFG
  );

  const dtTraces = [
    {
      x: tr.t, y: thermSim.dT,
      mode: "lines", type: "scatter",
      name: "Virtual Drum ΔT(t) (K)",
      line: { color: "#f43f5e", width: 2.4 },
      fill: "tozeroy",
      fillcolor: "rgba(244,63,94,0.12)",
      hovertemplate: "t=%{x:.0f}s<br>ΔT = %{y:.2f} K<extra></extra>",
    },
    {
      x: tr.t, y: tr.temp,
      mode: "lines", type: "scatter",
      name: "PCB Temp Sensor (°C, stuck)",
      yaxis: "y2",
      line: { color: "#94a3b8", width: 1.5, dash: "dot" },
    },
  ];

  Plotly.react(
    "chartThermalDt",
    dtTraces,
    baseLayout(`Simulated Virtual Drum Temperature Rise ΔT(t)  [τ = ${tauS.toFixed(0)} s]`, "Elapsed Time (s)", "Virtual Drum ΔT (K)", {
      margin: { l: 56, r: 56, t: 40, b: 44 },
      yaxis2: {
        title: "PCB Temp (°C)",
        overlaying: "y",
        side: "right",
        range: [15, 25],
        showgrid: false,
        color: c.muted,
      },
    }),
    PLOT_CFG
  );
}

// TAB 4: Coastdowns & Spin-Ups
function renderTabCoast(ctx) {
  const { lut } = ctx;
  const ct = DATA.coast_trace;
  const sim = predictTrace(ct, lut, state.showInertia, state.showThermal, 0.0);

  const pTraces = [
    {
      x: ct.t, y: ct.pm,
      mode: "lines", type: "scatter",
      name: "Reference PM",
      line: { color: "#f97316", width: 2.0 },
    },
    {
      x: ct.t, y: sim.pTot,
      mode: "lines", type: "scatter",
      name: state.showInertia
        ? `New Model + Inertia (M_eff=${state.m_eff.toFixed(1)} kg, W=${state.vel_filter_s.toFixed(2)}s)`
        : "New Model (No Inertia)",
      line: { color: "#34d399", width: 2.2 },
    },
  ];

  if (state.showFW) {
    pTraces.push({
      x: ct.t,
      y: ct.v.map((vi, idx) => FW.predict(vi, ct.servo[idx])),
      mode: "lines", type: "scatter",
      name: "Current Firmware (No Inertia)",
      line: { color: "#94a3b8", width: 1.5, dash: "dash" },
    });
  }

  // Highlight zero-pedaling coastdown intervals
  const shapes = ct.coast_intervals.map(ci => ({
    type: "rect",
    yref: "paper", y0: 0, y1: 1,
    x0: ci.t_start, x1: ci.t_end,
    fillcolor: "rgba(56,189,248,0.09)",
    line: { width: 0 },
  }));

  Plotly.react(
    "chartCoastPower",
    pTraces,
    baseLayout("Coastdowns & Spin-Ups (coastdown.csv): Inertial Surge & Freewheel Zero-Clamp", "Elapsed Time (s)", "Power (W)", { shapes }),
    PLOT_CFG
  );

  const spdMph = ct.v.map(vi => vi * MPS_TO_MPH);
  const c = getThemeColors();
  Plotly.react(
    "chartCoastSpeed",
    [
      {
        x: ct.t, y: spdMph,
        mode: "lines", type: "scatter",
        name: "Roller Speed (mph)",
        line: { color: "#38bdf8", width: 2.0 },
      },
      {
        x: ct.t, y: ct.servo,
        mode: "lines", type: "scatter",
        name: "Servo Position",
        yaxis: "y2",
        line: { color: "#a78bfa", width: 1.5, dash: "dot" },
      },
    ],
    baseLayout("Roller Speed & Servo Position", "Elapsed Time (s)", "Speed (mph)", {
      margin: { l: 56, r: 58, t: 38, b: 44 },
      shapes,
      yaxis2: {
        title: "Servo",
        overlaying: "y",
        side: "right",
        range: [800, 2100],
        showgrid: false,
        color: c.muted,
      },
    }),
    PLOT_CFG
  );
}

// Render dispatcher with rAF throttling
let rafPending = false;
function scheduleRender() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    renderAll();
  });
}

function renderAll() {
  const ctx = computeSimulationsAndKPIs();
  if (state.activeTab === "tab-speed") renderTabSpeed(ctx);
  else if (state.activeTab === "tab-servo") renderTabServo(ctx);
  else if (state.activeTab === "tab-thermal") renderTabThermal(ctx);
  else if (state.activeTab === "tab-coast") renderTabCoast(ctx);
}

// Sync UI controls from state
const SLIDERS = [
  ["k_drag", v => v.toFixed(5)],
  ["f_rr", v => v.toFixed(2)],
  ["v_pk0", v => `${v.toFixed(2)} (${(v * MPS_TO_MPH).toFixed(1)} mph)`],
  ["alpha", v => v.toFixed(2)],
  ["k_gap", v => v.toFixed(3)],
  ["manual_dT", v => `+${v.toFixed(0)} K`],
  ["m_eff", v => v.toFixed(2)],
  ["vel_filter_s", v => v.toFixed(2)],
  ["c_drum", v => v.toFixed(0)],
  ["h0", v => v.toFixed(2)],
  ["h1", v => v.toFixed(3)],
];

function syncControlsFromState() {
  for (const [key, fmt] of SLIDERS) {
    const el = document.getElementById(`sl_${key}`);
    if (el) el.value = state[key];
    const lbl = document.getElementById(`val_${key}`);
    if (lbl) lbl.textContent = fmt(state[key]);
  }
  document.getElementById("chkFW").checked = state.showFW;
  document.getElementById("chkInertia").checked = state.showInertia;
  document.getElementById("chkThermal").checked = state.showThermal;
  document.getElementById("lutBadge").innerHTML =
    state.activeLut === "with_thermal"
      ? "Active LUT: <strong>Cold-Referenced (With Thermal)</strong>"
      : "Active LUT: <strong>Mean-Temp (No Thermal)</strong>";
  document.getElementById("btnResetThermal").classList.toggle("primary", state.activeLut === "with_thermal");
  document.getElementById("btnResetNoThermal").classList.toggle("primary", state.activeLut === "no_thermal");
}

function applyPreset(withThermal) {
  const base = DATA.fitted.base;
  const sel = withThermal ? DATA.fitted.selected_with_thermal : DATA.fitted.selected_no_thermal;
  const th = DATA.fitted.selected_with_thermal;

  state.k_drag = base.k_drag;
  state.f_rr = base.f_rr;
  state.v_pk0 = sel.v_pk0;
  state.alpha = sel.alpha;
  state.k_gap = 1.0;
  state.manual_dT = 0;
  state.m_eff = sel.m_eff;
  state.vel_filter_s = sel.vel_filter_s;
  state.c_drum = th.c_drum;
  state.h0 = th.h0;
  state.h1 = th.h1;
  state.showInertia = true;
  state.showThermal = withThermal;
  state.activeLut = withThermal ? "with_thermal" : "no_thermal";
  syncControlsFromState();
  scheduleRender();
}

function initUI() {
  // Build servo pills
  const container = document.getElementById("servoContainer");
  for (const srv of DATA.meta.servos) {
    const lbl = document.createElement("label");
    lbl.className = "servo-pill";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = true;
    cb.dataset.servo = String(srv);
    cb.addEventListener("change", () => {
      if (cb.checked) state.selectedServos.add(srv);
      else state.selectedServos.delete(srv);
      scheduleRender();
    });
    const sw = document.createElement("span");
    sw.className = "swatch";
    sw.style.background = SERVO_COLORS[srv] || "#94a3b8";
    lbl.appendChild(cb);
    lbl.appendChild(sw);
    lbl.appendChild(document.createTextNode(String(srv)));
    container.appendChild(lbl);
  }

  document.getElementById("srvAll").addEventListener("click", () => {
    DATA.meta.servos.forEach(s => state.selectedServos.add(s));
    container.querySelectorAll("input").forEach(cb => (cb.checked = true));
    scheduleRender();
  });
  document.getElementById("srvNone").addEventListener("click", () => {
    state.selectedServos.clear();
    container.querySelectorAll("input").forEach(cb => (cb.checked = false));
    scheduleRender();
  });

  // Bind sliders
  for (const [key, fmt] of SLIDERS) {
    const el = document.getElementById(`sl_${key}`);
    el.addEventListener("input", () => {
      state[key] = parseFloat(el.value);
      document.getElementById(`val_${key}`).textContent = fmt(state[key]);
      scheduleRender();
    });
  }

  // Bind Tab 2 speed slice slider
  const slSlice = document.getElementById("sl_slice_mph");
  slSlice.addEventListener("input", () => {
    state.slice_mph = parseFloat(slSlice.value);
    document.getElementById("val_slice_mph").textContent =
      `${state.slice_mph.toFixed(1)} mph (${(state.slice_mph * MPH_TO_MPS).toFixed(2)} m/s)`;
    scheduleRender();
  });

  // Bind toggles
  document.getElementById("chkFW").addEventListener("change", e => { state.showFW = e.target.checked; scheduleRender(); });
  document.getElementById("chkInertia").addEventListener("change", e => { state.showInertia = e.target.checked; scheduleRender(); });
  document.getElementById("chkThermal").addEventListener("change", e => { state.showThermal = e.target.checked; scheduleRender(); });

  // Preset buttons
  document.getElementById("btnResetThermal").addEventListener("click", () => applyPreset(true));
  document.getElementById("btnResetNoThermal").addEventListener("click", () => applyPreset(false));

  // Tabs
  document.querySelectorAll(".tab-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach(p => p.classList.remove("active"));
      btn.classList.add("active");
      const tabId = btn.dataset.tab;
      state.activeTab = tabId;
      document.getElementById(tabId).classList.add("active");
      renderAll();
    });
  });

  // Dark/Light Theme toggle
  const themeBtn = document.getElementById("themeToggle");
  themeBtn.addEventListener("click", () => {
    const root = document.documentElement;
    const isDark = root.getAttribute("data-theme") === "dark";
    root.setAttribute("data-theme", isDark ? "light" : "dark");
    themeBtn.textContent = isDark ? "Dark Mode" : "Light Mode";
    renderAll();
  });

  applyPreset(true);
}

window.addEventListener("DOMContentLoaded", initUI);
</script>
</body>
</html>
"""


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        prog="irt dashboard",
        description="Build the self-contained interactive HTML explorer for the e-Motion Phase 2 model.",
    )
    parser.add_argument(
        "--data-dir",
        type=Path,
        default=default_bench_data_dir(),
        help="Directory containing 2026 bench calibration .csv and .jsonl logs (default: data/bench_2026/)",
    )
    parser.add_argument(
        "--params",
        type=Path,
        default=default_params_path(),
        help="Path to fitted_params.json (default: bundled irt_cli/model/fitted_params.json)",
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=default_output_dir() / "dashboard.html",
        help="Output HTML file path (default: plans/research/model-v2/dashboard.html)",
    )
    args = parser.parse_args(list(argv) if argv is not None else None)

    payload = build_payload(data_dir=args.data_dir, params_path=args.params)
    payload_json = json.dumps(payload, separators=(",", ":"))
    html = HTML_TEMPLATE.replace("__PAYLOAD_JSON__", payload_json)

    out_path: Path = args.out
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(html, encoding="utf-8")

    size_kb = out_path.stat().st_size / 1024.0
    print(f"Generated {out_path} ({size_kb:.1f} KB)")
    print(f"  Embedded {payload['meta']['n_windows']} steady-state windows across servos {payload['meta']['servos']}")
    print(f"  Thermal soak trace: {len(payload['therm_trace']['t'])} pts (1.0s bins)")
    print(f"  Sweep trace (thermal propagation): {len(payload['sweep_trace']['t'])} pts (2.0s bins)")
    print(f"  Coastdown trace: {len(payload['coast_trace']['t'])} pts (full 4 Hz)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
