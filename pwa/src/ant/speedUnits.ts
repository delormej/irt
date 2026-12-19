export type SpeedUnit = 'kph' | 'mph';

export const KPH_PER_MPS = 3.6;
export const MPH_PER_MPS = 2.23693629;

export function mpsToDisplaySpeed(mps: number, unit: SpeedUnit): number {
  return unit === 'mph' ? mps * MPH_PER_MPS : mps * KPH_PER_MPS;
}

export function displaySpeedToMps(value: number, unit: SpeedUnit): number {
  return unit === 'mph' ? value / MPH_PER_MPS : value / KPH_PER_MPS;
}

/** Format a Page 0xF3 minAdjustSpeedMps wire value (in 0.1 m/s, 0..254) as kph or mph. */
export function formatDeciMpsSpeed(deciMps: number, unit: SpeedUnit): string {
  return mpsToDisplaySpeed(deciMps / 10, unit).toFixed(1);
}

/** Parse a kph or mph input string into a rounded 0.1 m/s wire integer. */
export function parseSpeedToDeciMps(raw: string, unit: SpeedUnit): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return undefined;
  return Math.round(displaySpeedToMps(num, unit) * 10);
}

/** Convert a speed input string between kph and mph. */
export function convertSpeedInput(raw: string, from: SpeedUnit, to: SpeedUnit): string {
  if (from === to) return raw;
  const trimmed = raw.trim();
  if (!trimmed) return raw;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return raw;
  const mps = displaySpeedToMps(num, from);
  return mpsToDisplaySpeed(mps, to).toFixed(1);
}
