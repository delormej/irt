import { useCallback, useEffect, useRef, useState } from 'react';
import {
  GearConfig,
  GearEstimate,
  GearEstimator,
  GearOverrideEvent,
} from '../model/gearEstimator';
import {
  GearCsvSample,
  buildGearRideCsv,
  loadGearConfig,
  saveGearConfig,
  triggerCsvDownload,
} from '../model/gearConfigStorage';

const MAX_GEAR_CSV_SAMPLES = 7200; // 2 hours at 1 Hz

export interface UseGearEstimatorInput {
  enabled: boolean;
  speedMps: number | null;
  cadenceRpm: number | null;
  powerW: number | null;
  /** Monotonic sample trigger (e.g. rideSamples.length or timestampMs) so we update cleanly at ~1 Hz. */
  sampleKey: number;
  onShiftEvent?: (estimate: GearEstimate) => void;
  onGearOverride?: (override: GearOverrideEvent) => void;
}

export function useGearEstimator(input: UseGearEstimatorInput) {
  const [gearConfig, setGearConfigState] = useState<GearConfig>(() => loadGearConfig());
  const estimatorRef = useRef<GearEstimator | null>(null);
  if (!estimatorRef.current) {
    estimatorRef.current = new GearEstimator(gearConfig);
  }

  const csvSamplesRef = useRef<GearCsvSample[]>([]);
  const [csvSampleCount, setCsvSampleCount] = useState(0);
  const [gearEstimate, setGearEstimate] = useState<GearEstimate | null>(null);
  const onShiftEventRef = useRef(input.onShiftEvent);
  const onGearOverrideRef = useRef(input.onGearOverride);

  useEffect(() => {
    onShiftEventRef.current = input.onShiftEvent;
  }, [input.onShiftEvent]);

  useEffect(() => {
    onGearOverrideRef.current = input.onGearOverride;
  }, [input.onGearOverride]);

  const setGearConfig = useCallback((next: GearConfig) => {
    setGearConfigState(next);
    saveGearConfig(next);
    estimatorRef.current?.setConfig(next);
    setGearEstimate((prev) =>
      prev
        ? {
            ...prev,
            measuredWheelCircumferenceMm: estimatorRef.current!.getStats().measuredWheelCircumferenceMm,
            scaleFactor: estimatorRef.current!.getStats().scaleFactor,
            stats: estimatorRef.current!.getStats(),
          }
        : null,
    );
  }, []);

  const resetGearStats = useCallback(() => {
    estimatorRef.current?.reset();
    csvSamplesRef.current = [];
    setCsvSampleCount(0);
    setGearEstimate(null);
  }, []);

  const swapFrontRing = useCallback(() => {
    const estimator = estimatorRef.current;
    if (!estimator) return;
    const result = estimator.swapFrontRing(Date.now());
    if (!result) return;

    setGearEstimate(result.estimate);
    onGearOverrideRef.current?.(result.override);

    const row: GearCsvSample = {
      timestampMs: result.override.timestampMs,
      powerW: result.override.powerW ?? 0,
      speedMps: result.override.speedMps,
      cadenceRpm: result.override.cadenceRpm,
      developmentM: result.override.developmentM,
      gearRatio: result.override.calibratedRatio ?? result.override.newRatio,
      gearFront: result.override.newFront,
      gearRear: result.override.newRear,
      shiftEvent: 'ring_swap',
    };
    const buf = csvSamplesRef.current;
    buf.push(row);
    if (buf.length > MAX_GEAR_CSV_SAMPLES) {
      buf.shift();
    }
    setCsvSampleCount(buf.length);
  }, []);

  const exportGearCsv = useCallback(() => {
    if (csvSamplesRef.current.length === 0) return;
    const content = buildGearRideCsv(csvSamplesRef.current);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    triggerCsvDownload(`irt-gear-ride-${stamp}.csv`, content);
  }, []);

  const lastKeyRef = useRef<number | null>(null);

  useEffect(() => {
    if (!input.enabled || input.sampleKey === 0) return;
    if (lastKeyRef.current === input.sampleKey) return;
    lastKeyRef.current = input.sampleKey;

    const estimator = estimatorRef.current;
    if (!estimator) return;

    const timestampMs = Date.now();
    const est = estimator.update({
      timestampMs,
      speedMps: input.speedMps,
      cadenceRpm: input.cadenceRpm,
      powerW: input.powerW,
    });
    setGearEstimate(est);

    if (est.shiftEvent !== null) {
      onShiftEventRef.current?.(est);
    }

    const row: GearCsvSample = {
      timestampMs,
      powerW: input.powerW ?? 0,
      speedMps: input.speedMps,
      cadenceRpm: input.cadenceRpm,
      developmentM: est.developmentM,
      gearRatio: est.gearRatio,
      gearFront: est.gearFront,
      gearRear: est.gearRear,
      shiftEvent: est.shiftEvent,
    };
    const buf = csvSamplesRef.current;
    buf.push(row);
    if (buf.length > MAX_GEAR_CSV_SAMPLES) {
      buf.shift();
    }
    setCsvSampleCount(buf.length);
  }, [input.enabled, input.sampleKey, input.speedMps, input.cadenceRpm, input.powerW]);

  return {
    gearConfig,
    setGearConfig,
    gearEstimate,
    csvSampleCount,
    swapFrontRing,
    resetGearStats,
    exportGearCsv,
  };
}
