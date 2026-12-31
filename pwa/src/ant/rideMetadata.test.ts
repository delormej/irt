import { describe, expect, it } from 'vitest';
import {
  RIDE_METADATA_STORAGE_KEY,
  RideMetadata,
  StorageLike,
  formatRideMetadataSummary,
  loadRideMetadata,
  mergeRideMetadataWithTelemetry,
  normalizeRideMetadata,
  resolveLivePmAntId,
  saveRideMetadata,
} from './rideMetadata';
import { AntSessionRecorder, SessionMetadata } from './antRecorder';
import { DeviceType } from './irtProtocol';
import { buildSettingsBackup, formatBackupSummary, parseSettingsBackup } from './settingsBackup';

function createMemoryStorage(): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

describe('Ride Metadata persistence, telemetry merge, JSONL serialization, and backup/restore', () => {
  it('persists and reloads user-entered Phase 20 §2.3 fields in storage', () => {
    const storage = createMemoryStorage();
    const input: RideMetadata = {
      bike: 'Tarmac SL7',
      tireModel: 'GP5000 28c',
      tirePressure: 80,
      tirePressureUnit: 'psi',
      riderWeightKg: 74.5,
      pmModel: 'Quarq DZero',
      pmAntId: 41234,
      pmFirmware: 'v2.0.5',
      pmSidedness: 'dual',
      pmZeroOffsetDone: true,
      roomTempC: 20.5,
      controller: 'PWA workout',
    };

    saveRideMetadata(input, storage);
    expect(storage.map.has(RIDE_METADATA_STORAGE_KEY)).toBe(true);

    const loaded = loadRideMetadata(storage);
    expect(loaded).toEqual(input);
  });

  it('merges live roller telemetry fields automatically while preserving user-entered fields', () => {
    const saved: RideMetadata = {
      bike: 'Aethos',
      tireModel: 'Corsa Pro 28c',
      tirePressure: 5.5,
      tirePressureUnit: 'bar',
      pmModel: 'Assioma Duo',
      pmSidedness: 'dual',
      pmZeroOffsetDone: true,
      roomTempC: 19,
      controller: 'Zwift ERG',
    };

    const merged = mergeRideMetadataWithTelemetry(saved, {
      rollerFirmware: '2.9.7',
      magnetType: 'small',
      servoOffset: -12,
      kGap: 1.025,
      spinDownResult: 'Pass (1670 ms)',
      drumTempC: 24,
      powerAdjustSeconds: 3,
      powerAverageSeconds: 3,
      smoothingSteps: 4,
      pmAntId: 54321,
      riderWeightKg: 72,
    });

    expect(merged).toMatchObject({
      bike: 'Aethos',
      tireModel: 'Corsa Pro 28c',
      tirePressure: 5.5,
      tirePressureUnit: 'bar',
      riderWeightKg: 72,
      pmModel: 'Assioma Duo',
      pmAntId: 54321,
      pmSidedness: 'dual',
      pmZeroOffsetDone: true,
      rollerFirmware: '2.9.7',
      magnetType: 'small',
      servoOffset: -12,
      kGap: 1.025,
      spinDownResult: 'Pass (1670 ms)',
      roomTempC: 19,
      rideStartDrumTempC: 24,
      powerAdjustSeconds: 3,
      powerAverageSeconds: 3,
      smoothingSteps: 4,
      controller: 'Zwift ERG',
    });

    expect(formatRideMetadataSummary(merged)).toContain('Aethos');
    expect(formatRideMetadataSummary(merged)).toContain('Corsa Pro 28c @ 5.5 bar');
    expect(formatRideMetadataSummary(merged)).toContain('Assioma Duo (#54321)');
    expect(formatRideMetadataSummary(merged)).toContain('Zeroed');
    expect(formatRideMetadataSummary(merged)).toContain('Zwift ERG');
  });

  it('serializes rideMetadata into both session start and meta JSONL records (ANT and BLE)', async () => {
    const rideMetadata: RideMetadata = {
      bike: 'SL7',
      tireModel: 'GP5000 28c',
      tirePressure: 82,
      tirePressureUnit: 'psi',
      riderWeightKg: 75,
      pmModel: 'Quarq',
      pmAntId: 12345,
      pmFirmware: '1.8',
      pmSidedness: 'dual',
      pmZeroOffsetDone: true,
      rollerFirmware: '2.9.7',
      magnetType: 'small',
      servoOffset: 0,
      kGap: 1.0,
      spinDownResult: 'Pass (4250 ms)',
      roomTempC: 21,
      rideStartDrumTempC: 23,
      powerAdjustSeconds: 3,
      powerAverageSeconds: 3,
      smoothingSteps: 4,
      controller: 'PWA workout',
    };

    const sessionMeta: SessionMetadata = {
      transport: 'ant',
      trainer: { deviceId: 1111, deviceType: DeviceType.FEC },
      powerMeter: { deviceId: 12345, deviceType: DeviceType.BIKE_POWER },
      productInfo: { swRevision: '2.9.7', serialNumber: 99 },
      manufacturerInfo: null,
      batteryStatus: null,
      fecSettings: null,
      fecUserConfig: null,
      fecPowerAdjust: null,
      rideMetadata,
    };

    const recorder = new AntSessionRecorder();
    await recorder.start(sessionMeta, { preferStream: false, nowMs: 1000 });
    recorder.recordMeta(
      { ...sessionMeta, rideMetadata: { ...rideMetadata, roomTempC: 22 } },
      2000,
    );
    const stopped = await recorder.stop(3000);
    const lines = stopped.jsonlContent!.trim().split('\n').map((l) => JSON.parse(l));

    expect(lines[0].type).toBe('session');
    expect(lines[0].rideMetadata).toEqual(rideMetadata);
    expect(lines[1].type).toBe('meta');
    expect(lines[1].rideMetadata.roomTempC).toBe(22);
    expect(lines[1].rideMetadata.bike).toBe('SL7');
  });

  it('includes rideMetadata in settings backup export, parse, and formatted summary', () => {
    const rideMetadata: RideMetadata = {
      bike: 'Canyon Aeroad',
      tireModel: 'GP5000 S TR 28c',
      tirePressure: 75,
      tirePressureUnit: 'psi',
      pmModel: 'SRAM Red AXS',
      pmAntId: 22222,
      pmSidedness: 'dual',
      pmZeroOffsetDone: true,
      controller: 'PWA workout',
    };

    const backup = buildSettingsBackup({
      deviceId: 5000,
      productInfo: { swRevision: '2.9.7', serialNumber: 12345 },
      manufacturerInfo: null,
      fecSettings: { drag: 0.015728, rr: 15.018, servoOffset: 0, settingsFlags: 0x44 },
      fecUserConfig: null,
      fecPowerAdjust: null,
      rideMetadata,
    });

    const parsed = parseSettingsBackup(JSON.stringify(backup));
    expect(normalizeRideMetadata(parsed.rideMetadata)).toEqual(rideMetadata);

    const summary = formatBackupSummary(parsed);
    expect(summary).toContain('Ride Metadata: Canyon Aeroad');
    expect(summary).toContain('SRAM Red AXS (#22222)');
  });

  it('never leaks synthetic BLE power meter hashes into pmAntId or overwrites real ANT+ IDs', () => {
    // Valid roller-paired ANT+ ID always wins even over BLE hash
    expect(
      resolveLivePmAntId({
        fecPowerAdjustId: 40894,
        powerMeterDeviceId: 23780,
        isBleMode: true,
        powerMeterHasRealId: false,
      }),
    ).toBe(40894);

    // When roller is temporarily unpaired (0xFFFF) in BLE mode with synthetic hash, return null
    expect(
      resolveLivePmAntId({
        fecPowerAdjustId: 0xffff,
        powerMeterDeviceId: 23780,
        isBleMode: true,
        powerMeterHasRealId: false,
      }),
    ).toBeNull();

    // Saved user pmAntId (40894) is preserved when live pmAntId is null
    const merged = mergeRideMetadataWithTelemetry(
      { pmAntId: 40894, pmModel: 'Quarq' },
      {
        pmAntId: resolveLivePmAntId({
          fecPowerAdjustId: 0xffff,
          powerMeterDeviceId: 23780,
          isBleMode: true,
          powerMeterHasRealId: false,
        }),
      },
    );
    expect(merged.pmAntId).toBe(40894);

    // Real BLE DIS serial is allowed
    expect(
      resolveLivePmAntId({
        fecPowerAdjustId: 0xffff,
        powerMeterDeviceId: 40894,
        isBleMode: true,
        powerMeterHasRealId: true,
      }),
    ).toBe(40894);

    // ANT+ mode uses connected PM device ID directly
    expect(
      resolveLivePmAntId({
        fecPowerAdjustId: null,
        powerMeterDeviceId: 40894,
        isBleMode: false,
        powerMeterHasRealId: true,
      }),
    ).toBe(40894);
  });
});
