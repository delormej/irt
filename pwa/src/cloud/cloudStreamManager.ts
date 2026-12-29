/**
 * Resilient live telemetry streamer for Phase 20 rides.
 *
 * - Authenticates WebSocket using `{ type: 'auth', token }` as the FIRST JSON frame
 *   (never puts tokens in query strings).
 * - Buffers incoming JSONL lines and flushes batches every ~1 s or 15 lines.
 * - Retries dropped WebSocket connections with exponential backoff.
 * - Falls back automatically to `POST /api/v1/rides/{ride_id}/chunks` whenever WS
 *   is unavailable so ride telemetry is never lost.
 * - Finalizes cleanly on stop/disconnect.
 */

import { buildWebSocketUrl, type CloudClient } from './cloudClient';
import type {
  CloudStreamStatus,
  CloudWsServerMessage,
  CreateRideRequest,
  FinalizeRideResponse,
  LiveAnalysisSnapshot,
  RideSummaryReport,
} from './cloudTypes';

export interface WebSocketLike {
  readonly readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export const WS_READY_OPEN = 1;
export const DEFAULT_FLUSH_INTERVAL_MS = 1000;
export const DEFAULT_BATCH_LINE_LIMIT = 15;
export const DEFAULT_RECONNECT_BASE_MS = 1000;
export const DEFAULT_RECONNECT_MAX_MS = 30_000;
export const MAX_BUFFERED_LINES = 10_000;

export interface CloudStreamStateSnapshot {
  status: CloudStreamStatus;
  rideId: string | null;
  wsConnected: boolean;
  linesSent: number;
  chunksSent: number;
  pendingLines: number;
  lastError: string | null;
  lastAckedChunkIndex: number | null;
  usingHttpFallback: boolean;
}

export interface CloudStreamManagerOptions {
  client: CloudClient;
  webSocketFactory?: (url: string) => WebSocketLike;
  flushIntervalMs?: number;
  batchLineLimit?: number;
  reconnectBaseDelayMs?: number;
  reconnectMaxDelayMs?: number;
  onStateChange?: (state: CloudStreamStateSnapshot) => void;
  onAnalysis?: (snapshot: LiveAnalysisSnapshot) => void;
  onFinalized?: (summary: RideSummaryReport) => void;
  onError?: (message: string) => void;
}

function defaultWebSocketFactory(url: string): WebSocketLike {
  if (typeof WebSocket === 'undefined') {
    throw new Error('WebSocket is not available in this runtime.');
  }
  return new WebSocket(url) as unknown as WebSocketLike;
}

export class CloudStreamManager {
  private readonly client: CloudClient;
  private readonly webSocketFactory: (url: string) => WebSocketLike;
  private readonly flushIntervalMs: number;
  private readonly batchLineLimit: number;
  private readonly reconnectBaseDelayMs: number;
  private readonly reconnectMaxDelayMs: number;
  private readonly onStateChange?: (state: CloudStreamStateSnapshot) => void;
  private readonly onAnalysis?: (snapshot: LiveAnalysisSnapshot) => void;
  private readonly onFinalized?: (summary: RideSummaryReport) => void;
  private readonly onError?: (message: string) => void;

  private status: CloudStreamStatus = 'ready';
  private active = false;
  private stopping = false;
  private rideId: string | null = null;
  private wsPath: string | null = null;
  private ws: WebSocketLike | null = null;
  private wsAuthed = false;
  private startedMs = 0;
  private nextChunkIndex = 0;
  private lastAckedChunkIndex: number | null = null;
  private linesSent = 0;
  private chunksSent = 0;
  private lastError: string | null = null;
  private usingHttpFallback = false;
  private reconnectAttempt = 0;
  private buffer: string[] = [];

  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private flushChain: Promise<void> = Promise.resolve();

  constructor(options: CloudStreamManagerOptions) {
    this.client = options.client;
    this.webSocketFactory = options.webSocketFactory ?? defaultWebSocketFactory;
    this.flushIntervalMs = options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS;
    this.batchLineLimit = options.batchLineLimit ?? DEFAULT_BATCH_LINE_LIMIT;
    this.reconnectBaseDelayMs = options.reconnectBaseDelayMs ?? DEFAULT_RECONNECT_BASE_MS;
    this.reconnectMaxDelayMs = options.reconnectMaxDelayMs ?? DEFAULT_RECONNECT_MAX_MS;
    this.onStateChange = options.onStateChange;
    this.onAnalysis = options.onAnalysis;
    this.onFinalized = options.onFinalized;
    this.onError = options.onError;
  }

  get isActive(): boolean {
    return this.active;
  }

  get currentRideId(): string | null {
    return this.rideId;
  }

  get state(): CloudStreamStateSnapshot {
    return {
      status: this.status,
      rideId: this.rideId,
      wsConnected: Boolean(this.ws && this.wsAuthed && this.ws.readyState === WS_READY_OPEN),
      linesSent: this.linesSent,
      chunksSent: this.chunksSent,
      pendingLines: this.buffer.length,
      lastError: this.lastError,
      lastAckedChunkIndex: this.lastAckedChunkIndex,
      usingHttpFallback: this.usingHttpFallback,
    };
  }

  private emitState(): void {
    this.onStateChange?.(this.state);
  }

  private reportError(message: string): void {
    this.lastError = message;
    this.onError?.(message);
    this.emitState();
  }

  async start(request: CreateRideRequest): Promise<string> {
    if (this.active) {
      return this.rideId ?? '';
    }

    this.stopping = false;
    this.lastError = null;
    this.buffer = [];
    this.nextChunkIndex = 0;
    this.lastAckedChunkIndex = null;
    this.linesSent = 0;
    this.chunksSent = 0;
    this.reconnectAttempt = 0;
    this.usingHttpFallback = false;
    this.startedMs = Date.now();
    this.status = 'connecting';
    this.emitState();

    try {
      const created = await this.client.createRide(request);
      this.rideId = created.ride_id;
      this.wsPath = created.ws_path || `/api/v1/rides/${encodeURIComponent(created.ride_id)}/stream`;
      this.active = true;
      this.emitState();

      this.startFlushTimer();
      void this.connectWebSocket();
      return created.ride_id;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.status = 'error';
      this.reportError(msg);
      throw err;
    }
  }

  enqueueLine(line: string): void {
    if (!this.active || this.stopping) return;
    if (!line) return;
    this.buffer.push(line);
    if (this.buffer.length > MAX_BUFFERED_LINES) {
      this.buffer.splice(0, this.buffer.length - MAX_BUFFERED_LINES);
    }
    if (this.buffer.length >= this.batchLineLimit) {
      void this.flush();
    }
  }

  enqueueMarker(label: string, details?: Record<string, unknown>, nowMs = Date.now()): void {
    if (!this.active || this.stopping) return;
    const rec: Record<string, unknown> = {
      v: 1,
      type: 'marker',
      tsMs: nowMs,
      elapsedMs: Math.max(0, nowMs - this.startedMs),
      label,
    };
    if (details && Object.keys(details).length > 0) {
      rec.details = details;
    }
    this.enqueueLine(JSON.stringify(rec));
  }

  flush(drainAll = false): Promise<void> {
    this.flushChain = this.flushChain
      .then(() => this.performFlush(drainAll))
      .catch(() => {
        // Errors are tracked inside performFlush
      });
    return this.flushChain;
  }

  private async performFlush(drainAll: boolean): Promise<void> {
    if (!this.rideId || this.buffer.length === 0) return;

    while (this.buffer.length > 0) {
      const count = drainAll
        ? this.buffer.length
        : Math.min(this.batchLineLimit, this.buffer.length);
      const batch = this.buffer.splice(0, count);
      const chunkIndex = this.nextChunkIndex;
      this.nextChunkIndex += 1;

      const sentViaWs = this.trySendWsBatch(batch, chunkIndex);
      if (sentViaWs) {
        this.usingHttpFallback = false;
        this.linesSent += batch.length;
        this.chunksSent += 1;
        this.emitState();
        if (!drainAll) break;
        continue;
      }

      // HTTP chunk fallback so ride telemetry is never lost when WS is down
      try {
        this.usingHttpFallback = true;
        const resp = await this.client.uploadChunk(this.rideId, batch, chunkIndex);
        this.linesSent += resp.lines_accepted ?? batch.length;
        this.chunksSent += 1;
        this.lastAckedChunkIndex = resp.chunk_index ?? chunkIndex;
        if (resp.analysis) {
          this.onAnalysis?.(resp.analysis);
        }
        this.emitState();
      } catch (err) {
        // Put the failed batch back at the front and restore chunk index order
        this.buffer.unshift(...batch);
        this.nextChunkIndex = Math.min(this.nextChunkIndex, chunkIndex);
        const msg = err instanceof Error ? err.message : String(err);
        this.reportError(`Upload failed (will retry): ${msg}`);
        break;
      }

      if (!drainAll) break;
    }
  }

  private trySendWsBatch(lines: string[], chunkIndex: number): boolean {
    if (!this.ws || !this.wsAuthed || this.ws.readyState !== WS_READY_OPEN) {
      return false;
    }
    try {
      this.ws.send(
        JSON.stringify({
          type: 'lines',
          lines,
          chunk_index: chunkIndex,
        }),
      );
      return true;
    } catch {
      return false;
    }
  }

  private startFlushTimer(): void {
    this.stopFlushTimer();
    this.flushTimer = setInterval(() => {
      if (this.buffer.length > 0) {
        void this.flush(false);
      }
    }, this.flushIntervalMs);
  }

  private stopFlushTimer(): void {
    if (this.flushTimer !== null) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (!this.active || this.stopping) return;
    if (this.reconnectTimer !== null) return;

    const exp = Math.min(this.reconnectAttempt, 6);
    const delay = Math.min(
      this.reconnectMaxDelayMs,
      this.reconnectBaseDelayMs * Math.pow(2, exp),
    );
    this.reconnectAttempt += 1;
    this.status = 'reconnecting';
    this.usingHttpFallback = true;
    this.emitState();

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.active && !this.stopping) {
        void this.connectWebSocket();
      }
    }, delay);
  }

  private async connectWebSocket(): Promise<void> {
    if (!this.active || this.stopping || !this.wsPath) return;

    let token: string;
    try {
      token = await this.client.getAccessToken();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.reportError(`WebSocket auth token failed: ${msg}`);
      this.scheduleReconnect();
      return;
    }

    if (!this.active || this.stopping) return;

    const wsUrl = buildWebSocketUrl(this.client.baseUrl, this.wsPath);
    let socket: WebSocketLike;
    try {
      socket = this.webSocketFactory(wsUrl);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.reportError(`WebSocket unavailable (using HTTP chunks): ${msg}`);
      this.scheduleReconnect();
      return;
    }

    this.ws = socket;
    this.wsAuthed = false;

    socket.onopen = () => {
      if (this.ws !== socket || this.stopping) return;
      try {
        // Security constraint: send JWT as the FIRST JSON frame, never in query string.
        socket.send(JSON.stringify({ type: 'auth', token }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.reportError(`WebSocket auth frame failed: ${msg}`);
        socket.close();
      }
    };

    socket.onmessage = (ev) => {
      if (this.ws !== socket) return;
      this.handleWsMessage(ev.data);
    };

    socket.onerror = () => {
      if (this.ws !== socket || this.stopping) return;
      this.usingHttpFallback = true;
      this.emitState();
    };

    socket.onclose = () => {
      if (this.ws !== socket) return;
      this.ws = null;
      this.wsAuthed = false;
      if (!this.stopping && this.active) {
        this.scheduleReconnect();
      }
    };
  }

  private handleWsMessage(rawData: unknown): void {
    if (typeof rawData !== 'string') return;
    let msg: CloudWsServerMessage;
    try {
      msg = JSON.parse(rawData) as CloudWsServerMessage;
    } catch {
      return;
    }

    switch (msg.type) {
      case 'auth_ok':
        this.wsAuthed = true;
        this.reconnectAttempt = 0;
        this.usingHttpFallback = false;
        this.lastError = null;
        this.status = 'streaming';
        this.emitState();
        if (this.buffer.length > 0) {
          void this.flush(true);
        }
        return;

      case 'ack':
        if (typeof msg.chunk_index === 'number') {
          this.lastAckedChunkIndex = msg.chunk_index;
        }
        this.reconnectAttempt = 0;
        this.emitState();
        return;

      case 'analysis':
        if (msg.snapshot) {
          this.onAnalysis?.(msg.snapshot);
        }
        return;

      case 'finalized':
        if (msg.summary) {
          this.onFinalized?.(msg.summary);
        }
        return;

      case 'pong':
        return;

      case 'error': {
        const detail = msg.message ?? msg.detail ?? 'WebSocket server error';
        this.reportError(detail);
        return;
      }
    }
  }

  async stop(finalPacketCount?: number): Promise<FinalizeRideResponse | null> {
    if (!this.active && !this.rideId) {
      return null;
    }

    const rideId = this.rideId;
    this.stopping = true;
    this.stopFlushTimer();
    this.clearReconnectTimer();

    // Flush all remaining buffered lines before finalizing
    await this.flush(true);

    // Close WebSocket cleanly
    const socket = this.ws;
    this.ws = null;
    this.wsAuthed = false;
    if (socket) {
      try {
        socket.close(1000, 'ride_finalized');
      } catch {
        // Ignore close errors
      }
    }

    let finalized: FinalizeRideResponse | null = null;
    if (rideId) {
      try {
        finalized = await this.client.finalizeRide(rideId, {
          ended_at: new Date().toISOString(),
          ...(finalPacketCount !== undefined ? { final_packet_count: finalPacketCount } : {}),
        });
        if (finalized.summary) {
          this.onFinalized?.(finalized.summary);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.reportError(`Finalize failed: ${msg}`);
      }
    }

    this.active = false;
    this.stopping = false;
    this.rideId = null;
    this.wsPath = null;
    this.usingHttpFallback = false;
    this.status = 'ready';
    this.emitState();
    return finalized;
  }

  dispose(): void {
    this.stopping = true;
    this.stopFlushTimer();
    this.clearReconnectTimer();
    const socket = this.ws;
    this.ws = null;
    this.wsAuthed = false;
    if (socket) {
      try {
        socket.close(1000, 'dispose');
      } catch {
        // Ignore
      }
    }
    this.active = false;
  }
}
