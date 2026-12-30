import { useMemo, useState } from 'react';
import {
  FecIrtSettings,
  FecMagCal,
  FecPowerAdjustSettings,
  FecUserConfig,
  IrtExtraInfo,
  TrainerTelemetry,
} from '../ant/irtProtocol';
import { formatWeightFromKg, WeightUnit } from '../ant/weightUnits';
import {
  baseResistanceWatts,
  basicPercentFromUserPos,
  clamp,
  DEFAULT_MODEL_SETTINGS,
  eddyAOfX,
  eddySpeedFactor,
  evaluateOperatingPoint,
  ExploreControlMode,
  getMagnetSpec,
  magnetResistanceWatts,
  MagnetType,
  MODEL_CONSTANTS,
  ModelSettings,
  MPS_TO_KPH,
  MPS_TO_MPH,
  simulateThermalWarmup,
  thermalVPkMps,
  userPosFromBasicPercent,
} from '../model/magnetServoModel';
import { ActiveDevice } from '../hooks/useAntDevice';
import { BikeIcon, BoltIcon, InfoIcon, ReplayIcon, SpeedIcon, TuneIcon } from './m3/Icons';

type SpeedUnit = 'mph' | 'kph';
type CurveTab = 'power_speed' | 'magnet_lut' | 'speed_thermal';

interface ExplorerPreset {
  id: string;
  label: string;
  caption: string;
  mode: ExploreControlMode;
  speedMps: number;
  servoPos?: number;
  ergWatts?: number;
  gradePct?: number;
  drumDeltaTC?: number;
}

const EXPLORER_PRESETS: readonly ExplorerPreset[] = [
  {
    id: 'easy_spin',
    label: 'Easy Spin (Mag Off)',
    caption: 'Base tire & drum drag only (Servo 2000)',
    mode: 'servo',
    speedMps: 18 / MPS_TO_MPH,
    servoPos: 2000,
    drumDeltaTC: 0,
  },
  {
    id: 'erg_220',
    label: 'Sweet Spot ERG (220 W)',
    caption: 'Auto-adjusts magnet as speed changes',
    mode: 'erg',
    speedMps: 18 / MPS_TO_MPH,
    ergWatts: 220,
    drumDeltaTC: 8,
  },
  {
    id: 'hill_climb',
    label: '6% Hill Climb (Sim)',
    caption: 'Simulates gravity + wind + rolling resistance',
    mode: 'sim',
    speedMps: 13 / MPS_TO_MPH,
    gradePct: 6,
    drumDeltaTC: 12,
  },
  {
    id: 'max_sprint',
    label: 'Max Sprint (Servo 800)',
    caption: 'Magnet closest to drum for maximum braking',
    mode: 'servo',
    speedMps: 26 / MPS_TO_MPH,
    servoPos: 800,
    drumDeltaTC: 5,
  },
  {
    id: 'hot_drum',
    label: 'Hot Drum (+25°C)',
    caption: 'See how aluminum warmth shifts eddy power',
    mode: 'servo',
    speedMps: 20 / MPS_TO_MPH,
    servoPos: 1100,
    drumDeltaTC: 25,
  },
];

export interface ServoModelExplorerViewProps {
  activeDevice: ActiveDevice | null;
  extraInfo: IrtExtraInfo | null;
  telemetry: TrainerTelemetry;
  fecSettings: FecIrtSettings | null;
  fecUserConfig: FecUserConfig | null;
  fecPowerAdjust: FecPowerAdjustSettings | null;
  fecMagCal?: FecMagCal | null;
  weightUnit: WeightUnit;
  onWeightUnitChange: (unit: WeightUnit) => void;
}

function formatSpeed(speedMps: number, unit: SpeedUnit, decimals = 1): string {
  const val = unit === 'mph' ? speedMps * MPS_TO_MPH : speedMps * MPS_TO_KPH;
  return `${val.toFixed(decimals)} ${unit}`;
}

function speedValueInUnit(speedMps: number, unit: SpeedUnit): number {
  return unit === 'mph' ? speedMps * MPS_TO_MPH : speedMps * MPS_TO_KPH;
}

function mpsFromUnit(val: number, unit: SpeedUnit): number {
  return unit === 'mph' ? val / MPS_TO_MPH : val / MPS_TO_KPH;
}

/**
 * Interactive 2D face-on SVG schematic showing the aluminum flywheel face on the left
 * and the short magnet armature sweeping into/out of occlusion over the outer face of the flywheel.
 */
function MagnetDrumSchematic({
  userServoPos,
  actualServoPos,
  servoOffset,
  speedMps,
  speedUnit,
  baseWatts,
  magnetWatts,
  totalWatts,
  kGap,
  drumDeltaTC,
  magnetType,
}: {
  userServoPos: number;
  actualServoPos: number;
  servoOffset: number;
  speedMps: number;
  speedUnit: SpeedUnit;
  baseWatts: number;
  magnetWatts: number;
  totalWatts: number;
  kGap: number;
  drumDeltaTC: number;
  magnetType: MagnetType;
}) {
  const spec = getMagnetSpec(magnetType);
  // Normalized engagement: 0 at >=1600, 1 at spec.maxResistancePos
  const engagement = clamp(
    (MODEL_CONSTANTS.SERVO_MIN_RESISTANCE - userServoPos) /
      (MODEL_CONSTANTS.SERVO_MIN_RESISTANCE - spec.maxResistancePos),
    0,
    1,
  );
  const isParked = userServoPos >= MODEL_CONSTANTS.SERVO_MIN_RESISTANCE;

  // Proportions anchored to docs/hardware-reference.md & docs/mag-calibration-cad/magnet_cal_jig.scad:
  //   Flywheel OD = 127.3 mm (R = 63.66 mm => fwR = 82 px, scale = 1.288 px/mm)
  //   Outer mass ring ID = 77.3 mm (25 mm thick => fwRecessR = 50 px); hub boss = 30 mm (fwHubR = 19 px)
  //   Small magnet (17x10 mm): 55 mm teardrop arm (33 mm cup, 22 mm pivot boss, 28.5 mm c-to-c),
  //     measured 7.85°/100 ticks slope from small-magnet-800/1150/1300.jpg.
  //   Large magnet (1.00x0.50 in = 25.4x12.7 mm): measured 33.5 mm cup, 25 mm pivot boss;
  //     armLen kept at 40 px pending direct c-to-c caliper check of the 46.5 mm tip-to-tip arm.
  const isSmall = magnetType === 'small';
  const pxPerMm = 82 / 63.662;
  const fwCx = 132;
  const fwCy = 116;
  const fwR = 82;
  const fwRecessR = Math.round(38.662 * pxPerMm); // 50 px (77.3 mm ID, 25 mm outer band)
  const fwHubR = Math.round(15.0 * pxPerMm); // 19 px (30 mm center bearing boss)
  const pivotX = isSmall ? 233 : 237;
  const pivotY = isSmall ? 138 : 136;
  const armLen = isSmall ? 28.5 * pxPerMm : 40; // 36.7 px small (28.5 mm c-to-c)
  const magR = (isSmall ? 8.5 : 12.7) * pxPerMm; // 11.0 px (17 mm) vs 16.4 px (25.4 mm)
  const cupR = (isSmall ? 16.5 : 16.75) * pxPerMm; // 21.3 px (33 mm) vs 21.6 px (33.5 mm)
  const bossR = (isSmall ? 11.0 : 12.5) * pxPerMm; // 14.2 px (22 mm) vs 16.1 px (25 mm)
  const degPer100 = isSmall ? 7.85 : 8.5;
  const angleAt800 = isSmall ? 185 : 180;
  const servoAngleDeg = (pos: number) => angleAt800 - ((pos - 800) / 100) * degPer100;

  // Linear servo sweep (deg, SVG coords where +y is down & angles increase clockwise):
  //   Small (7.85°/100): 900 => 177.2° (100% on 25 mm band), 1600 => 122.2° (clear), 2000 => 90.8°
  //   Large (8.50°/100): 800 => 180.0° (full overlap),        1600 => 112.0° (clear), 2000 => 78.0°
  const clampedServoPos = clamp(userServoPos, spec.maxResistancePos, 2000);
  const armAngleDeg = servoAngleDeg(clampedServoPos);
  const armAngleRad = (armAngleDeg * Math.PI) / 180;
  const magCx = pivotX + armLen * Math.cos(armAngleRad);
  const magCy = pivotY + armLen * Math.sin(armAngleRad);

  // Smooth tangent teardrop path joining pivot boss (r=bossR) and magnet cup (r=cupR)
  const sinAlpha = (cupR - bossR) / armLen;
  const cosAlpha = Math.sqrt(1 - sinAlpha * sinAlpha);
  const bTx = -bossR * sinAlpha;
  const bTy = bossR * cosAlpha;
  const cTx = armLen - cupR * sinAlpha;
  const cTy = cupR * cosAlpha;
  const armPath = `M ${bTx.toFixed(2)} ${(-bTy).toFixed(2)} L ${cTx.toFixed(2)} ${(-cTy).toFixed(
    2,
  )} A ${cupR.toFixed(1)} ${cupR.toFixed(1)} 0 1 1 ${cTx.toFixed(2)} ${cTy.toFixed(2)} L ${bTx.toFixed(
    2,
  )} ${bTy.toFixed(2)} A ${bossR.toFixed(1)} ${bossR.toFixed(1)} 0 0 1 ${bTx.toFixed(2)} ${(-bTy).toFixed(2)} Z`;

  const arcStartRad = (servoAngleDeg(2000) * Math.PI) / 180;
  const arcEndRad = (servoAngleDeg(spec.maxResistancePos) * Math.PI) / 180;
  const markerPos = (pos: number, extraR = 0) => {
    const rad = (servoAngleDeg(pos) * Math.PI) / 180;
    return {
      x: pivotX + (armLen + extraR) * Math.cos(rad),
      y: pivotY + (armLen + extraR) * Math.sin(rad),
    };
  };
  const maxMarker = markerPos(spec.maxResistancePos, magR + 9);
  const off1600Marker = markerPos(1600, magR + 14);
  const park2000Marker = markerPos(2000, magR + 14);

  const eddyIntensity = clamp(magnetWatts / 450, 0, 1);
  const spinDurSec = speedMps > 0.5 ? clamp(3.2 / speedMps, 0.25, 4) : 0;
  const basePctBar = totalWatts > 0 ? (baseWatts / totalWatts) * 100 : 100;
  const magPctBar = totalWatts > 0 ? (magnetWatts / totalWatts) * 100 : 0;

  return (
    <div className="md-explorer-schematic-card">
      <div className="md-explorer-schematic-header">
        <div>
          <h3 className="md-explorer-subhead">Inside the Resistance Unit</h3>
          <p className="md-muted" style={{ margin: '2px 0 0', fontSize: '0.82rem' }}>
            Looking face-on at the machined aluminum flywheel (<code>127.3 mm</code> OD,{' '}
            <code>25 mm</code> rim): a teardrop arm sweeps the{' '}
            <strong>{isSmall ? '17 mm' : '25.4 mm (1")'}</strong> round magnet from parked off the
            rim (<code>2000 → 1600</code>) across the outer aluminum band to its peak stop at{' '}
            <code>{spec.maxResistancePos}</code>.{' '}
            {isSmall
              ? 'Scaled to the 55 mm small-magnet carrier (33 / 22 mm, 28.5 mm c-to-c, 7.85° / 100 ticks). '
              : ''}
            The face-to-face air gap stays fixed (tuned by <code>gap_offset</code>).
          </p>
        </div>
        <span className={`md-chip ${isParked ? '' : 'primary'}`}>
          {isParked
            ? 'Off Flywheel Edge (0%)'
            : `${Math.round(engagement * 100)}% Face Sweep`}
        </span>
      </div>

      <svg
        viewBox="0 0 540 248"
        className="md-explorer-diagram-svg"
        role="img"
        aria-label="Interactive 2D flywheel face and sweeping magnet armature schematic"
      >
        <defs>
          <radialGradient id="drumGrad" cx="50%" cy="50%" r="50%">
            <stop offset="60%" stopColor="var(--md-sys-color-surface-container-highest)" />
            <stop offset="100%" stopColor="var(--md-sys-color-outline-variant)" />
          </radialGradient>
          <radialGradient id="drumRecessGrad" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="var(--md-sys-color-surface-container-low)" />
            <stop offset="82%" stopColor="var(--md-sys-color-surface-container)" />
            <stop offset="100%" stopColor="var(--md-sys-color-surface-container-high)" />
          </radialGradient>
          <radialGradient id="eddyGlow" cx="50%" cy="50%" r="50%">
            <stop
              offset="0%"
              stopColor="var(--md-ext-color-warning)"
              stopOpacity={0.22 + eddyIntensity * 0.68}
            />
            <stop offset="100%" stopColor="var(--md-ext-color-warning)" stopOpacity="0" />
          </radialGradient>
          <clipPath id="flywheelFaceClip">
            <circle cx={fwCx} cy={fwCy} r={fwR} />
          </clipPath>
        </defs>

        {/* Background frame */}
        <rect
          x="6"
          y="6"
          width="528"
          height="236"
          rx="16"
          fill="var(--md-sys-color-surface-container-lowest)"
          stroke="var(--md-sys-color-outline-variant)"
          strokeOpacity="0.45"
        />

        {/* Sweep arc track guide (2000 -> 1600 -> 800) */}
        <path
          d={`M ${(pivotX + armLen * Math.cos(arcStartRad)).toFixed(1)} ${(
            pivotY +
            armLen * Math.sin(arcStartRad)
          ).toFixed(1)} A ${armLen} ${armLen} 0 0 1 ${(
            pivotX +
            armLen * Math.cos(arcEndRad)
          ).toFixed(1)} ${(pivotY + armLen * Math.sin(arcEndRad)).toFixed(1)}`}
          fill="none"
          stroke="var(--md-sys-color-outline)"
          strokeWidth="1.4"
          strokeDasharray="3 3"
          opacity="0.6"
        />

        {/* Aluminum Flywheel (Face View on Left — thick outer mass band + hollowed-out center recess) */}
        <g transform={`translate(${fwCx}, ${fwCy})`}>
          {/* Outer thick aluminum mass band */}
          <circle
            cx="0"
            cy="0"
            r={fwR}
            fill="url(#drumGrad)"
            stroke="var(--md-sys-color-outline)"
            strokeWidth="2.5"
          />
          {/* Hollowed-out recessed center cup (0.62R) */}
          <circle
            cx="0"
            cy="0"
            r={fwRecessR}
            fill="url(#drumRecessGrad)"
            stroke="var(--md-sys-color-outline)"
            strokeOpacity="0.65"
            strokeWidth="1.5"
          />
          {/* Subtle dashed centerline of the outer eddy-current track */}
          <circle
            cx="0"
            cy="0"
            r={(fwR + fwRecessR) / 2}
            fill="none"
            stroke="var(--md-sys-color-outline-variant)"
            strokeWidth="1"
            strokeDasharray="5 5"
            opacity="0.7"
          />

          {/* Spinning flywheel rotation cues */}
          <g>
            {spinDurSec > 0 && (
              <animateTransform
                attributeName="transform"
                type="rotate"
                from="0 0 0"
                to="360 0 0"
                dur={`${spinDurSec.toFixed(2)}s`}
                repeatCount="indefinite"
              />
            )}
            <line
              x1={-(fwRecessR - 4)}
              y1="0"
              x2={fwRecessR - 4}
              y2="0"
              stroke="var(--md-sys-color-outline)"
              strokeWidth="1.6"
              opacity="0.3"
            />
            <line
              x1="0"
              y1={-(fwRecessR - 4)}
              x2="0"
              y2={fwRecessR - 4}
              stroke="var(--md-sys-color-outline)"
              strokeWidth="1.6"
              opacity="0.3"
            />
            <circle
              cx={(fwR + fwRecessR) / 2}
              cy="0"
              r="3.2"
              fill="var(--md-sys-color-primary)"
              opacity="0.85"
            />
          </g>

          {/* Center bearing hub (0.24R) */}
          <circle
            cx="0"
            cy="0"
            r={fwHubR}
            fill="var(--md-sys-color-surface-container-highest)"
            stroke="var(--md-sys-color-outline)"
            strokeWidth="2"
          />
          <circle
            cx="0"
            cy="0"
            r="10"
            fill="var(--md-sys-color-surface-container-high)"
            stroke="var(--md-sys-color-outline-variant)"
            strokeWidth="1.2"
          />
          <circle cx="0" cy="0" r="4.5" fill="var(--md-sys-color-primary)" />
        </g>

        {/* Sweep position markers (rendered dynamically above flywheel for active magnet stop) */}
        <text
          x={maxMarker.x.toFixed(1)}
          y={(maxMarker.y + 3).toFixed(1)}
          textAnchor="end"
          fontSize="9.5"
          fontFamily="var(--md-ref-typeface-mono)"
          fill="var(--md-sys-color-on-surface-variant)"
        >
          {spec.maxResistancePos}
        </text>
        <text
          x={off1600Marker.x.toFixed(1)}
          y={off1600Marker.y.toFixed(1)}
          textAnchor="middle"
          fontSize="9.5"
          fontFamily="var(--md-ref-typeface-mono)"
          fill="var(--md-sys-color-on-surface-variant)"
        >
          1600
        </text>
        <text
          x={park2000Marker.x.toFixed(1)}
          y={park2000Marker.y.toFixed(1)}
          textAnchor="middle"
          fontSize="9.5"
          fontFamily="var(--md-ref-typeface-mono)"
          fill="var(--md-sys-color-on-surface-variant)"
        >
          2000
        </text>

        {/* Eddy-current braking footprint clipped directly onto the flywheel face */}
        {!isParked && (
          <g clipPath="url(#flywheelFaceClip)">
            <circle cx={magCx} cy={magCy} r={magR + 12} fill="url(#eddyGlow)" />
            <circle
              cx={magCx}
              cy={magCy}
              r={magR}
              fill="var(--md-ext-color-warning)"
              fillOpacity={0.14 + eddyIntensity * 0.28}
              stroke="var(--md-ext-color-warning)"
              strokeWidth="1.5"
              strokeDasharray="3 2"
            />
          </g>
        )}

        {/* Short Teardrop Pivot Armature & Round Neodymium Magnet Disc */}
        <g transform={`translate(${pivotX}, ${pivotY}) rotate(${armAngleDeg.toFixed(1)})`}>
          <path
            d={armPath}
            fill="var(--md-sys-color-secondary-container)"
            fillOpacity="0.9"
            stroke="var(--md-sys-color-outline)"
            strokeWidth="1.5"
          />
          {/* 4-bolt servo horn hole pattern around pivot */}
          {[-4.5, 4.5].map((bx) =>
            [-4.5, 4.5].map((by) => (
              <circle
                key={`${bx},${by}`}
                cx={bx}
                cy={by}
                r="1.4"
                fill="var(--md-sys-color-on-surface-variant)"
                opacity="0.6"
              />
            )),
          )}
          {/* Round neodymium magnet disc */}
          <circle
            cx={armLen}
            cy="0"
            r={magR}
            fill={
              isParked
                ? 'var(--md-sys-color-surface-container-highest)'
                : 'var(--md-sys-color-primary)'
            }
            fillOpacity={isParked ? 0.92 : 0.8}
            stroke="var(--md-sys-color-on-surface)"
            strokeWidth="1.5"
          />
          <text
            x={armLen}
            y="3"
            textAnchor="middle"
            transform={`rotate(${(-armAngleDeg).toFixed(1)}, ${armLen}, 0)`}
            fill={
              isParked
                ? 'var(--md-sys-color-on-surface-variant)'
                : 'var(--md-sys-color-on-primary)'
            }
            fontSize="8"
            fontWeight="700"
          >
            MAG
          </text>
        </g>

        {/* Servo Pivot Hub */}
        <circle
          cx={pivotX}
          cy={pivotY}
          r="7"
          fill="var(--md-sys-color-primary-container)"
          stroke="var(--md-sys-color-primary)"
          strokeWidth="2"
        />
        <circle cx={pivotX} cy={pivotY} r="2.5" fill="var(--md-sys-color-primary)" />

        {/* Flywheel Labels */}
        <text
          x={fwCx}
          y="22"
          textAnchor="middle"
          fill="var(--md-sys-color-on-surface)"
          fontSize="12"
          fontWeight="600"
        >
          Aluminum Flywheel Face
        </text>
        <text
          x={fwCx}
          y="220"
          textAnchor="middle"
          fill="var(--md-sys-color-on-surface-variant)"
          fontSize="10.5"
          fontFamily="var(--md-ref-typeface-mono)"
        >
          {formatSpeed(speedMps, speedUnit)} · ΔT +{drumDeltaTC.toFixed(0)}°C
        </text>

        {/* Callout Card on Right */}
        <g transform="translate(362, 34)">
          <rect
            x="0"
            y="0"
            width="156"
            height="176"
            rx="12"
            fill="var(--md-sys-color-surface-container)"
            stroke="var(--md-sys-color-outline-variant)"
          />
          <text
            x="12"
            y="22"
            fontSize="11"
            fontWeight="600"
            fill="var(--md-sys-color-on-surface-variant)"
          >
            SERVO COMMAND
          </text>
          <text
            x="12"
            y="44"
            fontSize="20"
            fontWeight="700"
            fontFamily="var(--md-ref-typeface-mono)"
            fill="var(--md-sys-color-primary)"
          >
            {userServoPos}
          </text>
          <text
            x="12"
            y="60"
            fontSize="10.5"
            fontFamily="var(--md-ref-typeface-mono)"
            fill="var(--md-sys-color-on-surface-variant)"
          >
            {servoOffset !== 0
              ? `actual: ${actualServoPos} (${servoOffset > 0 ? '+' : ''}${servoOffset})`
              : 'user = actual (offset 0)'}
          </text>
          <text
            x="12"
            y="75"
            fontSize="10.5"
            fontFamily="var(--md-ref-typeface-mono)"
            fill="var(--md-sys-color-on-surface-variant)"
          >
            gap scale: {kGap.toFixed(3)}×
          </text>

          <line x1="12" y1="86" x2="144" y2="86" stroke="var(--md-sys-color-outline-variant)" />

          <text
            x="12"
            y="104"
            fontSize="11"
            fontWeight="600"
            fill="var(--md-sys-color-on-surface-variant)"
          >
            POWER SPLIT
          </text>
          <text
            x="12"
            y="123"
            fontSize="11.5"
            fontFamily="var(--md-ref-typeface-mono)"
            fill="var(--md-sys-color-on-surface)"
          >
            Base: {Math.round(baseWatts)} W
          </text>
          <text
            x="12"
            y="140"
            fontSize="11.5"
            fontFamily="var(--md-ref-typeface-mono)"
            fill="var(--md-ext-color-warning)"
          >
            Mag:  {Math.round(magnetWatts)} W
          </text>
          <text
            x="12"
            y="162"
            fontSize="13.5"
            fontWeight="700"
            fontFamily="var(--md-ref-typeface-mono)"
            fill="var(--md-sys-color-primary)"
          >
            Total: {Math.round(totalWatts)} W
          </text>
        </g>
      </svg>

      {/* Proportional Power Recipe Bar */}
      <div className="md-explorer-recipe">
        <div className="md-explorer-recipe-bar" aria-label="Power composition bar">
          <div
            className="md-explorer-recipe-base"
            style={{ width: `${basePctBar.toFixed(1)}%` }}
            title={`Base tire & drum drag: ${Math.round(baseWatts)} W`}
          />
          <div
            className="md-explorer-recipe-mag"
            style={{ width: `${magPctBar.toFixed(1)}%` }}
            title={`Magnetic eddy-current braking: ${Math.round(magnetWatts)} W`}
          />
        </div>
        <div className="md-explorer-recipe-legend">
          <span>
            <i className="md-dot base" /> Base Drag: <strong>{Math.round(baseWatts)} W</strong>
          </span>
          <span>
            <i className="md-dot mag" /> Magnet Eddy: <strong>{Math.round(magnetWatts)} W</strong>
          </span>
          <span>
            <i className="md-dot total" /> Total: <strong>{Math.round(totalWatts)} W</strong>
          </span>
        </div>
      </div>
    </div>
  );
}

/**
 * Interactive SVG Curve Explorer with three views:
 *   1. Power vs. Speed (envelope, active curve, target limits, operating point)
 *   2. Magnet Engagement LUT A(x) vs. Servo Position (with Standard Level pins & offset view)
 *   3. Smythe Speed Factor & 15-min Drum Thermal Drift
 */
function ExplorerCurveCharts({
  curveTab,
  onCurveTabChange,
  mode,
  speedMps,
  speedUnit,
  userServoPos,
  ergWatts,
  gradePct,
  settings,
  onSelectServoPos,
  liveSpeedMps,
  livePowerW,
}: {
  curveTab: CurveTab;
  onCurveTabChange: (tab: CurveTab) => void;
  mode: ExploreControlMode;
  speedMps: number;
  speedUnit: SpeedUnit;
  userServoPos: number;
  ergWatts: number;
  gradePct: number;
  settings: ModelSettings;
  onSelectServoPos: (pos: number) => void;
  liveSpeedMps: number | null;
  livePowerW: number | null;
}) {
  const [hoverSpeedMph, setHoverSpeedMph] = useState<number | null>(null);
  const [hoverServo, setHoverServo] = useState<number | null>(null);
  const [hoverThermalSpeedMph, setHoverThermalSpeedMph] = useState<number | null>(null);

  const width = 760;
  const height = 310;
  const padL = 56;
  const padR = 24;
  const padT = 22;
  const padB = 38;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const maxSpeedMph = 35;
  const magnetType: MagnetType = settings.magnetType ?? 'large';
  const spec = getMagnetSpec(magnetType);

  // Precompute Power vs Speed curves across 0..35 mph in 0.5 mph steps
  const speedPoints = useMemo(() => {
    const pts: {
      mph: number;
      mps: number;
      baseW: number;
      maxW: number;
      activeW: number;
      targetW: number | null;
      solvedServo: number;
      status: string;
    }[] = [];

    for (let mph = 0; mph <= maxSpeedMph; mph += 0.5) {
      const mps = mph / MPS_TO_MPH;
      const baseW = baseResistanceWatts(mps, settings.drag, settings.rr);
      const maxW =
        baseW +
        magnetResistanceWatts(
          mps,
          spec.maxResistancePos,
          settings.gapOffset,
          settings.drumDeltaTC,
          magnetType,
        );
      const op = evaluateOperatingPoint({
        mode,
        speedMps: mps,
        servoPos: userServoPos,
        ergWatts,
        gradePct,
        settings,
      });
      pts.push({
        mph,
        mps,
        baseW,
        maxW,
        activeW: op.totalWatts,
        targetW: op.targetWatts,
        solvedServo: op.userServoPos,
        status: op.status,
      });
    }
    return pts;
  }, [mode, userServoPos, ergWatts, gradePct, settings, magnetType, spec.maxResistancePos]);

  // Y-axis ceiling for Power vs Speed chart
  const maxChartWatts = useMemo(() => {
    const peakEnvelope = Math.max(...speedPoints.map((p) => p.maxW));
    const peakTarget = Math.max(
      0,
      ...speedPoints.map((p) => (p.targetW !== null && p.targetW < 1800 ? p.targetW : 0)),
    );
    const rawMax = Math.max(600, peakEnvelope, peakTarget);
    return Math.ceil(rawMax / 100) * 100;
  }, [speedPoints]);

  const currentOp = useMemo(
    () =>
      evaluateOperatingPoint({
        mode,
        speedMps,
        servoPos: userServoPos,
        ergWatts,
        gradePct,
        settings,
      }),
    [mode, speedMps, userServoPos, ergWatts, gradePct, settings],
  );

  // Hover point for Power vs Speed
  const hoverPowerPoint = useMemo(() => {
    if (hoverSpeedMph === null) return null;
    const mps = clamp(hoverSpeedMph, 0, maxSpeedMph) / MPS_TO_MPH;
    return evaluateOperatingPoint({
      mode,
      speedMps: mps,
      servoPos: userServoPos,
      ergWatts,
      gradePct,
      settings,
    });
  }, [hoverSpeedMph, mode, userServoPos, ergWatts, gradePct, settings]);

  // Thermal warmup series for Tab 3
  const warmupSeries = useMemo(
    () => simulateThermalWarmup(speedMps, currentOp.userServoPos, settings, 15, 10),
    [speedMps, currentOp.userServoPos, settings],
  );

  const renderPowerSpeedChart = () => {
    const xAtMph = (mph: number) => padL + (mph / maxSpeedMph) * plotW;
    const yAtW = (w: number) => padT + plotH - (clamp(w, 0, maxChartWatts) / maxChartWatts) * plotH;

    const basePolyline = speedPoints
      .map((p) => `${xAtMph(p.mph).toFixed(1)},${yAtW(p.baseW).toFixed(1)}`)
      .join(' ');
    const baseArea = `${padL},${padT + plotH} ${basePolyline} ${(padL + plotW).toFixed(1)},${padT + plotH}`;

    const maxPolyline = speedPoints
      .map((p) => `${xAtMph(p.mph).toFixed(1)},${yAtW(p.maxW).toFixed(1)}`)
      .join(' ');

    const activePolyline = speedPoints
      .map((p) => `${xAtMph(p.mph).toFixed(1)},${yAtW(p.activeW).toFixed(1)}`)
      .join(' ');

    const targetPolyline =
      mode !== 'servo'
        ? speedPoints
            .filter((p) => p.targetW !== null)
            .map((p) => `${xAtMph(p.mph).toFixed(1)},${yAtW(p.targetW ?? 0).toFixed(1)}`)
            .join(' ')
        : '';

    // Standard level family curves in direct servo mode
    const levelCurves =
      mode === 'servo'
        ? spec.standardLevels
            .filter((l) => l.userPos < 1600 && l.userPos > spec.maxResistancePos)
            .map((lvl) => ({
              ...lvl,
              points: speedPoints
                .map((p) => {
                  const w =
                    p.baseW +
                    magnetResistanceWatts(
                      p.mps,
                      lvl.userPos,
                      settings.gapOffset,
                      settings.drumDeltaTC,
                      magnetType,
                    );
                  return `${xAtMph(p.mph).toFixed(1)},${yAtW(w).toFixed(1)}`;
                })
                .join(' '),
            }))
        : [];

    const minSpeedMph = settings.minAdjustSpeedMps * MPS_TO_MPH;
    const minSpeedX = xAtMph(clamp(minSpeedMph, 0, maxSpeedMph));

    const curX = xAtMph(clamp(currentOp.speedMph, 0, maxSpeedMph));
    const curY = yAtW(currentOp.totalWatts);

    const gridW = [0, 0.25, 0.5, 0.75, 1];
    const gridMph = [0, 5, 10, 15, 20, 25, 30, 35];

    return (
      <>
        <div className="md-explorer-chart-toolbar">
          <div className="md-explorer-legend">
            <span className="md-legend-item">
              <i className="md-legend-line active" /> Actual Roller Power
            </span>
            <span className="md-legend-item">
              <i className="md-legend-line base" /> Base Drag Floor (Mag Off)
            </span>
            <span className="md-legend-item">
              <i className="md-legend-line ceiling" /> Max Magnet Ceiling ({spec.maxResistancePos})
            </span>
            {mode !== 'servo' && (
              <span className="md-legend-item">
                <i className="md-legend-line target" /> Requested Target
              </span>
            )}
          </div>
          {hoverPowerPoint && (
            <span className="md-chip primary mono">
              @{formatSpeed(hoverPowerPoint.speedMps, speedUnit)} → {Math.round(hoverPowerPoint.totalWatts)} W
              (Base {Math.round(hoverPowerPoint.baseWatts)} + Mag {Math.round(hoverPowerPoint.magnetWatts)})
              {mode !== 'servo' ? ` · Servo ${hoverPowerPoint.userServoPos}` : ''}
            </span>
          )}
        </div>

        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="md-ride-svg"
          role="img"
          aria-label="Power vs speed curve"
          onMouseMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const svgX = ((e.clientX - rect.left) / rect.width) * width;
            const frac = clamp((svgX - padL) / plotW, 0, 1);
            setHoverSpeedMph(Math.round(frac * maxSpeedMph * 2) / 2);
          }}
          onMouseLeave={() => setHoverSpeedMph(null)}
        >
          {/* Min adjust speed cutoff region in ERG/SIM */}
          {mode !== 'servo' && minSpeedMph > 0 && (
            <g>
              <rect
                x={padL}
                y={padT}
                width={Math.max(0, minSpeedX - padL)}
                height={plotH}
                fill="var(--md-ext-color-warning)"
                fillOpacity="0.11"
              />
              <line
                x1={minSpeedX}
                y1={padT}
                x2={minSpeedX}
                y2={padT + plotH}
                stroke="var(--md-ext-color-warning)"
                strokeWidth="1.2"
                strokeDasharray="4 4"
              />
              <text
                x={Math.min(minSpeedX + 5, padL + 80)}
                y={padT + 14}
                fontSize="10"
                fontWeight="600"
                fill="var(--md-ext-color-warning)"
              >
                Min Speed Cutoff ({formatSpeed(settings.minAdjustSpeedMps, speedUnit)})
              </text>
            </g>
          )}

          {/* Grid lines */}
          {gridW.map((frac) => {
            const y = padT + plotH - frac * plotH;
            const label = Math.round(maxChartWatts * frac);
            return (
              <g key={frac}>
                <line
                  x1={padL}
                  y1={y}
                  x2={padL + plotW}
                  y2={y}
                  stroke="var(--md-sys-color-outline-variant)"
                  strokeOpacity="0.45"
                />
                <text
                  x={padL - 8}
                  y={y + 4}
                  textAnchor="end"
                  fontSize="11"
                  fontFamily="var(--md-ref-typeface-mono)"
                  fill="var(--md-sys-color-on-surface-variant)"
                >
                  {label}W
                </text>
              </g>
            );
          })}

          {gridMph.map((mph) => {
            const x = xAtMph(mph);
            const labelVal =
              speedUnit === 'mph' ? `${mph}` : `${Math.round((mph / MPS_TO_MPH) * MPS_TO_KPH)}`;
            return (
              <g key={mph}>
                <line
                  x1={x}
                  y1={padT}
                  x2={x}
                  y2={padT + plotH}
                  stroke="var(--md-sys-color-outline-variant)"
                  strokeOpacity="0.3"
                />
                <text
                  x={x}
                  y={height - 14}
                  textAnchor="middle"
                  fontSize="11"
                  fontFamily="var(--md-ref-typeface-mono)"
                  fill="var(--md-sys-color-on-surface-variant)"
                >
                  {labelVal}
                </text>
              </g>
            );
          })}
          <text
            x={padL + plotW / 2}
            y={height - 2}
            textAnchor="middle"
            fontSize="10.5"
            fill="var(--md-sys-color-on-surface-variant)"
          >
            Wheel Speed ({speedUnit})
          </text>

          {/* Base resistance shaded floor */}
          <polygon points={baseArea} fill="var(--md-sys-color-secondary)" fillOpacity="0.16" />
          <polyline
            points={basePolyline}
            fill="none"
            stroke="var(--md-sys-color-secondary)"
            strokeWidth="2"
            strokeDasharray="5 3"
          />

          {/* Faint standard levels in Direct Servo mode */}
          {levelCurves.map((lvl) => (
            <polyline
              key={lvl.level}
              points={lvl.points}
              fill="none"
              stroke="var(--md-sys-color-outline)"
              strokeWidth="1"
              strokeOpacity="0.38"
            />
          ))}

          {/* Max Magnet Ceiling */}
          <polyline
            points={maxPolyline}
            fill="none"
            stroke="var(--md-ext-color-warning)"
            strokeWidth="1.8"
            strokeDasharray="6 4"
          />

          {/* Requested Target curve in ERG/SIM */}
          {mode !== 'servo' && targetPolyline && (
            <polyline
              points={targetPolyline}
              fill="none"
              stroke="var(--md-sys-color-tertiary)"
              strokeWidth="2"
              strokeDasharray="3 3"
            />
          )}

          {/* Active Total Power Curve */}
          <polyline
            points={activePolyline}
            fill="none"
            stroke="var(--md-sys-color-primary)"
            strokeWidth="3"
            strokeLinejoin="round"
          />

          {/* Hover crosshair */}
          {hoverPowerPoint && (
            <g>
              <line
                x1={xAtMph(hoverPowerPoint.speedMph)}
                y1={padT}
                x2={xAtMph(hoverPowerPoint.speedMph)}
                y2={padT + plotH}
                stroke="var(--md-sys-color-on-surface-variant)"
                strokeWidth="1"
                strokeDasharray="3 3"
              />
              <circle
                cx={xAtMph(hoverPowerPoint.speedMph)}
                cy={yAtW(hoverPowerPoint.totalWatts)}
                r="5"
                fill="var(--md-sys-color-on-surface)"
              />
            </g>
          )}

          {/* Optional live connected roller point */}
          {liveSpeedMps !== null && livePowerW !== null && liveSpeedMps > 0.2 && (
            <g>
              <circle
                cx={xAtMph(clamp(liveSpeedMps * MPS_TO_MPH, 0, maxSpeedMph))}
                cy={yAtW(livePowerW)}
                r="6"
                fill="var(--md-ext-color-success)"
                stroke="var(--md-sys-color-surface)"
                strokeWidth="2"
              />
              <text
                x={xAtMph(clamp(liveSpeedMps * MPS_TO_MPH, 0, maxSpeedMph)) + 9}
                y={yAtW(livePowerW) + 4}
                fontSize="10.5"
                fontWeight="700"
                fill="var(--md-ext-color-success)"
              >
                LIVE ({Math.round(livePowerW)}W)
              </text>
            </g>
          )}

          {/* Current selected operating point */}
          <circle
            cx={curX}
            cy={curY}
            r="7"
            fill="var(--md-sys-color-primary)"
            stroke="var(--md-sys-color-surface)"
            strokeWidth="2.5"
          />
          <circle
            cx={curX}
            cy={curY}
            r="13"
            fill="var(--md-sys-color-primary)"
            fillOpacity="0.18"
          />
        </svg>
      </>
    );
  };

  const renderMagnetLutChart = () => {
    const minPos = spec.maxResistancePos;
    const maxPos = 2000;
    const xAtPos = (pos: number) => padL + ((pos - minPos) / (maxPos - minPos)) * plotW;
    const maxA = 650;
    const yAtA = (a: number) => padT + plotH - (clamp(a, 0, maxA) / maxA) * plotH;

    // Sample curve every 10 ticks
    const lutSamples: { pos: number; a: number; scaledA: number }[] = [];
    for (let pos = minPos; pos <= maxPos; pos += 10) {
      const a = eddyAOfX(pos, magnetType);
      lutSamples.push({ pos, a, scaledA: a * currentOp.kGap });
    }

    const baseLutPoints = lutSamples
      .map((s) => `${xAtPos(s.pos).toFixed(1)},${yAtA(s.a).toFixed(1)}`)
      .join(' ');
    const scaledLutPoints = lutSamples
      .map((s) => `${xAtPos(s.pos).toFixed(1)},${yAtA(s.scaledA).toFixed(1)}`)
      .join(' ');

    const activeX = xAtPos(clamp(currentOp.userServoPos, minPos, maxPos));
    const activeScaledA = eddyAOfX(currentOp.userServoPos, magnetType) * currentOp.kGap;
    const activeY = yAtA(activeScaledA);

    const actualPosClamped = clamp(currentOp.actualServoPos, minPos, maxPos);
    const actualX = xAtPos(actualPosClamped);

    const deadzoneX = xAtPos(1600);
    const hoverA = hoverServo !== null ? eddyAOfX(hoverServo, magnetType) * currentOp.kGap : null;
    const hoverMagW =
      hoverServo !== null
        ? magnetResistanceWatts(
            speedMps,
            hoverServo,
            settings.gapOffset,
            settings.drumDeltaTC,
            magnetType,
          )
        : null;

    return (
      <>
        <div className="md-explorer-chart-toolbar">
          <div className="md-explorer-legend">
            <span className="md-legend-item">
              <i className="md-legend-line active" /> Scaled Strength k_gap · A(x)
            </span>
            {Math.abs(currentOp.kGap - 1) > 0.002 && (
              <span className="md-legend-item">
                <i className="md-legend-line base" /> Nominal Factory A(x)
              </span>
            )}
            <span className="md-legend-item">
              <i className="md-legend-dot level" /> Clickable Standard Levels (L0–L6)
            </span>
          </div>
          {hoverServo !== null && hoverA !== null && hoverMagW !== null && (
            <span className="md-chip primary mono">
              Servo {hoverServo} ({Math.round(basicPercentFromUserPos(hoverServo, magnetType))}%) → A ={' '}
              {hoverA.toFixed(1)} W · {Math.round(hoverMagW)} W @{formatSpeed(speedMps, speedUnit)}
            </span>
          )}
        </div>

        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="md-ride-svg"
          role="img"
          aria-label="Magnetic engagement LUT curve vs servo position"
          onMouseMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const svgX = ((e.clientX - rect.left) / rect.width) * width;
            const frac = clamp((svgX - padL) / plotW, 0, 1);
            setHoverServo(Math.round((minPos + frac * (maxPos - minPos)) / 10) * 10);
          }}
          onMouseLeave={() => setHoverServo(null)}
        >
          {/* Active zone vs Parked dead-zone */}
          <rect
            x={deadzoneX}
            y={padT}
            width={padL + plotW - deadzoneX}
            height={plotH}
            fill="var(--md-sys-color-surface-container-high)"
            fillOpacity="0.65"
          />
          <line
            x1={deadzoneX}
            y1={padT}
            x2={deadzoneX}
            y2={padT + plotH}
            stroke="var(--md-sys-color-outline)"
            strokeDasharray="4 4"
          />
          <text
            x={(deadzoneX + padL + plotW) / 2}
            y={padT + 20}
            textAnchor="middle"
            fontSize="11"
            fontWeight="600"
            fill="var(--md-sys-color-on-surface-variant)"
          >
            Parked / Free-Spin Zone (0 W)
          </text>
          <text
            x={padL + 10}
            y={padT + 20}
            fontSize="11"
            fontWeight="600"
            fill="var(--md-sys-color-primary)"
          >
            Active Eddy Engagement Zone ({spec.maxResistancePos}–1600)
          </text>

          {/* Grid lines */}
          {[0, 150, 300, 450, 600].map((val) => {
            const y = yAtA(val);
            return (
              <g key={val}>
                <line
                  x1={padL}
                  y1={y}
                  x2={padL + plotW}
                  y2={y}
                  stroke="var(--md-sys-color-outline-variant)"
                  strokeOpacity="0.45"
                />
                <text
                  x={padL - 8}
                  y={y + 4}
                  textAnchor="end"
                  fontSize="11"
                  fontFamily="var(--md-ref-typeface-mono)"
                  fill="var(--md-sys-color-on-surface-variant)"
                >
                  {val}
                </text>
              </g>
            );
          })}

          {[spec.maxResistancePos, 1000, 1200, 1400, 1600, 1800, 2000].map((pos) => {
            const x = xAtPos(pos);
            return (
              <g key={pos}>
                <line
                  x1={x}
                  y1={padT}
                  x2={x}
                  y2={padT + plotH}
                  stroke="var(--md-sys-color-outline-variant)"
                  strokeOpacity="0.3"
                />
                <text
                  x={x}
                  y={height - 14}
                  textAnchor="middle"
                  fontSize="11"
                  fontFamily="var(--md-ref-typeface-mono)"
                  fill="var(--md-sys-color-on-surface-variant)"
                >
                  {pos}
                </text>
              </g>
            );
          })}
          <text
            x={padL + plotW / 2}
            y={height - 2}
            textAnchor="middle"
            fontSize="10.5"
            fill="var(--md-sys-color-on-surface-variant)"
          >
            User Servo Position (Lower = Magnet Swept Further Across Flywheel Face)
          </text>

          {/* Nominal baseline A(x) if k_gap != 1 */}
          {Math.abs(currentOp.kGap - 1) > 0.002 && (
            <polyline
              points={baseLutPoints}
              fill="none"
              stroke="var(--md-sys-color-secondary)"
              strokeWidth="1.8"
              strokeDasharray="4 4"
            />
          )}

          {/* Scaled A(x) curve */}
          <polyline
            points={scaledLutPoints}
            fill="none"
            stroke="var(--md-sys-color-primary)"
            strokeWidth="3"
            strokeLinejoin="round"
          />

          {/* Clickable standard level pins */}
          {spec.standardLevels.map((lvl) => {
            const lx = xAtPos(lvl.userPos);
            const ly = yAtA(eddyAOfX(lvl.userPos, magnetType) * currentOp.kGap);
            const isSelected = Math.abs(currentOp.userServoPos - lvl.userPos) <= 8;
            return (
              <g
                key={lvl.level}
                style={{ cursor: 'pointer' }}
                onClick={() => onSelectServoPos(lvl.userPos)}
              >
                <circle
                  cx={lx}
                  cy={ly}
                  r={isSelected ? 6 : 4.5}
                  fill={isSelected ? 'var(--md-ext-color-warning)' : 'var(--md-sys-color-tertiary)'}
                  stroke="var(--md-sys-color-surface)"
                  strokeWidth="1.5"
                />
                <text
                  x={lx}
                  y={ly - 10}
                  textAnchor="middle"
                  fontSize="10"
                  fontWeight="700"
                  fontFamily="var(--md-ref-typeface-mono)"
                  fill="var(--md-sys-color-on-surface)"
                >
                  L{lvl.level}
                </text>
              </g>
            );
          })}

          {/* Actual mechanical servo offset marker if non-zero */}
          {settings.servoOffset !== 0 && (
            <g>
              <line
                x1={activeX}
                y1={activeY}
                x2={actualX}
                y2={activeY}
                stroke="var(--md-ext-color-warning)"
                strokeWidth="2"
                strokeDasharray="3 2"
              />
              <line
                x1={actualX}
                y1={padT}
                x2={actualX}
                y2={padT + plotH}
                stroke="var(--md-ext-color-warning)"
                strokeWidth="1.5"
                strokeDasharray="4 3"
              />
              <text
                x={clamp(actualX + 6, padL + 10, padL + plotW - 110)}
                y={padT + 38}
                fontSize="10.5"
                fontWeight="700"
                fontFamily="var(--md-ref-typeface-mono)"
                fill="var(--md-ext-color-warning)"
              >
                Actual PWM: {currentOp.actualServoPos}
              </text>
            </g>
          )}

          {/* Hover crosshair */}
          {hoverServo !== null && hoverA !== null && (
            <g style={{ pointerEvents: 'none' }}>
              <line
                x1={xAtPos(hoverServo)}
                y1={padT}
                x2={xAtPos(hoverServo)}
                y2={padT + plotH}
                stroke="var(--md-sys-color-on-surface-variant)"
                strokeWidth="1"
                strokeDasharray="3 3"
              />
              {Math.abs(currentOp.kGap - 1) > 0.002 && (
                <circle
                  cx={xAtPos(hoverServo)}
                  cy={yAtA(eddyAOfX(hoverServo, magnetType))}
                  r="4"
                  fill="var(--md-sys-color-secondary)"
                  stroke="var(--md-sys-color-surface)"
                  strokeWidth="1.5"
                />
              )}
              <circle
                cx={xAtPos(hoverServo)}
                cy={yAtA(hoverA)}
                r="5"
                fill="var(--md-sys-color-on-surface)"
              />
            </g>
          )}

          {/* Active point */}
          <circle
            cx={activeX}
            cy={activeY}
            r="7"
            fill="var(--md-sys-color-primary)"
            stroke="var(--md-sys-color-surface)"
            strokeWidth="2.5"
          />
        </svg>
      </>
    );
  };

  const renderSpeedThermalChart = () => {
    // Left half: Smythe speed factor 0..35 mph; Right half: 15-min thermal warmup
    const xAtMph = (mph: number) => padL + (mph / maxSpeedMph) * plotW;
    const yAtPct = (pct: number) => padT + plotH - clamp(pct, 0, 1) * plotH;

    const coldCurve = speedPoints
      .map(
        (p) =>
          `${xAtMph(p.mph).toFixed(1)},${yAtPct(
            eddySpeedFactor(p.mps, 0, undefined, magnetType),
          ).toFixed(1)}`,
      )
      .join(' ');
    const hotCurve = speedPoints
      .map(
        (p) =>
          `${xAtMph(p.mph).toFixed(1)},${yAtPct(
            eddySpeedFactor(p.mps, settings.drumDeltaTC, undefined, magnetType),
          ).toFixed(1)}`,
      )
      .join(' ');

    const vPkColdMph = spec.vPk0Mps * MPS_TO_MPH;
    const vPkHotMph = thermalVPkMps(settings.drumDeltaTC, undefined, magnetType) * MPS_TO_MPH;
    const curFactor = eddySpeedFactor(speedMps, settings.drumDeltaTC, undefined, magnetType);
    const coldFactor = eddySpeedFactor(speedMps, 0, undefined, magnetType);

    const startMagW = warmupSeries[0]?.magWatts ?? 0;
    const endMagW = warmupSeries[warmupSeries.length - 1]?.magWatts ?? 0;
    const endDeltaT = warmupSeries[warmupSeries.length - 1]?.deltaTC ?? 0;
    const driftPct = startMagW > 1 ? ((endMagW - startMagW) / startMagW) * 100 : 0;

    const hoverMps = hoverThermalSpeedMph !== null ? hoverThermalSpeedMph / MPS_TO_MPH : null;
    const hoverCurFactor =
      hoverMps !== null
        ? eddySpeedFactor(hoverMps, settings.drumDeltaTC, undefined, magnetType)
        : null;
    const hoverColdFactor =
      hoverMps !== null ? eddySpeedFactor(hoverMps, 0, undefined, magnetType) : null;

    return (
      <div className="md-explorer-thermal-stack">
        <div className="md-explorer-chart-toolbar">
          <div className="md-explorer-legend">
            <span className="md-legend-item">
              <i className="md-legend-line base" /> Cold Drum (ΔT = 0°C, v_pk0 ={' '}
              {formatSpeed(spec.vPk0Mps, speedUnit)} fixed ROM constant)
            </span>
            <span className="md-legend-item">
              <i className="md-legend-line active" /> Current Drum (ΔT = +{settings.drumDeltaTC.toFixed(0)}°C, v_pk ={' '}
              {formatSpeed(thermalVPkMps(settings.drumDeltaTC, undefined, magnetType), speedUnit)})
            </span>
          </div>
          {hoverMps !== null && hoverCurFactor !== null && hoverColdFactor !== null ? (
            <span className="md-chip primary mono">
              @{formatSpeed(hoverMps, speedUnit)} → {(hoverCurFactor * 100).toFixed(1)}%
              {settings.drumDeltaTC > 0
                ? ` (vs ${(hoverColdFactor * 100).toFixed(1)}% cold)`
                : ''}
            </span>
          ) : (
            <span className="md-chip">
              Speed Factor: {(curFactor * 100).toFixed(1)}%
              {settings.drumDeltaTC > 0 ? ` (vs ${(coldFactor * 100).toFixed(1)}% cold)` : ''}
            </span>
          )}
        </div>

        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="md-ride-svg"
          role="img"
          aria-label="Smythe eddy-current speed factor curve"
          onMouseMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const svgX = ((e.clientX - rect.left) / rect.width) * width;
            const frac = clamp((svgX - padL) / plotW, 0, 1);
            setHoverThermalSpeedMph(Math.round(frac * maxSpeedMph * 2) / 2);
          }}
          onMouseLeave={() => setHoverThermalSpeedMph(null)}
        >
          {[0, 0.25, 0.5, 0.75, 1].map((f) => {
            const y = yAtPct(f);
            return (
              <g key={f}>
                <line
                  x1={padL}
                  y1={y}
                  x2={padL + plotW}
                  y2={y}
                  stroke="var(--md-sys-color-outline-variant)"
                  strokeOpacity="0.45"
                />
                <text
                  x={padL - 8}
                  y={y + 4}
                  textAnchor="end"
                  fontSize="11"
                  fontFamily="var(--md-ref-typeface-mono)"
                  fill="var(--md-sys-color-on-surface-variant)"
                >
                  {Math.round(f * 100)}%
                </text>
              </g>
            );
          })}

          {[0, 5, 10, 15, 20, 25, 30, 35].map((mph) => {
            const x = xAtMph(mph);
            const labelVal =
              speedUnit === 'mph' ? `${mph}` : `${Math.round((mph / MPS_TO_MPH) * MPS_TO_KPH)}`;
            return (
              <g key={mph}>
                <line
                  x1={x}
                  y1={padT}
                  x2={x}
                  y2={padT + plotH}
                  stroke="var(--md-sys-color-outline-variant)"
                  strokeOpacity="0.3"
                />
                <text
                  x={x}
                  y={height - 14}
                  textAnchor="middle"
                  fontSize="11"
                  fontFamily="var(--md-ref-typeface-mono)"
                  fill="var(--md-sys-color-on-surface-variant)"
                >
                  {labelVal}
                </text>
              </g>
            );
          })}
          <text
            x={padL + plotW / 2}
            y={height - 2}
            textAnchor="middle"
            fontSize="10.5"
            fill="var(--md-sys-color-on-surface-variant)"
          >
            Wheel Speed ({speedUnit}) — S-Curve Saturates Near High Speed
          </text>

          {/* Cold v_pk marker (50% speed factor) */}
          <line
            x1={xAtMph(vPkColdMph)}
            y1={yAtPct(0.5)}
            x2={xAtMph(vPkColdMph)}
            y2={padT + plotH}
            stroke="var(--md-sys-color-secondary)"
            strokeDasharray="3 3"
          />
          <line
            x1={xAtMph(vPkHotMph)}
            y1={yAtPct(0.5)}
            x2={xAtMph(vPkHotMph)}
            y2={padT + plotH}
            stroke="var(--md-sys-color-primary)"
            strokeDasharray="3 3"
          />
          <text
            x={xAtMph(vPkHotMph) + 6}
            y={yAtPct(0.5) + 14}
            fontSize="10.5"
            fontWeight="600"
            fill="var(--md-sys-color-primary)"
          >
            50% Half-Peak (v_pk)
          </text>

          <polyline
            points={coldCurve}
            fill="none"
            stroke="var(--md-sys-color-secondary)"
            strokeWidth="2"
            strokeDasharray="5 4"
          />
          {settings.drumDeltaTC > 0 && (
            <polyline
              points={hotCurve}
              fill="none"
              stroke="var(--md-sys-color-primary)"
              strokeWidth="3"
            />
          )}

          {/* Hover crosshair */}
          {hoverThermalSpeedMph !== null && hoverCurFactor !== null && hoverColdFactor !== null && (
            <g style={{ pointerEvents: 'none' }}>
              <line
                x1={xAtMph(hoverThermalSpeedMph)}
                y1={padT}
                x2={xAtMph(hoverThermalSpeedMph)}
                y2={padT + plotH}
                stroke="var(--md-sys-color-on-surface-variant)"
                strokeWidth="1"
                strokeDasharray="3 3"
              />
              {settings.drumDeltaTC > 0 && (
                <circle
                  cx={xAtMph(hoverThermalSpeedMph)}
                  cy={yAtPct(hoverColdFactor)}
                  r="4"
                  fill="var(--md-sys-color-secondary)"
                  stroke="var(--md-sys-color-surface)"
                  strokeWidth="1.5"
                />
              )}
              <circle
                cx={xAtMph(hoverThermalSpeedMph)}
                cy={yAtPct(hoverCurFactor)}
                r="5"
                fill="var(--md-sys-color-on-surface)"
              />
            </g>
          )}

          {/* Current speed dot */}
          <circle
            cx={xAtMph(clamp(currentOp.speedMph, 0, maxSpeedMph))}
            cy={yAtPct(curFactor)}
            r="6.5"
            fill="var(--md-sys-color-primary)"
            stroke="var(--md-sys-color-surface)"
            strokeWidth="2"
          />
        </svg>

        {/* Speed Factor Caption */}
        <p className="md-muted" style={{ margin: '0', fontSize: '0.82rem' }}>
          <code>v_pk0</code> ({spec.vPk0Mps.toFixed(3)} m/s) is a fixed compile-time firmware
          constant for the selected {spec.label} magnet assembly — not stored in flash or sent on
          Page <code>0xF5</code>.
        </p>

        {/* 15-min Thermal Warmup Simulation Strip */}
        <div className="md-explorer-warmup-box">
          <div className="md-explorer-warmup-head">
            <strong>15-Minute Thermal Drift Forecast (at current {formatSpeed(speedMps, speedUnit)} &amp; Servo {currentOp.userServoPos})</strong>
            <span className="md-muted" style={{ fontSize: '0.82rem' }}>
              {startMagW > 1
                ? `Drum warms +${endDeltaT.toFixed(1)}°C → raw eddy power drifts ${driftPct.toFixed(1)}% (${Math.round(startMagW)} W → ${Math.round(endMagW)} W); firmware tracks this in real time.`
                : 'Engage the magnet (servo < 1600) to see how eddy-current heat warms the aluminum drum.'}
            </span>
          </div>
          {startMagW > 1 && (
            <div className="md-explorer-warmup-grid">
              {warmupSeries
                .filter((_, idx) => idx % 3 === 0 || idx === warmupSeries.length - 1)
                .map((pt) => (
                  <div key={pt.minute.toFixed(1)} className="md-explorer-warmup-cell">
                    <span className="md-muted">{pt.minute.toFixed(0)}m</span>
                    <strong className="mono">+{pt.deltaTC.toFixed(1)}°C</strong>
                    <span className="mono">{Math.round(pt.magWatts)} W</span>
                  </div>
                ))}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <section className="md-card">
      <div className="md-card-header">
        <div className="md-card-title-group">
          <span className="md-card-icon">
            <SpeedIcon size={22} />
          </span>
          <div>
            <h2>Interactive Curves</h2>
            <p className="md-muted" style={{ margin: '2px 0 0', fontSize: '0.84rem' }}>
              Move your pointer over the chart to inspect exact watts, servo positions, and limits.
            </p>
          </div>
        </div>

        <div className="md-segmented" role="tablist" aria-label="Model curve views">
          {(
            [
              ['power_speed', 'Power vs Speed'],
              ['magnet_lut', 'Magnet Curve A(x)'],
              ['speed_thermal', 'Speed & Heat'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={curveTab === id}
              className={`md-segmented-btn ${curveTab === id ? 'selected' : ''}`}
              onClick={() => onCurveTabChange(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="md-chart-wrap">
        {curveTab === 'power_speed' && renderPowerSpeedChart()}
        {curveTab === 'magnet_lut' && renderMagnetLutChart()}
        {curveTab === 'speed_thermal' && renderSpeedThermalChart()}
      </div>
    </section>
  );
}

export function ServoModelExplorerView({
  activeDevice,
  extraInfo,
  telemetry,
  fecSettings,
  fecUserConfig,
  fecPowerAdjust,
  fecMagCal,
  weightUnit,
  onWeightUnitChange,
}: ServoModelExplorerViewProps) {
  const [speedUnit, setSpeedUnit] = useState<SpeedUnit>('mph');
  const [mode, setMode] = useState<ExploreControlMode>('servo');
  const [curveTab, setCurveTab] = useState<CurveTab>('power_speed');

  const [speedMps, setSpeedMps] = useState<number>(18 / MPS_TO_MPH);
  const [servoPos, setServoPos] = useState<number>(1100);
  const [ergWatts, setErgWatts] = useState<number>(220);
  const [gradePct, setGradePct] = useState<number>(4.0);
  const [settings, setSettings] = useState<ModelSettings>(DEFAULT_MODEL_SETTINGS);
  const [showLiveOverlay, setShowLiveOverlay] = useState<boolean>(true);
  const [loadedBanner, setLoadedBanner] = useState<string | null>(null);

  const magnetType: MagnetType = settings.magnetType ?? 'large';
  const spec = getMagnetSpec(magnetType);

  const hasConnectedSettings = Boolean(
    fecSettings || fecUserConfig || fecPowerAdjust || fecMagCal,
  );

  const handleMagnetTypeChange = (nextType: MagnetType) => {
    const nextSpec = getMagnetSpec(nextType);
    setSettings((prev) => ({ ...prev, magnetType: nextType }));
    setServoPos((prev) => (prev < nextSpec.maxResistancePos ? nextSpec.maxResistancePos : prev));
    setLoadedBanner(null);
  };

  const handleLoadConnectedSettings = () => {
    let clampedOffsetWarning: string | null = null;
    if (fecSettings && (fecSettings.servoOffset < -200 || fecSettings.servoOffset > 450)) {
      const clamped = clamp(fecSettings.servoOffset, -200, 450);
      clampedOffsetWarning = ` Warning: roller reported out-of-range servo_offset (${fecSettings.servoOffset}); clamped to ${clamped} in the explorer.`;
    }
    setSettings((prev) => {
      const next = { ...prev };
      if (fecSettings) {
        if (fecSettings.drag > 0) next.drag = fecSettings.drag;
        if (fecSettings.rr > 0) next.rr = fecSettings.rr;
        next.servoOffset = clamp(fecSettings.servoOffset, -200, 450);
      }
      if (fecUserConfig) {
        next.totalWeightKg = clamp(fecUserConfig.userWeightKg + fecUserConfig.bikeWeightKg, 20, 250);
      }
      if (fecPowerAdjust) {
        next.adjustSeconds = fecPowerAdjust.adjustSeconds;
        next.averageSeconds = fecPowerAdjust.averageSeconds;
        next.smoothingSteps = fecPowerAdjust.servoSmoothingSteps;
        next.minAdjustSpeedMps = fecPowerAdjust.minAdjustSpeedMps / 10;
      }
      if (fecMagCal) {
        next.gapOffset = fecMagCal.uninitialized ? 0 : fecMagCal.gapOffset;
        if (fecMagCal.magnetType !== undefined) {
          next.magnetType = fecMagCal.magnetType;
        }
      }
      return next;
    });
    if (fecMagCal?.magnetType !== undefined) {
      const nextSpec = getMagnetSpec(fecMagCal.magnetType);
      setServoPos((prev) => (prev < nextSpec.maxResistancePos ? nextSpec.maxResistancePos : prev));
    }
    setLoadedBanner(
      `Loaded calibration & profile values from the connected roller.${clampedOffsetWarning ?? ''}`,
    );
  };

  const handleResetDefaults = () => {
    setSettings(DEFAULT_MODEL_SETTINGS);
    setLoadedBanner('Reset all model settings to factory Eddy v2 defaults.');
  };

  const applyPreset = (preset: ExplorerPreset) => {
    setMode(preset.mode);
    setSpeedMps(preset.speedMps);
    if (preset.servoPos !== undefined) {
      setServoPos(Math.max(spec.maxResistancePos, preset.servoPos));
    }
    if (preset.ergWatts !== undefined) setErgWatts(preset.ergWatts);
    if (preset.gradePct !== undefined) setGradePct(preset.gradePct);
    if (preset.drumDeltaTC !== undefined) {
      setSettings((prev) => ({ ...prev, drumDeltaTC: preset.drumDeltaTC ?? 0 }));
    }
    setLoadedBanner(null);
  };

  const op = useMemo(
    () =>
      evaluateOperatingPoint({
        mode,
        speedMps,
        servoPos,
        ergWatts,
        gradePct,
        settings,
      }),
    [mode, speedMps, servoPos, ergWatts, gradePct, settings],
  );

  const speedMinUnit = speedUnit === 'mph' ? 4 : 6;
  const speedMaxUnit = speedUnit === 'mph' ? 35 : 56;
  const currentSpeedUnitVal = speedValueInUnit(speedMps, speedUnit);

  const statusChip = useMemo(() => {
    if (mode === 'servo') {
      if (op.userServoPos >= MODEL_CONSTANTS.SERVO_MIN_RESISTANCE) {
        return { cls: '', text: 'Magnet Parked (Base Drag Only)' };
      }
      return {
        cls: 'ok',
        text: `Direct Servo ${op.userServoPos} (${Math.round(op.basicPct)}%)`,
      };
    }
    if (op.belowMinAdjustSpeed) {
      return {
        cls: 'warn',
        text: `Below Min Speed (${formatSpeed(settings.minAdjustSpeedMps, speedUnit)}) — Magnet Retracted to 1600`,
      };
    }
    if (op.status === 'speed_too_low') {
      return {
        cls: 'warn',
        text: `Speed Too Low for ${Math.round(op.targetWatts ?? 0)} W — Magnet Maxed at ${spec.maxResistancePos}`,
      };
    }
    if (op.status === 'speed_too_high') {
      return {
        cls: 'warn',
        text: `Speed Too High — Base Drag (${Math.round(op.baseWatts)} W) Exceeds Target`,
      };
    }
    return {
      cls: 'ok',
      text: `On Target (${Math.round(op.targetWatts ?? 0)} W) → Servo ${op.userServoPos}`,
    };
  }, [mode, op, settings.minAdjustSpeedMps, speedUnit, spec.maxResistancePos]);

  const liveSpeedMps =
    showLiveOverlay && activeDevice && telemetry.speedMps !== undefined ? telemetry.speedMps : null;
  const livePowerW =
    showLiveOverlay && activeDevice && telemetry.instantPowerW !== undefined
      ? telemetry.instantPowerW
      : null;

  // Approximate servo move duration at 50 Hz (20 ms per step)
  const moveTicksSample = 160;
  const smoothingTimeLabel =
    settings.smoothingSteps === 0
      ? 'instant (0 smoothing)'
      : `~${((moveTicksSample / Math.max(1, settings.smoothingSteps)) * 0.02).toFixed(1)}s per 160-tick move`;

  return (
    <div className="md-stack">
      {/* 1. Intro & Quick Presets */}
      <section className="md-card">
        <div className="md-card-header">
          <div className="md-card-title-group">
            <span className="md-card-icon">
              <BikeIcon size={22} />
            </span>
            <div>
              <h2>Magnet Servo Model Explorer</h2>
              <p className="md-muted" style={{ margin: '2px 0 0', fontSize: '0.88rem' }}>
                See how Inside Ride e-Motion rollers combine tire drag, magnet position, wheel
                speed, and drum warmth — and how each setting shapes the resistance curve.
              </p>
            </div>
          </div>

          <div className="md-row">
            <div className="md-segmented" role="group" aria-label="Magnet size">
              {(['large', 'small'] as const).map((mt) => (
                <button
                  key={mt}
                  type="button"
                  className={`md-segmented-btn ${magnetType === mt ? 'selected' : ''}`}
                  aria-pressed={magnetType === mt}
                  onClick={() => handleMagnetTypeChange(mt)}
                >
                  {mt === 'large' ? 'Large 30 mm' : 'Small 17 mm'}
                </button>
              ))}
            </div>
            <div className="md-segmented" role="group" aria-label="Speed units">
              {(['mph', 'kph'] as const).map((u) => (
                <button
                  key={u}
                  type="button"
                  className={`md-segmented-btn ${speedUnit === u ? 'selected' : ''}`}
                  onClick={() => setSpeedUnit(u)}
                >
                  {u}
                </button>
              ))}
            </div>
            <div className="md-segmented" role="group" aria-label="Weight units">
              {(['kg', 'lbs'] as const).map((u) => (
                <button
                  key={u}
                  type="button"
                  className={`md-segmented-btn ${weightUnit === u ? 'selected' : ''}`}
                  onClick={() => onWeightUnitChange(u)}
                >
                  {u}
                </button>
              ))}
            </div>
            {activeDevice && (
              <button
                type="button"
                className="md-btn md-btn-tonal sm"
                onClick={handleLoadConnectedSettings}
                disabled={!hasConnectedSettings}
                title={
                  hasConnectedSettings
                    ? 'Copy calibration & ERG settings from the connected roller'
                    : 'Read settings on the Bench tab first'
                }
              >
                <TuneIcon size={16} />
                Load Roller Settings
              </button>
            )}
            <button type="button" className="md-btn md-btn-outlined sm" onClick={handleResetDefaults}>
              <ReplayIcon size={16} />
              Reset Defaults
            </button>
          </div>
        </div>

        {loadedBanner && (
          <div className="md-banner info" role="status">
            <span className="md-banner-icon">
              <InfoIcon size={18} />
            </span>
            <span>{loadedBanner}</span>
          </div>
        )}

        {activeDevice && (telemetry.speedMps !== undefined || extraInfo) && (
          <div className="md-explorer-live-strip">
            <span className="md-chip ok">
              Live Roller: {telemetry.speedMps !== undefined ? formatSpeed(telemetry.speedMps, speedUnit) : '—'} ·{' '}
              {telemetry.instantPowerW !== undefined ? `${telemetry.instantPowerW} W` : '—'} · Servo{' '}
              {extraInfo ? extraInfo.servoPosition : '—'}
            </span>
            <label className="md-choice-item" style={{ padding: '2px 8px' }}>
              <input
                type="checkbox"
                checked={showLiveOverlay}
                onChange={(e) => setShowLiveOverlay(e.target.checked)}
              />
              <span>Show live point on chart</span>
            </label>
          </div>
        )}

        <div className="md-field-group">
          <span className="md-field-label">Try a Real-World Scenario</span>
          <div className="md-row">
            {EXPLORER_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="md-filter-chip"
                title={preset.caption}
                onClick={() => applyPreset(preset)}
              >
                {preset.id === 'max_sprint'
                  ? `Max Sprint (Servo ${spec.maxResistancePos})`
                  : preset.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* 2. Interactive Mechanical Diagram + Ride Controls */}
      <div className="md-explorer-hero-grid">
        <section className="md-card">
          <MagnetDrumSchematic
            userServoPos={op.userServoPos}
            actualServoPos={op.actualServoPos}
            servoOffset={settings.servoOffset}
            speedMps={op.speedMps}
            speedUnit={speedUnit}
            baseWatts={op.baseWatts}
            magnetWatts={op.magnetWatts}
            totalWatts={op.totalWatts}
            kGap={op.kGap}
            drumDeltaTC={settings.drumDeltaTC}
            magnetType={magnetType}
          />

          <div className="md-metrics">
            <div className="md-metric hero-card">
              <div className="md-metric-label">Total Power</div>
              <div className="md-metric-value hero">
                {Math.round(op.totalWatts)} <span className="md-unit">W</span>
              </div>
              <div className="md-metric-sub">
                {Math.round(op.baseWatts)} base + {Math.round(op.magnetWatts)} mag
              </div>
            </div>
            <div className="md-metric">
              <div className="md-metric-label">User Servo</div>
              <div className="md-metric-value tone-primary">{op.userServoPos}</div>
              <div className="md-metric-sub">{Math.round(op.basicPct)}% brake</div>
            </div>
            <div className="md-metric">
              <div className="md-metric-label">Actual PWM</div>
              <div className="md-metric-value">{op.actualServoPos}</div>
              <div className="md-metric-sub">offset {settings.servoOffset >= 0 ? '+' : ''}{settings.servoOffset}</div>
            </div>
            <div className="md-metric">
              <div className="md-metric-label">Steady Heat</div>
              <div className="md-metric-value tone-warning">
                +{op.steadyStateDeltaTC.toFixed(0)}°C
              </div>
              <div className="md-metric-sub">eq. drum rise</div>
            </div>
          </div>
        </section>

        <section className="md-card">
          <div className="md-card-header">
            <div className="md-card-title-group">
              <span className="md-card-icon">
                <BoltIcon size={22} />
              </span>
              <h2>Play With the Controls</h2>
            </div>
            <span className={`md-chip ${statusChip.cls}`}>{statusChip.text}</span>
          </div>

          <div className="md-field-group">
            <span className="md-field-label">1. Choose How You Control Resistance</span>
            <div className="md-segmented" role="group" aria-label="Control mode">
              {(
                [
                  ['servo', 'Direct Servo / %'],
                  ['erg', 'Target Power (ERG)'],
                  ['sim', 'Hill Climb (Sim)'],
                ] as const
              ).map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  className={`md-segmented-btn ${mode === m ? 'selected' : ''}`}
                  onClick={() => setMode(m)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Speed control */}
          <div className="md-field-group">
            <div className="md-explorer-slider-head">
              <span className="md-field-label">2. Wheel Speed</span>
              <span className="mono" style={{ fontWeight: 700 }}>
                {formatSpeed(speedMps, speedUnit)}
              </span>
            </div>
            <input
              type="range"
              className="md-slider"
              min={speedMinUnit}
              max={speedMaxUnit}
              step={0.5}
              value={Number(currentSpeedUnitVal.toFixed(1))}
              onChange={(e) => setSpeedMps(mpsFromUnit(Number(e.target.value), speedUnit))}
              aria-label="Wheel speed"
            />
            <div className="md-row">
              {[10, 15, 20, 25, 30].map((mph) => (
                <button
                  key={mph}
                  type="button"
                  className="md-btn md-btn-tonal sm"
                  onClick={() => setSpeedMps(mph / MPS_TO_MPH)}
                >
                  {speedUnit === 'mph'
                    ? `${mph} mph`
                    : `${Math.round((mph / MPS_TO_MPH) * MPS_TO_KPH)} kph`}
                </button>
              ))}
            </div>
          </div>

          {/* Mode-specific target control */}
          {mode === 'servo' && (
            <div className="md-field-group">
              <div className="md-explorer-slider-head">
                <span className="md-field-label">
                  3. Magnet Servo Position ({spec.maxResistancePos} Peak Stop ↔ 2000 Parked Off Edge)
                </span>
                <span className="mono" style={{ fontWeight: 700 }}>
                  {servoPos} ({Math.round(basicPercentFromUserPos(servoPos, magnetType))}%)
                </span>
              </div>
              <input
                type="range"
                className="md-slider"
                min={spec.maxResistancePos}
                max={MODEL_CONSTANTS.SERVO_PARKED_OFF}
                step={10}
                value={clamp(servoPos, spec.maxResistancePos, MODEL_CONSTANTS.SERVO_PARKED_OFF)}
                onChange={(e) => setServoPos(Number(e.target.value))}
                aria-label="Servo position"
              />
              <div className="md-row">
                {spec.standardLevels.map((lvl) => (
                  <button
                    key={lvl.level}
                    type="button"
                    className={`md-filter-chip ${Math.abs(servoPos - lvl.userPos) <= 5 ? 'selected' : ''}`}
                    onClick={() => setServoPos(lvl.userPos)}
                  >
                    L{lvl.level} ({lvl.userPos})
                  </button>
                ))}
              </div>
              <div className="md-field-row">
                <label className="md-muted" htmlFor="explorer-basic-pct" style={{ fontSize: '0.82rem' }}>
                  Or set Basic Resistance %:
                </label>
                <input
                  id="explorer-basic-pct"
                  type="number"
                  className="md-input"
                  min={0}
                  max={100}
                  step={5}
                  value={Math.round(basicPercentFromUserPos(servoPos, magnetType))}
                  onChange={(e) =>
                    setServoPos(
                      userPosFromBasicPercent(
                        clamp(Number(e.target.value) || 0, 0, 100),
                        magnetType,
                      ),
                    )
                  }
                  style={{ width: 92 }}
                />
              </div>
            </div>
          )}

          {mode === 'erg' && (
            <div className="md-field-group">
              <div className="md-explorer-slider-head">
                <span className="md-field-label">3. ERG Target Power</span>
                <span className="mono" style={{ fontWeight: 700 }}>
                  {ergWatts} W → Servo {op.userServoPos}
                </span>
              </div>
              <input
                type="range"
                className="md-slider"
                min={50}
                max={600}
                step={5}
                value={ergWatts}
                onChange={(e) => setErgWatts(Number(e.target.value))}
                aria-label="ERG target watts"
              />
              <div className="md-row">
                {[120, 180, 220, 280, 350, 450].map((w) => (
                  <button
                    key={w}
                    type="button"
                    className={`md-filter-chip ${ergWatts === w ? 'selected' : ''}`}
                    onClick={() => setErgWatts(w)}
                  >
                    {w} W
                  </button>
                ))}
              </div>
              <p className="md-muted" style={{ margin: 0, fontSize: '0.8rem' }}>
                In ERG mode, the trainer subtracts your Base Drag ({Math.round(op.baseWatts)} W) from{' '}
                {ergWatts} W and looks up the exact servo position for the remaining{' '}
                {Math.max(0, Math.round(ergWatts - op.baseWatts))} W of magnet braking.
              </p>
            </div>
          )}

          {mode === 'sim' && (
            <div className="md-field-group">
              <div className="md-explorer-slider-head">
                <span className="md-field-label">3. Virtual Hill Grade (%)</span>
                <span className="mono" style={{ fontWeight: 700 }}>
                  {gradePct >= 0 ? `+${gradePct.toFixed(1)}` : gradePct.toFixed(1)}% (Road Load{' '}
                  {Math.round(op.targetWatts ?? 0)} W)
                </span>
              </div>
              <input
                type="range"
                className="md-slider"
                min={-5}
                max={15}
                step={0.5}
                value={gradePct}
                onChange={(e) => setGradePct(Number(e.target.value))}
                aria-label="Simulated road grade percent"
              />
              <div className="md-row">
                {[-2, 0, 3, 6, 10, 12].map((g) => (
                  <button
                    key={g}
                    type="button"
                    className={`md-filter-chip ${Math.abs(gradePct - g) < 0.1 ? 'selected' : ''}`}
                    onClick={() => setGradePct(g)}
                  >
                    {g > 0 ? `+${g}%` : `${g}%`}
                  </button>
                ))}
              </div>
              <p className="md-muted" style={{ margin: 0, fontSize: '0.8rem' }}>
                Sim mode computes outdoor aero, rolling, and climbing power for{' '}
                {formatWeightFromKg(settings.totalWeightKg, weightUnit)} {weightUnit}, then moves
                the magnet so indoor resistance matches the road.
              </p>
            </div>
          )}

          {/* Drum temperature rise */}
          <div className="md-field-group">
            <div className="md-explorer-slider-head">
              <span className="md-field-label">4. Virtual Drum Warmth (ΔT above room temp)</span>
              <span className="mono" style={{ fontWeight: 700 }}>
                +{settings.drumDeltaTC.toFixed(0)}°C (v_pk {formatSpeed(op.vPkMps, speedUnit)})
              </span>
            </div>
            <input
              type="range"
              className="md-slider"
              min={0}
              max={45}
              step={1}
              value={settings.drumDeltaTC}
              onChange={(e) =>
                setSettings((prev) => ({ ...prev, drumDeltaTC: Number(e.target.value) }))
              }
              aria-label="Drum temperature rise in degrees C"
            />
            <p className="md-muted" style={{ margin: 0, fontSize: '0.8rem' }}>
              Hard intervals warm the aluminum drum, raising its electrical resistance and shifting
              peak magnetic torque slightly higher in speed. The firmware tracks ΔT automatically!
            </p>
          </div>
        </section>
      </div>

      {/* 3. Interactive Curves */}
      <ExplorerCurveCharts
        curveTab={curveTab}
        onCurveTabChange={setCurveTab}
        mode={mode}
        speedMps={speedMps}
        speedUnit={speedUnit}
        userServoPos={servoPos}
        ergWatts={ergWatts}
        gradePct={gradePct}
        settings={settings}
        onSelectServoPos={(pos) => {
          setMode('servo');
          setServoPos(pos);
        }}
        liveSpeedMps={liveSpeedMps}
        livePowerW={livePowerW}
      />

      {/* 4. Settings Involved — What Each One Controls */}
      <section className="md-card">
        <div className="md-card-header">
          <div className="md-card-title-group">
            <span className="md-card-icon">
              <TuneIcon size={22} />
            </span>
            <div>
              <h2>Settings That Shape the Model</h2>
              <p className="md-muted" style={{ margin: '2px 0 0', fontSize: '0.84rem' }}>
                Drag any slider below to watch the curves above react in real time.
              </p>
            </div>
          </div>
        </div>

        <div className="md-form-grid">
          {/* Rolling Resistance ca_rr */}
          <div className="md-field-group">
            <div className="md-explorer-slider-head">
              <span className="md-field-label">
                Rolling Resistance <code>ca_rr</code>
              </span>
              <span className="mono" style={{ fontWeight: 700 }}>
                {settings.rr.toFixed(2)} N
              </span>
            </div>
            <input
              type="range"
              className="md-slider"
              min={5}
              max={30}
              step={0.25}
              value={settings.rr}
              onChange={(e) => setSettings((prev) => ({ ...prev, rr: Number(e.target.value) }))}
              aria-label="Rolling resistance ca_rr"
            />
            <span className="md-muted" style={{ fontSize: '0.8rem' }}>
              <strong>What it changes:</strong> Lifts or lowers the entire Base Drag floor
              linearly with speed (tire pressure, rubber compound, drum preload). Default:{' '}
              <code>15.018 N</code>.
            </span>
          </div>

          {/* Drag ca_drag */}
          <div className="md-field-group">
            <div className="md-explorer-slider-head">
              <span className="md-field-label">
                Windage &amp; Bearing Drag <code>ca_drag</code>
              </span>
              <span className="mono" style={{ fontWeight: 700 }}>
                {settings.drag.toFixed(5)}
              </span>
            </div>
            <input
              type="range"
              className="md-slider"
              min={0.004}
              max={0.035}
              step={0.0005}
              value={settings.drag}
              onChange={(e) => setSettings((prev) => ({ ...prev, drag: Number(e.target.value) }))}
              aria-label="Drag coefficient ca_drag"
            />
            <span className="md-muted" style={{ fontSize: '0.8rem' }}>
              <strong>What it changes:</strong> Curves the Base Drag floor upward at 20+ mph (air
              drag of spinning wheel &amp; drums). Default: <code>0.015728</code>.
            </span>
          </div>

          {/* Gap Offset */}
          <div className="md-field-group">
            <div className="md-explorer-slider-head">
              <span className="md-field-label">
                Magnet Gap Offset <code>gap_offset</code>
              </span>
              <span className="mono" style={{ fontWeight: 700 }}>
                {settings.gapOffset} ({(op.kGap * 100).toFixed(1)}%)
              </span>
            </div>
            <input
              type="range"
              className="md-slider"
              min={-200}
              max={200}
              step={5}
              value={clamp(settings.gapOffset, -200, 200)}
              onChange={(e) =>
                setSettings((prev) => ({ ...prev, gapOffset: Number(e.target.value) }))
              }
              aria-label="Magnet gap offset"
            />
            <span className="md-muted" style={{ fontSize: '0.8rem' }}>
              <strong>What it changes:</strong> Multiplies magnetic braking strength by{' '}
              <code>k_gap = 1 + offset/1000</code> (±0.1% per step) to compensate for small
              assembly/shim differences in the fixed axial (face-to-face) gap between the magnet and
              flywheel.
            </span>
          </div>

          {/* Servo Offset */}
          <div className="md-field-group">
            <div className="md-explorer-slider-head">
              <span className="md-field-label">
                Servo Mechanical Offset <code>servo_offset</code>
              </span>
              <span className="mono" style={{ fontWeight: 700 }}>
                {settings.servoOffset >= 0 ? `+${settings.servoOffset}` : settings.servoOffset} ticks
              </span>
            </div>
            <input
              type="range"
              className="md-slider"
              min={-200}
              max={450}
              step={10}
              value={settings.servoOffset}
              onChange={(e) =>
                setSettings((prev) => ({ ...prev, servoOffset: Number(e.target.value) }))
              }
              aria-label="Servo mechanical offset"
            />
            <span className="md-muted" style={{ fontSize: '0.8rem' }}>
              <strong>What it changes:</strong> Rotates the servo horn zero-point (
              <code>Actual = User + Offset</code>) so user position <code>1600</code> aligns right
              where the magnet disc clears the outer rim of the flywheel.
            </span>
            {settings.servoOffset < -101 && (
              <span
                className="md-muted"
                style={{
                  fontSize: '0.78rem',
                  color: 'var(--md-ext-color-warning, var(--md-sys-color-error))',
                }}
              >
                Max resistance clips at 699 µs (min user pos ≈ {699 - settings.servoOffset} before
                hitting the PWM floor).
              </span>
            )}
          </div>

          {/* Rider + Bike Weight */}
          <div className="md-field-group">
            <div className="md-explorer-slider-head">
              <span className="md-field-label">
                Rider + Bike Weight <code>total_weight_kg</code>
              </span>
              <span className="mono" style={{ fontWeight: 700 }}>
                {formatWeightFromKg(settings.totalWeightKg, weightUnit)} {weightUnit}
              </span>
            </div>
            <input
              type="range"
              className="md-slider"
              min={45}
              max={135}
              step={1}
              value={settings.totalWeightKg}
              onChange={(e) =>
                setSettings((prev) => ({ ...prev, totalWeightKg: Number(e.target.value) }))
              }
              aria-label="Total rider and bike weight"
            />
            <span className="md-muted" style={{ fontSize: '0.8rem' }}>
              <strong>What it changes:</strong> Scales climbing gravity and road rolling drag in{' '}
              <strong>Hill Climb (Sim)</strong> mode. Does not change Direct Servo or ERG power.
            </span>
          </div>

          {/* Min Adjust Speed */}
          <div className="md-field-group">
            <div className="md-explorer-slider-head">
              <span className="md-field-label">
                Safety Cutoff Speed <code>min_adjust_speed</code>
              </span>
              <span className="mono" style={{ fontWeight: 700 }}>
                {formatSpeed(settings.minAdjustSpeedMps, speedUnit)}
              </span>
            </div>
            <input
              type="range"
              className="md-slider"
              min={0}
              max={7}
              step={0.2}
              value={settings.minAdjustSpeedMps}
              onChange={(e) =>
                setSettings((prev) => ({ ...prev, minAdjustSpeedMps: Number(e.target.value) }))
              }
              aria-label="Minimum adjust speed"
            />
            <span className="md-muted" style={{ fontSize: '0.8rem' }}>
              <strong>What it changes:</strong> Below this speed in ERG or Sim mode, the magnet
              automatically backs off to <code>1600</code> so the rollers don&apos;t stall under you.
            </span>
          </div>
        </div>

        {/* ERG/Sim Feel Settings */}
        <div className="md-field-group">
          <div className="md-explorer-slider-head">
            <span className="md-field-label">
              ERG &amp; Sim Control Feel (<code>power_adjust_seconds</code>,{' '}
              <code>power_average_seconds</code>, <code>servo_smoothing_steps</code>)
            </span>
            <span className="md-chip primary">{smoothingTimeLabel}</span>
          </div>
          <div className="md-form-grid">
            <div>
              <div className="md-explorer-slider-head">
                <span className="md-muted" style={{ fontSize: '0.82rem' }}>Adjust Interval</span>
                <span className="mono">{settings.adjustSeconds}s</span>
              </div>
              <input
                type="range"
                className="md-slider"
                min={1}
                max={6}
                step={1}
                value={settings.adjustSeconds}
                onChange={(e) =>
                  setSettings((prev) => ({ ...prev, adjustSeconds: Number(e.target.value) }))
                }
                aria-label="Power adjust interval seconds"
              />
            </div>
            <div>
              <div className="md-explorer-slider-head">
                <span className="md-muted" style={{ fontSize: '0.82rem' }}>Averaging Window</span>
                <span className="mono">{settings.averageSeconds}s</span>
              </div>
              <input
                type="range"
                className="md-slider"
                min={1}
                max={4}
                step={1}
                value={settings.averageSeconds}
                onChange={(e) =>
                  setSettings((prev) => ({ ...prev, averageSeconds: Number(e.target.value) }))
                }
                aria-label="Power averaging window seconds"
              />
            </div>
            <div>
              <div className="md-explorer-slider-head">
                <span className="md-muted" style={{ fontSize: '0.82rem' }}>Servo Smoothing</span>
                <span className="mono">{settings.smoothingSteps} steps</span>
              </div>
              <input
                type="range"
                className="md-slider"
                min={0}
                max={20}
                step={1}
                value={settings.smoothingSteps}
                onChange={(e) =>
                  setSettings((prev) => ({ ...prev, smoothingSteps: Number(e.target.value) }))
                }
                aria-label="Servo smoothing steps"
              />
            </div>
          </div>
          <p className="md-muted" style={{ margin: 0, fontSize: '0.82rem' }}>
            Every <strong>{settings.adjustSeconds}s</strong>, the rollers look at the last{' '}
            <strong>{settings.averageSeconds}s</strong> of speed (and paired power meter watts, if
            used), compute the ideal servo position, and ramp toward it at{' '}
            <strong>
              {settings.smoothingSteps === 0
                ? 'full instant speed'
                : `${settings.smoothingSteps} ticks per 20 ms`}
            </strong>{' '}
            when increasing resistance (dropping target power in ERG always releases immediately).
          </p>
        </div>
      </section>

      {/* 5. Plain-English 4-Step Guide */}
      <section className="md-card">
        <div className="md-card-header">
          <div className="md-card-title-group">
            <span className="md-card-icon">
              <InfoIcon size={22} />
            </span>
            <h2>How the Model Works in 4 Simple Steps</h2>
          </div>
        </div>

        <div className="md-explorer-steps-grid">
          <article className="md-explorer-step-card">
            <span className="md-step-num">1</span>
            <h3>Base Tire &amp; Drum Drag</h3>
            <p>
              Even with the magnet parked at <code>2000</code>, rolling your tires across the drums
              and spinning the flywheel creates natural resistance that grows with speed (controlled
              by <code>ca_rr</code> and <code>ca_drag</code>).
            </p>
          </article>

          <article className="md-explorer-step-card">
            <span className="md-step-num">2</span>
            <h3>Face-Sweep Curve A(x)</h3>
            <p>
              At a fixed face-to-face (axial) gap behind the flywheel, moving the servo from{' '}
              <code>1600</code> down toward <code>{spec.maxResistancePos}</code> sweeps the round{' '}
              {spec.diameterMm} mm magnet disc inward across the spinning outer aluminum band. As
              overlap area grows, the {spec.lutA10.length}-point lookup table <code>A(x)</code>{' '}
              ramps smoothly — scaled by <code>gap_offset</code> for that fixed air gap.
            </p>
          </article>

          <article className="md-explorer-step-card">
            <span className="md-step-num">3</span>
            <h3>Speed &amp; Drum Warmth</h3>
            <p>
              Eddy-current braking needs motion: it rises steeply from 0 to ~
              {(spec.vPk0Mps * MPS_TO_MPH).toFixed(0)} mph (
              <code>v_pk0 = {spec.vPk0Mps.toFixed(3)} m/s</code>) and levels out at high speeds.{' '}
              <code>v_pk0</code> (<code>7.195 m/s</code> Large 30 mm / <code>9.790 m/s</code> Small
              17 mm) is a fixed compile-time firmware ROM constant paired with the compiled{' '}
              {spec.lutA10.length}-point lookup table <code>A(x)</code>. As the drum warms up
              during hard efforts, aluminum resistance rises slightly, shifting <code>v_pk</code> to
              keep watts accurate.
            </p>
          </article>

          <article className="md-explorer-step-card">
            <span className="md-step-num">4</span>
            <h3>Smart ERG &amp; Hill Control</h3>
            <p>
              In ERG or Hill Sim mode, the trainer asks:{' '}
              <em>&ldquo;How many watts do we need beyond Base Drag?&rdquo;</em> It reverses the{' '}
              {spec.lutA10.length}-point curve in microseconds to find the exact servo position —
              and if an external power meter is paired, fine-tunes continuously to match it.
            </p>
          </article>
        </div>

        <details className="md-explorer-math-details">
          <summary>Show the exact Eddy v2 firmware equations</summary>
          <div className="md-eq-grid">
            {/* 1. Base Resistance */}
            <div className="md-eq-card">
              <div className="md-eq-header">
                <span className="md-eq-title">1. Base Roller &amp; Tire Drag</span>
                <span className="md-eq-live">{Math.round(op.baseWatts)} W</span>
              </div>
              <div className="md-eq-formula">
                <span className="md-math-var">
                  P<sub>base</sub>
                </span>
                (<span className="md-math-var">v</span>)
                <span className="md-math-op">=</span>
                (
                <span className="md-math-var">
                  c<sub>drag</sub>
                </span>
                <span className="md-math-op">·</span>
                <span className="md-math-var">
                  v<sup>2</sup>
                </span>
                <span className="md-math-op">+</span>
                <span className="md-math-var">
                  c<sub>rr</sub>
                </span>
                )
                <span className="md-math-op">·</span>
                <span className="md-math-var">v</span>
              </div>
              <p className="md-eq-desc">
                Power needed to spin the rollers with the magnet off, from aerodynamic/bearing drag
                (<code>ca_drag = {settings.drag.toFixed(6)}</code>) and tire rolling friction (
                <code>ca_rr = {settings.rr.toFixed(3)} N</code>).
              </p>
            </div>

            {/* 2. Air-Gap Multiplier */}
            <div className="md-eq-card">
              <div className="md-eq-header">
                <span className="md-eq-title">2. Magnet Air-Gap Multiplier</span>
                <span className="md-eq-live">{op.kGap.toFixed(3)}×</span>
              </div>
              <div className="md-eq-formula">
                <span className="md-math-var">
                  k<sub>gap</sub>
                </span>
                <span className="md-math-op">=</span>
                <span className="md-math-fn">clamp</span>
                <span>(</span>
                <span>1</span>
                <span className="md-math-op">+</span>
                <span className="md-math-frac">
                  <span className="md-math-num">
                    <span className="md-math-var">gap_offset</span>
                  </span>
                  <span className="md-math-den">1000</span>
                </span>
                <span>, 0.25, 2.50)</span>
              </div>
              <p className="md-eq-desc">
                Scales magnet strength for unit-to-unit air-gap tolerance.{' '}
                <code>clamp(val, 0.25, 2.50)</code> keeps the result within safe bounds: anything
                below 0.25 stops at 0.25, and anything above 2.50 caps at 2.50.
              </p>
            </div>

            {/* 3. Drum Thermal Shift */}
            <div className="md-eq-card">
              <div className="md-eq-header">
                <span className="md-eq-title">3. Drum Thermal Speed Shift</span>
                <span className="md-eq-live">
                  v<sub>pk</sub> = {op.vPkMps.toFixed(2)} m/s
                </span>
              </div>
              <div className="md-eq-formula">
                <span className="md-math-var">
                  v<sub>pk</sub>
                </span>
                (Δ<span className="md-math-var">T</span>)
                <span className="md-math-op">=</span>
                <span>{spec.vPk0Mps.toFixed(3)}</span>
                <span className="md-math-op">·</span>
                <span>(1</span>
                <span className="md-math-op">+</span>
                <span>0.004</span>
                <span className="md-math-op">·</span>
                <span>
                  Δ<span className="md-math-var">T</span>)
                </span>
              </div>
              <p className="md-eq-desc">
                Here <code>v_pk0 = {spec.vPk0Mps.toFixed(3)} m/s</code> (~
                {(spec.vPk0Mps * MPS_TO_MPH).toFixed(1)} mph) is a fixed compile-time firmware ROM
                constant per magnet type (alongside <code>α_Al = 0.0040 /°C</code>) — it is not
                stored in flash or changed by spin-down calibration. As eddy currents warm the
                aluminum drum by <code>ΔT</code> (°C), its electrical resistivity rises by 0.4%/°C,
                shifting the 50% half-peak speed <code>v_pk</code> upward from{' '}
                {spec.vPk0Mps.toFixed(3)} m/s.
              </p>
            </div>

            {/* 4. Eddy-Current Magnet Power */}
            <div className="md-eq-card">
              <div className="md-eq-header">
                <span className="md-eq-title">4. Eddy-Current Magnet Power</span>
                <span className="md-eq-live">{Math.round(op.magnetWatts)} W</span>
              </div>
              <div className="md-eq-formula">
                <span className="md-math-var">
                  P<sub>mag</sub>
                </span>
                (<span className="md-math-var">x</span>, <span className="md-math-var">v</span>, Δ
                <span className="md-math-var">T</span>)
                <span className="md-math-op">=</span>
                <span className="md-math-var">
                  k<sub>gap</sub>
                </span>
                <span className="md-math-op">·</span>
                <span className="md-math-var">A</span>(<span className="md-math-var">x</span>)
                <span className="md-math-op">·</span>
                <span className="md-math-frac">
                  <span className="md-math-num">
                    <span className="md-math-var">
                      v<sup>2</sup>
                    </span>
                  </span>
                  <span className="md-math-den">
                    <span className="md-math-var">
                      v<sub>pk</sub>
                    </span>
                    (Δ<span className="md-math-var">T</span>)<sup>2</sup>
                    <span className="md-math-op">+</span>
                    <span className="md-math-var">
                      v<sup>2</sup>
                    </span>
                  </span>
                </span>
              </div>
              <p className="md-eq-desc">
                Smythe eddy-current braking curve: combines the {spec.lutA10.length}-point magnet
                lookup table <code>A(x) = {op.amplitudeW.toFixed(1)} W</code> with the speed
                saturation factor (<code>{(op.speedFactor * 100).toFixed(1)}%</code> right now).
              </p>
            </div>

            {/* 5. Flywheel Acceleration */}
            <div className="md-eq-card">
              <div className="md-eq-header">
                <span className="md-eq-title">5. Flywheel Acceleration Power</span>
                <span className="md-eq-live">0 W (steady)</span>
              </div>
              <div className="md-eq-formula">
                <span className="md-math-var">
                  P<sub>accel</sub>
                </span>
                <span className="md-math-op">=</span>
                <span className="md-math-frac">
                  <span className="md-math-num">1</span>
                  <span className="md-math-den">2</span>
                </span>
                <span className="md-math-op">·</span>
                <span>
                  11.2<span className="md-math-unit">kg</span>
                </span>
                <span className="md-math-op">·</span>
                <span className="md-math-frac">
                  <span className="md-math-num">
                    <span className="md-math-var">
                      v<sub>k</sub>
                      <sup>2</sup>
                    </span>
                    <span className="md-math-op">−</span>
                    <span className="md-math-var">
                      v<sub>k−1</sub>
                      <sup>2</sup>
                    </span>
                  </span>
                  <span className="md-math-den">
                    Δ<span className="md-math-var">t</span>
                  </span>
                </span>
              </div>
              <p className="md-eq-desc">
                Kinetic energy rate of change of the 11.2 kg effective rotational inertia. Positive
                when sprinting up in speed, negative when coasting down, zero at steady speed.
              </p>
            </div>

            {/* 6. Total Power */}
            <div className="md-eq-card">
              <div className="md-eq-header">
                <span className="md-eq-title">6. Total Reported Power</span>
                <span className="md-eq-live">{Math.round(op.totalWatts)} W</span>
              </div>
              <div className="md-eq-formula">
                <span className="md-math-var">
                  P<sub>total</sub>
                </span>
                <span className="md-math-op">=</span>
                <span className="md-math-fn">max</span>
                <span>(0,</span>
                <span className="md-math-var">
                  P<sub>base</sub>
                </span>
                <span className="md-math-op">+</span>
                <span className="md-math-var">
                  P<sub>mag</sub>
                </span>
                <span className="md-math-op">+</span>
                <span className="md-math-var">
                  P<sub>accel</sub>
                </span>
                <span>)</span>
              </div>
              <p className="md-eq-desc">
                Sums base drag, eddy braking, and flywheel acceleration, floored at 0 W so coasting
                deceleration never reports negative watts.
              </p>
            </div>

            {/* 7. Virtual Drum Thermal ODE */}
            <div className="md-eq-card wide">
              <div className="md-eq-header">
                <span className="md-eq-title">7. Virtual Drum Thermal Model (1-State ODE)</span>
                <span className="md-eq-live">ΔT = +{settings.drumDeltaTC.toFixed(0)} °C</span>
              </div>
              <div className="md-eq-formula">
                <span className="md-math-frac">
                  <span className="md-math-num">
                    <span className="md-math-var">d</span>(Δ<span className="md-math-var">T</span>)
                  </span>
                  <span className="md-math-den">
                    <span className="md-math-var">dt</span>
                  </span>
                </span>
                <span className="md-math-op">=</span>
                <span className="md-math-frac">
                  <span className="md-math-num">
                    <span className="md-math-var">
                      P<sub>mag</sub>
                    </span>
                    <span className="md-math-op">−</span>
                    <span>(1.14</span>
                    <span className="md-math-op">+</span>
                    <span>0.504</span>
                    <span className="md-math-op">·</span>
                    <span className="md-math-var">v</span>)
                    <span className="md-math-op">·</span>
                    Δ<span className="md-math-var">T</span>
                  </span>
                  <span className="md-math-den">
                    2383<span className="md-math-unit">J/K</span>
                  </span>
                </span>
              </div>
              <p className="md-eq-desc">
                Tracks real-time drum temperature rise in firmware without a physical thermistor:
                eddy power heats the aluminum drum (2383 J/K heat capacity) while convective airflow
                (<code>1.14 + 0.504 · v</code> W/K) cools it faster at higher wheel speeds.
              </p>
            </div>
          </div>
        </details>
      </section>
    </div>
  );
}
