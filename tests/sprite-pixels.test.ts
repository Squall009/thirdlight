/**
 * What a pixel of a sprite holds, and what the temporal upscale makes of it: the shader's own arithmetic (three-adapter
 * `sprite-material.ts`, `motion-vectors.ts`, `post-taau.ts`) evaluated on the CPU node by node, the way the GPU runs its
 * WGSL (tests/support/tsl-cpu.ts). First how the picture is read (how wide the mix between two texels is, how many taps
 * a pixel takes) and how new it says it is; then the share of a frame the upscale takes, and what it does with the
 * pixels beside a picture that moves.
 */
import * as TSLTyped from 'three/tsl';
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import type { N } from '../packages/three-adapter/src/effects-tsl';
import { isPicture, pictureFreshness, pictureMark, pictureMoves } from '../packages/three-adapter/src/motion-vectors';
import { currentShare, shareLeft, shareToLeave, TAAU_CURRENT_WEIGHT } from '../packages/three-adapter/src/post-taau';
import { freshShare, FRESH_FRAMES, shareAfter, tapsAcross } from '../packages/three-adapter/src/sprite-material';
import { FACING, packedStand, standOf } from '../packages/three-adapter/src/sprite-rows';
import { evaluate } from './support/tsl-cpu';

const TSL: N = TSLTyped;

/** What a node function answers for these numbers. */
const at = (node: (...v: never[]) => unknown, ...v: number[]): number => evaluate(node(...(v.map((x) => TSL.uniform(x)) as never[])) as never, (x) => x) as number;

describe('how new a picture is', () => {
  it('is the mean of the frames since it changed, then nothing', () => {
    expect([0, 1, 2, 3, 9].map((age) => at(freshShare, age))).toEqual([1, 1 / 2, 1 / 3, 1 / 4, 1 / 10]);
    // As old as the temporal upscale remembers, and long before that (its count went round).
    expect([FRESH_FRAMES - 1, FRESH_FRAMES, 100_000, -3].map((age) => at(freshShare, age))).toEqual([1 / FRESH_FRAMES, 0, 0, 0]);
  });
});

describe('how a picture is read', () => {
  it('has an edge between texels as wide as a pixel, whatever the size', () => {
    // A pixel a tenth of a texel wide: the mix of two texels ends half a pixel each side of their border.
    expect([-0.5, -0.05, 0, 0.025, 0.05, 0.5].map((past) => at(shareAfter, past, 0.1))).toEqual([0, 0, 0.5, 0.75, 1, 1]);
    // A pixel wider than a texel: the mix is as wide as that.
    expect([-1, 0, 1].map((past) => at(shareAfter, past, 2))).toEqual([0, 0.5, 1]);
  });

  it('takes a tap for every two texels a pixel covers, and no more than eight each way', () => {
    expect([0.1, 1, 2, 2.1, 4, 7, 16, 400].map((wide) => at(tapsAcross, wide))).toEqual([1, 1, 1, 2, 2, 4, 8, 8]);
  });
});

describe('how a sprite stands, whether it stays in focus and its palette row, handed on as one number', () => {
  it('are read as they were, though what comes between the corners of a quad is not to the last bit', () => {
    for (const facing of Object.values(FACING)) {
      for (const inFocus of [false, true]) {
        for (const paletteRow of [0, 1, 7, 255]) {
          const all = packedStand({ facing, inFocus, paletteRow });
          for (const slip of [0, -1e-4, 1e-4]) {
            expect([at(standOf.facing, all + slip), at(standOf.inFocus, all + slip), at(standOf.paletteRow, all + slip)]).toEqual([facing, inFocus ? 1 : 0, paletteRow]);
          }
        }
      }
    }
  });
});

describe('the share of a new frame', () => {
  const share = (onScreen: boolean, moved: number, fresh: number): number => evaluate(currentShare(TSL.float(onScreen ? 1 : 0).greaterThan(0), TSL.float(moved), TSL.float(fresh)), (v) => v) as number;

  it('grows with the motion, and is all where the last frame did not hold the place', () => {
    expect(share(true, 0, 0)).toBe(TAAU_CURRENT_WEIGHT);
    expect(share(true, 0.5, 0)).toBeCloseTo(0.525);
    expect(share(true, 1, 0)).toBe(1);
    expect(share(false, 0, 0)).toBe(1);
  });

  it('is no less than what the surface says is new', () => {
    expect([1, 1 / 2, 1 / 3].map((f) => share(true, 0, f))).toEqual([1, 1 / 2, 1 / 3]);
    expect(share(true, 0.5, 1 / 3)).toBeCloseTo(0.525);
    expect(share(true, 0, 0.001)).toBe(TAAU_CURRENT_WEIGHT);
  });
});

describe('what lies beside a picture', () => {
  const num = (n: N): number => evaluate(n, (v) => v) as number;
  const yes = (n: N): boolean => num(TSL.select(n, TSL.float(1), TSL.float(0))) === 1;
  /** The motion target's third channel, as a half float keeps it. */
  const mark = (fresh: number, x = 0): N => TSL.float(THREE.DataUtils.fromHalfFloat(THREE.DataUtils.toHalfFloat(num(pictureMark(TSL.float(fresh), TSL.float(x), TSL.float(0))))));

  it('reads from its mark that a picture is there, whether it moves and how new it is', () => {
    expect([yes(isPicture(TSL.float(0))), yes(pictureMoves(TSL.float(0)))]).toEqual([false, false]);
    for (const fresh of [0, 1 / 39, 1 / 2, 1]) {
      for (const x of [0, 1e-7, 1e-4]) {
        const m = mark(fresh, x);
        expect([yes(isPicture(m)), yes(pictureMoves(m))]).toEqual([true, x === 1e-4]);
        expect(num(pictureFreshness(m))).toBeCloseTo(fresh, 2);
      }
    }
    // One at rest takes no more of a frame than any other surface.
    expect(Math.abs(num(pictureFreshness(mark(0))))).toBeLessThan(TAAU_CURRENT_WEIGHT / 10);
  });

  /** Frames of one pixel: whether a picture is drawn there, and one that moves beside it. */
  const shares = (frames: readonly (readonly [boolean, boolean])[]): number[] => {
    let carried = 0;
    return frames.map(([picture, moves]) => {
      const [p, m] = [TSL.float(picture ? 1 : 0).greaterThan(0), TSL.float(moves ? 1 : 0).greaterThan(0)];
      const left = num(shareLeft(TSL.float(carried), p, m));
      carried = num(shareToLeave(TSL.float(left), m));
      return left;
    });
  };

  it('starts over where one that moves has left, and is the mean of the frames since', () => {
    const after = shares([[true, true], [false, true], ...Array.from({ length: 60 }, () => [false, false] as const)]);
    expect(after.slice(0, 2)).toEqual([0, 0]);
    after.slice(2, 40).forEach((s, i) => expect(s).toBeCloseTo(1 / (i + 1), 9));
    expect(after.at(-1)).toBe(0);
  });

  it('keeps what a picture holds that comes to a stand, and what never had one beside it', () => {
    expect(shares([[true, true], [true, false], [true, false]])).toEqual([0, 0, 0]);
    expect(shares([[false, false], [false, false]])).toEqual([0, 0]);
  });
});
