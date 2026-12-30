"""Event-level power-meter reconstruction and firmware-matching sliding window averaging."""

from __future__ import annotations

import bisect
import math
from collections import deque
from dataclasses import dataclass
from typing import Sequence

from .ingest import (
    BP_PAGE_CRANK_TORQUE,
    BP_PAGE_CTF_MAIN,
    BP_PAGE_STANDARD_POWER,
    PM_PAGE_BLE_CPS,
    PM_PAGE_CSV,
    PmPacket,
)

# Firmware ant_bike_power.c / ctf_power.c constants
BP_TS_HZ = 128.0
BP_WINDOW_TOL_S = 8.0 / BP_TS_HZ  # +62.5 ms tolerance for ANT jitter
BP_MAX_STALE_S = 2.0  # 2.0 s max age since newest PM packet
BP_MAX_GAP_S = 8.0  # 8.0 s gap triggers FIFO auto-reset
BP_FIFO_CAPACITY = 64  # SPEED_EVENT_CACHE_SIZE

CTF_TS_HZ = 2000.0
CTF_WINDOW_TOL_S = 125.0 / CTF_TS_HZ  # +62.5 ms
CTF_CADENCE_TIMEOUT_TICKS = 6000  # 3.0 s


@dataclass(frozen=True)
class PmSample:
    """Reconstructed event-level power-meter sample."""

    t_s: float
    power_w: float
    cadence_rpm: float | None
    source: str
    event_delta: int = 1


@dataclass(frozen=True)
class PmWindowResult:
    """Sliding-window average matching firmware `ant_bp_avg_result_t`."""

    valid: bool
    avg_watts: float
    span_s: float
    age_s: float
    sample_count: int


def reconstruct_bp10(packets: Sequence[PmPacket]) -> list[PmSample]:
    """Reconstruct event-level power from ANT+ Bike Power page 0x10 accumulated-power deltas."""
    samples: list[PmSample] = []
    prev: PmPacket | None = None

    for pkt in packets:
        if pkt.page != BP_PAGE_STANDARD_POWER:
            continue
        if pkt.event_count is None or pkt.accum_power is None:
            continue

        if prev is None or (pkt.t_s - prev.t_s) > BP_MAX_GAP_S:
            pwr = float(pkt.instant_power_w) if pkt.instant_power_w is not None else 0.0
            samples.append(
                PmSample(
                    t_s=pkt.t_s,
                    power_w=pwr,
                    cadence_rpm=pkt.cadence_rpm,
                    source="bp_10_instant",
                    event_delta=0,
                )
            )
            prev = pkt
            continue

        d_evt = (pkt.event_count - prev.event_count) & 0xFF
        if d_evt == 0:
            pwr = float(pkt.instant_power_w) if pkt.instant_power_w is not None else 0.0
            samples.append(
                PmSample(
                    t_s=pkt.t_s,
                    power_w=pwr,
                    cadence_rpm=pkt.cadence_rpm,
                    source="bp_10_instant",
                    event_delta=0,
                )
            )
        else:
            d_pwr = (pkt.accum_power - prev.accum_power) & 0xFFFF
            avg_w = float(d_pwr) / float(d_evt)
            samples.append(
                PmSample(
                    t_s=pkt.t_s,
                    power_w=avg_w,
                    cadence_rpm=pkt.cadence_rpm,
                    source="bp_10_accum",
                    event_delta=d_evt,
                )
            )
        prev = pkt

    return samples


def reconstruct_bp12(packets: Sequence[PmPacket]) -> list[PmSample]:
    """Reconstruct event-level power and cadence from ANT+ Crank Torque page 0x12."""
    samples: list[PmSample] = []
    prev: PmPacket | None = None

    for pkt in packets:
        if pkt.page != BP_PAGE_CRANK_TORQUE:
            continue
        if (
            pkt.event_count is None
            or pkt.period_ticks is None
            or pkt.accum_torque_raw is None
        ):
            continue

        if prev is None or (pkt.t_s - prev.t_s) > BP_MAX_GAP_S:
            prev = pkt
            continue

        d_evt = (pkt.event_count - prev.event_count) & 0xFF
        d_period = (pkt.period_ticks - prev.period_ticks) & 0xFFFF
        d_torque = (pkt.accum_torque_raw - prev.accum_torque_raw) & 0xFFFF

        if d_evt == 0 or d_period == 0:
            if (pkt.t_s - prev.t_s) >= 3.0:
                samples.append(
                    PmSample(
                        t_s=pkt.t_s,
                        power_w=0.0,
                        cadence_rpm=0.0,
                        source="bp_12_torque",
                        event_delta=0,
                    )
                )
            continue

        period_s = float(d_period) / 2048.0
        # Average torque = d_torque / (32 * d_evt), omega = 2*pi*d_evt / period_s
        # => power = (2*pi / 32) * d_torque / period_s = 128*pi*d_torque / d_period
        watts = (128.0 * math.pi * float(d_torque)) / float(d_period)
        cadence = (60.0 * float(d_evt)) / period_s
        if pkt.cadence_rpm is not None and pkt.cadence_rpm > 0:
            cad_out = pkt.cadence_rpm
        else:
            cad_out = cadence

        samples.append(
            PmSample(
                t_s=pkt.t_s,
                power_w=watts,
                cadence_rpm=cad_out,
                source="bp_12_torque",
                event_delta=d_evt,
            )
        )
        prev = pkt

    return samples


def reconstruct_bp20_ctf(
    packets: Sequence[PmPacket],
    zero_offset_hz: float = 0.0,
) -> list[PmSample]:
    """Reconstruct event-level power and cadence from ANT+ CTF page 0x20 (matches ctf_power.c)."""
    samples: list[PmSample] = []
    prev: PmPacket | None = None

    for pkt in packets:
        if pkt.page != BP_PAGE_CTF_MAIN:
            continue
        if (
            pkt.event_count is None
            or pkt.ctf_slope is None
            or pkt.ctf_timestamp_2000 is None
            or pkt.ctf_torque_ticks is None
        ):
            continue

        if prev is not None:
            # Skip duplicate coasting pages where neither event_count nor timestamp advanced.
            if (
                pkt.event_count == prev.event_count
                and pkt.ctf_timestamp_2000 == prev.ctf_timestamp_2000
            ):
                continue

        if prev is None or (pkt.t_s - prev.t_s) > BP_MAX_GAP_S:
            prev = pkt
            continue

        d_evt = (pkt.event_count - prev.event_count) & 0xFF
        d_time = (pkt.ctf_timestamp_2000 - prev.ctf_timestamp_2000) & 0xFFFF
        d_ticks = (pkt.ctf_torque_ticks - prev.ctf_torque_ticks) & 0xFFFF

        if d_evt == 0:
            if d_time > CTF_CADENCE_TIMEOUT_TICKS:
                samples.append(
                    PmSample(
                        t_s=pkt.t_s,
                        power_w=0.0,
                        cadence_rpm=0.0,
                        source="bp_20_ctf",
                        event_delta=0,
                    )
                )
                prev = pkt
            continue

        if d_time == 0 or pkt.ctf_slope == 0:
            prev = pkt
            continue

        dt_s = float(d_time) * 0.0005
        cadence_period = dt_s / float(d_evt)
        cadence = 60.0 / cadence_period
        torque_freq = (float(d_ticks) / dt_s) - zero_offset_hz
        torque_nm = torque_freq / (float(pkt.ctf_slope) / 10.0)
        watts = max(0.0, torque_nm * cadence * (math.pi / 30.0))

        samples.append(
            PmSample(
                t_s=pkt.t_s,
                power_w=watts,
                cadence_rpm=cadence,
                source="bp_20_ctf",
                event_delta=d_evt,
            )
        )
        prev = pkt

    return samples


def reconstruct_ble_cps(packets: Sequence[PmPacket]) -> list[PmSample]:
    """Reconstruct event-level power and crank cadence from BLE CPS (0x2A63) notifications."""
    samples: list[PmSample] = []
    prev_crank: tuple[int, int, float] | None = None
    last_cadence: float | None = None

    for pkt in packets:
        if pkt.page != PM_PAGE_BLE_CPS or pkt.instant_power_w is None:
            continue

        cadence: float | None = None
        if pkt.ble_crank_revs is not None and pkt.ble_crank_event_time_1024 is not None:
            if prev_crank is None:
                prev_crank = (pkt.ble_crank_revs, pkt.ble_crank_event_time_1024, pkt.t_s)
            elif (pkt.t_s - prev_crank[2]) > BP_MAX_GAP_S:
                d_revs = (pkt.ble_crank_revs - prev_crank[0]) & 0xFFFF
                if d_revs == 0:
                    cadence = 0.0
                    last_cadence = 0.0
                else:
                    last_cadence = None
                prev_crank = (pkt.ble_crank_revs, pkt.ble_crank_event_time_1024, pkt.t_s)
            else:
                d_revs = (pkt.ble_crank_revs - prev_crank[0]) & 0xFFFF
                d_time = (pkt.ble_crank_event_time_1024 - prev_crank[1]) & 0xFFFF
                if d_revs > 0 and d_time > 0:
                    cadence = (60.0 * float(d_revs)) / (float(d_time) / 1024.0)
                    last_cadence = cadence
                    prev_crank = (pkt.ble_crank_revs, pkt.ble_crank_event_time_1024, pkt.t_s)
                elif (pkt.t_s - prev_crank[2]) >= 3.0:
                    cadence = 0.0
                    last_cadence = 0.0
                else:
                    cadence = last_cadence

        samples.append(
            PmSample(
                t_s=pkt.t_s,
                power_w=float(pkt.instant_power_w),
                cadence_rpm=cadence,
                source="ble_cps",
                event_delta=1,
            )
        )

    return samples


def reconstruct_pm_series(
    packets: Sequence[PmPacket],
    *,
    zero_offset_hz: float = 0.0,
) -> list[PmSample]:
    """Reconstruct the primary PM time series, preferring ANT+ 0x10 > 0x20 > 0x12 > BLE CPS > CSV."""
    has_p10 = any(p.page == BP_PAGE_STANDARD_POWER for p in packets)
    has_p20 = any(p.page == BP_PAGE_CTF_MAIN for p in packets)
    has_p12 = any(p.page == BP_PAGE_CRANK_TORQUE for p in packets)
    has_cps = any(p.page == PM_PAGE_BLE_CPS for p in packets)

    if has_p10:
        series = reconstruct_bp10(packets)
        if has_p12 and any(s.cadence_rpm is None for s in series):
            p12_samples = reconstruct_bp12(packets)
            p12_times = [s.t_s for s in p12_samples]
            if p12_times:
                filled: list[PmSample] = []
                for s in series:
                    if s.cadence_rpm is None:
                        idx = bisect.bisect_right(p12_times, s.t_s) - 1
                        if idx >= 0 and (s.t_s - p12_times[idx]) <= 2.0:
                            s = PmSample(
                                t_s=s.t_s,
                                power_w=s.power_w,
                                cadence_rpm=p12_samples[idx].cadence_rpm,
                                source=s.source,
                                event_delta=s.event_delta,
                            )
                    filled.append(s)
                series = filled
        return series

    if has_p20:
        return reconstruct_bp20_ctf(packets, zero_offset_hz=zero_offset_hz)
    if has_p12:
        return reconstruct_bp12(packets)
    if has_cps:
        return reconstruct_ble_cps(packets)

    # CSV fallback
    return [
        PmSample(
            t_s=p.t_s,
            power_w=float(p.instant_power_w),
            cadence_rpm=p.cadence_rpm,
            source="csv",
            event_delta=1,
        )
        for p in packets
        if p.page == PM_PAGE_CSV and p.instant_power_w is not None
    ]


@dataclass(frozen=True)
class _Bp10Entry:
    t_s: float
    event_count: int
    accum_power: int
    instant_power_w: float


@dataclass(frozen=True)
class _GenericEntry:
    t_s: float
    power_w: float


class PmPowerWindow:
    """Sliding-window PM averager matching firmware `ant_bp_avg_power_window` semantics.

    Supports exact ANT+ 0x10 accumulated-power windowing (with uint8/uint16 rollover,
    8 s RF dropout auto-reset, 2 s staleness rejection, and +62.5 ms jitter tolerance),
    as well as a generic fallback mode for BLE CPS / CSV / reconstructed samples.
    """

    def __init__(self, capacity: int = BP_FIFO_CAPACITY) -> None:
        self._capacity = capacity
        self._bp10: deque[_Bp10Entry] = deque(maxlen=capacity)
        self._generic: deque[_GenericEntry] = deque(maxlen=capacity)
        self._mode: str = "bp10"

    def reset(self) -> None:
        self._bp10.clear()
        self._generic.clear()

    @property
    def sample_count(self) -> int:
        return len(self._bp10) if self._mode == "bp10" else len(self._generic)

    def push_bp10(
        self,
        t_s: float,
        event_count: int,
        accum_power: int,
        instant_power_w: float,
    ) -> None:
        self._mode = "bp10"
        if self._bp10 and (t_s - self._bp10[-1].t_s) > BP_MAX_GAP_S:
            self._bp10.clear()
        self._bp10.append(
            _Bp10Entry(
                t_s=t_s,
                event_count=event_count & 0xFF,
                accum_power=accum_power & 0xFFFF,
                instant_power_w=float(instant_power_w),
            )
        )

    def push_sample(self, t_s: float, power_w: float) -> None:
        self._mode = "generic"
        if self._generic and (t_s - self._generic[-1].t_s) > BP_MAX_GAP_S:
            self._generic.clear()
        self._generic.append(_GenericEntry(t_s=t_s, power_w=float(power_w)))

    def query(self, now_s: float, seconds: float) -> PmWindowResult:
        if seconds <= 0.0:
            return PmWindowResult(False, 0.0, 0.0, 0.0, 0)

        if self._mode == "bp10":
            return self._query_bp10(now_s, seconds)
        return self._query_generic(now_s, seconds)

    def _query_bp10(self, now_s: float, seconds: float) -> PmWindowResult:
        count = len(self._bp10)
        if count < 2:
            return PmWindowResult(False, 0.0, 0.0, 0.0, count)

        current = self._bp10[-1]
        age_s = now_s - current.t_s
        if age_s < 0.0:
            age_s = 0.0
        if age_s > BP_MAX_STALE_S:
            return PmWindowResult(False, 0.0, 0.0, age_s, count)

        clamped_sec = min(float(seconds), 10.0)
        max_dt = clamped_sec + BP_WINDOW_TOL_S
        fallback_max_dt = clamped_sec + 1.0

        best: _Bp10Entry | None = None
        best_dt = 0.0

        # Scan backward from newest (i = 1 .. count - 1), matching ant_bike_power.c.
        for i in range(1, count):
            cand = self._bp10[-1 - i]
            dt = current.t_s - cand.t_s
            if dt <= max_dt:
                if dt >= best_dt:
                    best_dt = dt
                    best = cand
            elif i == 1 and dt <= fallback_max_dt:
                best_dt = dt
                best = cand
            else:
                break

        if best is None or best_dt <= 0.0:
            return PmWindowResult(False, 0.0, 0.0, age_s, count)

        d_evt = (current.event_count - best.event_count) & 0xFF
        if d_evt == 0:
            avg_watts = current.instant_power_w
        else:
            d_pwr = (current.accum_power - best.accum_power) & 0xFFFF
            avg_watts = float(d_pwr) / float(d_evt)

        return PmWindowResult(
            valid=True,
            avg_watts=avg_watts,
            span_s=best_dt,
            age_s=age_s,
            sample_count=count,
        )

    def _query_generic(self, now_s: float, seconds: float) -> PmWindowResult:
        count = len(self._generic)
        if count < 2:
            return PmWindowResult(False, 0.0, 0.0, 0.0, count)

        current = self._generic[-1]
        age_s = max(0.0, now_s - current.t_s)
        if age_s > BP_MAX_STALE_S:
            return PmWindowResult(False, 0.0, 0.0, age_s, count)

        clamped_sec = min(float(seconds), 10.0)
        cutoff = current.t_s - (clamped_sec + BP_WINDOW_TOL_S)
        vals: list[float] = []
        oldest_t = current.t_s
        for entry in reversed(self._generic):
            if entry.t_s >= cutoff:
                vals.append(entry.power_w)
                oldest_t = entry.t_s
            else:
                break

        span_s = current.t_s - oldest_t
        if len(vals) < 2 or span_s <= 0.0:
            return PmWindowResult(False, 0.0, 0.0, age_s, count)

        return PmWindowResult(
            valid=True,
            avg_watts=sum(vals) / len(vals),
            span_s=span_s,
            age_s=age_s,
            sample_count=len(vals),
        )


def sliding_pm_mean(
    samples: Sequence[PmSample],
    t_query: float,
    *,
    window_s: float = 3.0,
    max_stale_s: float = 2.0,
    times: Sequence[float] | None = None,
) -> float | None:
    """Compute mean PM watts over `[t_query - window_s, t_query]` with staleness guard."""
    if not samples:
        return None
    ts = times if times is not None else [s.t_s for s in samples]
    hi = bisect.bisect_right(ts, t_query)
    if hi == 0:
        return None
    if (t_query - ts[hi - 1]) > max_stale_s:
        return None
    lo = bisect.bisect_left(ts, t_query - window_s, 0, hi)
    if lo >= hi:
        return None
    total = 0.0
    for i in range(lo, hi):
        total += samples[i].power_w
    return total / float(hi - lo)
