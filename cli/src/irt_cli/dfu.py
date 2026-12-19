"""Nordic nRF51 Legacy BLE DFU flasher (SDK 7.x / S310) using bleak."""

from __future__ import annotations

import asyncio
import json
import struct
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from bleak import BleakClient, BleakScanner

# Inside Ride custom DFU UUIDs (bootloader v1.3+, Web Bluetooth compatible)
IRT_DFU_SERVICE_UUID = "00001530-6972-4d30-a1b2-496e73696465"
IRT_DFU_CONTROL_POINT_UUID = "00001531-6972-4d30-a1b2-496e73696465"
IRT_DFU_PACKET_UUID = "00001532-6972-4d30-a1b2-496e73696465"

# Legacy Nordic DFU UUIDs (bootloader <= v1.2)
LEGACY_DFU_SERVICE_UUID = "00001530-1212-efde-1523-785feabcd123"
LEGACY_DFU_CONTROL_POINT_UUID = "00001531-1212-efde-1523-785feabcd123"
LEGACY_DFU_PACKET_UUID = "00001532-1212-efde-1523-785feabcd123"

DFU_UUID_SETS = [
    (IRT_DFU_SERVICE_UUID, IRT_DFU_CONTROL_POINT_UUID, IRT_DFU_PACKET_UUID),
    (LEGACY_DFU_SERVICE_UUID, LEGACY_DFU_CONTROL_POINT_UUID, LEGACY_DFU_PACKET_UUID),
]

OP_START_DFU = 0x01
OP_INIT_PARAMS = 0x02
OP_RECEIVE_IMAGE = 0x03
OP_VALIDATE = 0x04
OP_ACTIVATE_RESET = 0x05
OP_PKT_RCPT_NOTIF_REQ = 0x08
OP_RESPONSE_CODE = 0x10
OP_PKT_RCPT_NOTIF = 0x11

IMAGE_TYPE_APPLICATION = 0x04
CHUNK_SIZE = 20
PRN_INTERVAL = 10

DFU_RESP_NAMES = {
    1: "SUCCESS",
    2: "INVALID_STATE",
    3: "NOT_SUPPORTED",
    4: "DATA_SIZE_EXCEEDS_LIMIT",
    5: "CRC_ERROR",
    6: "OPERATION_FAILED",
}


@dataclass(frozen=True)
class DfuPackage:
    path: Path
    firmware: bytes
    init_packet: bytes
    crc16: int


def compute_nordic_crc16(data: bytes) -> int:
    crc = 0xFFFF
    for b in data:
        crc = ((crc >> 8) & 0xFF) | ((crc << 8) & 0xFFFF)
        crc ^= b
        crc ^= (crc & 0xFF) >> 4
        crc ^= (crc << 12) & 0xFFFF
        crc ^= ((crc & 0xFF) << 5) & 0xFFFF
    return crc & 0xFFFF


def build_legacy_init_packet(firmware: bytes) -> bytes:
    crc = compute_nordic_crc16(firmware)
    return struct.pack("<HHIHHH", 0x0000, 0x0000, 0x00000000, 1, 0xFFFE, crc)


def load_dfu_package(path: str | Path) -> DfuPackage:
    p = Path(path).expanduser().resolve()
    if not p.exists():
        raise FileNotFoundError(f"DFU file not found: {p}")

    if p.suffix.lower() == ".zip":
        with zipfile.ZipFile(p, "r") as zf:
            names = zf.namelist()
            bin_name: str | None = None
            dat_name: str | None = None
            if "manifest.json" in names:
                manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
                app = manifest.get("manifest", {}).get("application", {})
                bin_name = app.get("bin_file")
                dat_name = app.get("dat_file")
            if not bin_name:
                bin_name = next((n for n in names if n.lower().endswith(".bin")), None)
            if not dat_name:
                dat_name = next((n for n in names if n.lower().endswith(".dat")), None)
            if not bin_name:
                raise ValueError(f"No .bin file found inside {p.name}")
            firmware = zf.read(bin_name)
            init_packet = zf.read(dat_name) if dat_name else build_legacy_init_packet(firmware)
    elif p.suffix.lower() == ".bin":
        firmware = p.read_bytes()
        init_packet = build_legacy_init_packet(firmware)
    else:
        raise ValueError("Unsupported file type — pass a Nordic DFU .zip or raw .bin file.")

    return DfuPackage(
        path=p,
        firmware=firmware,
        init_packet=init_packet,
        crc16=compute_nordic_crc16(firmware),
    )


async def find_dfu_device(address: str | None = None, timeout: float = 8.0) -> tuple[str, str]:
    """Scan BLE for a device advertising Inside Ride (v1.3+) or legacy Nordic DFU service."""
    known_services = {IRT_DFU_SERVICE_UUID, LEGACY_DFU_SERVICE_UUID}
    devs = await BleakScanner.discover(timeout=timeout, return_adv=True)
    for addr, (dev, adv) in devs.items():
        if address and addr.lower() != address.lower():
            continue
        uuids = {u.lower() for u in (adv.service_uuids or [])}
        if (uuids & known_services) or (dev.name and "dfu" in dev.name.lower()):
            return addr, dev.name or "DFU Target"
    raise RuntimeError(
        "No BLE DFU device found (IRT v1.3+ or legacy Nordic 0x1530). "
        "Make sure the roller is in DFU mode."
    )


async def flash_dfu(
    pkg: DfuPackage,
    address: str | None = None,
    timeout: float = 8.0,
    on_status: Callable[[str], None] | None = None,
) -> None:
    log = on_status or print

    if address:
        target_addr, target_name = address, address
    else:
        log("Scanning BLE for IRT DFU bootloader (service 0x1530)...")
        target_addr, target_name = await find_dfu_device(timeout=timeout)

    log(
        f"Connecting to {target_name} ({target_addr}) — "
        f"{len(pkg.firmware):,} bytes, init={len(pkg.init_packet)}B, CRC16=0x{pkg.crc16:04X}"
    )

    queue: asyncio.Queue[bytes] = asyncio.Queue()

    def _on_notify(_sender: object, data: bytearray) -> None:
        queue.put_nowait(bytes(data))

    async def wait_notif(wait_timeout: float = 15.0) -> bytes:
        return await asyncio.wait_for(queue.get(), timeout=wait_timeout)

    async def wait_response(expected_op: int, wait_timeout: float = 15.0) -> None:
        while True:
            msg = await wait_notif(wait_timeout)
            if len(msg) >= 3 and msg[0] == OP_RESPONSE_CODE and msg[1] == expected_op:
                status = msg[2]
                if status != 1:
                    label = DFU_RESP_NAMES.get(status, f"CODE_{status}")
                    raise RuntimeError(
                        f"DFU opcode 0x{expected_op:02X} failed: {label} ({status})"
                    )
                return

    async with BleakClient(target_addr, timeout=15.0) as client:
        service_uuids = {s.uuid.lower() for s in client.services}
        ctrl_uuid: str | None = None
        pkt_uuid: str | None = None
        for svc_u, c_u, p_u in DFU_UUID_SETS:
            if svc_u in service_uuids:
                ctrl_uuid, pkt_uuid = c_u, p_u
                break
        if not ctrl_uuid or not pkt_uuid:
            raise RuntimeError(f"DFU service not found on {target_addr} (services: {service_uuids})")

        await client.start_notify(ctrl_uuid, _on_notify)

        # 1. Start DFU (Application) + 12-byte image sizes [SD=0, BL=0, App=len]
        log("1/5 Starting DFU & erasing application flash...")
        await client.write_gatt_char(
            ctrl_uuid, bytes([OP_START_DFU, IMAGE_TYPE_APPLICATION]), response=True
        )
        size_payload = struct.pack("<III", 0, 0, len(pkg.firmware))
        await client.write_gatt_char(pkt_uuid, size_payload, response=False)
        await wait_response(OP_START_DFU, wait_timeout=20.0)

        # 2. Send Init Packet (.dat)
        log("2/5 Sending init packet...")
        await client.write_gatt_char(
            ctrl_uuid, bytes([OP_INIT_PARAMS, 0x00]), response=True
        )
        for off in range(0, len(pkg.init_packet), CHUNK_SIZE):
            await client.write_gatt_char(
                pkt_uuid, pkg.init_packet[off : off + CHUNK_SIZE], response=False
            )
        await client.write_gatt_char(
            ctrl_uuid, bytes([OP_INIT_PARAMS, 0x01]), response=True
        )
        await wait_response(OP_INIT_PARAMS)

        # 3. Enable Packet Receipt Notifications
        await client.write_gatt_char(
            ctrl_uuid,
            struct.pack("<BH", OP_PKT_RCPT_NOTIF_REQ, PRN_INTERVAL),
            response=True,
        )

        # 4. Stream firmware image
        log("3/5 Uploading firmware image...")
        await client.write_gatt_char(
            ctrl_uuid, bytes([OP_RECEIVE_IMAGE]), response=True
        )
        total = len(pkg.firmware)
        pkts_since_prn = 0
        last_pct_logged = -10

        for off in range(0, total, CHUNK_SIZE):
            chunk = pkg.firmware[off : min(off + CHUNK_SIZE, total)]
            await client.write_gatt_char(pkt_uuid, chunk, response=False)
            pkts_since_prn += 1
            sent = min(off + CHUNK_SIZE, total)

            if pkts_since_prn >= PRN_INTERVAL and sent < total:
                pkts_since_prn = 0
                notif = await wait_notif(wait_timeout=10.0)
                if notif[0] == OP_RESPONSE_CODE and notif[2] != 1:
                    label = DFU_RESP_NAMES.get(notif[2], f"CODE_{notif[2]}")
                    raise RuntimeError(f"DFU aborted during upload: {label}")
                pct = int((sent / total) * 100)
                if pct >= last_pct_logged + 10:
                    last_pct_logged = pct
                    log(f"    {pct:3d}% ({sent:,} / {total:,} bytes)")

        await wait_response(OP_RECEIVE_IMAGE, wait_timeout=15.0)
        log(f"    100% ({total:,} / {total:,} bytes)")

        # 5. Validate & Activate
        log("4/5 Validating firmware...")
        await client.write_gatt_char(ctrl_uuid, bytes([OP_VALIDATE]), response=True)
        await wait_response(OP_VALIDATE)

        log("5/5 Activating firmware & rebooting roller...")
        try:
            await client.write_gatt_char(
                ctrl_uuid, bytes([OP_ACTIVATE_RESET]), response=True
            )
        except Exception:
            # Expected: bootloader reboots immediately upon activation
            pass

    log("Firmware update complete!")
