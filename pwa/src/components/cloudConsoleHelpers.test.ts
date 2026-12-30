import { describe, expect, it } from 'vitest';
import type { FleetRidePoint } from '../cloud/cloudTypes';
import {
  buildSeriesGeometry,
  computeBarWidthPct,
  formatBytesShort,
  formatDurationCompact,
  formatSigned,
  formatValue,
  getBiasTone,
  getRmseTone,
  getWithin5PctTone,
  getZoneDisplayLabel,
} from './cloudConsoleHelpers';

const SAMPLE_RIDES: FleetRidePoint[] = [
  {
    ride_id: 'ride-1',
    created_at: '2026-12-20T18:00:00Z',
    client_name: 'IRT PWA',
    transport: 'ant',
    magnet_type: 'large',
    duration_s: 1200,
    has_pm_data: true,
    steady_bias_w: -2.0,
    steady_rmse_3s_w: 4.5,
    within_5w_pct: 84,
    rls_c0_w: 1.5,
    rls_kappa: -0.02,
    rls_updates: 120,
  },
  {
    ride_id: 'ride-2',
    created_at: '2026-12-22T18:00:00Z',
    client_name: 'IRT PWA',
    transport: 'ble',
    magnet_type: 'large',
    duration_s: 1800,
    has_pm_data: true,
    steady_bias_w: null,
    steady_rmse_3s_w: null,
    within_5w_pct: null,
    rls_c0_w: 2.0,
    rls_kappa: -0.01,
    rls_updates: 200,
  },
  {
    ride_id: 'ride-3',
    created_at: '2026-12-25T18:00:00Z',
    client_name: 'IRT PWA',
    transport: 'ant',
    magnet_type: 'small',
    duration_s: 2400,
    has_pm_data: true,
    steady_bias_w: 1.2,
    steady_rmse_3s_w: 8.5,
    within_5w_pct: 64,
    rls_c0_w: -0.5,
    rls_kappa: 0.03,
    rls_updates: 310,
  },
];

describe('cloudConsoleHelpers', () => {
  it('formats durations, bytes, signed numbers, and values', () => {
    expect(formatDurationCompact(45)).toBe('45s');
    expect(formatDurationCompact(125)).toBe('2m 5s');
    expect(formatDurationCompact(3720)).toBe('1h 2m');
    expect(formatDurationCompact(null)).toBe('—');

    expect(formatBytesShort(0)).toBe('0 B');
    expect(formatBytesShort(512)).toBe('512 B');
    expect(formatBytesShort(2048)).toBe('2.0 KB');
    expect(formatBytesShort(2 * 1024 * 1024)).toBe('2.00 MB');

    expect(formatSigned(2.34, 1, ' W')).toBe('+2.3 W');
    expect(formatSigned(-1.2, 1, ' W')).toBe('-1.2 W');
    expect(formatSigned(0, 1, ' W')).toBe('0.0 W');
    expect(formatSigned(undefined)).toBe('—');

    expect(formatValue(84.2, 0, '%')).toBe('84%');
    expect(formatValue(null)).toBe('—');
  });

  it('maps metric thresholds to status tones and zone labels', () => {
    expect(getBiasTone(2.5)).toBe('ok');
    expect(getBiasTone(-5)).toBe('warn');
    expect(getBiasTone(9)).toBe('danger');
    expect(getBiasTone(null)).toBe('');

    expect(getRmseTone(4.2)).toBe('ok');
    expect(getRmseTone(8.0)).toBe('warn');
    expect(getRmseTone(12.3)).toBe('danger');

    expect(getWithin5PctTone(85)).toBe('ok');
    expect(getWithin5PctTone(65)).toBe('warn');
    expect(getWithin5PctTone(40)).toBe('danger');

    expect(getZoneDisplayLabel('mag_off')).toBe('Mag-OFF');
    expect(getZoneDisplayLabel('light')).toBe('Light');
    expect(getZoneDisplayLabel('high')).toBe('High');
  });

  it('computes SVG polyline coordinates skipping missing values', () => {
    const geom = buildSeriesGeometry(SAMPLE_RIDES, (r) => r.steady_rmse_3s_w);
    expect(geom.points).toHaveLength(2);
    expect(geom.points[0].rideId).toBe('ride-1');
    expect(geom.points[1].rideId).toBe('ride-3');
    // Higher RMSE has a smaller y coordinate (higher on SVG canvas)
    expect(geom.points[1].y).toBeLessThan(geom.points[0].y);
    expect(geom.polyline).toContain(`${geom.points[0].x},${geom.points[0].y}`);
    expect(geom.polyline).toContain(`${geom.points[1].x},${geom.points[1].y}`);
  });

  it('centers single-point series and handles empty arrays', () => {
    const empty = buildSeriesGeometry([], (r) => r.rls_c0_w);
    expect(empty.points).toEqual([]);
    expect(empty.polyline).toBe('');

    const single = buildSeriesGeometry([SAMPLE_RIDES[0]], (r) => r.within_5w_pct, undefined, {
      min: 0,
      max: 100,
    });
    expect(single.points).toHaveLength(1);
    expect(single.points[0].x).toBe(320);
  });

  it('computes clamped bar widths', () => {
    expect(computeBarWidthPct(0, 10)).toBe(0);
    expect(computeBarWidthPct(0.1, 100)).toBe(4);
    expect(computeBarWidthPct(5, 10)).toBe(50);
    expect(computeBarWidthPct(15, 10)).toBe(100);
  });
});
