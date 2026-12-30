/**
 * Pure formatting and SVG chart coordinate helpers for CloudConsoleView.
 * Safe to import in Vitest node environment (no DOM globals).
 */

import type { FleetRidePoint } from '../cloud/cloudTypes';

export type MetricTone = '' | 'ok' | 'warn' | 'danger' | 'primary';

export interface ChartPoint {
  x: number;
  y: number;
  value: number;
  label: string;
  rideId: string;
}

export interface ChartSeriesGeometry {
  points: ChartPoint[];
  polyline: string;
  min: number;
  max: number;
}

export interface FleetChartLayout {
  width: number;
  height: number;
  padLeft: number;
  padRight: number;
  padTop: number;
  padBottom: number;
}

export const DEFAULT_FLEET_CHART_LAYOUT: FleetChartLayout = {
  width: 640,
  height: 190,
  padLeft: 44,
  padRight: 44,
  padTop: 18,
  padBottom: 30,
};

export function formatDurationCompact(seconds?: number | null): string {
  if (seconds === undefined || seconds === null || !Number.isFinite(seconds) || seconds < 0) {
    return '—';
  }
  const rounded = Math.round(seconds);
  const h = Math.floor(rounded / 3600);
  const m = Math.floor((rounded % 3600) / 60);
  const s = rounded % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function formatShortDate(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const mon = d.toLocaleString('en-US', { month: 'short' });
  return `${mon} ${d.getDate()}`;
}

export function formatDateTimeShort(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16).replace('T', ' ');
  const mon = d.toLocaleString('en-US', { month: 'short' });
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${mon} ${d.getDate()}, ${hh}:${mm}`;
}

export function formatBytesShort(bytes?: number | null): string {
  if (bytes === undefined || bytes === null || !Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatSigned(val?: number | null, digits = 1, unit = ''): string {
  if (val === undefined || val === null || !Number.isFinite(val)) return '—';
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(digits)}${unit}`;
}

export function formatValue(val?: number | null, digits = 1, unit = ''): string {
  if (val === undefined || val === null || !Number.isFinite(val)) return '—';
  return `${val.toFixed(digits)}${unit}`;
}

export function getBiasTone(biasW?: number | null): MetricTone {
  if (biasW === undefined || biasW === null || !Number.isFinite(biasW)) return '';
  const abs = Math.abs(biasW);
  if (abs <= 3) return 'ok';
  if (abs <= 7) return 'warn';
  return 'danger';
}

export function getRmseTone(rmseW?: number | null): MetricTone {
  if (rmseW === undefined || rmseW === null || !Number.isFinite(rmseW)) return '';
  if (rmseW <= 5) return 'ok';
  if (rmseW <= 10) return 'warn';
  return 'danger';
}

export function getWithin5PctTone(pct?: number | null): MetricTone {
  if (pct === undefined || pct === null || !Number.isFinite(pct)) return '';
  if (pct >= 80) return 'ok';
  if (pct >= 60) return 'warn';
  return 'danger';
}

export function getZoneDisplayLabel(zone: string): string {
  switch (zone) {
    case 'mag_off':
      return 'Mag-OFF';
    case 'light':
      return 'Light';
    case 'high':
      return 'High';
    default:
      return zone;
  }
}

/**
 * Compute SVG polyline coordinates for a single metric series across chronological rides.
 */
export function buildSeriesGeometry(
  rides: readonly FleetRidePoint[],
  accessor: (ride: FleetRidePoint) => number | null | undefined,
  layout: FleetChartLayout = DEFAULT_FLEET_CHART_LAYOUT,
  fixedBounds?: { min?: number; max?: number },
): ChartSeriesGeometry {
  const valid: Array<{ idx: number; value: number; ride: FleetRidePoint }> = [];
  rides.forEach((ride, idx) => {
    const v = accessor(ride);
    if (typeof v === 'number' && Number.isFinite(v)) {
      valid.push({ idx, value: v, ride });
    }
  });

  if (valid.length === 0) {
    return { points: [], polyline: '', min: 0, max: 1 };
  }

  let min = fixedBounds?.min ?? Math.min(...valid.map((item) => item.value));
  let max = fixedBounds?.max ?? Math.max(...valid.map((item) => item.value));
  if (fixedBounds?.min === undefined || fixedBounds?.max === undefined) {
    const span = max - min;
    const pad = span > 0 ? span * 0.15 : Math.max(Math.abs(max) * 0.15, 0.5);
    if (fixedBounds?.min === undefined) min -= pad;
    if (fixedBounds?.max === undefined) max += pad;
  }
  if (max <= min) max = min + 1;

  const plotW = Math.max(1, layout.width - layout.padLeft - layout.padRight);
  const plotH = Math.max(1, layout.height - layout.padTop - layout.padBottom);
  const count = rides.length;

  const points: ChartPoint[] = valid.map(({ idx, value, ride }) => {
    const xRatio = count <= 1 ? 0.5 : idx / (count - 1);
    const yRatio = (value - min) / (max - min);
    return {
      x: Math.round((layout.padLeft + xRatio * plotW) * 10) / 10,
      y: Math.round((layout.padTop + (1 - yRatio) * plotH) * 10) / 10,
      value,
      label: formatShortDate(ride.created_at),
      rideId: ride.ride_id,
    };
  });

  const polyline = points.map((p) => `${p.x},${p.y}`).join(' ');
  return { points, polyline, min, max };
}

export function computeBarWidthPct(absValue: number, maxAbs: number): number {
  if (!Number.isFinite(absValue) || absValue <= 0 || !Number.isFinite(maxAbs) || maxAbs <= 0) {
    return 0;
  }
  return Math.min(100, Math.max(4, Math.round((absValue / maxAbs) * 100)));
}
