import { useEffect, useState } from 'react';
import {
  CASSETTE_PRESETS,
  CHAINRING_PRESETS,
  GearConfig,
  parseTeethList,
} from '../model/gearEstimator';
import { TuneIcon } from './m3/Icons';

interface GearSetupCardProps {
  config: GearConfig;
  measuredWheelMm: number | null;
  calibrationSamples: number;
  onChange: (next: GearConfig) => void;
  className?: string;
}

function sameTeeth(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort((x, y) => x - y);
  const sb = [...b].sort((x, y) => x - y);
  return sa.every((v, i) => v === sb[i]);
}

export function GearSetupCard({
  config,
  measuredWheelMm,
  calibrationSamples,
  onChange,
  className,
}: GearSetupCardProps) {
  const [ringsText, setRingsText] = useState(config.chainrings.join('/'));
  const [cassetteText, setCassetteText] = useState(config.cassette.join(', '));
  const [wheelText, setWheelText] = useState(String(config.wheelCircumferenceMm));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setRingsText(config.chainrings.join('/'));
  }, [config.chainrings]);

  useEffect(() => {
    setCassetteText(config.cassette.join(', '));
  }, [config.cassette]);

  useEffect(() => {
    setWheelText(String(config.wheelCircumferenceMm));
  }, [config.wheelCircumferenceMm]);

  const applyCustom = (nextRings: string, nextCassette: string, nextWheel: string) => {
    const parsedRings = nextRings.trim() ? parseTeethList(nextRings, 20, 70) : [];
    const parsedCassette = nextCassette.trim() ? parseTeethList(nextCassette, 8, 55) : [];
    const wheelNum = Number(nextWheel.trim());
    if (parsedRings === null) {
      setError('Chainrings must be integers between 20 and 70 (e.g. 50/34 or 42).');
      return;
    }
    if (parsedCassette === null) {
      setError('Cassette cogs must be integers between 8 and 55 (e.g. 11, 12, 13, ...).');
      return;
    }
    if (!Number.isFinite(wheelNum) || wheelNum < 1000 || wheelNum > 3000) {
      setError('Wheel circumference must be between 1000 and 3000 mm.');
      return;
    }
    setError(null);
    onChange({
      chainrings: [...parsedRings].sort((a, b) => b - a),
      cassette: [...parsedCassette].sort((a, b) => a - b),
      wheelCircumferenceMm: Math.round(wheelNum),
    });
  };

  return (
    <section className={className ? `md-card ${className}` : 'md-card'}>
      <div className="md-card-header">
        <div className="md-card-title-group">
          <span className="md-card-icon">
            <TuneIcon size={22} />
          </span>
          <h2>Gearing Setup (Gear Ratio &amp; Shift Stats)</h2>
        </div>
        {measuredWheelMm !== null && calibrationSamples >= 5 && (
          <span
            className="md-chip ok sm"
            title={`Self-calibrated from ${calibrationSamples} steady samples (s × C_wheel)`}
          >
            Measured rolling: {measuredWheelMm} mm
          </span>
        )}
      </div>

      <div className="md-stack" style={{ gap: 12 }}>
        <div className="md-field-group">
          <label className="md-field-label">Chainrings</label>
          <div className="md-preset-chips" role="group" aria-label="Chainring presets">
            {CHAINRING_PRESETS.map((preset) => {
              const selected = sameTeeth(config.chainrings, preset.teeth);
              return (
                <button
                  key={preset.id}
                  type="button"
                  className={`md-filter-chip md-preset-chip ${selected ? 'selected' : ''}`}
                  onClick={() => {
                    const nextRings = [...preset.teeth];
                    setRingsText(nextRings.join('/'));
                    setError(null);
                    onChange({ ...config, chainrings: nextRings });
                  }}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
          <div className="md-row" style={{ marginTop: 6 }}>
            <input
              type="text"
              className="md-input"
              value={ringsText}
              onChange={(e) => setRingsText(e.target.value)}
              onBlur={() => applyCustom(ringsText, cassetteText, wheelText)}
              placeholder="e.g. 50/34 or 42"
              aria-label="Custom chainrings"
              style={{ width: 140 }}
            />
            <span className="md-muted" style={{ fontSize: '0.78rem' }}>
              Leave blank to fall back to ratio &amp; development only.
            </span>
          </div>
        </div>

        <div className="md-field-group">
          <label className="md-field-label">Cassette</label>
          <div className="md-preset-chips" role="group" aria-label="Cassette presets">
            {CASSETTE_PRESETS.map((preset) => {
              const selected = sameTeeth(config.cassette, preset.teeth);
              return (
                <button
                  key={preset.id}
                  type="button"
                  className={`md-filter-chip md-preset-chip ${selected ? 'selected' : ''}`}
                  onClick={() => {
                    const nextCassette = [...preset.teeth];
                    setCassetteText(nextCassette.join(', '));
                    setError(null);
                    onChange({ ...config, cassette: nextCassette });
                  }}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
          <div className="md-row" style={{ marginTop: 6, flexWrap: 'wrap', gap: 8 }}>
            <input
              type="text"
              className="md-input"
              value={cassetteText}
              onChange={(e) => setCassetteText(e.target.value)}
              onBlur={() => applyCustom(ringsText, cassetteText, wheelText)}
              placeholder="e.g. 11, 12, 13, 14, 16, 18, 20, 22, 25, 28, 32"
              aria-label="Custom cassette cogs"
              style={{ minWidth: 260, flex: '1 1 260px' }}
            />
          </div>
        </div>

        <div className="md-row" style={{ flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: '0.8rem' }}>
            <span className="md-muted">Nominal Wheel Circumference (mm)</span>
            <input
              type="number"
              className="md-input"
              min={1000}
              max={3000}
              step={1}
              value={wheelText}
              onChange={(e) => setWheelText(e.target.value)}
              onBlur={() => applyCustom(ringsText, cassetteText, wheelText)}
              aria-label="Nominal wheel circumference in mm"
              style={{ width: 120 }}
            />
          </label>
          <button
            type="button"
            className="md-btn md-btn-tonal sm"
            onClick={() => applyCustom(ringsText, cassetteText, wheelText)}
          >
            Apply Gearing
          </button>
          {measuredWheelMm !== null && calibrationSamples >= 5 && (
            <span className="md-muted" style={{ fontSize: '0.78rem' }}>
              Measured rolling circumference: <strong>{measuredWheelMm} mm</strong> (
              {calibrationSamples} samples)
            </span>
          )}
        </div>

        {error && <span className="md-field-error">{error}</span>}
      </div>
    </section>
  );
}
