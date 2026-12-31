import { describe, expect, it } from 'vitest';
import {
  DIS_FIRMWARE_REV_CHAR_UUID,
  DIS_HARDWARE_REV_CHAR_UUID,
  DIS_MANUFACTURER_NAME_CHAR_UUID,
  DIS_MODEL_NUMBER_CHAR_UUID,
  DIS_SERIAL_NUMBER_CHAR_UUID,
  FTMS_CP_OP,
  FTMS_RESULT,
  FTMS_RESULT_LABELS,
  FTMS_SPIN_DOWN_CTRL,
  FTMS_SPIN_DOWN_STATUS,
  FTMS_STATUS_OP,
  FTMS_STOP_PAUSE,
  FTMS_WHEEL_CIRCUMFERENCE_MAX_MM,
  FTMS_WHEEL_CIRCUMFERENCE_MIN_MM,
  computeCadenceFromCrankRevs,
  decodeBatteryLevel,
  decodeCyclingPowerMeasurement,
  decodeDisCharacteristic,
  decodeFtmsControlResponse,
  decodeFtmsFeatures,
  decodeFtmsStatus,
  decodeIndoorBikeData,
  decodePowerRange,
  decodeResistanceRange,
  encodeRequestControl,
  encodeReset,
  encodeSimulationParams,
  encodeSpinDownControl,
  encodeStartResume,
  encodeStopPause,
  encodeTargetPower,
  encodeTargetResistance,
  encodeWheelCircumference,
  formatHexBytes,
  formatPowerMeterDeviceId,
  hasRealPowerMeterSerial,
  formatShortUuid,
} from './bleFtmsProtocol';

function bytes(...vals: number[]): Uint8Array {
  return new Uint8Array(vals);
}

describe('bleFtmsProtocol — Firmware Golden Vectors (GV-1..GV-19)', () => {
  it('GV-1: decodes 0x2ACC Features (80 40 00 00 0C 60 00 00)', () => {
    const feat = decodeFtmsFeatures(bytes(0x80, 0x40, 0x00, 0x00, 0x0c, 0x60, 0x00, 0x00));
    expect(feat).toEqual({
      machineFeaturesRaw: 0x00004080,
      targetFeaturesRaw: 0x0000600c,
      cadenceSupported: false,
      resistanceLevelSupported: true,
      powerMeasurementSupported: true,
      resistanceTargetSupported: true,
      powerTargetSupported: true,
      simulationSupported: true,
      wheelCircumferenceSupported: true,
      spinDownSupported: false,
    });
  });

  it('GV-1b: decodes cadence and spin-down feature bits when set', () => {
    // Machine bit 1 (0x02) + Target bit 15 (0x8000)
    const feat = decodeFtmsFeatures(bytes(0x02, 0x00, 0x00, 0x00, 0x00, 0x80, 0x00, 0x00));
    expect(feat.cadenceSupported).toBe(true);
    expect(feat.spinDownSupported).toBe(true);
    expect(feat.resistanceLevelSupported).toBe(false);
    expect(feat.powerMeasurementSupported).toBe(false);
    expect(() => decodeFtmsFeatures(bytes(0x00, 0x00))).toThrow(RangeError);
  });

  it('GV-2: decodes 0x2AD6 Supported Resistance Range (00 00 64 00 01 00)', () => {
    const range = decodeResistanceRange(bytes(0x00, 0x00, 0x64, 0x00, 0x01, 0x00));
    expect(range).toEqual({ min: 0, max: 100, increment: 1 });
    expect(() => decodeResistanceRange(bytes(0x00, 0x00))).toThrow(RangeError);
  });

  it('GV-3: decodes 0x2AD8 Supported Power Range (00 00 D0 07 01 00)', () => {
    const range = decodePowerRange(bytes(0x00, 0x00, 0xd0, 0x07, 0x01, 0x00));
    expect(range).toEqual({ minW: 0, maxW: 2000, incrementW: 1 });
    expect(() => decodePowerRange(bytes(0x00, 0x00))).toThrow(RangeError);
  });

  it('GV-4: decodes 0x2AD2 Idle Indoor Bike Data (60 00 00 00 00 00 00 00)', () => {
    const ibd = decodeIndoorBikeData(bytes(0x60, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00));
    expect(ibd).toEqual({
      flags: 0x0060,
      speedKmh: 0,
      speedMps: 0,
      resistanceLevel: 0,
      resistancePct: 0,
      instantPowerW: 0,
    });
  });

  it('GV-5: decodes 0x2AD2 Riding Indoor Bike Data (60 00 10 0E 32 00 FA 00)', () => {
    const ibd = decodeIndoorBikeData(bytes(0x60, 0x00, 0x10, 0x0e, 0x32, 0x00, 0xfa, 0x00), {
      min: 0,
      max: 100,
      increment: 1,
    });
    expect(ibd.flags).toBe(0x0060);
    expect(ibd.speedKmh).toBeCloseTo(36.0, 5);
    expect(ibd.speedMps).toBeCloseTo(10.0, 5);
    expect(ibd.resistanceLevel).toBe(50);
    expect(ibd.resistancePct).toBe(50);
    expect(ibd.instantPowerW).toBe(250);
  });

  it('GV-6a: decodes 0x2AD2 Clamped speed & signed negative power (60 00 FF FF 64 00 FB FF)', () => {
    const ibd = decodeIndoorBikeData(bytes(0x60, 0x00, 0xff, 0xff, 0x64, 0x00, 0xfb, 0xff));
    expect(ibd.speedKmh).toBeCloseTo(655.35, 5);
    expect(ibd.speedMps).toBeCloseTo(655.35 / 3.6, 5);
    expect(ibd.resistanceLevel).toBe(100);
    expect(ibd.resistancePct).toBe(100);
    expect(ibd.instantPowerW).toBe(-5);
  });

  it('GV-7 & GV-8 & GV-14 & GV-15 & GV-16: decodes 0x2AD9 Control Point responses', () => {
    expect(decodeFtmsControlResponse(bytes(0x80, 0x05, 0x05))).toEqual({
      requestOpCode: FTMS_CP_OP.SET_TARGET_POWER,
      resultCode: FTMS_RESULT.CONTROL_NOT_PERMITTED,
      resultLabel: FTMS_RESULT_LABELS[FTMS_RESULT.CONTROL_NOT_PERMITTED],
      success: false,
    });
    expect(decodeFtmsControlResponse(bytes(0x80, 0x00, 0x01))).toEqual({
      requestOpCode: FTMS_CP_OP.REQUEST_CONTROL,
      resultCode: FTMS_RESULT.SUCCESS,
      resultLabel: 'Success',
      success: true,
    });
    expect(decodeFtmsControlResponse(bytes(0x80, 0x00, 0x03))).toEqual({
      requestOpCode: FTMS_CP_OP.REQUEST_CONTROL,
      resultCode: FTMS_RESULT.INVALID_PARAMETER,
      resultLabel: 'Invalid Parameter',
      success: false,
    });
    expect(decodeFtmsControlResponse(bytes(0x80, 0x13, 0x02))).toEqual({
      requestOpCode: 0x13,
      resultCode: FTMS_RESULT.OP_CODE_NOT_SUPPORTED,
      resultLabel: 'Op Code Not Supported',
      success: false,
    });
    expect(decodeFtmsControlResponse(bytes(0x80, 0x05, 0x04))).toEqual({
      requestOpCode: FTMS_CP_OP.SET_TARGET_POWER,
      resultCode: FTMS_RESULT.OPERATION_FAILED,
      resultLabel: 'Operation Failed',
      success: false,
    });
    expect(decodeFtmsControlResponse(bytes(0x80, 0x01, 0x01)).success).toBe(true);
    expect(() => decodeFtmsControlResponse(bytes(0x81, 0x00, 0x01))).toThrow(RangeError);
    expect(() => decodeFtmsControlResponse(bytes(0x80, 0x00))).toThrow(RangeError);
  });

  it('GV-8a & GV-14: encodes Request Control (0x00) and Reset (0x01)', () => {
    expect(encodeRequestControl()).toEqual(bytes(0x00));
    expect(encodeReset()).toEqual(bytes(0x01));
  });

  it('GV-9a..9f: encodes Target Resistance 1B uint8 & 2B sint16 and rejects out-of-bounds', () => {
    // GV-9a: 1B uint8 = 50 -> 04 32
    expect(encodeTargetResistance(50)).toEqual(bytes(0x04, 0x32));
    // GV-9b: 2B sint16 = 100 -> 04 64 00
    expect(encodeTargetResistance(100, undefined, 'sint16')).toEqual(bytes(0x04, 0x64, 0x00));
    // GV-9c/d: out of range throws RangeError
    expect(() => encodeTargetResistance(101)).toThrow(RangeError);
    expect(() => encodeTargetResistance(-1)).toThrow(RangeError);
    expect(() => encodeTargetResistance(Number.NaN)).toThrow(RangeError);
    // Custom range
    expect(encodeTargetResistance(150, { min: 0, max: 200, increment: 1 })).toEqual(
      bytes(0x04, 150),
    );
  });

  it('GV-10a..10e: encodes Target Power (0 W, 250 W, 2000 W) and rejects -1 W / 2001 W', () => {
    expect(encodeTargetPower(250)).toEqual(bytes(0x05, 0xfa, 0x00));
    expect(encodeTargetPower(0)).toEqual(bytes(0x05, 0x00, 0x00));
    expect(encodeTargetPower(2000)).toEqual(bytes(0x05, 0xd0, 0x07));
    expect(() => encodeTargetPower(2001)).toThrow(RangeError);
    expect(() => encodeTargetPower(-1)).toThrow(RangeError);
    expect(() => encodeTargetPower(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });

  it('GV-11a..11d: encodes Start/Resume (0x07) and Stop/Pause (0x08)', () => {
    expect(encodeStartResume()).toEqual(bytes(0x07));
    expect(encodeStopPause('stop')).toEqual(bytes(0x08, FTMS_STOP_PAUSE.STOP));
    expect(encodeStopPause('pause')).toEqual(bytes(0x08, FTMS_STOP_PAUSE.PAUSE));
  });

  it('GV-12a..12d: encodes Indoor Bike Simulation Params (0x11)', () => {
    // GV-12a: +1.5 m/s, +5.50%, 0.004, 0.51 -> 11 DC 05 26 02 28 33
    expect(
      encodeSimulationParams({
        windSpeedMps: 1.5,
        gradePct: 5.5,
        crr: 0.004,
        cw: 0.51,
      }),
    ).toEqual(bytes(0x11, 0xdc, 0x05, 0x26, 0x02, 0x28, 0x33));

    // GV-12b: -2.0 m/s, -3.50%, 0.0035, 0.45 -> 11 30 F8 A2 FE 23 2D
    expect(
      encodeSimulationParams({
        windSpeedMps: -2.0,
        gradePct: -3.5,
        crr: 0.0035,
        cw: 0.45,
      }),
    ).toEqual(bytes(0x11, 0x30, 0xf8, 0xa2, 0xfe, 0x23, 0x2d));

    // GV-12c: grade out of [-200, 200] -> RangeError
    expect(() =>
      encodeSimulationParams({ windSpeedMps: 0, gradePct: 200.01, crr: 0.004, cw: 0.51 }),
    ).toThrow(RangeError);
    expect(() =>
      encodeSimulationParams({ windSpeedMps: 0, gradePct: -200.01, crr: 0.004, cw: 0.51 }),
    ).toThrow(RangeError);
    expect(() =>
      encodeSimulationParams({ windSpeedMps: 0, gradePct: 0, crr: -0.001, cw: 0.51 }),
    ).toThrow(RangeError);
    expect(() =>
      encodeSimulationParams({ windSpeedMps: 0, gradePct: 0, crr: 0.004, cw: 3.0 }),
    ).toThrow(RangeError);
    expect(() =>
      encodeSimulationParams({ windSpeedMps: Number.NaN, gradePct: 0, crr: 0.004, cw: 0.51 }),
    ).toThrow(RangeError);
  });

  it('GV-13a..13e: encodes Wheel Circumference (0x12) with 1801..2540 mm bounds', () => {
    expect(FTMS_WHEEL_CIRCUMFERENCE_MIN_MM).toBe(1801);
    expect(FTMS_WHEEL_CIRCUMFERENCE_MAX_MM).toBe(2540);
    // GV-13a: 2096 mm -> 20960 = 0x51E0 -> 12 E0 51
    expect(encodeWheelCircumference(2096)).toEqual(bytes(0x12, 0xe0, 0x51));
    // GV-13c: 1801 mm -> 18010 = 0x465A -> 12 5A 46
    expect(encodeWheelCircumference(1801)).toEqual(bytes(0x12, 0x5a, 0x46));
    // GV-13d: 2540 mm -> 25400 = 0x6338 -> 12 38 63
    expect(encodeWheelCircumference(2540)).toEqual(bytes(0x12, 0x38, 0x63));
    // GV-13b & GV-13e: out of bounds -> RangeError
    expect(() => encodeWheelCircumference(1800)).toThrow(RangeError);
    expect(() => encodeWheelCircumference(2541)).toThrow(RangeError);
    expect(() => encodeWheelCircumference(Number.NaN)).toThrow(RangeError);
  });

  it('GV-9..GV-14 & GV-19a/b/c: decodes 0x2ADA FTMS Status events including 2B and 3B resistance', () => {
    expect(decodeFtmsStatus(bytes(FTMS_STATUS_OP.RESET))).toEqual({
      kind: 'reset',
      opCode: 0x01,
    });
    expect(decodeFtmsStatus(bytes(0x02, 0x01))).toEqual({
      kind: 'stopped_or_paused',
      opCode: 0x02,
      action: 'stop',
      rawParam: 0x01,
    });
    expect(decodeFtmsStatus(bytes(0x02, 0x02))).toEqual({
      kind: 'stopped_or_paused',
      opCode: 0x02,
      action: 'pause',
      rawParam: 0x02,
    });
    expect(decodeFtmsStatus(bytes(0x04))).toEqual({
      kind: 'started_or_resumed',
      opCode: 0x04,
    });
    // e-Motion v2.2.0 2-byte [0x07, uint8]
    expect(decodeFtmsStatus(bytes(0x07, 0x32))).toEqual({
      kind: 'target_resistance_changed',
      opCode: 0x07,
      resistanceLevel: 50,
    });
    // Defensive 3-byte [0x07, sint16 LE] for other FTMS trainers
    expect(decodeFtmsStatus(bytes(0x07, 0x32, 0x00))).toEqual({
      kind: 'target_resistance_changed',
      opCode: 0x07,
      resistanceLevel: 50,
    });
    expect(decodeFtmsStatus(bytes(0x08, 0xfa, 0x00))).toEqual({
      kind: 'target_power_changed',
      opCode: 0x08,
      targetPowerW: 250,
    });
    // GV-12a / GV-19a simulation status
    const simPos = decodeFtmsStatus(bytes(0x12, 0xdc, 0x05, 0x26, 0x02, 0x28, 0x33));
    expect(simPos.kind).toBe('simulation_changed');
    if (simPos.kind === 'simulation_changed') {
      expect(simPos.params.windSpeedMps).toBeCloseTo(1.5, 5);
      expect(simPos.params.gradePct).toBeCloseTo(5.5, 5);
      expect(simPos.params.crr).toBeCloseTo(0.004, 6);
      expect(simPos.params.cw).toBeCloseTo(0.51, 5);
    }
    const simNeg = decodeFtmsStatus(bytes(0x12, 0x30, 0xf8, 0xa2, 0xfe, 0x23, 0x2d));
    expect(simNeg.kind).toBe('simulation_changed');
    if (simNeg.kind === 'simulation_changed') {
      expect(simNeg.params.windSpeedMps).toBeCloseTo(-2.0, 5);
      expect(simNeg.params.gradePct).toBeCloseTo(-3.5, 5);
      expect(simNeg.params.crr).toBeCloseTo(0.0035, 6);
      expect(simNeg.params.cw).toBeCloseTo(0.45, 5);
    }
    // GV-19b clamped extreme status
    const simClamp = decodeFtmsStatus(bytes(0x12, 0xff, 0x7f, 0x00, 0x80, 0xff, 0x00));
    expect(simClamp.kind).toBe('simulation_changed');
    if (simClamp.kind === 'simulation_changed') {
      expect(simClamp.params.windSpeedMps).toBeCloseTo(32.767, 5);
      expect(simClamp.params.gradePct).toBeCloseTo(-327.68, 5);
      expect(simClamp.params.crr).toBeCloseTo(0.0255, 6);
      expect(simClamp.params.cw).toBe(0);
    }
    // GV-19c zeroes status
    const simZero = decodeFtmsStatus(bytes(0x12, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00));
    expect(simZero).toEqual({
      kind: 'simulation_changed',
      opCode: 0x12,
      params: { windSpeedMps: 0, gradePct: 0, crr: 0, cw: 0 },
    });
    // GV-13a wheel circumference status
    expect(decodeFtmsStatus(bytes(0x13, 0xe0, 0x51))).toEqual({
      kind: 'wheel_circumference_changed',
      opCode: 0x13,
      wheelCircumferenceMm: 2096,
      rawTenthMm: 20960,
    });
    // Control Permission Lost (0xFF)
    expect(decodeFtmsStatus(bytes(0xff))).toEqual({
      kind: 'control_permission_lost',
      opCode: 0xff,
    });
    // Unknown status opcode
    const unk = decodeFtmsStatus(bytes(0xaa, 0x01));
    expect(unk).toEqual({ kind: 'unknown', opCode: 0xaa, raw: bytes(0xaa, 0x01) });
    expect(() => decodeFtmsStatus(bytes())).toThrow(RangeError);
  });
});

describe('bleFtmsProtocol — Generic FTMS Table 4.9, CPS 0x2A63, DIS 0x180A & Formatting', () => {
  it('decodes generic FTMS 0x2AD2 with Speed + Cadence + Distance + Resistance + Power + Energy + HR + MET + Elapsed + Remaining', () => {
    // Flags:
    // Bit 0 = 0 (Instant Speed present)
    // Bit 1 = 1 (Avg Speed)         -> 0x0002
    // Bit 2 = 1 (Instant Cadence)   -> 0x0004
    // Bit 3 = 1 (Avg Cadence)       -> 0x0008
    // Bit 4 = 1 (Total Distance)    -> 0x0010
    // Bit 5 = 1 (Resistance Level)  -> 0x0020
    // Bit 6 = 1 (Instant Power)     -> 0x0040
    // Bit 7 = 1 (Avg Power)         -> 0x0080
    // Bit 8 = 1 (Expended Energy)   -> 0x0100
    // Bit 9 = 1 (Heart Rate)        -> 0x0200
    // Bit 10 = 1 (MET)              -> 0x0400
    // Bit 11 = 1 (Elapsed Time)     -> 0x0800
    // Bit 12 = 1 (Remaining Time)   -> 0x1000
    const flags = 0x1ffe;
    const buf = new Uint8Array(2 + 2 + 2 + 2 + 2 + 3 + 2 + 2 + 2 + 5 + 1 + 1 + 2 + 2);
    const dv = new DataView(buf.buffer);
    let o = 0;
    dv.setUint16(o, flags, true); o += 2;
    dv.setUint16(o, 3250, true); o += 2;   // 32.50 km/h
    dv.setUint16(o, 3000, true); o += 2;   // 30.00 km/h avg
    dv.setUint16(o, 180, true); o += 2;    // 90.0 rpm
    dv.setUint16(o, 175, true); o += 2;    // 87.5 rpm avg
    // uint24 distance = 123456 m (0x01E240 -> 40 E2 01)
    buf[o++] = 0x40; buf[o++] = 0xe2; buf[o++] = 0x01;
    dv.setInt16(o, 25, true); o += 2;      // resistance level 25 on [0..50] -> 50%
    dv.setInt16(o, 275, true); o += 2;     // 275 W
    dv.setInt16(o, 240, true); o += 2;     // 240 W avg
    dv.setUint16(o, 420, true); o += 2;    // 420 kcal total
    dv.setUint16(o, 800, true); o += 2;    // kcal/hr
    buf[o++] = 13;                         // kcal/min
    buf[o++] = 152;                        // 152 bpm HR
    buf[o++] = 95;                         // 9.5 MET
    dv.setUint16(o, 1845, true); o += 2;   // 1845 s elapsed
    dv.setUint16(o, 300, true); o += 2;    // 300 s remaining

    const decoded = decodeIndoorBikeData(buf, { min: 0, max: 50, increment: 1 });
    expect(decoded.flags).toBe(flags);
    expect(decoded.speedKmh).toBeCloseTo(32.5, 5);
    expect(decoded.speedMps).toBeCloseTo(32.5 / 3.6, 5);
    expect(decoded.avgSpeedKmh).toBeCloseTo(30.0, 5);
    expect(decoded.cadenceRpm).toBeCloseTo(90.0, 5);
    expect(decoded.avgCadenceRpm).toBeCloseTo(87.5, 5);
    expect(decoded.totalDistanceM).toBe(123456);
    expect(decoded.resistanceLevel).toBe(25);
    expect(decoded.resistancePct).toBeCloseTo(50, 5);
    expect(decoded.instantPowerW).toBe(275);
    expect(decoded.avgPowerW).toBe(240);
    expect(decoded.totalEnergyKcal).toBe(420);
    expect(decoded.heartRateBpm).toBe(152);
    expect(decoded.elapsedTimeSec).toBe(1845);
    expect(decoded.remainingTimeSec).toBe(300);
  });

  it('omits Instantaneous Speed when More Data bit 0 is set to 1', () => {
    // flags = 0x0041 (More Data = 1, Instantaneous Power = 1)
    const decoded = decodeIndoorBikeData(bytes(0x41, 0x00, 0xc8, 0x00));
    expect(decoded.speedKmh).toBeUndefined();
    expect(decoded.speedMps).toBeUndefined();
    expect(decoded.instantPowerW).toBe(200);
  });

  it('decodes DIS 0x180A e-Motion v2.2.0 raw binary LE quirks and UTF-8 ASCII fallbacks', () => {
    const enc = new TextEncoder();
    expect(
      decodeDisCharacteristic(DIS_MANUFACTURER_NAME_CHAR_UUID, enc.encode('Inside Ride')),
    ).toEqual({ manufacturerName: 'Inside Ride' });
    expect(decodeDisCharacteristic(DIS_FIRMWARE_REV_CHAR_UUID, enc.encode('2.2.0'))).toEqual({
      fwRevision: '2.2.0',
    });
    // Raw 2B LE model 0x5248
    expect(decodeDisCharacteristic(DIS_MODEL_NUMBER_CHAR_UUID, bytes(0x48, 0x52))).toEqual({
      modelNumber: 0x5248,
      modelNumberText: '0x5248',
    });
    // ASCII model fallback
    expect(decodeDisCharacteristic(DIS_MODEL_NUMBER_CHAR_UUID, enc.encode('KICKR-5'))).toEqual({
      modelNumberText: 'KICKR-5',
    });
    // Raw 4B LE serial 0x12345678 = 305419896
    expect(
      decodeDisCharacteristic(DIS_SERIAL_NUMBER_CHAR_UUID, bytes(0x78, 0x56, 0x34, 0x12)),
    ).toEqual({
      serialNumber: 0x12345678,
      serialNumberText: '305419896',
    });
    // ASCII serial fallback
    expect(decodeDisCharacteristic(DIS_SERIAL_NUMBER_CHAR_UUID, enc.encode('987654321'))).toEqual({
      serialNumber: 987654321,
      serialNumberText: '987654321',
    });
    // Raw 1B HW rev = 3
    expect(decodeDisCharacteristic(DIS_HARDWARE_REV_CHAR_UUID, bytes(0x03))).toEqual({
      hwRevision: 3,
      hwRevisionText: '3',
    });
    // ASCII HW rev fallback
    expect(decodeDisCharacteristic(DIS_HARDWARE_REV_CHAR_UUID, enc.encode('REV-A1'))).toEqual({
      hwRevisionText: 'REV-A1',
    });
  });

  it('decodes CPS 0x2A63 4-byte, 10-byte with wheel revs, and optional preceding fields', () => {
    // 4-byte: flags=0x0000, power=215 W
    expect(decodeCyclingPowerMeasurement(bytes(0x00, 0x00, 0xd7, 0x00))).toEqual({
      flags: 0x0000,
      instantPowerW: 215,
    });
    // 10-byte: flags=0x0010 (wheel rev present), power=300 W (0x012C), revs=1024 (0x00000400), time=4096 (0x1000)
    expect(
      decodeCyclingPowerMeasurement(
        bytes(0x10, 0x00, 0x2c, 0x01, 0x00, 0x04, 0x00, 0x00, 0x00, 0x10),
      ),
    ).toEqual({
      flags: 0x0010,
      instantPowerW: 300,
      cumulativeWheelRevs: 1024,
      lastWheelEventTime2048: 4096,
    });
    // With bit 0 (pedal balance 1B) + bit 2 (accum torque 2B) + bit 4 (wheel rev 6B)
    expect(
      decodeCyclingPowerMeasurement(
        bytes(0x15, 0x00, 0xfa, 0x00, 0x64, 0x10, 0x00, 0x05, 0x00, 0x00, 0x00, 0x00, 0x08),
      ),
    ).toEqual({
      flags: 0x0015,
      instantPowerW: 250,
      pedalPowerBalancePct: 50,
      pedalPowerBalanceRef: 'unknown',
      cumulativeWheelRevs: 5,
      lastWheelEventTime2048: 2048,
    });
    expect(() => decodeCyclingPowerMeasurement(bytes(0x00, 0x00))).toThrow(RangeError);
  });

  it('Phase 10E: decodes Quarq / SRAM RED 0x2A63 balance, torque skip, wheel & crank revs, and truncations', () => {
    // Quarq-style power + crank revs only: flags=0x0020, power=235 W (0x00EB), crankRevs=1234 (0x04D2), lastTime=20480 (0x5000)
    expect(
      decodeCyclingPowerMeasurement(bytes(0x20, 0x00, 0xeb, 0x00, 0xd2, 0x04, 0x00, 0x50)),
    ).toEqual({
      flags: 0x0020,
      instantPowerW: 235,
      cumulativeCrankRevs: 1234,
      lastCrankEventTime1024: 20480,
    });

    // Balance (left ref, 49.5% -> 99 = 0x63) + power only: flags=0x0003
    expect(decodeCyclingPowerMeasurement(bytes(0x03, 0x00, 0xc8, 0x00, 0x63))).toEqual({
      flags: 0x0003,
      instantPowerW: 200,
      pedalPowerBalancePct: 49.5,
      pedalPowerBalanceRef: 'left',
    });

    // Negative sint16 power + balance (left) + torque (2B skipped) + wheel (6B) + crank (4B): flags=0x0037
    expect(
      decodeCyclingPowerMeasurement(
        bytes(
          0x37, 0x00, // flags
          0xfe, 0xff, // power = -2 W
          0x66, // balance = 102 * 0.5 = 51.0% (left)
          0xaa, 0xbb, // accum torque (skipped)
          0x01, 0x00, 0x00, 0x00, 0x00, 0x04, // wheel revs=1, time=1024
          0xff, 0xff, 0x80, 0x02, // crank revs=65535, time=640
        ),
      ),
    ).toEqual({
      flags: 0x0037,
      instantPowerW: -2,
      pedalPowerBalancePct: 51,
      pedalPowerBalanceRef: 'left',
      cumulativeWheelRevs: 1,
      lastWheelEventTime2048: 1024,
      cumulativeCrankRevs: 65535,
      lastCrankEventTime1024: 640,
    });

    // Truncated optional fields fail safely without reading past buffer bounds
    expect(decodeCyclingPowerMeasurement(bytes(0x01, 0x00, 0x64, 0x00))).toEqual({
      flags: 0x0001,
      instantPowerW: 100,
    });
    expect(decodeCyclingPowerMeasurement(bytes(0x24, 0x00, 0x64, 0x00, 0x01))).toEqual({
      flags: 0x0024,
      instantPowerW: 100,
    });
    expect(decodeCyclingPowerMeasurement(bytes(0x20, 0x00, 0x64, 0x00, 0x01, 0x00))).toEqual({
      flags: 0x0020,
      instantPowerW: 100,
    });
  });

  it('Phase 10E: computes rollover-safe crank cadence, coast timeout, spike rejection & battery level', () => {
    // First packet initializes baseline with no bogus RPM spike
    const r0 = computeCadenceFromCrankRevs(null, 100, 1000, 10_000);
    expect(r0.cadenceRpm).toBeNull();

    // Steady 90 rpm: 1 rev in 683 ticks (60 * 1024 / 683 = 89.956 -> 90)
    const r1 = computeCadenceFromCrankRevs(r0.state, 101, 1683, 10_667);
    expect(r1.cadenceRpm).toBe(90);

    // Zero delta before 3 s retains previous valid cadence
    const rHold = computeCadenceFromCrankRevs(r1.state, 101, 1683, 13_000);
    expect(rHold.cadenceRpm).toBe(90);

    // Zero delta at/after 3 s drops cleanly to 0 (coasting)
    const rCoast = computeCadenceFromCrankRevs(rHold.state, 101, 1683, 13_700);
    expect(rCoast.cadenceRpm).toBe(0);

    // uint16 rollover on both crank revs (65535 -> 1 = 2 revs) and time (65000 -> 830 = 1366 ticks -> ~90 rpm)
    const rWrapBase = computeCadenceFromCrankRevs(null, 65535, 65000, 20_000);
    const rWrap = computeCadenceFromCrankRevs(rWrapBase.state, 1, 830, 21_334);
    expect(rWrap.cadenceRpm).toBe(90);

    // Implausible spike (> 250 rpm) is ignored and retains prior valid cadence
    const rSpike = computeCadenceFromCrankRevs(r1.state, 105, 1783, 10_800);
    expect(rSpike.cadenceRpm).toBe(90);
    expect(rSpike.state.prevRevs).toBe(105);

    // Battery level decode
    expect(decodeBatteryLevel(bytes(87))).toBe(87);
    expect(decodeBatteryLevel(bytes(150))).toBe(100);
    expect(() => decodeBatteryLevel(bytes())).toThrow(RangeError);

    // Deterministic power meter display ID
    expect(formatPowerMeterDeviceId('dev-a', { serialNumber: 40894 })).toBe(40894);
    expect(formatPowerMeterDeviceId('dev-a', { serialNumber: 0 })).toBe(
      formatPowerMeterDeviceId('dev-a', null),
    );
    expect(formatPowerMeterDeviceId('dev-a')).toBeGreaterThan(0);
    expect(formatPowerMeterDeviceId('dev-a')).toBeLessThanOrEqual(0xffff);
    expect(formatPowerMeterDeviceId('dev-a')).not.toBe(formatPowerMeterDeviceId('dev-b'));

    // Real DIS serial vs synthetic FNV-1a BLE hash detection
    expect(hasRealPowerMeterSerial({ serialNumber: 40894 })).toBe(true);
    expect(hasRealPowerMeterSerial({ serialNumber: 40894.5 })).toBe(false);
    expect(hasRealPowerMeterSerial({ serialNumber: 0 })).toBe(false);
    expect(hasRealPowerMeterSerial({ serialNumber: 0xffff })).toBe(false);
    expect(hasRealPowerMeterSerial({ serialNumber: 0x10000 })).toBe(false);
    expect(hasRealPowerMeterSerial({ serialNumber: 65537 })).toBe(false);
    expect(hasRealPowerMeterSerial(null)).toBe(false);
    expect(hasRealPowerMeterSerial(undefined)).toBe(false);
  });

  it('formats hex bytes and short UUIDs cleanly', () => {
    expect(formatHexBytes(bytes(0x60, 0x00, 0x10, 0x0e, 0x32, 0x00, 0xfa, 0x00))).toBe(
      '60 00 10 0E 32 00 FA 00',
    );
    expect(formatShortUuid(0x2ad2)).toBe('0x2AD2');
    expect(formatShortUuid('00002ad2-0000-1000-8000-00805f9b34fb')).toBe('0x2AD2');
    expect(formatShortUuid('00001530-6972-4d30-a1b2-496e73696465')).toBe(
      '00001530-6972-4d30-a1b2-496e73696465',
    );
  });

  it('Phase 10C: decodes 0x2ACC bit 15, encodes Op 0x13, decodes 7B response & Op 0x14 status', () => {
    // Target features 0x0000E00C (bits 2, 3, 13, 14, 15) -> LE 0C E0 00 00
    const feat = decodeFtmsFeatures(bytes(0x80, 0x40, 0x00, 0x00, 0x0c, 0xe0, 0x00, 0x00));
    expect(feat.targetFeaturesRaw).toBe(0x0000e00c);
    expect(feat.spinDownSupported).toBe(true);
    expect(feat.wheelCircumferenceSupported).toBe(true);

    // Op 0x13 Start / Ignore
    expect(encodeSpinDownControl('start')).toEqual(
      bytes(FTMS_CP_OP.SPIN_DOWN_CONTROL, FTMS_SPIN_DOWN_CTRL.START),
    );
    expect(encodeSpinDownControl('ignore')).toEqual(
      bytes(FTMS_CP_OP.SPIN_DOWN_CONTROL, FTMS_SPIN_DOWN_CTRL.IGNORE),
    );
    expect(() => encodeSpinDownControl('invalid' as 'start')).toThrow(RangeError);

    // 7-byte success response: 3845 = 0x0F05 (38.45 km/h), 4205 = 0x106D (42.05 km/h)
    const rsp7 = decodeFtmsControlResponse(bytes(0x80, 0x13, 0x01, 0x05, 0x0f, 0x6d, 0x10));
    expect(rsp7).toEqual({
      requestOpCode: 0x13,
      resultCode: FTMS_RESULT.SUCCESS,
      resultLabel: 'Success',
      success: true,
      targetSpeedLowKmh: 38.45,
      targetSpeedHighKmh: 42.05,
    });

    // 3-byte Ignore success response has no target window
    const rsp3 = decodeFtmsControlResponse(bytes(0x80, 0x13, 0x01));
    expect(rsp3.success).toBe(true);
    expect(rsp3.targetSpeedLowKmh).toBeUndefined();
    expect(rsp3.targetSpeedHighKmh).toBeUndefined();

    // 0x2ADA Op 0x14 Spin-Down Status
    expect(
      decodeFtmsStatus(bytes(FTMS_STATUS_OP.SPIN_DOWN_STATUS, FTMS_SPIN_DOWN_STATUS.REQUESTED)),
    ).toEqual({ kind: 'spin_down_status', opCode: 0x14, status: 'requested', rawStatus: 0x01 });
    expect(
      decodeFtmsStatus(bytes(FTMS_STATUS_OP.SPIN_DOWN_STATUS, FTMS_SPIN_DOWN_STATUS.SUCCESS)),
    ).toEqual({ kind: 'spin_down_status', opCode: 0x14, status: 'success', rawStatus: 0x02 });
    expect(
      decodeFtmsStatus(bytes(FTMS_STATUS_OP.SPIN_DOWN_STATUS, FTMS_SPIN_DOWN_STATUS.ERROR)),
    ).toEqual({ kind: 'spin_down_status', opCode: 0x14, status: 'error', rawStatus: 0x03 });
    expect(
      decodeFtmsStatus(
        bytes(FTMS_STATUS_OP.SPIN_DOWN_STATUS, FTMS_SPIN_DOWN_STATUS.STOP_PEDALING),
      ),
    ).toEqual({ kind: 'spin_down_status', opCode: 0x14, status: 'stop_pedaling', rawStatus: 0x04 });
    expect(decodeFtmsStatus(bytes(0x14, 0x99))).toEqual({
      kind: 'spin_down_status',
      opCode: 0x14,
      status: 'unknown',
      rawStatus: 0x99,
    });
    expect(() => decodeFtmsStatus(bytes(0x14))).toThrow(RangeError);
  });
});
