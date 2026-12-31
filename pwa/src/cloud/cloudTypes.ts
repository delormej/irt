/**
 * Shared TypeScript types matching backend/src/irt_cloud/schemas.py
 * for hosted calibration fitting & live ERG telemetry analysis.
 *
 * Uses a shared Bearer API token stored locally by the user.
 */

export type MagnetTypeLiteral = 'large' | 'small';
export type RideTransportLiteral = 'ant' | 'ble' | 'mixed';
export type CalibrationMode = 'coastdown' | 'full';

export interface AuthVerifyResponse {
  ok: true;
  service: string;
  version: string;
}

export interface RideUserMetadata {
  bike?: string;
  tire?: string;
  tirePressurePsi?: number;
  riderWeightKg?: number;
  pmModel?: string;
  pmAntId?: number;
  pmZeroOffsetDone?: boolean;
  roomTempC?: number;
  controller?: string;
  magnetType?: MagnetTypeLiteral;
  notes?: string;
}

export interface CreateRideRequest {
  transport: RideTransportLiteral;
  magnet_type: MagnetTypeLiteral;
  client_name?: string;
  started_at?: string;
  metadata?: RideUserMetadata;
  session_meta?: Record<string, unknown>;
}

export interface RideManifest {
  ride_id: string;
  client_name: string;
  status: 'streaming' | 'finalized';
  transport: RideTransportLiteral;
  magnet_type: MagnetTypeLiteral;
  created_at: string;
  updated_at: string;
  finalized_at?: string | null;
  date_prefix: string;
  storage_prefix: string;
  chunk_count: number;
  line_count: number;
  raw_bytes: number;
  compressed_bytes: number;
  metadata?: RideUserMetadata | null;
  summary_available: boolean;
  source_filename?: string | null;
  content_sha256?: string | null;
}

export interface CreateRideResponse {
  ride_id: string;
  manifest: RideManifest;
  ws_path: string;
}

export interface RideListResponse {
  rides: RideManifest[];
}

export interface ChunkUploadResponse {
  ride_id: string;
  chunk_index: number;
  lines_accepted: number;
  compressed_bytes: number;
  analysis?: LiveAnalysisSnapshot | null;
}

export interface LiveFeedbackItem {
  id: string;
  severity: 'info' | 'ok' | 'warn' | 'alert';
  category: 'tracking' | 'step' | 'model' | 'pm' | 'servo' | 'thermal' | 'metadata';
  message: string;
}

export interface LiveTelemetryState {
  elapsed_s: number;
  speed_mps?: number | null;
  servo_pos?: number | null;
  erg_target_w?: number | null;
  pm_watts?: number | null;
  trainer_watts?: number | null;
  model_watts?: number | null;
  cadence_rpm?: number | null;
  drum_delta_t_c: number;
  pm_paired?: boolean | null;
  zone?: 'mag_off' | 'light' | 'high' | null;
}

export interface LiveRlsTheta {
  c0_w: number;
  delta_f_n: number;
  kappa: number;
  trace_p: number;
  update_count: number;
  rmse_raw_w?: number | null;
  rmse_corrected_w?: number | null;
}

export interface StepEventSummary {
  index: number;
  t_s: number;
  from_w: number;
  to_w: number;
  delta_w: number;
  settle_t5_s?: number | null;
  overshoot_w?: number | null;
  settled: boolean;
}

export interface DisturbanceEventSummary {
  index: number;
  t_s: number;
  kind: 'cadence' | 'shift' | 'marker';
  target_w: number;
  detail?: string | null;
  recovery_s?: number | null;
  recovered: boolean;
}

export interface LiveRollingMetrics {
  steady_samples: number;
  steady_bias_w?: number | null;
  steady_rmse_3s_w?: number | null;
  within_5w_pct?: number | null;
  within_10w_pct?: number | null;
  cross_zone_spread_w?: number | null;
  servo_moves_per_min?: number | null;
  step_count: number;
  latest_step_settle_t5_s?: number | null;
  mean_step_settle_t5_s?: number | null;
  latest_step_overshoot_w?: number | null;
  disturbance_count: number;
  latest_disturbance_recovery_s?: number | null;
}

export interface LiveAnalysisSnapshot {
  ride_id: string;
  updated_at: string;
  lines_processed: number;
  packet_count: number;
  marker_count: number;
  telemetry: LiveTelemetryState;
  metrics: LiveRollingMetrics;
  rls_theta: LiveRlsTheta;
  pm_lag_s?: number | null;
  feedback: LiveFeedbackItem[];
}

export interface ModelComparisonEntry {
  name: string;
  n_samples: number;
  bias_w?: number | null;
  rmse_w?: number | null;
  mae_w?: number | null;
}

export interface RideSummaryReport {
  ride_id: string;
  generated_at: string;
  magnet_type: MagnetTypeLiteral;
  duration_s: number;
  total_lines: number;
  total_packets: number;
  marker_count: number;
  has_pm_data: boolean;
  baseline_a0: LiveRollingMetrics;
  pm_lag_a2_s?: number | null;
  pm_lag_a2_corr?: number | null;
  rls_theta: LiveRlsTheta;
  model_comparison_a3: ModelComparisonEntry[];
  rider_floor_a9_3s_std_w?: number | null;
  zone_biases_w: Record<string, number>;
  steps: StepEventSummary[];
  disturbances: DisturbanceEventSummary[];
  feedback: LiveFeedbackItem[];
  metadata?: RideUserMetadata | null;
}

export interface FinalizeRideRequest {
  ended_at?: string;
  final_packet_count?: number;
}

export interface FinalizeRideResponse {
  ride_id: string;
  manifest: RideManifest;
  summary: RideSummaryReport;
  raw_jsonl_path: string;
  summary_path: string;
}

export interface ImportRideResponse extends FinalizeRideResponse {
  deduplicated: boolean;
  source_filename?: string | null;
}

export interface LogUploadProgress {
  current: number;
  total: number;
  filename: string;
}

export interface LogUploadSummary {
  imported: number;
  deduplicated: number;
  failed: Array<{ filename: string; error: string }>;
}

export interface CalibrationAnalyzeRideRequest {
  ride_id: string;
  magnet_type?: MagnetTypeLiteral;
  mode: CalibrationMode;
}

export interface FirmwareRecommendedSettings {
  drag?: number | null;
  rr?: number | null;
  gap_offset?: number | null;
  k_gap?: number | null;
  m_eff?: number | null;
}

export interface CalibrationAnalyzeResponse {
  cal_id: string;
  created_at: string;
  source_name: string;
  mode: CalibrationMode;
  magnet_type: MagnetTypeLiteral;
  storage_prefix: string;
  recommended_settings: FirmwareRecommendedSettings;
  coastdown: Record<string, unknown>;
  eddy_fit?: Record<string, unknown> | null;
  warnings: string[];
}

export interface FleetRidePoint {
  ride_id: string;
  created_at: string;
  client_name: string;
  transport: RideTransportLiteral;
  magnet_type: MagnetTypeLiteral;
  duration_s: number;
  has_pm_data: boolean;
  steady_bias_w?: number | null;
  steady_rmse_3s_w?: number | null;
  within_5w_pct?: number | null;
  within_10w_pct?: number | null;
  cross_zone_spread_w?: number | null;
  mean_step_settle_t5_s?: number | null;
  pm_lag_s?: number | null;
  rls_c0_w?: number | null;
  rls_delta_f_n?: number | null;
  rls_kappa?: number | null;
  rls_updates: number;
  rider_floor_3s_std_w?: number | null;
}

export interface FleetAnalyticsResponse {
  total_rides: number;
  finalized_rides: number;
  pm_rides: number;
  total_duration_s: number;
  mean_steady_bias_w?: number | null;
  mean_steady_rmse_3s_w?: number | null;
  mean_within_5w_pct?: number | null;
  mean_step_settle_t5_s?: number | null;
  mean_pm_lag_s?: number | null;
  latest_rls_theta?: LiveRlsTheta | null;
  theta_drift_c0_std_w?: number | null;
  theta_drift_kappa_std?: number | null;
  rides: FleetRidePoint[];
}

export type CloudWsServerMessage =
  | { type: 'auth_ok'; ride_id: string }
  | {
      type: 'ack';
      chunk_index?: number;
      lines_accepted?: number;
      total_lines?: number;
    }
  | { type: 'analysis'; snapshot: LiveAnalysisSnapshot }
  | { type: 'finalized'; summary: RideSummaryReport; manifest?: RideManifest }
  | { type: 'pong'; ts?: number }
  | { type: 'error'; code?: string; message?: string; detail?: string };

export type CloudStreamStatus =
  | 'unconfigured'
  | 'ready'
  | 'connecting'
  | 'streaming'
  | 'reconnecting'
  | 'error';

export interface CloudConfig {
  apiUrl: string;
  apiToken: string;
  clientName: string;
  autoStreamEnabled: boolean;
  rideMetadata: RideUserMetadata;
}

export interface QuickMarkerPreset {
  id: string;
  label: string;
  markerLabel: string;
}

export const QUICK_MARKER_PRESETS: readonly QuickMarkerPreset[] = [
  { id: 'cadence', label: 'Cadence', markerLabel: 'cadence_change' },
  { id: 'shift', label: 'Shift', markerLabel: 'shift_event' },
  { id: 'stand', label: 'Stand', markerLabel: 'stand' },
  { id: 'sit', label: 'Sit', markerLabel: 'sit' },
  { id: 'sprint', label: 'Sprint', markerLabel: 'sprint' },
  { id: 'note', label: 'Note', markerLabel: 'note' },
] as const;
