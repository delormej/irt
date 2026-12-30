import { useCallback, useEffect, useRef, useState } from 'react';
import { AntEventCode } from '../ant/framer';
import {
  AntRxHistoryEntry,
  PRR_WINDOW_MS,
  computePacketLinkQuality,
} from '../ant/signalQuality';
import {
  AntSessionRecorder,
  PacketRecordContext,
  RecordingMode,
  SessionMarkerRecord,
  SessionMetadata,
  buildPacketLogRecord,
  buildSessionMetaRecord,
  buildSessionStartRecord,
  isFileSystemSaveSupported,
  triggerJsonlDownload,
} from '../ant/antRecorder';
import {
  AntChannelConfig,
  AntPage,
  BatteryStatus,
  BikePowerTelemetry,
  BootDiagnostics,
  ChannelPeriod,
  DeviceType,
  ErgDiagContext,
  ErgDiagState,
  FecCalibrationProgress,
  FecCalibrationResponse,
  FecCapabilities,
  FecCommandStatus,
  FecIrtSettings,
  FecMagCal,
  FecPowerAdjustSettings,
  FecTrackResistance,
  FecUserConfig,
  FecWindResistance,
  IrtCalibrationMode,
  IrtExtraInfo,
  MIN_ANT_CHANNELS_FW,
  MIN_BLE_CPS_FW,
  MIN_NEG_SERVO_OFFSET_FW,
  MIN_WIND_SPEC_FW,
  ManufacturerInfo,
  ProductInfo,
  SpinDownUiStage,
  TrainerTelemetry,
  accumulateRollover8,
  decodeAntChannelsFromSettings,
  decodeBatteryStatus,
  decodeBikePowerData,
  decodeBleCpsFromSettings,
  decodeBootDiagnostics,
  decodeCommandStatus,
  decodeErgDiagF6,
  decodeErgDiagF7,
  decodeFeCapabilities,
  decodeFecCalibrationProgress,
  decodeFecCalibrationResponse,
  decodeFecIrtSettings,
  decodeFecMagCal,
  decodeFecPowerAdjust,
  decodeFecUserConfig,
  decodeIrtExtraInfo,
  decodeManufacturerInfo,
  decodeProductInfo,
  decodeTrackResistance,
  decodeTrainerTelemetry,
  decodeWindResistance,
  deriveSpinDownUiStage,
  detectMidSessionReboot,
  encodeAntErgDiagWrite,
  encodeBasicResistance,
  encodeBlinkLed,
  encodeDeviceSleep,
  encodeFecCalibrationRequest,
  encodeFecWriteAntChannels,
  encodeFecWriteBleCps,
  encodeFecWriteGapOffset,
  encodeFecWriteIrtSettings,
  encodeFecWriteMagnetType,
  encodeFecWritePowerAdjust,
  encodeFecWriteUserConfig,
  encodeIrtCalibrationCommand,
  encodePauseControl,
  encodeRequestDataPage,
  encodeSetDfuMode,
  encodeSetServoPosition,
  encodeTargetPower,
  encodeToggleBgScan,
  encodeToggleCharger,
  encodeTrackResistance,
  encodeWindResistance,
  isFirmwareAtLeast,
  resistanceModeToTrainerMode,
  supportsAntChannels,
  supportsBleCps,
  supportsNegativeServoOffset,
  supportsStandardWindSpeed,
} from '../ant/irtProtocol';
import { IrtSettingsBackup } from '../ant/settingsBackup';
import { RideMetadata } from '../ant/rideMetadata';
import { getMagnetSpec, MagnetType } from '../model/magnetServoModel';
import {
  ANT_CHANNEL_POWER_METER,
  ANT_CHANNEL_TRAINER,
  DiscoveredAntDevice,
  PacketLogEntry,
  WebUsbAntStick,
  isWebUsbSupported,
} from '../ant/webusbAnt';
import {
  EMPTY_RIDE_STATS,
  RideSample,
  RideStats,
  RideStatsAccumulator,
} from './rideStats';

export type { RideSample, RideStats } from './rideStats';

export interface ActiveDevice {
  deviceId: number;
  deviceType: number;
}

export type DeviceConnectionState = 'disconnected' | 'searching' | 'connected' | 'lost';

export type SpinDownMode = 'mag_off' | 'mag_on';

/**
 * Select the ANT+ command for starting a Mag-OFF (F_rr) spin-down calibration.
 * Standard FE-C Page 0x01 always enforces the firmware warmup gate; bench skip_warmup
 * uses the IRT vendor Page 0xF0:0x68 command.
 */
export function buildMagOffSpinDownPayload(skipWarmup = false): {
  payload: Uint8Array;
  label: string;
} {
  if (skipWarmup) {
    return {
      payload: encodeIrtCalibrationCommand(IrtCalibrationMode.MAG_OFF_FRR, { skipWarmup: true }),
      label: 'Start Mag-OFF F_rr Spin-Down (Skip Warmup)',
    };
  }
  return {
    payload: encodeFecCalibrationRequest({ spinDown: true }),
    label: 'Start FE-C Spin-Down Calibration (Mag-OFF F_rr)',
  };
}

/**
 * Infer spin-down calibration mode from an ANT+ FE-C Page 0x02 target spin-down time.
 * Separates all Mag-ON targets (1140 / 1380 / 1630 / 1670 ms on v2.6.0+, 1830 / 2230 ms on v2.1.1–v2.5.1,
 * 2360 ms on v2.1.0) from all Mag-OFF targets (4250 ms on v2.6.0+, 5720 ms on <= v2.5.1)
 * with >= 640 ms margin on both sides.
 */
export function inferSpinDownModeFromProgress(progress: FecCalibrationProgress): SpinDownMode {
  if (progress.targetSpinDownTimeMs !== undefined && progress.targetSpinDownTimeMs < 3000) {
    return 'mag_on';
  }
  return 'mag_off';
}

/**
 * Determine which calibration data page should be re-requested after receiving a
 * Page 0x01 Calibration Response:
 *   - Mag-OFF pass -> Page 0xF2 (IRT Settings, carrying updated F_rr)
 *   - Mag-ON pass  -> Page 0xF5 (Magnet Calibration, carrying updated gap_offset / k_gap)
 *   - Failure      -> null
 */
export function getPostSpinDownRefreshPage(
  response: FecCalibrationResponse,
  mode: SpinDownMode | null,
  lastProgress: FecCalibrationProgress | null,
): number | null {
  if (!response.spinDownSuccess) return null;
  const effectiveMode: SpinDownMode =
    mode ?? (lastProgress ? inferSpinDownModeFromProgress(lastProgress) : 'mag_off');
  return effectiveMode === 'mag_on' ? AntPage.IRT_MAG_CAL : AntPage.IRT_SETTINGS;
}

/**
 * Determine whether Page 0xF2 (IRT Settings, carrying updated F_rr) should be re-requested
 * after receiving a Page 0x01 Calibration Response.
 */
export function shouldRefreshSettingsAfterSpinDown(
  response: FecCalibrationResponse,
  mode: SpinDownMode | null,
  lastProgress: FecCalibrationProgress | null,
): boolean {
  return getPostSpinDownRefreshPage(response, mode, lastProgress) === AntPage.IRT_SETTINGS;
}

/**
 * Fail-closed guard for Page 0xF2 `servo_offset` writes.
 * Rejects reserved `-1`, out-of-range values, and any negative offset unless the
 * connected roller reports firmware >= 2.1.5.
 */
export function assertCanWriteServoOffset(
  servoOffset: number | undefined,
  swRevision?: string,
): void {
  if (servoOffset === undefined) return;
  if (
    !Number.isFinite(servoOffset) ||
    !Number.isInteger(servoOffset) ||
    servoOffset < -500 ||
    servoOffset > 500
  ) {
    throw new RangeError(
      `Servo offset must be a whole number in -500..500, got ${servoOffset}`,
    );
  }
  if (servoOffset === -1) {
    throw new RangeError('-1 is reserved (omit/uninitialized sentinel); use -2 or 0');
  }
  if (servoOffset < 0 && !supportsNegativeServoOffset(swRevision)) {
    if (!swRevision) {
      throw new Error(
        `Cannot write negative servo_offset before firmware version (Page 0x51) is read (requires FW >= ${MIN_NEG_SERVO_OFFSET_FW}).`,
      );
    }
    throw new Error(
      `Negative servo_offset requires firmware >= ${MIN_NEG_SERVO_OFFSET_FW} (connected: v${swRevision}).`,
    );
  }
}

/**
 * Fail-closed guard for ANT+ FE-C Page 0x32 (Wind Resistance) writes.
 * Firmware <= 2.1.4 used a non-standard signed windSpeed byte; offset-127 requires >= 2.1.5.
 */
export function assertCanWriteWindResistance(swRevision?: string): void {
  if (!supportsStandardWindSpeed(swRevision)) {
    if (!swRevision) {
      throw new Error(
        `Wind Resistance (0x32) requires firmware >= ${MIN_WIND_SPEC_FW} (waiting for Page 0x51 firmware version).`,
      );
    }
    throw new Error(
      `Wind Resistance (0x32) requires firmware >= ${MIN_WIND_SPEC_FW} (connected: v${swRevision}).`,
    );
  }
}

/**
 * Auto-requesting Page 0x32/0x33 on boot is safe only on firmware >= 2.1.5 where
 * m_page50/m_page51 are initialized to valid page headers + 0xFF defaults.
 */
export function shouldAutoRequestSimulationPages(swRevision?: string): boolean {
  return supportsStandardWindSpeed(swRevision);
}

/**
 * Classify errors thrown right after sending Device Sleep (0xF0/0x67/0x1B).
 * Firmware enters `sd_power_system_off()` immediately on RX, so ACK timeout /
 * transfer failure / channel close is the normal success outcome.
 */
export function isExpectedSleepDisconnectError(err: unknown): boolean {
  if (err instanceof RangeError || err instanceof TypeError) return false;
  const msg = err instanceof Error ? err.message : String(err);
  if (/stick (?:is )?not connected/i.test(msg)) return false;
  return /timed? ?out|ack|transfer|channel|closed|disconnect|usb|abort|not open|no response/i.test(msg);
}

export interface SettingsRestoreStep {
  payload: Uint8Array;
  note: string;
}

export function assertCanWriteAntChannels(swRevision?: string): void {
  if (!supportsAntChannels(swRevision)) {
    if (!swRevision) {
      throw new Error(
        `ANT+ channel configuration (0xF0:0x67:0x22) requires firmware >= ${MIN_ANT_CHANNELS_FW} (waiting for firmware version).`,
      );
    }
    throw new Error(
      `ANT+ channel configuration (0xF0:0x67:0x22) requires firmware >= ${MIN_ANT_CHANNELS_FW} (connected: v${swRevision}).`,
    );
  }
}

export function assertCanWriteBleCps(swRevision?: string): void {
  if (!supportsBleCps(swRevision)) {
    if (!swRevision) {
      throw new Error(
        `BLE CPS configuration (0xF0:0x67:0x23) requires firmware >= ${MIN_BLE_CPS_FW} (waiting for firmware version).`,
      );
    }
    throw new Error(
      `BLE CPS configuration (0xF0:0x67:0x23) requires firmware >= ${MIN_BLE_CPS_FW} (connected: v${swRevision}).`,
    );
  }
}

export async function executeAntWriteAntChannels(opts: {
  config: AntChannelConfig;
  swRevision?: string;
  sendPayload: (payload: Uint8Array, label: string) => Promise<void>;
  requestPage?: (payload: Uint8Array, retries: number, note: string) => Promise<unknown>;
  verifyDelayMs?: number;
}): Promise<void> {
  assertCanWriteAntChannels(opts.swRevision);
  const payload = encodeFecWriteAntChannels(opts.config);
  await opts.sendPayload(
    payload,
    `Write ANT+ Channels (Speed=${opts.config.bikeSpeedEnabled ? 'On' : 'Off'}, Remote=${opts.config.remoteCtrlEnabled ? 'On' : 'Off'})`,
  );
  const delayMs = opts.verifyDelayMs ?? 400;
  if (delayMs > 0) {
    await new Promise((r) => setTimeout(r, delayMs));
  }
  await opts
    .requestPage?.(encodeRequestDataPage(AntPage.IRT_SETTINGS), 2, 'Verify 0xF2')
    .catch(() => {});
}

export async function executeAntWriteBleCps(opts: {
  enabled: boolean;
  swRevision?: string;
  sendPayload: (payload: Uint8Array, label: string) => Promise<void>;
  requestPage?: (payload: Uint8Array, retries: number, note: string) => Promise<unknown>;
  verifyDelayMs?: number;
}): Promise<void> {
  assertCanWriteBleCps(opts.swRevision);
  const payload = encodeFecWriteBleCps(opts.enabled);
  await opts.sendPayload(
    payload,
    `Write BLE CPS (0x1818=${opts.enabled ? 'On' : 'Off'})`,
  );
  const delayMs = opts.verifyDelayMs ?? 400;
  if (delayMs > 0) {
    await new Promise((r) => setTimeout(r, delayMs));
  }
  await opts
    .requestPage?.(encodeRequestDataPage(AntPage.IRT_SETTINGS), 2, 'Verify 0xF2')
    .catch(() => {});
}

export async function executeAntWriteAntErgDiag(opts: {
  enabled: boolean;
  sendPayload: (payload: Uint8Array, label: string) => Promise<void>;
  requestPage?: (payload: Uint8Array, retries: number, note: string) => Promise<unknown>;
  verifyDelayMs?: number;
}): Promise<void> {
  const payload = encodeAntErgDiagWrite(opts.enabled);
  await opts.sendPayload(
    payload,
    `Write ANT+ ERG Diagnostics (0xF6/0xF7=${opts.enabled ? 'On' : 'Off'})`,
  );
  const delayMs = opts.verifyDelayMs ?? 400;
  if (delayMs > 0) {
    await new Promise((r) => setTimeout(r, delayMs));
  }
  await opts
    .requestPage?.(encodeRequestDataPage(AntPage.IRT_SETTINGS), 2, 'Verify 0xF2')
    .catch(() => {});
}

export interface SettingsRestorePlan {
  steps: SettingsRestoreStep[];
  skippedMagCalForRamOnly: boolean;
  skippedAntChannelsForRamOnly?: boolean;
}

export function formatBackupRestoreStatus(plan: SettingsRestorePlan): string | null {
  const count = plan.steps.length;
  const skipMag = plan.skippedMagCalForRamOnly;
  const skipAnt = Boolean(plan.skippedAntChannelsForRamOnly);

  if (count === 0) {
    if (skipMag && skipAnt) {
      return 'Skipped Mag Cal and ANT+ Channels: magnet_type / gap_offset and 0xF0:0x67:0x22 always persist to flash (enable Persist to Flash to restore).';
    }
    if (skipMag) {
      return 'Skipped Mag Cal: magnet_type and gap_offset always persist to flash (enable Persist to Flash to restore).';
    }
    if (skipAnt) {
      return 'Skipped ANT+ Channels: 0xF0:0x67:0x22 always persists to flash (enable Persist to Flash to restore).';
    }
    return null;
  }

  let skipSuffix = '';
  if (skipMag && skipAnt) {
    skipSuffix = ' (skipped Mag Cal & ANT+ Channels: these settings always persist to flash)';
  } else if (skipMag) {
    skipSuffix = ' (skipped Mag Cal: magnet_type / gap_offset always persist to flash)';
  } else if (skipAnt) {
    skipSuffix = ' (skipped ANT+ Channels: 0xF0:0x67:0x22 always persists to flash)';
  }
  return `Restored ${count} settings group(s)${skipSuffix}. Re-reading to verify…`;
}

/**
 * Pre-validate and build ordered ANT+ write steps for restoring an FE-C JSON settings backup.
 * Validates `backup.fec.irtSettings.servoOffset` against the connected target firmware AND
 * `backup.fec.magCal` before step 1 so invalid/unsupported backups fail before touching flash/RAM.
 */
export function planSettingsBackupRestore(
  backup: IrtSettingsBackup,
  persist: boolean,
  currentSettingsFlags = 0x00,
  targetSwRevision?: string,
): SettingsRestorePlan {
  if (backup.fec.irtSettings) {
    assertCanWriteServoOffset(backup.fec.irtSettings.servoOffset, targetSwRevision);
  }

  let magnetTypePayload: Uint8Array | null = null;
  if (backup.fec.magCal?.magnetType !== undefined) {
    magnetTypePayload = encodeFecWriteMagnetType(backup.fec.magCal.magnetType);
  }

  let magCalPayload: Uint8Array | null = null;
  if (
    backup.fec.magCal &&
    !backup.fec.magCal.uninitialized &&
    backup.fec.magCal.gapOffset !== -1
  ) {
    magCalPayload = encodeFecWriteGapOffset(backup.fec.magCal.gapOffset);
  }

  const steps: SettingsRestoreStep[] = [];
  if (backup.fec.irtSettings) {
    const s = backup.fec.irtSettings;
    steps.push({
      payload: encodeFecWriteIrtSettings({
        drag: s.drag,
        rr: s.rr,
        servoOffset: s.servoOffset,
        settingsFlags: currentSettingsFlags,
        persist,
      }),
      note: 'Restore 0xF2 IRT Settings',
    });
  }
  if (backup.fec.userConfig) {
    const u = backup.fec.userConfig;
    steps.push({
      payload: encodeFecWriteUserConfig({
        userWeightKg: u.userWeightKg,
        bikeWeightKg: u.bikeWeightKg,
        wheelSizeMm: u.wheelSizeMm,
      }),
      note: 'Restore 0x37 User Config',
    });
  }
  if (backup.fec.powerAdjust) {
    const p = backup.fec.powerAdjust;
    steps.push({
      payload: encodeFecWritePowerAdjust({
        ...p,
        persist,
      }),
      note: 'Restore 0xF3 Power Adjust',
    });
  }

  let skippedMagCalForRamOnly = false;
  if (magnetTypePayload || magCalPayload) {
    if (persist) {
      if (magnetTypePayload) {
        steps.push({
          payload: magnetTypePayload,
          note: 'Restore Magnet Type (0xF0:0x67:0x21)',
        });
      }
      if (magCalPayload) {
        steps.push({
          payload: magCalPayload,
          note: 'Restore Magnet Gap Offset (0xF0:0x67)',
        });
      }
    } else {
      skippedMagCalForRamOnly = true;
    }
  }

  let skippedAntChannelsForRamOnly = false;
  const shouldRestoreAntChannels =
    backup.fec.irtSettings?.settingsFlags !== undefined &&
    isFirmwareAtLeast(targetSwRevision, MIN_ANT_CHANNELS_FW) &&
    isFirmwareAtLeast(backup.firmware, MIN_ANT_CHANNELS_FW);

  if (shouldRestoreAntChannels) {
    const chPayload = encodeFecWriteAntChannels(
      decodeAntChannelsFromSettings(backup.fec.irtSettings!.settingsFlags),
    );
    if (persist) {
      steps.push({
        payload: chPayload,
        note: 'Restore ANT+ Channels (0xF0:0x67:0x22)',
      });
    } else {
      skippedAntChannelsForRamOnly = true;
    }
  }

  const shouldRestoreBleCps =
    backup.fec.irtSettings?.settingsFlags !== undefined &&
    isFirmwareAtLeast(targetSwRevision, MIN_BLE_CPS_FW) &&
    isFirmwareAtLeast(backup.firmware, MIN_BLE_CPS_FW);

  if (shouldRestoreBleCps) {
    const cpsPayload = encodeFecWriteBleCps(
      decodeBleCpsFromSettings(backup.fec.irtSettings!.settingsFlags),
    );
    if (persist) {
      steps.push({
        payload: cpsPayload,
        note: 'Restore BLE CPS (0xF0:0x67:0x23)',
      });
    } else {
      skippedAntChannelsForRamOnly = true;
    }
  }

  return { steps, skippedMagCalForRamOnly, skippedAntChannelsForRamOnly };
}

/**
 * Continuous tire warmup constants mirroring emotion firmware `calibration.h`
 * (`CALIBRATION_WARMUP_TICKS`, `CALIBRATION_WARMUP_DECAY_PER_TICK` at 4 Hz,
 * `CALIBRATION_FLYWHEEL_TICKS_PER_M`).
 */
export const CALIBRATION_WARMUP_TICKS = 70_000;
export const CALIBRATION_WARMUP_DECAY_PER_SEC = 29 * 4; // 116 ticks/s idle cool-down
export const CALIBRATION_FLYWHEEL_TICKS_PER_M = 17.391304;

export interface WarmupTrackerState {
  initialized: boolean;
  lastFlywheelTicks: number | null;
  lastSampleMs: number | null;
  warmupTicks: number;
}

export function createInitialWarmupTrackerState(): WarmupTrackerState {
  return { initialized: false, lastFlywheelTicks: null, lastSampleMs: null, warmupTicks: 0 };
}

/**
 * Advance continuous warmup progress from incoming 16-bit Page 0xF1 `flywheelRevs`
 * (`accum_flywheel_ticks`), mirroring firmware accumulation and idle decay without rounding drift.
 */
export function advanceWarmupTracker(
  state: WarmupTrackerState,
  flywheelTicks: number,
  nowMs: number,
): WarmupTrackerState {
  const currentTicks = flywheelTicks & 0xffff;
  if (!state.initialized || state.lastFlywheelTicks === null || state.lastSampleMs === null) {
    return {
      initialized: true,
      lastFlywheelTicks: currentTicks,
      lastSampleMs: nowMs,
      warmupTicks: state.warmupTicks,
    };
  }
  const deltaTicks = (currentTicks - state.lastFlywheelTicks) & 0xffff;
  if (deltaTicks > 0) {
    return {
      initialized: true,
      lastFlywheelTicks: currentTicks,
      lastSampleMs: nowMs,
      warmupTicks: Math.min(CALIBRATION_WARMUP_TICKS, state.warmupTicks + deltaTicks),
    };
  }
  const dtMs = Math.max(0, nowMs - state.lastSampleMs);
  const decay = (dtMs / 1000) * CALIBRATION_WARMUP_DECAY_PER_SEC;
  return {
    initialized: true,
    lastFlywheelTicks: currentTicks,
    lastSampleMs: nowMs,
    warmupTicks: Math.max(0, state.warmupTicks - decay),
  };
}

/**
 * Firmware's `resistance_position_set()` (Page 0xF0 cmd 0x61) moves the servo directly
 * without changing `m_resistance_state.mode`. When exiting a closed-loop mode (ERG = 2
 * or Sim/Grade = 3), prepend a matching FE-C Basic Resistance (Page 0x30) command so the
 * roller switches to static Basic/% mode and the ERG/Sim loop stops fighting the servo.
 */
export function buildMoveServoPayloads(
  position: number,
  currentResistanceMode?: number,
  magnetType: MagnetType = 'large',
): { payload: Uint8Array; label: string }[] {
  const servoStep = {
    payload: encodeSetServoPosition(position),
    label: `Set Servo ${position}`,
  };
  if (currentResistanceMode !== 2 && currentResistanceMode !== 3) {
    return [servoStep];
  }
  const spec = getMagnetSpec(magnetType);
  // Map servo position to closest Basic Resistance % (0% => 2000 park, 0.5..100% => 1600..maxResistancePos)
  // so the mode-switch command moves toward the target instead of jumping to park first.
  let approxPct: number;
  if (position >= 1800) {
    approxPct = 0;
  } else if (position <= spec.maxResistancePos) {
    approxPct = 100;
  } else {
    const span = 1600 - spec.maxResistancePos;
    const rawPct = ((1600 - position) / span) * 100;
    approxPct = Math.round(Math.min(100, Math.max(0.5, rawPct)) * 2) / 2;
  }
  return [
    {
      payload: encodeBasicResistance(approxPct),
      label: `Exit ERG/Sim → Basic ${approxPct}%`,
    },
    servoStep,
  ];
}

/**
 * Build Page 0xF3 write options for one-click roller power meter pairing while
 * preserving the roller's existing adjust/average/smoothing/min-speed tuning values.
 */
export function buildRollerPowerMeterPairingOpts(
  current: FecPowerAdjustSettings,
  powerMeterId: number,
  persist = true,
): {
  powerMeterId: number;
  adjustSeconds: number;
  averageSeconds: number;
  servoSmoothingSteps: number;
  minAdjustSpeedMps: number;
  persist: boolean;
} {
  return {
    powerMeterId,
    adjustSeconds: current.adjustSeconds,
    averageSeconds: current.averageSeconds,
    servoSmoothingSteps: current.servoSmoothingSteps,
    minAdjustSpeedMps: current.minAdjustSpeedMps,
    persist,
  };
}

/**
 * Merge an incoming ANT+ Bike Power packet (0x10/0x11/0x12) without letting an
 * interleaved page that omits cadence (0xFF -> undefined) clobber a valid cadence
 * value received from another Bike Power page.
 */
export function mergeBikePowerTelemetry(
  prev: BikePowerTelemetry | null,
  next: BikePowerTelemetry,
  prevCadenceSourcePage: number | null,
): { telemetry: BikePowerTelemetry; cadenceSourcePage: number | null } {
  const merged: BikePowerTelemetry = {
    ...(prev ?? {}),
    ...next,
  };
  let cadenceSourcePage = prevCadenceSourcePage;

  if (next.cadenceRpm !== undefined) {
    cadenceSourcePage = next.page;
  } else if (
    prev &&
    prev.cadenceRpm !== undefined &&
    prevCadenceSourcePage !== null &&
    prevCadenceSourcePage !== next.page
  ) {
    merged.cadenceRpm = prev.cadenceRpm;
  } else {
    cadenceSourcePage = null;
  }

  return { telemetry: merged, cadenceSourcePage };
}

/**
 * Determine which Bike Power meter ANT+ ID (if any) the app should auto-connect on
 * Channel 1 once the roller reports Page 0xF3 pairing settings.
 * - Specific paired ID (1..65534): always auto-connect once per roller session.
 * - Auto-pair (0): auto-connect wildcard only when the roller reports a PM is connected.
 * - Disabled (0xFFFF): never auto-connect.
 */
export function resolveAutoConnectPowerMeterId(params: {
  fecPowerAdjust: FecPowerAdjustSettings | null;
  powerMeterConnectedOnRoller: boolean;
  hasAppPowerMeter: boolean;
  alreadyAttempted: boolean;
}): number | null {
  if (params.hasAppPowerMeter || params.alreadyAttempted || !params.fecPowerAdjust) {
    return null;
  }
  const id = params.fecPowerAdjust.powerMeterId;
  if (id > 0 && id < 0xffff) {
    return id;
  }
  if (id === 0 && params.powerMeterConnectedOnRoller) {
    return 0;
  }
  return null;
}

export const DEVICE_RX_TIMEOUT_MS = 8_000; // ~32 missed 4 Hz ANT+ broadcast packets

export function evaluateConnectionState(params: {
  hasActiveDevice: boolean;
  connectedAtMs: number | null;
  lastRxMs: number | null;
  channelClosed: boolean;
  nowMs: number;
  timeoutMs?: number;
}): DeviceConnectionState {
  if (!params.hasActiveDevice) return 'disconnected';
  if (params.channelClosed) return 'lost';

  const timeoutMs = params.timeoutMs ?? DEVICE_RX_TIMEOUT_MS;
  if (params.lastRxMs !== null) {
    return params.nowMs - params.lastRxMs >= timeoutMs ? 'lost' : 'connected';
  }
  if (params.connectedAtMs !== null && params.nowMs - params.connectedAtMs >= timeoutMs) {
    return 'lost';
  }
  return 'searching';
}

const MAX_LOG_ENTRIES = 200;

export function useAntDevice() {
  const stickRef = useRef<WebUsbAntStick | null>(null);
  const activeDeviceRef = useRef<ActiveDevice | null>(null);
  const powerMeterDeviceRef = useRef<ActiveDevice | null>(null);
  const scanningRef = useRef(false);
  const logPausedRef = useRef(false);
  const recorderRef = useRef<AntSessionRecorder>(new AntSessionRecorder());
  const rawLogListenersRef = useRef<Set<(line: string) => void>>(new Set());
  const rawStreamStartedMsRef = useRef<number>(Date.now());
  const rxHistoryRef = useRef<Map<string, AntRxHistoryEntry>>(new Map());

  const [webUsbSupported] = useState(() => isWebUsbSupported());
  const [fileSystemSaveSupported] = useState(() => isFileSystemSaveSupported());
  const [stickConnected, setStickConnected] = useState(false);
  const [stickName, setStickName] = useState('');
  const [scanning, setScanning] = useState(false);
  const [discovered, setDiscovered] = useState<DiscoveredAntDevice[]>([]);
  const [activeDevice, setActiveDevice] = useState<ActiveDevice | null>(null);
  const [deviceConnectionState, setDeviceConnectionState] =
    useState<DeviceConnectionState>('disconnected');
  const [powerMeterDevice, setPowerMeterDevice] = useState<ActiveDevice | null>(null);
  const [powerMeterConnectionState, setPowerMeterConnectionState] =
    useState<DeviceConnectionState>('disconnected');
  const [powerMeterTelemetry, setPowerMeterTelemetry] = useState<BikePowerTelemetry | null>(null);
  const [recording, setRecording] = useState(false);
  const [recordingMode, setRecordingMode] = useState<RecordingMode | null>(null);
  const [recordingFilename, setRecordingFilename] = useState('');
  const [recordedPacketCount, setRecordedPacketCount] = useState(0);
  const [statusMessage, setStatusMessage] = useState('Plug in an ANT+ USB stick to begin.');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [extraInfo, setExtraInfo] = useState<IrtExtraInfo | null>(null);
  const [telemetry, setTelemetry] = useState<TrainerTelemetry>({});
  const [rideSamples, setRideSamples] = useState<RideSample[]>([]);
  const [rideStats, setRideStats] = useState<RideStats>({ ...EMPTY_RIDE_STATS });

  // Refs for rollover accumulation & 1 Hz ride chart sampling
  const prevElapsedRawRef = useRef<number | null>(null);
  const prevDistRawRef = useRef<number | null>(null);
  const accumElapsedQtrRef = useRef(0);
  const accumDistMetersRef = useRef(0);
  const rideStatsAccRef = useRef<RideStatsAccumulator>(new RideStatsAccumulator());
  const latestTelemetryRef = useRef<TrainerTelemetry>({});
  const latestExtraRef = useRef<IrtExtraInfo | null>(null);
  const connectedAtMsRef = useRef<number | null>(null);
  const lastRxMsRef = useRef<number | null>(null);
  const channelClosedRef = useRef(false);
  const deviceConnectionStateRef = useRef<DeviceConnectionState>('disconnected');
  const pmConnectedAtMsRef = useRef<number | null>(null);
  const pmLastRxMsRef = useRef<number | null>(null);
  const pmChannelClosedRef = useRef(false);
  const pmConnectionStateRef = useRef<DeviceConnectionState>('disconnected');
  const pmLatestTelemetryRef = useRef<BikePowerTelemetry | null>(null);
  const pmCadenceSourcePageRef = useRef<number | null>(null);
  const pmAutoConnectAttemptedRef = useRef(false);
  const autoReadCalDoneRef = useRef(false);
  const readingCalRef = useRef(false);
  const pairingRef = useRef(false);
  const [productInfo, setProductInfo] = useState<ProductInfo | null>(null);
  const [manufacturerInfo, setManufacturerInfo] = useState<ManufacturerInfo | null>(null);
  const [batteryStatus, setBatteryStatus] = useState<BatteryStatus | null>(null);
  const [fecSettings, setFecSettings] = useState<FecIrtSettings | null>(null);
  const [fecUserConfig, setFecUserConfig] = useState<FecUserConfig | null>(null);
  const [fecPowerAdjust, setFecPowerAdjust] = useState<FecPowerAdjustSettings | null>(null);
  const [fecMagCal, setFecMagCal] = useState<FecMagCal | null>(null);
  const [fecWindResistance, setFecWindResistance] = useState<FecWindResistance | null>(null);
  const [fecTrackResistance, setFecTrackResistance] = useState<FecTrackResistance | null>(null);
  const [fecCapabilities, setFecCapabilities] = useState<FecCapabilities | null>(null);
  const [fecCommandStatus, setFecCommandStatus] = useState<FecCommandStatus | null>(null);
  const [bootDiagnostics, setBootDiagnostics] = useState<BootDiagnostics | null>(null);
  const [ergDiagF6, setErgDiagF6] = useState<ErgDiagState | null>(null);
  const [ergDiagF7, setErgDiagF7] = useState<ErgDiagContext | null>(null);
  const [rebootDetectedInSession, setRebootDetectedInSession] = useState(false);
  const [spinDownMode, setSpinDownMode] = useState<SpinDownMode | null>(null);
  const [spinDownRequested, setSpinDownRequested] = useState(false);
  const [spinDownProgress, setSpinDownProgress] = useState<FecCalibrationProgress | null>(null);
  const [spinDownResponse, setSpinDownResponse] = useState<FecCalibrationResponse | null>(null);
  const [spinDownRefreshingSettings, setSpinDownRefreshingSettings] = useState(false);
  const [spinDownPreviousRr, setSpinDownPreviousRr] = useState<number | null>(null);
  const [spinDownPreviousKGap, setSpinDownPreviousKGap] = useState<number | null>(null);
  const [warmupTicks, setWarmupTicks] = useState(0);
  const [packetLogs, setPacketLogs] = useState<PacketLogEntry[]>([]);
  const [logPaused, setLogPaused] = useState(false);

  // Latest metadata refs so recorder snapshots always have fresh calibration context
  const productInfoRef = useRef<ProductInfo | null>(null);
  const manufacturerInfoRef = useRef<ManufacturerInfo | null>(null);
  const batteryStatusRef = useRef<BatteryStatus | null>(null);
  const fecSettingsRef = useRef<FecIrtSettings | null>(null);
  const fecUserConfigRef = useRef<FecUserConfig | null>(null);
  const fecPowerAdjustRef = useRef<FecPowerAdjustSettings | null>(null);
  const fecMagCalRef = useRef<FecMagCal | null>(null);
  const fecWindResistanceRef = useRef<FecWindResistance | null>(null);
  const fecTrackResistanceRef = useRef<FecTrackResistance | null>(null);
  const fecCapabilitiesRef = useRef<FecCapabilities | null>(null);
  const fecCommandStatusRef = useRef<FecCommandStatus | null>(null);
  const bootDiagnosticsRef = useRef<BootDiagnostics | null>(null);
  const rideMetadataRef = useRef<RideMetadata | null>(null);
  const spinDownModeRef = useRef<SpinDownMode | null>(null);
  const spinDownRequestedRef = useRef(false);
  const spinDownProgressRef = useRef<FecCalibrationProgress | null>(null);
  const spinDownResponseRef = useRef<FecCalibrationResponse | null>(null);
  const spinDownRespHandledRef = useRef(false);
  const spinDownPreviousRrRef = useRef<number | null>(null);
  const spinDownPreviousKGapRef = useRef<number | null>(null);
  const warmupTrackerRef = useRef<WarmupTrackerState>(createInitialWarmupTrackerState());
  const spinDownRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const spinDownRefreshFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const spinDownRefreshTargetPageRef = useRef<number | null>(null);

  const getSessionMetadata = useCallback(
    (): SessionMetadata => ({
      transport: 'ant',
      trainer: activeDeviceRef.current,
      powerMeter: powerMeterDeviceRef.current,
      productInfo: productInfoRef.current,
      manufacturerInfo: manufacturerInfoRef.current,
      batteryStatus: batteryStatusRef.current,
      fecSettings: fecSettingsRef.current,
      fecUserConfig: fecUserConfigRef.current,
      fecPowerAdjust: fecPowerAdjustRef.current,
      fecMagCal: fecMagCalRef.current,
      bootDiagnostics: bootDiagnosticsRef.current,
      rideMetadata: rideMetadataRef.current,
    }),
    [],
  );

  const emitRawLogLine = useCallback((line: string) => {
    for (const listener of rawLogListenersRef.current) {
      try {
        listener(line);
      } catch {
        // Never allow a stream subscriber to interrupt ANT+ processing
      }
    }
  }, []);

  const emitMetaIfActive = useCallback(() => {
    const rec = recorderRef.current;
    if (rec.isRecording) {
      rec.recordMeta(getSessionMetadata());
    } else if (rawLogListenersRef.current.size > 0) {
      emitRawLogLine(
        JSON.stringify(
          buildSessionMetaRecord(getSessionMetadata(), Date.now(), rawStreamStartedMsRef.current),
        ),
      );
    }
  }, [emitRawLogLine, getSessionMetadata]);

  const subscribeRawLogLine = useCallback(
    (listener: (line: string) => void) => {
      if (rawLogListenersRef.current.size === 0) {
        rawStreamStartedMsRef.current = recorderRef.current.isRecording
          ? recorderRef.current.startTimestampMs
          : Date.now();
      }
      rawLogListenersRef.current.add(listener);
      // Emit an initial session snapshot so live consumers always have metadata context
      try {
        listener(
          JSON.stringify(
            buildSessionStartRecord(getSessionMetadata(), rawStreamStartedMsRef.current),
          ),
        );
      } catch {
        // Ignore subscriber errors
      }
      return () => {
        rawLogListenersRef.current.delete(listener);
      };
    },
    [getSessionMetadata],
  );

  const setRideMetadata = useCallback(
    (meta: RideMetadata | null) => {
      const prevJson = JSON.stringify(rideMetadataRef.current ?? null);
      const nextJson = JSON.stringify(meta ?? null);
      rideMetadataRef.current = meta;
      if (prevJson !== nextJson) {
        emitMetaIfActive();
      }
    },
    [emitMetaIfActive],
  );

  useEffect(() => {
    return recorderRef.current.subscribeLines(emitRawLogLine);
  }, [emitRawLogLine]);
  useEffect(() => {
    logPausedRef.current = logPaused;
  }, [logPaused]);

  useEffect(() => {
    scanningRef.current = scanning;
  }, [scanning]);

  // Periodically refresh rolling PRR link quality while scanning so quiet devices decay.
  useEffect(() => {
    if (!scanning) return;
    const id = window.setInterval(() => {
      const nowMs = Date.now();
      const cutoffMs = nowMs - PRR_WINDOW_MS;
      setDiscovered((prev) => {
        if (prev.length === 0) return prev;
        let changed = false;
        const next = prev.map((d) => {
          const entry = rxHistoryRef.current.get(`${d.deviceId}-${d.deviceType}`);
          if (!entry) return d;
          entry.timestampsMs = entry.timestampsMs.filter((t) => t >= cutoffMs);
          const lq = computePacketLinkQuality(entry, nowMs);
          if (
            lq?.packetRateHz === d.packetRateHz &&
            lq?.linkQualityPct === d.linkQualityPct
          ) {
            return d;
          }
          changed = true;
          return {
            ...d,
            packetRateHz: lq?.packetRateHz,
            linkQualityPct: lq?.linkQualityPct,
          };
        });
        return changed ? next : prev;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [scanning]);

  useEffect(() => {
    activeDeviceRef.current = activeDevice;
  }, [activeDevice]);

  useEffect(() => {
    powerMeterDeviceRef.current = powerMeterDevice;
  }, [powerMeterDevice]);

  useEffect(() => {
    deviceConnectionStateRef.current = deviceConnectionState;
  }, [deviceConnectionState]);

  useEffect(() => {
    pmConnectionStateRef.current = powerMeterConnectionState;
  }, [powerMeterConnectionState]);

  useEffect(() => {
    productInfoRef.current = productInfo;
  }, [productInfo]);

  useEffect(() => {
    manufacturerInfoRef.current = manufacturerInfo;
  }, [manufacturerInfo]);

  useEffect(() => {
    batteryStatusRef.current = batteryStatus;
  }, [batteryStatus]);

  useEffect(() => {
    fecSettingsRef.current = fecSettings;
  }, [fecSettings]);

  useEffect(() => {
    fecUserConfigRef.current = fecUserConfig;
  }, [fecUserConfig]);

  useEffect(() => {
    fecPowerAdjustRef.current = fecPowerAdjust;
  }, [fecPowerAdjust]);

  useEffect(() => {
    fecMagCalRef.current = fecMagCal;
  }, [fecMagCal]);

  useEffect(() => {
    fecWindResistanceRef.current = fecWindResistance;
  }, [fecWindResistance]);

  useEffect(() => {
    fecTrackResistanceRef.current = fecTrackResistance;
  }, [fecTrackResistance]);

  useEffect(() => {
    fecCapabilitiesRef.current = fecCapabilities;
  }, [fecCapabilities]);

  useEffect(() => {
    fecCommandStatusRef.current = fecCommandStatus;
  }, [fecCommandStatus]);

  useEffect(() => {
    bootDiagnosticsRef.current = bootDiagnostics;
  }, [bootDiagnostics]);

  // Periodically sync recorded packet count to UI without re-rendering on every ANT packet
  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => {
      setRecordedPacketCount(recorderRef.current.count);
      const writeErr = recorderRef.current.writeError;
      if (writeErr) {
        setError(`ANT log write error: ${writeErr}`);
      }
    }, 500);
    return () => clearInterval(timer);
  }, [recording]);

  // Watchdog: mark trainer disconnected ('lost') if no ANT+ broadcasts arrive within DEVICE_RX_TIMEOUT_MS
  useEffect(() => {
    if (!activeDevice) {
      setDeviceConnectionState('disconnected');
      return;
    }

    const timer = setInterval(() => {
      const next = evaluateConnectionState({
        hasActiveDevice: Boolean(activeDeviceRef.current),
        connectedAtMs: connectedAtMsRef.current,
        lastRxMs: lastRxMsRef.current,
        channelClosed: channelClosedRef.current,
        nowMs: Date.now(),
      });
      if (next !== deviceConnectionStateRef.current) {
        deviceConnectionStateRef.current = next;
        setDeviceConnectionState(next);
        if (next === 'lost') {
          const id = activeDeviceRef.current?.deviceId || 'wildcard';
          setStatusMessage(
            `Device ${id} disconnected (no signal for ${Math.round(DEVICE_RX_TIMEOUT_MS / 1000)}s). Spin rollers to wake or reconnect.`,
          );
        }
      }
    }, 1000);

    return () => clearInterval(timer);
  }, [activeDevice]);

  // Watchdog: mark external Power Meter disconnected ('lost') if no ANT+ broadcasts arrive
  useEffect(() => {
    if (!powerMeterDevice) {
      setPowerMeterConnectionState('disconnected');
      return;
    }

    const timer = setInterval(() => {
      const next = evaluateConnectionState({
        hasActiveDevice: Boolean(powerMeterDeviceRef.current),
        connectedAtMs: pmConnectedAtMsRef.current,
        lastRxMs: pmLastRxMsRef.current,
        channelClosed: pmChannelClosedRef.current,
        nowMs: Date.now(),
      });
      if (next !== pmConnectionStateRef.current) {
        pmConnectionStateRef.current = next;
        setPowerMeterConnectionState(next);
      }
    }, 1000);

    return () => clearInterval(timer);
  }, [powerMeterDevice]);

  const clearSpinDownRefreshTimers = useCallback(() => {
    if (spinDownRefreshTimerRef.current !== null) {
      clearTimeout(spinDownRefreshTimerRef.current);
      spinDownRefreshTimerRef.current = null;
    }
    if (spinDownRefreshFallbackTimerRef.current !== null) {
      clearTimeout(spinDownRefreshFallbackTimerRef.current);
      spinDownRefreshFallbackTimerRef.current = null;
    }
    spinDownRefreshTargetPageRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      clearSpinDownRefreshTimers();
      if (recorderRef.current.isRecording) {
        void recorderRef.current.stop().catch(() => {});
      }
      const stick = stickRef.current;
      stickRef.current = null;
      if (stick) {
        void stick.close();
      }
    };
  }, [clearSpinDownRefreshTimers]);

  const resetSpinDownState = useCallback(() => {
    clearSpinDownRefreshTimers();
    spinDownRequestedRef.current = false;
    setSpinDownRequested(false);
    spinDownModeRef.current = null;
    setSpinDownMode(null);
    spinDownProgressRef.current = null;
    setSpinDownProgress(null);
    spinDownResponseRef.current = null;
    setSpinDownResponse(null);
    spinDownRespHandledRef.current = false;
    spinDownPreviousRrRef.current = null;
    setSpinDownPreviousRr(null);
    spinDownPreviousKGapRef.current = null;
    setSpinDownPreviousKGap(null);
    setSpinDownRefreshingSettings(false);
  }, [clearSpinDownRefreshTimers]);

  const resetWarmupTracker = useCallback(() => {
    warmupTrackerRef.current = createInitialWarmupTrackerState();
    setWarmupTicks(0);
  }, []);

  const resetRide = useCallback(() => {
    prevElapsedRawRef.current = null;
    prevDistRawRef.current = null;
    accumElapsedQtrRef.current = 0;
    accumDistMetersRef.current = 0;
    rideStatsAccRef.current.reset();
    setRideSamples([]);
    setRideStats({ ...EMPTY_RIDE_STATS });
  }, []);

  const recordRidePoint = useCallback((now: number) => {
    const t = latestTelemetryRef.current;
    const ex = latestExtraRef.current;
    const pmConnected = pmConnectionStateRef.current === 'connected';
    const pmCadence = pmConnected
      ? pmLatestTelemetryRef.current?.cadenceRpm
      : undefined;
    const pmPowerW = pmConnected
      ? pmLatestTelemetryRef.current?.instantPowerW
      : undefined;

    const update = rideStatsAccRef.current.push({
      nowMs: now,
      instantPowerW: t.instantPowerW,
      pmPowerW,
      speedMps: t.speedMps,
      cadenceRpm: pmCadence ?? t.cadenceRpm ?? null,
      servoPos: ex?.servoPosition ?? null,
      target: ex?.target ?? null,
      mode: resistanceModeToTrainerMode(ex?.resistanceMode),
      elapsedSeconds: accumElapsedQtrRef.current / 4,
      distanceMeters: accumDistMetersRef.current,
    });

    if (update.sampleAppended) {
      setRideSamples(update.samples);
    }
    setRideStats(update.stats);
  }, []);

  const handlePage = useCallback(
    (data: Uint8Array, extended?: DiscoveredAntDevice, channel = ANT_CHANNEL_TRAINER) => {
      if (extended) {
        const key = `${extended.deviceId}-${extended.deviceType}`;
        const nowMs = extended.lastSeenMs;
        const cutoffMs = nowMs - PRR_WINDOW_MS;
        let entry = rxHistoryRef.current.get(key);
        if (!entry) {
          entry = { firstSeenMs: nowMs, timestampsMs: [nowMs] };
          rxHistoryRef.current.set(key, entry);
        } else {
          entry.timestampsMs = entry.timestampsMs.filter((t) => t >= cutoffMs);
          entry.timestampsMs.push(nowMs);
        }
        const linkQuality = computePacketLinkQuality(entry, nowMs);

        setDiscovered((prev) => {
          const idx = prev.findIndex(
            (d) => d.deviceId === extended.deviceId && d.deviceType === extended.deviceType,
          );
          if (idx === -1) {
            return [
              ...prev,
              {
                ...extended,
                packetRateHz: linkQuality?.packetRateHz,
                linkQualityPct: linkQuality?.linkQualityPct,
              },
            ];
          }
          const existing = prev[idx];
          let rssiDbm = existing.rssiDbm;
          if (extended.rssiDbm !== undefined) {
            rssiDbm =
              existing.rssiDbm !== undefined
                ? Math.round(existing.rssiDbm * 0.65 + extended.rssiDbm * 0.35)
                : extended.rssiDbm;
          }
          let rssiAgc = existing.rssiAgc;
          if (extended.rssiAgc !== undefined) {
            rssiAgc =
              existing.rssiAgc !== undefined
                ? Math.round((existing.rssiAgc * 0.8 + extended.rssiAgc * 0.2) * 10) / 10
                : extended.rssiAgc;
          }
          const copy = [...prev];
          copy[idx] = {
            ...extended,
            rssiDbm,
            rssiAgc,
            packetRateHz: linkQuality?.packetRateHz,
            linkQualityPct: linkQuality?.linkQualityPct,
          };
          return copy;
        });
        return;
      }

      // External Bike Power meter on Channel 1
      if (channel === ANT_CHANNEL_POWER_METER) {
        if (powerMeterDeviceRef.current) {
          pmLastRxMsRef.current = Date.now();
          pmChannelClosedRef.current = false;
          if (pmConnectionStateRef.current !== 'connected') {
            const wasLost = pmConnectionStateRef.current === 'lost';
            pmConnectionStateRef.current = 'connected';
            setPowerMeterConnectionState('connected');
            setStatusMessage((prev) =>
              wasLost
                ? `Reconnected to Power Meter ${powerMeterDeviceRef.current?.deviceId || 'wildcard'}.`
                : /^searching for power meter/i.test(prev)
                  ? ''
                  : prev,
            );
          }
        }
        const bp = decodeBikePowerData(data);
        if (bp) {
          const merged = mergeBikePowerTelemetry(
            pmLatestTelemetryRef.current,
            bp,
            pmCadenceSourcePageRef.current,
          );
          pmLatestTelemetryRef.current = merged.telemetry;
          pmCadenceSourcePageRef.current = merged.cadenceSourcePage;
          setPowerMeterTelemetry(merged.telemetry);
        }
        return;
      }

      // Ignore trainer-channel pages when no roller is connected (e.g., stray broadcasts or stale packets).
      const dev = activeDeviceRef.current;
      if (!dev) return;

      // Any non-extended page on the open trainer channel proves the device is alive.
      lastRxMsRef.current = Date.now();
      channelClosedRef.current = false;
      if (deviceConnectionStateRef.current !== 'connected') {
        const wasLost = deviceConnectionStateRef.current === 'lost';
        deviceConnectionStateRef.current = 'connected';
        setDeviceConnectionState('connected');
        if (wasLost) {
          setStatusMessage(`Reconnected to device ${dev.deviceId || 'wildcard'}.`);
        } else {
          setStatusMessage((prev) => (/^searching for fe-c roller/i.test(prev) ? '' : prev));
        }
      }

      const page = data[0];
      // Ignore zero-initialized frames (e.g. uninitialized 0x32/0x33 buffers on FW <= 2.1.4).
      if (page === 0x00) {
        return;
      }
      if (dev.deviceType === DeviceType.FEC && page === AntPage.CALIBRATION_IN_PROGRESS) {
        const decoded = decodeFecCalibrationProgress(data);
        if (decoded.spinDownPending && spinDownResponseRef.current !== null) {
          clearSpinDownRefreshTimers();
          spinDownResponseRef.current = null;
          setSpinDownResponse(null);
          spinDownModeRef.current = null;
          spinDownRespHandledRef.current = false;
          spinDownPreviousRrRef.current = null;
          setSpinDownPreviousRr(null);
          spinDownPreviousKGapRef.current = null;
          setSpinDownPreviousKGap(null);
          setSpinDownRefreshingSettings(false);
        }
        if (decoded.spinDownPending && spinDownModeRef.current === null) {
          const inferred = inferSpinDownModeFromProgress(decoded);
          spinDownModeRef.current = inferred;
          setSpinDownMode(inferred);
          if (inferred === 'mag_off' && spinDownPreviousRrRef.current === null) {
            const prevRr = fecSettingsRef.current?.rr ?? null;
            spinDownPreviousRrRef.current = prevRr;
            setSpinDownPreviousRr(prevRr);
          } else if (inferred === 'mag_on' && spinDownPreviousKGapRef.current === null) {
            const prevKGap = fecMagCalRef.current?.kGap ?? null;
            spinDownPreviousKGapRef.current = prevKGap;
            setSpinDownPreviousKGap(prevKGap);
          }
        }
        spinDownProgressRef.current = decoded;
        setSpinDownProgress(decoded);
        return;
      }
      if (dev.deviceType === DeviceType.FEC && page === AntPage.CALIBRATION_REQUEST_RESPONSE) {
        const decoded = decodeFecCalibrationResponse(data);
        if (spinDownRespHandledRef.current) {
          return;
        }
        spinDownRespHandledRef.current = true;
        spinDownRequestedRef.current = false;
        setSpinDownRequested(false);
        spinDownResponseRef.current = decoded;
        setSpinDownResponse(decoded);

        const activeMode = spinDownModeRef.current;
        const lastProgress = spinDownProgressRef.current;
        recorderRef.current.recordMarker('spindown_result', {
          mode: activeMode ?? 'external',
          spinDownSuccess: decoded.spinDownSuccess,
          ...(decoded.spinDownTimeMs !== undefined
            ? { spinDownTimeMs: decoded.spinDownTimeMs }
            : {}),
          ...(decoded.temperatureC !== undefined ? { temperatureC: decoded.temperatureC } : {}),
        });

        if (decoded.spinDownSuccess) {
          const timeLabel =
            decoded.spinDownTimeMs !== undefined ? ` (${decoded.spinDownTimeMs} ms)` : '';
          setStatusMessage(`Spin-down calibration passed${timeLabel}.`);
          const refreshPage = getPostSpinDownRefreshPage(decoded, activeMode, lastProgress);
          if (refreshPage !== null) {
            clearSpinDownRefreshTimers();
            spinDownRefreshTargetPageRef.current = refreshPage;
            setSpinDownRefreshingSettings(true);
            const targetDev = dev;
            const refreshNote =
              refreshPage === AntPage.IRT_MAG_CAL
                ? 'Refresh 0xF5 after Mag-ON Spin-Down'
                : 'Refresh 0xF2 after Mag-OFF Spin-Down';
            spinDownRefreshTimerRef.current = setTimeout(() => {
              spinDownRefreshTimerRef.current = null;
              if (activeDeviceRef.current !== targetDev || !stickRef.current?.isConnected) {
                spinDownRefreshTargetPageRef.current = null;
                setSpinDownRefreshingSettings(false);
                return;
              }
              spinDownRefreshFallbackTimerRef.current = setTimeout(() => {
                spinDownRefreshFallbackTimerRef.current = null;
                spinDownRefreshTargetPageRef.current = null;
                setSpinDownRefreshingSettings(false);
              }, 3000);
              void stickRef.current
                .sendAcknowledged(encodeRequestDataPage(refreshPage), 3, refreshNote)
                .catch(() => {
                  if (spinDownRefreshFallbackTimerRef.current !== null) {
                    clearTimeout(spinDownRefreshFallbackTimerRef.current);
                    spinDownRefreshFallbackTimerRef.current = null;
                  }
                  spinDownRefreshTargetPageRef.current = null;
                  setSpinDownRefreshingSettings(false);
                });
            }, 850);
          }
        } else {
          setStatusMessage('Spin-down calibration failed or aborted.');
        }
        return;
      }
      if (page === AntPage.IRT_EXTRA_INFO) {
        const decoded = decodeIrtExtraInfo(data);
        const now = Date.now();
        latestExtraRef.current = decoded;
        setExtraInfo(decoded);
        const nextWarmup = advanceWarmupTracker(warmupTrackerRef.current, decoded.flywheelRevs, now);
        warmupTrackerRef.current = nextWarmup;
        setWarmupTicks(Math.round(nextWarmup.warmupTicks));
        recordRidePoint(now);
        return;
      }
      if (page === AntPage.PRODUCT_INFO) {
        const decoded = decodeProductInfo(data);
        productInfoRef.current = decoded;
        setProductInfo(decoded);
        emitMetaIfActive();
        return;
      }
      if (page === AntPage.MANUFACTURER_INFO) {
        const decoded = decodeManufacturerInfo(data);
        manufacturerInfoRef.current = decoded;
        setManufacturerInfo(decoded);
        emitMetaIfActive();
        return;
      }
      if (page === AntPage.BATTERY_STATUS) {
        const decoded = decodeBatteryStatus(data);
        batteryStatusRef.current = decoded;
        setBatteryStatus(decoded);
        return;
      }
      if (page === AntPage.IRT_SETTINGS) {
        const decoded = decodeFecIrtSettings(data);
        fecSettingsRef.current = decoded;
        setFecSettings(decoded);
        if (
          spinDownRefreshTimerRef.current === null &&
          spinDownRefreshTargetPageRef.current === AntPage.IRT_SETTINGS
        ) {
          if (spinDownRefreshFallbackTimerRef.current !== null) {
            clearTimeout(spinDownRefreshFallbackTimerRef.current);
            spinDownRefreshFallbackTimerRef.current = null;
          }
          spinDownRefreshTargetPageRef.current = null;
          setSpinDownRefreshingSettings(false);
        }
        emitMetaIfActive();
        return;
      }
      if (page === AntPage.USER_CONFIGURATION) {
        const decoded = decodeFecUserConfig(data);
        fecUserConfigRef.current = decoded;
        setFecUserConfig(decoded);
        emitMetaIfActive();
        return;
      }
      if (page === AntPage.IRT_POWER_ADJUST) {
        const decoded = decodeFecPowerAdjust(data);
        fecPowerAdjustRef.current = decoded;
        setFecPowerAdjust(decoded);
        emitMetaIfActive();
        return;
      }
      if (page === AntPage.IRT_DIAGNOSTICS) {
        const decoded = decodeBootDiagnostics(data);
        const prev = bootDiagnosticsRef.current;
        const reboot = detectMidSessionReboot(prev, decoded);
        if (reboot.rebooted) {
          setRebootDetectedInSession(true);
        }
        const metaChanged =
          !prev ||
          prev.bootCount !== decoded.bootCount ||
          prev.resetReasonMask !== decoded.resetReasonMask ||
          prev.lastErrorCode !== decoded.lastErrorCode ||
          prev.lastLine !== decoded.lastLine;
        bootDiagnosticsRef.current = decoded;
        setBootDiagnostics(decoded);
        if (metaChanged) {
          emitMetaIfActive();
        }
        return;
      }

      if (page === AntPage.IRT_MAG_CAL) {
        const decoded = decodeFecMagCal(data);
        fecMagCalRef.current = decoded;
        setFecMagCal(decoded);
        if (
          spinDownRefreshTimerRef.current === null &&
          spinDownRefreshTargetPageRef.current === AntPage.IRT_MAG_CAL
        ) {
          if (spinDownRefreshFallbackTimerRef.current !== null) {
            clearTimeout(spinDownRefreshFallbackTimerRef.current);
            spinDownRefreshFallbackTimerRef.current = null;
          }
          spinDownRefreshTargetPageRef.current = null;
          setSpinDownRefreshingSettings(false);
        }
        emitMetaIfActive();
        return;
      }

      if (page === AntPage.IRT_ERG_DIAG) {
        try {
          setErgDiagF6(decodeErgDiagF6(data));
        } catch {
          // Ignore malformed 0xF6 payload safely
        }
        return;
      }

      if (page === AntPage.IRT_ERG_CONTEXT) {
        try {
          setErgDiagF7(decodeErgDiagF7(data));
        } catch {
          // Ignore malformed 0xF7 payload safely
        }
        return;
      }

      if (page === AntPage.WIND_RESISTANCE) {
        const decoded = decodeWindResistance(data);
        fecWindResistanceRef.current = decoded;
        setFecWindResistance(decoded);
        return;
      }

      if (page === AntPage.TRACK_RESISTANCE) {
        const decoded = decodeTrackResistance(data);
        fecTrackResistanceRef.current = decoded;
        setFecTrackResistance(decoded);
        return;
      }

      if (page === AntPage.FE_CAPABILITIES) {
        const decoded = decodeFeCapabilities(data);
        fecCapabilitiesRef.current = decoded;
        setFecCapabilities(decoded);
        return;
      }

      if (page === AntPage.COMMAND_STATUS) {
        const decoded = decodeCommandStatus(data);
        fecCommandStatusRef.current = decoded;
        setFecCommandStatus(decoded);
        return;
      }

      const t = decodeTrainerTelemetry(data, dev.deviceType);
      if (Object.keys(t).length > 0) {
        if (t.elapsedTimeRaw !== undefined) {
          accumElapsedQtrRef.current += accumulateRollover8(
            prevElapsedRawRef.current,
            t.elapsedTimeRaw,
          );
          prevElapsedRawRef.current = t.elapsedTimeRaw;
        }
        if (t.distanceRaw !== undefined) {
          accumDistMetersRef.current += accumulateRollover8(prevDistRawRef.current, t.distanceRaw);
          prevDistRawRef.current = t.distanceRaw;
        }
        latestTelemetryRef.current = { ...latestTelemetryRef.current, ...t };
        setTelemetry(latestTelemetryRef.current);
        recordRidePoint(Date.now());
      }
    },
    [clearSpinDownRefreshTimers, emitMetaIfActive, recordRidePoint],
  );

  const buildPacketContext = useCallback((channel: number): PacketRecordContext => {
    if (channel === ANT_CHANNEL_POWER_METER) {
      const pm = powerMeterDeviceRef.current;
      return {
        source: 'power_meter',
        deviceId: pm?.deviceId,
        deviceType: pm?.deviceType ?? DeviceType.BIKE_POWER,
      };
    }
    if (channel === ANT_CHANNEL_TRAINER) {
      if (scanningRef.current) {
        return { source: 'scan' };
      }
      const dev = activeDeviceRef.current;
      return {
        source: 'trainer',
        deviceId: dev?.deviceId,
        deviceType: dev?.deviceType,
      };
    }
    return { source: 'other' };
  }, []);

  const stopRecording = useCallback(async () => {
    const rec = recorderRef.current;
    if (!rec.isRecording) return;
    setError(null);
    try {
      const res = await rec.stop();
      setRecording(false);
      setRecordingMode(null);
      setRecordedPacketCount(res.packetCount);
      if (res.mode === 'memory' && res.jsonlContent) {
        triggerJsonlDownload(res.filename, res.jsonlContent);
      }
      setStatusMessage(
        `Saved ANT+ log (${res.packetCount.toLocaleString()} packets) to ${res.filename}.`,
      );
    } catch (err) {
      setRecording(false);
      setRecordingMode(null);
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const startRecording = useCallback(
    async (preferStream = true, opts?: { fallbackToMemoryOnNoGesture?: boolean }): Promise<boolean> => {
      const rec = recorderRef.current;
      if (rec.isRecording) return true;
      setError(null);
      try {
        const started = await rec.start(getSessionMetadata(), {
          preferStream,
          fallbackToMemoryOnNoGesture: opts?.fallbackToMemoryOnNoGesture,
        });
        if (!started) return false; // User cancelled save picker
        setRecording(true);
        setRecordingMode(rec.currentMode);
        setRecordingFilename(rec.currentFilename);
        setRecordedPacketCount(0);
        const modeLabel =
          rec.currentMode === 'stream' ? 'streaming to' : 'buffering for download as';
        setStatusMessage(`Recording ANT+ log (${modeLabel} ${rec.currentFilename}).`);
        return true;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return false;
      }
    },
    [getSessionMetadata],
  );

  const clearRollerData = useCallback(() => {
    latestExtraRef.current = null;
    setExtraInfo(null);
    latestTelemetryRef.current = {};
    setTelemetry({});
    productInfoRef.current = null;
    setProductInfo(null);
    manufacturerInfoRef.current = null;
    setManufacturerInfo(null);
    batteryStatusRef.current = null;
    setBatteryStatus(null);
    fecSettingsRef.current = null;
    setFecSettings(null);
    fecUserConfigRef.current = null;
    setFecUserConfig(null);
    fecPowerAdjustRef.current = null;
    setFecPowerAdjust(null);
    fecMagCalRef.current = null;
    setFecMagCal(null);
    fecWindResistanceRef.current = null;
    setFecWindResistance(null);
    fecTrackResistanceRef.current = null;
    setFecTrackResistance(null);
    fecCapabilitiesRef.current = null;
    setFecCapabilities(null);
    fecCommandStatusRef.current = null;
    setFecCommandStatus(null);
    bootDiagnosticsRef.current = null;
    setBootDiagnostics(null);
    setErgDiagF6(null);
    setErgDiagF7(null);
    setRebootDetectedInSession(false);
    resetSpinDownState();
    resetWarmupTracker();
  }, [resetSpinDownState, resetWarmupTracker]);

  // Guard against stale connected UI state after HMR / Fast Refresh closes the USB handle
  useEffect(() => {
    if (stickConnected && !stickRef.current?.isConnected) {
      stickRef.current = null;
      setStickConnected(false);
      setScanning(false);
      scanningRef.current = false;
      rxHistoryRef.current.clear();
      setDiscovered([]);
      activeDeviceRef.current = null;
      setActiveDevice(null);
      connectedAtMsRef.current = null;
      lastRxMsRef.current = null;
      channelClosedRef.current = false;
      autoReadCalDoneRef.current = false;
      pmAutoConnectAttemptedRef.current = false;
      deviceConnectionStateRef.current = 'disconnected';
      setDeviceConnectionState('disconnected');
      powerMeterDeviceRef.current = null;
      setPowerMeterDevice(null);
      pmConnectedAtMsRef.current = null;
      pmLastRxMsRef.current = null;
      pmChannelClosedRef.current = false;
      pmConnectionStateRef.current = 'disconnected';
      setPowerMeterConnectionState('disconnected');
      pmLatestTelemetryRef.current = null;
      pmCadenceSourcePageRef.current = null;
      setPowerMeterTelemetry(null);
      clearRollerData();
      setStatusMessage('USB stick disconnected.');
    }
  }, [stickConnected, clearRollerData]);

  const connectStick = useCallback(async () => {
    setError(null);
    setBusy(true);
    try {
      const stick = new WebUsbAntStick();
      stick.onPage = handlePage;
      stick.onPacketLog = (entry) => {
        if (recorderRef.current.isRecording) {
          recorderRef.current.recordPacket(entry, buildPacketContext(entry.channel));
        } else if (rawLogListenersRef.current.size > 0) {
          emitRawLogLine(
            JSON.stringify(
              buildPacketLogRecord(entry, rawStreamStartedMsRef.current, buildPacketContext(entry.channel)),
            ),
          );
        }
        if (logPausedRef.current) return;
        setPacketLogs((prev) => {
          const next = [entry, ...prev];
          return next.length > MAX_LOG_ENTRIES ? next.slice(0, MAX_LOG_ENTRIES) : next;
        });
      };
      stick.onChannelEvent = (eventCode, channel) => {
        const isTimeoutOrClose =
          eventCode === AntEventCode.EVENT_CHANNEL_CLOSED ||
          eventCode === AntEventCode.EVENT_RX_SEARCH_TIMEOUT;
        if (!isTimeoutOrClose) return;

        if (channel === ANT_CHANNEL_POWER_METER) {
          if (!powerMeterDeviceRef.current) return;
          pmChannelClosedRef.current = true;
          if (pmConnectionStateRef.current !== 'lost') {
            pmConnectionStateRef.current = 'lost';
            setPowerMeterConnectionState('lost');
          }
          return;
        }

        if (channel === ANT_CHANNEL_TRAINER) {
          if (!activeDeviceRef.current) return;
          channelClosedRef.current = true;
          if (deviceConnectionStateRef.current !== 'lost') {
            deviceConnectionStateRef.current = 'lost';
            setDeviceConnectionState('lost');
            const id = activeDeviceRef.current.deviceId || 'wildcard';
            setStatusMessage(`Device ${id} disconnected (ANT+ channel timed out).`);
          }
        }
      };
      stick.onDisconnect = (reason) => {
        setStickConnected(false);
        setScanning(false);
        scanningRef.current = false;
        setDiscovered([]);
        activeDeviceRef.current = null;
        setActiveDevice(null);
        connectedAtMsRef.current = null;
        lastRxMsRef.current = null;
        channelClosedRef.current = false;
        autoReadCalDoneRef.current = false;
        pmAutoConnectAttemptedRef.current = false;
        deviceConnectionStateRef.current = 'disconnected';
        setDeviceConnectionState('disconnected');
        powerMeterDeviceRef.current = null;
        setPowerMeterDevice(null);
        pmConnectedAtMsRef.current = null;
        pmLastRxMsRef.current = null;
        pmChannelClosedRef.current = false;
        pmConnectionStateRef.current = 'disconnected';
        setPowerMeterConnectionState('disconnected');
        pmLatestTelemetryRef.current = null;
        pmCadenceSourcePageRef.current = null;
        setPowerMeterTelemetry(null);
        clearRollerData();
        setStatusMessage(`USB stick disconnected${reason ? `: ${reason}` : ''}`);
      };

      await stick.requestAndOpen();
      stickRef.current = stick;
      setStickConnected(true);
      setStickName(stick.productName);
      clearRollerData();
      rxHistoryRef.current.clear();
      setDiscovered([]);
      await stick.startScan();
      scanningRef.current = true;
      setScanning(true);
      setStatusMessage(
        `Connected to ${stick.productName}. Scanning for ANT+ devices… spin rollers or pedals to wake if asleep.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [buildPacketContext, clearRollerData, handlePage]);

  const disconnectStick = useCallback(async () => {
    setBusy(true);
    try {
      if (recorderRef.current.isRecording) {
        await stopRecording();
      }
      await stickRef.current?.close();
      stickRef.current = null;
      setStickConnected(false);
      setScanning(false);
      scanningRef.current = false;
      rxHistoryRef.current.clear();
      setDiscovered([]);
      activeDeviceRef.current = null;
      setActiveDevice(null);
      connectedAtMsRef.current = null;
      lastRxMsRef.current = null;
      channelClosedRef.current = false;
      autoReadCalDoneRef.current = false;
      pmAutoConnectAttemptedRef.current = false;
      deviceConnectionStateRef.current = 'disconnected';
      setDeviceConnectionState('disconnected');
      powerMeterDeviceRef.current = null;
      setPowerMeterDevice(null);
      pmConnectedAtMsRef.current = null;
      pmLastRxMsRef.current = null;
      pmChannelClosedRef.current = false;
      pmConnectionStateRef.current = 'disconnected';
      setPowerMeterConnectionState('disconnected');
      pmLatestTelemetryRef.current = null;
      pmCadenceSourcePageRef.current = null;
      setPowerMeterTelemetry(null);
      clearRollerData();
      setStatusMessage('Disconnected.');
    } finally {
      setBusy(false);
    }
  }, [clearRollerData, stopRecording]);

  const startScan = useCallback(async () => {
    const stick = stickRef.current;
    if (!stick) return;
    setError(null);
    setBusy(true);
    try {
      activeDeviceRef.current = null;
      setActiveDevice(null);
      connectedAtMsRef.current = null;
      lastRxMsRef.current = null;
      channelClosedRef.current = false;
      autoReadCalDoneRef.current = false;
      pmAutoConnectAttemptedRef.current = false;
      deviceConnectionStateRef.current = 'disconnected';
      setDeviceConnectionState('disconnected');
      powerMeterDeviceRef.current = null;
      setPowerMeterDevice(null);
      pmConnectedAtMsRef.current = null;
      pmLastRxMsRef.current = null;
      pmChannelClosedRef.current = false;
      pmConnectionStateRef.current = 'disconnected';
      setPowerMeterConnectionState('disconnected');
      pmLatestTelemetryRef.current = null;
      pmCadenceSourcePageRef.current = null;
      setPowerMeterTelemetry(null);
      clearRollerData();
      rxHistoryRef.current.clear();
      setDiscovered([]);
      await stick.startScan();
      scanningRef.current = true;
      setScanning(true);
      setStatusMessage('Scanning for ANT+ devices… spin rollers or pedals to wake if asleep.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [clearRollerData]);

  const stopScan = useCallback(async () => {
    const stick = stickRef.current;
    if (!stick) return;
    await stick.closeChannel(ANT_CHANNEL_TRAINER);
    scanningRef.current = false;
    setScanning(false);
    setStatusMessage('Scan stopped.');
  }, []);

  const disconnectDevice = useCallback(async () => {
    const stick = stickRef.current;
    if (!stick) return;
    setBusy(true);
    try {
      activeDeviceRef.current = null;
      connectedAtMsRef.current = null;
      lastRxMsRef.current = null;
      channelClosedRef.current = false;
      autoReadCalDoneRef.current = false;
      pmAutoConnectAttemptedRef.current = false;
      deviceConnectionStateRef.current = 'disconnected';
      setDeviceConnectionState('disconnected');
      await stick.closeChannel(ANT_CHANNEL_TRAINER);
      setActiveDevice(null);
      clearRollerData();
      setStatusMessage('Disconnected from roller. Ready to scan or connect.');
    } finally {
      setBusy(false);
    }
  }, [clearRollerData]);

  const connectDevice = useCallback(
    async (deviceId: number) => {
      const stick = stickRef.current;
      if (!stick) return;
      setError(null);
      setBusy(true);
      try {
        scanningRef.current = false;
        setScanning(false);
        setExtraInfo(null);
        latestExtraRef.current = null;
        latestTelemetryRef.current = {};
        setTelemetry({});
        resetRide();
        productInfoRef.current = null;
        manufacturerInfoRef.current = null;
        batteryStatusRef.current = null;
        fecSettingsRef.current = null;
        fecUserConfigRef.current = null;
        fecPowerAdjustRef.current = null;
        fecMagCalRef.current = null;
        fecWindResistanceRef.current = null;
        fecTrackResistanceRef.current = null;
        fecCapabilitiesRef.current = null;
        fecCommandStatusRef.current = null;
        bootDiagnosticsRef.current = null;
        setProductInfo(null);
        setManufacturerInfo(null);
        setBatteryStatus(null);
        setFecSettings(null);
        setFecUserConfig(null);
        setFecPowerAdjust(null);
        setFecMagCal(null);
        setFecWindResistance(null);
        setFecTrackResistance(null);
        setFecCapabilities(null);
        setFecCommandStatus(null);
        setBootDiagnostics(null);
        setErgDiagF6(null);
        setErgDiagF7(null);
        setRebootDetectedInSession(false);
        resetSpinDownState();
        resetWarmupTracker();

        activeDeviceRef.current = null;
        connectedAtMsRef.current = null;
        lastRxMsRef.current = null;
        channelClosedRef.current = false;
        autoReadCalDoneRef.current = false;
        pmAutoConnectAttemptedRef.current = false;
        await stick.openChannel(deviceId, DeviceType.FEC, ChannelPeriod.FEC, ANT_CHANNEL_TRAINER);
        const dev: ActiveDevice = { deviceId, deviceType: DeviceType.FEC };
        activeDeviceRef.current = dev;
        connectedAtMsRef.current = Date.now();
        deviceConnectionStateRef.current = 'searching';
        setActiveDevice(dev);
        setDeviceConnectionState('searching');
        recorderRef.current.recordMeta(getSessionMetadata());
        setStatusMessage(`Searching for FE-C roller ${deviceId || 'wildcard'} (0x11)…`);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [getSessionMetadata, resetRide, resetSpinDownState, resetWarmupTracker],
  );

  const connectPowerMeter = useCallback(
    async (deviceId: number) => {
      const stick = stickRef.current;
      if (!stick) return;
      setError(null);
      setBusy(true);
      try {
        if (scanningRef.current) {
          await stick.closeChannel(ANT_CHANNEL_TRAINER);
          scanningRef.current = false;
          setScanning(false);
        }
        powerMeterDeviceRef.current = null;
        pmConnectedAtMsRef.current = null;
        pmLastRxMsRef.current = null;
        pmChannelClosedRef.current = false;
        pmAutoConnectAttemptedRef.current = true;
        pmLatestTelemetryRef.current = null;
        pmCadenceSourcePageRef.current = null;
        setPowerMeterTelemetry(null);

        await stick.openChannel(
          deviceId,
          DeviceType.BIKE_POWER,
          ChannelPeriod.BIKE_POWER,
          ANT_CHANNEL_POWER_METER,
          { lowPrioritySearch: true },
        );
        const pmDev: ActiveDevice = { deviceId, deviceType: DeviceType.BIKE_POWER };
        powerMeterDeviceRef.current = pmDev;
        pmConnectedAtMsRef.current = Date.now();
        pmConnectionStateRef.current = 'searching';
        setPowerMeterDevice(pmDev);
        setPowerMeterConnectionState('searching');
        recorderRef.current.recordMeta(getSessionMetadata());
        setStatusMessage(
          `Searching for Power Meter ${deviceId || 'wildcard'} on ANT+ Ch 1…`,
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [getSessionMetadata],
  );

  const disconnectPowerMeter = useCallback(async () => {
    const stick = stickRef.current;
    if (!stick) return;
    const wasSearching = pmConnectionStateRef.current === 'searching';
    // When cancelling a Ch 1 search, do not toggle global `busy` so an
    // in-flight Ch 0 command's busy state is not clobbered.
    if (!wasSearching) {
      setBusy(true);
    }
    try {
      powerMeterDeviceRef.current = null;
      pmConnectedAtMsRef.current = null;
      pmLastRxMsRef.current = null;
      pmChannelClosedRef.current = false;
      pmAutoConnectAttemptedRef.current = true;
      pmConnectionStateRef.current = 'disconnected';
      await stick.closeChannel(ANT_CHANNEL_POWER_METER);
      setPowerMeterDevice(null);
      setPowerMeterConnectionState('disconnected');
      pmLatestTelemetryRef.current = null;
      pmCadenceSourcePageRef.current = null;
      setPowerMeterTelemetry(null);
      recorderRef.current.recordMeta(getSessionMetadata());
      setStatusMessage(
        wasSearching ? 'Power meter search cancelled.' : 'Disconnected from Power Meter.',
      );
    } finally {
      if (!wasSearching) {
        setBusy(false);
      }
    }
  }, [getSessionMetadata]);

  const sendPayload = useCallback(async (payload: Uint8Array, label: string) => {
    const stick = stickRef.current;
    if (!stick) throw new Error('ANT+ stick not connected');
    setError(null);
    setBusy(true);
    try {
      await stick.sendAcknowledged(payload, 5, label);
      setStatusMessage(`ACK: ${label}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(`${label} failed: ${msg}`);
      throw err;
    } finally {
      setBusy(false);
    }
  }, []);

  const moveServo = useCallback(async (position: number) => {
    const stick = stickRef.current;
    if (!stick) throw new Error('ANT+ stick not connected');
    const steps = buildMoveServoPayloads(
      position,
      latestExtraRef.current?.resistanceMode,
      fecMagCalRef.current?.magnetType ?? 'large',
    );
    setError(null);
    setBusy(true);
    try {
      for (const step of steps) {
        await stick.sendAcknowledged(step.payload, 5, step.label);
      }
      setStatusMessage(`ACK: Set Servo ${position}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(`Set Servo ${position} failed: ${msg}`);
      throw err;
    } finally {
      setBusy(false);
    }
  }, []);

  const blinkLed = useCallback(
    () => sendPayload(encodeBlinkLed(), 'Blink LED'),
    [sendPayload],
  );

  const enterDfu = useCallback(
    () => sendPayload(encodeSetDfuMode(), 'Enter DFU Mode'),
    [sendPayload],
  );

  const setBasicResistance = useCallback(
    (pct: number) => sendPayload(encodeBasicResistance(pct), `Basic Resistance ${pct}%`),
    [sendPayload],
  );

  const setTargetPower = useCallback(
    (watts: number) => sendPayload(encodeTargetPower(watts), `Target Power ${watts}W`),
    [sendPayload],
  );

  const setTrackResistance = useCallback(
    (gradePct: number, crr = 0.004) =>
      sendPayload(
        encodeTrackResistance(gradePct, crr),
        `Track Grade ${gradePct}% (Crr ${crr.toFixed(4)})`,
      ),
    [sendPayload],
  );

  const setWindResistance = useCallback(
    async (opts: {
      windCoeffKgPerM?: number;
      windSpeedKmh?: number;
      draftingFactor?: number;
    }) => {
      try {
        assertCanWriteWindResistance(productInfoRef.current?.swRevision);
        const payload = encodeWindResistance(opts);
        const speedLabel =
          opts.windSpeedKmh !== undefined ? `${opts.windSpeedKmh} km/h` : 'default';
        await sendPayload(payload, `Wind Resistance (${speedLabel})`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        throw err;
      }
    },
    [sendPayload],
  );

  const setSimulation = useCallback(
    async (opts: {
      gradePct: number;
      crr?: number;
      windCoeffKgPerM?: number;
      windSpeedKmh?: number;
      draftingFactor?: number;
    }) => {
      const stick = stickRef.current;
      if (!stick) {
        const err = new Error('ANT+ stick not connected');
        setError(err.message);
        throw err;
      }
      setError(null);
      setBusy(true);
      try {
        const hasWind =
          opts.windCoeffKgPerM !== undefined ||
          opts.windSpeedKmh !== undefined ||
          opts.draftingFactor !== undefined;
        const sendWind = hasWind && supportsStandardWindSpeed(productInfoRef.current?.swRevision);
        const windPayload = sendWind
          ? encodeWindResistance({
              windCoeffKgPerM: opts.windCoeffKgPerM,
              windSpeedKmh: opts.windSpeedKmh,
              draftingFactor: opts.draftingFactor,
            })
          : null;
        const trackPayload = encodeTrackResistance(opts.gradePct, opts.crr);

        if (windPayload) {
          await stick.sendAcknowledged(windPayload, 5, 'Set Wind Resistance (0x32)');
          await new Promise((r) => setTimeout(r, 150));
        }
        await stick.sendAcknowledged(
          trackPayload,
          5,
          `Set Track Resistance (${opts.gradePct}%, Crr ${(opts.crr ?? 0.004).toFixed(4)})`,
        );
        setStatusMessage(
          windPayload
            ? `ACK: Simulation (${opts.gradePct}% grade, wind applied)`
            : `ACK: Track Grade ${opts.gradePct}%`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setError(`Simulation command failed: ${msg}`);
        throw err;
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  const putDeviceToSleep = useCallback(async () => {
    const stick = stickRef.current;
    if (!stick || !activeDeviceRef.current) {
      throw new Error('ANT+ stick or roller not connected');
    }
    setError(null);
    setBusy(true);
    try {
      try {
        await stick.sendAcknowledged(encodeDeviceSleep(), 2, 'Put Device to Sleep (0xF0:0x67:0x1B)');
      } catch (err) {
        if (!isExpectedSleepDisconnectError(err)) {
          const msg = err instanceof Error ? err.message : String(err);
          setError(`Put Device to Sleep failed: ${msg}`);
          throw err;
        }
      }

      activeDeviceRef.current = null;
      connectedAtMsRef.current = null;
      lastRxMsRef.current = null;
      channelClosedRef.current = false;
      autoReadCalDoneRef.current = false;
      pmAutoConnectAttemptedRef.current = false;
      deviceConnectionStateRef.current = 'disconnected';
      setDeviceConnectionState('disconnected');
      await stick.closeChannel(ANT_CHANNEL_TRAINER).catch(() => {});
      setActiveDevice(null);
      clearRollerData();
      setStatusMessage(
        'Sleep command sent — roller powering down (press board button to wake).',
      );
    } finally {
      setBusy(false);
    }
  }, [clearRollerData]);

  const toggleBatteryCharger = useCallback(async () => {
    await sendPayload(encodeToggleCharger(), 'Toggle Battery Charger (0xF0:0x67:0x15)');
    setStatusMessage(
      'Charger toggle sent (blind toggle — no-op without battery charger hardware).',
    );
  }, [sendPayload]);

  const toggleBgScanning = useCallback(async () => {
    await sendPayload(encodeToggleBgScan(), 'Toggle PM Background Scan (0xF0:0x65)');
    setStatusMessage(
      'PM background scan toggle sent (logs discovered IDs to UART/RTT).',
    );
  }, [sendPayload]);

  const pauseTrainer = useCallback(async () => {
    await sendPayload(encodePauseControl(true), 'Pause Trainer (0xF0:0x67:0x24:0x01)');
  }, [sendPayload]);

  const resumeTrainer = useCallback(async () => {
    await sendPayload(encodePauseControl(false), 'Resume Trainer (0xF0:0x67:0x24:0x00)');
  }, [sendPayload]);

  const requestCommandStatus = useCallback(
    () => sendPayload(encodeRequestDataPage(AntPage.COMMAND_STATUS), 'Request Command Status (0x47)'),
    [sendPayload],
  );

  const requestSimulationPages = useCallback(async () => {
    const stick = stickRef.current;
    if (!stick) {
      const err = new Error('ANT+ stick not connected');
      setError(err.message);
      throw err;
    }
    setError(null);
    setBusy(true);
    try {
      assertCanWriteWindResistance(productInfoRef.current?.swRevision);
      await stick.sendAcknowledged(
        encodeRequestDataPage(AntPage.WIND_RESISTANCE),
        3,
        'Req 0x32 Wind Resistance',
      );
      await new Promise((r) => setTimeout(r, 200));
      await stick.sendAcknowledged(
        encodeRequestDataPage(AntPage.TRACK_RESISTANCE),
        3,
        'Req 0x33 Track Resistance',
      );
      setStatusMessage('ACK: Requested Simulation pages (0x32 & 0x33)');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(`Request Simulation pages failed: ${msg}`);
      throw err;
    } finally {
      setBusy(false);
    }
  }, []);

  const startMagOffSpinDown = useCallback(
    async (opts?: { skipWarmup?: boolean }) => {
      const skipWarmup = Boolean(opts?.skipWarmup);
      clearSpinDownRefreshTimers();
      spinDownModeRef.current = 'mag_off';
      setSpinDownMode('mag_off');
      spinDownProgressRef.current = null;
      setSpinDownProgress(null);
      spinDownResponseRef.current = null;
      setSpinDownResponse(null);
      spinDownRespHandledRef.current = false;
      const prevRr = fecSettingsRef.current?.rr ?? null;
      spinDownPreviousRrRef.current = prevRr;
      setSpinDownPreviousRr(prevRr);
      spinDownPreviousKGapRef.current = null;
      setSpinDownPreviousKGap(null);
      setSpinDownRefreshingSettings(false);
      spinDownRequestedRef.current = true;
      setSpinDownRequested(true);

      const { payload, label } = buildMagOffSpinDownPayload(skipWarmup);
      try {
        await sendPayload(payload, label);
        recorderRef.current.recordMarker('spindown_start', { mode: 'mag_off', skipWarmup });
      } catch (err) {
        spinDownRequestedRef.current = false;
        setSpinDownRequested(false);
        spinDownModeRef.current = null;
        setSpinDownMode(null);
        spinDownPreviousRrRef.current = null;
        setSpinDownPreviousRr(null);
        throw err;
      }
    },
    [clearSpinDownRefreshTimers, sendPayload],
  );

  const startMagOnKGapSpinDown = useCallback(
    async (opts?: { skipWarmup?: boolean }) => {
      const skipWarmup = Boolean(opts?.skipWarmup);
      clearSpinDownRefreshTimers();
      spinDownModeRef.current = 'mag_on';
      setSpinDownMode('mag_on');
      spinDownProgressRef.current = null;
      setSpinDownProgress(null);
      spinDownResponseRef.current = null;
      setSpinDownResponse(null);
      spinDownRespHandledRef.current = false;
      spinDownPreviousRrRef.current = null;
      setSpinDownPreviousRr(null);
      const prevKGap = fecMagCalRef.current?.kGap ?? null;
      spinDownPreviousKGapRef.current = prevKGap;
      setSpinDownPreviousKGap(prevKGap);
      setSpinDownRefreshingSettings(false);
      spinDownRequestedRef.current = true;
      setSpinDownRequested(true);

      const payload = encodeIrtCalibrationCommand(IrtCalibrationMode.MAG_ON_KGAP, { skipWarmup });
      const label = skipWarmup
        ? 'Start Mag-ON k_gap Spin-Down (Skip Warmup)'
        : 'Start Mag-ON k_gap Spin-Down';
      try {
        await sendPayload(payload, label);
        recorderRef.current.recordMarker('spindown_start', { mode: 'mag_on', skipWarmup });
      } catch (err) {
        spinDownRequestedRef.current = false;
        setSpinDownRequested(false);
        spinDownModeRef.current = null;
        setSpinDownMode(null);
        spinDownPreviousKGapRef.current = null;
        setSpinDownPreviousKGap(null);
        throw err;
      }
    },
    [clearSpinDownRefreshTimers, sendPayload],
  );

  const abortSpinDown = useCallback(async () => {
    const payload = encodeIrtCalibrationCommand(IrtCalibrationMode.ABORT);
    await sendPayload(payload, 'Abort Spin-Down Calibration');
    spinDownRequestedRef.current = false;
    setSpinDownRequested(false);
    if (spinDownProgressRef.current === null) {
      spinDownModeRef.current = null;
      setSpinDownMode(null);
      spinDownPreviousRrRef.current = null;
      setSpinDownPreviousRr(null);
      spinDownPreviousKGapRef.current = null;
      setSpinDownPreviousKGap(null);
    }
    recorderRef.current.recordMarker('spindown_abort');
  }, [sendPayload]);

  const clearSpinDownResult = useCallback(() => {
    resetSpinDownState();
  }, [resetSpinDownState]);

  const readAllCalibration = useCallback(async () => {
    const stick = stickRef.current;
    const dev = activeDeviceRef.current;
    if (!stick || !dev || readingCalRef.current) return;

    readingCalRef.current = true;
    setError(null);
    setBusy(true);
    fecSettingsRef.current = null;
    fecUserConfigRef.current = null;
    fecPowerAdjustRef.current = null;
    fecMagCalRef.current = null;
    fecWindResistanceRef.current = null;
    fecTrackResistanceRef.current = null;
    fecCapabilitiesRef.current = null;
    fecCommandStatusRef.current = null;
    setFecSettings(null);
    setFecUserConfig(null);
    setFecPowerAdjust(null);
    setFecMagCal(null);
    setFecWindResistance(null);
    setFecTrackResistance(null);
    setFecCapabilities(null);
    setFecCommandStatus(null);
    setStatusMessage('Reading firmware info & calibration…');

    const tryReq = async (payload: Uint8Array, note: string) => {
      if (activeDeviceRef.current !== dev || !stickRef.current?.isConnected) return;
      try {
        await stick.sendAcknowledged(payload, 2, note);
      } catch {
        // Older firmware may ignore unsupported pages
      }
      await new Promise((r) => setTimeout(r, 300));
    };

    try {
      await tryReq(encodeRequestDataPage(AntPage.MANUFACTURER_INFO), 'Req 0x50 Manufacturer');
      await tryReq(encodeRequestDataPage(AntPage.PRODUCT_INFO), 'Req 0x51 Product/FW');
      await tryReq(encodeRequestDataPage(AntPage.BATTERY_STATUS), 'Req 0x52 Battery');
      await tryReq(encodeRequestDataPage(AntPage.IRT_SETTINGS), 'Req 0xF2 IRT Settings');
      await tryReq(encodeRequestDataPage(AntPage.USER_CONFIGURATION), 'Req 0x37 User Config');
      await tryReq(encodeRequestDataPage(AntPage.IRT_POWER_ADJUST), 'Req 0xF3 Power Adjust');
      await tryReq(encodeRequestDataPage(AntPage.IRT_DIAGNOSTICS), 'Req 0xF4 Diagnostics');
      await tryReq(encodeRequestDataPage(AntPage.IRT_MAG_CAL), 'Req 0xF5 Magnet Cal');
      await tryReq(encodeRequestDataPage(AntPage.FE_CAPABILITIES), 'Req 0x36 FE Capabilities');
      if (shouldAutoRequestSimulationPages(productInfoRef.current?.swRevision)) {
        await tryReq(encodeRequestDataPage(AntPage.WIND_RESISTANCE), 'Req 0x32 Wind Resistance');
        await tryReq(encodeRequestDataPage(AntPage.TRACK_RESISTANCE), 'Req 0x33 Track Resistance');
      }
      if (activeDeviceRef.current === dev) {
        setStatusMessage('Finished calibration readout.');
      }
    } finally {
      readingCalRef.current = false;
      setBusy(false);
    }
  }, []);

  // Automatically read firmware info & calibration once a connected roller begins broadcasting;
  // on reconnect, quietly retry Page 0xF3 if it was missed earlier.
  useEffect(() => {
    if (!activeDevice || deviceConnectionState !== 'connected') {
      return;
    }
    if (!autoReadCalDoneRef.current) {
      const timer = setTimeout(() => {
        if (
          !autoReadCalDoneRef.current &&
          activeDeviceRef.current &&
          deviceConnectionStateRef.current === 'connected'
        ) {
          autoReadCalDoneRef.current = true;
          void readAllCalibration();
        }
      }, 250);
      return () => clearTimeout(timer);
    }
    if (!fecPowerAdjustRef.current) {
      const timer = setTimeout(() => {
        const stick = stickRef.current;
        if (
          !fecPowerAdjustRef.current &&
          !readingCalRef.current &&
          !pairingRef.current &&
          !spinDownRequestedRef.current &&
          !spinDownProgressRef.current?.spinDownPending &&
          activeDeviceRef.current &&
          deviceConnectionStateRef.current === 'connected' &&
          stick?.isConnected
        ) {
          void stick
            .sendAcknowledged(
              encodeRequestDataPage(AntPage.IRT_POWER_ADJUST),
              2,
              'Req 0xF3 on reconnect',
            )
            .catch(() => {});
        }
      }, 400);
      return () => clearTimeout(timer);
    }
  }, [activeDevice, deviceConnectionState, readAllCalibration]);

  // Automatically connect the roller's paired power meter to the app on Channel 1
  // once per roller connection session after Page 0xF3 arrives (and calibration readout finishes).
  useEffect(() => {
    if (
      !activeDevice ||
      deviceConnectionState !== 'connected' ||
      scanning ||
      busy ||
      !stickRef.current?.isConnected
    ) {
      return;
    }
    const autoPmId = resolveAutoConnectPowerMeterId({
      fecPowerAdjust,
      powerMeterConnectedOnRoller: Boolean(extraInfo?.powerMeterConnected),
      hasAppPowerMeter: Boolean(powerMeterDevice),
      alreadyAttempted: pmAutoConnectAttemptedRef.current,
    });
    if (autoPmId === null) {
      return;
    }
    pmAutoConnectAttemptedRef.current = true;
    void connectPowerMeter(autoPmId);
  }, [
    activeDevice,
    deviceConnectionState,
    scanning,
    busy,
    fecPowerAdjust,
    extraInfo?.powerMeterConnected,
    powerMeterDevice,
    connectPowerMeter,
  ]);

  const writeFecSettings = useCallback(
    async (opts: {
      drag?: number;
      rr?: number;
      servoOffset?: number;
      settingsFlags?: number;
      persist: boolean;
    }) => {
      try {
        assertCanWriteServoOffset(opts.servoOffset, productInfoRef.current?.swRevision);
        // Echo existing settingsFlags (or 0x00) so emotion firmware's |= write never mutates bits.
        const payload = encodeFecWriteIrtSettings({
          ...opts,
          settingsFlags: opts.settingsFlags ?? fecSettingsRef.current?.settingsFlags ?? 0x00,
        });
        await sendPayload(payload, 'Write FE-C IRT Settings (0xF2)');
        // Re-read 0xF2 after a short delay to confirm updated values from device
        await new Promise((r) => setTimeout(r, 400));
        await stickRef.current
          ?.sendAcknowledged(encodeRequestDataPage(AntPage.IRT_SETTINGS), 2, 'Verify 0xF2')
          .catch(() => {});
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [sendPayload],
  );

  const writeFecGapOffset = useCallback(
    async (gapOffset: number) => {
      try {
        const payload = encodeFecWriteGapOffset(gapOffset);
        await sendPayload(payload, `Write Magnet Gap Offset (${gapOffset} × 0.1%)`);
        await new Promise((r) => setTimeout(r, 400));
        await stickRef.current
          ?.sendAcknowledged(encodeRequestDataPage(AntPage.IRT_MAG_CAL), 2, 'Verify 0xF5')
          .catch(() => {});
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [sendPayload],
  );

  const writeFecMagnetType = useCallback(
    async (magnetType: MagnetType) => {
      try {
        const payload = encodeFecWriteMagnetType(magnetType);
        await sendPayload(
          payload,
          `Write Magnet Type (${magnetType === 'small' ? 'Small 17 mm' : 'Large 30 mm'})`,
        );
        await new Promise((r) => setTimeout(r, 400));
        await stickRef.current
          ?.sendAcknowledged(encodeRequestDataPage(AntPage.IRT_MAG_CAL), 2, 'Verify 0xF5')
          .catch(() => {});
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [sendPayload],
  );

  const writeFecAntChannels = useCallback(
    async (opts: AntChannelConfig) => {
      try {
        await executeAntWriteAntChannels({
          config: opts,
          swRevision: productInfoRef.current?.swRevision,
          sendPayload,
          requestPage: (payload, retries, note) =>
            stickRef.current?.sendAcknowledged(payload, retries, note) ?? Promise.resolve(),
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [sendPayload],
  );

  const writeFecBleCps = useCallback(
    async (enabled: boolean) => {
      try {
        await executeAntWriteBleCps({
          enabled,
          swRevision: productInfoRef.current?.swRevision,
          sendPayload,
          requestPage: (payload, retries, note) =>
            stickRef.current?.sendAcknowledged(payload, retries, note) ?? Promise.resolve(),
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [sendPayload],
  );

  const writeAntErgDiag = useCallback(
    async (enabled: boolean) => {
      try {
        await executeAntWriteAntErgDiag({
          enabled,
          sendPayload,
          requestPage: (payload, retries, note) =>
            stickRef.current?.sendAcknowledged(payload, retries, note) ?? Promise.resolve(),
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [sendPayload],
  );

  const writeFecPowerAdjust = useCallback(
    async (opts: {
      powerMeterId: number;
      adjustSeconds: number;
      averageSeconds: number;
      servoSmoothingSteps: number;
      minAdjustSpeedMps: number;
      persist: boolean;
    }) => {
      try {
        const payload = encodeFecWritePowerAdjust(opts);
        await sendPayload(payload, `Write FE-C Power Adjust (0xF3, PM=${opts.powerMeterId})`);
        await new Promise((r) => setTimeout(r, 400));
        await stickRef.current
          ?.sendAcknowledged(encodeRequestDataPage(AntPage.IRT_POWER_ADJUST), 2, 'Verify 0xF3')
          .catch(() => {});
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [sendPayload],
  );

  const pairRollerPowerMeter = useCallback(
    async (powerMeterId: number, persist = true): Promise<boolean> => {
      const stick = stickRef.current;
      const dev = activeDeviceRef.current;
      if (!stick || !dev) {
        setError('Connect a roller before pairing a power meter to it.');
        return false;
      }

      setError(null);
      setBusy(true);
      pairingRef.current = true;
      try {
        // Avoid colliding with an in-flight readAllCalibration() on ANT+ Channel 0.
        for (let i = 0; i < 30 && readingCalRef.current && !fecPowerAdjustRef.current; i++) {
          if (activeDeviceRef.current !== dev || !stickRef.current?.isConnected) return false;
          await new Promise((r) => setTimeout(r, 100));
        }

        let current = fecPowerAdjustRef.current;
        if (!current) {
          setStatusMessage('Reading roller power-meter settings…');
          for (let attempt = 0; attempt < 2 && !current; attempt++) {
            if (activeDeviceRef.current !== dev || !stickRef.current?.isConnected) return false;
            await stick
              .sendAcknowledged(
                encodeRequestDataPage(AntPage.IRT_POWER_ADJUST),
                3,
                attempt === 0 ? 'Req 0xF3 before pairing' : 'Retry Req 0xF3 before pairing',
              )
              .catch(() => {});
            for (let i = 0; i < 16 && !fecPowerAdjustRef.current; i++) {
              if (activeDeviceRef.current !== dev || !stickRef.current?.isConnected) return false;
              await new Promise((r) => setTimeout(r, 100));
            }
            current = fecPowerAdjustRef.current;
          }
        }

        if (!current) {
          setError(
            'Could not read roller power-meter settings (Page 0xF3). Make sure the roller is awake and try again.',
          );
          return false;
        }

        if (activeDeviceRef.current !== dev || !stickRef.current?.isConnected) return false;

        const opts = buildRollerPowerMeterPairingOpts(current, powerMeterId, persist);
        const payload = encodeFecWritePowerAdjust(opts);
        const label =
          powerMeterId === 0xffff
            ? 'Unpair roller power meter (0xF3)'
            : powerMeterId === 0
              ? 'Auto-pair roller power meter (0xF3)'
              : `Pair roller to PM #${powerMeterId} (0xF3)`;
        await stick.sendAcknowledged(payload, 5, label);
        await new Promise((r) => setTimeout(r, 400));
        await stick
          .sendAcknowledged(encodeRequestDataPage(AntPage.IRT_POWER_ADJUST), 2, 'Verify 0xF3')
          .catch(() => {});

        if (powerMeterId === 0xffff) {
          setStatusMessage(
            persist
              ? 'Unpaired power meter from roller (saved). Standalone roller power is active.'
              : 'Unpaired power meter from roller (RAM only). Standalone roller power is active.',
          );
        } else if (powerMeterId === 0) {
          setStatusMessage(
            persist
              ? 'Roller set to auto-pair any nearby power meter (saved).'
              : 'Roller set to auto-pair any nearby power meter (RAM only).',
          );
        } else {
          setStatusMessage(
            persist
              ? `Paired roller to Power Meter #${powerMeterId} (saved).`
              : `Paired roller to Power Meter #${powerMeterId} (RAM only).`,
          );
        }
        return true;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return false;
      } finally {
        pairingRef.current = false;
        setBusy(false);
      }
    },
    [],
  );

  const pairAndConnectPowerMeter = useCallback(
    async (deviceId: number, persist = true): Promise<boolean> => {
      if (!stickRef.current) return false;
      await connectPowerMeter(deviceId);
      if (!activeDeviceRef.current) return true;
      return pairRollerPowerMeter(deviceId, persist);
    },
    [connectPowerMeter, pairRollerPowerMeter],
  );

  const writeFecUserConfig = useCallback(
    async (opts: { userWeightKg?: number; bikeWeightKg?: number; wheelSizeMm?: number }) => {
      try {
        const payload = encodeFecWriteUserConfig(opts);
        await sendPayload(payload, 'Write FE-C User Config (0x37)');
        await new Promise((r) => setTimeout(r, 400));
        await stickRef.current
          ?.sendAcknowledged(encodeRequestDataPage(AntPage.USER_CONFIGURATION), 2, 'Verify 0x37')
          .catch(() => {});
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [sendPayload],
  );

  const restoreSettingsBackup = useCallback(
    async (backup: IrtSettingsBackup, persist: boolean) => {
      const stick = stickRef.current;
      const dev = activeDeviceRef.current;
      if (!stick || !dev) {
        throw new Error('Connect to a roller before restoring settings.');
      }

      setError(null);
      setBusy(true);
      setStatusMessage('Restoring settings from backup…');

      const sendStep = async (payload: Uint8Array, note: string) => {
        await stick.sendAcknowledged(payload, 5, note);
        await new Promise((r) => setTimeout(r, 350));
      };

      try {
        const plan = planSettingsBackupRestore(
          backup,
          persist,
          fecSettingsRef.current?.settingsFlags ?? 0x00,
          productInfoRef.current?.swRevision,
        );

        for (const step of plan.steps) {
          await sendStep(step.payload, step.note);
        }

        const status = formatBackupRestoreStatus(plan);
        if (plan.steps.length === 0) {
          if (status) {
            setStatusMessage(status);
            setBusy(false);
            return;
          }
          throw new Error('No applicable settings found in backup file.');
        }

        setStatusMessage(status ?? 'Restored settings.');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setError(`Restore failed: ${msg}`);
        setBusy(false);
        return;
      }

      setBusy(false);
      await readAllCalibration();
    },
    [readAllCalibration],
  );

  const clearLogs = useCallback(() => setPacketLogs([]), []);

  const recordMarker = useCallback(
    (label: string, details?: Record<string, unknown>) => {
      if (recorderRef.current.isRecording) {
        recorderRef.current.recordMarker(label, details);
      } else if (rawLogListenersRef.current.size > 0) {
        const nowMs = Date.now();
        const rec: SessionMarkerRecord = {
          v: 1,
          type: 'marker',
          tsMs: nowMs,
          elapsedMs: Math.max(0, nowMs - rawStreamStartedMsRef.current),
          label,
          ...(details && Object.keys(details).length > 0 ? { details } : {}),
        };
        emitRawLogLine(JSON.stringify(rec));
      }
    },
    [emitRawLogLine],
  );

  const spinDownStage: SpinDownUiStage = deriveSpinDownUiStage({
    requested: spinDownRequested,
    progress: spinDownProgress,
    response: spinDownResponse,
  });

  return {
    webUsbSupported,
    fileSystemSaveSupported,
    stickConnected,
    stickName,
    scanning,
    discovered,
    activeDevice,
    deviceConnectionState,
    powerMeterDevice,
    powerMeterConnectionState,
    powerMeterTelemetry,
    recording,
    recordingMode,
    recordingFilename,
    recordedPacketCount,
    statusMessage,
    error,
    busy,
    extraInfo,
    telemetry,
    rideSamples,
    rideStats,
    resetRide,
    productInfo,
    manufacturerInfo,
    batteryStatus,
    fecSettings,
    fecUserConfig,
    fecPowerAdjust,
    fecMagCal,
    fecWindResistance,
    fecTrackResistance,
    fecCapabilities,
    fecCommandStatus,
    bootDiagnostics,
    ergDiagF6,
    ergDiagF7,
    rebootDetectedInSession,
    spinDownStage,
    spinDownMode,
    spinDownProgress,
    spinDownResponse,
    spinDownRefreshingSettings,
    spinDownPreviousRr,
    spinDownPreviousKGap,
    warmupTicks,
    packetLogs,
    logPaused,
    setLogPaused,
    clearLogs,
    connectStick,
    disconnectStick,
    startScan,
    stopScan,
    connectDevice,
    disconnectDevice,
    connectPowerMeter,
    disconnectPowerMeter,
    pairRollerPowerMeter,
    pairAndConnectPowerMeter,
    startRecording,
    stopRecording,
    recordMarker,
    subscribeRawLogLine,
    getSessionMetadata,
    setRideMetadata,
    moveServo,
    blinkLed,
    enterDfu,
    setBasicResistance,
    setTargetPower,
    setTrackResistance,
    setWindResistance,
    setSimulation,
    putDeviceToSleep,
    toggleBatteryCharger,
    toggleBgScanning,
    pauseTrainer,
    resumeTrainer,
    requestCommandStatus,
    requestSimulationPages,
    startMagOffSpinDown,
    startMagOnKGapSpinDown,
    abortSpinDown,
    clearSpinDownResult,
    readAllCalibration,
    writeFecSettings,
    writeFecGapOffset,
    writeFecMagnetType,
    writeFecAntChannels,
    writeFecBleCps,
    writeAntErgDiag,
    writeFecPowerAdjust,
    writeFecUserConfig,
    restoreSettingsBackup,
  };
}
