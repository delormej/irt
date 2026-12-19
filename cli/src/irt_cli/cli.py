"""Command-line interface for Inside Ride (IRT) rollers over ANT+ FE-C."""

from __future__ import annotations

import argparse
import asyncio
import sys
import threading
import time

from .ant_transport import AntStickError, DiscoveredDevice, IrtFecClient, scan_devices
from .dfu import flash_dfu, load_dfu_package
from .protocol import (
    FEC_DEVICE_TYPE,
    IRT_CMD_SET_DFU,
    PAGE_COMMAND_STATUS,
    PAGE_GENERAL_FE_DATA,
    PAGE_IRT_EXTRA_INFO,
    PAGE_SPECIFIC_TRAINER_DATA,
    IrtExtraInfo,
    decode_command_status,
    decode_general_fe_data,
    decode_irt_extra_info,
    decode_specific_trainer_data,
    encode_basic_resistance,
    encode_blink_led,
    encode_irt_specific_command,
    encode_request_data_page,
    encode_set_servo_position,
    encode_target_power,
)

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

    p_blink = sub.add_parser("blink", help="Blink the IRT device LED")
    _add_conn_args(p_blink)

    p_res = sub.add_parser("resistance", help="Set FE-C basic resistance (0..100%%)")
    p_res.add_argument("percent", type=float, help="Resistance percentage (0..100)")
    _add_conn_args(p_res)

    p_pwr = sub.add_parser("power", help="Set FE-C ERG target power in watts")
    p_pwr.add_argument("watts", type=float, help="Target power in watts (0..4000)")
    _add_conn_args(p_pwr)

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
    except ValueError as exc:
        print(f"Invalid argument: {exc}", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        return 130

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
