"""Phase 20 §9 A0 baseline metrics calculation and fleet aggregation."""

from __future__ import annotations

import bisect
import math
import statistics
from dataclasses import dataclass, field
from typing import Sequence

from .events import DisturbanceEvent, ErgStepEvent, RideEvents, detect_ride_events
from .ingest import RideLog
from .pm import PmSample, reconstruct_pm_series, sliding_pm_mean
from .replay import (
    MIN_THRESHOLD_MOVE,
    MODE_ERG,
    ReplayConfig,
    ReplayPoint,
    replay_ride,
)

TARGET_POWER_BANDS: tuple[tuple[str, float, float], ...] = (
    ("<150 W", 0.0, 150.0),
    ("150-199 W", 150.0, 200.0),
    ("200-249 W", 200.0, 250.0),
    (">=250 W", 250.0, 1e9),
)

SERVO_ZONES: tuple[tuple[str, float, float], ...] = (
    ("Heavy (<1180)", 0.0, 1180.0),
    ("Mid (1180-1599)", 1180.0, 1600.0),
    ("Mag-OFF (>=1600)", 1600.0, 1e9),
)


@dataclass(frozen=True)
class StepMetric:
    """Step-response performance for a single ERG target step."""

    t_s: float
    from_target_w: float
    to_target_w: float
    delta_w: float
    hold_duration_s: float
    t5_settle_s: float | None
    overshoot_w: float | None
    final_bias_w: float | None


@dataclass(frozen=True)
class DisturbanceMetric:
    """Recovery performance for a single cadence or gear-shift disturbance during ERG."""

    t_s: float
    kind: str
    magnitude: float
    target_w: float
    peak_error_w: float
    recovery_s: float | None


@dataclass(frozen=True)
class ZoneBandMetric:
    """Steady-state accuracy breakdown for a target power band or servo zone."""

    label: str
    n_samples: int
    duration_s: float
    bias_pm_target_w: float | None
    bias_pm_model_w: float | None
    rmse_3s_w: float | None


@dataclass
class BaselineMetrics:
    """Complete Phase 20 §9 A0 baseline metrics for a single ride."""

    ride_name: str
    source_path: str
    duration_s: float
    erg_duration_s: float
    steady_erg_duration_s: float
    n_steady_samples: int
    magnet_type: str
    fw_revision: str | None
    pm_paired_pct: float | None

    # Steady-state accuracy (3 s PM mean, settled >= 15 s)
    steady_bias_pm_target_w: float | None
    steady_bias_pm_model_w: float | None
    steady_rmse_3s_w: float | None
    steady_model_rmse_3s_w: float | None
    pct_within_5w: float | None
    pct_within_10w: float | None

    # Cold-start error (first 5 min of ERG)
    first_5min_rmse_3s_w: float | None

    # Step response
    n_steps: int
    step_metrics: list[StepMetric] = field(default_factory=list)
    median_t5_settle_s: float | None = None
    mean_t5_settle_s: float | None = None
    median_overshoot_w: float | None = None
    max_overshoot_w: float | None = None

    # Disturbance recovery (cadence / shift in ERG)
    n_disturbances: int = 0
    disturbance_metrics: list[DisturbanceMetric] = field(default_factory=list)
    median_recovery_s: float | None = None
    mean_recovery_s: float | None = None

    # Cross-zone bias spread
    target_bands: list[ZoneBandMetric] = field(default_factory=list)
    servo_zones: list[ZoneBandMetric] = field(default_factory=list)
    cross_zone_bias_spread_w: float | None = None
    cross_servo_zone_spread_w: float | None = None

    # Servo actuation
    servo_moves_total: int = 0
    servo_moves_per_min: float | None = None

    # Replay / diagnostics context
    final_pm_offset_w: float | None = None
    mean_pm_offset_w: float | None = None
    max_drum_delta_t_c: float | None = None
    diag_f6_count: int = 0
    diag_f7_count: int = 0
    n_coasts: int = 0
    n_sprints: int = 0
    n_standing: int = 0


@dataclass
class FleetBaselineSummary:
    """Pooled Phase 20 §9 A0 baseline summary across multiple rides."""

    n_rides: int
    n_erg_rides: int
    total_duration_s: float
    total_erg_duration_s: float
    total_steady_erg_duration_s: float
    total_steady_samples: int
    steady_bias_pm_target_w: float | None
    steady_bias_pm_model_w: float | None
    steady_rmse_3s_w: float | None
    pct_within_5w: float | None
    pct_within_10w: float | None
    first_5min_rmse_3s_w: float | None
    n_steps: int
    median_t5_settle_s: float | None
    median_overshoot_w: float | None
    n_disturbances: int
    median_recovery_s: float | None
    cross_zone_bias_spread_w: float | None
    servo_moves_per_min: float | None


def _rms(errors: Sequence[float]) -> float | None:
    if not errors:
        return None
    return math.sqrt(sum(e * e for e in errors) / len(errors))


def _evaluate_step(
    step: ErgStepEvent,
    pm_samples: Sequence[PmSample],
    pm_times: Sequence[float],
    *,
    lag_s: float = 0.0,
    dt_s: float = 0.5,
    hold_within_s: float = 5.0,
    band_w: float = 5.0,
) -> StepMetric:
    """Evaluate T5 settle time, peak overshoot, and tail bias for one ERG step."""
    t_search_end = min(step.end_t_s, step.t_s + 60.0)
    if t_search_end <= step.t_s:
        return StepMetric(
            t_s=step.t_s,
            from_target_w=step.from_target_w,
            to_target_w=step.to_target_w,
            delta_w=step.delta_w,
            hold_duration_s=step.hold_duration_s,
            t5_settle_s=None,
            overshoot_w=None,
            final_bias_w=None,
        )

    times: list[float] = []
    errs: list[float | None] = []
    t = step.t_s
    while t <= t_search_end + 1e-9:
        pm3 = sliding_pm_mean(pm_samples, t + lag_s, window_s=3.0, max_stale_s=2.0, times=pm_times)
        times.append(t)
        errs.append((pm3 - step.to_target_w) if pm3 is not None else None)
        t += dt_s

    # T5 settle: first time t where |err| <= band_w for >= hold_within_s continuously.
    hold_n = max(1, int(round(hold_within_s / dt_s))) + 1
    t5_settle: float | None = None
    for i in range(len(times) - hold_n + 1):
        window_errs = errs[i : i + hold_n]
        if all(e is not None and abs(e) <= band_w for e in window_errs):
            t5_settle = round(times[i] - step.t_s, 2)
            break

    # Peak overshoot beyond target in the direction of the step during first 30 s.
    t_over_end = min(step.end_t_s, step.t_s + 30.0)
    over_vals: list[float] = []
    for t_val, e in zip(times, errs):
        if t_val > t_over_end or e is None:
            continue
        if step.delta_w > 0:
            over_vals.append(max(0.0, e))
        else:
            over_vals.append(max(0.0, -e))
    overshoot = round(max(over_vals), 2) if over_vals else None

    # Settled tail bias over [step.t_s + 15 s, step.end_t_s].
    tail_errs: list[float] = []
    t_tail = step.t_s + 15.0
    while t_tail <= step.end_t_s + 1e-9:
        pm3 = sliding_pm_mean(pm_samples, t_tail + lag_s, window_s=3.0, max_stale_s=2.0, times=pm_times)
        if pm3 is not None:
            tail_errs.append(pm3 - step.to_target_w)
        t_tail += dt_s
    final_bias = round(sum(tail_errs) / len(tail_errs), 2) if tail_errs else None

    return StepMetric(
        t_s=step.t_s,
        from_target_w=step.from_target_w,
        to_target_w=step.to_target_w,
        delta_w=step.delta_w,
        hold_duration_s=step.hold_duration_s,
        t5_settle_s=t5_settle,
        overshoot_w=overshoot,
        final_bias_w=final_bias,
    )


def _evaluate_disturbance(
    evt: DisturbanceEvent,
    pm_samples: Sequence[PmSample],
    pm_times: Sequence[float],
    *,
    lag_s: float = 0.0,
    dt_s: float = 0.5,
    band_w: float = 5.0,
    hold_s: float = 3.0,
) -> DisturbanceMetric | None:
    if not evt.in_erg or evt.target_w is None or evt.target_w < 50.0:
        return None

    times: list[float] = []
    errs: list[float | None] = []
    t = evt.t_s
    t_end = evt.t_s + 30.0
    while t <= t_end + 1e-9:
        pm3 = sliding_pm_mean(pm_samples, t + lag_s, window_s=3.0, max_stale_s=2.0, times=pm_times)
        times.append(t)
        errs.append((pm3 - evt.target_w) if pm3 is not None else None)
        t += dt_s

    valid_15 = [abs(e) for t_val, e in zip(times, errs) if t_val <= evt.t_s + 15.0 and e is not None]
    if not valid_15:
        return None
    peak_err = max(valid_15)

    if peak_err <= band_w:
        return DisturbanceMetric(
            t_s=evt.t_s,
            kind=evt.kind,
            magnitude=evt.magnitude,
            target_w=evt.target_w,
            peak_error_w=round(peak_err, 2),
            recovery_s=0.0,
        )

    # Find first excursion outside ±band_w within 15 s, then first sustained return inside ±band_w.
    exc_idx = 0
    for i, (t_val, e) in enumerate(zip(times, errs)):
        if t_val <= evt.t_s + 15.0 and e is not None and abs(e) > band_w:
            exc_idx = i
            break

    hold_n = max(1, int(round(hold_s / dt_s))) + 1
    recovery: float | None = None
    for i in range(exc_idx + 1, len(times) - hold_n + 1):
        win = errs[i : i + hold_n]
        if all(e is not None and abs(e) <= band_w for e in win):
            recovery = round(times[i] - evt.t_s, 2)
            break

    return DisturbanceMetric(
        t_s=evt.t_s,
        kind=evt.kind,
        magnitude=evt.magnitude,
        target_w=evt.target_w,
        peak_error_w=round(peak_err, 2),
        recovery_s=recovery,
    )


def compute_baseline_metrics(
    log: RideLog,
    *,
    replay_trace: Sequence[ReplayPoint] | None = None,
    events: RideEvents | None = None,
    pm_samples: Sequence[PmSample] | None = None,
    magnet_type_override: str = "auto",
    lag_s: float = 0.0,
    grid_dt_s: float = 0.5,
) -> BaselineMetrics:
    """Compute Phase 20 §9 A0 baseline metrics for a single ride."""
    cfg = ReplayConfig.from_ride_log(log, magnet_type_override=magnet_type_override)
    samples = list(pm_samples) if pm_samples is not None else reconstruct_pm_series(
        log.pm_packets, zero_offset_hz=log.meta.ctf_zero_offset_hz
    )
    pm_times = [s.t_s for s in samples]
    trace = list(replay_trace) if replay_trace is not None else replay_ride(log, config=cfg)
    evts = events if events is not None else detect_ride_events(log, samples, grid_dt_s=grid_dt_s)

    trace_times = [pt.t_s for pt in trace]
    extra_times = [t for t, _ in log.extra_samples]

    # PM-paired percentage & ERG duration from 0xF1.
    pm_paired_pct: float | None = None
    erg_duration_s = 0.0
    first_erg_t: float | None = None
    if log.extra_samples:
        paired_n = sum(1 for _, ex in log.extra_samples if ex.power_meter_connected)
        pm_paired_pct = 100.0 * paired_n / len(log.extra_samples)
        for i, (t_i, ex_i) in enumerate(log.extra_samples):
            if ex_i.resistance_mode == MODE_ERG and ex_i.target > 0:
                if first_erg_t is None:
                    first_erg_t = t_i
                if i + 1 < len(log.extra_samples):
                    dt = log.extra_samples[i + 1][0] - t_i
                    if 0.0 < dt <= 5.0:
                        erg_duration_s += dt

    # Evaluate steady-state ERG samples across all SteadyIntervals.
    err_target: list[float] = []
    err_model: list[float] = []
    band_buckets: dict[str, list[tuple[float, float | None]]] = {b[0]: [] for b in TARGET_POWER_BANDS}
    servo_buckets: dict[str, list[tuple[float | None, float | None]]] = {z[0]: [] for z in SERVO_ZONES}
    cold_start_errs: list[float] = []
    steady_erg_duration_s = sum(iv.duration_s for iv in evts.steady_intervals)

    def _model_at(t: float) -> tuple[float | None, int | None]:
        if not trace_times:
            return None, None
        idx = bisect.bisect_right(trace_times, t) - 1
        if idx >= 0 and (t - trace_times[idx]) <= 4.0:
            return trace[idx].p_model_steady_w, trace[idx].servo_pos
        return None, None

    for iv in evts.steady_intervals:
        t = iv.t_start
        while t <= iv.t_end + 1e-9:
            pm3 = sliding_pm_mean(samples, t + lag_s, window_s=3.0, max_stale_s=2.0, times=pm_times)
            if pm3 is not None:
                e_tgt = pm3 - iv.target_w
                err_target.append(e_tgt)
                m_w, srv_u = _model_at(t)
                e_mod: float | None = (pm3 - m_w) if m_w is not None else None
                if e_mod is not None:
                    err_model.append(e_mod)

                for label, lo, hi in TARGET_POWER_BANDS:
                    if lo <= iv.target_w < hi:
                        band_buckets[label].append((e_tgt, e_mod))
                        break

                srv_val = float(srv_u) if srv_u is not None else iv.mean_servo
                for zlabel, zlo, zhi in SERVO_ZONES:
                    if zlo <= srv_val < zhi:
                        servo_buckets[zlabel].append((e_tgt, e_mod))
                        break

                if first_erg_t is not None and (t - first_erg_t) <= 300.0:
                    cold_start_errs.append(e_tgt)
            t += grid_dt_s

    # If no steady samples landed in the first 5 min of ERG (e.g. short warmup steps),
    # fall back to all active ERG samples within the first 300 s.
    if not cold_start_errs and first_erg_t is not None and extra_times:
        t = first_erg_t
        t_lim = min(log.meta.duration_s, first_erg_t + 300.0)
        while t <= t_lim:
            ex_i = bisect.bisect_right(extra_times, t) - 1
            if ex_i >= 0:
                ex = log.extra_samples[ex_i][1]
                if ex.resistance_mode == MODE_ERG and ex.target >= 50:
                    pm3 = sliding_pm_mean(samples, t + lag_s, window_s=3.0, max_stale_s=2.0, times=pm_times)
                    if pm3 is not None and pm3 >= 30.0:
                        cold_start_errs.append(pm3 - float(ex.target))
            t += grid_dt_s

    # If a ride had no ERG steady intervals (e.g. SIM-only ride), populate servo_zones PM-vs-model
    # from active pedaling replay points so cross-servo-zone model bias is still observable.
    if not err_target and trace:
        for pt in trace:
            if pt.speed_mps < 3.5:
                continue
            pm3 = sliding_pm_mean(samples, pt.t_s + lag_s, window_s=3.0, max_stale_s=2.0, times=pm_times)
            if pm3 is None or pm3 < 30.0:
                continue
            e_mod = pm3 - pt.p_model_steady_w
            err_model.append(e_mod)
            for zlabel, zlo, zhi in SERVO_ZONES:
                if zlo <= pt.servo_pos < zhi:
                    servo_buckets[zlabel].append((None, e_mod))
                    break

    steady_bias_target = (sum(err_target) / len(err_target)) if err_target else None
    steady_bias_model = (sum(err_model) / len(err_model)) if err_model else None
    steady_rmse_target = _rms(err_target)
    steady_rmse_model = _rms(err_model)
    pct_5w = (100.0 * sum(1 for e in err_target if abs(e) <= 5.0) / len(err_target)) if err_target else None
    pct_10w = (100.0 * sum(1 for e in err_target if abs(e) <= 10.0) / len(err_target)) if err_target else None
    first_5min_rmse = _rms(cold_start_errs)

    # Step response metrics (evaluate steps held >= 15 s).
    step_metrics = [
        _evaluate_step(st, samples, pm_times, lag_s=lag_s, dt_s=grid_dt_s)
        for st in evts.erg_steps
        if st.hold_duration_s >= 15.0
    ]
    t5_vals = [m.t5_settle_s for m in step_metrics if m.t5_settle_s is not None]
    over_vals = [m.overshoot_w for m in step_metrics if m.overshoot_w is not None]

    # Disturbance recovery metrics (only disturbances in ERG >= 10 s away from any step).
    dist_metrics: list[DisturbanceMetric] = []
    for d in evts.disturbances:
        if not d.in_erg:
            continue
        if any(abs(d.t_s - st.t_s) < 10.0 for st in evts.erg_steps):
            continue
        dm = _evaluate_disturbance(d, samples, pm_times, lag_s=lag_s, dt_s=grid_dt_s)
        if dm is not None:
            dist_metrics.append(dm)
    rec_vals = [m.recovery_s for m in dist_metrics if m.recovery_s is not None]

    # Cross-zone bias spread across target power bands and servo zones.
    target_bands: list[ZoneBandMetric] = []
    pop_band_biases: list[float] = []
    for label, _, _ in TARGET_POWER_BANDS:
        rows = band_buckets[label]
        n = len(rows)
        if n == 0:
            continue
        e_tgts = [r[0] for r in rows]
        e_mods = [r[1] for r in rows if r[1] is not None]
        b_tgt = sum(e_tgts) / n
        b_mod = (sum(e_mods) / len(e_mods)) if e_mods else None
        target_bands.append(
            ZoneBandMetric(
                label=label,
                n_samples=n,
                duration_s=round(n * grid_dt_s, 1),
                bias_pm_target_w=round(b_tgt, 2),
                bias_pm_model_w=round(b_mod, 2) if b_mod is not None else None,
                rmse_3s_w=round(_rms(e_tgts) or 0.0, 2),
            )
        )
        if n >= 10:
            pop_band_biases.append(b_tgt)

    servo_zones: list[ZoneBandMetric] = []
    pop_servo_model_biases: list[float] = []
    for zlabel, _, _ in SERVO_ZONES:
        rows = servo_buckets[zlabel]
        n = len(rows)
        if n == 0:
            continue
        e_tgts = [r[0] for r in rows if r[0] is not None]
        e_mods = [r[1] for r in rows if r[1] is not None]
        b_tgt = (sum(e_tgts) / len(e_tgts)) if e_tgts else None
        b_mod = (sum(e_mods) / len(e_mods)) if e_mods else None
        servo_zones.append(
            ZoneBandMetric(
                label=zlabel,
                n_samples=n,
                duration_s=round(n * grid_dt_s, 1),
                bias_pm_target_w=round(b_tgt, 2) if b_tgt is not None else None,
                bias_pm_model_w=round(b_mod, 2) if b_mod is not None else None,
                rmse_3s_w=round(_rms(e_tgts) or 0.0, 2) if e_tgts else None,
            )
        )
        if n >= 10 and b_mod is not None:
            pop_servo_model_biases.append(b_mod)

    cross_zone_spread = (
        round(max(pop_band_biases) - min(pop_band_biases), 2)
        if len(pop_band_biases) >= 2
        else None
    )
    cross_servo_spread = (
        round(max(pop_servo_model_biases) - min(pop_servo_model_biases), 2)
        if len(pop_servo_model_biases) >= 2
        else None
    )

    # Servo moves/min from 0xF1 servo trace during active ERG (fallback to all active riding).
    speed_times = [t for t, _ in log.speed_samples]
    speed_vals = [v for _, v in log.speed_samples]

    def _count_servo_moves(erg_only: bool) -> tuple[int, float]:
        moves = 0
        active_s = 0.0
        prev_s: tuple[float, int] | None = None
        for t_s, ex in log.extra_samples:
            if erg_only and ex.resistance_mode != MODE_ERG:
                prev_s = None
                continue
            if speed_times:
                si = bisect.bisect_right(speed_times, t_s) - 1
                if si < 0 or speed_vals[si] < 2.0:
                    prev_s = None
                    continue
            if prev_s is not None:
                dt = t_s - prev_s[0]
                if 0.0 < dt <= 5.0:
                    active_s += dt
                    if abs(ex.servo_position - prev_s[1]) > MIN_THRESHOLD_MOVE:
                        moves += 1
            prev_s = (t_s, ex.servo_position)
        return moves, active_s

    only_erg_moves = erg_duration_s >= 30.0
    servo_moves, active_servo_s = _count_servo_moves(only_erg_moves)
    if only_erg_moves and active_servo_s < 10.0:
        servo_moves, active_servo_s = _count_servo_moves(False)

    servo_moves_per_min = (
        round(servo_moves / (active_servo_s / 60.0), 2)
        if active_servo_s >= 10.0
        else None
    )

    # Replay diagnostics summary
    final_offset = round(trace[-1].pm_offset_w, 2) if trace else None
    mean_offset = round(sum(pt.pm_offset_w for pt in trace) / len(trace), 2) if trace else None
    max_dt = round(max(pt.drum_delta_t_c for pt in trace), 2) if trace else None

    return BaselineMetrics(
        ride_name=log.meta.name,
        source_path=log.meta.source_path,
        duration_s=round(log.meta.duration_s, 1),
        erg_duration_s=round(erg_duration_s, 1),
        steady_erg_duration_s=round(steady_erg_duration_s, 1),
        n_steady_samples=len(err_target),
        magnet_type=cfg.magnet_type,
        fw_revision=log.meta.fw_revision,
        pm_paired_pct=round(pm_paired_pct, 1) if pm_paired_pct is not None else None,
        steady_bias_pm_target_w=round(steady_bias_target, 2) if steady_bias_target is not None else None,
        steady_bias_pm_model_w=round(steady_bias_model, 2) if steady_bias_model is not None else None,
        steady_rmse_3s_w=round(steady_rmse_target, 2) if steady_rmse_target is not None else None,
        steady_model_rmse_3s_w=round(steady_rmse_model, 2) if steady_rmse_model is not None else None,
        pct_within_5w=round(pct_5w, 1) if pct_5w is not None else None,
        pct_within_10w=round(pct_10w, 1) if pct_10w is not None else None,
        first_5min_rmse_3s_w=round(first_5min_rmse, 2) if first_5min_rmse is not None else None,
        n_steps=len(step_metrics),
        step_metrics=step_metrics,
        median_t5_settle_s=round(statistics.median(t5_vals), 2) if t5_vals else None,
        mean_t5_settle_s=round(sum(t5_vals) / len(t5_vals), 2) if t5_vals else None,
        median_overshoot_w=round(statistics.median(over_vals), 2) if over_vals else None,
        max_overshoot_w=round(max(over_vals), 2) if over_vals else None,
        n_disturbances=len(dist_metrics),
        disturbance_metrics=dist_metrics,
        median_recovery_s=round(statistics.median(rec_vals), 2) if rec_vals else None,
        mean_recovery_s=round(sum(rec_vals) / len(rec_vals), 2) if rec_vals else None,
        target_bands=target_bands,
        servo_zones=servo_zones,
        cross_zone_bias_spread_w=cross_zone_spread,
        cross_servo_zone_spread_w=cross_servo_spread,
        servo_moves_total=servo_moves,
        servo_moves_per_min=servo_moves_per_min,
        final_pm_offset_w=final_offset,
        mean_pm_offset_w=mean_offset,
        max_drum_delta_t_c=max_dt,
        diag_f6_count=len(log.erg_diag_f6),
        diag_f7_count=len(log.erg_diag_f7),
        n_coasts=len(evts.coasts),
        n_sprints=len(evts.sprints),
        n_standing=len(evts.standing),
    )


def aggregate_fleet_baseline(rides: Sequence[BaselineMetrics]) -> FleetBaselineSummary:
    """Aggregate Phase 20 §9 A0 baseline metrics across a fleet of rides."""
    total_dur = sum(r.duration_s for r in rides)
    total_erg = sum(r.erg_duration_s for r in rides)
    total_steady = sum(r.steady_erg_duration_s for r in rides)
    erg_rides = [r for r in rides if r.n_steady_samples > 0]
    total_n = sum(r.n_steady_samples for r in erg_rides)

    def _weighted_avg(attr: str) -> float | None:
        num = 0.0
        den = 0
        for r in erg_rides:
            val = getattr(r, attr)
            if val is not None and r.n_steady_samples > 0:
                num += val * r.n_steady_samples
                den += r.n_steady_samples
        return round(num / den, 2) if den > 0 else None

    # Weighted pooled RMSE = sqrt(sum(n_i * rmse_i^2) / sum(n_i)).
    rmse_num = sum(
        r.n_steady_samples * (r.steady_rmse_3s_w ** 2)
        for r in erg_rides
        if r.steady_rmse_3s_w is not None
    )
    rmse_den = sum(
        r.n_steady_samples for r in erg_rides if r.steady_rmse_3s_w is not None
    )
    pooled_rmse = round(math.sqrt(rmse_num / rmse_den), 2) if rmse_den > 0 else None

    cold_vals = [r.first_5min_rmse_3s_w for r in rides if r.first_5min_rmse_3s_w is not None]
    pooled_cold = (
        round(math.sqrt(sum(v * v for v in cold_vals) / len(cold_vals)), 2)
        if cold_vals
        else None
    )

    all_t5 = [
        sm.t5_settle_s
        for r in rides
        for sm in r.step_metrics
        if sm.t5_settle_s is not None
    ]
    all_over = [
        sm.overshoot_w
        for r in rides
        for sm in r.step_metrics
        if sm.overshoot_w is not None
    ]
    all_rec = [
        dm.recovery_s
        for r in rides
        for dm in r.disturbance_metrics
        if dm.recovery_s is not None
    ]

    # Pooled target-band cross-zone spread.
    band_sums: dict[str, list[float]] = {}
    band_counts: dict[str, int] = {}
    for r in rides:
        for b in r.target_bands:
            if b.bias_pm_target_w is not None and b.n_samples > 0:
                band_sums.setdefault(b.label, []).append(b.bias_pm_target_w * b.n_samples)
                band_counts[b.label] = band_counts.get(b.label, 0) + b.n_samples
    band_biases = [
        sum(band_sums[lbl]) / band_counts[lbl]
        for lbl in band_sums
        if band_counts[lbl] >= 10
    ]
    pooled_spread = (
        round(max(band_biases) - min(band_biases), 2) if len(band_biases) >= 2 else None
    )

    moves_vals = [r.servo_moves_per_min for r in rides if r.servo_moves_per_min is not None]
    mean_moves = round(sum(moves_vals) / len(moves_vals), 2) if moves_vals else None

    return FleetBaselineSummary(
        n_rides=len(rides),
        n_erg_rides=len(erg_rides),
        total_duration_s=round(total_dur, 1),
        total_erg_duration_s=round(total_erg, 1),
        total_steady_erg_duration_s=round(total_steady, 1),
        total_steady_samples=total_n,
        steady_bias_pm_target_w=_weighted_avg("steady_bias_pm_target_w"),
        steady_bias_pm_model_w=_weighted_avg("steady_bias_pm_model_w"),
        steady_rmse_3s_w=pooled_rmse,
        pct_within_5w=_weighted_avg("pct_within_5w"),
        pct_within_10w=_weighted_avg("pct_within_10w"),
        first_5min_rmse_3s_w=pooled_cold,
        n_steps=sum(r.n_steps for r in rides),
        median_t5_settle_s=round(statistics.median(all_t5), 2) if all_t5 else None,
        median_overshoot_w=round(statistics.median(all_over), 2) if all_over else None,
        n_disturbances=sum(r.n_disturbances for r in rides),
        median_recovery_s=round(statistics.median(all_rec), 2) if all_rec else None,
        cross_zone_bias_spread_w=pooled_spread,
        servo_moves_per_min=mean_moves,
    )
