import { useState } from 'react';
import {
  PM_SIDEDNESS_OPTIONS,
  PmSidedness,
  RIDE_CONTROLLERS,
  RideControllerType,
  RideMetadata,
  TirePressureUnit,
  formatRideMetadataSummary,
} from '../ant/rideMetadata';
import { ChevronDownIcon, InfoIcon } from './m3/Icons';
import { MdSwitch } from './m3/MdSwitch';

export interface RideMetadataCardProps {
  /** Persisted user-editable metadata */
  savedMetadata: RideMetadata;
  /** Effective metadata merged with live connected roller/PM telemetry */
  effectiveMetadata: RideMetadata;
  onChange: (next: RideMetadata) => void;
  defaultExpanded?: boolean;
}

function parseOptionalNumber(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : undefined;
}

export function RideMetadataCard({
  savedMetadata,
  effectiveMetadata,
  onChange,
  defaultExpanded = false,
}: RideMetadataCardProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  const update = (patch: Partial<RideMetadata>) => {
    onChange({ ...savedMetadata, ...patch });
  };

  const summary = formatRideMetadataSummary(effectiveMetadata);
  const pressureUnit: TirePressureUnit = savedMetadata.tirePressureUnit ?? 'psi';

  return (
    <section className="md-card" aria-label="Ride Metadata">
      <div className="md-card-header" style={{ marginBottom: expanded ? 12 : 0 }}>
        <button
          type="button"
          className="md-scan-card-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          style={{ flex: 1, textAlign: 'left' }}
        >
          <span className="md-card-icon">
            <InfoIcon size={20} />
          </span>
          <div style={{ minWidth: 0 }}>
            <h2 style={{ margin: 0 }}>Ride Metadata</h2>
            {!expanded && (
              <p
                className="md-muted"
                style={{
                  margin: '2px 0 0',
                  fontSize: '0.78rem',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {summary}
              </p>
            )}
          </div>
          <span
            className={`md-scan-chevron ${expanded ? 'expanded' : ''}`}
            style={{ marginLeft: 'auto' }}
            aria-hidden="true"
          >
            <ChevronDownIcon size={18} />
          </span>
        </button>
      </div>

      {expanded && (
        <div className="md-stack" style={{ gap: 14 }}>
          <p className="md-muted" style={{ margin: 0, fontSize: '0.8rem' }}>
            Saved to browser storage, included in settings backups, and written into every JSONL
            session header &amp; metadata update. Connected roller fields auto-fill below.
          </p>

          {/* Bike & Rider */}
          <div className="md-form-grid">
            <div className="md-field-group">
              <label className="md-field-label" htmlFor="rm-bike">
                Bike
              </label>
              <input
                id="rm-bike"
                type="text"
                className="md-input"
                placeholder="e.g. Tarmac SL7"
                value={savedMetadata.bike ?? ''}
                onChange={(e) => update({ bike: e.target.value })}
              />
            </div>

            <div className="md-field-group">
              <label className="md-field-label" htmlFor="rm-tire-model">
                Tire Model
              </label>
              <input
                id="rm-tire-model"
                type="text"
                className="md-input"
                placeholder="e.g. GP5000 28c"
                value={savedMetadata.tireModel ?? ''}
                onChange={(e) => update({ tireModel: e.target.value })}
              />
            </div>

            <div className="md-field-group">
              <label className="md-field-label" htmlFor="rm-tire-pressure">
                Tire Pressure
              </label>
              <div className="md-row" style={{ gap: 6 }}>
                <input
                  id="rm-tire-pressure"
                  type="number"
                  className="md-input"
                  step={pressureUnit === 'bar' ? 0.1 : 1}
                  min={0}
                  max={250}
                  placeholder={pressureUnit === 'bar' ? 'e.g. 5.5' : 'e.g. 80'}
                  value={savedMetadata.tirePressure ?? ''}
                  onChange={(e) => update({ tirePressure: parseOptionalNumber(e.target.value) })}
                  style={{ width: 96 }}
                />
                <div className="md-segmented" role="group" aria-label="Tire pressure unit">
                  {(['psi', 'bar'] as const).map((unit) => (
                    <button
                      key={unit}
                      type="button"
                      className={`md-segmented-btn ${pressureUnit === unit ? 'selected' : ''}`}
                      onClick={() => update({ tirePressureUnit: unit })}
                    >
                      {unit}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="md-field-group">
              <label className="md-field-label" htmlFor="rm-rider-weight">
                Rider Weight (kg)
              </label>
              <input
                id="rm-rider-weight"
                type="number"
                className="md-input"
                min={20}
                max={250}
                step={0.1}
                placeholder={
                  effectiveMetadata.riderWeightKg !== undefined
                    ? `Auto: ${effectiveMetadata.riderWeightKg} kg`
                    : 'e.g. 75'
                }
                value={savedMetadata.riderWeightKg ?? ''}
                onChange={(e) => update({ riderWeightKg: parseOptionalNumber(e.target.value) })}
              />
            </div>
          </div>

          {/* Power Meter */}
          <div className="md-form-grid">
            <div className="md-field-group">
              <label className="md-field-label" htmlFor="rm-pm-model">
                Power Meter Model
              </label>
              <input
                id="rm-pm-model"
                type="text"
                className="md-input"
                placeholder="e.g. Quarq DZero / Assioma Duo"
                value={savedMetadata.pmModel ?? ''}
                onChange={(e) => update({ pmModel: e.target.value })}
              />
            </div>

            <div className="md-field-group">
              <label className="md-field-label" htmlFor="rm-pm-ant-id">
                PM ANT+ ID
              </label>
              <input
                id="rm-pm-ant-id"
                type="number"
                className="md-input"
                min={0}
                max={65535}
                step={1}
                placeholder={
                  effectiveMetadata.pmAntId !== undefined
                    ? `Auto: ${effectiveMetadata.pmAntId}`
                    : 'Auto when connected'
                }
                value={savedMetadata.pmAntId ?? ''}
                onChange={(e) => update({ pmAntId: parseOptionalNumber(e.target.value) })}
              />
            </div>

            <div className="md-field-group">
              <label className="md-field-label" htmlFor="rm-pm-fw">
                PM Firmware
              </label>
              <input
                id="rm-pm-fw"
                type="text"
                className="md-input"
                placeholder="e.g. v2.0.5"
                value={savedMetadata.pmFirmware ?? ''}
                onChange={(e) => update({ pmFirmware: e.target.value })}
              />
            </div>

            <div className="md-field-group">
              <label className="md-field-label" htmlFor="rm-pm-sidedness">
                PM Sidedness
              </label>
              <select
                id="rm-pm-sidedness"
                className="md-input"
                value={savedMetadata.pmSidedness ?? 'unknown'}
                onChange={(e) => update({ pmSidedness: e.target.value as PmSidedness })}
              >
                {PM_SIDEDNESS_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Environment & Controller */}
          <div className="md-form-grid">
            <div className="md-field-group">
              <label className="md-field-label" htmlFor="rm-room-temp">
                Room Temp (°C)
              </label>
              <input
                id="rm-room-temp"
                type="number"
                className="md-input"
                min={-20}
                max={60}
                step={0.5}
                placeholder="e.g. 20"
                value={savedMetadata.roomTempC ?? ''}
                onChange={(e) => update({ roomTempC: parseOptionalNumber(e.target.value) })}
              />
            </div>

            <div className="md-field-group">
              <label className="md-field-label" htmlFor="rm-drum-temp">
                Start Drum Temp (°C)
              </label>
              <input
                id="rm-drum-temp"
                type="number"
                className="md-input"
                min={-20}
                max={127}
                step={0.5}
                placeholder={
                  effectiveMetadata.rideStartDrumTempC !== undefined
                    ? `Auto: ${effectiveMetadata.rideStartDrumTempC} °C`
                    : 'Auto from 0xF1'
                }
                value={savedMetadata.rideStartDrumTempC ?? ''}
                onChange={(e) =>
                  update({ rideStartDrumTempC: parseOptionalNumber(e.target.value) })
                }
              />
            </div>

            <div className="md-field-group">
              <label className="md-field-label" htmlFor="rm-controller">
                Controller
              </label>
              <select
                id="rm-controller"
                className="md-input"
                value={savedMetadata.controller ?? 'PWA workout'}
                onChange={(e) => update({ controller: e.target.value as RideControllerType })}
              >
                {RIDE_CONTROLLERS.map((ctrl) => (
                  <option key={ctrl} value={ctrl}>
                    {ctrl}
                  </option>
                ))}
              </select>
            </div>

            <div className="md-field-group" style={{ justifyContent: 'center' }}>
              <MdSwitch
                checked={Boolean(savedMetadata.pmZeroOffsetDone)}
                label="PM zero-offset done"
                onChange={(checked) => update({ pmZeroOffsetDone: checked })}
              />
            </div>
          </div>

          {/* Live Auto-Filled Roller Context */}
          <div
            className="md-row"
            style={{
              flexWrap: 'wrap',
              gap: 6,
              paddingTop: 10,
              borderTop: '1px solid var(--md-sys-color-outline-variant)',
            }}
            aria-label="Auto-filled roller telemetry metadata"
          >
            <span className="md-muted" style={{ fontSize: '0.76rem', marginRight: 4 }}>
              Auto-filled from roller:
            </span>
            <span className="md-chip sm mono">
              FW {effectiveMetadata.rollerFirmware ?? '—'}
            </span>
            <span className="md-chip sm">
              Magnet{' '}
              {effectiveMetadata.magnetType === 'small'
                ? 'Small (17 mm)'
                : effectiveMetadata.magnetType === 'large'
                  ? 'Large (30 mm)'
                  : '—'}
            </span>
            <span className="md-chip sm mono">
              Offset {effectiveMetadata.servoOffset ?? '—'}
            </span>
            <span className="md-chip sm mono">
              k_gap{' '}
              {effectiveMetadata.kGap !== undefined ? effectiveMetadata.kGap.toFixed(3) : '—'}
            </span>
            <span className="md-chip sm mono">
              Adj/Avg/Sm{' '}
              {effectiveMetadata.powerAdjustSeconds ?? '—'}/
              {effectiveMetadata.powerAverageSeconds ?? '—'}/
              {effectiveMetadata.smoothingSteps ?? '—'}
            </span>
            {effectiveMetadata.spinDownResult && (
              <span className="md-chip sm ok">
                Spin-down: {effectiveMetadata.spinDownResult}
              </span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
