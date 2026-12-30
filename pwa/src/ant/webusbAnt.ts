/**
 * WebUSB ANT+ USB stick driver (Dynastream / Garmin USB2 0fcf:1008 & USB-m 0fcf:1009).
 * Works in Chromium on Linux, macOS, Windows (WinUSB), and Android (USB-C OTG).
 */

import {
  AntChannelType,
  AntEventCode,
  AntFrame,
  AntFrameParser,
  AntMsgId,
  buildAntFrame,
} from './framer';

export const ANT_USB_FILTERS: USBDeviceFilter[] = [
  { vendorId: 0x0fcf, productId: 0x1008 }, // ANTUSB2
  { vendorId: 0x0fcf, productId: 0x1009 }, // ANTUSB-m
];

export const ANTPLUS_NETWORK_KEY = [0xb9, 0xa5, 0x21, 0xfb, 0xbd, 0x72, 0xc3, 0x45];
export const ANTPLUS_RF_FREQ = 57; // 2457 MHz

export interface DiscoveredAntDevice {
  deviceId: number;
  deviceType: number;
  transmissionType: number;
  lastSeenMs: number;
  /** Signed signal strength in dBm (ANT RSSI measurement type 0x20; higher = stronger). */
  rssiDbm?: number;
  /** Receiver AGC gain reading (ANT RSSI measurement type 0x10, e.g. ANTUSB-m; raw debug only, not reliable for proximity). */
  rssiAgc?: number;
  /** Rolling broadcast packet reception rate in Hz (computed during active scan). */
  packetRateHz?: number;
  /** Rolling link quality percentage 0..100 derived from packetRateHz vs expected ~4 Hz rate. */
  linkQualityPct?: number;
}

/**
 * Parse ANT extended RX payload appended after the 9-byte [channel, data0..7] header.
 * Flag bits:
 *   0x80 = Channel ID (4B: deviceId LE, deviceType, transType)
 *   0x40 = RSSI:
 *     - measurementType 0x20 (3B): [0x20, rssiDbm (int8), threshold (int8)]
 *     - measurementType 0x10 (4B): [0x10, gainFlag, agcLo, agcHi] (lower AGC gain = stronger/closer)
 */
export function parseExtendedRxDevice(
  payload: Uint8Array,
  nowMs = Date.now(),
): DiscoveredAntDevice | undefined {
  if (payload.length < 14) return undefined;
  const flag = payload[9];
  if ((flag & 0x80) === 0) return undefined;

  const device: DiscoveredAntDevice = {
    deviceId: payload[10] | (payload[11] << 8),
    deviceType: payload[12],
    transmissionType: payload[13],
    lastSeenMs: nowMs,
  };

  if ((flag & 0x40) !== 0 && payload.length >= 17) {
    const measurementType = payload[14];
    if (measurementType === 0x20) {
      const rawRssi = payload[15];
      device.rssiDbm = rawRssi > 127 ? rawRssi - 256 : rawRssi;
    } else if (measurementType === 0x10 && payload.length >= 18) {
      device.rssiAgc = payload[16] | (payload[17] << 8);
    }
  }

  return device;
}

export interface PacketLogEntry {
  id: number;
  timestampMs: number;
  direction: 'TX' | 'RX';
  channel: number;
  page: number;
  data: Uint8Array;
  note?: string;
}

interface PendingWaiter {
  predicate: (frame: AntFrame) => boolean;
  resolve: (frame: AntFrame) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export function isWebUsbSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    'usb' in navigator &&
    typeof navigator.usb?.requestDevice === 'function'
  );
}

export const ANT_CHANNEL_TRAINER = 0;
export const ANT_CHANNEL_POWER_METER = 1;

const ACK_TIMEOUT_MS = 2000;
const ACK_RETRY_DELAY_MS = 100;
const ACK_BUSY_RETRY_DELAY_MS = 250;

class WaitTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WaitTimeoutError';
  }
}

export class WebUsbAntStick {
  private device: USBDevice | null = null;
  private epIn = 0;
  private epOut = 0;
  private reading = false;
  private parser = new AntFrameParser();
  private waiters: PendingWaiter[] = [];
  private ackQueues = new Map<number, Promise<void>>();
  private channels = new Map<number, { assigned: boolean; open: boolean }>();
  private extRxMode: 'none' | 'legacy' | 'libConfig' = 'none';
  private logSeq = 0;

  public onPage:
    | ((pageData: Uint8Array, extended?: DiscoveredAntDevice, channel?: number) => void)
    | null = null;
  public onPacketLog: ((entry: PacketLogEntry) => void) | null = null;
  public onChannelEvent: ((eventCode: number, channel: number) => void) | null = null;
  public onDisconnect: ((reason?: string) => void) | null = null;

  get isConnected(): boolean {
    return this.device !== null && this.device.opened;
  }

  get productName(): string {
    return this.device?.productName ?? 'ANT+ USB Stick';
  }

  async requestAndOpen(): Promise<void> {
    if (!isWebUsbSupported()) {
      throw new Error(
        'WebUSB is not supported in this browser. Use Chrome, Chromium, Edge, or Brave on desktop or Android.',
      );
    }

    const device = await navigator.usb.requestDevice({ filters: ANT_USB_FILTERS });
    await this.openDevice(device);
  }

  async openDevice(device: USBDevice): Promise<void> {
    await this.close();
    this.device = device;
    try {
      await device.open();

      if (device.configuration === null) {
        await device.selectConfiguration(1);
      }

      const iface = device.configuration?.interfaces[0];
      if (!iface) {
        throw new Error('ANT+ USB device has no interface 0');
      }

      try {
        await device.claimInterface(iface.interfaceNumber);
      } catch (err) {
        throw new Error(
          'Your ANT+ USB stick is already in use. Close any other browser tabs or apps that have it open, then try again.',
          { cause: err },
        );
      }

      const endpoints = iface.alternate.endpoints;
      const inEp = endpoints.find((e) => e.direction === 'in' && e.type === 'bulk');
      const outEp = endpoints.find((e) => e.direction === 'out' && e.type === 'bulk');
      if (!inEp || !outEp) {
        throw new Error('Could not find bulk IN/OUT endpoints on ANT+ USB stick');
      }

      this.epIn = inEp.endpointNumber;
      this.epOut = outEp.endpointNumber;
      this.parser.reset();
      this.startReadLoop();

      // Reset ANT radio and wait for STARTUP (0x6F), with one retry if the USB buffer was dirty
      await this.resetAndInitNetwork();
    } catch (err) {
      await this.close();
      throw err;
    }
  }

  private async resetAndInitNetwork(): Promise<void> {
    for (let attempt = 1; attempt <= 2; attempt++) {
      const startupWaiter = this.waitForFrame(
        (f) => f.msgId === AntMsgId.STARTUP,
        900,
        'STARTUP',
      ).catch(() => null);
      await this.writeRaw(buildAntFrame(AntMsgId.RESET_SYSTEM, [0x00]));
      const startup = await startupWaiter;
      if (!startup) {
        await this.sleep(550);
      }
      try {
        await this.sendCommand(AntMsgId.SET_NETWORK_KEY, [0x00, ...ANTPLUS_NETWORK_KEY]);
        return;
      } catch (err) {
        if (attempt === 2) throw err;
        await this.sleep(200);
      }
    }
  }

  async closeChannel(channel = ANT_CHANNEL_TRAINER): Promise<void> {
    if (!this.isConnected) return;
    const state = this.channels.get(channel);
    if (!state) return;
    if (state.open) {
      // CLOSE_CHANNEL (0x4C) is asynchronous in ANT: the channel is not actually closed
      // (and UNASSIGN_CHANNEL will fail with 0x15) until EVENT_CHANNEL_CLOSED (0x07) arrives.
      const closedWaiter = this.waitForFrame(
        (f) =>
          f.msgId === AntMsgId.CHANNEL_RESPONSE &&
          f.payload[0] === channel &&
          f.payload[1] === 0x01 &&
          f.payload[2] === AntEventCode.EVENT_CHANNEL_CLOSED,
        1500,
        'EVENT_CHANNEL_CLOSED',
      ).catch(() => null);
      try {
        await this.sendCommand(AntMsgId.CLOSE_CHANNEL, [channel], 1000);
        await closedWaiter;
      } catch {
        // Ignore if already closed
      }
      state.open = false;
    }
    if (state.assigned) {
      try {
        await this.sendCommand(AntMsgId.UNASSIGN_CHANNEL, [channel], 1000);
      } catch {
        // Ignore if already unassigned
      }
      state.assigned = false;
    }
    this.channels.delete(channel);
  }

  private async assignChannelSafe(channel: number, channelType: number): Promise<void> {
    try {
      await this.sendCommand(AntMsgId.ASSIGN_CHANNEL, [channel, channelType, 0x00]);
    } catch (err) {
      // If the channel was still assigned on the stick (0x15 CHANNEL_IN_WRONG_STATE),
      // force-close/unassign and retry once.
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes('0x15')) throw err;
      try {
        const closedWaiter = this.waitForFrame(
          (f) =>
            f.msgId === AntMsgId.CHANNEL_RESPONSE &&
            f.payload[0] === channel &&
            f.payload[1] === 0x01 &&
            f.payload[2] === AntEventCode.EVENT_CHANNEL_CLOSED,
          1000,
        ).catch(() => null);
        await this.sendCommand(AntMsgId.CLOSE_CHANNEL, [channel], 500).catch(() => {});
        await closedWaiter;
        await this.sendCommand(AntMsgId.UNASSIGN_CHANNEL, [channel], 500).catch(() => {});
      } catch {
        // Best effort cleanup before retry
      }
      await this.sendCommand(AntMsgId.ASSIGN_CHANNEL, [channel, channelType, 0x00]);
    }
    this.channels.set(channel, { assigned: true, open: false });
  }

  async closeAllChannels(): Promise<void> {
    const channelIds = Array.from(this.channels.keys());
    for (const ch of channelIds) {
      await this.closeChannel(ch);
    }
  }

  async startScan(): Promise<void> {
    // ANT RX Scan Mode requires all other channels to be closed first.
    await this.closeAllChannels();
    await this.assignChannelSafe(ANT_CHANNEL_TRAINER, AntChannelType.UNIDIRECTIONAL_RECEIVE_ONLY);
    await this.sendCommand(AntMsgId.CHANNEL_ID, [ANT_CHANNEL_TRAINER, 0x00, 0x00, 0x00, 0x00]);
    await this.sendCommand(AntMsgId.CHANNEL_RF_FREQ, [ANT_CHANNEL_TRAINER, ANTPLUS_RF_FREQ]);
    try {
      // 0xC0 = Channel ID (0x80) | RSSI (0x40); supported on ANTUSB-m (0fcf:1009)
      await this.sendCommand(AntMsgId.LIB_CONFIG, [0x00, 0xc0]);
      this.extRxMode = 'libConfig';
      this.emitLog('TX', ANT_CHANNEL_TRAINER, new Uint8Array([0x00, 0xc0]), 'LIB_CONFIG (ID+RSSI)');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[ANT] LIB_CONFIG(0xC0) failed, falling back to ENABLE_EXT_RX_MESGS:', msg);
      this.emitLog(
        'TX',
        ANT_CHANNEL_TRAINER,
        new Uint8Array([0x00, 0x01]),
        `LIB_CONFIG failed (${msg}); fallback 0x66`,
      );
      // Fallback for older sticks (e.g. ANTUSB2 0fcf:1008) that only support 0x66 Channel ID
      await this.sendCommand(AntMsgId.ENABLE_EXT_RX_MESGS, [0x00, 0x01]);
      this.extRxMode = 'legacy';
    }
    await this.sendCommand(AntMsgId.OPEN_RX_SCAN_MODE, [ANT_CHANNEL_TRAINER]);
    this.channels.set(ANT_CHANNEL_TRAINER, { assigned: true, open: true });
  }

  async openChannel(
    deviceId: number,
    deviceType: number,
    period: number,
    channel = ANT_CHANNEL_TRAINER,
    options?: { lowPrioritySearch?: boolean },
  ): Promise<void> {
    await this.closeChannel(channel);
    if (this.extRxMode === 'libConfig') {
      await this.sendCommand(AntMsgId.LIB_CONFIG, [0x00, 0x00]);
      this.extRxMode = 'none';
    } else if (this.extRxMode === 'legacy') {
      await this.sendCommand(AntMsgId.ENABLE_EXT_RX_MESGS, [0x00, 0x00]);
      this.extRxMode = 'none';
    }
    await this.assignChannelSafe(channel, AntChannelType.BIDIRECTIONAL_RECEIVE);
    await this.sendCommand(AntMsgId.CHANNEL_ID, [
      channel,
      deviceId & 0xff,
      (deviceId >> 8) & 0xff,
      deviceType & 0xff,
      0x00,
    ]);
    await this.sendCommand(AntMsgId.CHANNEL_RF_FREQ, [channel, ANTPLUS_RF_FREQ]);
    await this.sendCommand(AntMsgId.CHANNEL_PERIOD, [
      channel,
      period & 0xff,
      (period >> 8) & 0xff,
    ]);
    if (options?.lowPrioritySearch) {
      // Secondary RX channels (e.g. Ch 1 Bike Power) must not use infinite
      // high-priority search (0x44 = 0xFF): on ANTUSB-m sticks that steals
      // ~40% of Ch 0 RX slots (250, 250, 750 ms) and jams Ch 0 ACK transfers
      // in TRANSFER_IN_PROGRESS (0x1F).
      try {
        await this.sendCommand(AntMsgId.LOW_PRIORITY_SEARCH_TIMEOUT, [channel, 0xff]);
        await this.sendCommand(AntMsgId.SEARCH_TIMEOUT, [channel, 0x00]);
      } catch {
        // Fallback if a stick rejects 0x63: cap high-priority search to 10 s (4 * 2.5 s)
        // instead of blocking Ch 0 indefinitely.
        await this.sendCommand(AntMsgId.SEARCH_TIMEOUT, [channel, 0x04]);
      }
    } else {
      await this.sendCommand(AntMsgId.SEARCH_TIMEOUT, [channel, 0xff]);
    }
    await this.sendCommand(AntMsgId.OPEN_CHANNEL, [channel]);
    this.channels.set(channel, { assigned: true, open: true });
  }

  async sendAcknowledged(
    payload: Uint8Array,
    retries = 5,
    note?: string,
    channel = ANT_CHANNEL_TRAINER,
  ): Promise<void> {
    if (payload.length !== 8) {
      throw new Error(`ANT+ payload must be 8 bytes, got ${payload.length}`);
    }
    if (!this.isConnected || !this.channels.get(channel)?.open) {
      throw new Error('ANT+ channel is not open');
    }

    // ANT sticks allow only one active acknowledged transfer per channel at a time;
    // serialize callers so overlapping commands cannot trigger TRANSFER_IN_PROGRESS
    // (0x1F) or steal each other's EVENT_TRANSFER_TX_* waiters.
    const prev = this.ackQueues.get(channel) ?? Promise.resolve();
    const run = prev
      .catch(() => {})
      .then(() => this.sendAcknowledgedNow(payload, retries, note, channel));
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.ackQueues.set(channel, tail);
    try {
      await run;
    } finally {
      if (this.ackQueues.get(channel) === tail) {
        this.ackQueues.delete(channel);
      }
    }
  }

  private async sendAcknowledgedNow(
    payload: Uint8Array,
    retries: number,
    note: string | undefined,
    channel: number,
  ): Promise<void> {
    if (!this.isConnected || !this.channels.get(channel)?.open) {
      throw new Error('ANT+ channel is not open');
    }

    this.emitLog('TX', channel, payload, note);

    const frame = buildAntFrame(AntMsgId.ACKNOWLEDGED_DATA, [channel, ...payload]);
    let lastReason = 'no response';

    for (let attempt = 1; attempt <= retries; attempt++) {
      if (!this.isConnected || !this.channels.get(channel)?.open) {
        throw new Error('ANT+ channel is not open');
      }

      const waiter = this.createWaiter(
        (f) => {
          if (
            f.msgId !== AntMsgId.CHANNEL_RESPONSE ||
            f.payload.length < 3 ||
            f.payload[0] !== channel
          ) {
            return false;
          }
          const respId = f.payload[1];
          const code = f.payload[2];
          if (respId === 0x01) {
            return (
              code === AntEventCode.EVENT_TRANSFER_TX_COMPLETED ||
              code === AntEventCode.EVENT_TRANSFER_TX_FAILED ||
              code === AntEventCode.EVENT_CHANNEL_CLOSED ||
              code === AntEventCode.EVENT_RX_FAIL_GO_TO_SEARCH
            );
          }
          return (
            respId === AntMsgId.ACKNOWLEDGED_DATA && code !== AntEventCode.RESPONSE_NO_ERROR
          );
        },
        ACK_TIMEOUT_MS,
        'ACKNOWLEDGED_DATA',
      );

      let response: AntFrame;
      try {
        await this.writeRaw(frame);
        response = await waiter.promise;
      } catch (err) {
        waiter.cancel();
        if (err instanceof WaitTimeoutError) {
          lastReason = 'timeout';
          if (attempt < retries) {
            await this.sleep(ACK_RETRY_DELAY_MS);
          }
          continue;
        }
        throw err;
      }

      const respId = response.payload[1];
      const code = response.payload[2];

      if (respId === 0x01) {
        if (code === AntEventCode.EVENT_TRANSFER_TX_COMPLETED) {
          return;
        }
        if (code === AntEventCode.EVENT_CHANNEL_CLOSED) {
          throw new Error('ANT+ channel closed during acknowledged transfer');
        }
        if (code === AntEventCode.EVENT_RX_FAIL_GO_TO_SEARCH) {
          lastReason = 'EVENT_RX_FAIL_GO_TO_SEARCH';
          if (attempt < retries) {
            await this.sleep(ACK_BUSY_RETRY_DELAY_MS);
          }
          continue;
        }
        lastReason = 'EVENT_TRANSFER_TX_FAILED';
        if (attempt < retries) {
          await this.sleep(ACK_RETRY_DELAY_MS);
        }
        continue;
      }

      // Synchronous 0x4F error response
      if (
        code === AntEventCode.TRANSFER_IN_PROGRESS ||
        code === AntEventCode.TRANSFER_SEQUENCE_NUMBER_ERROR ||
        code === AntEventCode.TRANSFER_IN_ERROR
      ) {
        lastReason = `0x${code.toString(16).toUpperCase()}`;
        if (attempt < retries) {
          await this.sleep(ACK_BUSY_RETRY_DELAY_MS);
        }
        continue;
      }

      throw new Error(
        `ANT+ acknowledged transfer rejected with code 0x${code.toString(16).toUpperCase()}`,
      );
    }

    throw new Error(
      `ANT+ acknowledged transfer failed after ${retries} attempts (${lastReason})`,
    );
  }

  async close(): Promise<void> {
    this.reading = false;
    this.rejectAllWaiters(new Error('ANT+ stick closed'));
    this.ackQueues.clear();

    if (this.device) {
      const dev = this.device;
      const epOut = this.epOut;
      this.device = null;
      this.channels.clear();
      this.extRxMode = 'none';
      try {
        if (dev.opened) {
          // Best-effort RESET_SYSTEM so the ANT radio stops streaming RX packets
          // before we release the USB interface (prevents stale FIFO traffic on reconnect).
          if (epOut) {
            try {
              await dev.transferOut(
                epOut,
                buildAntFrame(AntMsgId.RESET_SYSTEM, [0x00]) as BufferSource,
              );
            } catch {
              // Ignore if device is already gone
            }
          }
          await dev.releaseInterface(0);
          await dev.close();
        }
      } catch {
        // Device may already be unplugged
      }
    }
  }

  private async sendCommand(msgId: number, payload: number[], timeoutMs = 2000): Promise<void> {
    const waiter = this.createWaiter(
      (f) =>
        f.msgId === AntMsgId.CHANNEL_RESPONSE &&
        f.payload[1] === msgId &&
        (payload.length === 0 || f.payload[0] === payload[0]),
      timeoutMs,
      `cmd 0x${msgId.toString(16).toUpperCase()}`,
    );
    let resp: AntFrame;
    try {
      await this.writeRaw(buildAntFrame(msgId, payload));
      resp = await waiter.promise;
    } catch (err) {
      waiter.cancel();
      throw err;
    }
    const code = resp.payload[2];
    if (code !== AntEventCode.RESPONSE_NO_ERROR) {
      throw new Error(
        `ANT command 0x${msgId.toString(16).toUpperCase()} failed with code 0x${code
          .toString(16)
          .toUpperCase()}`,
      );
    }
  }

  private async writeRaw(frame: Uint8Array): Promise<void> {
    if (!this.device || !this.device.opened) {
      if (this.reading) {
        this.reading = false;
        this.rejectAllWaiters(new Error('ANT+ USB stick disconnected: USB stick is no longer open'));
        this.onDisconnect?.('USB stick is no longer open');
      }
      throw new Error('ANT+ USB stick is not connected');
    }
    await this.device.transferOut(this.epOut, frame as BufferSource);
  }

  private rejectAllWaiters(err: Error): void {
    for (const w of this.waiters) {
      clearTimeout(w.timer);
      w.reject(err);
    }
    this.waiters = [];
  }

  private createWaiter(
    predicate: (frame: AntFrame) => boolean,
    timeoutMs: number,
    label?: string,
  ): { promise: Promise<AntFrame>; cancel: () => void } {
    let entry: PendingWaiter;
    const promise = new Promise<AntFrame>((resolve, reject) => {
      entry = {
        predicate,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.waiters = this.waiters.filter((w) => w !== entry);
          reject(
            new WaitTimeoutError(
              label
                ? `Timed out waiting for ANT+ USB response (${label})`
                : 'Timed out waiting for ANT+ USB response',
            ),
          );
        }, timeoutMs),
      };
      this.waiters.push(entry);
    });
    return {
      promise,
      cancel: () => {
        clearTimeout(entry.timer);
        this.waiters = this.waiters.filter((w) => w !== entry);
      },
    };
  }

  private waitForFrame(
    predicate: (frame: AntFrame) => boolean,
    timeoutMs: number,
    label?: string,
  ): Promise<AntFrame> {
    return this.createWaiter(predicate, timeoutMs, label).promise;
  }

  private startReadLoop(): void {
    this.reading = true;
    const loop = async () => {
      while (this.reading && this.device && this.device.opened) {
        try {
          const result = await this.device.transferIn(this.epIn, 64);
          if (result.status === 'ok' && result.data && result.data.byteLength > 0) {
            const bytes = new Uint8Array(
              result.data.buffer,
              result.data.byteOffset,
              result.data.byteLength,
            );
            const frames = this.parser.push(bytes);
            for (const frame of frames) {
              this.handleFrame(frame);
            }
          }
        } catch (err) {
          if (this.reading) {
            this.reading = false;
            const msg = err instanceof Error ? err.message : String(err);
            this.rejectAllWaiters(new Error(`ANT+ USB stick disconnected: ${msg}`));
            this.onDisconnect?.(msg);
          }
          break;
        }
      }
    };
    void loop();
  }

  private handleFrame(frame: AntFrame): void {
    // Check pending waiters first
    for (let i = 0; i < this.waiters.length; i++) {
      const w = this.waiters[i];
      if (w.predicate(frame)) {
        clearTimeout(w.timer);
        this.waiters.splice(i, 1);
        w.resolve(frame);
        break;
      }
    }

    if (
      frame.msgId === AntMsgId.CHANNEL_RESPONSE &&
      frame.payload.length >= 3 &&
      frame.payload[1] === 0x01
    ) {
      this.onChannelEvent?.(frame.payload[2], frame.payload[0]);
    }

    if (
      frame.msgId === AntMsgId.BROADCAST_DATA ||
      frame.msgId === AntMsgId.ACKNOWLEDGED_DATA
    ) {
      if (frame.payload.length < 9) return;
      const channel = frame.payload[0];
      const pageData = frame.payload.slice(1, 9);
      const extended = parseExtendedRxDevice(frame.payload);

      let note: string | undefined;
      if (frame.payload.length > 9) {
        const flag = frame.payload[9];
        if (extended?.rssiDbm !== undefined) {
          note = `RSSI ${extended.rssiDbm} dBm`;
        } else if (extended?.rssiAgc !== undefined) {
          note = `RSSI AGC ${extended.rssiAgc}`;
        } else {
          note = `ext flag=0x${flag.toString(16)}`;
        }
      }

      this.emitLog('RX', channel, pageData, note);
      this.onPage?.(pageData, extended, channel);
    }
  }

  private emitLog(direction: 'TX' | 'RX', channel: number, data: Uint8Array, note?: string): void {
    if (!this.onPacketLog) return;
    this.onPacketLog({
      id: ++this.logSeq,
      timestampMs: Date.now(),
      direction,
      channel,
      page: data[0] ?? 0,
      data: new Uint8Array(data),
      note,
    });
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
