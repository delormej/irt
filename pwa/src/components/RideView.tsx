import { useState } from 'react';
import {
  BikePowerTelemetry,
  IrtExtraInfo,
  RESISTANCE_MODE_LABELS,
  SERVO_LIMITS,
  TrainerMode,
  TrainerTelemetry,
} from '../ant/irtProtocol';
import {
  validateCrr,
  validateDraftingFactor,
  validateWindCoeff,
  validateWindSpeed,
} from '../ant/settingsValidation';
import { displaySpeedToMps, KPH_PER_MPS, SpeedUnit } from '../ant/speedUnits';
import {
  ActiveDevice,
  DeviceConnectionState,
  RideSample,
  RideStats,
} from '../hooks/useAntDevice';
import { LiveRideChart } from './LiveRideChart';
import { BikeIcon, CheckIcon, ReplayIcon, SpeedIcon, SunIcon, TuneIcon } from './m3/Icons';

const MPS_TO_MPH = 2.23693629;
const METERS_TO_MILES = 0.000621371;

function formatElapsed(totalSeconds: number): string {
  const sec = Math.floor(totalSeconds);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function resolveRideCadence(params: {
  telemetry: TrainerTelemetry;
  powerMeterTelemetry?: BikePowerTelemetry | null;
  powerMeterConnectionState?: DeviceConnectionState;
}): { cadenceRpm: number | null; source: 'pm' | 'roller' | null } {
  const pmCadence =
    params.powerMeterConnectionState === 'connected'
      ? params.powerMeterTelemetry?.cadenceRpm
      : undefined;
  if (pmCadence !== undefined) {
    return { cadenceRpm: pmCadence, source: 'pm' };
  }
  if (params.telemetry.cadenceRpm !== undefined) {
    return { cadenceRpm: params.telemetry.cadenceRpm, source: 'roller' };
  }
  return { cadenceRpm: null, source: null };
}

interface RideViewProps {
  activeDevice: ActiveDevice | null;
  connectionState?: DeviceConnectionState;
  powerMeterDevice?: ActiveDevice | null;
  powerMeterConnectionState?: DeviceConnectionState;
  powerMeterTelemetry?: BikePowerTelemetry | null;
  busy: boolean;
  screenAwake?: boolean;
  extraInfo: IrtExtraInfo | null;
  telemetry: TrainerTelemetry;
  rideSamples: RideSample[];
  rideStats: RideStats;
  trainerMode: TrainerMode | null;
  ergWatts: number;
  gradePct: number;
  basicPct: number;
  speedUnit?: SpeedUnit;
  crrInput?: string;
  windCoeffInput?: string;
  windSpeedInput?: string;
  draftingInput?: string;
  windSupported?: boolean;
  calibrationActive?: boolean;
  onErgWattsChange: (watts: number) => void;
  onGradePctChange: (grade: number) => void;
  onBasicPctChange: (pct: number) => void;
  onCrrInputChange?: (crr: string) => void;
  onWindCoeffInputChange?: (coeff: string) => void;
  onWindSpeedInputChange?: (speed: string) => void;
  onDraftingInputChange?: (draft: string) => void;
  onResetRide: () => void;
  onSetTargetPower: (watts: number) => Promise<void>;
  onSetTrackResistance: (gradePct: number, crr?: number) => Promise<void>;
  onSetSimulation?: (opts: {
    gradePct: number;
    crr?: number;
    windCoeffKgPerM?: number;
    windSpeedKmh?: number;
    draftingFactor?: number;
  }) => Promise<void>;
  onSetBasicResistance: (pct: number) => Promise<void>;
  onMoveServo: (pos: number) => Promise<void>;
}

export function RideView({
  activeDevice,
  connectionState = 'disconnected',
  powerMeterDevice = null,
  powerMeterConnectionState = 'disconnected',
  powerMeterTelemetry = null,
  busy,
  screenAwake = false,
  extraInfo,
  telemetry,
  rideSamples,
  rideStats,
  trainerMode,
  ergWatts,
  gradePct,
  basicPct,
  speedUnit = 'mph',
  crrInput = '0.0040',
  windCoeffInput = '0.51',
  windSpeedInput = '0',
  draftingInput = '1.00',
  windSupported = false,
  calibrationActive = false,
  onErgWattsChange,
  onGradePctChange,
  onBasicPctChange,
  onCrrInputChange,
  onWindCoeffInputChange,
  onWindSpeedInputChange,
  onDraftingInputChange,
  onResetRide,
  onSetTargetPower,
  onSetTrackResistance,
  onSetSimulation,
  onSetBasicResistance,
  onMoveServo,
}: RideViewProps) {
  const [avgWindow, setAvgWindow] = useState<3 | 10 | 30>(3);
  const [showSpeed, setShowSpeed] = useState(true);
  const [showServo, setShowServo] = useState(true);

  const speedMph = telemetry.speedMps !== undefined ? telemetry.speedMps * MPS_TO_MPH : null;
  const speedKph = telemetry.speedMps !== undefined ? telemetry.speedMps * 3.6 : null;
  const distMiles = rideStats.distanceMeters * METERS_TO_MILES;
  const cadence = resolveRideCadence({
    telemetry,
    powerMeterTelemetry,
    powerMeterConnectionState,
  });
  const cadenceSub =
    cadence.source === 'pm'
      ? extraInfo?.powerMeterConnected
        ? 'PM: Connected'
        : 'App PM · Roller PM: Off'
      : powerMeterConnectionState === 'connected' && !extraInfo?.powerMeterConnected
        ? 'Roller PM: Off'
        : `PM: ${extraInfo?.powerMeterConnected ? 'Connected' : 'Off'}`;
  const avgPower =
    avgWindow === 3
      ? rideStats.powerAvg3s
      : avgWindow === 10
        ? rideStats.powerAvg10s
        : rideStats.powerAvg30s;

  const controlsDisabled = !activeDevice || busy || calibrationActive;
  const crrErr = validateCrr(crrInput);
  const windCoeffErr = windSupported ? validateWindCoeff(windCoeffInput) : null;
  const windSpeedErr = windSupported ? validateWindSpeed(windSpeedInput, speedUnit) : null;
  const draftingErr = windSupported ? validateDraftingFactor(draftingInput) : null;
  const simValid = !crrErr && !windCoeffErr && !windSpeedErr && !draftingErr;

  const parsedCrr = crrErr === null ? Number(crrInput) : 0.004;
  const handleApplySimulation = () => {
    if (!onSetSimulation) {
      void onSetTrackResistance(gradePct, parsedCrr);
      return;
    }
    const windSpeedKmh = windSupported
      ? Math.round(displaySpeedToMps(Number(windSpeedInput), speedUnit) * KPH_PER_MPS)
      : undefined;
    void onSetSimulation({
      gradePct,
      crr: parsedCrr,
      ...(windSupported
        ? {
            windCoeffKgPerM: Number(windCoeffInput),
            windSpeedKmh,
            draftingFactor: Number(draftingInput),
          }
        : {}),
    });
  };

  return (
    <div className="md-stack">
      {/* Hero Ride Metrics */}
      <section className="md-card">
        <div className="md-card-header">
          <div className="md-card-title-group">
            <span className="md-card-icon">
              <BikeIcon size={22} />
            </span>
            <h2>Live Ride Telemetry</h2>
            {connectionState === 'searching' && <span className="md-chip warn sm">Searching…</span>}
            {connectionState === 'lost' && <span className="md-chip danger sm">No signal</span>}
            {screenAwake && (
              <span
                className="md-wake-badge"
                title="Screen awake"
                aria-label="Screen awake"
                role="img"
              >
                <SunIcon size={14} />
              </span>
            )}
          </div>

          <div className="md-ride-header-controls">
            <div className="md-segmented" role="group" aria-label="Power average window">
              {([3, 10, 30] as const).map((sec) => {
                const selected = avgWindow === sec;
                return (
                  <button
                    key={sec}
                    type="button"
                    className={`md-segmented-btn ${selected ? 'selected' : ''}`}
                    onClick={() => setAvgWindow(sec)}
                  >
                    {selected && <CheckIcon size={14} />}
                    {sec}s
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              className="md-btn md-btn-outlined sm"
              onClick={onResetRide}
              aria-label="Reset ride"
              title="Reset ride stats and chart"
            >
              <ReplayIcon size={15} />
              Reset
            </button>
          </div>
        </div>

        <div className="md-ride-metrics">
          <div className="md-metric hero-card">
            <div className="md-metric-label">{powerMeterDevice ? 'Roller Power' : 'Power'}</div>
            <div className="md-metric-value hero">
              {telemetry.instantPowerW !== undefined ? `${telemetry.instantPowerW}` : '—'}
              <span className="md-unit"> W</span>
            </div>
            <div className="md-metric-sub">Max {rideStats.maxPowerW} W</div>
          </div>

          {powerMeterDevice && (
            <div className="md-metric pm-card">
              <div className="md-metric-label">
                Power Meter (ID {powerMeterDevice.deviceId || 'Any'})
              </div>
              <div className="md-metric-value hero">
                {powerMeterTelemetry?.instantPowerW !== undefined
                  ? `${powerMeterTelemetry.instantPowerW}`
                  : '—'}
                <span className="md-unit"> W</span>
              </div>
              <div className="md-metric-sub">
                {powerMeterConnectionState === 'connected' &&
                powerMeterTelemetry?.instantPowerW !== undefined &&
                telemetry.instantPowerW !== undefined
                  ? `Δ ${powerMeterTelemetry.instantPowerW - telemetry.instantPowerW >= 0 ? '+' : ''}${powerMeterTelemetry.instantPowerW - telemetry.instantPowerW} W vs Roller`
                  : powerMeterConnectionState === 'searching'
                    ? 'Searching…'
                    : powerMeterConnectionState === 'lost'
                      ? 'No signal'
                      : 'Waiting for data'}
              </div>
            </div>
          )}

          <div className="md-metric">
            <div className="md-metric-label">{avgWindow}s Avg Power</div>
            <div className="md-metric-value tone-primary">
              {avgPower}
              <span className="md-unit"> W</span>
            </div>
            <div className="md-metric-sub">Target: {extraInfo ? extraInfo.target : '—'}</div>
          </div>

          <div className="md-metric">
            <div className="md-metric-label">Speed</div>
            <div className="md-metric-value tone-success">
              {speedMph !== null ? speedMph.toFixed(1) : '—'}
              <span className="md-unit"> mph</span>
            </div>
            <div className="md-metric-sub">
              {speedKph !== null ? `${speedKph.toFixed(1)} km/h` : '—'}
            </div>
          </div>

          <div className="md-metric">
            <div className="md-metric-label">Cadence</div>
            <div className="md-metric-value">
              {cadence.cadenceRpm !== null ? cadence.cadenceRpm : '—'}
              <span className="md-unit"> rpm</span>
            </div>
            <div className="md-metric-sub">{cadenceSub}</div>
          </div>

          <div className="md-metric">
            <div className="md-metric-label">Elapsed Time</div>
            <div className="md-metric-value">{formatElapsed(rideStats.elapsedSeconds)}</div>
            <div className="md-metric-sub">
              Dist: {distMiles.toFixed(2)} mi ({(rideStats.distanceMeters / 1000).toFixed(2)} km)
            </div>
          </div>

          <div className="md-metric">
            <div className="md-metric-label">Servo / Mode</div>
            <div className="md-metric-value tone-warning">
              {extraInfo ? extraInfo.servoPosition : '—'}
            </div>
            <div className="md-metric-sub">
              {extraInfo
                ? `${RESISTANCE_MODE_LABELS[extraInfo.resistanceMode] ?? extraInfo.resistanceMode} · ${extraInfo.temperature}°C`
                : '—'}
              {telemetry.resistancePct !== undefined ? ` · ${telemetry.resistancePct}%` : ''}
            </div>
          </div>
        </div>
      </section>

      {/* Live Chart */}
      <section className="md-card">
        <div className="md-card-header">
          <div className="md-card-title-group">
            <span className="md-card-icon">
              <SpeedIcon size={22} />
            </span>
            <h2>Realtime Chart (5 min window)</h2>
          </div>

          <div className="md-row">
            <span className="md-chip primary">● Power (W)</span>
            <button
              type="button"
              className={`md-filter-chip ${showSpeed ? 'selected' : ''}`}
              aria-pressed={showSpeed}
              onClick={() => setShowSpeed((prev) => !prev)}
            >
              {showSpeed && <CheckIcon size={16} />}
              Speed (mph)
            </button>
            <button
              type="button"
              className={`md-filter-chip ${showServo ? 'selected' : ''}`}
              aria-pressed={showServo}
              onClick={() => setShowServo((prev) => !prev)}
            >
              {showServo && <CheckIcon size={16} />}
              Servo
            </button>
          </div>
        </div>

        <LiveRideChart samples={rideSamples} showSpeed={showSpeed} showServo={showServo} />
      </section>

      {/* Quick In-Ride Resistance Controls */}
      <section className="md-card">
        <div className="md-card-header">
          <div className="md-card-title-group">
            <span className="md-card-icon">
              <TuneIcon size={22} />
            </span>
            <h2>Quick Resistance Controls</h2>
          </div>
          <span className="md-muted">
            {calibrationActive
              ? 'Disabled during active spin-down calibration'
              : 'FE-C active (ERG / Simulation / Basic / Servo)'}
          </span>
        </div>

        <div className="md-form-grid">
          <div className="md-field-group">
                <label className="md-field-label">
                  ERG Target Power (Watts){trainerMode === 'erg' ? ' · Active' : ''}
                </label>
                <div className="md-row">
                  <button
                    type="button"
                    className="md-btn md-btn-tonal sm"
                    disabled={controlsDisabled}
                    onClick={() => {
                      const next = Math.max(0, ergWatts - 10);
                      onErgWattsChange(next);
                      void onSetTargetPower(next);
                    }}
                  >
                    −10W
                  </button>
                  <input
                    type="number"
                    className="md-input"
                    min={0}
                    max={2000}
                    step={5}
                    value={ergWatts}
                    onChange={(e) => onErgWattsChange(Number(e.target.value))}
                    style={{ width: 96 }}
                  />
                  <button
                    type="button"
                    className="md-btn md-btn-tonal sm"
                    disabled={controlsDisabled}
                    onClick={() => {
                      const next = Math.min(2000, ergWatts + 10);
                      onErgWattsChange(next);
                      void onSetTargetPower(next);
                    }}
                  >
                    +10W
                  </button>
                  <button
                    type="button"
                    className={`md-btn sm ${
                      trainerMode === 'erg' ? 'md-btn-filled' : 'md-btn-outlined'
                    }`}
                    disabled={controlsDisabled}
                    onClick={() => void onSetTargetPower(ergWatts)}
                  >
                    Set ERG
                  </button>
                </div>
              </div>

              <div className="md-field-group">
                <label className="md-field-label">
                  Simulation{trainerMode === 'simulation' ? ' · Active' : ''}
                </label>
                <div className="md-row">
                  <button
                    type="button"
                    className="md-btn md-btn-tonal sm"
                    disabled={controlsDisabled}
                    onClick={() => {
                      const next = Number((gradePct - 1).toFixed(1));
                      onGradePctChange(next);
                      void onSetTrackResistance(next, parsedCrr);
                    }}
                  >
                    −1%
                  </button>
                  <input
                    type="number"
                    className="md-input"
                    min={-20}
                    max={25}
                    step={0.5}
                    value={gradePct}
                    onChange={(e) => onGradePctChange(Number(e.target.value))}
                    style={{ width: 92 }}
                  />
                  <button
                    type="button"
                    className="md-btn md-btn-tonal sm"
                    disabled={controlsDisabled}
                    onClick={() => {
                      const next = Number((gradePct + 1).toFixed(1));
                      onGradePctChange(next);
                      void onSetTrackResistance(next, parsedCrr);
                    }}
                  >
                    +1%
                  </button>
                  <button
                    type="button"
                    className={`md-btn sm ${
                      trainerMode === 'simulation' ? 'md-btn-filled' : 'md-btn-outlined'
                    }`}
                    disabled={controlsDisabled || crrErr !== null}
                    onClick={() => void onSetTrackResistance(gradePct, parsedCrr)}
                  >
                    Set
                  </button>
                </div>

                <details style={{ marginTop: 8 }}>
                  <summary
                    className="md-muted"
                    style={{ cursor: 'pointer', fontSize: '0.82rem', fontWeight: 600 }}
                  >
                    Road &amp; Wind
                  </summary>
                  <div className="md-stack" style={{ gap: 8, marginTop: 8 }}>
                    <div className="md-row" style={{ flexWrap: 'wrap', gap: 8 }}>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: '0.75rem' }}>
                        <span className="md-muted">Crr</span>
                        <input
                          type="number"
                          className={`md-input ${crrErr ? 'invalid' : ''}`}
                          min={0}
                          max={0.0127}
                          step={0.0005}
                          value={crrInput}
                          onChange={(e) => onCrrInputChange?.(e.target.value)}
                          style={{ width: 92 }}
                        />
                      </label>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: '0.75rem' }}>
                        <span className="md-muted">Wind ({speedUnit})</span>
                        <input
                          type="number"
                          className={`md-input ${windSpeedErr ? 'invalid' : ''}`}
                          step={1}
                          disabled={!windSupported}
                          value={windSpeedInput}
                          onChange={(e) => onWindSpeedInputChange?.(e.target.value)}
                          style={{ width: 84 }}
                        />
                      </label>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: '0.75rem' }}>
                        <span className="md-muted">Wind Coeff</span>
                        <input
                          type="number"
                          className={`md-input ${windCoeffErr ? 'invalid' : ''}`}
                          min={0}
                          max={1.86}
                          step={0.01}
                          disabled={!windSupported}
                          value={windCoeffInput}
                          onChange={(e) => onWindCoeffInputChange?.(e.target.value)}
                          style={{ width: 84 }}
                        />
                      </label>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: '0.75rem' }}>
                        <span className="md-muted">Drafting</span>
                        <input
                          type="number"
                          className={`md-input ${draftingErr ? 'invalid' : ''}`}
                          min={0}
                          max={1}
                          step={0.05}
                          disabled={!windSupported}
                          value={draftingInput}
                          onChange={(e) => onDraftingInputChange?.(e.target.value)}
                          style={{ width: 80 }}
                        />
                      </label>
                    </div>
                    {!windSupported && (
                      <span className="md-muted" style={{ fontSize: '0.75rem' }}>
                        Wind Resistance (0x32) requires FW &gt;= 2.1.5
                      </span>
                    )}
                    {(crrErr || windCoeffErr || windSpeedErr || draftingErr) && (
                      <span className="md-field-error">
                        {crrErr || windCoeffErr || windSpeedErr || draftingErr}
                      </span>
                    )}
                    <div className="md-row">
                      <button
                        type="button"
                        className="md-btn md-btn-tonal sm"
                        disabled={controlsDisabled || !simValid}
                        onClick={handleApplySimulation}
                      >
                        Apply
                      </button>
                    </div>
                  </div>
                </details>
              </div>

              <div className="md-field-group">
                <label className="md-field-label">
                  Basic Resistance (%){trainerMode === 'resistance' ? ' · Active' : ''}
                </label>
                <div className="md-row">
                  <input
                    type="number"
                    className="md-input"
                    min={0}
                    max={100}
                    step={5}
                    value={basicPct}
                    onChange={(e) => onBasicPctChange(Number(e.target.value))}
                    style={{ width: 96 }}
                  />
                  <button
                    type="button"
                    className={`md-btn sm ${
                      trainerMode === 'resistance' ? 'md-btn-filled' : 'md-btn-outlined'
                    }`}
                    disabled={controlsDisabled}
                    onClick={() => void onSetBasicResistance(basicPct)}
                  >
                    Set %
                  </button>
                </div>
              </div>

          <div className="md-field-group">
            <label className="md-field-label">
              Quick Servo Stops{trainerMode === 'standard' ? ' · Standard Active' : ''}
            </label>
            <div className="md-row">
              <button
                type="button"
                className="md-btn md-btn-tonal sm"
                disabled={controlsDisabled}
                onClick={() => void onMoveServo(SERVO_LIMITS.MAX_RESISTANCE)}
              >
                800 (Max)
              </button>
              <button
                type="button"
                className="md-btn md-btn-tonal sm"
                disabled={controlsDisabled}
                onClick={() => void onMoveServo(1200)}
              >
                1200 (Mid)
              </button>
              <button
                type="button"
                className="md-btn md-btn-tonal sm"
                disabled={controlsDisabled}
                onClick={() => void onMoveServo(SERVO_LIMITS.MIN_RESISTANCE)}
              >
                1600 (Min)
              </button>
              <button
                type="button"
                className="md-btn md-btn-outlined sm"
                disabled={controlsDisabled}
                onClick={() => void onMoveServo(SERVO_LIMITS.PARKED_OFF)}
              >
                2000 (Park)
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
