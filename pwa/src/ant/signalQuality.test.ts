import { describe, expect, it } from 'vitest';
import {
  PRR_WINDOW_MS,
  compareDiscoveredAntDevices,
  computePacketLinkQuality,
  getAntSignalInfo,
} from './signalQuality';

describe('computePacketLinkQuality', () => {
  it('returns undefined before minimum observation span', () => {
    const entry = { firstSeenMs: 1000, timestampsMs: [1000, 1250, 1500, 1750] };
    expect(computePacketLinkQuality(entry, 1999)).toBeUndefined();
  });

  it('computes accurate rate during ramp-up using inter-packet count', () => {
    const entry = {
      firstSeenMs: 0,
      timestampsMs: [0, 250, 500, 750, 1000],
    };
    expect(computePacketLinkQuality(entry, 1000)).toEqual({
      packetRateHz: 4.0,
      linkQualityPct: 100,
    });

    const halfLoss = {
      firstSeenMs: 0,
      timestampsMs: [0, 500, 1000],
    };
    expect(computePacketLinkQuality(halfLoss, 1000)).toEqual({
      packetRateHz: 2.0,
      linkQualityPct: 50,
    });
  });

  it('uses full rolling window once elapsed >= PRR_WINDOW_MS and decays on silence', () => {
    const timestamps: number[] = [];
    for (let t = 0; t <= 4000; t += 250) {
      timestamps.push(t);
    }
    const entry = { firstSeenMs: 0, timestampsMs: timestamps };
    // 16 packets in (0, 4000] / 4s = 4.0 Hz (100%)
    expect(computePacketLinkQuality(entry, 4000)).toEqual({
      packetRateHz: 4.0,
      linkQualityPct: 100,
    });
    // Half the window silent -> 8 packets in (2000, 6000] / 4s = 2.0 Hz (50%)
    expect(computePacketLinkQuality(entry, 6000)).toEqual({
      packetRateHz: 2.0,
      linkQualityPct: 50,
    });
    // Fully silent past rolling window -> 0%
    expect(computePacketLinkQuality(entry, 4000 + PRR_WINDOW_MS + 1)).toEqual({
      packetRateHz: 0,
      linkQualityPct: 0,
    });
  });
});

describe('getAntSignalInfo', () => {
  it('prefers true signed dBm RSSI when present and appends PRR details', () => {
    const info = getAntSignalInfo({
      rssiDbm: -62,
      packetRateHz: 3.8,
      linkQualityPct: 95,
    });
    expect(info).toEqual({
      level: 3,
      tier: 'Good',
      source: 'dbm',
      title: 'Scan signal: -62 dBm (Good) · 3.8 Hz (95% PRR)',
    });
  });

  it('uses PRR for ANTUSB-m devices and keeps raw AGC only in debug tooltip', () => {
    expect(
      getAntSignalInfo({ rssiAgc: 109.2, packetRateHz: 3.6, linkQualityPct: 90 }),
    ).toEqual({
      level: 4,
      tier: 'Strong',
      source: 'prr',
      title: 'Link quality: 3.6 Hz (90% PRR, Strong) · raw AGC 109.2 (not dBm)',
    });
    expect(getAntSignalInfo({ packetRateHz: 2.5, linkQualityPct: 63 })?.level).toBe(3);
    expect(getAntSignalInfo({ packetRateHz: 1.5, linkQualityPct: 38 })?.level).toBe(2);
    expect(getAntSignalInfo({ packetRateHz: 0.5, linkQualityPct: 13 })?.level).toBe(1);
  });

  it('returns null when only raw 0x10 AGC is present (no misleading proximity bars)', () => {
    expect(getAntSignalInfo({ rssiAgc: 104.5 })).toBeNull();
  });
});

describe('compareDiscoveredAntDevices', () => {
  it('sorts by signed dBm when both devices report true dBm', () => {
    const list = [
      { deviceId: 100, rssiDbm: -78, linkQualityPct: 100 },
      { deviceId: 200, rssiDbm: -52, linkQualityPct: 80 },
    ].sort(compareDiscoveredAntDevices);
    expect(list.map((d) => d.deviceId)).toEqual([200, 100]);
  });

  it('sorts by PRR instead of raw AGC on ANTUSB-m devices', () => {
    const list = [
      // Previously ranked first because -104 > -109 even though PRR is worse
      { deviceId: 111, rssiAgc: 104, linkQualityPct: 50 },
      { deviceId: 222, rssiAgc: 109, linkQualityPct: 95 },
      { deviceId: 333, rssiAgc: 103 }, // no PRR yet
    ].sort(compareDiscoveredAntDevices);
    expect(list.map((d) => d.deviceId)).toEqual([222, 111, 333]);
  });

  it('breaks ties by deviceId', () => {
    const list = [
      { deviceId: 500, linkQualityPct: 100 },
      { deviceId: 100, linkQualityPct: 100 },
    ].sort(compareDiscoveredAntDevices);
    expect(list.map((d) => d.deviceId)).toEqual([100, 500]);
  });
});
