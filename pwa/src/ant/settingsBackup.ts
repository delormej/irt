/**
 * JSON backup & restore helpers for Inside Ride (IRT) FE-C device calibration and settings.
 */

import {
  FecIrtSettings,
  FecMagCal,
  FecPowerAdjustSettings,
  FecUserConfig,
  MIN_ANT_CHANNELS_FW,
  MIN_BLE_CPS_FW,
  ManufacturerInfo,
  ProductInfo,
  decodeAntChannelsFromSettings,
  decodeBleCpsFromSettings,
  isFirmwareAtLeast,
} from './irtProtocol';

import { GearConfig } from '../model/gearEstimator';
import { RideMetadata, cleanRideMetadata, formatRideMetadataSummary } from './rideMetadata';

export interface IrtSettingsBackup {
  schemaVersion: 1;
  exportedAt: string;
  deviceId: number;
  profile: 'fec';
  firmware?: string;
  serialNumber?: number;
  hwRevision?: number;
  modelNumber?: number;
  fec: {
    irtSettings?: FecIrtSettings;
    userConfig?: FecUserConfig;
    powerAdjust?: FecPowerAdjustSettings;
    magCal?: FecMagCal;
  };
  gearConfig?: GearConfig;
  rideMetadata?: RideMetadata;
}

export function buildSettingsBackup(params: {
  deviceId: number;
  productInfo: ProductInfo | null;
  manufacturerInfo: ManufacturerInfo | null;
  fecSettings: FecIrtSettings | null;
  fecUserConfig: FecUserConfig | null;
  fecPowerAdjust: FecPowerAdjustSettings | null;
  fecMagCal?: FecMagCal | null;
  gearConfig?: GearConfig | null;
  rideMetadata?: RideMetadata | null;
}): IrtSettingsBackup {
  const cleanedRideMetadata = cleanRideMetadata(params.rideMetadata);
  return {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    deviceId: params.deviceId,
    profile: 'fec',
    firmware: params.productInfo?.swRevision,
    serialNumber: params.productInfo?.serialNumber,
    hwRevision: params.manufacturerInfo?.hwRevision,
    modelNumber: params.manufacturerInfo?.modelNumber,
    fec: {
      ...(params.fecSettings ? { irtSettings: params.fecSettings } : {}),
      ...(params.fecUserConfig ? { userConfig: params.fecUserConfig } : {}),
      ...(params.fecPowerAdjust ? { powerAdjust: params.fecPowerAdjust } : {}),
      ...(params.fecMagCal ? { magCal: params.fecMagCal } : {}),
    },
    ...(params.gearConfig ? { gearConfig: params.gearConfig } : {}),
    ...(cleanedRideMetadata ? { rideMetadata: cleanedRideMetadata } : {}),
  };
}

export function parseSettingsBackup(jsonText: string): IrtSettingsBackup {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch {
    throw new Error('Backup file is not valid JSON.');
  }

  if (!raw || typeof raw !== 'object') {
    throw new Error('Backup file must contain a JSON object.');
  }

  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== 1) {
    throw new Error(`Unsupported backup schemaVersion: ${String(obj.schemaVersion)}`);
  }
  if (obj.profile !== 'fec') {
    throw new Error(
      `Unsupported backup profile "${String(obj.profile)}": only FE-C backups are supported.`,
    );
  }

  const backup = obj as unknown as IrtSettingsBackup;
  const hasFec =
    backup.fec !== undefined &&
    (backup.fec.irtSettings !== undefined ||
      backup.fec.userConfig !== undefined ||
      backup.fec.powerAdjust !== undefined ||
      backup.fec.magCal !== undefined);

  if (!hasFec) {
    throw new Error('Backup file contains no FE-C calibration settings.');
  }

  return backup;
}

export function formatBackupSummary(backup: IrtSettingsBackup): string {
  const lines: string[] = [
    `Device ID: ${backup.deviceId} (FE-C${backup.firmware ? `, FW ${backup.firmware}` : ''})`,
  ];

  const s = backup.fec.irtSettings;
  if (s) {
    lines.push(`IRT Settings (0xF2): Servo Offset=${s.servoOffset}, Drag=${s.drag}, RR=${s.rr}`);
    if (isFirmwareAtLeast(backup.firmware, MIN_ANT_CHANNELS_FW)) {
      const ch = decodeAntChannelsFromSettings(s.settingsFlags);
      const bleCpsSuffix = isFirmwareAtLeast(backup.firmware, MIN_BLE_CPS_FW)
        ? `, BLE CPS=${decodeBleCpsFromSettings(s.settingsFlags) ? 'On' : 'Off'}`
        : '';
      lines.push(
        `ANT+ Channels: Speed=${ch.bikeSpeedEnabled ? 'On' : 'Off'}, Remote=${ch.remoteCtrlEnabled ? 'On' : 'Off'}${bleCpsSuffix}`,
      );
    }
  }
  const u = backup.fec.userConfig;
  if (u) {
    const wheel = u.wheelSizeMm !== undefined ? `, Wheel=${u.wheelSizeMm} mm` : '';
    lines.push(`User Config (0x37): Rider=${u.userWeightKg} kg, Bike=${u.bikeWeightKg} kg${wheel}`);
  }
  const p = backup.fec.powerAdjust;
  if (p) {
    const pmDesc =
      p.powerMeterId === 0
        ? 'Auto (0)'
        : p.powerMeterId === 0xffff
          ? 'Disabled (65535)'
          : `ID ${p.powerMeterId}`;
    lines.push(
      `Power Adjust (0xF3): PM=${pmDesc}, Adj=${p.adjustSeconds}s, Avg=${p.averageSeconds}s, Smooth=${p.servoSmoothingSteps}, MinSpd=${p.minAdjustSpeedMps}`,
    );
  }
  const m = backup.fec.magCal;
  if (m) {
    const magnetLabel =
      m.magnetType === 'small'
        ? ', magnet=Small (17 mm)'
        : m.magnetType === 'large'
          ? ', magnet=Large (30 mm)'
          : '';
    if (m.uninitialized) {
      lines.push(`Mag Cal (0xF5): Uncalibrated (k_gap=1.000)${magnetLabel}`);
    } else {
      const sign = m.gapOffset > 0 ? '+' : '';
      lines.push(
        `Mag Cal (0xF5): gap_offset=${sign}${m.gapOffset} (k_gap=${m.kGap.toFixed(3)})${magnetLabel}`,
      );
    }
  }

  if (backup.gearConfig && backup.gearConfig.chainrings.length > 0) {
    const rings = backup.gearConfig.chainrings.join('/');
    const cogs =
      backup.gearConfig.cassette.length > 0
        ? `${Math.min(...backup.gearConfig.cassette)}-${Math.max(...backup.gearConfig.cassette)}`
        : '—';
    lines.push(
      `Gearing: ${rings} × ${cogs} (wheel=${backup.gearConfig.wheelCircumferenceMm} mm)`,
    );
  }

  const cleanedMeta = cleanRideMetadata(backup.rideMetadata);
  if (cleanedMeta) {
    lines.push(`Ride Metadata: ${formatRideMetadataSummary(cleanedMeta)}`);
  }

  return lines.join('\n');
}
