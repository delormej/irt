import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { FecCalibrationProgress } from '../ant/irtProtocol';
import { SETTINGS_REFERENCE } from './SettingsReferenceCard';
import {
  COAST_STOP_SPEED_LEGACY_MPS,
  COAST_STOP_SPEED_V2_MPS,
  DEFAULT_MAG_OFF_TARGET_MS,
  DEFAULT_MAG_ON_TARGET_MS,
  DEFAULT_TARGET_SPEED_MAG_OFF_MPS,
  DEFAULT_TARGET_SPEED_MAG_ON_MPS,
  LEGACY_MAG_OFF_TARGET_MS,
  SpinDownCalibrationCard,
  computeCoastGaugeMetrics,
  computeValueDelta,
  computeWarmupCountdown,
  formatSpinDownSpeed,
  formatWarmupEta,
  getCoastDescriptionPrefix,
  hasStaleVPk0Mismatch,
  inferSpinDownV2FromTargetTimeMs,
  resolveSpinDownParams,
} from './SpinDownCalibrationCard';

describe('SpinDownCalibrationCard pure helpers', () => {
  it('formats speeds in mph and kph matching app unit preference', () => {
    expect(formatSpinDownSpeed(11.18, 'mph')).toBe('25.0 mph');
    expect(formatSpinDownSpeed(11.18, 'kph')).toBe('40.2 kph');
    expect(formatSpinDownSpeed(12.07, 'mph')).toBe('27.0 mph');
    expect(formatSpinDownSpeed(12.07, 'kph')).toBe('43.5 kph');
    expect(formatSpinDownSpeed(4.0, 'mph')).toBe('8.9 mph');
    expect(formatSpinDownSpeed(4.0, 'kph')).toBe('14.4 kph');
    expect(formatSpinDownSpeed(2.0, 'mph')).toBe('4.5 mph');
    expect(formatSpinDownSpeed(2.0, 'kph')).toBe('7.2 kph');
  });

  it('infers Spin-Down v2 vs legacy coast floor from live targetSpinDownTimeMs', () => {
    // Mag-OFF: <= 4500 => v2 (4.0 m/s), else legacy (2.0 m/s)
    expect(inferSpinDownV2FromTargetTimeMs('mag_off', 4250)).toBe(true);
    expect(inferSpinDownV2FromTargetTimeMs('mag_off', 4500)).toBe(true);
    expect(inferSpinDownV2FromTargetTimeMs('mag_off', 4501)).toBe(false);
    expect(inferSpinDownV2FromTargetTimeMs('mag_off', 5720)).toBe(false);

    // Mag-ON: <= 1725 => v2 (4.0 m/s), else legacy (2.0 m/s)
    expect(inferSpinDownV2FromTargetTimeMs('mag_on', 1140)).toBe(true);
    expect(inferSpinDownV2FromTargetTimeMs('mag_on', 1380)).toBe(true);
    expect(inferSpinDownV2FromTargetTimeMs('mag_on', 1630)).toBe(true);
    expect(inferSpinDownV2FromTargetTimeMs('mag_on', 1670)).toBe(true);
    expect(inferSpinDownV2FromTargetTimeMs('mag_on', 1725)).toBe(true);
    expect(inferSpinDownV2FromTargetTimeMs('mag_on', 1726)).toBe(false);
    expect(inferSpinDownV2FromTargetTimeMs('mag_on', 1830)).toBe(false);
    expect(inferSpinDownV2FromTargetTimeMs('mag_on', 2230)).toBe(false);
    expect(inferSpinDownV2FromTargetTimeMs('mag_on', 2360)).toBe(false);
  });

  it('resolves version & live-progress precedence for target speeds, coast floor, and target times', () => {
    expect(DEFAULT_MAG_OFF_TARGET_MS).toBe(4250);
    expect(LEGACY_MAG_OFF_TARGET_MS).toBe(5720);
    expect(DEFAULT_MAG_ON_TARGET_MS).toBe(1140);
    expect(DEFAULT_TARGET_SPEED_MAG_OFF_MPS).toBe(11.18);
    expect(DEFAULT_TARGET_SPEED_MAG_ON_MPS).toBe(12.07);
    expect(COAST_STOP_SPEED_V2_MPS).toBe(4.0);
    expect(COAST_STOP_SPEED_LEGACY_MPS).toBe(2.0);

    // 1. Disconnected / idle preview defaults to Phase 16 v2 UX
    expect(
      resolveSpinDownParams({
        mode: 'mag_off',
        magnetType: 'large',
        connected: false,
        firmwareVersion: undefined,
        progress: null,
      }),
    ).toEqual({
      isSpinDownV2: true,
      targetSpeedMps: 11.18,
      targetSpinDownMs: 4250,
      coastStopSpeedMps: 4.0,
    });
    expect(
      resolveSpinDownParams({
        mode: 'mag_on',
        magnetType: 'large',
        connected: false,
        firmwareVersion: '2.5.1',
        progress: null,
      }),
    ).toEqual({
      isSpinDownV2: true,
      targetSpeedMps: 12.07,
      targetSpinDownMs: 1140,
      coastStopSpeedMps: 4.0,
    });
    expect(
      resolveSpinDownParams({
        mode: 'mag_on',
        magnetType: 'small',
        connected: true,
        firmwareVersion: undefined,
        progress: null,
      }),
    ).toEqual({
      isSpinDownV2: true,
      targetSpeedMps: 12.07,
      targetSpinDownMs: 1670,
      coastStopSpeedMps: 4.0,
    });
    expect(
      resolveSpinDownParams({
        mode: 'mag_on',
        magnetType: 'large',
        connected: true,
        firmwareVersion: '',
        progress: null,
      }),
    ).toEqual({
      isSpinDownV2: true,
      targetSpeedMps: 12.07,
      targetSpinDownMs: 1140,
      coastStopSpeedMps: 4.0,
    });

    // 2. Connected with known v2 firmware (>= 2.6.0), no live progress
    expect(
      resolveSpinDownParams({
        mode: 'mag_off',
        magnetType: 'large',
        connected: true,
        firmwareVersion: '2.6.0',
        progress: null,
      }),
    ).toEqual({
      isSpinDownV2: true,
      targetSpeedMps: 11.18,
      targetSpinDownMs: 4250,
      coastStopSpeedMps: 4.0,
    });
    expect(
      resolveSpinDownParams({
        mode: 'mag_on',
        magnetType: 'large',
        connected: true,
        firmwareVersion: '2.6.0',
        progress: null,
      }),
    ).toEqual({
      isSpinDownV2: true,
      targetSpeedMps: 12.07,
      targetSpinDownMs: 1140,
      coastStopSpeedMps: 4.0,
    });
    expect(
      resolveSpinDownParams({
        mode: 'mag_on',
        magnetType: 'small',
        connected: true,
        firmwareVersion: '2.6.1',
        progress: null,
      }),
    ).toEqual({
      isSpinDownV2: true,
      targetSpeedMps: 12.07,
      targetSpinDownMs: 1670,
      coastStopSpeedMps: 4.0,
    });

    // 3. Connected with known legacy firmware (< 2.6.0), no live progress
    expect(
      resolveSpinDownParams({
        mode: 'mag_off',
        magnetType: 'large',
        connected: true,
        firmwareVersion: '2.5.1',
        progress: null,
      }),
    ).toEqual({
      isSpinDownV2: false,
      targetSpeedMps: 11.18,
      targetSpinDownMs: 5720,
      coastStopSpeedMps: 2.0,
    });
    expect(
      resolveSpinDownParams({
        mode: 'mag_on',
        magnetType: 'large',
        connected: true,
        firmwareVersion: '2.5.1',
        progress: null,
      }),
    ).toEqual({
      isSpinDownV2: false,
      targetSpeedMps: 11.18,
      targetSpinDownMs: 1830,
      coastStopSpeedMps: 2.0,
    });
    expect(
      resolveSpinDownParams({
        mode: 'mag_on',
        magnetType: 'small',
        connected: true,
        firmwareVersion: '2.5.0',
        progress: null,
      }),
    ).toEqual({
      isSpinDownV2: false,
      targetSpeedMps: 11.18,
      targetSpinDownMs: 2230,
      coastStopSpeedMps: 2.0,
    });

    // 4. Live progress overrides firmwareVersion defaults
    const makeProgress = (
      targetSpeedMps?: number,
      targetSpinDownTimeMs?: number,
    ): FecCalibrationProgress => ({
      zeroOffsetPending: false,
      spinDownPending: true,
      temperatureCondition: 'ok',
      speedCondition: 'ok',
      temperatureC: 20.0,
      targetSpeedMps,
      targetSpinDownTimeMs,
    });

    // Live v2 Mag-ON progress overrides legacy firmwareVersion
    expect(
      resolveSpinDownParams({
        mode: 'mag_on',
        magnetType: 'large',
        connected: true,
        firmwareVersion: '2.5.1',
        progress: makeProgress(12.07, 1140),
      }),
    ).toEqual({
      isSpinDownV2: true,
      targetSpeedMps: 12.07,
      targetSpinDownMs: 1140,
      coastStopSpeedMps: 4.0,
    });

    // Live legacy Mag-OFF progress overrides v2 firmwareVersion
    expect(
      resolveSpinDownParams({
        mode: 'mag_off',
        magnetType: 'large',
        connected: true,
        firmwareVersion: '2.6.0',
        progress: makeProgress(11.18, 5720),
      }),
    ).toEqual({
      isSpinDownV2: false,
      targetSpeedMps: 11.18,
      targetSpinDownMs: 5720,
      coastStopSpeedMps: 2.0,
    });

    // Live legacy Mag-ON progress overrides undefined firmwareVersion
    expect(
      resolveSpinDownParams({
        mode: 'mag_on',
        magnetType: 'small',
        connected: true,
        firmwareVersion: undefined,
        progress: makeProgress(11.18, 2230),
      }),
    ).toEqual({
      isSpinDownV2: false,
      targetSpeedMps: 11.18,
      targetSpinDownMs: 2230,
      coastStopSpeedMps: 2.0,
    });

    // Live progress with absent targetSpinDownTimeMs falls back to firmwareVersion
    expect(
      resolveSpinDownParams({
        mode: 'mag_on',
        magnetType: 'large',
        connected: true,
        firmwareVersion: '2.5.1',
        progress: makeProgress(11.18, undefined),
      }),
    ).toEqual({
      isSpinDownV2: false,
      targetSpeedMps: 11.18,
      targetSpinDownMs: 1830,
      coastStopSpeedMps: 2.0,
    });

    // Plain BLE FTMS targetSpeedRangeKmh fallback when progress is absent
    const ftmsResolved = resolveSpinDownParams({
      mode: 'mag_off',
      magnetType: 'large',
      connected: true,
      firmwareVersion: '2.6.0',
      progress: null,
      targetSpeedRangeKmh: { low: 38.45, high: 42.05 },
    });
    expect(ftmsResolved.isSpinDownV2).toBe(true);
    expect(ftmsResolved.targetSpeedMps).toBeCloseTo(40.25 / 3.6, 5);
    expect(ftmsResolved.targetSpinDownMs).toBe(4250);
    expect(ftmsResolved.coastStopSpeedMps).toBe(4.0);
  });

  it('selects version-gated Mag-ON coast description copy', () => {
    expect(getCoastDescriptionPrefix(true, true)).toBe(
      'Stop pedaling — the magnet engages once you coast. Hold your feet still and let the rollers slow down on their own. ',
    );
    expect(getCoastDescriptionPrefix(true, false)).toBe(
      'The magnet is engaging automatically — hold your feet still and let the rollers slow down on their own. ',
    );
    expect(getCoastDescriptionPrefix(false, true)).toBe(
      'Hold your feet still and let the rollers slow down on their own. ',
    );
    expect(getCoastDescriptionPrefix(false, false)).toBe(
      'Hold your feet still and let the rollers slow down on their own. ',
    );
  });

  it('computes before/after value deltas and handles zero baseline', () => {
    const up = computeValueDelta(15.018, 16.402);
    expect(up.delta).toBeCloseTo(1.384, 3);
    expect(up.pct).toBeCloseTo(9.2156, 3);

    const down = computeValueDelta(16.0, 14.4);
    expect(down.delta).toBeCloseTo(-1.6, 3);
    expect(down.pct).toBeCloseTo(-10.0, 3);

    const zero = computeValueDelta(0, 15.0);
    expect(zero.delta).toBe(15.0);
    expect(zero.pct).toBeNull();

    // Mag-ON k_gap before -> after deltas
    const kGapUp = computeValueDelta(1.0, 1.045);
    expect(kGapUp.delta).toBeCloseTo(0.045, 4);
    expect(kGapUp.pct).toBeCloseTo(4.5, 3);

    const kGapDown = computeValueDelta(1.12, 0.95);
    expect(kGapDown.delta).toBeCloseTo(-0.17, 4);
    expect(kGapDown.pct).toBeCloseTo(-15.1786, 3);
  });

  it('computes coastdown bullet gauge metrics and clamps extreme outliers', () => {
    const rr = computeCoastGaugeMetrics(5412, 5720);
    expect(rr.measuredS).toBeCloseTo(5.412, 3);
    expect(rr.refS).toBeCloseTo(5.72, 3);
    expect(rr.diffS).toBeCloseTo(-0.308, 3);
    expect(rr.diffPct).toBeCloseTo(-5.3846, 3);
    expect(rr.refPct).toBeCloseTo(50, 5);
    expect(rr.measuredPct).toBeLessThan(rr.refPct);
    expect(rr.measuredPct).toBeGreaterThan(4);

    const veryFast = computeCoastGaugeMetrics(1000, 5720);
    expect(veryFast.measuredPct).toBe(4);

    const verySlow = computeCoastGaugeMetrics(12000, 5720);
    expect(verySlow.measuredPct).toBe(96);
  });

  it('computes warmup countdown ETA, progress percentage, and handles stopped/complete states', () => {
    const start = computeWarmupCountdown(0, 6.7056); // 15.0 mph
    expect(start.progressPct).toBe(0);
    expect(start.remainingTicks).toBe(70_000);
    expect(start.remainingMeters).toBeCloseTo(4025.0, 0);
    expect(start.etaSeconds).toBeCloseTo(600.2, 0);
    expect(formatWarmupEta(start.etaSeconds)).toBe('10:01');

    const mid = computeWarmupCountdown(35_000, 8.9408); // 20.0 mph, halfway
    expect(mid.progressPct).toBe(50);
    expect(mid.etaSeconds).toBeCloseTo(225.1, 0);
    expect(formatWarmupEta(mid.etaSeconds)).toBe('3:46');

    const stopped = computeWarmupCountdown(10_000, 0.4);
    expect(stopped.etaSeconds).toBeNull();
    expect(formatWarmupEta(stopped.etaSeconds)).toBe('—');

    const done = computeWarmupCountdown(75_000, 0);
    expect(done.progressPct).toBe(100);
    expect(done.remainingTicks).toBe(0);
    expect(done.etaSeconds).toBe(0);
    expect(formatWarmupEta(done.etaSeconds)).toBe('0:00');
  });

  it('renders the mph/kph speed unit selector with the active unit pressed', () => {
    const baseProps = {
      connected: true,
      busy: false,
      warmupTicks: 0,
      fecSettings: null,
      previousRr: null,
      fecMagCal: null,
      previousKGap: null,
      skipWarmup: false,
      stage: 'idle' as const,
      activeMode: null,
      progress: null,
      response: null,
      refreshingSettings: false,
      onSpeedUnitChange: vi.fn(),
      onStartMagOff: vi.fn(async () => {}),
      onStartMagOnKGap: vi.fn(async () => {}),
      onAbort: vi.fn(async () => {}),
      onClearResult: vi.fn(),
    };

    const mphHtml = renderToStaticMarkup(
      createElement(SpinDownCalibrationCard, { ...baseProps, speedUnit: 'mph' }),
    );
    expect(mphHtml).toContain('aria-label="Speed units"');
    expect(mphHtml).toMatch(/class="md-segmented-btn selected" aria-pressed="true">mph<\/button>/);
    expect(mphHtml).toMatch(/class="md-segmented-btn " aria-pressed="false">kph<\/button>/);
    expect(mphHtml).toContain('15.0 mph');
    expect(mphHtml).toContain('25.0 mph');

    const kphHtml = renderToStaticMarkup(
      createElement(SpinDownCalibrationCard, { ...baseProps, speedUnit: 'kph' }),
    );
    expect(kphHtml).toMatch(/class="md-segmented-btn " aria-pressed="false">mph<\/button>/);
    expect(kphHtml).toMatch(/class="md-segmented-btn selected" aria-pressed="true">kph<\/button>/);
    expect(kphHtml).toContain('24.2 kph');
    expect(kphHtml).toContain('40.2 kph');
  });

  it('gates Mag-ON and detailed telemetry cleanly in plain FTMS spin-down mode', () => {
    const baseProps = {
      connected: true,
      busy: false,
      canSpinDownMagOn: false,
      canSkipWarmup: false,
      hasDetailedTelemetry: false,
      targetSpeedRangeKmh: { low: 38.45, high: 42.05 },
      speedUnit: 'kph' as const,
      warmupTicks: 0,
      fecSettings: null,
      previousRr: null,
      fecMagCal: null,
      previousKGap: null,
      skipWarmup: true,
      activeMode: 'mag_off' as const,
      progress: null,
      response: null,
      refreshingSettings: false,
      onSpeedUnitChange: vi.fn(),
      onStartMagOff: vi.fn(async () => {}),
      onStartMagOnKGap: vi.fn(async () => {}),
      onAbort: vi.fn(async () => {}),
      onClearResult: vi.fn(),
    };

    const idleHtml = renderToStaticMarkup(
      createElement(SpinDownCalibrationCard, { ...baseProps, stage: 'idle' }),
    );
    expect(idleHtml).toContain('Requires ANT+ USB or IRT Admin BLE');
    expect(idleHtml).not.toContain('Warmup skipped (bench override)');
    expect(idleHtml).toContain('Start Rolling Resistance Test');

    const warmupHtml = renderToStaticMarkup(
      createElement(SpinDownCalibrationCard, { ...baseProps, stage: 'warmup', liveSpeedMps: 7.5 }),
    );
    expect(warmupHtml).toContain('38.5 kph–42.0 kph');
    expect(warmupHtml).toContain('Warmup tick count and temperature require ANT+ USB or IRT Admin BLE');
    expect(warmupHtml).not.toContain('role="progressbar"');

    const passedHtml = renderToStaticMarkup(
      createElement(SpinDownCalibrationCard, {
        ...baseProps,
        stage: 'passed',
        response: { zeroOffsetSuccess: false, spinDownSuccess: true },
      }),
    );
    expect(passedHtml).toContain('coast time &amp; temp require ANT+ USB or IRT Admin BLE');
    expect(passedHtml).not.toContain('Next: Magnet Strength Test');
    expect(passedHtml).toContain('Done');
  });

  it('renders Average 3 roll-downs and Voice cues options, gating 3-run on read/write capability', () => {
    const baseProps = {
      connected: true,
      busy: false,
      speedUnit: 'mph' as const,
      warmupTicks: 0,
      fecSettings: null,
      previousRr: null,
      fecMagCal: null,
      previousKGap: null,
      skipWarmup: false,
      stage: 'idle' as const,
      activeMode: null,
      progress: null,
      response: null,
      refreshingSettings: false,
      onSpeedUnitChange: vi.fn(),
      onStartMagOff: vi.fn(async () => {}),
      onStartMagOnKGap: vi.fn(async () => {}),
      onAbort: vi.fn(async () => {}),
      onClearResult: vi.fn(),
    };

    const ftmsOnlyHtml = renderToStaticMarkup(
      createElement(SpinDownCalibrationCard, { ...baseProps, canReadWriteSettings: false }),
    );
    expect(ftmsOnlyHtml).toContain('Average 3 roll-downs');
    expect(ftmsOnlyHtml).toContain('Voice cues');
    expect(ftmsOnlyHtml).toContain('Requires ANT+ USB or IRT Admin BLE to read back and save the average.');
    expect(ftmsOnlyHtml).toMatch(/disabled=""[^>]*\/?><span><span class="md-sd-option-title">Average 3 roll-downs/);

    const rwHtml = renderToStaticMarkup(
      createElement(SpinDownCalibrationCard, {
        ...baseProps,
        canReadWriteSettings: true,
        onWriteRr: vi.fn(async () => {}),
        onWriteGapOffset: vi.fn(async () => {}),
      }),
    );
    expect(rwHtml).toContain('Auto-starts runs 2 &amp; 3 when you pedal');
  });

  it('renders Phase 16 coast floor labels (mph & kph) and version-gated Mag-ON coast copy', () => {
    const baseProps = {
      connected: true,
      busy: false,
      warmupTicks: 0,
      fecSettings: null,
      previousRr: null,
      fecMagCal: null,
      previousKGap: null,
      skipWarmup: false,
      progress: null,
      response: null,
      refreshingSettings: false,
      onSpeedUnitChange: vi.fn(),
      onStartMagOff: vi.fn(async () => {}),
      onStartMagOnKGap: vi.fn(async () => {}),
      onAbort: vi.fn(async () => {}),
      onClearResult: vi.fn(),
    };

    // Disconnected idle preview defaults to Phase 16 v2 (Coast to 8.9 mph / 14.4 kph)
    const previewMph = renderToStaticMarkup(
      createElement(SpinDownCalibrationCard, {
        ...baseProps,
        connected: false,
        speedUnit: 'mph',
        stage: 'idle',
        activeMode: null,
      }),
    );
    expect(previewMph).toContain('Coast to 8.9 mph');
    expect(previewMph).not.toContain('Coast to a stop');

    const previewKph = renderToStaticMarkup(
      createElement(SpinDownCalibrationCard, {
        ...baseProps,
        connected: false,
        speedUnit: 'kph',
        stage: 'idle',
        activeMode: null,
      }),
    );
    expect(previewKph).toContain('Coast to 14.4 kph');

    // Legacy connected roller (< 2.6.0) shows legacy 4.5 mph / 7.2 kph coast floor
    const legacyIdleMph = renderToStaticMarkup(
      createElement(SpinDownCalibrationCard, {
        ...baseProps,
        firmwareVersion: '2.5.1',
        speedUnit: 'mph',
        stage: 'idle',
        activeMode: null,
      }),
    );
    expect(legacyIdleMph).toContain('Coast to 4.5 mph');

    const legacyIdleKph = renderToStaticMarkup(
      createElement(SpinDownCalibrationCard, {
        ...baseProps,
        firmwareVersion: '2.5.1',
        speedUnit: 'kph',
        stage: 'idle',
        activeMode: null,
      }),
    );
    expect(legacyIdleKph).toContain('Coast to 7.2 kph');

    // Mag-ON accel target speed: 27.0 mph / 43.5 kph on v2.6.0, 25.0 mph on legacy 2.5.1
    const v2AccelMph = renderToStaticMarkup(
      createElement(SpinDownCalibrationCard, {
        ...baseProps,
        firmwareVersion: '2.6.0',
        speedUnit: 'mph',
        stage: 'accel',
        activeMode: 'mag_on',
      }),
    );
    expect(v2AccelMph).toContain('27.0 mph');

    const v2AccelKph = renderToStaticMarkup(
      createElement(SpinDownCalibrationCard, {
        ...baseProps,
        firmwareVersion: '2.6.0',
        speedUnit: 'kph',
        stage: 'accel',
        activeMode: 'mag_on',
      }),
    );
    expect(v2AccelKph).toContain('43.5 kph');

    const legacyAccelMph = renderToStaticMarkup(
      createElement(SpinDownCalibrationCard, {
        ...baseProps,
        firmwareVersion: '2.5.1',
        speedUnit: 'mph',
        stage: 'accel',
        activeMode: 'mag_on',
      }),
    );
    expect(legacyAccelMph).toContain('25.0 mph');

    // Mag-ON coast description: freewheel copy on v2.6.0, legacy copy on 2.5.1
    const v2CoastMagOn = renderToStaticMarkup(
      createElement(SpinDownCalibrationCard, {
        ...baseProps,
        firmwareVersion: '2.6.0',
        speedUnit: 'mph',
        stage: 'coast',
        activeMode: 'mag_on',
      }),
    );
    expect(v2CoastMagOn).toContain(
      'Stop pedaling — the magnet engages once you coast. Hold your feet still and let the rollers slow down on their own.',
    );
    expect(v2CoastMagOn).toContain('Expected ~1.1 s');
    expect(v2CoastMagOn).toContain('8.9 mph');

    const legacyCoastMagOn = renderToStaticMarkup(
      createElement(SpinDownCalibrationCard, {
        ...baseProps,
        firmwareVersion: '2.5.1',
        speedUnit: 'kph',
        stage: 'coast',
        activeMode: 'mag_on',
        magnetType: 'small',
      }),
    );
    expect(legacyCoastMagOn).toContain(
      'The magnet is engaging automatically — hold your feet still and let the rollers slow down on their own.',
    );
    expect(legacyCoastMagOn).toContain('Expected ~2.2 s');
    expect(legacyCoastMagOn).toContain('7.2 kph');
  });

  it('documents updated Phase 16 / 13C / v2.9.2 Mag-ON hint times in SettingsReferenceCard', () => {
    const magnetRef = SETTINGS_REFERENCE.find((entry) => entry.id === 'magnet_type');
    expect(magnetRef).toBeDefined();
    expect(magnetRef!.description).toContain('Mag-ON hint 1140 ms');
    expect(magnetRef!.description).toContain('v_pk0 = 9.790 m/s, Mag-ON hint 1670 ms');
    expect(magnetRef!.description).not.toContain('1830 ms');
    expect(magnetRef!.description).not.toContain('2230 ms');
  });

  it('detects stale flash v_pk0 mismatch across small, large, and missing values', () => {
    // Null / undefined v_pk0 never triggers mismatch
    expect(hasStaleVPk0Mismatch(null)).toEqual({
      mismatch: false,
      expectedVPk0: 7.195,
      actualVPk0: null,
    });
    expect(
      hasStaleVPk0Mismatch(
        { gapOffset: 0, kGap: 1.0, uninitialized: true, magnetType: 'small' },
        'small',
      ),
    ).toEqual({
      mismatch: false,
      expectedVPk0: 9.79,
      actualVPk0: null,
    });

    // Matching values (exact and within ±0.05 m/s tolerance)
    expect(
      hasStaleVPk0Mismatch(
        { gapOffset: 0, kGap: 1.0, uninitialized: false, magnetType: 'small', vPk0Mps: 9.79 },
        'small',
      ),
    ).toEqual({
      mismatch: false,
      expectedVPk0: 9.79,
      actualVPk0: 9.79,
    });
    expect(
      hasStaleVPk0Mismatch({
        gapOffset: 0,
        kGap: 1.0,
        uninitialized: false,
        magnetType: 'large',
        vPk0Mps: 7.24,
      }),
    ).toEqual({
      mismatch: false,
      expectedVPk0: 7.195,
      actualVPk0: 7.24,
    });

    // Stale small magnet flash v_pk0 (e.g. 8.458 m/s or old 9.377 m/s)
    expect(
      hasStaleVPk0Mismatch(
        { gapOffset: 0, kGap: 1.0, uninitialized: false, magnetType: 'small', vPk0Mps: 8.458 },
        'small',
      ),
    ).toEqual({
      mismatch: true,
      expectedVPk0: 9.79,
      actualVPk0: 8.458,
    });

    // Large magnet mismatch (uses explicit magnetType override when provided)
    expect(
      hasStaleVPk0Mismatch(
        { gapOffset: 0, kGap: 1.0, uninitialized: false, magnetType: 'small', vPk0Mps: 9.79 },
        'large',
      ),
    ).toEqual({
      mismatch: true,
      expectedVPk0: 7.195,
      actualVPk0: 9.79,
    });
  });

  it('renders ~10 min warmup copy and v_pk0 mismatch alert when flash v_pk0 is stale', () => {
    const baseProps = {
      connected: true,
      busy: false,
      speedUnit: 'mph' as const,
      warmupTicks: 0,
      fecSettings: null,
      previousRr: null,
      previousKGap: null,
      skipWarmup: false,
      stage: 'idle' as const,
      activeMode: null,
      progress: null,
      response: null,
      refreshingSettings: false,
      onSpeedUnitChange: vi.fn(),
      onStartMagOff: vi.fn(async () => {}),
      onStartMagOnKGap: vi.fn(async () => {}),
      onAbort: vi.fn(async () => {}),
      onClearResult: vi.fn(),
    };

    const staleHtml = renderToStaticMarkup(
      createElement(SpinDownCalibrationCard, {
        ...baseProps,
        magnetType: 'small',
        fecMagCal: {
          gapOffset: 0,
          kGap: 1.0,
          uninitialized: false,
          magnetType: 'small',
          vPk0Mps: 8.458,
        },
      }),
    );
    expect(staleHtml).toContain('~10 min');
    expect(staleHtml).toContain('Warm up (~10 min)');
    expect(staleHtml).toContain(
      'Flash v_pk0 (8.458 m/s) does not match expected 9.790 m/s for Small (17 mm)',
    );
    expect(staleHtml).toContain('update firmware to v2.9.2+ or re-select Magnet Type');

    const okHtml = renderToStaticMarkup(
      createElement(SpinDownCalibrationCard, {
        ...baseProps,
        magnetType: 'small',
        fecMagCal: {
          gapOffset: 0,
          kGap: 1.0,
          uninitialized: false,
          magnetType: 'small',
          vPk0Mps: 9.79,
        },
      }),
    );
    expect(okHtml).not.toContain('Flash v_pk0');
  });
});
