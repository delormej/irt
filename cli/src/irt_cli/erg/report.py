"""Markdown and JSON report generators for Phase 20 §9 A0 baseline metrics."""

from __future__ import annotations

from dataclasses import asdict
from typing import Any, Sequence

from .metrics import BaselineMetrics, FleetBaselineSummary


def _fmt(val: float | None, suffix: str = "", signed: bool = False, digits: int = 2) -> str:
    if val is None:
        return "n/a"
    fmt_str = f"{{:{'+' if signed else ''}.{digits}f}}"
    return f"{fmt_str.format(val)}{suffix}"


def _fmt_dur(seconds: float) -> str:
    mins = int(seconds // 60)
    secs = int(round(seconds - mins * 60))
    return f"{mins}m {secs:02d}s"


def format_ride_markdown(m: BaselineMetrics) -> str:
    """Format a single ride's Phase 20 §9 A0 baseline metrics as Markdown."""
    lines: list[str] = [
        f"## Ride: `{m.ride_name}`",
        "",
        (
            f"- **Duration:** {_fmt_dur(m.duration_s)} ({m.duration_s:.1f} s) · "
            f"**ERG:** {_fmt_dur(m.erg_duration_s)} · "
            f"**Settled ERG:** {_fmt_dur(m.steady_erg_duration_s)} ({m.n_steady_samples} samples)"
        ),
        (
            f"- **Config:** magnet=`{m.magnet_type}` · FW=`{m.fw_revision or 'unknown'}` · "
            f"PM paired={_fmt(m.pm_paired_pct, '%', digits=1)}"
        ),
        (
            f"- **Replay & Diagnostics:** mean offset={_fmt(m.mean_pm_offset_w, ' W', signed=True)} · "
            f"final offset={_fmt(m.final_pm_offset_w, ' W', signed=True)} · "
            f"max drum ΔT={_fmt(m.max_drum_delta_t_c, ' °C', digits=1)} · "
            f"0xF6/0xF7={m.diag_f6_count}/{m.diag_f7_count}"
        ),
        (
            f"- **Segments:** steps={m.n_steps} · ERG disturbances={m.n_disturbances} · "
            f"coasts={m.n_coasts} · sprints={m.n_sprints} · standing={m.n_standing}"
        ),
        "",
        "| Metric (§9) | Measured (A0) | 20.6 Target (RLS) | 20.7 Target (Fast) |",
        "|---|---:|---:|---:|",
        f"| Steady bias (PM − target) | {_fmt(m.steady_bias_pm_target_w, ' W', signed=True)} | |bias| ≤ 1 W | ≤ 1 W |",
        f"| Steady bias (PM − model) | {_fmt(m.steady_bias_pm_model_w, ' W', signed=True)} | — | — |",
        f"| Steady 3 s RMSE (PM vs target) | {_fmt(m.steady_rmse_3s_w, ' W')} | ≤ 5 W | ≤ 4 W |",
        f"| Within ±5 W (3 s) | {_fmt(m.pct_within_5w, '%', digits=1)} | ≥ 72% | ≥ 80% |",
        f"| Within ±10 W (3 s) | {_fmt(m.pct_within_10w, '%', digits=1)} | — | ≥ 97% |",
        f"| Step settle T5 (median) | {_fmt(m.median_t5_settle_s, ' s')} | ≤ 5 s | ≤ 3 s |",
        f"| Step peak overshoot (median / max) | {_fmt(m.median_overshoot_w, ' W')} / {_fmt(m.max_overshoot_w, ' W')} | ≤ 10 W | ≤ 10 W |",
        f"| Disturbance recovery (median) | {_fmt(m.median_recovery_s, ' s')} | ≤ −30% vs A0 | ≤ 2 s |",
        f"| Cross-zone bias spread (target bands) | {_fmt(m.cross_zone_bias_spread_w, ' W')} | ≤ 3 W | ≤ 3 W |",
        f"| First 5 min RMSE (cold start) | {_fmt(m.first_5min_rmse_3s_w, ' W')} | ≈ steady RMSE | ≈ steady RMSE |",
        f"| Servo moves/min | {_fmt(m.servo_moves_per_min, ' /min')} | ≤ A0 + 10% | ≤ A0 + 20% |",
    ]

    if m.target_bands:
        lines.extend(
            [
                "",
                "### Target Power Bands",
                "",
                "| Band | Samples | Duration | Bias (PM − target) | Bias (PM − model) | 3 s RMSE |",
                "|---|---:|---:|---:|---:|---:|",
            ]
        )
        for b in m.target_bands:
            lines.append(
                f"| {b.label} | {b.n_samples} | {b.duration_s:.1f} s | "
                f"{_fmt(b.bias_pm_target_w, ' W', signed=True)} | "
                f"{_fmt(b.bias_pm_model_w, ' W', signed=True)} | "
                f"{_fmt(b.rmse_3s_w, ' W')} |"
            )

    if m.servo_zones:
        lines.extend(
            [
                "",
                "### Servo Zones",
                "",
                "| Servo Zone | Samples | Duration | Bias (PM − target) | Bias (PM − model) | 3 s RMSE |",
                "|---|---:|---:|---:|---:|---:|",
            ]
        )
        for z in m.servo_zones:
            lines.append(
                f"| {z.label} | {z.n_samples} | {z.duration_s:.1f} s | "
                f"{_fmt(z.bias_pm_target_w, ' W', signed=True)} | "
                f"{_fmt(z.bias_pm_model_w, ' W', signed=True)} | "
                f"{_fmt(z.rmse_3s_w, ' W')} |"
            )

    if m.step_metrics:
        lines.extend(
            [
                "",
                "### ERG Step Responses",
                "",
                "| Time | Step | Hold | T5 Settle | Peak Overshoot | Tail Bias |",
                "|---:|---|---:|---:|---:|---:|",
            ]
        )
        for s in m.step_metrics:
            lines.append(
                f"| {s.t_s:.1f} s | {s.from_target_w:.0f} → {s.to_target_w:.0f} W "
                f"({s.delta_w:+.0f} W) | {s.hold_duration_s:.0f} s | "
                f"{_fmt(s.t5_settle_s, ' s')} | {_fmt(s.overshoot_w, ' W')} | "
                f"{_fmt(s.final_bias_w, ' W', signed=True)} |"
            )

    return "\n".join(lines)


def format_fleet_markdown(
    rides: Sequence[BaselineMetrics],
    fleet: FleetBaselineSummary,
) -> str:
    """Format a complete Phase 20 §9 A0 baseline Markdown report across one or more rides."""
    lines: list[str] = [
        "# Phase 20 — A0 Baseline ERG Performance Report",
        "",
        (
            f"**Rides analyzed:** {fleet.n_rides} ({fleet.n_erg_rides} with settled ERG) · "
            f"**Total duration:** {_fmt_dur(fleet.total_duration_s)} · "
            f"**Total ERG:** {_fmt_dur(fleet.total_erg_duration_s)} · "
            f"**Settled ERG:** {_fmt_dur(fleet.total_steady_erg_duration_s)} "
            f"({fleet.total_steady_samples} samples)"
        ),
        "",
        "## Fleet Summary (§9 Acceptance Table)",
        "",
        "| Metric | Fleet A0 Baseline | 20.6 Target (RLS) | 20.7 Target (Fast) |",
        "|---|---:|---:|---:|",
        f"| Steady bias (PM − target) | {_fmt(fleet.steady_bias_pm_target_w, ' W', signed=True)} | |bias| ≤ 1 W | ≤ 1 W |",
        f"| Steady bias (PM − model) | {_fmt(fleet.steady_bias_pm_model_w, ' W', signed=True)} | — | — |",
        f"| Steady 3 s RMSE | {_fmt(fleet.steady_rmse_3s_w, ' W')} | ≤ 5 W | ≤ 4 W |",
        f"| Within ±5 W (3 s) | {_fmt(fleet.pct_within_5w, '%', digits=1)} | ≥ 72% | ≥ 80% |",
        f"| Within ±10 W (3 s) | {_fmt(fleet.pct_within_10w, '%', digits=1)} | — | ≥ 97% |",
        f"| Step settle T5 (median, n={fleet.n_steps}) | {_fmt(fleet.median_t5_settle_s, ' s')} | ≤ 5 s | ≤ 3 s |",
        f"| Step overshoot (median) | {_fmt(fleet.median_overshoot_w, ' W')} | ≤ 10 W | ≤ 10 W |",
        f"| Disturbance recovery (median, n={fleet.n_disturbances}) | {_fmt(fleet.median_recovery_s, ' s')} | ≤ −30% vs A0 | ≤ 2 s |",
        f"| Cross-zone bias spread | {_fmt(fleet.cross_zone_bias_spread_w, ' W')} | ≤ 3 W | ≤ 3 W |",
        f"| First 5 min RMSE | {_fmt(fleet.first_5min_rmse_3s_w, ' W')} | ≈ steady RMSE | ≈ steady RMSE |",
        f"| Servo moves/min | {_fmt(fleet.servo_moves_per_min, ' /min')} | ≤ A0 + 10% | ≤ A0 + 20% |",
        "",
        "## Per-Ride Overview",
        "",
        "| Ride | Magnet | Settled ERG | Bias (PM−tgt) | 3 s RMSE | ±5 W | ±10 W | Steps (T5) | Moves/min |",
        "|---|---|---:|---:|---:|---:|---:|---:|---:|",
    ]

    for r in rides:
        steps_str = f"{r.n_steps} ({_fmt(r.median_t5_settle_s, 's', digits=1)})" if r.n_steps else "0"
        lines.append(
            f"| `{r.ride_name}` | {r.magnet_type} | {_fmt_dur(r.steady_erg_duration_s)} | "
            f"{_fmt(r.steady_bias_pm_target_w, ' W', signed=True)} | "
            f"{_fmt(r.steady_rmse_3s_w, ' W')} | "
            f"{_fmt(r.pct_within_5w, '%', digits=1)} | "
            f"{_fmt(r.pct_within_10w, '%', digits=1)} | "
            f"{steps_str} | {_fmt(r.servo_moves_per_min, '', digits=1)} |"
        )

    for r in rides:
        lines.append("")
        lines.append(format_ride_markdown(r))

    lines.append("")
    return "\n".join(lines)


def metrics_to_dict(
    rides: Sequence[BaselineMetrics],
    fleet: FleetBaselineSummary | None = None,
) -> dict[str, Any]:
    """Serialize baseline metrics and optional fleet summary to JSON-friendly dicts."""
    payload: dict[str, Any] = {
        "rides": [asdict(r) for r in rides],
    }
    if fleet is not None:
        payload["fleet"] = asdict(fleet)
    return payload
