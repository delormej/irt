import { describe, expect, it } from 'vitest';
import type { CloudClient } from './cloudClient';
import {
  CloudStreamManager,
  WS_READY_OPEN,
  type WebSocketLike,
} from './cloudStreamManager';
import type { LiveAnalysisSnapshot, RideSummaryReport } from './cloudTypes';

class FakeWebSocket implements WebSocketLike {
  readonly url: string;
  readyState = 0;
  sent: string[] = [];
  closed = false;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;

  constructor(url: string) {
    this.url = url;
  }

  open(): void {
    this.readyState = WS_READY_OPEN;
    this.onopen?.({});
  }

  receive(msg: unknown): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
    this.onclose?.({ code: 1000 });
  }
}

function makeFakeClient(chunks: Array<{ rideId: string; lines: string[]; chunkIndex: number }>) {
  const finalizedCalls: string[] = [];
  const client = {
    baseUrl: 'https://api.example.com',
    getAccessToken: async () => 'shared-bearer-token',
    createRide: async () => ({
      ride_id: 'ride_123',
      ws_path: '/api/v1/rides/ride_123/stream',
      manifest: {
        ride_id: 'ride_123',
        client_name: 'IRT PWA',
        status: 'streaming' as const,
        transport: 'ant' as const,
        magnet_type: 'large' as const,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        date_prefix: '2026/01/01',
        storage_prefix: 'rides/2026/01/01/ride_123',
        chunk_count: 0,
        line_count: 0,
        raw_bytes: 0,
        compressed_bytes: 0,
        summary_available: false,
      },
    }),
    uploadChunk: async (rideId: string, lines: string[], chunkIndex: number) => {
      chunks.push({ rideId, lines, chunkIndex });
      return {
        ride_id: rideId,
        chunk_index: chunkIndex,
        lines_accepted: lines.length,
        compressed_bytes: 42,
      };
    },
    finalizeRide: async (rideId: string) => {
      finalizedCalls.push(rideId);
      const summary: RideSummaryReport = {
        ride_id: rideId,
        generated_at: '2026-01-01T00:10:00Z',
        magnet_type: 'large',
        duration_s: 600,
        total_lines: 10,
        total_packets: 8,
        marker_count: 1,
        has_pm_data: true,
        baseline_a0: { steady_samples: 0, step_count: 0, disturbance_count: 0 },
        rls_theta: { c0_w: 0, delta_f_n: 0, kappa: 0, trace_p: 0, update_count: 0 },
        model_comparison_a3: [],
        zone_biases_w: {},
        steps: [],
        disturbances: [],
        feedback: [],
      };
      return {
        ride_id: rideId,
        manifest: {
          ride_id: rideId,
          client_name: 'IRT PWA',
          status: 'finalized' as const,
          transport: 'ant' as const,
          magnet_type: 'large' as const,
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:10:00Z',
          date_prefix: '2026/01/01',
          storage_prefix: 'rides/2026/01/01/ride_123',
          chunk_count: chunks.length,
          line_count: 10,
          raw_bytes: 100,
          compressed_bytes: 50,
          summary_available: true,
        },
        summary,
        raw_jsonl_path: 'raw.jsonl',
        summary_path: 'summary.json',
      };
    },
  };
  return { client: client as unknown as CloudClient, finalizedCalls };
}

describe('CloudStreamManager', () => {
  it('sends Bearer token as first WS frame without query string token and streams batches', async () => {
    const sockets: FakeWebSocket[] = [];
    const chunks: Array<{ rideId: string; lines: string[]; chunkIndex: number }> = [];
    const analyses: LiveAnalysisSnapshot[] = [];
    const summaries: RideSummaryReport[] = [];
    const { client, finalizedCalls } = makeFakeClient(chunks);

    const manager = new CloudStreamManager({
      client,
      webSocketFactory: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      batchLineLimit: 3,
      flushIntervalMs: 60_000,
      onAnalysis: (snap) => analyses.push(snap),
      onFinalized: (sum) => summaries.push(sum),
    });

    await manager.start({ transport: 'ant', magnet_type: 'large' });
    await Promise.resolve();
    expect(sockets.length).toBe(1);
    const ws = sockets[0];
    expect(ws.url).toBe('wss://api.example.com/api/v1/rides/ride_123/stream');
    expect(ws.url).not.toContain('token');

    ws.open();
    expect(JSON.parse(ws.sent[0])).toEqual({ type: 'auth', token: 'shared-bearer-token' });

    ws.receive({ type: 'auth_ok', ride_id: 'ride_123' });
    expect(manager.state.status).toBe('streaming');

    manager.enqueueLine('{"type":"packet","n":1}');
    manager.enqueueLine('{"type":"packet","n":2}');
    manager.enqueueLine('{"type":"packet","n":3}');
    await manager.flush();

    expect(ws.sent.length).toBe(2);
    expect(JSON.parse(ws.sent[1])).toEqual({
      type: 'lines',
      lines: ['{"type":"packet","n":1}', '{"type":"packet","n":2}', '{"type":"packet","n":3}'],
      chunk_index: 0,
    });
    expect(chunks.length).toBe(0);

    ws.receive({
      type: 'analysis',
      snapshot: {
        ride_id: 'ride_123',
        updated_at: '2026-01-01T00:00:05Z',
        lines_processed: 3,
        packet_count: 3,
        marker_count: 0,
        telemetry: { elapsed_s: 5, drum_delta_t_c: 0.4 },
        metrics: { steady_samples: 2, step_count: 0, disturbance_count: 0 },
        rls_theta: { c0_w: 1, delta_f_n: 0, kappa: 0, trace_p: 1, update_count: 2 },
        feedback: [],
      },
    });
    expect(analyses.length).toBe(1);

    manager.enqueueMarker('sprint', { gear: '52x14' });
    await manager.stop();

    expect(ws.closed).toBe(true);
    expect(finalizedCalls).toEqual(['ride_123']);
    expect(summaries.length).toBe(1);
    expect(manager.isActive).toBe(false);
    expect(manager.state.status).toBe('ready');
  });

  it('falls back to HTTP chunks when WebSocket is unavailable so lines are never lost', async () => {
    const chunks: Array<{ rideId: string; lines: string[]; chunkIndex: number }> = [];
    const { client, finalizedCalls } = makeFakeClient(chunks);

    const manager = new CloudStreamManager({
      client,
      webSocketFactory: () => {
        throw new Error('WS blocked');
      },
      batchLineLimit: 2,
      flushIntervalMs: 60_000,
      reconnectBaseDelayMs: 60_000,
    });

    await manager.start({ transport: 'ble', magnet_type: 'small' });
    manager.enqueueLine('{"n":1}');
    manager.enqueueLine('{"n":2}');
    manager.enqueueLine('{"n":3}');
    await manager.stop();

    expect(chunks.length).toBe(2);
    expect(chunks[0]).toEqual({
      rideId: 'ride_123',
      lines: ['{"n":1}', '{"n":2}'],
      chunkIndex: 0,
    });
    expect(chunks[1]).toEqual({
      rideId: 'ride_123',
      lines: ['{"n":3}'],
      chunkIndex: 1,
    });
    expect(finalizedCalls).toEqual(['ride_123']);
  });
});
