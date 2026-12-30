import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_BLE_SIM_PARAMS,
  EXTRA_INFO_SYNC_GUARD_MS,
  applyFtmsStatusEvent,
  buildBleSimulationParams,
  classifyBleDisconnectOutcome,
  executeBleMoveServoSteps,
  executeBleWriteAntChannels,
  isBlePickerCancelledError,
  mapDisToManufacturerInfo,
  mapDisToProductInfo,
  mergeTrackIntoSimParams,
  reducePlainFtmsSpinDownStatus,
  resolveTargetResistanceFormat,
  scaleTargetResistanceLevel,
  shouldResetRideOnBleConnect,
  syncBleStateFromExtraInfo,
} from './useBleFtmsDevice';
import {
  ANT_PAUSE_SYNC_GUARD_MS,
  TRANSPORT_STORAGE_KEY,
  deriveTrainerCapabilities,
  executePauseTrainer,
  executeStartOrResume,
  executeStartSpinDown,
  executeStopTrainer,
  initSawAntPausedFeState,
  reconcileAntPauseFromTelemetry,
  resolveEffectiveTrainerPaused,
  resolveInitialTransportMode,
  resolvePauseSnapshot,
  restorePausedSnapshot,
  selectWriteFecAntChannels,
  selectWriteFecMagnetType,
  shouldClearPauseOnResistanceCommand,
  teardownActiveTransportForSwitch,
} from './useTrainerDevice';
import { AntPage, FecFeState } from '../ant/irtProtocol';
import { mapCpsToBikePowerTelemetry } from './useBlePowerMeter';

describe('resolveInitialTransportMode', () => {
  it('honors saved preference when valid and supported', () => {
    expect(
      resolveInitialTransportMode({
        saved: 'ble',
        webUsbSupported: true,
        webBleSupported: true,
      }),
    ).toBe('ble');

    expect(
      resolveInitialTransportMode({
        saved: 'ant',
        webUsbSupported: true,
        webBleSupported: true,
      }),
    ).toBe('ant');
  });

  it('ignores saved preference when that transport is unsupported on current browser', () => {
    expect(
      resolveInitialTransportMode({
        saved: 'ant',
        webUsbSupported: false,
        webBleSupported: true,
      }),
    ).toBe('ble');

    expect(
      resolveInitialTransportMode({
        saved: 'ble',
        webUsbSupported: true,
        webBleSupported: false,
      }),
    ).toBe('ant');
  });

  it('defaults to ble when WebUSB is unavailable and Web Bluetooth is available', () => {
    expect(
      resolveInitialTransportMode({
        saved: null,
        webUsbSupported: false,
        webBleSupported: true,
      }),
    ).toBe('ble');
  });

  it('defaults to ant when WebUSB is available or when neither transport is available', () => {
    expect(
      resolveInitialTransportMode({
        saved: null,
        webUsbSupported: true,
        webBleSupported: true,
      }),
    ).toBe('ant');

    expect(
      resolveInitialTransportMode({
        saved: null,
        webUsbSupported: false,
        webBleSupported: false,
      }),
    ).toBe('ant');

    expect(
      resolveInitialTransportMode({
        saved: 'invalid-value',
        webUsbSupported: true,
        webBleSupported: true,
      }),
    ).toBe('ant');
  });

  it('exports the expected localStorage key', () => {
    expect(TRANSPORT_STORAGE_KEY).toBe('irt-transport-mode');
  });
});

describe('deriveTrainerCapabilities', () => {
  it('enables full ANT+ capabilities on firmware >= 2.1.5 and gates wind/drafting on older firmware', () => {
    const modernAnt = deriveTrainerCapabilities({
      mode: 'ant',
      bleFtmsSupported: false,
      swRevision: '2.2.0',
    });
    expect(modernAnt).toEqual({
      canControlErg: true,
      canControlSim: true,
      canControlWind: true,
      canControlDrafting: true,
      canControlBasicResistance: true,
      canControlPauseResume: true,
      supportsNativePause: false,
      canSetWheelCircumference: true,
      canMoveServo: true,
      hasExtraInfo: true,
      canSpinDown: true,
      canSpinDownMagOn: true,
      canSkipWarmup: true,
      canReadWriteSettings: true,
      canReadBootDiag: true,
      canPowerControl: true,
      canTriggerDfuOverTransport: true,
      canStreamRaw: false,
    });

    const oldAnt = deriveTrainerCapabilities({
      mode: 'ant',
      bleFtmsSupported: false,
      swRevision: '2.1.4',
    });
    expect(oldAnt.canControlWind).toBe(false);
    expect(oldAnt.canControlDrafting).toBe(false);
    expect(oldAnt.canControlErg).toBe(true);
    expect(oldAnt.canControlSim).toBe(true);
    expect(oldAnt.canMoveServo).toBe(true);
  });

  it('fails closed on plain BLE FTMS without bit 15 (v2.2.0 / v2.2.1)', () => {
    const bleFtms = deriveTrainerCapabilities({
      mode: 'ble',
      bleFtmsSupported: true,
      bleAdminSupported: false,
      bleSpinDownSupported: false,
      bleHasControl: true,
      swRevision: '2.2.0',
    });
    expect(bleFtms).toEqual({
      canControlErg: true,
      canControlSim: true,
      canControlWind: true,
      canControlDrafting: true,
      canControlBasicResistance: true,
      canControlPauseResume: true,
      supportsNativePause: false,
      canSetWheelCircumference: true,
      canMoveServo: false,
      hasExtraInfo: false,
      canSpinDown: false,
      canSpinDownMagOn: false,
      canSkipWarmup: false,
      canReadWriteSettings: false,
      canReadBootDiag: false,
      canPowerControl: false,
      canTriggerDfuOverTransport: false,
      canStreamRaw: false,
    });
  });

  it('enables Mag-OFF spin-down only on plain BLE FTMS with bit 15 and control', () => {
    const withCtrl = deriveTrainerCapabilities({
      mode: 'ble',
      bleFtmsSupported: true,
      bleAdminSupported: false,
      bleSpinDownSupported: true,
      bleHasControl: true,
      swRevision: '2.3.0',
    });
    expect(withCtrl.canSpinDown).toBe(true);
    expect(withCtrl.canSpinDownMagOn).toBe(false);
    expect(withCtrl.canSkipWarmup).toBe(false);
    expect(withCtrl.canMoveServo).toBe(false);
    expect(withCtrl.canReadWriteSettings).toBe(false);

    const withoutCtrl = deriveTrainerCapabilities({
      mode: 'ble',
      bleFtmsSupported: true,
      bleAdminSupported: false,
      bleSpinDownSupported: true,
      bleHasControl: false,
      swRevision: '2.3.0',
    });
    expect(withoutCtrl.canSpinDown).toBe(false);

    // Omitted bleHasControl must fail closed
    const omittedCtrl = deriveTrainerCapabilities({
      mode: 'ble',
      bleFtmsSupported: true,
      bleAdminSupported: false,
      bleSpinDownSupported: true,
      swRevision: '2.3.0',
    });
    expect(omittedCtrl.canSpinDown).toBe(false);
  });

  it('enables full IRT parity on BLE FTMS + Admin Service', () => {
    const bleAdmin = deriveTrainerCapabilities({
      mode: 'ble',
      bleFtmsSupported: true,
      bleAdminSupported: true,
      bleSpinDownSupported: true,
      bleHasControl: false,
      swRevision: '2.3.0',
    });
    expect(bleAdmin).toEqual({
      canControlErg: true,
      canControlSim: true,
      canControlWind: true,
      canControlDrafting: true,
      canControlBasicResistance: true,
      canControlPauseResume: true,
      supportsNativePause: false,
      canSetWheelCircumference: true,
      canMoveServo: true,
      hasExtraInfo: true,
      canSpinDown: true,
      canSpinDownMagOn: true,
      canSkipWarmup: true,
      canReadWriteSettings: true,
      canReadBootDiag: true,
      canPowerControl: true,
      canTriggerDfuOverTransport: true,
      canStreamRaw: true,
    });
  });

  it('disables all FTMS write controls in BLE CPS-only read-only fallback mode', () => {
    const bleCpsOnly = deriveTrainerCapabilities({
      mode: 'ble',
      bleFtmsSupported: false,
      swRevision: '2.1.5',
    });
    expect(bleCpsOnly).toEqual({
      canControlErg: false,
      canControlSim: false,
      canControlWind: false,
      canControlDrafting: false,
      canControlBasicResistance: false,
      canControlPauseResume: false,
      supportsNativePause: false,
      canSetWheelCircumference: false,
      canMoveServo: false,
      hasExtraInfo: false,
      canSpinDown: false,
      canSpinDownMagOn: false,
      canSkipWarmup: false,
      canReadWriteSettings: false,
      canReadBootDiag: false,
      canPowerControl: false,
      canTriggerDfuOverTransport: false,
      canStreamRaw: false,
    });
  });

  it('enables supportsNativePause on FW >= 2.9.0 for ANT+ and BLE FTMS (never CPS-only)', () => {
    expect(
      deriveTrainerCapabilities({
        mode: 'ant',
        bleFtmsSupported: false,
        swRevision: '2.8.9',
      }).supportsNativePause,
    ).toBe(false);
    expect(
      deriveTrainerCapabilities({
        mode: 'ant',
        bleFtmsSupported: false,
        swRevision: '2.9.0',
      }).supportsNativePause,
    ).toBe(true);
    expect(
      deriveTrainerCapabilities({
        mode: 'ble',
        bleFtmsSupported: true,
        swRevision: '2.8.0',
      }).supportsNativePause,
    ).toBe(false);
    expect(
      deriveTrainerCapabilities({
        mode: 'ble',
        bleFtmsSupported: true,
        swRevision: '2.9.0',
      }).supportsNativePause,
    ).toBe(true);
    expect(
      deriveTrainerCapabilities({
        mode: 'ble',
        bleFtmsSupported: false,
        swRevision: '2.9.0',
      }).supportsNativePause,
    ).toBe(false);
  });
});

describe('park-and-restore Pause/Resume helpers', () => {
  it('prefers the last commanded snapshot over telemetry fallback', () => {
    const snap = resolvePauseSnapshot({
      lastCommanded: { mode: 'simulation', gradePct: 4.5, crr: 0.004, windSpeedKmh: 12 },
      trainerMode: 'erg',
      ergTargetW: 200,
      servoPosition: 1100,
      resistancePct: 50,
    });
    expect(snap).toEqual({ mode: 'simulation', gradePct: 4.5, crr: 0.004, windSpeedKmh: 12 });
  });

  it('falls back to live ERG target, engaged servo position, or basic % when no command was logged', () => {
    expect(
      resolvePauseSnapshot({
        lastCommanded: null,
        trainerMode: 'erg',
        ergTargetW: 215,
        servoPosition: 1150,
        resistancePct: 45,
      }),
    ).toEqual({ mode: 'erg', watts: 215 });

    expect(
      resolvePauseSnapshot({
        lastCommanded: null,
        trainerMode: 'standard',
        ergTargetW: null,
        servoPosition: 1100,
        resistancePct: 40,
      }),
    ).toEqual({ mode: 'standard', servoPos: 1100 });

    expect(
      resolvePauseSnapshot({
        lastCommanded: null,
        trainerMode: 'resistance',
        ergTargetW: null,
        servoPosition: 2000,
        resistancePct: 35,
      }),
    ).toEqual({ mode: 'resistance', basicPct: 35 });

    expect(
      resolvePauseSnapshot({
        lastCommanded: null,
        trainerMode: 'standard',
        ergTargetW: null,
        servoPosition: 2000,
        resistancePct: 0,
      }),
    ).toBeNull();
  });

  it('restores ERG, full Simulation, track-only Simulation, Basic %, and Standard servo snapshots', async () => {
    const senders = {
      setTargetPower: vi.fn(async () => {}),
      setTrackResistance: vi.fn(async () => {}),
      setSimulation: vi.fn(async () => {}),
      setBasicResistance: vi.fn(async () => {}),
      moveServo: vi.fn(async () => {}),
      canMoveServo: true,
    };

    await restorePausedSnapshot({ mode: 'erg', watts: 240 }, senders);
    expect(senders.setTargetPower).toHaveBeenCalledWith(240);

    await restorePausedSnapshot(
      { mode: 'simulation', gradePct: 3.5, crr: 0.004, windCoeffKgPerM: 0.51, windSpeedKmh: 10 },
      senders,
    );
    expect(senders.setSimulation).toHaveBeenCalledWith({
      gradePct: 3.5,
      crr: 0.004,
      windCoeffKgPerM: 0.51,
      windSpeedKmh: 10,
    });

    await restorePausedSnapshot({ mode: 'simulation', gradePct: 2.0, crr: 0.005 }, senders);
    expect(senders.setTrackResistance).toHaveBeenCalledWith(2.0, 0.005);

    await restorePausedSnapshot({ mode: 'resistance', basicPct: 45 }, senders);
    expect(senders.setBasicResistance).toHaveBeenCalledWith(45);

    await restorePausedSnapshot({ mode: 'standard', servoPos: 1150 }, senders);
    expect(senders.moveServo).toHaveBeenCalledWith(1150);

    // Skips servo restore gracefully on plain BLE FTMS without Admin
    senders.moveServo.mockClear();
    await restorePausedSnapshot({ mode: 'standard', servoPos: 1150 }, { ...senders, canMoveServo: false });
    expect(senders.moveServo).not.toHaveBeenCalled();

    // Null snapshot is a clean no-op
    await restorePausedSnapshot(null, senders);
  });
});

describe('useBleFtmsDevice pure helpers', () => {
  it('maps DIS characteristics to ProductInfo and ManufacturerInfo', () => {
    expect(mapDisToProductInfo(null)).toBeNull();
    expect(mapDisToProductInfo({ manufacturerName: 'Inside Ride' })).toBeNull();
    expect(
      mapDisToProductInfo({
        fwRevision: '2.2.0',
        serialNumber: 0x12345678,
      }),
    ).toEqual({
      swRevision: '2.2.0',
      serialNumber: 0x12345678,
    });

    expect(mapDisToManufacturerInfo(null)).toBeNull();
    expect(mapDisToManufacturerInfo({ fwRevision: '2.2.0' })).toBeNull();
    expect(
      mapDisToManufacturerInfo({
        hwRevision: 3,
        modelNumber: 0x5248,
      }),
    ).toEqual({
      hwRevision: 3,
      manufacturerId: 0,
      modelNumber: 0x5248,
    });
  });

  it('preserves windSpeedMps and cw when updating grade via setTrackResistance', () => {
    const sim = buildBleSimulationParams({
      gradePct: 3.5,
      crr: 0.005,
      windSpeedKmh: 18,
      windCoeffKgPerM: 0.42,
    });
    expect(sim.windSpeedMps).toBeCloseTo(5.0, 5);
    expect(sim.gradePct).toBe(3.5);
    expect(sim.crr).toBe(0.005);
    expect(sim.cw).toBe(0.42);

    // Tapping +1% grade must NOT clobber wind or cw!
    const next = mergeTrackIntoSimParams(sim, 4.5, 0.004);
    expect(next).toEqual({
      windSpeedMps: 5.0,
      gradePct: 4.5,
      crr: 0.004,
      cw: 0.42,
    });
  });

  it('uses standard defaults in buildBleSimulationParams when optional fields are omitted', () => {
    expect(buildBleSimulationParams({ gradePct: 2.0 })).toEqual({
      windSpeedMps: 0,
      gradePct: 2.0,
      crr: 0.004,
      cw: 0.51,
    });
  });

  it('folds draftingFactor into cw in buildBleSimulationParams', () => {
    expect(
      buildBleSimulationParams({
        gradePct: 0,
        crr: 0.004,
        windCoeffKgPerM: 0.51,
        draftingFactor: 0.65,
      }),
    ).toEqual({
      windSpeedMps: 0,
      gradePct: 0,
      crr: 0.004,
      cw: 0.33,
    });
    expect(
      buildBleSimulationParams({
        gradePct: 0,
        windCoeffKgPerM: 0.51,
        draftingFactor: 0.0,
      }).cw,
    ).toBe(0);
  });

  it('reduces all FTMS Status (0x2ADA) events accurately', () => {
    const initial = {
      trainerMode: null,
      ergTargetW: null,
      trainerPaused: false,
      lastSimParams: { ...DEFAULT_BLE_SIM_PARAMS },
      wheelCircumferenceMm: null,
      hasControl: true,
    };

    const sErg = applyFtmsStatusEvent(initial, {
      kind: 'target_power_changed',
      opCode: 0x08,
      targetPowerW: 225,
    });
    expect(sErg.trainerMode).toBe('erg');
    expect(sErg.ergTargetW).toBe(225);
    expect(sErg.trainerPaused).toBe(false);

    const sPark = applyFtmsStatusEvent(sErg, {
      kind: 'target_power_changed',
      opCode: 0x08,
      targetPowerW: 0,
    });
    expect(sPark.trainerMode).toBe('standard');
    expect(sPark.ergTargetW).toBeNull();

    const sRes = applyFtmsStatusEvent(sPark, {
      kind: 'target_resistance_changed',
      opCode: 0x07,
      resistanceLevel: 45,
    });
    expect(sRes.trainerMode).toBe('resistance');
    expect(sRes.ergTargetW).toBeNull();

    const sSim = applyFtmsStatusEvent(sRes, {
      kind: 'simulation_changed',
      opCode: 0x12,
      params: { windSpeedMps: 3.5, gradePct: 6.0, crr: 0.004, cw: 0.51 },
    });
    expect(sSim.trainerMode).toBe('simulation');
    expect(sSim.lastSimParams).toEqual({ windSpeedMps: 3.5, gradePct: 6.0, crr: 0.004, cw: 0.51 });

    const sPause = applyFtmsStatusEvent(sSim, {
      kind: 'stopped_or_paused',
      opCode: 0x02,
      action: 'pause',
      rawParam: 0x02,
    });
    expect(sPause.trainerPaused).toBe(true);
    expect(sPause.trainerMode).toBe('simulation');

    const sResume = applyFtmsStatusEvent(sPause, {
      kind: 'started_or_resumed',
      opCode: 0x04,
    });
    expect(sResume.trainerPaused).toBe(false);

    const sStop = applyFtmsStatusEvent(sErg, {
      kind: 'stopped_or_paused',
      opCode: 0x02,
      action: 'stop',
      rawParam: 0x01,
    });
    expect(sStop.trainerPaused).toBe(false);
    expect(sStop.trainerMode).toBe('standard');
    expect(sStop.ergTargetW).toBeNull();

    const sWheel = applyFtmsStatusEvent(sResume, {
      kind: 'wheel_circumference_changed',
      opCode: 0x13,
      wheelCircumferenceMm: 2096,
      rawTenthMm: 20960,
    });
    expect(sWheel.wheelCircumferenceMm).toBe(2096);

    const sLost = applyFtmsStatusEvent(sWheel, {
      kind: 'control_permission_lost',
      opCode: 0xff,
    });
    expect(sLost.hasControl).toBe(false);

    const sReset = applyFtmsStatusEvent(sErg, { kind: 'reset', opCode: 0x01 });
    expect(sReset.trainerMode).toBe('standard');
    expect(sReset.ergTargetW).toBeNull();
    expect(sReset.trainerPaused).toBe(false);
    expect(sReset.hasControl).toBe(false);

    const sSpinReq = applyFtmsStatusEvent(initial, {
      kind: 'spin_down_status',
      opCode: 0x14,
      status: 'requested',
      rawStatus: 0x01,
    });
    expect(sSpinReq.statusMessage).toMatch(/started/i);
    const sSpinCoast = applyFtmsStatusEvent(initial, {
      kind: 'spin_down_status',
      opCode: 0x14,
      status: 'stop_pedaling',
      rawStatus: 0x04,
    });
    expect(sSpinCoast.statusMessage).toBe('Stop pedaling and coast.');
    expect(sSpinCoast.statusMessage).toMatch(/stop pedaling/i);
  });

  it('detects cancelled Bluetooth picker errors for both DOMException and Error polyfills', () => {
    expect(isBlePickerCancelledError(new DOMException('User cancelled', 'NotFoundError'))).toBe(true);
    expect(isBlePickerCancelledError(new DOMException('Aborted', 'AbortError'))).toBe(true);

    const errNotFound = new Error('User cancelled');
    errNotFound.name = 'NotFoundError';
    expect(isBlePickerCancelledError(errNotFound)).toBe(true);

    const errAbort = new Error('Aborted');
    errAbort.name = 'AbortError';
    expect(isBlePickerCancelledError(errAbort)).toBe(true);

    expect(isBlePickerCancelledError(new Error('GATT server disconnected'))).toBe(false);
    expect(isBlePickerCancelledError(new DOMException('Security error', 'SecurityError'))).toBe(false);
    expect(isBlePickerCancelledError('NotFoundError')).toBe(false);
    expect(isBlePickerCancelledError(null)).toBe(false);
  });

  it('preserves ride stats when reconnecting to the same BLE deviceId and resets on a new device', () => {
    expect(shouldResetRideOnBleConnect(null, 'dev-1')).toBe(true);
    expect(shouldResetRideOnBleConnect('dev-1', 'dev-1')).toBe(false);
    expect(shouldResetRideOnBleConnect('dev-1', 'dev-2')).toBe(true);
  });

  it('selects sint16 target resistance format only when 0x2AD6 range has min < 0 or max > 255', () => {
    expect(resolveTargetResistanceFormat(null)).toBe('uint8');
    expect(resolveTargetResistanceFormat({ min: 0, max: 100, increment: 1 })).toBe('uint8');
    expect(resolveTargetResistanceFormat({ min: 0, max: 255, increment: 1 })).toBe('uint8');
    expect(resolveTargetResistanceFormat({ min: 0, max: 256, increment: 1 })).toBe('sint16');
    expect(resolveTargetResistanceFormat({ min: 0, max: 1000, increment: 1 })).toBe('sint16');
    expect(resolveTargetResistanceFormat({ min: -10, max: 100, increment: 1 })).toBe('sint16');
  });

  it('scales target resistance levels and handles moveServo ERG/Sim control acquisition cleanly', async () => {
    expect(scaleTargetResistanceLevel(50, null)).toBe(50);
    expect(scaleTargetResistanceLevel(50, { min: 0, max: 100, increment: 1 })).toBe(50);
    expect(scaleTargetResistanceLevel(50, { min: 0, max: 1000, increment: 1 })).toBe(500);
    expect(scaleTargetResistanceLevel(25, { min: -100, max: 100, increment: 1 })).toBe(-50);
    expect(() => scaleTargetResistanceLevel(101, { min: 0, max: 1000, increment: 1 })).toThrow(
      RangeError,
    );

    // Exiting ERG (mode 2) with hasControl=false requests control, scales to 0..1000 sint16, then sends 0xF0:0x61
    const order: string[] = [];
    const setTargetResistance = vi.fn(async (level: number, fmt: 'uint8' | 'sint16') => {
      order.push(`res:${level}:${fmt}`);
    });
    const requestControl = vi.fn(async () => {
      order.push('reqCtrl');
    });
    const sendAdminPage = vi.fn(async (payload: Uint8Array) => {
      order.push(`admin:${payload[0]}:${payload[1]}`);
    });

    await executeBleMoveServoSteps({
      position: 1200, // 50% of 1600..800
      currentResistanceMode: 2,
      resistanceRange: { min: 0, max: 1000, increment: 1 },
      hasControl: false,
      requestControl,
      setTargetResistance,
      sendAdminPage,
    });
    expect(order).toEqual(['reqCtrl', 'res:500:sint16', 'admin:240:97']);

    // If requestControl fails, surfaces clear error and sends neither 0x04 nor 0xF0:0x61
    const setResFail = vi.fn(async () => {});
    const sendAdminFail = vi.fn(async () => {});
    await expect(
      executeBleMoveServoSteps({
        position: 1200,
        currentResistanceMode: 3,
        resistanceRange: { min: 0, max: 100, increment: 1 },
        hasControl: false,
        requestControl: async () => {
          throw new Error('Control busy');
        },
        setTargetResistance: setResFail,
        sendAdminPage: sendAdminFail,
      }),
    ).rejects.toThrow(/FTMS control required.*Control busy/i);
    expect(setResFail).not.toHaveBeenCalled();
    expect(sendAdminFail).not.toHaveBeenCalled();

    // Standard mode (mode 1) skips FTMS control & resistance completely
    const reqCtrlStd = vi.fn(async () => {});
    const setResStd = vi.fn(async () => {});
    const sendAdminStd = vi.fn(async () => {});
    await executeBleMoveServoSteps({
      position: 1400,
      currentResistanceMode: 1,
      resistanceRange: { min: 0, max: 1000, increment: 1 },
      hasControl: false,
      requestControl: reqCtrlStd,
      setTargetResistance: setResStd,
      sendAdminPage: sendAdminStd,
    });
    expect(reqCtrlStd).not.toHaveBeenCalled();
    expect(setResStd).not.toHaveBeenCalled();
    expect(sendAdminStd).toHaveBeenCalledTimes(1);

    // Small magnet computes exit Basic Resistance % over 1600..800
    const setResSmall = vi.fn(async () => {});
    const sendAdminSmall = vi.fn(async () => {});
    await executeBleMoveServoSteps({
      position: 1200,
      currentResistanceMode: 2,
      magnetType: 'small',
      resistanceRange: { min: 0, max: 100, increment: 1 },
      hasControl: true,
      requestControl: async () => {},
      setTargetResistance: setResSmall,
      sendAdminPage: sendAdminSmall,
    });
    expect(setResSmall).toHaveBeenCalledWith(50, 'uint8');
    expect(sendAdminSmall).toHaveBeenCalledTimes(1);
  });

  it('suppresses failed flash on plain-FTMS abort and clears stale state on external 0x14 0x01', () => {
    // Trailing 0x14 0x03 after local abort stays idle with no failed marker
    const aborted = reducePlainFtmsSpinDownStatus({
      status: 'error',
      expectingAbort: true,
      startedLocally: false,
      currentStage: 'idle',
      currentResponse: null,
      currentTargetRangeKmh: null,
    });
    expect(aborted).toEqual({
      stage: 'idle',
      response: null,
      targetRangeKmh: null,
      expectingAbort: false,
      startedLocally: false,
      requested: false,
      recordMarkerSuccess: null,
    });

    // Real error (not expecting abort) transitions to failed
    const realErr = reducePlainFtmsSpinDownStatus({
      status: 'error',
      expectingAbort: false,
      startedLocally: true,
      currentStage: 'coast',
      currentResponse: null,
      currentTargetRangeKmh: { low: 38.45, high: 42.05 },
    });
    expect(realErr.stage).toBe('failed');
    expect(realErr.response?.spinDownSuccess).toBe(false);
    expect(realErr.recordMarkerSuccess).toBe(false);

    // External 0x14 0x01 after previous pass clears stale response & target range
    const extStart = reducePlainFtmsSpinDownStatus({
      status: 'requested',
      expectingAbort: false,
      startedLocally: false,
      currentStage: 'passed',
      currentResponse: { zeroOffsetSuccess: false, spinDownSuccess: true },
      currentTargetRangeKmh: { low: 38.45, high: 42.05 },
    });
    expect(extStart.stage).toBe('warmup');
    expect(extStart.response).toBeNull();
    expect(extStart.targetRangeKmh).toBeNull();

    // Local 0x14 0x01 keeps target range from Op 0x13 7 B response and clears stale response
    const localStart = reducePlainFtmsSpinDownStatus({
      status: 'requested',
      expectingAbort: false,
      startedLocally: true,
      currentStage: 'starting',
      currentResponse: { zeroOffsetSuccess: false, spinDownSuccess: true },
      currentTargetRangeKmh: { low: 38.45, high: 42.05 },
    });
    expect(localStart.stage).toBe('warmup');
    expect(localStart.response).toBeNull();
    expect(localStart.targetRangeKmh).toEqual({ low: 38.45, high: 42.05 });
  });

  it('classifies expected DFU reboot disconnects as disconnected rather than lost', () => {
    const dfuOut = classifyBleDisconnectOutcome(true, 'BLE device disconnected');
    expect(dfuOut.connectionState).toBe('disconnected');
    expect(dfuOut.statusMessage).toMatch(/DFU bootloader/i);

    const dropOut = classifyBleDisconnectOutcome(false, 'BLE device disconnected');
    expect(dropOut.connectionState).toBe('lost');
    expect(dropOut.statusMessage).toMatch(/BLE connection lost/i);
  });
});

describe('teardownActiveTransportForSwitch', () => {
  it('flushes active BLE recording on switch even when BLE connectionState is disconnected', async () => {
    const bleDisconnect = vi.fn(async () => {});
    const bleStopRecording = vi.fn(async () => {});
    const antDisconnectStick = vi.fn(async () => {});
    const antDisconnectDevice = vi.fn(async () => {});
    const antStopRecording = vi.fn(async () => {});

    await teardownActiveTransportForSwitch({
      currentMode: 'ble',
      ant: {
        stickConnected: false,
        activeDevice: null,
        recording: false,
        disconnectStick: antDisconnectStick,
        disconnectDevice: antDisconnectDevice,
        stopRecording: antStopRecording,
      },
      ble: {
        connectionState: 'disconnected',
        recording: true,
        disconnect: bleDisconnect,
        stopRecording: bleStopRecording,
      },
    });

    expect(bleDisconnect).toHaveBeenCalledTimes(1);
    expect(bleStopRecording).toHaveBeenCalledTimes(1);
    expect(antDisconnectStick).not.toHaveBeenCalled();
    expect(antStopRecording).not.toHaveBeenCalled();
  });

  it('disconnects BLE without calling stopRecording when connected and not recording', async () => {
    const bleDisconnect = vi.fn(async () => {});
    const bleStopRecording = vi.fn(async () => {});

    await teardownActiveTransportForSwitch({
      currentMode: 'ble',
      ant: {
        stickConnected: false,
        activeDevice: null,
        recording: false,
        disconnectStick: vi.fn(async () => {}),
        disconnectDevice: vi.fn(async () => {}),
        stopRecording: vi.fn(async () => {}),
      },
      ble: {
        connectionState: 'connected',
        recording: false,
        disconnect: bleDisconnect,
        stopRecording: bleStopRecording,
      },
    });

    expect(bleDisconnect).toHaveBeenCalledTimes(1);
    expect(bleStopRecording).not.toHaveBeenCalled();
  });

  it('flushes active ANT+ recording on switch when stick is already disconnected', async () => {
    const antDisconnectStick = vi.fn(async () => {});
    const antDisconnectDevice = vi.fn(async () => {});
    const antStopRecording = vi.fn(async () => {});

    await teardownActiveTransportForSwitch({
      currentMode: 'ant',
      ant: {
        stickConnected: false,
        activeDevice: null,
        recording: true,
        disconnectStick: antDisconnectStick,
        disconnectDevice: antDisconnectDevice,
        stopRecording: antStopRecording,
      },
      ble: {
        connectionState: 'disconnected',
        recording: false,
        disconnect: vi.fn(async () => {}),
        stopRecording: vi.fn(async () => {}),
      },
    });

    expect(antDisconnectStick).not.toHaveBeenCalled();
    expect(antDisconnectDevice).not.toHaveBeenCalled();
    expect(antStopRecording).toHaveBeenCalledTimes(1);
  });

  it('calls disconnectStick when leaving ANT+ while stick is connected', async () => {
    const antDisconnectStick = vi.fn(async () => {});
    const antStopRecording = vi.fn(async () => {});

    await teardownActiveTransportForSwitch({
      currentMode: 'ant',
      ant: {
        stickConnected: true,
        activeDevice: { deviceId: 1234, deviceType: 0x11 },
        recording: true,
        disconnectStick: antDisconnectStick,
        disconnectDevice: vi.fn(async () => {}),
        stopRecording: antStopRecording,
      },
      ble: {
        connectionState: 'disconnected',
        recording: false,
        disconnect: vi.fn(async () => {}),
        stopRecording: vi.fn(async () => {}),
      },
    });

    expect(antDisconnectStick).toHaveBeenCalledTimes(1);
    expect(antStopRecording).not.toHaveBeenCalled();
  });

  it('disconnects external BLE power meter cleanly when switching BLE -> ANT+ without touching ANT+', async () => {
    const bleDisconnect = vi.fn(async () => {});
    const blePmDisconnect = vi.fn(async () => {});
    const antDisconnectStick = vi.fn(async () => {});

    await teardownActiveTransportForSwitch({
      currentMode: 'ble',
      ant: {
        stickConnected: false,
        activeDevice: null,
        recording: false,
        disconnectStick: antDisconnectStick,
        disconnectDevice: vi.fn(async () => {}),
        stopRecording: vi.fn(async () => {}),
      },
      ble: {
        connectionState: 'disconnected',
        recording: false,
        disconnect: bleDisconnect,
        stopRecording: vi.fn(async () => {}),
      },
      blePm: {
        connectionState: 'connected',
        disconnect: blePmDisconnect,
      },
    });

    expect(bleDisconnect).not.toHaveBeenCalled();
    expect(blePmDisconnect).toHaveBeenCalledTimes(1);
    expect(antDisconnectStick).not.toHaveBeenCalled();
  });

  it('does not disconnect BLE power meter when switching ANT+ -> BLE', async () => {
    const blePmDisconnect = vi.fn(async () => {});
    const antDisconnectStick = vi.fn(async () => {});

    await teardownActiveTransportForSwitch({
      currentMode: 'ant',
      ant: {
        stickConnected: true,
        activeDevice: null,
        recording: false,
        disconnectStick: antDisconnectStick,
        disconnectDevice: vi.fn(async () => {}),
        stopRecording: vi.fn(async () => {}),
      },
      ble: {
        connectionState: 'disconnected',
        recording: false,
        disconnect: vi.fn(async () => {}),
        stopRecording: vi.fn(async () => {}),
      },
      blePm: {
        connectionState: 'connected',
        disconnect: blePmDisconnect,
      },
    });

    expect(antDisconnectStick).toHaveBeenCalledTimes(1);
    expect(blePmDisconnect).not.toHaveBeenCalled();
  });
});

describe('mapCpsToBikePowerTelemetry', () => {
  it('maps CPS power, crank cadence, and left-reference pedal balance cleanly', () => {
    expect(
      mapCpsToBikePowerTelemetry({
        data: {
          flags: 0x0023,
          instantPowerW: 260,
          pedalPowerBalancePct: 48.5,
          pedalPowerBalanceRef: 'left',
          cumulativeCrankRevs: 0x0123,
          lastCrankEventTime1024: 4096,
        },
        eventCount: 257,
        cadenceRpm: 92,
      }),
    ).toEqual({
      page: 0x10,
      eventCount: 1,
      instantPowerW: 260,
      cadenceRpm: 92,
      pedalPowerPct: 48.5,
      pedalPowerRight: false,
      crankTicks: 0x23,
    });

    expect(
      mapCpsToBikePowerTelemetry({
        data: {
          flags: 0x0001,
          instantPowerW: 180,
          pedalPowerBalancePct: 50,
          pedalPowerBalanceRef: 'unknown',
        },
        eventCount: 5,
        cadenceRpm: null,
      }),
    ).toEqual({
      page: 0x10,
      eventCount: 5,
      instantPowerW: 180,
      pedalPowerPct: 50,
    });
  });
});

describe('selectWriteFecMagnetType', () => {
  it('forwards to ANT+ or BLE Admin handler and fails closed when canReadWriteSettings is false', async () => {
    const antWrite = vi.fn(async () => {});
    const bleWrite = vi.fn(async () => {});

    const antHandler = selectWriteFecMagnetType({
      mode: 'ant',
      canReadWriteSettings: true,
      antWrite,
      bleWrite,
    });
    await antHandler('small');
    expect(antWrite).toHaveBeenCalledWith('small');
    expect(bleWrite).not.toHaveBeenCalled();

    const bleHandler = selectWriteFecMagnetType({
      mode: 'ble',
      canReadWriteSettings: true,
      antWrite,
      bleWrite,
    });
    await bleHandler('large');
    expect(bleWrite).toHaveBeenCalledWith('large');

    const disabledBle = selectWriteFecMagnetType({
      mode: 'ble',
      canReadWriteSettings: false,
      antWrite,
      bleWrite,
    });
    await expect(disabledBle('small')).rejects.toThrow(/IRT Admin BLE/i);
  });
});

describe('Phase 17 selectWriteFecAntChannels & executeBleWriteAntChannels', () => {
  it('forwards to ANT+ or BLE Admin handler and fails closed when canReadWriteSettings is false', async () => {
    const antWrite = vi.fn(async () => {});
    const bleWrite = vi.fn(async () => {});
    const cfg = { bikeSpeedEnabled: false, remoteCtrlEnabled: true };

    const antHandler = selectWriteFecAntChannels({
      mode: 'ant',
      canReadWriteSettings: true,
      antWrite,
      bleWrite,
    });
    await antHandler(cfg);
    expect(antWrite).toHaveBeenCalledWith(cfg);
    expect(bleWrite).not.toHaveBeenCalled();

    const bleHandler = selectWriteFecAntChannels({
      mode: 'ble',
      canReadWriteSettings: true,
      antWrite,
      bleWrite,
    });
    await bleHandler({ bikeSpeedEnabled: true, remoteCtrlEnabled: false });
    expect(bleWrite).toHaveBeenCalledWith({ bikeSpeedEnabled: true, remoteCtrlEnabled: false });

    const disabledBle = selectWriteFecAntChannels({
      mode: 'ble',
      canReadWriteSettings: false,
      antWrite,
      bleWrite,
    });
    await expect(disabledBle(cfg)).rejects.toThrow(/IRT Admin BLE/i);

    const disabledAnt = selectWriteFecAntChannels({
      mode: 'ant',
      canReadWriteSettings: false,
      antWrite,
      bleWrite,
    });
    await expect(disabledAnt(cfg)).rejects.toThrow(/unavailable/i);
  });

  it('executeBleWriteAntChannels fails closed below FW 2.5.0 and refreshes Page 0xF2 immediately', async () => {
    const sendAdminPage = vi.fn(async (_payload: Uint8Array) => {});
    const requestAdminPage = vi.fn(async (_pageId: number) => {});

    await expect(
      executeBleWriteAntChannels({
        config: { bikeSpeedEnabled: false, remoteCtrlEnabled: false },
        swRevision: '2.4.1',
        sendAdminPage,
        requestAdminPage,
      }),
    ).rejects.toThrow(/2\.5\.0/);
    expect(sendAdminPage).not.toHaveBeenCalled();
    expect(requestAdminPage).not.toHaveBeenCalled();

    await executeBleWriteAntChannels({
      config: { bikeSpeedEnabled: true, remoteCtrlEnabled: false },
      swRevision: '2.5.0',
      sendAdminPage,
      requestAdminPage,
    });
    expect(sendAdminPage).toHaveBeenCalledTimes(1);
    expect(Array.from(sendAdminPage.mock.calls[0][0])).toEqual([
      0xf0, 0x67, 0x22, 0x01, 0xff, 0xff, 0xff, 0xff,
    ]);
    expect(requestAdminPage).toHaveBeenCalledWith(AntPage.IRT_SETTINGS);

    const failingRead = vi.fn(async () => {
      throw new Error('Admin timeout');
    });
    await expect(
      executeBleWriteAntChannels({
        config: { bikeSpeedEnabled: false, remoteCtrlEnabled: true },
        swRevision: '2.5.0',
        sendAdminPage,
        requestAdminPage: failingRead,
      }),
    ).resolves.toBeUndefined();
  });
});

describe('syncBleStateFromExtraInfo', () => {
  it('syncs external ANT+ ERG target and clears ergTargetW for non-ERG modes', () => {
    const erg = syncBleStateFromExtraInfo(
      { trainerMode: null, ergTargetW: null },
      { resistanceMode: 2, target: 238 },
      { nowMs: 5000, lastLocalControlWriteMs: 0, inFlightCommands: 0 },
    );
    expect(erg).toEqual({ changed: true, trainerMode: 'erg', ergTargetW: 238 });

    // Identical state does not trigger redundant React updates
    const same = syncBleStateFromExtraInfo(
      { trainerMode: 'erg', ergTargetW: 238 },
      { resistanceMode: 2, target: 238 },
      { nowMs: 6000, lastLocalControlWriteMs: 0, inFlightCommands: 0 },
    );
    expect(same).toEqual({ changed: false, trainerMode: 'erg', ergTargetW: 238 });

    // Standard mode target (level 0..9) must not leak into ergTargetW
    const std = syncBleStateFromExtraInfo(
      { trainerMode: 'erg', ergTargetW: 238 },
      { resistanceMode: 1, target: 3 },
      { nowMs: 7000, lastLocalControlWriteMs: 0, inFlightCommands: 0 },
    );
    expect(std).toEqual({ changed: true, trainerMode: 'standard', ergTargetW: null });

    // Simulation mode clears ergTargetW
    const sim = syncBleStateFromExtraInfo(
      { trainerMode: 'standard', ergTargetW: null },
      { resistanceMode: 3, target: 0 },
      { nowMs: 8000, lastLocalControlWriteMs: 0, inFlightCommands: 0 },
    );
    expect(sim).toEqual({ changed: true, trainerMode: 'simulation', ergTargetW: null });
  });

  it('guards against stale in-flight 0xF1 frames during/right after local BLE control writes', () => {
    const duringFlight = syncBleStateFromExtraInfo(
      { trainerMode: 'erg', ergTargetW: 250 },
      { resistanceMode: 2, target: 150 },
      { nowMs: 10_000, lastLocalControlWriteMs: 0, inFlightCommands: 1 },
    );
    expect(duringFlight.changed).toBe(false);
    expect(duringFlight.ergTargetW).toBe(250);

    const rightAfterWrite = syncBleStateFromExtraInfo(
      { trainerMode: 'erg', ergTargetW: 250 },
      { resistanceMode: 2, target: 150 },
      {
        nowMs: 10_000 + EXTRA_INFO_SYNC_GUARD_MS - 1,
        lastLocalControlWriteMs: 10_000,
        inFlightCommands: 0,
      },
    );
    expect(rightAfterWrite.changed).toBe(false);
    expect(rightAfterWrite.ergTargetW).toBe(250);

    // Reconciles once guard window expires
    const afterGuard = syncBleStateFromExtraInfo(
      { trainerMode: 'erg', ergTargetW: 250 },
      { resistanceMode: 2, target: 150 },
      {
        nowMs: 10_000 + EXTRA_INFO_SYNC_GUARD_MS,
        lastLocalControlWriteMs: 10_000,
        inFlightCommands: 0,
      },
    );
    expect(afterGuard).toEqual({ changed: true, trainerMode: 'erg', ergTargetW: 150 });
  });
});

describe('Phase 18 native firmware pause/resume, legacy fallback, and ANT+ remote sync', () => {
  it('uses native FTMS Pause (0x08:0x02) and Resume (0x07) in BLE mode on FW >= 2.9.0 without 0% park or snapshot restore', async () => {
    const blePause = vi.fn(async () => {});
    const bleStartOrResume = vi.fn(async () => {});
    const antPause = vi.fn(async () => {});
    const antResume = vi.fn(async () => {});
    const rawSetBasicResistance = vi.fn(async () => {});
    const resolveSnapshot = vi.fn(() => ({ mode: 'erg' as const, watts: 220 }));
    const setPausedSnapshot = vi.fn();
    const setPwaPaused = vi.fn();
    const takePausedSnapshot = vi.fn(() => ({ mode: 'erg' as const, watts: 220 }));
    const restoreSnapshot = vi.fn(async () => {});

    await executePauseTrainer({
      isBle: true,
      supportsNativePause: true,
      blePause,
      antPause,
      rawSetBasicResistance,
      resolveSnapshot,
      setPausedSnapshot,
      setPwaPaused,
    });
    expect(blePause).toHaveBeenCalledTimes(1);
    expect(antPause).not.toHaveBeenCalled();
    expect(rawSetBasicResistance).not.toHaveBeenCalled();
    expect(resolveSnapshot).not.toHaveBeenCalled();
    expect(setPausedSnapshot).not.toHaveBeenCalled();

    await executeStartOrResume({
      isBle: true,
      supportsNativePause: true,
      bleTrainerPaused: true,
      bleStartOrResume,
      antResume,
      takePausedSnapshot,
      setPwaPaused,
      restoreSnapshot,
    });
    expect(bleStartOrResume).toHaveBeenCalledTimes(1);
    expect(antResume).not.toHaveBeenCalled();
    expect(takePausedSnapshot).not.toHaveBeenCalled();
    expect(restoreSnapshot).not.toHaveBeenCalled();
    expect(setPwaPaused).toHaveBeenCalledWith(false);
  });

  it('uses native ANT+ pause/resume (0xF0:0x67:0x24) on FW >= 2.9.0 without 0% park or snapshot restore', async () => {
    const blePause = vi.fn(async () => {});
    const bleStartOrResume = vi.fn(async () => {});
    const antPause = vi.fn(async () => {});
    const antResume = vi.fn(async () => {});
    const rawSetBasicResistance = vi.fn(async () => {});
    const setPausedSnapshot = vi.fn();
    const setPwaPaused = vi.fn();
    const onAntNativePaused = vi.fn();
    const onAntNativeResumed = vi.fn();
    const restoreSnapshot = vi.fn(async () => {});

    await executePauseTrainer({
      isBle: false,
      supportsNativePause: true,
      blePause,
      antPause,
      rawSetBasicResistance,
      resolveSnapshot: () => ({ mode: 'erg', watts: 250 }),
      setPausedSnapshot,
      setPwaPaused,
      onAntNativePaused,
    });
    expect(antPause).toHaveBeenCalledTimes(1);
    expect(blePause).not.toHaveBeenCalled();
    expect(rawSetBasicResistance).not.toHaveBeenCalled();
    expect(setPausedSnapshot).not.toHaveBeenCalled();
    expect(onAntNativePaused).toHaveBeenCalledTimes(1);
    expect(setPwaPaused).toHaveBeenCalledWith(true);

    await executeStartOrResume({
      isBle: false,
      supportsNativePause: true,
      bleTrainerPaused: false,
      bleStartOrResume,
      antResume,
      takePausedSnapshot: () => ({ mode: 'erg', watts: 250 }),
      setPwaPaused,
      onAntNativeResumed,
      restoreSnapshot,
    });
    expect(antResume).toHaveBeenCalledTimes(1);
    expect(bleStartOrResume).not.toHaveBeenCalled();
    expect(restoreSnapshot).not.toHaveBeenCalled();
    expect(onAntNativeResumed).toHaveBeenCalledTimes(1);
    expect(setPwaPaused).toHaveBeenLastCalledWith(false);
  });

  it('clears firmware pause lockout before sending 0% on ANT+ Stop (FW >= 2.9.0)', async () => {
    const order: string[] = [];
    await executeStopTrainer({
      isBle: false,
      supportsNativePause: true,
      isPaused: true,
      bleStop: async () => {
        order.push('bleStop');
      },
      antResume: async () => {
        order.push('antResume');
      },
      rawSetBasicResistance: async (pct) => {
        order.push(`basic:${pct}`);
      },
      clearLocalState: () => {
        order.push('clearLocal');
      },
    });
    expect(order).toEqual(['clearLocal', 'antResume', 'basic:0']);

    // When not paused, ANT+ Stop skips antResume
    const unpausedOrder: string[] = [];
    await executeStopTrainer({
      isBle: false,
      supportsNativePause: true,
      isPaused: false,
      bleStop: async () => {
        unpausedOrder.push('bleStop');
      },
      antResume: async () => {
        unpausedOrder.push('antResume');
      },
      rawSetBasicResistance: async (pct) => {
        unpausedOrder.push(`basic:${pct}`);
      },
      clearLocalState: () => {
        unpausedOrder.push('clearLocal');
      },
    });
    expect(unpausedOrder).toEqual(['clearLocal', 'basic:0']);

    // BLE Stop calls ble.stopTrainer() directly
    const bleOrder: string[] = [];
    await executeStopTrainer({
      isBle: true,
      supportsNativePause: true,
      isPaused: true,
      bleStop: async () => {
        bleOrder.push('bleStop');
      },
      antResume: async () => {
        bleOrder.push('antResume');
      },
      rawSetBasicResistance: async (pct) => {
        bleOrder.push(`basic:${pct}`);
      },
      clearLocalState: () => {
        bleOrder.push('clearLocal');
      },
    });
    expect(bleOrder).toEqual(['clearLocal', 'bleStop']);
  });

  it('preserves legacy (< 2.9.0) park-and-restore fallback on both BLE and ANT+', async () => {
    const blePause = vi.fn(async () => {});
    const bleStartOrResume = vi.fn(async () => {});
    const antPause = vi.fn(async () => {});
    const antResume = vi.fn(async () => {});
    const rawSetBasicResistance = vi.fn(async () => {});
    let savedSnap: { mode: 'erg'; watts: number } | null = null;
    const setPwaPaused = vi.fn();
    const restoreSnapshot = vi.fn(async () => {});

    // Legacy BLE pause -> snapshots & parks via rawSetBasicResistance(0), never ble.pauseTrainer()
    await executePauseTrainer({
      isBle: true,
      supportsNativePause: false,
      blePause,
      antPause,
      rawSetBasicResistance,
      resolveSnapshot: () => ({ mode: 'erg', watts: 195 }),
      setPausedSnapshot: (s) => {
        savedSnap = s as { mode: 'erg'; watts: number } | null;
      },
      setPwaPaused,
    });
    expect(blePause).not.toHaveBeenCalled();
    expect(antPause).not.toHaveBeenCalled();
    expect(rawSetBasicResistance).toHaveBeenCalledWith(0);
    expect(savedSnap).toEqual({ mode: 'erg', watts: 195 });
    expect(setPwaPaused).toHaveBeenCalledWith(true);

    // Legacy BLE resume -> calls bleStartOrResume only if bleTrainerPaused, and restores snapshot
    await executeStartOrResume({
      isBle: true,
      supportsNativePause: false,
      bleTrainerPaused: true,
      bleStartOrResume,
      antResume,
      takePausedSnapshot: () => {
        const s = savedSnap;
        savedSnap = null;
        return s;
      },
      setPwaPaused,
      restoreSnapshot,
    });
    expect(bleStartOrResume).toHaveBeenCalledTimes(1);
    expect(antResume).not.toHaveBeenCalled();
    expect(restoreSnapshot).toHaveBeenCalledWith({ mode: 'erg', watts: 195 });

    // Legacy ANT+ pause & resume -> snapshots, parks at 0%, restores snapshot
    rawSetBasicResistance.mockClear();
    restoreSnapshot.mockClear();
    await executePauseTrainer({
      isBle: false,
      supportsNativePause: false,
      blePause,
      antPause,
      rawSetBasicResistance,
      resolveSnapshot: () => ({ mode: 'erg', watts: 210 }),
      setPausedSnapshot: (s) => {
        savedSnap = s as { mode: 'erg'; watts: number } | null;
      },
      setPwaPaused,
    });
    expect(antPause).not.toHaveBeenCalled();
    expect(rawSetBasicResistance).toHaveBeenCalledWith(0);

    await executeStartOrResume({
      isBle: false,
      supportsNativePause: false,
      bleTrainerPaused: false,
      bleStartOrResume,
      antResume,
      takePausedSnapshot: () => savedSnap,
      setPwaPaused,
      restoreSnapshot,
    });
    expect(antResume).not.toHaveBeenCalled();
    expect(restoreSnapshot).toHaveBeenCalledWith({ mode: 'erg', watts: 210 });
  });

  it('syncs ANT+ remote Pause and remote 2nd-press Resume via Page 0x10 feState', () => {
    // Moving > 1.0 m/s with FE_FINISHED_PAUSED (4) => remote-initiated pause detected & latched
    expect(
      resolveEffectiveTrainerPaused({
        isBle: false,
        supportsNativePause: true,
        pwaPaused: false,
        bleTrainerPaused: false,
        antFeState: FecFeState.FINISHED_PAUSED,
        antSpeedMps: 8.5,
      }),
    ).toBe(true);

    // Legacy firmware (< 2.9.0) ignores feState
    expect(
      resolveEffectiveTrainerPaused({
        isBle: false,
        supportsNativePause: false,
        pwaPaused: false,
        bleTrainerPaused: false,
        antFeState: FecFeState.FINISHED_PAUSED,
        antSpeedMps: 8.5,
      }),
    ).toBe(false);

    // Natural coast-to-stop (speed <= 1.0 m/s, FE_FINISHED_PAUSED) does not falsely trigger pause
    expect(
      reconcileAntPauseFromTelemetry({
        feState: FecFeState.FINISHED_PAUSED,
        speedMps: 0.5,
        currentPwaPaused: false,
        sawPausedFeState: false,
        nowMs: 10_000,
        lastAntPauseCmdMs: 0,
      }),
    ).toEqual({ pwaPaused: false, sawPausedFeState: false });

    // Remote 1st press while riding -> latches pwaPaused=true, sawPausedFeState=true
    const latched = reconcileAntPauseFromTelemetry({
      feState: FecFeState.FINISHED_PAUSED,
      speedMps: 7.5,
      currentPwaPaused: false,
      sawPausedFeState: false,
      nowMs: 10_000,
      lastAntPauseCmdMs: 0,
    });
    expect(latched).toEqual({ pwaPaused: true, sawPausedFeState: true });

    // Rider coasts to 0 m/s while remote-paused -> stays paused
    const coasted = reconcileAntPauseFromTelemetry({
      feState: FecFeState.FINISHED_PAUSED,
      speedMps: 0.0,
      currentPwaPaused: latched.pwaPaused,
      sawPausedFeState: latched.sawPausedFeState,
      nowMs: 15_000,
      lastAntPauseCmdMs: 0,
    });
    expect(coasted).toEqual({ pwaPaused: true, sawPausedFeState: true });

    // Remote 2nd press Resume -> feState moves to FE_READY (2) -> clears pwaPaused
    expect(
      reconcileAntPauseFromTelemetry({
        feState: FecFeState.READY,
        speedMps: 0.0,
        currentPwaPaused: coasted.pwaPaused,
        sawPausedFeState: coasted.sawPausedFeState,
        nowMs: 18_000,
        lastAntPauseCmdMs: 0,
      }),
    ).toEqual({ pwaPaused: false, sawPausedFeState: false });

    // External Resume while riding -> feState moves to FE_IN_USE (3) -> clears pwaPaused
    expect(
      reconcileAntPauseFromTelemetry({
        feState: FecFeState.IN_USE,
        speedMps: 8.0,
        currentPwaPaused: true,
        sawPausedFeState: true,
        nowMs: 18_000,
        lastAntPauseCmdMs: 0,
      }),
    ).toEqual({ pwaPaused: false, sawPausedFeState: false });

    // Right after PWA sends ANT+ Pause, a stale in-flight FE_IN_USE frame within guard window does not clear pwaPaused
    expect(
      reconcileAntPauseFromTelemetry({
        feState: FecFeState.IN_USE,
        speedMps: 8.0,
        currentPwaPaused: true,
        sawPausedFeState: false,
        nowMs: 10_000 + ANT_PAUSE_SYNC_GUARD_MS - 1,
        lastAntPauseCmdMs: 10_000,
      }),
    ).toEqual({ pwaPaused: true, sawPausedFeState: false });

    // Once guard window elapses without seeing FE_FINISHED_PAUSED, FE_IN_USE reconciles back to unpaused
    expect(
      reconcileAntPauseFromTelemetry({
        feState: FecFeState.IN_USE,
        speedMps: 8.0,
        currentPwaPaused: true,
        sawPausedFeState: false,
        nowMs: 10_000 + ANT_PAUSE_SYNC_GUARD_MS,
        lastAntPauseCmdMs: 10_000,
      }),
    ).toEqual({ pwaPaused: false, sawPausedFeState: false });
  });

  it('enforces strict pause lockout (does not silently clear pwaPaused) on FW >= 2.9.0 while preserving legacy behavior', () => {
    expect(
      shouldClearPauseOnResistanceCommand({ supportsNativePause: true, trainerPaused: true }),
    ).toBe(false);
    expect(
      shouldClearPauseOnResistanceCommand({ supportsNativePause: true, trainerPaused: false }),
    ).toBe(true);
    expect(
      shouldClearPauseOnResistanceCommand({ supportsNativePause: false, trainerPaused: true }),
    ).toBe(true);
    expect(
      shouldClearPauseOnResistanceCommand({ supportsNativePause: false, trainerPaused: false }),
    ).toBe(true);
  });

  it('unlocks a paused BLE session on Stop (both 0x2ADA [0x02, 0x01] and local stopTrainer) on FW >= 2.9.0', async () => {
    const pausedState = {
      trainerMode: 'erg' as const,
      ergTargetW: 220,
      trainerPaused: true,
      lastSimParams: { ...DEFAULT_BLE_SIM_PARAMS },
      wheelCircumferenceMm: 2096,
      hasControl: true,
    };

    // Status notification 0x2ADA [0x02, 0x01] (Stopped by user) clears pause lockout and resets to Standard level 0
    const afterStatusStop = applyFtmsStatusEvent(pausedState, {
      kind: 'stopped_or_paused',
      opCode: 0x02,
      action: 'stop',
      rawParam: 0x01,
    });
    expect(afterStatusStop.trainerPaused).toBe(false);
    expect(afterStatusStop.trainerMode).toBe('standard');
    expect(afterStatusStop.ergTargetW).toBeNull();
    expect(
      resolveEffectiveTrainerPaused({
        isBle: true,
        supportsNativePause: true,
        pwaPaused: false,
        bleTrainerPaused: afterStatusStop.trainerPaused,
      }),
    ).toBe(false);
    expect(
      shouldClearPauseOnResistanceCommand({
        supportsNativePause: true,
        trainerPaused: afterStatusStop.trainerPaused,
      }),
    ).toBe(true);

    // Local BLE stopTrainer clears local pause state and calls bleStop (which sets ble.trainerPaused = false)
    let blePaused = true;
    let localCleared = false;
    await executeStopTrainer({
      isBle: true,
      supportsNativePause: true,
      isPaused: true,
      bleStop: async () => {
        blePaused = false;
      },
      antResume: vi.fn(async () => {}),
      rawSetBasicResistance: vi.fn(async () => {}),
      clearLocalState: () => {
        localCleared = true;
      },
    });
    expect(localCleared).toBe(true);
    expect(blePaused).toBe(false);
  });

  it('handles ANT+ Pause while already stopped at FE_FINISHED_PAUSED (4) and steady FE_READY (2) after guard expiry', () => {
    // Pausing when roller is already stopped at feState=4 initializes sawPausedFeState=true
    const sawAtPause = initSawAntPausedFeState(FecFeState.FINISHED_PAUSED);
    expect(sawAtPause).toBe(true);
    expect(initSawAntPausedFeState(FecFeState.READY)).toBe(false);
    expect(initSawAntPausedFeState(FecFeState.IN_USE)).toBe(false);
    expect(initSawAntPausedFeState(undefined)).toBe(false);

    // Remote 2nd-press Reset (4 -> 2) arriving within < 2s guard window clears pwaPaused immediately
    expect(
      reconcileAntPauseFromTelemetry({
        feState: FecFeState.READY,
        speedMps: 0,
        currentPwaPaused: true,
        sawPausedFeState: sawAtPause,
        nowMs: 10_500, // only 500 ms after Pause command
        lastAntPauseCmdMs: 10_000,
      }),
    ).toEqual({ pwaPaused: false, sawPausedFeState: false });

    // Steady feState=2 / speedMps=0 right after Pause (roller was FE_READY before Pause):
    // stays paused during guard window, then clears on next packet once >= 2000 ms elapses
    const sawFromReady = initSawAntPausedFeState(FecFeState.READY);
    const duringGuard = reconcileAntPauseFromTelemetry({
      feState: FecFeState.READY,
      speedMps: 0,
      currentPwaPaused: true,
      sawPausedFeState: sawFromReady,
      nowMs: 10_000 + ANT_PAUSE_SYNC_GUARD_MS - 1,
      lastAntPauseCmdMs: 10_000,
    });
    expect(duringGuard).toEqual({ pwaPaused: true, sawPausedFeState: false });

    const afterGuard = reconcileAntPauseFromTelemetry({
      feState: FecFeState.READY,
      speedMps: 0,
      currentPwaPaused: duringGuard.pwaPaused,
      sawPausedFeState: duringGuard.sawPausedFeState,
      nowMs: 10_000 + ANT_PAUSE_SYNC_GUARD_MS,
      lastAntPauseCmdMs: 10_000,
    });
    expect(afterGuard).toEqual({ pwaPaused: false, sawPausedFeState: false });
  });

  it('clears pause state when starting spin-down calibration on both BLE and ANT+', async () => {
    // BLE FTMS spin_down_status (0x14) clears trainerPaused
    const pausedBle = {
      trainerMode: 'erg' as const,
      ergTargetW: 200,
      trainerPaused: true,
      lastSimParams: { ...DEFAULT_BLE_SIM_PARAMS },
      wheelCircumferenceMm: 2096,
      hasControl: true,
    };
    const afterSpinDownStatus = applyFtmsStatusEvent(pausedBle, {
      kind: 'spin_down_status',
      opCode: 0x14,
      status: 'requested',
      rawStatus: 0x01,
    });
    expect(afterSpinDownStatus.trainerPaused).toBe(false);
    expect(afterSpinDownStatus.statusMessage).toMatch(/started/i);

    // Unified facade spin-down wrapper clears local pause state before delegating to transport
    const order: string[] = [];
    const startSpinDown = vi.fn(async (opts?: { skipWarmup?: boolean }) => {
      order.push(`start:${Boolean(opts?.skipWarmup)}`);
    });
    await executeStartSpinDown({
      clearPauseState: () => {
        order.push('clearPause');
      },
      startSpinDown,
      spinDownOpts: { skipWarmup: true },
    });
    expect(order).toEqual(['clearPause', 'start:true']);
    expect(startSpinDown).toHaveBeenCalledWith({ skipWarmup: true });
  });
});
