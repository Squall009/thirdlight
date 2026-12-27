import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { SeenPart, SeenTargets, WHOLE_CORNERS, WHOLE_SIDES, type SeenCorner } from './seen-part';

const ASPECT = 16 / 9;
/** What lies right of a line from the upper border to the lower one. */
const rightOf = (above: number, below: number): readonly SeenCorner[] => [[above, 0], [1, 0], [1, 1], [below, 1]];
const PARTS: Record<string, readonly SeenCorner[]> = {
  'the right of an upright line': rightOf(0.5, 0.5),
  'the right of a slanted line': rightOf(0.3, 0.7),
  'what is under a flat line': [[0, 0.6], [1, 0.4], [1, 1], [0, 1]],
  'the upper left of a page cut from corner to corner': [[0, 0], [1, 0], [0, 1]],
  'a quarter': [[0.5, 0.5], [1, 0.5], [1, 1], [0.5, 1]],
};

const partOf = (outline: readonly SeenCorner[] | null): SeenPart => {
  const seen = new SeenPart();
  seen.set(outline, ASPECT);
  return seen;
};
/** Whether a place (shares from the top left) lies between a part's sides. */
const between = ({ sides }: SeenPart, [x, y]: SeenCorner): boolean => [0, 3, 6, 9].every((k) => sides[k]! * (x * 2 - 1) + sides[k + 1]! * (1 - y * 2) + sides[k + 2]! >= 0);
/** How far a place lies beyond the sides of an outline that are not the picture's own border (shares of the picture's height). */
const beyond = (outline: readonly SeenCorner[], [x, y]: SeenCorner): number =>
  Math.max(...outline.map(([ax, ay], i) => {
    const [bx, by] = outline[(i + 1) % outline.length]!;
    if ((ax === bx && (ax === 0 || ax === 1)) || (ay === by && (ay === 0 || ay === 1))) return -1;
    const [dx, dy] = [(bx - ax) * ASPECT, by - ay];
    return ((x - ax) * ASPECT * dy - (y - ay) * dx) / Math.hypot(dx, dy);
  }));
const PLACES = Array.from({ length: 41 * 41 }, (_, i): SeenCorner => [(i % 41) / 40, Math.floor(i / 41) / 40]);

describe('what is seen of a picture', () => {
  it.each(Object.entries(PARTS))('%s: its sides keep all of it with a little round it, and no more', (_, outline) => {
    const seen = partOf(outline);
    for (const place of PLACES) {
      const out = beyond(outline, place);
      if (out < 0.039) expect(between(seen, place), `${place}`).toBe(true);
      if (out > 0.041) expect(between(seen, place), `${place}`).toBe(false);
    }
  });

  it('is all of it until a part is told and again after, and says when it is another', () => {
    const seen = new SeenPart();
    const slanted = PARTS['the right of a slanted line']!;
    expect([seen.whole, [...seen.sides], [...seen.corners]]).toEqual([true, WHOLE_SIDES, WHOLE_CORNERS]);
    seen.set(null, ASPECT);
    expect(seen.stamp).toBe(0);
    seen.set(slanted, ASPECT);
    expect([seen.whole, [...seen.corners]]).toEqual([false, slanted.flat()]);
    const was = seen.stamp;
    seen.set(slanted, ASPECT);
    expect(seen.stamp).toBe(was);
    // Of a picture of another shape the same corners have other sides.
    seen.set(slanted, 1);
    expect(seen.stamp).not.toBe(was);
    seen.set(null, 1);
    expect([seen.whole, [...seen.sides], [...seen.corners]]).toEqual([true, WHOLE_SIDES, WHOLE_CORNERS]);
    // One corner of three stands for two.
    expect([...partOf([[0, 0], [1, 0], [0, 1]]).corners]).toEqual([0, 0, 1, 0, 0, 1, 0, 1]);
  });

  it.each(Object.entries(PARTS))('%s: a pass is cut to the box round it, at whatever size it is drawn', (_, outline) => {
    const seen = partOf(outline);
    const [xs, ys] = [outline.map((p) => p[0]), outline.map((p) => p[1])];
    const target = new THREE.RenderTarget(1, 1);
    for (let width = 120; width < 1920; width += 37) {
      const height = Math.round(width / ASPECT);
      target.setSize(width, height);
      seen.cut(target);
      const { x, y, z, w } = target.scissor;
      expect(target.scissorTest).toBe(true);
      // Whole pixels of it: all that is seen, up to the picture's own edge, and some more towards what is not.
      for (const [from, size, whole, seenAt] of [[x, z, width, xs], [y, w, height, ys]] as const) {
        const [least, most] = [Math.min(...seenAt), Math.max(...seenAt)];
        expect([Number.isInteger(from), Number.isInteger(size)]).toEqual([true, true]);
        if (least === 0) expect(from).toBe(0);
        else expect(from).toBeLessThanOrEqual(least * whole - 4);
        if (most === 1) expect(from + size).toBe(whole);
        else expect(from + size).toBeGreaterThanOrEqual(most * whole + 4);
        expect(size).toBeLessThanOrEqual(Math.ceil((most - least + 0.09) * whole) + 12);
      }
    }
    seen.set(null, ASPECT);
    seen.cut(target);
    expect([target.scissorTest, target.scissor.toArray()]).toEqual([false, [0, 0, target.width, target.height]]);
  });

  it('cuts the canvas as the page counts its pixels, and leaves one alone that it never cut', () => {
    const calls: unknown[] = [];
    const renderer = {
      getDrawingBufferSize: (out: THREE.Vector2) => out.set(1600, 900),
      getPixelRatio: () => 2,
      setScissor: (...box: number[]) => void calls.push(box),
      setScissorTest: (on: boolean) => void calls.push(on),
    };
    const seen = new SeenPart();
    seen.cutCanvas(renderer);
    expect(calls).toEqual([]);
    seen.set(PARTS['the right of an upright line']!, ASPECT);
    seen.cutCanvas(renderer);
    expect(calls.splice(0)).toEqual([[380, 0, 420, 450], true]);
    seen.set(null, ASPECT);
    seen.cutCanvas(renderer);
    seen.cutCanvas(renderer);
    expect(calls).toEqual([[0, 0, 800, 450], false]);
  });
});

describe('what a stack draws into', () => {
  const cutOf = (t: THREE.RenderTarget): unknown => [t.scissorTest, ...t.scissor.toArray()];

  it('is cut whenever it is given a size, and before each frame where it keeps its own', () => {
    const seen = partOf(rightOf(0.5, 0.5));
    const [one, two, three] = [1, 2, 3].map(() => new THREE.RenderTarget(100, 50)) as [THREE.RenderTarget, THREE.RenderTarget, THREE.RenderTarget];
    const targets = new SeenTargets(seen, [{ one, name: 'a stage', none: null }, { all: [two, null], far: { isRTTNode: true, renderTarget: three } }]);
    targets.follow();
    expect([one, two, three].map((t) => t.scissorTest)).toEqual([true, true, true]);
    one.setSize(200, 100);
    expect(cutOf(one)).toEqual([true, 91, 0, 109, 100]);
    // Another part: seen by a target that keeps its size once the next frame begins.
    seen.set(rightOf(0.25, 0.25), ASPECT);
    targets.follow();
    expect([cutOf(one), cutOf(two)]).toEqual([[true, 41, 0, 159, 100], [true, 18, 0, 82, 50]]);
    seen.set(null, ASPECT);
    targets.follow();
    expect([cutOf(one), cutOf(three)]).toEqual([[false, 0, 0, 200, 100], [false, 0, 0, 100, 50]]);
  });

  it('goes with the stack that draws into it now', () => {
    const [first, second] = [partOf(rightOf(0.5, 0.5)), partOf(null)];
    const target = new THREE.RenderTarget(100, 50);
    new SeenTargets(first, [{ target }]);
    new SeenTargets(second, [{ target }]);
    target.setSize(200, 100);
    expect(target.scissorTest).toBe(false);
  });

  it('is left alone for a camera whose picture is always seen whole', () => {
    const target = new THREE.RenderTarget(100, 50);
    const { setSize } = target;
    new SeenTargets(null, [{ target }]).follow();
    expect(target.setSize).toBe(setSize);
  });
});
