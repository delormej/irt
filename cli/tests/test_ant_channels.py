"""Unit tests for BLE IRT Admin client and `irt channels` CLI command."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest
from bleak.exc import BleakError

from irt_cli.ble_admin import (
    DIS_FW_REV_CHAR_UUID,
    FTMS_SERVICE_UUID,
    IRT_ADMIN_CMD_CHAR_UUID,
    IRT_ADMIN_EVT_CHAR_UUID,
    IRT_ADMIN_SERVICE_UUID,
    IRT_ADMIN_STATUS_ACK_OK,
    IRT_ADMIN_STATUS_DATA_PAGE,
    IRT_ADMIN_STATUS_ERR_BUSY_CAL,
    IRT_ADMIN_STATUS_ERR_INVALID_PARAM,
    IRT_ADMIN_STATUS_ERR_UNSUPPORTED,
    BleAdminClient,
    find_admin_device,
)
from irt_cli.cli import build_parser, main
from irt_cli.protocol import (
    PAGE_GENERAL_FE_DATA,
    PAGE_IRT_SETTINGS,
    PAGE_PRODUCT_INFO,
    PAGE_REQUEST_DATA,
    encode_request_data_page,
    encode_set_ant_channels,
    encode_set_ble_cps,
)


def _evt(status: int, seq: int, page: list[int]) -> bytearray:
    assert len(page) == 8
    return bytearray([status, seq, *page])


def _settings_page(flags: int) -> list[int]:
    return [PAGE_IRT_SETTINGS, 0xE8, 0x03, 0x04, 0x00, 0x00, 0x00, flags]


def _product_page(major: int, minor: int, patch: int, serial: int = 42) -> list[int]:
    return [
        PAGE_PRODUCT_INFO,
        0xFF,
        patch & 0xFF,
        ((major & 0x0F) << 4) | (minor & 0x0F),
        serial & 0xFF,
        (serial >> 8) & 0xFF,
        (serial >> 16) & 0xFF,
        (serial >> 24) & 0xFF,
    ]


class _FakeBleakClient:
    """In-memory BleakClient double exercising notification routing and teardown."""

    def __init__(self, address: str, timeout: float = 10.0, **kwargs) -> None:
        self.address = address
        self.timeout = timeout
        self.services = [SimpleNamespace(uuid=IRT_ADMIN_SERVICE_UUID)]
        self.connected = False
        self.notifying: set[str] = set()
        self.notify_cb = None
        self.stop_notify_called = False
        self.disconnect_called = False
        self.fw_bytes: bytes | Exception = b"2.5.0\x00 "
        self.writes: list[tuple[str, bytes, bool]] = []
        self.on_write_cb = None

    async def connect(self) -> None:
        self.connected = True

    async def disconnect(self) -> None:
        self.connected = False
        self.disconnect_called = True

    async def start_notify(self, uuid: str, cb) -> None:
        self.notifying.add(uuid.lower())
        self.notify_cb = cb

    async def stop_notify(self, uuid: str) -> None:
        self.notifying.discard(uuid.lower())
        self.stop_notify_called = True

    async def read_gatt_char(self, uuid: str) -> bytearray:
        assert uuid.lower() == DIS_FW_REV_CHAR_UUID
        if isinstance(self.fw_bytes, Exception):
            raise self.fw_bytes
        return bytearray(self.fw_bytes)

    async def write_gatt_char(self, uuid: str, data: bytes, response: bool = False) -> None:
        payload = bytes(data)
        self.writes.append((uuid.lower(), payload, response))
        if self.on_write_cb is not None:
            await self.on_write_cb(self, payload)


def test_find_admin_device_prefers_admin_then_ftms(monkeypatch):
    ftms_entry = (
        SimpleNamespace(name="IRT E-Motion"),
        SimpleNamespace(service_uuids=[FTMS_SERVICE_UUID]),
    )
    admin_entry = (
        SimpleNamespace(name="IRT Admin"),
        SimpleNamespace(service_uuids=[IRT_ADMIN_SERVICE_UUID]),
    )

    # Fallback to FTMS 0x1826
    async def _discover_ftms(**_kwargs):
        return {"AA:BB:CC:DD:EE:01": ftms_entry}

    monkeypatch.setattr("irt_cli.ble_admin.BleakScanner.discover", _discover_ftms)
    addr, name = asyncio.run(find_admin_device(timeout=0.5))
    assert addr == "AA:BB:CC:DD:EE:01"
    assert name == "IRT E-Motion"

    # Prefers Admin service when both appear
    async def _discover_both(**_kwargs):
        return {
            "AA:BB:CC:DD:EE:01": ftms_entry,
            "AA:BB:CC:DD:EE:02": admin_entry,
        }

    monkeypatch.setattr("irt_cli.ble_admin.BleakScanner.discover", _discover_both)
    addr, _name = asyncio.run(find_admin_device(timeout=0.5))
    assert addr == "AA:BB:CC:DD:EE:02"

    # Address filter selects matching device
    addr, _name = asyncio.run(find_admin_device(address="aa:bb:cc:dd:ee:01", timeout=0.5))
    assert addr == "AA:BB:CC:DD:EE:01"

    # No match raises RuntimeError
    async def _discover_empty(**_kwargs):
        return {}

    monkeypatch.setattr("irt_cli.ble_admin.BleakScanner.discover", _discover_empty)
    with pytest.raises(RuntimeError, match="No BLE"):
        asyncio.run(find_admin_device(timeout=0.5))


def test_ble_admin_read_fw_version_strips_nul_and_handles_errors(monkeypatch):
    holder: list[_FakeBleakClient] = []

    def _factory(address: str, timeout: float = 10.0):
        c = _FakeBleakClient(address, timeout)
        holder.append(c)
        return c

    monkeypatch.setattr("irt_cli.ble_admin.BleakClient", _factory)

    async def _run():
        async with BleAdminClient(address="AA:BB:CC:DD:EE:01", timeout=0.2) as client:
            holder[-1].fw_bytes = b"2.5.0\x00 \r\n"
            assert await client.read_fw_version() == "2.5.0"

            holder[-1].fw_bytes = b"\x00  "
            assert await client.read_fw_version() is None

            holder[-1].fw_bytes = BleakError("missing characteristic")
            assert await client.read_fw_version() is None

    asyncio.run(_run())
    assert holder[-1].stop_notify_called is True
    assert holder[-1].disconnect_called is True


def test_ble_admin_request_page_ignores_unsolicited_notifications(monkeypatch):
    holder: list[_FakeBleakClient] = []

    async def _on_write(client: _FakeBleakClient, payload: bytes) -> None:
        assert payload == bytes(encode_request_data_page(PAGE_IRT_SETTINGS))
        # Malformed frame, unsolicited 0xF1, auto 0xF4, then matching 0xF2
        client.notify_cb(0, bytearray([0x00, 0x01]))
        client.notify_cb(0, _evt(IRT_ADMIN_STATUS_DATA_PAGE, 1, [0xF1, 0, 0, 0, 0, 0, 0, 0]))
        client.notify_cb(0, _evt(IRT_ADMIN_STATUS_DATA_PAGE, 2, [0xF4, 1, 0, 0, 0, 0, 0, 0]))
        client.notify_cb(0, _evt(IRT_ADMIN_STATUS_DATA_PAGE, 3, _settings_page(0x44)))

    def _factory(address: str, timeout: float = 10.0):
        c = _FakeBleakClient(address, timeout)
        c.on_write_cb = _on_write
        holder.append(c)
        return c

    monkeypatch.setattr("irt_cli.ble_admin.BleakClient", _factory)

    async def _run():
        async with BleAdminClient(address="AA:BB:CC:DD:EE:01", timeout=0.5) as client:
            # Pre-seed a stale auto-0xF4 notification before request_page
            holder[-1].notify_cb(0, _evt(IRT_ADMIN_STATUS_DATA_PAGE, 0, [0xF4, 0, 0, 0, 0, 0, 0, 0]))
            page = await client.request_page(PAGE_IRT_SETTINGS)
            assert page == _settings_page(0x44)
            assert holder[-1].writes[0][0] == IRT_ADMIN_CMD_CHAR_UUID
            assert holder[-1].writes[0][2] is True  # write with response

    asyncio.run(_run())
    assert holder[-1].stop_notify_called is True
    assert holder[-1].disconnect_called is True


def test_ble_admin_request_page_error_and_timeout_with_noise(monkeypatch):
    holder: list[_FakeBleakClient] = []

    def _factory(address: str, timeout: float = 10.0):
        c = _FakeBleakClient(address, timeout)
        holder.append(c)
        return c

    monkeypatch.setattr("irt_cli.ble_admin.BleakClient", _factory)

    # 1. Unsupported page echoed as error raises RuntimeError
    async def _err_case():
        async with BleAdminClient(address="AA:BB:CC:DD:EE:01", timeout=0.2) as client:
            async def _reply_err(c: _FakeBleakClient, payload: bytes) -> None:
                c.notify_cb(0, _evt(IRT_ADMIN_STATUS_ERR_UNSUPPORTED, 1, list(payload)))

            holder[-1].on_write_cb = _reply_err
            with pytest.raises(RuntimeError, match="ERR_UNSUPPORTED"):
                await client.request_page(0xF9)

    asyncio.run(_err_case())
    assert holder[-1].stop_notify_called is True
    assert holder[-1].disconnect_called is True

    # 2. Deadline expires even if unsolicited 0xF1 frames arrive continuously
    async def _timeout_case():
        async with BleAdminClient(address="AA:BB:CC:DD:EE:01", timeout=0.08) as client:
            holder[-1].on_write_cb = None
            stop = asyncio.Event()

            async def _spam():
                seq = 0
                while not stop.is_set():
                    holder[-1].notify_cb(
                        0, _evt(IRT_ADMIN_STATUS_DATA_PAGE, seq & 0xFF, [0xF1, 0, 0, 0, 0, 0, 0, 0])
                    )
                    seq += 1
                    await asyncio.sleep(0.015)

            task = asyncio.create_task(_spam())
            try:
                with pytest.raises(TimeoutError):
                    await client.request_page(PAGE_IRT_SETTINGS)
            finally:
                stop.set()
                await task

    asyncio.run(_timeout_case())
    assert holder[-1].stop_notify_called is True
    assert holder[-1].disconnect_called is True


@pytest.mark.parametrize(
    ("status", "expected_name"),
    [
        (IRT_ADMIN_STATUS_ERR_UNSUPPORTED, "ERR_UNSUPPORTED"),
        (IRT_ADMIN_STATUS_ERR_INVALID_PARAM, "ERR_INVALID_PARAM"),
        (IRT_ADMIN_STATUS_ERR_BUSY_CAL, "ERR_BUSY_CAL"),
    ],
)
def test_ble_admin_send_command_error_statuses(monkeypatch, status: int, expected_name: str):
    holder: list[_FakeBleakClient] = []
    cmd = encode_set_ant_channels(False, True)

    async def _on_write(client: _FakeBleakClient, payload: bytes) -> None:
        # Unsolicited 0xF1/0xF4 and mismatched subpage ACK must be ignored
        client.notify_cb(0, _evt(IRT_ADMIN_STATUS_DATA_PAGE, 1, [0xF1, 0, 0, 0, 0, 0, 0, 0]))
        client.notify_cb(0, _evt(IRT_ADMIN_STATUS_DATA_PAGE, 2, [0xF4, 0, 0, 0, 0, 0, 0, 0]))
        client.notify_cb(
            0, _evt(IRT_ADMIN_STATUS_ACK_OK, 3, [0xF0, 0x67, 0x21, 0x01, 0xFF, 0xFF, 0xFF, 0xFF])
        )
        client.notify_cb(0, _evt(status, 4, list(payload)))

    def _factory(address: str, timeout: float = 10.0):
        c = _FakeBleakClient(address, timeout)
        c.on_write_cb = _on_write
        holder.append(c)
        return c

    monkeypatch.setattr("irt_cli.ble_admin.BleakClient", _factory)

    async def _run():
        async with BleAdminClient(address="AA:BB:CC:DD:EE:01", timeout=0.2) as client:
            with pytest.raises(RuntimeError, match=expected_name):
                await client.send_command(cmd)

    asyncio.run(_run())
    assert holder[-1].stop_notify_called is True
    assert holder[-1].disconnect_called is True


def test_ble_admin_send_command_ack_ok_and_timeout_and_bad_len(monkeypatch):
    holder: list[_FakeBleakClient] = []
    cmd = encode_set_ant_channels(True, False)

    def _factory(address: str, timeout: float = 10.0):
        c = _FakeBleakClient(address, timeout)
        holder.append(c)
        return c

    monkeypatch.setattr("irt_cli.ble_admin.BleakClient", _factory)

    async def _run_ok():
        async with BleAdminClient(address="AA:BB:CC:DD:EE:01", timeout=0.2) as client:
            async def _on_write(c: _FakeBleakClient, payload: bytes) -> None:
                c.notify_cb(0, _evt(IRT_ADMIN_STATUS_DATA_PAGE, 1, [0xF1, 0, 0, 0, 0, 0, 0, 0]))
                c.notify_cb(0, _evt(IRT_ADMIN_STATUS_DATA_PAGE, 2, [0xF4, 0, 0, 0, 0, 0, 0, 0]))
                c.notify_cb(0, _evt(IRT_ADMIN_STATUS_ACK_OK, 3, list(payload)))

            holder[-1].on_write_cb = _on_write
            assert await client.send_command(cmd) == IRT_ADMIN_STATUS_ACK_OK
            with pytest.raises(ValueError, match="8 bytes"):
                await client.send_command([0xF0, 0x67])

    asyncio.run(_run_ok())

    async def _run_timeout():
        async with BleAdminClient(address="AA:BB:CC:DD:EE:01", timeout=0.05) as client:
            holder[-1].on_write_cb = None
            with pytest.raises(TimeoutError):
                await client.send_command(cmd)

    asyncio.run(_run_timeout())
    assert holder[-1].stop_notify_called is True
    assert holder[-1].disconnect_called is True


def test_ble_admin_missing_service_disconnects_cleanly(monkeypatch):
    holder: list[_FakeBleakClient] = []

    def _factory(address: str, timeout: float = 10.0):
        c = _FakeBleakClient(address, timeout)
        c.services = [SimpleNamespace(uuid=FTMS_SERVICE_UUID)]
        holder.append(c)
        return c

    monkeypatch.setattr("irt_cli.ble_admin.BleakClient", _factory)

    async def _run():
        async with BleAdminClient(address="AA:BB:CC:DD:EE:01", timeout=0.2):
            raise AssertionError("Should not enter context without Admin service")

    with pytest.raises(RuntimeError, match="Admin service"):
        asyncio.run(_run())
    assert holder[-1].disconnect_called is True


def test_cli_channels_parser():
    parser = build_parser()

    args_default = parser.parse_args(["channels"])
    assert args_default.command == "channels"
    assert args_default.speed is None
    assert args_default.remote is None
    assert args_default.ant is False
    assert args_default.ble is False
    assert args_default.device_id == 0
    assert args_default.address is None
    assert args_default.timeout == 10.0
    assert args_default.no_verify is False

    args_ble = parser.parse_args(
        [
            "channels",
            "--speed",
            "off",
            "--remote",
            "on",
            "--ble",
            "--address",
            "AA:BB:CC:DD:EE:FF",
            "--timeout",
            "4.0",
            "--no-verify",
        ]
    )
    assert args_ble.speed == "off"
    assert args_ble.remote == "on"
    assert args_ble.ble is True
    assert args_ble.address == "AA:BB:CC:DD:EE:FF"
    assert args_ble.timeout == 4.0
    assert args_ble.no_verify is True

    args_ant = parser.parse_args(["channels", "--ant", "--device-id", "123"])
    assert args_ant.ant is True
    assert args_ant.device_id == 123

    with pytest.raises(SystemExit):
        parser.parse_args(["channels", "--ant", "--ble"])


def test_cli_channels_ant_flows(monkeypatch, capsys):
    sent_payloads: list[list[int]] = []
    sleep_calls: list[float] = []
    product_reply: list[list[int]] = []
    settings_replies: list[list[int]] = []
    lock_channel = [True]

    class _FakeFecClient:
        def __init__(self, device_id=0, on_page=None):
            self.device_id = device_id
            self.on_page = on_page

        def __enter__(self):
            if lock_channel[0] and self.on_page is not None:
                self.on_page([PAGE_GENERAL_FE_DATA, 0x19, 0, 0, 0, 0, 0xFF, 0x30])
            return self

        def __exit__(self, exc_type, exc, tb):
            return None

        def send_acknowledged(self, payload, retries=5):
            sent_payloads.append(list(payload))
            if payload[0] == PAGE_REQUEST_DATA and payload[6] == PAGE_PRODUCT_INFO:
                for page in product_reply:
                    if self.on_page is not None:
                        self.on_page(page)
            elif payload[0] == PAGE_REQUEST_DATA and payload[6] == PAGE_IRT_SETTINGS:
                if settings_replies and self.on_page is not None:
                    self.on_page(settings_replies.pop(0))

    monkeypatch.setattr("irt_cli.cli.IrtFecClient", _FakeFecClient)
    monkeypatch.setattr("irt_cli.cli.time.sleep", lambda s: sleep_calls.append(s))

    # 1. Read mode with readable FW
    sent_payloads.clear()
    product_reply[:] = [_product_page(2, 5, 0)]
    settings_replies[:] = [_settings_page(0x40)]
    assert main(["channels", "--timeout", "0.05"]) == 0
    assert sent_payloads == [
        encode_request_data_page(PAGE_PRODUCT_INFO),
        encode_request_data_page(PAGE_IRT_SETTINGS),
    ]
    assert "[CH  0xF2] speed=on  remote=off  fw=2.5.0  settings_flags=0x40" in capsys.readouterr().out

    # 2. Read mode with unreadable FW prints unknown and exits 0
    sent_payloads.clear()
    product_reply.clear()
    settings_replies[:] = [_settings_page(0x04)]
    assert main(["channels", "--timeout", "0.05"]) == 0
    assert "[CH  0xF2] speed=off  remote=on  fw=unknown  settings_flags=0x04" in capsys.readouterr().out

    # 3. Partial write --speed off preserves remote=on (0x44 -> mask 0x02) + 0.4s verify
    sent_payloads.clear()
    sleep_calls.clear()
    product_reply[:] = [_product_page(2, 5, 0)]
    settings_replies[:] = [_settings_page(0x44), _settings_page(0x04)]
    assert main(["channels", "--speed", "off", "--timeout", "0.05"]) == 0
    assert sent_payloads == [
        encode_request_data_page(PAGE_PRODUCT_INFO),
        encode_request_data_page(PAGE_IRT_SETTINGS),
        encode_set_ant_channels(False, True),
        encode_request_data_page(PAGE_IRT_SETTINGS),
    ]
    assert sleep_calls == [pytest.approx(0.4)]
    assert "[CH  0xF2] speed=off  remote=on  fw=2.5.0  settings_flags=0x04" in capsys.readouterr().out

    # 4. Partial write --remote on preserves speed=off (0x00 -> mask 0x02) with --no-verify
    sent_payloads.clear()
    sleep_calls.clear()
    product_reply[:] = [_product_page(2, 5, 1)]
    settings_replies[:] = [_settings_page(0x00)]
    assert main(["channels", "--remote", "on", "--no-verify", "--timeout", "0.05"]) == 0
    assert sent_payloads == [
        encode_request_data_page(PAGE_PRODUCT_INFO),
        encode_request_data_page(PAGE_IRT_SETTINGS),
        encode_set_ant_channels(False, True),
    ]
    assert sleep_calls == []
    capsys.readouterr()

    # 5. Write gated fail-closed on FW < 2.5.0 (exit 2, no 0xF0:0x67:0x22 sent)
    sent_payloads.clear()
    product_reply[:] = [_product_page(2, 4, 1)]
    settings_replies[:] = [_settings_page(0x44)]
    assert main(["channels", "--speed", "off", "--timeout", "0.05"]) == 2
    assert sent_payloads == [encode_request_data_page(PAGE_PRODUCT_INFO)]
    assert "2.5.0" in capsys.readouterr().err

    # 6. Write gated fail-closed on unreadable FW (exit 2, no 0xF0:0x67:0x22 sent)
    sent_payloads.clear()
    product_reply.clear()
    settings_replies[:] = [_settings_page(0x44)]
    assert main(["channels", "--speed", "off", "--timeout", "0.05"]) == 2
    assert sent_payloads == [encode_request_data_page(PAGE_PRODUCT_INFO)]
    assert "2.5.0" in capsys.readouterr().err

    # 7. Verify mismatch exits 1
    sent_payloads.clear()
    product_reply[:] = [_product_page(2, 5, 0)]
    settings_replies[:] = [_settings_page(0x44), _settings_page(0x44)]
    assert main(["channels", "--speed", "off", "--timeout", "0.05"]) == 1
    assert "speed" in capsys.readouterr().err

    # 8. Lock timeout exits 1
    sent_payloads.clear()
    lock_channel[0] = False
    assert main(["channels", "--timeout", "0.02"]) == 1
    assert sent_payloads == []
    capsys.readouterr()


def test_cli_channels_ble_flows(monkeypatch, capsys):
    state = {
        "fw": "2.5.0",
        "settings": [_settings_page(0x44)],
        "commands": [],
        "addresses": [],
        "send_error": None,
    }

    class _FakeBleAdminClient:
        def __init__(self, address=None, timeout=10.0):
            state["addresses"].append(address)
            self.timeout = timeout

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return None

        async def read_fw_version(self):
            return state["fw"]

        async def request_page(self, page_id):
            assert page_id == PAGE_IRT_SETTINGS
            return state["settings"].pop(0)

        async def send_command(self, payload):
            state["commands"].append(list(payload))
            if state["send_error"] is not None:
                raise state["send_error"]
            return IRT_ADMIN_STATUS_ACK_OK

    monkeypatch.setattr("irt_cli.cli.BleAdminClient", _FakeBleAdminClient)
    sleep_calls: list[float] = []
    monkeypatch.setattr("irt_cli.cli.time.sleep", lambda s: sleep_calls.append(s))

    # 1. Read mode over BLE
    state["fw"] = "2.5.0"
    state["settings"] = [_settings_page(0x40)]
    state["commands"] = []
    assert main(["channels", "--ble", "--address", "AA:BB:CC:DD:EE:11", "--timeout", "0.5"]) == 0
    assert state["addresses"][-1] == "AA:BB:CC:DD:EE:11"
    assert "[CH  0xF2] speed=on  remote=off  fw=2.5.0  settings_flags=0x40" in capsys.readouterr().out

    # 2. Partial write --speed off preserves remote=on without extra 0.4s ANT+ wait
    state["fw"] = "2.5.0"
    state["settings"] = [_settings_page(0x44), _settings_page(0x04)]
    state["commands"] = []
    sleep_calls.clear()
    assert main(["channels", "--ble", "--speed", "off", "--timeout", "0.5"]) == 0
    assert state["commands"] == [encode_set_ant_channels(False, True)]
    assert sleep_calls == []
    assert "[CH  0xF2] speed=off  remote=on  fw=2.5.0  settings_flags=0x04" in capsys.readouterr().out

    # 3. Write with --no-verify skips second 0xF2 read
    state["fw"] = "2.5.0"
    state["settings"] = [_settings_page(0x04)]
    state["commands"] = []
    assert main(["channels", "--ble", "--remote", "off", "--no-verify", "--timeout", "0.5"]) == 0
    assert state["commands"] == [encode_set_ant_channels(False, False)]
    assert state["settings"] == []
    capsys.readouterr()

    # 4. Write gated fail-closed on FW < 2.5.0 (exit 2)
    state["fw"] = "2.4.1"
    state["settings"] = [_settings_page(0x44)]
    state["commands"] = []
    assert main(["channels", "--ble", "--speed", "off", "--timeout", "0.5"]) == 2
    assert state["commands"] == []
    assert "2.5.0" in capsys.readouterr().err

    # 5. Write gated fail-closed on unreadable FW None (exit 2)
    state["fw"] = None
    state["settings"] = [_settings_page(0x44)]
    state["commands"] = []
    assert main(["channels", "--ble", "--speed", "off", "--timeout", "0.5"]) == 2
    assert state["commands"] == []
    assert "2.5.0" in capsys.readouterr().err

    # 6. Verify mismatch exits 1
    state["fw"] = "2.5.0"
    state["settings"] = [_settings_page(0x44), _settings_page(0x40)]
    state["commands"] = []
    assert main(["channels", "--ble", "--remote", "off", "--speed", "off", "--timeout", "0.5"]) == 1
    assert "speed" in capsys.readouterr().err

    # 7. Command error (ERR_BUSY_CAL) exits 1
    state["fw"] = "2.5.0"
    state["settings"] = [_settings_page(0x44)]
    state["commands"] = []
    state["send_error"] = RuntimeError("BLE Admin command rejected: ERR_BUSY_CAL (0x04)")
    assert main(["channels", "--ble", "--speed", "off", "--timeout", "0.5"]) == 1
    assert "ERR_BUSY_CAL" in capsys.readouterr().err


def test_cli_channels_ble_cps_flows(monkeypatch, capsys):
    state = {
        "fw": "2.7.0",
        "settings": [_settings_page(0x40)],
        "commands": [],
    }

    class _FakeBleAdminClient:
        def __init__(self, address=None, timeout=10.0):
            self.timeout = timeout

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return None

        async def read_fw_version(self):
            return state["fw"]

        async def request_page(self, page_id):
            assert page_id == PAGE_IRT_SETTINGS
            return state["settings"].pop(0)

        async def send_command(self, payload):
            state["commands"].append(list(payload))
            return IRT_ADMIN_STATUS_ACK_OK

    monkeypatch.setattr("irt_cli.cli.BleAdminClient", _FakeBleAdminClient)

    # 1. Read mode on FW >= 2.7.0 includes ble_cps=off / on
    state["fw"] = "2.7.0"
    state["settings"] = [_settings_page(0x40)]
    assert main(["channels", "--ble", "--timeout", "0.5"]) == 0
    out = capsys.readouterr().out
    assert "[CH  0xF2] speed=on  remote=off  fw=2.7.0  settings_flags=0x40  ble_cps=off" in out

    # 2. Write --ble-cps on over BLE sends only 0xF0:0x67:0x23 and verifies readback
    state["fw"] = "2.7.0"
    state["settings"] = [_settings_page(0x40), _settings_page(0x42)]
    state["commands"] = []
    assert main(["channels", "--ble", "--ble-cps", "on", "--timeout", "0.5"]) == 0
    assert state["commands"] == [encode_set_ble_cps(True)]
    out = capsys.readouterr().out
    assert "ble_cps=on" in out

    # 3. Combined --speed off --ble-cps on sends 0x22 then 0x23
    state["fw"] = "2.7.0"
    state["settings"] = [_settings_page(0x44), _settings_page(0x06)]
    state["commands"] = []
    assert main(["channels", "--ble", "--speed", "off", "--ble-cps", "on", "--timeout", "0.5"]) == 0
    assert state["commands"] == [encode_set_ant_channels(False, True), encode_set_ble_cps(True)]
    capsys.readouterr()

    # 4. --ble-cps fails closed on FW 2.6.1 (exit 2)
    state["fw"] = "2.6.1"
    state["settings"] = [_settings_page(0x44)]
    state["commands"] = []
    assert main(["channels", "--ble", "--ble-cps", "off", "--timeout", "0.5"]) == 2
    assert state["commands"] == []
    assert "2.7.0" in capsys.readouterr().err

    # 5. Readback mismatch for ble_cps exits 1
    state["fw"] = "2.7.0"
    state["settings"] = [_settings_page(0x40), _settings_page(0x40)]
    state["commands"] = []
    assert main(["channels", "--ble", "--ble-cps", "on", "--timeout", "0.5"]) == 1
    assert "ble_cps" in capsys.readouterr().err

