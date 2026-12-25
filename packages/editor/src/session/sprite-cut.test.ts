import { describe, expect, it } from 'vitest';

import type { SpriteFrameRow } from '@thirdlight/project-model';
import { filledPart, guessCell, inLines, isClear, islandsOf, trimmedFrame, untrimmedFrame, type PagePixels } from './sprite-cut';

/** A page drawn with letters: everything but a dot is opaque. */
function page(...lines: string[]): PagePixels {
  const width = lines[0]!.length;
  const data = new Uint8Array(width * lines.length * 4);
  lines.forEach((l, y) => [...l].forEach((c, x) => (data[(y * width + x) * 4 + 3] = c === '.' ? 0 : 255)));
  return { width, height: lines.length, data };
}

describe('the pictures of a page that stand apart', () => {
  it('are found with their rectangles, line by line', () => {
    const p = page(
      '..........',
      '.##...##..',
      '.##..###..',
      '..........',
      '...###....',
      '...#.#..#.',
    );
    expect(islandsOf(p)).toEqual([
      { x: 1, y: 1, w: 2, h: 2 },
      { x: 5, y: 1, w: 3, h: 2 },
      { x: 3, y: 4, w: 3, h: 2 },
      { x: 8, y: 5, w: 1, h: 1 },
    ]);
  });

  it('are one where pixels touch by a corner, and where two arms join further down', () => {
    expect(islandsOf(page('#....', '.#...', '..#.#', '...##'))).toEqual([{ x: 0, y: 0, w: 5, h: 4 }]);
    expect(islandsOf(page('#.#.#', '#.#.#', '#####'))).toEqual([{ x: 0, y: 0, w: 5, h: 3 }]);
  });

  it('take in what lies less than the gap away, and what that brings near', () => {
    const p = page('##..#...##', '##..#...##');
    expect(islandsOf(p)).toHaveLength(3);
    expect(islandsOf(p, { gap: 3 })).toEqual([{ x: 0, y: 0, w: 5, h: 2 }, { x: 8, y: 0, w: 2, h: 2 }]);
    expect(islandsOf(p, { gap: 4 })).toEqual([{ x: 0, y: 0, w: 10, h: 2 }]);
    // The spark above and between the two is near neither by itself: joined to one, it reaches the other.
    expect(islandsOf(page('..#...', '......', '#....#'), { gap: 3 })).toEqual([{ x: 0, y: 0, w: 6, h: 3 }]);
  });

  it('are one where the rectangle round one reaches into another', () => {
    expect(islandsOf(page('#....', '#..#.', '#....', '#####'))).toEqual([{ x: 0, y: 0, w: 5, h: 4 }]);
  });

  it('leave out specks', () => {
    expect(islandsOf(page('##.....', '##....#'), { least: 2 })).toEqual([{ x: 0, y: 0, w: 2, h: 2 }]);
  });

  it('are none on a clear page', () => {
    expect(islandsOf(page('....', '....'))).toEqual([]);
  });
});

describe('lines', () => {
  it('keep a figure that jumps in its line', () => {
    const [stand, jump, land, next] = [{ x: 0, y: 12, w: 8, h: 20 }, { x: 10, y: 2, w: 8, h: 20 }, { x: 20, y: 14, w: 8, h: 18 }, { x: 0, y: 40, w: 8, h: 20 }];
    expect(inLines([next!, land!, stand!, jump!])).toEqual([[stand, jump, land], [next]]);
  });

  it('stay apart where one reaches up a little', () => {
    const [first, second, sword] = [{ x: 0, y: 0, w: 8, h: 30 }, { x: 0, y: 32, w: 8, h: 30 }, { x: 10, y: 26, w: 8, h: 36 }];
    expect(inLines([sword!, second!, first!])).toEqual([[first], [second, sword]]);
  });
});

describe('the cells a page seems to be drawn in', () => {
  /** A figure ten pixels wide in the middle of each cell of 16 by 24. */
  const figures = (columns: number, rows: number, less = 0) =>
    Array.from({ length: columns * rows - less }, (_, i) => ({ x: (i % columns) * 16 + 3, y: Math.floor(i / columns) * 24 + 2, w: 10, h: 22 }));

  it('are as many as leave every figure whole', () => {
    expect(guessCell(figures(4, 3), [64, 72])).toEqual([16, 24]);
    // A last row that is not full, and one figure alone.
    expect(guessCell(figures(4, 3, 2), [64, 72])).toEqual([16, 24]);
    expect(guessCell(figures(1, 1), [16, 24])).toEqual([16, 24]);
  });

  it('are the whole page where the figures stand in none', () => {
    expect(guessCell([{ x: 0, y: 0, w: 20, h: 30 }, { x: 25, y: 3, w: 30, h: 30 }], [64, 40])).toEqual([64, 40]);
    expect(guessCell([], [64, 40])).toEqual([64, 40]);
  });
});

describe('a frame and the clear room round it', () => {
  const p = page('........', '..##....', '..###...', '........');
  const row: SpriteFrameRow = ['a', 0, 1, 0, 6, 4];

  it('is trimmed to its picture and stands as before', () => {
    expect(filledPart(p, { x: 1, y: 0, w: 6, h: 4 })).toEqual({ x: 2, y: 1, w: 3, h: 2 });
    expect([isClear(p, { x: 0, y: 0, w: 2, h: 4 }), isClear(p, { x: 0, y: 0, w: 3, h: 4 })]).toEqual([true, false]);
    expect(trimmedFrame(row, p)).toEqual(['a', 0, 2, 1, 3, 2, 1, 1, 6, 4]);
    // Trimmed again it is the same; one with a pivot of its own keeps it.
    expect(trimmedFrame(['a', 0, 2, 1, 3, 2, 1, 1, 6, 4], p)).toEqual(['a', 0, 2, 1, 3, 2, 1, 1, 6, 4]);
    expect(trimmedFrame(['a', 0, 1, 0, 6, 4, 0, 0, 6, 4, 2, 1], p)).toEqual(['a', 0, 2, 1, 3, 2, 1, 1, 6, 4, 2, 1]);
  });

  it('stays as it is with no picture in it', () => {
    const empty: SpriteFrameRow = ['a', 0, 6, 0, 2, 4];
    expect(trimmedFrame(empty, p)).toBe(empty);
  });

  it('is whole again where the page has the room', () => {
    expect(untrimmedFrame(['a', 0, 2, 1, 3, 2, 1, 1, 6, 4], [8, 4])).toEqual(row);
    expect(untrimmedFrame(['a', 0, 2, 1, 3, 2, 1, 1, 6, 4, 2, 1], [8, 4])).toEqual(['a', 0, 1, 0, 6, 4, 0, 0, 6, 4, 2, 1]);
    // A packed page has no room for it: another frame lies there.
    const packed: SpriteFrameRow = ['a', 0, 0, 0, 3, 2, 1, 1, 6, 4];
    expect(untrimmedFrame(packed, [8, 4])).toBe(packed);
  });
});
