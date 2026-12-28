import { afterEach, describe, expect, it, vi } from 'vitest';
import { AntEventCode, AntMsgId, buildAntFrame } from './framer';
import { ANT_CHANNEL_POWER_METER, ANT_CHANNEL_TRAINER, PacketLogEntry, WebUsbAntStick } from './webusbAnt';
import { isExpectedSleepDisconnectError } from '../hooks/useAntDevice';

function makeResponse(channel: number, msgId: number, code: number): Uint8Array {
  return buildAntFrame(AntMsgId.CHANNEL_RESPONSE, [channel, msgId, code]);
}

function makeFakeDevice() {
  const sentFrames: { msgId: number; payload: Uint8Array }[] = [];
  const inQueue: (() => { data?: DataView; status: USBTransferStatus } | Promise<{ data?: DataView; status: USBTransferStatus }>)[] = [];
  let pendingRead: {
    resolve: (res: { data?: DataView; status: USBTransferStatus }) => void;
    reject: (err: Error) => void;
  } | null = null;
  let onWrite: ((msgId: number, payload: Uint8Array) => void) | null = null;
  let writeImpl: ((ep: number, data: BufferSource) => Promise<USBOutTransferResult>) | null = null;

  const pushIn = (frame: Uint8Array) => {
    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    if (pendingRead) {
      const r = pendingRead;
      pendingRead = null;
      r.resolve({ status: 'ok', data: view });
    } else {
      inQueue.push(() => ({ status: 'ok', data: view }));
    }
  };

  const failNextRead = (err: Error) => {
    if (pendingRead) {
      const r = pendingRead;
      pendingRead = null;
      r.reject(err);
    } else {
      inQueue.push(() => Promise.reject(err));
    }
  };

  const device = {
    opened: false,
    productName: 'Mock ANTUSB-m',
    configuration: {
      interfaces: [
        {
          interfaceNumber: 0,
          alternate: {
            endpoints: [
              { direction: 'in', type: 'bulk', endpointNumber: 1 },
              { direction: 'out', type: 'bulk', endpointNumber: 2 },
            ],
          },
        },
      ],
    },
    open: vi.fn(async () => {
      device.opened = true;
    }),
    selectConfiguration: vi.fn(async () => {}),
    claimInterface: vi.fn(async () => {}),
    releaseInterface: vi.fn(async () => {}),
    close: vi.fn(async () => {
      device.opened = false;
      if (pendingRead) {
        const r = pendingRead;
        pendingRead = null;
        r.reject(new Error('Device closed'));
      }
    }),
    transferIn: vi.fn(async () => {
      if (inQueue.length > 0) {
        const next = inQueue.shift()!;
        return next();
      }
      return new Promise<{ data?: DataView; status: USBTransferStatus }>((resolve, reject) => {
        pendingRead = { resolve, reject };
      });
    }),
    transferOut: vi.fn(async (ep: number, data: BufferSource) => {
      if (writeImpl) {
        return writeImpl(ep, data);
      }
      const bytes =
        data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      const msgId = bytes[2];
      const len = bytes[1];
      const payload = bytes.slice(3, 3 + len);
      sentFrames.push({ msgId, payload });
      onWrite?.(msgId, payload);
      return { status: 'ok', bytesWritten: bytes.byteLength } as USBOutTransferResult;
    }),
  };

  return {
    device: device as unknown as USBDevice,
    sentFrames,
    pushIn,
    failNextRead,
    setOnWrite: (cb: ((msgId: number, payload: Uint8Array) => void) | null) => {
      onWrite = cb;
    },
    setWriteImpl: (
      cb: ((ep: number, data: BufferSource) => Promise<USBOutTransferResult>) | null,
    ) => {
      writeImpl = cb;
    },
  };
}

async function openConnectedStick() {
  const fake = makeFakeDevice();
  const stick = new WebUsbAntStick();
  fake.setOnWrite((msgId, payload) => {
    if (msgId === AntMsgId.RESET_SYSTEM) {
      fake.pushIn(buildAntFrame(AntMsgId.STARTUP, [0x00]));
    } else if (
      msgId === AntMsgId.SET_NETWORK_KEY ||
      msgId === AntMsgId.ASSIGN_CHANNEL ||
      msgId === AntMsgId.CHANNEL_ID ||
      msgId === AntMsgId.CHANNEL_RF_FREQ ||
      msgId === AntMsgId.CHANNEL_PERIOD ||
      msgId === AntMsgId.SEARCH_TIMEOUT ||
      msgId === AntMsgId.OPEN_CHANNEL
    ) {
      fake.pushIn(makeResponse(payload[0], msgId, AntEventCode.RESPONSE_NO_ERROR));
    }
  });
  await stick.openDevice(fake.device);
  await stick.openChannel(62350, 0x11, 8192, ANT_CHANNEL_TRAINER);
  fake.sentFrames.length = 0;
  fake.setOnWrite(null);
  return { stick, fake };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('WebUsbAntStick.sendAcknowledged', () => {
  it('serializes concurrent acknowledged transfers on the same channel', async () => {
    const { stick, fake } = await openConnectedStick();
    const ackWrites: number[] = [];
    const logs: PacketLogEntry[] = [];
    stick.onPacketLog = (entry) => logs.push(entry);

    fake.setOnWrite((msgId, payload) => {
      if (msgId === AntMsgId.ACKNOWLEDGED_DATA) {
        ackWrites.push(payload[4]);
      }
    });

    const p1 = stick.sendAcknowledged(
      new Uint8Array([0xf0, 0x61, 0xff, 0x01, 0x07, 0xff, 0xff, 0xff]),
      3,
      'servo 1',
    );
    const p2 = stick.sendAcknowledged(
      new Uint8Array([0xf0, 0x61, 0xff, 0x02, 0x07, 0xff, 0xff, 0xff]),
      3,
      'servo 2',
    );

    await vi.waitFor(() => expect(ackWrites).toEqual([1]));
    fake.pushIn(makeResponse(ANT_CHANNEL_TRAINER, 0x01, AntEventCode.EVENT_TRANSFER_TX_COMPLETED));
    await p1;

    await vi.waitFor(() => expect(ackWrites).toEqual([1, 2]));
    fake.pushIn(makeResponse(ANT_CHANNEL_TRAINER, 0x01, AntEventCode.EVENT_TRANSFER_TX_COMPLETED));
    await p2;

    expect(logs.map((l) => l.note)).toEqual(['servo 1', 'servo 2']);
    await stick.close();
  });

  it('keeps processing queued commands after an earlier transfer fails', async () => {
    vi.useFakeTimers();
    const { stick, fake } = await openConnectedStick();
    let count = 0;

    fake.setOnWrite((msgId) => {
      if (msgId === AntMsgId.ACKNOWLEDGED_DATA) {
        count++;
        if (count === 1) {
          fake.pushIn(makeResponse(ANT_CHANNEL_TRAINER, 0x01, AntEventCode.EVENT_TRANSFER_TX_FAILED));
        } else {
          fake.pushIn(
            makeResponse(ANT_CHANNEL_TRAINER, 0x01, AntEventCode.EVENT_TRANSFER_TX_COMPLETED),
          );
        }
      }
    });

    const payload = new Uint8Array([0xf0, 0x61, 0xff, 0x6c, 0x07, 0xff, 0xff, 0xff]);
    const p1 = stick.sendAcknowledged(payload, 1, 'fail-first');
    const p2 = stick.sendAcknowledged(payload, 1, 'succeed-second');

    await expect(p1).rejects.toThrow(
      'ANT+ acknowledged transfer failed after 1 attempts (EVENT_TRANSFER_TX_FAILED)',
    );
    await expect(p2).resolves.toBeUndefined();
    expect(count).toBe(2);
    await stick.close();
  });

  it('retries on 2000 ms wait timeout instead of failing on attempt 1', async () => {
    vi.useFakeTimers();
    const { stick, fake } = await openConnectedStick();
    let attempts = 0;

    fake.setOnWrite((msgId) => {
      if (msgId === AntMsgId.ACKNOWLEDGED_DATA) {
        attempts++;
        if (attempts === 2) {
          fake.pushIn(
            makeResponse(ANT_CHANNEL_TRAINER, 0x01, AntEventCode.EVENT_TRANSFER_TX_COMPLETED),
          );
        }
      }
    });

    const payload = new Uint8Array([0xf0, 0x61, 0xff, 0x08, 0x07, 0xff, 0xff, 0xff]);
    const promise = stick.sendAcknowledged(payload, 3, 'timeout-then-ok');

    await vi.advanceTimersByTimeAsync(2000);
    await vi.advanceTimersByTimeAsync(100);
    await expect(promise).resolves.toBeUndefined();
    expect(attempts).toBe(2);
    await stick.close();
  });

  it('throws descriptive timeout error matching sleep guard when all retries time out', async () => {
    vi.useFakeTimers();
    const { stick } = await openConnectedStick();

    const payload = new Uint8Array([0xf0, 0x67, 0x1b, 0xff, 0xff, 0xff, 0xff, 0xff]);
    const promise = stick.sendAcknowledged(payload, 2, 'sleep');
    const assertion = expect(promise).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(Error);
      const msg = (err as Error).message;
      expect(msg).toBe('ANT+ acknowledged transfer failed after 2 attempts (timeout)');
      expect(isExpectedSleepDisconnectError(err)).toBe(true);
      return true;
    });

    await vi.advanceTimersByTimeAsync(5000);
    await assertion;
    await stick.close();
  });

  it('retries synchronous TRANSFER_IN_PROGRESS (0x1F) with 250 ms backoff', async () => {
    vi.useFakeTimers();
    const { stick, fake } = await openConnectedStick();
    let attempts = 0;

    fake.setOnWrite((msgId) => {
      if (msgId === AntMsgId.ACKNOWLEDGED_DATA) {
        attempts++;
        if (attempts === 1) {
          fake.pushIn(
            makeResponse(
              ANT_CHANNEL_TRAINER,
              AntMsgId.ACKNOWLEDGED_DATA,
              AntEventCode.TRANSFER_IN_PROGRESS,
            ),
          );
        } else {
          fake.pushIn(
            makeResponse(ANT_CHANNEL_TRAINER, 0x01, AntEventCode.EVENT_TRANSFER_TX_COMPLETED),
          );
        }
      }
    });

    const payload = new Uint8Array([0xf0, 0x61, 0xff, 0xd0, 0x07, 0xff, 0xff, 0xff]);
    const promise = stick.sendAcknowledged(payload, 3, 'busy-then-ok');

    await vi.advanceTimersByTimeAsync(249);
    expect(attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(promise).resolves.toBeUndefined();
    expect(attempts).toBe(2);
    await stick.close();
  });

  it('retries on EVENT_RX_FAIL_GO_TO_SEARCH (0x08)', async () => {
    vi.useFakeTimers();
    const { stick, fake } = await openConnectedStick();
    let attempts = 0;

    fake.setOnWrite((msgId) => {
      if (msgId === AntMsgId.ACKNOWLEDGED_DATA) {
        attempts++;
        if (attempts === 1) {
          fake.pushIn(
            makeResponse(ANT_CHANNEL_TRAINER, 0x01, AntEventCode.EVENT_RX_FAIL_GO_TO_SEARCH),
          );
        } else {
          fake.pushIn(
            makeResponse(ANT_CHANNEL_TRAINER, 0x01, AntEventCode.EVENT_TRANSFER_TX_COMPLETED),
          );
        }
      }
    });

    const promise = stick.sendAcknowledged(
      new Uint8Array([0xf0, 0x61, 0xff, 0x6c, 0x07, 0xff, 0xff, 0xff]),
      3,
      'search-then-ok',
    );
    await vi.advanceTimersByTimeAsync(250);
    await expect(promise).resolves.toBeUndefined();
    expect(attempts).toBe(2);
    await stick.close();
  });

  it('fails fast without retrying on EVENT_CHANNEL_CLOSED and CHANNEL_IN_WRONG_STATE', async () => {
    const { stick, fake } = await openConnectedStick();
    let attempts = 0;

    fake.setOnWrite((msgId) => {
      if (msgId === AntMsgId.ACKNOWLEDGED_DATA) {
        attempts++;
        fake.pushIn(makeResponse(ANT_CHANNEL_TRAINER, 0x01, AntEventCode.EVENT_CHANNEL_CLOSED));
      }
    });

    await expect(
      stick.sendAcknowledged(new Uint8Array([0x46, 0xff, 0xff, 0xff, 0xff, 0x80, 0xf1, 0x01]), 5),
    ).rejects.toThrow('ANT+ channel closed during acknowledged transfer');
    expect(attempts).toBe(1);

    attempts = 0;
    fake.setOnWrite((msgId) => {
      if (msgId === AntMsgId.ACKNOWLEDGED_DATA) {
        attempts++;
        fake.pushIn(
          makeResponse(
            ANT_CHANNEL_TRAINER,
            AntMsgId.ACKNOWLEDGED_DATA,
            AntEventCode.CHANNEL_IN_WRONG_STATE,
          ),
        );
      }
    });

    await expect(
      stick.sendAcknowledged(new Uint8Array([0x46, 0xff, 0xff, 0xff, 0xff, 0x80, 0xf1, 0x01]), 5),
    ).rejects.toThrow('ANT+ acknowledged transfer rejected with code 0x15');
    expect(attempts).toBe(1);
    await stick.close();
  });

  it('aborts pending transfer immediately on USB disconnect or close without retrying', async () => {
    const { stick, fake } = await openConnectedStick();
    const onDisconnect = vi.fn();
    stick.onDisconnect = onDisconnect;
    let attempts = 0;

    fake.setOnWrite((msgId) => {
      if (msgId === AntMsgId.ACKNOWLEDGED_DATA) {
        attempts++;
      }
    });

    const promise = stick.sendAcknowledged(
      new Uint8Array([0xf0, 0x61, 0xff, 0x6c, 0x07, 0xff, 0xff, 0xff]),
      5,
    );
    await vi.waitFor(() => expect(attempts).toBe(1));
    fake.failNextRead(new Error('USB unplugged'));
    await expect(promise).rejects.toThrow('ANT+ USB stick disconnected: USB unplugged');
    expect(attempts).toBe(1);
    expect(onDisconnect).toHaveBeenCalledWith('USB unplugged');
    await stick.close();
  });

  it('cancels waiter cleanly when writeRaw rejects and rejects queued commands after close', async () => {
    const { stick, fake } = await openConnectedStick();
    const logs: PacketLogEntry[] = [];
    stick.onPacketLog = (e) => logs.push(e);

    fake.setWriteImpl(async () => {
      throw new Error('USB transferOut failed');
    });

    await expect(
      stick.sendAcknowledged(new Uint8Array([0xf0, 0x61, 0xff, 0x6c, 0x07, 0xff, 0xff, 0xff]), 5),
    ).rejects.toThrow('USB transferOut failed');
    expect(logs).toHaveLength(1);

    fake.setWriteImpl(null);
    const p1 = stick.sendAcknowledged(
      new Uint8Array([0xf0, 0x61, 0xff, 0x01, 0x07, 0xff, 0xff, 0xff]),
      3,
      'first',
    );
    const p2 = stick.sendAcknowledged(
      new Uint8Array([0xf0, 0x61, 0xff, 0x02, 0x07, 0xff, 0xff, 0xff]),
      3,
      'second',
    );
    await vi.waitFor(() => expect(logs).toHaveLength(2));
    await stick.close();

    await expect(p1).rejects.toThrow('ANT+ stick closed');
    await expect(p2).rejects.toThrow('ANT+ channel is not open');
    expect(logs).toHaveLength(2);
  });
});

describe('WebUsbAntStick.openChannel search priority', () => {
  it('uses low-priority search (0x63=0xFF, 0x44=0x00) when lowPrioritySearch is enabled', async () => {
    const { stick, fake } = await openConnectedStick();
    const cmds: [number, number[]][] = [];
    fake.setOnWrite((msgId, payload) => {
      cmds.push([msgId, Array.from(payload)]);
      if (
        msgId === AntMsgId.ASSIGN_CHANNEL ||
        msgId === AntMsgId.CHANNEL_ID ||
        msgId === AntMsgId.CHANNEL_RF_FREQ ||
        msgId === AntMsgId.CHANNEL_PERIOD ||
        msgId === AntMsgId.LOW_PRIORITY_SEARCH_TIMEOUT ||
        msgId === AntMsgId.SEARCH_TIMEOUT ||
        msgId === AntMsgId.OPEN_CHANNEL
      ) {
        fake.pushIn(makeResponse(payload[0], msgId, AntEventCode.RESPONSE_NO_ERROR));
      }
    });

    await stick.openChannel(54324, 0x0b, 8182, ANT_CHANNEL_POWER_METER, {
      lowPrioritySearch: true,
    });

    expect(cmds).toContainEqual([AntMsgId.LOW_PRIORITY_SEARCH_TIMEOUT, [1, 0xff]]);
    expect(cmds).toContainEqual([AntMsgId.SEARCH_TIMEOUT, [1, 0x00]]);
    await stick.close();
  });

  it('falls back to bounded 10 s high-priority search (0x44=0x04) if 0x63 is rejected', async () => {
    const { stick, fake } = await openConnectedStick();
    const cmds: [number, number[]][] = [];
    fake.setOnWrite((msgId, payload) => {
      cmds.push([msgId, Array.from(payload)]);
      if (msgId === AntMsgId.LOW_PRIORITY_SEARCH_TIMEOUT) {
        fake.pushIn(makeResponse(payload[0], msgId, AntEventCode.INVALID_MESSAGE));
      } else if (
        msgId === AntMsgId.ASSIGN_CHANNEL ||
        msgId === AntMsgId.CHANNEL_ID ||
        msgId === AntMsgId.CHANNEL_RF_FREQ ||
        msgId === AntMsgId.CHANNEL_PERIOD ||
        msgId === AntMsgId.SEARCH_TIMEOUT ||
        msgId === AntMsgId.OPEN_CHANNEL
      ) {
        fake.pushIn(makeResponse(payload[0], msgId, AntEventCode.RESPONSE_NO_ERROR));
      }
    });

    await stick.openChannel(54324, 0x0b, 8182, ANT_CHANNEL_POWER_METER, {
      lowPrioritySearch: true,
    });

    expect(cmds).toContainEqual([AntMsgId.LOW_PRIORITY_SEARCH_TIMEOUT, [1, 0xff]]);
    expect(cmds).toContainEqual([AntMsgId.SEARCH_TIMEOUT, [1, 0x04]]);
    await stick.close();
  });
});
