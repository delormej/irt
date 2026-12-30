import { describe, expect, it } from 'vitest';
import { SERVO_LIMITS } from '../ant/irtProtocol';
import type { CalibrationProtocol } from '../calibration/protocols';
import type { RideSample } from '../hooks/useAntDevice';
import {
  formatCalibrationHeroTargetLabel,
  getCalibrationBleReadiness,
  getStepDisplayDetails,
  protocolUsesServo,
  resolveNoServoAutoSwitch,
} from './CalibrationLabView';
import { EMPTY_RIDE_STATS } from '../hooks/rideStats';
import { buildCadencePath, buildErgTargetPath, buildPmPowerPath } from './LiveRideChart';
import {
  RIDER_SIZE_PRESETS,
  clampRideBasicPct,
  clampRideErgWatts,
  clampRideGradePct,
  formatRiderWindCoeff,
  toggleAeroBikeWindCoeff,
  computeErgTracking,
  formatErgDelta,
  getRideBleControlBannerState,
  resolveErgTargetW,
  resolvePmPairedToRoller,
  resolveRideAvgPower,
  resolveRideCadence,
} from './RideView';

describe('resolveRideCadence', () => {
  it('prefers connected App PM cadence when roller FE-C cadence is missing', () => {
    expect(
      resolveRideCadence({
        telemetry: { instantPowerW: 132 },
        powerMeterTelemetry: { page: 0x10, eventCount: 1, instantPowerW: 142, cadenceRpm: 88 },
        powerMeterConnectionState: 'connected',
      }),
    ).toEqual({ cadenceRpm: 88, source: 'pm' });
  });

  it('prefers connected App PM cadence including 0 rpm over roller cadence', () => {
    expect(
      resolveRideCadence({
        telemetry: { instantPowerW: 100, cadenceRpm: 75 },
        powerMeterTelemetry: { page: 0x10, eventCount: 2, instantPowerW: 0, cadenceRpm: 0 },
        powerMeterConnectionState: 'connected',
      }),
    ).toEqual({ cadenceRpm: 0, source: 'pm' });
  });

  it('falls back to roller FE-C cadence when App PM is disconnected, lost, or has no cadence', () => {
    expect(
      resolveRideCadence({
        telemetry: { instantPowerW: 132, cadenceRpm: 91 },
        powerMeterTelemetry: { page: 0x10, eventCount: 3, instantPowerW: 142, cadenceRpm: 88 },
        powerMeterConnectionState: 'lost',
      }),
    ).toEqual({ cadenceRpm: 91, source: 'roller' });

    expect(
      resolveRideCadence({
        telemetry: { instantPowerW: 132, cadenceRpm: 91 },
        powerMeterTelemetry: { page: 0x10, eventCount: 4, instantPowerW: 142 },
        powerMeterConnectionState: 'connected',
      }),
    ).toEqual({ cadenceRpm: 91, source: 'roller' });

    expect(
      resolveRideCadence({
        telemetry: { instantPowerW: 132 },
        powerMeterTelemetry: { page: 0x10, eventCount: 5, instantPowerW: 142, cadenceRpm: 88 },
        powerMeterConnectionState: 'searching',
      }),
    ).toEqual({ cadenceRpm: null, source: null });
  });
});

describe('computeErgTracking', () => {
  it('returns waiting state when no actual power is available', () => {
    const info = computeErgTracking({ targetW: 200, actualW: null });
    expect(info.status).toBe('waiting');
    expect(info.tone).toBe('neutral');
    expect(info.deltaW).toBeNull();
    expect(info.deltaPct).toBeNull();
    expect(info.meterNorm).toBe(0);
    expect(info.badgeLabel).toBe('Waiting');
  });

  it('treats power within max(5 W, 5%) as on target', () => {
    const high = computeErgTracking({ targetW: 200, actualW: 210 });
    expect(high.status).toBe('on_target');
    expect(high.tone).toBe('success');
    expect(high.deltaW).toBe(10);
    expect(high.deltaPct).toBe(5);
    expect(high.onTargetTolW).toBe(10);
    expect(high.halfSpanW).toBe(50);
    expect(high.meterNorm).toBeCloseTo(0.2, 4);

    // At low targets, minimum ±5 W floor applies
    const lowTarget = computeErgTracking({ targetW: 60, actualW: 55 });
    expect(lowTarget.status).toBe('on_target');
    expect(lowTarget.onTargetTolW).toBe(5);
  });

  it('distinguishes warning and danger deviations above and below target', () => {
    const warnLow = computeErgTracking({ targetW: 200, actualW: 182 });
    expect(warnLow.status).toBe('low');
    expect(warnLow.tone).toBe('warning');
    expect(warnLow.deltaW).toBe(-18);
    expect(warnLow.deltaPct).toBe(-9);

    const farLow = computeErgTracking({ targetW: 200, actualW: 150 });
    expect(farLow.status).toBe('far_low');
    expect(farLow.tone).toBe('danger');
    expect(farLow.meterNorm).toBe(-1);

    const warnHigh = computeErgTracking({ targetW: 200, actualW: 218 });
    expect(warnHigh.status).toBe('high');
    expect(warnHigh.tone).toBe('warning');

    const farHigh = computeErgTracking({ targetW: 200, actualW: 280 });
    expect(farHigh.status).toBe('far_high');
    expect(farHigh.tone).toBe('danger');
    expect(farHigh.meterNorm).toBe(1);
  });

  it('surfaces FE-C hardware speed limit flags over band status', () => {
    const tooLow = computeErgTracking({
      targetW: 250,
      actualW: 190,
      targetPowerLimit: 'speed_too_low',
    });
    expect(tooLow.status).toBe('speed_too_low');
    expect(tooLow.tone).toBe('warning');
    expect(tooLow.badgeLabel).toBe('Speed low');

    const tooHigh = computeErgTracking({
      targetW: 100,
      actualW: 150,
      targetPowerLimit: 'speed_too_high',
    });
    expect(tooHigh.status).toBe('speed_too_high');
    expect(tooHigh.tone).toBe('warning');
    expect(tooHigh.badgeLabel).toBe('Speed high');
  });

  it('handles 0 W target without dividing by zero', () => {
    const zero = computeErgTracking({ targetW: 0, actualW: 12 });
    expect(zero.deltaW).toBe(12);
    expect(zero.deltaPct).toBeNull();
    expect(formatErgDelta(zero.deltaW!, zero.deltaPct)).toBe('Δ +12 W');
  });

  it('formats signed watt and percentage deltas', () => {
    expect(formatErgDelta(8, 4)).toBe('Δ +8 W (+4%)');
    expect(formatErgDelta(-12, -6)).toBe('Δ -12 W (-6%)');
    expect(formatErgDelta(0, 0)).toBe('Δ 0 W (0%)');
  });
});

function makeSample(overrides: Partial<RideSample>): RideSample {
  return {
    timestampMs: 0,
    powerW: 0,
    speedMph: 0,
    cadenceRpm: null,
    servoPos: null,
    target: null,
    mode: null,
    ...overrides,
  };
}

describe('buildErgTargetPath', () => {
  const xAt = (i: number) => i * 10;
  const yPower = (w: number) => 200 - w;

  it('ignores non-ERG samples and returns empty output when none are ERG', () => {
    const result = buildErgTargetPath(
      [
        makeSample({ mode: 'standard', target: 5 }),
        makeSample({ mode: 'simulation', target: 0 }),
        makeSample({ mode: null, target: 200 }),
      ],
      xAt,
      yPower,
    );
    expect(result).toEqual({ pathD: '', singlePoints: [] });
  });

  it('draws isolated single-sample ERG points in singlePoints only', () => {
    const result = buildErgTargetPath(
      [
        makeSample({ mode: 'standard', target: 3 }),
        makeSample({ mode: 'erg', target: 150 }),
        makeSample({ mode: 'resistance', target: 0 }),
      ],
      xAt,
      yPower,
    );
    expect(result.pathD).toBe('');
    expect(result.singlePoints).toEqual([{ x: 10, y: 50 }]);
  });

  it('builds stepped segments and breaks path across mode switches', () => {
    const result = buildErgTargetPath(
      [
        makeSample({ mode: 'erg', target: 150 }),
        makeSample({ mode: 'erg', target: 150 }),
        makeSample({ mode: 'erg', target: 200 }),
        makeSample({ mode: 'standard', target: 4 }),
        makeSample({ mode: 'erg', target: 120 }),
        makeSample({ mode: 'erg', target: 120 }),
      ],
      xAt,
      yPower,
    );
    expect(result.singlePoints).toEqual([]);
    expect(result.pathD).toBe('M 0.0,50.0 H 10.0 H 20.0 V 0.0 M 40.0,80.0 H 50.0');
  });
});

describe('resolveErgTargetW', () => {
  it('prefers explicit ergTargetW prop over extraInfo (BLE FTMS mode)', () => {
    expect(resolveErgTargetW(215, null)).toBe(215);
    expect(resolveErgTargetW(0, null)).toBe(0);
  });

  it('falls back to extraInfo.target when ergTargetW is omitted or null', () => {
    const extraInfo = {
      page: 0xf1,
      servoPosition: 1400,
      target: 180,
      flywheelRevs: 0,
      temperature: 25,
      resistanceMode: 0x42,
      powerMeterConnected: false,
    };
    expect(resolveErgTargetW(undefined, extraInfo)).toBe(180);
    expect(resolveErgTargetW(null, extraInfo)).toBe(180);
    expect(resolveErgTargetW(null, null)).toBeNull();
  });
});

describe('protocolUsesServo', () => {
  const baseProtocol: Omit<CalibrationProtocol, 'steps'> = {
    id: 'test',
    name: 'Test',
    shortName: 'Test',
    estimatedMinutes: 5,
    description: '',
    purpose: '',
  };

  it('returns false for ERG, simulation, and basic resistance workouts', () => {
    expect(
      protocolUsesServo({
        ...baseProtocol,
        steps: [
          {
            id: 's1',
            phase: 'hold',
            title: 'ERG',
            instruction: 'Hold 200 W',
            targetPowerW: 200,
            durationSec: 60,
          },
          {
            id: 's2',
            phase: 'hold',
            title: 'SIM',
            instruction: 'Climb 4%',
            targetGradePct: 4,
            durationSec: 60,
          },
          {
            id: 's3',
            phase: 'hold',
            title: 'Basic',
            instruction: '50%',
            targetBasicPct: 50,
            durationSec: 60,
          },
        ],
      }),
    ).toBe(false);
  });

  it('returns false for Zwift FreeRide steps parked at SERVO_LIMITS.PARKED_OFF (2000)', () => {
    expect(
      protocolUsesServo({
        ...baseProtocol,
        steps: [
          {
            id: 's1',
            phase: 'hold',
            title: 'Warmup ERG',
            instruction: 'Hold 150 W',
            targetPowerW: 150,
            durationSec: 60,
          },
          {
            id: 's2',
            phase: 'hold',
            title: 'Free Ride',
            instruction: 'Ride freely',
            targetServo: SERVO_LIMITS.PARKED_OFF,
            durationSec: 300,
          },
        ],
      }),
    ).toBe(false);
  });

  it('returns true when any step targets raw servo position (e.g. 1200)', () => {
    expect(
      protocolUsesServo({
        ...baseProtocol,
        steps: [
          {
            id: 's1',
            phase: 'hold',
            title: 'ERG',
            instruction: 'Hold 150 W',
            targetPowerW: 150,
            durationSec: 60,
          },
          {
            id: 's2',
            phase: 'hold',
            title: 'Servo step',
            instruction: 'Hold 1200',
            targetServo: 1200,
            durationSec: 60,
          },
        ],
      }),
    ).toBe(true);
  });
});

describe('resolveNoServoAutoSwitch', () => {
  const servoProto: CalibrationProtocol = {
    id: 'full_suite',
    name: 'Full Suite',
    shortName: 'Full Suite',
    estimatedMinutes: 30,
    description: '',
    purpose: '',
    steps: [
      {
        id: 's1',
        phase: 'hold',
        title: 'Servo step',
        instruction: 'Hold 1200',
        targetServo: 1200,
        durationSec: 60,
      },
    ],
  };

  const ergProto: CalibrationProtocol = {
    id: 'erg_pm_paired_check',
    name: 'ERG PM Check',
    shortName: 'ERG PM Check',
    estimatedMinutes: 6,
    description: '',
    purpose: '',
    steps: [
      {
        id: 'e1',
        phase: 'hold',
        title: 'ERG step',
        instruction: 'Hold 150 W',
        targetPowerW: 150,
        durationSec: 60,
      },
    ],
  };

  const allProtocols = [servoProto, ergProto];

  it('auto-switches once from a servo protocol when entering non-servo mode', () => {
    expect(
      resolveNoServoAutoSwitch({
        canMoveServo: false,
        didAutoSwitchForNoServo: false,
        isUiLocked: false,
        loadingShipped: false,
        allProtocols,
        selectedProtocolId: 'full_suite',
      }),
    ).toEqual({ nextDidAutoSwitch: true, nextProtocol: ergProto });
  });

  it('does not override subsequent manual selection of servo protocols to browse steps', () => {
    expect(
      resolveNoServoAutoSwitch({
        canMoveServo: false,
        didAutoSwitchForNoServo: true,
        isUiLocked: false,
        loadingShipped: false,
        allProtocols,
        selectedProtocolId: 'full_suite',
      }),
    ).toEqual({ nextDidAutoSwitch: true, nextProtocol: null });
  });

  it('waits until shipped workouts finish loading and UI is unlocked before auto-switching', () => {
    expect(
      resolveNoServoAutoSwitch({
        canMoveServo: false,
        didAutoSwitchForNoServo: false,
        isUiLocked: false,
        loadingShipped: true,
        allProtocols: [],
        selectedProtocolId: 'full_suite',
      }),
    ).toEqual({ nextDidAutoSwitch: false, nextProtocol: null });

    expect(
      resolveNoServoAutoSwitch({
        canMoveServo: false,
        didAutoSwitchForNoServo: false,
        isUiLocked: true,
        loadingShipped: false,
        allProtocols,
        selectedProtocolId: 'full_suite',
      }),
    ).toEqual({ nextDidAutoSwitch: false, nextProtocol: null });
  });

  it('resets the one-shot flag when servo control becomes available again', () => {
    expect(
      resolveNoServoAutoSwitch({
        canMoveServo: true,
        didAutoSwitchForNoServo: true,
        isUiLocked: false,
        loadingShipped: false,
        allProtocols,
        selectedProtocolId: 'full_suite',
      }),
    ).toEqual({ nextDidAutoSwitch: false, nextProtocol: null });

    expect(
      resolveNoServoAutoSwitch({
        canMoveServo: false,
        didAutoSwitchForNoServo: false,
        isUiLocked: false,
        loadingShipped: false,
        allProtocols,
        selectedProtocolId: 'full_suite',
      }),
    ).toEqual({ nextDidAutoSwitch: true, nextProtocol: ergProto });
  });
});

describe('getStepDisplayDetails', () => {
  it('formats ERG ramp current step with countdown, cadence, and description', () => {
    const details = getStepDisplayDetails(
      {
        id: 'warmup',
        phase: 'erg',
        title: 'Warm-up',
        instruction: 'Easy ramp into R1',
        targetPowerW: 110,
        targetPowerEndW: 160,
        targetCadenceRpm: 85,
        durationSec: 600,
      },
      { remainingSec: 45.2, effectiveTargetPowerW: 156 },
    );
    expect(details).toEqual({
      durationLabel: '00:46',
      targetKind: 'ERG',
      targetValue: '156 W (110→160)',
      speedTarget: null,
      cadenceTarget: '85 rpm',
      description: 'Easy ramp into R1',
    });
  });

  it('formats upcoming ERG ramp without live countdown or effective power', () => {
    const details = getStepDisplayDetails({
      id: 'warmup',
      phase: 'erg',
      title: 'Warm-up',
      instruction: 'Easy ramp into R1',
      targetPowerW: 110,
      targetPowerEndW: 160,
      targetCadenceRpm: 90,
      durationSec: 600,
    });
    expect(details.durationLabel).toBe('10:00');
    expect(details.targetKind).toBe('ERG');
    expect(details.targetValue).toBe('110→160 W');
    expect(details.speedTarget).toBeNull();
    expect(details.cadenceTarget).toBe('90 rpm');
  });

  it('formats servo hold step with speed tolerance and parked BLE mode', () => {
    const hold = getStepDisplayDetails({
      id: 'hold',
      phase: 'hold',
      title: 'Heat Soak',
      instruction: 'Hold steady speed',
      targetServo: 1150,
      targetSpeedMph: 15,
      speedToleranceMph: 1.5,
      durationSec: 900,
    });
    expect(hold).toEqual({
      durationLabel: '15:00',
      targetKind: 'Servo',
      targetValue: '1150',
      speedTarget: '15 ± 1.5 mph',
      cadenceTarget: null,
      description: 'Hold steady speed',
    });

    const parkedBle = getStepDisplayDetails(
      {
        id: 'free',
        phase: 'rest',
        title: 'Free Ride',
        instruction: 'Spin easy',
        targetServo: SERVO_LIMITS.PARKED_OFF,
        durationSec: 120,
      },
      { canMoveServo: false },
    );
    expect(parkedBle.targetKind).toBe('Target');
    expect(parkedBle.targetValue).toBe('Parked (0 W)');
  });

  it('formats spinup and coastdown speed thresholds without duration', () => {
    const spinup = getStepDisplayDetails({
      id: 'spinup',
      phase: 'spinup',
      title: 'Spin-Up',
      instruction: 'Accelerate to 25 mph',
      targetServo: 2000,
      targetMinSpeedMph: 25,
    });
    expect(spinup.durationLabel).toBeNull();
    expect(spinup.speedTarget).toBe('≥ 25 mph');

    const coast = getStepDisplayDetails({
      id: 'coast',
      phase: 'coastdown',
      title: 'Coastdown',
      instruction: 'Stop pedaling',
      targetServo: 2000,
      targetMaxSpeedMph: 5,
    });
    expect(coast.durationLabel).toBeNull();
    expect(coast.speedTarget).toBe('≤ 5 mph');
  });
});

describe('formatCalibrationHeroTargetLabel', () => {
  it('renders MAGNET PARKED (0 W) in BLE mode for parked FreeRide steps', () => {
    expect(
      formatCalibrationHeroTargetLabel({
        step: {
          id: 'free',
          phase: 'hold',
          title: 'Free Ride',
          instruction: 'Free ride',
          targetServo: SERVO_LIMITS.PARKED_OFF,
          durationSec: 120,
        },
        canMoveServo: false,
        effectiveTargetPowerW: null,
        isErgRamp: false,
      }),
    ).toBe('MAGNET PARKED (0 W)');
  });

  it('renders TARGET SERVO 2000 in ANT+ mode for parked steps', () => {
    expect(
      formatCalibrationHeroTargetLabel({
        step: {
          id: 'park',
          phase: 'cooldown',
          title: 'Cooldown',
          instruction: 'Spin easy',
          targetServo: SERVO_LIMITS.PARKED_OFF,
          durationSec: 120,
        },
        canMoveServo: true,
        effectiveTargetPowerW: null,
        isErgRamp: false,
      }),
    ).toBe('TARGET SERVO 2000');
  });
});

describe('getRideBleControlBannerState', () => {
  it('reports cps_read_only when BLE connected without FTMS support', () => {
    expect(
      getRideBleControlBannerState({
        isBle: true,
        hasActiveDevice: true,
        connectionState: 'connected',
        bleFtmsSupported: false,
        bleHasControl: false,
      }),
    ).toBe('cps_read_only');
  });

  it('reports needs_control when BLE connected with FTMS support but control lost', () => {
    expect(
      getRideBleControlBannerState({
        isBle: true,
        hasActiveDevice: true,
        connectionState: 'connected',
        bleFtmsSupported: true,
        bleHasControl: false,
      }),
    ).toBe('needs_control');
  });

  it('reports none when FTMS control is granted, disconnected, or in ANT+ mode', () => {
    expect(
      getRideBleControlBannerState({
        isBle: true,
        hasActiveDevice: true,
        connectionState: 'connected',
        bleFtmsSupported: true,
        bleHasControl: true,
      }),
    ).toBe('none');
    expect(
      getRideBleControlBannerState({
        isBle: true,
        hasActiveDevice: false,
        connectionState: 'disconnected',
        bleFtmsSupported: false,
        bleHasControl: false,
      }),
    ).toBe('none');
    expect(
      getRideBleControlBannerState({
        isBle: false,
        hasActiveDevice: true,
        connectionState: 'connected',
        bleFtmsSupported: false,
        bleHasControl: false,
      }),
    ).toBe('none');
  });
});

describe('getCalibrationBleReadiness', () => {
  it('blocks Start with CPS read-only chip when connected to pre-v2.2.0 firmware', () => {
    const state = getCalibrationBleReadiness({
      isBle: true,
      trainerConnected: true,
      bleFtmsSupported: false,
      bleHasControl: false,
    });
    expect(state).toEqual({
      bleCpsReadOnly: true,
      bleControlLost: false,
      startBlockedByBleControl: true,
      chipTone: 'warn',
      chipLabel: 'CPS Read-Only (FW < 2.2.0)',
    });
  });

  it('blocks Start with Control Lost chip when FTMS control is lost', () => {
    const state = getCalibrationBleReadiness({
      isBle: true,
      trainerConnected: true,
      bleFtmsSupported: true,
      bleHasControl: false,
    });
    expect(state).toEqual({
      bleCpsReadOnly: false,
      bleControlLost: true,
      startBlockedByBleControl: true,
      chipTone: 'warn',
      chipLabel: 'BLE Control Lost',
    });
  });

  it('allows Start when connected with FTMS control granted or disconnected (dry-run)', () => {
    expect(
      getCalibrationBleReadiness({
        isBle: true,
        trainerConnected: true,
        bleFtmsSupported: true,
        bleHasControl: true,
      }),
    ).toEqual({
      bleCpsReadOnly: false,
      bleControlLost: false,
      startBlockedByBleControl: false,
      chipTone: 'ok',
      chipLabel: 'Connected (BLE FTMS)',
    });

    expect(
      getCalibrationBleReadiness({
        isBle: true,
        trainerConnected: false,
        bleFtmsSupported: false,
        bleHasControl: false,
      }).startBlockedByBleControl,
    ).toBe(false);
  });
});

describe('RideView input clamping helpers', () => {
  it('clamps grade percent cleanly to [-200, 200] with 0.1 precision', () => {
    expect(clampRideGradePct(-200 - 1)).toBe(-200);
    expect(clampRideGradePct(200 + 1)).toBe(200);
    expect(clampRideGradePct(3.46)).toBe(3.5);
    expect(clampRideGradePct(-0.04)).toBe(0);
    expect(clampRideGradePct(Number.NaN)).toBe(0);
  });

  it('clamps ERG watts to [0, 2000] and Basic resistance to [0, 100]', () => {
    expect(clampRideErgWatts(-25)).toBe(0);
    expect(clampRideErgWatts(2500)).toBe(2000);
    expect(clampRideErgWatts(185.6)).toBe(186);
    expect(clampRideErgWatts(Number.NaN)).toBe(0);

    expect(clampRideBasicPct(-5)).toBe(0);
    expect(clampRideBasicPct(125)).toBe(100);
    expect(clampRideBasicPct(42.5)).toBe(42.5);
    expect(clampRideBasicPct(Number.NaN)).toBe(0);
  });
});

describe('Rider size wind coeff presets & aero bike toggle', () => {
  it('formats preset values with and without aero bike', () => {
    expect(RIDER_SIZE_PRESETS.map((p) => formatRiderWindCoeff(p, false))).toEqual([
      '0.42',
      '0.51',
      '0.60',
    ]);
    expect(RIDER_SIZE_PRESETS.map((p) => formatRiderWindCoeff(p, true))).toEqual([
      '0.38',
      '0.46',
      '0.54',
    ]);
  });

  it('toggles aero bike losslessly on presets and scales custom values', () => {
    expect(toggleAeroBikeWindCoeff('0.51', true)).toBe('0.46');
    expect(toggleAeroBikeWindCoeff('0.46', false)).toBe('0.51');
    expect(toggleAeroBikeWindCoeff('0.42', true)).toBe('0.38');
    expect(toggleAeroBikeWindCoeff('0.38', false)).toBe('0.42');
    expect(toggleAeroBikeWindCoeff('0.60', true)).toBe('0.54');
    expect(toggleAeroBikeWindCoeff('0.54', false)).toBe('0.60');
    expect(toggleAeroBikeWindCoeff('0.70', true)).toBe('0.63');
    expect(toggleAeroBikeWindCoeff('0.63', false)).toBe('0.70');
    expect(toggleAeroBikeWindCoeff('abc', true)).toBe('abc');
  });
});

describe('buildPmPowerPath', () => {
  const xAt = (i: number) => i * 10;
  const yPower = (w: number) => 300 - w;

  it('returns empty output when no samples have PM power', () => {
    const result = buildPmPowerPath(
      [makeSample({ powerW: 150 }), makeSample({ powerW: 160, pmPowerW: null })],
      xAt,
      yPower,
    );
    expect(result).toEqual({ pathD: '', singlePoints: [] });
  });

  it('splits segments across missing PM dropouts and preserves single points and 0 W readings', () => {
    const result = buildPmPowerPath(
      [
        makeSample({ pmPowerW: 180 }),
        makeSample({ pmPowerW: 200 }),
        makeSample({ pmPowerW: null }),
        makeSample({ pmPowerW: 220 }),
        makeSample({ pmPowerW: null }),
        makeSample({ pmPowerW: 0 }),
        makeSample({ pmPowerW: 100 }),
      ],
      xAt,
      yPower,
    );
    expect(result.pathD).toBe('M 0.0,120.0 L 10.0,100.0 M 50.0,300.0 L 60.0,200.0');
    expect(result.singlePoints).toEqual([{ x: 30, y: 80 }]);
  });
});

describe('resolvePmPairedToRoller', () => {
  const baseExtra = {
    page: 0xf1,
    servoPosition: 1400,
    target: 180,
    flywheelRevs: 0,
    temperature: 25,
    resistanceMode: 0x42,
  };

  it('prefers live extraInfo.powerMeterConnected over link configuration', () => {
    expect(
      resolvePmPairedToRoller({
        extraInfo: { ...baseExtra, powerMeterConnected: false },
        isPmLinkedToRoller: true,
      }),
    ).toBe(false);

    expect(
      resolvePmPairedToRoller({
        extraInfo: { ...baseExtra, powerMeterConnected: true },
        isPmLinkedToRoller: false,
      }),
    ).toBe(true);
  });

  it('falls back to isPmLinkedToRoller before extraInfo arrives', () => {
    expect(resolvePmPairedToRoller({ extraInfo: null, isPmLinkedToRoller: true })).toBe(true);
    expect(resolvePmPairedToRoller({ extraInfo: null, isPmLinkedToRoller: false })).toBe(false);
    expect(resolvePmPairedToRoller({ extraInfo: null })).toBe(false);
  });
});

describe('resolveRideAvgPower', () => {
  const stats = {
    ...EMPTY_RIDE_STATS,
    powerAvg3s: 150,
    powerAvg10s: 155,
    powerAvg30s: 160,
    pmPowerAvg3s: 190,
    pmPowerAvg10s: 195,
    pmPowerAvg30s: 200,
  };

  it('prefers PM averages across 3s, 10s, and 30s windows when PM is connected and populated', () => {
    expect(resolveRideAvgPower({ avgWindow: 3, rideStats: stats, pmConnected: true })).toEqual({
      avgPowerW: 190,
      rollerAvgPowerW: 150,
      source: 'pm',
    });
    expect(resolveRideAvgPower({ avgWindow: 10, rideStats: stats, pmConnected: true })).toEqual({
      avgPowerW: 195,
      rollerAvgPowerW: 155,
      source: 'pm',
    });
    expect(resolveRideAvgPower({ avgWindow: 30, rideStats: stats, pmConnected: true })).toEqual({
      avgPowerW: 200,
      rollerAvgPowerW: 160,
      source: 'pm',
    });
  });

  it('falls back to roller averages when PM is disconnected or PM averages are null', () => {
    expect(resolveRideAvgPower({ avgWindow: 3, rideStats: stats, pmConnected: false })).toEqual({
      avgPowerW: 150,
      rollerAvgPowerW: 150,
      source: 'roller',
    });
    expect(
      resolveRideAvgPower({
        avgWindow: 10,
        rideStats: { ...EMPTY_RIDE_STATS, powerAvg10s: 170 },
        pmConnected: true,
      }),
    ).toEqual({
      avgPowerW: 170,
      rollerAvgPowerW: 170,
      source: 'roller',
    });
  });
});

describe('buildCadencePath', () => {
  const xAt = (i: number) => i * 10;
  const yCadence = (rpm: number) => 120 - rpm;

  it('returns empty output when no samples have cadence', () => {
    expect(
      buildCadencePath([makeSample({ cadenceRpm: null }), makeSample({})], xAt, yCadence),
    ).toEqual({ pathD: '', singlePoints: [] });
  });

  it('splits segments across null cadence gaps and preserves single points and 0 rpm', () => {
    const result = buildCadencePath(
      [
        makeSample({ cadenceRpm: 85 }),
        makeSample({ cadenceRpm: 90 }),
        makeSample({ cadenceRpm: null }),
        makeSample({ cadenceRpm: 95 }),
        makeSample({ cadenceRpm: null }),
        makeSample({ cadenceRpm: 0 }),
        makeSample({ cadenceRpm: 70 }),
      ],
      xAt,
      yCadence,
    );
    expect(result.pathD).toBe('M 0.0,35.0 L 10.0,30.0 M 50.0,120.0 L 60.0,50.0');
    expect(result.singlePoints).toEqual([{ x: 30, y: 25 }]);
  });
});
