import { describe, expect, it } from 'vitest';
import {
  AUTO_STREAM_ACCEL_STORAGE_KEY,
  DEFAULT_STANDING_DETECTOR_CONFIG,
  StandingValidator,
  loadAutoStreamAccel,
  saveAutoStreamAccel,
} from './standingValidator';
import type { StorageLike } from '../ant/rideMetadata';

function createMemoryStorage(): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

function makeSineBatch(
  startSample: number,
  count: number,
  ampG: number,
  dcBiasG: number,
  freqHz = 2.0,
  odrHz = 50,
): number[] {
  const out: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const t = (startSample + i) / odrHz;
    out.push(dcBiasG + ampG * Math.sin(2 * Math.PI * freqHz * t));
  }
  return out;
}

describe('StandingValidator (Observe-only Live Accel RMS + Implicit-Confirm / Tap-to-Reject FSM)', () => {
  it('defaults Auto-stream accelerometer to ON and persists toggle changes', () => {
    const store = createMemoryStorage();
    expect(loadAutoStreamAccel(store)).toBe(true);

    saveAutoStreamAccel(false, store);
    expect(store.map.get(AUTO_STREAM_ACCEL_STORAGE_KEY)).toBe('false');
    expect(loadAutoStreamAccel(store)).toBe(false);

    saveAutoStreamAccel(true, store);
    expect(loadAutoStreamAccel(store)).toBe(true);
  });

  it('removes static DC frame tilt / gravity bias in band-pass surgeRmsG', () => {
    const v = new StandingValidator();
    // Constant +0.45 g tilt with zero dynamic oscillation -> RMS must be ~0
    v.pushAccelPacket(
      { odrHz: 50, axis: 'X', samplesG: new Array(100).fill(0.45) },
      1000,
    );
    expect(v.getSnapshot(1000).surgeRmsG).toBeCloseTo(0, 5);

    // 2.0 Hz sinusoid amp=0.25 g around +0.45 g DC bias -> RMS near 0.25/sqrt(2) * ~0.96 passband gain ≈ 0.169 g
    const sine = makeSineBatch(0, 100, 0.25, 0.45, 2.0, 50);
    v.pushAccelPacket({ odrHz: 50, axis: 'X', samplesG: sine }, 2000);
    const rms = v.getSnapshot(2000).surgeRmsG;
    expect(rms).toBeGreaterThan(0.16);
    expect(rms).toBeLessThan(0.18);
  });

  it('implicitly confirms standing (verdict: confirmed_no_tap) when rider stands and sits back down without tapping', () => {
    const v = new StandingValidator();
    let t = 10_000;
    let sampleIdx = 0;

    // Rider seated & moving (8 m/s, 85 rpm, low surge ~0.03 g)
    v.pushTelemetry({ speedMps: 8.0, cadenceRpm: 85, fwStandingFlag: false }, t);
    v.pushAccelPacket(
      { odrHz: 50, axis: 'X', samplesG: makeSineBatch(sampleIdx, 100, 0.04, 0.1) },
      t,
    );
    sampleIdx += 100;
    expect(v.getSnapshot(t).phase).toBe('idle');

    // Rider stands up for 6 s (64 rpm, surge ~0.21 g > 0.16 g)
    for (let step = 0; step < 20; step += 1) {
      t += 300;
      v.pushTelemetry({ speedMps: 7.5, cadenceRpm: 64, fwStandingFlag: true }, t);
      const res = v.pushAccelPacket(
        { odrHz: 50, axis: 'X', samplesG: makeSineBatch(sampleIdx, 15, 0.31, 0.1) },
        t,
      );
      sampleIdx += 15;
      expect(res).toBeNull();
    }

    const activeSnap = v.getSnapshot(t);
    expect(activeSnap.phase).toBe('active');
    expect(activeSnap.activeEpisode).not.toBeNull();
    expect(activeSnap.activeEpisode!.durationS).toBeGreaterThanOrEqual(4);
    expect(activeSnap.surgeRmsG).toBeGreaterThan(0.18);

    // Rider sits back down (surge drops to ~0.01 g < 0.11 g) and holds >= 800 ms
    let confirmed = null;
    for (let step = 0; step < 20; step += 1) {
      t += 300;
      const r1 = v.pushTelemetry({ speedMps: 8.0, cadenceRpm: 86, fwStandingFlag: false }, t);
      const r2 = v.pushAccelPacket(
        { odrHz: 50, axis: 'X', samplesG: makeSineBatch(sampleIdx, 15, 0.02, 0.1) },
        t,
      );
      sampleIdx += 15;
      const res = r1 ?? r2;
      if (res) {
        confirmed = res;
        break;
      }
    }

    expect(confirmed).not.toBeNull();
    expect(confirmed!.verdict).toBe('confirmed_no_tap');
    expect(confirmed!.source).toBe('accel_0xf9');
    expect(confirmed!.durationS).toBeGreaterThanOrEqual(2.0);
    expect(confirmed!.peakSurgeG).toBeGreaterThan(0.18);
    expect(confirmed!.fwStandingFlag).toBe(true);
    expect(confirmed!.meanCadenceRpm).toBeGreaterThanOrEqual(60);
    expect(v.getSnapshot(t).phase).toBe('idle');
  });

  it('logs rejected_not_standing on pill tap and suppresses re-triggering until below release hold', () => {
    const v = new StandingValidator();
    let t = 50_000;
    let sampleIdx = 0;

    // Trigger active episode with high surge while seated grind (~0.20 g > 0.16 g)
    v.pushTelemetry({ speedMps: 7.0, cadenceRpm: 62 }, t);
    v.pushAccelPacket(
      { odrHz: 50, axis: 'X', samplesG: makeSineBatch(sampleIdx, 100, 0.3, 0.05) },
      t,
    );
    sampleIdx += 100;
    expect(v.getSnapshot(t).phase).toBe('active');

    // Rider taps "Standing? — Tap if NOT Standing" 1.5 s later
    t += 1500;
    const rejected = v.rejectActiveEpisode(t);
    expect(rejected).not.toBeNull();
    expect(rejected!.verdict).toBe('rejected_not_standing');
    expect(rejected!.durationS).toBeCloseTo(1.5, 2);
    expect(rejected!.source).toBe('accel_0xf9');
    expect(v.getSnapshot(t).phase).toBe('suppressed');

    // While surge stays high, pill MUST NOT re-trigger
    for (let step = 0; step < 6; step += 1) {
      t += 300;
      v.pushTelemetry({ speedMps: 7.0, cadenceRpm: 62 }, t);
      const res = v.pushAccelPacket(
        { odrHz: 50, axis: 'X', samplesG: makeSineBatch(sampleIdx, 15, 0.3, 0.05) },
        t,
      );
      sampleIdx += 15;
      expect(res).toBeNull();
      expect(v.getSnapshot(t).phase).toBe('suppressed');
    }

    // Drop surge below release threshold (< 0.11 g) for >= 800 ms -> returns to idle
    for (let step = 0; step < 20; step += 1) {
      t += 300;
      v.pushTelemetry({ speedMps: 8.0, cadenceRpm: 88 }, t);
      v.pushAccelPacket(
        { odrHz: 50, axis: 'X', samplesG: makeSineBatch(sampleIdx, 15, 0.01, 0.05) },
        t,
      );
      sampleIdx += 15;
    }
    expect(v.getSnapshot(t).phase).toBe('idle');

    // A brand-new genuine standing episode triggers normally again
    t += 300;
    v.pushAccelPacket(
      { odrHz: 50, axis: 'X', samplesG: makeSineBatch(sampleIdx, 100, 0.3, 0.05) },
      t,
    );
    expect(v.getSnapshot(t).phase).toBe('active');
  });

  it('falls back to FW 0xF7 flag or 4-Hz d2v when 0xF9 is not streaming, and never triggers when stopped', () => {
    const v = new StandingValidator();

    // Stopped (speed <= 3.5 m/s) with FW flag true -> must stay idle
    v.pushTelemetry({ speedMps: 2.0, cadenceRpm: 0, fwStandingFlag: true }, 1000);
    expect(v.getSnapshot(1000).phase).toBe('idle');

    // Moving (> 3.5 m/s) with FW 0xF7 standing flag -> active with source fw_0xf7
    v.pushTelemetry({ speedMps: 7.5, cadenceRpm: 63, fwStandingFlag: true }, 2000);
    expect(v.getSnapshot(2000).phase).toBe('active');
    expect(v.getSnapshot(2000).activeEpisode?.source).toBe('fw_0xf7');

    // Clear FW flag for >= 800 ms after 3 s standing -> implicitly confirms
    v.pushTelemetry({ speedMps: 7.5, cadenceRpm: 63, fwStandingFlag: true }, 5000);
    v.pushTelemetry({ speedMps: 7.5, cadenceRpm: 88, fwStandingFlag: false }, 5500);
    const confirmed = v.tick(7600);
    expect(confirmed).not.toBeNull();
    expect(confirmed!.verdict).toBe('confirmed_no_tap');
    expect(confirmed!.source).toBe('fw_0xf7');
  });

  it('clears stale d2v on large speed gaps (>600 ms) so the pill turns off on 1 Hz BLE or dropouts', () => {
    const v = new StandingValidator();

    // Trigger d2v fallback episode at 4 Hz and keep active > minConfirmDurationMs (2 s)
    v.pushTelemetry({ speedMps: 8.0, cadenceRpm: 65 }, 1000);
    v.pushTelemetry({ speedMps: 9.0, cadenceRpm: 65 }, 1250);
    v.pushTelemetry({ speedMps: 8.0, cadenceRpm: 65 }, 1500);
    v.pushTelemetry({ speedMps: 9.0, cadenceRpm: 65 }, 1750);
    v.pushTelemetry({ speedMps: 8.0, cadenceRpm: 65 }, 2000);
    v.pushTelemetry({ speedMps: 9.0, cadenceRpm: 65 }, 2250);
    v.pushTelemetry({ speedMps: 8.0, cadenceRpm: 65 }, 2500);
    v.pushTelemetry({ speedMps: 9.0, cadenceRpm: 65 }, 2750);
    v.pushTelemetry({ speedMps: 8.0, cadenceRpm: 65 }, 3000);
    expect(v.getSnapshot(3000).phase).toBe('active');
    expect(v.getSnapshot(3000).d2vRmsMps).toBeGreaterThan(0.2);

    // 1 Hz BLE gap (>600 ms) resets stale d2v instead of keeping it latched high
    v.pushTelemetry({ speedMps: 8.0, cadenceRpm: 85 }, 3800);
    expect(v.getSnapshot(3800).d2vRmsMps).toBe(0);

    // After releaseHoldMs (800 ms), episode confirms and clears to idle
    const confirmed = v.tick(5900);
    expect(confirmed).not.toBeNull();
    expect(confirmed!.verdict).toBe('confirmed_no_tap');
    expect(v.getSnapshot(5900).phase).toBe('idle');
  });

  it('expires stale d2v via tick() when speed stays steady and pushTelemetry stops firing', () => {
    const v = new StandingValidator();

    v.pushTelemetry({ speedMps: 8.0, cadenceRpm: 65 }, 1000);
    v.pushTelemetry({ speedMps: 9.0, cadenceRpm: 65 }, 1250);
    v.pushTelemetry({ speedMps: 8.0, cadenceRpm: 65 }, 1500);
    expect(v.getSnapshot(1500).phase).toBe('active');

    // No further speed changes; d2v expires after d2vTimeoutMs (2500 ms -> t=4001)
    expect(v.tick(3900)).toBeNull();
    expect(v.getSnapshot(3900).d2vRmsMps).toBeGreaterThan(0.2);

    expect(v.tick(4100)).toBeNull();
    expect(v.getSnapshot(4100).d2vRmsMps).toBe(0);

    // Holds below release for >= 800 ms -> confirms and clears
    const confirmed = v.tick(6200);
    expect(confirmed).not.toBeNull();
    expect(confirmed!.verdict).toBe('confirmed_no_tap');
    expect(v.getSnapshot(6200).phase).toBe('idle');
  });

  it('expires stale FW 0xF7 standingFlag after fwFlagTimeoutMs if no fresh 0xF7 arrives', () => {
    const v = new StandingValidator();

    v.pushTelemetry({ speedMps: 7.5, cadenceRpm: 63, fwStandingFlag: true }, 1000);
    expect(v.getSnapshot(1000).phase).toBe('active');

    // Fresh 0xF7 true at t=4000 keeps it alive past original 5s window
    v.pushTelemetry({ fwStandingFlag: true }, 4000);
    expect(v.tick(7000)).toBeNull();
    expect(v.getSnapshot(7000).fwStandingFlag).toBe(true);
    expect(v.getSnapshot(7000).phase).toBe('active');

    // Silence past 4000 + 5000 = 9000 expires fwStandingFlag
    expect(v.tick(9100)).toBeNull();
    expect(v.getSnapshot(9100).fwStandingFlag).toBe(false);

    // Holds below release for >= 800 ms -> confirms and clears
    const confirmed = v.tick(11200);
    expect(confirmed).not.toBeNull();
    expect(confirmed!.verdict).toBe('confirmed_no_tap');
    expect(confirmed!.source).toBe('fw_0xf7');
    expect(v.getSnapshot(11200).phase).toBe('idle');
  });

  it('does not refresh accelLive on empty 0xF9 packets', () => {
    const v = new StandingValidator();
    v.pushTelemetry({ speedMps: 8.0, cadenceRpm: 65 }, 1000);
    v.pushAccelPacket(
      { odrHz: 50, axis: 'X', samplesG: makeSineBatch(0, 100, 0.3, 0.0) },
      1000,
    );
    expect(v.getSnapshot(1000).accelLive).toBe(true);
    expect(v.getSnapshot(1000).phase).toBe('active');

    // Empty packet at t=2500 must NOT refresh lastAccelMs
    v.pushAccelPacket({ odrHz: 50, axis: 'X', samplesG: [] }, 2500);
    // Past original 1000 + 2500 = 3500 timeout -> accelLive drops false and surgeRmsG resets
    v.tick(3600);
    expect(v.getSnapshot(3600).accelLive).toBe(false);
    expect(v.getSnapshot(3600).surgeRmsG).toBe(0);
  });

  it('expires suppression after maxSuppressedMs (25s) even when signal stays continuously high', () => {
    expect(DEFAULT_STANDING_DETECTOR_CONFIG.maxSuppressedMs).toBe(25_000);
    const v = new StandingValidator();
    let t = 10_000;
    let sampleIdx = 0;

    v.pushTelemetry({ speedMps: 7.5, cadenceRpm: 70 }, t);
    v.pushAccelPacket(
      { odrHz: 50, axis: 'X', samplesG: makeSineBatch(sampleIdx, 100, 0.28, 0.0) },
      t,
    );
    sampleIdx += 100;
    expect(v.getSnapshot(t).phase).toBe('active');

    // Tap to reject at t = 11_000
    t = 11_000;
    const rejected = v.rejectActiveEpisode(t);
    expect(rejected?.verdict).toBe('rejected_not_standing');
    expect(v.getSnapshot(t).phase).toBe('suppressed');

    // Keep signal continuously high until 1 ms before maxSuppressedMs (t = 35_999)
    for (let nextT = 12_000; nextT <= 35_000; nextT += 1_000) {
      v.pushAccelPacket(
        { odrHz: 50, axis: 'X', samplesG: makeSineBatch(sampleIdx, 50, 0.28, 0.0) },
        nextT,
      );
      sampleIdx += 50;
      expect(v.getSnapshot(nextT).phase).toBe('suppressed');
    }
    v.pushAccelPacket(
      { odrHz: 50, axis: 'X', samplesG: makeSineBatch(sampleIdx, 25, 0.28, 0.0) },
      35_999,
    );
    sampleIdx += 25;
    expect(v.getSnapshot(35_999).phase).toBe('suppressed');

    // At exactly +25_000 ms (t = 36_000), suppression expires back to idle even while high
    v.pushAccelPacket(
      { odrHz: 50, axis: 'X', samplesG: makeSineBatch(sampleIdx, 1, 0.28, 0.0) },
      36_000,
    );
    sampleIdx += 1;
    expect(v.getSnapshot(36_000).phase).toBe('idle');

    // Next sample while signal remains high can trigger a fresh episode
    v.pushAccelPacket(
      { odrHz: 50, axis: 'X', samplesG: makeSineBatch(sampleIdx, 15, 0.28, 0.0) },
      36_250,
    );
    expect(v.getSnapshot(36_250).phase).toBe('active');
  });

  it('dismisses promptly after default releaseHoldMs of 800 ms', () => {
    expect(DEFAULT_STANDING_DETECTOR_CONFIG.releaseHoldMs).toBe(800);
    const v = new StandingValidator();

    // Active for 3 s via FW 0xF7 flag
    v.pushTelemetry({ speedMps: 7.5, cadenceRpm: 63, fwStandingFlag: true }, 1_000);
    expect(v.getSnapshot(1_000).phase).toBe('active');

    // Signal clears at t = 4_000
    v.pushTelemetry({ speedMps: 7.5, cadenceRpm: 86, fwStandingFlag: false }, 4_000);
    expect(v.tick(4_799)).toBeNull();
    expect(v.getSnapshot(4_799).phase).toBe('active');

    // Dismissed and implicitly confirmed right at +800 ms (t = 4_800)
    const confirmed = v.tick(4_800);
    expect(confirmed).not.toBeNull();
    expect(confirmed!.verdict).toBe('confirmed_no_tap');
    expect(confirmed!.endTsMs).toBe(4_000);
    expect(confirmed!.signalClearedTsMs).toBe(4_000);
    expect(confirmed!.dismissLatencyMs).toBe(0);
    expect(v.getSnapshot(4_800).phase).toBe('idle');
  });

  it('records signalClearedTsMs and dismissLatencyMs accurately on tap while asserted vs after signal cleared', () => {
    // Case 1: User taps while signal is still asserted
    const v1 = new StandingValidator();
    v1.pushTelemetry({ speedMps: 7.5, cadenceRpm: 63, fwStandingFlag: true }, 1_000);
    const tapAsserted = v1.rejectActiveEpisode(2_500);
    expect(tapAsserted).not.toBeNull();
    expect(tapAsserted!.verdict).toBe('rejected_not_standing');
    expect(tapAsserted!.signalClearedTsMs).toBeNull();
    expect(tapAsserted!.dismissLatencyMs).toBeNull();

    // Case 2: Signal clears at t = 3_000, user taps 450 ms later (within 800 ms releaseHoldMs)
    const v2 = new StandingValidator();
    v2.pushTelemetry({ speedMps: 7.5, cadenceRpm: 63, fwStandingFlag: true }, 1_000);
    v2.pushTelemetry({ speedMps: 7.5, cadenceRpm: 86, fwStandingFlag: false }, 3_000);
    expect(v2.getSnapshot(3_450).phase).toBe('active');

    const tapAfterClear = v2.rejectActiveEpisode(3_450);
    expect(tapAfterClear).not.toBeNull();
    expect(tapAfterClear!.verdict).toBe('rejected_not_standing');
    expect(tapAfterClear!.endTsMs).toBe(3_450);
    expect(tapAfterClear!.signalClearedTsMs).toBe(3_000);
    expect(tapAfterClear!.dismissLatencyMs).toBe(450);

    // Case 3: Implicit confirmation sets signalClearedTsMs = endTsMs and dismissLatencyMs = 0
    const v3 = new StandingValidator();
    v3.pushTelemetry({ speedMps: 7.5, cadenceRpm: 63, fwStandingFlag: true }, 1_000);
    v3.pushTelemetry({ speedMps: 7.5, cadenceRpm: 86, fwStandingFlag: false }, 3_500);
    const confirmed = v3.tick(4_300);
    expect(confirmed).not.toBeNull();
    expect(confirmed!.verdict).toBe('confirmed_no_tap');
    expect(confirmed!.endTsMs).toBe(3_500);
    expect(confirmed!.signalClearedTsMs).toBe(3_500);
    expect(confirmed!.dismissLatencyMs).toBe(0);
  });

  it('closes a <2000 ms glitch silently without emitting confirmed_no_tap under 800 ms releaseHoldMs', () => {
    const v = new StandingValidator();

    v.pushTelemetry({ speedMps: 7.5, cadenceRpm: 70, fwStandingFlag: true }, 1_000);
    expect(v.getSnapshot(1_000).phase).toBe('active');

    // Clears after 1500 ms (< minConfirmDurationMs of 2000 ms)
    v.pushTelemetry({ speedMps: 7.5, cadenceRpm: 88, fwStandingFlag: false }, 2_500);
    expect(v.tick(3_299)).toBeNull();
    expect(v.getSnapshot(3_299).phase).toBe('active');

    // Closes cleanly to idle at +800 ms with no confirmed_no_tap marker
    expect(v.tick(3_300)).toBeNull();
    expect(v.getSnapshot(3_300).phase).toBe('idle');
  });

  it('uses Phase C Butterworth band-pass defaults (0.7–3.8 Hz, 0.16/0.11 g)', () => {
    expect(DEFAULT_STANDING_DETECTOR_CONFIG.bandpassLowHz).toBe(0.7);
    expect(DEFAULT_STANDING_DETECTOR_CONFIG.bandpassHighHz).toBe(3.8);
    expect(DEFAULT_STANDING_DETECTOR_CONFIG.surgeAssertG).toBe(0.16);
    expect(DEFAULT_STANDING_DETECTOR_CONFIG.surgeReleaseG).toBe(0.11);
  });

  it('outputs ~0 g immediately for a static +0.6 g tilt / gravity DC step without false trigger', () => {
    const v = new StandingValidator();
    v.pushTelemetry({ speedMps: 8.0, cadenceRpm: 85 }, 1_000);
    // Warmup portion (first 15 samples)
    v.pushAccelPacket(
      { odrHz: 50, axis: 'X', samplesG: new Array(15).fill(0.6) },
      1_000,
    );
    expect(v.getSnapshot(1_000).surgeRmsG).toBe(0);
    expect(v.getSnapshot(1_000).phase).toBe('idle');

    // Past warmup (total 100 samples)
    v.pushAccelPacket(
      { odrHz: 50, axis: 'X', samplesG: new Array(85).fill(0.6) },
      1_250,
    );
    expect(v.getSnapshot(1_250).surgeRmsG).toBeCloseTo(0, 5);
    expect(v.getSnapshot(1_250).phase).toBe('idle');
  });

  it('rejects high-frequency roller/frame vibration (8 Hz @ 0.25 g + 18 Hz @ 0.20 g)', () => {
    const v = new StandingValidator();
    v.pushTelemetry({ speedMps: 9.0, cadenceRpm: 90 }, 1_000);
    const vib: number[] = [];
    for (let i = 0; i < 200; i += 1) {
      const t = i / 50;
      vib.push(
        0.15 +
          0.25 * Math.sin(2 * Math.PI * 8.0 * t) +
          0.2 * Math.sin(2 * Math.PI * 18.0 * t),
      );
    }
    v.pushAccelPacket({ odrHz: 50, axis: 'X', samplesG: vib }, 1_000);
    const snap = v.getSnapshot(1_000);
    expect(snap.surgeRmsG).toBeLessThan(0.05);
    expect(snap.phase).toBe('idle');
  });

  it('separates seated 2.8 Hz (0.08 g peak) from standing surge 2.8 Hz (0.30 g peak)', () => {
    const v = new StandingValidator();
    let t = 10_000;
    let idx = 0;
    v.pushTelemetry({ speedMps: 8.5, cadenceRpm: 84 }, t);

    // Seated 2x cadence oscillation
    v.pushAccelPacket(
      { odrHz: 50, axis: 'X', samplesG: makeSineBatch(idx, 100, 0.08, 0.1, 2.8, 50) },
      t,
    );
    idx += 100;
    const seatedSnap = v.getSnapshot(t);
    expect(seatedSnap.surgeRmsG).toBeLessThan(0.11);
    expect(seatedSnap.phase).toBe('idle');

    // Standing surge at 2.8 Hz (4.5 s so active episode cleanly exceeds minConfirmDurationMs)
    for (let step = 0; step < 15; step += 1) {
      t += 300;
      v.pushTelemetry({ speedMps: 8.2, cadenceRpm: 84 }, t);
      v.pushAccelPacket(
        { odrHz: 50, axis: 'X', samplesG: makeSineBatch(idx, 15, 0.3, 0.1, 2.8, 50) },
        t,
      );
      idx += 15;
    }
    const surgeSnap = v.getSnapshot(t);
    expect(surgeSnap.surgeRmsG).toBeGreaterThan(0.16);
    expect(surgeSnap.phase).toBe('active');

    // Return to seated 2.8 Hz and verify release clears cleanly
    let confirmed = null;
    for (let step = 0; step < 20; step += 1) {
      t += 300;
      const r1 = v.pushTelemetry({ speedMps: 8.5, cadenceRpm: 84 }, t);
      const r2 = v.pushAccelPacket(
        { odrHz: 50, axis: 'X', samplesG: makeSineBatch(idx, 15, 0.08, 0.1, 2.8, 50) },
        t,
      );
      idx += 15;
      const res = r1 ?? r2;
      if (res) {
        confirmed = res;
        break;
      }
    }
    expect(confirmed).not.toBeNull();
    expect(confirmed!.verdict).toBe('confirmed_no_tap');
    expect(v.getSnapshot(t).surgeRmsG).toBeLessThan(0.11);
    expect(v.getSnapshot(t).phase).toBe('idle');
  });

  it('resets filter state cleanly after >2500 ms silence with a DC tilt shift', () => {
    const v = new StandingValidator();
    v.pushTelemetry({ speedMps: 8.0, cadenceRpm: 72 }, 1_000);
    // Prime with active surge around -0.2 g DC
    v.pushAccelPacket(
      { odrHz: 50, axis: 'X', samplesG: makeSineBatch(0, 100, 0.3, -0.2, 2.2, 50) },
      1_000,
    );
    expect(v.getSnapshot(1_000).phase).toBe('active');

    // Silence > 2500 ms, then resume with a huge +0.6 g DC shift
    v.pushTelemetry({ speedMps: 8.0, cadenceRpm: 88 }, 4_000);
    v.pushAccelPacket(
      { odrHz: 50, axis: 'X', samplesG: new Array(100).fill(0.6) },
      4_000,
    );
    const snap = v.getSnapshot(4_000);
    expect(snap.surgeRmsG).toBeCloseTo(0, 5);

    // Wait past releaseHoldMs (800 ms) -> confirms/clears cleanly without latching high
    v.pushAccelPacket(
      { odrHz: 50, axis: 'X', samplesG: new Array(45).fill(0.6) },
      4_900,
    );
    expect(v.getSnapshot(4_900).surgeRmsG).toBeCloseTo(0, 5);
    expect(v.getSnapshot(4_900).phase).toBe('idle');
  });

  it('attenuates 8 Hz vibration and passes 2.6 Hz surge at 100 Hz ODR', () => {
    const v = new StandingValidator();
    v.pushTelemetry({ speedMps: 8.5, cadenceRpm: 78 }, 1_000);

    // 200 samples = 2.0 s @ 100 Hz of 8 Hz vibration (0.25 g peak)
    v.pushAccelPacket(
      { odrHz: 100, axis: 'X', samplesG: makeSineBatch(0, 200, 0.25, 0.2, 8.0, 100) },
      1_000,
    );
    const vibSnap = v.getSnapshot(1_000);
    expect(vibSnap.accelOdrHz).toBe(100);
    expect(vibSnap.surgeRmsG).toBeLessThan(0.05);
    expect(vibSnap.phase).toBe('idle');

    // 200 samples = 2.0 s @ 100 Hz of 2.6 Hz surge (0.30 g peak)
    v.pushAccelPacket(
      { odrHz: 100, axis: 'X', samplesG: makeSineBatch(200, 200, 0.3, 0.2, 2.6, 100) },
      3_000,
    );
    const surgeSnap = v.getSnapshot(3_000);
    expect(surgeSnap.surgeRmsG).toBeGreaterThan(0.16);
    expect(surgeSnap.phase).toBe('active');
  });

  it('keeps an active fw_0xf7 episode alive and undiluted during 0xF9 warmup stall', () => {
    const v = new StandingValidator();
    v.pushTelemetry({ speedMps: 7.5, cadenceRpm: 63, fwStandingFlag: true }, 1_000);
    expect(v.getSnapshot(1_000).phase).toBe('active');
    expect(v.getSnapshot(1_000).activeEpisode?.source).toBe('fw_0xf7');

    // 12-sample 0xF9 burst is below the 25-sample (0.5 s @ 50 Hz) warmup threshold
    v.pushAccelPacket(
      { odrHz: 50, axis: 'X', samplesG: makeSineBatch(0, 12, 0.3, 0.0, 2.0, 50) },
      1_200,
    );
    const warmSnap = v.getSnapshot(1_200);
    expect(warmSnap.accelLive).toBe(false);
    expect(warmSnap.phase).toBe('active');

    // Stall > 800 ms releaseHoldMs: episode must stay active (not dropped by surgeRmsG === 0)
    expect(v.tick(2_100)).toBeNull();
    expect(v.getSnapshot(2_100).accelLive).toBe(false);
    expect(v.getSnapshot(2_100).phase).toBe('active');

    // Complete warmup (25 samples total): meanSurgeG must match the live RMS (no injected 0s)
    v.pushAccelPacket(
      { odrHz: 50, axis: 'X', samplesG: makeSineBatch(12, 13, 0.3, 0.0, 2.0, 50) },
      2_200,
    );
    const liveSnap = v.getSnapshot(2_200);
    expect(liveSnap.accelLive).toBe(true);
    expect(liveSnap.surgeRmsG).toBeGreaterThan(0);
    expect(liveSnap.activeEpisode?.meanSurgeG).toBeCloseTo(liveSnap.surgeRmsG, 5);
  });

  it('ignores NaN and Infinity samples without poisoning filter state or ring', () => {
    const vFresh = new StandingValidator();
    vFresh.pushTelemetry({ speedMps: 8.0, cadenceRpm: 80 }, 1_000);
    vFresh.pushAccelPacket(
      { odrHz: 50, axis: 'X', samplesG: [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY] },
      1_000,
    );
    expect(vFresh.getSnapshot(1_000).accelLive).toBe(false);
    expect(vFresh.getSnapshot(1_000).surgeRmsG).toBe(0);

    // Push a clean active surge, then inject non-finite samples
    vFresh.pushAccelPacket(
      { odrHz: 50, axis: 'X', samplesG: makeSineBatch(0, 100, 0.3, 0.1, 2.0, 50) },
      1_200,
    );
    const beforeRms = vFresh.getSnapshot(1_200).surgeRmsG;
    expect(beforeRms).toBeGreaterThan(0.16);

    vFresh.pushAccelPacket(
      { odrHz: 50, axis: 'X', samplesG: [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY] },
      1_400,
    );
    const afterSnap = vFresh.getSnapshot(1_400);
    expect(Number.isFinite(afterSnap.surgeRmsG)).toBe(true);
    expect(afterSnap.surgeRmsG).toBeCloseTo(beforeRms, 6);
    expect(afterSnap.phase).toBe('active');
  });

  it('throws RangeError for invalid Butterworth band-pass cutoff configurations', () => {
    expect(() => new StandingValidator({ bandpassLowHz: 0 })).toThrow(RangeError);
    expect(() => new StandingValidator({ bandpassLowHz: 4, bandpassHighHz: 3 })).toThrow(RangeError);
    expect(() => new StandingValidator({ bandpassHighHz: 25 })).toThrow(RangeError);
    expect(() => new StandingValidator({ bandpassHighHz: 30 })).toThrow(RangeError);
    expect(() => new StandingValidator({ bandpassLowHz: Number.NaN })).toThrow(RangeError);
  });

  it('handles mid-ride 50 -> 100 -> 50 Hz ODR switches cleanly', () => {
    const v = new StandingValidator();
    v.pushTelemetry({ speedMps: 8.5, cadenceRpm: 76 }, 1_000);

    // 50 Hz active surge
    v.pushAccelPacket(
      { odrHz: 50, axis: 'X', samplesG: makeSineBatch(0, 100, 0.3, 0.1, 2.0, 50) },
      1_000,
    );
    expect(v.getSnapshot(1_000).accelOdrHz).toBe(50);
    expect(v.getSnapshot(1_000).phase).toBe('active');

    // Switch to 100 Hz with 25 samples (< 50 warmup): resets cleanly, stays non-live until warmed up
    v.pushAccelPacket(
      { odrHz: 100, axis: 'X', samplesG: makeSineBatch(0, 25, 0.25, 0.1, 8.0, 100) },
      1_500,
    );
    expect(v.getSnapshot(1_500).accelLive).toBe(false);
    expect(v.getSnapshot(1_500).surgeRmsG).toBe(0);

    // Complete 200 samples (2.0 s @ 100 Hz) of 8 Hz vibration -> attenuated & clears
    v.pushAccelPacket(
      { odrHz: 100, axis: 'X', samplesG: makeSineBatch(25, 175, 0.25, 0.1, 8.0, 100) },
      2_500,
    );
    expect(v.getSnapshot(2_500).accelLive).toBe(true);
    expect(v.getSnapshot(2_500).accelOdrHz).toBe(100);
    expect(v.getSnapshot(2_500).surgeRmsG).toBeLessThan(0.05);
    expect(v.getSnapshot(2_500).phase).toBe('idle');

    // Switch back to 50 Hz with 2.2 Hz surge -> triggers cleanly
    v.pushAccelPacket(
      { odrHz: 50, axis: 'X', samplesG: makeSineBatch(0, 100, 0.3, 0.1, 2.2, 50) },
      3_000,
    );
    expect(v.getSnapshot(3_000).accelLive).toBe(true);
    expect(v.getSnapshot(3_000).accelOdrHz).toBe(50);
    expect(v.getSnapshot(3_000).surgeRmsG).toBeGreaterThan(0.16);
    expect(v.getSnapshot(3_000).phase).toBe('active');
  });
});
