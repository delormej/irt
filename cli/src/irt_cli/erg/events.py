"""Event and segment detection for ERG rides (steps, cadence changes, shifts, coasts, sprints, standing, steady)."""

from __future__ import annotations

import bisect
import statistics
from dataclasses import dataclass, field
from typing import Any, Sequence

from .ingest import RideLog
from .pm import PmSample, reconstruct_pm_series, sliding_pm_mean
from .replay import MODE_ERG

DEFAULT_STEP_MIN_WATTS = 15.0
DEFAULT_STEP_MERGE_S = 5.0
DEFAULT_SETTLE_MARGIN_S = 15.0
DEFAULT_STEADY_MIN_DURATION_S = 10.0


@dataclass(frozen=True)
class ErgStepEvent:
    """Detected ERG target power step (|Δtarget| >= threshold)."""

    t_s: float
    from_target_w: float
    to_target_w: float
    delta_w: float
    end_t_s: float

    @property
    def hold_duration_s(self) -> float:
        return max(0.0, self.end_t_s - self.t_s)


@dataclass(frozen=True)
class DisturbanceEvent:
    """Detected cadence change or gear shift disturbance."""

    t_s: float
    kind: str  # "cadence_change" | "gear_shift"
    magnitude: float
    target_w: float | None = None
    in_erg: bool = False
    source: str = "detected"  # "marker" | "detected"
    details: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class CoastSegment:
    """Detected coasting / freewheeling segment."""

    t_start: float
    t_end: float
    v_start_mps: float
    v_end_mps: float

    @property
    def duration_s(self) -> float:
        return max(0.0, self.t_end - self.t_start)


@dataclass(frozen=True)
class SprintSegment:
    """Detected sprint / high-power surge segment."""

    t_start: float
    t_end: float
    peak_power_w: float
    max_accel_mps2: float

    @property
    def duration_s(self) -> float:
        return max(0.0, self.t_end - self.t_start)


@dataclass(frozen=True)
class StandingSegment:
    """Detected standing-pedaling segment (from markers, 0xF7 flag, or cadence/power heuristic)."""

    t_start: float
    t_end: float
    source: str  # "marker" | "diag_f7" | "heuristic"

    @property
    def duration_s(self) -> float:
        return max(0.0, self.t_end - self.t_start)


@dataclass(frozen=True)
class SteadyInterval:
    """Contiguous settled ERG steady-state interval."""

    t_start: float
    t_end: float
    target_w: float
    mode: int
    mean_speed_mps: float
    mean_servo: float
    mean_pm_w: float
    mean_cadence_rpm: float | None

    @property
    def duration_s(self) -> float:
        return max(0.0, self.t_end - self.t_start)


@dataclass
class RideEvents:
    """Collection of all detected events and intervals in a ride."""

    erg_steps: list[ErgStepEvent] = field(default_factory=list)
    disturbances: list[DisturbanceEvent] = field(default_factory=list)
    coasts: list[CoastSegment] = field(default_factory=list)
    sprints: list[SprintSegment] = field(default_factory=list)
    standing: list[StandingSegment] = field(default_factory=list)
    steady_intervals: list[SteadyInterval] = field(default_factory=list)


def _interp_speed(speed_times: Sequence[float], speed_vals: Sequence[float], t: float) -> float | None:
    if not speed_times:
        return None
    idx = bisect.bisect_right(speed_times, t)
    if idx == 0:
        return speed_vals[0] if (speed_times[0] - t) <= 2.0 else None
    if idx >= len(speed_times):
        return speed_vals[-1] if (t - speed_times[-1]) <= 4.0 else None
    t0, v0 = speed_times[idx - 1], speed_vals[idx - 1]
    t1, v1 = speed_times[idx], speed_vals[idx]
    if (t1 - t0) > 6.0:
        return None
    if t1 <= t0:
        return v0
    frac = (t - t0) / (t1 - t0)
    return v0 + frac * (v1 - v0)


def _sliding_cadence(
    pm_samples: Sequence[PmSample],
    pm_times: Sequence[float],
    t: float,
    window_s: float = 2.0,
) -> float | None:
    if not pm_times:
        return None
    hi = bisect.bisect_right(pm_times, t)
    if hi == 0 or (t - pm_times[hi - 1]) > 2.5:
        return None
    lo = bisect.bisect_left(pm_times, t - window_s, 0, hi)
    vals = [pm_samples[i].cadence_rpm for i in range(lo, hi) if pm_samples[i].cadence_rpm is not None]
    if not vals:
        return None
    return sum(vals) / len(vals)


def _detect_erg_steps(
    log: RideLog,
    *,
    min_step_w: float = DEFAULT_STEP_MIN_WATTS,
    merge_window_s: float = DEFAULT_STEP_MERGE_S,
) -> tuple[list[ErgStepEvent], list[float]]:
    """Detect ERG target changes and return (step_events, all_erg_boundary_times)."""
    if not log.extra_samples:
        return [], []

    # Collect raw mode/target transitions from 0xF1.
    transitions: list[tuple[float, int, float]] = []
    prev_mode: int | None = None
    prev_tgt: float | None = None
    for t_s, info in log.extra_samples:
        m = info.resistance_mode
        tgt = float(info.target) if m == MODE_ERG else 0.0
        if m != prev_mode or (m == MODE_ERG and tgt != prev_tgt):
            transitions.append((t_s, m, tgt))
            prev_mode = m
            prev_tgt = tgt

    # Refine step timing slightly if an explicit 0x31 command occurred just before 0xF1 saw it.
    boundary_times = [t for t, _, _ in transitions]
    t_end_ride = max(
        log.meta.duration_s,
        log.extra_samples[-1][0],
        log.speed_samples[-1][0] if log.speed_samples else 0.0,
    )

    # Collapse rapid consecutive ERG target changes (e.g. button clicks within merge_window_s).
    raw_steps: list[tuple[float, float, float, float]] = []
    i = 1
    while i < len(transitions):
        t_i, mode_i, tgt_i = transitions[i]
        _, mode_prev, tgt_prev = transitions[i - 1]
        if mode_prev == MODE_ERG and mode_i == MODE_ERG and tgt_prev > 0 and tgt_i > 0:
            from_w = tgt_prev
            to_w = tgt_i
            step_t = t_i
            j = i + 1
            while (
                j < len(transitions)
                and transitions[j][1] == MODE_ERG
                and transitions[j][2] > 0
                and (transitions[j][0] - step_t) <= merge_window_s
            ):
                step_t = transitions[j][0]
                to_w = transitions[j][2]
                j += 1
            end_t = transitions[j][0] if j < len(transitions) else t_end_ride
            delta = to_w - from_w
            if abs(delta) >= min_step_w:
                raw_steps.append((step_t, from_w, to_w, end_t))
            i = j
            continue
        i += 1

    steps = [
        ErgStepEvent(
            t_s=t_s,
            from_target_w=from_w,
            to_target_w=to_w,
            delta_w=to_w - from_w,
            end_t_s=end_t,
        )
        for t_s, from_w, to_w, end_t in raw_steps
    ]
    return steps, boundary_times


def _in_any_span(t: float, spans: Sequence[tuple[float, float]]) -> bool:
    for a, b in spans:
        if a <= t <= b:
            return True
    return False


def _overlaps_any(
    t_a: float,
    t_b: float,
    spans: Sequence[tuple[float, float]],
) -> bool:
    """Return True if `[t_a, t_b]` overlaps any span in `spans`."""
    for ex_a, ex_b in spans:
        if ex_b > ex_a and ex_b > t_a and ex_a < t_b:
            return True
    return False


def _subtract_spans(
    interval: tuple[float, float],
    exclusions: Sequence[tuple[float, float]],
) -> list[tuple[float, float]]:
    """Subtract a list of exclusion intervals from `[a, b]`."""
    pieces = [interval]
    for ex_a, ex_b in exclusions:
        if ex_b <= ex_a:
            continue
        next_pieces: list[tuple[float, float]] = []
        for a, b in pieces:
            if ex_b <= a or ex_a >= b:
                next_pieces.append((a, b))
            else:
                if a < ex_a:
                    next_pieces.append((a, ex_a))
                if ex_b < b:
                    next_pieces.append((ex_b, b))
        pieces = next_pieces
    return [(a, b) for a, b in pieces if (b - a) > 1e-6]


def detect_standing_segments(
    log: RideLog,
    grid_t: Sequence[float] = (),
    grid_cad: Sequence[float | None] = (),
    grid_pm3: Sequence[float | None] = (),
    *,
    t_end: float | None = None,
    grid_dt_s: float = 0.5,
) -> list[StandingSegment]:
    """Detect standing segments from `standing_validation`, markers, `0xF7`, and heuristic.

    Confirmed `standing_validation` (`verdict == "confirmed_no_tap"`) intervals are added;
    rejected intervals (`verdict == "rejected_not_standing"`) are subtracted/excluded from
    all detected standing segments.
    """
    end_bound = t_end if t_end is not None else (grid_t[-1] if grid_t else log.meta.duration_s)
    standing: list[StandingSegment] = []

    rejected_spans: list[tuple[float, float]] = []
    for sv in log.standing_validations:
        if sv.start_t_s is None or sv.end_t_s is None or sv.end_t_s <= sv.start_t_s:
            continue
        verdict = sv.verdict.strip().lower()
        if verdict == "rejected_not_standing":
            rejected_spans.append((sv.start_t_s, sv.end_t_s))
        elif verdict == "confirmed_no_tap":
            standing.append(StandingSegment(sv.start_t_s, sv.end_t_s, "standing_validation"))

    def _add_filtered(t_a: float, t_b: float, src: str) -> None:
        if t_b <= t_a:
            return
        if src in ("diag_f7", "heuristic"):
            # PWA stays suppressed until the episode drops below release, so a
            # rejected_not_standing validation suppresses the entire overlapping episode.
            if _overlaps_any(t_a, t_b, rejected_spans):
                return
            standing.append(StandingSegment(t_a, t_b, src))
            return
        for a, b in _subtract_spans((t_a, t_b), rejected_spans):
            standing.append(StandingSegment(a, b, src))

    stand_start: float | None = None
    for m in log.markers:
        lbl = m.label.strip().lower()
        if lbl == "standing" and stand_start is None:
            stand_start = m.t_s
        elif lbl in ("seated", "seated_grind") and stand_start is not None:
            _add_filtered(stand_start, m.t_s, "marker")
            stand_start = None
    if stand_start is not None and end_bound > stand_start:
        _add_filtered(stand_start, min(end_bound, stand_start + 60.0), "marker")

    # From 0xF7 standing_freeze flag if present.
    f7_start: float | None = None
    f7_last: float | None = None
    for t_s, f7 in log.erg_diag_f7:
        if f7.standing_freeze:
            if f7_start is None:
                f7_start = t_s
            f7_last = t_s
        elif f7_start is not None and f7_last is not None:
            _add_filtered(f7_start, f7_last, "diag_f7")
            f7_start = None
            f7_last = None
    if f7_start is not None and f7_last is not None:
        _add_filtered(f7_start, f7_last, "diag_f7")

    # Heuristic standing detection when no markers/validation/F7 flagged that region:
    # cadence drops >= 12 rpm below local 30 s median to <= 72 rpm while power >= 180 W for >= 4 s.
    n_grid = len(grid_t)
    if n_grid > 0 and len(grid_cad) == n_grid and len(grid_pm3) == n_grid:
        skip_spans = [(s.t_start, s.t_end) for s in standing]
        win_30 = max(4, int(round(30.0 / grid_dt_s)))
        k = 0
        while k < n_grid:
            c = grid_cad[k]
            p = grid_pm3[k]
            if (
                c is not None
                and p is not None
                and 35.0 <= c <= 72.0
                and p >= 180.0
                and not _in_any_span(grid_t[k], skip_spans)
            ):
                lo = max(0, k - win_30)
                hist_c = [
                    grid_cad[i]
                    for i in range(lo, k)
                    if grid_cad[i] is not None and grid_cad[i] >= 50.0
                ]
                if len(hist_c) >= 6 and (statistics.median(hist_c) - c) >= 12.0:
                    j = k + 1
                    while j < n_grid:
                        cj, pj = grid_cad[j], grid_pm3[j]
                        if (
                            cj is not None
                            and pj is not None
                            and 35.0 <= cj <= 74.0
                            and pj >= 160.0
                            and not _in_any_span(grid_t[j], skip_spans)
                        ):
                            j += 1
                        else:
                            break
                    if (grid_t[j - 1] - grid_t[k]) >= 4.0:
                        _add_filtered(grid_t[k], grid_t[j - 1], "heuristic")
                    k = j
                    continue
            k += 1

    standing.sort(key=lambda s: s.t_start)
    return standing


def detect_ride_events(
    log: RideLog,
    pm_samples: Sequence[PmSample] | None = None,
    *,
    min_step_w: float = DEFAULT_STEP_MIN_WATTS,
    settle_margin_s: float = DEFAULT_SETTLE_MARGIN_S,
    min_steady_s: float = DEFAULT_STEADY_MIN_DURATION_S,
    grid_dt_s: float = 0.5,
) -> RideEvents:
    """Detect ERG steps, cadence changes, gear shifts, coasts, sprints, standing, and steady intervals."""
    samples = list(pm_samples) if pm_samples is not None else reconstruct_pm_series(
        log.pm_packets, zero_offset_hz=log.meta.ctf_zero_offset_hz
    )
    pm_times = [s.t_s for s in samples]
    speed_times = [t for t, _ in log.speed_samples]
    speed_vals = [v for _, v in log.speed_samples]
    extra_times = [t for t, _ in log.extra_samples]

    erg_steps, erg_boundaries = _detect_erg_steps(log, min_step_w=min_step_w)

    # Determine timeline span.
    all_t: list[float] = []
    if speed_times:
        all_t.extend([speed_times[0], speed_times[-1]])
    if extra_times:
        all_t.extend([extra_times[0], extra_times[-1]])
    if pm_times:
        all_t.extend([pm_times[0], pm_times[-1]])
    if not all_t:
        return RideEvents(erg_steps=erg_steps)

    t_start = min(all_t)
    t_end = max(all_t)
    n_grid = int((t_end - t_start) / grid_dt_s) + 1
    if n_grid < 2:
        return RideEvents(erg_steps=erg_steps)

    grid_t: list[float] = []
    grid_v: list[float | None] = []
    grid_a: list[float] = []
    grid_pm1: list[float | None] = []
    grid_pm3: list[float | None] = []
    grid_cad: list[float | None] = []
    grid_mode: list[int | None] = []
    grid_tgt: list[float | None] = []
    grid_srv: list[int | None] = []

    for k in range(n_grid):
        t = t_start + k * grid_dt_s
        grid_t.append(t)
        v = _interp_speed(speed_times, speed_vals, t)
        grid_v.append(v)
        grid_pm1.append(sliding_pm_mean(samples, t, window_s=1.0, max_stale_s=2.0, times=pm_times))
        grid_pm3.append(sliding_pm_mean(samples, t, window_s=3.0, max_stale_s=2.0, times=pm_times))
        grid_cad.append(_sliding_cadence(samples, pm_times, t, window_s=2.0))

        ex_i = bisect.bisect_right(extra_times, t) - 1
        if ex_i >= 0 and (t - extra_times[ex_i]) <= 6.0:
            ex = log.extra_samples[ex_i][1]
            grid_mode.append(ex.resistance_mode)
            grid_tgt.append(float(ex.target) if ex.resistance_mode == MODE_ERG else None)
            grid_srv.append(ex.servo_position)
        else:
            grid_mode.append(None)
            grid_tgt.append(None)
            grid_srv.append(None)

    # Acceleration over +/- 1 s centered difference.
    span_idx = max(1, int(round(1.0 / grid_dt_s)))
    for k in range(n_grid):
        lo = max(0, k - span_idx)
        hi = min(n_grid - 1, k + span_idx)
        v_lo, v_hi = grid_v[lo], grid_v[hi]
        dt = grid_t[hi] - grid_t[lo]
        if v_lo is not None and v_hi is not None and dt > 0.1:
            grid_a.append((v_hi - v_lo) / dt)
        else:
            grid_a.append(0.0)

    def _mode_tgt_at(t: float) -> tuple[bool, float | None]:
        ex_i = bisect.bisect_right(extra_times, t) - 1
        if ex_i >= 0 and (t - extra_times[ex_i]) <= 6.0:
            ex = log.extra_samples[ex_i][1]
            if ex.resistance_mode == MODE_ERG and ex.target > 0:
                return True, float(ex.target)
        return False, None

    # 1. Coast segments: speed >= 2.0 m/s and (pm < 25 W or cadence < 20 rpm) for >= 3.0 s.
    coasts: list[CoastSegment] = []
    k = 0
    while k < n_grid:
        v = grid_v[k]
        p = grid_pm1[k]
        c = grid_cad[k]
        is_coast = (
            v is not None
            and v >= 2.0
            and ((p is not None and p < 25.0) or (c is not None and c < 20.0))
        )
        if not is_coast:
            k += 1
            continue
        j = k + 1
        while j < n_grid:
            vj, pj, cj = grid_v[j], grid_pm1[j], grid_cad[j]
            if (
                vj is not None
                and vj >= 1.0
                and ((pj is not None and pj < 25.0) or (cj is not None and cj < 20.0))
            ):
                j += 1
            else:
                break
        if (grid_t[j - 1] - grid_t[k]) >= 3.0 and grid_v[k] is not None and grid_v[j - 1] is not None:
            coasts.append(
                CoastSegment(
                    t_start=grid_t[k],
                    t_end=grid_t[j - 1],
                    v_start_mps=grid_v[k] or 0.0,
                    v_end_mps=grid_v[j - 1] or 0.0,
                )
            )
        k = j

    # 2. Sprint segments: high power or high accel surge for >= 2.0 s.
    sprints: list[SprintSegment] = []
    k = 0
    while k < n_grid:
        p = grid_pm1[k]
        tgt = grid_tgt[k]
        thresh = max(350.0, 1.5 * tgt) if (tgt is not None and tgt > 0) else 400.0
        is_sprint = p is not None and (p >= thresh or (grid_a[k] >= 0.8 and p >= 250.0))
        if not is_sprint:
            k += 1
            continue
        j = k + 1
        peak_p = p or 0.0
        max_a = grid_a[k]
        while j < n_grid:
            pj = grid_pm1[j]
            tgtj = grid_tgt[j]
            thj = max(350.0, 1.5 * tgtj) if (tgtj is not None and tgtj > 0) else 400.0
            if pj is not None and (pj >= thj or (grid_a[j] >= 0.8 and pj >= 250.0)):
                peak_p = max(peak_p, pj)
                max_a = max(max_a, grid_a[j])
                j += 1
            else:
                break
        if (grid_t[j - 1] - grid_t[k]) >= 2.0:
            sprints.append(
                SprintSegment(
                    t_start=grid_t[k],
                    t_end=grid_t[j - 1],
                    peak_power_w=peak_p,
                    max_accel_mps2=max_a,
                )
            )
        k = j

    # 3. Standing segments (standing_validation + markers + 0xF7 + heuristic, excluding rejected).
    standing = detect_standing_segments(
        log, grid_t, grid_cad, grid_pm3, t_end=t_end, grid_dt_s=grid_dt_s
    )

    # 4. Disturbances: gear shifts (markers + speed/cadence ratio jumps) and cadence changes.
    disturbances: list[DisturbanceEvent] = []
    shift_times: list[float] = []
    for m in log.markers:
        lbl = m.label.strip().lower()
        if lbl in ("shift_event", "shift", "gear_shift"):
            in_erg, tgt = _mode_tgt_at(m.t_s)
            mag = float(m.details.get("gear_ratio") or 0.0)
            disturbances.append(
                DisturbanceEvent(
                    t_s=m.t_s,
                    kind="gear_shift",
                    magnitude=mag,
                    target_w=tgt,
                    in_erg=in_erg,
                    source="marker",
                    details=dict(m.details),
                )
            )
            shift_times.append(m.t_s)
        elif lbl in ("cadence_change", "cadence"):
            in_erg, tgt = _mode_tgt_at(m.t_s)
            disturbances.append(
                DisturbanceEvent(
                    t_s=m.t_s,
                    kind="cadence_change",
                    magnitude=float(m.details.get("delta_rpm") or 0.0),
                    target_w=tgt,
                    in_erg=in_erg,
                    source="marker",
                    details=dict(m.details),
                )
            )

    # Implicit gear-shift detection from development = speed_mps / (cadence_rpm / 60).
    w3 = max(2, int(round(3.0 / grid_dt_s)))
    last_det_shift = -1e9
    for k in range(w3, n_grid - w3):
        t = grid_t[k]
        if (t - last_det_shift) < 8.0:
            continue
        if any(abs(t - st) < 8.0 for st in shift_times):
            continue
        pre_devs = [
            grid_v[i] / (grid_cad[i] / 60.0)
            for i in range(k - w3, k)
            if grid_v[i] is not None and grid_v[i] >= 3.5 and grid_cad[i] is not None and grid_cad[i] >= 45.0
        ]
        post_devs = [
            grid_v[i] / (grid_cad[i] / 60.0)
            for i in range(k + 1, min(n_grid, k + 1 + w3))
            if grid_v[i] is not None and grid_v[i] >= 3.5 and grid_cad[i] is not None and grid_cad[i] >= 45.0
        ]
        if len(pre_devs) >= w3 - 1 and len(post_devs) >= w3 - 1:
            d_pre = sum(pre_devs) / len(pre_devs)
            d_post = sum(post_devs) / len(post_devs)
            if d_pre > 0.5 and abs(d_post - d_pre) / d_pre >= 0.08:
                in_erg, tgt = _mode_tgt_at(t)
                disturbances.append(
                    DisturbanceEvent(
                        t_s=t,
                        kind="gear_shift",
                        magnitude=round((d_post - d_pre) / d_pre, 3),
                        target_w=tgt,
                        in_erg=in_erg,
                        source="detected",
                        details={"dev_pre_m": round(d_pre, 3), "dev_post_m": round(d_post, 3)},
                    )
                )
                shift_times.append(t)
                last_det_shift = t

    # Implicit cadence changes during constant ERG target (delta >= 8 rpm between 5 s pre/post).
    w5 = max(4, int(round(5.0 / grid_dt_s)))
    last_cad_evt = -1e9
    for k in range(w5, n_grid - w5):
        t = grid_t[k]
        if (t - last_cad_evt) < 10.0:
            continue
        if any(abs(t - st) < 8.0 for st in shift_times):
            continue
        if grid_mode[k] != MODE_ERG or grid_tgt[k] is None or grid_tgt[k] < 50.0:
            continue
        # Ensure target is constant across the window.
        tgt_now = grid_tgt[k]
        if any(grid_tgt[i] != tgt_now for i in range(k - w5, k + w5)):
            continue
        pre_c = [grid_cad[i] for i in range(k - w5, k) if grid_cad[i] is not None and grid_cad[i] >= 45.0]
        post_c = [grid_cad[i] for i in range(k + 1, k + 1 + w5) if grid_cad[i] is not None and grid_cad[i] >= 45.0]
        if len(pre_c) >= w5 - 1 and len(post_c) >= w5 - 1:
            c_pre = sum(pre_c) / len(pre_c)
            c_post = sum(post_c) / len(post_c)
            delta_c = c_post - c_pre
            if abs(delta_c) >= 8.0:
                disturbances.append(
                    DisturbanceEvent(
                        t_s=t,
                        kind="cadence_change",
                        magnitude=round(delta_c, 1),
                        target_w=tgt_now,
                        in_erg=True,
                        source="detected",
                        details={"cadence_pre_rpm": round(c_pre, 1), "cadence_post_rpm": round(c_post, 1)},
                    )
                )
                last_cad_evt = t

    disturbances.sort(key=lambda d: d.t_s)

    # 5. Settled ERG steady-state intervals.
    # Pad coast/sprint/standing exclusion spans slightly so the 3 s trailing PM window
    # does not bleed transient spikes/dropouts into settled steady-state metrics.
    excl_spans = (
        [(c.t_start - 1.0, c.t_end + 3.5) for c in coasts]
        + [(s.t_start - 1.0, s.t_end + 3.5) for s in sprints]
        + [(st.t_start - 1.0, st.t_end + 3.5) for st in standing]
    )

    def _is_settled_erg(idx: int) -> bool:
        if grid_mode[idx] != MODE_ERG:
            return False
        tgt = grid_tgt[idx]
        v = grid_v[idx]
        p = grid_pm3[idx]
        if tgt is None or tgt < 50.0 or v is None or v < 3.5 or p is None or p < 30.0:
            return False
        t = grid_t[idx]
        if _in_any_span(t, excl_spans):
            return False
        # Must be >= settle_margin_s after the most recent ERG boundary / target change.
        bi = bisect.bisect_right(erg_boundaries, t) - 1
        if bi >= 0 and (t - erg_boundaries[bi]) < settle_margin_s:
            return False
        return True

    steady_intervals: list[SteadyInterval] = []
    k = 0
    while k < n_grid:
        if not _is_settled_erg(k):
            k += 1
            continue
        tgt0 = grid_tgt[k]
        j = k + 1
        while j < n_grid and _is_settled_erg(j) and grid_tgt[j] == tgt0:
            j += 1
        if (grid_t[j - 1] - grid_t[k]) >= min_steady_s and tgt0 is not None:
            vs = [grid_v[i] for i in range(k, j) if grid_v[i] is not None]
            srvs = [float(grid_srv[i]) for i in range(k, j) if grid_srv[i] is not None]
            pms = [grid_pm3[i] for i in range(k, j) if grid_pm3[i] is not None]
            cads = [grid_cad[i] for i in range(k, j) if grid_cad[i] is not None]
            steady_intervals.append(
                SteadyInterval(
                    t_start=grid_t[k],
                    t_end=grid_t[j - 1],
                    target_w=tgt0,
                    mode=MODE_ERG,
                    mean_speed_mps=sum(vs) / len(vs) if vs else 0.0,
                    mean_servo=sum(srvs) / len(srvs) if srvs else 2000.0,
                    mean_pm_w=sum(pms) / len(pms) if pms else 0.0,
                    mean_cadence_rpm=(sum(cads) / len(cads)) if cads else None,
                )
            )
        k = j

    return RideEvents(
        erg_steps=erg_steps,
        disturbances=disturbances,
        coasts=coasts,
        sprints=sprints,
        standing=standing,
        steady_intervals=steady_intervals,
    )
