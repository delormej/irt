/**
 * React hook orchestrating Shared Bearer API Token config, verification,
 * automatic ride streaming, live ERG feedback snapshots, recent rides,
 * fleet analytics, and hosted calibration analysis.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { SessionMetadata, triggerJsonlDownload } from '../ant/antRecorder';
import { CloudClient, normalizeApiUrl } from './cloudClient';
import {
  clearCloudConfig,
  compactRideMetadata,
  createDefaultCloudConfig,
  loadCloudConfig,
  saveCloudConfig,
} from './cloudConfigStorage';
import { CloudStreamManager, CloudStreamStateSnapshot } from './cloudStreamManager';
import type {
  CalibrationAnalyzeResponse,
  CalibrationMode,
  CloudConfig,
  CloudStreamStatus,
  FleetAnalyticsResponse,
  LiveAnalysisSnapshot,
  LogUploadProgress,
  LogUploadSummary,
  MagnetTypeLiteral,
  RideManifest,
  RideSummaryReport,
  RideTransportLiteral,
  RideUserMetadata,
} from './cloudTypes';

export interface UseCloudStreamParams {
  transportMode: RideTransportLiteral;
  isConnected: boolean;
  recording: boolean;
  magnetType?: MagnetTypeLiteral;
  subscribeRawLogLine: (listener: (line: string) => void) => () => void;
  getSessionMetadata: () => SessionMetadata;
}

export function resolveEffectiveMagnetType(
  liveMagnetType?: MagnetTypeLiteral,
  configuredMagnetType?: MagnetTypeLiteral,
): MagnetTypeLiteral {
  return liveMagnetType ?? configuredMagnetType ?? 'large';
}

export interface VisibilityTransitionResult {
  nextHiddenAtMs: number | null;
  marker: {
    label: 'app_backgrounded' | 'app_resumed';
    details?: { hiddenDurationS: number };
  } | null;
}

export function evaluateVisibilityTransition(
  visibilityState: string,
  hiddenAtMs: number | null,
  nowMs: number,
): VisibilityTransitionResult {
  if (visibilityState === 'hidden') {
    return {
      nextHiddenAtMs: hiddenAtMs ?? nowMs,
      marker: hiddenAtMs === null ? { label: 'app_backgrounded' } : null,
    };
  }
  if (visibilityState === 'visible' && hiddenAtMs !== null) {
    const hiddenDurationS = Number((Math.max(0, nowMs - hiddenAtMs) / 1000).toFixed(2));
    return {
      nextHiddenAtMs: null,
      marker: {
        label: 'app_resumed',
        details: { hiddenDurationS },
      },
    };
  }
  return { nextHiddenAtMs: hiddenAtMs, marker: null };
}

const INITIAL_STREAM_STATE: CloudStreamStateSnapshot = {
  status: 'unconfigured',
  rideId: null,
  wsConnected: false,
  linesSent: 0,
  chunksSent: 0,
  pendingLines: 0,
  lastError: null,
  lastAckedChunkIndex: null,
  usingHttpFallback: false,
};

export function useCloudStream({
  transportMode,
  isConnected,
  recording,
  magnetType,
  subscribeRawLogLine,
  getSessionMetadata,
}: UseCloudStreamParams) {
  const [config, setConfig] = useState<CloudConfig>(() => loadCloudConfig());
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [verifyNotice, setVerifyNotice] = useState<string | null>(null);
  const [streamState, setStreamState] = useState<CloudStreamStateSnapshot>(() => {
    const initial = loadCloudConfig();
    return {
      ...INITIAL_STREAM_STATE,
      status: initial.apiUrl && initial.apiToken ? 'ready' : 'unconfigured',
    };
  });
  const [latestSnapshot, setLatestSnapshot] = useState<LiveAnalysisSnapshot | null>(null);
  const [lastSummary, setLastSummary] = useState<RideSummaryReport | null>(null);
  const [recentRides, setRecentRides] = useState<RideManifest[]>([]);
  const [loadingRides, setLoadingRides] = useState(false);
  const [fleetAnalytics, setFleetAnalytics] = useState<FleetAnalyticsResponse | null>(null);
  const [loadingFleet, setLoadingFleet] = useState(false);
  const [selectedRideId, setSelectedRideId] = useState<string | null>(null);
  const [selectedRideSummary, setSelectedRideSummary] = useState<RideSummaryReport | null>(null);
  const [selectedRideLive, setSelectedRideLive] = useState<LiveAnalysisSnapshot | null>(null);
  const [loadingRideDetail, setLoadingRideDetail] = useState(false);
  const [rideDetailError, setRideDetailError] = useState<string | null>(null);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [calBusy, setCalBusy] = useState(false);
  const [calResult, setCalResult] = useState<CalibrationAnalyzeResponse | null>(null);
  const [calError, setCalError] = useState<string | null>(null);
  const [uploadingLogs, setUploadingLogs] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<LogUploadProgress | null>(null);
  const [uploadSummary, setUploadSummary] = useState<LogUploadSummary | null>(null);
  const [lastCompletedRideId, setLastCompletedRideId] = useState<string | null>(null);

  const clientRef = useRef<CloudClient | null>(null);
  const managerRef = useRef<CloudStreamManager | null>(null);
  const unsubscribeLinesRef = useRef<(() => void) | null>(null);
  const manualStopForConnectionRef = useRef(false);
  const startingRef = useRef(false);
  const hiddenAtMsRef = useRef<number | null>(null);
  const prevConnectedRef = useRef(isConnected);
  const configRef = useRef(config);
  configRef.current = config;

  const isConfigured = Boolean(config.apiUrl.trim() && config.apiToken.trim());

  const getClient = useCallback((): CloudClient => {
    if (!clientRef.current) {
      clientRef.current = new CloudClient({
        apiUrl: configRef.current.apiUrl,
        apiToken: configRef.current.apiToken,
      });
    } else {
      clientRef.current.setConfig(configRef.current.apiUrl, configRef.current.apiToken);
    }
    return clientRef.current;
  }, []);

  const getManager = useCallback((): CloudStreamManager => {
    if (!managerRef.current) {
      managerRef.current = new CloudStreamManager({
        client: getClient(),
        onStateChange: (snap) => {
          setStreamState(snap);
        },
        onAnalysis: (snapshot) => {
          setLatestSnapshot(snapshot);
        },
        onFinalized: (summary) => {
          setLastSummary(summary);
          setLastCompletedRideId(summary.ride_id);
        },
        onError: (msg) => {
          setCloudError(msg);
        },
      });
    }
    return managerRef.current;
  }, [getClient]);

  useEffect(() => {
    if (clientRef.current) {
      clientRef.current.setConfig(config.apiUrl, config.apiToken);
    }
    if (!managerRef.current?.isActive && !managerRef.current?.isStarting && !startingRef.current) {
      setStreamState((prev) => ({
        ...prev,
        status: isConfigured ? 'ready' : 'unconfigured',
      }));
    }
  }, [config.apiUrl, config.apiToken, isConfigured]);

  const updateConfig = useCallback((updater: (prev: CloudConfig) => CloudConfig) => {
    setConfig((prev) => {
      const next = updater(prev);
      saveCloudConfig(next);
      return next;
    });
  }, []);

  const updateApiUrl = useCallback(
    (apiUrl: string) => {
      updateConfig((prev) => ({ ...prev, apiUrl }));
    },
    [updateConfig],
  );

  const updateClientName = useCallback(
    (clientName: string) => {
      updateConfig((prev) => ({ ...prev, clientName }));
    },
    [updateConfig],
  );

  const setAutoStreamEnabled = useCallback(
    (autoStreamEnabled: boolean) => {
      updateConfig((prev) => ({ ...prev, autoStreamEnabled }));
    },
    [updateConfig],
  );

  const setRideMetadata = useCallback(
    (patch: Partial<RideUserMetadata>) => {
      updateConfig((prev) => ({
        ...prev,
        rideMetadata: { ...prev.rideMetadata, ...patch },
      }));
    },
    [updateConfig],
  );

  const refreshFleetAnalytics = useCallback(async () => {
    if (!configRef.current.apiUrl.trim() || !configRef.current.apiToken.trim()) return;
    setLoadingFleet(true);
    try {
      const res = await getClient().getFleetAnalytics(25);
      setFleetAnalytics(res);
    } catch {
      // Keep existing fleet snapshot on transient errors; surface errors via ride refresh
    } finally {
      setLoadingFleet(false);
    }
  }, [getClient]);

  const refreshRides = useCallback(async () => {
    if (!configRef.current.apiUrl.trim() || !configRef.current.apiToken.trim()) return;
    setLoadingRides(true);
    setCloudError(null);
    try {
      const [ridesRes, fleetRes] = await Promise.allSettled([
        getClient().listRides(30),
        getClient().getFleetAnalytics(25),
      ]);
      if (ridesRes.status === 'fulfilled') {
        setRecentRides(ridesRes.value.rides ?? []);
      } else {
        throw ridesRes.reason;
      }
      if (fleetRes.status === 'fulfilled') {
        setFleetAnalytics(fleetRes.value);
      }
    } catch (err) {
      setCloudError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingRides(false);
    }
  }, [getClient]);

  const selectRide = useCallback(
    async (rideId: string | null, manifestHint?: RideManifest) => {
      if (!rideId) {
        setSelectedRideId(null);
        setSelectedRideSummary(null);
        setSelectedRideLive(null);
        setRideDetailError(null);
        return;
      }
      setSelectedRideId(rideId);
      setSelectedRideSummary(null);
      setSelectedRideLive(null);
      setRideDetailError(null);
      setLoadingRideDetail(true);

      try {
        const client = getClient();
        const preferSummary = manifestHint ? manifestHint.summary_available : true;
        if (preferSummary) {
          try {
            const summary = await client.getRideSummary(rideId);
            setSelectedRideSummary(summary);
            return;
          } catch {
            // Fall back to live analysis snapshot if summary isn't available yet
          }
        }
        const live = await client.getRideAnalysis(rideId);
        setSelectedRideLive(live);
      } catch (err) {
        setRideDetailError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoadingRideDetail(false);
      }
    },
    [getClient],
  );

  useEffect(() => {
    if (isConfigured) {
      void refreshRides();
    } else {
      setRecentRides([]);
      setFleetAnalytics(null);
      setSelectedRideId(null);
      setSelectedRideSummary(null);
      setSelectedRideLive(null);
    }
  }, [isConfigured, refreshRides]);

  const stopStream = useCallback(
    async (isManual = false) => {
      if (isManual) {
        manualStopForConnectionRef.current = true;
      }
      if (unsubscribeLinesRef.current) {
        unsubscribeLinesRef.current();
        unsubscribeLinesRef.current = null;
      }
      const manager = managerRef.current;
      if (
        !manager ||
        (!manager.isActive && !manager.isStarting && !manager.isStopping && !manager.currentRideId)
      ) {
        return null;
      }
      const finalized = await manager.stop();
      if (finalized?.ride_id) {
        setLastCompletedRideId(finalized.ride_id);
        void refreshRides();
      }
      return finalized;
    },
    [refreshRides],
  );

  const startStream = useCallback(async () => {
    if (!configRef.current.apiUrl.trim() || !configRef.current.apiToken.trim()) {
      setCloudError('Configure a Backend URL and API Token before streaming.');
      return null;
    }
    const manager = getManager();
    if (manager.isActive || manager.isStarting || startingRef.current) {
      return manager.currentRideId;
    }

    startingRef.current = true;
    setCloudError(null);
    setLatestSnapshot(null);
    manualStopForConnectionRef.current = false;

    const resolvedMagnetType = resolveEffectiveMagnetType(
      magnetType,
      configRef.current.rideMetadata.magnetType,
    );
    const meta = compactRideMetadata({
      ...configRef.current.rideMetadata,
      magnetType: resolvedMagnetType,
    });
    const sessionMeta = getSessionMetadata() as unknown as Record<string, unknown>;

    try {
      const rideId = await manager.start({
        transport: transportMode,
        magnet_type: resolvedMagnetType,
        client_name: configRef.current.clientName.trim() || 'IRT PWA',
        started_at: new Date().toISOString(),
        metadata: meta,
        session_meta: sessionMeta,
      });

      if (!manager.isActive) {
        return null;
      }

      if (unsubscribeLinesRef.current) {
        unsubscribeLinesRef.current();
      }
      unsubscribeLinesRef.current = subscribeRawLogLine((line) => {
        manager.enqueueLine(line);
      });
      return rideId;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setCloudError(msg);
      return null;
    } finally {
      startingRef.current = false;
    }
  }, [getManager, getSessionMetadata, magnetType, subscribeRawLogLine, transportMode]);

  // Automatic ride streaming lifecycle
  useEffect(() => {
    const wasConnected = prevConnectedRef.current;
    prevConnectedRef.current = isConnected;

    if (!isConnected && wasConnected) {
      manualStopForConnectionRef.current = false;
      if (managerRef.current?.isActive || managerRef.current?.isStarting) {
        void stopStream(false);
      }
      return;
    }

    if (
      config.autoStreamEnabled &&
      isConfigured &&
      (isConnected || recording) &&
      !managerRef.current?.isActive &&
      !managerRef.current?.isStarting &&
      !startingRef.current &&
      !manualStopForConnectionRef.current
    ) {
      void startStream();
    }
  }, [config.autoStreamEnabled, isConnected, isConfigured, recording, startStream, stopStream]);

  // Record Android/browser background suspension markers while streaming is active
  useEffect(() => {
    if (typeof document === 'undefined' || !streamState.rideId) {
      hiddenAtMsRef.current = null;
      return;
    }

    const handleVisibilityChange = () => {
      if (!managerRef.current?.isActive) return;
      const nowMs = Date.now();
      const transition = evaluateVisibilityTransition(
        document.visibilityState,
        hiddenAtMsRef.current,
        nowMs,
      );
      hiddenAtMsRef.current = transition.nextHiddenAtMs;
      if (transition.marker) {
        managerRef.current.enqueueMarker(
          transition.marker.label,
          transition.marker.details,
          nowMs,
        );
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      hiddenAtMsRef.current = null;
    };
  }, [streamState.rideId]);

  useEffect(() => {
    return () => {
      if (unsubscribeLinesRef.current) {
        unsubscribeLinesRef.current();
        unsubscribeLinesRef.current = null;
      }
      managerRef.current?.dispose();
    };
  }, []);

  const saveAndVerify = useCallback(
    async (apiUrl: string, apiToken: string, clientName: string): Promise<boolean> => {
      const normalizedUrl = normalizeApiUrl(apiUrl);
      const trimmedToken = apiToken.trim();
      const trimmedName = clientName.trim() || 'IRT PWA';

      if (!normalizedUrl) {
        setCloudError('Backend URL is required.');
        setVerifyNotice(null);
        return false;
      }
      if (!trimmedToken) {
        setCloudError('API Token is required.');
        setVerifyNotice(null);
        return false;
      }

      setVerifyBusy(true);
      setCloudError(null);
      setVerifyNotice(null);

      try {
        const probe = new CloudClient({ apiUrl: normalizedUrl, apiToken: trimmedToken });
        const verified = await probe.verifyConnection();

        updateConfig((prev) => ({
          ...prev,
          apiUrl: normalizedUrl,
          apiToken: trimmedToken,
          clientName: trimmedName,
        }));
        getClient().setConfig(normalizedUrl, trimmedToken);
        setVerifyNotice(`Connected to ${verified.service} v${verified.version}`);
        setStreamState({
          ...INITIAL_STREAM_STATE,
          status: 'ready',
        });
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setCloudError(msg);
        return false;
      } finally {
        setVerifyBusy(false);
      }
    },
    [getClient, updateConfig],
  );

  const clearCredentials = useCallback(async () => {
    if (
      managerRef.current?.isActive ||
      managerRef.current?.isStarting ||
      managerRef.current?.isStopping ||
      managerRef.current?.currentRideId
    ) {
      await stopStream(true);
    }
    clearCloudConfig();
    const fresh = createDefaultCloudConfig();
    setConfig((prev) => ({ ...fresh, apiUrl: prev.apiUrl }));
    clientRef.current?.setConfig('', '');
    setRecentRides([]);
    setFleetAnalytics(null);
    setSelectedRideId(null);
    setSelectedRideSummary(null);
    setSelectedRideLive(null);
    setRideDetailError(null);
    setLatestSnapshot(null);
    setLastSummary(null);
    setCalResult(null);
    setCloudError(null);
    setVerifyNotice(null);
    setStreamState({
      ...INITIAL_STREAM_STATE,
      status: 'unconfigured',
    });
  }, [stopStream]);

  const sendMarker = useCallback((label: string, details?: Record<string, unknown>) => {
    managerRef.current?.enqueueMarker(label, details);
  }, []);

  const downloadRide = useCallback(
    async (rideId: string) => {
      setCloudError(null);
      try {
        const { filename, content } = await getClient().downloadRideJsonl(rideId);
        triggerJsonlDownload(filename, content);
      } catch (err) {
        setCloudError(err instanceof Error ? err.message : String(err));
      }
    },
    [getClient],
  );

  const analyzeRide = useCallback(
    async (
      rideId?: string,
      opts?: { mode?: CalibrationMode; magnetType?: MagnetTypeLiteral },
    ): Promise<CalibrationAnalyzeResponse | null> => {
      const targetRideId =
        rideId ?? streamState.rideId ?? lastCompletedRideId ?? recentRides[0]?.ride_id ?? null;
      if (!targetRideId) {
        const msg = 'No cloud ride available to analyze yet. Stream or select a ride first.';
        setCalError(msg);
        return null;
      }
      setCalBusy(true);
      setCalError(null);
      try {
        const result = await getClient().analyzeRideCalibration(targetRideId, {
          mode: opts?.mode ?? 'coastdown',
          magnetType: opts?.magnetType ?? magnetType ?? configRef.current.rideMetadata.magnetType,
        });
        setCalResult(result);
        return result;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setCalError(msg);
        return null;
      } finally {
        setCalBusy(false);
      }
    },
    [getClient, lastCompletedRideId, magnetType, recentRides, streamState.rideId],
  );

  const analyzeCsv = useCallback(
    async (
      fileName: string,
      csvContent: string,
      opts?: { mode?: CalibrationMode; magnetType?: MagnetTypeLiteral },
    ): Promise<CalibrationAnalyzeResponse | null> => {
      setCalBusy(true);
      setCalError(null);
      try {
        const result = await getClient().uploadCalibrationCsv(fileName, csvContent, {
          mode: opts?.mode ?? 'coastdown',
          magnetType: opts?.magnetType ?? magnetType ?? configRef.current.rideMetadata.magnetType,
        });
        setCalResult(result);
        return result;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setCalError(msg);
        return null;
      } finally {
        setCalBusy(false);
      }
    },
    [getClient, magnetType],
  );

  const clearUploadSummary = useCallback(() => {
    setUploadSummary(null);
  }, []);

  const importRideFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files);
      if (list.length === 0) return;
      if (!configRef.current.apiUrl.trim() || !configRef.current.apiToken.trim()) {
        setCloudError('Configure a Backend URL and API Token before uploading logs.');
        return;
      }

      setUploadingLogs(true);
      setUploadSummary(null);
      setCloudError(null);

      let imported = 0;
      let deduplicated = 0;
      const failed: Array<{ filename: string; error: string }> = [];
      let lastRide: { rideId: string; summary: RideSummaryReport } | null = null;

      try {
        const client = getClient();
        const clientName = configRef.current.clientName.trim() || 'IRT PWA';
        for (let i = 0; i < list.length; i += 1) {
          const file = list[i];
          setUploadProgress({ current: i + 1, total: list.length, filename: file.name });
          try {
            const res = await client.importRideFile(file, file.name, {
              clientName,
              deduplicate: true,
            });
            if (res.deduplicated) {
              deduplicated += 1;
            } else {
              imported += 1;
            }
            lastRide = { rideId: res.ride_id, summary: res.summary };
          } catch (err) {
            failed.push({
              filename: file.name,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
        setUploadSummary({ imported, deduplicated, failed });
        await refreshRides();
        if (lastRide) {
          setSelectedRideId(lastRide.rideId);
          setSelectedRideSummary(lastRide.summary);
          setSelectedRideLive(null);
          setRideDetailError(null);
        }
      } finally {
        setUploadingLogs(false);
        setUploadProgress(null);
      }
    },
    [getClient, refreshRides],
  );

  const effectiveStatus: CloudStreamStatus = !isConfigured
    ? 'unconfigured'
    : cloudError && !managerRef.current?.isActive
      ? 'error'
      : streamState.status;

  return {
    config,
    isConfigured,
    status: effectiveStatus,
    streamState,
    isStreaming: Boolean(streamState.rideId),
    verifyBusy,
    verifyNotice,
    cloudError,
    clearCloudError: () => setCloudError(null),
    latestSnapshot,
    lastSummary,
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
    saveAndVerify,
    clearCredentials,
    updateApiUrl,
    updateClientName,
    setAutoStreamEnabled,
    setRideMetadata,
    startStream,
    stopStream,
    sendMarker,
    refreshRides,
    refreshFleetAnalytics,
    selectRide,
    importRideFiles,
    clearUploadSummary,
    downloadRide,
    analyzeRide,
    analyzeCsv,
  };
}
