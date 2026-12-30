import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAG_OFF_TARGET_MS,
  DEFAULT_MAG_ON_TARGET_MS,
} from '../components/SpinDownCalibrationCard';
import { decodeAntPacketForLog } from './antRecorder';
import {
  AntPage,
  DeviceType,
  IrtCalibrationMode,
  IrtCommand,
  decodeFecCalibrationProgress,
  decodeFecCalibrationResponse,
  decodeFecCalibrationTemp,
  deriveSpinDownUiStage,
  encodeFecCalibrationRequest,
  encodeIrtCalibrationCommand,
} from './irtProtocol';

describe('FE-C Page 0x01 & IRT Page 0xF0:0x68 Spin-Down encoders', () => {
  it('encodes Standard FE-C 0x01 Spin-Down Request golden vector', () => {
    expect(AntPage.CALIBRATION_REQUEST_RESPONSE).toBe(0x01);
    expect(Array.from(encodeFecCalibrationRequest())).toEqual([
      0x01, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    ]);
    expect(Array.from(encodeFecCalibrationRequest({ spinDown: true, zeroOffset: false }))).toEqual([
      0x01, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    ]);
  });

  it('encodes Zero-Offset-Only 0x01 Request golden vector and combined flags', () => {
    expect(Array.from(encodeFecCalibrationRequest({ spinDown: false, zeroOffset: true }))).toEqual([
      0x01, 0x40, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    ]);
    expect(Array.from(encodeFecCalibrationRequest({ spinDown: true, zeroOffset: true }))).toEqual([
      0x01, 0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    ]);
    expect(Array.from(encodeFecCalibrationRequest({ spinDown: false, zeroOffset: false }))).toEqual([
      0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    ]);
  });

  it('encodes IRT Page 0xF0:0x68 vendor calibration commands (Mag-OFF, Mag-ON, skip_warmup, Abort)', () => {
    expect(IrtCommand.CALIBRATION).toBe(0x68);
    expect(IrtCalibrationMode.ABORT).toBe(0x00);
    expect(IrtCalibrationMode.MAG_OFF_FRR).toBe(0x01);
    expect(IrtCalibrationMode.MAG_ON_KGAP).toBe(0x02);

    // Mag-OFF F_rr with strict warmup (skip_warmup=0) and bench override (skip_warmup=1)
    expect(Array.from(encodeIrtCalibrationCommand(IrtCalibrationMode.MAG_OFF_FRR))).toEqual([
      0xf0, 0x68, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00,
    ]);
    expect(
      Array.from(encodeIrtCalibrationCommand(IrtCalibrationMode.MAG_OFF_FRR, { skipWarmup: true })),
    ).toEqual([0xf0, 0x68, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00]);

    // Mag-ON k_gap golden vector (skip_warmup=1) and strict warmup (skip_warmup=0)
    expect(
      Array.from(encodeIrtCalibrationCommand(IrtCalibrationMode.MAG_ON_KGAP, { skipWarmup: true })),
    ).toEqual([0xf0, 0x68, 0x02, 0x01, 0x00, 0x00, 0x00, 0x00]);
    expect(
      Array.from(encodeIrtCalibrationCommand(IrtCalibrationMode.MAG_ON_KGAP, { skipWarmup: false })),
    ).toEqual([0xf0, 0x68, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00]);

    // Abort golden vector (always clears flags byte to 0x00)
    expect(Array.from(encodeIrtCalibrationCommand(IrtCalibrationMode.ABORT))).toEqual([
      0xf0, 0x68, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    ]);
    expect(
      Array.from(encodeIrtCalibrationCommand(IrtCalibrationMode.ABORT, { skipWarmup: true })),
    ).toEqual([0xf0, 0x68, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);

    // Reject invalid mode values
    expect(() => encodeIrtCalibrationCommand(0x03 as never)).toThrow(RangeError);
  });
});

describe('FE-C Page 0x02 Calibration In Progress decoder', () => {
  it('decodes Mag-OFF WARMUP, ACCEL, and COAST golden vectors (5720 ms, 11.18 m/s, 20.0 °C)', () => {
    expect(AntPage.CALIBRATION_IN_PROGRESS).toBe(0x02);

    const warmup = decodeFecCalibrationProgress([0x02, 0x80, 0x10, 0x5a, 0xac, 0x2b, 0x58, 0x16]);
    expect(warmup).toEqual({
      zeroOffsetPending: false,
      spinDownPending: true,
      temperatureCondition: 'too_low',
      speedCondition: 'not_applicable',
      temperatureC: 20.0,
      targetSpeedMps: 11.18,
      targetSpinDownTimeMs: 5720,
    });

    const accel = decodeFecCalibrationProgress([0x02, 0x80, 0x60, 0x5a, 0xac, 0x2b, 0x58, 0x16]);
    expect(accel).toEqual({
      zeroOffsetPending: false,
      spinDownPending: true,
      temperatureCondition: 'ok',
      speedCondition: 'too_low',
      temperatureC: 20.0,
      targetSpeedMps: 11.18,
      targetSpinDownTimeMs: 5720,
    });

    const coast = decodeFecCalibrationProgress([0x02, 0x80, 0xa0, 0x5a, 0xac, 0x2b, 0x58, 0x16]);
    expect(coast).toEqual({
      zeroOffsetPending: false,
      spinDownPending: true,
      temperatureCondition: 'ok',
      speedCondition: 'ok',
      temperatureC: 20.0,
      targetSpeedMps: 11.18,
      targetSpinDownTimeMs: 5720,
    });
  });

  it('decodes Phase 16 v2.6.0 Mag-OFF (4250 ms, 11.18 m/s) and Mag-ON (1140 / 1380 ms, 12.07 m/s) vectors', () => {
    expect(DEFAULT_MAG_OFF_TARGET_MS).toBe(4250);
    expect(DEFAULT_MAG_ON_TARGET_MS).toBe(1140);

    // Mag-OFF v2.6.0: 11180 mm/s (0x2BAC -> AC 2B), 4250 ms (0x109A -> 9A 10)
    const magOffCoast = decodeFecCalibrationProgress([
      0x02, 0x80, 0xa0, 0x5a, 0xac, 0x2b, 0x9a, 0x10,
    ]);
    expect(magOffCoast).toEqual({
      zeroOffsetPending: false,
      spinDownPending: true,
      temperatureCondition: 'ok',
      speedCondition: 'ok',
      temperatureC: 20.0,
      targetSpeedMps: 11.18,
      targetSpinDownTimeMs: 4250,
    });

    // Mag-ON Large v2.6.0: 12070 mm/s (0x2F26 -> 26 2F), 1140 ms (0x0474 -> 74 04)
    const magOnLargeAccel = decodeFecCalibrationProgress([
      0x02, 0x80, 0x60, 0x5a, 0x26, 0x2f, 0x74, 0x04,
    ]);
    expect(magOnLargeAccel).toEqual({
      zeroOffsetPending: false,
      spinDownPending: true,
      temperatureCondition: 'ok',
      speedCondition: 'too_low',
      temperatureC: 20.0,
      targetSpeedMps: 12.07,
      targetSpinDownTimeMs: 1140,
    });

    // Mag-ON Small v2.6.0 provisional: 12070 mm/s (0x2F26 -> 26 2F), 1380 ms (0x0564 -> 64 05)
    const magOnSmallCoast = decodeFecCalibrationProgress([
      0x02, 0x80, 0xa0, 0x5a, 0x26, 0x2f, 0x64, 0x05,
    ]);
    expect(magOnSmallCoast).toEqual({
      zeroOffsetPending: false,
      spinDownPending: true,
      temperatureCondition: 'ok',
      speedCondition: 'ok',
      temperatureC: 20.0,
      targetSpeedMps: 12.07,
      targetSpinDownTimeMs: 1380,
    });

    // Mag-ON Small Phase 13C / v2.9.1: 12070 mm/s (0x2F26 -> 26 2F), 1630 ms (0x065E -> 5E 06)
    const magOnSmallFinalCoast = decodeFecCalibrationProgress([
      0x02, 0x80, 0xa0, 0x5a, 0x26, 0x2f, 0x5e, 0x06,
    ]);
    expect(magOnSmallFinalCoast).toEqual({
      zeroOffsetPending: false,
      spinDownPending: true,
      temperatureCondition: 'ok',
      speedCondition: 'ok',
      temperatureC: 20.0,
      targetSpeedMps: 12.07,
      targetSpinDownTimeMs: 1630,
    });

    // Mag-ON Small v2.9.2 refit: 12070 mm/s (0x2F26 -> 26 2F), 1670 ms (0x0686 -> 86 06)
    const magOnSmallV292Coast = decodeFecCalibrationProgress([
      0x02, 0x80, 0xa0, 0x5a, 0x26, 0x2f, 0x86, 0x06,
    ]);
    expect(magOnSmallV292Coast).toEqual({
      zeroOffsetPending: false,
      spinDownPending: true,
      temperatureCondition: 'ok',
      speedCondition: 'ok',
      temperatureC: 20.0,
      targetSpeedMps: 12.07,
      targetSpinDownTimeMs: 1670,
    });
  });

  it('decodes legacy Mag-ON WARMUP, ACCEL, and COAST vectors (1830 ms target spin-down, v2.1.1–v2.5.1)', () => {
    const warmup = decodeFecCalibrationProgress([0x02, 0x80, 0x10, 0x5a, 0xac, 0x2b, 0x26, 0x07]);
    expect(warmup.targetSpinDownTimeMs).toBe(1830);
    expect(warmup.temperatureCondition).toBe('too_low');

    const accel = decodeFecCalibrationProgress([0x02, 0x80, 0x60, 0x5a, 0xac, 0x2b, 0x26, 0x07]);
    expect(accel.targetSpinDownTimeMs).toBe(1830);
    expect(accel.speedCondition).toBe('too_low');

    const coast = decodeFecCalibrationProgress([0x02, 0x80, 0xa0, 0x5a, 0xac, 0x2b, 0x26, 0x07]);
    expect(coast.targetSpinDownTimeMs).toBe(1830);
    expect(coast.temperatureCondition).toBe('ok');
    expect(coast.speedCondition).toBe('ok');
  });

  it('decodes 0xFF and 0xFFFF invalid sentinels as undefined', () => {
    const invalid = decodeFecCalibrationProgress([0x02, 0xc0, 0xf0, 0xff, 0xff, 0xff, 0xff, 0xff]);
    expect(invalid).toEqual({
      zeroOffsetPending: true,
      spinDownPending: true,
      temperatureCondition: 'reserved',
      speedCondition: 'reserved',
      temperatureC: undefined,
      targetSpeedMps: undefined,
      targetSpinDownTimeMs: undefined,
    });
  });

  it('throws on short or mismatched page payload', () => {
    expect(() => decodeFecCalibrationProgress([0x02, 0x80, 0x60])).toThrow();
    expect(() =>
      decodeFecCalibrationProgress([0x01, 0x80, 0x60, 0x5a, 0xac, 0x2b, 0x58, 0x16]),
    ).toThrow();
  });
});

describe('FE-C Page 0x01 Calibration Response decoder & temperature bounds', () => {
  it('decodes Page 0x01 Pass golden vector (5720 ms, 20.0 °C)', () => {
    const pass = decodeFecCalibrationResponse([0x01, 0x80, 0xff, 0x5a, 0xff, 0xff, 0x58, 0x16]);
    expect(pass).toEqual({
      zeroOffsetSuccess: false,
      spinDownSuccess: true,
      temperatureC: 20.0,
      zeroOffset: undefined,
      spinDownTimeMs: 5720,
    });
  });

  it('decodes Page 0x01 Fail / Abort / Zero-Offset Reject golden vector', () => {
    const fail = decodeFecCalibrationResponse([0x01, 0x00, 0xff, 0x5a, 0xff, 0xff, 0xff, 0xff]);
    expect(fail).toEqual({
      zeroOffsetSuccess: false,
      spinDownSuccess: false,
      temperatureC: 20.0,
      zeroOffset: undefined,
      spinDownTimeMs: undefined,
    });
  });

  it('decodes invalid 0xFF temp and valid non-0xFFFF zeroOffset', () => {
    const res = decodeFecCalibrationResponse([0x01, 0xc0, 0xff, 0xff, 0x34, 0x12, 0x26, 0x07]);
    expect(res).toEqual({
      zeroOffsetSuccess: true,
      spinDownSuccess: true,
      temperatureC: undefined,
      zeroOffset: 0x1234,
      spinDownTimeMs: 1830,
    });
  });

  it('decodes ambient temperature bounds (-25.0 °C to +102.0 °C in 0.5 °C steps, 0xFF invalid)', () => {
    expect(decodeFecCalibrationTemp(0x00)).toBe(-25.0);
    expect(decodeFecCalibrationTemp(0x32)).toBe(0.0);
    expect(decodeFecCalibrationTemp(0x5a)).toBe(20.0);
    expect(decodeFecCalibrationTemp(0x5b)).toBe(20.5);
    expect(decodeFecCalibrationTemp(0xfe)).toBe(102.0);
    expect(decodeFecCalibrationTemp(0xff)).toBeUndefined();
  });

  it('throws on short or mismatched page payload', () => {
    expect(() => decodeFecCalibrationResponse([0x01, 0x80])).toThrow();
    expect(() =>
      decodeFecCalibrationResponse([0x02, 0x80, 0xff, 0x5a, 0xff, 0xff, 0x58, 0x16]),
    ).toThrow();
  });
});

describe('deriveSpinDownUiStage state transitions', () => {
  const warmupProgress = decodeFecCalibrationProgress([
    0x02, 0x80, 0x10, 0x5a, 0xac, 0x2b, 0x58, 0x16,
  ]);
  const accelProgress = decodeFecCalibrationProgress([
    0x02, 0x80, 0x60, 0x5a, 0xac, 0x2b, 0x58, 0x16,
  ]);
  const coastProgress = decodeFecCalibrationProgress([
    0x02, 0x80, 0xa0, 0x5a, 0xac, 0x2b, 0x58, 0x16,
  ]);
  const passResponse = decodeFecCalibrationResponse([
    0x01, 0x80, 0xff, 0x5a, 0xff, 0xff, 0x58, 0x16,
  ]);
  const failResponse = decodeFecCalibrationResponse([
    0x01, 0x00, 0xff, 0x5a, 0xff, 0xff, 0xff, 0xff,
  ]);

  it('walks through idle -> starting -> warmup -> accel -> coast -> passed', () => {
    expect(deriveSpinDownUiStage({ requested: false, progress: null, response: null })).toBe(
      'idle',
    );
    expect(deriveSpinDownUiStage({ requested: true, progress: null, response: null })).toBe(
      'starting',
    );
    expect(
      deriveSpinDownUiStage({ requested: true, progress: warmupProgress, response: null }),
    ).toBe('warmup');
    expect(
      deriveSpinDownUiStage({ requested: true, progress: accelProgress, response: null }),
    ).toBe('accel');
    expect(
      deriveSpinDownUiStage({ requested: true, progress: coastProgress, response: null }),
    ).toBe('coast');
    expect(
      deriveSpinDownUiStage({ requested: false, progress: coastProgress, response: passResponse }),
    ).toBe('passed');
  });

  it('transitions to failed on Page 0x01 failure response from any active stage', () => {
    expect(
      deriveSpinDownUiStage({ requested: true, progress: accelProgress, response: failResponse }),
    ).toBe('failed');
    expect(
      deriveSpinDownUiStage({ requested: false, progress: null, response: failResponse }),
    ).toBe('failed');
  });

  it('tracks externally initiated calibration via Page 0x02 even when requested is false', () => {
    expect(
      deriveSpinDownUiStage({ requested: false, progress: warmupProgress, response: null }),
    ).toBe('warmup');
    expect(
      deriveSpinDownUiStage({ requested: false, progress: coastProgress, response: null }),
    ).toBe('coast');
  });

  it('ignores non-spindown Page 0x02 packets (spinDownPending=false)', () => {
    const nonSpinDown = decodeFecCalibrationProgress([
      0x02, 0x40, 0x60, 0x5a, 0xff, 0xff, 0xff, 0xff,
    ]);
    expect(
      deriveSpinDownUiStage({ requested: false, progress: nonSpinDown, response: null }),
    ).toBe('idle');
    expect(
      deriveSpinDownUiStage({ requested: true, progress: nonSpinDown, response: null }),
    ).toBe('starting');
  });
});

describe('antRecorder Page 0x01 & 0x02 packet log decoding', () => {
  it('decodes FE-C Page 0x02 and Page 0x01 RX packets for JSONL logs', () => {
    const p2 = decodeAntPacketForLog(
      new Uint8Array([0x02, 0x80, 0x60, 0x5a, 0xac, 0x2b, 0x58, 0x16]),
      DeviceType.FEC,
      'trainer',
    );
    expect(p2).toEqual({
      zeroOffsetPending: false,
      spinDownPending: true,
      temperatureCondition: 'ok',
      speedCondition: 'too_low',
      temperatureC: 20.0,
      targetSpeedMps: 11.18,
      targetSpinDownTimeMs: 5720,
    });

    const p1 = decodeAntPacketForLog(
      new Uint8Array([0x01, 0x80, 0xff, 0x5a, 0xff, 0xff, 0x58, 0x16]),
      DeviceType.FEC,
      'trainer',
    );
    expect(p1).toEqual({
      zeroOffsetSuccess: false,
      spinDownSuccess: true,
      temperatureC: 20.0,
      spinDownTimeMs: 5720,
    });
  });
});
