import { useEffect, useState } from 'react';
import type { CloudStreamStateSnapshot } from '../cloud/cloudStreamManager';
import {
  CloudConfig,
  CloudStreamStatus,
  LiveAnalysisSnapshot,
  RideUserMetadata,
} from '../cloud/cloudTypes';
import {
  InfoIcon,
  LinkIcon,
  RecordDotIcon,
  SensorsIcon,
  StopIcon,
  WarningIcon,
} from './m3/Icons';
import { MdSwitch } from './m3/MdSwitch';

export interface CloudSyncCardProps {
  config: CloudConfig;
  isConfigured: boolean;
  status: CloudStreamStatus;
  streamState: CloudStreamStateSnapshot;
  isStreaming: boolean;
  verifyBusy: boolean;
  verifyNotice: string | null;
  cloudError: string | null;
  latestSnapshot: LiveAnalysisSnapshot | null;
  onSaveAndVerify: (apiUrl: string, apiToken: string, clientName: string) => Promise<boolean>;
  onClearCredentials: () => void;
  onAutoStreamChange: (enabled: boolean) => void;
  onMetadataChange: (patch: Partial<RideUserMetadata>) => void;
  onStartStream: () => Promise<unknown>;
  onStopStream: () => Promise<unknown>;
  onClearError: () => void;
}

function getStatusDisplay(status: CloudStreamStatus): { label: string; tone: string } {
  switch (status) {
    case 'unconfigured':
      return { label: 'Not Configured', tone: '' };
    case 'ready':
      return { label: 'Ready', tone: 'primary' };
    case 'connecting':
      return { label: 'Connecting…', tone: 'warn' };
    case 'streaming':
      return { label: 'Live Streaming', tone: 'ok' };
    case 'reconnecting':
      return { label: 'Reconnecting', tone: 'warn' };
    case 'error':
      return { label: 'Error', tone: 'danger' };
  }
}

function parseOptionalNumber(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : undefined;
}

export function CloudSyncCard({
  config,
  isConfigured,
  status,
  streamState,
  isStreaming,
  verifyBusy,
  verifyNotice,
  cloudError,
  latestSnapshot,
  onSaveAndVerify,
  onClearCredentials,
  onAutoStreamChange,
  onMetadataChange,
  onStartStream,
  onStopStream,
  onClearError,
}: CloudSyncCardProps) {
  const [urlInput, setUrlInput] = useState(config.apiUrl);
  const [tokenInput, setTokenInput] = useState(config.apiToken);
  const [clientNameInput, setClientNameInput] = useState(config.clientName);
  const [showToken, setShowToken] = useState(false);
  const [editingCreds, setEditingCreds] = useState(!isConfigured);
  const [showMeta, setShowMeta] = useState(false);

  useEffect(() => {
    if (!isConfigured) {
      setEditingCreds(true);
    }
    setUrlInput(config.apiUrl);
    setTokenInput(config.apiToken);
    setClientNameInput(config.clientName);
  }, [config.apiUrl, config.apiToken, config.clientName, isConfigured]);

  const badge = getStatusDisplay(status);
  const meta = config.rideMetadata;

  const handleSave = async () => {
    const ok = await onSaveAndVerify(urlInput, tokenInput, clientNameInput);
    if (ok) {
      setEditingCreds(false);
      setShowToken(false);
    }
  };

  return (
    <section className="md-card" id="cloud-sync-card">
      <div className="md-card-header">
        <div className="md-card-title-group">
          <span className="md-card-icon">
            <SensorsIcon size={22} />
          </span>
          <div>
            <h2>Cloud Connection &amp; Streaming Settings</h2>
            <span className="md-muted">
              Shared Bearer API Token · Hosted calibration fitting &amp; live ERG telemetry
            </span>
          </div>
        </div>
        <span className={`md-chip sm ${badge.tone}`}>
          {status === 'streaming' && <RecordDotIcon size={12} />}
          {badge.label}
        </span>
      </div>

      <div className="md-stack" style={{ gap: 14 }}>
        {verifyNotice && (
          <div className="md-banner info" role="status">
            <span className="md-banner-icon">
              <InfoIcon size={18} />
            </span>
            <span>{verifyNotice}</span>
          </div>
        )}

        {cloudError && (
          <div className="md-banner error" role="alert">
            <span className="md-banner-icon">
              <WarningIcon size={18} />
            </span>
            <span>{cloudError}</span>
            <button type="button" className="md-btn md-btn-text sm" onClick={onClearError}>
              Dismiss
            </button>
          </div>
        )}

        {!isConfigured || editingCreds ? (
          <div className="md-stack" style={{ gap: 12 }}>
            <div className="md-cloud-form-grid">
              <div className="md-field-group">
                <label className="md-field-label" htmlFor="cloud-api-url">
                  Backend URL
                </label>
                <input
                  id="cloud-api-url"
                  type="url"
                  className="md-input"
                  placeholder="https://irt-emotion.cloud.run"
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                />
              </div>

              <div className="md-field-group">
                <label className="md-field-label" htmlFor="cloud-api-token">
                  API Token
                </label>
                <div className="md-row" style={{ gap: 6 }}>
                  <input
                    id="cloud-api-token"
                    type={showToken ? 'text' : 'password'}
                    className="md-input mono"
                    autoComplete="off"
                    placeholder="Paste Bearer API token"
                    value={tokenInput}
                    onChange={(e) => setTokenInput(e.target.value)}
                    style={{ flex: 1, minWidth: 140 }}
                  />
                  <button
                    type="button"
                    className="md-btn md-btn-text sm"
                    onClick={() => setShowToken((v) => !v)}
                  >
                    {showToken ? 'Hide' : 'Show'}
                  </button>
                </div>
              </div>

              <div className="md-field-group">
                <label className="md-field-label" htmlFor="cloud-client-name">
                  Client Name (optional)
                </label>
                <input
                  id="cloud-client-name"
                  type="text"
                  className="md-input"
                  placeholder="IRT PWA (Garage)"
                  value={clientNameInput}
                  onChange={(e) => setClientNameInput(e.target.value)}
                />
              </div>
            </div>

            <div className="md-row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="md-btn md-btn-filled"
                disabled={verifyBusy || !urlInput.trim() || !tokenInput.trim()}
                onClick={() => void handleSave()}
              >
                <LinkIcon size={18} />
                {verifyBusy ? 'Verifying…' : 'Save & Verify'}
              </button>
              {isConfigured && (
                <button
                  type="button"
                  className="md-btn md-btn-text sm"
                  onClick={() => setEditingCreds(false)}
                >
                  Cancel
                </button>
              )}
              {(config.apiUrl || config.apiToken) && (
                <button
                  type="button"
                  className="md-btn md-btn-outlined sm"
                  onClick={() => {
                    onClearCredentials();
                    setTokenInput('');
                  }}
                >
                  Clear
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="md-stack" style={{ gap: 12 }}>
            <div
              className="md-row"
              style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}
            >
              <div className="md-muted">
                Connected as <strong>{config.clientName}</strong> ·{' '}
                <span className="mono">{config.apiUrl}</span>
              </div>
              <div className="md-row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="md-btn md-btn-text sm"
                  onClick={() => setEditingCreds(true)}
                >
                  Edit Connection
                </button>
                <button
                  type="button"
                  className="md-btn md-btn-outlined sm"
                  onClick={onClearCredentials}
                >
                  Clear
                </button>
              </div>
            </div>

            <div
              className="md-row"
              style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}
            >
              <MdSwitch
                checked={config.autoStreamEnabled}
                onChange={onAutoStreamChange}
                label="Auto-stream rides to Cloud"
              />

              <div className="md-row" style={{ gap: 8 }}>
                {!isStreaming ? (
                  <button
                    type="button"
                    className="md-btn md-btn-filled sm"
                    onClick={() => void onStartStream()}
                  >
                    <RecordDotIcon size={14} />
                    Start Stream
                  </button>
                ) : (
                  <button
                    type="button"
                    className="md-btn md-btn-danger sm"
                    onClick={() => void onStopStream()}
                  >
                    <StopIcon size={14} />
                    Stop &amp; Finalize
                  </button>
                )}
              </div>
            </div>

            {isStreaming && (
              <div className="md-cloud-stream-status">
                <span>
                  Ride <code>{streamState.rideId?.slice(0, 12)}</code>
                </span>
                <span>
                  {streamState.wsConnected
                    ? 'WS Live'
                    : streamState.usingHttpFallback
                      ? 'HTTP Chunk Fallback'
                      : 'Connecting WS…'}
                </span>
                <span>
                  {streamState.linesSent.toLocaleString()} lines · {streamState.chunksSent} chunks
                  {streamState.pendingLines > 0 ? ` · ${streamState.pendingLines} queued` : ''}
                </span>
                {latestSnapshot && <span>{latestSnapshot.packet_count} pkts analyzed</span>}
              </div>
            )}

            <div className="md-cloud-meta-wrap">
              <button
                type="button"
                className="md-btn md-btn-text sm"
                onClick={() => setShowMeta((v) => !v)}
              >
                {showMeta ? 'Hide Ride Metadata' : 'Edit Ride Metadata'}
              </button>

              {showMeta && (
                <div className="md-cloud-form-grid" style={{ marginTop: 10 }}>
                  <div className="md-field-group">
                    <label className="md-field-label" htmlFor="cloud-meta-bike">
                      Bike
                    </label>
                    <input
                      id="cloud-meta-bike"
                      type="text"
                      className="md-input"
                      value={meta.bike ?? ''}
                      onChange={(e) => onMetadataChange({ bike: e.target.value })}
                    />
                  </div>
                  <div className="md-field-group">
                    <label className="md-field-label" htmlFor="cloud-meta-tire">
                      Tire
                    </label>
                    <input
                      id="cloud-meta-tire"
                      type="text"
                      className="md-input"
                      value={meta.tire ?? ''}
                      onChange={(e) => onMetadataChange({ tire: e.target.value })}
                    />
                  </div>
                  <div className="md-field-group">
                    <label className="md-field-label" htmlFor="cloud-meta-psi">
                      Tire Pressure (psi)
                    </label>
                    <input
                      id="cloud-meta-psi"
                      type="number"
                      className="md-input"
                      value={meta.tirePressurePsi ?? ''}
                      onChange={(e) =>
                        onMetadataChange({ tirePressurePsi: parseOptionalNumber(e.target.value) })
                      }
                    />
                  </div>
                  <div className="md-field-group">
                    <label className="md-field-label" htmlFor="cloud-meta-weight">
                      Rider Weight (kg)
                    </label>
                    <input
                      id="cloud-meta-weight"
                      type="number"
                      step="0.1"
                      className="md-input"
                      value={meta.riderWeightKg ?? ''}
                      onChange={(e) =>
                        onMetadataChange({ riderWeightKg: parseOptionalNumber(e.target.value) })
                      }
                    />
                  </div>
                  <div className="md-field-group">
                    <label className="md-field-label" htmlFor="cloud-meta-pm">
                      PM Model
                    </label>
                    <input
                      id="cloud-meta-pm"
                      type="text"
                      className="md-input"
                      value={meta.pmModel ?? ''}
                      onChange={(e) => onMetadataChange({ pmModel: e.target.value })}
                    />
                  </div>
                  <div className="md-field-group">
                    <label className="md-field-label" htmlFor="cloud-meta-temp">
                      Room Temp (°C)
                    </label>
                    <input
                      id="cloud-meta-temp"
                      type="number"
                      step="0.5"
                      className="md-input"
                      value={meta.roomTempC ?? ''}
                      onChange={(e) =>
                        onMetadataChange({ roomTempC: parseOptionalNumber(e.target.value) })
                      }
                    />
                  </div>
                  <div className="md-field-group">
                    <label className="md-field-label" htmlFor="cloud-meta-controller">
                      Controller
                    </label>
                    <input
                      id="cloud-meta-controller"
                      type="text"
                      className="md-input"
                      placeholder="PWA / Zwift / Head unit"
                      value={meta.controller ?? ''}
                      onChange={(e) => onMetadataChange({ controller: e.target.value })}
                    />
                  </div>
                  <div className="md-field-group">
                    <label className="md-field-label" htmlFor="cloud-meta-notes">
                      Notes
                    </label>
                    <input
                      id="cloud-meta-notes"
                      type="text"
                      className="md-input"
                      value={meta.notes ?? ''}
                      onChange={(e) => onMetadataChange({ notes: e.target.value })}
                    />
                  </div>
                  <div className="md-field-group" style={{ justifyContent: 'flex-end' }}>
                    <MdSwitch
                      checked={Boolean(meta.pmZeroOffsetDone)}
                      onChange={(checked) => onMetadataChange({ pmZeroOffsetDone: checked })}
                      label="PM zero-offset done"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
