import {
  ErgDiagContext,
  ErgDiagState,
  ErgPathKind,
  evaluateErgDiagPairing,
} from '../ant/irtProtocol';
import { SpeedUnit, mpsToDisplaySpeed } from '../ant/speedUnits';
import { CheckIcon, InsightsIcon, WarningIcon } from './m3/Icons';

export interface ErgDiagnosticsCardProps {
  ergDiagF6: ErgDiagState | null;
  ergDiagF7: ErgDiagContext | null;
  speedUnit?: SpeedUnit;
  className?: string;
}

const ERG_PATH_LABELS: Record<ErgPathKind, string> = {
  model_ff: 'Model FF',
  pm_path: 'PM Path',
  deadband_hold: 'Deadband Hold',
  paused: 'Paused',
};

const POWER_LIMIT_LABELS: Record<number, string> = {
  0: 'At Power',
  1: 'Speed Low',
  2: 'Speed High',
  3: 'Undetermined',
};

interface GateChipSpec {
  key: keyof ErgDiagState['gates'];
  label: string;
  activeTone: 'ok' | 'primary' | 'warn' | 'danger';
}

const GATE_CHIPS: readonly GateChipSpec[] = [
  { key: 'pmPaired', label: 'PM Paired', activeTone: 'ok' },
  { key: 'pmValid', label: 'PM Valid', activeTone: 'ok' },
  { key: 'offsetUpdated', label: 'Offset Updated', activeTone: 'primary' },
  { key: 'servoMoving', label: 'Servo Moving', activeTone: 'warn' },
  { key: 'accelReject', label: 'Accel Reject', activeTone: 'warn' },
  { key: 'speedLow', label: 'Speed Low', activeTone: 'danger' },
  { key: 'deadbandHold', label: 'Deadband Hold', activeTone: 'primary' },
  { key: 'powerLimited', label: 'Power Limited', activeTone: 'warn' },
] as const;

export function ErgDiagnosticsCard({
  ergDiagF6,
  ergDiagF7,
  speedUnit = 'mph',
  className,
}: ErgDiagnosticsCardProps) {
  const pairing = evaluateErgDiagPairing(ergDiagF6, ergDiagF7);

  const pairingChip = (() => {
    switch (pairing.state) {
      case 'empty':
        return <span className="md-chip sm">Waiting for 0xF6 / 0xF7</span>;
      case 'paired':
        return (
          <span className="md-chip ok sm mono">
            <CheckIcon size={13} /> Seq #{pairing.adjustSeq}
          </span>
        );
      case 'partial':
        return (
          <span className="md-chip warn sm">
            <WarningIcon size={13} /> Partial (missing {pairing.missing.toUpperCase()})
          </span>
        );
      case 'stale':
        return (
          <span className="md-chip warn sm mono">
            <WarningIcon size={13} /> Stale / Unpaired (F6 #{pairing.f6Seq} ≠ F7 #{pairing.f7Seq})
          </span>
        );
    }
  })();

  const formattedOffset =
    ergDiagF6 !== null
      ? `${ergDiagF6.pmOffsetWatts > 0 ? '+' : ''}${ergDiagF6.pmOffsetWatts} W`
      : '—';

  const displaySpeed =
    ergDiagF7 !== null
      ? `${mpsToDisplaySpeed(ergDiagF7.adjustSpeedMps, speedUnit).toFixed(1)} ${speedUnit}`
      : '—';

  return (
    <section className={className ? `md-card ${className}` : 'md-card'} aria-label="ERG Diagnostics">
      <div className="md-card-header">
        <div className="md-card-title-group">
          <span className="md-card-icon">
            <InsightsIcon size={22} />
          </span>
          <div>
            <h2>ERG Diagnostics</h2>
            <p className="md-muted" style={{ margin: 0, fontSize: '0.8rem' }}>
              Live firmware ERG/PM loop state &amp; actuation context (Pages 0xF6 &amp; 0xF7)
            </p>
          </div>
        </div>
        <div className="md-row" style={{ flexWrap: 'wrap', gap: 6 }}>
          {ergDiagF7?.standingFreeze && (
            <span
              className="md-chip warn sm"
              role="status"
              title="Observe-only EMA standing/surge flag active (0xF7 bit 4)"
            >
              <WarningIcon size={14} /> Standing Flag (observe-only)
            </span>
          )}
          {pairingChip}
        </div>
      </div>

      {pairing.state === 'empty' ? (
        <p className="md-muted" style={{ margin: 0, fontSize: '0.85rem' }}>
          Waiting for firmware diagnostic pages <code>0xF6</code> / <code>0xF7</code>. BLE Admin
          notifies automatically; on ANT+ FE-C, enable{' '}
          <code>ANT+ FE-C ERG Diagnostics (0xF2 Bit 5 / 0x20 · 0xF0:0x67:0x26)</code> in Bench &amp;
          Settings.
        </p>
      ) : (
        <div className="md-stack" style={{ gap: 12 }}>
          {ergDiagF7?.standingFreeze && (
            <div className="md-banner warn" role="status">
              <span className="md-banner-icon">
                <WarningIcon size={18} />
              </span>
              <span>
                <strong>Standing Flag (observe-only):</strong> Firmware EMA ripple detector flagged
                standing / high-surge dynamics on Page 0xF7 bit 4 (observe-only mode; ERG offset
                control is unchanged).
              </span>
            </div>
          )}

          <div className="md-metrics">
            <div className="md-metric">
              <div className="md-metric-label">Model Steady</div>
              <div className="md-metric-value mono">
                {ergDiagF6 ? `${ergDiagF6.modelSteadyWatts}` : '—'}
                <span className="md-unit"> W</span>
              </div>
              <div className="md-metric-sub">Page 0xF6</div>
            </div>

            <div className="md-metric">
              <div className="md-metric-label">PM Avg Used</div>
              <div className="md-metric-value mono">
                {ergDiagF6
                  ? ergDiagF6.avgPmWatts !== null
                    ? `${ergDiagF6.avgPmWatts}`
                    : 'Invalid'
                  : '—'}
                {ergDiagF6 && ergDiagF6.avgPmWatts !== null && <span className="md-unit"> W</span>}
              </div>
              <div className="md-metric-sub">
                {ergDiagF6 && ergDiagF6.avgPmWatts === null ? '0xFFFF sentinel' : 'Window avg'}
              </div>
            </div>

            <div className="md-metric">
              <div className="md-metric-label">PM Offset</div>
              <div className="md-metric-value mono">{formattedOffset}</div>
              <div className="md-metric-sub">2 W/LSB (±254 W)</div>
            </div>

            <div className="md-metric">
              <div className="md-metric-label">Target Servo</div>
              <div className="md-metric-value mono">
                {ergDiagF7 ? ergDiagF7.targetServoPos : '—'}
                {ergDiagF7 && <span className="md-unit"> µs</span>}
              </div>
              <div className="md-metric-sub">Commanded</div>
            </div>

            <div className="md-metric">
              <div className="md-metric-label">Drum ΔT</div>
              <div className="md-metric-value mono">
                {ergDiagF7 ? ergDiagF7.drumDeltaTC.toFixed(1) : '—'}
                {ergDiagF7 && <span className="md-unit"> °C</span>}
              </div>
              <div className="md-metric-sub">0.5 °C/LSB</div>
            </div>

            <div className="md-metric">
              <div className="md-metric-label">Adjust Speed</div>
              <div className="md-metric-value mono">
                {ergDiagF7 ? ergDiagF7.adjustSpeedMps.toFixed(2) : '—'}
                {ergDiagF7 && <span className="md-unit"> m/s</span>}
              </div>
              <div className="md-metric-sub">{displaySpeed}</div>
            </div>

            <div className="md-metric">
              <div className="md-metric-label">ERG Path</div>
              <div className="md-metric-value" style={{ fontSize: '1.05rem' }}>
                {ergDiagF7 ? ERG_PATH_LABELS[ergDiagF7.ergPath] : '—'}
              </div>
              <div className="md-metric-sub mono">{ergDiagF7 ? ergDiagF7.ergPath : '—'}</div>
            </div>

            <div className="md-metric">
              <div className="md-metric-label">Power Limit</div>
              <div className="md-metric-value" style={{ fontSize: '1.05rem' }}>
                {ergDiagF7 ? (POWER_LIMIT_LABELS[ergDiagF7.powerLimit] ?? `${ergDiagF7.powerLimit}`) : '—'}
              </div>
              <div className="md-metric-sub mono">
                Seq F6:{ergDiagF6?.adjustSeq ?? '—'} · F7:{ergDiagF7?.adjustSeq ?? '—'}
              </div>
            </div>
          </div>

          <div className="md-row" style={{ flexWrap: 'wrap', gap: 6 }} aria-label="Active ERG gate flags">
            {GATE_CHIPS.map((gate) => {
              const active = Boolean(ergDiagF6?.gates[gate.key]);
              return (
                <span
                  key={gate.key}
                  className={`md-chip sm ${active ? gate.activeTone : ''}`}
                  style={active ? undefined : { opacity: 0.45 }}
                >
                  {gate.label}
                </span>
              );
            })}
            <span
              className={`md-chip sm ${ergDiagF7?.standingFreeze ? 'warn' : ''}`}
              style={ergDiagF7?.standingFreeze ? undefined : { opacity: 0.45 }}
            >
              Standing Flag (observe-only)
            </span>
          </div>
        </div>
      )}
    </section>
  );
}
