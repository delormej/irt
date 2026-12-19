import { describe, expect, it } from 'vitest';
import {
  validateAdjustSeconds,
  validateAverageSeconds,
  validateBasicPercent,
  validateBikeWeight,
  validateDrag,
  validateErgWatts,
  validateGapOffset,
  validateGradePercent,
  validateMinSpeed,
  validatePmAntId,
  validateRiderWeight,
  validateRr,
  validateServoOffset,
  validateServoPosition,
  validateSmoothingSteps,
  validateTotalWeight,
  validateWheelSizeMm,
} from './settingsValidation';

describe('settingsValidation', () => {
  it('validates drag and rr wire limits', () => {
    expect(validateDrag('0.015728')).toBeNull();
    expect(validateDrag('0')).not.toBeNull();
    expect(validateDrag('0.065535')).not.toBeNull();
    expect(validateDrag('', true)).toBeNull();

    expect(validateRr('15.018')).toBeNull();
    expect(validateRr('0')).not.toBeNull();
    expect(validateRr('65.535')).not.toBeNull();
  });

  it('validates servo offset, gap offset, and wheel size', () => {
    expect(validateServoOffset('0')).toBeNull();
    expect(validateServoOffset('40')).toBeNull();
    expect(validateServoOffset('500')).toBeNull();
    expect(validateServoOffset('-1')).not.toBeNull();
    expect(validateServoOffset('501')).not.toBeNull();
    expect(validateServoOffset('12.5')).not.toBeNull();

    expect(validateGapOffset('0')).toBeNull();
    expect(validateGapOffset('-50')).toBeNull();
    expect(validateGapOffset('12.5')).not.toBeNull();
    expect(validateGapOffset('-250')).not.toBeNull();

    expect(validateWheelSizeMm('2107')).toBeNull();
    expect(validateWheelSizeMm('', true)).toBeNull();
    expect(validateWheelSizeMm('500')).not.toBeNull();
    expect(validateWheelSizeMm('2107.5')).not.toBeNull();
  });

  it('validates rider, bike, and total weights in both kg and lbs', () => {
    expect(validateRiderWeight('75', 'kg')).toBeNull();
    expect(validateRiderWeight('165', 'lbs')).toBeNull();
    expect(validateRiderWeight('10', 'kg')).not.toBeNull();

    expect(validateBikeWeight('9.0', 'kg')).toBeNull();
    expect(validateBikeWeight('52', 'kg')).not.toBeNull();
    expect(validateBikeWeight('115', 'lbs')).not.toBeNull();

    expect(validateTotalWeight('185', 'lbs')).toBeNull();
    expect(validateTotalWeight('600', 'lbs')).not.toBeNull();
  });

  it('validates Page 0xF3 power adjust parameters and integer requirements', () => {
    expect(validatePmAntId('0', false)).toBeNull();
    expect(validatePmAntId('0', true)).not.toBeNull();
    expect(validatePmAntId('12345', true)).toBeNull();
    expect(validatePmAntId('65535', true)).not.toBeNull();

    expect(validateAdjustSeconds('3')).toBeNull();
    expect(validateAdjustSeconds('255')).not.toBeNull();

    expect(validateAverageSeconds('3')).toBeNull();
    expect(validateAverageSeconds('0')).not.toBeNull();
    expect(validateAverageSeconds('5')).not.toBeNull();
    expect(validateAverageSeconds('2.5')).not.toBeNull();

    expect(validateSmoothingSteps('0')).toBeNull();
    expect(validateSmoothingSteps('20')).toBeNull();
    expect(validateSmoothingSteps('21')).not.toBeNull();
    expect(validateSmoothingSteps('3.5')).not.toBeNull();

    expect(validateMinSpeed('0', 'kph')).toBeNull();
    expect(validateMinSpeed('14.4', 'kph')).toBeNull();
    expect(validateMinSpeed('91.4', 'kph')).toBeNull();
    expect(validateMinSpeed('95', 'kph')).not.toBeNull();
    expect(validateMinSpeed('-1', 'kph')).not.toBeNull();
    expect(validateMinSpeed('9.0', 'mph')).toBeNull();
    expect(validateMinSpeed('56.8', 'mph')).toBeNull();
    expect(validateMinSpeed('60', 'mph')).not.toBeNull();
  });

  it('validates bench control inputs', () => {
    expect(validateServoPosition(1100)).toBeNull();
    expect(validateServoPosition(500)).not.toBeNull();
    expect(validateErgWatts('250')).toBeNull();
    expect(validateErgWatts('4500')).not.toBeNull();
    expect(validateBasicPercent('50')).toBeNull();
    expect(validateBasicPercent('105')).not.toBeNull();
    expect(validateGradePercent('-10')).toBeNull();
    expect(validateGradePercent('250')).not.toBeNull();
  });
});
