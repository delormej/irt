import {
  describeNrfErrorCode,
  describeResetReasons,
  formatBootCountOrdinal,
  formatBootUptime,
  hasFaultDetails,
} from '../ant/bootDiagnosticsInfo';
import { BootDiagnostics, FecCapabilities, FecCommandStatus } from '../ant/irtProtocol';
import { CheckIcon, InfoIcon, WarningIcon } from './m3/Icons';

interface BootDiagnosticsCardProps {
  bootDiagnostics: BootDiagnostics | null;
  rebootDetectedInSession: boolean;
  fecCapabilities?: FecCapabilities | null;
  fecCommandStatus?: FecCommandStatus | null;
  onRequestCommandStatus?: () => void;
  canRequestStatus?: boolean;
}

export function BootDiagnosticsCard({
  bootDiagnostics,
  rebootDetectedInSession,
  fecCapabilities = null,
  fecCommandStatus = null,
  onRequestCommandStatus,
  canRequestStatus = false,
}: BootDiagnosticsCardProps) {
  const reasons = bootDiagnostics ? describeResetReasons(bootDiagnostics.resetReasonMask) : [];
  const errorDetail = bootDiagnostics ? describeNrfErrorCode(bootDiagnostics.lastErrorCode) : null;
  const hasFault = bootDiagnostics ? hasFaultDetails(bootDiagnostics) : false;
  const hasCodeOrLine =
    bootDiagnostics !== null &&
    (bootDiagnostics.lastErrorCode !== 0 || bootDiagnostics.lastLine !== 0);

  const statusChip = !bootDiagnostics ? (
    <span className="md-chip">Waiting for Page 0xF4</span>
  ) : rebootDetectedInSession ? (
    <span className="md-chip danger">
      <WarningIcon size={14} /> Reboot Detected
    </span>
  ) : hasFault ? (
    <span className="md-chip danger">
      <WarningIcon size={14} /> Fault Recorded
    </span>
  ) : (
    <span className="md-chip ok">
      <CheckIcon size={14} /> Healthy
    </span>
  );

  return (
    <section className="md-card">
      <div className="md-card-header">
        <div className="md-card-title-group">
          <span className="md-card-icon">
            {hasFault || rebootDetectedInSession ? (
              <WarningIcon size={22} />
            ) : (
              <InfoIcon size={22} />
            )}
          </span>
          <div>
            <h2>Boot &amp; System Diagnostics</h2>
            <p className="md-muted" style={{ margin: 0, fontSize: '0.8rem' }}>
              Roller startup history, reset reason, and firmware fault telemetry (Page 0xF4)
            </p>
          </div>
        </div>
        <div className="md-row">{statusChip}</div>
      </div>

      {!bootDiagnostics ? (
        <p className="md-muted" style={{ margin: 0, fontSize: '0.875rem' }}>
          Connect to an FE-C roller to view boot count, uptime, reset reason, and decoded firmware
          error details.
        </p>
      ) : (
        <div className="md-stack" style={{ gap: 12 }}>
          {rebootDetectedInSession && (
            <div className="md-banner error" role="alert">
              <span className="md-banner-icon">
                <WarningIcon size={18} />
              </span>
              <div>
                <strong>Mid-session reboot detected.</strong> The roller restarted while connected
                during this session (now on boot #{bootDiagnostics.bootCount}).
              </div>
            </div>
          )}

          <div className="md-metrics">
            <div className="md-metric">
              <div className="md-metric-label">Boot Count</div>
              <div className="md-metric-value">#{bootDiagnostics.bootCount}</div>
              <div className="md-muted" style={{ fontSize: '0.75rem', marginTop: 2 }}>
                {formatBootCountOrdinal(bootDiagnostics.bootCount)}
              </div>
            </div>

            <div className="md-metric">
              <div className="md-metric-label">Uptime</div>
              <div className="md-metric-value">
                {formatBootUptime(bootDiagnostics.uptimeS, bootDiagnostics.uptimeSaturated)}
              </div>
              <div className="md-muted" style={{ fontSize: '0.75rem', marginTop: 2 }}>
                {bootDiagnostics.uptimeSaturated
                  ? 'Counter caps at 4m 15s (255s)'
                  : 'Since last boot'}
              </div>
            </div>

            <div className="md-metric">
              <div className="md-metric-label">Last Reset Reason</div>
              <div className="md-metric-value" style={{ fontSize: '1rem' }}>
                {reasons.map((r) => r.title).join(' + ')}
              </div>
              <div className="md-muted mono" style={{ fontSize: '0.75rem', marginTop: 2 }}>
                {bootDiagnostics.resetReasons.join(' + ')} · 0x
                {bootDiagnostics.resetReasonMask.toString(16).toUpperCase().padStart(2, '0')}
              </div>
            </div>

            <div className="md-metric">
              <div className="md-metric-label">Last Firmware Fault</div>
              <div
                className="md-metric-value"
                style={{
                  fontSize: '1rem',
                  color: hasCodeOrLine ? 'var(--md-sys-color-error)' : undefined,
                }}
              >
                {hasCodeOrLine && errorDetail ? errorDetail.name : 'None'}
              </div>
              <div className="md-muted mono" style={{ fontSize: '0.75rem', marginTop: 2 }}>
                {hasCodeOrLine && errorDetail
                  ? `${errorDetail.hex}${bootDiagnostics.lastLine > 0 ? ` · Line ${bootDiagnostics.lastLine}` : ''}`
                  : 'No error code recorded'}
              </div>
            </div>
          </div>

          <div className="md-stack" style={{ gap: 8 }}>
            {reasons.map((reason) => (
              <div
                key={reason.code}
                className={`md-banner ${reason.severity === 'error' ? 'error' : 'info'}`}
              >
                <span className="md-banner-icon">
                  {reason.severity === 'error' ? (
                    <WarningIcon size={18} />
                  ) : (
                    <InfoIcon size={18} />
                  )}
                </span>
                <div>
                  <strong>
                    {reason.title} (<span className="mono">{reason.code}</span>):
                  </strong>{' '}
                  {reason.description}
                </div>
              </div>
            ))}

            {hasCodeOrLine && errorDetail && (
              <div className="md-banner error" role="alert">
                <span className="md-banner-icon">
                  <WarningIcon size={18} />
                </span>
                <div>
                  <strong>
                    {errorDetail.name} (<span className="mono">{errorDetail.hex}</span>
                    {bootDiagnostics.lastLine > 0 ? `, line ${bootDiagnostics.lastLine}` : ''}):
                  </strong>{' '}
                  {errorDetail.description}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {(fecCapabilities || fecCommandStatus || onRequestCommandStatus) && (
        <div
          className="md-stack"
          style={{
            gap: 10,
            marginTop: 12,
            paddingTop: 12,
            borderTop: '1px solid var(--md-sys-color-outline-variant)',
          }}
        >
          <div className="md-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <div className="md-row" style={{ flexWrap: 'wrap', gap: 6 }}>
              <span className="md-field-label" style={{ margin: 0 }}>
                FE Capabilities (0x36):
              </span>
              {fecCapabilities ? (
                <>
                  {fecCapabilities.basicResistanceSupported && (
                    <span className="md-chip ok sm">Basic</span>
                  )}
                  {fecCapabilities.targetPowerSupported && (
                    <span className="md-chip ok sm">ERG</span>
                  )}
                  {fecCapabilities.simulationSupported && (
                    <span className="md-chip ok sm">Simulation</span>
                  )}
                  {fecCapabilities.maxResistanceN !== undefined && (
                    <span className="md-chip sm mono">Max {fecCapabilities.maxResistanceN} N</span>
                  )}
                </>
              ) : (
                <span className="md-muted" style={{ fontSize: '0.8rem' }}>
                  Waiting for Page 0x36
                </span>
              )}
            </div>

            {onRequestCommandStatus && (
              <button
                type="button"
                className="md-btn md-btn-outlined sm"
                onClick={onRequestCommandStatus}
                disabled={!canRequestStatus}
              >
                Read Status (0x47)
              </button>
            )}
          </div>

          <div className="md-row" style={{ flexWrap: 'wrap', gap: 8, fontSize: '0.82rem' }}>
            <span className="md-field-label" style={{ margin: 0 }}>
              Command Status (0x47):
            </span>
            {fecCommandStatus ? (
              <span className="mono">
                Cmd 0x
                {fecCommandStatus.lastCommandId.toString(16).toUpperCase().padStart(2, '0')} ·{' '}
                <strong>{fecCommandStatus.statusLabel}</strong> · Seq{' '}
                {fecCommandStatus.sequence === 0xff ? '—' : fecCommandStatus.sequence}
              </span>
            ) : (
              <span className="md-muted">Not read yet</span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
