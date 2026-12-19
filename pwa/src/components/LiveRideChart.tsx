import { RideSample } from '../hooks/useAntDevice';
import { SpeedIcon } from './m3/Icons';

interface LiveRideChartProps {
  samples: RideSample[];
  showSpeed: boolean;
  showServo: boolean;
}

export function LiveRideChart({ samples, showSpeed, showServo }: LiveRideChartProps) {
  const width = 800;
  const height = 240;
  const padL = 48;
  const padR = 44;
  const padT = 16;
  const padB = 26;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  if (samples.length < 2) {
    return (
      <div className="md-chart-empty">
        <SpeedIcon size={28} />
        <div>
          Waiting for live telemetry samples… Connect to a roller and spin to see the realtime
          chart.
        </div>
      </div>
    );
  }

  const maxPower = Math.max(
    250,
    Math.ceil((Math.max(...samples.map((s) => s.powerW)) + 40) / 50) * 50,
  );
  const maxSpeed = Math.max(
    25,
    Math.ceil((Math.max(...samples.map((s) => s.speedMph)) + 5) / 5) * 5,
  );

  const xAt = (i: number) => padL + (i / (samples.length - 1)) * plotW;
  const yPower = (w: number) => padT + plotH - (Math.min(w, maxPower) / maxPower) * plotH;
  const ySpeed = (mph: number) => padT + plotH - (Math.min(mph, maxSpeed) / maxSpeed) * plotH;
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

  const speedPoints = samples
    .map((s, i) => `${xAt(i).toFixed(1)},${ySpeed(s.speedMph).toFixed(1)}`)
    .join(' ');

  const servoPoints = samples
    .map((s, i) =>
      s.servoPos !== null ? `${xAt(i).toFixed(1)},${yServo(s.servoPos).toFixed(1)}` : null,
    )
    .filter(Boolean)
    .join(' ');

  const gridTicks = [0, 0.25, 0.5, 0.75, 1];
  const spanSec = Math.round(
    (samples[samples.length - 1].timestampMs - samples[0].timestampMs) / 1000,
  );

  return (
    <div className="md-chart-wrap">
      <svg
        viewBox={`0 0 ${width} ${height}`}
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
            </g>
          );
        })}

        {/* Power area + line */}
        <polygon points={powerArea} fill="url(#pwrGrad)" />
        <polyline
          points={powerPoints}
          fill="none"
          stroke="var(--md-sys-color-primary)"
          strokeWidth="2.4"
          strokeLinejoin="round"
        />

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
