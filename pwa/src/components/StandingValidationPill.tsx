import { useEffect, useRef } from 'react';
import type { RawStreamConfig } from '../ant/irtProtocol';
import type {
  StandingValidationMarkerDetails,
  StandingValidatorSnapshot,
} from '../model/standingValidator';
import { CheckIcon, WarningIcon } from './m3/Icons';
import { MdSwitch } from './m3/MdSwitch';

export interface StandingValidationPillProps {
  snapshot: StandingValidatorSnapshot;
  cadenceRpm: number | null;
  /** Latest logged validation event for brief 3 s toast feedback */
  recentConfirmation: StandingValidationMarkerDetails | null;
  onRejectNotStanding: () => void;
  // Raw stream controls (BLE Admin 0xF0:0x67:0x25)
  canStreamRaw: boolean;
  rawStreamConfig: RawStreamConfig;
  rawStreamBusy?: boolean;
  onSetRawStream?: (next: RawStreamConfig) => void;
  autoStreamAccel?: boolean;
  onAutoStreamAccelChange?: (enabled: boolean) => void;
}

function formatEpisodeDuration(seconds: number): string {
  const sec = Math.max(0, Math.floor(seconds));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function StandingValidationPill({
  snapshot,
  cadenceRpm,
  recentConfirmation,
  onRejectNotStanding,
  canStreamRaw,
  rawStreamConfig,
  rawStreamBusy = false,
  onSetRawStream,
  autoStreamAccel = true,
  onAutoStreamAccelChange,
}: StandingValidationPillProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Draw lightweight real-time surge sparkline canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    const maxG = Math.max(0.35, snapshot.surgeAssertG * 2.5);
    const threshY = h - Math.min(1, snapshot.surgeAssertG / maxG) * (h - 4) - 2;

    // Dashed assert threshold line (snapshot.surgeAssertG)
    ctx.save();
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.7)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(0, threshY);
    ctx.lineTo(w, threshY);
    ctx.stroke();
    ctx.restore();

    const pts = snapshot.surgeHistoryG;
    if (pts.length === 0) return;

    const stepX = pts.length > 1 ? w / (pts.length - 1) : w;
    ctx.beginPath();
    for (let i = 0; i < pts.length; i += 1) {
      const x = i * stepX;
      const norm = Math.min(1, Math.max(0, pts[i] / maxG));
      const y = h - norm * (h - 4) - 2;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = snapshot.phase === 'active' ? '#f59e0b' : '#22c55e';
    ctx.lineWidth = 2;
    ctx.stroke();
  }, [snapshot.surgeHistoryG, snapshot.surgeAssertG, snapshot.phase]);

  const ep = snapshot.activeEpisode;
  const activeCadence = cadenceRpm ?? ep?.meanCadenceRpm ?? null;

  const isActive = snapshot.phase === 'active' && Boolean(ep);

  return (
    <div
      className={`md-stack md-standing-wrap${isActive ? ' is-active' : ''}`}
      style={{ gap: 10 }}
    >
      {/* Giant Ergonomic Standing Validation Pill (visible while episode is active) */}
      {isActive && ep && (
        <button
          type="button"
          className="md-standing-pill"
          data-no-swipe=""
          onClick={onRejectNotStanding}
          aria-label="Standing detected — tap if not standing to log false positive"
        >
          <span className="md-standing-pill-title">
            <WarningIcon size={22} />
            Standing? — Tap if NOT Standing
          </span>
          <span className="mono md-standing-pill-meta">
            Surge {snapshot.surgeRmsG.toFixed(2)} g · d2v {snapshot.d2vRmsMps.toFixed(2)} m/s
            {activeCadence !== null ? ` · ${Math.round(activeCadence)} rpm` : ''} ·{' '}
            {formatEpisodeDuration(ep.durationS)}
          </span>
          <span className="md-muted md-standing-pill-hint">
            No tap confirms standing
          </span>
        </button>
      )}

      {/* Brief confirmation toast chip after reject or implicit confirm */}
      {recentConfirmation && (
        <div
          className={`md-banner md-standing-toast ${recentConfirmation.verdict === 'rejected_not_standing' ? 'warn' : 'info'}`}
          role="status"
          aria-live="polite"
          style={{ padding: '8px 14px' }}
        >
          <span className="md-banner-icon">
            {recentConfirmation.verdict === 'rejected_not_standing' ? (
              <WarningIcon size={16} />
            ) : (
              <CheckIcon size={16} />
            )}
          </span>
          <span style={{ fontSize: '0.84rem', fontWeight: 600 }}>
            {recentConfirmation.verdict === 'rejected_not_standing'
              ? 'Logged: Not Standing (false positive)'
              : `Standing logged (${Math.round(recentConfirmation.durationS)}s, peak ${recentConfirmation.peakSurgeG.toFixed(2)} g)`}
          </span>
        </div>
      )}

      {/* Compact Live Accel / Surge Status Strip (always visible in Live Ride) */}
      <section
        className="md-card md-accel-strip"
        aria-label="Live Accelerometer and Standing Monitor"
      >
        <div className="md-row md-accel-strip-inner">
          <div className="md-row md-accel-strip-metrics">
            <span
              className={`md-chip sm md-accel-live-chip ${
                snapshot.phase === 'active'
                  ? 'warn'
                  : snapshot.accelLive
                    ? 'ok'
                    : ''
              }`}
            >
              {snapshot.accelLive
                ? `Accel ${snapshot.accelOdrHz ?? 50} Hz ${snapshot.accelAxis ?? 'X'}`
                : 'Accel Off'}
            </span>
            <span className="mono md-accel-surge-chip">
              Surge {snapshot.surgeRmsG.toFixed(2)} g
            </span>
            <span className="md-muted mono md-accel-d2v">
              d2v: {snapshot.d2vRmsMps.toFixed(2)} m/s
            </span>
            {snapshot.fwStandingFlag && (
              <span className="md-chip warn sm">FW Standing Flag</span>
            )}
            <canvas
              ref={canvasRef}
              width={110}
              height={26}
              className="md-accel-sparkline"
              aria-label="Live surge RMS sparkline"
              title={`Live surge RMS (dashed line = ${snapshot.surgeAssertG.toFixed(2)} g threshold)`}
            />
          </div>

          <div className="md-row md-accel-strip-controls">
            {canStreamRaw && onSetRawStream ? (
              <>
                <button
                  type="button"
                  className={`md-btn sm ${
                    rawStreamConfig.accel ? 'md-btn-filled' : 'md-btn-outlined'
                  }`}
                  disabled={rawStreamBusy}
                  aria-pressed={rawStreamConfig.accel}
                  onClick={() =>
                    onSetRawStream({
                      ticks: rawStreamConfig.ticks,
                      accel: !rawStreamConfig.accel,
                    })
                  }
                  title="Toggle 50 Hz fore-aft accelerometer stream (0xF9 via 0xF0:0x67:0x25)"
                >
                  Accel 0xF9 {rawStreamConfig.accel ? 'ON' : 'OFF'}
                </button>
                <button
                  type="button"
                  className={`md-btn sm ${
                    rawStreamConfig.ticks ? 'md-btn-tonal' : 'md-btn-outlined'
                  }`}
                  disabled={rawStreamBusy}
                  aria-pressed={rawStreamConfig.ticks}
                  onClick={() =>
                    onSetRawStream({
                      ticks: !rawStreamConfig.ticks,
                      accel: rawStreamConfig.accel,
                    })
                  }
                  title="Toggle per-tick flywheel RTC1 interval stream (0xF8 via 0xF0:0x67:0x25)"
                >
                  Ticks 0xF8 {rawStreamConfig.ticks ? 'ON' : 'OFF'}
                </button>
                {onAutoStreamAccelChange && (
                  <MdSwitch
                    checked={autoStreamAccel}
                    label="Auto-stream accel"
                    onChange={onAutoStreamAccelChange}
                  />
                )}
              </>
            ) : (
              <span className="md-muted md-accel-hint">
                {canStreamRaw
                  ? ''
                  : 'Connect via BLE Admin for live 0xF9 accel (using 4 Hz d2v / 0xF7 fallback)'}
              </span>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
