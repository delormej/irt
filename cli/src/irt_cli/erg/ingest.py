"""Unified offline log ingestion for ANT+ JSONL, BLE JSONL, and Calibration Lab CSV."""

from __future__ import annotations

import csv
import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Sequence

from ..protocol import (
    PAGE_GENERAL_FE_DATA,
    PAGE_IRT_DIAGNOSTICS,
    PAGE_IRT_ERG_ACTUATION,
    PAGE_IRT_ERG_DIAG,
    PAGE_IRT_EXTRA_INFO,
    PAGE_IRT_MAG_CAL,
    PAGE_IRT_RAW_ACCEL,
    PAGE_IRT_RAW_TICKS,
    PAGE_IRT_SETTINGS,
    PAGE_IRT_SETTINGS_POWER_ADJUST,
    PAGE_PRODUCT_INFO,
    PAGE_SPECIFIC_TRAINER_DATA,
    PAGE_TARGET_POWER,
    PAGE_TRAINER_TORQUE,
    IrtErgActuation,
    IrtErgDiag,
    IrtExtraInfo,
    IrtRawAccelF9,
    IrtRawTicksF8,
    decode_general_fe_data,
    decode_irt_erg_actuation,
    decode_irt_erg_diag,
    decode_irt_extra_info,
    decode_irt_mag_cal,
    decode_irt_raw_accel_f9,
    decode_irt_raw_ticks_f8,
    decode_irt_settings,
    decode_product_info,
    decode_specific_trainer_data,
    decode_target_power,
    decode_trainer_torque,
)

# Default physics constants when not present in log metadata (v2.9.6 nominal).
DEFAULT_CA_DRAG = 0.015728
DEFAULT_CA_RR = 15.018
DEFAULT_MIN_ADJUST_SPEED_MPS = 4.1

# BLE service / characteristic identifiers (normalized lowercase without hyphens / 0x prefix).
_BLE_FTMS_IBD_CHAR = "2ad2"
_BLE_FTMS_CTRL_CHAR = "2ad9"
_BLE_FTMS_STATUS_CHAR = "2ada"
_BLE_CPS_MEAS_CHAR = "2a63"
_BLE_ADMIN_NOTIFY_CHAR = "e8990003efd141bf408ce54bbbc844c4"
_BLE_ADMIN_WRITE_CHAR = "e8990002efd141bf408ce54bbbc844c4"

# ANT+ Bike Power pages
BP_PAGE_CALIBRATION = 0x01
BP_PAGE_STANDARD_POWER = 0x10
BP_PAGE_CRANK_TORQUE = 0x12
BP_PAGE_CTF_MAIN = 0x20

# Synthetic page identifiers for non-ANT sources in PmPacket
PM_PAGE_BLE_CPS = 0x2A63
PM_PAGE_CSV = 0x0000


@dataclass
class SessionMeta:
    """Session-level hardware, calibration, and controller configuration."""

    name: str
    source_path: str
    format: str  # "ant_jsonl" | "ble_jsonl" | "cal_csv"
    started_at: str | None = None
    started_ms: int | None = None
    duration_s: float = 0.0
    transport: str | None = None
    fw_revision: str | None = None
    trainer_id: int | None = None
    pm_id: int | None = None
    ca_drag: float = DEFAULT_CA_DRAG
    ca_rr: float = DEFAULT_CA_RR
    servo_offset: int = 0
    settings_flags: int | None = None
    magnet_type: str = "large"
    magnet_type_known: bool = False
    gap_offset: int = 0
    k_gap: float = 1.0
    initial_drum_delta_t_c: float = 0.0
    adjust_seconds: int = 3
    average_seconds: int = 3
    servo_smoothing_steps: int = 4
    min_adjust_speed_mps: float = DEFAULT_MIN_ADJUST_SPEED_MPS
    ctf_zero_offset_hz: float = 0.0
    raw_meta: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class RideEvent:
    """Single decoded row in the unified chronological event table."""

    t_s: float
    ts_ms: int | None
    src: str
    kind: str
    direction: str
    page: int | None
    fields: dict[str, Any]


@dataclass(frozen=True)
class PmPacket:
    """Decoded power-meter packet from ANT+ (0x10/0x12/0x20), BLE CPS, or CSV."""

    t_s: float
    page: int
    event_count: int | None = None
    accum_power: int | None = None
    instant_power_w: float | None = None
    cadence_rpm: float | None = None
    pedal_power_raw: int | None = None
    crank_ticks: int | None = None
    period_ticks: int | None = None
    accum_torque_raw: int | None = None
    ctf_slope: int | None = None
    ctf_timestamp_2000: int | None = None
    ctf_torque_ticks: int | None = None
    ble_crank_revs: int | None = None
    ble_crank_event_time_1024: int | None = None


@dataclass(frozen=True)
class ErgDiagSample:
    """Paired or standalone Phase 20.2 ERG diagnostics record (0xF6 / 0xF7)."""

    t_s: float
    f6: IrtErgDiag | None = None
    f7: IrtErgActuation | None = None


@dataclass(frozen=True)
class MarkerEvent:
    """Session marker (shift_event, standing, seated, calibration_step, note, etc.)."""

    t_s: float
    label: str
    details: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class StandingValidationEvent:
    """PWA live `standing_validation` marker verdict and telemetry summary."""

    t_s: float
    verdict: str  # "confirmed_no_tap" | "rejected_not_standing" | other
    start_t_s: float | None = None
    end_t_s: float | None = None
    start_ts_ms: int | None = None
    end_ts_ms: int | None = None
    duration_s: float | None = None
    peak_surge_g: float | None = None
    mean_surge_g: float | None = None
    peak_d2v_mps: float | None = None
    mean_cadence_rpm: float | None = None
    fw_standing_flag: bool | None = None
    source: str | None = None


@dataclass
class RideLog:
    """Unified typed representation of a recorded roller session."""

    meta: SessionMeta
    events: list[RideEvent] = field(default_factory=list)
    speed_samples: list[tuple[float, float]] = field(default_factory=list)
    trainer_power_samples: list[tuple[float, float]] = field(default_factory=list)
    torque_samples: list[tuple[float, int, int, int]] = field(default_factory=list)
    extra_samples: list[tuple[float, IrtExtraInfo]] = field(default_factory=list)
    target_power_cmds: list[tuple[float, float]] = field(default_factory=list)
    erg_diag_f6: list[tuple[float, IrtErgDiag]] = field(default_factory=list)
    erg_diag_f7: list[tuple[float, IrtErgActuation]] = field(default_factory=list)
    raw_ticks_f8: list[tuple[float, IrtRawTicksF8]] = field(default_factory=list)
    raw_accel_f9: list[tuple[float, IrtRawAccelF9]] = field(default_factory=list)
    pm_packets: list[PmPacket] = field(default_factory=list)
    markers: list[MarkerEvent] = field(default_factory=list)
    standing_validations: list[StandingValidationEvent] = field(default_factory=list)


def _parse_hex_bytes(hex_str: str | None) -> bytes | None:
    if not hex_str or not isinstance(hex_str, str):
        return None
    cleaned = hex_str.replace(" ", "").replace(":", "").strip()
    if not cleaned or len(cleaned) % 2 != 0:
        return None
    try:
        return bytes.fromhex(cleaned)
    except ValueError:
        return None


def _norm_uuid(uuid_str: str | None) -> str:
    if not uuid_str:
        return ""
    s = uuid_str.strip().lower().replace("-", "")
    if s.startswith("0x"):
        s = s[2:]
    return s


def _decode_irt_diagnostics(data: Sequence[int]) -> dict[str, Any]:
    if len(data) < 8 or data[0] != PAGE_IRT_DIAGNOSTICS:
        raise ValueError("Invalid IRT diagnostics page 0xF4")
    return {
        "boot_count": data[1] & 0xFF,
        "reset_reason_mask": data[2] & 0xFF,
        "last_error_code": data[3] & 0xFF,
        "last_line": (data[4] & 0xFF) | ((data[5] & 0xFF) << 8),
        "uptime_s": (data[6] & 0xFF) | ((data[7] & 0xFF) << 8),
    }


def _decode_irt_power_adjust(data: Sequence[int]) -> dict[str, Any]:
    if len(data) < 8 or data[0] != PAGE_IRT_SETTINGS_POWER_ADJUST:
        raise ValueError("Invalid IRT power adjust page 0xF3")
    pm_id = (data[1] & 0xFF) | ((data[2] & 0xFF) << 8)
    raw_min_spd = data[6] & 0xFF
    return {
        "power_meter_id": pm_id,
        "adjust_seconds": data[3] & 0xFF,
        "average_seconds": data[4] & 0xFF,
        "servo_smoothing_steps": data[5] & 0xFF,
        "min_adjust_speed_mps": raw_min_spd / 10.0,
    }


def decode_ant_bp_packet(t_s: float, data: Sequence[int]) -> tuple[PmPacket | None, float | None]:
    """Decode an 8-byte ANT+ Bike Power payload (0x10, 0x12, 0x20, or 0x01 CTF offset).

    Returns ``(PmPacket | None, ctf_zero_offset_hz | None)``.
    """
    if len(data) < 8:
        return None, None
    page = data[0] & 0xFF

    if page == BP_PAGE_STANDARD_POWER:
        event_count = data[1] & 0xFF
        pedal_power = data[2] & 0xFF
        cad_raw = data[3] & 0xFF
        cadence = None if cad_raw == 0xFF else float(cad_raw)
        accum_power = (data[4] & 0xFF) | ((data[5] & 0xFF) << 8)
        instant_power = (data[6] & 0xFF) | ((data[7] & 0xFF) << 8)
        return (
            PmPacket(
                t_s=t_s,
                page=BP_PAGE_STANDARD_POWER,
                event_count=event_count,
                accum_power=accum_power,
                instant_power_w=float(instant_power),
                cadence_rpm=cadence,
                pedal_power_raw=pedal_power,
            ),
            None,
        )

    if page == BP_PAGE_CRANK_TORQUE:
        event_count = data[1] & 0xFF
        crank_ticks = data[2] & 0xFF
        cad_raw = data[3] & 0xFF
        cadence = None if cad_raw == 0xFF else float(cad_raw)
        period_ticks = (data[4] & 0xFF) | ((data[5] & 0xFF) << 8)
        accum_torque = (data[6] & 0xFF) | ((data[7] & 0xFF) << 8)
        return (
            PmPacket(
                t_s=t_s,
                page=BP_PAGE_CRANK_TORQUE,
                event_count=event_count,
                cadence_rpm=cadence,
                crank_ticks=crank_ticks,
                period_ticks=period_ticks,
                accum_torque_raw=accum_torque,
            ),
            None,
        )

    if page == BP_PAGE_CTF_MAIN:
        event_count = data[1] & 0xFF
        # ANT+ CTF page 0x20 is Big-Endian (matches firmware ctf_power.h).
        slope = ((data[2] & 0xFF) << 8) | (data[3] & 0xFF)
        ts_2000 = ((data[4] & 0xFF) << 8) | (data[5] & 0xFF)
        torque_ticks = ((data[6] & 0xFF) << 8) | (data[7] & 0xFF)
        return (
            PmPacket(
                t_s=t_s,
                page=BP_PAGE_CTF_MAIN,
                event_count=event_count,
                ctf_slope=slope,
                ctf_timestamp_2000=ts_2000,
                ctf_torque_ticks=torque_ticks,
            ),
            None,
        )

    if page == BP_PAGE_CALIBRATION:
        # CTF Zero Offset: byte1=0x10 (CTF_DEFINED_MESSAGE), byte2=0x01 (CTF_ZERO_OFFSET)
        if (data[1] & 0xFF) == 0x10 and (data[2] & 0xFF) == 0x01:
            offset_hz = float(((data[6] & 0xFF) << 8) | (data[7] & 0xFF))
            return None, offset_hz

    return None, None


def decode_ble_ftms_ibd(data: Sequence[int]) -> dict[str, Any]:
    """Decode BLE FTMS Indoor Bike Data (0x2AD2) notification payload."""
    if len(data) < 2:
        return {}
    flags = (data[0] & 0xFF) | ((data[1] & 0xFF) << 8)
    idx = 2
    out: dict[str, Any] = {"flags": flags}

    # Bit 0 == 0 means More Data is NOT set -> Instantaneous Speed IS present.
    if (flags & 0x0001) == 0 and idx + 2 <= len(data):
        raw_spd = (data[idx] & 0xFF) | ((data[idx + 1] & 0xFF) << 8)
        out["speed_kmh"] = raw_spd * 0.01
        out["speed_mps"] = raw_spd / 360.0
        idx += 2
    if (flags & 0x0002) and idx + 2 <= len(data):
        idx += 2  # average speed
    if (flags & 0x0004) and idx + 2 <= len(data):
        raw_cad = (data[idx] & 0xFF) | ((data[idx + 1] & 0xFF) << 8)
        out["cadence_rpm"] = raw_cad * 0.5
        idx += 2
    if (flags & 0x0008) and idx + 2 <= len(data):
        idx += 2  # average cadence
    if (flags & 0x0010) and idx + 3 <= len(data):
        idx += 3  # total distance (uint24)
    if (flags & 0x0020) and idx + 2 <= len(data):
        raw_res = (data[idx] & 0xFF) | ((data[idx + 1] & 0xFF) << 8)
        out["resistance_level"] = raw_res - 0x10000 if raw_res >= 0x8000 else raw_res
        idx += 2
    if (flags & 0x0040) and idx + 2 <= len(data):
        raw_pwr = (data[idx] & 0xFF) | ((data[idx + 1] & 0xFF) << 8)
        out["instant_power_w"] = raw_pwr - 0x10000 if raw_pwr >= 0x8000 else raw_pwr
        idx += 2
    return out


def decode_ble_cps_measurement(t_s: float, data: Sequence[int]) -> PmPacket | None:
    """Decode BLE Cycling Power Measurement (0x2A63) notification payload."""
    if len(data) < 4:
        return None
    flags = (data[0] & 0xFF) | ((data[1] & 0xFF) << 8)
    raw_pwr = (data[2] & 0xFF) | ((data[3] & 0xFF) << 8)
    instant_power = raw_pwr - 0x10000 if raw_pwr >= 0x8000 else raw_pwr
    idx = 4

    if flags & 0x0001:  # Pedal Power Balance Present (uint8)
        idx += 1
    if flags & 0x0004:  # Accumulated Torque Present (uint16)
        idx += 2
    if flags & 0x0010:  # Wheel Revolution Data Present (uint32 + uint16)
        idx += 6

    crank_revs: int | None = None
    crank_time_1024: int | None = None
    if (flags & 0x0020) and idx + 4 <= len(data):
        crank_revs = (data[idx] & 0xFF) | ((data[idx + 1] & 0xFF) << 8)
        crank_time_1024 = (data[idx + 2] & 0xFF) | ((data[idx + 3] & 0xFF) << 8)
        idx += 4

    return PmPacket(
        t_s=t_s,
        page=PM_PAGE_BLE_CPS,
        instant_power_w=float(instant_power),
        ble_crank_revs=crank_revs,
        ble_crank_event_time_1024=crank_time_1024,
    )


def _apply_meta_object(
    meta: SessionMeta,
    obj: dict[str, Any],
    *,
    is_initial_dt_set: list[bool],
    canonical_seen: set[str] | None = None,
) -> None:
    """Merge a `session` or `meta` JSONL record into SessionMeta."""
    seen = canonical_seen if canonical_seen is not None else set()

    if obj.get("startedAt") and meta.started_at is None:
        meta.started_at = str(obj["startedAt"])
    if obj.get("startedMs") is not None and meta.started_ms is None:
        meta.started_ms = int(obj["startedMs"])
    if obj.get("transport"):
        meta.transport = str(obj["transport"])

    trainer = obj.get("trainer")
    if isinstance(trainer, dict) and trainer.get("deviceId"):
        meta.trainer_id = int(trainer["deviceId"])

    pm = obj.get("powerMeter")
    if isinstance(pm, dict) and pm.get("deviceId"):
        meta.pm_id = int(pm["deviceId"])
        seen.add("pm_id")

    prod = obj.get("productInfo")
    if isinstance(prod, dict) and prod.get("swRevision"):
        meta.fw_revision = str(prod["swRevision"])
        seen.add("fw_revision")

    settings = obj.get("fecSettings")
    if isinstance(settings, dict):
        if settings.get("drag") is not None:
            meta.ca_drag = float(settings["drag"])
        if settings.get("rr") is not None:
            meta.ca_rr = float(settings["rr"])
        if settings.get("servoOffset") is not None:
            meta.servo_offset = int(settings["servoOffset"])
            seen.add("servo_offset")
        if settings.get("settingsFlags") is not None:
            meta.settings_flags = int(settings["settingsFlags"])

    pa = obj.get("fecPowerAdjust")
    if isinstance(pa, dict):
        if pa.get("powerMeterId") and "pm_id" not in seen:
            meta.pm_id = int(pa["powerMeterId"])
            seen.add("pm_id")
        if pa.get("adjustSeconds") is not None and int(pa["adjustSeconds"]) > 0:
            meta.adjust_seconds = int(pa["adjustSeconds"])
            seen.add("adjust_seconds")
        if pa.get("averageSeconds") is not None and int(pa["averageSeconds"]) > 0:
            meta.average_seconds = int(pa["averageSeconds"])
            seen.add("average_seconds")
        if pa.get("servoSmoothingSteps") is not None:
            meta.servo_smoothing_steps = int(pa["servoSmoothingSteps"])
        if pa.get("minAdjustSpeedMps") is not None:
            raw_min = float(pa["minAdjustSpeedMps"])
            meta.min_adjust_speed_mps = raw_min / 10.0 if raw_min > 15.0 else raw_min

    mc = obj.get("fecMagCal")
    if isinstance(mc, dict):
        if mc.get("gapOffset") is not None:
            meta.gap_offset = int(mc["gapOffset"])
        if mc.get("kGap") is not None:
            meta.k_gap = float(mc["kGap"])
            seen.add("k_gap")
        if mc.get("magnetType") in ("large", "small"):
            meta.magnet_type = str(mc["magnetType"])
            meta.magnet_type_known = True
            seen.add("magnet_type")
        if mc.get("drumDeltaTC") is not None and not is_initial_dt_set[0]:
            meta.initial_drum_delta_t_c = float(mc["drumDeltaTC"])
            is_initial_dt_set[0] = True

    meta.raw_meta.update(
        {
            k: v
            for k, v in obj.items()
            if k not in ("v", "type", "tsMs", "elapsedMs")
        }
    )

    # Fallback to user-entered Phase 20.1 `rideMetadata` when canonical FE-C records are absent.
    rm = meta.raw_meta.get("rideMetadata")
    if isinstance(rm, dict):
        if "magnet_type" not in seen and rm.get("magnetType") in ("large", "small"):
            meta.magnet_type = str(rm["magnetType"])
            meta.magnet_type_known = True
        if "servo_offset" not in seen and rm.get("servoOffset") is not None:
            meta.servo_offset = int(rm["servoOffset"])
        if "k_gap" not in seen and rm.get("kGap") is not None:
            meta.k_gap = float(rm["kGap"])
        if (
            "adjust_seconds" not in seen
            and rm.get("powerAdjustSeconds") is not None
            and int(rm["powerAdjustSeconds"]) > 0
        ):
            meta.adjust_seconds = int(rm["powerAdjustSeconds"])
        if (
            "average_seconds" not in seen
            and rm.get("powerAverageSeconds") is not None
            and int(rm["powerAverageSeconds"]) > 0
        ):
            meta.average_seconds = int(rm["powerAverageSeconds"])
        if "fw_revision" not in seen and meta.fw_revision is None and rm.get("rollerFirmware"):
            meta.fw_revision = str(rm["rollerFirmware"])
        if "pm_id" not in seen and meta.pm_id is None and rm.get("pmAntId"):
            meta.pm_id = int(rm["pmAntId"])


def _ingest_trainer_page(
    log: RideLog,
    t_s: float,
    ts_ms: int | None,
    src: str,
    direction: str,
    raw: bytes,
    is_initial_dt_set: list[bool],
) -> None:
    if len(raw) < 8:
        return
    page = raw[0]

    if page == PAGE_GENERAL_FE_DATA:
        fe = decode_general_fe_data(raw)
        fe_state = (raw[7] >> 4) & 0x07
        log.speed_samples.append((t_s, fe.speed_mps))
        log.events.append(
            RideEvent(
                t_s=t_s,
                ts_ms=ts_ms,
                src=src,
                kind="fec_10",
                direction=direction,
                page=page,
                fields={
                    "speed_mps": fe.speed_mps,
                    "elapsed_time_raw": fe.elapsed_time_raw,
                    "distance_raw": fe.distance_raw,
                    "fe_state": fe_state,
                },
            )
        )
    elif page == PAGE_SPECIFIC_TRAINER_DATA:
        td = decode_specific_trainer_data(raw)
        cad_raw = raw[2]
        log.trainer_power_samples.append((t_s, float(td.instant_power_w)))
        log.events.append(
            RideEvent(
                t_s=t_s,
                ts_ms=ts_ms,
                src=src,
                kind="fec_19",
                direction=direction,
                page=page,
                fields={
                    "event_count": td.event_count,
                    "instant_power_w": td.instant_power_w,
                    "accumulated_power_raw": td.accumulated_power_raw,
                    "cadence_rpm": None if cad_raw == 0xFF else cad_raw,
                },
            )
        )
    elif page == PAGE_TRAINER_TORQUE:
        tq = decode_trainer_torque(raw)
        log.torque_samples.append((t_s, tq.event_count, tq.wheel_period_2048, tq.accumulated_torque_raw))
        log.events.append(
            RideEvent(
                t_s=t_s,
                ts_ms=ts_ms,
                src=src,
                kind="fec_1a",
                direction=direction,
                page=page,
                fields={
                    "event_count": tq.event_count,
                    "wheel_ticks": tq.wheel_ticks,
                    "wheel_period_2048": tq.wheel_period_2048,
                    "accumulated_torque_raw": tq.accumulated_torque_raw,
                },
            )
        )
    elif page == PAGE_TARGET_POWER:
        target_w = decode_target_power(raw)
        log.target_power_cmds.append((t_s, target_w))
        log.events.append(
            RideEvent(
                t_s=t_s,
                ts_ms=ts_ms,
                src=src,
                kind="fec_31",
                direction=direction,
                page=page,
                fields={"target_power_w": target_w},
            )
        )
    elif page == PAGE_IRT_EXTRA_INFO:
        info = decode_irt_extra_info(raw)
        log.extra_samples.append((t_s, info))
        log.events.append(
            RideEvent(
                t_s=t_s,
                ts_ms=ts_ms,
                src=src,
                kind="irt_f1",
                direction=direction,
                page=page,
                fields={
                    "servo_position": info.servo_position,
                    "target": info.target,
                    "resistance_mode": info.resistance_mode,
                    "flywheel_revs": info.flywheel_revs,
                    "temperature": info.temperature,
                    "power_meter_connected": info.power_meter_connected,
                },
            )
        )
    elif page == PAGE_IRT_SETTINGS:
        st = decode_irt_settings(raw)
        log.meta.ca_drag = st.drag
        log.meta.ca_rr = st.rr
        log.meta.servo_offset = st.servo_offset
        log.meta.settings_flags = st.settings_flags
        log.events.append(
            RideEvent(
                t_s=t_s,
                ts_ms=ts_ms,
                src=src,
                kind="irt_f2",
                direction=direction,
                page=page,
                fields={
                    "drag": st.drag,
                    "rr": st.rr,
                    "servo_offset": st.servo_offset,
                    "settings_flags": st.settings_flags,
                },
            )
        )
    elif page == PAGE_IRT_SETTINGS_POWER_ADJUST:
        pa = _decode_irt_power_adjust(raw)
        if pa["adjust_seconds"] > 0:
            log.meta.adjust_seconds = pa["adjust_seconds"]
        if pa["average_seconds"] > 0:
            log.meta.average_seconds = pa["average_seconds"]
        log.meta.servo_smoothing_steps = pa["servo_smoothing_steps"]
        if pa["min_adjust_speed_mps"] > 0:
            log.meta.min_adjust_speed_mps = pa["min_adjust_speed_mps"]
        if pa["power_meter_id"] and log.meta.pm_id is None:
            log.meta.pm_id = pa["power_meter_id"]
        log.events.append(
            RideEvent(
                t_s=t_s,
                ts_ms=ts_ms,
                src=src,
                kind="irt_f3",
                direction=direction,
                page=page,
                fields=pa,
            )
        )
    elif page == PAGE_IRT_DIAGNOSTICS:
        diag = _decode_irt_diagnostics(raw)
        log.events.append(
            RideEvent(
                t_s=t_s,
                ts_ms=ts_ms,
                src=src,
                kind="irt_f4",
                direction=direction,
                page=page,
                fields=diag,
            )
        )
    elif page == PAGE_IRT_MAG_CAL:
        mc = decode_irt_mag_cal(raw)
        log.meta.gap_offset = mc.gap_offset
        log.meta.k_gap = mc.k_gap
        if mc.magnet_type in ("large", "small"):
            log.meta.magnet_type = mc.magnet_type
            log.meta.magnet_type_known = True
        if mc.drum_delta_t_c is not None and not is_initial_dt_set[0]:
            log.meta.initial_drum_delta_t_c = mc.drum_delta_t_c
            is_initial_dt_set[0] = True
        log.events.append(
            RideEvent(
                t_s=t_s,
                ts_ms=ts_ms,
                src=src,
                kind="irt_f5",
                direction=direction,
                page=page,
                fields={
                    "gap_offset": mc.gap_offset,
                    "k_gap": mc.k_gap,
                    "uninitialized": mc.uninitialized,
                    "version": mc.version,
                    "drum_delta_t_c": mc.drum_delta_t_c,
                    "magnet_type": mc.magnet_type,
                },
            )
        )
    elif page == PAGE_IRT_ERG_DIAG:
        f6 = decode_irt_erg_diag(raw)
        log.erg_diag_f6.append((t_s, f6))
        log.events.append(
            RideEvent(
                t_s=t_s,
                ts_ms=ts_ms,
                src=src,
                kind="irt_f6",
                direction=direction,
                page=page,
                fields={
                    "model_steady_watts": f6.model_steady_watts,
                    "avg_pm_watts": f6.avg_pm_watts,
                    "pm_offset_watts": f6.pm_offset_watts,
                    "gate_flags": f6.gate_flags,
                    "adjust_seq": f6.adjust_seq,
                },
            )
        )
    elif page == PAGE_IRT_ERG_ACTUATION:
        f7 = decode_irt_erg_actuation(raw)
        log.erg_diag_f7.append((t_s, f7))
        log.events.append(
            RideEvent(
                t_s=t_s,
                ts_ms=ts_ms,
                src=src,
                kind="irt_f7",
                direction=direction,
                page=page,
                fields={
                    "target_servo_pos": f7.target_servo_pos,
                    "drum_delta_t_c": f7.drum_delta_t_c,
                    "adjust_speed_mps": f7.adjust_speed_mps,
                    "erg_path": f7.erg_path,
                    "power_limit": f7.power_limit,
                    "standing_freeze": f7.standing_freeze,
                    "adjust_seq": f7.adjust_seq,
                },
            )
        )
    elif page == PAGE_PRODUCT_INFO:
        pi = decode_product_info(raw)
        if log.meta.fw_revision is None:
            log.meta.fw_revision = pi.sw_revision


def _ingest_raw_stream_frame(
    log: RideLog,
    t_s: float,
    ts_ms: int | None,
    src: str,
    direction: str,
    raw: bytes,
) -> bool:
    """Decode and record a raw Phase 19B/20.3 0xF8 tick or 0xF9 accel frame."""
    if len(raw) < 4 or len(raw) > 20:
        return False
    page = raw[0] & 0xFF
    if page == PAGE_IRT_RAW_TICKS:
        try:
            f8 = decode_irt_raw_ticks_f8(raw)
        except ValueError:
            return False
        log.raw_ticks_f8.append((t_s, f8))
        log.events.append(
            RideEvent(
                t_s=t_s,
                ts_ms=ts_ms,
                src=src,
                kind="irt_f8",
                direction=direction,
                page=PAGE_IRT_RAW_TICKS,
                fields={
                    "seq": f8.seq,
                    "count": f8.count,
                    "overflow": f8.overflow,
                    "overflow_count": f8.overflow_count,
                    "intervals_rtc": f8.intervals_rtc,
                },
            )
        )
        return True
    if page == PAGE_IRT_RAW_ACCEL:
        try:
            f9 = decode_irt_raw_accel_f9(raw)
        except ValueError:
            return False
        log.raw_accel_f9.append((t_s, f9))
        log.events.append(
            RideEvent(
                t_s=t_s,
                ts_ms=ts_ms,
                src=src,
                kind="irt_f9",
                direction=direction,
                page=PAGE_IRT_RAW_ACCEL,
                fields={
                    "seq": f9.seq,
                    "count": f9.count,
                    "overrun": f9.overrun,
                    "odr_hz": f9.odr_hz,
                    "fs_g": f9.fs_g,
                    "axis": f9.axis,
                    "samples_raw": f9.samples_raw,
                    "samples_g": f9.samples_g,
                },
            )
        )
        return True
    return False


def _parse_standing_validation(
    t_s: float,
    details: dict[str, Any],
    started_ms: int | None,
) -> StandingValidationEvent:
    def _opt_float(key: str) -> float | None:
        v = details.get(key)
        return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else None

    def _opt_int(key: str) -> int | None:
        v = details.get(key)
        return int(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else None

    start_ts_ms = _opt_int("startTsMs")
    end_ts_ms = _opt_int("endTsMs")
    duration_s = _opt_float("durationS")

    start_t_s: float | None = None
    end_t_s: float | None = None
    if start_ts_ms is not None and started_ms is not None:
        start_t_s = max(0.0, (start_ts_ms - started_ms) / 1000.0)
    if end_ts_ms is not None and started_ms is not None:
        end_t_s = max(0.0, (end_ts_ms - started_ms) / 1000.0)

    if end_t_s is None and start_t_s is not None and duration_s is not None:
        end_t_s = start_t_s + max(0.0, duration_s)
    elif start_t_s is None and duration_s is not None:
        end_t_s = t_s if end_t_s is None else end_t_s
        start_t_s = max(0.0, end_t_s - max(0.0, duration_s))

    if duration_s is None and start_t_s is not None and end_t_s is not None:
        duration_s = max(0.0, end_t_s - start_t_s)

    fw_flag = details.get("fwStandingFlag")
    src = details.get("source")
    return StandingValidationEvent(
        t_s=t_s,
        verdict=str(details.get("verdict") or ""),
        start_t_s=start_t_s,
        end_t_s=end_t_s,
        start_ts_ms=start_ts_ms,
        end_ts_ms=end_ts_ms,
        duration_s=duration_s,
        peak_surge_g=_opt_float("peakSurgeG"),
        mean_surge_g=_opt_float("meanSurgeG"),
        peak_d2v_mps=_opt_float("peakD2vMps"),
        mean_cadence_rpm=_opt_float("meanCadenceRpm"),
        fw_standing_flag=bool(fw_flag) if isinstance(fw_flag, bool) else None,
        source=str(src) if src is not None else None,
    )


def _clean_speed_dropouts(samples: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """Interpolate isolated 0.0 m/s RF dropout spikes (1 or 2 samples surrounded by > 2.0 m/s)."""
    n = len(samples)
    if n < 3:
        return samples
    out = list(samples)
    i = 1
    while i < n - 1:
        t_i, v_i = out[i]
        if v_i == 0.0 and out[i - 1][1] > 2.0:
            if out[i + 1][1] > 2.0:
                out[i] = (t_i, 0.5 * (out[i - 1][1] + out[i + 1][1]))
            elif i + 2 < n and out[i + 1][1] == 0.0 and out[i + 2][1] > 2.0:
                v0 = out[i - 1][1]
                v3 = out[i + 2][1]
                out[i] = (t_i, v0 + (v3 - v0) / 3.0)
                out[i + 1] = (out[i + 1][0], v0 + 2.0 * (v3 - v0) / 3.0)
                i += 1
        i += 1
    return out


def load_jsonl_log(path: str | Path) -> RideLog:
    """Load an ANT+ or BLE JSONL log into a unified RideLog."""
    p = Path(path)
    meta = SessionMeta(name=p.name, source_path=str(p), format="ant_jsonl")
    log = RideLog(meta=meta)
    is_initial_dt_set = [False]
    canonical_meta_seen: set[str] = set()
    saw_ble = False
    max_t = 0.0

    with p.open(encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            obj = json.loads(line)
            rec_type = obj.get("type")

            if rec_type in ("session", "meta"):
                _apply_meta_object(
                    meta,
                    obj,
                    is_initial_dt_set=is_initial_dt_set,
                    canonical_seen=canonical_meta_seen,
                )
                if meta.transport == "ble":
                    saw_ble = True
                continue

            if rec_type == "session_end":
                if obj.get("elapsedMs") is not None:
                    max_t = max(max_t, float(obj["elapsedMs"]) / 1000.0)
                continue

            elapsed_ms = obj.get("elapsedMs")
            ts_ms_raw = obj.get("tsMs")
            t_ms_raw = obj.get("t_ms")
            ts_ms = int(ts_ms_raw) if ts_ms_raw is not None else None
            t_ms_is_epoch = False
            if t_ms_raw is not None:
                t_ms_val = float(t_ms_raw)
                t_ms_is_epoch = (
                    (meta.started_ms is not None and t_ms_val >= (meta.started_ms - 60_000))
                    or t_ms_val >= 1_000_000_000_000
                )
                if ts_ms is None and t_ms_is_epoch:
                    ts_ms = int(t_ms_val)

            if elapsed_ms is not None:
                t_s = float(elapsed_ms) / 1000.0
            elif ts_ms is not None and meta.started_ms is not None:
                t_s = max(0.0, (ts_ms - meta.started_ms) / 1000.0)
            elif t_ms_raw is not None:
                t_s = max(0.0, float(t_ms_raw) / 1000.0)
            else:
                t_s = 0.0
            if t_s > max_t:
                max_t = t_s

            if rec_type == "marker":
                label = str(obj.get("label") or "")
                details = obj.get("details") if isinstance(obj.get("details"), dict) else {}
                marker = MarkerEvent(t_s=t_s, label=label, details=details)
                log.markers.append(marker)
                if label.strip().lower() == "standing_validation":
                    log.standing_validations.append(
                        _parse_standing_validation(t_s, details, meta.started_ms)
                    )
                log.events.append(
                    RideEvent(
                        t_s=t_s,
                        ts_ms=ts_ms,
                        src="marker",
                        kind="marker",
                        direction="MARKER",
                        page=None,
                        fields={"label": label, "details": details},
                    )
                )
                continue

            if rec_type == "stream":
                saw_ble = True
                src = str(obj.get("src") or "trainer_admin_stream")
                raw = _parse_hex_bytes(obj.get("hex"))
                if raw is not None:
                    _ingest_raw_stream_frame(log, t_s, ts_ms, src, "NOTIFY", raw)
                continue

            if rec_type == "packet":
                direction = str(obj.get("dir") or "RX")
                src = str(obj.get("src") or "other")
                raw = _parse_hex_bytes(obj.get("hex"))
                if raw is None or len(raw) < 8:
                    continue

                if src == "power_meter" and direction == "RX":
                    pkt, ctf_off = decode_ant_bp_packet(t_s, raw)
                    if ctf_off is not None:
                        meta.ctf_zero_offset_hz = ctf_off
                    if pkt is not None:
                        log.pm_packets.append(pkt)
                        log.events.append(
                            RideEvent(
                                t_s=t_s,
                                ts_ms=ts_ms,
                                src="power_meter",
                                kind=f"bp_{pkt.page:02x}",
                                direction=direction,
                                page=pkt.page,
                                fields={
                                    "event_count": pkt.event_count,
                                    "accum_power": pkt.accum_power,
                                    "instant_power_w": pkt.instant_power_w,
                                    "cadence_rpm": pkt.cadence_rpm,
                                    "period_ticks": pkt.period_ticks,
                                    "accum_torque_raw": pkt.accum_torque_raw,
                                    "ctf_timestamp_2000": pkt.ctf_timestamp_2000,
                                    "ctf_torque_ticks": pkt.ctf_torque_ticks,
                                },
                            )
                        )
                elif src == "trainer":
                    # Decode RX trainer telemetry and TX target-power (0x31) commands.
                    if direction == "RX" or (direction == "TX" and raw[0] == PAGE_TARGET_POWER):
                        _ingest_trainer_page(
                            log, t_s, ts_ms, "trainer", direction, raw, is_initial_dt_set
                        )
                continue

            if rec_type == "ble":
                saw_ble = True
                direction = str(obj.get("dir") or "NOTIFY")
                char_uuid = _norm_uuid(obj.get("charUuid"))
                raw = _parse_hex_bytes(obj.get("hex"))
                if raw is None:
                    continue

                if char_uuid == _BLE_FTMS_IBD_CHAR and direction == "NOTIFY":
                    ftms = decode_ble_ftms_ibd(raw)
                    if "speed_mps" in ftms:
                        log.speed_samples.append((t_s, float(ftms["speed_mps"])))
                    if "instant_power_w" in ftms:
                        log.trainer_power_samples.append((t_s, float(ftms["instant_power_w"])))
                    log.events.append(
                        RideEvent(
                            t_s=t_s,
                            ts_ms=ts_ms,
                            src="ble_ftms",
                            kind="ble_ftms",
                            direction=direction,
                            page=None,
                            fields=ftms,
                        )
                    )
                elif char_uuid == _BLE_CPS_MEAS_CHAR and direction == "NOTIFY":
                    pkt = decode_ble_cps_measurement(t_s, raw)
                    if pkt is not None:
                        log.pm_packets.append(pkt)
                        log.events.append(
                            RideEvent(
                                t_s=t_s,
                                ts_ms=ts_ms,
                                src="ble_cps",
                                kind="ble_cps",
                                direction=direction,
                                page=PM_PAGE_BLE_CPS,
                                fields={
                                    "instant_power_w": pkt.instant_power_w,
                                    "ble_crank_revs": pkt.ble_crank_revs,
                                    "ble_crank_event_time_1024": pkt.ble_crank_event_time_1024,
                                },
                            )
                        )
                elif char_uuid == _BLE_FTMS_CTRL_CHAR and direction == "TX":
                    # BLE FTMS Control Point opcode 0x05: Set Target Power (int16 LE watts in bytes 1..2)
                    if len(raw) >= 3 and raw[0] == 0x05:
                        raw_w = (raw[1] & 0xFF) | ((raw[2] & 0xFF) << 8)
                        watts = float(raw_w - 0x10000 if raw_w >= 0x8000 else raw_w)
                        log.target_power_cmds.append((t_s, watts))
                        log.events.append(
                            RideEvent(
                                t_s=t_s,
                                ts_ms=ts_ms,
                                src="ble_ftms",
                                kind="ble_ftms_target_power",
                                direction=direction,
                                page=None,
                                fields={"opcode": 0x05, "target_power_w": watts},
                            )
                        )
                elif char_uuid == _BLE_FTMS_STATUS_CHAR and direction == "NOTIFY":
                    # BLE FTMS Status opcode 0x08: Target Power Changed (int16 LE watts in bytes 1..2)
                    if len(raw) >= 3 and raw[0] == 0x08:
                        raw_w = (raw[1] & 0xFF) | ((raw[2] & 0xFF) << 8)
                        watts = float(raw_w - 0x10000 if raw_w >= 0x8000 else raw_w)
                        log.target_power_cmds.append((t_s, watts))
                        log.events.append(
                            RideEvent(
                                t_s=t_s,
                                ts_ms=ts_ms,
                                src="ble_ftms",
                                kind="ble_ftms_status_target_power",
                                direction=direction,
                                page=None,
                                fields={"opcode": 0x08, "target_power_w": watts},
                            )
                        )
                elif char_uuid == _BLE_ADMIN_NOTIFY_CHAR and direction == "NOTIFY":
                    # Raw Phase 19B/20.3 0xF8/0xF9 stream notification (4..20 B, no envelope)
                    if (
                        4 <= len(raw) <= 20
                        and raw[0] in (PAGE_IRT_RAW_TICKS, PAGE_IRT_RAW_ACCEL)
                    ):
                        _ingest_raw_stream_frame(log, t_s, ts_ms, "ble_admin", direction, raw)
                    else:
                        # BLE Admin data page envelope: [0x00, seq, page, b1..b7] (10 B)
                        # or raw 8-byte page directly. Skip 10-byte ACK_OK (0x01) / error envelopes (0x81..0x84).
                        page_bytes: bytes | None = None
                        if len(raw) >= 10 and raw[0] == 0x00:
                            page_bytes = raw[2:10]
                        elif len(raw) == 8:
                            page_bytes = raw[:8]
                        if page_bytes is not None:
                            _ingest_trainer_page(
                                log, t_s, ts_ms, "ble_admin", direction, page_bytes, is_initial_dt_set
                            )
                elif char_uuid == _BLE_ADMIN_WRITE_CHAR and direction == "TX":
                    if len(raw) >= 8 and raw[0] == PAGE_TARGET_POWER:
                        _ingest_trainer_page(
                            log, t_s, ts_ms, "ble_admin", direction, raw[:8], is_initial_dt_set
                        )

    meta.format = "ble_jsonl" if saw_ble else "ant_jsonl"
    meta.duration_s = max_t
    log.speed_samples = _clean_speed_dropouts(log.speed_samples)
    return log


def load_cal_csv(path: str | Path) -> RideLog:
    """Load a Calibration Lab CSV file into a unified RideLog."""
    p = Path(path)
    meta = SessionMeta(name=p.name, source_path=str(p), format="cal_csv", transport="csv")
    log = RideLog(meta=meta)

    prev_step_id: str | None = None
    prev_target_w: float | None = None
    t0: float | None = None
    max_t = 0.0

    with p.open(encoding="utf-8", newline="") as fh:
        reader = csv.DictReader(fh)
        for row in reader:
            raw_t = row.get("elapsed_s")
            if raw_t is None or raw_t == "":
                continue
            t_raw = float(raw_t)
            if t0 is None:
                t0 = t_raw
            t_s = max(0.0, t_raw - t0)
            if t_s > max_t:
                max_t = t_s

            ts_raw = row.get("timestamp_ms")
            ts_ms = int(float(ts_raw)) if ts_raw not in (None, "") else None
            if meta.started_ms is None and ts_ms is not None:
                meta.started_ms = ts_ms

            speed_raw = row.get("roller_speed_mps")
            speed_mps = float(speed_raw) if speed_raw not in (None, "") else None
            if speed_mps is not None:
                log.speed_samples.append((t_s, speed_mps))

            tr_w_raw = row.get("roller_watts")
            tr_w = float(tr_w_raw) if tr_w_raw not in (None, "") else None
            if tr_w is not None:
                log.trainer_power_samples.append((t_s, tr_w))

            pm_w_raw = row.get("pm_watts")
            pm_w = float(pm_w_raw) if pm_w_raw not in (None, "") else None
            cad_raw = row.get("pm_cadence")
            cad = float(cad_raw) if cad_raw not in (None, "") else None
            if pm_w is not None:
                log.pm_packets.append(
                    PmPacket(
                        t_s=t_s,
                        page=PM_PAGE_CSV,
                        instant_power_w=pm_w,
                        cadence_rpm=cad,
                    )
                )

            srv_raw = row.get("actual_servo")
            servo_pos = int(round(float(srv_raw))) if srv_raw not in (None, "") else 2000
            temp_raw = row.get("pcb_temp_c")
            temp_c = int(round(float(temp_raw))) if temp_raw not in (None, "") else 25
            ticks_raw = row.get("flywheel_ticks")
            flywheel_revs = int(round(float(ticks_raw))) & 0xFFFF if ticks_raw not in (None, "") else 0

            phase = (row.get("phase") or "").strip().lower()
            tgt_raw = row.get("target_power_w")
            target_w = float(tgt_raw) if tgt_raw not in (None, "") else None

            if phase == "erg" or target_w is not None:
                mode = 2
                target_int = int(round(target_w)) if target_w is not None else 0
                if target_w is not None and target_w != prev_target_w:
                    log.target_power_cmds.append((t_s, target_w))
                    prev_target_w = target_w
            else:
                mode = 1
                target_int = 0

            log.extra_samples.append(
                (
                    t_s,
                    IrtExtraInfo(
                        servo_position=servo_pos,
                        target=target_int,
                        resistance_mode=mode,
                        flywheel_revs=flywheel_revs,
                        temperature=temp_c,
                        power_meter_connected=pm_w is not None,
                    ),
                )
            )

            step_id = (row.get("step_id") or "").strip()
            if step_id and step_id != prev_step_id:
                log.markers.append(
                    MarkerEvent(
                        t_s=t_s,
                        label="calibration_step",
                        details={
                            "protocol_id": row.get("protocol_id") or "",
                            "step_index": row.get("step_index") or "",
                            "step_id": step_id,
                            "phase": phase,
                            "target_power_w": target_w,
                        },
                    )
                )
                prev_step_id = step_id

            log.events.append(
                RideEvent(
                    t_s=t_s,
                    ts_ms=ts_ms,
                    src="csv",
                    kind="csv_row",
                    direction="RX",
                    page=None,
                    fields={
                        "speed_mps": speed_mps,
                        "servo_position": servo_pos,
                        "trainer_watts": tr_w,
                        "pm_watts": pm_w,
                        "cadence_rpm": cad,
                        "target_power_w": target_w,
                        "phase": phase,
                    },
                )
            )

    meta.duration_s = max_t
    log.speed_samples = _clean_speed_dropouts(log.speed_samples)
    return log


def load_ride_log(path: str | Path) -> RideLog:
    """Auto-detect and load an ANT+ JSONL, BLE JSONL, or Calibration Lab CSV ride log."""
    p = Path(path)
    if not p.exists():
        raise FileNotFoundError(f"Ride log not found: {p}")
    if p.suffix.lower() == ".csv":
        return load_cal_csv(p)
    return load_jsonl_log(p)
