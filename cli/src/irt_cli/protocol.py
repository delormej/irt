"""Inside Ride (IRT) ANT+ FE-C protocol encoding and decoding.

Payload byte layouts mirror `irt_client/src/lib/ant/ant_fec.js` and
`irt_client/src/lib/ant/antlib.js`, adjusted for standard 8-byte ANT+ payloads
where byte 0 is the data page number (without ANT_DLL's leading channel byte).
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from typing import Sequence

# ANT+ network & channel parameters
ANTPLUS_NETWORK_KEY = [0xB9, 0xA5, 0x21, 0xFB, 0xBD, 0x72, 0xC3, 0x45]
FEC_DEVICE_TYPE = 0x11
FEC_CHANNEL_PERIOD = 8192
FEC_RF_FREQ = 57  # 2457 MHz

# Standard ANT+ FE-C data pages
PAGE_GENERAL_FE_DATA = 0x10
PAGE_GENERAL_SETTINGS = 0x11
PAGE_SPECIFIC_TRAINER_DATA = 0x19
PAGE_BASIC_RESISTANCE = 0x30
PAGE_TARGET_POWER = 0x31
PAGE_WIND_RESISTANCE = 0x32
PAGE_TRACK_RESISTANCE = 0x33
PAGE_FE_CAPABILITIES = 0x36
PAGE_REQUEST_DATA = 0x46
PAGE_COMMAND_STATUS = 0x47
PAGE_MANUFACTURER_INFO = 0x50
PAGE_PRODUCT_INFO = 0x51
PAGE_BATTERY_STATUS = 0x52

# Inside Ride manufacturer-specific pages & commands
PAGE_IRT_SPECIFIC = 0xF0
PAGE_IRT_EXTRA_INFO = 0xF1
PAGE_IRT_SETTINGS = 0xF2
PAGE_IRT_SETTINGS_POWER_ADJUST = 0xF3
PAGE_IRT_DIAGNOSTICS = 0xF4
PAGE_IRT_MAG_CAL = 0xF5

IRT_CMD_SET_SERVO = 0x61
IRT_CMD_SET_DFU = 0x64
IRT_CMD_TOGGLE_BG_SCAN = 0x65
IRT_CMD_BLINK_LED = 0x66
IRT_CMD_SET_PARAMETER = 0x67

IRT_SUBPAGE_CHARGER = 21
IRT_SUBPAGE_SLEEP = 27
IRT_SUBPAGE_GAP_OFFSET = 32
IRT_SUBPAGE_MAGNET_TYPE = 33
IRT_SUBPAGE_ANT_CHANNELS = 34
IRT_SUBPAGE_BLE_CPS = 35
IRT_SUBPAGE_PAUSE = 36

SETTING_BLE_CPS_BIT = 0x02  # user_profile_t.settings bit 1
SETTING_ANT_CTRL_BIT = 0x04  # user_profile_t.settings bit 2
SETTING_ANT_BIKE_SPEED_BIT = 0x40  # user_profile_t.settings bit 6

ANT_CHANNEL_BIKE_SPEED_MASK = 0x01  # 0xF0:0x67:0x22 byte 3 bit 0
ANT_CHANNEL_REMOTE_CTRL_MASK = 0x02  # 0xF0:0x67:0x22 byte 3 bit 1

MIN_ANT_CHANNELS_FW = (2, 5, 0)
MIN_BLE_CPS_FW = (2, 7, 0)
MIN_GLOBAL_PAUSE_FW = (2, 9, 0)

_SEMVER_RE = re.compile(r"\d+\.\d+(?:\.\d+)?")

MAGNET_TYPE_CODES = {
    0: "large",
    1: "small",
}
_MAGNET_TYPE_TO_CODE = {name: code for code, name in MAGNET_TYPE_CODES.items()}

COMMAND_STATUS_NAMES = {
    0: "PASS",
    1: "FAIL",
    2: "NOT_SUPPORTED",
    3: "REJECTED",
    4: "PENDING",
    255: "NO_COMMAND",
}


@dataclass(frozen=True)
class IrtExtraInfo:
    """Decoded page 0xF1 (IRT manufacturer-specific telemetry)."""

    servo_position: int
    target: int
    resistance_mode: int
    flywheel_revs: int
    temperature: int
    power_meter_connected: bool


@dataclass(frozen=True)
class GeneralFEData:
    """Decoded page 0x10 (General FE Data)."""

    elapsed_time_raw: int
    distance_raw: int
    speed_mps: float


@dataclass(frozen=True)
class SpecificTrainerData:
    """Decoded page 0x19 (Specific Trainer Data)."""

    event_count: int
    instant_power_w: int
    accumulated_power_raw: int


@dataclass(frozen=True)
class WindResistance:
    """Decoded page 0x32 (FE-C Wind Resistance)."""

    wind_coeff_kg_per_m: float | None
    wind_speed_kmh: int | None
    drafting_factor: float | None


@dataclass(frozen=True)
class TrackResistance:
    """Decoded page 0x33 (FE-C Track Resistance)."""

    grade_pct: float | None
    crr: float | None


@dataclass(frozen=True)
class FeCapabilities:
    """Decoded page 0x36 (FE-C Capabilities)."""

    max_resistance_n: int | None
    basic_resistance_supported: bool
    target_power_supported: bool
    simulation_supported: bool
    raw_capabilities: int


@dataclass(frozen=True)
class CommandStatus:
    """Decoded page 0x47 (Command Status)."""

    last_command: int
    sequence: int
    status_code: int

    @property
    def status_name(self) -> str:
        return COMMAND_STATUS_NAMES.get(self.status_code, f"UNKNOWN({self.status_code})")


@dataclass(frozen=True)
class IrtSettings:
    """Decoded page 0xF2 (IRT Settings)."""

    drag: float
    rr: float
    servo_offset: int
    settings_flags: int


@dataclass(frozen=True)
class IrtMagCal:
    """Decoded page 0xF5 (IRT Magnet Calibration)."""

    gap_offset: int
    k_gap: float
    uninitialized: bool
    version: int | None
    v_pk0_mps: float | None
    drum_delta_t_c: float | None
    magnet_type: str | None = None


@dataclass(frozen=True)
class ProductInfo:
    """Decoded page 0x51 (ANT+ Common Product Information)."""

    sw_revision: str
    serial_number: int


@dataclass(frozen=True)
class AntChannelConfig:
    """Decoded ANT+ auxiliary channel enable flags from page 0xF2 byte 7."""

    speed_enabled: bool
    remote_enabled: bool


def _require_payload(data: Sequence[int], expected_page: int | None = None) -> Sequence[int]:
    if len(data) < 8:
        raise ValueError(f"ANT+ payload must be at least 8 bytes, got {len(data)}")
    if expected_page is not None and data[0] != expected_page:
        raise ValueError(f"Expected page 0x{expected_page:02X}, got 0x{data[0]:02X}")
    return data


def _require_finite_range(value: object, name: str, lo: float, hi: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"{name} must be a finite number in {lo}..{hi}, got {value!r}")
    fval = float(value)
    if not (lo <= fval <= hi):
        raise ValueError(f"{name} must be in {lo}..{hi}, got {value!r}")
    return fval


def decode_irt_extra_info(data: Sequence[int]) -> IrtExtraInfo:
    """Decode page 0xF1 (FE-C IRT manufacturer-specific telemetry) with servo position."""
    _require_payload(data, PAGE_IRT_EXTRA_INFO)
    servo_position = data[1] | (data[2] << 8)
    target = data[3] | ((data[4] & 0x3F) << 8)
    resistance_mode = (data[4] >> 6) & 0x03
    flywheel_revs = data[5] | (data[6] << 8)
    temperature = data[7] & 0x7F
    power_meter_connected = bool(data[7] & 0x80)
    return IrtExtraInfo(
        servo_position=servo_position,
        target=target,
        resistance_mode=resistance_mode,
        flywheel_revs=flywheel_revs,
        temperature=temperature,
        power_meter_connected=power_meter_connected,
    )


def decode_general_fe_data(data: Sequence[int]) -> GeneralFEData:
    """Decode page 0x10 (General FE Data)."""
    _require_payload(data, PAGE_GENERAL_FE_DATA)
    speed_raw = data[4] | (data[5] << 8)
    return GeneralFEData(
        elapsed_time_raw=data[2],
        distance_raw=data[3],
        speed_mps=speed_raw / 1000.0,
    )


def decode_specific_trainer_data(data: Sequence[int]) -> SpecificTrainerData:
    """Decode page 0x19 (Specific Trainer Data)."""
    _require_payload(data, PAGE_SPECIFIC_TRAINER_DATA)
    return SpecificTrainerData(
        event_count=data[1],
        accumulated_power_raw=data[3] | (data[4] << 8),
        instant_power_w=((data[6] & 0x0F) << 8) | data[5],
    )


def decode_wind_resistance(data: Sequence[int]) -> WindResistance:
    """Decode page 0x32 (FE-C Wind Resistance)."""
    _require_payload(data, PAGE_WIND_RESISTANCE)
    coeff_raw = data[5]
    speed_raw = data[6]
    draft_raw = data[7]
    return WindResistance(
        wind_coeff_kg_per_m=None if coeff_raw > 186 else round(coeff_raw * 0.01, 2),
        wind_speed_kmh=None if speed_raw == 0xFF else speed_raw - 127,
        drafting_factor=None if draft_raw > 100 else round(draft_raw * 0.01, 2),
    )


def decode_track_resistance(data: Sequence[int]) -> TrackResistance:
    """Decode page 0x33 (FE-C Track Resistance)."""
    _require_payload(data, PAGE_TRACK_RESISTANCE)
    grade_raw = data[5] | (data[6] << 8)
    crr_raw = data[7]
    return TrackResistance(
        grade_pct=None
        if (grade_raw == 0xFFFF or grade_raw > 40000)
        else round(grade_raw * 0.01 - 200.0, 2),
        crr=None if crr_raw == 0xFF else round(crr_raw * 0.00005, 5),
    )


def decode_fe_capabilities(data: Sequence[int]) -> FeCapabilities:
    """Decode page 0x36 (FE-C Capabilities).

    Reserved bytes 1..4 are ignored so firmware <= v2.1.4 (0x00) and >= v2.1.5
    (0xFF) decode identically.
    """
    _require_payload(data, PAGE_FE_CAPABILITIES)
    max_res_raw = data[5] | (data[6] << 8)
    cap_bits = data[7]
    return FeCapabilities(
        max_resistance_n=None if max_res_raw == 0xFFFF else max_res_raw,
        basic_resistance_supported=bool(cap_bits & 0x01),
        target_power_supported=bool(cap_bits & 0x02),
        simulation_supported=bool(cap_bits & 0x04),
        raw_capabilities=cap_bits,
    )


def decode_command_status(data: Sequence[int]) -> CommandStatus:
    """Decode page 0x47 (Command Status)."""
    _require_payload(data, PAGE_COMMAND_STATUS)
    return CommandStatus(
        last_command=data[1],
        sequence=data[2],
        status_code=data[3],
    )


def decode_irt_settings(data: Sequence[int]) -> IrtSettings:
    """Decode page 0xF2 (IRT manufacturer-specific settings)."""
    _require_payload(data, PAGE_IRT_SETTINGS)
    raw_offset = (data[5] | (data[6] << 8)) & 0x7FFF
    servo_offset = raw_offset - 0x8000 if (raw_offset & 0x4000) else raw_offset
    return IrtSettings(
        drag=(data[1] | (data[2] << 8)) / 1_000_000.0,
        rr=(data[3] | (data[4] << 8)) / 1_000.0,
        servo_offset=servo_offset,
        settings_flags=data[7],
    )


def decode_irt_mag_cal(data: Sequence[int]) -> IrtMagCal:
    """Decode page 0xF5 (IRT manufacturer-specific magnet calibration)."""
    _require_payload(data, PAGE_IRT_MAG_CAL)
    raw_gap = data[1] | (data[2] << 8)
    gap_offset = raw_gap - 0x10000 if raw_gap >= 0x8000 else raw_gap
    uninitialized = gap_offset == -1
    if gap_offset in (0, -1):
        k_gap = 1.0
    else:
        k_gap = max(0.25, min(2.50, 1.0 + gap_offset / 1000.0))

    version = None if data[3] == 0xFF else data[3]
    raw_v_pk0 = data[4] | (data[5] << 8)
    v_pk0_mps = None if raw_v_pk0 == 0xFFFF else raw_v_pk0 / 1000.0
    drum_delta_t_c = None if data[6] == 0xFF else data[6] * 0.5
    magnet_type = MAGNET_TYPE_CODES.get(data[7])

    return IrtMagCal(
        gap_offset=gap_offset,
        k_gap=k_gap,
        uninitialized=uninitialized,
        version=version,
        v_pk0_mps=v_pk0_mps,
        drum_delta_t_c=drum_delta_t_c,
        magnet_type=magnet_type,
    )


def decode_product_info(data: Sequence[int]) -> ProductInfo:
    """Decode page 0x51 (ANT+ Common Product Information).

    Matches firmware `ble_ant.c` and PWA `decodeProductInfo`: byte 2 holds the
    supplemental patch byte (0xFF omits patch) and byte 3 packs major/minor nibbles.
    """
    _require_payload(data, PAGE_PRODUCT_INFO)
    supplemental = data[2] & 0xFF
    main = data[3] & 0xFF
    major = (main >> 4) & 0x0F
    minor = main & 0x0F
    sw_revision = f"{major}.{minor}" if supplemental == 0xFF else f"{major}.{minor}.{supplemental}"
    serial_number = (
        (data[4] & 0xFF)
        | ((data[5] & 0xFF) << 8)
        | ((data[6] & 0xFF) << 16)
        | ((data[7] & 0xFF) << 24)
    )
    return ProductInfo(sw_revision=sw_revision, serial_number=serial_number)


def _parse_semver_parts(version: str | None) -> tuple[int, int, int] | None:
    if not isinstance(version, str):
        return None
    trimmed = version.strip()
    if not _SEMVER_RE.fullmatch(trimmed):
        return None
    parts = [int(p) for p in trimmed.split(".")]
    return (parts[0], parts[1], parts[2] if len(parts) > 2 else 0)


def is_fw_at_least(sw_revision: str | None, min_version: str = "2.5.0") -> bool:
    """Return True iff `sw_revision >= min_version` using strict semver parsing.

    Fails closed (False) on missing, empty, or malformed version strings.
    """
    actual = _parse_semver_parts(sw_revision)
    minimum = _parse_semver_parts(min_version)
    if actual is None or minimum is None:
        return False
    return actual >= minimum


def decode_ant_channels_from_settings(settings_flags: int) -> AntChannelConfig:
    """Decode Bike Speed (bit 6) and Remote Control (bit 2) from page 0xF2 byte 7."""
    return AntChannelConfig(
        speed_enabled=bool(settings_flags & SETTING_ANT_BIKE_SPEED_BIT),
        remote_enabled=bool(settings_flags & SETTING_ANT_CTRL_BIT),
    )


def encode_set_ant_channels(speed_enabled: bool, remote_enabled: bool) -> list[int]:
    """Encode ANT+ auxiliary channel toggle command (page 0xF0, cmd 0x67, subpage 34)."""
    if not isinstance(speed_enabled, bool) or not isinstance(remote_enabled, bool):
        raise TypeError(
            "speed_enabled and remote_enabled must be bool, "
            f"got {speed_enabled!r} and {remote_enabled!r}"
        )
    mask = (
        (ANT_CHANNEL_BIKE_SPEED_MASK if speed_enabled else 0)
        | (ANT_CHANNEL_REMOTE_CTRL_MASK if remote_enabled else 0)
    )
    return [
        PAGE_IRT_SPECIFIC,
        IRT_CMD_SET_PARAMETER,
        IRT_SUBPAGE_ANT_CHANNELS,
        mask,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
    ]


def decode_ble_cps_from_settings(settings_flags: int) -> bool:
    """Decode optional BLE Cycling Power Service (0x1818) enable flag (bit 1) from page 0xF2 byte 7."""
    return bool(settings_flags & SETTING_BLE_CPS_BIT)


def encode_set_ble_cps(enabled: bool) -> list[int]:
    """Encode BLE Cycling Power Service toggle command (page 0xF0, cmd 0x67, subpage 35 / 0x23)."""
    if not isinstance(enabled, bool):
        raise TypeError(f"enabled must be bool, got {enabled!r}")
    return [
        PAGE_IRT_SPECIFIC,
        IRT_CMD_SET_PARAMETER,
        IRT_SUBPAGE_BLE_CPS,
        1 if enabled else 0,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
    ]


def encode_pause_control(paused: bool) -> list[int]:
    """Encode IRT global pause/resume command (page 0xF0, cmd 0x67, subpage 36 / 0x24)."""
    if not isinstance(paused, bool):
        raise TypeError(f"paused must be bool, got {paused!r}")
    return [
        PAGE_IRT_SPECIFIC,
        IRT_CMD_SET_PARAMETER,
        IRT_SUBPAGE_PAUSE,
        1 if paused else 0,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
    ]


def encode_irt_specific_command(command: int, value: int | None = None) -> list[int]:
    """Encode an 8-byte IRT manufacturer-specific command (page 0xF0)."""
    if value is None:
        raw_value = 0xFFFF
    else:
        if not (0 <= value <= 0xFFFF):
            raise ValueError(f"Command value must be in 0..65535, got {value}")
        raw_value = value

    return [
        PAGE_IRT_SPECIFIC,
        command & 0xFF,
        0xFF,  # reserved
        raw_value & 0xFF,
        (raw_value >> 8) & 0xFF,
        0xFF,  # sequence # (unused / reserved)
        0xFF,
        0xFF,
    ]


def encode_set_servo_position(position: int) -> list[int]:
    """Encode IRT set-servo-position command (page 0xF0, cmd 0x61)."""
    return encode_irt_specific_command(IRT_CMD_SET_SERVO, position)


def encode_blink_led() -> list[int]:
    """Encode IRT blink-LED command (page 0xF0, cmd 0x66)."""
    return encode_irt_specific_command(IRT_CMD_BLINK_LED, None)


def encode_device_sleep() -> list[int]:
    """Encode IRT device sleep command (page 0xF0, cmd 0x67, subpage 27 / 0x1B)."""
    return [
        PAGE_IRT_SPECIFIC,
        IRT_CMD_SET_PARAMETER,
        IRT_SUBPAGE_SLEEP,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
    ]


def encode_toggle_charger() -> list[int]:
    """Encode IRT battery charger toggle command (page 0xF0, cmd 0x67, subpage 21 / 0x15)."""
    return [
        PAGE_IRT_SPECIFIC,
        IRT_CMD_SET_PARAMETER,
        IRT_SUBPAGE_CHARGER,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
    ]


def encode_toggle_bg_scan() -> list[int]:
    """Encode IRT PM background scan toggle command (page 0xF0, cmd 0x65)."""
    return [
        PAGE_IRT_SPECIFIC,
        IRT_CMD_TOGGLE_BG_SCAN,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
    ]


def encode_set_gap_offset(gap_offset: int) -> list[int]:
    """Encode FE-C Magnet Gap Offset write (page 0xF0, cmd 0x67, subpage 32).

    Firmware v2.0.0+ stores gap_offset as signed int16 in 0.1% steps
    (k_gap = 1.0 + gap_offset / 1000.0).
    """
    if not isinstance(gap_offset, int) or isinstance(gap_offset, bool) or not (-750 <= gap_offset <= 1500):
        raise ValueError(f"gap_offset must be an int in -750..1500, got {gap_offset!r}")
    if gap_offset == -1:
        raise ValueError("gap_offset -1 is reserved (uninitialized flash sentinel)")
    raw = gap_offset & 0xFFFF
    return [
        PAGE_IRT_SPECIFIC,
        IRT_CMD_SET_PARAMETER,
        IRT_SUBPAGE_GAP_OFFSET,
        raw & 0xFF,
        (raw >> 8) & 0xFF,
        0xFF,
        0xFF,
        0xFF,
    ]


def encode_set_magnet_type(magnet_type: str) -> list[int]:
    """Encode FE-C Magnet Type write (page 0xF0, cmd 0x67, subpage 33 / 0x21).

    Accepts ``"large"`` (0x00, 30 mm) or ``"small"`` (0x01, 17 mm).
    """
    code = _MAGNET_TYPE_TO_CODE.get(magnet_type) if isinstance(magnet_type, str) else None
    if code is None:
        raise ValueError(f"magnet_type must be 'large' or 'small', got {magnet_type!r}")
    return [
        PAGE_IRT_SPECIFIC,
        IRT_CMD_SET_PARAMETER,
        IRT_SUBPAGE_MAGNET_TYPE,
        code,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
    ]


def encode_basic_resistance(resistance_pct: float) -> list[int]:
    """Encode FE-C Basic Resistance command (page 0x30, 0-100% in 0.5% steps)."""
    if not (0.0 <= resistance_pct <= 100.0):
        raise ValueError(f"Resistance percentage must be in 0..100, got {resistance_pct}")
    raw = round(resistance_pct * 2) & 0xFF
    return [PAGE_BASIC_RESISTANCE, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, raw]


def encode_target_power(watts: float) -> list[int]:
    """Encode FE-C Target Power command (page 0x31, 0.25 W resolution)."""
    if not (0.0 <= watts <= 4000.0):
        raise ValueError(f"Target power must be in 0..4000 W, got {watts}")
    raw = round(watts * 4)
    return [
        PAGE_TARGET_POWER,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
        raw & 0xFF,
        (raw >> 8) & 0xFF,
    ]


def encode_wind_resistance(
    wind_coeff_kg_per_m: float | None = None,
    wind_speed_kmh: float | None = None,
    drafting_factor: float | None = None,
) -> list[int]:
    """Encode FE-C Wind Resistance command (page 0x32, ANT+ offset-127 wind speed)."""
    if wind_coeff_kg_per_m is None:
        coeff_raw = 0xFF
    else:
        coeff_raw = round(_require_finite_range(wind_coeff_kg_per_m, "wind_coeff_kg_per_m", 0.0, 1.86) * 100)

    if wind_speed_kmh is None:
        speed_raw = 0xFF
    else:
        speed_raw = round(_require_finite_range(wind_speed_kmh, "wind_speed_kmh", -127.0, 127.0)) + 127

    if drafting_factor is None:
        draft_raw = 0xFF
    else:
        draft_raw = round(_require_finite_range(drafting_factor, "drafting_factor", 0.0, 1.0) * 100)

    return [
        PAGE_WIND_RESISTANCE,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
        coeff_raw,
        speed_raw,
        draft_raw,
    ]


def encode_track_resistance(
    grade_pct: float | None = None,
    crr: float | None = 0.004,
) -> list[int]:
    """Encode FE-C Track Resistance command (page 0x33)."""
    if grade_pct is None:
        grade_lsb, grade_msb = 0xFF, 0xFF
    else:
        grade_val = _require_finite_range(grade_pct, "grade_pct", -200.0, 200.0)
        grade_raw = round((grade_val + 200.0) / 0.01)
        grade_lsb = grade_raw & 0xFF
        grade_msb = (grade_raw >> 8) & 0xFF

    if crr is None:
        crr_raw = 0xFF
    else:
        crr_val = _require_finite_range(crr, "crr", 0.0, 0.0127)
        crr_raw = round(crr_val / 0.00005)

    return [
        PAGE_TRACK_RESISTANCE,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
        grade_lsb,
        grade_msb,
        crr_raw,
    ]


def encode_request_data_page(page_number: int) -> list[int]:
    """Encode ANT+ Common Request Data Page (page 0x46)."""
    return [
        PAGE_REQUEST_DATA,
        0xFF,
        0xFF,
        0xFF,
        0xFF,
        0x80,  # transmit 1 time, acknowledge
        page_number & 0xFF,
        0x01,  # request data page
    ]
