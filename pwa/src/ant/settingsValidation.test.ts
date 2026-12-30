import { describe, expect, it } from 'vitest';
import {
  SERVO_OFFSET_MAX,
  SERVO_OFFSET_MIN_FEC,
  resolvePowerAdjustWrite,
  validateAdjustSeconds,
  validateAverageSeconds,
  validateBasicPercent,
  validateBikeWeight,
  validateCrr,
  validateDrag,
  validateDraftingFactor,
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
  validateWindCoeff,
  validateWindSpeed,
  validateWindSpeedKmh,
  warnAdjustBelowAverage,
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

  it('validates servo offset (signed -200..500, -1 reserved), gap offset, and wheel size', () => {
    expect(SERVO_OFFSET_MIN_FEC).toBe(-200);
    expect(SERVO_OFFSET_MAX).toBe(500);
    expect(validateServoOffset('-200')).toBeNull();
    expect(validateServoOffset('-150')).toBeNull();
    expect(validateServoOffset('-101')).toBeNull();
    expect(validateServoOffset('-2')).toBeNull();
    expect(validateServoOffset('0')).toBeNull();
    expect(validateServoOffset('40')).toBeNull();
    expect(validateServoOffset('500')).toBeNull();
    expect(validateServoOffset('', true)).toBeNull();
    expect(validateServoOffset('-1')).toBe('-1 is reserved; use -2 or 0');
    expect(validateServoOffset('-201')).not.toBeNull();
    expect(validateServoOffset('501')).not.toBeNull();
    expect(validateServoOffset('-')).not.toBeNull();
    expect(validateServoOffset('-12.5')).not.toBeNull();
    expect(validateServoOffset('12.5')).not.toBeNull();
    expect(validateServoOffset('32618')).not.toBeNull();

    expect(validateGapOffset('-500')).toBeNull();
    expect(validateGapOffset('-250')).toBeNull();
    expect(validateGapOffset('-50')).toBeNull();
    expect(validateGapOffset('-2')).toBeNull();
    expect(validateGapOffset('0')).toBeNull();
    expect(validateGapOffset('120')).toBeNull();
    expect(validateGapOffset('1000')).toBeNull();
    expect(validateGapOffset('-1')).toBe('-1 is reserved; use -2 or 0');
    expect(validateGapOffset('12.5')).not.toBeNull();
    expect(validateGapOffset('-501')).not.toBeNull();
    expect(validateGapOffset('1001')).not.toBeNull();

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

  it('warns without blocking when adjust seconds is positive and lower than average seconds', () => {
    expect(warnAdjustBelowAverage('2', '3')).toContain('Adjust (2s) is lower than Average (3s)');
    expect(warnAdjustBelowAverage('1', '4')).toContain('Adjust (1s) is lower than Average (4s)');
    expect(warnAdjustBelowAverage('3', '3')).toBeNull();
    expect(warnAdjustBelowAverage('5', '3')).toBeNull();
    // adjust === 0 disables the periodic timer, so it should not warn
    expect(warnAdjustBelowAverage('0', '3')).toBeNull();
    // Invalid fields are handled by field errors instead of the cross-field warning
    expect(warnAdjustBelowAverage('', '3')).toBeNull();
    expect(warnAdjustBelowAverage('1', '5')).toBeNull();
    expect(warnAdjustBelowAverage('1.5', '3')).toBeNull();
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

  it('validates Simulation road & wind fields (Crr, wind coeff, wind speed, drafting)', () => {
    expect(validateCrr('0')).toBeNull();
    expect(validateCrr('0.0040')).toBeNull();
    expect(validateCrr('0.0127')).toBeNull();
    expect(validateCrr('-0.001')).not.toBeNull();
    expect(validateCrr('0.0128')).not.toBeNull();

    expect(validateWindCoeff('0')).toBeNull();
    expect(validateWindCoeff('0.51')).toBeNull();
    expect(validateWindCoeff('1.86')).toBeNull();
    expect(validateWindCoeff('-0.1')).not.toBeNull();
    expect(validateWindCoeff('1.87')).not.toBeNull();

    expect(validateWindSpeedKmh('-127')).toBeNull();
    expect(validateWindSpeedKmh('0')).toBeNull();
    expect(validateWindSpeedKmh('127')).toBeNull();
    expect(validateWindSpeedKmh('-128')).not.toBeNull();
    expect(validateWindSpeedKmh('128')).not.toBeNull();

    expect(validateWindSpeed('0', 'kph')).toBeNull();
    expect(validateWindSpeed('-127', 'kph')).toBeNull();
    expect(validateWindSpeed('127', 'kph')).toBeNull();
    expect(validateWindSpeed('128', 'kph')).not.toBeNull();
    expect(validateWindSpeed('78.9', 'mph')).toBeNull();
    expect(validateWindSpeed('-78.9', 'mph')).toBeNull();
    expect(validateWindSpeed('80', 'mph')).not.toBeNull();

    expect(validateDraftingFactor('0')).toBeNull();
    expect(validateDraftingFactor('0.65')).toBeNull();
    expect(validateDraftingFactor('1')).toBeNull();
    expect(validateDraftingFactor('-0.01')).not.toBeNull();
    expect(validateDraftingFactor('1.01')).not.toBeNull();
  });

  it('keeps Page 0xF3 writes temporarily unpaired (0xFFFF, persist=false) without overwriting flash', () => {
    // While temporarily unpaired, editing adjust/avg and clicking Write 0xF3 keeps 0xFFFF & persist=false
    expect(
      resolvePowerAdjustWrite({
        pmMode: 'disabled',
        pmIdInput: '40894',
        persistSettings: true,
        tempUnpairedPmId: 40894,
      }),
    ).toEqual({
      powerMeterId: 0xffff,
      persist: false,
      keptTemporarilyUnpaired: true,
    });

    // Explicitly re-selecting Specific ID exits temporary-unpair mode and honors persistSettings
    expect(
      resolvePowerAdjustWrite({
        pmMode: 'specific',
        pmIdInput: '40894',
        persistSettings: true,
        tempUnpairedPmId: 40894,
      }),
    ).toEqual({
      powerMeterId: 40894,
      persist: true,
      keptTemporarilyUnpaired: false,
    });

    // Explicitly choosing Auto-connect exits temporary-unpair mode
    expect(
      resolvePowerAdjustWrite({
        pmMode: 'auto',
        pmIdInput: '40894',
        persistSettings: false,
        tempUnpairedPmId: 40894,
      }),
    ).toEqual({
      powerMeterId: 0,
      persist: false,
      keptTemporarilyUnpaired: false,
    });

    // Permanent disable when NOT in temporary-unpair mode still honors persistSettings=true
    expect(
      resolvePowerAdjustWrite({
        pmMode: 'disabled',
        pmIdInput: '40894',
        persistSettings: true,
        tempUnpairedPmId: null,
      }),
    ).toEqual({
      powerMeterId: 0xffff,
      persist: true,
      keptTemporarilyUnpaired: false,
    });
  });
});
