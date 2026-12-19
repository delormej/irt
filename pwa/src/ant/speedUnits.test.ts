import { describe, expect, it } from 'vitest';
import {
  convertSpeedInput,
  formatDeciMpsSpeed,
  parseSpeedToDeciMps,
} from './speedUnits';

describe('speedUnits', () => {
  it('formats 0.1 m/s wire values into kph and mph', () => {
    expect(formatDeciMpsSpeed(0, 'kph')).toBe('0.0');
    expect(formatDeciMpsSpeed(0, 'mph')).toBe('0.0');
    expect(formatDeciMpsSpeed(40, 'kph')).toBe('14.4');
    expect(formatDeciMpsSpeed(40, 'mph')).toBe('8.9');
    expect(formatDeciMpsSpeed(254, 'kph')).toBe('91.4');
    expect(formatDeciMpsSpeed(254, 'mph')).toBe('56.8');
  });

  it('parses kph and mph strings to rounded 0.1 m/s wire integers', () => {
    expect(parseSpeedToDeciMps('0', 'kph')).toBe(0);
    expect(parseSpeedToDeciMps('14.4', 'kph')).toBe(40);
    expect(parseSpeedToDeciMps('8.9', 'mph')).toBe(40);
    expect(parseSpeedToDeciMps('9.0', 'mph')).toBe(40);
    expect(parseSpeedToDeciMps('91.4', 'kph')).toBe(254);
    expect(parseSpeedToDeciMps('56.8', 'mph')).toBe(254);
    expect(parseSpeedToDeciMps('', 'kph')).toBeUndefined();
    expect(parseSpeedToDeciMps('abc', 'mph')).toBeUndefined();
  });

  it('converts speed input strings between kph and mph', () => {
    expect(convertSpeedInput('14.4', 'kph', 'mph')).toBe('8.9');
    expect(convertSpeedInput('8.9', 'mph', 'kph')).toBe('14.3');
    expect(convertSpeedInput('14.4', 'kph', 'kph')).toBe('14.4');
    expect(convertSpeedInput('', 'kph', 'mph')).toBe('');
  });
});
