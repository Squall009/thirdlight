import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { comesLate, nearFirst, type Ordered } from './late-near';

const EYE = new Vector3();
const at = (x: number, r = 4, id = x, wanted = 1): Ordered => ({ k: { geometry: { id } }, sphere: Float64Array.of(x, 0, 0, r), wanted });
const unknown: Ordered = { k: { geometry: { id: 99 } }, sphere: null, wanted: 1 };
const places = (l: Ordered[]): (number | null)[] => l.map((d) => d.sphere?.[0] ?? null);

describe('near things first', () => {
  it('sorts by how far their fronts are, those of no known place last', () => {
    const l = [unknown, at(30), at(10), at(20)];
    nearFirst(l, EYE);
    expect(places(l)).toEqual([10, 20, 30, null]);
  });

  it('keeps those of one geometry together, by the nearest of them', () => {
    const l = [at(30, 1, 7), at(20, 1, 8), at(10, 1, 7)];
    nearFirst(l, EYE);
    expect(places(l)).toEqual([10, 30, 20]);
  });

  it('says when a large thing comes clearly after a farther large one', () => {
    expect(comesLate([at(10), at(20)], EYE, 1)).toBe(false);
    expect(comesLate([at(20), at(10)], EYE, 1)).toBe(true);
    // Nearly as far; small; not in this picture; with no known place.
    expect(comesLate([at(11), at(10)], EYE, 1)).toBe(false);
    expect(comesLate([at(20, 0.2), at(10)], EYE, 1)).toBe(false);
    expect(comesLate([at(20), at(10, 0.2)], EYE, 1)).toBe(false);
    expect(comesLate([at(20, 4, 1, 0), at(10)], EYE, 1)).toBe(false);
    expect(comesLate([unknown, null, at(10)], EYE, 1)).toBe(false);
  });
});
