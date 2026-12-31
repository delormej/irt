/**
 * Persistent cloud configuration storage (`localStorage`),
 * guarded for Node/Vitest environments where `window` / `localStorage` do not exist.
 */

import type { CloudConfig, RideUserMetadata } from './cloudTypes';

export const CLOUD_CONFIG_STORAGE_KEY = 'irt-cloud-config-v1';

export function createDefaultRideMetadata(): RideUserMetadata {
  return {
    pmZeroOffsetDone: false,
  };
}

function defaultClientName(): string {
  if (typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string') {
    if (/Android/i.test(navigator.userAgent)) return 'IRT PWA (Android)';
    if (/CrOS/i.test(navigator.userAgent)) return 'IRT PWA (Chromebook)';
    if (/Mac/i.test(navigator.userAgent)) return 'IRT PWA (Mac)';
    if (/Win/i.test(navigator.userAgent)) return 'IRT PWA (Windows)';
    if (/Linux/i.test(navigator.userAgent)) return 'IRT PWA (Linux)';
  }
  return 'IRT PWA';
}

export function defaultApiUrl(): string {
  if (typeof window === 'undefined' || !window.location) return '';
  const { protocol, hostname, port, origin } = window.location;
  if (protocol !== 'http:' && protocol !== 'https:') return '';
  if (hostname.endsWith('.github.io')) return '';
  if ((hostname === 'localhost' || hostname === '127.0.0.1') && port === '5173') return '';
  return origin;
}

export function createDefaultCloudConfig(): CloudConfig {
  return {
    apiUrl: defaultApiUrl(),
    apiToken: '',
    clientName: defaultClientName(),
    autoStreamEnabled: false,
    rideMetadata: createDefaultRideMetadata(),
  };
}

function sanitizeMetadata(raw: unknown): RideUserMetadata {
  const base = createDefaultRideMetadata();
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Record<string, unknown>;
  const out: RideUserMetadata = {};
  if (obj.magnetType === 'small' || obj.magnetType === 'large') {
    out.magnetType = obj.magnetType;
  }
  if (typeof obj.bike === 'string') out.bike = obj.bike;
  if (typeof obj.tire === 'string') out.tire = obj.tire;
  if (typeof obj.tirePressurePsi === 'number' && Number.isFinite(obj.tirePressurePsi)) {
    out.tirePressurePsi = obj.tirePressurePsi;
  }
  if (typeof obj.riderWeightKg === 'number' && Number.isFinite(obj.riderWeightKg)) {
    out.riderWeightKg = obj.riderWeightKg;
  }
  if (typeof obj.pmModel === 'string') out.pmModel = obj.pmModel;
  if (typeof obj.pmAntId === 'number' && Number.isFinite(obj.pmAntId)) {
    out.pmAntId = obj.pmAntId;
  }
  if (typeof obj.pmZeroOffsetDone === 'boolean') {
    out.pmZeroOffsetDone = obj.pmZeroOffsetDone;
  }
  if (typeof obj.roomTempC === 'number' && Number.isFinite(obj.roomTempC)) {
    out.roomTempC = obj.roomTempC;
  }
  if (typeof obj.controller === 'string') out.controller = obj.controller;
  if (typeof obj.notes === 'string') out.notes = obj.notes;
  return out;
}

export function loadCloudConfig(): CloudConfig {
  const fallback = createDefaultCloudConfig();
  try {
    if (typeof window === 'undefined' || !window.localStorage) return fallback;
    const raw = window.localStorage.getItem(CLOUD_CONFIG_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    // Cleanly ignore legacy deviceId/deviceName fields if present
    return {
      apiUrl: typeof parsed.apiUrl === 'string' ? parsed.apiUrl : fallback.apiUrl,
      apiToken: typeof parsed.apiToken === 'string' ? parsed.apiToken : fallback.apiToken,
      clientName:
        typeof parsed.clientName === 'string' && parsed.clientName.trim()
          ? parsed.clientName
          : fallback.clientName,
      autoStreamEnabled:
        typeof parsed.autoStreamEnabled === 'boolean'
          ? parsed.autoStreamEnabled
          : Boolean(parsed.autoStream),
      rideMetadata: sanitizeMetadata(parsed.rideMetadata ?? parsed.defaultMetadata),
    };
  } catch {
    return fallback;
  }
}

export function saveCloudConfig(config: CloudConfig): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(CLOUD_CONFIG_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota / private browsing errors
  }
}

export function clearCloudConfig(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.removeItem(CLOUD_CONFIG_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

/**
 * Strip empty/undefined fields from metadata before transmitting to the backend.
 */
export function compactRideMetadata(meta: RideUserMetadata): RideUserMetadata {
  const out: RideUserMetadata = {};
  if (meta.magnetType === 'small' || meta.magnetType === 'large') {
    out.magnetType = meta.magnetType;
  }
  if (meta.bike?.trim()) out.bike = meta.bike.trim();
  if (meta.tire?.trim()) out.tire = meta.tire.trim();
  if (typeof meta.tirePressurePsi === 'number' && Number.isFinite(meta.tirePressurePsi)) {
    out.tirePressurePsi = meta.tirePressurePsi;
  }
  if (typeof meta.riderWeightKg === 'number' && Number.isFinite(meta.riderWeightKg)) {
    out.riderWeightKg = meta.riderWeightKg;
  }
  if (meta.pmModel?.trim()) out.pmModel = meta.pmModel.trim();
  if (typeof meta.pmAntId === 'number' && Number.isFinite(meta.pmAntId)) {
    out.pmAntId = meta.pmAntId;
  }
  if (typeof meta.pmZeroOffsetDone === 'boolean') {
    out.pmZeroOffsetDone = meta.pmZeroOffsetDone;
  }
  if (typeof meta.roomTempC === 'number' && Number.isFinite(meta.roomTempC)) {
    out.roomTempC = meta.roomTempC;
  }
  if (meta.controller?.trim()) out.controller = meta.controller.trim();
  if (meta.notes?.trim()) out.notes = meta.notes.trim();
  return out;
}
