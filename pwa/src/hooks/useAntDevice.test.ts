import { describe, expect, it, vi } from 'vitest';
import {
  CALIBRATION_WARMUP_DECAY_PER_SEC,
  CALIBRATION_WARMUP_TICKS,
  DEVICE_RX_TIMEOUT_MS,
  advanceWarmupTracker,
  assertCanWriteAntChannels,
  assertCanWriteBleCps,
  assertCanWriteServoOffset,
  assertCanWriteWindResistance,
  buildMagOffSpinDownPayload,
  buildMoveServoPayloads,
  buildRollerPowerMeterPairingOpts,
  createInitialWarmupTrackerState,
  evaluateConnectionState,
  executeAntWriteAntChannels,
  executeAntWriteBleCps,
  formatBackupRestoreStatus,
  getPostSpinDownRefreshPage,
  inferSpinDownModeFromProgress,
  isExpectedSleepDisconnectError,
  mergeBikePowerTelemetry,
  planSettingsBackupRestore,
  resolveAutoConnectPowerMeterId,
  shouldAutoRequestSimulationPages,
  shouldRefreshSettingsAfterSpinDown,
} from './useAntDevice';
import {
  AntPage,
  IrtCalibrationMode,
  IrtCommand,
  decodeFecCalibrationProgress,
  decodeFecCalibrationResponse,
} from '../ant/irtProtocol';

describe('evaluateConnectionState', () => {
  it('returns disconnected when there is no active device', () => {
    expect(
      evaluateConnectionState({
        hasActiveDevice: false,
        connectedAtMs: null,
        lastRxMs: null,
        channelClosed: false,
        nowMs: 10_000,
      }),
    ).toBe('disconnected');
  });

  it('returns searching right after opening a channel before the first packet arrives', () => {
    expect(
      evaluateConnectionState({
        hasActiveDevice: true,
        connectedAtMs: 10_000,
        lastRxMs: null,
        channelClosed: false,
        nowMs: 10_000 + DEVICE_RX_TIMEOUT_MS - 1,
      }),
    ).toBe('searching');
  });

  it('transitions from searching to lost when no initial packet arrives before timeout', () => {
    expect(
      evaluateConnectionState({
        hasActiveDevice: true,
        connectedAtMs: 10_000,
        lastRxMs: null,
        channelClosed: false,
        nowMs: 10_000 + DEVICE_RX_TIMEOUT_MS,
      }),
    ).toBe('lost');
  });

  it('returns connected while RX packets are recent', () => {
    expect(
      evaluateConnectionState({
        hasActiveDevice: true,
        connectedAtMs: 1_000,
        lastRxMs: 20_000,
        channelClosed: false,
        nowMs: 20_000 + DEVICE_RX_TIMEOUT_MS - 1,
      }),
    ).toBe('connected');
  });

  it('returns lost once no RX packets have arrived for DEVICE_RX_TIMEOUT_MS', () => {
    expect(
      evaluateConnectionState({
        hasActiveDevice: true,
        connectedAtMs: 1_000,
        lastRxMs: 20_000,
        channelClosed: false,
        nowMs: 20_000 + DEVICE_RX_TIMEOUT_MS,
      }),
    ).toBe('lost');
  });

  it('returns lost immediately if the ANT+ channel closed', () => {
    expect(
      evaluateConnectionState({
        hasActiveDevice: true,
        connectedAtMs: 1_000,
        lastRxMs: 20_000,
        channelClosed: true,
        nowMs: 20_500,
      }),
    ).toBe('lost');
  });
});

describe('buildMoveServoPayloads', () => {
  it('sends only SET_SERVO when already in Basic (0) or Standard (1) mode', () => {
    for (const mode of [undefined, 0, 1]) {
      const steps = buildMoveServoPayloads(1200, mode);
      expect(steps).toHaveLength(1);
      expect(steps[0].payload[0]).toBe(AntPage.IRT_SPECIFIC);
      expect(steps[0].payload[1]).toBe(IrtCommand.SET_SERVO);
    }
  });

  it('prepends matching Basic Resistance (0x30) before SET_SERVO when exiting ERG (2) or Sim (3)', () => {
    // 1200 is halfway between 1600 (0%) and 800 (100%) => 50% (raw = 100)
    const ergSteps = buildMoveServoPayloads(1200, 2);
    expect(ergSteps).toHaveLength(2);
    expect(ergSteps[0].payload[0]).toBe(AntPage.BASIC_RESISTANCE);
    expect(ergSteps[0].payload[7]).toBe(100);
    expect(ergSteps[1].payload[0]).toBe(AntPage.IRT_SPECIFIC);
    expect(ergSteps[1].payload[1]).toBe(IrtCommand.SET_SERVO);

    // 2000 (Park) from Sim mode => 0% (raw = 0) then SET_SERVO 2000
    const simParkSteps = buildMoveServoPayloads(2000, 3);
    expect(simParkSteps).toHaveLength(2);
    expect(simParkSteps[0].payload[0]).toBe(AntPage.BASIC_RESISTANCE);
    expect(simParkSteps[0].payload[7]).toBe(0);
    expect(simParkSteps[1].payload[0]).toBe(AntPage.IRT_SPECIFIC);
    expect(simParkSteps[1].payload[1]).toBe(IrtCommand.SET_SERVO);
  });

  it('computes Basic Resistance exit % over 1600..800 for small magnet', () => {
    // 1200 is halfway between 1600 (0%) and 800 (100%) => 50% (raw = 100)
    const midSmall = buildMoveServoPayloads(1200, 2, 'small');
    expect(midSmall).toHaveLength(2);
    expect(midSmall[0].payload[0]).toBe(AntPage.BASIC_RESISTANCE);
    expect(midSmall[0].payload[7]).toBe(100);

    // 800 and below map to 100% (raw = 200) on small magnet
    expect(buildMoveServoPayloads(800, 2, 'small')[0].payload[7]).toBe(200);
    expect(buildMoveServoPayloads(750, 3, 'small')[0].payload[7]).toBe(200);
  });
});

describe('Spin-down calibration hook helpers', () => {
  it('uses standard FE-C Page 0x01 for Mag-OFF when skipWarmup is false and vendor 0xF0:0x68 when true', () => {
    const standard = buildMagOffSpinDownPayload(false);
    expect(Array.from(standard.payload)).toEqual([0x01, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);

    const bench = buildMagOffSpinDownPayload(true);
    expect(Array.from(bench.payload)).toEqual([
      AntPage.IRT_SPECIFIC,
      IrtCommand.CALIBRATION,
      IrtCalibrationMode.MAG_OFF_FRR,
      0x01,
      0x00,
      0x00,
      0x00,
      0x00,
    ]);
  });

  it('triggers Page 0xF2 refresh only after Mag-OFF pass (not on fail or Mag-ON pass)', () => {
    const pass = decodeFecCalibrationResponse([0x01, 0x80, 0xff, 0x5a, 0xff, 0xff, 0x58, 0x16]);
    const fail = decodeFecCalibrationResponse([0x01, 0x00, 0xff, 0x5a, 0xff, 0xff, 0xff, 0xff]);
    const magOffProg = decodeFecCalibrationProgress([
      0x02, 0x80, 0xa0, 0x5a, 0xac, 0x2b, 0x58, 0x16,
    ]);
    const magOnProg = decodeFecCalibrationProgress([
      0x02, 0x80, 0xa0, 0x5a, 0xac, 0x2b, 0x26, 0x07,
    ]);

    expect(shouldRefreshSettingsAfterSpinDown(pass, 'mag_off', magOffProg)).toBe(true);
    expect(shouldRefreshSettingsAfterSpinDown(fail, 'mag_off', magOffProg)).toBe(false);
    expect(shouldRefreshSettingsAfterSpinDown(pass, 'mag_on', magOnProg)).toBe(false);
    expect(shouldRefreshSettingsAfterSpinDown(pass, null, magOffProg)).toBe(true);
    expect(shouldRefreshSettingsAfterSpinDown(pass, null, magOnProg)).toBe(false);
  });

  it('selects post-spindown refresh page 0xF2 for Mag-OFF pass, 0xF5 for Mag-ON pass, and null on failure', () => {
    const pass = decodeFecCalibrationResponse([0x01, 0x80, 0xff, 0x5a, 0xff, 0xff, 0x58, 0x16]);
    const fail = decodeFecCalibrationResponse([0x01, 0x00, 0xff, 0x5a, 0xff, 0xff, 0xff, 0xff]);
    const magOffProg = decodeFecCalibrationProgress([
      0x02, 0x80, 0xa0, 0x5a, 0xac, 0x2b, 0x58, 0x16,
    ]); // 5720 ms
    const magOnV211Prog = decodeFecCalibrationProgress([
      0x02, 0x80, 0xa0, 0x5a, 0xac, 0x2b, 0x26, 0x07,
    ]); // 1830 ms
    const magOnV210Prog = decodeFecCalibrationProgress([
      0x02, 0x80, 0xa0, 0x5a, 0xac, 0x2b, 0x38, 0x09,
    ]); // 2360 ms

    const magOffV260Prog = decodeFecCalibrationProgress([
      0x02, 0x80, 0xa0, 0x5a, 0xac, 0x2b, 0x9a, 0x10,
    ]); // 4250 ms (v2.6.0)
    const magOnV260LargeProg = decodeFecCalibrationProgress([
      0x02, 0x80, 0xa0, 0x5a, 0x26, 0x2f, 0x74, 0x04,
    ]); // 1140 ms (v2.6.0 Large)
    const magOnV260SmallProg = decodeFecCalibrationProgress([
      0x02, 0x80, 0xa0, 0x5a, 0x26, 0x2f, 0x64, 0x05,
    ]); // 1380 ms (v2.6.0 provisional Small)
    const magOn13cSmallProg = decodeFecCalibrationProgress([
      0x02, 0x80, 0xa0, 0x5a, 0x26, 0x2f, 0x5e, 0x06,
    ]); // 1630 ms (Phase 13C / v2.9.1 Small)
    const magOnV292SmallProg = decodeFecCalibrationProgress([
      0x02, 0x80, 0xa0, 0x5a, 0x26, 0x2f, 0x86, 0x06,
    ]); // 1670 ms (v2.9.2 Small)

    expect(getPostSpinDownRefreshPage(pass, 'mag_off', magOffProg)).toBe(AntPage.IRT_SETTINGS);
    expect(getPostSpinDownRefreshPage(pass, 'mag_on', magOnV211Prog)).toBe(AntPage.IRT_MAG_CAL);
    expect(getPostSpinDownRefreshPage(pass, null, magOnV260LargeProg)).toBe(AntPage.IRT_MAG_CAL);
    expect(getPostSpinDownRefreshPage(pass, null, magOnV260SmallProg)).toBe(AntPage.IRT_MAG_CAL);
    expect(getPostSpinDownRefreshPage(pass, null, magOn13cSmallProg)).toBe(AntPage.IRT_MAG_CAL);
    expect(getPostSpinDownRefreshPage(pass, null, magOnV292SmallProg)).toBe(AntPage.IRT_MAG_CAL);
    expect(getPostSpinDownRefreshPage(pass, null, magOnV211Prog)).toBe(AntPage.IRT_MAG_CAL);
    expect(getPostSpinDownRefreshPage(pass, null, magOnV210Prog)).toBe(AntPage.IRT_MAG_CAL);
    expect(getPostSpinDownRefreshPage(pass, null, magOffV260Prog)).toBe(AntPage.IRT_SETTINGS);
    expect(getPostSpinDownRefreshPage(pass, null, magOffProg)).toBe(AntPage.IRT_SETTINGS);
    expect(getPostSpinDownRefreshPage(pass, null, null)).toBe(AntPage.IRT_SETTINGS);
    expect(getPostSpinDownRefreshPage(fail, 'mag_off', magOffProg)).toBeNull();
    expect(getPostSpinDownRefreshPage(fail, 'mag_on', magOnV211Prog)).toBeNull();
  });

  it('infers Mag-ON vs Mag-OFF mode from Page 0x02 targetSpinDownTimeMs (< 3000 ms => mag_on)', () => {
    const magOnV260Large = decodeFecCalibrationProgress([0x02, 0x80, 0x60, 0x5a, 0x26, 0x2f, 0x74, 0x04]); // 1140 ms (v2.6.0 Large)
    const magOnV260Small = decodeFecCalibrationProgress([0x02, 0x80, 0x60, 0x5a, 0x26, 0x2f, 0x64, 0x05]); // 1380 ms (v2.6.0 provisional Small)
    const magOn13cSmall = decodeFecCalibrationProgress([0x02, 0x80, 0x60, 0x5a, 0x26, 0x2f, 0x5e, 0x06]); // 1630 ms (Phase 13C / v2.9.1 Small)
    const magOnV292Small = decodeFecCalibrationProgress([0x02, 0x80, 0x60, 0x5a, 0x26, 0x2f, 0x86, 0x06]); // 1670 ms (v2.9.2 Small)
    const magOnV211Large = decodeFecCalibrationProgress([0x02, 0x80, 0x60, 0x5a, 0xac, 0x2b, 0x26, 0x07]); // 1830 ms (v2.1.1–v2.5.1 Large)
    const magOnV250Small = decodeFecCalibrationProgress([0x02, 0x80, 0x60, 0x5a, 0xac, 0x2b, 0xb6, 0x08]); // 2230 ms (v2.5.x Small)
    const magOnV210 = decodeFecCalibrationProgress([0x02, 0x80, 0x60, 0x5a, 0xac, 0x2b, 0x38, 0x09]); // 2360 ms (v2.1.0)
    const boundaryMagOn = decodeFecCalibrationProgress([0x02, 0x80, 0x60, 0x5a, 0xac, 0x2b, 0xb7, 0x0b]); // 2999 ms
    const boundaryMagOff = decodeFecCalibrationProgress([0x02, 0x80, 0x60, 0x5a, 0xac, 0x2b, 0xb8, 0x0b]); // 3000 ms
    const magOffV260 = decodeFecCalibrationProgress([0x02, 0x80, 0x60, 0x5a, 0xac, 0x2b, 0x9a, 0x10]); // 4250 ms (v2.6.0)
    const magOffLegacy = decodeFecCalibrationProgress([0x02, 0x80, 0x60, 0x5a, 0xac, 0x2b, 0x58, 0x16]); // 5720 ms (<= v2.5.1)
    const unknown = decodeFecCalibrationProgress([0x02, 0x80, 0x60, 0x5a, 0xac, 0x2b, 0xff, 0xff]); // undefined

    expect(inferSpinDownModeFromProgress(magOnV260Large)).toBe('mag_on');
    expect(inferSpinDownModeFromProgress(magOnV260Small)).toBe('mag_on');
    expect(inferSpinDownModeFromProgress(magOn13cSmall)).toBe('mag_on');
    expect(inferSpinDownModeFromProgress(magOnV292Small)).toBe('mag_on');
    expect(inferSpinDownModeFromProgress(magOnV211Large)).toBe('mag_on');
    expect(inferSpinDownModeFromProgress(magOnV250Small)).toBe('mag_on');
    expect(inferSpinDownModeFromProgress(magOnV210)).toBe('mag_on');
    expect(inferSpinDownModeFromProgress(boundaryMagOn)).toBe('mag_on');
    expect(inferSpinDownModeFromProgress(boundaryMagOff)).toBe('mag_off');
    expect(inferSpinDownModeFromProgress(magOffV260)).toBe('mag_off');
    expect(inferSpinDownModeFromProgress(magOffLegacy)).toBe('mag_off');
    expect(inferSpinDownModeFromProgress(unknown)).toBe('mag_off');
  });
});

describe('buildRollerPowerMeterPairingOpts', () => {
  const current = {
    powerMeterId: 11111,
    adjustSeconds: 5,
    averageSeconds: 2,
    servoSmoothingSteps: 7,
    minAdjustSpeedMps: 45,
  };

  it('preserves existing 0xF3 tuning settings and defaults persist to true', () => {
    expect(buildRollerPowerMeterPairingOpts(current, 54321)).toEqual({
      powerMeterId: 54321,
      adjustSeconds: 5,
      averageSeconds: 2,
      servoSmoothingSteps: 7,
      minAdjustSpeedMps: 45,
      persist: true,
    });
  });

  it('supports unpair (0xFFFF), auto-pair (0), and explicit RAM-only writes', () => {
    expect(buildRollerPowerMeterPairingOpts(current, 0xffff, false)).toEqual({
      powerMeterId: 0xffff,
      adjustSeconds: 5,
      averageSeconds: 2,
      servoSmoothingSteps: 7,
      minAdjustSpeedMps: 45,
      persist: false,
    });
    expect(buildRollerPowerMeterPairingOpts(current, 0)).toEqual({
      powerMeterId: 0,
      adjustSeconds: 5,
      averageSeconds: 2,
      servoSmoothingSteps: 7,
      minAdjustSpeedMps: 45,
      persist: true,
    });
  });
});

describe('advanceWarmupTracker', () => {
  it('initializes baseline on first flywheel packet without adding historical ticks', () => {
    const s0 = createInitialWarmupTrackerState();
    const s1 = advanceWarmupTracker(s0, 12345, 1_000);
    expect(s1.initialized).toBe(true);
    expect(s1.lastFlywheelTicks).toBe(12345);
    expect(s1.warmupTicks).toBe(0);
  });

  it('accumulates forward deltas including 16-bit rollover and clamps at CALIBRATION_WARMUP_TICKS', () => {
    let s = advanceWarmupTracker(createInitialWarmupTrackerState(), 65500, 1_000);
    s = advanceWarmupTracker(s, 100, 2_000); // wrap delta = (100 - 65500) & 0xFFFF = 136
    expect(s.warmupTicks).toBe(136);

    // Step 1: 40_000 ticks forward (100 -> 40_100)
    s = advanceWarmupTracker(s, 40_100, 3_000);
    expect(s.warmupTicks).toBe(40_136);
    // Step 2: +35_000 ticks wraps 16-bit (40_100 -> 9_564) and clamps at CALIBRATION_WARMUP_TICKS (70_000)
    s = advanceWarmupTracker(s, (40_100 + 35_000) & 0xffff, 4_000);
    expect(s.warmupTicks).toBe(CALIBRATION_WARMUP_TICKS);
  });

  it('decays smoothly at 116 ticks/sec when stopped without rounding drift and clamps at 0', () => {
    let s = advanceWarmupTracker(createInitialWarmupTrackerState(), 1000, 0);
    s = advanceWarmupTracker(s, 2000, 1_000);
    expect(s.warmupTicks).toBe(1000);

    // 100 packets at 10 ms each (1.0 s total stopped) should decay exactly 116 ticks
    for (let i = 1; i <= 100; i++) {
      s = advanceWarmupTracker(s, 2000, 1_000 + i * 10);
    }
    expect(s.warmupTicks).toBeCloseTo(1000 - CALIBRATION_WARMUP_DECAY_PER_SEC, 5);

    // Long stop clamps cleanly to 0
    s = advanceWarmupTracker(s, 2000, 20_000);
    expect(s.warmupTicks).toBe(0);
  });
});

describe('mergeBikePowerTelemetry', () => {
  it('preserves valid cadence when an interleaved Bike Power page omits cadence', () => {
    const first = mergeBikePowerTelemetry(
      null,
      { page: 0x10, eventCount: 1, instantPowerW: 142, cadenceRpm: 88 },
      null,
    );
    expect(first.telemetry.cadenceRpm).toBe(88);
    expect(first.cadenceSourcePage).toBe(0x10);

    // Wheel Torque (0x11) often carries 0xFF invalid cadence (undefined) and no instantPowerW
    const second = mergeBikePowerTelemetry(
      first.telemetry,
      { page: 0x11, eventCount: 2, wheelTicks: 10, cadenceRpm: undefined },
      first.cadenceSourcePage,
    );
    expect(second.telemetry.cadenceRpm).toBe(88);
    expect(second.telemetry.instantPowerW).toBe(142);
    expect(second.cadenceSourcePage).toBe(0x10);
  });

  it('clears cadence when the cadence source page itself reports invalid (undefined) and updates on 0 rpm', () => {
    const withCadence = mergeBikePowerTelemetry(
      null,
      { page: 0x12, eventCount: 1, crankTicks: 4, cadenceRpm: 92 },
      null,
    );
    const coasting = mergeBikePowerTelemetry(
      withCadence.telemetry,
      { page: 0x10, eventCount: 2, instantPowerW: 0, cadenceRpm: 0 },
      withCadence.cadenceSourcePage,
    );
    expect(coasting.telemetry.cadenceRpm).toBe(0);
    expect(coasting.cadenceSourcePage).toBe(0x10);

    const cleared = mergeBikePowerTelemetry(
      coasting.telemetry,
      { page: 0x10, eventCount: 3, instantPowerW: 0, cadenceRpm: undefined },
      coasting.cadenceSourcePage,
    );
    expect(cleared.telemetry.cadenceRpm).toBeUndefined();
    expect(cleared.cadenceSourcePage).toBeNull();
  });
});

describe('resolveAutoConnectPowerMeterId', () => {
  const baseAdjust = {
    powerMeterId: 40894,
    adjustSeconds: 3,
    averageSeconds: 3,
    servoSmoothingSteps: 4,
    minAdjustSpeedMps: 45,
  };

  it('auto-connects a specific paired PM ID once per roller session', () => {
    expect(
      resolveAutoConnectPowerMeterId({
        fecPowerAdjust: baseAdjust,
        powerMeterConnectedOnRoller: false,
        hasAppPowerMeter: false,
        alreadyAttempted: false,
      }),
    ).toBe(40894);

    expect(
      resolveAutoConnectPowerMeterId({
        fecPowerAdjust: baseAdjust,
        powerMeterConnectedOnRoller: true,
        hasAppPowerMeter: true,
        alreadyAttempted: false,
      }),
    ).toBeNull();

    expect(
      resolveAutoConnectPowerMeterId({
        fecPowerAdjust: baseAdjust,
        powerMeterConnectedOnRoller: true,
        hasAppPowerMeter: false,
        alreadyAttempted: true,
      }),
    ).toBeNull();
  });

  it('auto-connects wildcard (0) only when the roller reports a PM is connected, and ignores 0xFFFF', () => {
    expect(
      resolveAutoConnectPowerMeterId({
        fecPowerAdjust: { ...baseAdjust, powerMeterId: 0 },
        powerMeterConnectedOnRoller: false,
        hasAppPowerMeter: false,
        alreadyAttempted: false,
      }),
    ).toBeNull();

    expect(
      resolveAutoConnectPowerMeterId({
        fecPowerAdjust: { ...baseAdjust, powerMeterId: 0 },
        powerMeterConnectedOnRoller: true,
        hasAppPowerMeter: false,
        alreadyAttempted: false,
      }),
    ).toBe(0);

    expect(
      resolveAutoConnectPowerMeterId({
        fecPowerAdjust: { ...baseAdjust, powerMeterId: 0xffff },
        powerMeterConnectedOnRoller: true,
        hasAppPowerMeter: false,
        alreadyAttempted: false,
      }),
    ).toBeNull();
  });
});

describe('planSettingsBackupRestore', () => {
  const baseBackup = {
    schemaVersion: 1 as const,
    exportedAt: '2026-12-19T00:00:00.000Z',
    deviceId: 28476,
    profile: 'fec' as const,
  };

  it('includes magnet gap offset step when persist is true and calibrated', () => {
    const plan = planSettingsBackupRestore(
      {
        ...baseBackup,
        fec: {
          irtSettings: { drag: 0.015728, rr: 15.018, servoOffset: 0, settingsFlags: 0 },
          magCal: { gapOffset: 120, kGap: 1.12, uninitialized: false, version: 2, vPk0Mps: 7.195 },
        },
      },
      true,
      0x00,
    );
    expect(plan.steps).toHaveLength(2);
    expect(plan.steps[1].note).toBe('Restore Magnet Gap Offset (0xF0:0x67)');
    expect(Array.from(plan.steps[1].payload)).toEqual([
      0xf0, 0x67, 0x20, 0x78, 0x00, 0xff, 0xff, 0xff,
    ]);
    expect(plan.skippedMagCalForRamOnly).toBe(false);
  });

  it('skips magnet gap offset cleanly with status note when persist is false, including magCal-only backup', () => {
    const plan = planSettingsBackupRestore(
      {
        ...baseBackup,
        fec: {
          magCal: { gapOffset: -50, kGap: 0.95, uninitialized: false, version: 2 },
        },
      },
      false,
      0x00,
    );
    expect(plan.steps).toHaveLength(0);
    expect(plan.skippedMagCalForRamOnly).toBe(true);
  });

  it('pre-validates invalid magCal gapOffset before returning any restore steps', () => {
    expect(() =>
      planSettingsBackupRestore(
        {
          ...baseBackup,
          fec: {
            irtSettings: { drag: 0.015728, rr: 15.018, servoOffset: 0, settingsFlags: 0 },
            magCal: { gapOffset: 2000, kGap: 2.5, uninitialized: false },
          },
        },
        true,
        0x00,
      ),
    ).toThrow(RangeError);
  });

  it('skips uninitialized or -1 magCal entries silently without writing', () => {
    const plan = planSettingsBackupRestore(
      {
        ...baseBackup,
        fec: {
          irtSettings: { drag: 0.015728, rr: 15.018, servoOffset: 0, settingsFlags: 0 },
          magCal: { gapOffset: -1, kGap: 1.0, uninitialized: true },
        },
      },
      true,
      0x00,
    );
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0].note).toBe('Restore 0xF2 IRT Settings');
    expect(plan.skippedMagCalForRamOnly).toBe(false);
  });

  it('emits magnetType (0xF0:0x67:0x21) before gapOffset (0xF0:0x67:0x20) when both are present', () => {
    const plan = planSettingsBackupRestore(
      {
        ...baseBackup,
        fec: {
          magCal: {
            gapOffset: 120,
            kGap: 1.12,
            uninitialized: false,
            magnetType: 'small',
          },
        },
      },
      true,
      0x00,
    );
    expect(plan.steps).toHaveLength(2);
    expect(Array.from(plan.steps[0].payload)).toEqual([
      0xf0, 0x67, 0x21, 0x01, 0xff, 0xff, 0xff, 0xff,
    ]);
    expect(Array.from(plan.steps[1].payload)).toEqual([
      0xf0, 0x67, 0x20, 0x78, 0x00, 0xff, 0xff, 0xff,
    ]);
    expect(plan.skippedMagCalForRamOnly).toBe(false);
  });

  it('restores magnetType even when gapOffset is uninitialized (-1)', () => {
    const plan = planSettingsBackupRestore(
      {
        ...baseBackup,
        fec: {
          magCal: {
            gapOffset: -1,
            kGap: 1.0,
            uninitialized: true,
            magnetType: 'small',
          },
        },
      },
      true,
      0x00,
    );
    expect(plan.steps).toHaveLength(1);
    expect(Array.from(plan.steps[0].payload)).toEqual([
      0xf0, 0x67, 0x21, 0x01, 0xff, 0xff, 0xff, 0xff,
    ]);
    expect(plan.skippedMagCalForRamOnly).toBe(false);
  });

  it('skips magnetType cleanly when persist is false and rejects invalid magnetType', () => {
    const ramOnly = planSettingsBackupRestore(
      {
        ...baseBackup,
        fec: {
          magCal: {
            gapOffset: -1,
            kGap: 1.0,
            uninitialized: true,
            magnetType: 'small',
          },
        },
      },
      false,
      0x00,
    );
    expect(ramOnly.steps).toHaveLength(0);
    expect(ramOnly.skippedMagCalForRamOnly).toBe(true);

    expect(() =>
      planSettingsBackupRestore(
        {
          ...baseBackup,
          fec: {
            magCal: {
              gapOffset: -1,
              kGap: 1.0,
              uninitialized: true,
              magnetType: 'invalid' as 'large',
            },
          },
        },
        true,
        0x00,
      ),
    ).toThrow(RangeError);
  });

  it('blocks negative servoOffset in backup restore when target FW is <= 2.1.4 or unknown (even if backup.firmware is 2.1.5)', () => {
    const negBackup = {
      ...baseBackup,
      firmware: '2.1.5',
      fec: {
        irtSettings: { drag: 0.015728, rr: 15.018, servoOffset: -150, settingsFlags: 0 },
        userConfig: { userWeightKg: 75, bikeWeightKg: 9 },
      },
    };
    expect(() => planSettingsBackupRestore(negBackup, true, 0x00, '2.1.4')).toThrow();
    expect(() => planSettingsBackupRestore(negBackup, true, 0x00, undefined)).toThrow();

    // Allowed when connected target FW >= 2.1.5
    const plan = planSettingsBackupRestore(negBackup, true, 0x00, '2.1.5');
    expect(plan.steps).toHaveLength(2);
    expect(Array.from(plan.steps[0].payload)).toEqual([
      0xf2, 0x70, 0x3d, 0xaa, 0x3a, 0x6a, 0xff, 0x00,
    ]);

    // Reserved -1 sentinel always rejected even on 2.1.5
    expect(() =>
      planSettingsBackupRestore(
        {
          ...baseBackup,
          fec: {
            irtSettings: { drag: 0.015728, rr: 15.018, servoOffset: -1, settingsFlags: 0 },
          },
        },
        true,
        0x00,
        '2.1.5',
      ),
    ).toThrow();

    // Non-negative servoOffset remains allowed on <= 2.1.4
    const posPlan = planSettingsBackupRestore(
      {
        ...baseBackup,
        fec: {
          irtSettings: { drag: 0.015728, rr: 15.018, servoOffset: 50, settingsFlags: 0 },
        },
      },
      true,
      0x00,
      '2.1.4',
    );
    expect(posPlan.steps).toHaveLength(1);
  });

  it('Phase 17: emits 0xF0:0x67:0x22 only when settingsFlags exists, target FW >= 2.5.0, and backup FW >= 2.5.0', () => {
    // 1. All 3 hold + persist=true => emits 0xF0:0x67:0x22 (even 0x00 intentionally disables both!)
    const allOff = planSettingsBackupRestore(
      {
        ...baseBackup,
        firmware: '2.5.0',
        fec: {
          irtSettings: { drag: 0.015728, rr: 15.018, servoOffset: 0, settingsFlags: 0x00 },
        },
      },
      true,
      0x44,
      '2.5.0',
    );
    expect(allOff.steps).toHaveLength(2);
    expect(allOff.steps[1].note).toBe('Restore ANT+ Channels (0xF0:0x67:0x22)');
    expect(Array.from(allOff.steps[1].payload)).toEqual([
      0xf0, 0x67, 0x22, 0x00, 0xff, 0xff, 0xff, 0xff,
    ]);
    expect(allOff.skippedAntChannelsForRamOnly).toBe(false);

    // Speed only (0x40 => 0x01)
    const speedOnly = planSettingsBackupRestore(
      {
        ...baseBackup,
        firmware: '2.5.1',
        fec: {
          irtSettings: { drag: 0.015728, rr: 15.018, servoOffset: 0, settingsFlags: 0x40 },
        },
      },
      true,
      0x00,
      '2.6.0',
    );
    expect(Array.from(speedOnly.steps[1].payload)).toEqual([
      0xf0, 0x67, 0x22, 0x01, 0xff, 0xff, 0xff, 0xff,
    ]);

    // 2. All 3 hold + persist=false => omits 0xF0:0x67:0x22 and sets skippedAntChannelsForRamOnly
    const ramOnly = planSettingsBackupRestore(
      {
        ...baseBackup,
        firmware: '2.5.0',
        fec: {
          irtSettings: { drag: 0.015728, rr: 15.018, servoOffset: 0, settingsFlags: 0x04 },
          magCal: { gapOffset: 50, kGap: 1.05, uninitialized: false },
        },
      },
      false,
      0x44,
      '2.5.0',
    );
    expect(ramOnly.steps).toHaveLength(1);
    expect(ramOnly.steps[0].note).toBe('Restore 0xF2 IRT Settings');
    expect(ramOnly.skippedMagCalForRamOnly).toBe(true);
    expect(ramOnly.skippedAntChannelsForRamOnly).toBe(true);

    // 3. Legacy 2.4.x backup with settingsFlags=0x00 restored onto 2.5.0 target MUST NEVER emit 0xF0:0x67:0x22
    const legacyBackup = planSettingsBackupRestore(
      {
        ...baseBackup,
        firmware: '2.4.1',
        fec: {
          irtSettings: { drag: 0.015728, rr: 15.018, servoOffset: 0, settingsFlags: 0x00 },
        },
      },
      true,
      0x44,
      '2.5.0',
    );
    expect(legacyBackup.steps).toHaveLength(1);
    expect(legacyBackup.steps[0].note).toBe('Restore 0xF2 IRT Settings');
    expect(legacyBackup.skippedAntChannelsForRamOnly).toBe(false);

    // 4. Undefined backup.firmware NEVER emits 0xF0:0x67:0x22
    const unknownBackupFw = planSettingsBackupRestore(
      {
        ...baseBackup,
        fec: {
          irtSettings: { drag: 0.015728, rr: 15.018, servoOffset: 0, settingsFlags: 0x00 },
        },
      },
      true,
      0x44,
      '2.5.0',
    );
    expect(unknownBackupFw.steps).toHaveLength(1);
    expect(unknownBackupFw.skippedAntChannelsForRamOnly).toBe(false);

    // 5. Target FW < 2.5.0 or undefined NEVER emits 0xF0:0x67:0x22
    const oldTarget = planSettingsBackupRestore(
      {
        ...baseBackup,
        firmware: '2.5.0',
        fec: {
          irtSettings: { drag: 0.015728, rr: 15.018, servoOffset: 0, settingsFlags: 0x04 },
        },
      },
      true,
      0x44,
      '2.4.1',
    );
    expect(oldTarget.steps).toHaveLength(1);
    expect(oldTarget.skippedAntChannelsForRamOnly).toBe(false);

    const unknownTarget = planSettingsBackupRestore(
      {
        ...baseBackup,
        firmware: '2.5.0',
        fec: {
          irtSettings: { drag: 0.015728, rr: 15.018, servoOffset: 0, settingsFlags: 0x04 },
        },
      },
      true,
      0x44,
      undefined,
    );
    expect(unknownTarget.steps).toHaveLength(1);
    expect(unknownTarget.skippedAntChannelsForRamOnly).toBe(false);

    // 6. Missing settingsFlags NEVER emits 0xF0:0x67:0x22
    const noSettings = planSettingsBackupRestore(
      {
        ...baseBackup,
        firmware: '2.5.0',
        fec: {
          userConfig: { userWeightKg: 75, bikeWeightKg: 8 },
        },
      },
      true,
      0x44,
      '2.5.0',
    );
    expect(noSettings.steps).toHaveLength(1);
    expect(noSettings.steps[0].note).toBe('Restore 0x37 User Config');
    expect(noSettings.skippedAntChannelsForRamOnly).toBe(false);
  });

  it('emits 0xF0:0x67:0x23 BLE CPS on restore only when backup & target FW >= 2.7.0, and gates executeAntWriteBleCps', async () => {
    expect(() => assertCanWriteBleCps(undefined)).toThrow(/2\.7\.0/);
    expect(() => assertCanWriteBleCps('2.6.1')).toThrow(/2\.7\.0/);
    expect(() => assertCanWriteBleCps('2.7.0')).not.toThrow();

    const sent: number[][] = [];
    const reqs: number[][] = [];
    await executeAntWriteBleCps({
      enabled: true,
      swRevision: '2.7.0',
      sendPayload: async (p) => {
        sent.push(Array.from(p));
      },
      requestPage: async (p) => {
        reqs.push(Array.from(p));
      },
      verifyDelayMs: 0,
    });
    expect(sent).toEqual([[0xf0, 0x67, 0x23, 0x01, 0xff, 0xff, 0xff, 0xff]]);
    expect(reqs).toHaveLength(1);

    const plan270 = planSettingsBackupRestore(
      {
        ...baseBackup,
        firmware: '2.7.0',
        fec: {
          irtSettings: { drag: 0.015728, rr: 15.018, servoOffset: 0, settingsFlags: 0x42 },
        },
      },
      true,
      0x40,
      '2.7.0',
    );
    expect(plan270.steps).toHaveLength(3);
    expect(plan270.steps[2].note).toBe('Restore BLE CPS (0xF0:0x67:0x23)');
    expect(Array.from(plan270.steps[2].payload)).toEqual([
      0xf0, 0x67, 0x23, 0x01, 0xff, 0xff, 0xff, 0xff,
    ]);

    const oldBackup = planSettingsBackupRestore(
      {
        ...baseBackup,
        firmware: '2.6.1',
        fec: {
          irtSettings: { drag: 0.015728, rr: 15.018, servoOffset: 0, settingsFlags: 0x42 },
        },
      },
      true,
      0x40,
      '2.7.0',
    );
    expect(oldBackup.steps).toHaveLength(2);
    expect(oldBackup.steps.some((s) => s.note.includes('BLE CPS'))).toBe(false);
  });

  it('Phase 17: formatBackupRestoreStatus reports Mag Cal and ANT+ Channels RAM-only skips', () => {
    expect(
      formatBackupRestoreStatus({
        steps: [],
        skippedMagCalForRamOnly: false,
        skippedAntChannelsForRamOnly: false,
      }),
    ).toBeNull();
    expect(
      formatBackupRestoreStatus({
        steps: [],
        skippedMagCalForRamOnly: true,
        skippedAntChannelsForRamOnly: false,
      }),
    ).toMatch(/Mag Cal/i);
    expect(
      formatBackupRestoreStatus({
        steps: [],
        skippedMagCalForRamOnly: false,
        skippedAntChannelsForRamOnly: true,
      }),
    ).toMatch(/ANT\+ Channels/i);
    expect(
      formatBackupRestoreStatus({
        steps: [],
        skippedMagCalForRamOnly: true,
        skippedAntChannelsForRamOnly: true,
      }),
    ).toMatch(/Mag Cal.*ANT\+ Channels/i);
    expect(
      formatBackupRestoreStatus({
        steps: [{ payload: new Uint8Array([0xf2]), note: 'x' }],
        skippedMagCalForRamOnly: false,
        skippedAntChannelsForRamOnly: true,
      }),
    ).toContain('skipped ANT+ Channels');
    expect(
      formatBackupRestoreStatus({
        steps: [{ payload: new Uint8Array([0xf2]), note: 'x' }],
        skippedMagCalForRamOnly: true,
        skippedAntChannelsForRamOnly: true,
      }),
    ).toContain('skipped Mag Cal & ANT+ Channels');
  });
});

describe('Phase 17 ANT+ channel write helpers', () => {
  it('assertCanWriteAntChannels fails closed below FW 2.5.0 or when unknown', () => {
    expect(() => assertCanWriteAntChannels(undefined)).toThrow(/2\.5\.0/);
    expect(() => assertCanWriteAntChannels('')).toThrow(/2\.5\.0/);
    expect(() => assertCanWriteAntChannels('2.4.1')).toThrow(/2\.5\.0/);
    expect(() => assertCanWriteAntChannels('2.5.0')).not.toThrow();
    expect(() => assertCanWriteAntChannels('2.5.2')).not.toThrow();
  });

  it('executeAntWriteAntChannels fails closed before sending and refreshes Page 0xF2 after 400 ms', async () => {
    const sendPayload = vi.fn(async (_payload: Uint8Array, _label: string) => {});
    const requestPage = vi.fn(
      async (_payload: Uint8Array, _retries: number, _note: string) => {},
    );

    await expect(
      executeAntWriteAntChannels({
        config: { bikeSpeedEnabled: false, remoteCtrlEnabled: true },
        swRevision: '2.4.1',
        sendPayload,
        requestPage,
      }),
    ).rejects.toThrow(/2\.5\.0/);
    expect(sendPayload).not.toHaveBeenCalled();
    expect(requestPage).not.toHaveBeenCalled();

    vi.useFakeTimers();
    try {
      const writePromise = executeAntWriteAntChannels({
        config: { bikeSpeedEnabled: false, remoteCtrlEnabled: true },
        swRevision: '2.5.0',
        sendPayload,
        requestPage,
      });

      await vi.waitFor(() => expect(sendPayload).toHaveBeenCalledTimes(1));
      expect(Array.from(sendPayload.mock.calls[0][0])).toEqual([
        0xf0, 0x67, 0x22, 0x02, 0xff, 0xff, 0xff, 0xff,
      ]);
      expect(requestPage).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(399);
      expect(requestPage).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      await writePromise;
      expect(requestPage).toHaveBeenCalledTimes(1);
      expect(Array.from(requestPage.mock.calls[0][0])).toEqual([
        AntPage.REQUEST_DATA,
        0xff,
        0xff,
        0xff,
        0xff,
        0x80,
        AntPage.IRT_SETTINGS,
        0x01,
      ]);
    } finally {
      vi.useRealTimers();
    }

    // Swallows verify readback errors after a successful write
    const failingRead = vi.fn(async () => {
      throw new Error('ACK timeout');
    });
    await expect(
      executeAntWriteAntChannels({
        config: { bikeSpeedEnabled: true, remoteCtrlEnabled: false },
        swRevision: '2.5.0',
        sendPayload,
        requestPage: failingRead,
        verifyDelayMs: 0,
      }),
    ).resolves.toBeUndefined();
    expect(failingRead).toHaveBeenCalledTimes(1);
  });
});

describe('Phase 9 version gates & sleep disconnect helpers', () => {
  it('assertCanWriteServoOffset enforces fail-closed v2.1.5 gate and -1 sentinel check', () => {
    expect(() => assertCanWriteServoOffset(undefined, undefined)).not.toThrow();
    expect(() => assertCanWriteServoOffset(undefined, '2.1.4')).not.toThrow();
    expect(() => assertCanWriteServoOffset(0, '2.1.4')).not.toThrow();
    expect(() => assertCanWriteServoOffset(100, undefined)).not.toThrow();

    expect(() => assertCanWriteServoOffset(-2, undefined)).toThrow();
    expect(() => assertCanWriteServoOffset(-150, '2.1.4')).toThrow();
    expect(() => assertCanWriteServoOffset(-1, '2.1.5')).toThrow();
    expect(() => assertCanWriteServoOffset(-501, '2.1.5')).toThrow();
    expect(() => assertCanWriteServoOffset(501, '2.1.5')).toThrow();

    expect(() => assertCanWriteServoOffset(-150, '2.1.5')).not.toThrow();
    expect(() => assertCanWriteServoOffset(-2, '2.2.0')).not.toThrow();
  });

  it('assertCanWriteWindResistance & shouldAutoRequestSimulationPages gate on FW >= 2.1.5', () => {
    expect(() => assertCanWriteWindResistance(undefined)).toThrow();
    expect(() => assertCanWriteWindResistance('2.1.4')).toThrow();
    expect(() => assertCanWriteWindResistance('2.1.5')).not.toThrow();
    expect(() => assertCanWriteWindResistance('2.2')).not.toThrow();

    expect(shouldAutoRequestSimulationPages(undefined)).toBe(false);
    expect(shouldAutoRequestSimulationPages('2.1.4')).toBe(false);
    expect(shouldAutoRequestSimulationPages('2.1.5')).toBe(true);
    expect(shouldAutoRequestSimulationPages('2.2')).toBe(true);
  });

  it('isExpectedSleepDisconnectError classifies post-sleep ACK timeout / channel loss cleanly', () => {
    expect(isExpectedSleepDisconnectError(new Error('ACK timeout after 2 retries'))).toBe(true);
    expect(isExpectedSleepDisconnectError(new Error('Timed out waiting for response'))).toBe(true);
    expect(isExpectedSleepDisconnectError(new Error('ANT+ transfer failed (EVENT_TRANSFER_TX_FAILED)'))).toBe(true);
    expect(isExpectedSleepDisconnectError(new Error('Channel closed'))).toBe(true);
    expect(isExpectedSleepDisconnectError(new Error('Device disconnected'))).toBe(true);
    expect(isExpectedSleepDisconnectError(new RangeError('out of range'))).toBe(false);
    expect(isExpectedSleepDisconnectError(new Error('ANT+ stick not connected'))).toBe(false);
    expect(isExpectedSleepDisconnectError(new Error('ANT+ USB stick is not connected'))).toBe(false);
  });
});



