/**
 * REST client for the IRT Cloud Backend (hosted calibration & live telemetry).
 *
 * Authenticates via a user-configured Shared Bearer API Token (`Authorization: Bearer <token>`).
 * No static secrets are embedded in the bundle.
 */

import type {
  AuthVerifyResponse,
  CalibrationAnalyzeResponse,
  CalibrationAnalyzeRideRequest,
  CalibrationMode,
  ChunkUploadResponse,
  CreateRideRequest,
  CreateRideResponse,
  FinalizeRideRequest,
  FinalizeRideResponse,
  FleetAnalyticsResponse,
  ImportRideResponse,
  LiveAnalysisSnapshot,
  MagnetTypeLiteral,
  RideListResponse,
  RideSummaryReport,
} from './cloudTypes';

/** Normalize a backend base URL (trimmed, no trailing slashes). */
export function normalizeApiUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/g, '');
}

/** Convert an HTTP(S) API base URL + ws path into a WS(S) URL (never puts tokens in query string). */
export function buildWebSocketUrl(apiUrl: string, wsPath: string): string {
  const base = normalizeApiUrl(apiUrl);
  const wsBase = base.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
  const path = wsPath.startsWith('/') ? wsPath : `/${wsPath}`;
  return `${wsBase}${path}`;
}

export class CloudApiError extends Error {
  readonly status: number;
  readonly detail?: string;

  constructor(message: string, status: number, detail?: string) {
    super(message);
    this.name = 'CloudApiError';
    this.status = status;
    this.detail = detail;
  }
}

export interface CloudClientOptions {
  apiUrl: string;
  apiToken: string;
  fetchFn?: typeof fetch;
}

async function readErrorDetail(res: Response): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return `${res.status} ${res.statusText}`;
    try {
      const json = JSON.parse(text) as { detail?: unknown; message?: unknown; error?: unknown };
      if (typeof json.detail === 'string') return json.detail;
      if (typeof json.message === 'string') return json.message;
      if (typeof json.error === 'string') return json.error;
    } catch {
      // Plain text error body
    }
    return text.slice(0, 300);
  } catch {
    return `${res.status} ${res.statusText}`;
  }
}

export class CloudClient {
  private apiUrl: string;
  private apiToken: string;
  private readonly fetchFn: typeof fetch;

  constructor(options: CloudClientOptions) {
    this.apiUrl = normalizeApiUrl(options.apiUrl);
    this.apiToken = options.apiToken.trim();
    this.fetchFn = options.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
  }

  get baseUrl(): string {
    return this.apiUrl;
  }

  get hasCredentials(): boolean {
    return Boolean(this.apiUrl && this.apiToken);
  }

  setConfig(apiUrl: string, apiToken: string): void {
    this.apiUrl = normalizeApiUrl(apiUrl);
    this.apiToken = apiToken.trim();
  }

  /** Return the configured Bearer API token (used for WS first-frame auth). */
  async getAccessToken(): Promise<string> {
    if (!this.apiToken) {
      throw new Error('Cloud API token is not configured.');
    }
    return this.apiToken;
  }

  private async authedFetch(path: string, init: RequestInit = {}): Promise<Response> {
    if (!this.apiUrl) {
      throw new Error('Cloud API URL is not configured.');
    }
    if (!this.apiToken) {
      throw new Error('Cloud API token is not configured.');
    }
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${this.apiToken}`);

    const url = path.startsWith('http')
      ? path
      : `${this.apiUrl}${path.startsWith('/') ? path : `/${path}`}`;
    return this.fetchFn(url, { ...init, headers });
  }

  private async authedJson<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    if (init.body && !headers.has('Content-Type') && !(init.body instanceof FormData)) {
      headers.set('Content-Type', 'application/json');
    }
    const res = await this.authedFetch(path, { ...init, headers });
    if (!res.ok) {
      const detail = await readErrorDetail(res);
      throw new CloudApiError(`Cloud request failed (${res.status}): ${detail}`, res.status, detail);
    }
    return (await res.json()) as T;
  }

  /** Verify backend URL & Bearer API token via `GET /api/v1/auth/verify`. */
  async verifyConnection(): Promise<AuthVerifyResponse> {
    return this.authedJson<AuthVerifyResponse>('/api/v1/auth/verify', {
      method: 'GET',
    });
  }

  async createRide(req: CreateRideRequest): Promise<CreateRideResponse> {
    return this.authedJson<CreateRideResponse>('/api/v1/rides', {
      method: 'POST',
      body: JSON.stringify(req),
    });
  }

  async uploadChunk(
    rideId: string,
    lines: string[],
    chunkIndex: number,
  ): Promise<ChunkUploadResponse> {
    return this.authedJson<ChunkUploadResponse>(
      `/api/v1/rides/${encodeURIComponent(rideId)}/chunks`,
      {
        method: 'POST',
        body: JSON.stringify({
          chunk_index: chunkIndex,
          lines,
        }),
      },
    );
  }

  async finalizeRide(
    rideId: string,
    req: FinalizeRideRequest = {},
  ): Promise<FinalizeRideResponse> {
    return this.authedJson<FinalizeRideResponse>(
      `/api/v1/rides/${encodeURIComponent(rideId)}/finalize`,
      {
        method: 'POST',
        body: JSON.stringify(req),
      },
    );
  }

  async listRides(limit = 20): Promise<RideListResponse> {
    return this.authedJson<RideListResponse>(`/api/v1/rides?limit=${encodeURIComponent(limit)}`, {
      method: 'GET',
    });
  }

  async getRideAnalysis(rideId: string): Promise<LiveAnalysisSnapshot> {
    return this.authedJson<LiveAnalysisSnapshot>(
      `/api/v1/rides/${encodeURIComponent(rideId)}/analysis`,
      { method: 'GET' },
    );
  }

  async getRideSummary(rideId: string): Promise<RideSummaryReport> {
    return this.authedJson<RideSummaryReport>(
      `/api/v1/rides/${encodeURIComponent(rideId)}/summary`,
      { method: 'GET' },
    );
  }

  async getFleetAnalytics(limit = 25): Promise<FleetAnalyticsResponse> {
    return this.authedJson<FleetAnalyticsResponse>(
      `/api/v1/analytics/fleet?limit=${encodeURIComponent(limit)}`,
      { method: 'GET' },
    );
  }

  async downloadRideJsonl(rideId: string): Promise<{ filename: string; content: string }> {
    const encoded = encodeURIComponent(rideId);
    const res = await this.authedFetch(`/api/v1/rides/${encoded}/raw`, { method: 'GET' });
    if (!res.ok) {
      const detail = await readErrorDetail(res);
      throw new CloudApiError(`Download failed: ${detail}`, res.status, detail);
    }
    const content = await res.text();
    const disposition = res.headers.get('Content-Disposition') ?? '';
    const match = /filename="?([^";]+)"?/i.exec(disposition);
    const filename = match?.[1] ?? `irt-ride-${rideId}.jsonl`;
    return { filename, content };
  }

  /** Run hosted calibration fitting on an existing cloud ride (`POST /api/v1/calibration/analyze` JSON). */
  async analyzeRideCalibration(
    rideId: string,
    opts?: { magnetType?: MagnetTypeLiteral; mode?: CalibrationMode },
  ): Promise<CalibrationAnalyzeResponse> {
    const body: CalibrationAnalyzeRideRequest = {
      ride_id: rideId,
      mode: opts?.mode ?? 'coastdown',
      ...(opts?.magnetType ? { magnet_type: opts.magnetType } : {}),
    };
    return this.authedJson<CalibrationAnalyzeResponse>('/api/v1/calibration/analyze', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  /** Upload a Calibration Lab CSV for hosted fitting (`POST /api/v1/calibration/analyze` multipart). */
  async uploadCalibrationCsv(
    fileName: string,
    csvContent: string,
    opts?: { magnetType?: MagnetTypeLiteral; mode?: CalibrationMode },
  ): Promise<CalibrationAnalyzeResponse> {
    const form = new FormData();
    form.append('file', new Blob([csvContent], { type: 'text/csv' }), fileName);
    form.append('mode', opts?.mode ?? 'coastdown');
    if (opts?.magnetType) {
      form.append('magnet_type', opts.magnetType);
    }
    return this.authedJson<CalibrationAnalyzeResponse>('/api/v1/calibration/analyze', {
      method: 'POST',
      body: form,
    });
  }

  /** Upload a local ride or calibration log (.jsonl, .jsonl.gz, .csv) via `POST /api/v1/rides/import`. */
  async importRideFile(
    file: Blob,
    fileName: string,
    opts?: { clientName?: string; magnetType?: MagnetTypeLiteral; deduplicate?: boolean },
  ): Promise<ImportRideResponse> {
    const form = new FormData();
    form.append('file', file, fileName);
    if (opts?.clientName?.trim()) {
      form.append('client_name', opts.clientName.trim());
    }
    if (opts?.magnetType) {
      form.append('magnet_type', opts.magnetType);
    }
    if (opts?.deduplicate !== undefined) {
      form.append('deduplicate', opts.deduplicate ? 'true' : 'false');
    }
    return this.authedJson<ImportRideResponse>('/api/v1/rides/import', {
      method: 'POST',
      body: form,
    });
  }
}
