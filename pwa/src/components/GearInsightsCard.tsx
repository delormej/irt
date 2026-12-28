import { GearConfig, GearStats, isCrossChained } from '../model/gearEstimator';
import { SpeedIcon, WarningIcon } from './m3/Icons';

interface GearInsightsCardProps {
  config: GearConfig;
  stats: GearStats;
  onExportCsv?: () => void;
  canExportCsv?: boolean;
}

function formatDuration(sec: number): string {
  const rounded = Math.round(sec);
  const m = Math.floor(rounded / 60);
  const s = rounded % 60;
  return m > 0 ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
}

function parseComboLabel(label: string): { front: number; rear: number } | null {
  const m = /^(\d+)×(\d+)$/.exec(label);
  if (!m) return null;
  return { front: Number(m[1]), rear: Number(m[2]) };
}

export function GearInsightsCard({
  config,
  stats,
  onExportCsv,
  canExportCsv = false,
}: GearInsightsCardProps) {
  const entries = Object.entries(stats.timeInGearSec)
    .filter(([, sec]) => sec > 0)
    .map(([label, sec]) => {
      const parsed = parseComboLabel(label);
      const ratio = parsed ? parsed.front / parsed.rear : 0;
      const cross = parsed
        ? isCrossChained(config.chainrings, config.cassette, parsed.front, parsed.rear)
        : false;
      return { label, sec, ratio, cross };
    })
    .sort((a, b) => a.ratio - b.ratio);

  const maxSec = entries.reduce((acc, e) => Math.max(acc, e.sec), 0);

  return (
    <section className="md-card">
      <div className="md-card-header">
        <div className="md-card-title-group">
          <span className="md-card-icon">
            <SpeedIcon size={22} />
          </span>
          <h2>Gear Distribution &amp; Shift Stats</h2>
        </div>
        <div className="md-row" style={{ flexWrap: 'wrap', gap: 8 }}>
          <span className="md-chip sm">Front shifts: {stats.frontShiftCount}</span>
          <span className="md-chip sm">Rear shifts: {stats.rearShiftCount}</span>
          {stats.crossChainSeconds > 0 && (
            <span className="md-chip warn sm" title="Time spent in big-big or small-small">
              <WarningIcon size={14} /> Cross-chain: {formatDuration(stats.crossChainSeconds)} (
              {stats.crossChainPct.toFixed(0)}%)
            </span>
          )}
          {onExportCsv && (
            <button
              type="button"
              className="md-btn md-btn-outlined sm"
              disabled={!canExportCsv}
              onClick={onExportCsv}
            >
              Export Gear CSV
            </button>
          )}
        </div>
      </div>

      {entries.length === 0 ? (
        <p className="md-muted" style={{ margin: 0, fontSize: '0.85rem' }}>
          Pedal above 50 W and 3 m/s with cadence connected to populate time-in-gear statistics.
        </p>
      ) : (
        <div className="md-stack" style={{ gap: 6 }} role="list" aria-label="Time in gear histogram">
          {entries.map((entry) => {
            const pctWidth = maxSec > 0 ? Math.max(2, (entry.sec / maxSec) * 100) : 0;
            const sharePct =
              stats.totalGatedSeconds > 0 ? (entry.sec / stats.totalGatedSeconds) * 100 : 0;
            return (
              <div
                key={entry.label}
                role="listitem"
                style={{
                  display: 'grid',
                  gridTemplateColumns: '64px 1fr 86px',
                  alignItems: 'center',
                  gap: 10,
                  fontSize: '0.82rem',
                }}
              >
                <span className="mono" style={{ fontWeight: 600 }}>
                  {entry.label}
                  {entry.cross ? ' !' : ''}
                </span>
                <div
                  style={{
                    height: 12,
                    borderRadius: 6,
                    background: 'var(--md-sys-color-surface-container-highest)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      height: '100%',
                      width: `${pctWidth.toFixed(1)}%`,
                      borderRadius: 6,
                      background: entry.cross
                        ? 'var(--md-ext-color-warning)'
                        : 'var(--md-sys-color-primary)',
                    }}
                  />
                </div>
                <span className="mono md-muted" style={{ textAlign: 'right' }}>
                  {formatDuration(entry.sec)} ({sharePct.toFixed(0)}%)
                </span>
              </div>
            );
          })}
        </div>
      )}

      {stats.calibrationSampleCount >= 5 && (
        <div className="md-muted" style={{ marginTop: 10, fontSize: '0.78rem' }}>
          Measured rolling circumference: <strong>{stats.measuredWheelCircumferenceMm} mm</strong>{' '}
          (scale {stats.scaleFactor.toFixed(3)}, {stats.calibrationSampleCount} steady samples)
        </div>
      )}
    </section>
  );
}
