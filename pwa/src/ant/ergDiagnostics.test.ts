import { describe, expect, it, vi } from 'vitest';
import {
  AntPage,
  DeviceType,
  ErgGateFlagBit,
  IrtSetParameterSubpage,
  IrtSettingFlagBit,
  SETTING_ANT_ERG_DIAG_ENABLED,
  decodeAntErgDiagFromSettings,
  decodeErgDiagF6,
  decodeErgDiagF7,
  decodeFecIrtSettings,
  encodeAntErgDiagWrite,
  evaluateErgDiagPairing,
  withAntErgDiagSettingFlag,
} from './irtProtocol';
import { decodeAntPacketForLog } from './antRecorder';
import { IRT_ADMIN_STATUS, decodeAdminEvent, encodeAdminEvent } from '../ble/bleIrtAdminProtocol';
import { executeAntWriteAntErgDiag } from '../hooks/useAntDevice';
import { executeBleWriteAntErgDiag } from '../hooks/useBleFtmsDevice';
import { selectWriteAntErgDiag } from '../hooks/useTrainerDevice';

describe('Phase 20.2 ERG Diagnostics Pages 0xF6 / 0xF7 — Shared Golden Test Vectors', () => {
  it('decodes Golden Test Vector 1 (0xF6 and 0xF7) exactly', () => {
    const f6Bytes = new Uint8Array([0xf6, 0xf8, 0x00, 0xfc, 0x00, 0x06, 0x07, 0x2a]);
    const f7Bytes = new Uint8Array([0xf7, 0xd3, 0x04, 0x25, 0x02, 0x21, 0x01, 0x2a]);

    const f6 = decodeErgDiagF6(f6Bytes);
    expect(f6).toEqual({
      page: AntPage.IRT_ERG_DIAG,
      modelSteadyWatts: 248,
      avgPmWatts: 252,
      pmOffsetWatts: 12,
      gateFlags: 0x07,
      gates: {
        pmPaired: true,
        pmValid: true,
        offsetUpdated: true,
        servoMoving: false,
        accelReject: false,
        speedLow: false,
        deadbandHold: false,
        powerLimited: false,
      },
      adjustSeq: 42,
    });

    const f7 = decodeErgDiagF7(f7Bytes);
    expect(f7).toEqual({
      page: AntPage.IRT_ERG_CONTEXT,
      targetServoPos: 1235,
      drumDeltaTC: 18.5,
      adjustSpeedMps: 8.45,
      ergPath: 'pm_path',
      powerLimit: 0,
      standingFreeze: false,
      adjustSeq: 42,
    });

    expect(evaluateErgDiagPairing(f6, f7)).toEqual({ state: 'paired', adjustSeq: 42 });
  });

  it('decodes Golden Test Vector 2 (0xF6 negative/invalid & 0xF7 paused/standingFreeze) exactly', () => {
    const f6Bytes = new Uint8Array([0xf6, 0xf6, 0xff, 0xff, 0xff, 0xf4, 0xa1, 0xff]);
    const f7Bytes = new Uint8Array([0xf7, 0xd0, 0x07, 0x00, 0x80, 0x0c, 0x1b, 0xff]);

    const f6 = decodeErgDiagF6(f6Bytes);
    expect(f6).toEqual({
      page: AntPage.IRT_ERG_DIAG,
      modelSteadyWatts: -10,
      avgPmWatts: null,
      pmOffsetWatts: -24,
      gateFlags: 0xa1,
      gates: {
        pmPaired: true,
        pmValid: false,
        offsetUpdated: false,
        servoMoving: false,
        accelReject: false,
        speedLow: true,
        deadbandHold: false,
        powerLimited: true,
      },
      adjustSeq: 255,
    });

    const f7 = decodeErgDiagF7(f7Bytes);
    expect(f7).toEqual({
      page: AntPage.IRT_ERG_CONTEXT,
      targetServoPos: 2000,
      drumDeltaTC: 0.0,
      adjustSpeedMps: 3.2,
      ergPath: 'paused',
      powerLimit: 2,
      standingFreeze: true,
      adjustSeq: 255,
    });

    expect(evaluateErgDiagPairing(f6, f7)).toEqual({ state: 'paired', adjustSeq: 255 });
  });

  it('decodes all 0xF6 gate flag bits, pmOffsetWatts range, and all 0xF7 ergPath & powerLimit combinations', () => {
    // Max positive int8 (+127 * 2 = +254 W) & all gate flags set
    const f6Pos = decodeErgDiagF6([0xf6, 0x00, 0x00, 0x00, 0x00, 0x7f, 0xff, 0x00]);
    expect(f6Pos.pmOffsetWatts).toBe(254);
    expect(f6Pos.gates).toEqual({
      pmPaired: true,
      pmValid: true,
      offsetUpdated: true,
      servoMoving: true,
      accelReject: true,
      speedLow: true,
      deadbandHold: true,
      powerLimited: true,
    });

    // -127 * 2 = -254 W
    const f6Neg = decodeErgDiagF6([0xf6, 0x00, 0x00, 0x00, 0x00, 0x81, ErgGateFlagBit.SERVO_MOVING | ErgGateFlagBit.ACCEL_REJECT | ErgGateFlagBit.DEADBAND_HOLD, 0x01]);
    expect(f6Neg.pmOffsetWatts).toBe(-254);
    expect(f6Neg.gates.servoMoving).toBe(true);
    expect(f6Neg.gates.accelReject).toBe(true);
    expect(f6Neg.gates.deadbandHold).toBe(true);
    expect(f6Neg.gates.pmPaired).toBe(false);

    // All 4 ergPath encodings + powerLimit 0..3
    const paths = ['model_ff', 'pm_path', 'deadband_hold', 'paused'] as const;
    for (let p = 0; p < 4; p += 1) {
      const byte6 = (p & 0x03) | (((3 - p) & 0x03) << 2);
      const f7 = decodeErgDiagF7([0xf7, 0x20, 0x03, 0x02, 0xe8, 0x03, byte6, p]);
      expect(f7.ergPath).toBe(paths[p]);
      expect(f7.powerLimit).toBe(3 - p);
      expect(f7.standingFreeze).toBe(false);
    }
  });

  it('rejects short or mismatched 0xF6 / 0xF7 frames', () => {
    expect(() => decodeErgDiagF6([0xf6, 0, 0])).toThrow(/too short/);
    expect(() => decodeErgDiagF6([0xf7, 0, 0, 0, 0, 0, 0, 0])).toThrow(/Unexpected/);
    expect(() => decodeErgDiagF7([0xf7, 0, 0])).toThrow(/too short/);
    expect(() => decodeErgDiagF7([0xf6, 0, 0, 0, 0, 0, 0, 0])).toThrow(/Unexpected/);
  });

  it('detects empty, partial, paired, and stale/unpaired 0xF6/0xF7 sequence states', () => {
    const f6 = decodeErgDiagF6([0xf6, 0xf8, 0x00, 0xfc, 0x00, 0x06, 0x07, 42]);
    const f7Match = decodeErgDiagF7([0xf7, 0xd3, 0x04, 0x25, 0x02, 0x21, 0x01, 42]);
    const f7Stale = decodeErgDiagF7([0xf7, 0xd3, 0x04, 0x25, 0x02, 0x21, 0x01, 41]);

    expect(evaluateErgDiagPairing(null, null)).toEqual({ state: 'empty' });
    expect(evaluateErgDiagPairing(f6, null)).toEqual({ state: 'partial', missing: 'f7' });
    expect(evaluateErgDiagPairing(null, f7Match)).toEqual({ state: 'partial', missing: 'f6' });
    expect(evaluateErgDiagPairing(f6, f7Match)).toEqual({ state: 'paired', adjustSeq: 42 });
    expect(evaluateErgDiagPairing(f6, f7Stale)).toEqual({
      state: 'stale',
      f6Seq: 42,
      f7Seq: 41,
    });
  });

  it('decodes 0xF6 and 0xF7 in JSONL ANT packet log and BLE Admin DATA_PAGE envelope', () => {
    const f6Raw = new Uint8Array([0xf6, 0xf8, 0x00, 0xfc, 0x00, 0x06, 0x07, 0x2a]);
    const f7Raw = new Uint8Array([0xf7, 0xd0, 0x07, 0x00, 0x80, 0x0c, 0x1b, 0xff]);

    expect(decodeAntPacketForLog(f6Raw, DeviceType.FEC, 'trainer')).toMatchObject({
      page: 0xf6,
      modelSteadyWatts: 248,
      avgPmWatts: 252,
      pmOffsetWatts: 12,
      adjustSeq: 42,
    });
    expect(decodeAntPacketForLog(f7Raw, DeviceType.FEC, 'trainer')).toMatchObject({
      page: 0xf7,
      targetServoPos: 2000,
      drumDeltaTC: 0,
      adjustSpeedMps: 3.2,
      ergPath: 'paused',
      powerLimit: 2,
      standingFreeze: true,
      adjustSeq: 255,
    });
    // Must not misinterpret power_meter packets as trainer diagnostics
    expect(decodeAntPacketForLog(f6Raw, DeviceType.BIKE_POWER, 'power_meter')).toBeUndefined();

    // BLE Admin DATA_PAGE (0x00) envelope round-trip
    const adminF6 = decodeAdminEvent(encodeAdminEvent(IRT_ADMIN_STATUS.DATA_PAGE, 7, f6Raw));
    expect(adminF6.pageId).toBe(0xf6);
    expect(decodeErgDiagF6(adminF6.page).modelSteadyWatts).toBe(248);

    const adminF7 = decodeAdminEvent(encodeAdminEvent(IRT_ADMIN_STATUS.DATA_PAGE, 8, f7Raw));
    expect(adminF7.pageId).toBe(0xf7);
    expect(decodeErgDiagF7(adminF7.page).standingFreeze).toBe(true);
  });

  it('encodes 0xF0:0x67:0x26 and decodes SETTING_ANT_ERG_DIAG_ENABLED (0x0020, bit 5 in 0xF2 byte 7)', () => {
    expect(SETTING_ANT_ERG_DIAG_ENABLED).toBe(0x0020);
    expect(IrtSettingFlagBit.ANT_ERG_DIAG_ENABLED).toBe(32);
    expect(IrtSetParameterSubpage.ANT_ERG_DIAG).toBe(0x26);

    // Exact 8-byte wire payloads for 0xF0:0x67:0x26
    expect(Array.from(encodeAntErgDiagWrite(true))).toEqual([
      0xf0, 0x67, 0x26, 0x01, 0xff, 0xff, 0xff, 0xff,
    ]);
    expect(Array.from(encodeAntErgDiagWrite(false))).toEqual([
      0xf0, 0x67, 0x26, 0x00, 0xff, 0xff, 0xff, 0xff,
    ]);
    expect(() => encodeAntErgDiagWrite(1 as unknown as boolean)).toThrow(RangeError);

    // Native readback in Page 0xF2 byte 7
    const f2Off = decodeFecIrtSettings([0xf2, 0x70, 0x3d, 0xaa, 0x3a, 0x00, 0x00, 0x44]);
    const f2On = decodeFecIrtSettings([0xf2, 0x70, 0x3d, 0xaa, 0x3a, 0x00, 0x00, 0x64]);
    expect(decodeAntErgDiagFromSettings(f2Off.settingsFlags)).toBe(false);
    expect(decodeAntErgDiagFromSettings(f2On.settingsFlags)).toBe(true);

    const base = IrtSettingFlagBit.ANT_CTRL_ENABLED | IrtSettingFlagBit.ANT_BIKE_SPEED_ENABLED;
    const enabled = withAntErgDiagSettingFlag(base, true);
    expect(enabled).toBe(base | 0x0020);
    expect(decodeAntErgDiagFromSettings(enabled)).toBe(true);

    const disabled = withAntErgDiagSettingFlag(enabled, false);
    expect(disabled).toBe(base);
    expect(decodeAntErgDiagFromSettings(disabled)).toBe(false);
  });

  it('wires writeAntErgDiag end-to-end across ANT, BLE Admin, and unified transport selector with 0xF2 readback', async () => {
    const antSent: Uint8Array[] = [];
    const antRequested: Uint8Array[] = [];
    await executeAntWriteAntErgDiag({
      enabled: true,
      verifyDelayMs: 0,
      sendPayload: async (p) => {
        antSent.push(p);
      },
      requestPage: async (p) => {
        antRequested.push(p);
      },
    });
    expect(Array.from(antSent[0])).toEqual([0xf0, 0x67, 0x26, 0x01, 0xff, 0xff, 0xff, 0xff]);
    expect(antRequested[0][0]).toBe(AntPage.REQUEST_DATA);
    expect(antRequested[0][6]).toBe(AntPage.IRT_SETTINGS);

    const bleSent: Uint8Array[] = [];
    const bleRequested: number[] = [];
    await executeBleWriteAntErgDiag({
      enabled: false,
      sendAdminPage: async (p) => {
        bleSent.push(p);
      },
      requestAdminPage: async (pageId) => {
        bleRequested.push(pageId);
      },
    });
    expect(Array.from(bleSent[0])).toEqual([0xf0, 0x67, 0x26, 0x00, 0xff, 0xff, 0xff, 0xff]);
    expect(bleRequested).toEqual([AntPage.IRT_SETTINGS]);

    const antWrite = vi.fn(async () => {});
    const bleWrite = vi.fn(async () => {});
    await selectWriteAntErgDiag({
      mode: 'ant',
      canReadWriteSettings: true,
      antWrite,
      bleWrite,
    })(true);
    expect(antWrite).toHaveBeenCalledWith(true);

    await selectWriteAntErgDiag({
      mode: 'ble',
      canReadWriteSettings: true,
      antWrite,
      bleWrite,
    })(false);
    expect(bleWrite).toHaveBeenCalledWith(false);

    await expect(
      selectWriteAntErgDiag({
        mode: 'ble',
        canReadWriteSettings: false,
        antWrite,
        bleWrite,
      })(true),
    ).rejects.toThrow(/IRT Admin BLE/);
  });
});
