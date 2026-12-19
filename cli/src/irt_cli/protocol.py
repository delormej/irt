"""Inside Ride (IRT) ANT+ FE-C protocol encoding and decoding.

Payload byte layouts mirror `irt_client/src/lib/ant/ant_fec.js` and
`irt_client/src/lib/ant/antlib.js`, adjusted for standard 8-byte ANT+ payloads
where byte 0 is the data page number (without ANT_DLL's leading channel byte).
"""

from __future__ import annotations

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

IRT_CMD_SET_SERVO = 0x61
IRT_CMD_SET_DFU = 0x64
IRT_CMD_TOGGLE_BG_SCAN = 0x65
IRT_CMD_BLINK_LED = 0x66
IRT_CMD_SET_PARAMETER = 0x67

IRT_SUBPAGE_GAP_OFFSET = 32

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


def _require_payload(data: Sequence[int], expected_page: int | None = None) -> Sequence[int]:
    if len(data) < 8:
        raise ValueError(f"ANT+ payload must be at least 8 bytes, got {len(data)}")
    if expected_page is not None and data[0] != expected_page:
        raise ValueError(f"Expected page 0x{expected_page:02X}, got 0x{data[0]:02X}")
    return data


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
    return IrtSettings(
        drag=(data[1] | (data[2] << 8)) / 1_000_000.0,
        rr=(data[3] | (data[4] << 8)) / 1_000.0,
        servo_offset=data[5] | (data[6] << 8),
        settings_flags=data[7],
    )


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


def encode_set_gap_offset(gap_offset: int) -> list[int]:
    """Encode FE-C Magnet Gap Offset write (page 0xF0, cmd 0x67, subpage 32).

    Firmware v2.0.0+ stores gap_offset as signed int16 in 0.1% steps
    (k_gap = 1.0 + gap_offset / 1000.0).
    """
    if not isinstance(gap_offset, int) or isinstance(gap_offset, bool) or not (-750 <= gap_offset <= 1500):
        raise ValueError(f"gap_offset must be an int in -750..1500, got {gap_offset!r}")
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
