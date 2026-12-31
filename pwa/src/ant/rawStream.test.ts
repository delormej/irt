import { describe, expect, it, vi } from 'vitest';
import {
  AntPage,
  IrtSetParameterSubpage,
  decodeRawAccelF9,
  decodeRawTicksF8,
  encodeRawStreamCmd,
} from './irtProtocol';
import {
  bytesToLowerHex,
  describeAdminPageId,
  isRawAdminStreamFrame,
} from '../ble/bleIrtAdminProtocol';
import { AntSessionRecorder, SessionMetadata } from './antRecorder';
import { DeviceType } from './irtProtocol';
import {
  executeBleSetRawStream,
  resolveRawStreamConfigOnCalibration,
  runBleSetRawStream,
} from '../hooks/useBleFtmsDevice';

describe('Phase 19B + 20.3 Raw Capture Stream (0xF0:0x67:0x25, 0xF8 ticks, 0xF9 accel)', () => {
  it('encodes 0xF0:0x67:0x25 raw stream command for all flag combinations', () => {
    expect(IrtSetParameterSubpage.RAW_STREAM).toBe(0x25);
    expect(Array.from(encodeRawStreamCmd({ ticks: false, accel: false }))).toEqual([
      0xf0, 0x67, 0x25, 0x00, 0xff, 0xff, 0xff, 0xff,
    ]);
    expect(Array.from(encodeRawStreamCmd({ ticks: true, accel: false }))).toEqual([
      0xf0, 0x67, 0x25, 0x01, 0xff, 0xff, 0xff, 0xff,
    ]);
    expect(Array.from(encodeRawStreamCmd({ ticks: false, accel: true }))).toEqual([
      0xf0, 0x67, 0x25, 0x02, 0xff, 0xff, 0xff, 0xff,
    ]);
    expect(Array.from(encodeRawStreamCmd({ ticks: true, accel: true }))).toEqual([
      0xf0, 0x67, 0x25, 0x03, 0xff, 0xff, 0xff, 0xff,
    ]);
    expect(() =>
      encodeRawStreamCmd({ ticks: 1 as unknown as boolean, accel: false }),
    ).toThrow(RangeError);
  });

  it('decodes Shared Golden Test Vector 0xF8 (raw flywheel ticks) exactly', () => {
    const raw = new Uint8Array([0xf8, 0x07, 0x83, 0x03, 0xe1, 0x00, 0xe4, 0x00, 0xff, 0xff]);
    expect(isRawAdminStreamFrame(raw)).toBe(true);
    expect(bytesToLowerHex(raw)).toBe('f8078303e100e400ffff');

    expect(decodeRawTicksF8(raw)).toEqual({
      page: AntPage.IRT_RAW_TICKS,
      seq: 7,
      count: 3,
      overflow: true,
      overflowCount: 3,
      intervalsRtc: [225, 228, 65535],
    });
  });

  it('decodes Shared Golden Test Vector 0xF9 (raw 50 Hz accel FIFO batch) exactly', () => {
    const raw = new Uint8Array([0xf9, 0x13, 0x04, 0x00, 0x00, 0x10, 0xe0, 0x40]);
    expect(isRawAdminStreamFrame(raw)).toBe(true);
    expect(bytesToLowerHex(raw)).toBe('f91304000010e040');

    expect(decodeRawAccelF9(raw)).toEqual({
      page: AntPage.IRT_RAW_ACCEL,
      seq: 19,
      count: 4,
      overrun: false,
      odrHz: 50,
      fsG: 2,
      axis: 'X',
      samplesG: [0.0, 0.25, -0.5, 1.0],
    });
  });

  it('decodes 0xF9 ±4g / Y-axis / 100 Hz / overrun and validates framing bounds', () => {
    // byte2: overrun(0x80) | count(2) = 0x82
    // byte3: odr=1 (100Hz -> 0x10) | axis=Y (1 -> 0x04) | fs=±4g (1 -> 0x01) = 0x15
    // samples: +32 -> +1.0g, -64 -> -2.0g
    const raw = new Uint8Array([0xf9, 0xfe, 0x82, 0x15, 0x20, 0xc0]);
    expect(decodeRawAccelF9(raw)).toEqual({
      page: 0xf9,
      seq: 254,
      count: 2,
      overrun: true,
      odrHz: 100,
      fsG: 4,
      axis: 'Y',
      samplesG: [1.0, -2.0],
    });

    // Rejects invalid/truncated packets
    expect(isRawAdminStreamFrame([0x00, 0x01, 0xf1, 0x00])).toBe(false);
    expect(isRawAdminStreamFrame([0xf8, 0x01, 0x00])).toBe(false);
    expect(() => decodeRawTicksF8([0xf8, 0x01, 0x03, 0x00, 0x01, 0x00])).toThrow(RangeError);
    expect(() => decodeRawAccelF9([0xf9, 0x01, 0x04, 0x00, 0x00])).toThrow(RangeError);
    expect(describeAdminPageId(0xf0, 0x67, 0x25)).toBe(
      'IRT Set Param Raw Stream (0xF0:0x67:0x25)',
    );
    expect(describeAdminPageId(0xf8)).toBe('Raw Ticks (0xF8)');
    expect(describeAdminPageId(0xf9)).toBe('Raw Accel (0xF9)');
  });

  it('records high-rate 0xF8/0xF9 raw hex stream lines into JSONL with exact schema', async () => {
    const recorder = new AntSessionRecorder();
    const meta: SessionMetadata = {
      transport: 'ble',
      trainer: { deviceId: 123, deviceType: DeviceType.FEC },
      powerMeter: null,
      productInfo: null,
      manufacturerInfo: null,
      batteryStatus: null,
      fecSettings: null,
      fecUserConfig: null,
      fecPowerAdjust: null,
    };
    const startMs = 100_000;
    await recorder.start(meta, { preferStream: false, nowMs: startMs });

    // Simulate 1 s burst (~18 ticks + 3 accel packets)
    for (let i = 0; i < 18; i += 1) {
      recorder.recordRawStream(0xf8, 'f8078303e100e400ffff', startMs + i * 55);
    }
    for (let i = 0; i < 3; i += 1) {
      recorder.recordRawStream(0xf9, 'f91304000010e040', startMs + i * 320);
    }

    const res = await recorder.stop(startMs + 1000);
    expect(res.packetCount).toBe(21);
    const lines = res.jsonlContent!.trim().split('\n').map((l) => JSON.parse(l));
    const streams = lines.filter((l) => l.type === 'stream');
    expect(streams).toHaveLength(21);
    expect(streams[0]).toEqual({
      v: 1,
      type: 'stream',
      src: 'trainer_admin_stream',
      t_ms: startMs,
      elapsedMs: 0,
      page: 0xf8,
      hex: 'f8078303e100e400ffff',
    });
    expect(streams[20]).toEqual({
      v: 1,
      type: 'stream',
      src: 'trainer_admin_stream',
      t_ms: startMs + 640,
      elapsedMs: 640,
      page: 0xf9,
      hex: 'f91304000010e040',
    });
  });

  it('sends 0xF0:0x67:0x25 via executeBleSetRawStream', async () => {
    const sent: Uint8Array[] = [];
    await executeBleSetRawStream({
      config: { ticks: true, accel: true },
      sendAdminPage: async (payload) => {
        sent.push(payload);
      },
    });
    expect(sent).toHaveLength(1);
    expect(Array.from(sent[0])).toEqual([0xf0, 0x67, 0x25, 0x03, 0xff, 0xff, 0xff, 0xff]);
  });

  it('suppresses error banner on ERR_UNSUPPORTED when setRawStream runs with { silent: true }', async () => {
    const onSuccess = vi.fn();
    const onError = vi.fn();
    const onUnsupportedSilent = vi.fn();

    // Silent connect-time probe against older pre-19B firmware -> returns false, no onError, no throw
    const okSilent = await runBleSetRawStream({
      config: { ticks: false, accel: true },
      silent: true,
      sendAdminPage: async () => {
        throw new Error('IRT Admin 0xF0 failed: Unsupported command or page (0x02).');
      },
      onSuccess,
      onError,
      onUnsupported: onUnsupportedSilent,
    });
    expect(okSilent).toBe(false);
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(onUnsupportedSilent).toHaveBeenCalledTimes(1);

    const onUnsupportedExplicit = vi.fn();
    // Explicit non-silent toggle reports error and rejects
    await expect(
      runBleSetRawStream({
        config: { ticks: false, accel: true },
        silent: false,
        sendAdminPage: async () => {
          throw new Error('IRT Admin 0xF0 failed: Unsupported command or page (0x02).');
        },
        onSuccess,
        onError,
        onUnsupported: onUnsupportedExplicit,
      }),
    ).rejects.toThrow(/0x02/);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onUnsupportedExplicit).toHaveBeenCalledTimes(1);
  });

  it('resets rawStreamConfig to { ticks: false, accel: false } when spin-down calibration becomes active', () => {
    const active = { ticks: true, accel: true };
    expect(resolveRawStreamConfigOnCalibration(active, false)).toBe(active);
    expect(resolveRawStreamConfigOnCalibration(active, true)).toEqual({
      ticks: false,
      accel: false,
    });

    const alreadyOff = { ticks: false, accel: false };
    expect(resolveRawStreamConfigOnCalibration(alreadyOff, true)).toBe(alreadyOff);
  });
});
