import { afterEach, describe, expect, it, vi } from 'vitest';

import { frameTimeMs } from './frame-time';

describe('the time a frame belongs to', () => {
  afterEach(() => vi.unstubAllGlobals());
  const at = (now: number, frame: unknown): number => {
    vi.stubGlobal('performance', { now: () => now });
    vi.stubGlobal('document', { timeline: { currentTime: frame } });
    return frameTimeMs();
  };
  it("is the animation frame's own, however late its callback ran", () => {
    expect(at(1000.4, 1000)).toBe(1000);
    expect(at(1012, 1000)).toBe(1000);
  });
  it('is the clock without one, or with a stale one', () => {
    expect(at(1000, null)).toBe(1000);
    expect(at(1500, 1000)).toBe(1500);
    vi.stubGlobal('document', undefined);
    expect(frameTimeMs()).toBe(1500);
  });
});
