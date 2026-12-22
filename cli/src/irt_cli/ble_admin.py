"""Minimal async BLE client for the Inside Ride (IRT) Admin GATT service."""

from __future__ import annotations

import asyncio
from typing import Sequence

from bleak import BleakClient, BleakScanner
from bleak.exc import BleakError

from .protocol import (
    IRT_CMD_SET_PARAMETER,
    PAGE_IRT_SPECIFIC,
    PAGE_REQUEST_DATA,
    encode_request_data_page,
)

FTMS_SERVICE_UUID = "00001826-0000-1000-8000-00805f9b34fb"
DIS_FW_REV_CHAR_UUID = "00002a26-0000-1000-8000-00805f9b34fb"

IRT_ADMIN_SERVICE_UUID = "e8990001-efd1-41bf-408c-e54bbbc844c4"
IRT_ADMIN_CMD_CHAR_UUID = "e8990002-efd1-41bf-408c-e54bbbc844c4"
IRT_ADMIN_EVT_CHAR_UUID = "e8990003-efd1-41bf-408c-e54bbbc844c4"

IRT_ADMIN_CMD_LEN = 8
IRT_ADMIN_EVT_LEN = 10

IRT_ADMIN_STATUS_DATA_PAGE = 0x00
IRT_ADMIN_STATUS_ACK_OK = 0x01
IRT_ADMIN_STATUS_ERR_UNSUPPORTED = 0x02
IRT_ADMIN_STATUS_ERR_INVALID_PARAM = 0x03
IRT_ADMIN_STATUS_ERR_BUSY_CAL = 0x04

IRT_ADMIN_STATUS_NAMES = {
    IRT_ADMIN_STATUS_DATA_PAGE: "DATA_PAGE",
    IRT_ADMIN_STATUS_ACK_OK: "ACK_OK",
    IRT_ADMIN_STATUS_ERR_UNSUPPORTED: "ERR_UNSUPPORTED",
    IRT_ADMIN_STATUS_ERR_INVALID_PARAM: "ERR_INVALID_PARAM",
    IRT_ADMIN_STATUS_ERR_BUSY_CAL: "ERR_BUSY_CAL",
}


def _status_name(status: int) -> str:
    return IRT_ADMIN_STATUS_NAMES.get(status, f"UNKNOWN_0x{status:02X}")


async def find_admin_device(address: str | None = None, timeout: float = 10.0) -> tuple[str, str]:
    """Scan BLE for an IRT roller advertising the Admin service or FTMS (0x1826)."""
    devs = await BleakScanner.discover(timeout=timeout, return_adv=True)
    ftms_match: tuple[str, str] | None = None

    for addr, (dev, adv) in devs.items():
        if address and addr.lower() != address.lower():
            continue
        uuids = {u.lower() for u in (adv.service_uuids or [])}
        label = dev.name or addr
        if IRT_ADMIN_SERVICE_UUID in uuids:
            return addr, label
        if FTMS_SERVICE_UUID in uuids and ftms_match is None:
            ftms_match = (addr, label)

    if ftms_match is not None:
        return ftms_match

    raise RuntimeError(
        "No BLE IRT/FTMS device found (service 0x1826). "
        "Make sure the roller is awake and not connected to another BLE central."
    )


class BleAdminClient:
    """Async GATT client for reading pages and sending 8-byte commands over BLE IRT Admin."""

    def __init__(self, address: str | None = None, timeout: float = 10.0) -> None:
        self.address = address
        self.timeout = timeout
        self.resolved_address: str | None = None
        self.resolved_name: str | None = None
        self._client: BleakClient | None = None
        self._notify_started = False
        self._evt_queue: asyncio.Queue[tuple[int, int, bytes]] = asyncio.Queue()

    async def __aenter__(self) -> BleAdminClient:
        await self.connect()
        return self

    async def __aexit__(self, exc_type, exc, tb) -> None:
        await self.close()

    def _on_evt(self, _sender: object, data: bytearray) -> None:
        if len(data) != IRT_ADMIN_EVT_LEN:
            return
        self._evt_queue.put_nowait((data[0], data[1], bytes(data[2:IRT_ADMIN_EVT_LEN])))

    def _require_client(self) -> BleakClient:
        if self._client is None:
            raise RuntimeError("BLE Admin client is not connected.")
        return self._client

    def _drain_events(self) -> None:
        while not self._evt_queue.empty():
            self._evt_queue.get_nowait()

    async def _next_event_before(self, deadline: float, description: str) -> tuple[int, int, bytes]:
        remaining = deadline - asyncio.get_running_loop().time()
        if remaining <= 0:
            raise TimeoutError(description)
        try:
            return await asyncio.wait_for(self._evt_queue.get(), timeout=remaining)
        except asyncio.TimeoutError as exc:
            raise TimeoutError(description) from exc

    async def connect(self) -> None:
        if self.address:
            target_addr, target_name = self.address, self.address
        else:
            target_addr, target_name = await find_admin_device(timeout=self.timeout)

        client = BleakClient(target_addr, timeout=self.timeout)
        await client.connect()
        try:
            service_uuids = {s.uuid.lower() for s in client.services}
            if IRT_ADMIN_SERVICE_UUID not in service_uuids:
                raise RuntimeError(
                    f"IRT Admin service ({IRT_ADMIN_SERVICE_UUID}) not found on {target_addr}. "
                    "Requires firmware with BLE IRT Admin support (FW >= 2.5.0 for ANT+ channels)."
                )
            await client.start_notify(IRT_ADMIN_EVT_CHAR_UUID, self._on_evt)
            self._notify_started = True
            self._client = client
            self.resolved_address = target_addr
            self.resolved_name = target_name
        except BaseException:
            try:
                await client.disconnect()
            except Exception:  # noqa: BLE001
                pass
            raise

    async def close(self) -> None:
        client = self._client
        notify_started = self._notify_started
        self._client = None
        self._notify_started = False
        try:
            if client is not None and notify_started:
                try:
                    await client.stop_notify(IRT_ADMIN_EVT_CHAR_UUID)
                except Exception:  # noqa: BLE001
                    pass
        finally:
            if client is not None:
                try:
                    await client.disconnect()
                except Exception:  # noqa: BLE001
                    pass

    async def read_fw_version(self) -> str | None:
        """Read DIS Firmware Revision String (0x2A26); returns None if absent or unreadable."""
        client = self._require_client()
        try:
            raw = await client.read_gatt_char(DIS_FW_REV_CHAR_UUID)
            text = bytes(raw).decode("utf-8").strip().rstrip("\x00 \t\r\n").strip()
        except (BleakError, OSError, UnicodeDecodeError, TimeoutError):
            return None
        return text or None

    async def request_page(self, page_id: int, timeout: float | None = None) -> list[int]:
        """Request an 8-byte page via Page 0x46 and return its payload."""
        client = self._require_client()
        wait_timeout = self.timeout if timeout is None else timeout
        target_page = page_id & 0xFF
        req = bytes(encode_request_data_page(target_page))

        self._drain_events()
        await client.write_gatt_char(IRT_ADMIN_CMD_CHAR_UUID, req, response=True)

        deadline = asyncio.get_running_loop().time() + wait_timeout
        timeout_msg = f"Timed out after {wait_timeout:.1f}s waiting for BLE Admin page 0x{target_page:02X}."
        while True:
            status, _seq, page = await self._next_event_before(deadline, timeout_msg)
            if status == IRT_ADMIN_STATUS_DATA_PAGE and page[0] == target_page:
                return list(page)
            if (
                status not in (IRT_ADMIN_STATUS_DATA_PAGE, IRT_ADMIN_STATUS_ACK_OK)
                and page[0] == PAGE_REQUEST_DATA
                and page[6] == target_page
            ):
                raise RuntimeError(
                    f"BLE Admin request for page 0x{target_page:02X} failed: "
                    f"{_status_name(status)} (0x{status:02X})"
                )

    async def send_command(self, payload: Sequence[int], timeout: float | None = None) -> int:
        """Write an exact 8-byte Admin command and await its matching ACK/error envelope."""
        client = self._require_client()
        if len(payload) != IRT_ADMIN_CMD_LEN:
            raise ValueError(
                f"BLE Admin command must be exactly {IRT_ADMIN_CMD_LEN} bytes, got {len(payload)}"
            )
        raw = bytes(payload)
        wait_timeout = self.timeout if timeout is None else timeout
        match_subpage = raw[0] == PAGE_IRT_SPECIFIC and raw[1] == IRT_CMD_SET_PARAMETER

        self._drain_events()
        await client.write_gatt_char(IRT_ADMIN_CMD_CHAR_UUID, raw, response=True)

        deadline = asyncio.get_running_loop().time() + wait_timeout
        timeout_msg = (
            f"Timed out after {wait_timeout:.1f}s waiting for BLE Admin ACK "
            f"for 0x{raw[0]:02X}:0x{raw[1]:02X}."
        )
        while True:
            status, _seq, page = await self._next_event_before(deadline, timeout_msg)
            if status == IRT_ADMIN_STATUS_DATA_PAGE:
                continue
            if page[0] != raw[0] or page[1] != raw[1]:
                continue
            if match_subpage and page[2] != raw[2]:
                continue
            if status == IRT_ADMIN_STATUS_ACK_OK:
                return status
            raise RuntimeError(
                f"BLE Admin command 0x{raw[0]:02X}:0x{raw[1]:02X} rejected: "
                f"{_status_name(status)} (0x{status:02X})"
            )
