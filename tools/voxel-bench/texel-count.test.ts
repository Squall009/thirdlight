import { expect, test } from 'vitest';

import type { Image } from '../../tests/e2e/png';
import { patternTexel, PATTERN_TEXELS } from './sprite-room';
import { blendedShare, mainColours, runWidths } from './texel-count';

/** A picture from a colour rule. */
const picture = (width: number, height: number, at: (x: number, y: number) => [number, number, number]): Image => ({ width, height, pixel: (x, y) => [...at(x, y), 255] });

test('even texels count as unmixed, and a soft edge between them as mixed', () => {
  const red: [number, number, number] = [200, 40, 40];
  const white: [number, number, number] = [220, 220, 220];
  const even = picture(40, 10, (x) => (Math.floor(x / 10) % 2 === 0 ? red : white));
  const box = { x: 0, y: 0, width: 40, height: 10 };
  expect(mainColours(even, box, 2)).toHaveLength(2);
  expect(blendedShare(even, box, mainColours(even, box, 2))).toBe(0);
  // One column of the mean colour at each of the three borders: 3 of 40 columns.
  const soft = picture(40, 10, (x) => (x === 10 || x === 20 || x === 30 ? [210, 130, 130] : even.pixel(x, 0).slice(0, 3) as [number, number, number]));
  expect(blendedShare(soft, box, mainColours(even, box, 2))).toBeCloseTo(3 / 40, 10);
});

test("a row's runs of one colour are as wide as its texels", () => {
  const img = picture(12, 1, (x) => (x < 4 || x >= 8 ? [0, 0, 0] : [255, 255, 255]));
  expect(runWidths(img, 0, 0, 12)).toEqual([4, 4, 4]);
});

test("the pattern's border is clear and its checks are two texels wide", () => {
  const a: [number, number, number, number] = [1, 1, 1, 255];
  const b: [number, number, number, number] = [2, 2, 2, 255];
  const last = PATTERN_TEXELS - 1;
  for (const [x, y] of [[0, 5], [1, 5], [last, 5], [last - 1, 5], [5, 0], [5, last]] as const) expect(patternTexel(x, y, a, b)[3]).toBe(0);
  expect(patternTexel(2, 2, a, b)).toEqual(patternTexel(3, 3, a, b));
  expect(patternTexel(2, 2, a, b)).not.toEqual(patternTexel(4, 2, a, b));
});
