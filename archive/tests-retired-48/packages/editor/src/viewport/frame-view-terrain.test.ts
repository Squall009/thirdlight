/**
 * Archived in 48.3 (heightfield terrain removed): cases moved out of frame-view.test.ts, where they
 * tested heightfield terrain only. Kept as record; not run.
 */
import { describe, expect, it } from 'vitest';
import { ENTRY_LEVEL_DEG, FRAME_PITCH_MAX_DEG, FRAME_PITCH_MIN_DEG, framePose, insideBox, stampFrameBox, unionBoxes, viewShowsBox, type FrameInsets } from './frame-view';

describe('frame-view.test.ts: heightfield terrain (retired)', () => {
  it('a stamp: its turned square, as high as it raises, down from the ground at its raised centre (or from its own height)', () => {
    const turned = stampFrameBox({ asset: 'hill', at: [10, 20], size: 8, rotation: 45, height: 6 }, 'terrain-1');
    expect(turned.min[0]).toBeCloseTo(10 - 4 * Math.SQRT2, 6);
    expect(turned.max[2]).toBeCloseTo(20 + 4 * Math.SQRT2, 6);
    expect([turned.min[1], turned.max[1], turned.ground]).toEqual([-6, 0, 'terrain-1']);
    expect([stampFrameBox({ asset: 'pit', at: [0, 0], size: 4, height: -3 }, 't').min[1], stampFrameBox({ asset: 'pit', at: [0, 0], size: 4, height: -3 }, 't').max[1]]).toEqual([0, 3]);
    const cut = stampFrameBox({ asset: 'pit', at: [0, 0], size: 4, height: -3, mode: 'min', y: 12 }, 'terrain-1');
    expect([cut.min[1], cut.max[1], cut.ground]).toEqual([9, 12, undefined]);
  });
});
