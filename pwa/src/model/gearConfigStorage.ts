import {
  DEFAULT_GEAR_CONFIG,
  DEFAULT_WHEEL_CIRCUMFERENCE_MM,
  GearConfig,
} from './gearEstimator';

export const GEAR_CONFIG_STORAGE_KEY = 'irt-gear-config';

export function normalizeGearConfig(raw: unknown): GearConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const rawRings = Array.isArray(obj.chainrings) ? obj.chainrings : null;
  const rawCassette = Array.isArray(obj.cassette) ? obj.cassette : null;
  if (!rawRings || !rawCassette) return null;

  const chainrings = rawRings
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 20 && v <= 70)
    .map((v) => Math.round(v));
  const cassette = rawCassette
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 8 && v <= 55)
    .map((v) => Math.round(v));

  const wheelMmRaw =
    typeof obj.wheelCircumferenceMm === 'number' &&
    Number.isFinite(obj.wheelCircumferenceMm) &&
    obj.wheelCircumferenceMm >= 1000 &&
    obj.wheelCircumferenceMm <= 3000
      ? Math.round(obj.wheelCircumferenceMm)
      : DEFAULT_WHEEL_CIRCUMFERENCE_MM;

  return {
    chainrings: Array.from(new Set(chainrings)).sort((a, b) => b - a),
    cassette: Array.from(new Set(cassette)).sort((a, b) => a - b),
    wheelCircumferenceMm: wheelMmRaw,
  };
}

export function loadGearConfig(): GearConfig {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { ...DEFAULT_GEAR_CONFIG };
    }
    const raw = window.localStorage.getItem(GEAR_CONFIG_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_GEAR_CONFIG };
    const parsed = JSON.parse(raw);
    return normalizeGearConfig(parsed) ?? { ...DEFAULT_GEAR_CONFIG };
  } catch {
    return { ...DEFAULT_GEAR_CONFIG };
  }
}

export function saveGearConfig(config: GearConfig): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(GEAR_CONFIG_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota/privacy mode errors
  }
}

export interface GearCsvSample {
  timestampMs: number;
  powerW: number;
  speedMps: number | null;
  cadenceRpm: number | null;
  developmentM: number | null;
  gearRatio: number | null;
  gearFront: number | null;
  gearRear: number | null;
  shiftEvent: 'front' | 'rear' | 'ring_swap' | null;
}

export function buildGearRideCsv(samples: readonly GearCsvSample[]): string {
  const header = [
    'timestamp_ms',
    'power_w',
    'speed_mps',
    'cadence_rpm',
    'development_m',
    'gear_ratio',
    'gear_front',
    'gear_rear',
    'shift_event',
  ].join(',');
  const rows = samples.map((s) =>
    [
      s.timestampMs,
      s.powerW,
      s.speedMps !== null ? s.speedMps.toFixed(2) : '',
      s.cadenceRpm !== null ? s.cadenceRpm : '',
      s.developmentM !== null ? s.developmentM.toFixed(3) : '',
      s.gearRatio !== null ? s.gearRatio.toFixed(3) : '',
      s.gearFront !== null ? s.gearFront : '',
      s.gearRear !== null ? s.gearRear : '',
      s.shiftEvent ?? '',
    ].join(','),
  );
  return [header, ...rows].join('\n') + '\n';
}

export function triggerCsvDownload(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
