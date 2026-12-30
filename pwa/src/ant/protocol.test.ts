import { describe, expect, it } from 'vitest';
import { AntFrameParser, AntMsgId, buildAntFrame } from './framer';
import { parseExtendedRxDevice } from './webusbAnt';
import {
  buildSettingsBackup,
  formatBackupSummary,
  parseSettingsBackup,
} from './settingsBackup';
import {
  AntChannelMaskBit,
  AntPage,
  BootResetReasonBit,
  DeviceType,
  FecFeState,
  IRT_SUBPAGE_PAUSE,
  IrtCommand,
  IrtSetParameterSubpage,
  IrtSettingFlagBit,
  MIN_ANT_CHANNELS_FW,
  MIN_BLE_CPS_FW,
  MIN_FW_GLOBAL_PAUSE,
  MIN_NEG_SERVO_OFFSET_FW,
  MIN_SPINDOWN_V2_FW,
  MIN_WIND_SPEC_FW,
  RESISTANCE_MODE_LABELS,
  SERVO_LIMITS,
  accumulateRollover8,
  decodeAntChannelsFromSettings,
  decodeBatteryStatus,
  decodeBleCpsFromSettings,
  decodeBootDiagnostics,
  decodeBootResetReasons,
  decodeCommandStatus,
  decodeFeCapabilities,
  decodeFecIrtSettings,
  decodeFecMagCal,
  decodeFecUserConfig,
  decodeIrtExtraInfo,
  decodeProductInfo,
  decodeTrackResistance,
  decodeTrainerTelemetry,
  decodeWindResistance,
  detectMidSessionReboot,
  encodeBasicResistance,
  encodeBlinkLed,
  encodeDeviceSleep,
  encodeFecWriteAntChannels,
  encodeFecWriteBleCps,
  encodeFecWriteGapOffset,
  encodeFecWriteIrtSettings,
  encodeFecWriteMagnetType,
  encodeFecWriteUserConfig,
  encodePauseControl,
  encodeSetServoPosition,
  encodeTargetPower,
  encodeToggleBgScan,
  encodeToggleCharger,
  encodeTrackResistance,
  encodeWindResistance,
  isFirmwareAtLeast,
  resistanceModeToTrainerMode,
  supportsAntChannels,
  supportsBleCps,
  supportsGlobalPause,
  supportsNegativeServoOffset,
  supportsSpinDownV2,
  supportsStandardWindSpeed,
  getErgOnTargetToleranceW,
  isPowerOnErgTarget,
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
    expect(resistanceModeToTrainerMode(3)).toBe('simulation');
    expect(RESISTANCE_MODE_LABELS[3]).toBe('Simulation');
    expect(resistanceModeToTrainerMode(undefined)).toBeNull();
    expect(resistanceModeToTrainerMode(4)).toBeNull();
  });

  it('computes ERG on-target tolerance band and checks power membership', () => {
    expect(getErgOnTargetToleranceW(0)).toBe(5);
    expect(getErgOnTargetToleranceW(60)).toBe(5);
    expect(getErgOnTargetToleranceW(200)).toBe(10);
    expect(isPowerOnErgTarget(210, 200)).toBe(true);
    expect(isPowerOnErgTarget(190, 200)).toBe(true);
    expect(isPowerOnErgTarget(211, 200)).toBe(false);
    expect(isPowerOnErgTarget(55, 60)).toBe(true);
    expect(isPowerOnErgTarget(54, 60)).toBe(false);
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
    ).toEqual({ cadenceRpm: 80, instantPowerW: 260, targetPowerLimit: 'at_power' });
    expect(
      decodeTrainerTelemetry([0x19, 2, 60, 0, 0, 0x64, 0x00, 0x31], DeviceType.FEC)
        .targetPowerLimit,
    ).toBe('speed_too_low');
    expect(
      decodeTrainerTelemetry([0x19, 3, 100, 0, 0, 0x2c, 0x01, 0x32], DeviceType.FEC)
        .targetPowerLimit,
    ).toBe('speed_too_high');
    expect(
      decodeTrainerTelemetry([0x19, 4, 0, 0, 0, 0x00, 0x00, 0x23], DeviceType.FEC)
        .targetPowerLimit,
    ).toBe('undetermined');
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
    expect(() => encodeFecWriteGapOffset(-1)).toThrow(RangeError);
    expect(() => encodeFecWriteGapOffset(12.5)).toThrow();
    expect(() => encodeFecWriteGapOffset(-751)).toThrow();
    expect(() => encodeFecWriteGapOffset(1501)).toThrow();
  });

  it('encodes FE-C Magnet Type via Page 0xF0 / 0x67 / Subpage 33 (0x21)', () => {
    expect(IrtSetParameterSubpage.MAGNET_TYPE).toBe(33);
    expect(Array.from(encodeFecWriteMagnetType('large'))).toEqual([
      0xf0, 0x67, 0x21, 0x00, 0xff, 0xff, 0xff, 0xff,
    ]);
    expect(Array.from(encodeFecWriteMagnetType('small'))).toEqual([
      0xf0, 0x67, 0x21, 0x01, 0xff, 0xff, 0xff, 0xff,
    ]);
    expect(() => encodeFecWriteMagnetType('medium' as 'large')).toThrow(RangeError);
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
    expect(summary).not.toContain('Mag Cal (0xF5)');
  });

  it('round-trips FE-C settings backup with fecMagCal (calibrated, uninitialized, and magCal-only)', () => {
    const calibrated = buildSettingsBackup({
      deviceId: 28476,
      productInfo: { swRevision: '2.1.4', serialNumber: 12345 },
      manufacturerInfo: null,
      fecSettings: { drag: 0.015728, rr: 15.018, servoOffset: 0, settingsFlags: 0x00 },
      fecUserConfig: null,
      fecPowerAdjust: null,
      fecMagCal: {
        gapOffset: 120,
        kGap: 1.12,
        uninitialized: false,
        version: 2,
        drumDeltaTC: 15.0,
      },
    });
    const parsedCal = parseSettingsBackup(JSON.stringify(calibrated));
    expect(parsedCal.schemaVersion).toBe(1);
    expect(parsedCal.fec.magCal).toEqual({
      gapOffset: 120,
      kGap: 1.12,
      uninitialized: false,
      version: 2,
      drumDeltaTC: 15.0,
    });
    expect(formatBackupSummary(parsedCal)).toContain('Mag Cal (0xF5): gap_offset=+120 (k_gap=1.120)');

    const negative = buildSettingsBackup({
      deviceId: 28476,
      productInfo: null,
      manufacturerInfo: null,
      fecSettings: null,
      fecUserConfig: null,
      fecPowerAdjust: null,
      fecMagCal: {
        gapOffset: -50,
        kGap: 0.95,
        uninitialized: false,
        version: 2,
        drumDeltaTC: 0.0,
      },
    });
    const parsedMagOnly = parseSettingsBackup(JSON.stringify(negative));
    expect(parsedMagOnly.fec.magCal?.gapOffset).toBe(-50);
    expect(formatBackupSummary(parsedMagOnly)).toContain('Mag Cal (0xF5): gap_offset=-50 (k_gap=0.950)');

    const uninit = buildSettingsBackup({
      deviceId: 28476,
      productInfo: null,
      manufacturerInfo: null,
      fecSettings: null,
      fecUserConfig: null,
      fecPowerAdjust: null,
      fecMagCal: {
        gapOffset: -1,
        kGap: 1.0,
        uninitialized: true,
      },
    });
    const parsedUninit = parseSettingsBackup(JSON.stringify(uninit));
    expect(parsedUninit.fec.magCal?.uninitialized).toBe(true);
    expect(formatBackupSummary(parsedUninit)).toContain('Mag Cal (0xF5): Uncalibrated (k_gap=1.000)');

    const smallUninit = buildSettingsBackup({
      deviceId: 28476,
      productInfo: { swRevision: '2.3.0', serialNumber: 12345 },
      manufacturerInfo: null,
      fecSettings: null,
      fecUserConfig: null,
      fecPowerAdjust: null,
      fecMagCal: {
        gapOffset: -1,
        kGap: 1.0,
        uninitialized: true,
        magnetType: 'small',
      },
    });
    const parsedSmallUninit = parseSettingsBackup(JSON.stringify(smallUninit));
    expect(parsedSmallUninit.fec.magCal?.magnetType).toBe('small');
    expect(formatBackupSummary(parsedSmallUninit)).toContain('Small (17 mm)');
    expect(formatBackupSummary(parsedSmallUninit)).toContain('Uncalibrated');

    const smallCal = buildSettingsBackup({
      deviceId: 28476,
      productInfo: { swRevision: '2.3.0', serialNumber: 12345 },
      manufacturerInfo: null,
      fecSettings: null,
      fecUserConfig: null,
      fecPowerAdjust: null,
      fecMagCal: {
        gapOffset: 40,
        kGap: 1.04,
        uninitialized: false,
        magnetType: 'small',
      },
    });
    expect(formatBackupSummary(smallCal)).toContain('Small (17 mm)');
    expect(formatBackupSummary(smallCal)).toContain('gap_offset=+40');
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

describe('Page 0xF5 Magnet Calibration decoder', () => {
  it('decodes Shared Golden Vector GV-1 (default nominal, ignores legacy bytes 4-5)', () => {
    expect(AntPage.IRT_MAG_CAL).toBe(0xf5);
    const cal = decodeFecMagCal([0xf5, 0x00, 0x00, 0x02, 0x1b, 0x1c, 0x00, 0xff]);
    expect(cal).toEqual({
      gapOffset: 0,
      kGap: 1.0,
      uninitialized: false,
      version: 2,
      drumDeltaTC: 0.0,
    });
    expect('vPk0Mps' in cal).toBe(false);
  });

  it('decodes Shared Golden Vector GV-2 (positive + warm drum)', () => {
    const cal = decodeFecMagCal([0xf5, 0x78, 0x00, 0x02, 0x1b, 0x1c, 0x1e, 0xff]);
    expect(cal).toEqual({
      gapOffset: 120,
      kGap: 1.12,
      uninitialized: false,
      version: 2,
      drumDeltaTC: 15.0,
    });
    expect('vPk0Mps' in cal).toBe(false);
  });

  it('decodes Shared Golden Vector GV-3 (negative calibrated)', () => {
    const cal = decodeFecMagCal([0xf5, 0xce, 0xff, 0x02, 0x1b, 0x1c, 0x00, 0xff]);
    expect(cal).toEqual({
      gapOffset: -50,
      kGap: 0.95,
      uninitialized: false,
      version: 2,
      drumDeltaTC: 0.0,
    });
  });

  it('decodes Shared Golden Vector GV-4 (uninitialized / erased flash)', () => {
    const cal = decodeFecMagCal([0xf5, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
    expect(cal).toEqual({
      gapOffset: -1,
      kGap: 1.0,
      uninitialized: true,
      version: undefined,
      drumDeltaTC: undefined,
    });
    expect('vPk0Mps' in cal).toBe(false);
  });

  it('clamps extreme gapOffset kGap values to [0.25, 2.50] and throws on invalid payloads', () => {
    // -900 => 0xFC7C => LE [0x7C, 0xFC] => 1.0 - 0.9 = 0.1 -> clamped to 0.25
    const low = decodeFecMagCal([0xf5, 0x7c, 0xfc, 0x02, 0x1b, 0x1c, 0x00, 0xff]);
    expect(low.gapOffset).toBe(-900);
    expect(low.kGap).toBe(0.25);

    // +2000 => 0x07D0 => LE [0xD0, 0x07] => 1.0 + 2.0 = 3.0 -> clamped to 2.50
    const high = decodeFecMagCal([0xf5, 0xd0, 0x07, 0x02, 0x1b, 0x1c, 0x00, 0xff]);
    expect(high.gapOffset).toBe(2000);
    expect(high.kGap).toBe(2.5);

    // Short payload and wrong page throw
    expect(() => decodeFecMagCal([0xf5, 0x00, 0x00, 0x02])).toThrow();
    expect(() => decodeFecMagCal([0xf4, 0x00, 0x00, 0x02, 0x1b, 0x1c, 0x00, 0xff])).toThrow();
  });

  it('ignores reserved bytes 4–5 for both 0xFFFF (FW >= 2.9.4) and legacy non-0xFFFF values', () => {
    const reserved = decodeFecMagCal([0xf5, 0x78, 0x00, 0x02, 0xff, 0xff, 0x1e, 0x01]);
    const legacy = decodeFecMagCal([0xf5, 0x78, 0x00, 0x02, 0x0a, 0x21, 0x1e, 0x01]);
    expect(reserved).toEqual(legacy);
    expect(reserved).toEqual({
      gapOffset: 120,
      kGap: 1.12,
      uninitialized: false,
      version: 2,
      drumDeltaTC: 15.0,
      magnetType: 'small',
    });
    expect('vPk0Mps' in reserved).toBe(false);
    expect('vPk0Mps' in legacy).toBe(false);
  });

  it('decodes Page 0xF5 Byte 7 magnetType (0x00 large, 0x01 small, 0xFF/other omitted)', () => {
    const large = decodeFecMagCal([0xf5, 0x00, 0x00, 0x02, 0x1b, 0x1c, 0x00, 0x00]);
    expect(large.magnetType).toBe('large');

    const small = decodeFecMagCal([0xf5, 0x00, 0x00, 0x02, 0x0a, 0x21, 0x00, 0x01]);
    expect(small.magnetType).toBe('small');
    expect('vPk0Mps' in small).toBe(false);

    const legacy = decodeFecMagCal([0xf5, 0x00, 0x00, 0x02, 0x1b, 0x1c, 0x00, 0xff]);
    expect('magnetType' in legacy).toBe(false);

    const unknown = decodeFecMagCal([0xf5, 0x00, 0x00, 0x02, 0x1b, 0x1c, 0x00, 0x02]);
    expect('magnetType' in unknown).toBe(false);
  });
});

describe('Phase 9 / v2.1.5 firmware version gates & constants', () => {
  it('exposes Phase 9 page numbers, PWM limits, and minimum firmware constants', () => {
    expect(AntPage.WIND_RESISTANCE).toBe(0x32);
    expect(AntPage.FE_CAPABILITIES).toBe(0x36);
    expect(SERVO_LIMITS.PWM_PULSE_MIN).toBe(699);
    expect(SERVO_LIMITS.PWM_PULSE_MAX).toBe(2107);
    expect(MIN_WIND_SPEC_FW).toBe('2.1.5');
    expect(MIN_NEG_SERVO_OFFSET_FW).toBe('2.1.5');
  });

  it('compares firmware revisions strictly and fails closed on missing or malformed strings', () => {
    expect(isFirmwareAtLeast(undefined, '2.1.5')).toBe(false);
    expect(isFirmwareAtLeast('', '2.1.5')).toBe(false);
    expect(isFirmwareAtLeast('invalid', '2.1.5')).toBe(false);
    expect(isFirmwareAtLeast('2.1.5-beta', '2.1.5')).toBe(false);
    expect(isFirmwareAtLeast('1.15.7', '2.1.5')).toBe(false);
    expect(isFirmwareAtLeast('2.0', '2.1.5')).toBe(false);
    expect(isFirmwareAtLeast('2.1.4', '2.1.5')).toBe(false);
    expect(isFirmwareAtLeast('2.1.5', '2.1.5')).toBe(true);
    expect(isFirmwareAtLeast('2.1.10', '2.1.5')).toBe(true);
    expect(isFirmwareAtLeast('2.2', '2.1.5')).toBe(true);
    expect(isFirmwareAtLeast('3.0.0', '2.1.5')).toBe(true);

    expect(supportsStandardWindSpeed(undefined)).toBe(false);
    expect(supportsStandardWindSpeed('2.1.4')).toBe(false);
    expect(supportsStandardWindSpeed('2.1.5')).toBe(true);
    expect(supportsStandardWindSpeed('2.2')).toBe(true);

    expect(supportsNegativeServoOffset(undefined)).toBe(false);
    expect(supportsNegativeServoOffset('2.1.4')).toBe(false);
    expect(supportsNegativeServoOffset('2.1.5')).toBe(true);
    expect(supportsNegativeServoOffset('2.2')).toBe(true);
  });
});

describe('Phase 9 Golden Vectors (GV-1..GV-13)', () => {
  it('GV-1..GV-4: encodes and decodes Page 0x32 Wind Resistance (offset-127)', () => {
    // GV-1: Nominal solo (0.51 kg/m, 0 km/h, 1.00)
    const gv1 = encodeWindResistance({
      windCoeffKgPerM: 0.51,
      windSpeedKmh: 0,
      draftingFactor: 1.0,
    });
    expect(Array.from(gv1)).toEqual([0x32, 0xff, 0xff, 0xff, 0xff, 0x33, 0x7f, 0x64]);
    expect(decodeWindResistance(gv1)).toEqual({
      windCoeffKgPerM: 0.51,
      windSpeedKmh: 0,
      draftingFactor: 1.0,
    });

    // GV-2: Zero coeff + headwind +20 km/h + pack 0.65
    const gv2 = encodeWindResistance({
      windCoeffKgPerM: 0.0,
      windSpeedKmh: 20,
      draftingFactor: 0.65,
    });
    expect(Array.from(gv2)).toEqual([0x32, 0xff, 0xff, 0xff, 0xff, 0x00, 0x93, 0x41]);
    expect(decodeWindResistance(gv2)).toEqual({
      windCoeffKgPerM: 0.0,
      windSpeedKmh: 20,
      draftingFactor: 0.65,
    });

    // GV-3: Max coeff 1.86 + tailwind -20 km/h + zero draft 0.00
    const gv3 = encodeWindResistance({
      windCoeffKgPerM: 1.86,
      windSpeedKmh: -20,
      draftingFactor: 0.0,
    });
    expect(Array.from(gv3)).toEqual([0x32, 0xff, 0xff, 0xff, 0xff, 0xba, 0x6b, 0x00]);
    expect(decodeWindResistance(gv3)).toEqual({
      windCoeffKgPerM: 1.86,
      windSpeedKmh: -20,
      draftingFactor: 0.0,
    });

    // GV-4: Extremes & Boot Default
    const minSpeed = decodeWindResistance([0x32, 0xff, 0xff, 0xff, 0xff, 0xbb, 0x00, 0x65]);
    expect(minSpeed).toEqual({
      windCoeffKgPerM: undefined,
      windSpeedKmh: -127,
      draftingFactor: undefined,
    });
    const maxSpeed = decodeWindResistance([0x32, 0xff, 0xff, 0xff, 0xff, 0x33, 0xfe, 0x64]);
    expect(maxSpeed.windSpeedKmh).toBe(127);

    const bootDefault = encodeWindResistance({});
    expect(Array.from(bootDefault)).toEqual([0x32, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
    expect(decodeWindResistance(bootDefault)).toEqual({
      windCoeffKgPerM: undefined,
      windSpeedKmh: undefined,
      draftingFactor: undefined,
    });

    // Bounds validation
    expect(() => encodeWindResistance({ windCoeffKgPerM: -0.01 })).toThrow(RangeError);
    expect(() => encodeWindResistance({ windCoeffKgPerM: 1.87 })).toThrow(RangeError);
    expect(() => encodeWindResistance({ windSpeedKmh: -128 })).toThrow(RangeError);
    expect(() => encodeWindResistance({ windSpeedKmh: 128 })).toThrow(RangeError);
    expect(() => encodeWindResistance({ draftingFactor: -0.01 })).toThrow(RangeError);
    expect(() => encodeWindResistance({ draftingFactor: 1.01 })).toThrow(RangeError);
    expect(() => decodeWindResistance([0x33, 0xff, 0xff, 0xff, 0xff, 0x33, 0x7f, 0x64])).toThrow();
  });

  it('GV-5..GV-7: encodes and decodes Page 0x33 Track Resistance with hardened Crr checks', () => {
    // GV-5: +3.00%, 0.00400
    const gv5 = encodeTrackResistance(3.0, 0.004);
    expect(Array.from(gv5)).toEqual([0x33, 0xff, 0xff, 0xff, 0xff, 0x4c, 0x4f, 0x50]);
    const dec5 = decodeTrackResistance(gv5);
    expect(dec5.gradePct).toBeCloseTo(3.0, 2);
    expect(dec5.crr).toBeCloseTo(0.004, 5);

    // GV-6: -5.50%, 0.00700
    const gv6 = encodeTrackResistance(-5.5, 0.007);
    expect(Array.from(gv6)).toEqual([0x33, 0xff, 0xff, 0xff, 0xff, 0xfa, 0x4b, 0x8c]);
    const dec6 = decodeTrackResistance(gv6);
    expect(dec6.gradePct).toBeCloseTo(-5.5, 2);
    expect(dec6.crr).toBeCloseTo(0.007, 5);

    // GV-7: Boot Default / Invalid
    expect(decodeTrackResistance([0x33, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])).toEqual({
      gradePct: undefined,
      crr: undefined,
    });
    // Grade > 40000 (40001 = 0x9C41) -> undefined
    expect(decodeTrackResistance([0x33, 0xff, 0xff, 0xff, 0xff, 0x41, 0x9c, 0x50]).gradePct).toBeUndefined();

    // Crr bounds validation
    expect(() => encodeTrackResistance(0, -0.0001)).toThrow(RangeError);
    expect(() => encodeTrackResistance(0, 0.0128)).toThrow(RangeError);
    expect(() => encodeTrackResistance(0, Number.NaN)).toThrow(RangeError);
    expect(() => decodeTrackResistance([0x32, 0xff, 0xff, 0xff, 0xff, 0x4c, 0x4f, 0x50])).toThrow();
  });

  it('GV-8: decodes Page 0x36 FE Capabilities for both v2.1.5 (0xFF reserved) and <=2.1.4 (0x00 reserved)', () => {
    const expected = {
      maxResistanceN: undefined,
      basicResistanceSupported: true,
      targetPowerSupported: true,
      simulationSupported: true,
      rawCapabilities: 0x07,
    };
    expect(decodeFeCapabilities([0x36, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x07])).toEqual(expected);
    expect(decodeFeCapabilities([0x36, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0x07])).toEqual(expected);

    const withMax = decodeFeCapabilities([0x36, 0xff, 0xff, 0xff, 0xff, 0xe8, 0x03, 0x05]);
    expect(withMax).toEqual({
      maxResistanceN: 1000,
      basicResistanceSupported: true,
      targetPowerSupported: false,
      simulationSupported: true,
      rawCapabilities: 0x05,
    });
    expect(() => decodeFeCapabilities([0x35, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x07])).toThrow();
  });

  it('GV-9: decodes Page 0x47 Command Status (Init, Pass, and all status codes)', () => {
    const init = decodeCommandStatus([0x47, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
    expect(init).toEqual({
      lastCommandId: 0xff,
      sequence: 0xff,
      status: 0xff,
      statusLabel: 'Uninitialized',
      data: [0xff, 0xff, 0xff, 0xff],
    });

    const pass = decodeCommandStatus([0x47, 0x33, 0x00, 0x00, 0xff, 0x4c, 0x4f, 0x50]);
    expect(pass).toEqual({
      lastCommandId: 0x33,
      sequence: 0,
      status: 0,
      statusLabel: 'Pass',
      data: [0xff, 0x4c, 0x4f, 0x50],
    });

    expect(decodeCommandStatus([0x47, 0x32, 0x01, 0x01, 0, 0, 0, 0]).statusLabel).toBe('Fail');
    expect(decodeCommandStatus([0x47, 0x32, 0x02, 0x02, 0, 0, 0, 0]).statusLabel).toBe('Not Supported');
    expect(decodeCommandStatus([0x47, 0x32, 0x03, 0x03, 0, 0, 0, 0]).statusLabel).toBe('Rejected');
    expect(decodeCommandStatus([0x47, 0x32, 0x04, 0x04, 0, 0, 0, 0]).statusLabel).toBe('Pending');
    expect(() => decodeCommandStatus([0x46, 0, 0, 0, 0, 0, 0, 0])).toThrow();
  });

  it('GV-10: encodes Page 0xF0 vendor commands (Sleep, Charger, BG Scan)', () => {
    expect(Array.from(encodeDeviceSleep())).toEqual([0xf0, 0x67, 0x1b, 0xff, 0xff, 0xff, 0xff, 0xff]);
    expect(Array.from(encodeToggleCharger())).toEqual([0xf0, 0x67, 0x15, 0xff, 0xff, 0xff, 0xff, 0xff]);
    expect(Array.from(encodeToggleBgScan())).toEqual([0xf0, 0x65, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
  });

  it('GV-11..GV-13: encodes & decodes signed 15-bit Page 0xF2 servo_offset and rejects reserved -1', () => {
    // GV-11: -150 RAM RX, Flash RX, and Device TX
    const ramRx = encodeFecWriteIrtSettings({ servoOffset: -150, persist: false });
    expect(Array.from(ramRx)).toEqual([0xf2, 0xff, 0xff, 0xff, 0xff, 0x6a, 0x7f, 0x00]);
    expect(decodeFecIrtSettings(ramRx).servoOffset).toBe(-150);

    const flashRx = encodeFecWriteIrtSettings({ servoOffset: -150, persist: true });
    expect(Array.from(flashRx)).toEqual([0xf2, 0xff, 0xff, 0xff, 0xff, 0x6a, 0xff, 0x00]);
    expect(decodeFecIrtSettings(flashRx).servoOffset).toBe(-150);

    // Device TX with drag=0.015728, rr=15.018, servo_offset=-150 (NOT +32618!)
    const devTx = decodeFecIrtSettings([0xf2, 0x70, 0x3d, 0xaa, 0x3a, 0x6a, 0xff, 0x00]);
    expect(devTx.drag).toBeCloseTo(0.015728, 6);
    expect(devTx.rr).toBeCloseTo(15.018, 3);
    expect(devTx.servoOffset).toBe(-150);

    // GV-12: Signed 15-bit boundaries (persist=true)
    const boundaries: Array<[number, number, number]> = [
      [-2, 0xfe, 0xff],
      [-101, 0x9b, 0xff],
      [-200, 0x38, 0xff],
      [-500, 0x0c, 0xfe],
      [500, 0xf4, 0x81],
      [0, 0x00, 0x80],
    ];
    for (const [offset, lsb, msb] of boundaries) {
      const encoded = encodeFecWriteIrtSettings({ servoOffset: offset, persist: true });
      expect([encoded[5], encoded[6], encoded[7]]).toEqual([lsb, msb, 0x00]);
      expect(decodeFecIrtSettings(encoded).servoOffset).toBe(offset);
    }

    // GV-13: Reserved omit sentinel (-1)
    expect(() => encodeFecWriteIrtSettings({ servoOffset: -1, persist: true })).toThrow(RangeError);
    expect(() => encodeFecWriteIrtSettings({ servoOffset: -1, persist: false })).toThrow(RangeError);
    expect(() => encodeFecWriteIrtSettings({ servoOffset: -501, persist: true })).toThrow(RangeError);
    expect(() => encodeFecWriteIrtSettings({ servoOffset: 501, persist: true })).toThrow(RangeError);
    expect(() => encodeFecWriteIrtSettings({ servoOffset: 12.5, persist: true })).toThrow(RangeError);
    expect(() => encodeFecWriteIrtSettings({ servoOffset: Number.NaN, persist: true })).toThrow(RangeError);

    expect(decodeFecIrtSettings([0xf2, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f, 0x00]).servoOffset).toBe(-1);
    expect(decodeFecIrtSettings([0xf2, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x00]).servoOffset).toBe(-1);

    // Omitted servoOffset preserves sentinel bytes while setting persist bit
    const omitRam = encodeFecWriteIrtSettings({ drag: 0.015728, persist: false });
    expect([omitRam[5], omitRam[6]]).toEqual([0xff, 0x7f]);
    const omitFlash = encodeFecWriteIrtSettings({ drag: 0.015728, persist: true });
    expect([omitFlash[5], omitFlash[6]]).toEqual([0xff, 0xff]);
  });

  it('round-trips settings backup containing a negative servoOffset', () => {
    const backup = buildSettingsBackup({
      deviceId: 28476,
      productInfo: { swRevision: '2.1.5', serialNumber: 12345 },
      manufacturerInfo: null,
      fecSettings: { drag: 0.015728, rr: 15.018, servoOffset: -150, settingsFlags: 0x00 },
      fecUserConfig: null,
      fecPowerAdjust: null,
    });
    const parsed = parseSettingsBackup(JSON.stringify(backup));
    expect(parsed.fec.irtSettings?.servoOffset).toBe(-150);
    expect(formatBackupSummary(parsed)).toContain('Servo Offset=-150');
  });

  it('Phase 17: encodes/decodes ANT+ auxiliary channel masks and gates support on FW >= 2.5.0', () => {
    expect(IrtSetParameterSubpage.ANT_CHANNELS).toBe(34);
    expect(MIN_ANT_CHANNELS_FW).toBe('2.5.0');
    expect(IrtSettingFlagBit).toEqual({
      BLE_CPS_ENABLED: 0x02,
      ANT_CTRL_ENABLED: 0x04,
      ANT_ERG_DIAG_ENABLED: 0x20,
      ANT_BIKE_SPEED_ENABLED: 0x40,
    });
    expect(AntChannelMaskBit).toEqual({
      BIKE_SPEED: 0x01,
      REMOTE_CTRL: 0x02,
    });

    expect(supportsAntChannels(undefined)).toBe(false);
    expect(supportsAntChannels('')).toBe(false);
    expect(supportsAntChannels('2.4.1')).toBe(false);
    expect(supportsAntChannels('2.4.9')).toBe(false);
    expect(supportsAntChannels('invalid')).toBe(false);
    expect(supportsAntChannels('2.5')).toBe(true);
    expect(supportsAntChannels('2.5.0')).toBe(true);
    expect(supportsAntChannels('2.5.1')).toBe(true);
    expect(supportsAntChannels('3.0.0')).toBe(true);

    const cases: Array<[boolean, boolean, number]> = [
      [false, false, 0x00],
      [true, false, 0x01],
      [false, true, 0x02],
      [true, true, 0x03],
    ];
    for (const [bikeSpeedEnabled, remoteCtrlEnabled, expectedMask] of cases) {
      expect(
        Array.from(encodeFecWriteAntChannels({ bikeSpeedEnabled, remoteCtrlEnabled })),
      ).toEqual([0xf0, 0x67, 0x22, expectedMask, 0xff, 0xff, 0xff, 0xff]);
    }

    expect(() =>
      encodeFecWriteAntChannels({ bikeSpeedEnabled: 1 as unknown as boolean, remoteCtrlEnabled: true }),
    ).toThrow(RangeError);
    expect(() =>
      encodeFecWriteAntChannels({ bikeSpeedEnabled: true, remoteCtrlEnabled: 0 as unknown as boolean }),
    ).toThrow(RangeError);
    expect(() =>
      encodeFecWriteAntChannels({ bikeSpeedEnabled: 'true' as unknown as boolean, remoteCtrlEnabled: false }),
    ).toThrow(RangeError);
    expect(() =>
      encodeFecWriteAntChannels({ bikeSpeedEnabled: null as unknown as boolean, remoteCtrlEnabled: false }),
    ).toThrow(RangeError);
    expect(() =>
      encodeFecWriteAntChannels({ bikeSpeedEnabled: false, remoteCtrlEnabled: undefined as unknown as boolean }),
    ).toThrow(RangeError);

    expect(decodeAntChannelsFromSettings(0x00)).toEqual({
      bikeSpeedEnabled: false,
      remoteCtrlEnabled: false,
    });
    expect(decodeAntChannelsFromSettings(0x04)).toEqual({
      bikeSpeedEnabled: false,
      remoteCtrlEnabled: true,
    });
    expect(decodeAntChannelsFromSettings(0x40)).toEqual({
      bikeSpeedEnabled: true,
      remoteCtrlEnabled: false,
    });
    expect(decodeAntChannelsFromSettings(0x44)).toEqual({
      bikeSpeedEnabled: true,
      remoteCtrlEnabled: true,
    });
    expect(decodeAntChannelsFromSettings(0xff)).toEqual({
      bikeSpeedEnabled: true,
      remoteCtrlEnabled: true,
    });
  });

  it('Phase 16: gates Spin-Down v2 support on FW >= 2.6.0', () => {
    expect(MIN_SPINDOWN_V2_FW).toBe('2.6.0');
    expect(supportsSpinDownV2(undefined)).toBe(false);
    expect(supportsSpinDownV2('')).toBe(false);
    expect(supportsSpinDownV2('invalid')).toBe(false);
    expect(supportsSpinDownV2('2.5')).toBe(false);
    expect(supportsSpinDownV2('2.5.1')).toBe(false);
    expect(supportsSpinDownV2('2.5.9')).toBe(false);
    expect(supportsSpinDownV2('2.6')).toBe(true);
    expect(supportsSpinDownV2('2.6.0')).toBe(true);
    expect(supportsSpinDownV2('2.6.1')).toBe(true);
    expect(supportsSpinDownV2('2.10.0')).toBe(true);
    expect(supportsSpinDownV2('3.0.0')).toBe(true);
    // Unrelated bits must not affect decoded channel flags
    expect(decodeAntChannelsFromSettings(0xbb)).toEqual({
      bikeSpeedEnabled: false,
      remoteCtrlEnabled: false,
    });
    expect(decodeAntChannelsFromSettings(0xfb)).toEqual({
      bikeSpeedEnabled: true,
      remoteCtrlEnabled: false,
    });
  });

  it('Phase 17: gates ANT+ Channels line in formatBackupSummary on irtSettings and FW >= 2.5.0', () => {
    const baseSettings = { drag: 0.015728, rr: 15.018, servoOffset: 0, settingsFlags: 0x40 };

    const unknownFw = buildSettingsBackup({
      deviceId: 28476,
      productInfo: null,
      manufacturerInfo: null,
      fecSettings: baseSettings,
      fecUserConfig: null,
      fecPowerAdjust: null,
    });
    expect(formatBackupSummary(unknownFw)).not.toContain('ANT+ Channels');

    const oldFw = buildSettingsBackup({
      deviceId: 28476,
      productInfo: { swRevision: '2.4.1', serialNumber: 123 },
      manufacturerInfo: null,
      fecSettings: baseSettings,
      fecUserConfig: null,
      fecPowerAdjust: null,
    });
    expect(formatBackupSummary(oldFw)).not.toContain('ANT+ Channels');

    const noIrtSettings = buildSettingsBackup({
      deviceId: 28476,
      productInfo: { swRevision: '2.5.0', serialNumber: 123 },
      manufacturerInfo: null,
      fecSettings: null,
      fecUserConfig: { userWeightKg: 75, bikeWeightKg: 8 },
      fecPowerAdjust: null,
    });
    expect(formatBackupSummary(noIrtSettings)).not.toContain('ANT+ Channels');

    const combos: Array<[number, string]> = [
      [0x00, 'ANT+ Channels: Speed=Off, Remote=Off'],
      [0x40, 'ANT+ Channels: Speed=On, Remote=Off'],
      [0x04, 'ANT+ Channels: Speed=Off, Remote=On'],
      [0x44, 'ANT+ Channels: Speed=On, Remote=On'],
    ];
    for (const [settingsFlags, expectedLine] of combos) {
      const backup = buildSettingsBackup({
        deviceId: 28476,
        productInfo: { swRevision: '2.5.0', serialNumber: 123 },
        manufacturerInfo: null,
        fecSettings: { ...baseSettings, settingsFlags },
        fecUserConfig: null,
        fecPowerAdjust: null,
      });
      expect(formatBackupSummary(backup)).toContain(expectedLine);
    }
  });

  it('encodes/decodes BLE CPS (0xF0:0x67:0x23 / bit 1), gates FW >= 2.7.0, and summarizes in backup', () => {
    expect(IrtSetParameterSubpage.BLE_CPS).toBe(35);
    expect(IrtSettingFlagBit.BLE_CPS_ENABLED).toBe(0x02);
    expect(MIN_BLE_CPS_FW).toBe('2.7.0');

    expect(supportsBleCps(undefined)).toBe(false);
    expect(supportsBleCps('2.6.1')).toBe(false);
    expect(supportsBleCps('2.6.9')).toBe(false);
    expect(supportsBleCps('2.7.0')).toBe(true);
    expect(supportsBleCps('2.8.0')).toBe(true);

    expect(decodeBleCpsFromSettings(0x00)).toBe(false);
    expect(decodeBleCpsFromSettings(0xfd)).toBe(false);
    expect(decodeBleCpsFromSettings(0x02)).toBe(true);
    expect(decodeBleCpsFromSettings(0xff)).toBe(true);

    expect(Array.from(encodeFecWriteBleCps(false))).toEqual([
      0xf0, 0x67, 0x23, 0x00, 0xff, 0xff, 0xff, 0xff,
    ]);
    expect(Array.from(encodeFecWriteBleCps(true))).toEqual([
      0xf0, 0x67, 0x23, 0x01, 0xff, 0xff, 0xff, 0xff,
    ]);
    expect(() => encodeFecWriteBleCps(1 as unknown as boolean)).toThrow(RangeError);

    const backup261 = buildSettingsBackup({
      deviceId: 28476,
      productInfo: { swRevision: '2.6.1', serialNumber: 123 },
      manufacturerInfo: null,
      fecSettings: { drag: 0.015728, rr: 15.018, servoOffset: 0, settingsFlags: 0x42 },
      fecUserConfig: null,
      fecPowerAdjust: null,
    });
    expect(formatBackupSummary(backup261)).not.toContain('BLE CPS');

    const backup270Off = buildSettingsBackup({
      deviceId: 28476,
      productInfo: { swRevision: '2.7.0', serialNumber: 123 },
      manufacturerInfo: null,
      fecSettings: { drag: 0.015728, rr: 15.018, servoOffset: 0, settingsFlags: 0x40 },
      fecUserConfig: null,
      fecPowerAdjust: null,
    });
    expect(formatBackupSummary(backup270Off)).toContain(
      'ANT+ Channels: Speed=On, Remote=Off, BLE CPS=Off',
    );

    const backup270On = buildSettingsBackup({
      deviceId: 28476,
      productInfo: { swRevision: '2.7.0', serialNumber: 123 },
      manufacturerInfo: null,
      fecSettings: { drag: 0.015728, rr: 15.018, servoOffset: 0, settingsFlags: 0x42 },
      fecUserConfig: null,
      fecPowerAdjust: null,
    });
    expect(formatBackupSummary(backup270On)).toContain(
      'ANT+ Channels: Speed=On, Remote=Off, BLE CPS=On',
    );
  });

  it('Phase 18: encodes global pause control (0xF0:0x67:0x24), gates FW >= 2.9.0, and decodes Page 0x10 feState', () => {
    expect(IrtSetParameterSubpage.PAUSE).toBe(36);
    expect(IRT_SUBPAGE_PAUSE).toBe(0x24);
    expect(MIN_FW_GLOBAL_PAUSE).toBe('2.9.0');

    expect(supportsGlobalPause(undefined)).toBe(false);
    expect(supportsGlobalPause('')).toBe(false);
    expect(supportsGlobalPause('invalid')).toBe(false);
    expect(supportsGlobalPause('2.8.0')).toBe(false);
    expect(supportsGlobalPause('2.8.9')).toBe(false);
    expect(supportsGlobalPause('2.9')).toBe(true);
    expect(supportsGlobalPause('2.9.0')).toBe(true);
    expect(supportsGlobalPause('2.9.1')).toBe(true);
    expect(supportsGlobalPause('2.10.0')).toBe(true);
    expect(supportsGlobalPause('3.0.0')).toBe(true);

    expect(Array.from(encodePauseControl(true))).toEqual([
      0xf0, 0x67, 0x24, 0x01, 0xff, 0xff, 0xff, 0xff,
    ]);
    expect(Array.from(encodePauseControl(false))).toEqual([
      0xf0, 0x67, 0x24, 0x00, 0xff, 0xff, 0xff, 0xff,
    ]);
    expect(() => encodePauseControl(1 as unknown as boolean)).toThrow(RangeError);
    expect(() => encodePauseControl(0 as unknown as boolean)).toThrow(RangeError);

    // Page 0x10 byte 7: bits 0..3 = Capabilities (0x04 = DISTANCE_TRAVELED_ENABLED),
    // bits 4..6 = fe_state (2=READY, 3=IN_USE, 4=FINISHED_PAUSED), bit 7 = lap_toggle.
    expect(
      decodeTrainerTelemetry([0x10, 0x19, 40, 12, 0x34, 0x21, 0xff, 0x24], DeviceType.FEC),
    ).toEqual({
      elapsedTimeRaw: 40,
      distanceRaw: 12,
      speedMps: 8.5,
      feState: FecFeState.READY,
    });
    expect(
      decodeTrainerTelemetry([0x10, 0x19, 41, 13, 0x34, 0x21, 0xff, 0x34], DeviceType.FEC).feState,
    ).toBe(FecFeState.IN_USE);
    expect(
      decodeTrainerTelemetry([0x10, 0x19, 42, 14, 0x34, 0x21, 0xff, 0x44], DeviceType.FEC).feState,
    ).toBe(FecFeState.FINISHED_PAUSED);
    // Lap toggle bit (bit 7 = 0x80) must be masked out
    expect(
      decodeTrainerTelemetry([0x10, 0x19, 43, 15, 0x34, 0x21, 0xff, 0xc4], DeviceType.FEC).feState,
    ).toBe(FecFeState.FINISHED_PAUSED);
    expect(
      decodeTrainerTelemetry([0x10, 0x19, 44, 16, 0x00, 0x00, 0xff, 0xa4], DeviceType.FEC).feState,
    ).toBe(FecFeState.READY);
  });
});
