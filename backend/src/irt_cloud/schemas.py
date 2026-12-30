"""Shared Pydantic v2 API & WebSocket schemas for IRT Cloud Backend."""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, Field


# =============================================================================
# Health
# =============================================================================


class HealthResponse(BaseModel):
    status: Literal["ok"] = "ok"
    service: str = "irt-emotion-api"
    version: str = "0.1.0"
    storage_backend: str
    region: str


# =============================================================================
# Auth (Shared Bearer API Token)
# =============================================================================


class AuthVerifyResponse(BaseModel):
    ok: Literal[True] = True
    service: str = "irt-emotion-api"
    version: str = "0.1.0"


# =============================================================================
# Ride Metadata, Telemetry & Live Analysis
# =============================================================================


class RideUserMetadata(BaseModel):
    bike: Optional[str] = None
    tire: Optional[str] = None
    tirePressurePsi: Optional[float] = None
    riderWeightKg: Optional[float] = None
    pmModel: Optional[str] = None
    pmAntId: Optional[int] = None
    pmZeroOffsetDone: Optional[bool] = None
    roomTempC: Optional[float] = None
    controller: Optional[str] = None
    magnetType: Literal["large", "small"] = "large"
    notes: Optional[str] = None


class CreateRideRequest(BaseModel):
    transport: Literal["ant", "ble", "mixed"] = "ant"
    magnet_type: Literal["large", "small"] = "large"
    started_at: Optional[str] = None
    client_name: Optional[str] = None
    metadata: Optional[RideUserMetadata] = None
    session_meta: Optional[Dict[str, Any]] = None


class RideManifest(BaseModel):
    ride_id: str
    client_name: str = "pwa"
    status: Literal["streaming", "finalized"] = "streaming"
    transport: Literal["ant", "ble", "mixed"] = "ant"
    magnet_type: Literal["large", "small"] = "large"
    created_at: str
    updated_at: str
    finalized_at: Optional[str] = None
    date_prefix: str  # YYYY/MM/DD
    storage_prefix: str  # rides/YYYY/MM/DD/<ride_id>
    chunk_count: int = 0
    line_count: int = 0
    raw_bytes: int = 0
    compressed_bytes: int = 0
    metadata: Optional[RideUserMetadata] = None
    summary_available: bool = False
    source_filename: Optional[str] = None
    content_sha256: Optional[str] = None


class CreateRideResponse(BaseModel):
    ride_id: str
    manifest: RideManifest
    ws_path: str


class RideListResponse(BaseModel):
    rides: List[RideManifest]


class ChunkUploadResponse(BaseModel):
    ride_id: str
    chunk_index: int
    lines_accepted: int
    compressed_bytes: int
    analysis: Optional["LiveAnalysisSnapshot"] = None


class LiveFeedbackItem(BaseModel):
    id: str
    severity: Literal["info", "ok", "warn", "alert"]
    category: Literal["tracking", "step", "model", "pm", "servo", "thermal", "metadata"]
    message: str


class LiveTelemetryState(BaseModel):
    elapsed_s: float = 0.0
    speed_mps: Optional[float] = None
    servo_pos: Optional[float] = None
    erg_target_w: Optional[float] = None
    pm_watts: Optional[float] = None
    trainer_watts: Optional[float] = None
    model_watts: Optional[float] = None
    cadence_rpm: Optional[float] = None
    drum_delta_t_c: float = 0.0
    pm_paired: Optional[bool] = None
    zone: Optional[Literal["mag_off", "light", "high"]] = None


class LiveRlsTheta(BaseModel):
    c0_w: float = 0.0
    delta_f_n: float = 0.0
    kappa: float = 0.0
    trace_p: float = 0.0
    update_count: int = 0
    rmse_raw_w: Optional[float] = None
    rmse_corrected_w: Optional[float] = None


class StepEventSummary(BaseModel):
    index: int
    t_s: float
    from_w: float
    to_w: float
    delta_w: float
    settle_t5_s: Optional[float] = None
    overshoot_w: Optional[float] = None
    settled: bool = False


class DisturbanceEventSummary(BaseModel):
    index: int
    t_s: float
    kind: Literal["cadence", "shift", "marker"]
    target_w: float
    detail: Optional[str] = None
    recovery_s: Optional[float] = None
    recovered: bool = False


class LiveRollingMetrics(BaseModel):
    steady_samples: int = 0
    steady_bias_w: Optional[float] = None
    steady_rmse_3s_w: Optional[float] = None
    within_5w_pct: Optional[float] = None
    within_10w_pct: Optional[float] = None
    cross_zone_spread_w: Optional[float] = None
    servo_moves_per_min: Optional[float] = None
    step_count: int = 0
    latest_step_settle_t5_s: Optional[float] = None
    mean_step_settle_t5_s: Optional[float] = None
    latest_step_overshoot_w: Optional[float] = None
    disturbance_count: int = 0
    latest_disturbance_recovery_s: Optional[float] = None


class LiveAnalysisSnapshot(BaseModel):
    ride_id: str
    updated_at: str
    lines_processed: int = 0
    packet_count: int = 0
    marker_count: int = 0
    telemetry: LiveTelemetryState = Field(default_factory=LiveTelemetryState)
    metrics: LiveRollingMetrics = Field(default_factory=LiveRollingMetrics)
    rls_theta: LiveRlsTheta = Field(default_factory=LiveRlsTheta)
    pm_lag_s: Optional[float] = None
    feedback: List[LiveFeedbackItem] = Field(default_factory=list)


class ModelComparisonEntry(BaseModel):
    name: str
    n_samples: int
    bias_w: Optional[float] = None
    rmse_w: Optional[float] = None
    mae_w: Optional[float] = None


class RideSummaryReport(BaseModel):
    ride_id: str
    generated_at: str
    magnet_type: Literal["large", "small"] = "large"
    duration_s: float = 0.0
    total_lines: int = 0
    total_packets: int = 0
    marker_count: int = 0
    has_pm_data: bool = False
    baseline_a0: LiveRollingMetrics = Field(default_factory=LiveRollingMetrics)
    pm_lag_a2_s: Optional[float] = None
    pm_lag_a2_corr: Optional[float] = None
    rls_theta: LiveRlsTheta = Field(default_factory=LiveRlsTheta)
    model_comparison_a3: List[ModelComparisonEntry] = Field(default_factory=list)
    rider_floor_a9_3s_std_w: Optional[float] = None
    zone_biases_w: Dict[str, float] = Field(default_factory=dict)
    steps: List[StepEventSummary] = Field(default_factory=list)
    disturbances: List[DisturbanceEventSummary] = Field(default_factory=list)
    feedback: List[LiveFeedbackItem] = Field(default_factory=list)
    metadata: Optional[RideUserMetadata] = None


class FinalizeRideRequest(BaseModel):
    ended_at: Optional[str] = None
    final_packet_count: Optional[int] = None


class FinalizeRideResponse(BaseModel):
    ride_id: str
    manifest: RideManifest
    summary: RideSummaryReport
    raw_jsonl_path: str
    summary_path: str


class ImportRideResponse(FinalizeRideResponse):
    deduplicated: bool = False
    source_filename: Optional[str] = None


# =============================================================================
# Hosted Calibration Analysis API
# =============================================================================


class CalibrationAnalyzeRideRequest(BaseModel):
    ride_id: str
    magnet_type: Optional[Literal["large", "small"]] = None
    mode: Literal["coastdown", "full"] = "coastdown"


class FirmwareRecommendedSettings(BaseModel):
    drag: Optional[float] = None
    rr: Optional[float] = None
    gap_offset: Optional[int] = None
    k_gap: Optional[float] = None
    m_eff: Optional[float] = None


class CalibrationAnalyzeResponse(BaseModel):
    cal_id: str
    created_at: str
    source_name: str
    mode: Literal["coastdown", "full"]
    magnet_type: Literal["large", "small"]
    storage_prefix: str
    recommended_settings: FirmwareRecommendedSettings = Field(
        default_factory=FirmwareRecommendedSettings
    )
    coastdown: Dict[str, Any] = Field(default_factory=dict)
    eddy_fit: Optional[Dict[str, Any]] = None
    warnings: List[str] = Field(default_factory=list)


# =============================================================================
# Cross-Ride Fleet Analytics
# =============================================================================


class FleetRidePoint(BaseModel):
    ride_id: str
    created_at: str
    client_name: str = "pwa"
    transport: Literal["ant", "ble", "mixed"] = "ant"
    magnet_type: Literal["large", "small"] = "large"
    duration_s: float = 0.0
    has_pm_data: bool = False
    steady_bias_w: Optional[float] = None
    steady_rmse_3s_w: Optional[float] = None
    within_5w_pct: Optional[float] = None
    within_10w_pct: Optional[float] = None
    cross_zone_spread_w: Optional[float] = None
    mean_step_settle_t5_s: Optional[float] = None
    pm_lag_s: Optional[float] = None
    rls_c0_w: Optional[float] = None
    rls_delta_f_n: Optional[float] = None
    rls_kappa: Optional[float] = None
    rls_updates: int = 0
    rider_floor_3s_std_w: Optional[float] = None


class FleetAnalyticsResponse(BaseModel):
    total_rides: int = 0
    finalized_rides: int = 0
    pm_rides: int = 0
    total_duration_s: float = 0.0
    mean_steady_bias_w: Optional[float] = None
    mean_steady_rmse_3s_w: Optional[float] = None
    mean_within_5w_pct: Optional[float] = None
    mean_step_settle_t5_s: Optional[float] = None
    mean_pm_lag_s: Optional[float] = None
    latest_rls_theta: Optional[LiveRlsTheta] = None
    theta_drift_c0_std_w: Optional[float] = None
    theta_drift_kappa_std: Optional[float] = None
    rides: List[FleetRidePoint] = Field(default_factory=list)
