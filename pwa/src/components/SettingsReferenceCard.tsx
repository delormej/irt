import { useEffect, useState } from 'react';
import { InfoIcon } from './m3/Icons';

export type SettingSource = 'calibration' | 'manual';

export interface SettingReferenceEntry {
  id: string;
  name: string;
  whereFound: string;
  source: SettingSource;
  sourceDetail: string;
  defaultUnit: string;
  description: string;
}

export const SETTINGS_REFERENCE: SettingReferenceEntry[] = [
  {
    id: 'ca_drag',
    name: 'Drag',
    whereFound: 'FE-C IRT Settings (0xF2)',
    source: 'calibration',
    sourceDetail: 'Measured by calibration (can be edited manually)',
    defaultUnit: '0.015728 (default)',
    description:
      'Accounts for air windage and bearing drag of the spinning drums and wheel. Mostly affects resistance at higher speeds (20+ mph).',
  },
  {
    id: 'ca_rr',
    name: 'Rolling Resistance (RR)',
    whereFound: 'FE-C IRT Settings (0xF2)',
    source: 'calibration',
    sourceDetail: 'Measured by coastdown calibration (can be edited manually)',
    defaultUnit: '15.018 N (default)',
    description:
      'Constant tire-on-roller and bearing friction force (in Newtons) with the magnet off, multiplied by speed to calculate base resistance.',
  },
  {
    id: 'servo_offset',
    name: 'Servo Offset',
    whereFound: 'FE-C IRT Settings (0xF2)',
    source: 'manual',
    sourceDetail: 'Set manually at factory or when servicing the servo',
    defaultUnit: '-200–500 (whole number, -1 reserved, default 0)',
    description:
      'Fine-tunes the mechanical starting position of the magnet arm so that servo commands align accurately with the magnet travel range. Negative offsets require FW >= 2.1.5; value -1 is reserved as the omit/uninitialized sentinel. Values below -101 clip at the 699 µs PWM floor at maximum resistance.',
  },
  {
    id: 'gap_offset',
    name: 'Magnet Gap Offset',
    whereFound: 'FE-C Magnet Cal (Read 0xF5 / Write 0xF0:0x67:0x20)',
    source: 'calibration',
    sourceDetail: 'Measured by magnet calibration or factory setup',
    defaultUnit: '0 = 100% strength (0.1% per step; -500..+1000, -1 reserved)',
    description:
      'Scales total magnet resistance up or down to account for small differences in the physical gap between the magnet and the aluminum drum. Each 1-unit step changes strength by 0.1%. Value -1 (0xFFFF) is reserved as the erased-flash uninitialized sentinel (treated as 1.000 nominal).',
  },
  {
    id: 'magnet_type',
    name: 'Magnet Type',
    whereFound: 'FE-C Magnet Cal (Read 0xF5 Byte 7 / Write 0xF0:0x67:0x21)',
    source: 'manual',
    sourceDetail: 'Set manually to match physical magnet hardware (persists to flash)',
    defaultUnit: '0x00 = Large (30 mm), 0x01 = Small (17×10 mm), 0xFF = legacy / unknown',
    description:
      'Selects the active eddy-current magnet lookup table and thermal peak speed (v_pk0): LARGE_30MM uses 800..1600 (v_pk0 = 7.195 m/s, Mag-ON hint 1140 ms); SMALL_17MM uses the Phase 13B/13C + 2026-12-29 refit 33-point curve over 800..1600 (v_pk0 = 9.790 m/s, Mag-ON hint 1670 ms, zero inner-rim droop to 800). v_pk0 (7.195 m/s large / 9.790 m/s small) is a compile-time firmware ROM constant coupled to the active LUT (not stored in flash or sent on Page 0xF5). Switching magnet type leaves saved servo_positions_t levels untouched; factory levels [2000, 1300, 1200, 1100, 1000, 900, 800] span 11%–100% of small-magnet peak braking cleanly.',
  },
  {
    id: 'ant_channels',
    name: 'ANT+ Auxiliary Channels',
    whereFound: 'FE-C IRT Settings (Read 0xF2 Byte 7 / Write 0xF0:0x67:0x22)',
    source: 'manual',
    sourceDetail: 'Set manually to enable or disable optional ANT+ channels (persists to flash)',
    defaultUnit: 'Bit 0 (0x01) = Bike Speed Ch 3, Bit 1 (0x02) = Remote Ch 2 (default both On)',
    description:
      'Independently enables or disables ANT+ Bike Speed Broadcast (Ch 3, period 8118 = 247.7 ms, settings bit 6 / 0x40) and ANT+ Handlebar Remote (Ch 2, period 8192 = 250 ms, settings bit 2 / 0x04). Requires FW >= 2.5.0. Disabling Bike Speed removes the 27.43 s beat against FE-C and reduces battery draw; disabling Remote reduces idle radio wakeups for o-synce ANT+ remotes. ANT+ FE-C (Ch 4) remains always on as the primary config, DFU, and recovery channel.',
  },
  {
    id: 'ble_cps',
    name: 'BLE Cycling Power Service (0x1818)',
    whereFound: 'FE-C IRT Settings (Read 0xF2 Byte 7 / Write 0xF0:0x67:0x23)',
    source: 'manual',
    sourceDetail: 'Set manually to expose or hide legacy BLE CPS power-meter profile (persists to flash)',
    defaultUnit: '0x00 = Off (default, FTMS-only), 0x01 = On (expose 0x1818 alongside FTMS)',
    description:
      'Controls whether the roller exposes the legacy BLE Cycling Power Service (0x1818, settings bit 1 / 0x02). Requires FW >= 2.7.0. Default Off keeps BLE advertisements FTMS-only (0x1826) for cleaner, faster discovery in Zwift, TrainerRoad, and Rouvy. Enable only for legacy BLE-only watches or head units that do not speak FTMS. Advertising updates immediately; full GATT removal after switching Off completes on next sleep/reboot.',
  },
  {
    id: 'ant_erg_diag',
    name: 'ANT+ FE-C ERG Diagnostics Broadcast (0xF6 / 0xF7)',
    whereFound: 'FE-C IRT Settings (Read 0xF2 Byte 7 Bit 5 / Write 0xF0:0x67:0x26)',
    source: 'manual',
    sourceDetail: 'Opt-in toggle for ANT+ FE-C 0xF6/0xF7 broadcast (persists to flash, immediate)',
    defaultUnit: 'Bit 5 (0x20 / 32): 0x00 = Off (default), 0x01 = On',
    description:
      'Opts into broadcasting Phase 20.2 ERG diagnostic pages 0xF6 (model steady watts, PM average, PM offset, update gate flags, sequence) and 0xF7 (target servo, drum ΔT, adjust speed, ERG path, power limit, standing freeze) over ANT+ FE-C in the shared Page 17 slot. Takes effect immediately with no reboot required. BLE Admin (e8990001) notifies 0xF6/0xF7 automatically at 1 Hz and on each adjust.',
  },
  {
    id: 'user_bike_weight',
    name: 'Rider & Bike Weight',
    whereFound: 'FE-C User Config (0x37)',
    source: 'manual',
    sourceDetail: 'Entered manually (or sent by apps like Zwift)',
    defaultUnit: 'kg or lbs (converted automatically)',
    description:
      'Your combined rider and bike weight (enter in kg or lbs; the app converts automatically). Used in course-simulation mode (hill grades and wind) to calculate realistic climbing and momentum resistance.',
  },
  {
    id: 'wheel_size_mm',
    name: 'Wheel Size',
    whereFound: 'FE-C User Config (0x37)',
    source: 'manual',
    sourceDetail: 'Entered manually',
    defaultUnit: 'Millimeters (700×25c ≈ 2105 mm)',
    description:
      'Your rear wheel outer circumference in millimeters (one full tire revolution). Used to report accurate speed and distance to cycling apps and computers. Typical 700c road values: 700×23c ≈ 2096 mm, 700×25c ≈ 2105 mm, 700×28c ≈ 2136 mm, 700×32c ≈ 2155 mm.',
  },
  {
    id: 'power_meter_ant_id',
    name: 'Power Meter ANT+ ID',
    whereFound: 'Power Meter Pairing (0xF3)',
    source: 'manual',
    sourceDetail: 'Entered manually',
    defaultUnit: '0 = Auto-pair, 65535 = Off',
    description:
      'Lets the rollers connect directly to your bike’s power meter so target-power workouts (ERG) and hill simulations match your real power meter.',
  },
  {
    id: 'power_adjust_seconds',
    name: 'Adjust Interval',
    whereFound: 'Power Meter Pairing (0xF3)',
    source: 'manual',
    sourceDetail: 'Set manually (whole seconds)',
    defaultUnit: '3 seconds (whole numbers)',
    description:
      'How often the magnet moves to chase your target power or course grade (e.g., 1 = checks every second, 3 = every 3 seconds). Applies in target-power and simulation modes.',
  },
  {
    id: 'power_average_seconds',
    name: 'Average Window',
    whereFound: 'Power Meter Pairing (0xF3)',
    source: 'manual',
    sourceDetail: 'Set manually (whole seconds)',
    defaultUnit: '1–4 s (default 3 s)',
    description:
      'How many seconds of speed and power history are smoothed together before adjusting resistance. Keeps normal pedal-stroke pulses from making the magnet hunt (4 uses the full ~4-second memory buffer).',
  },
  {
    id: 'servo_smoothing_steps',
    name: 'Servo Smoothing',
    whereFound: 'Power Meter Pairing (0xF3)',
    source: 'manual',
    sourceDetail: 'Set manually (0 = off)',
    defaultUnit: '0–20 (default 4)',
    description:
      'Controls how smoothly the magnet moves when increasing resistance. Set 0 for instant moves (smoothing off), or 1–20 for ramped moves where 1–4 feels smooth and higher values toward 20 feel abrupt (reducing target power always stays fast).',
  },
  {
    id: 'min_adjust_speed_mps',
    name: 'Minimum Adjust Speed',
    whereFound: 'Power Meter Pairing (0xF3)',
    source: 'manual',
    sourceDetail: 'Set manually',
    defaultUnit: '14.4 kph / 8.9 mph (40 × 0.1 m/s)',
    description:
      'Safety cutoff speed (stored in tenths of a meter per second on the roller, entered in kph or mph). Below this speed in target-power or simulation mode, the magnet backs all the way off so the rollers do not stall.',
  },
  {
    id: 'persist_flash',
    name: 'Persist to Flash',
    whereFound: 'Settings Toggle (this app)',
    source: 'manual',
    sourceDetail: 'Chosen when saving settings',
    defaultUnit: 'On / Off',
    description:
      'When turned on, any changes you write are saved permanently in the trainer’s memory. When off, changes last only until the rollers power off.',
  },
];

type FilterMode = 'all' | SettingSource;

interface SettingsReferenceModalProps {
  open: boolean;
  onClose: () => void;
}

export function SettingsReferenceModal({ open, onClose }: SettingsReferenceModalProps) {
  const [filter, setFilter] = useState<FilterMode>('all');

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  const visibleRows =
    filter === 'all'
      ? SETTINGS_REFERENCE
      : SETTINGS_REFERENCE.filter((row) => row.source === filter);

  const calCount = SETTINGS_REFERENCE.filter((r) => r.source === 'calibration').length;
  const manCount = SETTINGS_REFERENCE.filter((r) => r.source === 'manual').length;

  return (
    <div
      className="md-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        className="md-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-ref-title"
      >
        <div className="md-modal-header">
          <div className="md-card-title-group">
            <span className="md-card-icon">
              <InfoIcon size={22} />
            </span>
            <h2 id="settings-ref-title">Settings Reference</h2>
          </div>
          <button type="button" className="md-btn md-btn-tonal sm" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="md-modal-filters">
          <button
            type="button"
            className={`md-filter-chip ${filter === 'all' ? 'selected' : ''}`}
            onClick={() => setFilter('all')}
          >
            All ({SETTINGS_REFERENCE.length})
          </button>
          <button
            type="button"
            className={`md-filter-chip ${filter === 'calibration' ? 'selected' : ''}`}
            onClick={() => setFilter('calibration')}
          >
            Calibration ({calCount})
          </button>
          <button
            type="button"
            className={`md-filter-chip ${filter === 'manual' ? 'selected' : ''}`}
            onClick={() => setFilter('manual')}
          >
            Manual ({manCount})
          </button>
        </div>

        <div className="md-modal-body">
          {/* Desktop table view */}
          <div className="md-table-wrap md-ref-desktop">
            <table className="md-table">
              <thead>
                <tr>
                  <th>Setting</th>
                  <th>Set By</th>
                  <th>Default / Units</th>
                  <th>What It Does</th>
                </tr>
              </thead>
              <tbody>
                {visibleRows.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <strong>{row.name}</strong>
                      <div className="md-table-sub md-mono">{row.whereFound}</div>
                    </td>
                    <td>
                      <span
                        className={`md-chip ${row.source === 'calibration' ? 'tertiary' : 'primary'}`}
                        title={row.sourceDetail}
                      >
                        {row.source === 'calibration' ? 'Calibration' : 'Manual'}
                      </span>
                      <div className="md-table-sub">{row.sourceDetail}</div>
                    </td>
                    <td className="md-mono">{row.defaultUnit}</td>
                    <td>{row.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile card list view (zero horizontal scroll) */}
          <div className="md-ref-mobile">
            {visibleRows.map((row) => (
              <article className="md-ref-card" key={row.id}>
                <div className="md-ref-card-top">
                  <strong>{row.name}</strong>
                  <span
                    className={`md-chip ${row.source === 'calibration' ? 'tertiary' : 'primary'}`}
                  >
                    {row.source === 'calibration' ? 'Calibration' : 'Manual'}
                  </span>
                </div>
                <div className="md-ref-card-meta">
                  <span>{row.whereFound}</span>
                  <span>Default: {row.defaultUnit}</span>
                </div>
                <p className="md-ref-card-desc">{row.description}</p>
              </article>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
