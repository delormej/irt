import type { DiscoveredAntDevice } from './webusbAnt';

/** Rolling window length for ANT+ broadcast packet reception rate (PRR). */
export const PRR_WINDOW_MS = 4000;

/** Minimum observation span before reporting PRR so initial bursts don't skew bars. */
export const PRR_MIN_SPAN_MS = 1000;

/** Standard ANT+ cycling/fitness sensor broadcast rate (~4 Hz for FE-C, BP, Speed, Cadence, HRM). */
export const DEFAULT_EXPECTED_ANT_RATE_HZ = 4.0;

export interface AntRxHistoryEntry {
  firstSeenMs: number;
  timestampsMs: number[];
}

export interface AntLinkQuality {
  packetRateHz: number;
  linkQualityPct: number;
}

export interface AntSignalInfo {
  level: 1 | 2 | 3 | 4;
  tier: 'Strong' | 'Good' | 'Fair' | 'Weak';
  source: 'dbm' | 'prr';
  title: string;
}

/**
 * Compute rolling packet reception rate (Hz) and link quality percentage (0..100).
 * Returns undefined until the device has been observed for at least PRR_MIN_SPAN_MS.
 */
export function computePacketLinkQuality(
  entry: AntRxHistoryEntry,
  nowMs: number,
  expectedRateHz = DEFAULT_EXPECTED_ANT_RATE_HZ,
): AntLinkQuality | undefined {
  const elapsedMs = nowMs - entry.firstSeenMs;
  if (elapsedMs < PRR_MIN_SPAN_MS) {
    return undefined;
  }

  const cutoffMs = nowMs - PRR_WINDOW_MS;
  const inWindow =
    elapsedMs < PRR_WINDOW_MS
      ? entry.timestampsMs.filter((t) => t >= cutoffMs && t <= nowMs)
      : entry.timestampsMs.filter((t) => t > cutoffMs && t <= nowMs);

  let rawRateHz: number;
  if (elapsedMs < PRR_WINDOW_MS) {
    // During ramp-up, divide inter-packet count by elapsed span so 5 evenly spaced
    // packets over 1.0 s read 4.0 Hz (100%) instead of 5.0 Hz.
    rawRateHz = inWindow.length >= 2 ? (inWindow.length - 1) / (elapsedMs / 1000) : 0;
  } else {
    rawRateHz = inWindow.length / (PRR_WINDOW_MS / 1000);
  }

  const packetRateHz = Math.round(rawRateHz * 10) / 10;
  const linkQualityPct =
    expectedRateHz > 0
      ? Math.min(100, Math.max(0, Math.round((rawRateHz / expectedRateHz) * 100)))
      : 0;

  return { packetRateHz, linkQualityPct };
}

/**
 * Map a discovered ANT+ device's link metrics to display bars/tier.
 *
 * Uses signed dBm RSSI only on sticks that report true dBm (measurement type 0x20).
 * On ANTUSB-m (nRF24AP2, measurement type 0x10 AGC), raw AGC does not reliably track
 * distance, so signal bars are driven by rolling packet reception rate (PRR) instead,
 * with raw AGC retained only as a debug tooltip suffix.
 */
export function getAntSignalInfo(device: {
  rssiDbm?: number;
  rssiAgc?: number;
  packetRateHz?: number;
  linkQualityPct?: number;
}): AntSignalInfo | null {
  if (device.rssiDbm !== undefined) {
    const level: 1 | 2 | 3 | 4 =
      device.rssiDbm >= -55 ? 4 : device.rssiDbm >= -68 ? 3 : device.rssiDbm >= -80 ? 2 : 1;
    const tier = level === 4 ? 'Strong' : level === 3 ? 'Good' : level === 2 ? 'Fair' : 'Weak';
    const prrSuffix =
      device.packetRateHz !== undefined && device.linkQualityPct !== undefined
        ? ` · ${device.packetRateHz.toFixed(1)} Hz (${device.linkQualityPct}% PRR)`
        : '';
    return {
      level,
      tier,
      source: 'dbm',
      title: `Scan signal: ${device.rssiDbm} dBm (${tier})${prrSuffix}`,
    };
  }

  if (device.linkQualityPct !== undefined) {
    const level: 1 | 2 | 3 | 4 =
      device.linkQualityPct >= 85
        ? 4
        : device.linkQualityPct >= 60
          ? 3
          : device.linkQualityPct >= 35
            ? 2
            : 1;
    const tier = level === 4 ? 'Strong' : level === 3 ? 'Good' : level === 2 ? 'Fair' : 'Weak';
    const rateStr =
      device.packetRateHz !== undefined ? `${device.packetRateHz.toFixed(1)} Hz` : '? Hz';
    const agcSuffix =
      device.rssiAgc !== undefined ? ` · raw AGC ${device.rssiAgc.toFixed(1)} (not dBm)` : '';
    return {
      level,
      tier,
      source: 'prr',
      title: `Link quality: ${rateStr} (${device.linkQualityPct}% PRR, ${tier})${agcSuffix}`,
    };
  }

  // Do not display uncalibrated 0x10 AGC readings as proximity bars.
  return null;
}

/**
 * Sort comparator for discovered ANT+ devices.
 * Ranks by true signed dBm (0x20 sticks) only when both devices report it;
 * otherwise ranks by rolling PRR link quality, never by uncalibrated 0x10 AGC.
 */
export function compareDiscoveredAntDevices(
  a: Pick<DiscoveredAntDevice, 'deviceId' | 'rssiDbm' | 'linkQualityPct'>,
  b: Pick<DiscoveredAntDevice, 'deviceId' | 'rssiDbm' | 'linkQualityPct'>,
): number {
  if (a.rssiDbm !== undefined && b.rssiDbm !== undefined) {
    if (b.rssiDbm !== a.rssiDbm) return b.rssiDbm - a.rssiDbm;
    return a.deviceId - b.deviceId;
  }
  if (a.linkQualityPct !== undefined || b.linkQualityPct !== undefined) {
    const aPrr = a.linkQualityPct ?? -1;
    const bPrr = b.linkQualityPct ?? -1;
    if (bPrr !== aPrr) return bPrr - aPrr;
  }
  return a.deviceId - b.deviceId;
}
