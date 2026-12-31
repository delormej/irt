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

  it('deduplicates concurrent start() calls so createRide() is called exactly once', async () => {
    const sockets: FakeWebSocket[] = [];
    const chunks: Array<{ rideId: string; lines: string[]; chunkIndex: number }> = [];
    const { client } = makeFakeClient(chunks);
    let createCalls = 0;
    let resolveCreate!: (value: Awaited<ReturnType<CloudClient['createRide']>>) => void;

    (client as unknown as { createRide: CloudClient['createRide'] }).createRide = async () => {
      createCalls += 1;
      return new Promise((resolve) => {
        resolveCreate = resolve;
      });
    };

    const manager = new CloudStreamManager({
      client,
      webSocketFactory: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      flushIntervalMs: 60_000,
    });

    const p1 = manager.start({ transport: 'ble', magnet_type: 'small' });
    const p2 = manager.start({ transport: 'ble', magnet_type: 'small' });
    expect(manager.isStarting).toBe(true);
    expect(createCalls).toBe(1);

    resolveCreate({
      ride_id: 'ride_once',
      ws_path: '/api/v1/rides/ride_once/stream',
      manifest: {
        ride_id: 'ride_once',
        client_name: 'IRT PWA',
        status: 'streaming',
        transport: 'ble',
        magnet_type: 'small',
        created_at: '2026-12-31T14:00:00Z',
        updated_at: '2026-12-31T14:00:00Z',
        date_prefix: '2026/12/31',
        storage_prefix: 'rides/2026/12/31/ride_once',
        chunk_count: 0,
        line_count: 0,
        raw_bytes: 0,
        compressed_bytes: 0,
        summary_available: false,
      },
    });

    const [id1, id2] = await Promise.all([p1, p2]);
    expect(id1).toBe('ride_once');
    expect(id2).toBe('ride_once');
    expect(createCalls).toBe(1);
    expect(manager.isStarting).toBe(false);
    expect(manager.isActive).toBe(true);
    await Promise.resolve();
    expect(sockets.length).toBe(1);

    await manager.stop();
  });

  it('handles stop() and dispose() cleanly while start() is still in flight', async () => {
    const sockets: FakeWebSocket[] = [];
    const chunks: Array<{ rideId: string; lines: string[]; chunkIndex: number }> = [];
    const { client, finalizedCalls } = makeFakeClient(chunks);
    let resolveCreate!: (value: Awaited<ReturnType<CloudClient['createRide']>>) => void;

    (client as unknown as { createRide: CloudClient['createRide'] }).createRide = async () =>
      new Promise((resolve) => {
        resolveCreate = resolve;
      });

    const manager = new CloudStreamManager({
      client,
      webSocketFactory: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      flushIntervalMs: 60_000,
    });

    const startPromise = manager.start({ transport: 'ble', magnet_type: 'small' });
    const stopPromise = manager.stop();
    expect(manager.isStarting).toBe(false);

    resolveCreate({
      ride_id: 'ride_stopped_early',
      ws_path: '/api/v1/rides/ride_stopped_early/stream',
      manifest: {
        ride_id: 'ride_stopped_early',
        client_name: 'IRT PWA',
        status: 'streaming',
        transport: 'ble',
        magnet_type: 'small',
        created_at: '2026-12-31T14:00:00Z',
        updated_at: '2026-12-31T14:00:00Z',
        date_prefix: '2026/12/31',
        storage_prefix: 'rides/2026/12/31/ride_stopped_early',
        chunk_count: 0,
        line_count: 0,
        raw_bytes: 0,
        compressed_bytes: 0,
        summary_available: false,
      },
    });

    await startPromise;
    await stopPromise;
    await Promise.resolve();
    expect(sockets.length).toBe(0);
    expect(manager.isActive).toBe(false);
    expect(finalizedCalls).toEqual(['ride_stopped_early']);

    // Now test dispose() while createRide() is in flight
    let resolveCreate2!: (value: Awaited<ReturnType<CloudClient['createRide']>>) => void;
    (client as unknown as { createRide: CloudClient['createRide'] }).createRide = async () =>
      new Promise((resolve) => {
        resolveCreate2 = resolve;
      });

    const startPromise2 = manager.start({ transport: 'ble', magnet_type: 'small' });
    manager.dispose();
    expect(manager.isStarting).toBe(false);
    resolveCreate2({
      ride_id: 'ride_disposed_early',
      ws_path: '/api/v1/rides/ride_disposed_early/stream',
      manifest: {
        ride_id: 'ride_disposed_early',
        client_name: 'IRT PWA',
        status: 'streaming',
        transport: 'ble',
        magnet_type: 'small',
        created_at: '2026-12-31T14:00:00Z',
        updated_at: '2026-12-31T14:00:00Z',
        date_prefix: '2026/12/31',
        storage_prefix: 'rides/2026/12/31/ride_disposed_early',
        chunk_count: 0,
        line_count: 0,
        raw_bytes: 0,
        compressed_bytes: 0,
        summary_available: false,
      },
    });
    await startPromise2;
    await Promise.resolve();
    expect(sockets.length).toBe(0);
    expect(manager.isActive).toBe(false);
  });

  it('clears startPromise when createRide() rejects so retries succeed', async () => {
    const chunks: Array<{ rideId: string; lines: string[]; chunkIndex: number }> = [];
    const { client } = makeFakeClient(chunks);
    const originalCreate = client.createRide;
    let attempt = 0;

    (client as unknown as { createRide: CloudClient['createRide'] }).createRide = async (req) => {
      attempt += 1;
      if (attempt === 1) {
        throw new Error('network down');
      }
      return originalCreate(req);
    };

    const manager = new CloudStreamManager({
      client,
      webSocketFactory: (url) => new FakeWebSocket(url),
      flushIntervalMs: 60_000,
    });

    await expect(manager.start({ transport: 'ant', magnet_type: 'large' })).rejects.toThrow(
      'network down',
    );
    expect(manager.isStarting).toBe(false);
    expect(manager.isActive).toBe(false);

    const rideId = await manager.start({ transport: 'ant', magnet_type: 'large' });
    expect(rideId).toBe('ride_123');
    expect(attempt).toBe(2);
    await manager.stop();
  });

  it('serializes start(req1) -> stop() -> start(req2) for both resolve and reject orders', async () => {
    const makeManifest = (id: string) => ({
      ride_id: id,
      client_name: 'IRT PWA',
      status: 'streaming' as const,
      transport: 'ble' as const,
      magnet_type: 'small' as const,
      created_at: '2026-12-31T14:00:00Z',
      updated_at: '2026-12-31T14:00:00Z',
      date_prefix: '2026/12/31',
      storage_prefix: `rides/2026/12/31/${id}`,
      chunk_count: 0,
      line_count: 0,
      raw_bytes: 0,
      compressed_bytes: 0,
      summary_available: false,
    });

    // Order A: req1 resolves after stop() and start(req2) were already called
    const socketsA: FakeWebSocket[] = [];
    const chunksA: Array<{ rideId: string; lines: string[]; chunkIndex: number }> = [];
    const { client: clientA, finalizedCalls: finalizedA } = makeFakeClient(chunksA);
    let resolveReq1!: (v: Awaited<ReturnType<CloudClient['createRide']>>) => void;
    let resolveReq2!: (v: Awaited<ReturnType<CloudClient['createRide']>>) => void;
    let callA = 0;
    (clientA as unknown as { createRide: CloudClient['createRide'] }).createRide = async () => {
      callA += 1;
      return new Promise((resolve) => {
        if (callA === 1) resolveReq1 = resolve;
        else resolveReq2 = resolve;
      });
    };

    const mgrA = new CloudStreamManager({
      client: clientA,
      webSocketFactory: (url) => {
        const ws = new FakeWebSocket(url);
        socketsA.push(ws);
        return ws;
      },
      flushIntervalMs: 60_000,
    });

    const p1 = mgrA.start({ transport: 'ble', magnet_type: 'small' });
    const stop1 = mgrA.stop();
    const p2 = mgrA.start({ transport: 'ble', magnet_type: 'small' });

    resolveReq1({
      ride_id: 'ride_1',
      ws_path: '/api/v1/rides/ride_1/stream',
      manifest: makeManifest('ride_1'),
    });
    await p1;
    await stop1;
    await Promise.resolve();
    expect(callA).toBe(2);
    expect(finalizedA).toEqual(['ride_1']);

    resolveReq2({
      ride_id: 'ride_2',
      ws_path: '/api/v1/rides/ride_2/stream',
      manifest: makeManifest('ride_2'),
    });
    expect(await p2).toBe('ride_2');
    expect(mgrA.isActive).toBe(true);
    expect(mgrA.currentRideId).toBe('ride_2');
    await Promise.resolve();
    expect(socketsA.length).toBe(1);
    expect(socketsA[0].url).toContain('ride_2');
    await mgrA.stop();
    expect(finalizedA).toEqual(['ride_1', 'ride_2']);

    // Order B: req1 rejects after stop() and start(req2) were already called
    const socketsB: FakeWebSocket[] = [];
    const chunksB: Array<{ rideId: string; lines: string[]; chunkIndex: number }> = [];
    const { client: clientB, finalizedCalls: finalizedB } = makeFakeClient(chunksB);
    let rejectReq1!: (err: Error) => void;
    let resolveReq2B!: (v: Awaited<ReturnType<CloudClient['createRide']>>) => void;
    let callB = 0;
    (clientB as unknown as { createRide: CloudClient['createRide'] }).createRide = async () => {
      callB += 1;
      return new Promise((resolve, reject) => {
        if (callB === 1) rejectReq1 = reject;
        else resolveReq2B = resolve;
      });
    };

    const mgrB = new CloudStreamManager({
      client: clientB,
      webSocketFactory: (url) => {
        const ws = new FakeWebSocket(url);
        socketsB.push(ws);
        return ws;
      },
      flushIntervalMs: 60_000,
    });

    const p1B = mgrB.start({ transport: 'ble', magnet_type: 'small' });
    const stop1B = mgrB.stop();
    const p2B = mgrB.start({ transport: 'ble', magnet_type: 'small' });

    rejectReq1(new Error('req1 failed'));
    await expect(p1B).rejects.toThrow('req1 failed');
    await stop1B;
    await Promise.resolve();
    expect(callB).toBe(2);
    expect(finalizedB).toEqual([]);

    resolveReq2B({
      ride_id: 'ride_2b',
      ws_path: '/api/v1/rides/ride_2b/stream',
      manifest: makeManifest('ride_2b'),
    });
    expect(await p2B).toBe('ride_2b');
    expect(mgrB.isActive).toBe(true);
    expect(mgrB.currentRideId).toBe('ride_2b');
    await Promise.resolve();
    expect(socketsB.length).toBe(1);
    expect(socketsB[0].url).toContain('ride_2b');
    await mgrB.stop();
    expect(finalizedB).toEqual(['ride_2b']);
  });

  it('handles synchronous throw from createRide() without leaving isStarting stuck', async () => {
    const chunks: Array<{ rideId: string; lines: string[]; chunkIndex: number }> = [];
    const { client } = makeFakeClient(chunks);
    const originalCreate = client.createRide;
    let attempt = 0;

    (client as unknown as { createRide: CloudClient['createRide'] }).createRide = ((req) => {
      attempt += 1;
      if (attempt === 1) {
        throw new Error('sync create boom');
      }
      return originalCreate(req);
    }) as CloudClient['createRide'];

    const manager = new CloudStreamManager({
      client,
      webSocketFactory: (url) => new FakeWebSocket(url),
      flushIntervalMs: 60_000,
    });

    await expect(manager.start({ transport: 'ble', magnet_type: 'small' })).rejects.toThrow(
      'sync create boom',
    );
    expect(manager.isStarting).toBe(false);
    expect(manager.isActive).toBe(false);

    const id = await manager.start({ transport: 'ble', magnet_type: 'small' });
    expect(id).toBe('ride_123');
    await manager.stop();
  });

  it('returns the same in-flight promise on duplicate stop() calls', async () => {
    const chunks: Array<{ rideId: string; lines: string[]; chunkIndex: number }> = [];
    const { client } = makeFakeClient(chunks);
    const originalFinalize = client.finalizeRide;
    let finalizeCalls = 0;
    let resolveFinalize!: (v: Awaited<ReturnType<CloudClient['finalizeRide']>>) => void;
    let finalizeStarted!: () => void;
    const finalizeStartedPromise = new Promise<void>((resolve) => {
      finalizeStarted = resolve;
    });

    (client as unknown as { finalizeRide: CloudClient['finalizeRide'] }).finalizeRide = async (
      rideId,
      body,
    ) => {
      finalizeCalls += 1;
      const result = await originalFinalize(rideId, body);
      return new Promise((resolve) => {
        resolveFinalize = () => resolve(result);
        finalizeStarted();
      });
    };

    const manager = new CloudStreamManager({
      client,
      webSocketFactory: (url) => new FakeWebSocket(url),
      flushIntervalMs: 60_000,
    });

    await manager.start({ transport: 'ble', magnet_type: 'small' });
    const s1 = manager.stop();
    const s2 = manager.stop();
    expect(s2).toBe(s1);
    await finalizeStartedPromise;
    expect(finalizeCalls).toBe(1);
    resolveFinalize(undefined as never);
    const [r1, r2] = await Promise.all([s1, s2]);
    expect(r1).not.toBeNull();
    expect(r2).toEqual(r1);
    expect(finalizeCalls).toBe(1);
  });

  it('flushes buffered lines, closes WS, and finalizes active ride_1 before creating ride_2', async () => {
    const events: string[] = [];
    const sockets: FakeWebSocket[] = [];
    const chunks: Array<{ rideId: string; lines: string[]; chunkIndex: number }> = [];
    const { client } = makeFakeClient(chunks);
    const makeManifest = (id: string) => ({
      ride_id: id,
      client_name: 'IRT PWA',
      status: 'streaming' as const,
      transport: 'ble' as const,
      magnet_type: 'small' as const,
      created_at: '2026-12-31T14:00:00Z',
      updated_at: '2026-12-31T14:00:00Z',
      date_prefix: '2026/12/31',
      storage_prefix: `rides/2026/12/31/${id}`,
      chunk_count: 0,
      line_count: 0,
      raw_bytes: 0,
      compressed_bytes: 0,
      summary_available: false,
    });

    let rideIdx = 0;
    (client as unknown as { createRide: CloudClient['createRide'] }).createRide = async () => {
      rideIdx += 1;
      const id = `ride_${rideIdx}`;
      events.push(`create:${id}`);
      return {
        ride_id: id,
        ws_path: `/api/v1/rides/${id}/stream`,
        manifest: makeManifest(id),
      };
    };

    const originalFinalize = client.finalizeRide;
    let finalizeStarted!: () => void;
    const finalizeStartedPromise = new Promise<void>((resolve) => {
      finalizeStarted = resolve;
    });
    let releaseFinalize!: () => void;
    (client as unknown as { finalizeRide: CloudClient['finalizeRide'] }).finalizeRide = async (
      rideId,
      body,
    ) => {
      events.push(`finalize_start:${rideId}`);
      if (rideId === 'ride_1') {
        finalizeStarted();
        await new Promise<void>((resolve) => {
          releaseFinalize = resolve;
        });
      }
      events.push(`finalize_end:${rideId}`);
      return originalFinalize(rideId, body);
    };

    const manager = new CloudStreamManager({
      client,
      webSocketFactory: (url) => {
        const ws = new FakeWebSocket(url);
        const rideKey = url.split('/')[6];
        const origSend = ws.send.bind(ws);
        ws.send = (data: string) => {
          const parsed = JSON.parse(data) as { type: string };
          if (parsed.type === 'lines') {
            events.push(`ws_lines:${rideKey}`);
          }
          origSend(data);
        };
        const origClose = ws.close.bind(ws);
        ws.close = () => {
          events.push(`ws_close:${rideKey}`);
          origClose();
        };
        sockets.push(ws);
        return ws;
      },
      flushIntervalMs: 60_000,
    });

    await manager.start({ transport: 'ble', magnet_type: 'small' });
    await Promise.resolve();
    const ws1 = sockets[0];
    ws1.open();
    ws1.receive({ type: 'auth_ok', ride_id: 'ride_1' });

    manager.enqueueLine('{"n":1,"ride":1}');
    const stop1 = manager.stop();
    expect(manager.isStopping).toBe(true);
    const start2 = manager.start({ transport: 'ble', magnet_type: 'small' });

    // Wait until stop() has flushed, closed ws1, and entered finalizeRide('ride_1')
    await finalizeStartedPromise;
    expect(ws1.closed).toBe(true);
    expect(events).toContain('ws_lines:ride_1');
    expect(events).toContain('ws_close:ride_1');
    expect(events).not.toContain('create:ride_2');

    releaseFinalize();
    await stop1;
    const ride2Id = await start2;
    expect(ride2Id).toBe('ride_2');
    expect(events.indexOf('ws_lines:ride_1')).toBeLessThan(events.indexOf('ws_close:ride_1'));
    expect(events.indexOf('ws_close:ride_1')).toBeLessThan(events.indexOf('finalize_start:ride_1'));
    expect(events.indexOf('finalize_end:ride_1')).toBeLessThan(events.indexOf('create:ride_2'));

    await manager.stop();
  });

  it('closes ride_1 WS before finalizing and leaves no open sockets on stop1 -> start2 -> stop2', async () => {
    const events: string[] = [];
    const sockets: FakeWebSocket[] = [];
    const chunks: Array<{ rideId: string; lines: string[]; chunkIndex: number }> = [];
    const { client } = makeFakeClient(chunks);
    const originalCreate = client.createRide;
    const originalFinalize = client.finalizeRide;
    let createCalls = 0;

    (client as unknown as { createRide: CloudClient['createRide'] }).createRide = async (req) => {
      createCalls += 1;
      events.push(`create:${createCalls}`);
      return originalCreate(req);
    };

    let releaseFinalize!: () => void;
    let finalizeStarted!: () => void;
    const finalizeStartedPromise = new Promise<void>((resolve) => {
      finalizeStarted = resolve;
    });
    (client as unknown as { finalizeRide: CloudClient['finalizeRide'] }).finalizeRide = async (
      rideId,
      body,
    ) => {
      events.push(`finalize_start:${rideId}`);
      finalizeStarted();
      await new Promise<void>((resolve) => {
        releaseFinalize = resolve;
      });
      events.push(`finalize_end:${rideId}`);
      return originalFinalize(rideId, body);
    };

    const manager = new CloudStreamManager({
      client,
      webSocketFactory: (url) => {
        const ws = new FakeWebSocket(url);
        const origClose = ws.close.bind(ws);
        ws.close = () => {
          events.push('ws_close');
          origClose();
        };
        sockets.push(ws);
        return ws;
      },
      flushIntervalMs: 60_000,
    });

    await manager.start({ transport: 'ble', magnet_type: 'small' });
    await Promise.resolve();
    const ws1 = sockets[0];
    ws1.open();
    ws1.receive({ type: 'auth_ok', ride_id: 'ride_123' });

    const stop1 = manager.stop();
    const start2 = manager.start({ transport: 'ble', magnet_type: 'small' });
    const stop2 = manager.stop();

    await finalizeStartedPromise;
    expect(ws1.closed).toBe(true);
    expect(events.indexOf('ws_close')).toBeLessThan(events.indexOf('finalize_start:ride_123'));

    releaseFinalize();
    await Promise.all([stop1, start2, stop2]);

    expect(createCalls).toBe(1);
    expect(sockets.every((s) => s.closed)).toBe(true);
    expect(manager.isActive).toBe(false);
    expect(manager.isStopping).toBe(false);
    expect(manager.currentRideId).toBeNull();
    expect(manager.state.status).toBe('ready');
  });
});
