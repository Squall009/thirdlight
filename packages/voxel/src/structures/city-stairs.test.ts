/**
 * Where a city's open building gets its stairs, and that a walker who enters by its door reaches every floor over them
 * (one row up or down a step, 2 m of room over the head).
 */
import { describe, expect, it } from 'vitest';
import { cityStairs, type CityStairsBuilding } from './city-stairs';

type Roof = (x: number, z: number) => number;

/** A building of `w` × `d` columns at (3, 5) with 3 m storeys, its door in the middle of its first row's wall. */
function building(w: number, d: number, roof: Roof, over: Partial<CityStairsBuilding> = {}): CityStairsBuilding {
  const mid = 3 + (w >> 1);
  return { x0: 3, z0: 5, x1: 3 + w - 1, z1: 5 + d - 1, groundFloor: 6, storey: 6, door: [[mid - 1, 5], [mid, 5]], roof: (x, z) => (x < 3 || z < 5 || x > 2 + w || z > 4 + d ? 0 : roof(x, z)), ...over };
}

/** The floors (rows over the ground floor's) reached on foot from the door. */
function reached(b: CityStairsBuilding): number[] {
  const wells = new Map((cityStairs(b) ?? []).map((c) => [`${c.x},${c.z}`, c]));
  const floor = (up: number): boolean => up === -1 || (up >= b.groundFloor && (up - b.groundFloor) % b.storey === 0);
  const solid = (x: number, up: number, z: number): boolean => {
    const top = b.roof(x, z);
    if (top === 0) return false;
    const c = wells.get(`${x},${z}`);
    if (c?.steps.includes(up) === true) return true;
    if (up === top - 1) return true;
    const outside = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => b.roof(x + dx!, z + dz!) <= up);
    if (outside && up >= 0) return !(up < 4 && b.door.some(([dx, dz]) => dx === x && dz === z));
    return floor(up) && c?.open.includes(up) !== true;
  };
  const seen = new Set<string>();
  const rows = new Set<number>();
  const todo: [number, number, number][] = [[b.door[0]![0], 0, b.door[0]![1]]];
  while (todo.length > 0) {
    const [x, up, z] = todo.pop()!;
    const k = `${x},${up},${z}`;
    if (seen.has(k) || b.roof(x, z) === 0 || up >= b.roof(x, z) || !solid(x, up - 1, z) || [0, 1, 2, 3].some((i) => solid(x, up + i, z))) continue;
    seen.add(k);
    if (floor(up - 1)) rows.add(up);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) for (const dy of [-1, 0, 1]) todo.push([x + dx, up + dy, z + dz]);
  }
  return [...rows].sort((p, q) => p - q);
}

describe('the stairs of an open building', () => {
  it('lead from its door to every floor, along x or along z', () => {
    expect(reached(building(28, 28, () => 30))).toEqual([0, 7, 13, 19, 25]);
    expect(reached(building(28, 10, () => 24))).toEqual([0, 7, 13, 19]);
    expect(reached(building(10, 28, () => 24))).toEqual([0, 7, 13, 19]);
  });

  it('take a high ground floor and storeys of another height', () => {
    expect(reached(building(28, 28, () => 12 + 3 * 8, { groundFloor: 12, storey: 8 }))).toEqual([0, 13, 21, 29]);
  });

  it('stand in the tallest part, so they reach its top', () => {
    const tower: Roof = (x, z) => (x >= 15 && z >= 17 ? 30 : 12);
    const b = building(32, 32, tower);
    expect(cityStairs(b)!.every((c) => c.x > 15 && c.z > 17)).toBe(true);
    expect(reached(b)).toEqual([0, 7, 13, 19, 25]);
  });

  it('keep clear of the door', () => {
    const b = building(28, 28, () => 30);
    expect(cityStairs(b)!.every((c) => b.door.every(([x, z]) => Math.abs(c.x - x) > 3 || Math.abs(c.z - z) > 3))).toBe(true);
  });

  it('are none with one storey, and null where nothing is wide enough', () => {
    expect(cityStairs(building(28, 28, () => 6))).toEqual([]);
    expect(cityStairs(building(8, 8, () => 12))).toBeNull();
  });
});
