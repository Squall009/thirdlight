/** What a picture out of focus comes to: the depth of field's passes on small pictures of grey levels. */
import { describe, expect, it } from 'vitest';

import { dofPicture, type GreyPixel } from './dof-fixture';

/** Sharp at 10 m, full blur 4 m from there: 8 pixels wide on every side. */
const LENS = { focus: 10, range: 4, radius: 4 };
const SIZE = 48;
const row = (at: (x: number, y: number) => GreyPixel): number[] => dofPicture(SIZE, SIZE, at, LENS)[SIZE / 2]!;
const from = (values: readonly number[], a: number, b: number): number[] => values.slice(a, b);
const spreadOf = (values: readonly number[]): number => Math.max(...values) - Math.min(...values);

describe('what is out of focus', () => {
  it('nothing: the picture stays as it was, to the last bit', () => {
    const checks = (x: number, y: number): GreyPixel => ({ grey: (x + y) % 2, at: 10 });
    expect(dofPicture(16, 16, checks, LENS)).toEqual(Array.from({ length: 16 }, (_, y) => Array.from({ length: 16 }, (__, x) => (x + y) % 2)));
  });

  it('a checked wall far behind, and one right before the camera, are one even grey', () => {
    for (const at of [60, 3]) {
      const seen = row((x, y) => ({ grey: (x >> 1) % 2 === (y >> 1) % 2 ? 1 : 0, at }));
      expect(spreadOf(from(seen, 12, 36)), `${at} m`).toBeLessThan(0.15);
      expect(seen[24]!).toBeGreaterThan(0.4);
      expect(seen[24]!).toBeLessThan(0.6);
    }
  });

  it('an edge far behind runs over as far as the disc is wide, without a step', () => {
    const seen = row((x) => ({ grey: x < 24 ? 1 : 0, at: 60 }));
    expect(seen[12]!).toBeCloseTo(1, 2);
    expect(seen[36]!).toBeCloseTo(0, 2);
    expect(seen[23]! + seen[24]!).toBeCloseTo(1, 1);
    for (let x = 1; x < SIZE; x++) expect(seen[x - 1]! - seen[x]!, `at ${x}`).toBeLessThan(0.16);
    for (let x = 1; x < SIZE; x++) expect(seen[x - 1]! - seen[x]!, `at ${x}`).toBeGreaterThan(-0.03);
  });
});

describe('something sharp before something blurred', () => {
  /** A figure ten pixels wide before a far wall of another grey. */
  const before = (figure: GreyPixel, wall: GreyPixel) => (x: number): GreyPixel => (x >= 19 && x < 29 ? figure : wall);

  it('has no halo: the wall keeps its own colour up to its edge, whatever the figure\'s', () => {
    for (const figure of [{ grey: 5, at: 10 }, { grey: 5, at: 14, keeps: true }, { grey: 5, at: 4, keeps: true }] as GreyPixel[]) {
      const seen = row(before(figure, { grey: 0.2, at: 60 }));
      for (let x = 0; x < SIZE; x++) expect(seen[x]!, `${figure.at} m, at ${x}`).toBeCloseTo(x >= 19 && x < 29 ? 5 : 0.2, 5);
    }
  });

  it('nor when what is behind it is nearer than the focus as well', () => {
    const seen = row(before({ grey: 5, at: 2, keeps: true }, { grey: 0.2, at: 4 }));
    for (let x = 0; x < SIZE; x++) expect(seen[x]!, `at ${x}`).toBeCloseTo(x >= 19 && x < 29 ? 5 : 0.2, 5);
  });

  it('is blurred with everything else at its distance where it is not marked to stay sharp', () => {
    const seen = row(before({ grey: 5, at: 3 }, { grey: 0.2, at: 60 }));
    expect(seen[24]!).toBeLessThan(4.5);
    expect(seen[16]!).toBeGreaterThan(0.6);
  });
});

describe('something blurred before something sharp', () => {
  /** A dark post on the left half, close to the camera. */
  const post = (behind: GreyPixel) => (x: number): GreyPixel => (x < 24 ? { grey: 0, at: 3 } : behind);

  it('lies over it as far as its disc reaches, and lets it through at its own edge', () => {
    for (const behind of [{ grey: 1, at: 10 }, { grey: 1, at: 10, keeps: true }, { grey: 1, at: 14, keeps: true }] as GreyPixel[]) {
      const what = `${behind.at} m${behind.keeps === true ? ', always sharp' : ''}`;
      const seen = row(post(behind));
      expect(seen[12]!, what).toBeLessThan(0.05);
      expect(seen[24]!, what).toBeGreaterThan(0.35);
      expect(seen[24]!, what).toBeLessThan(0.7);
      expect(seen[27]!, what).toBeLessThan(0.9);
      expect(seen[34]!, what).toBeCloseTo(1, 1);
      // No edge of its own left: it comes in evenly.
      for (let x = 1; x < SIZE; x++) expect(Math.abs(seen[x]! - seen[x - 1]!), `${what}, at ${x}`).toBeLessThan(0.2);
    }
  });

  it('covers what stays sharp only from before it: not the ground at its feet', () => {
    const near = (at: number): number => row((x) => (x < 24 ? { grey: 0, at } : { grey: 1, at: 4, keeps: true }))[25]!;
    expect(near(3.8)).toBeCloseTo(1, 6);
    expect(near(4.5)).toBeCloseTo(1, 6);
    expect(near(3)).toBeLessThan(0.7);
  });
});
