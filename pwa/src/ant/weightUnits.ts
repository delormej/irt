export type WeightUnit = 'kg' | 'lbs';

export const KG_PER_LB = 0.45359237;
export const LBS_PER_KG = 1 / KG_PER_LB;

export function kgToDisplay(kg: number, unit: WeightUnit): number {
  return unit === 'lbs' ? kg * LBS_PER_KG : kg;
}

export function displayToKg(value: number, unit: WeightUnit): number {
  return unit === 'lbs' ? value * KG_PER_LB : value;
}

export function formatWeightFromKg(kg: number, unit: WeightUnit): string {
  return unit === 'lbs' ? kgToDisplay(kg, 'lbs').toFixed(1) : kg.toFixed(2);
}

export function parseWeightToKg(raw: string, unit: WeightUnit): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return undefined;
  return displayToKg(num, unit);
}

export function convertWeightInput(raw: string, from: WeightUnit, to: WeightUnit): string {
  if (from === to) return raw;
  const kg = parseWeightToKg(raw, from);
  if (kg === undefined) return raw;
  return formatWeightFromKg(kg, to);
}
