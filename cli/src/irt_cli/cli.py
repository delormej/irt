"""Command-line interface for Inside Ride (IRT) rollers over ANT+ FE-C."""

from __future__ import annotations

import argparse
import asyncio
import json
from pathlib import Path
import sys
import threading
import time

from bleak.exc import BleakError

from .ant_transport import AntStickError, DiscoveredDevice, IrtFecClient, scan_devices
from .ble_admin import BleAdminClient
from .dfu import flash_dfu, load_dfu_package
from .protocol import (
    FEC_DEVICE_TYPE,
    IRT_CMD_SET_DFU,
    MIN_ANT_CHANNELS_FW,
    MIN_BLE_CPS_FW,
    MIN_GLOBAL_PAUSE_FW,
    PAGE_COMMAND_STATUS,
    PAGE_GENERAL_FE_DATA,
    PAGE_IRT_EXTRA_INFO,
    PAGE_IRT_MAG_CAL,
    PAGE_IRT_SETTINGS,
    PAGE_PRODUCT_INFO,
    PAGE_SPECIFIC_TRAINER_DATA,
    IrtExtraInfo,
    IrtMagCal,
    IrtSettings,
    ProductInfo,
    decode_ant_channels_from_settings,
    decode_ble_cps_from_settings,
    decode_command_status,
    decode_general_fe_data,
    decode_irt_extra_info,
    decode_irt_mag_cal,
    decode_irt_settings,
    decode_product_info,
    decode_specific_trainer_data,
    encode_basic_resistance,
    encode_blink_led,
    encode_device_sleep,
    encode_irt_specific_command,
    encode_pause_control,
    encode_request_data_page,
    encode_set_ant_channels,
    encode_set_ble_cps,
    encode_set_gap_offset,
    encode_set_magnet_type,
    encode_set_servo_position,
    encode_target_power,
    encode_toggle_charger,
    encode_track_resistance,
    encode_wind_resistance,
    is_fw_at_least,
)

_MIN_ANT_CHANNELS_FW_STR = ".".join(str(part) for part in MIN_ANT_CHANNELS_FW)
_MIN_BLE_CPS_FW_STR = ".".join(str(part) for part in MIN_BLE_CPS_FW)
_MIN_GLOBAL_PAUSE_FW_STR = ".".join(str(part) for part in MIN_GLOBAL_PAUSE_FW)

DEVICE_TYPE_NAMES = {
    0x0B: "Bike Power",
    0x10: "Controls",
    0x11: "FE-C Trainer",
    0x78: "Heart Rate",
    0x79: "Bike Speed & Cadence",
    0x7A: "Bike Cadence",
    0x7B: "Bike Speed",
}


def _cmd_scan(args: argparse.Namespace) -> int:
    device_types = None if args.all else (FEC_DEVICE_TYPE,)
    kind = "ANT+" if args.all else "IRT FE-C"
    print(f"Scanning for {kind} devices for {args.duration:.1f}s...")

    def _on_found(dev: DiscoveredDevice) -> None:
        label = DEVICE_TYPE_NAMES.get(dev.device_type, f"0x{dev.device_type:02X}")
        print(
            f"  Found device_id={dev.device_id}  type={label} (0x{dev.device_type:02X})  "
            f"trans_type=0x{dev.transmission_type:02X}"
        )

    devices = scan_devices(duration=args.duration, device_types=device_types, on_found=_on_found)
    if not devices:
        print("No devices found. Make sure the roller is awake (spin the rollers briefly).")
        return 1
    return 0


def _format_extra(info: IrtExtraInfo) -> str:
    pm = "yes" if info.power_meter_connected else "no"
    return (
        f"servo_position={info.servo_position}  target={info.target}  "
        f"mode={info.resistance_mode}  flywheel_revs={info.flywheel_revs}  "
        f"temp={info.temperature}  pm_connected={pm}"
    )


MAGNET_TYPE_LABELS = {
    "large": "large (30 mm)",
    "small": "small (17 mm)",
}


def _format_mag_cal(cal: IrtMagCal) -> str:
    gap_str = f"+{cal.gap_offset}" if cal.gap_offset > 0 else str(cal.gap_offset)
    uninit = "yes" if cal.uninitialized else "no"
    ver = str(cal.version) if cal.version is not None else "n/a"
    delta_t = f"{cal.drum_delta_t_c:.1f} C" if cal.drum_delta_t_c is not None else "n/a"
    mag_type = MAGNET_TYPE_LABELS.get(cal.magnet_type, "unknown/legacy") if cal.magnet_type is not None else "unknown/legacy"
    return (
        f"gap_offset={gap_str}  k_gap={cal.k_gap:.3f}  "
        f"uninitialized={uninit}  version={ver}  "
        f"drum_delta_t_c={delta_t}  "
        f"magnet_type={mag_type}"
    )


def _cmd_status(args: argparse.Namespace) -> int:
    got_extra = threading.Event()
    latest_extra: list[IrtExtraInfo] = []

    def _on_page(data: list[int]) -> None:
        page = data[0]
        if args.raw:
            hex_str = " ".join(f"{b:02X}" for b in data[:8])
            print(f"[RAW page=0x{page:02X}] {hex_str}")

        if page == PAGE_IRT_EXTRA_INFO:
            info = decode_irt_extra_info(data)
            latest_extra.append(info)
            print(f"[IRT 0x{page:02X}] {_format_extra(info)}")
            got_extra.set()
        elif args.watch and page == PAGE_SPECIFIC_TRAINER_DATA:
            td = decode_specific_trainer_data(data)
            print(f"[PWR 0x19] instant_power={td.instant_power_w}W  event_count={td.event_count}")
        elif args.watch and page == PAGE_GENERAL_FE_DATA:
            fe = decode_general_fe_data(data)
            print(f"[FE  0x10] speed={fe.speed_mps:.2f} m/s")
        elif page == PAGE_COMMAND_STATUS:
            cs = decode_command_status(data)
            print(
                f"[CMD 0x47] last_cmd=0x{cs.last_command:02X}  "
                f"seq={cs.sequence}  status={cs.status_name}"
            )

    target_desc = f"device_id={args.device_id}" if args.device_id else "first matching FE-C roller"
    print(f"Connecting to {target_desc} via FE-C (0x11)...")

    with IrtFecClient(device_id=args.device_id, on_page=_on_page):
        if args.watch:
            print("Streaming telemetry (Ctrl+C to stop)...")
            try:
                while True:
                    time.sleep(0.2)
            except KeyboardInterrupt:
                return 0
        else:
            if not got_extra.wait(timeout=args.timeout):
                print(
                    f"Timed out after {args.timeout:.1f}s waiting for IRT extra info (page 0xF1).",
                    file=sys.stderr,
                )
                return 1
            return 0


def _cmd_servo(args: argparse.Namespace) -> int:
    tracking = threading.Event()
    after_send = threading.Event()
    sent = threading.Event()
    before_pos: list[int] = []
    after_pos: list[int] = []

    def _on_page(data: list[int]) -> None:
        tracking.set()
        page = data[0]
        if page == PAGE_IRT_EXTRA_INFO:
            info = decode_irt_extra_info(data)
            if not sent.is_set():
                before_pos.append(info.servo_position)
            else:
                after_pos.append(info.servo_position)
                print(f"[IRT 0x{page:02X}] {_format_extra(info)}")
                if info.servo_position == args.position or len(after_pos) >= 3:
                    after_send.set()
        elif page == PAGE_COMMAND_STATUS and sent.is_set():
            cs = decode_command_status(data)
            print(f"[CMD 0x47] last_cmd=0x{cs.last_command:02X} status={cs.status_name}")

    payload = encode_set_servo_position(args.position)
    print(f"Connecting to FE-C roller (id={args.device_id or 'any'})...")

    with IrtFecClient(device_id=args.device_id, on_page=_on_page) as client:
        if not tracking.wait(timeout=args.timeout):
            print(
                f"Timed out after {args.timeout:.1f}s waiting to lock onto channel.",
                file=sys.stderr,
            )
            return 1

        if before_pos:
            print(f"Current servo_position={before_pos[-1]}")

        hex_payload = " ".join(f"{b:02X}" for b in payload)
        print(f"Sending set_servo_position({args.position}) -> [{hex_payload}]")
        sent.set()
        client.send_acknowledged(payload)
        print("Acknowledged by device.")

        if not args.no_verify:
            time.sleep(0.5)
            try:
                client.send_acknowledged(
                    encode_request_data_page(PAGE_COMMAND_STATUS), retries=2
                )
            except RuntimeError:
                pass
            if not after_send.wait(timeout=args.timeout):
                print(
                    "Warning: did not receive updated servo telemetry before timeout.",
                    file=sys.stderr,
                )
                return 1
    return 0


def _cmd_simple_ack(args: argparse.Namespace, label: str, payload: list[int]) -> int:
    tracking = threading.Event()

    def _on_page(_data: list[int]) -> None:
        tracking.set()

    with IrtFecClient(device_id=args.device_id, on_page=_on_page) as client:
        if not tracking.wait(timeout=args.timeout):
            print(
                f"Timed out after {args.timeout:.1f}s waiting to lock onto channel.",
                file=sys.stderr,
            )
            return 1
        hex_payload = " ".join(f"{b:02X}" for b in payload)
        print(f"Sending {label} -> [{hex_payload}]")
        client.send_acknowledged(payload)
        print("Acknowledged by device.")
    return 0


def _cmd_sleep(args: argparse.Namespace) -> int:
    payload = encode_device_sleep()
    tracking = threading.Event()

    def _on_page(_data: list[int]) -> None:
        tracking.set()

    with IrtFecClient(device_id=args.device_id, on_page=_on_page) as client:
        if not tracking.wait(timeout=args.timeout):
            print(
                f"Timed out after {args.timeout:.1f}s waiting to lock onto channel.",
                file=sys.stderr,
            )
            return 1
        hex_payload = " ".join(f"{b:02X}" for b in payload)
        print(f"Sending device_sleep -> [{hex_payload}]")
        try:
            client.send_acknowledged(payload, retries=2)
        except AntStickError:
            raise
        except RuntimeError:
            # Firmware enters sd_power_system_off() immediately on RX, so the
            # ACK transfer may fail/timeout even though the roller powered down.
            pass
    print(
        "Sleep command sent. Roller is powering down "
        "(press physical board button to wake)."
    )
    return 0


def _cmd_charger(args: argparse.Namespace) -> int:
    rc = _cmd_simple_ack(args, "toggle_charger", encode_toggle_charger())
    if rc == 0:
        print(
            "Charger toggle sent (blind toggle — no-op without battery charger hardware)."
        )
    return rc


def _cmd_sim(args: argparse.Namespace) -> int:
    has_wind = any(v is not None for v in (args.wind_coeff, args.wind_speed, args.drafting))
    has_track = any(v is not None for v in (args.grade, args.crr))
    if not has_wind and not has_track:
        raise ValueError(
            "Specify at least one simulation parameter "
            "(--grade, --crr, --wind-speed, --wind-coeff, or --drafting)."
        )

    # Validate and encode payloads before opening USB hardware.
    wind_payload = (
        encode_wind_resistance(
            wind_coeff_kg_per_m=args.wind_coeff,
            wind_speed_kmh=args.wind_speed,
            drafting_factor=args.drafting,
        )
        if has_wind
        else None
    )
    track_payload = (
        encode_track_resistance(grade_pct=args.grade, crr=args.crr)
        if has_track
        else None
    )

    tracking = threading.Event()

    def _on_page(_data: list[int]) -> None:
        tracking.set()

    with IrtFecClient(device_id=args.device_id, on_page=_on_page) as client:
        if not tracking.wait(timeout=args.timeout):
            print(
                f"Timed out after {args.timeout:.1f}s waiting to lock onto channel.",
                file=sys.stderr,
            )
            return 1

        if wind_payload is not None:
            hex_wind = " ".join(f"{b:02X}" for b in wind_payload)
            print(f"Sending wind_resistance (0x32) -> [{hex_wind}]")
            client.send_acknowledged(wind_payload)
            print("Acknowledged by device.")

        if wind_payload is not None and track_payload is not None:
            time.sleep(0.15)

        if track_payload is not None:
            hex_track = " ".join(f"{b:02X}" for b in track_payload)
            print(f"Sending track_resistance (0x33) -> [{hex_track}]")
            client.send_acknowledged(track_payload)
            print("Acknowledged by device.")

    return 0


def _cmd_mag_cal(args: argparse.Namespace) -> int:
    # Validate and encode requested writes before opening USB hardware.
    writes: list[tuple[str, list[int]]] = []
    if args.magnet_type is not None:
        writes.append(
            (f"set_magnet_type({args.magnet_type})", encode_set_magnet_type(args.magnet_type))
        )
    if args.set is not None:
        writes.append((f"set_gap_offset({args.set})", encode_set_gap_offset(args.set)))

    tracking = threading.Event()
    accept_mag_cal = threading.Event()
    got_mag_cal = threading.Event()
    latest_cal: list[IrtMagCal] = []

    def _on_page(data: list[int]) -> None:
        tracking.set()
        if data[0] == PAGE_IRT_MAG_CAL and accept_mag_cal.is_set():
            latest_cal.append(decode_irt_mag_cal(data))
            got_mag_cal.set()

    target_desc = f"device_id={args.device_id}" if args.device_id else "first matching FE-C roller"
    print(f"Connecting to {target_desc} via FE-C (0x11)...")

    with IrtFecClient(device_id=args.device_id, on_page=_on_page) as client:
        if not tracking.wait(timeout=args.timeout):
            print(
                f"Timed out after {args.timeout:.1f}s waiting to lock onto channel.",
                file=sys.stderr,
            )
            return 1

        if writes:
            for label, payload in writes:
                hex_payload = " ".join(f"{b:02X}" for b in payload)
                print(f"Sending {label} -> [{hex_payload}]")
                client.send_acknowledged(payload)
                print("Acknowledged by device.")

            if args.no_verify:
                return 0

            time.sleep(0.4)
            accept_mag_cal.set()
            try:
                client.send_acknowledged(
                    encode_request_data_page(PAGE_IRT_MAG_CAL), retries=2
                )
            except RuntimeError:
                pass

            if not got_mag_cal.wait(timeout=args.timeout):
                print(
                    f"Warning: timed out after {args.timeout:.1f}s waiting for magnet "
                    "calibration readback (page 0xF5). Page 0xF5 requires FW >= 2.1.4 "
                    "(FW <= 2.1.3 is write-only).",
                    file=sys.stderr,
                )
                return 0

            cal = latest_cal[-1]
            print(f"[MAG 0x{PAGE_IRT_MAG_CAL:02X}] {_format_mag_cal(cal)}")
            mismatches: list[str] = []
            if args.magnet_type is not None and cal.magnet_type != args.magnet_type:
                mismatches.append(
                    f"magnet_type={cal.magnet_type or 'unknown/legacy'} "
                    f"does not match requested {args.magnet_type}"
                )
            if args.set is not None and cal.gap_offset != args.set:
                mismatches.append(
                    f"gap_offset={cal.gap_offset} does not match requested {args.set}"
                )
            if mismatches:
                print(f"Warning: readback {'; '.join(mismatches)}.", file=sys.stderr)
                return 1
            return 0

        accept_mag_cal.set()
        client.send_acknowledged(encode_request_data_page(PAGE_IRT_MAG_CAL))
        if not got_mag_cal.wait(timeout=args.timeout):
            print(
                f"Timed out after {args.timeout:.1f}s waiting for magnet calibration "
                "(page 0xF5). Page 0xF5 requires FW >= 2.1.4 "
                "(FW <= 2.1.3 is write-only).",
                file=sys.stderr,
            )
            return 1

        cal = latest_cal[-1]
        print(f"[MAG 0x{PAGE_IRT_MAG_CAL:02X}] {_format_mag_cal(cal)}")
        return 0


def _parse_on_off(value: str | None) -> bool | None:
    if value is None:
        return None
    return value == "on"


def _format_ant_channels(settings: IrtSettings, fw_revision: str | None) -> str:
    cfg = decode_ant_channels_from_settings(settings.settings_flags)
    speed_str = "on" if cfg.speed_enabled else "off"
    remote_str = "on" if cfg.remote_enabled else "off"
    fw_str = fw_revision if fw_revision else "unknown"
    line = (
        f"[CH  0x{PAGE_IRT_SETTINGS:02X}] speed={speed_str}  remote={remote_str}  "
        f"fw={fw_str}  settings_flags=0x{settings.settings_flags:02X}"
    )
    if is_fw_at_least(fw_revision, _MIN_BLE_CPS_FW_STR):
        ble_cps_str = "on" if decode_ble_cps_from_settings(settings.settings_flags) else "off"
        line = f"{line}  ble_cps={ble_cps_str}"
    return line


def _check_ant_channels_fw_gate(fw_revision: str | None) -> int:
    if is_fw_at_least(fw_revision, _MIN_ANT_CHANNELS_FW_STR):
        return 0
    if not fw_revision:
        print(
            f"Error: could not read firmware version; writing ANT+ channels "
            f"requires FW >= {_MIN_ANT_CHANNELS_FW_STR} (aborting fail-closed).",
            file=sys.stderr,
        )
    else:
        print(
            f"Error: firmware {fw_revision} does not support configurable ANT+ channels "
            f"(requires FW >= {_MIN_ANT_CHANNELS_FW_STR}).",
            file=sys.stderr,
        )
    return 2


def _check_ble_cps_fw_gate(fw_revision: str | None) -> int:
    if is_fw_at_least(fw_revision, _MIN_BLE_CPS_FW_STR):
        return 0
    if not fw_revision:
        print(
            f"Error: could not read firmware version; writing BLE CPS setting "
            f"requires FW >= {_MIN_BLE_CPS_FW_STR} (aborting fail-closed).",
            file=sys.stderr,
        )
    else:
        print(
            f"Error: firmware {fw_revision} does not support configurable BLE CPS "
            f"(requires FW >= {_MIN_BLE_CPS_FW_STR}).",
            file=sys.stderr,
        )
    return 2


def _check_global_pause_fw_gate(fw_revision: str | None) -> int:
    if is_fw_at_least(fw_revision, _MIN_GLOBAL_PAUSE_FW_STR):
        return 0
    if not fw_revision:
        print(
            f"Error: could not read firmware version; global pause/resume "
            f"requires FW >= {_MIN_GLOBAL_PAUSE_FW_STR} (aborting fail-closed).",
            file=sys.stderr,
        )
    else:
        print(
            f"Error: firmware {fw_revision} does not support global pause/resume "
            f"(requires FW >= {_MIN_GLOBAL_PAUSE_FW_STR}).",
            file=sys.stderr,
        )
    return 2


def _resolve_next_channels(
    current: IrtSettings,
    req_speed: bool | None,
    req_remote: bool | None,
) -> tuple[bool, bool, list[int]]:
    cfg = decode_ant_channels_from_settings(current.settings_flags)
    next_speed = cfg.speed_enabled if req_speed is None else req_speed
    next_remote = cfg.remote_enabled if req_remote is None else req_remote
    return next_speed, next_remote, encode_set_ant_channels(next_speed, next_remote)


def _check_channel_mismatches(
    settings: IrtSettings,
    expected_speed: bool | None,
    expected_remote: bool | None,
    expected_ble_cps: bool | None = None,
) -> list[str]:
    cfg = decode_ant_channels_from_settings(settings.settings_flags)
    mismatches: list[str] = []
    if expected_speed is not None and cfg.speed_enabled != expected_speed:
        mismatches.append(
            f"speed={'on' if cfg.speed_enabled else 'off'} "
            f"does not match requested {'on' if expected_speed else 'off'}"
        )
    if expected_remote is not None and cfg.remote_enabled != expected_remote:
        mismatches.append(
            f"remote={'on' if cfg.remote_enabled else 'off'} "
            f"does not match requested {'on' if expected_remote else 'off'}"
        )
    if expected_ble_cps is not None:
        actual_ble_cps = decode_ble_cps_from_settings(settings.settings_flags)
        if actual_ble_cps != expected_ble_cps:
            mismatches.append(
                f"ble_cps={'on' if actual_ble_cps else 'off'} "
                f"does not match requested {'on' if expected_ble_cps else 'off'}"
            )
    return mismatches


def _channels_ant(
    args: argparse.Namespace,
    req_speed: bool | None,
    req_remote: bool | None,
    req_ble_cps: bool | None = None,
) -> int:
    write_ant_ch = (req_speed is not None) or (req_remote is not None)
    write_ble_cps = req_ble_cps is not None
    is_write = write_ant_ch or write_ble_cps
    tracking = threading.Event()
    got_product = threading.Event()
    accept_settings = threading.Event()
    got_settings = threading.Event()
    latest_product: list[ProductInfo] = []
    latest_settings: list[IrtSettings] = []

    def _on_page(data: list[int]) -> None:
        tracking.set()
        page = data[0]
        if page == PAGE_PRODUCT_INFO:
            latest_product.append(decode_product_info(data))
            got_product.set()
        elif page == PAGE_IRT_SETTINGS and accept_settings.is_set():
            latest_settings.append(decode_irt_settings(data))
            got_settings.set()

    def _request_settings_page(client: IrtFecClient, retries: int = 5) -> IrtSettings | None:
        accept_settings.clear()
        got_settings.clear()
        latest_settings.clear()
        accept_settings.set()
        try:
            client.send_acknowledged(
                encode_request_data_page(PAGE_IRT_SETTINGS), retries=retries
            )
        except AntStickError:
            raise
        except RuntimeError:
            pass
        if not got_settings.wait(timeout=args.timeout):
            return None
        return latest_settings[-1]

    with IrtFecClient(device_id=args.device_id, on_page=_on_page) as client:
        if not tracking.wait(timeout=args.timeout):
            print(
                f"Timed out after {args.timeout:.1f}s waiting to lock onto channel.",
                file=sys.stderr,
            )
            return 1

        if not got_product.is_set():
            try:
                client.send_acknowledged(encode_request_data_page(PAGE_PRODUCT_INFO))
            except AntStickError:
                raise
            except RuntimeError:
                pass
            got_product.wait(timeout=args.timeout)

        fw_revision = latest_product[-1].sw_revision if latest_product else None
        if write_ant_ch:
            gate_rc = _check_ant_channels_fw_gate(fw_revision)
            if gate_rc != 0:
                return gate_rc
        if write_ble_cps:
            gate_rc = _check_ble_cps_fw_gate(fw_revision)
            if gate_rc != 0:
                return gate_rc

        current = _request_settings_page(client)
        if current is None:
            print(
                f"Timed out after {args.timeout:.1f}s waiting for IRT settings (page 0xF2).",
                file=sys.stderr,
            )
            return 1

        if not is_write:
            print(_format_ant_channels(current, fw_revision))
            return 0

        expected_speed: bool | None = None
        expected_remote: bool | None = None
        if write_ant_ch:
            expected_speed, expected_remote, payload = _resolve_next_channels(
                current, req_speed, req_remote
            )
            hex_payload = " ".join(f"{b:02X}" for b in payload)
            print(
                f"Sending set_ant_channels(speed={'on' if expected_speed else 'off'}, "
                f"remote={'on' if expected_remote else 'off'}) -> [{hex_payload}]"
            )
            client.send_acknowledged(payload)
            print("Acknowledged by device.")

        if write_ble_cps and req_ble_cps is not None:
            cps_payload = encode_set_ble_cps(req_ble_cps)
            hex_payload = " ".join(f"{b:02X}" for b in cps_payload)
            print(
                f"Sending set_ble_cps(ble_cps={'on' if req_ble_cps else 'off'}) -> [{hex_payload}]"
            )
            client.send_acknowledged(cps_payload)
            print("Acknowledged by device.")

        if args.no_verify:
            return 0

        time.sleep(0.4)
        verified = _request_settings_page(client, retries=2)
        if verified is None:
            print(
                f"Warning: timed out after {args.timeout:.1f}s waiting for IRT settings "
                "readback (page 0xF2).",
                file=sys.stderr,
            )
            return 1

        print(_format_ant_channels(verified, fw_revision))
        mismatches = _check_channel_mismatches(
            verified, expected_speed, expected_remote, req_ble_cps
        )
        if mismatches:
            print(f"Warning: readback {'; '.join(mismatches)}.", file=sys.stderr)
            return 1
        return 0


async def _channels_ble(
    args: argparse.Namespace,
    req_speed: bool | None,
    req_remote: bool | None,
    req_ble_cps: bool | None = None,
) -> int:
    write_ant_ch = (req_speed is not None) or (req_remote is not None)
    write_ble_cps = req_ble_cps is not None
    is_write = write_ant_ch or write_ble_cps
    async with BleAdminClient(address=args.address, timeout=args.timeout) as client:
        fw_revision = await client.read_fw_version()
        if write_ant_ch:
            gate_rc = _check_ant_channels_fw_gate(fw_revision)
            if gate_rc != 0:
                return gate_rc
        if write_ble_cps:
            gate_rc = _check_ble_cps_fw_gate(fw_revision)
            if gate_rc != 0:
                return gate_rc

        current = decode_irt_settings(await client.request_page(PAGE_IRT_SETTINGS))
        if not is_write:
            print(_format_ant_channels(current, fw_revision))
            return 0

        expected_speed: bool | None = None
        expected_remote: bool | None = None
        if write_ant_ch:
            expected_speed, expected_remote, payload = _resolve_next_channels(
                current, req_speed, req_remote
            )
            hex_payload = " ".join(f"{b:02X}" for b in payload)
            print(
                f"Sending set_ant_channels(speed={'on' if expected_speed else 'off'}, "
                f"remote={'on' if expected_remote else 'off'}) -> [{hex_payload}]"
            )
            await client.send_command(payload)
            print("Acknowledged by device.")

        if write_ble_cps and req_ble_cps is not None:
            cps_payload = encode_set_ble_cps(req_ble_cps)
            hex_payload = " ".join(f"{b:02X}" for b in cps_payload)
            print(
                f"Sending set_ble_cps(ble_cps={'on' if req_ble_cps else 'off'}) -> [{hex_payload}]"
            )
            await client.send_command(cps_payload)
            print("Acknowledged by device.")

        if args.no_verify:
            return 0

        verified = decode_irt_settings(await client.request_page(PAGE_IRT_SETTINGS))
        print(_format_ant_channels(verified, fw_revision))
        mismatches = _check_channel_mismatches(
            verified, expected_speed, expected_remote, req_ble_cps
        )
        if mismatches:
            print(f"Warning: readback {'; '.join(mismatches)}.", file=sys.stderr)
            return 1
        return 0


def _cmd_channels(args: argparse.Namespace) -> int:
    req_speed = _parse_on_off(args.speed)
    req_remote = _parse_on_off(args.remote)
    req_ble_cps = _parse_on_off(args.ble_cps)
    if args.ble:
        try:
            return asyncio.run(_channels_ble(args, req_speed, req_remote, req_ble_cps))
        except (TimeoutError, RuntimeError, BleakError) as exc:
            print(f"Error: {exc}", file=sys.stderr)
            return 1
    return _channels_ant(args, req_speed, req_remote, req_ble_cps)


def _pause_ant(args: argparse.Namespace, paused: bool) -> int:
    payload = encode_pause_control(paused)
    tracking = threading.Event()
    got_product = threading.Event()
    latest_product: list[ProductInfo] = []

    def _on_page(data: list[int]) -> None:
        tracking.set()
        if data[0] == PAGE_PRODUCT_INFO:
            latest_product.append(decode_product_info(data))
            got_product.set()

    with IrtFecClient(device_id=args.device_id, on_page=_on_page) as client:
        if not tracking.wait(timeout=args.timeout):
            print(
                f"Timed out after {args.timeout:.1f}s waiting to lock onto channel.",
                file=sys.stderr,
            )
            return 1

        if not got_product.is_set():
            try:
                client.send_acknowledged(encode_request_data_page(PAGE_PRODUCT_INFO))
            except AntStickError:
                raise
            except RuntimeError:
                pass
            got_product.wait(timeout=args.timeout)

        fw_revision = latest_product[-1].sw_revision if latest_product else None
        gate_rc = _check_global_pause_fw_gate(fw_revision)
        if gate_rc != 0:
            return gate_rc

        hex_payload = " ".join(f"{b:02X}" for b in payload)
        action = "pause" if paused else "resume"
        print(f"Sending pause_control({action}) -> [{hex_payload}]")
        client.send_acknowledged(payload)
        print("Acknowledged by device.")

    if paused:
        print(
            "Global pause enabled (servo parked to 2000; "
            "resistance commands locked out until resume)."
        )
    else:
        print("Global pause cleared (previous resistance mode/target restored).")
    return 0


async def _pause_ble(args: argparse.Namespace, paused: bool) -> int:
    payload = encode_pause_control(paused)
    async with BleAdminClient(address=args.address, timeout=args.timeout) as client:
        fw_revision = await client.read_fw_version()
        gate_rc = _check_global_pause_fw_gate(fw_revision)
        if gate_rc != 0:
            return gate_rc

        hex_payload = " ".join(f"{b:02X}" for b in payload)
        action = "pause" if paused else "resume"
        print(f"Sending pause_control({action}) -> [{hex_payload}]")
        await client.send_command(payload)
        print("Acknowledged by device.")

    if paused:
        print(
            "Global pause enabled (servo parked to 2000; "
            "resistance commands locked out until resume)."
        )
    else:
        print("Global pause cleared (previous resistance mode/target restored).")
    return 0


def _cmd_pause(args: argparse.Namespace, paused: bool) -> int:
    if args.ble:
        try:
            return asyncio.run(_pause_ble(args, paused))
        except (TimeoutError, RuntimeError, BleakError) as exc:
            print(f"Error: {exc}", file=sys.stderr)
            return 1
    return _pause_ant(args, paused)


def _cmd_erg_baseline(args: argparse.Namespace) -> int:
    from .erg import (
        aggregate_fleet_baseline,
        compute_baseline_metrics,
        format_fleet_markdown,
        load_ride_log,
        metrics_to_dict,
    )

    rides = []
    for file_path in args.files:
        log = load_ride_log(file_path)
        rides.append(
            compute_baseline_metrics(
                log,
                magnet_type_override=args.magnet_type,
                lag_s=args.lag_s,
            )
        )

    fleet = aggregate_fleet_baseline(rides)
    if args.json:
        output = json.dumps(metrics_to_dict(rides, fleet), indent=2) + "\n"
    else:
        output = format_fleet_markdown(rides, fleet)

    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(output, encoding="utf-8")

    print(output, end="")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="irt",
        description="CLI for Inside Ride (IRT) rollers over ANT+ FE-C.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_scan = sub.add_parser("scan", help="Scan for nearby ANT+ FE-C devices")
    p_scan.add_argument("--duration", type=float, default=8.0, help="Scan duration in seconds")
    p_scan.add_argument("--all", action="store_true", help="Show all ANT+ devices, not just FE-C")

    def _add_conn_args(p: argparse.ArgumentParser) -> None:
        p.add_argument("--device-id", type=int, default=0, help="ANT+ device ID (0 = wildcard)")
        p.add_argument("--timeout", type=float, default=10.0, help="Timeout in seconds")

    p_status = sub.add_parser("status", help="Read current servo position and IRT telemetry")
    _add_conn_args(p_status)
    p_status.add_argument("--watch", action="store_true", help="Stream updates until Ctrl+C")
    p_status.add_argument("--raw", action="store_true", help="Print raw 8-byte ANT+ payloads")

    p_servo = sub.add_parser("servo", help="Move servo to an absolute position (0..65535)")
    p_servo.add_argument("position", type=int, help="Target servo position (0..65535)")
    _add_conn_args(p_servo)
    p_servo.add_argument(
        "--no-verify",
        action="store_true",
        help="Exit right after ACK without waiting for updated servo telemetry",
    )

    p_mag_cal = sub.add_parser(
        "mag-cal",
        help="Read (page 0xF5) or write (0xF0/0x67) magnet calibration gap_offset / magnet_type",
    )
    _add_conn_args(p_mag_cal)
    p_mag_cal.add_argument(
        "--set",
        type=int,
        default=None,
        metavar="OFFSET",
        help="Write magnet gap_offset in 0.1%% steps (-750..1500, -1 reserved)",
    )
    p_mag_cal.add_argument(
        "--magnet-type",
        choices=["large", "small"],
        default=None,
        help="Write magnet type: large (30 mm) or small (17 mm)",
    )
    p_mag_cal.add_argument(
        "--no-verify",
        action="store_true",
        help="With --set/--magnet-type, exit right after ACK without requesting page 0xF5 readback",
    )

    p_ch = sub.add_parser(
        "channels",
        help="Read or configure optional radio profiles (ANT+ Speed/Remote and BLE CPS 0x1818)",
    )
    p_ch.add_argument(
        "--speed",
        choices=["on", "off"],
        default=None,
        help="Enable or disable ANT+ Bike Speed broadcast (Ch 3)",
    )
    p_ch.add_argument(
        "--remote",
        choices=["on", "off"],
        default=None,
        help="Enable or disable ANT+ Handlebar Remote Control (Ch 2)",
    )
    p_ch.add_argument(
        "--ble-cps",
        dest="ble_cps",
        choices=["on", "off"],
        default=None,
        help="Enable or disable legacy BLE Cycling Power Service (0x1818; default off, FW >= 2.7.0)",
    )
    ch_transport = p_ch.add_mutually_exclusive_group()
    ch_transport.add_argument(
        "--ant",
        action="store_true",
        help="Use ANT+ FE-C transport (default)",
    )
    ch_transport.add_argument(
        "--ble",
        action="store_true",
        help="Use BLE IRT Admin transport",
    )
    _add_conn_args(p_ch)
    p_ch.add_argument(
        "--address",
        default=None,
        help="Optional BLE MAC address (for --ble; auto-scans if omitted)",
    )
    p_ch.add_argument(
        "--no-verify",
        action="store_true",
        help="With --speed/--remote, exit right after ACK without re-reading page 0xF2",
    )

    p_blink = sub.add_parser("blink", help="Blink the IRT device LED")
    _add_conn_args(p_blink)

    p_res = sub.add_parser("resistance", help="Set FE-C basic resistance (0..100%%)")
    p_res.add_argument("percent", type=float, help="Resistance percentage (0..100)")
    _add_conn_args(p_res)

    p_pwr = sub.add_parser("power", help="Set FE-C ERG target power in watts")
    p_pwr.add_argument("watts", type=float, help="Target power in watts (0..4000)")
    _add_conn_args(p_pwr)

    p_sim = sub.add_parser(
        "sim",
        help="Set FE-C simulation parameters (track 0x33 and/or wind 0x32)",
    )
    p_sim.add_argument("--grade", type=float, default=None, help="Simulated road grade in percent (-200..200)")
    p_sim.add_argument("--crr", type=float, default=None, help="Rolling resistance coefficient Crr (0..0.0127)")
    p_sim.add_argument("--wind-speed", type=float, default=None, help="Wind speed in km/h (-127..127; + headwind)")
    p_sim.add_argument("--wind-coeff", type=float, default=None, help="Wind resistance coefficient CdA*rho in kg/m (0..1.86)")
    p_sim.add_argument("--drafting", type=float, default=None, help="Drafting factor (0.00..1.00)")
    _add_conn_args(p_sim)

    def _add_dual_transport_args(p: argparse.ArgumentParser) -> None:
        transport = p.add_mutually_exclusive_group()
        transport.add_argument(
            "--ant",
            action="store_true",
            help="Use ANT+ FE-C transport (default)",
        )
        transport.add_argument(
            "--ble",
            action="store_true",
            help="Use BLE IRT Admin transport",
        )
        _add_conn_args(p)
        p.add_argument(
            "--address",
            default=None,
            help="Optional BLE MAC address (for --ble; auto-scans if omitted)",
        )

    p_pause = sub.add_parser(
        "pause",
        help="Engage global firmware pause (park servo to 2000 and lock out resistance commands; FW >= 2.9.0)",
    )
    _add_dual_transport_args(p_pause)

    p_resume = sub.add_parser(
        "resume",
        help="Resume from global firmware pause and restore prior mode/target (FW >= 2.9.0)",
    )
    _add_dual_transport_args(p_resume)

    p_sleep = sub.add_parser(
        "sleep",
        help="Put the IRT roller into deep sleep (press physical board button to wake)",
    )
    _add_conn_args(p_sleep)

    p_charger = sub.add_parser(
        "charger",
        help="Toggle the IRT battery charger (blind toggle; no-op without charger hardware)",
    )
    _add_conn_args(p_charger)

    p_dfu = sub.add_parser("dfu", help="Flash firmware (.zip or .bin) over Nordic Legacy BLE DFU")
    p_dfu.add_argument("file", help="Path to Nordic DFU .zip package or raw .bin file")
    p_dfu.add_argument(
        "--reboot",
        action="store_true",
        help="Send ANT+ reboot-to-DFU command (0xF0/0x64) before flashing over BLE",
    )
    p_dfu.add_argument("--device-id", type=int, default=0, help="ANT+ device ID (for --reboot)")
    p_dfu.add_argument("--address", default=None, help="Optional BLE MAC address (auto-scans if omitted)")
    p_dfu.add_argument("--timeout", type=float, default=10.0, help="Scan/connect timeout in seconds")

    # Offline Phase 20 ERG analysis commands (pure Python, no optional extras required)
    p_erg = sub.add_parser(
        "erg",
        help="Offline Phase 20 ERG analysis, v2.9.6 replay, and A0 baseline reports",
    )
    erg_sub = p_erg.add_subparsers(dest="erg_command", required=True)
    p_erg_base = erg_sub.add_parser(
        "baseline",
        help="Compute Phase 20 §9 A0 baseline ERG metrics across one or more ride logs",
    )
    p_erg_base.add_argument(
        "files",
        nargs="+",
        help="One or more ANT+ JSONL, BLE JSONL, or Calibration Lab CSV ride logs",
    )
    p_erg_base.add_argument(
        "--out",
        default=None,
        metavar="FILE",
        help="Optional output path to write the Markdown or JSON report",
    )
    p_erg_base.add_argument(
        "--json",
        action="store_true",
        help="Emit structured JSON instead of Markdown",
    )
    p_erg_base.add_argument(
        "--magnet-type",
        choices=["auto", "large", "small"],
        default="auto",
        help="Override magnet type for v2.9.6 replay (default: auto from log metadata)",
    )
    p_erg_base.add_argument(
        "--lag-s",
        type=float,
        default=0.0,
        help="PM lag alignment offset in seconds (default: 0.0)",
    )

    # Offline physics model & calibration analysis (lazy imports; requires irt-cli[analysis] / [plots])
    sub.add_parser(
        "analyze",
        help="Run full eddy-current, inertia, and thermal model fit (requires irt-cli[analysis])",
        add_help=False,
    )
    sub.add_parser(
        "coastdown",
        help="Analyze a single coastdown CSV or ANT+ JSONL file (requires irt-cli[analysis])",
        add_help=False,
    )
    sub.add_parser(
        "dashboard",
        help="Generate the interactive HTML model explorer dashboard (requires irt-cli[analysis])",
        add_help=False,
    )

    return parser


def _run_model_subcommand(module_name: str, extra_name: str, sub_argv: list[str]) -> int:
    """Lazily import and execute an ``irt_cli.model.*`` CLI entrypoint."""
    import importlib

    try:
        mod = importlib.import_module(f"irt_cli.model.{module_name}")
    except ModuleNotFoundError as exc:
        missing = exc.name or "analysis dependencies"
        print(
            f"Error: missing optional dependency '{missing}' for this command.\n"
            f"Install with: uv sync --extra {extra_name}  (or: pip install 'irt-cli[{extra_name}]')",
            file=sys.stderr,
        )
        return 2
    rc = mod.main(sub_argv)
    return int(rc) if rc is not None else 0


def main(argv: list[str] | None = None) -> int:
    raw_argv = list(sys.argv[1:] if argv is None else argv)
    if raw_argv and raw_argv[0] in ("analyze", "coastdown", "dashboard"):
        cmd = raw_argv[0]
        sub_argv = raw_argv[1:]
        if cmd == "analyze":
            return _run_model_subcommand("analyze", "analysis", sub_argv)
        if cmd == "coastdown":
            return _run_model_subcommand("analyze_coastdown", "analysis", sub_argv)
        return _run_model_subcommand("build_dashboard", "analysis", sub_argv)

    parser = build_parser()
    args = parser.parse_args(raw_argv)

    try:
        if args.command == "scan":
            return _cmd_scan(args)
        if args.command == "status":
            return _cmd_status(args)
        if args.command == "servo":
            return _cmd_servo(args)
        if args.command == "mag-cal":
            return _cmd_mag_cal(args)
        if args.command == "channels":
            return _cmd_channels(args)
        if args.command == "blink":
            return _cmd_simple_ack(args, "blink_led", encode_blink_led())
        if args.command == "resistance":
            return _cmd_simple_ack(
                args,
                f"basic_resistance({args.percent}%)",
                encode_basic_resistance(args.percent),
            )
        if args.command == "power":
            return _cmd_simple_ack(
                args,
                f"target_power({args.watts}W)",
                encode_target_power(args.watts),
            )
        if args.command == "sim":
            return _cmd_sim(args)
        if args.command == "pause":
            return _cmd_pause(args, True)
        if args.command == "resume":
            return _cmd_pause(args, False)
        if args.command == "sleep":
            return _cmd_sleep(args)
        if args.command == "charger":
            return _cmd_charger(args)
        if args.command == "erg":
            if args.erg_command == "baseline":
                return _cmd_erg_baseline(args)
        if args.command == "dfu":
            pkg = load_dfu_package(args.file)
            if args.reboot:
                rc = _cmd_simple_ack(
                    args, "enter_dfu_mode", encode_irt_specific_command(IRT_CMD_SET_DFU)
                )
                if rc != 0:
                    return rc
                print("Waiting 2s for roller to enter BLE DFU bootloader...")
                time.sleep(2.0)
            asyncio.run(flash_dfu(pkg, address=args.address, timeout=args.timeout))
            return 0
    except AntStickError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 2
    except FileNotFoundError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 2
    except ValueError as exc:
        print(f"Invalid argument: {exc}", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        return 130

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
