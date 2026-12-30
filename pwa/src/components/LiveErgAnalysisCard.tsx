import type { LiveAnalysisSnapshot } from '../cloud/cloudTypes';
import { CheckIcon, InfoIcon, InsightsIcon, WarningIcon } from './m3/Icons';

export interface LiveErgAnalysisCardProps {
  snapshot: LiveAnalysisSnapshot | null;
  streaming?: boolean;
}

function fmtSignedW(val?: number | null, digits = 1): string {
  if (val === undefined || val === null || !Number.isFinite(val)) return '—';
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(digits)} W`;
}

function fmtNum(val?: number | null, digits = 1, suffix = ''): string {
  if (val === undefined || val === null || !Number.isFinite(val)) return '—';
  return `${val.toFixed(digits)}${suffix}`;
}

export function LiveErgAnalysisCard({ snapshot, streaming = false }: LiveErgAnalysisCardProps) {
  if (!snapshot) {
    return (
      <section className="md-card md-cloud-live-card" aria-label="Live ERG and model analysis">
        <div className="md-card-header">
          <div className="md-card-title-group">
            <span className="md-card-icon">
              <InsightsIcon size={22} />
            </span>
            <div>
              <h2>Live ERG &amp; Model Feedback</h2>
              <span className="md-muted">
                {streaming
                  ? 'Streaming — waiting for first telemetry snapshot…'
                  : 'Start a cloud stream to see live tracking, step settle, RLS θ, and feedback.'}
              </span>
            </div>
          </div>
          {streaming && <span className="md-chip sm primary">Live</span>}
        </div>
      </section>
    );
  }

  const { telemetry, metrics, rls_theta: rls, pm_lag_s: pmLagS, feedback } = snapshot;

  const liveErrW =
    telemetry.pm_watts !== undefined &&
    telemetry.pm_watts !== null &&
    telemetry.erg_target_w !== undefined &&
    telemetry.erg_target_w !== null
      ? telemetry.pm_watts - telemetry.erg_target_w
      : null;

  const errTone =
    liveErrW === null
      ? ''
      : Math.abs(liveErrW) <= 5
        ? 'ok'
        : Math.abs(liveErrW) <= 10
          ? 'warn'
          : 'danger';

  const zoneLabel =
    telemetry.zone === 'mag_off'
      ? 'Mag-OFF'
      : telemetry.zone === 'light'
        ? 'Light'
        : telemetry.zone === 'high'
          ? 'High'
          : '—';

  return (
    <section className="md-card md-cloud-live-card" aria-label="Live ERG and model analysis">
      <div className="md-card-header">
        <div className="md-card-title-group">
          <span className="md-card-icon">
            <InsightsIcon size={22} />
          </span>
          <div>
            <h2>Live ERG &amp; Model Feedback</h2>
            <span className="md-muted">
              {snapshot.packet_count.toLocaleString()} pkts · {snapshot.marker_count} markers · Zone:{' '}
              {zoneLabel}
            </span>
          </div>
        </div>
        {liveErrW !== null && (
          <span className={`md-chip sm ${errTone || 'primary'}`}>
            ERG ↔ PM {fmtSignedW(liveErrW, 0)}
          </span>
        )}
      </div>

      <div className="md-cloud-metrics-grid">
        <div className="md-metric">
          <div className="md-metric-label">Steady Bias</div>
          <div className="md-metric-value">{fmtSignedW(metrics.steady_bias_w)}</div>
          <div className="md-metric-sub">{metrics.steady_samples} steady samples</div>
        </div>

        <div className="md-metric">
          <div className="md-metric-label">3 s RMSE</div>
          <div className="md-metric-value">{fmtNum(metrics.steady_rmse_3s_w, 1, ' W')}</div>
          <div className="md-metric-sub">
            ±5 W: {fmtNum(metrics.within_5w_pct, 0, '%')} · ±10 W:{' '}
            {fmtNum(metrics.within_10w_pct, 0, '%')}
          </div>
        </div>

        <div className="md-metric">
          <div className="md-metric-label">Latest Step</div>
          <div className="md-metric-value">
            {fmtNum(metrics.latest_step_settle_t5_s, 1, ' s')}
          </div>
          <div className="md-metric-sub">
            t₅ settle · OS {fmtSignedW(metrics.latest_step_overshoot_w, 0)} · {metrics.step_count}{' '}
            steps
          </div>
        </div>

        <div className="md-metric">
          <div className="md-metric-label">PM Lag τ / Drum ΔT</div>
          <div className="md-metric-value">{fmtNum(pmLagS, 2, ' s')}</div>
          <div className="md-metric-sub">
            ΔT {fmtNum(telemetry.drum_delta_t_c, 1, '°C')} ·{' '}
            {fmtNum(metrics.servo_moves_per_min, 1, ' moves/min')}
          </div>
        </div>
      </div>

      <div className="md-cloud-rls-strip">
        <span className="md-cloud-rls-label">RLS θ</span>
        <span className="mono">
          c₀ {fmtSignedW(rls.c0_w, 1)} · δF {rls.delta_f_n >= 0 ? '+' : ''}
          {rls.delta_f_n.toFixed(2)} N · κ {rls.kappa >= 0 ? '+' : ''}
          {rls.kappa.toFixed(3)}
        </span>
        <span className="md-muted">
          n={rls.update_count}
          {rls.rmse_raw_w !== undefined &&
          rls.rmse_raw_w !== null &&
          rls.rmse_corrected_w !== undefined &&
          rls.rmse_corrected_w !== null
            ? ` · RMSE ${rls.rmse_raw_w.toFixed(1)} → ${rls.rmse_corrected_w.toFixed(1)} W`
            : ''}
        </span>
      </div>

      {feedback.length > 0 && (
        <ul className="md-cloud-feedback-list" aria-label="Actionable feedback">
          {feedback.map((item) => (
            <li key={item.id} className={`md-cloud-feedback-item sev-${item.severity}`}>
              <span className="md-cloud-feedback-icon" aria-hidden="true">
                {item.severity === 'ok' ? (
                  <CheckIcon size={15} />
                ) : item.severity === 'warn' || item.severity === 'alert' ? (
                  <WarningIcon size={15} />
                ) : (
                  <InfoIcon size={15} />
                )}
              </span>
              <span className="md-cloud-feedback-cat">{item.category}</span>
              <span>{item.message}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
