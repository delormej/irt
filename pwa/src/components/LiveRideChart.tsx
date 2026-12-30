import { useEffect, useRef, useState } from 'react';
import { RideSample } from '../hooks/useAntDevice';
import { SpeedIcon } from './m3/Icons';

export interface ErgTargetChartData {
  /** SVG path string with M/H/V commands split across non-ERG gaps. */
  pathD: string;
  /** Isolated single-sample ERG points so a 1-sample target is still visible. */
  singlePoints: Array<{ x: number; y: number }>;
}

/**
 * Build a stepped SVG path for ERG target power, breaking the path whenever
 * a sample is not in ERG mode so mode switches never draw misleading ramps.
 */
export function buildErgTargetPath(
  samples: RideSample[],
  xAt: (index: number) => number,
  yPower: (watts: number) => number,
): ErgTargetChartData {
  const pathParts: string[] = [];
  const singlePoints: Array<{ x: number; y: number }> = [];

  let runPoints: Array<{ x: number; y: number }> = [];

  const flushRun = () => {
    if (runPoints.length === 1) {
      singlePoints.push(runPoints[0]);
    } else if (runPoints.length > 1) {
      const seg: string[] = [`M ${runPoints[0].x.toFixed(1)},${runPoints[0].y.toFixed(1)}`];
      let prevY = runPoints[0].y;
      for (let j = 1; j < runPoints.length; j++) {
        const pt = runPoints[j];
        if (Math.abs(pt.y - prevY) > 0.05) {
          seg.push(`H ${pt.x.toFixed(1)} V ${pt.y.toFixed(1)}`);
        } else {
          seg.push(`H ${pt.x.toFixed(1)}`);
        }
        prevY = pt.y;
      }
      pathParts.push(seg.join(' '));
    }
    runPoints = [];
  };

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (s.mode === 'erg' && s.target !== null) {
      runPoints.push({ x: xAt(i), y: yPower(s.target) });
    } else {
      flushRun();
    }
  }
  flushRun();

  return {
    pathD: pathParts.join(' '),
    singlePoints,
  };
}

export interface SeriesPathData {
  /** SVG path string with M/L commands split across null/missing gaps. */
  pathD: string;
  /** Isolated single-sample points so a 1-sample run is still visible. */
  singlePoints: Array<{ x: number; y: number }>;
}

/**
 * Build a polyline-style SVG path from a nullable sample accessor, breaking the
 * path whenever a sample has no reading so dropouts never draw misleading lines.
 */
export function buildLineSeriesPath(
  samples: RideSample[],
  getValue: (sample: RideSample) => number | null | undefined,
  xAt: (index: number) => number,
  yAt: (value: number) => number,
): SeriesPathData {
  const pathParts: string[] = [];
  const singlePoints: Array<{ x: number; y: number }> = [];
  let runPoints: Array<{ x: number; y: number }> = [];

  const flushRun = () => {
    if (runPoints.length === 1) {
      singlePoints.push(runPoints[0]);
    } else if (runPoints.length > 1) {
      pathParts.push(
        runPoints
          .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
          .join(' '),
      );
    }
    runPoints = [];
  };

  for (let i = 0; i < samples.length; i++) {
    const val = getValue(samples[i]);
    if (val !== undefined && val !== null) {
      runPoints.push({ x: xAt(i), y: yAt(val) });
    } else {
      flushRun();
    }
  }
  flushRun();

  return {
    pathD: pathParts.join(' '),
    singlePoints,
  };
}

/**
 * Build a polyline-style SVG path for external power meter watts, breaking the
 * path whenever a sample has no PM reading so dropouts never draw misleading lines.
 */
export function buildPmPowerPath(
  samples: RideSample[],
  xAt: (index: number) => number,
  yPower: (watts: number) => number,
): SeriesPathData {
  return buildLineSeriesPath(samples, (s) => s.pmPowerW, xAt, yPower);
}

/**
 * Build a polyline-style SVG path for cadence (rpm), breaking the path whenever
 * a sample has no cadence reading.
 */
export function buildCadencePath(
  samples: RideSample[],
  xAt: (index: number) => number,
  yCadence: (rpm: number) => number,
): SeriesPathData {
  return buildLineSeriesPath(samples, (s) => s.cadenceRpm, xAt, yCadence);
}

interface LiveRideChartProps {
  samples: RideSample[];
  showPower?: boolean;
  showSpeed: boolean;
  showCadence?: boolean;
  showServo: boolean;
  showTarget?: boolean;
  showPmPower?: boolean;
  /** Expand SVG viewBox to match container dimensions cleanly via ResizeObserver. */
  fillContainer?: boolean;
}

export function LiveRideChart({
  samples,
  showPower = true,
  showSpeed,
  showCadence = false,
  showServo,
  showTarget = true,
  showPmPower = false,
  fillContainer = false,
}: LiveRideChartProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [measuredSize, setMeasuredSize] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    if (!fillContainer) {
      setMeasuredSize(null);
      return;
    }
    const el = wrapRef.current;
    if (!el) return;

    const update = (rawW: number, rawH: number) => {
      if (rawW <= 0 || rawH <= 0) return;
      const nextW = Math.max(240, Math.round(rawW));
      const nextH = Math.max(140, Math.round(rawH));
      setMeasuredSize((prev) =>
        prev && prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH },
      );
    };

    const rect = el.getBoundingClientRect();
    update(rect.width, rect.height);

    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      update(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [fillContainer, samples.length >= 2]);

  const width = fillContainer && measuredSize ? measuredSize.width : 800;
  const height = fillContainer && measuredSize ? measuredSize.height : 240;
  const isCompactWidth = fillContainer && width < 480;
  const padL = isCompactWidth ? 42 : 48;
  const padR =
    showSpeed && showCadence
      ? isCompactWidth
        ? 58
        : 68
      : showSpeed || showCadence
        ? isCompactWidth
          ? 36
          : 44
        : fillContainer
          ? 14
          : 44;
  const padT = fillContainer ? 12 : 16;
  const padB = fillContainer ? 22 : 26;
  const plotW = Math.max(1, width - padL - padR);
  const plotH = Math.max(1, height - padT - padB);

  if (samples.length < 2) {
    return (
      <div className={`md-chart-empty${fillContainer ? ' is-fill' : ''}`}>
        <SpeedIcon size={28} />
        <div>
          Waiting for live telemetry samples… Connect to a roller and spin to see the realtime
          chart.
        </div>
      </div>
    );
  }

  const maxSeriesPower = Math.max(
    0,
    ...samples.map((s) => {
      let maxW = showPower ? s.powerW : 0;
      if (showPmPower && s.pmPowerW !== undefined && s.pmPowerW !== null && s.pmPowerW > maxW) {
        maxW = s.pmPowerW;
      }
      if (showTarget && s.mode === 'erg' && s.target !== null && s.target > maxW) {
        maxW = s.target;
      }
      return maxW;
    }),
  );
  const maxPower = Math.max(250, Math.ceil((maxSeriesPower + 40) / 50) * 50);
  const maxSpeed = Math.max(
    25,
    Math.ceil((Math.max(...samples.map((s) => s.speedMph)) + 5) / 5) * 5,
  );
  const maxSampleCadence = Math.max(
    0,
    ...samples.map((s) => (s.cadenceRpm !== null ? s.cadenceRpm : 0)),
  );
  const maxCadence = Math.max(120, Math.ceil((maxSampleCadence + 10) / 20) * 20);

  const xAt = (i: number) => padL + (i / (samples.length - 1)) * plotW;
  const yPower = (w: number) => padT + plotH - (Math.min(w, maxPower) / maxPower) * plotH;
  const ySpeed = (mph: number) => padT + plotH - (Math.min(mph, maxSpeed) / maxSpeed) * plotH;
  const yCadence = (rpm: number) =>
    padT + plotH - (Math.min(Math.max(0, rpm), maxCadence) / maxCadence) * plotH;
  // Servo range 800..2000 (inverted: 800 = max resistance = top, 2000 = off = bottom)
  const yServo = (pos: number) => {
    const clamped = Math.min(2000, Math.max(800, pos));
    const norm = (2000 - clamped) / 1200;
    return padT + plotH - norm * plotH;
  };

  const powerPoints = samples
    .map((s, i) => `${xAt(i).toFixed(1)},${yPower(s.powerW).toFixed(1)}`)
    .join(' ');
  const powerArea = `${padL},${padT + plotH} ${powerPoints} ${(padL + plotW).toFixed(1)},${padT + plotH}`;

  const pmPowerChart = showPmPower ? buildPmPowerPath(samples, xAt, yPower) : null;
  const cadenceChart = showCadence ? buildCadencePath(samples, xAt, yCadence) : null;

  const speedPoints = samples
    .map((s, i) => `${xAt(i).toFixed(1)},${ySpeed(s.speedMph).toFixed(1)}`)
    .join(' ');

  const servoPoints = samples
    .map((s, i) =>
      s.servoPos !== null ? `${xAt(i).toFixed(1)},${yServo(s.servoPos).toFixed(1)}` : null,
    )
    .filter(Boolean)
    .join(' ');

  const ergTargetChart = showTarget ? buildErgTargetPath(samples, xAt, yPower) : null;

  const gridTicks = [0, 0.25, 0.5, 0.75, 1];
  const spanSec = Math.round(
    (samples[samples.length - 1].timestampMs - samples[0].timestampMs) / 1000,
  );

  return (
    <div ref={wrapRef} className={`md-chart-wrap${fillContainer ? ' is-fill' : ''}`}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio={fillContainer ? 'xMidYMid meet' : undefined}
        className="md-ride-svg"
        role="img"
        aria-label="Live ride telemetry chart"
      >
        <defs>
          <linearGradient id="pwrGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--md-sys-color-primary)" stopOpacity="0.32" />
            <stop offset="100%" stopColor="var(--md-sys-color-primary)" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {gridTicks.map((frac) => {
          const y = padT + plotH - frac * plotH;
          const pLabel = Math.round(maxPower * frac);
          const sLabel = Math.round(maxSpeed * frac);
          const cLabel = Math.round(maxCadence * frac);
          return (
            <g key={frac}>
              <line
                x1={padL}
                y1={y}
                x2={padL + plotW}
                y2={y}
                stroke="var(--md-sys-color-outline-variant)"
                strokeWidth="1"
                strokeOpacity="0.55"
              />
              <text
                x={padL - 8}
                y={y + 4}
                textAnchor="end"
                fill="var(--md-sys-color-on-surface-variant)"
                fontSize="11"
                fontFamily="var(--md-ref-typeface-mono)"
              >
                {pLabel}W
              </text>
              {showSpeed && (
                <text
                  x={padL + plotW + 8}
                  y={y + 4}
                  textAnchor="start"
                  fill="var(--md-ext-color-success)"
                  fontSize="11"
                  fontFamily="var(--md-ref-typeface-mono)"
                >
                  {sLabel}
                </text>
              )}
              {showCadence && (
                <text
                  x={showSpeed ? padL + plotW + (isCompactWidth ? 29 : 34) : padL + plotW + 8}
                  y={y + 4}
                  textAnchor="start"
                  fill="var(--md-ext-color-cadence)"
                  fontSize="11"
                  fontFamily="var(--md-ref-typeface-mono)"
                >
                  {cLabel}
                </text>
              )}
            </g>
          );
        })}

        {/* Power area + line */}
        {showPower && (
          <>
            <polygon points={powerArea} fill="url(#pwrGrad)" />
            <polyline
              points={powerPoints}
              fill="none"
              stroke="var(--md-sys-color-primary)"
              strokeWidth="2.4"
              strokeLinejoin="round"
            />
          </>
        )}

        {/* External Power Meter line */}
        {pmPowerChart && pmPowerChart.pathD && (
          <path
            d={pmPowerChart.pathD}
            fill="none"
            stroke="var(--md-sys-color-tertiary)"
            strokeWidth="2.2"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        )}
        {pmPowerChart?.singlePoints.map((pt, idx) => (
          <circle
            key={`pm-${idx}`}
            cx={pt.x}
            cy={pt.y}
            r="2.8"
            fill="var(--md-sys-color-tertiary)"
          />
        ))}

        {/* ERG Target power stepped line */}
        {ergTargetChart && ergTargetChart.pathD && (
          <path
            d={ergTargetChart.pathD}
            fill="none"
            stroke="var(--md-sys-color-secondary)"
            strokeWidth="2"
            strokeDasharray="6 4"
            strokeLinecap="round"
          />
        )}
        {ergTargetChart?.singlePoints.map((pt, idx) => (
          <circle
            key={idx}
            cx={pt.x}
            cy={pt.y}
            r="3"
            fill="var(--md-sys-color-secondary)"
          />
        ))}

        {/* Speed line */}
        {showSpeed && (
          <polyline
            points={speedPoints}
            fill="none"
            stroke="var(--md-ext-color-success)"
            strokeWidth="2"
            strokeLinejoin="round"
          />
        )}

        {/* Cadence line */}
        {cadenceChart && cadenceChart.pathD && (
          <path
            d={cadenceChart.pathD}
            fill="none"
            stroke="var(--md-ext-color-cadence)"
            strokeWidth="1.9"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        )}
        {cadenceChart?.singlePoints.map((pt, idx) => (
          <circle
            key={`cad-${idx}`}
            cx={pt.x}
            cy={pt.y}
            r="2.5"
            fill="var(--md-ext-color-cadence)"
          />
        ))}

        {/* Servo resistance line */}
        {showServo && servoPoints && (
          <polyline
            points={servoPoints}
            fill="none"
            stroke="var(--md-ext-color-warning)"
            strokeWidth="1.8"
            strokeDasharray="4 3"
            strokeLinejoin="round"
          />
        )}

        {/* X-axis labels */}
        <text
          x={padL}
          y={height - 6}
          fill="var(--md-sys-color-on-surface-variant)"
          fontSize="11"
          fontFamily="var(--md-ref-typeface-mono)"
        >
          -{spanSec}s
        </text>
        <text
          x={padL + plotW}
          y={height - 6}
          textAnchor="end"
          fill="var(--md-sys-color-on-surface-variant)"
          fontSize="11"
          fontFamily="var(--md-ref-typeface-mono)"
        >
          now ({samples.length} pts)
        </text>
      </svg>
    </div>
  );
}
