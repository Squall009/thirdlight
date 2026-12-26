import { describe, expect, it } from 'vitest';

import { bumpRangeOf, BUMP_RANGE_DEFAULT, BUMP_RANGE_MAX, BUMP_RANGE_MIN, resolveGameplaySettings } from './index';

describe('the bumping range', () => {
  it('is the project setting within its bounds, and 60 m when it is not set', () => {
    for (const range of [BUMP_RANGE_MIN, 250, BUMP_RANGE_MAX]) {
      const r = resolveGameplaySettings({ settings: { bump_range_m: range } });
      expect(r.ok && bumpRangeOf(r.normalized)).toBe(range);
    }
    const unset = resolveGameplaySettings({ settings: {} });
    expect(unset.ok && 'bump_range_m' in unset.normalized).toBe(false);
    expect(unset.ok && bumpRangeOf(unset.normalized)).toBe(60);
    for (const range of [BUMP_RANGE_MIN - 1, BUMP_RANGE_MAX + 1, '60', Number.NaN]) {
      expect(resolveGameplaySettings({ settings: { bump_range_m: range } }).ok).toBe(false);
      expect(bumpRangeOf({ bump_range_m: range })).toBe(BUMP_RANGE_DEFAULT);
    }
  });
});
