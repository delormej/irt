import { useMemo, useRef, useState } from 'react';
import type { CloudStreamStateSnapshot } from '../cloud/cloudStreamManager';
import {
  CalibrationAnalyzeResponse,
  CloudConfig,
  CloudStreamStatus,
  FirmwareRecommendedSettings,
  FleetAnalyticsResponse,
  LiveAnalysisSnapshot,
  LogUploadProgress,
  LogUploadSummary,
  QUICK_MARKER_PRESETS,
  RideManifest,
  RideSummaryReport,
  RideUserMetadata,
} from '../cloud/cloudTypes';
import {
  DEFAULT_FLEET_CHART_LAYOUT,
  buildSeriesGeometry,
  computeBarWidthPct,
  formatBytesShort,
  formatDateTimeShort,
  formatDurationCompact,
  formatShortDate,
  formatSigned,
  formatValue,
  getBiasTone,
  getRmseTone,
  getWithin5PctTone,
  getZoneDisplayLabel,
} from './cloudConsoleHelpers';
import { CloudSyncCard } from './CloudSyncCard';
import { LiveErgAnalysisCard } from './LiveErgAnalysisCard';
import {
  CheckIcon,
  CloudIcon,
  DownloadIcon,
  InfoIcon,
  InsightsIcon,
  ReplayIcon,
  ScienceIcon,
  UploadIcon,
  WarningIcon,
} from './m3/Icons';

export interface CloudConsoleViewProps {
  config: CloudConfig;
  isConfigured: boolean;
  status: CloudStreamStatus;
  streamState: CloudStreamStateSnapshot;
  isStreaming: boolean;
  verifyBusy: boolean;
  verifyNotice: string | null;
  cloudError: string | null;
  latestSnapshot: LiveAnalysisSnapshot | null;
  recentRides: RideManifest[];
  loadingRides: boolean;
  fleetAnalytics: FleetAnalyticsResponse | null;
  loadingFleet: boolean;
  selectedRideId: string | null;
  selectedRideSummary: RideSummaryReport | null;
  selectedRideLive: LiveAnalysisSnapshot | null;
  loadingRideDetail: boolean;
  rideDetailError: string | null;
  calBusy: boolean;
  calResult: CalibrationAnalyzeResponse | null;
  calError: string | null;
  uploadingLogs: boolean;
  uploadProgress: LogUploadProgress | null;
  uploadSummary: LogUploadSummary | null;
  canApplySettings: boolean;
  onSaveAndVerify: (apiUrl: string, apiToken: string, clientName: string) => Promise<boolean>;
  onClearCredentials: () => void;
  onAutoStreamChange: (enabled: boolean) => void;
  onMetadataChange: (patch: Partial<RideUserMetadata>) => void;
  onStartStream: () => Promise<unknown>;
  onStopStream: () => Promise<unknown>;
  onSendMarker: (label: string, details?: Record<string, unknown>) => void;
  onRefreshRides: () => Promise<void>;
  onSelectRide: (rideId: string | null, manifestHint?: RideManifest) => Promise<void>;
  onImportRideFiles: (files: FileList | File[]) => Promise<void>;
  onClearUploadSummary: () => void;
  onDownloadRide: (rideId: string) => Promise<void>;
  onAnalyzeRide: (rideId: string) => Promise<unknown>;
  onApplyCloudSettings: (settings: FirmwareRecommendedSettings) => Promise<void>;
  onClearError: () => void;
}

type TrendMode = 'tracking' | 'drift';

function renderMetadataChips(meta?: RideUserMetadata | null): Array<{ label: string; value: string }> {
  if (!meta) return [];
  const chips: Array<{ label: string; value: string }> = [];
  if (meta.bike) chips.push({ label: 'Bike', value: meta.bike });
  if (meta.tire) chips.push({ label: 'Tire', value: meta.tire });
  if (typeof meta.tirePressurePsi === 'number') {
    chips.push({ label: 'Pressure', value: `${meta.tirePressurePsi} psi` });
  }
  if (typeof meta.riderWeightKg === 'number') {
    chips.push({ label: 'Weight', value: `${meta.riderWeightKg} kg` });
  }
  if (meta.pmModel) chips.push({ label: 'PM', value: meta.pmModel });
  if (meta.pmZeroOffsetDone !== undefined) {
    chips.push({ label: 'PM Zero', value: meta.pmZeroOffsetDone ? 'Done' : 'Skipped' });
  }
  if (typeof meta.roomTempC === 'number') {
    chips.push({ label: 'Room', value: `${meta.roomTempC} °C` });
  }
  if (meta.controller) chips.push({ label: 'Controller', value: meta.controller });
  if (meta.magnetType) chips.push({ label: 'Magnets', value: meta.magnetType });
  if (meta.notes) chips.push({ label: 'Notes', value: meta.notes });
  return chips;
}

export function CloudConsoleView({
  config,
  isConfigured,
  status,
  streamState,
  isStreaming,
  verifyBusy,
  verifyNotice,
  cloudError,
  latestSnapshot,
  recentRides,
  loadingRides,
  fleetAnalytics,
  loadingFleet,
  selectedRideId,
  selectedRideSummary,
  selectedRideLive,
  loadingRideDetail,
  rideDetailError,
  calBusy,
  calResult,
  calError,
  uploadingLogs,
  uploadProgress,
  uploadSummary,
  canApplySettings,
  onSaveAndVerify,
  onClearCredentials,
  onAutoStreamChange,
  onMetadataChange,
  onStartStream,
  onStopStream,
  onSendMarker,
  onRefreshRides,
  onSelectRide,
  onImportRideFiles,
  onClearUploadSummary,
  onDownloadRide,
  onAnalyzeRide,
  onApplyCloudSettings,
  onClearError,
}: CloudConsoleViewProps) {
  const [trendMode, setTrendMode] = useState<TrendMode>('tracking');
  const [markerNote, setMarkerNote] = useState('');
  const [applyingCal, setApplyingCal] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const fleetRides = fleetAnalytics?.rides ?? [];
  const layout = DEFAULT_FLEET_CHART_LAYOUT;

  const primarySeries = useMemo(() => {
    if (trendMode === 'tracking') {
      return buildSeriesGeometry(fleetRides, (r) => r.steady_rmse_3s_w, layout, { min: 0 });
    }
    return buildSeriesGeometry(fleetRides, (r) => r.rls_c0_w, layout);
  }, [fleetRides, layout, trendMode]);

  const secondarySeries = useMemo(() => {
    if (trendMode === 'tracking') {
      return buildSeriesGeometry(fleetRides, (r) => r.within_5w_pct, layout, {
        min: 0,
        max: 100,
      });
    }
    return buildSeriesGeometry(fleetRides, (r) => r.rls_kappa, layout);
  }, [fleetRides, layout, trendMode]);

  const hasChartData = primarySeries.points.length > 0 || secondarySeries.points.length > 0;

  const selectedManifest = useMemo(
    () => recentRides.find((r) => r.ride_id === selectedRideId) ?? null,
    [recentRides, selectedRideId],
  );

  const zoneEntries = useMemo(() => {
    if (!selectedRideSummary) return [];
    const entries = Object.entries(selectedRideSummary.zone_biases_w);
    const maxAbs = Math.max(5, ...entries.map(([, v]) => Math.abs(v)));
    return entries.map(([zone, value]) => ({
      zone,
      label: getZoneDisplayLabel(zone),
      value,
      pct: computeBarWidthPct(Math.abs(value), maxAbs),
      tone: getBiasTone(value),
    }));
  }, [selectedRideSummary]);

  const metadataChips = useMemo(
    () => renderMetadataChips(selectedRideSummary?.metadata ?? selectedManifest?.metadata),
    [selectedRideSummary?.metadata, selectedManifest?.metadata],
  );

  const hasCalRecommended = Boolean(
    calResult &&
      (calResult.recommended_settings.drag !== undefined &&
        calResult.recommended_settings.drag !== null ||
        calResult.recommended_settings.rr !== undefined &&
          calResult.recommended_settings.rr !== null),
  );

  const handleQuickMarker = (presetId: string, markerLabel: string) => {
    if (presetId === 'note') {
      const text = markerNote.trim();
      onSendMarker(markerLabel, text ? { note: text } : undefined);
      setMarkerNote('');
      return;
    }
    onSendMarker(markerLabel);
  };

  const handleApplyCal = async () => {
    if (!calResult) return;
    setApplyingCal(true);
    try {
      await onApplyCloudSettings(calResult.recommended_settings);
    } finally {
      setApplyingCal(false);
    }
  };

  return (
    <div className="md-stack md-cloud-console">
      {/* 1. Live ERG & Model Feedback */}
      <LiveErgAnalysisCard snapshot={latestSnapshot} streaming={isStreaming} />

      {isStreaming && (
        <section className="md-card md-cloud-marker-bar" aria-label="Live stream markers">
          <div className="md-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
            <div className="md-row" style={{ flexWrap: 'wrap', gap: 6 }}>
              <span className="md-field-label" style={{ marginRight: 4 }}>
                Quick Markers
              </span>
              {QUICK_MARKER_PRESETS.filter((p) => p.id !== 'note').map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className="md-btn md-btn-tonal sm"
                  onClick={() => handleQuickMarker(preset.id, preset.markerLabel)}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <div className="md-row" style={{ gap: 6 }}>
              <input
                type="text"
                className="md-input"
                placeholder="Marker note…"
                value={markerNote}
                onChange={(e) => setMarkerNote(e.target.value)}
                style={{ width: 170, padding: '6px 10px' }}
              />
              <button
                type="button"
                className="md-btn md-btn-outlined sm"
                onClick={() => handleQuickMarker('note', 'note')}
              >
                Note
              </button>
            </div>
          </div>
        </section>
      )}

      {/* 2. Fleet ERG & Model Trends */}
      {isConfigured && (
        <section className="md-card" id="cloud-fleet-analytics">
          <div className="md-card-header">
            <div className="md-card-title-group">
              <span className="md-card-icon">
                <InsightsIcon size={22} />
              </span>
              <div>
                <h2>Fleet ERG &amp; Model Trends</h2>
                <span className="md-muted">
                  Cross-ride summary across {fleetAnalytics?.total_rides ?? 0} cloud rides ·{' '}
                  {formatDurationCompact(fleetAnalytics?.total_duration_s)} total
                </span>
              </div>
            </div>
            <div className="md-row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <div className="md-cloud-segmented" role="tablist" aria-label="Trend chart metric">
                <button
                  type="button"
                  role="tab"
                  aria-selected={trendMode === 'tracking'}
                  className={`md-btn sm ${trendMode === 'tracking' ? 'md-btn-tonal' : 'md-btn-text'}`}
                  onClick={() => setTrendMode('tracking')}
                >
                  Tracking
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={trendMode === 'drift'}
                  className={`md-btn sm ${trendMode === 'drift' ? 'md-btn-tonal' : 'md-btn-text'}`}
                  onClick={() => setTrendMode('drift')}
                >
                  Model Drift
                </button>
              </div>
              <button
                type="button"
                className="md-btn md-btn-text sm"
                disabled={loadingRides || loadingFleet}
                onClick={() => void onRefreshRides()}
              >
                <ReplayIcon size={15} />
                {loadingRides || loadingFleet ? 'Refreshing…' : 'Refresh'}
              </button>
            </div>
          </div>

          <div className="md-cloud-metrics-grid">
            <div className="md-metric">
              <div className="md-metric-label">Rides / PM Rides</div>
              <div className="md-metric-value">
                {fleetAnalytics ? `${fleetAnalytics.finalized_rides} / ${fleetAnalytics.pm_rides}` : '—'}
              </div>
              <div className="md-metric-sub">
                {fleetAnalytics ? `${fleetAnalytics.total_rides} total stored` : 'Loading…'}
              </div>
            </div>

            <div className="md-metric">
              <div className="md-metric-label">Mean Bias</div>
              <div className={`md-metric-value md-cloud-tone-${getBiasTone(fleetAnalytics?.mean_steady_bias_w)}`}>
                {formatSigned(fleetAnalytics?.mean_steady_bias_w, 1, ' W')}
              </div>
              <div className="md-metric-sub">Target within ±3 W</div>
            </div>

            <div className="md-metric">
              <div className="md-metric-label">Mean 3 s RMSE</div>
              <div className={`md-metric-value md-cloud-tone-${getRmseTone(fleetAnalytics?.mean_steady_rmse_3s_w)}`}>
                {formatValue(fleetAnalytics?.mean_steady_rmse_3s_w, 1, ' W')}
              </div>
              <div className="md-metric-sub">Steady ERG vs PM</div>
            </div>

            <div className="md-metric">
              <div className="md-metric-label">Mean % ±5 W</div>
              <div className={`md-metric-value md-cloud-tone-${getWithin5PctTone(fleetAnalytics?.mean_within_5w_pct)}`}>
                {formatValue(fleetAnalytics?.mean_within_5w_pct, 0, '%')}
              </div>
              <div className="md-metric-sub">Time on target</div>
            </div>

            <div className="md-metric">
              <div className="md-metric-label">Mean t₅ Settle</div>
              <div className="md-metric-value">
                {formatValue(fleetAnalytics?.mean_step_settle_t5_s, 1, ' s')}
              </div>
              <div className="md-metric-sub">Step response settle</div>
            </div>

            <div className="md-metric">
              <div className="md-metric-label">Mean PM Lag τ</div>
              <div className="md-metric-value">
                {formatValue(fleetAnalytics?.mean_pm_lag_s, 2, ' s')}
              </div>
              <div className="md-metric-sub">Cross-correlation lag</div>
            </div>

            <div className="md-metric">
              <div className="md-metric-label">θ Stability (σ)</div>
              <div className="md-metric-value mono md-cloud-compact-val">
                {fleetAnalytics?.theta_drift_c0_std_w !== null &&
                fleetAnalytics?.theta_drift_c0_std_w !== undefined
                  ? `c₀ ${fleetAnalytics.theta_drift_c0_std_w.toFixed(1)} W`
                  : '—'}
              </div>
              <div className="md-metric-sub mono">
                κ σ:{' '}
                {fleetAnalytics?.theta_drift_kappa_std !== null &&
                fleetAnalytics?.theta_drift_kappa_std !== undefined
                  ? fleetAnalytics.theta_drift_kappa_std.toFixed(3)
                  : '—'}
              </div>
            </div>
          </div>

          {fleetAnalytics?.latest_rls_theta && (
            <div className="md-cloud-rls-strip">
              <span className="md-cloud-rls-label">Latest RLS θ</span>
              <span className="mono">
                c₀ {formatSigned(fleetAnalytics.latest_rls_theta.c0_w, 1, ' W')} · δF{' '}
                {formatSigned(fleetAnalytics.latest_rls_theta.delta_f_n, 2, ' N')} · κ{' '}
                {formatSigned(fleetAnalytics.latest_rls_theta.kappa, 3)}
              </span>
              <span className="md-muted">
                n={fleetAnalytics.latest_rls_theta.update_count}
              </span>
            </div>
          )}

          <div className="md-cloud-chart-wrap">
            {hasChartData ? (
              <>
                <div className="md-cloud-chart-legend">
                  <span className="md-cloud-legend-item primary">
                    <span className="md-cloud-legend-swatch primary" />
                    {trendMode === 'tracking' ? '3 s RMSE (W, left axis)' : 'RLS c₀ offset (W, left axis)'}
                  </span>
                  <span className="md-cloud-legend-item secondary">
                    <span className="md-cloud-legend-swatch secondary" />
                    {trendMode === 'tracking' ? 'Within ±5 W (%, right axis)' : 'RLS κ scale (right axis)'}
                  </span>
                </div>
                <svg
                  className="md-cloud-chart-svg"
                  viewBox={`0 0 ${layout.width} ${layout.height}`}
                  role="img"
                  aria-label={
                    trendMode === 'tracking'
                      ? 'Fleet ERG tracking trend chart'
                      : 'Fleet RLS model drift trend chart'
                  }
                >
                  {/* Grid lines */}
                  {[0, 0.25, 0.5, 0.75, 1].map((t) => {
                    const y = layout.padTop + t * (layout.height - layout.padTop - layout.padBottom);
                    return (
                      <line
                        key={t}
                        x1={layout.padLeft}
                        x2={layout.width - layout.padRight}
                        y1={y}
                        y2={y}
                        className="md-cloud-chart-grid"
                      />
                    );
                  })}

                  {/* Left axis labels */}
                  {primarySeries.points.length > 0 && (
                    <>
                      <text x={layout.padLeft - 6} y={layout.padTop + 4} textAnchor="end" className="md-cloud-chart-axis primary">
                        {primarySeries.max.toFixed(1)}
                      </text>
                      <text
                        x={layout.padLeft - 6}
                        y={layout.height - layout.padBottom}
                        textAnchor="end"
                        className="md-cloud-chart-axis primary"
                      >
                        {primarySeries.min.toFixed(1)}
                      </text>
                    </>
                  )}

                  {/* Right axis labels */}
                  {secondarySeries.points.length > 0 && (
                    <>
                      <text
                        x={layout.width - layout.padRight + 6}
                        y={layout.padTop + 4}
                        textAnchor="start"
                        className="md-cloud-chart-axis secondary"
                      >
                        {trendMode === 'tracking'
                          ? `${secondarySeries.max.toFixed(0)}%`
                          : secondarySeries.max.toFixed(3)}
                      </text>
                      <text
                        x={layout.width - layout.padRight + 6}
                        y={layout.height - layout.padBottom}
                        textAnchor="start"
                        className="md-cloud-chart-axis secondary"
                      >
                        {trendMode === 'tracking'
                          ? `${secondarySeries.min.toFixed(0)}%`
                          : secondarySeries.min.toFixed(3)}
                      </text>
                    </>
                  )}

                  {/* Secondary polyline */}
                  {secondarySeries.points.length > 1 && (
                    <polyline points={secondarySeries.polyline} className="md-cloud-chart-line secondary" />
                  )}

                  {/* Primary polyline */}
                  {primarySeries.points.length > 1 && (
                    <polyline points={primarySeries.polyline} className="md-cloud-chart-line primary" />
                  )}

                  {/* Data points (clickable to inspect ride) */}
                  {secondarySeries.points.map((pt) => (
                    <circle
                      key={`sec-${pt.rideId}`}
                      cx={pt.x}
                      cy={pt.y}
                      r={selectedRideId === pt.rideId ? 5.5 : 3.5}
                      className={`md-cloud-chart-dot secondary${selectedRideId === pt.rideId ? ' selected' : ''}`}
                      onClick={() => void onSelectRide(pt.rideId)}
                    >
                      <title>
                        {pt.rideId.slice(0, 8)} ({pt.label}):{' '}
                        {trendMode === 'tracking' ? `${pt.value.toFixed(0)}%` : pt.value.toFixed(3)}
                      </title>
                    </circle>
                  ))}
                  {primarySeries.points.map((pt) => (
                    <circle
                      key={`pri-${pt.rideId}`}
                      cx={pt.x}
                      cy={pt.y}
                      r={selectedRideId === pt.rideId ? 5.5 : 4}
                      className={`md-cloud-chart-dot primary${selectedRideId === pt.rideId ? ' selected' : ''}`}
                      onClick={() => void onSelectRide(pt.rideId)}
                    >
                      <title>
                        {pt.rideId.slice(0, 8)} ({pt.label}): {pt.value.toFixed(1)} W
                      </title>
                    </circle>
                  ))}

                  {/* X-axis date ticks (first, middle, last) */}
                  {fleetRides.length > 0 && (
                    <>
                      <text
                        x={layout.padLeft}
                        y={layout.height - 8}
                        textAnchor="start"
                        className="md-cloud-chart-axis"
                      >
                        {formatShortDate(fleetRides[0].created_at)}
                      </text>
                      {fleetRides.length >= 3 && (
                        <text
                          x={layout.width / 2}
                          y={layout.height - 8}
                          textAnchor="middle"
                          className="md-cloud-chart-axis"
                        >
                          {formatShortDate(fleetRides[Math.floor(fleetRides.length / 2)].created_at)}
                        </text>
                      )}
                      {fleetRides.length >= 2 && (
                        <text
                          x={layout.width - layout.padRight}
                          y={layout.height - 8}
                          textAnchor="end"
                          className="md-cloud-chart-axis"
                        >
                          {formatShortDate(fleetRides[fleetRides.length - 1].created_at)}
                        </text>
                      )}
                    </>
                  )}
                </svg>
              </>
            ) : (
              <div className="md-muted" style={{ padding: '14px 4px' }}>
                No trend points yet. Stream and finalize rides with power-meter data to populate
                tracking and RLS model drift charts.
              </div>
            )}
          </div>
        </section>
      )}

      {/* 3. Cloud Ride History & Interactive Ride Report Inspector */}
      {isConfigured && (
        <section
          className="md-card"
          id="cloud-ride-history"
          onDragOver={(e) => {
            e.preventDefault();
            if (!isDragOver) setIsDragOver(true);
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target || !e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setIsDragOver(false);
            }
          }}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragOver(false);
            if (!uploadingLogs && e.dataTransfer?.files?.length) {
              void onImportRideFiles(e.dataTransfer.files);
            }
          }}
        >
          <div className="md-card-header">
            <div className="md-card-title-group">
              <span className="md-card-icon">
                <CloudIcon size={22} />
              </span>
              <div>
                <h2>Cloud Ride History &amp; Report Inspector</h2>
                <span className="md-muted">
                  {recentRides.length} rides stored · select a ride to inspect ERG metrics, zone
                  bias, model comparison, and calibration fit
                </span>
              </div>
            </div>
            <div className="md-row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".jsonl,.jsonl.gz,.ndjson,.gz,.csv"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const files = e.target.files;
                  if (files && files.length > 0) {
                    void onImportRideFiles(files);
                  }
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                className="md-btn md-btn-tonal sm"
                disabled={uploadingLogs}
                onClick={() => fileInputRef.current?.click()}
              >
                <UploadIcon size={15} />
                {uploadingLogs ? 'Uploading…' : 'Upload Logs'}
              </button>
              <button
                type="button"
                className="md-btn md-btn-text sm"
                disabled={loadingRides}
                onClick={() => void onRefreshRides()}
              >
                <ReplayIcon size={15} />
                {loadingRides ? 'Refreshing…' : 'Refresh'}
              </button>
            </div>
          </div>

          <div className={`md-cloud-dropzone${isDragOver ? ' is-drag-over' : ''}`}>
            <span>
              {isDragOver
                ? 'Drop files to import into Cloud Ride History'
                : 'Drop local .jsonl, .jsonl.gz, or .csv logs here, or click Upload Logs'}
            </span>
            <span className="md-muted">Deduplicated automatically by SHA-256</span>
          </div>

          {uploadingLogs && uploadProgress && (
            <div className="md-banner info" role="status" style={{ marginBottom: 12 }}>
              <span className="md-banner-icon">
                <InfoIcon size={16} />
              </span>
              <span>
                Uploading {uploadProgress.current} of {uploadProgress.total}:{' '}
                <strong className="mono">{uploadProgress.filename}</strong>…
              </span>
            </div>
          )}

          {uploadSummary && !uploadingLogs && (
            <div
              className={`md-banner ${uploadSummary.failed.length > 0 ? 'error' : 'info'}`}
              role="status"
              style={{ marginBottom: 12 }}
            >
              <span className="md-banner-icon">
                {uploadSummary.failed.length > 0 ? (
                  <WarningIcon size={16} />
                ) : (
                  <CheckIcon size={16} />
                )}
              </span>
              <span style={{ flex: 1 }}>
                {uploadSummary.imported} imported
                {uploadSummary.deduplicated > 0
                  ? ` · ${uploadSummary.deduplicated} duplicate${uploadSummary.deduplicated === 1 ? '' : 's'} skipped`
                  : ''}
                {uploadSummary.failed.length > 0
                  ? ` · ${uploadSummary.failed.length} failed (${uploadSummary.failed
                      .map((f) => `${f.filename}: ${f.error}`)
                      .join('; ')})`
                  : ''}
              </span>
              <button
                type="button"
                className="md-btn md-btn-text sm"
                onClick={onClearUploadSummary}
              >
                Dismiss
              </button>
            </div>
          )}

          {calError && (
            <div className="md-banner error" role="alert" style={{ marginBottom: 12 }}>
              <span className="md-banner-icon">
                <WarningIcon size={16} />
              </span>
              <span>{calError}</span>
            </div>
          )}

          {calResult && (
            <div className="md-cloud-cal-result" style={{ marginBottom: 12 }}>
              <div className="md-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <strong>
                  <CheckIcon size={14} /> Calibration Fit ({calResult.mode} · {calResult.magnet_type})
                </strong>
                <div className="md-row" style={{ gap: 8 }}>
                  <span className="md-muted mono">{calResult.cal_id.slice(0, 12)}</span>
                  {hasCalRecommended && (
                    <button
                      type="button"
                      className="md-btn md-btn-filled sm"
                      disabled={!canApplySettings || applyingCal}
                      onClick={() => void handleApplyCal()}
                      title={
                        canApplySettings
                          ? 'Write recommended drag and rolling resistance to connected trainer'
                          : 'Connect trainer to apply settings'
                      }
                    >
                      {applyingCal ? 'Applying…' : 'Apply Drag/RR'}
                    </button>
                  )}
                </div>
              </div>
              <div className="mono md-cloud-cal-values" style={{ marginTop: 6 }}>
                drag={calResult.recommended_settings.drag ?? '—'} · rr=
                {calResult.recommended_settings.rr ?? '—'} · gap_offset=
                {calResult.recommended_settings.gap_offset ?? '—'} · k_gap=
                {calResult.recommended_settings.k_gap ?? '—'}
              </div>
              {calResult.warnings.length > 0 && (
                <div className="md-muted" style={{ marginTop: 4 }}>
                  Warnings: {calResult.warnings.join(' · ')}
                </div>
              )}
            </div>
          )}

          {recentRides.length === 0 ? (
            <div className="md-muted">No cloud rides uploaded yet.</div>
          ) : (
            <div className="md-cloud-rides-list">
              {recentRides.map((ride) => {
                const isSelected = selectedRideId === ride.ride_id;
                return (
                  <div
                    key={ride.ride_id}
                    className={`md-cloud-ride-row${isSelected ? ' is-selected' : ''}`}
                  >
                    <div className="md-cloud-ride-info">
                      <span className="mono">
                        <strong>{ride.ride_id.slice(0, 12)}</strong>
                      </span>
                      <span className={`md-chip sm ${ride.status === 'streaming' ? 'ok' : ''}`}>
                        {ride.status}
                      </span>
                      <span className="md-chip sm">{ride.magnet_type}</span>
                      {ride.source_filename && (
                        <span
                          className="md-muted mono md-cloud-source-file"
                          title={ride.source_filename}
                        >
                          {ride.source_filename}
                        </span>
                      )}
                      <span className="md-muted">
                        {formatDateTimeShort(ride.created_at)} · {ride.transport.toUpperCase()} ·{' '}
                        {ride.line_count.toLocaleString()} lines ·{' '}
                        {formatBytesShort(ride.compressed_bytes || ride.raw_bytes)}
                      </span>
                    </div>
                    <div className="md-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className={`md-btn sm ${isSelected ? 'md-btn-filled' : 'md-btn-tonal'}`}
                        onClick={() => void onSelectRide(isSelected ? null : ride.ride_id, ride)}
                      >
                        <InsightsIcon size={14} />
                        {isSelected ? 'Hide' : 'Inspect'}
                      </button>
                      <button
                        type="button"
                        className="md-btn md-btn-outlined sm"
                        onClick={() => void onDownloadRide(ride.ride_id)}
                        title="Download raw JSONL"
                      >
                        <DownloadIcon size={14} />
                        JSONL
                      </button>
                      <button
                        type="button"
                        className="md-btn md-btn-outlined sm"
                        disabled={calBusy}
                        onClick={() => void onAnalyzeRide(ride.ride_id)}
                        title="Run cloud calibration fit"
                      >
                        <ScienceIcon size={14} />
                        Calibration Fit
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Selected Ride Inspector Panel */}
          {selectedRideId && (
            <div className="md-cloud-inspector">
              <div className="md-cloud-inspector-header">
                <div>
                  <h3>
                    Ride Report · <span className="mono">{selectedRideId.slice(0, 12)}</span>
                  </h3>
                  {selectedManifest && (
                    <span className="md-muted">
                      {formatDateTimeShort(selectedManifest.created_at)} ·{' '}
                      {selectedManifest.client_name} · {selectedManifest.transport.toUpperCase()} ·{' '}
                      {selectedManifest.magnet_type} magnets
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  className="md-btn md-btn-text sm"
                  onClick={() => void onSelectRide(null)}
                >
                  Close
                </button>
              </div>

              {loadingRideDetail && (
                <div className="md-muted" style={{ padding: '12px 0' }}>
                  Loading ride report…
                </div>
              )}

              {rideDetailError && (
                <div className="md-banner error" role="alert">
                  <span className="md-banner-icon">
                    <WarningIcon size={16} />
                  </span>
                  <span>{rideDetailError}</span>
                </div>
              )}

              {!loadingRideDetail && !rideDetailError && selectedRideSummary && (
                <div className="md-stack" style={{ gap: 14 }}>
                  {/* Headline metrics */}
                  <div className="md-cloud-metrics-grid">
                    <div className="md-metric">
                      <div className="md-metric-label">Duration</div>
                      <div className="md-metric-value">
                        {formatDurationCompact(selectedRideSummary.duration_s)}
                      </div>
                      <div className="md-metric-sub">
                        {selectedRideSummary.total_packets.toLocaleString()} pkts ·{' '}
                        {selectedRideSummary.marker_count} markers
                      </div>
                    </div>

                    <div className="md-metric">
                      <div className="md-metric-label">Steady Bias</div>
                      <div
                        className={`md-metric-value md-cloud-tone-${getBiasTone(selectedRideSummary.baseline_a0.steady_bias_w)}`}
                      >
                        {formatSigned(selectedRideSummary.baseline_a0.steady_bias_w, 1, ' W')}
                      </div>
                      <div className="md-metric-sub">
                        {selectedRideSummary.baseline_a0.steady_samples} steady samples
                      </div>
                    </div>

                    <div className="md-metric">
                      <div className="md-metric-label">3 s RMSE</div>
                      <div
                        className={`md-metric-value md-cloud-tone-${getRmseTone(selectedRideSummary.baseline_a0.steady_rmse_3s_w)}`}
                      >
                        {formatValue(selectedRideSummary.baseline_a0.steady_rmse_3s_w, 1, ' W')}
                      </div>
                      <div className="md-metric-sub">
                        ±5 W: {formatValue(selectedRideSummary.baseline_a0.within_5w_pct, 0, '%')} ·
                        ±10 W: {formatValue(selectedRideSummary.baseline_a0.within_10w_pct, 0, '%')}
                      </div>
                    </div>

                    <div className="md-metric">
                      <div className="md-metric-label">PM Lag τ</div>
                      <div className="md-metric-value">
                        {formatValue(selectedRideSummary.pm_lag_a2_s, 2, ' s')}
                      </div>
                      <div className="md-metric-sub">
                        r = {formatValue(selectedRideSummary.pm_lag_a2_corr, 2)} · Floor{' '}
                        {formatValue(selectedRideSummary.rider_floor_a9_3s_std_w, 1, ' W')}
                      </div>
                    </div>
                  </div>

                  {/* Metadata chips */}
                  {metadataChips.length > 0 && (
                    <div className="md-cloud-chip-row">
                      {metadataChips.map((chip) => (
                        <span key={chip.label} className="md-chip sm">
                          <strong>{chip.label}:</strong> {chip.value}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Per-zone bias breakdown */}
                  {zoneEntries.length > 0 && (
                    <div className="md-stack" style={{ gap: 6 }}>
                      <div className="md-field-label">Per-Zone Steady Bias</div>
                      <div className="md-cloud-zone-list">
                        {zoneEntries.map((z) => (
                          <div key={z.zone} className="md-cloud-zone-row">
                            <span className="md-cloud-zone-label">{z.label}</span>
                            <div className="md-cloud-zone-track">
                              <div
                                className={`md-cloud-zone-fill tone-${z.tone}`}
                                style={{ width: `${z.pct}%` }}
                              />
                            </div>
                            <span className={`mono md-cloud-zone-val md-cloud-tone-${z.tone}`}>
                              {formatSigned(z.value, 1, ' W')}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Model comparison table */}
                  {selectedRideSummary.model_comparison_a3.length > 0 && (
                    <div className="md-stack" style={{ gap: 6 }}>
                      <div className="md-field-label">Model Comparison</div>
                      <div className="md-cloud-table-wrap">
                        <table className="md-cloud-table">
                          <thead>
                            <tr>
                              <th>Model</th>
                              <th>Samples</th>
                              <th>Bias</th>
                              <th>RMSE</th>
                              <th>MAE</th>
                            </tr>
                          </thead>
                          <tbody>
                            {selectedRideSummary.model_comparison_a3.map((row) => (
                              <tr key={row.name}>
                                <td>{row.name}</td>
                                <td className="mono">{row.n_samples.toLocaleString()}</td>
                                <td className="mono">{formatSigned(row.bias_w, 1, ' W')}</td>
                                <td className="mono">{formatValue(row.rmse_w, 1, ' W')}</td>
                                <td className="mono">{formatValue(row.mae_w, 1, ' W')}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* ERG Step Responses */}
                  {selectedRideSummary.steps.length > 0 && (
                    <div className="md-stack" style={{ gap: 6 }}>
                      <div className="md-field-label">
                        ERG Step Responses ({selectedRideSummary.steps.length})
                      </div>
                      <div className="md-cloud-table-wrap">
                        <table className="md-cloud-table">
                          <thead>
                            <tr>
                              <th>#</th>
                              <th>Time</th>
                              <th>Step</th>
                              <th>ΔW</th>
                              <th>t₅ Settle</th>
                              <th>Overshoot</th>
                              <th>Status</th>
                            </tr>
                          </thead>
                          <tbody>
                            {selectedRideSummary.steps.map((step) => (
                              <tr key={step.index}>
                                <td className="mono">{step.index}</td>
                                <td className="mono">{formatDurationCompact(step.t_s)}</td>
                                <td className="mono">
                                  {Math.round(step.from_w)} → {Math.round(step.to_w)} W
                                </td>
                                <td className="mono">{formatSigned(step.delta_w, 0, ' W')}</td>
                                <td className="mono">{formatValue(step.settle_t5_s, 1, ' s')}</td>
                                <td className="mono">{formatSigned(step.overshoot_w, 1, ' W')}</td>
                                <td>
                                  <span className={`md-chip sm ${step.settled ? 'ok' : 'warn'}`}>
                                    {step.settled ? 'Settled' : 'Open'}
                                  </span>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* Disturbance Recoveries */}
                  {selectedRideSummary.disturbances.length > 0 && (
                    <div className="md-stack" style={{ gap: 6 }}>
                      <div className="md-field-label">
                        Disturbance Recoveries ({selectedRideSummary.disturbances.length})
                      </div>
                      <div className="md-cloud-table-wrap">
                        <table className="md-cloud-table">
                          <thead>
                            <tr>
                              <th>#</th>
                              <th>Time</th>
                              <th>Kind</th>
                              <th>Target</th>
                              <th>Recovery</th>
                              <th>Detail</th>
                            </tr>
                          </thead>
                          <tbody>
                            {selectedRideSummary.disturbances.map((d) => (
                              <tr key={d.index}>
                                <td className="mono">{d.index}</td>
                                <td className="mono">{formatDurationCompact(d.t_s)}</td>
                                <td>
                                  <span className="md-chip sm">{d.kind}</span>
                                </td>
                                <td className="mono">{Math.round(d.target_w)} W</td>
                                <td className="mono">
                                  {d.recovered ? formatValue(d.recovery_s, 1, ' s') : 'Unrecovered'}
                                </td>
                                <td className="md-muted">{d.detail ?? '—'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* Actionable Feedback */}
                  {selectedRideSummary.feedback.length > 0 && (
                    <div className="md-stack" style={{ gap: 4 }}>
                      <div className="md-field-label">Ride Feedback</div>
                      <ul className="md-cloud-feedback-list">
                        {selectedRideSummary.feedback.map((item) => (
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
                    </div>
                  )}
                </div>
              )}

              {!loadingRideDetail && !rideDetailError && !selectedRideSummary && selectedRideLive && (
                <div className="md-stack" style={{ gap: 8 }}>
                  <div className="md-muted">
                    This ride has not been finalized yet — showing latest live analysis snapshot.
                  </div>
                  <LiveErgAnalysisCard snapshot={selectedRideLive} streaming={false} />
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* 4. Cloud Connection & Streaming Settings */}
      <CloudSyncCard
        config={config}
        isConfigured={isConfigured}
        status={status}
        streamState={streamState}
        isStreaming={isStreaming}
        verifyBusy={verifyBusy}
        verifyNotice={verifyNotice}
        cloudError={cloudError}
        latestSnapshot={latestSnapshot}
        onSaveAndVerify={onSaveAndVerify}
        onClearCredentials={onClearCredentials}
        onAutoStreamChange={onAutoStreamChange}
        onMetadataChange={onMetadataChange}
        onStartStream={onStartStream}
        onStopStream={onStopStream}
        onClearError={onClearError}
      />
    </div>
  );
}
