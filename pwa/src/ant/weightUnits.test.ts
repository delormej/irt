import { describe, expect, it } from 'vitest';
import {
  convertWeightInput,
  displayToKg,
  formatWeightFromKg,
  kgToDisplay,
  parseWeightToKg,
} from './weightUnits';

describe('weightUnits', () => {
  it('converts between kg and lbs accurately', () => {
    expect(kgToDisplay(75, 'kg')).toBe(75);
    expect(kgToDisplay(75, 'lbs')).toBeCloseTo(165.3467, 3);
    expect(displayToKg(165.3467, 'lbs')).toBeCloseTo(75, 3);
  });

  it('formats kg to 2 decimals and lbs to 1 decimal', () => {
    expect(formatWeightFromKg(75, 'kg')).toBe('75.00');
    expect(formatWeightFromKg(9, 'lbs')).toBe('19.8');
  });

  it('parses input string back to kg', () => {
    expect(parseWeightToKg('75.5', 'kg')).toBe(75.5);
    expect(parseWeightToKg('165.3', 'lbs')).toBeCloseTo(74.98, 2);
    expect(parseWeightToKg('', 'lbs')).toBeUndefined();
    expect(parseWeightToKg('abc', 'kg')).toBeUndefined();
  });

  it('converts input strings in place when toggling units', () => {
    const asLbs = convertWeightInput('9.00', 'kg', 'lbs');
    expect(asLbs).toBe('19.8');
    expect(convertWeightInput(asLbs, 'lbs', 'kg')).toBe('8.98');
    expect(convertWeightInput('', 'kg', 'lbs')).toBe('');
  });
});
