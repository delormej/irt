import {
  KPH_PER_MPS,
  MPH_PER_MPS,
  displaySpeedToMps,
  formatDeciMpsSpeed,
  parseSpeedToDeciMps,
  SpeedUnit,
} from './speedUnits';
import { formatWeightFromKg, parseWeightToKg, WeightUnit } from './weightUnits';

export interface RangeSpec {
  min: number;
  max: number;
  integer?: boolean;
  allowEmpty?: boolean;
  exclusiveMin?: boolean;
  unit?: string;
}

export function validateNumberField(raw: string, spec: RangeSpec): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return spec.allowEmpty ? null : 'Required';
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    return 'Enter a valid number';
  }
  if (spec.integer && !Number.isInteger(num)) {
    return 'Must be a whole number';
  }
  const suffix = spec.unit ? ` ${spec.unit}` : '';
  const tooLow = spec.exclusiveMin ? num <= spec.min : num < spec.min;
  if (tooLow || num > spec.max) {
    const minStr = spec.exclusiveMin ? `>${spec.min}` : `${spec.min}`;
    return `Must be ${minStr}–${spec.max}${suffix}`;
  }
  return null;
}

export function validateDrag(raw: string, allowEmpty = false): string | null {
  return validateNumberField(raw, {
    min: 0,
    max: 0.065534,
    exclusiveMin: true,
    allowEmpty,
  });
}

export function validateRr(raw: string, allowEmpty = false): string | null {
  return validateNumberField(raw, {
    min: 0,
    max: 65.534,
    exclusiveMin: true,
    allowEmpty,
    unit: 'N',
  });
}

export const SERVO_OFFSET_MIN_FEC = -200;
export const SERVO_OFFSET_MAX = 500;

export function validateServoOffset(raw: string, allowEmpty = false): string | null {
  const err = validateNumberField(raw, {
    min: SERVO_OFFSET_MIN_FEC,
    max: SERVO_OFFSET_MAX,
    integer: true,
    allowEmpty,
  });
  if (err) return err;
  const trimmed = raw.trim();
  if (trimmed && Number(trimmed) === -1) {
    return '-1 is reserved; use -2 or 0';
  }
  return null;
}

export function validateGapOffset(raw: string): string | null {
  const err = validateNumberField(raw, {
    min: -500,
    max: 1000,
    integer: true,
  });
  if (err) return err;
  if (Number(raw.trim()) === -1) {
    return '-1 is reserved; use -2 or 0';
  }
  return null;
}

export function validateWheelSizeMm(raw: string, allowEmpty = false): string | null {
  return validateNumberField(raw, {
    min: 1000,
    max: 3000,
    integer: true,
    allowEmpty,
    unit: 'mm',
  });
}

export function validateWeightRange(
  raw: string,
  unit: WeightUnit,
  minKg: number,
  maxKg: number,
  allowEmpty = false,
): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return allowEmpty ? null : 'Required';
  }
  const kg = parseWeightToKg(trimmed, unit);
  if (kg === undefined) {
    return 'Enter a valid number';
  }
  if (kg < minKg || kg > maxKg) {
    return `Must be ${formatWeightFromKg(minKg, unit)}–${formatWeightFromKg(maxKg, unit)} ${unit}`;
  }
  return null;
}

export function validateTotalWeight(raw: string, unit: WeightUnit): string | null {
  return validateWeightRange(raw, unit, 20, 250, false);
}

export function validateRiderWeight(raw: string, unit: WeightUnit, allowEmpty = false): string | null {
  return validateWeightRange(raw, unit, 20, 250, allowEmpty);
}

export function validateBikeWeight(raw: string, unit: WeightUnit, allowEmpty = false): string | null {
  return validateWeightRange(raw, unit, 0, 50.95, allowEmpty);
}

export function validatePmAntId(raw: string, isSpecificMode: boolean): string | null {
  if (!isSpecificMode) return null;
  return validateNumberField(raw, {
    min: 1,
    max: 65534,
    integer: true,
  });
}

export function validateAdjustSeconds(raw: string): string | null {
  return validateNumberField(raw, {
    min: 0,
    max: 254,
    integer: true,
    unit: 's',
  });
}

export function validateAverageSeconds(raw: string): string | null {
  return validateNumberField(raw, {
    min: 1,
    max: 4,
    integer: true,
    unit: 's',
  });
}

/**
 * Non-blocking warning when the periodic adjust interval is shorter than the
 * averaging window (adjust === 0 disables the periodic timer, so it does not warn).
 */
export function warnAdjustBelowAverage(adjustRaw: string, averageRaw: string): string | null {
  if (validateAdjustSeconds(adjustRaw) !== null || validateAverageSeconds(averageRaw) !== null) {
    return null;
  }
  const adjust = Number(adjustRaw.trim());
  const average = Number(averageRaw.trim());
  if (adjust > 0 && adjust < average) {
    return `Adjust (${adjust}s) is lower than Average (${average}s): overlapping samples can lag or oscillate in ERG/SIM. Recommended: Adjust ≥ Average.`;
  }
  return null;
}

export function validateSmoothingSteps(raw: string): string | null {
  return validateNumberField(raw, {
    min: 0,
    max: 20,
    integer: true,
  });
}

export function validateMinSpeed(raw: string, unit: SpeedUnit): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return 'Required';
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    return 'Enter a valid number';
  }
  const deciMps = parseSpeedToDeciMps(trimmed, unit);
  if (deciMps === undefined || num < 0 || deciMps < 0 || deciMps > 254) {
    return `Must be 0–${formatDeciMpsSpeed(254, unit)} ${unit}`;
  }
  return null;
}

export function validateServoPosition(val: number): string | null {
  if (!Number.isFinite(val) || !Number.isInteger(val) || val < 699 || val > 2107) {
    return 'Must be 699–2107';
  }
  return null;
}

export function validateErgWatts(raw: string): string | null {
  return validateNumberField(raw, {
    min: 0,
    max: 4000,
    unit: 'W',
  });
}

export function validateBasicPercent(raw: string): string | null {
  return validateNumberField(raw, {
    min: 0,
    max: 100,
    unit: '%',
  });
}

export function validateGradePercent(raw: string): string | null {
  return validateNumberField(raw, {
    min: -200,
    max: 200,
    unit: '%',
  });
}

export function validateCrr(raw: string): string | null {
  return validateNumberField(raw, {
    min: 0,
    max: 0.0127,
  });
}

export function validateWindCoeff(raw: string): string | null {
  return validateNumberField(raw, {
    min: 0,
    max: 1.86,
    unit: 'kg/m',
  });
}

export function validateWindSpeedKmh(raw: string): string | null {
  return validateNumberField(raw, {
    min: -127,
    max: 127,
    unit: 'km/h',
  });
}

export function validateWindSpeed(raw: string, unit: SpeedUnit): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return 'Required';
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    return 'Enter a valid number';
  }
  const kmh = displaySpeedToMps(num, unit) * KPH_PER_MPS;
  if (kmh < -127 || kmh > 127) {
    const maxDisplay =
      unit === 'mph' ? ((127 / KPH_PER_MPS) * MPH_PER_MPS).toFixed(1) : '127';
    return `Must be -${maxDisplay}–${maxDisplay} ${unit}`;
  }
  return null;
}

export function validateDraftingFactor(raw: string): string | null {
  return validateNumberField(raw, {
    min: 0,
    max: 1,
  });
}

export type PmPairingMode = 'auto' | 'specific' | 'disabled';

export interface PowerAdjustWriteResolution {
  powerMeterId: number;
  persist: boolean;
  keptTemporarilyUnpaired: boolean;
}

/**
 * Resolves the Page 0xF3 powerMeterId and persist flag when saving adjust/smoothing settings.
 *
 * While the roller's external PM is temporarily unpaired (`tempUnpairedPmId !== null`) and
 * the mode stays `disabled`, keep `powerMeterId = 0xFFFF` and force `persist = false` so
 * editing adjust/average/smoothing never silently re-pairs the saved PM and never overwrites
 * the saved pairing in flash when "Persist to Flash" is checked.
 *
 * Switching explicitly to `specific` or `auto` exits temporary-unpair mode and honors `persistSettings`.
 */
export function resolvePowerAdjustWrite(params: {
  pmMode: PmPairingMode;
  pmIdInput: string;
  persistSettings: boolean;
  tempUnpairedPmId: number | null;
}): PowerAdjustWriteResolution {
  const { pmMode, pmIdInput, persistSettings, tempUnpairedPmId } = params;
  if (tempUnpairedPmId !== null && pmMode === 'disabled') {
    return {
      powerMeterId: 0xffff,
      persist: false,
      keptTemporarilyUnpaired: true,
    };
  }
  const powerMeterId =
    pmMode === 'auto' ? 0 : pmMode === 'disabled' ? 0xffff : Number(pmIdInput);
  return {
    powerMeterId,
    persist: persistSettings,
    keptTemporarilyUnpaired: false,
  };
}
