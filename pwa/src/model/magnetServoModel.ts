/**
 * Inside Ride e-Motion Eddy-Current (v2) Magnet Servo Physics & Control Model.
 *
 * Mirrors the exact equations and constants implemented in the nRF51 firmware:
 *   - `irt/firmware/emotion/libraries/magnet.c` (33-point LUT A(x), Smythe speed factor, k_gap, inverse solver)
 *   - `irt/firmware/emotion/libraries/power.c` (base drag/rolling power, 1-state virtual drum thermal ODE)
 *   - `irt/firmware/emotion/libraries/resistance.c` (servo offset, basic %, ERG, SIM, min adjust speed)
 *   - `irt/firmware/emotion/libraries/simulation.c` (aero wind, grade gravity, rolling resistance)
 *   - `irt/firmware/emotion/libraries/user_profile.c` (factory defaults)
 */

import { SERVO_LIMITS } from '../ant/irtProtocol';

export const MPS_TO_MPH = 2.23693629;
export const MPS_TO_KPH = 3.6;

export const MODEL_CONSTANTS = {
  PWM_PULSE_MIN: SERVO_LIMITS.PWM_PULSE_MIN, // 699 us physical PWM floor
  PWM_PULSE_MAX: SERVO_LIMITS.PWM_PULSE_MAX, // 2107 us physical PWM ceiling
  SERVO_MAX_RESISTANCE: SERVO_LIMITS.MAX_RESISTANCE, // 800 (closest to drum = max braking)
  SERVO_MIN_RESISTANCE: SERVO_LIMITS.MIN_RESISTANCE, // 1600 (zero engagement threshold)
  SERVO_PARKED_OFF: SERVO_LIMITS.PARKED_OFF, // 2000 (parked well away from drum)
  MAG_LUT_STEP: 25,
  MAG_V_PK0_MPS: 7.195, // Cold peak-force speed (m/s) ~16.09 mph
  MAG_ALPHA_AL: 0.004, // Aluminum resistivity temp coefficient (/deg C)
  MAG_K_GAP_MIN: 0.25,
  MAG_K_GAP_MAX: 2.5,
  THERMAL_C_DRUM: 2383.0, // J/K
  THERMAL_H0: 1.14, // W/K
  THERMAL_H1: 0.504, // W/(K * m/s)
  THERMAL_MAX_DELTA_T: 120.0, // deg C
  ROLLER_INERTIA_KG: 11.2, // kg effective rotational mass
  GRAVITY: 9.81, // m/s^2
  DEFAULT_DRAG: 0.015728, // N*s^2/m^2
  DEFAULT_RR: 15.018, // N
  DEFAULT_GAP_OFFSET: 0, // 0.1% steps (0 => 1.0x)
  DEFAULT_SERVO_OFFSET: 0,
  DEFAULT_TOTAL_WEIGHT_KG: 85.0,
  DEFAULT_SIM_C: 0.51, // A * Cw * rho (kg/m^3 * m^2)
  DEFAULT_SIM_CRR: 0.004,
  DEFAULT_MIN_ADJUST_SPEED_MPS: 4.0, // ~9.0 mph
  DEFAULT_ADJUST_SECONDS: 3,
  DEFAULT_AVERAGE_SECONDS: 3,
  DEFAULT_SMOOTHING_STEPS: 4,
} as const;

/**
 * 33-point magnetic engagement LUT A(x) for user servo positions 800, 825, ..., 1600.
 * Stored as A * 10 in firmware (0.1 W asymptote resolution); strictly decreasing.
 */
export const MAG_LUT_A10: readonly number[] = [
  5997, 5879, 5748, 5601, 5438, 5259, 5062, 4849, 4619, 4374, 4114,
  3843, 3563, 3277, 2989, 2702, 2420, 2146, 1885, 1638, 1408, 1197,
  1004, 832, 678, 543, 425, 323, 235, 161, 98, 45, 0,
];

export type MagnetType = 'large' | 'small';

export const MAG_SMALL_V_PK0_MPS = 9.377;
export const MAG_SMALL_MAX_RESISTANCE = 800;
export const MAG_SMALL_TARGET_TIME_MAG_ON_MS = 1630;
export const MAG_LARGE_TARGET_TIME_MAG_ON_MS = 1140;
export const LEGACY_MAG_SMALL_TARGET_TIME_MAG_ON_MS = 2230;
export const LEGACY_MAG_LARGE_TARGET_TIME_MAG_ON_MS = 1830;

/**
 * 33-point magnetic engagement LUT A(x) for legacy small 17x10 mm magnet
 * at user servo positions 800, 825, ..., 1600 (step 25, strictly decreasing, ends in 0).
 * Locked from stitched Phase 13B bench sweeps (102 clean holds, Dec 22 + Dec 23 2026).
 */
export const MAG_LUT_SMALL_A10: readonly number[] = [
  4902, 4873, 4818, 4726, 4611, 4453, 4258, 4034, 3775, 3480, 3161,
  2836, 2520, 2227, 1954, 1692, 1436, 1180,  935,  712,  525,  382,
   279,  207,  155,  117,   88,   65,   48,   34,   21,   10,    0,
];

/** Default 7 standard resistance levels (0 = parked off, 6 = max resistance). */
export const DEFAULT_STANDARD_LEVELS: readonly { level: number; userPos: number; label: string }[] = [
  { level: 0, userPos: 2000, label: 'Level 0 (Off)' },
  { level: 1, userPos: 1300, label: 'Level 1' },
  { level: 2, userPos: 1200, label: 'Level 2' },
  { level: 3, userPos: 1100, label: 'Level 3' },
  { level: 4, userPos: 1000, label: 'Level 4' },
  { level: 5, userPos: 900, label: 'Level 5' },
  { level: 6, userPos: 800, label: 'Level 6 (Max)' },
];

/** Recommended 7 standard resistance levels for legacy small 17x10 mm magnet (2000, 1300..800). */
export const SMALL_MAGNET_STANDARD_LEVELS: readonly {
  level: number;
  userPos: number;
  label: string;
}[] = [
  { level: 0, userPos: 2000, label: 'Level 0 (Off)' },
  { level: 1, userPos: 1300, label: 'Level 1' },
  { level: 2, userPos: 1200, label: 'Level 2' },
  { level: 3, userPos: 1100, label: 'Level 3' },
  { level: 4, userPos: 1000, label: 'Level 4' },
  { level: 5, userPos: 900, label: 'Level 5' },
  { level: 6, userPos: 800, label: 'Level 6 (Max)' },
];

export interface MagnetSpec {
  readonly id: MagnetType;
  readonly label: string;
  readonly diameterMm: number;
  readonly lutA10: readonly number[];
  readonly maxResistancePos: number;
  readonly vPk0Mps: number;
  readonly targetTimeMagOnMs: number;
  readonly standardLevels: readonly { level: number; userPos: number; label: string }[];
}

export const MAGNET_SPECS: Record<MagnetType, MagnetSpec> = {
  large: {
    id: 'large',
    label: 'Large (30 mm)',
    diameterMm: 30,
    lutA10: MAG_LUT_A10,
    maxResistancePos: MODEL_CONSTANTS.SERVO_MAX_RESISTANCE,
    vPk0Mps: MODEL_CONSTANTS.MAG_V_PK0_MPS,
    targetTimeMagOnMs: MAG_LARGE_TARGET_TIME_MAG_ON_MS,
    standardLevels: DEFAULT_STANDARD_LEVELS,
  },
  small: {
    id: 'small',
    label: 'Small (17 mm)',
    diameterMm: 17,
    lutA10: MAG_LUT_SMALL_A10,
    maxResistancePos: MAG_SMALL_MAX_RESISTANCE,
    vPk0Mps: MAG_SMALL_V_PK0_MPS,
    targetTimeMagOnMs: MAG_SMALL_TARGET_TIME_MAG_ON_MS,
    standardLevels: SMALL_MAGNET_STANDARD_LEVELS,
  },
};

export function getMagnetSpec(magnetType: MagnetType = 'large'): MagnetSpec {
  return magnetType === 'small' ? MAGNET_SPECS.small : MAGNET_SPECS.large;
}

export type TargetPowerStatus = 'at_power' | 'speed_too_low' | 'speed_too_high';

export type ExploreControlMode = 'servo' | 'erg' | 'sim';

export interface ModelSettings {
  drag: number; // ca_drag (N*s^2/m^2)
  rr: number; // ca_rr (N)
  gapOffset: number; // 0.1% steps (-200..200)
  servoOffset: number; // mechanical zero trim ticks
  drumDeltaTC: number; // virtual drum temp rise above ambient (0..60 deg C typical)
  totalWeightKg: number; // rider + bike weight for SIM mode
  simCrr: number; // road rolling resistance coeff (default 0.004)
  simAeroC: number; // effective frontal area * Cw * rho (default 0.51)
  minAdjustSpeedMps: number; // ERG/SIM safety cutoff (default 4.0 m/s)
  adjustSeconds: number; // ERG/SIM control loop period (s)
  averageSeconds: number; // smoothing window for speed/PM (1..4 s)
  smoothingSteps: number; // servo ramp rate (0 = instant, 1..20)
  magnetType?: MagnetType; // active magnet assembly ('large' 30 mm or 'small' 17 mm)
}

export const DEFAULT_MODEL_SETTINGS: ModelSettings = {
  drag: MODEL_CONSTANTS.DEFAULT_DRAG,
  rr: MODEL_CONSTANTS.DEFAULT_RR,
  gapOffset: MODEL_CONSTANTS.DEFAULT_GAP_OFFSET,
  servoOffset: MODEL_CONSTANTS.DEFAULT_SERVO_OFFSET,
  drumDeltaTC: 0,
  totalWeightKg: MODEL_CONSTANTS.DEFAULT_TOTAL_WEIGHT_KG,
  simCrr: MODEL_CONSTANTS.DEFAULT_SIM_CRR,
  simAeroC: MODEL_CONSTANTS.DEFAULT_SIM_C,
  minAdjustSpeedMps: MODEL_CONSTANTS.DEFAULT_MIN_ADJUST_SPEED_MPS,
  adjustSeconds: MODEL_CONSTANTS.DEFAULT_ADJUST_SECONDS,
  averageSeconds: MODEL_CONSTANTS.DEFAULT_AVERAGE_SECONDS,
  smoothingSteps: MODEL_CONSTANTS.DEFAULT_SMOOTHING_STEPS,
  magnetType: 'large',
};

export interface OperatingPointBreakdown {
  speedMps: number;
  speedMph: number;
  speedKph: number;
  userServoPos: number;
  actualServoPos: number;
  basicPct: number;
  kGap: number;
  amplitudeW: number;
  speedFactor: number;
  vPkMps: number;
  baseWatts: number;
  magnetWatts: number;
  totalWatts: number;
  targetWatts: number | null;
  status: TargetPowerStatus;
  belowMinAdjustSpeed: boolean;
  steadyStateDeltaTC: number;
}

export function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

/**
 * Multiplicative magnetic gap calibration factor k_gap in [0.25, 2.50].
 * gapOffset of 0 or -1 returns nominal 1.0; each +1 step adds +0.1%.
 */
export function kGapFromOffset(gapOffset: number): number {
  if (!Number.isFinite(gapOffset) || gapOffset === 0 || gapOffset === -1) {
    return 1.0;
  }
  return clamp(1.0 + gapOffset / 1000.0, MODEL_CONSTANTS.MAG_K_GAP_MIN, MODEL_CONSTANTS.MAG_K_GAP_MAX);
}

/**
 * Evaluates the magnetic amplitude LUT A(x) in watts at user servo position (maxResistancePos..2000).
 * Positions at or below `spec.maxResistancePos` saturate flat at `lutA10[0] * 0.1`.
 */
export function eddyAOfX(userPos: number, magnetType: MagnetType = 'large'): number {
  const spec = getMagnetSpec(magnetType);
  if (!Number.isFinite(userPos) || userPos >= MODEL_CONSTANTS.SERVO_MIN_RESISTANCE) {
    return 0;
  }
  if (userPos <= spec.maxResistancePos) {
    return spec.lutA10[0] * 0.1;
  }

  const offset = userPos - spec.maxResistancePos;
  const idx = Math.min(
    spec.lutA10.length - 2,
    Math.floor(offset / MODEL_CONSTANTS.MAG_LUT_STEP),
  );
  const rem = offset - idx * MODEL_CONSTANTS.MAG_LUT_STEP;
  const a0 = spec.lutA10[idx];
  const a1 = spec.lutA10[idx + 1];
  const a10 = a0 + (a1 - a0) * (rem / MODEL_CONSTANTS.MAG_LUT_STEP);
  return a10 * 0.1;
}

/**
 * Evaluates thermal-compensated Smythe peak-force speed v_pk(T) = v_pk0 * (1 + alpha_Al * deltaT).
 */
export function thermalVPkMps(
  drumDeltaTC: number,
  vPk0?: number,
  magnetType: MagnetType = 'large',
): number {
  const baseVPk0 = vPk0 ?? getMagnetSpec(magnetType).vPk0Mps;
  const dt = Math.max(0, Number.isFinite(drumDeltaTC) ? drumDeltaTC : 0);
  return baseVPk0 * (1.0 + MODEL_CONSTANTS.MAG_ALPHA_AL * dt);
}

/**
 * Evaluates dimensionless Smythe eddy-current speed factor v^2 / (v_pk(T)^2 + v^2) in [0, 1).
 */
export function eddySpeedFactor(
  speedMps: number,
  drumDeltaTC = 0,
  vPk0?: number,
  magnetType: MagnetType = 'large',
): number {
  if (!(speedMps > 0)) return 0;
  const vPk = thermalVPkMps(drumDeltaTC, vPk0, magnetType);
  const v2 = speedMps * speedMps;
  return v2 / (vPk * vPk + v2);
}

/**
 * Base mechanical resistance (tire-on-roller rolling resistance + drum/wheel windage drag).
 * P_base(v) = max(0, (K_drag * v^2 + F_rr) * v)
 */
export function baseResistanceWatts(speedMps: number, drag: number, rr: number): number {
  if (!(speedMps > 0)) return 0;
  const w = (drag * speedMps * speedMps + rr) * speedMps;
  return w > 0 ? w : 0;
}

/**
 * Eddy-current magnetic braking power P_mag(x, v, T).
 */
export function magnetResistanceWatts(
  speedMps: number,
  userPos: number,
  gapOffset = 0,
  drumDeltaTC = 0,
  magnetType: MagnetType = 'large',
): number {
  if (!(speedMps > 0) || userPos >= MODEL_CONSTANTS.SERVO_MIN_RESISTANCE) {
    return 0;
  }
  return (
    kGapFromOffset(gapOffset) *
    eddyAOfX(userPos, magnetType) *
    eddySpeedFactor(speedMps, drumDeltaTC, undefined, magnetType)
  );
}

/**
 * Actual hardware PWM servo command sent to the actuator: userPos + servoOffset.
 * Matches `resistance_position_set` clamping in firmware `resistance.c`:
 *   - Physical park (2000) stays pinned at 2000 regardless of servoOffset (Option A).
 *   - Active positions clamp lower user bound to `spec.maxResistancePos` and PWM to [699, 2107].
 */
export function actualServoPosition(
  userPos: number,
  servoOffset = 0,
  magnetType: MagnetType = 'large',
): number {
  const spec = getMagnetSpec(magnetType);
  const user = Math.round(userPos);
  const offset = Math.round(servoOffset);
  if (user === MODEL_CONSTANTS.SERVO_PARKED_OFF) {
    return MODEL_CONSTANTS.SERVO_PARKED_OFF;
  }
  if (
    user !== MODEL_CONSTANTS.SERVO_MIN_RESISTANCE &&
    user + offset > MODEL_CONSTANTS.SERVO_PARKED_OFF
  ) {
    return MODEL_CONSTANTS.SERVO_PARKED_OFF;
  }
  const clampedUser = Math.max(spec.maxResistancePos, user);
  return clamp(clampedUser + offset, MODEL_CONSTANTS.PWM_PULSE_MIN, MODEL_CONSTANTS.PWM_PULSE_MAX);
}

/**
 * Converts user servo position (maxResistancePos..2000) to Basic Resistance % (0..100).
 */
export function basicPercentFromUserPos(
  userPos: number,
  magnetType: MagnetType = 'large',
): number {
  const spec = getMagnetSpec(magnetType);
  if (userPos >= MODEL_CONSTANTS.SERVO_MIN_RESISTANCE) return 0;
  if (userPos <= spec.maxResistancePos) return 100;
  const span = MODEL_CONSTANTS.SERVO_MIN_RESISTANCE - spec.maxResistancePos;
  return ((MODEL_CONSTANTS.SERVO_MIN_RESISTANCE - userPos) / span) * 100;
}

/**
 * Converts Basic Resistance % (0..100) to user servo position, matching `resistance_pct_set`.
 */
export function userPosFromBasicPercent(
  percent: number,
  magnetType: MagnetType = 'large',
): number {
  const spec = getMagnetSpec(magnetType);
  if (percent <= 0) return MODEL_CONSTANTS.SERVO_PARKED_OFF;
  if (percent >= 100) return spec.maxResistancePos;
  const span = MODEL_CONSTANTS.SERVO_MIN_RESISTANCE - spec.maxResistancePos;
  return Math.round(MODEL_CONSTANTS.SERVO_MIN_RESISTANCE - span * (percent / 100));
}

/**
 * Exact LUT inverse: finds user servo position for desired magnetic watts at given speed & temp.
 */
export function solveServoForMagWatts(
  speedMps: number,
  magWatts: number,
  gapOffset = 0,
  drumDeltaTC = 0,
  magnetType: MagnetType = 'large',
): { userPos: number; status: TargetPowerStatus } {
  const spec = getMagnetSpec(magnetType);
  if (!(magWatts > 0)) {
    return {
      userPos: MODEL_CONSTANTS.SERVO_MIN_RESISTANCE,
      status: magWatts < 0 ? 'speed_too_high' : 'at_power',
    };
  }

  const denom =
    kGapFromOffset(gapOffset) * eddySpeedFactor(speedMps, drumDeltaTC, undefined, magnetType);
  if (!(denom > 0)) {
    return { userPos: spec.maxResistancePos, status: 'speed_too_low' };
  }

  const aTarget10 = (magWatts / denom) * 10.0;
  if (aTarget10 > spec.lutA10[0]) {
    return { userPos: spec.maxResistancePos, status: 'speed_too_low' };
  }

  let lo = 0;
  let hi = spec.lutA10.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (spec.lutA10[mid] >= aTarget10) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const aLo = spec.lutA10[lo];
  const aHi = spec.lutA10[hi];
  const span = aLo - aHi;
  const frac = clamp((aLo - aTarget10) / span, 0, 1);

  const rawPos =
    spec.maxResistancePos +
    lo * MODEL_CONSTANTS.MAG_LUT_STEP +
    Math.floor(frac * MODEL_CONSTANTS.MAG_LUT_STEP + 0.5);

  const userPos = clamp(
    rawPos,
    spec.maxResistancePos,
    MODEL_CONSTANTS.SERVO_MIN_RESISTANCE,
  );

  return { userPos, status: 'at_power' };
}

/**
 * Computes road-load target watts in Course Simulation (Grade) mode (`simulation.c`).
 * Note: gradePct is in percent (e.g., 5 = 5% climb = 0.05 slope).
 */
export function simulationTargetWatts(
  speedMps: number,
  totalWeightKg: number,
  gradePct: number,
  simCrr: number = MODEL_CONSTANTS.DEFAULT_SIM_CRR,
  simAeroC: number = MODEL_CONSTANTS.DEFAULT_SIM_C,
  windMps = 0,
  draftingFactor = 1.0,
): number {
  if (!(speedMps > 0)) return 0;
  const vRel = speedMps + windMps;
  const windForce = 0.5 * simAeroC * vRel * vRel * draftingFactor;
  const rrForce = totalWeightKg * MODEL_CONSTANTS.GRAVITY * simCrr;
  const gradeSlope = gradePct / 100.0;
  const gravityForce = totalWeightKg * MODEL_CONSTANTS.GRAVITY * gradeSlope;
  return (windForce + rrForce + gravityForce) * speedMps;
}

/**
 * Steady-state drum temperature rise above ambient (deg C) at constant speed & magnetic watts.
 */
export function steadyStateDrumDeltaT(speedMps: number, magWatts: number): number {
  if (!(magWatts > 0)) return 0;
  const vSafe = Math.max(0, speedMps);
  const coolingPerDeg = MODEL_CONSTANTS.THERMAL_H0 + MODEL_CONSTANTS.THERMAL_H1 * vSafe;
  return clamp(magWatts / coolingPerDeg, 0, MODEL_CONSTANTS.THERMAL_MAX_DELTA_T);
}

/**
 * Simulates the 1-state virtual drum thermal ODE over `durationMinutes` at fixed speed and servo.
 */
export function simulateThermalWarmup(
  speedMps: number,
  userServoPos: number,
  settings: Pick<ModelSettings, 'gapOffset' | 'magnetType'>,
  durationMinutes = 15,
  stepSec = 10,
): { minute: number; deltaTC: number; magWatts: number; vPkMps: number }[] {
  const magnetType: MagnetType = settings.magnetType ?? 'large';
  const totalSteps = Math.max(1, Math.round((durationMinutes * 60) / stepSec));
  const series: { minute: number; deltaTC: number; magWatts: number; vPkMps: number }[] = [];
  let deltaT = 0;

  for (let i = 0; i <= totalSteps; i += 1) {
    const pMag = magnetResistanceWatts(
      speedMps,
      userServoPos,
      settings.gapOffset,
      deltaT,
      magnetType,
    );
    if (i % 3 === 0 || i === totalSteps) {
      series.push({
        minute: (i * stepSec) / 60,
        deltaTC: deltaT,
        magWatts: pMag,
        vPkMps: thermalVPkMps(deltaT, undefined, magnetType),
      });
    }
    const cooling = (MODEL_CONSTANTS.THERMAL_H0 + MODEL_CONSTANTS.THERMAL_H1 * Math.max(0, speedMps)) * deltaT;
    deltaT = clamp(
      deltaT + (stepSec * (pMag - cooling)) / MODEL_CONSTANTS.THERMAL_C_DRUM,
      0,
      MODEL_CONSTANTS.THERMAL_MAX_DELTA_T,
    );
  }
  return series;
}

/**
 * Evaluates full operating point for any exploration mode at a given speed and control target.
 */
export function evaluateOperatingPoint(params: {
  mode: ExploreControlMode;
  speedMps: number;
  servoPos: number;
  ergWatts: number;
  gradePct: number;
  settings: ModelSettings;
}): OperatingPointBreakdown {
  const { mode, speedMps, servoPos, ergWatts, gradePct, settings } = params;
  const magnetType: MagnetType = settings.magnetType ?? 'large';
  const spec = getMagnetSpec(magnetType);
  const v = Math.max(0, speedMps);
  const pBase = baseResistanceWatts(v, settings.drag, settings.rr);
  const belowMinSpeed = mode !== 'servo' && v < settings.minAdjustSpeedMps;

  let userPos = clamp(
    Math.round(servoPos),
    spec.maxResistancePos,
    MODEL_CONSTANTS.SERVO_PARKED_OFF,
  );
  let status: TargetPowerStatus = 'at_power';
  let targetWatts: number | null = null;

  if (mode === 'erg') {
    targetWatts = Math.max(0, ergWatts);
    if (belowMinSpeed) {
      userPos = MODEL_CONSTANTS.SERVO_MIN_RESISTANCE;
      status = 'speed_too_low';
    } else {
      const solved = solveServoForMagWatts(
        v,
        targetWatts - pBase,
        settings.gapOffset,
        settings.drumDeltaTC,
        magnetType,
      );
      userPos = solved.userPos;
      status = solved.status;
    }
  } else if (mode === 'sim') {
    targetWatts = simulationTargetWatts(
      v,
      settings.totalWeightKg,
      gradePct,
      settings.simCrr,
      settings.simAeroC,
    );
    if (belowMinSpeed) {
      userPos = MODEL_CONSTANTS.SERVO_MIN_RESISTANCE;
      status = 'speed_too_low';
    } else {
      const reqMag = Math.max(0, targetWatts - pBase);
      const solved = solveServoForMagWatts(
        v,
        targetWatts < pBase ? -1 : reqMag,
        settings.gapOffset,
        settings.drumDeltaTC,
        magnetType,
      );
      userPos = solved.userPos;
      status = targetWatts < pBase ? 'speed_too_high' : solved.status;
    }
  }

  const pMag = magnetResistanceWatts(
    v,
    userPos,
    settings.gapOffset,
    settings.drumDeltaTC,
    magnetType,
  );
  const pTotal = Math.max(0, pBase + pMag);

  return {
    speedMps: v,
    speedMph: v * MPS_TO_MPH,
    speedKph: v * MPS_TO_KPH,
    userServoPos: userPos,
    actualServoPos: actualServoPosition(userPos, settings.servoOffset, magnetType),
    basicPct: basicPercentFromUserPos(userPos, magnetType),
    kGap: kGapFromOffset(settings.gapOffset),
    amplitudeW: eddyAOfX(userPos, magnetType),
    speedFactor: eddySpeedFactor(v, settings.drumDeltaTC, undefined, magnetType),
    vPkMps: thermalVPkMps(settings.drumDeltaTC, undefined, magnetType),
    baseWatts: pBase,
    magnetWatts: pMag,
    totalWatts: pTotal,
    targetWatts,
    status,
    belowMinAdjustSpeed: belowMinSpeed,
    steadyStateDeltaTC: steadyStateDrumDeltaT(v, pMag),
  };
}
