import { describe, expect, it } from 'vitest';

import { animationRangeOf, ANIMATION_RANGE_DEFAULT, ANIMATION_RANGE_MAX, ANIMATION_RANGE_MIN, resolveGameplaySettings } from './index';

describe('the animation range', () => {
  it('is what a project sets, between ten metres and ten kilometres, and 60 m where it sets none', () => {
    for (const range of [ANIMATION_RANGE_MIN, 250, ANIMATION_RANGE_MAX]) {
      const r = resolveGameplaySettings({ settings: { animation_range_m: range } });
      expect(r.ok && animationRangeOf(r.normalized)).toBe(range);
    }
    const unset = resolveGameplaySettings({ settings: {} });
    expect(unset.ok && 'animation_range_m' in unset.normalized).toBe(false);
    expect(unset.ok && animationRangeOf(unset.normalized)).toBe(60);
    for (const range of [ANIMATION_RANGE_MIN - 1, ANIMATION_RANGE_MAX + 1, '60', Number.NaN]) {
      expect(resolveGameplaySettings({ settings: { animation_range_m: range } }).ok).toBe(false);
      expect(animationRangeOf({ animation_range_m: range })).toBe(ANIMATION_RANGE_DEFAULT);
    }
  });
});
