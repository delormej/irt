import { describe, expect, it, vi } from 'vitest';
import {
  AntSessionRecorder,
  SessionMetadata,
  decodeAntPacketForLog,
  formatRecordingFilename,
} from './antRecorder';
import { AntPage, DeviceType, decodeBikePowerData } from './irtProtocol';
import { ANT_CHANNEL_POWER_METER, ANT_CHANNEL_TRAINER, PacketLogEntry } from './webusbAnt';

function emptyMeta(overrides?: Partial<SessionMetadata>): SessionMetadata {
  return {
    trainer: { deviceId: 12345, deviceType: DeviceType.FEC },
    powerMeter: { deviceId: 54321, deviceType: DeviceType.BIKE_POWER },
    productInfo: { swRevision: '2.3.1', serialNumber: 987654 },
    manufacturerInfo: null,
    batteryStatus: null,
    fecSettings: { drag: 0.0025, rr: 0.004, servoOffset: 1200, settingsFlags: 0x3f },
    fecUserConfig: { userWeightKg: 75, bikeWeightKg: 8.5 },
    fecPowerAdjust: null,
    ...overrides,
  };
}

describe('decodeBikePowerData', () => {
  it('decodes Standard Power-Only page 0x10 with pedal balance and cadence', () => {
    // eventCount=42, pedalPower=0x80|51 (right 51%), cadence=92, accumPower=1200 (0x04B0), instantPower=245 (0x00F5)
    const data = new Uint8Array([0x10, 42, 0x80 | 51, 92, 0xb0, 0x04, 0xf5, 0x00]);
    const decoded = decodeBikePowerData(data);
    expect(decoded).toEqual({
      page: 0x10,
      eventCount: 42,
      pedalPowerPct: 51,
      pedalPowerRight: true,
      cadenceRpm: 92,
      accumulatedPowerW: 1200,
      instantPowerW: 245,
    });
  });

  it('handles 0xFF invalid cadence and unused pedal power on page 0x10', () => {
    const data = new Uint8Array([0x10, 7, 0xff, 0xff, 0x10, 0x00, 0xc8, 0x00]);
    const decoded = decodeBikePowerData(data);
    expect(decoded?.pedalPowerPct).toBeUndefined();
    expect(decoded?.pedalPowerRight).toBeUndefined();
    expect(decoded?.cadenceRpm).toBeUndefined();
    expect(decoded?.instantPowerW).toBe(200);
  });

  it('decodes Crank Torque page 0x12 and ignores unknown pages', () => {
    const crank = new Uint8Array([0x12, 10, 5, 88, 0x00, 0x08, 0x40, 0x01]);
    expect(decodeBikePowerData(crank)).toEqual({
      page: 0x12,
      eventCount: 10,
      crankTicks: 5,
      cadenceRpm: 88,
      periodTicks: 0x0800,
      accumulatedTorqueRaw: 0x0140,
    });
    expect(decodeBikePowerData(new Uint8Array([0x99, 0, 0, 0, 0, 0, 0, 0]))).toBeNull();
  });
});

describe('AntSessionRecorder', () => {
  it('formats a clean timestamped .jsonl filename', () => {
    const name = formatRecordingFilename(new Date(2026, 11, 13, 18, 5, 9));
    expect(name).toBe('irt-ant-log-2026-12-13_18-05-09.jsonl');
  });

  it('decodes IRT Extra Info and Bike Power packets for JSONL logging', () => {
    // IRT Extra Info 0xF1: servo=1200 (0x04B0), target=200, mode=1 (0x40), flywheelRevs=500, temp=28, pmConn=true
    const irtBytes = new Uint8Array([
      AntPage.IRT_EXTRA_INFO,
      0xb0,
      0x04,
      200,
      0x40,
      0xf4,
      0x01,
      0x80 | 28,
    ]);
    const decodedIrt = decodeAntPacketForLog(irtBytes, DeviceType.FEC, 'trainer');
    expect(decodedIrt).toMatchObject({
      page: AntPage.IRT_EXTRA_INFO,
      servoPosition: 1200,
      target: 200,
      resistanceMode: 1,
      flywheelRevs: 500,
      temperature: 28,
      powerMeterConnected: true,
    });

    const pmBytes = new Uint8Array([0x10, 3, 0xff, 90, 0xe8, 0x03, 0xfa, 0x00]);
    const decodedPm = decodeAntPacketForLog(pmBytes, DeviceType.BIKE_POWER, 'power_meter');
    expect(decodedPm).toMatchObject({
      page: 0x10,
      eventCount: 3,
      cadenceRpm: 90,
      accumulatedPowerW: 1000,
      instantPowerW: 250,
    });
  });

  it('records session header, trainer & power meter packets, meta updates, and session_end in memory mode', async () => {
    const recorder = new AntSessionRecorder();
    const startMs = 1_700_000_000_000;
    const started = await recorder.start(emptyMeta(), { preferStream: false, nowMs: startMs });
    expect(started).toBe(true);
    expect(recorder.isRecording).toBe(true);
    expect(recorder.currentMode).toBe('memory');

    const trainerEntry: PacketLogEntry = {
      id: 1,
      timestampMs: startMs + 250,
      direction: 'RX',
      channel: ANT_CHANNEL_TRAINER,
      page: AntPage.GENERAL_FE_DATA,
      data: new Uint8Array([AntPage.GENERAL_FE_DATA, 0x19, 0x40, 0x20, 0x10, 0x27, 0x00, 0x00]),
    };
    const pmEntry: PacketLogEntry = {
      id: 2,
      timestampMs: startMs + 300,
      direction: 'RX',
      channel: ANT_CHANNEL_POWER_METER,
      page: 0x10,
      data: new Uint8Array([0x10, 12, 0xff, 85, 0x64, 0x00, 0xdc, 0x00]),
    };
    const txEntry: PacketLogEntry = {
      id: 3,
      timestampMs: startMs + 500,
      direction: 'TX',
      channel: ANT_CHANNEL_TRAINER,
      page: AntPage.IRT_SPECIFIC,
      data: new Uint8Array([AntPage.IRT_SPECIFIC, 0x61, 0xff, 0xb0, 0x04, 0xff, 0xff, 0xff]),
      note: 'Set Servo 1200',
    };

    recorder.recordPacket(trainerEntry, {
      source: 'trainer',
      deviceId: 12345,
      deviceType: DeviceType.FEC,
    });
    recorder.recordPacket(pmEntry, {
      source: 'power_meter',
      deviceId: 54321,
      deviceType: DeviceType.BIKE_POWER,
    });
    recorder.recordMeta(emptyMeta({ fecSettings: { drag: 0.003, rr: 0.005, servoOffset: 1180, settingsFlags: 0x3f } }), startMs + 400);
    recorder.recordPacket(txEntry, {
      source: 'trainer',
      deviceId: 12345,
      deviceType: DeviceType.FEC,
    });

    const result = await recorder.stop(startMs + 1000);
    expect(recorder.isRecording).toBe(false);
    expect(result.packetCount).toBe(3);
    expect(result.jsonlContent).toBeDefined();

    const lines = result.jsonlContent!.trim().split('\n').map((l) => JSON.parse(l));
    expect(lines).toHaveLength(6);
    expect(lines[0]).toMatchObject({
      v: 1,
      type: 'session',
      trainer: { deviceId: 12345, deviceType: DeviceType.FEC },
      powerMeter: { deviceId: 54321, deviceType: DeviceType.BIKE_POWER },
    });
    expect(lines[1]).toMatchObject({
      type: 'packet',
      elapsedMs: 250,
      dir: 'RX',
      ch: 0,
      src: 'trainer',
      page: AntPage.GENERAL_FE_DATA,
      decoded: { speedMps: 10, elapsedTimeRaw: 0x40, distanceRaw: 0x20 },
    });
    expect(lines[2]).toMatchObject({
      type: 'packet',
      elapsedMs: 300,
      dir: 'RX',
      ch: 1,
      src: 'power_meter',
      deviceId: 54321,
      decoded: { instantPowerW: 220, cadenceRpm: 85, eventCount: 12 },
    });
    expect(lines[3]).toMatchObject({
      type: 'meta',
      elapsedMs: 400,
      fecSettings: { servoOffset: 1180 },
    });
    expect(lines[4]).toMatchObject({
      type: 'packet',
      dir: 'TX',
      note: 'Set Servo 1200',
    });
    expect(lines[4].decoded).toBeUndefined();
    expect(lines[5]).toMatchObject({
      type: 'session_end',
      elapsedMs: 1000,
      packetCount: 3,
    });
  });

  it('streams lines to FileSystemWritableFileStream when showSaveFilePicker is available', async () => {
    const written: string[] = [];
    const closeSpy = vi.fn(async () => {});
    const mockWindow = {
      showSaveFilePicker: vi.fn(async () => ({
        name: 'custom-ride.jsonl',
        createWritable: async () => ({
          write: async (chunk: string) => {
            written.push(chunk);
          },
          close: closeSpy,
        }),
      })),
    };
    vi.stubGlobal('window', mockWindow);

    try {
      const recorder = new AntSessionRecorder();
      const started = await recorder.start(emptyMeta(), { preferStream: true, nowMs: 1000 });
      expect(started).toBe(true);
      expect(recorder.currentMode).toBe('stream');
      expect(recorder.currentFilename).toBe('custom-ride.jsonl');

      recorder.recordPacket(
        {
          id: 1,
          timestampMs: 1200,
          direction: 'RX',
          channel: ANT_CHANNEL_POWER_METER,
          page: 0x10,
          data: new Uint8Array([0x10, 1, 0xff, 80, 0x00, 0x00, 0xc8, 0x00]),
        },
        { source: 'power_meter', deviceId: 54321, deviceType: DeviceType.BIKE_POWER },
      );

      const res = await recorder.stop(2000);
      expect(res.mode).toBe('stream');
      expect(res.jsonlContent).toBeUndefined();
      expect(res.packetCount).toBe(1);
      expect(closeSpy).toHaveBeenCalledTimes(1);
      expect(written).toHaveLength(3); // session + packet + session_end
      expect(JSON.parse(written[1]).decoded.instantPowerW).toBe(200);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('returns false cleanly when user cancels showSaveFilePicker', async () => {
    const mockWindow = {
      showSaveFilePicker: vi.fn(async () => {
        throw new DOMException('User cancelled', 'AbortError');
      }),
    };
    vi.stubGlobal('window', mockWindow);

    try {
      const recorder = new AntSessionRecorder();
      const started = await recorder.start(emptyMeta(), { preferStream: true });
      expect(started).toBe(false);
      expect(recorder.isRecording).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('decodes Page 0xF4 boot diagnostics packets in decodeAntPacketForLog', () => {
    const diagBytes = new Uint8Array([0xf4, 0x02, 0x84, 0x07, 0x00, 0xf6, 0x01, 0x00]);
    const decoded = decodeAntPacketForLog(diagBytes, DeviceType.FEC, 'trainer');
    expect(decoded).toEqual({
      bootCount: 2,
      resetReasonMask: 0x84,
      resetReasons: ['SREQ', 'APP_ERROR'],
      hasErrorReset: true,
      lastErrorCode: 7,
      lastLine: 502,
      uptimeS: 0,
      uptimeSaturated: false,
    });
  });

  it('emits automatic device_reboot markers on mid-session bootCount jump and uptimeS drop, but not on monotonic ticks', async () => {
    const recorder = new AntSessionRecorder();
    const startMs = 1_700_000_000_000;
    const trainerCtx = {
      source: 'trainer' as const,
      deviceId: 12345,
      deviceType: DeviceType.FEC,
    };

    await recorder.start(emptyMeta(), { preferStream: false, nowMs: startMs });

    const pushF4 = (id: number, offsetMs: number, bytes: number[]) => {
      recorder.recordPacket(
        {
          id,
          timestampMs: startMs + offsetMs,
          direction: 'RX',
          channel: ANT_CHANNEL_TRAINER,
          page: AntPage.IRT_DIAGNOSTICS,
          data: new Uint8Array(bytes),
        },
        trainerCtx,
      );
    };

    // Normal monotonic ticks: 12s -> 45s -> 78s (no marker)
    pushF4(1, 1000, [0xf4, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 12]);
    pushF4(2, 34_000, [0xf4, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 45]);
    pushF4(3, 67_000, [0xf4, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 78]);

    // Warm error reboot: bootCount 1 -> 2, APP_ERROR + SREQ, err 0x0007 @ line 502, uptime 0s
    pushF4(4, 70_000, [0xf4, 0x02, 0x84, 0x07, 0x00, 0xf6, 0x01, 0x00]);

    // Advance uptime to 120s (no marker)
    pushF4(5, 190_000, [0xf4, 0x02, 0x84, 0x07, 0x00, 0xf6, 0x01, 120]);

    // Cold brownout/POR reboot: bootCount resets to 1, uptime drops 120 -> 1s
    pushF4(6, 195_000, [0xf4, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 1]);

    const res = await recorder.stop(startMs + 200_000);
    const records = res.jsonlContent!
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));

    const markers = records.filter((r) => r.type === 'marker');
    expect(markers).toHaveLength(2);

    expect(markers[0]).toMatchObject({
      v: 1,
      type: 'marker',
      tsMs: startMs + 70_000,
      elapsedMs: 70_000,
      label: 'device_reboot',
      details: {
        detectionReason: 'boot_count_jump',
        prevBootCount: 1,
        bootCount: 2,
        resetReasonMask: 0x84,
        resetReasons: ['SREQ', 'APP_ERROR'],
        lastErrorCode: 7,
        lastLine: 502,
        prevUptimeS: 78,
        uptimeS: 0,
      },
    });

    expect(markers[1]).toMatchObject({
      v: 1,
      type: 'marker',
      tsMs: startMs + 195_000,
      elapsedMs: 195_000,
      label: 'device_reboot',
      details: {
        detectionReason: 'uptime_drop',
        prevBootCount: 2,
        bootCount: 1,
        resetReasonMask: 0x00,
        resetReasons: ['POR'],
        lastErrorCode: 0,
        lastLine: 0,
        prevUptimeS: 120,
        uptimeS: 1,
      },
    });

    const f4Packets = records.filter((r) => r.type === 'packet' && r.page === 0xf4);
    expect(f4Packets).toHaveLength(6);
    expect(f4Packets[0].decoded).toMatchObject({ bootCount: 1, uptimeS: 12, resetReasons: ['POR'] });
  });

  it('packs bootDiagnostics into session start metadata and detects reboot against initial meta', async () => {
    const recorder = new AntSessionRecorder();
    const startMs = 1_700_000_000_000;
    const initialBootDiag = {
      bootCount: 1,
      resetReasonMask: 0x00,
      resetReasons: ['POR'],
      hasErrorReset: false,
      lastErrorCode: 0,
      lastLine: 0,
      uptimeS: 90,
      uptimeSaturated: false,
    };

    await recorder.start(emptyMeta({ bootDiagnostics: initialBootDiag }), {
      preferStream: false,
      nowMs: startMs,
    });

    recorder.recordPacket(
      {
        id: 1,
        timestampMs: startMs + 5000,
        direction: 'RX',
        channel: ANT_CHANNEL_TRAINER,
        page: AntPage.IRT_DIAGNOSTICS,
        data: new Uint8Array([0xf4, 0x02, 0x84, 0x07, 0x00, 0xf6, 0x01, 0x00]),
      },
      { source: 'trainer', deviceId: 12345, deviceType: DeviceType.FEC },
    );

    const res = await recorder.stop(startMs + 6000);
    const records = res.jsonlContent!
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));

    expect(records[0].bootDiagnostics).toEqual(initialBootDiag);
    const markers = records.filter((r) => r.type === 'marker');
    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({
      label: 'device_reboot',
      details: {
        detectionReason: 'boot_count_jump',
        prevBootCount: 1,
        bootCount: 2,
        prevUptimeS: 90,
        uptimeS: 0,
      },
    });
  });

  it('decodes Page 0xF5 magnet calibration packets for trainer and ignores them for power_meter', () => {
    // GV-2: gap_offset=+120, version=2, v_pk0=7.195, drum_delta_t=15.0
    const gv2 = new Uint8Array([0xf5, 0x78, 0x00, 0x02, 0x1b, 0x1c, 0x1e, 0xff]);
    const trainerDecoded = decodeAntPacketForLog(gv2, DeviceType.FEC, 'trainer');
    expect(trainerDecoded).toEqual({
      gapOffset: 120,
      kGap: 1.12,
      uninitialized: false,
      version: 2,
      vPk0Mps: 7.195,
      drumDeltaTC: 15.0,
    });

    const pmDecoded = decodeAntPacketForLog(gv2, DeviceType.BIKE_POWER, 'power_meter');
    expect(pmDecoded).toBeUndefined();
  });

  it('persists fecMagCal in session start and meta records', async () => {
    const recorder = new AntSessionRecorder();
    const startMs = 1_700_000_000_000;
    const initialMagCal = {
      gapOffset: 0,
      kGap: 1.0,
      uninitialized: false,
      version: 2,
      vPk0Mps: 7.195,
      drumDeltaTC: 0.0,
    };
    const updatedMagCal = {
      gapOffset: 120,
      kGap: 1.12,
      uninitialized: false,
      version: 2,
      vPk0Mps: 7.195,
      drumDeltaTC: 15.0,
    };

    await recorder.start(emptyMeta({ fecMagCal: initialMagCal }), {
      preferStream: false,
      nowMs: startMs,
    });
    recorder.recordMeta(emptyMeta({ fecMagCal: updatedMagCal }), startMs + 500);

    const res = await recorder.stop(startMs + 1000);
    const records = res.jsonlContent!
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));

    expect(records[0].fecMagCal).toEqual(initialMagCal);
    expect(records[1].fecMagCal).toEqual(updatedMagCal);
  });

  it('decodes Pages 0x32 (Wind), 0x33 (Track), 0x36 (FE Capabilities), and 0x47 (Command Status) in decodeAntPacketForLog', () => {
    // GV-2 Wind Resistance
    const wind = new Uint8Array([0x32, 0xff, 0xff, 0xff, 0xff, 0x00, 0x93, 0x41]);
    expect(decodeAntPacketForLog(wind, DeviceType.FEC, 'trainer')).toEqual({
      windCoeffKgPerM: 0,
      windSpeedKmh: 20,
      draftingFactor: 0.65,
    });
    expect(decodeAntPacketForLog(wind, DeviceType.BIKE_POWER, 'power_meter')).toBeUndefined();

    // GV-5 Track Resistance
    const track = new Uint8Array([0x33, 0xff, 0xff, 0xff, 0xff, 0x4c, 0x4f, 0x50]);
    const decTrack = decodeAntPacketForLog(track, DeviceType.FEC, 'trainer');
    expect(decTrack?.gradePct).toBeCloseTo(3.0, 2);
    expect(decTrack?.crr).toBeCloseTo(0.004, 5);
    expect(decodeAntPacketForLog(track, DeviceType.BIKE_POWER, 'power_meter')).toBeUndefined();

    // GV-8 FE Capabilities (both v2.1.5 and <=2.1.4)
    const capNew = new Uint8Array([0x36, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x07]);
    const capOld = new Uint8Array([0x36, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0x07]);
    for (const cap of [capNew, capOld]) {
      expect(decodeAntPacketForLog(cap, DeviceType.FEC, 'trainer')).toEqual({
        basicResistanceSupported: true,
        targetPowerSupported: true,
        simulationSupported: true,
        rawCapabilities: 0x07,
      });
    }
    expect(decodeAntPacketForLog(capNew, DeviceType.BIKE_POWER, 'power_meter')).toBeUndefined();

    // GV-9 Command Status
    const cmdStatus = new Uint8Array([0x47, 0x33, 0x00, 0x00, 0xff, 0x4c, 0x4f, 0x50]);
    expect(decodeAntPacketForLog(cmdStatus, DeviceType.FEC, 'trainer')).toEqual({
      lastCommandId: 0x33,
      sequence: 0,
      status: 0,
      statusLabel: 'Pass',
      data: [0xff, 0x4c, 0x4f, 0x50],
    });
    expect(decodeAntPacketForLog(cmdStatus, DeviceType.BIKE_POWER, 'power_meter')).toBeUndefined();
  });

  it('preserves ANT+ v1 NDJSON output unchanged when transport and bleDeviceName are omitted', async () => {
    const recorder = new AntSessionRecorder();
    const startMs = 1_700_000_000_000;
    await recorder.start(emptyMeta(), { preferStream: false, nowMs: startMs });
    expect(recorder.currentFilename).toMatch(/^irt-ant-log-/);

    recorder.recordMeta(emptyMeta(), startMs + 100);
    const res = await recorder.stop(startMs + 200);
    const lines = res.jsonlContent!
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));

    expect('transport' in lines[0]).toBe(false);
    expect('bleDeviceName' in lines[0]).toBe(false);
    expect('transport' in lines[1]).toBe(false);
    expect('bleDeviceName' in lines[1]).toBe(false);
  });

  it('records BLE FTMS sessions with irt-ble-log filename, transport metadata, and type:ble events', async () => {
    const recorder = new AntSessionRecorder();
    const startMs = new Date(2026, 11, 21, 9, 30, 15).getTime();
    const bleMeta: SessionMetadata = {
      transport: 'ble',
      bleDeviceName: 'E-Motion',
      trainer: { deviceId: 0x1234, deviceType: DeviceType.FEC },
      powerMeter: null,
      productInfo: { swRevision: '2.2.0', serialNumber: 0xabcd1234 },
      manufacturerInfo: { hwRevision: 3, manufacturerId: 0, modelNumber: 0x5248 },
      batteryStatus: null,
      fecSettings: null,
      fecUserConfig: null,
      fecPowerAdjust: null,
    };

    const started = await recorder.start(bleMeta, { preferStream: false, nowMs: startMs });
    expect(started).toBe(true);
    expect(recorder.currentFilename).toBe('irt-ble-log-2026-12-21_09-30-15.jsonl');

    recorder.recordBleEvent(
      {
        dir: 'TX',
        serviceUuid: '0x1826',
        charUuid: '0x2AD9',
        hex: '05 c8 00',
        decoded: 'Set Target Power 200W',
        note: 'ERG 200W',
      },
      startMs + 150,
    );
    recorder.recordBleEvent(
      {
        dir: 'INDICATE',
        serviceUuid: '0x1826',
        charUuid: '0x2AD9',
        hex: '80 05 01',
        decoded: 'Response Op 0x05: Success',
      },
      startMs + 220,
    );
    recorder.recordBleEvent(
      {
        dir: 'NOTIFY',
        serviceUuid: '0x1826',
        charUuid: '0x2AD2',
        hex: '60 00 e8 03 32 00 c8 00',
      },
      startMs + 1000,
    );
    recorder.recordMarker('interval_start', { targetW: 200 }, startMs + 1100);

    const res = await recorder.stop(startMs + 2000);
    expect(res.packetCount).toBe(3);
    const records = res.jsonlContent!
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));

    expect(records).toHaveLength(6);
    expect(records[0]).toMatchObject({
      v: 1,
      type: 'session',
      transport: 'ble',
      bleDeviceName: 'E-Motion',
      productInfo: { swRevision: '2.2.0', serialNumber: 0xabcd1234 },
    });
    expect(records[1]).toEqual({
      v: 1,
      type: 'ble',
      tsMs: startMs + 150,
      elapsedMs: 150,
      dir: 'TX',
      serviceUuid: '0x1826',
      charUuid: '0x2AD9',
      hex: '05 c8 00',
      decoded: 'Set Target Power 200W',
      note: 'ERG 200W',
    });
    expect(records[2]).toEqual({
      v: 1,
      type: 'ble',
      tsMs: startMs + 220,
      elapsedMs: 220,
      dir: 'INDICATE',
      serviceUuid: '0x1826',
      charUuid: '0x2AD9',
      hex: '80 05 01',
      decoded: 'Response Op 0x05: Success',
    });
    expect(records[3]).toEqual({
      v: 1,
      type: 'ble',
      tsMs: startMs + 1000,
      elapsedMs: 1000,
      dir: 'NOTIFY',
      serviceUuid: '0x1826',
      charUuid: '0x2AD2',
      hex: '60 00 e8 03 32 00 c8 00',
    });
    expect('decoded' in records[3]).toBe(false);
    expect('note' in records[3]).toBe(false);
    expect(records[4]).toMatchObject({
      type: 'marker',
      label: 'interval_start',
      details: { targetW: 200 },
    });
    expect(records[5]).toMatchObject({
      type: 'session_end',
      elapsedMs: 2000,
      packetCount: 3,
    });
  });

  it('supports custom filenamePrefix override in start() and ignores recordBleEvent when inactive', async () => {
    const recorder = new AntSessionRecorder();
    recorder.recordBleEvent({
      dir: 'READ',
      serviceUuid: '0x180A',
      charUuid: '0x2A26',
      hex: '32 2e 32 2e 30',
    });
    expect(recorder.count).toBe(0);

    const startMs = new Date(2026, 11, 21, 10, 0, 0).getTime();
    await recorder.start(emptyMeta({ transport: 'ble' }), {
      preferStream: false,
      nowMs: startMs,
      filenamePrefix: 'custom-ftms',
    });
    expect(recorder.currentFilename).toBe('custom-ftms-2026-12-21_10-00-00.jsonl');
    await recorder.stop(startMs + 500);
  });
});
