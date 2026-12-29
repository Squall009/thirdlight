/**
 * A city's buildings laid out from small maps drawn as text: where walls, windows, floors, roofs, the door and the
 * stairs of a building stand, cell by cell (counted from the rules, not from a picture), and that a walker who enters
 * an open building's door reaches every storey.
 */
import { describe, expect, it } from 'vitest';
import { valueMaterial, valueRole, VOXEL_ROLE } from '../record';
import { cityBuildingColumn, planCityBuilding, type CityBuilding, type CityBuildingPlan, type CityMaps, type CityStyle } from './city-building';

const WALL = 10;
const GLASS = 11;
const ROOF = 12;
const FLOOR = 20;
/** 3 m storeys, a 1 × 1.5 m window in every 2 m. */
const STYLE: CityStyle = { groundFloor: 6, storey: 6, bay: 4, window: { width: 2, height: 3, sill: 2 }, wall: WALL, glass: GLASS, roof: ROOF };
const R = VOXEL_ROLE;

/** Maps of w × h columns: `at` gives a column's building and roof rows ([0, 0]: none); road from row `roadZ` on. */
function mapsOf(w: number, h: number, at: (x: number, z: number) => readonly [number, number], roadZ = h - 2): CityMaps {
  const ids = new Uint16Array(w * h);
  const roofs = new Uint16Array(w * h);
  for (let z = 0; z < h; z++) for (let x = 0; x < w; x++) [ids[z * w + x], roofs[z * w + x]] = at(x, z);
  return { width: w, height: h, ids, roofs, floors: new Int32Array(9).fill(FLOOR), foundations: new Int32Array(9).fill(FLOOR - 3), road: (k) => Math.floor(k / w) >= roadZ };
}

const within = (x: number, z: number, x0: number, z0: number, x1: number, z1: number): boolean => x >= x0 && x <= x1 && z >= z0 && z <= z1;

interface Laid {
  readonly plan: CityBuildingPlan;
  /** The cell at a column and a row over the floor row. */
  at(x: number, up: number, z: number): { material: number; role: number };
}

function lay(m: CityMaps, b: Partial<CityBuilding> & { id: number }): Laid {
  const box = { x0: m.width, z0: m.height, x1: -1, z1: -1 };
  for (let z = 0; z < m.height; z++) {
    for (let x = 0; x < m.width; x++) {
      if (m.ids[z * m.width + x] !== b.id) continue;
      Object.assign(box, { x0: Math.min(box.x0, x), z0: Math.min(box.z0, z), x1: Math.max(box.x1, x), z1: Math.max(box.z1, z) });
    }
  }
  const plan = planCityBuilding(m, { style: STYLE, open: false, door: null, ...b }, box);
  const out = new Uint32Array(1);
  return {
    plan,
    at: (x, up, z) => {
      if (m.ids[z * m.width + x] !== b.id) return { material: 0, role: 0 };
      cityBuildingColumn(m, plan, x, z, FLOOR + up, 1, out, 0);
      return { material: valueMaterial(out[0]!), role: valueRole(out[0]!) };
    },
  };
}

describe('a closed building', () => {
  // 13 columns wide, 10 deep, two storeys.
  const m = mapsOf(24, 20, (x, z) => (within(x, z, 4, 4, 16, 13) ? [1, 12] : [0, 0]));
  const b = lay(m, { id: 1 });

  it('is solid wall from its foundation to its roof', () => {
    expect([b.at(10, -4, 8), b.at(10, -3, 8), b.at(10, -1, 8)]).toEqual([{ material: 0, role: 0 }, { material: WALL, role: R.foundation }, { material: WALL, role: R.foundation }]);
    expect([b.at(10, 0, 8), b.at(10, 10, 8), b.at(10, 11, 8), b.at(10, 12, 8)]).toEqual([{ material: WALL, role: R.wall }, { material: WALL, role: R.wall }, { material: ROOF, role: R.roof }, { material: 0, role: 0 }]);
  });

  it("sets whole bays in the middle of each side, in each storey's window rows", () => {
    const glassOn = (up: number): number[] => [...Array(24).keys()].filter((x) => b.at(x, up, 4).material === GLASS);
    // 13 columns hold three bays of 4, no column left over on the near side: from 4, glass on a bay's middle two.
    expect(glassOn(2)).toEqual([5, 6, 9, 10, 13, 14]);
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].filter((up) => glassOn(up).length > 0)).toEqual([2, 3, 4, 8, 9, 10]);
    // The short sides: 10 columns hold two bays, one column free on each end.
    expect([...Array(20).keys()].filter((z) => b.at(4, 2, z).material === GLASS)).toEqual([6, 7, 10, 11]);
  });
});

it('a tower on a wide base has windows over the base and none behind it; a touching building hides its wall', () => {
  // The base's roof at 6 rows, the tower's at 18; building 2 against the base's east side, 12 rows high.
  const m = mapsOf(40, 24, (x, z) => (within(x, z, 8, 8, 15, 15) ? [1, 18] : within(x, z, 4, 4, 19, 19) ? [1, 6] : within(x, z, 20, 4, 27, 19) ? [2, 12] : [0, 0]));
  const b = lay(m, { id: 1 });
  expect(b.at(8, 2, 9).material).toBe(WALL);
  expect(b.at(8, 8, 9).material).toBe(GLASS);
  expect(b.at(8, 5, 9).material).toBe(WALL);
  expect(b.at(4, 2, 5).material).toBe(GLASS);
  expect([...Array(24).keys()].some((z) => b.at(19, 2, z).material === GLASS && z > 4 && z < 19)).toBe(false);
  // The taller neighbour looks over the base's roof, not into it.
  const n = lay(m, { id: 2 });
  expect([n.at(20, 2, 6).material, n.at(20, 8, 6).material]).toEqual([WALL, GLASS]);
});

/** The storeys (rows a walker stands at over the floor row) reached from the door: a step up or down of one row, 4 rows of room. */
function reached(l: Laid, w: number, h: number, from: readonly [number, number]): Set<number> {
  const solid = (x: number, up: number, z: number): boolean => {
    const c = l.at(x, up, z);
    return c.material !== 0 && c.role !== R.opening;
  };
  const stands = (x: number, up: number, z: number): boolean => solid(x, up - 1, z) && [0, 1, 2, 3].every((i) => !solid(x, up + i, z)) && x >= 0 && z >= 0 && x < w && z < h && l.at(x, -1, z).material !== 0;
  const seen = new Set<string>();
  const todo: Array<[number, number, number]> = [[from[0], 0, from[1]]];
  const rows = new Set<number>();
  while (todo.length > 0) {
    const [x, up, z] = todo.pop()!;
    const k = `${x},${up},${z}`;
    if (seen.has(k) || !stands(x, up, z)) continue;
    seen.add(k);
    if (l.at(x, up - 1, z).role === R.floor || up === 0) rows.add(up);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) for (const dy of [-1, 0, 1]) todo.push([x + dx, up + dy, z + dz]);
  }
  return rows;
}

describe('an open building', () => {
  const m = mapsOf(40, 48, (x, z) => (within(x, z, 4, 6, 31, 33) ? [3, 24] : [0, 0]));

  it('has a room between its walls, a slab a storey, and a door in the side nearest the road', () => {
    const b = lay(m, { id: 3, open: true });
    expect(b.at(20, 2, 25)).toEqual({ material: 0, role: 0 });
    expect(b.at(20, 6, 25)).toEqual({ material: WALL, role: R.floor });
    expect(b.at(20, 12, 25)).toEqual({ material: WALL, role: R.floor });
    expect(b.at(20, 23, 25)).toEqual({ material: ROOF, role: R.roof });
    // The road lies past the last row of columns: the south wall, in its middle, 1 × 2 m.
    const doors: string[] = [];
    for (let z = 0; z < 48; z++) for (let x = 0; x < 40; x++) for (let up = 0; up < 24; up++) if (b.at(x, up, z).role === R.opening) doors.push(`${x},${up},${z}`);
    expect(doors.sort()).toEqual([0, 1, 2, 3].flatMap((up) => [`17,${up},33`, `18,${up},33`]).sort());
  });

  it('has no ground floor window its door would cut or touch, and all of them in the storey above', () => {
    const b = lay(m, { id: 3, open: true });
    const glass = (up: number): number[] => Array.from({ length: 40 }, (_, x) => x).filter((x) => b.at(x, up, 33).material === GLASS);
    const above = [5, 6, 9, 10, 13, 14, 17, 18, 21, 22, 25, 26, 29, 30];
    expect(glass(9)).toEqual(above);
    // The door stands in columns 17 and 18.
    expect(glass(3)).toEqual(above.filter((x) => x !== 17 && x !== 18));
  });

  it('can be climbed from its door to its top storey', () => {
    const b = lay(m, { id: 3, open: true });
    expect(b.plan.stairs).toBe(true);
    expect([...reached(b, 40, 48, [17, 33])].sort((p, q) => p - q)).toEqual([0, 7, 13, 19]);
  });

  it('takes the door from the maps, on whichever wall it names', () => {
    const b = lay(m, { id: 3, open: true, door: [4, 20] });
    expect([b.at(4, 0, 20).role, b.at(4, 3, 21).role, b.at(4, 4, 20).role]).toEqual([R.opening, R.opening, R.wall]);
    expect([...reached(b, 40, 48, [4, 20])]).toHaveLength(4);
  });

  it('says so when no part of it is wide enough for stairs', () => {
    const thin = lay(mapsOf(40, 20, (x, z) => (within(x, z, 4, 4, 11, 11) ? [4, 12] : [0, 0])), { id: 4, open: true });
    expect(thin.plan.stairs).toBe(false);
    expect(thin.at(7, 6, 7).role).toBe(R.floor);
  });
});
