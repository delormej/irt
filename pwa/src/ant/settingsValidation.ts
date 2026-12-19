import { formatDeciMpsSpeed, parseSpeedToDeciMps, SpeedUnit } from './speedUnits';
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

export const SERVO_OFFSET_MIN_FEC = 0;
export const SERVO_OFFSET_MAX = 500;

export function validateServoOffset(raw: string, allowEmpty = false): string | null {
  return validateNumberField(raw, {
    min: SERVO_OFFSET_MIN_FEC,
    max: SERVO_OFFSET_MAX,
    integer: true,
    allowEmpty,
  });
}

export function validateGapOffset(raw: string): string | null {
  return validateNumberField(raw, {
    min: -200,
    max: 200,
    integer: true,
  });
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
