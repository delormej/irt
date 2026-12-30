import { describe, expect, it } from 'vitest';
import {
  CloudApiError,
  CloudClient,
  buildWebSocketUrl,
  normalizeApiUrl,
} from './cloudClient';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('cloudClient helpers', () => {
  it('normalizes API URLs and builds WS(S) URLs without tokens in query strings', () => {
    expect(normalizeApiUrl('  https://api.example.com/// ')).toBe('https://api.example.com');
    expect(buildWebSocketUrl('https://api.example.com/', '/api/v1/rides/r1/stream')).toBe(
      'wss://api.example.com/api/v1/rides/r1/stream',
    );
    expect(buildWebSocketUrl('http://localhost:8080', 'api/v1/rides/r1/stream')).toBe(
      'ws://localhost:8080/api/v1/rides/r1/stream',
    );
  });
});

describe('CloudClient (Shared Bearer API Token)', () => {
  it('verifies connection and sends Bearer token on REST requests', async () => {
    const seen: Array<{ url: string; method: string; auth: string | null; contentType: string | null }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      seen.push({
        url,
        method: init?.method ?? 'GET',
        auth: headers.get('Authorization'),
        contentType: headers.get('Content-Type'),
      });

      if (url.endsWith('/api/v1/auth/verify')) {
        return jsonResponse({ ok: true, service: 'irt-emotion-api', version: '0.1.0' });
      }
      if (url.endsWith('/api/v1/rides')) {
        return jsonResponse({
          ride_id: 'ride_1',
          ws_path: '/api/v1/rides/ride_1/stream',
          manifest: {
            ride_id: 'ride_1',
            client_name: 'Garage PWA',
            status: 'streaming',
            transport: 'ant',
            magnet_type: 'large',
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
            date_prefix: '2026/01/01',
            storage_prefix: 'rides/2026/01/01/ride_1',
            chunk_count: 0,
            line_count: 0,
            raw_bytes: 0,
            compressed_bytes: 0,
            summary_available: false,
          },
        });
      }
      if (url.includes('/api/v1/rides?limit=')) {
        return jsonResponse({ rides: [] });
      }
      if (url.endsWith('/api/v1/rides/ride_1/analysis')) {
        return jsonResponse({
          ride_id: 'ride_1',
          updated_at: '2026-01-01T00:00:00Z',
          lines_processed: 10,
          packet_count: 8,
          marker_count: 1,
          telemetry: { elapsed_s: 10, drum_delta_t_c: 0 },
          metrics: { steady_samples: 0, step_count: 0, disturbance_count: 0 },
          rls_theta: { c0_w: 0, delta_f_n: 0, kappa: 0, trace_p: 0, update_count: 0 },
          feedback: [],
        });
      }
      if (url.includes('/api/v1/analytics/fleet?limit=')) {
        return jsonResponse({
          total_rides: 1,
          finalized_rides: 1,
          pm_rides: 1,
          total_duration_s: 600,
          mean_steady_rmse_3s_w: 4.5,
          rides: [],
        });
      }
      if (url.endsWith('/api/v1/rides/ride_1/raw')) {
        return new Response('{"type":"session"}\n', {
          status: 200,
          headers: {
            'Content-Type': 'application/x-ndjson',
            'Content-Disposition': 'attachment; filename="ride_1.jsonl"',
          },
        });
      }
      if (url.endsWith('/api/v1/calibration/analyze')) {
        return jsonResponse({
          cal_id: 'cal_1',
          created_at: '2026-01-01T00:00:00Z',
          source_name: 'ride_1',
          mode: 'coastdown',
          magnet_type: 'large',
          storage_prefix: 'cal/1',
          recommended_settings: { drag: 0.25, rr: 0.004 },
          coastdown: {},
          warnings: [],
        });
      }
      if (url.endsWith('/api/v1/rides/import')) {
        return jsonResponse({
          ride_id: 'ride_imported_1',
          deduplicated: false,
          source_filename: 'saved.jsonl',
          raw_jsonl_path: 'rides/2026/01/01/ride_imported_1/raw.jsonl',
          summary_path: 'rides/2026/01/01/ride_imported_1/analysis/summary.json',
          manifest: {
            ride_id: 'ride_imported_1',
            client_name: 'Garage PWA',
            status: 'finalized',
            transport: 'ant',
            magnet_type: 'large',
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
            date_prefix: '2026/01/01',
            storage_prefix: 'rides/2026/01/01/ride_imported_1',
            chunk_count: 0,
            line_count: 5,
            raw_bytes: 120,
            compressed_bytes: 0,
            summary_available: true,
            source_filename: 'saved.jsonl',
          },
          summary: {
            ride_id: 'ride_imported_1',
            generated_at: '2026-01-01T00:00:00Z',
            magnet_type: 'large',
            duration_s: 30,
            total_lines: 5,
            total_packets: 4,
            marker_count: 0,
            has_pm_data: false,
            baseline_a0: { steady_samples: 0, step_count: 0, disturbance_count: 0 },
            rls_theta: { c0_w: 0, delta_f_n: 0, kappa: 0, trace_p: 0, update_count: 0 },
            model_comparison_a3: [],
            zone_biases_w: {},
            steps: [],
            disturbances: [],
            feedback: [],
          },
        });
      }

      throw new Error(`Unexpected URL: ${url}`);
    };

    const client = new CloudClient({
      apiUrl: 'https://cloud.test///',
      apiToken: '  my-secret-token  ',
      fetchFn: mockFetch,
    });

    expect(client.baseUrl).toBe('https://cloud.test');
    expect(await client.getAccessToken()).toBe('my-secret-token');

    const verified = await client.verifyConnection();
    expect(verified).toEqual({ ok: true, service: 'irt-emotion-api', version: '0.1.0' });

    const ride = await client.createRide({
      transport: 'ant',
      magnet_type: 'large',
      client_name: 'Garage PWA',
    });
    expect(ride.ride_id).toBe('ride_1');

    await client.listRides(10);
    const liveSnap = await client.getRideAnalysis('ride_1');
    expect(liveSnap.packet_count).toBe(8);
    const fleet = await client.getFleetAnalytics(15);
    expect(fleet.mean_steady_rmse_3s_w).toBe(4.5);

    const raw = await client.downloadRideJsonl('ride_1');
    expect(raw.filename).toBe('ride_1.jsonl');
    expect(raw.content).toBe('{"type":"session"}\n');

    // Both ride JSON and CSV multipart hit canonical POST /api/v1/calibration/analyze
    const calFromRide = await client.analyzeRideCalibration('ride_1', { mode: 'coastdown' });
    expect(calFromRide.cal_id).toBe('cal_1');

    const calFromCsv = await client.uploadCalibrationCsv('sweep.csv', 't,v\n0,10\n', {
      mode: 'full',
      magnetType: 'small',
    });
    expect(calFromCsv.cal_id).toBe('cal_1');

    const imported = await client.importRideFile(
      new Blob(['{"type":"session"}\n'], { type: 'application/x-ndjson' }),
      'saved.jsonl',
      { clientName: 'Garage PWA', deduplicate: true },
    );
    expect(imported.ride_id).toBe('ride_imported_1');
    expect(imported.deduplicated).toBe(false);

    for (const call of seen) {
      expect(call.auth).toBe('Bearer my-secret-token');
    }
    expect(seen[0].url).toBe('https://cloud.test/api/v1/auth/verify');
    expect(seen[3].url).toBe('https://cloud.test/api/v1/rides/ride_1/analysis');
    expect(seen[4].url).toBe('https://cloud.test/api/v1/analytics/fleet?limit=15');
    expect(seen[6].url).toBe('https://cloud.test/api/v1/calibration/analyze');
    expect(seen[6].contentType).toBe('application/json');
    expect(seen[7].url).toBe('https://cloud.test/api/v1/calibration/analyze');
    expect(seen[7].contentType).toBeNull(); // FormData boundary set by fetch
    expect(seen[8].url).toBe('https://cloud.test/api/v1/rides/import');
    expect(seen[8].contentType).toBeNull(); // FormData boundary set by fetch
  });

  it('throws CloudApiError on HTTP 401 and rejects when token is empty', async () => {
    const client = new CloudClient({
      apiUrl: 'https://cloud.test',
      apiToken: 'bad-token',
      fetchFn: async () => jsonResponse({ detail: 'Invalid token' }, 401),
    });

    await expect(client.verifyConnection()).rejects.toBeInstanceOf(CloudApiError);

    client.setConfig('https://cloud.test', '');
    await expect(client.getAccessToken()).rejects.toThrow(/not configured/i);
    await expect(client.verifyConnection()).rejects.toThrow(/not configured/i);
  });
});
