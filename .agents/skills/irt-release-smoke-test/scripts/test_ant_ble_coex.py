#!/usr/bin/env python3
"""Quantitative ANT+ FE-C + BLE coexistence stress test for Inside Ride e-Motion rollers.

Uses raw openant.base.driver + Message.parse() (bypassing openant.easy's _last_data
duplicate-suppression and broken EVENT_TRANSFER_TX_FAILED filter) alongside bleak
running the exact PWA BLE subscription profile (0x2AD9, 0x2ADA, 0x2AD2, Admin 0x0003).

Measures BEFORE vs AFTER firmware changes across three phases:
  Phase A: ANT+ FE-C baseline (BLE disconnected)
  Phase B: ANT+ FE-C + active BLE PWA session (fast pre-update window + settled window
           spanning >=3.5 ANT_SP 27.43s sweeps, with GATT RTT probe & single-shot
           ANT+ Page 49 acknowledged target-power commands)
  Phase C: Post-BLE disconnect recovery

Run with:
    ./cli/.venv/bin/python \\
      .agents/skills/irt-release-smoke-test/scripts/test_ant_ble_coex.py \\
      [--device-id 0] [--address MAC] [--phase-a 30] [--phase-b 95] [--phase-c 30] [--sim-pm]
"""

from __future__ import annotations

import argparse
import array
import asyncio
import math
import queue
import statistics
import struct
import sys
import threading
import time
from dataclasses import dataclass, field

from bleak import BleakClient, BleakScanner
from openant.base.driver import find_driver
from openant.base.message import Message
from usb import USBError

from irt_cli.protocol import (
    ANTPLUS_NETWORK_KEY,
    FEC_CHANNEL_PERIOD,
    FEC_DEVICE_TYPE,
    FEC_RF_FREQ,
    PAGE_COMMAND_STATUS,
    PAGE_IRT_DIAGNOSTICS,
    PAGE_IRT_EXTRA_INFO,
    PAGE_IRT_SETTINGS_POWER_ADJUST,
    PAGE_PRODUCT_INFO,
    decode_command_status,
    decode_irt_extra_info,
    encode_request_data_page,
    encode_target_power,
)

FTMS_SERVICE_UUID = "00001826-0000-1000-8000-00805f9b34fb"
DIS_FW_REV_UUID = "00002a26-0000-1000-8000-00805f9b34fb"
FTMS_IBD_UUID = "00002ad2-0000-1000-8000-00805f9b34fb"
FTMS_CTRL_PT_UUID = "00002ad9-0000-1000-8000-00805f9b34fb"
FTMS_STATUS_UUID = "00002ada-0000-1000-8000-00805f9b34fb"
ADMIN_CMD_UUID = "e8990002-efd1-41bf-408c-e54bbbc844c4"
ADMIN_EVT_UUID = "e8990003-efd1-41bf-408c-e54bbbc844c4"

# Raw ANT channel event codes (Message.ID.RESPONSE_CHANNEL == 0x40, data[1] == 0x01)
EVT_RX_SEARCH_TIMEOUT = 0x01
EVT_RX_FAIL = 0x02
EVT_TX = 0x03
EVT_TRANSFER_RX_FAILED = 0x04
EVT_TRANSFER_TX_COMPLETED = 0x05
EVT_TRANSFER_TX_FAILED = 0x06
EVT_CHANNEL_CLOSED = 0x07
EVT_RX_FAIL_GO_TO_SEARCH = 0x08
EVT_CHANNEL_COLLISION = 0x09

# Simulated ANT+ Bike Power Master constants (Channel 1, optional --sim-pm)
PM_CHANNEL = 1
PM_DEVICE_TYPE = 0x0B
PM_TRANS_TYPE = 0x05
PM_PERIOD = 8182  # 0x1FF6


@dataclass
class TxResult:
    watts: int
    t_sent: float
    t_done: float
    ok: bool
    event_code: int
    latency_ms: float
    p241_matched: bool = False
    p71_seq: int | None = None
    p71_watts: int | None = None
    ftms_2ada_count: int = 0


@dataclass
class PhaseStats:
    name: str
    t_start: float
    t_end: float
    rx_ts: list[float] = field(default_factory=list)
    rx_fail_ts: list[float] = field(default_factory=list)
    go_search_ts: list[float] = field(default_factory=list)
    collision_ts: list[float] = field(default_factory=list)
    tx_results: list[TxResult] = field(default_factory=list)

    def summarize(self) -> dict[str, float | int]:
        dur_s = max(self.t_end - self.t_start, 1e-6)
        dur_m = dur_s / 60.0
        n_rx = len(self.rx_ts)
        n_fail = len(self.rx_fail_ts)
        total_slots = n_rx + n_fail
        hw_loss_pct = (100.0 * n_fail / total_slots) if total_slots else 100.0

        d050 = 0
        d075 = 0
        g15 = 0
        max_dt = 0.0
        drop_ts: list[float] = []
        for i in range(1, n_rx):
            dt = self.rx_ts[i] - self.rx_ts[i - 1]
            if dt > max_dt:
                max_dt = dt
            q = round(dt / 0.25)
            if q == 2:
                d050 += 1
                drop_ts.append(self.rx_ts[i - 1] + 0.25)
            elif q == 3:
                d075 += 1
            elif dt >= 1.4:
                g15 += 1

        # Peak 10-second sliding-window hardware loss %
        peak_10s_pct = 0.0
        t_cur = self.t_start
        while t_cur + 10.0 <= self.t_end + 0.01:
            w_end = t_cur + 10.0
            w_rx = sum(1 for t in self.rx_ts if t_cur <= t < w_end)
            w_fl = sum(1 for t in self.rx_fail_ts if t_cur <= t < w_end)
            if w_rx + w_fl >= 10:
                peak_10s_pct = max(peak_10s_pct, 100.0 * w_fl / (w_rx + w_fl))
            t_cur += 2.0

        # Rayleigh scan on RX_FAIL timestamps across 20..130 ms (1.25 ms BLE grid, non-divisors of 250 ms)
        best_r = 0.0
        best_z = 0.0
        best_period_ms = 0.0
        pts = self.rx_fail_ts if len(self.rx_fail_ts) >= 8 else drop_ts
        if len(pts) >= 8:
            t0 = pts[0]
            rel = [(t - t0) * 1000.0 for t in pts]
            n = len(rel)
            for units in range(16, 105):  # 20.00 ms .. 130.00 ms
                period = units * 1.25
                if abs((250.0 / period) - round(250.0 / period)) < 1e-6:
                    continue
                inv = 2.0 * math.pi / period
                cx = sum(math.cos(x * inv) for x in rel) / n
                cy = sum(math.sin(x * inv) for x in rel) / n
                r = math.hypot(cx, cy)
                if r > best_r:
                    best_r = r
                    best_z = n * r * r
                    best_period_ms = period

        n_tx = len(self.tx_results)
        tx_ok = sum(1 for r in self.tx_results if r.ok)
        p241_ok = sum(1 for r in self.tx_results if r.p241_matched)
        lats = [r.latency_ms for r in self.tx_results if r.ok]

        return {
            "dur_s": round(dur_s, 1),
            "rx_ok": n_rx,
            "rx_fail": n_fail,
            "go_search": len(self.go_search_ts),
            "collisions": len(self.collision_ts),
            "hw_loss_pct": round(hw_loss_pct, 2),
            "peak_10s_pct": round(peak_10s_pct, 1),
            "d050_per_min": round(d050 / dur_m, 2),
            "d075_per_min": round(d075 / dur_m, 2),
            "gaps_1_5s": g15,
            "max_dt_s": round(max_dt, 2),
            "rayleigh_z": round(best_z, 1),
            "rayleigh_r": round(best_r, 3),
            "rayleigh_period_ms": round(best_period_ms, 2),
            "tx_total": n_tx,
            "tx_1st_ack_ok": tx_ok,
            "tx_1st_ack_pct": round(100.0 * tx_ok / n_tx, 1) if n_tx else 0.0,
            "p241_match_ok": p241_ok,
            "tx_med_ms": round(statistics.median(lats), 1) if lats else 0.0,
            "tx_max_ms": round(max(lats), 1) if lats else 0.0,
        }


class RawAntFecHarness:
    """Raw USB ANT+ harness bypassing openant.easy filters and queues."""

    def __init__(self, device_id: int = 0) -> None:
        self.device_id = device_id
        self._driver = None
        self._running = False
        self._thread: threading.Thread | None = None
        self._buf = array.array("B", [])
        self._write_lock = threading.Lock()
        self._tx_event_q: queue.Queue[tuple[float, int]] = queue.Queue()
        self._stats_lock = threading.Lock()
        self._active_stats: PhaseStats | None = None
        self.latest_pages: dict[int, tuple[float, bytes]] = {}
        self._pm_enabled = False
        self._pm_event_count = 0
        self._pm_accum_power = 0

    def open(self) -> None:
        drv = find_driver()
        drv.open()
        self._driver = drv
        self._running = True
        self._thread = threading.Thread(target=self._reader_loop, name="raw-ant-rx", daemon=True)
        self._thread.start()

        # Reset stick and configure Channel 0 as FE-C bidirectional slave
        self._send(Message(Message.ID.RESET_SYSTEM, [0x00]))
        time.sleep(0.9)
        self._send(Message(Message.ID.SET_NETWORK_KEY, [0x00] + list(ANTPLUS_NETWORK_KEY)))
        time.sleep(0.05)
        self._send(Message(Message.ID.ASSIGN_CHANNEL, [0x00, 0x00, 0x00]))  # Ch0, bidir RX, net0
        time.sleep(0.05)
        cid = array.array("B", struct.pack("<BHBB", 0x00, self.device_id, FEC_DEVICE_TYPE, 0x00))
        self._send(Message(Message.ID.SET_CHANNEL_ID, cid))
        time.sleep(0.05)
        self._send(Message(Message.ID.SET_CHANNEL_RF_FREQ, [0x00, FEC_RF_FREQ]))
        time.sleep(0.05)
        per = array.array("B", struct.pack("<BH", 0x00, FEC_CHANNEL_PERIOD))
        self._send(Message(Message.ID.SET_CHANNEL_PERIOD, per))
        time.sleep(0.05)
        self._send(Message(Message.ID.SET_CHANNEL_SEARCH_TIMEOUT, [0x00, 0xFF]))
        time.sleep(0.05)
        self._send(Message(Message.ID.OPEN_CHANNEL, [0x00]))

    def start_sim_pm(self, pm_device_id: int) -> None:
        """Open Channel 1 as a simulated ANT+ Bike Power Master matching roller's PM ID."""
        if pm_device_id in (0, 0xFFFF):
            return
        self._pm_enabled = True
        self._send(Message(Message.ID.ASSIGN_CHANNEL, [PM_CHANNEL, 0x10, 0x00]))  # Master TX
        time.sleep(0.05)
        cid = array.array("B", struct.pack("<BHBB", PM_CHANNEL, pm_device_id, PM_DEVICE_TYPE, PM_TRANS_TYPE))
        self._send(Message(Message.ID.SET_CHANNEL_ID, cid))
        time.sleep(0.05)
        self._send(Message(Message.ID.SET_CHANNEL_RF_FREQ, [PM_CHANNEL, FEC_RF_FREQ]))
        time.sleep(0.05)
        per = array.array("B", struct.pack("<BH", PM_CHANNEL, PM_PERIOD))
        self._send(Message(Message.ID.SET_CHANNEL_PERIOD, per))
        time.sleep(0.05)
        self._send_pm_page()
        self._send(Message(Message.ID.OPEN_CHANNEL, [PM_CHANNEL]))
        print(f"  [SIM-PM] Opened Channel {PM_CHANNEL} as ANT+ Bike Power Master (id={pm_device_id}, period={PM_PERIOD})")

    def _send_pm_page(self) -> None:
        self._pm_event_count = (self._pm_event_count + 1) & 0xFF
        watts = 180
        self._pm_accum_power = (self._pm_accum_power + watts) & 0xFFFF
        payload = [
            0x10,
            self._pm_event_count,
            0xFF,
            90,
            self._pm_accum_power & 0xFF,
            (self._pm_accum_power >> 8) & 0xFF,
            watts & 0xFF,
            (watts >> 8) & 0xFF,
        ]
        self._send(Message(Message.ID.BROADCAST_DATA, array.array("B", [PM_CHANNEL] + payload)))

    def close(self) -> None:
        self._running = False
        if self._driver is not None:
            try:
                if self._pm_enabled:
                    self._send(Message(Message.ID.CLOSE_CHANNEL, [PM_CHANNEL]))
                self._send(Message(Message.ID.CLOSE_CHANNEL, [0x00]))
                time.sleep(0.1)
                self._send(Message(Message.ID.RESET_SYSTEM, [0x00]))
            except Exception:
                pass
        if self._thread is not None:
            self._thread.join(timeout=2.0)
            self._thread = None
        if self._driver is not None:
            try:
                self._driver.close()
            except Exception:
                pass
            self._driver = None

    def set_active_stats(self, stats: PhaseStats | None) -> None:
        with self._stats_lock:
            self._active_stats = stats

    def _send(self, msg: Message) -> None:
        assert self._driver is not None
        raw = msg.get()
        with self._write_lock:
            self._driver.write(raw)

    def _read_next_message(self) -> Message | None:
        assert self._driver is not None
        while self._running:
            if len(self._buf) >= 5 and len(self._buf) >= self._buf[1] + 4:
                pkt = self._buf[: self._buf[1] + 4]
                self._buf = self._buf[self._buf[1] + 4 :]
                return Message.parse(pkt)
            try:
                chunk = self._driver.read()
                if chunk:
                    self._buf.extend(chunk)
            except USBError:
                continue
            except Exception:
                if not self._running:
                    return None
                time.sleep(0.01)
        return None

    def _reader_loop(self) -> None:
        while self._running:
            msg = self._read_next_message()
            if msg is None:
                break
            now = time.monotonic()
            mid = msg._id
            data = msg._data

            if mid in (Message.ID.BROADCAST_DATA, Message.ID.ACKNOWLEDGED_DATA) and len(data) >= 9:
                ch = data[0]
                payload = bytes(data[1:9])
                if ch == 0:
                    self.latest_pages[payload[0]] = (now, payload)
                    with self._stats_lock:
                        if self._active_stats is not None:
                            self._active_stats.rx_ts.append(now)
            elif mid == Message.ID.RESPONSE_CHANNEL and len(data) >= 3 and data[1] == 0x01:
                ch = data[0]
                evt = data[2]
                if ch == PM_CHANNEL and evt == EVT_TX and self._pm_enabled:
                    try:
                        self._send_pm_page()
                    except Exception:
                        pass
                elif ch == 0:
                    with self._stats_lock:
                        st = self._active_stats
                        if st is not None:
                            if evt == EVT_RX_FAIL:
                                st.rx_fail_ts.append(now)
                            elif evt == EVT_RX_FAIL_GO_TO_SEARCH:
                                st.go_search_ts.append(now)
                            elif evt == EVT_CHANNEL_COLLISION:
                                st.collision_ts.append(now)
                    if evt in (EVT_TRANSFER_TX_COMPLETED, EVT_TRANSFER_TX_FAILED, EVT_RX_FAIL_GO_TO_SEARCH):
                        self._tx_event_q.put((now, evt))

    def wait_for_lock(self, timeout: float = 10.0) -> bool:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if 0x10 in self.latest_pages or PAGE_IRT_EXTRA_INFO in self.latest_pages:
                return True
            time.sleep(0.1)
        return False

    def send_single_shot_ack(self, payload: list[int], timeout: float = 1.6) -> tuple[bool, int, float]:
        """Send 1 hardware ACKNOWLEDGED_DATA frame directly to stick (no retries)."""
        while not self._tx_event_q.empty():
            try:
                self._tx_event_q.get_nowait()
            except queue.Empty:
                break
        t_sent = time.monotonic()
        self._send(Message(Message.ID.ACKNOWLEDGED_DATA, array.array("B", [0x00] + payload)))
        deadline = t_sent + timeout
        while time.monotonic() < deadline:
            rem = max(0.01, deadline - time.monotonic())
            try:
                t_evt, evt = self._tx_event_q.get(timeout=rem)
                if evt == EVT_TRANSFER_TX_COMPLETED:
                    return True, evt, (t_evt - t_sent) * 1000.0
                if evt in (EVT_TRANSFER_TX_FAILED, EVT_RX_FAIL_GO_TO_SEARCH):
                    return False, evt, (t_evt - t_sent) * 1000.0
            except queue.Empty:
                break
        return False, -1, (time.monotonic() - t_sent) * 1000.0

    def request_page(self, page_id: int, retries: int = 3, timeout: float = 2.0) -> bytes | None:
        t0 = time.monotonic()
        req = encode_request_data_page(page_id)
        for _ in range(retries):
            ok, _, _ = self.send_single_shot_ack(req)
            if ok:
                deadline = time.monotonic() + timeout
                while time.monotonic() < deadline:
                    entry = self.latest_pages.get(page_id)
                    if entry is not None and entry[0] >= t0:
                        return entry[1]
                    time.sleep(0.05)
            time.sleep(0.15)
        return None


def decode_f4(page: bytes) -> tuple[int, int, int, int, int]:
    return page[1], page[2], page[3] | (page[4] << 8), page[5] | (page[6] << 8), page[7]


def decode_51_fw(page: bytes) -> str:
    return f"{page[3] >> 4}.{page[3] & 0x0F}.{page[2]}"


async def find_emotion_ble(address: str | None, timeout: float = 10.0) -> tuple[str, str]:
    devs = await BleakScanner.discover(timeout=timeout, return_adv=True)
    for addr, (dev, adv) in devs.items():
        if address and addr.lower() != address.lower():
            continue
        uuids = [u.lower() for u in (adv.service_uuids or [])]
        if address or ((dev.name and "motion" in dev.name.lower()) and (FTMS_SERVICE_UUID in uuids)):
            return addr, dev.name or ""
    raise RuntimeError(
        "E-Motion BLE device not found. Wake the roller (180 s advertising timeout) "
        "and disconnect any PWA tab."
    )


def print_phase_summary(st: PhaseStats) -> dict[str, float | int]:
    s = st.summarize()
    print(f"\n--- {st.name} ({s['dur_s']} s) ---")
    print(
        f"  ANT+ RX: ok={s['rx_ok']}  rx_fail={s['rx_fail']}  go_search={s['go_search']}  "
        f"collisions={s['collisions']}  hw_loss={s['hw_loss_pct']}%  peak_10s={s['peak_10s_pct']}%"
    )
    print(
        f"  Gaps:    d050={s['d050_per_min']}/m  d075={s['d075_per_min']}/m  "
        f"gaps>=1.5s={s['gaps_1_5s']}  max_dt={s['max_dt_s']}s  "
        f"Rayleigh Z={s['rayleigh_z']} (R={s['rayleigh_r']} @ {s['rayleigh_period_ms']}ms)"
    )
    print(
        f"  Page 49: 1st-shot ACK={s['tx_1st_ack_ok']}/{s['tx_total']} ({s['tx_1st_ack_pct']}%)  "
        f"p241_match={s['p241_match_ok']}/{s['tx_total']}  "
        f"med_lat={s['tx_med_ms']}ms  max_lat={s['tx_max_ms']}ms"
    )
    return s


async def run_test(args: argparse.Namespace) -> int:
    ant = RawAntFecHarness(device_id=args.device_id)
    ant.open()
    try:
        print(f"Waiting for ANT+ FE-C lock (device_id={args.device_id})...")
        if not ant.wait_for_lock(timeout=10.0):
            print("ERROR: No ANT+ FE-C trainer found.", file=sys.stderr)
            return 2

        p51 = ant.request_page(PAGE_PRODUCT_INFO)
        p_f4 = ant.request_page(PAGE_IRT_DIAGNOSTICS)
        p_f3 = ant.request_page(PAGE_IRT_SETTINGS_POWER_ADJUST)
        p_f1 = ant.latest_pages.get(PAGE_IRT_EXTRA_INFO)

        fw = decode_51_fw(p51) if p51 else "unknown"
        bc0, reas0, err0, line0, up0 = decode_f4(p_f4) if p_f4 else (0, 0, 0, 0, 0)
        pm_id = (p_f3[1] | (p_f3[2] << 8)) if p_f3 else 0xFFFF
        f1_info = decode_irt_extra_info(list(p_f1[1])) if p_f1 else None
        print(
            f"Locked: FW={fw}  0xF4(boot={bc0}, reason=0x{reas0:02X}, err=0x{err0:04X}, up={up0}s)  "
            f"0xF3(pm_id={pm_id})  0xF1={f1_info}"
        )

        # Wait past 8s post-boot so ANT_BP high-priority search (7.5s) doesn't skew Phase A
        if up0 < 9:
            wait_s = 9 - up0
            print(f"Waiting {wait_s}s for post-boot ANT_BP high-priority search to finish...")
            await asyncio.sleep(wait_s)

        if args.sim_pm:
            ant.start_sim_pm(pm_id)
            await asyncio.sleep(1.5)

        ble_addr, ble_name = await find_emotion_ble(args.address, timeout=10.0)
        print(f"Found BLE roller: {ble_name!r} @ {ble_addr}")

        async def run_page49_burst(
            st: PhaseStats,
            duration_s: float,
            interval_s: float,
            targets: list[int],
            st_2ada_counter: list[int] | None = None,
        ) -> None:
            t_end = time.monotonic() + duration_s
            idx = 0
            next_tx = time.monotonic() + 1.5
            while time.monotonic() < t_end:
                now = time.monotonic()
                if now >= next_tx and idx < len(targets):
                    watts = targets[idx]
                    idx += 1
                    next_tx = now + interval_s
                    c_before = st_2ada_counter[0] if st_2ada_counter is not None else 0
                    ok, evt, lat_ms = ant.send_single_shot_ack(encode_target_power(watts))
                    # Wait for next 0xF1 (<=2.2s) to verify target took effect
                    p241_ok = False
                    deadline = time.monotonic() + 2.3
                    t_check = time.monotonic()
                    while time.monotonic() < deadline:
                        entry = ant.latest_pages.get(PAGE_IRT_EXTRA_INFO)
                        if entry is not None and entry[0] >= t_check - 0.1:
                            ex = decode_irt_extra_info(list(entry[1]))
                            if ex.resistance_mode == 2 and ex.target == watts:
                                p241_ok = True
                                break
                        await asyncio.sleep(0.08)
                    c_after = st_2ada_counter[0] if st_2ada_counter is not None else 0
                    st.tx_results.append(
                        TxResult(
                            watts=watts,
                            t_sent=now,
                            t_done=time.monotonic(),
                            ok=ok,
                            event_code=evt,
                            latency_ms=lat_ms,
                            p241_matched=p241_ok,
                            ftms_2ada_count=c_after - c_before,
                        )
                    )
                await asyncio.sleep(0.05)

        # ---------------- PHASE A: ANT+ BASELINE (BLE OFF) ----------------
        print(f"\n=== Phase A: ANT+ Baseline (BLE disconnected, {args.phase_a}s) ===")
        st_a = PhaseStats("Phase A: ANT+ Baseline (BLE OFF)", time.monotonic(), 0.0)
        ant.set_active_stats(st_a)
        n_a = max(4, int((args.phase_a - 2) / 4.0))
        targets_a = [150 + (i % 6) * 15 for i in range(n_a)]
        await run_page49_burst(st_a, args.phase_a, 4.0, targets_a)
        st_a.t_end = time.monotonic()
        ant.set_active_stats(None)
        sum_a = print_phase_summary(st_a)

        # ---------------- PHASE B: ANT+ + ACTIVE BLE PWA SESSION ----------------
        print(f"\n=== Phase B: ANT+ + BLE PWA Session (settle=7s, measure={args.phase_b}s) ===")
        ibd_ts: list[float] = []
        adm_f1_ts: list[float] = []
        adm_all: list[tuple[float, bytes]] = []
        st_2ada_events: list[tuple[float, bytes]] = []
        st_2ada_count = [0]
        cp_q: asyncio.Queue[bytes] = asyncio.Queue()

        ble_cleaned = False
        async with BleakClient(ble_addr, timeout=15.0) as client:
            t_conn = time.monotonic()
            fw_ble = (await client.read_gatt_char(DIS_FW_REV_UUID)).decode("utf-8", "replace").strip()

            # Exact PWA subscriptions: 0x2AD9, 0x2ADA, 0x2AD2, Admin 0x0003
            await client.start_notify(FTMS_CTRL_PT_UUID, lambda _, d: cp_q.put_nowait(bytes(d)))

            def _on_2ada(_, d: bytearray) -> None:
                st_2ada_events.append((time.monotonic(), bytes(d)))
                st_2ada_count[0] += 1

            def _on_admin(_, d: bytearray) -> None:
                b = bytes(d)
                now_m = time.monotonic()
                adm_all.append((now_m, b))
                if len(b) == 10 and b[0] == 0x00 and b[2] == 0xF1:
                    adm_f1_ts.append(now_m)

            await client.start_notify(FTMS_STATUS_UUID, _on_2ada)
            await client.start_notify(FTMS_IBD_UUID, lambda _, __: ibd_ts.append(time.monotonic()))
            await client.start_notify(ADMIN_EVT_UUID, _on_admin)

            # PWA connect writes: FTMS Request Control (0x00) + 6 Admin 0x46 page reads
            await client.write_gatt_char(FTMS_CTRL_PT_UUID, bytes([0x00]), response=True)
            rsp = await asyncio.wait_for(cp_q.get(), timeout=3.0)
            assert rsp == bytes([0x80, 0x00, 0x01]), f"Request Control failed: {rsp.hex(' ')}"

            for pg in (0x52, 0xF2, 0x37, 0xF3, 0xF4, 0xF5):
                await client.write_gatt_char(
                    ADMIN_CMD_UUID, bytes(encode_request_data_page(pg)), response=True
                )

            # Measure fast-BLE window (t < 5s) before FIRST_CONN_PARAMS_UPDATE_DELAY
            fast_rem = max(0.0, 4.7 - (time.monotonic() - t_conn))
            if fast_rem > 1.2:
                st_fast = PhaseStats("Phase B0: Fast-BLE Pre-Update Window (<5s)", time.monotonic(), 0.0)
                ant.set_active_stats(st_fast)
                await run_page49_burst(st_fast, fast_rem, 1.5, [195, 210], st_2ada_count)
                st_fast.t_end = time.monotonic()
                ant.set_active_stats(None)
                print_phase_summary(st_fast)

            # Wait until t >= 7.5s post-connect so conn_params negotiation completes
            settle_rem = max(0.0, 7.5 - (time.monotonic() - t_conn))
            if settle_rem > 0:
                await asyncio.sleep(settle_rem)

            # Unprivileged GATT Write-With-Response RTT probe (reveals effective conn interval * (lat+1))
            rtts_ms: list[float] = []
            req_f1 = bytes(encode_request_data_page(0xF1))
            for i in range(12):
                await asyncio.sleep(0.037 + (i % 5) * 0.019)
                t0 = time.monotonic()
                await client.write_gatt_char(ADMIN_CMD_UUID, req_f1, response=True)
                rtts_ms.append((time.monotonic() - t0) * 1000.0)
            print(
                f"  [BLE] FW={fw_ble}  Settled GATT Write-Response RTT (n={len(rtts_ms)}): "
                f"min={min(rtts_ms):.1f}ms  med={statistics.median(rtts_ms):.1f}ms  "
                f"p90={sorted(rtts_ms)[int(0.9*len(rtts_ms))]:.1f}ms  max={max(rtts_ms):.1f}ms"
            )

            # Main settled Phase B measurement
            ibd_start = len(ibd_ts)
            f1_start = len(adm_f1_ts)
            st_b = PhaseStats(f"Phase B: Settled BLE + ANT+ ({args.phase_b}s)", time.monotonic(), 0.0)
            ant.set_active_stats(st_b)
            n_b = max(8, int((args.phase_b - 3) / 4.2))
            targets_b = [145 + (i % 7) * 15 for i in range(n_b)]
            await run_page49_burst(st_b, args.phase_b, 4.2, targets_b, st_2ada_count)
            st_b.t_end = time.monotonic()
            ant.set_active_stats(None)
            sum_b = print_phase_summary(st_b)

            ibd_rate = (len(ibd_ts) - ibd_start) / max(st_b.t_end - st_b.t_start, 1e-6)
            f1_rate = (len(adm_f1_ts) - f1_start) / max(st_b.t_end - st_b.t_start, 1e-6)
            print(
                f"  BLE stream during Phase B: 0x2AD2={ibd_rate:.2f} Hz  "
                f"Admin 0xF1={f1_rate:.2f} Hz  0x2ADA events={sum(r.ftms_2ada_count for r in st_b.tx_results)}"
            )

            # Test duplicate ANT+ Page 49 deduplication on 0x2ADA + p71 sequence increment
            dup_w = 215
            ok1, _, _ = ant.send_single_shot_ack(encode_target_power(dup_w))
            await asyncio.sleep(0.5)
            p71_1 = ant.request_page(PAGE_COMMAND_STATUS)
            seq1 = decode_command_status(list(p71_1)).sequence if p71_1 else None
            c_before_dup = st_2ada_count[0]
            ok2, _, _ = ant.send_single_shot_ack(encode_target_power(dup_w))
            await asyncio.sleep(0.5)
            c_after_dup = st_2ada_count[0]
            p71_2 = ant.request_page(PAGE_COMMAND_STATUS)
            seq2 = decode_command_status(list(p71_2)).sequence if p71_2 else None
            print(
                f"  [DEDUP CHECK] dup Page49({dup_w}W): ok=({ok1},{ok2}) "
                f"p71_seq=({seq1}->{seq2}) 0x2ADA_emitted_on_dup={c_after_dup - c_before_dup}"
            )

            # Cleanly reset roller back to STANDARD level 0 (servo=2000) via BLE FTMS Reset (0x01)
            # before disconnecting so Phase C starts from a clean state, then repeat cleanup after Phase C.
            await client.write_gatt_char(FTMS_CTRL_PT_UUID, bytes([0x01]), response=True)
            try:
                await asyncio.wait_for(cp_q.get(), timeout=2.0)
            except TimeoutError:
                pass
            ble_cleaned = True

        # Wait 1.5s after BLE disconnect
        await asyncio.sleep(1.5)

        # ---------------- PHASE C: POST-BLE DISCONNECT RECOVERY ----------------
        print(f"\n=== Phase C: Post-BLE Disconnect Recovery ({args.phase_c}s) ===")
        st_c = PhaseStats("Phase C: Post-BLE Recovery (BLE OFF)", time.monotonic(), 0.0)
        ant.set_active_stats(st_c)
        n_c = max(4, int((args.phase_c - 2) / 4.0))
        targets_c = [155 + (i % 6) * 15 for i in range(n_c)]
        await run_page49_burst(st_c, args.phase_c, 4.0, targets_c)
        st_c.t_end = time.monotonic()
        ant.set_active_stats(None)
        sum_c = print_phase_summary(st_c)

        # Cleanup: Park servo at 2000 via ANT+ Page 48 (0% basic resistance), NOT Page 49 0W!
        ant.send_single_shot_ack([0x30, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x00])
        await asyncio.sleep(2.2)
        f1_final = ant.latest_pages.get(PAGE_IRT_EXTRA_INFO)
        final_servo = decode_irt_extra_info(list(f1_final[1])).servo_position if f1_final else -1
        p_f4_end = ant.request_page(PAGE_IRT_DIAGNOSTICS)
        bc1, reas1, err1, line1, up1 = decode_f4(p_f4_end) if p_f4_end else (-1, 0, -1, 0, 0)

        print("\n=== SUMMARY ===")
        print(
            f"  Phase A (BLE OFF): hw_loss={sum_a['hw_loss_pct']}%  peak10s={sum_a['peak_10s_pct']}%  "
            f"d050={sum_a['d050_per_min']}/m  Page49_1stAck={sum_a['tx_1st_ack_pct']}%"
        )
        print(
            f"  Phase B (BLE ON) : hw_loss={sum_b['hw_loss_pct']}%  peak10s={sum_b['peak_10s_pct']}%  "
            f"d050={sum_b['d050_per_min']}/m  Page49_1stAck={sum_b['tx_1st_ack_pct']}%  "
            f"RayleighZ={sum_b['rayleigh_z']}"
        )
        print(
            f"  Phase C (BLE OFF): hw_loss={sum_c['hw_loss_pct']}%  peak10s={sum_c['peak_10s_pct']}%  "
            f"d050={sum_c['d050_per_min']}/m  Page49_1stAck={sum_c['tx_1st_ack_pct']}%"
        )
        print(
            f"  Cleanup & Health : final_servo={final_servo} (expect 2000)  "
            f"0xF4(boot={bc0}->{bc1}, err=0x{err1:04X}, line={line1}, up={up1}s)  ble_cleaned={ble_cleaned}"
        )

        if args.strict:
            assert err1 == 0, f"0xF4 error recorded: 0x{err1:04X} line={line1}"
            assert bc1 == bc0, f"Unexpected reboot during test: bootCount {bc0} -> {bc1}"
            assert final_servo == 2000, f"Servo not parked at 2000 after cleanup (got {final_servo})"
            assert sum_b["hw_loss_pct"] <= 5.0, f"Phase B hw_loss {sum_b['hw_loss_pct']}% > 5.0%"
            assert sum_b["peak_10s_pct"] <= 15.0, f"Phase B peak 10s loss {sum_b['peak_10s_pct']}% > 15.0%"
            assert sum_b["tx_1st_ack_pct"] >= 95.0, f"Phase B 1st-shot Page49 ACK {sum_b['tx_1st_ack_pct']}% < 95%"
            print("  [PASS] All strict coexistence assertions passed!")
        return 0
    finally:
        ant.close()


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Quantitative ANT+ FE-C + BLE coexistence stress test.")
    p.add_argument("--device-id", type=int, default=0, help="ANT+ FE-C device ID (0 = first found)")
    p.add_argument("--address", default=None, help="Optional BLE MAC address")
    p.add_argument("--phase-a", type=float, default=30.0, help="Phase A baseline duration (s)")
    p.add_argument("--phase-b", type=float, default=95.0, help="Phase B settled BLE+ANT+ duration (s)")
    p.add_argument("--phase-c", type=float, default=30.0, help="Phase C recovery duration (s)")
    p.add_argument("--sim-pm", action="store_true", help="Simulate ANT+ Bike Power Master on Ch1 matching roller 0xF3 PM ID")
    p.add_argument("--strict", action="store_true", help="Exit non-zero if coexistence thresholds fail")
    return p.parse_args()


def main() -> int:
    args = parse_args()
    try:
        return asyncio.run(run_test(args))
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
