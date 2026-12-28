import { useEffect, useState } from 'react';
import { LightbulbIcon, PauseIcon, PlayIcon } from './m3/Icons';
import {
  BLINK_TICK_MS,
  CATEGORY_LABELS,
  LED_REFERENCE,
  PATTERN_BITS,
  STARTUP_PREVIEW_ENTRY,
  sampleLedChannel,
  type LedCategory,
  type LedReferenceEntry,
  type LedVisualSample,
} from './ledReferenceData';

import {
  BUTTON_CATEGORY_LABELS,
  BUTTON_REFERENCE,
  type ButtonCategory,
} from './buttonReferenceData';

type FilterMode = 'all' | LedCategory;
type GuideTab = 'leds' | 'buttons';
type ButtonFilterMode = 'all' | ButtonCategory;

interface LedReferenceModalProps {
  open: boolean;
  onClose: () => void;
  initialTab?: GuideTab;
}

const LOW_BATTERY_ID = 'batt_low';
const CATEGORY_ORDER: LedCategory[] = ['power', 'ble_pm', 'actions', 'system'];
const BUTTON_CATEGORY_ORDER: ButtonCategory[] = ['enclosure', 'remote'];

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    setReduced(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return reduced;
}

function LedDot({
  sample,
  size = 'sm',
  label,
}: {
  sample: LedVisualSample;
  size?: 'sm' | 'md';
  label: string;
}) {
  const stateClass = sample.unchanged
    ? 'is-unchanged'
    : sample.color === 'green'
      ? 'is-green'
      : sample.color === 'red'
        ? 'is-red'
        : 'is-off';

  const title = sample.unchanged
    ? `${label}: unchanged (keeps previous state)`
    : `${label}: ${sample.color === 'off' ? 'off' : sample.color}`;

  return (
    <span
      className={`md-led-dot ${size} ${stateClass}`}
      title={title}
      aria-label={title}
    />
  );
}

function LedPairVisual({
  entry,
  cycleTick,
}: {
  entry: LedReferenceEntry;
  cycleTick: number;
}) {
  const frontSample = sampleLedChannel(entry.front, cycleTick, entry.oneShot);
  const backSample = sampleLedChannel(entry.back, cycleTick, entry.oneShot);

  return (
    <div
      className="md-led-housing"
      title="Left = Front LED (away from flywheel/servo) · Right = Back LED (near flywheel/servo)"
    >
      <span className="md-led-housing-side">
        <LedDot sample={frontSample} label="Front LED" />
        <span className="md-led-housing-tag">F</span>
      </span>
      <span className="md-led-housing-side">
        <LedDot sample={backSample} label="Back LED" />
        <span className="md-led-housing-tag">B</span>
      </span>
    </div>
  );
}

function getSvgLedColors(sample: LedVisualSample): {
  core: string;
  mid: string;
  stroke: string;
  glowOpacity: number;
  glowColor: string;
  dashed: boolean;
} {
  if (sample.unchanged) {
    return {
      core: '#23282e',
      mid: '#1b1f24',
      stroke: '#6c7682',
      glowOpacity: 0,
      glowColor: 'transparent',
      dashed: true,
    };
  }
  if (sample.color === 'green') {
    return {
      core: '#d8ffe4',
      mid: '#1ff062',
      stroke: '#6eff9a',
      glowOpacity: 0.9,
      glowColor: '#19e65a',
      dashed: false,
    };
  }
  if (sample.color === 'red') {
    return {
      core: '#ffe0e0',
      mid: '#ff2e2e',
      stroke: '#ff7a7a',
      glowOpacity: 0.92,
      glowColor: '#ff2222',
      dashed: false,
    };
  }
  return {
    core: '#333840',
    mid: '#1d2126',
    stroke: '#4f5761',
    glowOpacity: 0,
    glowColor: 'transparent',
    dashed: false,
  };
}

function OrientationDiagram({
  entry,
  cycleTick,
  paused,
  onTogglePause,
  onSelectStartup,
  onSelectLowBatt,
}: {
  entry: LedReferenceEntry;
  cycleTick: number;
  paused: boolean;
  onTogglePause: () => void;
  onSelectStartup: () => void;
  onSelectLowBatt: () => void;
}) {
  const frontSample = sampleLedChannel(entry.front, cycleTick, entry.oneShot);
  const backSample = sampleLedChannel(entry.back, cycleTick, entry.oneShot);
  const frontColors = getSvgLedColors(frontSample);
  const backColors = getSvgLedColors(backSample);

  const describeLive = (label: string, s: LedVisualSample) =>
    s.unchanged ? `${label}: unchanged` : `${label}: ${s.color}`;

  return (
    <section className="md-led-hero" aria-label="Physical LED orientation diagram">
      <div className="md-led-hero-top">
        <div>
          <div className="md-led-hero-kicker">Top View · Looking Down at Roller Rail</div>
          <h3 className="md-led-hero-title">
            {entry.name}
            {entry.oneShot && <span className="md-chip tertiary sm">One-shot</span>}
          </h3>
          <div className="md-led-hero-sym md-mono">{entry.firmwareSymbol}</div>
        </div>
        <div className="md-row">
          <button
            type="button"
            className={`md-filter-chip ${entry.id === STARTUP_PREVIEW_ENTRY.id ? 'selected' : ''}`}
            onClick={onSelectStartup}
          >
            Startup
          </button>
          <button
            type="button"
            className={`md-filter-chip ${entry.id === LOW_BATTERY_ID ? 'selected' : ''}`}
            onClick={onSelectLowBatt}
          >
            Low Battery
          </button>
          <button
            type="button"
            className="md-btn md-btn-tonal sm"
            onClick={onTogglePause}
            aria-label={paused ? 'Play live blink preview' : 'Pause live blink preview'}
          >
            {paused ? <PlayIcon size={16} /> : <PauseIcon size={16} />}
            {paused ? 'Play' : 'Pause'}
          </button>
        </div>
      </div>

      <div className="md-led-diagram-wrap">
        <svg
          className="md-led-diagram-svg"
          viewBox="0 0 540 166"
          role="img"
          aria-label={`Top-down view of the Inside Ride enclosure beside the flywheel/servo drum. Front LED on left (furthest from flywheel), Back LED on right (closest to flywheel). Previewing ${entry.name}: ${describeLive('Front', frontSample)}, ${describeLive('Back', backSample)}.`}
        >
          <defs>
            <radialGradient id="irt-led-glow-green" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#8cffb0" stopOpacity="0.95" />
              <stop offset="40%" stopColor="#19e65a" stopOpacity="0.5" />
              <stop offset="100%" stopColor="#19e65a" stopOpacity="0" />
            </radialGradient>
            <radialGradient id="irt-led-glow-red" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#ff9b9b" stopOpacity="0.95" />
              <stop offset="40%" stopColor="#ff2222" stopOpacity="0.52" />
              <stop offset="100%" stopColor="#ff2222" stopOpacity="0" />
            </radialGradient>
            <radialGradient id="irt-front-dome" cx="38%" cy="35%" r="65%">
              <stop offset="0%" stopColor={frontColors.core} />
              <stop offset="70%" stopColor={frontColors.mid} />
              <stop offset="100%" stopColor={frontColors.mid} />
            </radialGradient>
            <radialGradient id="irt-back-dome" cx="38%" cy="35%" r="65%">
              <stop offset="0%" stopColor={backColors.core} />
              <stop offset="70%" stopColor={backColors.mid} />
              <stop offset="100%" stopColor={backColors.mid} />
            </radialGradient>
            <linearGradient id="irt-drum-grad" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#171a1e" />
              <stop offset="32%" stopColor="#323840" />
              <stop offset="55%" stopColor="#262c33" />
              <stop offset="100%" stopColor="#13161a" />
            </linearGradient>
            <linearGradient id="irt-rail-grad" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#c63d2f" />
              <stop offset="100%" stopColor="#8c2319" />
            </linearGradient>
            <linearGradient id="irt-box-grad" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#2c3239" />
              <stop offset="100%" stopColor="#1a1e23" />
            </linearGradient>
          </defs>

          {/* Direction header */}
          <text x="16" y="20" fontSize="11" fontWeight="700" fill="#d3dce6">
            ← FRONT
          </text>
          <line x1="80" y1="16" x2="460" y2="16" stroke="#303842" strokeDasharray="4 4" strokeWidth="1" />
          <text x="524" y="20" fontSize="11" fontWeight="700" fill="#d3dce6" textAnchor="end">
            BACK →
          </text>

          {/* Electronics Enclosure (top-down rectangle) */}
          <rect
            x="92"
            y="46"
            width="210"
            height="58"
            rx="10"
            fill="url(#irt-box-grad)"
            stroke="#56606c"
            strokeWidth="2"
          />

          {/* Top-down Flywheel / Servo Drum (cylinder viewed from above) */}
          <rect
            x="312"
            y="36"
            width="136"
            height="76"
            rx="10"
            fill="url(#irt-drum-grad)"
            stroke="#4d5560"
            strokeWidth="2"
          />
          <line x1="312" y1="74" x2="448" y2="74" stroke="rgba(255,255,255,0.2)" strokeWidth="1" />
          <text
            x="380"
            y="59"
            fontSize="10"
            fontWeight="700"
            letterSpacing="0.05em"
            fill="#d3dce6"
            textAnchor="middle"
          >
            FLYWHEEL / SERVO
          </text>
          <text x="380" y="96" fontSize="9" fill="#9aa7b6" textAnchor="middle">
            (top view)
          </text>

          {/* Red frame rail along the outside edge */}
          <rect x="16" y="120" width="508" height="16" rx="4" fill="url(#irt-rail-grad)" />
          <text
            x="40"
            y="131.5"
            fontSize="9.5"
            fontWeight="700"
            letterSpacing="0.06em"
            fill="rgba(255,255,255,0.88)"
          >
            e-MOTION
          </text>

          {/* Front LED (LEFT = furthest from flywheel/servo) */}
          {frontColors.glowOpacity > 0 && (
            <circle
              cx="176"
              cy="75"
              r="28"
              fill={
                frontSample.color === 'green'
                  ? 'url(#irt-led-glow-green)'
                  : 'url(#irt-led-glow-red)'
              }
              opacity={frontColors.glowOpacity}
            />
          )}
          <circle
            cx="176"
            cy="75"
            r="8"
            fill="url(#irt-front-dome)"
            stroke={frontColors.stroke}
            strokeWidth={frontColors.dashed ? '1.6' : '1.4'}
            strokeDasharray={frontColors.dashed ? '3 2' : undefined}
          />

          {/* Back LED (RIGHT = closest to flywheel/servo) */}
          {backColors.glowOpacity > 0 && (
            <circle
              cx="218"
              cy="75"
              r="28"
              fill={
                backSample.color === 'green'
                  ? 'url(#irt-led-glow-green)'
                  : 'url(#irt-led-glow-red)'
              }
              opacity={backColors.glowOpacity}
            />
          )}
          <circle
            cx="218"
            cy="75"
            r="8"
            fill="url(#irt-back-dome)"
            stroke={backColors.stroke}
            strokeWidth={backColors.dashed ? '1.6' : '1.4'}
            strokeDasharray={backColors.dashed ? '3 2' : undefined}
          />

          {/* Simple labels beneath the rail */}
          <text x="176" y="154" fontSize="10.5" fontWeight="700" fill="#e6edf5" textAnchor="end">
            FRONT (F)
          </text>
          <text x="197" y="154" fontSize="10.5" fill="#5b6673" textAnchor="middle">
            ·
          </text>
          <text x="218" y="154" fontSize="10.5" fontWeight="700" fill="#e6edf5" textAnchor="start">
            BACK (B)
          </text>
        </svg>
      </div>

      <p className="md-led-hero-desc">{entry.description}</p>

      <div className="md-led-legend" aria-label="LED indicator legend">
        <span className="md-led-legend-item">
          <span className="md-led-dot sm is-green" aria-hidden="true" />
          Green ON
        </span>
        <span className="md-led-legend-item">
          <span className="md-led-dot sm is-red" aria-hidden="true" />
          Red ON
        </span>
        <span className="md-led-legend-item">
          <span className="md-led-dot sm is-off" aria-hidden="true" />
          Off
        </span>
        <span className="md-led-legend-item">
          <span className="md-led-dot sm is-unchanged" aria-hidden="true" />
          Unchanged
        </span>
      </div>
    </section>
  );
}

export function LedReferenceModal({
  open,
  onClose,
  initialTab = 'leds',
}: LedReferenceModalProps) {
  const prefersReducedMotion = usePrefersReducedMotion();
  const [activeTab, setActiveTab] = useState<GuideTab>(initialTab);
  const [filter, setFilter] = useState<FilterMode>('all');
  const [buttonFilter, setButtonFilter] = useState<ButtonFilterMode>('all');
  const [selectedId, setSelectedId] = useState<string>(STARTUP_PREVIEW_ENTRY.id);
  const [paused, setPaused] = useState<boolean>(prefersReducedMotion);
  const [cycleTick, setCycleTick] = useState<number>(0);

  // Sync initial tab and pause preference when opening modal
  useEffect(() => {
    if (!open) return;
    setActiveTab(initialTab);
    setPaused(prefersReducedMotion);
    setCycleTick(0);
  }, [open, initialTab, prefersReducedMotion]);

  // Body scroll lock & Escape handler (matching SettingsReferenceModal)
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  // Single shared firmware-accurate 150 ms clock for all LEDs in the modal
  useEffect(() => {
    if (!open || paused || activeTab !== 'leds') return;
    const timer = window.setInterval(() => {
      setCycleTick((t) => (t + 1) % (PATTERN_BITS * 2));
    }, BLINK_TICK_MS);
    return () => window.clearInterval(timer);
  }, [open, paused, activeTab]);

  if (!open) return null;

  const visibleRows =
    filter === 'all'
      ? LED_REFERENCE
      : LED_REFERENCE.filter((row) => row.category === filter);

  const visibleButtonRows =
    buttonFilter === 'all'
      ? BUTTON_REFERENCE
      : BUTTON_REFERENCE.filter((row) => row.category === buttonFilter);

  const selectedEntry: LedReferenceEntry =
    selectedId === STARTUP_PREVIEW_ENTRY.id
      ? STARTUP_PREVIEW_ENTRY
      : LED_REFERENCE.find((row) => row.id === selectedId) ?? STARTUP_PREVIEW_ENTRY;

  const handleSelectRow = (id: string) => {
    setSelectedId(id);
    setCycleTick(0);
  };

  return (
    <div
      className="md-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        className="md-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="led-ref-title"
      >
        <div className="md-modal-header">
          <div className="md-card-title-group">
            <span className="md-card-icon">
              <LightbulbIcon size={22} />
            </span>
            <h2 id="led-ref-title">
              {activeTab === 'leds' ? 'LED Status Reference' : 'Button Press Guide'}
            </h2>
          </div>
          <button type="button" className="md-btn md-btn-tonal sm" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="md-modal-filters" role="tablist" aria-label="Reference section">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'leds'}
            className={`md-filter-chip ${activeTab === 'leds' ? 'selected' : ''}`}
            onClick={() => setActiveTab('leds')}
          >
            LED Status ({LED_REFERENCE.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'buttons'}
            className={`md-filter-chip ${activeTab === 'buttons' ? 'selected' : ''}`}
            onClick={() => setActiveTab('buttons')}
          >
            Button Guide ({BUTTON_REFERENCE.length})
          </button>
        </div>

        {activeTab === 'leds' ? (
          <div className="md-modal-filters">
            <button
              type="button"
              className={`md-filter-chip ${filter === 'all' ? 'selected' : ''}`}
              onClick={() => setFilter('all')}
            >
              All ({LED_REFERENCE.length})
            </button>
            {CATEGORY_ORDER.map((cat) => {
              const count = LED_REFERENCE.filter((r) => r.category === cat).length;
              return (
                <button
                  key={cat}
                  type="button"
                  className={`md-filter-chip ${filter === cat ? 'selected' : ''}`}
                  onClick={() => setFilter(cat)}
                >
                  {CATEGORY_LABELS[cat]} ({count})
                </button>
              );
            })}
          </div>
        ) : (
          <div className="md-modal-filters">
            <button
              type="button"
              className={`md-filter-chip ${buttonFilter === 'all' ? 'selected' : ''}`}
              onClick={() => setButtonFilter('all')}
            >
              All ({BUTTON_REFERENCE.length})
            </button>
            {BUTTON_CATEGORY_ORDER.map((cat) => {
              const count = BUTTON_REFERENCE.filter((r) => r.category === cat).length;
              return (
                <button
                  key={cat}
                  type="button"
                  className={`md-filter-chip ${buttonFilter === cat ? 'selected' : ''}`}
                  onClick={() => setButtonFilter(cat)}
                >
                  {BUTTON_CATEGORY_LABELS[cat]} ({count})
                </button>
              );
            })}
          </div>
        )}

        <div className="md-modal-body">
          {activeTab === 'leds' ? (
            <>
          <OrientationDiagram
            entry={selectedEntry}
            cycleTick={cycleTick}
            paused={paused}
            onTogglePause={() => setPaused((p) => !p)}
            onSelectStartup={() => handleSelectRow(STARTUP_PREVIEW_ENTRY.id)}
            onSelectLowBatt={() => handleSelectRow(LOW_BATTERY_ID)}
          />

          <p className="md-led-list-hint md-muted">
            Click any state below to preview it large on the enclosure diagram. All indicators blink
            at the real firmware rate ({BLINK_TICK_MS} ms/step, 1.2 s cycle).
          </p>

          {/* Desktop table view */}
          <div className="md-table-wrap md-ref-desktop">
            <table className="md-table md-led-table">
              <thead>
                <tr>
                  <th>State</th>
                  <th>Front / Back LEDs</th>
                  <th>Pattern</th>
                  <th>Meaning</th>
                </tr>
              </thead>
              <tbody>
                {visibleRows.map((row) => {
                  const selected = row.id === selectedEntry.id;
                  return (
                    <tr
                      key={row.id}
                      className={selected ? 'is-selected' : undefined}
                      onClick={() => handleSelectRow(row.id)}
                    >
                      <td>
                        <button
                          type="button"
                          className="md-led-row-btn"
                          aria-pressed={selected}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleSelectRow(row.id);
                          }}
                        >
                          <strong>{row.name}</strong>
                        </button>
                        <div className="md-table-sub md-mono">{row.firmwareSymbol}</div>
                      </td>
                      <td>
                        <LedPairVisual entry={row} cycleTick={cycleTick} />
                      </td>
                      <td>
                        <div>{row.summary}</div>
                        <div className="md-table-sub">
                          <span
                            className={`md-chip sm ${row.oneShot ? 'tertiary' : 'primary'}`}
                          >
                            {row.oneShot ? 'One-shot' : 'Repeating'}
                          </span>
                        </div>
                      </td>
                      <td>{row.description}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile card list view (zero horizontal scroll) */}
          <div className="md-ref-mobile">
            {visibleRows.map((row) => {
              const selected = row.id === selectedEntry.id;
              return (
                <article
                  key={row.id}
                  className={`md-ref-card md-led-card ${selected ? 'is-selected' : ''}`}
                  onClick={() => handleSelectRow(row.id)}
                >
                  <div className="md-ref-card-top">
                    <button
                      type="button"
                      className="md-led-row-btn"
                      aria-pressed={selected}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSelectRow(row.id);
                      }}
                    >
                      <strong>{row.name}</strong>
                    </button>
                    <span className={`md-chip sm ${row.oneShot ? 'tertiary' : 'primary'}`}>
                      {row.oneShot ? 'One-shot' : 'Repeating'}
                    </span>
                  </div>
                  <div className="md-led-card-visual">
                    <LedPairVisual entry={row} cycleTick={cycleTick} />
                    <span className="md-led-card-summary">{row.summary}</span>
                  </div>
                  <div className="md-ref-card-meta">{row.firmwareSymbol}</div>
                  <p className="md-ref-card-desc">{row.description}</p>
                </article>
              );
            })}
          </div>
            </>
          ) : (
            <>
              <p className="md-led-list-hint md-muted">
                Hold durations are measured by the enclosure pushbutton firmware (
                <code>irt_button.c</code>: 2 s, 4 s, and 8 s thresholds). Power-down, pairing, and
                short presses run <strong>on release</strong>; the 8 s DFU hold triggers{' '}
                <strong>while held</strong>.
              </p>

              {/* Desktop table view */}
              <div className="md-table-wrap md-ref-desktop">
                <table className="md-table md-led-table">
                  <thead>
                    <tr>
                      <th>Action</th>
                      <th>Hold / Press</th>
                      <th>Triggers</th>
                      <th>Behavior</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleButtonRows.map((row) => (
                      <tr key={row.id}>
                        <td>
                          <strong>{row.name}</strong>
                          <div className="md-table-sub md-mono">{row.firmwareSymbol}</div>
                        </td>
                        <td>
                          <span className="md-chip sm primary">{row.duration}</span>
                        </td>
                        <td>
                          <span
                            className={`md-chip sm ${
                              row.trigger === 'While held' ? 'tertiary' : 'secondary'
                            }`}
                          >
                            {row.trigger}
                          </span>
                        </td>
                        <td>
                          <div>{row.description}</div>
                          {row.ergBehavior && (
                            <div className="md-table-sub">
                              <strong>ERG mode:</strong> {row.ergBehavior}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Mobile card list view */}
              <div className="md-ref-mobile">
                {visibleButtonRows.map((row) => (
                  <article key={row.id} className="md-ref-card md-led-card">
                    <div className="md-ref-card-top">
                      <strong>{row.name}</strong>
                      <span className="md-chip sm primary">{row.duration}</span>
                    </div>
                    <div className="md-led-card-visual">
                      <span
                        className={`md-chip sm ${
                          row.trigger === 'While held' ? 'tertiary' : 'secondary'
                        }`}
                      >
                        {row.trigger}
                      </span>
                      <span className="md-led-card-summary">{row.summary}</span>
                    </div>
                    <div className="md-ref-card-meta">{row.firmwareSymbol}</div>
                    <p className="md-ref-card-desc">{row.description}</p>
                    {row.ergBehavior && (
                      <p className="md-ref-card-desc">
                        <strong>ERG mode:</strong> {row.ergBehavior}
                      </p>
                    )}
                  </article>
                ))}
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
