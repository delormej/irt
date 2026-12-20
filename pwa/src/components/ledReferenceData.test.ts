import { describe, expect, it } from 'vitest';
import {
  BLINK_PATTERNS,
  BLINK_TICK_MS,
  CYCLE_DURATION_MS,
  LED_REFERENCE,
  PATTERN_BITS,
  STARTUP_PREVIEW_ENTRY,
  getPatternTimeline,
  isPatternOnAtTick,
  sampleLedChannel,
} from './ledReferenceData';

describe('ledReferenceData', () => {
  it('matches firmware 150 ms × 8 tick cycle timing', () => {
    expect(BLINK_TICK_MS).toBe(150);
    expect(PATTERN_BITS).toBe(8);
    expect(CYCLE_DURATION_MS).toBe(1200);
  });

  it('decodes MSB-first firmware blink patterns accurately', () => {
    expect(BLINK_PATTERNS.SOLID).toBe(0b11111111);
    expect(BLINK_PATTERNS.SLOW_BLINK).toBe(0b11110000);
    expect(BLINK_PATTERNS.FAST_BLINK).toBe(0b10000000);
    expect(BLINK_PATTERNS.FAST_BLINK_2).toBe(0b10100000);
    expect(BLINK_PATTERNS.FAST_BLINK_3).toBe(0b10101000);

    // SLOW_BLINK: 4 ticks ON (600 ms), 4 ticks OFF (600 ms)
    expect(Array.from({ length: 8 }, (_, t) => isPatternOnAtTick('SLOW_BLINK', t))).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
      false,
      false,
    ]);

    // FAST_BLINK (LED_BATT_LOW): 1 tick ON (150 ms), 7 ticks OFF (1050 ms)
    expect(Array.from({ length: 8 }, (_, t) => isPatternOnAtTick('FAST_BLINK', t))).toEqual([
      true,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);

    // FAST_BLINK_2: ticks 0 and 2 ON
    expect(Array.from({ length: 8 }, (_, t) => isPatternOnAtTick('FAST_BLINK_2', t))).toEqual([
      true,
      false,
      true,
      false,
      false,
      false,
      false,
      false,
    ]);

    // FAST_BLINK_3: ticks 0, 2, 4 ON
    expect(Array.from({ length: 8 }, (_, t) => isPatternOnAtTick('FAST_BLINK_3', t))).toEqual([
      true,
      false,
      true,
      false,
      true,
      false,
      false,
      false,
    ]);
  });

  it('uses confirmed hardware orientation for startup combo (front solid, back slow blink)', () => {
    // Front (furthest from servo): LED_POWER_ON = SOLID green
    expect(STARTUP_PREVIEW_ENTRY.front).toEqual({
      kind: 'active',
      color: 'green',
      pattern: 'SOLID',
    });
    // Back (closest to servo): LED_BLE_ADVERTISTING = SLOW_BLINK green
    expect(STARTUP_PREVIEW_ENTRY.back).toEqual({
      kind: 'active',
      color: 'green',
      pattern: 'SLOW_BLINK',
    });
    expect(sampleLedChannel(STARTUP_PREVIEW_ENTRY.front, 6, false).color).toBe('green');
    expect(sampleLedChannel(STARTUP_PREVIEW_ENTRY.back, 2, false).color).toBe('green');
    expect(sampleLedChannel(STARTUP_PREVIEW_ENTRY.back, 6, false).color).toBe('off');
  });

  it('reverts one-shot PM timeout pattern to solid green during the rest cycle', () => {
    const pmTimeout = LED_REFERENCE.find((e) => e.id === 'pm_timeout');
    expect(pmTimeout).toBeDefined();
    expect(pmTimeout!.oneShot).toBe(true);
    // Active pulse cycle (ticks 0..7): 3 fast red blinks
    expect(sampleLedChannel(pmTimeout!.front, 0, true)).toEqual({
      color: 'red',
      unchanged: false,
      inRestCycle: false,
    });
    expect(sampleLedChannel(pmTimeout!.front, 1, true).color).toBe('off');
    expect(sampleLedChannel(pmTimeout!.front, 2, true).color).toBe('red');
    expect(sampleLedChannel(pmTimeout!.front, 4, true).color).toBe('red');
    // Rest cycle (ticks 8..15): reverts to solid green
    expect(sampleLedChannel(pmTimeout!.front, 8, true)).toEqual({
      color: 'green',
      unchanged: false,
      inRestCycle: true,
    });
    expect(sampleLedChannel(pmTimeout!.front, 15, true).color).toBe('green');
    // Back LED is untouched
    expect(sampleLedChannel(pmTimeout!.back, 0, true)).toEqual({
      color: 'off',
      unchanged: true,
      inRestCycle: false,
    });
  });

  it('builds 8-slot timelines and keeps unique entry IDs', () => {
    const battLow = LED_REFERENCE.find((e) => e.id === 'batt_low');
    expect(battLow).toBeDefined();
    expect(getPatternTimeline(battLow!.front)).toEqual([
      'red',
      'off',
      'off',
      'off',
      'off',
      'off',
      'off',
      'off',
    ]);
    expect(getPatternTimeline(battLow!.back)).toEqual([
      'off',
      'off',
      'off',
      'off',
      'off',
      'off',
      'off',
      'off',
    ]);

    const ids = new Set(LED_REFERENCE.map((e) => e.id));
    expect(ids.size).toBe(LED_REFERENCE.length);
  });
});
