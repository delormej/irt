import { describe, expect, it } from 'vitest';
import { QUICK_RIDE_MARKERS, buildQuickMarkerPayload } from './rideMarkers';
import { AntSessionRecorder, SessionMetadata } from './antRecorder';
import { DeviceType } from './irtProtocol';

function baseMeta(transport: 'ant' | 'ble'): SessionMetadata {
  return {
    transport,
    trainer: { deviceId: 42, deviceType: DeviceType.FEC },
    powerMeter: null,
    productInfo: null,
    manufacturerInfo: null,
    batteryStatus: null,
    fecSettings: null,
    fecUserConfig: null,
    fecPowerAdjust: null,
  };
}

describe('Unified Quick Ride Markers (Phase 20.1 + Phase 19 §4)', () => {
  it('exposes all required posture and event quick markers without colliding with shift_event', () => {
    expect(QUICK_RIDE_MARKERS.map((m) => m.label)).toEqual([
      'Seated',
      'Standing',
      'Seated Grind',
      'Cadence change',
      'Shift',
      'Sprint',
    ]);
    expect(QUICK_RIDE_MARKERS.some((m) => m.markerLabel === 'shift_event')).toBe(false);
  });

  it('builds structured marker payloads with telemetry snapshot and rejects blank notes', () => {
    const standing = buildQuickMarkerPayload('standing', {
      context: {
        rollerPowerW: 245,
        pmPowerW: 268,
        speedMps: 7.4234,
        cadenceRpm: 63,
        servoPosition: 1120,
        ergTargetW: 250,
      },
    });
    expect(standing).toEqual({
      label: 'standing',
      details: {
        source: 'quick_marker',
        rollerPowerW: 245,
        pmPowerW: 268,
        speedMps: 7.423,
        cadenceRpm: 63,
        servoPosition: 1120,
        ergTargetW: 250,
      },
    });

    expect(buildQuickMarkerPayload('note', { noteText: '   ' })).toBeNull();
    expect(buildQuickMarkerPayload('note', { noteText: '  front tire felt soft  ' })).toEqual({
      label: 'note',
      details: {
        source: 'quick_marker',
        text: 'front tire felt soft',
      },
    });
  });

  it('emits timestamped marker records into active ANT and BLE recorders alongside automatic shift_event', async () => {
    for (const transport of ['ant', 'ble'] as const) {
      const recorder = new AntSessionRecorder();
      await recorder.start(baseMeta(transport), { preferStream: false, nowMs: 10_000 });

      const seated = buildQuickMarkerPayload('seated')!;
      const grind = buildQuickMarkerPayload('seated_grind')!;
      const note = buildQuickMarkerPayload('note', { noteText: 'out of saddle test' })!;

      recorder.recordMarker(seated.label, seated.details, 11_000);
      recorder.recordMarker('shift_event', { shift_event: 'rear', gear_front: 50, gear_rear: 17 }, 11_500);
      recorder.recordMarker(grind.label, grind.details, 12_000);
      recorder.recordMarker(note.label, note.details, 13_000);

      const stopped = await recorder.stop(14_000);
      const records = stopped.jsonlContent!.trim().split('\n').map((l) => JSON.parse(l));
      const markers = records.filter((r) => r.type === 'marker');

      expect(markers).toHaveLength(4);
      expect(markers[0]).toMatchObject({
        type: 'marker',
        tsMs: 11_000,
        elapsedMs: 1_000,
        label: 'seated',
        details: { source: 'quick_marker' },
      });
      expect(markers[1]).toMatchObject({
        type: 'marker',
        label: 'shift_event',
        details: { shift_event: 'rear', gear_front: 50, gear_rear: 17 },
      });
      expect(markers[2]).toMatchObject({
        type: 'marker',
        elapsedMs: 2_000,
        label: 'seated_grind',
      });
      expect(markers[3]).toMatchObject({
        type: 'marker',
        elapsedMs: 3_000,
        label: 'note',
        details: { source: 'quick_marker', text: 'out of saddle test' },
      });
    }
  });
});
