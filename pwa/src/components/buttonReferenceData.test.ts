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

  it('documents all ANT+ remote button actions', () => {
    const remote = BUTTON_REFERENCE.filter((e) => e.category === 'remote');
    expect(remote.map((e) => e.id)).toEqual([
      'remote_up',
      'remote_down',
      'remote_long_up',
      'remote_long_down',
      'remote_middle',
      'remote_long_middle',
    ]);
    expect(remote.find((e) => e.id === 'remote_long_up')?.ergBehavior).toContain('+10%');
    expect(remote.find((e) => e.id === 'remote_long_down')?.ergBehavior).toContain('−10%');
  });

  it('has unique IDs across all entries', () => {
    const ids = BUTTON_REFERENCE.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
