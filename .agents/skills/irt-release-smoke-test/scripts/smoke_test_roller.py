#!/usr/bin/env python3
"""End-to-end hardware release smoke test for Inside Ride e-Motion rollers.

Verifies simultaneous ANT+ FE-C coexistence, BLE FTMS (0x1826, incl. Phase 10C
Spin-Down Op 0x13/0x14), BLE IRT Admin Service (Phase 10D e8990001/0002/0003),
and optionally buttonless Admin BLE DFU reboot (0xF0:0x64).

Run with:
    ./cli/.venv/bin/python \\
      .agents/skills/irt-release-smoke-test/scripts/smoke_test_roller.py \\
      --expect-fw <X.Y.Z>
"""

from __future__ import annotations

import argparse
import asyncio
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

from bleak import BleakClient, BleakScanner

from openant.easy.exception import AntException

from irt_cli.ant_transport import AntStickError, IrtFecClient
from irt_cli.dfu import IRT_DFU_SERVICE_UUID, flash_dfu, load_dfu_package
from irt_cli.protocol import (
    IRT_CMD_SET_DFU,
    PAGE_IRT_DIAGNOSTICS,
    PAGE_PRODUCT_INFO,
    decode_ble_cps_from_settings,
    encode_irt_specific_command,
    is_fw_at_least,
)

# Standard BLE UUIDs
GAP_SERVICE_UUID = "00001800-0000-1000-8000-00805f9b34fb"
GATT_SERVICE_UUID = "00001801-0000-1000-8000-00805f9b34fb"
DIS_SERVICE_UUID = "0000180a-0000-1000-8000-00805f9b34fb"
CPS_SERVICE_UUID = "00001818-0000-1000-8000-00805f9b34fb"
FTMS_SERVICE_UUID = "00001826-0000-1000-8000-00805f9b34fb"

DIS_FW_REV_UUID = "00002a26-0000-1000-8000-00805f9b34fb"
FTMS_FEATURE_UUID = "00002acc-0000-1000-8000-00805f9b34fb"
FTMS_IBD_UUID = "00002ad2-0000-1000-8000-00805f9b34fb"
FTMS_CTRL_PT_UUID = "00002ad9-0000-1000-8000-00805f9b34fb"
FTMS_STATUS_UUID = "00002ada-0000-1000-8000-00805f9b34fb"

# Phase 10D IRT Admin Service UUIDs
ADMIN_SERVICE_UUID = "e8990001-efd1-41bf-408c-e54bbbc844c4"
ADMIN_CMD_UUID = "e8990002-efd1-41bf-408c-e54bbbc844c4"
ADMIN_EVT_UUID = "e8990003-efd1-41bf-408c-e54bbbc844c4"

EXPECTED_FTMS_FEATURES = bytes.fromhex("804000000ce00000")  # bit 15 spin-down set
EXPECTED_SPINDOWN_RSP = bytes.fromhex("801301050f6d10")     # 3845..4205 (0.01 km/h)
EXPECTED_ADV_SVC_DATA = b"\x01 \x00"                        # Indoor Bike available
ADMIN_ALLOWLIST_PAGES = (0x37, 0x52, 0xF1, 0xF2, 0xF3, 0xF4, 0xF5)
ADMIN_ALLOWLIST_PAGES_2_10 = (0xF6, 0xF7)


def ok(label: str, detail: str = "") -> None:
    suffix = f" ({detail})" if detail else ""
    print(f"  [PASS] {label}{suffix}")


def wait_for_event(event: threading.Event, timeout_s: float, description: str) -> None:
    if not event.wait(timeout=timeout_s):
        raise TimeoutError(f"Timed out after {timeout_s:.1f}s waiting for {description}")


def clear_bluez_cache(address: str, skip: bool) -> None:
    if skip or not shutil.which("bluetoothctl"):
        return
    subprocess.run(
        ["bluetoothctl", "remove", address],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )


def decode_f4(page8: bytes | list[int]) -> tuple[int, int, int, int, int]:
    """Return (boot_count, reset_reason, last_err, last_line, uptime_s)."""
    boot_count = page8[1]
    reset_reason = page8[2]
    last_err = page8[3] | (page8[4] << 8)
    last_line = page8[5] | (page8[6] << 8)
    uptime_s = page8[7]
    return boot_count, reset_reason, last_err, last_line, uptime_s


def decode_51_fw(page8: bytes | list[int]) -> str:
    return f"{page8[3] >> 4}.{page8[3] & 0x0F}.{page8[2]}"


async def find_emotion_ble(
    address: str | None, timeout: float = 8.0
) -> tuple[str, str, list[str], dict[str, bytes]]:
    devs = await BleakScanner.discover(timeout=timeout, return_adv=True)
    for addr, (dev, adv) in devs.items():
        if address and addr.lower() != address.lower():
            continue
        uuids = [u.lower() for u in (adv.service_uuids or [])]
        if address or (
            (dev.name and "motion" in dev.name.lower())
            and (FTMS_SERVICE_UUID in uuids)
        ):
            svc_data = {k.lower(): bytes(v) for k, v in (adv.service_data or {}).items()}
            return addr, dev.name or "", uuids, svc_data
    raise RuntimeError(
        "E-Motion BLE device not found. Wake the roller (advertising timeout is 180s) "
        "and close any browser tab connected to it."
    )


async def flash_firmware(
    pkg_path: Path,
    device_id: int,
    address: str | None,
    use_ant_reboot: bool,
    timeout: float,
    skip_cache_clear: bool,
) -> None:
    pkg = load_dfu_package(pkg_path)
    if use_ant_reboot:
        print(f"Rebooting roller (device_id={device_id}) into DFU via ANT+...")
        ant_locked = threading.Event()
        with IrtFecClient(device_id=device_id, on_page=lambda _: ant_locked.set()) as client:
            wait_for_event(ant_locked, 6.0, "ANT+ FE-C tracking lock before DFU reboot")
            client.send_acknowledged(encode_irt_specific_command(IRT_CMD_SET_DFU))
        time.sleep(2.0)
    if address:
        clear_bluez_cache(address, skip_cache_clear)
    await flash_dfu(pkg, address=address, timeout=timeout)
    time.sleep(2.0)
    if address:
        clear_bluez_cache(address, skip_cache_clear)


async def run_ble_suite(
    target_addr: str,
    expect_fw: str | None,
    test_dfu_trigger: bool,
    reflash_path: Path | None,
    skip_cache_clear: bool,
    timeout: float,
) -> None:
    print(f"\n=== BLE FTMS (10A/10C) & IRT Admin (10D): {target_addr} ===")
    addr, name, adv_uuids, svc_data = await find_emotion_ble(target_addr, timeout=timeout)
    assert FTMS_SERVICE_UUID in adv_uuids, f"0x1826 missing from adv UUIDs: {adv_uuids}"
    assert svc_data.get(FTMS_SERVICE_UUID) == EXPECTED_ADV_SVC_DATA, (
        f"Unexpected FTMS service data: {svc_data!r}"
    )
    ok("Advertising payload", f"name={name!r}, uuids={adv_uuids}, svc_data=01 20 00")

    async with BleakClient(addr, timeout=15.0) as client:
        svcs = {s.uuid.lower(): [c.uuid.lower() for c in s.characteristics] for s in client.services}
        for req_svc in (
            GAP_SERVICE_UUID,
            GATT_SERVICE_UUID,
            DIS_SERVICE_UUID,
            FTMS_SERVICE_UUID,
            ADMIN_SERVICE_UUID,
        ):
            assert req_svc in svcs, f"Missing GATT service {req_svc}; found {list(svcs)}"

        fw_rev = (await client.read_gatt_char(DIS_FW_REV_UUID)).decode("utf-8", "replace").strip()
        if expect_fw:
            assert fw_rev == expect_fw, f"BLE DIS FW_REV={fw_rev!r}, expected {expect_fw!r}"
        ok("BLE DIS 0x2A26 FW_REV", fw_rev)

        supports_optional_cps = is_fw_at_least(fw_rev, "2.7.0")
        if not supports_optional_cps:
            assert CPS_SERVICE_UUID in adv_uuids, f"0x1818 missing from adv UUIDs: {adv_uuids}"
            assert DIS_SERVICE_UUID in adv_uuids, f"0x180A missing from adv UUIDs: {adv_uuids}"
            assert CPS_SERVICE_UUID in svcs, f"Missing GATT service {CPS_SERVICE_UUID}; found {list(svcs)}"
            ok("All 6 GATT services present")
        else:
            ok("All 5 core GATT services present", f"CPS present={CPS_SERVICE_UUID in svcs}")

        feat = bytes(await client.read_gatt_char(FTMS_FEATURE_UUID))
        assert feat == EXPECTED_FTMS_FEATURES, (
            f"0x2ACC={feat.hex(' ').upper()}, expected {EXPECTED_FTMS_FEATURES.hex(' ').upper()}"
        )
        ok("FTMS 0x2ACC features (bit 15 set)", feat.hex(" ").upper())

        cp_q: asyncio.Queue[tuple[float, bytes]] = asyncio.Queue()
        st_q: asyncio.Queue[tuple[float, bytes]] = asyncio.Queue()
        ibd_frames: list[tuple[float, bytes]] = []
        adm_frames: list[tuple[float, bytes]] = []

        await client.start_notify(FTMS_IBD_UUID, lambda _, d: ibd_frames.append((time.monotonic(), bytes(d))))
        await client.start_notify(FTMS_CTRL_PT_UUID, lambda _, d: cp_q.put_nowait((time.monotonic(), bytes(d))))
        await client.start_notify(FTMS_STATUS_UUID, lambda _, d: st_q.put_nowait((time.monotonic(), bytes(d))))
        await client.start_notify(ADMIN_EVT_UUID, lambda _, d: adm_frames.append((time.monotonic(), bytes(d))))

        async def cp_cmd(payload: bytes) -> tuple[float, bytes]:
            while not cp_q.empty():
                cp_q.get_nowait()
            await client.write_gatt_char(FTMS_CTRL_PT_UUID, payload, response=True)
            return await asyncio.wait_for(cp_q.get(), timeout=3.0)

        async def adm_send(payload: bytes, expect_data_page: int | None = None) -> bytes:
            start_idx = len(adm_frames)
            await client.write_gatt_char(ADMIN_CMD_UUID, payload, response=True)
            deadline = time.monotonic() + 2.5
            while time.monotonic() < deadline:
                for _, msg in adm_frames[start_idx:]:
                    if expect_data_page is not None:
                        if msg[0] == 0x00 and len(msg) == 10 and msg[2] == expect_data_page:
                            return msg
                    elif msg[0] != 0x00 and len(msg) == 10:
                        return msg
                await asyncio.sleep(0.05)
            raise TimeoutError(
                f"No Admin response for {payload.hex(' ').upper()} "
                f"(saw {adm_frames[start_idx:]})"
            )

        # Wait for automatic 0xF4 + 1 Hz 0xF1 stream
        await asyncio.sleep(1.3)
        auto_pages = {m[2] for _, m in adm_frames if len(m) == 10 and m[0] == 0x00}
        assert 0xF4 in auto_pages, f"Expected auto 0xF4 on CCCD enable; got {sorted(auto_pages)}"
        assert 0xF1 in auto_pages, f"Expected 1 Hz 0xF1 stream; got {sorted(auto_pages)}"
        ok("Admin auto stream on CCCD enable", "0xF4 + 1 Hz 0xF1")

        # Phase 10C FTMS Spin-Down
        _, r = await cp_cmd(bytes([0x13, 0x01]))
        assert r == bytes([0x80, 0x13, 0x05]), f"Expected 0x05 w/o control, got {r.hex(' ')}"
        ok("FTMS 0x13 01 rejected without control", r.hex(" ").upper())

        _, r = await cp_cmd(bytes([0x00]))
        assert r == bytes([0x80, 0x00, 0x01]), f"Request Control failed: {r.hex(' ')}"
        ok("FTMS 0x00 Request Control", r.hex(" ").upper())

        _, r = await cp_cmd(bytes([0x13, 0x03]))
        assert r == bytes([0x80, 0x13, 0x03]), f"Expected 0x03 bad param, got {r.hex(' ')}"
        ok("FTMS 0x13 03 rejected (invalid param)", r.hex(" ").upper())

        cal_started = False
        try:
            while not st_q.empty():
                st_q.get_nowait()
            ibd_before = len(ibd_frames)
            t_rsp, r = await cp_cmd(bytes([0x13, 0x01]))
            assert r == EXPECTED_SPINDOWN_RSP, (
                f"Expected 7 B {EXPECTED_SPINDOWN_RSP.hex(' ')}, got {r.hex(' ')}"
            )
            cal_started = True
            t_st, st = await asyncio.wait_for(st_q.get(), timeout=3.0)
            assert st == bytes([0x14, 0x01]) and t_st >= t_rsp, (
                f"Bad 0x14 start status/order: {st.hex(' ')} dt={(t_st - t_rsp)*1000:.0f}ms"
            )
            ok(
                "FTMS 0x13 01 start + 0x14 01 ordering",
                f"7 B target=3845..4205, dt={(t_st - t_rsp)*1000:.0f} ms",
            )

            await asyncio.sleep(1.5)
            ibd_delta = len(ibd_frames) - ibd_before
            assert ibd_delta >= 1, "0x2AD2 froze during active calibration!"
            ok("FTMS 0x2AD2 live during calibration", f"{ibd_delta} frames in 1.5 s")

            # Phase 10D cal-active guards
            for label, cmd in (
                ("Admin 0xF0:0x68:0x01 during cal", bytes([0xF0, 0x68, 0x01, 0, 0, 0, 0, 0])),
                ("Admin 0x01:0x80 during cal", bytes([0x01, 0x80, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF])),
                ("Admin 0xF0:0x61 during cal", bytes([0xF0, 0x61, 0xFF, 0xB0, 0x04, 0xFF, 0xFF, 0xFF])),
            ):
                m = await adm_send(cmd)
                assert m[0] == 0x04, f"{label} expected 0x04, got 0x{m[0]:02X}"
                ok(label, "0x04 ERR_BUSY_CAL")

            _, r = await cp_cmd(bytes([0x13, 0x01]))
            assert r == bytes([0x80, 0x13, 0x04]), f"Expected 0x04 busy, got {r.hex(' ')}"
            ok("FTMS 0x13 01 while active", r.hex(" ").upper())

            while not st_q.empty():
                st_q.get_nowait()
            _, r = await cp_cmd(bytes([0x13, 0x02]))
            assert r == bytes([0x80, 0x13, 0x01]), f"Abort failed: {r.hex(' ')}"
            cal_started = False
            _, st = await asyncio.wait_for(st_q.get(), timeout=3.0)
            assert st == bytes([0x14, 0x03]), f"Expected 0x14 03 after abort, got {st.hex(' ')}"
            ok("FTMS 0x13 02 abort + 0x14 03", st.hex(" ").upper())
        finally:
            if cal_started:
                try:
                    await cp_cmd(bytes([0x13, 0x02]))
                except Exception:
                    pass

        # Phase 10D 0x46 allowlist requests (plus 0xF6/0xF7 on FW >= 2.10.0)
        supports_v210 = is_fw_at_least(fw_rev, "2.10.0")
        allowlist = ADMIN_ALLOWLIST_PAGES + (ADMIN_ALLOWLIST_PAGES_2_10 if supports_v210 else ())
        boot_before_f9: int | None = None
        for pg in allowlist:
            m = await adm_send(bytes([0x46, 0xFF, 0xFF, 0xFF, 0xFF, 0x01, pg, 0x01]), expect_data_page=pg)
            page8 = m[2:]
            if pg == 0xF4:
                boot_count, reason, err, line, uptime_s = decode_f4(page8)
                assert err == 0, f"0xF4 reported last_err=0x{err:04X} line={line}"
                boot_before_f9 = boot_count
                ok("Admin 0x46 -> 0xF4", f"boot={boot_count} reason=0x{reason:02X} err=0x0000 up={uptime_s}s")
            elif pg == 0xF2 and supports_optional_cps:
                cps_enabled = decode_ble_cps_from_settings(page8[7])
                assert (CPS_SERVICE_UUID in adv_uuids) == cps_enabled, (
                    f"CPS adv mismatch: 0xF2 bit1={cps_enabled}, adv_uuids={adv_uuids}"
                )
                assert (CPS_SERVICE_UUID in svcs) == cps_enabled, (
                    f"CPS GATT mismatch: 0xF2 bit1={cps_enabled}, gatt_has_cps={CPS_SERVICE_UUID in svcs}"
                )
                ok(
                    "Admin 0x46 -> 0xF2 (BLE CPS matches adv/GATT)",
                    f"cps_enabled={cps_enabled} settings=0x{page8[7]:02X}",
                )
            else:
                ok(f"Admin 0x46 -> 0x{pg:02X}", page8.hex(" ").upper())

        # Phase 19B / v2.10.0+ 0xF9 accelerometer FIFO stream lifecycle & idempotent double-start
        if supports_v210:
            f9_started = False
            try:
                f9_start_idx = len(adm_frames)
                m = await adm_send(bytes([0xF0, 0x67, 0x25, 0x02, 0xFF, 0xFF, 0xFF, 0xFF]))
                assert m[0] == 0x01, f"0xF9 enable expected ACK_OK (0x01), got 0x{m[0]:02X}"
                f9_started = True
                await asyncio.sleep(1.2)
                f9_pkts = [msg for _, msg in adm_frames[f9_start_idx:] if len(msg) >= 5 and msg[0] == 0xF9]
                assert f9_pkts, "No 0xF9 raw accelerometer packets received after enabling 0xF0:0x67:0x25:0x02"
                assert all((p[2] & 0x80) == 0 for p in f9_pkts), f"0xF9 FIFO overrun reported: {f9_pkts}"
                ok("Admin 0xF9 start + FIFO stream", f"{len(f9_pkts)} pkts, no overrun")

                # Idempotent double-start (flags 0x02 -> 0x03) must preserve clean F_READ FIFO streaming
                f9_mid_idx = len(adm_frames)
                m = await adm_send(bytes([0xF0, 0x67, 0x25, 0x03, 0xFF, 0xFF, 0xFF, 0xFF]))
                assert m[0] == 0x01, f"0xF8+0xF9 double-start expected ACK_OK, got 0x{m[0]:02X}"
                await asyncio.sleep(0.9)
                f9_pkts2 = [msg for _, msg in adm_frames[f9_mid_idx:] if len(msg) >= 5 and msg[0] == 0xF9]
                assert f9_pkts2, "0xF9 stopped streaming after flags 0x02 -> 0x03 double-start"
                assert all((p[2] & 0x80) == 0 for p in f9_pkts2), f"0xF9 overrun after double-start: {f9_pkts2}"
                ok("Admin 0xF9 idempotent double-start (0x02->0x03)", f"{len(f9_pkts2)} pkts, no overrun")

                m = await adm_send(bytes([0xF0, 0x67, 0x25, 0x00, 0xFF, 0xFF, 0xFF, 0xFF]))
                assert m[0] == 0x01, f"0xF9 stop expected ACK_OK, got 0x{m[0]:02X}"
                f9_started = False
                await asyncio.sleep(0.3)
                stop_idx = len(adm_frames)
                await asyncio.sleep(0.7)
                leaked = [msg for _, msg in adm_frames[stop_idx:] if len(msg) >= 5 and msg[0] == 0xF9]
                assert not leaked, f"0xF9 packets leaked after stop: {len(leaked)}"
                ok("Admin 0xF9 clean stop", "0 leaked pkts")
            finally:
                if f9_started:
                    try:
                        await adm_send(bytes([0xF0, 0x67, 0x25, 0x00, 0xFF, 0xFF, 0xFF, 0xFF]))
                    except Exception:
                        pass

        # Negative / error cases & blink
        for label, cmd, expected_status in (
            ("Admin bad len (4 B)", bytes([0xF1, 0, 0, 0]), 0x03),
            ("Admin 0x46 disallow 0x50", bytes([0x46, 0xFF, 0xFF, 0xFF, 0xFF, 0x01, 0x50, 0x01]), 0x02),
            ("Admin 0x46 bad cmd 0x02", bytes([0x46, 0xFF, 0xFF, 0xFF, 0xFF, 0x01, 0xF2, 0x02]), 0x03),
            ("Admin unsupported 0xAA", bytes([0xAA, 0, 0, 0, 0, 0, 0, 0]), 0x02),
            ("Admin 0xF0:0x66 blink", bytes([0xF0, 0x66, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]), 0x01),
        ):
            m = await adm_send(cmd)
            assert m[0] == expected_status, (
                f"{label}: expected 0x{expected_status:02X}, got 0x{m[0]:02X}"
            )
            ok(label, f"status=0x{m[0]:02X}")

        # Final 0xF4 health check
        m = await adm_send(bytes([0x46, 0xFF, 0xFF, 0xFF, 0xFF, 0x01, 0xF4, 0x01]), expect_data_page=0xF4)
        bc_after, _, err, line, uptime_s = decode_f4(m[2:])
        assert err == 0, f"Final 0xF4 reported err=0x{err:04X} line={line}"
        if boot_before_f9 is not None:
            assert bc_after == boot_before_f9, f"Unexpected reboot during BLE suite: boot {boot_before_f9} -> {bc_after}"
        ok("Final Admin 0xF4 clean", f"last_err=0x0000 uptime={uptime_s}s")

    # Verify BLE disconnect auto-stops 0xF9 without reboot/error (FW >= 2.10.0)
    if supports_v210:
        async with BleakClient(addr, timeout=15.0) as client:
            f9_seen: list[bytes] = []
            await client.start_notify(
                ADMIN_EVT_UUID,
                lambda _, d: f9_seen.append(bytes(d)) if len(d) >= 5 and d[0] == 0xF9 else None,
            )
            await asyncio.sleep(0.2)
            await client.write_gatt_char(
                ADMIN_CMD_UUID,
                bytes([0xF0, 0x67, 0x25, 0x02, 0xFF, 0xFF, 0xFF, 0xFF]),
                response=True,
            )
            await asyncio.sleep(1.0)
            assert f9_seen, "0xF9 did not stream before disconnect auto-stop test"
        # Disconnected without sending stop; wait briefly and verify auto-stopped on reconnect
        await asyncio.sleep(1.0)
        async with BleakClient(addr, timeout=15.0) as client:
            f9_after_reconn: list[bytes] = []
            f4_reconn: list[bytes] = []

            def _on_reconn_evt(_: object, d: bytearray) -> None:
                b = bytes(d)
                if len(b) >= 5 and b[0] == 0xF9:
                    f9_after_reconn.append(b)
                elif len(b) == 10 and b[0] == 0x00 and b[2] == 0xF4:
                    f4_reconn.append(b)

            await client.start_notify(ADMIN_EVT_UUID, _on_reconn_evt)
            await asyncio.sleep(1.2)
            assert not f9_after_reconn, f"0xF9 still streaming after BLE disconnect: {len(f9_after_reconn)} pkts"
            assert f4_reconn, "Missing auto 0xF4 after reconnect"
            bc_reconn, _, err_reconn, line_reconn, _ = decode_f4(f4_reconn[-1][2:])
            assert err_reconn == 0, f"Post-disconnect 0xF4 err=0x{err_reconn:04X} line={line_reconn}"
            if boot_before_f9 is not None:
                assert bc_reconn == boot_before_f9, (
                    f"Unexpected reboot on 0xF9 disconnect: boot {boot_before_f9} -> {bc_reconn}"
                )
            ok("Admin 0xF9 auto-stop on BLE disconnect", f"0 leaked pkts, boot={bc_reconn}")

    # Optional buttonless DFU test (0xF0:0x64)
    if test_dfu_trigger:
        print("\n=== Buttonless Admin BLE DFU Trigger (0xF0:0x64) ===")
        got_ack: list[tuple[float, bytes]] = []
        disconnected_at: list[float] = []
        async with BleakClient(
            addr,
            timeout=15.0,
            disconnected_callback=lambda _: disconnected_at.append(time.monotonic()),
        ) as client:
            await client.start_notify(
                ADMIN_EVT_UUID,
                lambda _, d: got_ack.append((time.monotonic(), bytes(d))) if d[0] != 0x00 else None,
            )
            await asyncio.sleep(0.3)
            t_send = time.monotonic()
            await client.write_gatt_char(
                ADMIN_CMD_UUID,
                bytes([0xF0, 0x64, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]),
                response=True,
            )
            for _ in range(40):
                if disconnected_at:
                    break
                await asyncio.sleep(0.05)

        ack_hit = [(t, m) for t, m in got_ack if len(m) == 10 and m[0] == 0x01 and m[2] == 0xF0 and m[3] == 0x64]
        assert ack_hit, f"Missing ACK_OK for 0xF0:0x64 (got {got_ack})"
        ok("0xF0:0x64 ACK_OK flushed before reset", f"dt={(ack_hit[0][0] - t_send)*1000:.0f} ms")

        await asyncio.sleep(1.5)
        clear_bluez_cache(addr, skip_cache_clear)
        devs = await BleakScanner.discover(timeout=timeout, return_adv=True)
        dfu_found = any(
            IRT_DFU_SERVICE_UUID in [u.lower() for u in (adv.service_uuids or [])]
            for _, adv in devs.values()
        )
        assert dfu_found, "Roller did not advertise IRT DFU (0x1530) after 0xF0:0x64!"
        ok("IRT DFU bootloader advertising (0x1530)")

        assert reflash_path is not None
        print(f"Re-flashing {reflash_path.name} from DFU mode...")
        pkg = load_dfu_package(reflash_path)
        await flash_dfu(pkg, address=addr, timeout=timeout)
        time.sleep(2.0)
        clear_bluez_cache(addr, skip_cache_clear)
        ok("Re-flashed cleanly back to app mode")


async def _ble_target_advertising(target_addr: str, scan_s: float = 4.0) -> bool:
    devs = await BleakScanner.discover(timeout=scan_s, return_adv=True)
    return any(addr.lower() == target_addr.lower() for addr in devs)


def run_sleep_stay_off_suite(
    device_id: int,
    target_addr: str,
    wait_timeout_s: float,
    soak_s: float,
) -> None:
    """Passively wait for WDT SYSTEMOFF and assert zero ANT+/BLE wakeups across the soak window.

    Catches both immediate t=0s PIN_SHAKE wake loops (v2.10.0 Bug 1) and delayed
    t=81.6s MMA8652FC WAKE->SLEEP ASLP self-wakes (Bug 2) when soak_s >= 120s.
    """
    print(
        f"\n=== WDT Sleep & Stay-Off Verification (device_id={device_id}, "
        f"wait<={wait_timeout_s:.0f}s, soak={soak_s:.0f}s) ==="
    )
    lock = threading.Lock()
    state = {"rx": 0, "last_rx": time.monotonic(), "wake_pages": []}

    def _on_page(data: list[int]) -> None:
        with lock:
            state["rx"] += 1
            state["last_rx"] = time.monotonic()
            state["wake_pages"].append((time.monotonic(), list(data)))

    t_start = time.monotonic()
    with IrtFecClient(device_id=device_id, on_page=_on_page) as _client:
        # Phase 1: Wait for WDT to put roller into SYSTEMOFF (>= 8s consecutive ANT+ silence)
        sleep_detected_at: float | None = None
        while time.monotonic() - t_start < wait_timeout_s:
            time.sleep(1.0)
            with lock:
                rx = state["rx"]
                gap = time.monotonic() - state["last_rx"]
                if rx > 0 and gap >= 8.0:
                    sleep_detected_at = state["last_rx"]
                    state["wake_pages"].clear()
                    break

        assert sleep_detected_at is not None, (
            f"Roller did NOT enter WDT SYSTEMOFF within {wait_timeout_s:.0f}s "
            f"(rx={state['rx']} pages; check for WDT reload or instant wake loop)"
        )
        ok("WDT entered SYSTEMOFF (ANT+ silent >= 8 s)", f"after {sleep_detected_at - t_start:.1f} s")

        # Phase 2: Soak for >= soak_s (> 81.6 s ASLP window) monitoring BOTH ANT+ and BLE
        soak_start = time.monotonic()
        last_ble_check = soak_start
        while time.monotonic() - soak_start < soak_s:
            time.sleep(1.0)
            with lock:
                woke = list(state["wake_pages"])
            if woke:
                dt = woke[0][0] - sleep_detected_at
                sample = " ".join(f"{b:02X}" for b in woke[0][1])
                raise AssertionError(
                    f"Roller self-woke during SYSTEMOFF soak at +{dt:.1f} s (ANT+ RX: {sample})!"
                )
            now = time.monotonic()
            if now - last_ble_check >= 25.0:
                last_ble_check = now
                if asyncio.run(_ble_target_advertising(target_addr, scan_s=4.0)):
                    raise AssertionError(
                        f"Roller BLE ({target_addr}) started advertising during SYSTEMOFF soak at "
                        f"+{time.monotonic() - sleep_detected_at:.1f} s!"
                    )

        # Final BLE check at end of soak
        if asyncio.run(_ble_target_advertising(target_addr, scan_s=4.0)):
            raise AssertionError(
                f"Roller BLE ({target_addr}) advertising at end of {soak_s:.0f} s SYSTEMOFF soak!"
            )

    ok(
        "Stayed in SYSTEMOFF across full soak (no t=0s or t=81.6s self-wake)",
        f"{soak_s:.0f} s ANT+ & BLE silent",
    )


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description="E2E release smoke test for Inside Ride e-Motion rollers.")
    p.add_argument("--device-id", type=int, default=0, help="ANT+ FE-C device ID (0 = first found)")
    p.add_argument("--address", default=None, help="Optional BLE MAC address")
    p.add_argument("--flash", type=Path, default=None, help="DFU .zip to flash before testing")
    p.add_argument("--reflash", type=Path, default=None, help="DFU .zip to flash back after --test-dfu-trigger (defaults to --flash)")
    p.add_argument("--expect-fw", default=None, help="Expected FW version string, e.g. X.Y.Z")
    p.add_argument("--test-dfu-trigger", action="store_true", help="Also test Admin BLE 0xF0:0x64 DFU reboot (requires --flash or --reflash)")
    p.add_argument("--test-sleep-stay-off", action="store_true", help="Passively wait for WDT SYSTEMOFF and verify roller stays off (>= 120 s soak)")
    p.add_argument("--sleep-wait-timeout", type=float, default=440.0, help="Max seconds to wait for WDT SYSTEMOFF (default 440)")
    p.add_argument("--sleep-soak-seconds", type=float, default=120.0, help="Seconds to verify roller stays in SYSTEMOFF (> 81.6 s ASLP window; default 120)")
    p.add_argument("--skip-cache-clear", action="store_true", help="Skip BlueZ bluetoothctl remove <MAC>")
    p.add_argument("--no-ant", action="store_true", help="Skip ANT+ baseline and coexistence checks")
    p.add_argument("--timeout", type=float, default=8.0, help="BLE scan timeout in seconds")
    return p.parse_args()


def main() -> int:
    args = parse_args()
    reflash_path = args.reflash or args.flash
    if args.test_dfu_trigger and reflash_path is None:
        print("Error: --test-dfu-trigger requires --flash <zip> or --reflash <zip>.", file=sys.stderr)
        return 2

    try:
        if args.flash is not None:
            asyncio.run(
                flash_firmware(
                    args.flash,
                    device_id=args.device_id,
                    address=args.address,
                    use_ant_reboot=not args.no_ant,
                    timeout=max(args.timeout, 10.0),
                    skip_cache_clear=args.skip_cache_clear,
                )
            )

        ant_client: IrtFecClient | None = None
        ant_counts: dict[int, int] = {}
        ant_pages: dict[int, list[int]] = {}
        try:
            if not args.no_ant:
                print(f"\n=== ANT+ Baseline & Coexistence (device_id={args.device_id}) ===")
                ant_locked = threading.Event()
                ant_got_51 = threading.Event()
                ant_got_f4 = threading.Event()

                def _on_ant_page(d: list[int]) -> None:
                    ant_locked.set()
                    ant_counts[d[0]] = ant_counts.get(d[0], 0) + 1
                    ant_pages[d[0]] = d
                    if d[0] == PAGE_PRODUCT_INFO:
                        ant_got_51.set()
                    elif d[0] == PAGE_IRT_DIAGNOSTICS:
                        ant_got_f4.set()

                ant_client = IrtFecClient(device_id=args.device_id, on_page=_on_ant_page)
                ant_client.open()
                wait_for_event(ant_locked, 6.0, "ANT+ FE-C tracking lock")
                for pg in (PAGE_IRT_DIAGNOSTICS, PAGE_PRODUCT_INFO):
                    ant_client.send_acknowledged([0x46, 0xFF, 0xFF, 0xFF, 0xFF, 0x01, pg, 0x01])
                    time.sleep(0.6)
                wait_for_event(ant_got_f4, 3.0, "ANT+ 0xF4 boot diagnostics")
                wait_for_event(ant_got_51, 3.0, "ANT+ 0x51 product info")
                assert PAGE_PRODUCT_INFO in ant_pages, "No ANT+ 0x51 product info received"
                assert PAGE_IRT_DIAGNOSTICS in ant_pages, "No ANT+ 0xF4 boot diagnostics received"
                ant_fw = decode_51_fw(ant_pages[PAGE_PRODUCT_INFO])
                if args.expect_fw:
                    assert ant_fw == args.expect_fw, f"ANT+ 0x51 fw={ant_fw!r}, expected {args.expect_fw!r}"
                ok("ANT+ 0x51 FW version", ant_fw)
                bc, reason, err, line, up = decode_f4(ant_pages[PAGE_IRT_DIAGNOSTICS])
                assert err == 0, f"ANT+ 0xF4 last_err=0x{err:04X} line={line}"
                ok("ANT+ 0xF4 clean", f"boot={bc} reason=0x{reason:02X} err=0x0000 up={up}s")

            addr, _, _, _ = asyncio.run(find_emotion_ble(args.address, timeout=args.timeout))
            asyncio.run(
                run_ble_suite(
                    target_addr=addr,
                    expect_fw=args.expect_fw,
                    test_dfu_trigger=args.test_dfu_trigger,
                    reflash_path=reflash_path,
                    skip_cache_clear=args.skip_cache_clear,
                    timeout=args.timeout,
                )
            )
        finally:
            if ant_client is not None:
                ant_client.close()

        if not args.no_ant:
            print("\n=== ANT+ Coexistence Summary ===")
            assert ant_counts.get(0x10, 0) >= 5, f"ANT+ Page 0x10 dropped during BLE test: {ant_counts}"
            assert ant_counts.get(0xF1, 0) >= 2, f"ANT+ Page 0xF1 dropped during BLE test: {ant_counts}"
            ok("ANT+ stayed active throughout BLE suite", str({f"0x{k:02X}": v for k, v in sorted(ant_counts.items())}))

        if args.test_dfu_trigger and not args.no_ant:
            ant_pages.pop(PAGE_IRT_DIAGNOSTICS, None)
            post_locked = threading.Event()
            post_got_f4 = threading.Event()

            def _on_post_page(d: list[int]) -> None:
                post_locked.set()
                ant_pages[d[0]] = d
                if d[0] == PAGE_IRT_DIAGNOSTICS:
                    post_got_f4.set()

            with IrtFecClient(device_id=args.device_id, on_page=_on_post_page) as c:
                wait_for_event(post_locked, 6.0, "post-DFU ANT+ FE-C tracking lock")
                c.send_acknowledged([0x46, 0xFF, 0xFF, 0xFF, 0xFF, 0x01, PAGE_IRT_DIAGNOSTICS, 0x01])
                wait_for_event(post_got_f4, 3.0, "post-DFU ANT+ 0xF4 boot diagnostics")
            bc, reason, err, line, up = decode_f4(ant_pages[PAGE_IRT_DIAGNOSTICS])
            assert err == 0, f"Post-DFU 0xF4 last_err=0x{err:04X} line={line}"
            ok("Post-reflash ANT+ 0xF4 clean", f"boot={bc} reason=0x{reason:02X} err=0x0000 up={up}s")

        if args.test_sleep_stay_off:
            if args.no_ant:
                raise RuntimeError("--test-sleep-stay-off requires ANT+ monitoring (omit --no-ant)")
            run_sleep_stay_off_suite(
                device_id=args.device_id,
                target_addr=addr,
                wait_timeout_s=args.sleep_wait_timeout,
                soak_s=args.sleep_soak_seconds,
            )

        print("\nALL SMOKE TESTS PASSED!")
        return 0
    except (AntException, AntStickError, RuntimeError, FileNotFoundError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2
    except AssertionError as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        return 1
    except TimeoutError as exc:
        print(f"FAIL (timeout): {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
