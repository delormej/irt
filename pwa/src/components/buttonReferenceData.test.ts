import { describe, expect, it } from 'vitest';
import { BUTTON_REFERENCE } from './buttonReferenceData';

describe('buttonReferenceData', () => {
  it('documents all enclosure pushbutton thresholds from firmware', () => {
    const enclosure = BUTTON_REFERENCE.filter((e) => e.category === 'enclosure');
    expect(enclosure.map((e) => e.id)).toEqual([
      'pbsw_wake',
      'pbsw_sleep',
      'pbsw_pm_pair',
      'pbsw_dfu_hold',
      'pbsw_dfu_boot',
    ]);
    expect(enclosure.find((e) => e.id === 'pbsw_sleep')?.duration).toBe('< 2 s');
    expect(enclosure.find((e) => e.id === 'pbsw_pm_pair')?.duration).toBe('2–8 s');
    expect(enclosure.find((e) => e.id === 'pbsw_dfu_hold')?.duration).toBe('≥ 8 s');
    expect(enclosure.find((e) => e.id === 'pbsw_dfu_hold')?.trigger).toBe('While held');
  });

  it('documents all ANT+ remote button actions for Phase 18', () => {
    const remote = BUTTON_REFERENCE.filter((e) => e.category === 'remote');
    expect(remote.map((e) => e.id)).toEqual([
      'remote_up',
      'remote_down',
      'remote_long_up',
      'remote_long_down',
      'remote_middle',
      'remote_long_middle',
    ]);

    const up = remote.find((e) => e.id === 'remote_up')!;
    const down = remote.find((e) => e.id === 'remote_down')!;
    const longUp = remote.find((e) => e.id === 'remote_long_up')!;
    const longDown = remote.find((e) => e.id === 'remote_long_down')!;
    const middle = remote.find((e) => e.id === 'remote_middle')!;
    const longMiddle = remote.find((e) => e.id === 'remote_long_middle')!;

    expect(up.summary).toContain('+5% Basic');
    expect(up.summary).toContain('+0.5% SIM');
    expect(up.description).toMatch(/ignored while paused/i);
    expect(down.summary).toContain('−5% Basic');
    expect(down.summary).toContain('−0.5% SIM');
    expect(down.description).toMatch(/ignored while paused/i);

    expect(longUp.summary).toContain('+20% Basic');
    expect(longUp.summary).toContain('+2.0% SIM');
    expect(longUp.ergBehavior).toContain('+10%');
    expect(longUp.description).toMatch(/ignored while paused/i);
    expect(longDown.summary).toContain('−20% Basic');
    expect(longDown.summary).toContain('−2.0% SIM');
    expect(longDown.ergBehavior).toContain('−10%');
    expect(longDown.description).toMatch(/ignored while paused/i);

    expect(middle.summary).toMatch(/pause/i);
    expect(middle.summary).toMatch(/resume/i);
    expect(middle.summary).not.toMatch(/reset/i);
    expect(middle.description).toContain('2000');
    expect(middle.description).toMatch(/2nd press/i);
    expect(middle.description).toMatch(/resume/i);

    expect(longMiddle.summary).toMatch(/basic/i);
    expect(longMiddle.description).toMatch(/basic resistance/i);
    expect(longMiddle.description).toMatch(/ignored while paused/i);
  });

  it('has unique IDs across all entries', () => {
    const ids = BUTTON_REFERENCE.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
