import { describe, expect, it } from 'vitest';
import { AntFrameParser, AntMsgId, buildAntFrame } from './framer';
import { parseExtendedRxDevice } from './webusbAnt';
import {
  buildSettingsBackup,
  formatBackupSummary,
  parseSettingsBackup,
} from './settingsBackup';
import {
  AntPage,
  BootResetReasonBit,
  DeviceType,
  IrtCommand,
  IrtSetParameterSubpage,
  accumulateRollover8,
  decodeBatteryStatus,
  decodeBootDiagnostics,
  decodeBootResetReasons,
  decodeFecIrtSettings,
  decodeFecUserConfig,
  decodeIrtExtraInfo,
  decodeProductInfo,
  decodeTrainerTelemetry,
  detectMidSessionReboot,
  encodeBasicResistance,
  encodeBlinkLed,
  encodeFecWriteGapOffset,
  encodeFecWriteIrtSettings,
  encodeFecWriteUserConfig,
  encodeSetServoPosition,
  encodeTargetPower,
  encodeTrackResistance,
  resistanceModeToTrainerMode,
} from './irtProtocol';

describe('ANT serial framer', () => {
  it('builds and parses frames across split chunks', () => {
    const f1 = buildAntFrame(AntMsgId.RESET_SYSTEM, [0x00]);
    const f2 = buildAntFrame(AntMsgId.BROADCAST_DATA, [0, 0x24, 0xd0, 0x07, 0, 0x40, 0, 0, 0x15]);
    const combined = new Uint8Array([...f1, ...f2]);

    const parser = new AntFrameParser();
    const firstHalf = parser.push(combined.slice(0, 6));
    const secondHalf = parser.push(combined.slice(6));
    const all = [...firstHalf, ...secondHalf];

    expect(all).toHaveLength(2);
    expect(all[0].msgId).toBe(AntMsgId.RESET_SYSTEM);
    expect(all[1].msgId).toBe(AntMsgId.BROADCAST_DATA);
    expect(Array.from(all[1].payload)).toEqual([0, 0x24, 0xd0, 0x07, 0, 0x40, 0, 0, 0x15]);
  });

  it('recovers from leading garbage bytes and bad checksums', () => {
    const valid = buildAntFrame(AntMsgId.STARTUP, [0x00]);
    const noisy = new Uint8Array([0x11, 0x22, 0xa4, 0x01, 0x6f, 0x00, 0x00, ...valid]);
    const parser = new AntFrameParser();
    const parsed = parser.push(noisy);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].msgId).toBe(AntMsgId.STARTUP);
  });
});

describe('IRT FE-C protocol decoders', () => {
  it('decodes FE-C 0xF1 extra info packet and rejects legacy 0x24', () => {
    const info = decodeIrtExtraInfo([0xf1, 0xf4, 0x06, 0xfa, 0x80, 0x01, 0x04, 0xa0]);
    expect(info.servoPosition).toBe(1780);
    expect(info.target).toBe(250);
    expect(info.resistanceMode).toBe(2);
    expect(info.flywheelRevs).toBe(1025);
    expect(info.temperature).toBe(32);
    expect(info.powerMeterConnected).toBe(true);
    expect(() =>
      decodeIrtExtraInfo([0x24, 0xd0, 0x07, 0x00, 0x40, 0x00, 0x00, 0x15]),
    ).toThrow();
  });

  it('maps all 4 firmware resistance modes to UI TrainerMode values', () => {
    expect(resistanceModeToTrainerMode(0)).toBe('resistance');
    expect(resistanceModeToTrainerMode(1)).toBe('standard');
    expect(resistanceModeToTrainerMode(2)).toBe('erg');
    expect(resistanceModeToTrainerMode(3)).toBe('grade');
    expect(resistanceModeToTrainerMode(undefined)).toBeNull();
    expect(resistanceModeToTrainerMode(4)).toBeNull();
  });

  it('decodes product info (firmware 2.0.1, serial 0x3B152846)', () => {
    const prod = decodeProductInfo([0x51, 0xff, 0x01, 0x20, 0x46, 0x28, 0x15, 0x3b]);
    expect(prod.swRevision).toBe('2.0.1');
    expect(prod.serialNumber).toBe(0x3b152846);
  });

  it('decodes battery status and FE-C trainer telemetry', () => {
    const batt = decodeBatteryStatus([0x52, 0xff, 0xff, 0x10, 0x00, 0x00, 0x80, 0x23]);
    expect(batt.voltage).toBeCloseTo(3.5, 2);
    expect(batt.statusLabel).toBe('Good');
    expect(
      decodeTrainerTelemetry([0x19, 1, 80, 0, 0, 0x04, 0x01, 0x30], DeviceType.FEC),
    ).toEqual({ cadenceRpm: 80, instantPowerW: 260 });
    expect(accumulateRollover8(null, 10)).toBe(0);
    expect(accumulateRollover8(10, 14)).toBe(4);
    expect(accumulateRollover8(254, 2)).toBe(4);
  });
});

describe('IRT protocol encoders', () => {
  it('encodes servo move, blink, resistance, and target power', () => {
    expect(Array.from(encodeSetServoPosition(1780))).toEqual([
      0xf0, 0x61, 0xff, 0xf4, 0x06, 0xff, 0xff, 0xff,
    ]);
    expect(Array.from(encodeBlinkLed())).toEqual([
      0xf0, 0x66, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    ]);
    expect(Array.from(encodeBasicResistance(50))).toEqual([
      0x30, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 100,
    ]);
    expect(Array.from(encodeTargetPower(200))).toEqual([
      0x31, 0xff, 0xff, 0xff, 0xff, 0xff, 0x20, 0x03,
    ]);
    // Grade +3.0% -> 20300 (0x4F4C), default crr 0.004 -> 80 (0x50)
    expect(Array.from(encodeTrackResistance(3.0))).toEqual([
      0x33, 0xff, 0xff, 0xff, 0xff, 0x4c, 0x4f, 0x50,
    ]);
  });

  it('encodes FE-C Magnet Gap Offset via Page 0xF0 / 0x67 / Subpage 32 (signed 0.1% steps)', () => {
    expect(Array.from(encodeFecWriteGapOffset(0))).toEqual([
      AntPage.IRT_SPECIFIC,
      IrtCommand.SET_PARAMETER,
      IrtSetParameterSubpage.GAP_OFFSET,
      0x00,
      0x00,
      0xff,
      0xff,
      0xff,
    ]);
    // +100 => +10.0% => 0x0064
    expect(Array.from(encodeFecWriteGapOffset(100))).toEqual([
      0xf0, 0x67, 0x20, 0x64, 0x00, 0xff, 0xff, 0xff,
    ]);
    // -50 => -5.0% => two's complement 0xFFCE (LE: 0xCE, 0xFF)
    expect(Array.from(encodeFecWriteGapOffset(-50))).toEqual([
      0xf0, 0x67, 0x20, 0xce, 0xff, 0xff, 0xff, 0xff,
    ]);
    expect(() => encodeFecWriteGapOffset(12.5)).toThrow();
    expect(() => encodeFecWriteGapOffset(-751)).toThrow();
    expect(() => encodeFecWriteGapOffset(1501)).toThrow();
  });

  it('encodes and decodes FE-C User Config (page 0x37) including Wheel Size', () => {
    const encoded = encodeFecWriteUserConfig({
      userWeightKg: 75.5,
      bikeWeightKg: 9.25,
      wheelSizeMm: 2096,
    });
    expect(encoded[0]).toBe(AntPage.USER_CONFIGURATION);
    const decoded = decodeFecUserConfig(encoded);
    expect(decoded.userWeightKg).toBeCloseTo(75.5, 2);
    expect(decoded.bikeWeightKg).toBeCloseTo(9.25, 2);
    // 1 mm wheel-diameter resolution (~3.14 mm circumference quantization)
    expect(decoded.wheelSizeMm).toBeGreaterThanOrEqual(2094);
    expect(decoded.wheelSizeMm).toBeLessThanOrEqual(2098);

    // Wheel-only write preserves invalid weight sentinels (0xFFFF)
    const wheelOnly = encodeFecWriteUserConfig({ wheelSizeMm: 2107 });
    expect(wheelOnly[1]).toBe(0xff);
    expect(wheelOnly[2]).toBe(0xff);
    expect(wheelOnly[6]).not.toBe(0xff);
  });

  it('encodes and decodes FE-C IRT settings (page 0xF2) with safe 0x00 default flags', () => {
    const defaultFlags = encodeFecWriteIrtSettings({
      drag: 0.015728,
      rr: 15.018,
      servoOffset: 120,
      persist: true,
    });
    expect(defaultFlags[0]).toBe(AntPage.IRT_SETTINGS);
    expect(defaultFlags[6] & 0x80).toBe(0x80);
    expect(defaultFlags[7]).toBe(0x00);
    const decoded = decodeFecIrtSettings(defaultFlags);
    expect(decoded.drag).toBeCloseTo(0.015728, 6);
    expect(decoded.rr).toBeCloseTo(15.018, 3);
    expect(decoded.servoOffset).toBe(120);
    expect(decoded.settingsFlags).toBe(0x00);
  });
});

describe('Settings JSON backup & restore', () => {
  it('round-trips FE-C settings backup and formats a readable summary', () => {
    const backup = buildSettingsBackup({
      deviceId: 28476,
      productInfo: { swRevision: '2.0.1', serialNumber: 3954143036 },
      manufacturerInfo: { hwRevision: 3, manufacturerId: 89, modelNumber: 21064 },
      fecSettings: { drag: 0.015728, rr: 15.018, servoOffset: 141, settingsFlags: 0x3f },
      fecUserConfig: { userWeightKg: 85, bikeWeightKg: 9, wheelSizeMm: 2096 },
      fecPowerAdjust: {
        powerMeterId: 0,
        adjustSeconds: 3,
        averageSeconds: 3,
        servoSmoothingSteps: 4,
        minAdjustSpeedMps: 40,
      },
    });

    const parsed = parseSettingsBackup(JSON.stringify(backup));
    expect(parsed.deviceId).toBe(28476);
    expect(parsed.profile).toBe('fec');
    expect(parsed.fec.irtSettings?.servoOffset).toBe(141);
    expect(parsed.fec.userConfig?.wheelSizeMm).toBe(2096);
    expect(parsed.fec.powerAdjust?.powerMeterId).toBe(0);

    const summary = formatBackupSummary(parsed);
    expect(summary).toContain('Servo Offset=141');
    expect(summary).toContain('Wheel=2096 mm');
    expect(summary).toContain('PM=Auto (0)');
  });

  it('rejects invalid, legacy BP, or empty backup files', () => {
    expect(() => parseSettingsBackup('not-json')).toThrow();
    expect(() => parseSettingsBackup(JSON.stringify({ schemaVersion: 2, profile: 'fec' }))).toThrow();
    expect(() =>
      parseSettingsBackup(JSON.stringify({ schemaVersion: 1, profile: 'bp', legacy: { drag: 0.01 } })),
    ).toThrow();
    expect(() =>
      parseSettingsBackup(JSON.stringify({ schemaVersion: 1, profile: 'fec', fec: {} })),
    ).toThrow();
  });
});

describe('parseExtendedRxDevice', () => {
  const baseHeader = [0x00, 0x10, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];

  it('parses Channel ID without RSSI when flag is 0x80', () => {
    // deviceId = 28476 (0x6F3C -> LE 0x3C, 0x6F), deviceType = 0x11, transType = 0x05
    const payload = new Uint8Array([...baseHeader, 0x80, 0x3c, 0x6f, 0x11, 0x05]);
    const dev = parseExtendedRxDevice(payload, 1234);
    expect(dev).toEqual({
      deviceId: 28476,
      deviceType: 0x11,
      transmissionType: 0x05,
      lastSeenMs: 1234,
    });
  });

  it('parses Channel ID and signed dBm RSSI when flag is 0xC0', () => {
    // -54 dBm = 0xCA (202 - 256 = -54), measurementType = 0x20 (dBm)
    const payload = new Uint8Array([...baseHeader, 0xc0, 0x3c, 0x6f, 0x11, 0x05, 0x20, 0xca, 0x80]);
    const dev = parseExtendedRxDevice(payload, 5678);
    expect(dev).toEqual({
      deviceId: 28476,
      deviceType: 0x11,
      transmissionType: 0x05,
      lastSeenMs: 5678,
      rssiDbm: -54,
    });
  });

  it('parses Channel ID and AGC RSSI when measurementType is 0x10 (ANTUSB-m)', () => {
    // Real ANTUSB-m packet: flag=0xC0, ID 14466 (0x3882 -> 82 38), FE-C (0x11), trans 0x05,
    // RSSI 4B: [0x10, 0x01, 0x6d, 0x00] -> agc = 109
    const payload = new Uint8Array([
      ...baseHeader,
      0xc0,
      0x82,
      0x38,
      0x11,
      0x05,
      0x10,
      0x01,
      0x6d,
      0x00,
    ]);
    const dev = parseExtendedRxDevice(payload, 5678);
    expect(dev).toEqual({
      deviceId: 14466,
      deviceType: 0x11,
      transmissionType: 0x05,
      lastSeenMs: 5678,
      rssiAgc: 109,
    });
  });

  it('omits RSSI for unknown measurement types', () => {
    const payload = new Uint8Array([...baseHeader, 0xc0, 0x3c, 0x6f, 0x11, 0x05, 0x99, 0xca, 0x80]);
    const dev = parseExtendedRxDevice(payload, 5678);
    expect(dev?.rssiDbm).toBeUndefined();
    expect(dev?.rssiAgc).toBeUndefined();
  });

  it('returns undefined when payload is too short or lacks Channel ID flag', () => {
    expect(parseExtendedRxDevice(new Uint8Array(baseHeader))).toBeUndefined();
    expect(
      parseExtendedRxDevice(new Uint8Array([...baseHeader, 0x40, 0x20, 0xca, 0x80, 0x00])),
    ).toBeUndefined();
  });
});

describe('Page 0xF4 Boot Diagnostics decoder & reboot detector', () => {
  it('decodes Shared Golden Test Vector 1 (clean cold boot POR, 12s uptime)', () => {
    const diag = decodeBootDiagnostics([0xf4, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x0c]);
    expect(diag).toEqual({
      bootCount: 1,
      resetReasonMask: 0x00,
      resetReasons: ['POR'],
      hasErrorReset: false,
      lastErrorCode: 0,
      lastLine: 0,
      uptimeS: 12,
      uptimeSaturated: false,
    });
  });

  it('decodes Shared Golden Test Vector 2 (app_error_handler 0x0007 @ line 502 + SREQ)', () => {
    const diag = decodeBootDiagnostics([0xf4, 0x02, 0x84, 0x07, 0x00, 0xf6, 0x01, 0x00]);
    expect(diag).toEqual({
      bootCount: 2,
      resetReasonMask: 0x84,
      resetReasons: ['SREQ', 'APP_ERROR'],
      hasErrorReset: true,
      lastErrorCode: 7,
      lastLine: 502,
      uptimeS: 0,
      uptimeSaturated: false,
    });
  });

  it('decodes Shared Golden Test Vector 3 (DEAD_BEEF @ line 141, saturated boot 255 & uptime 255)', () => {
    const diag = decodeBootDiagnostics([0xf4, 0xff, 0x8c, 0xef, 0xbe, 0x8d, 0x00, 0xff]);
    expect(diag).toEqual({
      bootCount: 255,
      resetReasonMask: 0x8c,
      resetReasons: ['SREQ', 'LOCKUP', 'APP_ERROR'],
      hasErrorReset: true,
      lastErrorCode: 0xbeef,
      lastLine: 141,
      uptimeS: 255,
      uptimeSaturated: true,
    });
  });

  it('throws on non-0xF4 page byte', () => {
    expect(() =>
      decodeBootDiagnostics([0xf1, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
    ).toThrow();
    expect(AntPage.IRT_DIAGNOSTICS).toBe(0xf4);
  });

  it('decodes boot reset reason bitmasks (0x00, single bits, 0xFF)', () => {
    expect(decodeBootResetReasons(0x00)).toEqual(['POR']);
    expect(decodeBootResetReasons(BootResetReasonBit.RESETPIN)).toEqual(['PIN']);
    expect(decodeBootResetReasons(BootResetReasonBit.DOG)).toEqual(['WDT']);
    expect(decodeBootResetReasons(BootResetReasonBit.SREQ)).toEqual(['SREQ']);
    expect(decodeBootResetReasons(BootResetReasonBit.LOCKUP)).toEqual(['LOCKUP']);
    expect(decodeBootResetReasons(BootResetReasonBit.OFF)).toEqual(['OFF']);
    expect(decodeBootResetReasons(BootResetReasonBit.LPCOMP)).toEqual(['LPCOMP']);
    expect(decodeBootResetReasons(BootResetReasonBit.DIF)).toEqual(['DIF']);
    expect(decodeBootResetReasons(BootResetReasonBit.APP_ERROR)).toEqual(['APP_ERROR']);
    expect(decodeBootResetReasons(0xff)).toEqual([
      'PIN',
      'WDT',
      'SREQ',
      'LOCKUP',
      'OFF',
      'LPCOMP',
      'DIF',
      'APP_ERROR',
    ]);
  });

  it('detects mid-session reboots on bootCount jump and >=5s uptime drop, ignoring normal ticks and 1s jitter', () => {
    const mk = (bootCount: number, uptimeS: number) =>
      decodeBootDiagnostics([0xf4, bootCount, 0x00, 0x00, 0x00, 0x00, 0x00, uptimeS]);

    expect(detectMidSessionReboot(null, mk(1, 12))).toEqual({ rebooted: false });
    expect(detectMidSessionReboot(mk(1, 12), mk(1, 45))).toEqual({ rebooted: false });
    expect(detectMidSessionReboot(mk(1, 45), mk(2, 0))).toEqual({
      rebooted: true,
      reason: 'boot_count_jump',
    });
    expect(detectMidSessionReboot(mk(1, 200), mk(1, 2))).toEqual({
      rebooted: true,
      reason: 'uptime_drop',
    });
    expect(detectMidSessionReboot(mk(255, 255), mk(255, 1))).toEqual({
      rebooted: true,
      reason: 'uptime_drop',
    });
    // Small 1s jitter should not trigger a false reboot
    expect(detectMidSessionReboot(mk(1, 10), mk(1, 9))).toEqual({ rebooted: false });
  });
});
