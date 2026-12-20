import { useState } from 'react';
import {
  BikePowerTelemetry,
  IrtExtraInfo,
  RESISTANCE_MODE_LABELS,
  SERVO_CALIBRATION_PRESETS,
  TargetPowerLimit,
  TrainerMode,
  TrainerTelemetry,
  getErgOnTargetToleranceW,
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

export type ErgTrackingStatus =
  | 'waiting'
  | 'speed_too_low'
  | 'speed_too_high'
  | 'on_target'
  | 'low'
  | 'high'
  | 'far_low'
  | 'far_high';

export interface ErgTrackingInfo {
  targetW: number;
  actualW: number | null;
  deltaW: number | null;
  deltaPct: number | null;
  /** Tolerance in watts around targetW considered "on target" (±max(5 W, 5%)). */
  onTargetTolW: number;
  /** Half-span of the deviation bar in watts (±max(25 W, 25%)). */
  halfSpanW: number;
  /** Half-width of the green "on target" band as a fraction of halfSpanW (0..1). */
  onTargetZoneFrac: number;
  /** Normalized marker position in [-1, 1], where 0 is exactly on target. */
  meterNorm: number;
  status: ErgTrackingStatus;
  tone: 'neutral' | 'success' | 'warning' | 'danger';
  badgeLabel: string;
}

export function computeErgTracking(params: {
  targetW: number;
  actualW: number | null;
  targetPowerLimit?: TargetPowerLimit;
}): ErgTrackingInfo {
  const targetW = Math.max(0, Math.round(params.targetW));
  const onTargetTolW = getErgOnTargetToleranceW(targetW);
  const warnTolW = Math.max(15, Math.round(targetW * 0.12));
  const halfSpanW = Math.max(25, Math.round(targetW * 0.25));
  const onTargetZoneFrac = Math.min(1, onTargetTolW / halfSpanW);

  if (params.actualW === null) {
    return {
      targetW,
      actualW: null,
      deltaW: null,
      deltaPct: null,
      onTargetTolW,
      halfSpanW,
      onTargetZoneFrac,
      meterNorm: 0,
      status: 'waiting',
      tone: 'neutral',
      badgeLabel: 'Waiting',
    };
  }

  const actualW = Math.round(params.actualW);
  const deltaW = actualW - targetW;
  const deltaPct = targetW > 0 ? Math.round((deltaW / targetW) * 100) : null;
  const meterNorm = Math.max(-1, Math.min(1, deltaW / halfSpanW));

  let status: ErgTrackingStatus;
  let tone: ErgTrackingInfo['tone'];
  let badgeLabel: string;

  if (params.targetPowerLimit === 'speed_too_low') {
    status = 'speed_too_low';
    tone = 'warning';
    badgeLabel = 'Speed low';
  } else if (params.targetPowerLimit === 'speed_too_high') {
    status = 'speed_too_high';
    tone = 'warning';
    badgeLabel = 'Speed high';
  } else if (Math.abs(deltaW) <= onTargetTolW) {
    status = 'on_target';
    tone = 'success';
    badgeLabel = 'On target';
  } else if (deltaW < 0) {
    const isFar = Math.abs(deltaW) > warnTolW;
    status = isFar ? 'far_low' : 'low';
    tone = isFar ? 'danger' : 'warning';
    badgeLabel = 'Low';
  } else {
    const isFar = deltaW > warnTolW;
    status = isFar ? 'far_high' : 'high';
    tone = isFar ? 'danger' : 'warning';
    badgeLabel = 'High';
  }

  return {
    targetW,
    actualW,
    deltaW,
    deltaPct,
    onTargetTolW,
    halfSpanW,
    onTargetZoneFrac,
    meterNorm,
    status,
    tone,
    badgeLabel,
  };
}

export function formatErgDelta(deltaW: number, deltaPct: number | null): string {
  const sign = deltaW > 0 ? '+' : '';
  const pct =
    deltaPct !== null ? ` (${deltaPct > 0 ? '+' : ''}${deltaPct}%)` : '';
  return `Δ ${sign}${deltaW} W${pct}`;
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
  const [showTarget, setShowTarget] = useState(true);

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
  const isErgMode = trainerMode === 'erg' && extraInfo?.target !== undefined;
  const hasErgSamples = rideSamples.some((s) => s.mode === 'erg' && s.target !== null);
  const ergOnTargetPct =
    rideStats.ergSamplesTotal > 0
      ? Math.round((rideStats.ergSamplesOnTarget / rideStats.ergSamplesTotal) * 100)
      : null;
  const ergTracking = isErgMode
    ? computeErgTracking({
        targetW: extraInfo.target,
        actualW: telemetry.instantPowerW !== undefined ? avgPower : null,
        targetPowerLimit: telemetry.targetPowerLimit,
      })
    : null;
  const ergBadgeClass =
    ergTracking?.tone === 'success'
      ? 'ok'
      : ergTracking?.tone === 'warning'
        ? 'warn'
        : ergTracking?.tone === 'danger'
          ? 'danger'
          : '';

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

          {ergTracking && (
            <div className="md-metric erg-card">
              <div className="md-metric-header-row">
                <div className="md-metric-label">ERG Target</div>
                <span className={`md-chip sm ${ergBadgeClass}`}>{ergTracking.badgeLabel}</span>
              </div>
              <div className="md-metric-value hero">
                {ergTracking.targetW}
                <span className="md-unit"> W</span>
              </div>
              <div
                className="md-erg-track"
                role="meter"
                aria-label="ERG power tracking deviation"
                aria-valuemin={Math.max(0, ergTracking.targetW - ergTracking.halfSpanW)}
                aria-valuemax={ergTracking.targetW + ergTracking.halfSpanW}
                aria-valuenow={Math.max(
                  Math.max(0, ergTracking.targetW - ergTracking.halfSpanW),
                  Math.min(
                    ergTracking.targetW + ergTracking.halfSpanW,
                    ergTracking.actualW ?? ergTracking.targetW,
                  ),
                )}
              >
                <div
                  className="md-erg-track-zone"
                  style={{
                    left: `${50 - ergTracking.onTargetZoneFrac * 50}%`,
                    width: `${ergTracking.onTargetZoneFrac * 100}%`,
                  }}
                />
                <div className="md-erg-track-center" />
                {ergTracking.deltaW !== null && (
                  <>
                    <div
                      className={`md-erg-track-fill tone-${ergTracking.tone}`}
                      style={{
                        left: `${Math.min(50, 50 + ergTracking.meterNorm * 50)}%`,
                        width: `${Math.abs(ergTracking.meterNorm * 50)}%`,
                      }}
                    />
                    <div
                      className={`md-erg-track-marker tone-${ergTracking.tone}`}
                      style={{ left: `${50 + ergTracking.meterNorm * 50}%` }}
                    />
                  </>
                )}
              </div>
              <div className="md-metric-sub">
                {ergTracking.deltaW === null
                  ? 'Waiting for power'
                  : ergTracking.status === 'speed_too_low'
                    ? `Speed up · ${formatErgDelta(ergTracking.deltaW, ergTracking.deltaPct)}`
                    : ergTracking.status === 'speed_too_high'
                      ? `Slow down · ${formatErgDelta(ergTracking.deltaW, ergTracking.deltaPct)}`
                      : `${formatErgDelta(ergTracking.deltaW, ergTracking.deltaPct)} · ${avgWindow}s avg`}
              </div>
              {ergOnTargetPct !== null && (
                <div
                  className="md-metric-sub"
                  title={`${rideStats.ergSamplesOnTarget} of ${rideStats.ergSamplesTotal} ERG seconds within ±max(5 W, 5%) (3s avg)`}
                >
                  On target: {ergOnTargetPct}% ({rideStats.ergSamplesOnTarget}/
                  {rideStats.ergSamplesTotal}s)
                </div>
              )}
            </div>
          )}

          <div className="md-metric">
            <div className="md-metric-label">{avgWindow}s Avg Power</div>
            <div className="md-metric-value tone-primary">
              {avgPower}
              <span className="md-unit"> W</span>
            </div>
            <div className="md-metric-sub">
              {ergTracking
                ? `Band: ${Math.max(0, ergTracking.targetW - ergTracking.onTargetTolW)}–${ergTracking.targetW + ergTracking.onTargetTolW} W`
                : trainerMode === 'standard' && extraInfo
                  ? `Level: ${extraInfo.target}`
                  : 'Target: —'}
            </div>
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
            {hasErgSamples && (
              <button
                type="button"
                className={`md-filter-chip ${showTarget ? 'selected' : ''}`}
                aria-pressed={showTarget}
                onClick={() => setShowTarget((prev) => !prev)}
              >
                {showTarget && <CheckIcon size={16} />}
                ERG Target
              </button>
            )}
          </div>
        </div>

        <LiveRideChart
          samples={rideSamples}
          showSpeed={showSpeed}
          showServo={showServo}
          showTarget={showTarget}
        />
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
            <div className="md-row" aria-label="Calibration servo presets">
              {SERVO_CALIBRATION_PRESETS.map((preset) => (
                <button
                  key={preset.position}
                  type="button"
                  className={`md-btn md-btn-${preset.variant} sm`}
                  disabled={controlsDisabled}
                  onClick={() => void onMoveServo(preset.position)}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
