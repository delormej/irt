#!/usr/bin/env python3
"""Flash an Inside Ride e-Motion nRF51 bootloader (.bin) OTA over BLE DFU.

Uses Nordic Legacy BLE DFU (SDK 7.x / S310) in Bootloader mode (0x02) with
bleak. Auto-detects whether the target currently advertises the legacy Nordic
UUID (bootloader <= v1.2) or the Inside Ride custom UUID (bootloader v1.3+).

Run with the cli virtualenv (which has bleak installed):
  ./cli/.venv/bin/python .agents/skills/irt-bootloader-ota/scripts/flash_bootloader_ota.py
"""

from __future__ import annotations

import argparse
import asyncio
import pathlib
import shutil
import struct
import subprocess
import sys

from bleak import BleakClient, BleakScanner

REPO_ROOT = pathlib.Path(__file__).resolve().parents[4]
DEFAULT_BIN = (
    REPO_ROOT / "firmware" / "bootloader" / "_build" / "IRT_BOOTLOADER_1_3_1.bin"
)

LEGACY_SVC = "00001530-1212-efde-1523-785feabcd123"
LEGACY_CP = "00001531-1212-efde-1523-785feabcd123"
LEGACY_PKT = "00001532-1212-efde-1523-785feabcd123"

CUSTOM_SVC = "00001530-6972-4d30-a1b2-496e73696465"
CUSTOM_CP = "00001531-6972-4d30-a1b2-496e73696465"
CUSTOM_PKT = "00001532-6972-4d30-a1b2-496e73696465"

OP_START_DFU = 0x01
OP_INIT_PARAMS = 0x02
OP_RECEIVE_IMAGE = 0x03
OP_VALIDATE = 0x04
OP_ACTIVATE_RESET = 0x05
OP_PKT_RCPT_NOTIF_REQ = 0x08
OP_RESPONSE_CODE = 0x10

IMAGE_TYPE_BOOTLOADER = 0x02
CHUNK_SIZE = 20
PRN_INTERVAL = 10

BOOTLOADER_START = 0x0003B400
BOOTLOADER_SETTINGS = 0x0003FC00
EXPECTED_SP = 0x20003F80

DFU_STATUS_NAMES = {
    1: "SUCCESS",
    2: "INVALID_STATE",
    3: "NOT_SUPPORTED",
    4: "DATA_SIZE_EXCEEDS_LIMIT",
    5: "CRC_ERROR",
    6: "OPERATION_FAILED",
}


def crc16_ccitt(data: bytes) -> int:
    """Nordic SDK crc16_compute (CCITT, init 0xFFFF)."""
    crc = 0xFFFF
    for b in data:
        crc = ((crc >> 8) & 0xFF) | ((crc << 8) & 0xFFFF)
        crc ^= b
        crc ^= (crc & 0xFF) >> 4
        crc ^= (crc << 12) & 0xFFFF
        crc ^= ((crc & 0xFF) << 5) & 0xFFFF
    return crc & 0xFFFF


def load_and_validate_bin(bin_path: pathlib.Path, allow_any_sp: bool = False) -> bytes:
    if not bin_path.is_file():
        raise FileNotFoundError(f"Bootloader binary not found: {bin_path}")

    fw = bin_path.read_bytes()
    if len(fw) < 32:
        raise ValueError(f"Bootloader binary too small: {len(fw)} bytes")

    sp, reset_vec = struct.unpack("<II", fw[:8])
    max_size = BOOTLOADER_SETTINGS - BOOTLOADER_START
    crc = crc16_ccitt(fw)
    print(
        f"Bootloader image: {bin_path.name} ({len(fw)} bytes, "
        f"SP=0x{sp:08x}, Reset=0x{reset_vec:08x}, CRC16=0x{crc:04x})"
    )

    if len(fw) % 4 != 0:
        raise ValueError(f"Image size {len(fw)} is not 4-byte aligned")
    if len(fw) > max_size:
        raise ValueError(f"Image size {len(fw)} exceeds bootloader region ({max_size} bytes)")
    if not allow_any_sp and sp != EXPECTED_SP:
        raise ValueError(
            f"Unexpected initial SP 0x{sp:08x} (expected 0x{EXPECTED_SP:08x}; "
            "pass --allow-any-sp to override)"
        )
    if not (BOOTLOADER_START <= reset_vec < BOOTLOADER_SETTINGS):
        raise ValueError(
            f"Reset vector 0x{reset_vec:08x} outside bootloader flash "
            f"[0x{BOOTLOADER_START:08x}, 0x{BOOTLOADER_SETTINGS:08x})"
        )

    return fw


async def find_dfu_device(address: str | None, timeout: float) -> tuple[str, str]:
    """Scan BLE for an IRT DFU bootloader and return (address, name)."""
    print(f"Scanning BLE for IRT DFU device (timeout={timeout:.1f}s)...")
    devs = await BleakScanner.discover(timeout=timeout, return_adv=True)
    matches = []
    for addr, (dev, adv) in devs.items():
        name = dev.name or adv.local_name or ""
        uuids = [u.lower() for u in (adv.service_uuids or [])]
        if address:
            if addr.lower() == address.lower():
                return addr, name
        elif (
            LEGACY_SVC in uuids
            or CUSTOM_SVC in uuids
            or "irt dfu" in name.lower()
            or "dfutarg" in name.lower()
        ):
            matches.append((adv.rssi or -999, addr, name, uuids))

    if address:
        raise RuntimeError(f"Target BLE address {address} not found while scanning")
    if not matches:
        raise RuntimeError(
            "No IRT DFU device found. Ensure the roller is in DFU mode "
            "(single back red LED solid)."
        )

    matches.sort(reverse=True)
    rssi, addr, name, uuids = matches[0]
    print(f"Found DFU target: {addr} name={name!r} rssi={rssi} uuids={uuids}")
    return addr, name


def resolve_dfu_chars(client: BleakClient) -> tuple[str, str, str]:
    """Return (label, cp_uuid, pkt_uuid) from connected GATT services."""
    char_uuids = {
        c.uuid.lower()
        for s in client.services
        for c in s.characteristics
    }
    if CUSTOM_CP in char_uuids and CUSTOM_PKT in char_uuids:
        return "Inside Ride custom v1.3+", CUSTOM_CP, CUSTOM_PKT
    if LEGACY_CP in char_uuids and LEGACY_PKT in char_uuids:
        return "Legacy Nordic (<= v1.2)", LEGACY_CP, LEGACY_PKT
    raise RuntimeError(
        f"Connected device does not expose known DFU characteristics. Found: {sorted(char_uuids)}"
    )


def clear_bluez_cache(addr: str) -> None:
    if shutil.which("bluetoothctl") is None:
        return
    print(f"Clearing BlueZ GATT cache for {addr}...")
    subprocess.run(
        ["bluetoothctl", "remove", addr],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )


async def flash_bootloader(
    fw: bytes,
    address: str | None,
    timeout: float,
    skip_cache_clear: bool,
) -> None:
    addr, _ = await find_dfu_device(address, timeout)

    # 20-byte (4-byte aligned) init packet matching firmware/deploy/application.dat format.
    init_pkt = bytes(16) + struct.pack("<HH", 0xFFFE, crc16_ccitt(fw))
    assert len(init_pkt) == 20

    q: asyncio.Queue[bytes] = asyncio.Queue()

    def on_notify(_sender: object, data: bytearray) -> None:
        q.put_nowait(bytes(data))

    async def wait_resp(op: int, wait_timeout: float = 25.0) -> None:
        while True:
            msg = await asyncio.wait_for(q.get(), timeout=wait_timeout)
            if len(msg) >= 3 and msg[0] == OP_RESPONSE_CODE and msg[1] == op:
                status = msg[2]
                if status != 1:
                    name = DFU_STATUS_NAMES.get(status, str(status))
                    raise RuntimeError(f"DFU op 0x{op:02x} failed: {name} (code={status})")
                return

    async with BleakClient(addr, timeout=15.0) as client:
        label, dfu_cp, dfu_pkt = resolve_dfu_chars(client)
        print(f"Connected to {addr} using {label} DFU UUIDs")
        await client.start_notify(dfu_cp, on_notify)

        print("1/5 Starting Bootloader DFU (mode=0x02) & erasing staging bank...")
        await client.write_gatt_char(dfu_cp, bytes([OP_START_DFU, IMAGE_TYPE_BOOTLOADER]), response=True)
        await client.write_gatt_char(dfu_pkt, struct.pack("<III", 0, len(fw), 0), response=False)
        await wait_resp(OP_START_DFU, wait_timeout=25.0)

        print("2/5 Sending 20-byte init packet...")
        await client.write_gatt_char(dfu_cp, bytes([OP_INIT_PARAMS, 0x00]), response=True)
        await client.write_gatt_char(dfu_pkt, init_pkt, response=False)
        await client.write_gatt_char(dfu_cp, bytes([OP_INIT_PARAMS, 0x01]), response=True)
        await wait_resp(OP_INIT_PARAMS)

        await client.write_gatt_char(
            dfu_cp,
            struct.pack("<BH", OP_PKT_RCPT_NOTIF_REQ, PRN_INTERVAL),
            response=True,
        )

        print("3/5 Uploading bootloader image...")
        await client.write_gatt_char(dfu_cp, bytes([OP_RECEIVE_IMAGE]), response=True)
        pkts = 0
        for off in range(0, len(fw), CHUNK_SIZE):
            chunk = fw[off : off + CHUNK_SIZE]
            await client.write_gatt_char(dfu_pkt, chunk, response=False)
            pkts += 1
            sent = min(off + CHUNK_SIZE, len(fw))
            if pkts >= PRN_INTERVAL and sent < len(fw):
                pkts = 0
                notif = await asyncio.wait_for(q.get(), timeout=10.0)
                if notif[0] == OP_RESPONSE_CODE and notif[2] != 1:
                    raise RuntimeError(f"Aborted during upload: {notif.hex()}")
        await wait_resp(OP_RECEIVE_IMAGE, wait_timeout=20.0)
        print(f"    Uploaded {len(fw)} / {len(fw)} bytes")

        print("4/5 Validating bootloader image...")
        await client.write_gatt_char(dfu_cp, bytes([OP_VALIDATE]), response=True)
        await wait_resp(OP_VALIDATE)

        print("5/5 Activating bootloader & rebooting (MBR copy)...")
        try:
            await client.write_gatt_char(dfu_cp, bytes([OP_ACTIVATE_RESET]), response=True)
        except Exception:
            # Expected: device resets immediately on activation.
            pass

    print("Waiting 4s for MBR swap & reboot...")
    await asyncio.sleep(4.0)

    if not skip_cache_clear:
        clear_bluez_cache(addr)

    print("Scanning BLE to verify new bootloader is advertising...")
    devs = await BleakScanner.discover(timeout=6.0, return_adv=True)
    for found_addr, (dev, adv) in devs.items():
        name = dev.name or adv.local_name or ""
        uuids = adv.service_uuids or []
        if found_addr.lower() == addr.lower() or CUSTOM_SVC in [u.lower() for u in uuids]:
            print(
                f"VERIFIED POST-REBOOT: {found_addr} name={name!r} "
                f"rssi={adv.rssi} uuids={uuids}"
            )
            print(
                "\nNext step: re-flash the application firmware (.zip) via `irt dfu` or the PWA "
                "(single-bank bootloader DFU stages into bank 0 and erases the app)."
            )
            return

    print(
        "WARNING: Device not seen in post-reboot scan yet. Wait a few seconds or "
        "check LEDs (single back red LED = ready in DFU mode).",
        file=sys.stderr,
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="Flash Inside Ride nRF51 bootloader OTA over BLE DFU")
    parser.add_argument(
        "--bin",
        type=pathlib.Path,
        default=DEFAULT_BIN,
        help=f"Path to bootloader .bin (default: {DEFAULT_BIN})",
    )
    parser.add_argument("--address", help="BLE MAC address of the roller (auto-scans if omitted)")
    parser.add_argument("--timeout", type=float, default=8.0, help="BLE scan timeout in seconds")
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Validate the bootloader binary without connecting or flashing",
    )
    parser.add_argument(
        "--allow-any-sp",
        action="store_true",
        help="Skip strict initial SP == 0x20003f80 check",
    )
    parser.add_argument(
        "--skip-cache-clear",
        action="store_true",
        help="Do not run `bluetoothctl remove <MAC>` after reboot",
    )
    args = parser.parse_args()

    fw = load_and_validate_bin(args.bin, allow_any_sp=args.allow_any_sp)
    if args.dry_run:
        print("Dry-run validation passed.")
        return 0

    asyncio.run(
        flash_bootloader(
            fw=fw,
            address=args.address,
            timeout=args.timeout,
            skip_cache_clear=args.skip_cache_clear,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
