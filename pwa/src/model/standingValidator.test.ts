import { describe, expect, it } from 'vitest';
import {
  AUTO_STREAM_ACCEL_STORAGE_KEY,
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

  it('removes static DC frame tilt / gravity bias in rolling surgeRmsG', () => {
    const v = new StandingValidator();
    // Constant +0.45 g tilt with zero dynamic oscillation -> RMS must be ~0
    v.pushAccelPacket(
      { odrHz: 50, axis: 'X', samplesG: new Array(100).fill(0.45) },
      1000,
    );
    expect(v.getSnapshot(1000).surgeRmsG).toBeCloseTo(0, 5);

    // Sinusoid amp=0.25 g around +0.45 g DC bias -> zero-mean RMS ≈ 0.25 / sqrt(2) ≈ 0.1768 g
    const sine = makeSineBatch(0, 100, 0.25, 0.45, 2.0, 50);
    v.pushAccelPacket({ odrHz: 50, axis: 'X', samplesG: sine }, 2000);
    expect(v.getSnapshot(2000).surgeRmsG).toBeCloseTo(0.25 / Math.SQRT2, 2);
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

    // Rider stands up for 6 s (64 rpm, surge ~0.22 g > 0.12 g)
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

    // Rider sits back down (surge drops to ~0.02 g < 0.08 g) and holds > 2 s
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

    // Trigger active episode with high surge while seated grind
    v.pushTelemetry({ speedMps: 7.0, cadenceRpm: 62 }, t);
    v.pushAccelPacket(
      { odrHz: 50, axis: 'X', samplesG: makeSineBatch(sampleIdx, 100, 0.24, 0.05) },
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
        { odrHz: 50, axis: 'X', samplesG: makeSineBatch(sampleIdx, 15, 0.24, 0.05) },
        t,
      );
      sampleIdx += 15;
      expect(res).toBeNull();
      expect(v.getSnapshot(t).phase).toBe('suppressed');
    }

    // Drop surge below release threshold (< 0.08 g) for >= 2 s -> returns to idle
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
      { odrHz: 50, axis: 'X', samplesG: makeSineBatch(sampleIdx, 100, 0.26, 0.05) },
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

    // Clear FW flag for 2.5 s after 3 s standing -> implicitly confirms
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

    // After releaseHoldMs (2 s), episode confirms and clears to idle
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

    // Holds below release for 2000 ms -> confirms and clears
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

    // Holds below release for 2000 ms -> confirms and clears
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
      { odrHz: 50, axis: 'X', samplesG: makeSineBatch(0, 100, 0.25, 0.0) },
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
});
