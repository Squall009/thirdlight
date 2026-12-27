/**
 * A hit worked out over small grids of cells: what it takes, what it wears round what breaks, where the rubble comes
 * to lie (on ground, on a built floor, in and out of a turned house), and how it travels.
 */
import type { VoxelDamageInfo } from '@thirdlight/project-model';
import { recordValue, SHAPE_FULL, valueMaterial, valueRole, valueShape, valueWetness, VOXEL_ROLE } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';

import { heardCells, hitCells, hitProblem, lossOf, tellHit, type BreakRules, type HitOutcome } from './voxel-damage';
import { NO_CELL, type GridWrites, type HitGrid } from './voxel-rubble';

const { wall: WALL, floor: FLOOR, terrain: TERRAIN, liquid: LIQUID, opening: OPENING, prop: PROP } = VOXEL_ROLE;
const EARTH = 1;
const CONCRETE = 2;
/** Breaks as its kit draws it: it names no looks and leaves nothing. */
const WOOD = 3;
const RUBBLE = 4;
const WATER = 5;
/** All of it falls: what lies there can be counted. */
const BRITTLE: VoxelDamageInfo = { cracks: 14, looks: [{ material: 20, from: 11 }, { material: 21, from: 6 }], hole: 0, edge: 'square', inside: 0, rubble: { material: RUBBLE, share: 1 } };
const RULES: BreakRules = { damageOf: (m) => (m === CONCRETE ? BRITTLE : null), isRubble: (m) => m === RUBBLE };

/** Cells in memory, standing in the world at a place (in cells) and a turn. */
class Cells implements HitGrid {
  readonly cells = new Map<string, number>();
  constructor(readonly id = 0, private readonly at: readonly [number, number, number] = [0, 0, 0], private readonly turn = 0, private readonly missing: (x: number, y: number, z: number) => number = () => 0) {}
  value(x: number, y: number, z: number): number {
    return this.cells.get(`${x},${y},${z}`) ?? this.missing(x, y, z);
  }
  toWorld(x: number, y: number, z: number): [number, number, number] {
    const [c, s] = [Math.cos(this.turn), Math.sin(this.turn)];
    return [c * x + s * z + this.at[0], y + this.at[1], -s * x + c * z + this.at[2]];
  }
  toGrid(x: number, y: number, z: number): [number, number, number] {
    const [c, s] = [Math.cos(this.turn), Math.sin(this.turn)];
    const [dx, dz] = [x - this.at[0], z - this.at[2]];
    return [c * dx - s * dz, y - this.at[1], s * dx + c * dz];
  }
  fill(lo: readonly [number, number, number], hi: readonly [number, number, number], material: number, role: number, shape = SHAPE_FULL, wetness = 0): this {
    for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) this.cells.set(`${x},${y},${z}`, recordValue(material, role, shape, wetness));
    return this;
  }
  /** What a hit left is written, as the world writes it. */
  take(...writes: readonly GridWrites[]): void {
    for (const w of writes) if (w.grid === this.id) w.values.forEach((v, i) => this.cells.set(`${w.cells[3 * i]},${w.cells[3 * i + 1]},${w.cells[3 * i + 2]}`, v));
  }
  shape(x: number, y: number, z: number): number {
    return valueShape(this.value(x, y, z));
  }
}

const cellsOf = (w: GridWrites): [number, number, number][] => Array.from(w.values, (_, i) => [w.cells[3 * i]!, w.cells[3 * i + 1]!, w.cells[3 * i + 2]!]);
/** The grains a hit laid: what the cells of its rubble hold over the ground that was there. */
const grains = (hit: HitOutcome, before: readonly Cells[]): number => {
  const held = (v: number): number => (v > 0 && valueRole(v) === TERRAIN ? valueShape(v) : 0);
  return hit.rubble.reduce((n, w) => n + cellsOf(w).reduce((m, c, i) => m + held(w.values[i]!) - held(before.find((g) => g.id === w.grid)!.value(...c)), 0), 0);
};
/** Hits the cells of a box of one grid as hard everywhere. */
function hit(grids: readonly Cells[], lo: readonly [number, number, number], hi: readonly [number, number, number], amount: number, rubble = true): HitOutcome {
  const cells: number[] = [];
  for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) cells.push(x, y, z);
  return hitCells(grids.map((grid, i) => ({ grid, cells: i === 0 ? cells : [] })), () => amount, RULES, rubble);
}
/** Earth up to row 0, and on it a wall one cell thick at z 0. */
const wallOnEarth = (): Cells => new Cells().fill([-12, -3, -12], [12, -1, 12], EARTH, TERRAIN).fill([-8, 0, 0], [8, 7, 0], CONCRETE, WALL);

describe('what a hit takes', () => {
  it('is integrity from what is built, never from ground, water or a doorway', () => {
    const g = new Cells().fill([0, 0, 0], [0, 0, 0], CONCRETE, WALL, 13, 2).fill([1, 0, 0], [1, 0, 0], EARTH, TERRAIN).fill([2, 0, 0], [2, 0, 0], WATER, LIQUID).fill([3, 0, 0], [3, 0, 0], WATER, OPENING).fill([4, 0, 0], [4, 0, 0], WOOD, FLOOR);
    const out = hit([g], [0, 0, 0], [5, 0, 0], 4);
    expect([out.damaged, out.broken, out.rubble]).toEqual([2, 0, []]);
    expect(cellsOf(out.built[0]!)).toEqual([[0, 0, 0], [4, 0, 0]]);
    const [first, second] = out.built[0]!.values;
    // Only the integrity changed: the material a script reads, the role and the wetness stay.
    expect(first).toBe(recordValue(CONCRETE, WALL, 9, 2));
    expect(second).toBe(recordValue(WOOD, FLOOR, 11, 0));
  });

  it('falls to a ball\'s rim, and one with more than a whole cell\'s integrity breaks out to a distance', () => {
    const ball = { center: [0, 0, 0] as const, radius: 2 };
    const at = (region: Parameters<typeof lossOf>[0], amount: number, falloff?: number): number[] => {
      const loss = lossOf(region, { amount, ...(falloff !== undefined ? { falloff } : {}) });
      return [0, 1, 2].map((d) => loss(0, d, 0));
    };
    expect(at(ball, 12)).toEqual([12, 6, 0]);
    expect(at(ball, 12, 0.5)).toEqual([12, 9, 6]);
    expect(at(ball, 12, 0)).toEqual([12, 12, 12]);
    expect(at(ball, 30)[1]).toBe(15);
    expect(at({ at: [0, 0, 0] }, 12)).toEqual([12, 12, 12]);
    expect(at({ min: [0, 0, 0], max: [1, 1, 1] }, 12)).toEqual([12, 12, 12]);
  });

  it('is refused when it says nothing', () => {
    expect([{ amount: 1 }, { amount: 40, falloff: 0.5, rubble: false }].map(hitProblem)).toEqual([null, null]);
    for (const wrong of [null, {}, { amount: 0 }, { amount: -3 }, { amount: NaN }, { amount: 3, falloff: 2 }, { amount: 3, rubble: 'no' }]) expect(hitProblem(wrong as never)).toBeTypeOf('string');
  });
});

describe('the rim of a break', () => {
  it('wears every cell round one that breaks at least to its last look, however weak the hit', () => {
    const g = new Cells().fill([-3, -3, -1], [3, 3, 1], CONCRETE, WALL).fill([0, 0, 0], [0, 0, 0], CONCRETE, WALL, 1).fill([1, 0, 0], [1, 0, 0], CONCRETE, WALL, 3).fill([0, 1, 0], [0, 1, 0], WOOD, WALL);
    const out = hit([g], [0, 0, 0], [0, 0, 0], 1, false);
    // 26 cells round it: one is worn past it already, one of wood has no look to wear.
    expect([out.broken, out.damaged]).toEqual([1, 24]);
    g.take(...out.built);
    expect(g.value(0, 0, 0)).toBe(0);
    for (let x = -3; x <= 3; x++) for (let y = -3; y <= 3; y++) for (let z = -1; z <= 1; z++) {
      const beside = Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) === 1;
      const want = !beside || (x === 0 && y === 1 && z === 0) ? SHAPE_FULL : x === 1 && y === 0 && z === 0 ? 3 : 6;
      if (x !== 0 || y !== 0 || z !== 0) expect(g.shape(x, y, z), `${x},${y},${z}`).toBe(want);
    }
  });

  it('counts a cell once that the hit takes from and the break wears', () => {
    const g = new Cells().fill([0, 0, 0], [1, 0, 0], CONCRETE, WALL).fill([0, 0, 0], [0, 0, 0], CONCRETE, WALL, 2);
    const out = hit([g], [0, 0, 0], [1, 0, 0], 2, false);
    expect([out.damaged, out.broken]).toEqual([1, 1]);
    g.take(...out.built);
    expect(g.shape(1, 0, 0)).toBe(6);
  });
});

describe('the rubble of a wall', () => {
  it('heaps on both sides of it, as much as broke, no steeper than it stands', () => {
    const g = wallOnEarth();
    const out = hit([g], [-1, 0, 0], [1, 2, 0], 15);
    expect(out.broken).toBe(9);
    expect(grains(out, [g])).toBe(9 * SHAPE_FULL);
    g.take(...out.built, ...out.rubble);
    for (const w of out.rubble) for (const [x, y, z] of cellsOf(w)) {
      const v = g.value(x, y, z);
      expect([valueMaterial(v), valueRole(v)]).toEqual([RUBBLE, TERRAIN]);
      // Nothing hangs: under each lies a full cell.
      expect(g.shape(x, y - 1, z)).toBe(SHAPE_FULL);
    }
    const height = (x: number, z: number): number => {
      let y = 0;
      while (valueRole(g.value(x, y, z)) === TERRAIN && g.shape(x, y, z) === SHAPE_FULL) y += 1;
      return y * SHAPE_FULL + (valueRole(g.value(x, y, z)) === TERRAIN ? g.shape(x, y, z) : 0);
    };
    const side = (from: number, to: number): number => {
      let n = 0;
      for (let x = -8; x <= 8; x++) for (let z = from; z <= to; z++) n += height(x, z);
      return n;
    };
    expect(side(1, 8)).toBeGreaterThan(20);
    expect(side(-8, -1)).toBeGreaterThan(20);
    for (let x = -8; x <= 8; x++) for (let z = 1; z <= 8; z++) for (const [dx, dz] of [[1, 0], [0, 1]] as const) expect(Math.abs(height(x, z) - height(x + dx, z + dz))).toBeLessThanOrEqual(9);
  });

  it('falls from a hole high up and leaves its ledge bare', () => {
    const g = wallOnEarth();
    const out = hit([g], [-1, 5, 0], [1, 6, 0], 15);
    expect(grains(out, [g])).toBe(6 * SHAPE_FULL);
    for (const w of out.rubble) for (const [, y, z] of cellsOf(w)) {
      expect(y).toBeLessThan(2);
      expect(z).not.toBe(0);
    }
  });

  it('lies on ground that is part full, which turns to rubble and stays as wet', () => {
    const g = new Cells().fill([-6, -2, -6], [6, -2, 6], EARTH, TERRAIN).fill([-6, -1, -6], [6, -1, 6], EARTH, TERRAIN, 10, 5).fill([0, 2, 0], [0, 2, 0], CONCRETE, WALL);
    const out = hit([g], [0, 2, 0], [0, 2, 0], 15);
    expect(grains(out, [g])).toBe(SHAPE_FULL);
    g.take(...out.rubble);
    expect(g.shape(0, -1, 0)).toBeGreaterThan(10);
    expect([valueMaterial(g.value(0, -1, 0)), valueWetness(g.value(0, -1, 0))]).toEqual([RUBBLE, 5]);
  });

  it('turns the ground right under it to rubble, no deeper and nowhere else: a thin layer over other ground is drawn as that', () => {
    const g = wallOnEarth().fill([-12, -1, -12], [12, -1, 12], EARTH, TERRAIN, SHAPE_FULL, 3);
    const out = hit([g], [0, 3, 0], [0, 4, 0], 15);
    g.take(...out.built, ...out.rubble);
    let columns = 0;
    for (let x = -12; x <= 12; x++) for (let z = -12; z <= 12; z++) {
      const covered = valueMaterial(g.value(x, 0, z)) === RUBBLE;
      if (covered) columns += 1;
      expect(g.value(x, -1, z), `${x},${z}`).toBe(recordValue(covered ? RUBBLE : EARTH, TERRAIN, SHAPE_FULL, 3));
      expect(valueMaterial(g.value(x, -2, z))).toBe(EARTH);
    }
    expect(columns).toBeGreaterThan(2);
    // More of it later finds rubble there and writes only what it adds.
    const more = hit([g], [0, 5, 0], [0, 5, 0], 15);
    for (const [x, y, z] of more.rubble.flatMap(cellsOf)) if (y < 0) expect(valueMaterial(g.value(x, y, z))).toBe(EARTH);
  });

  it('is seen on a built floor, where a thin layer would not be', () => {
    const g = new Cells().fill([-9, -1, -9], [9, -1, 9], WOOD, FLOOR).fill([-9, 0, 0], [9, 5, 0], CONCRETE, WALL);
    for (const [lo, hi] of [[[0, 2, 0], [0, 2, 0]], [[-2, 0, 0], [2, 3, 0]]] as const) {
      const out = hit([g], lo, hi, 15);
      expect(out.rubble[0]!.values.length).toBeGreaterThan(0);
      // On the floor itself; over a full cell of rubble any more of it is seen.
      const { cells, values } = out.rubble[0]!;
      for (const [i, v] of values.entries()) if (cells[3 * i + 1] === 0) expect(valueShape(v)).toBeGreaterThanOrEqual(8);
      // The layers are made of what falls, not beside it.
      expect(Math.abs(grains(out, [g]) - out.broken * SHAPE_FULL)).toBeLessThan(8);
    }
  });

  it('falls through water and a doorway, never into an object, and not where the world is not loaded', () => {
    const over = (fill: (g: Cells) => void, missing?: (x: number, y: number, z: number) => number): HitOutcome => {
      const g = new Cells(0, [0, 0, 0], 0, missing).fill([-6, -1, -6], [6, -1, 6], EARTH, TERRAIN).fill([0, 4, 0], [0, 4, 0], CONCRETE, WALL);
      fill(g);
      return hit([g], [0, 4, 0], [0, 4, 0], 15);
    };
    const lies = (out: HitOutcome): string[] => out.rubble.flatMap(cellsOf).map((c) => c.join());
    expect(lies(over((g) => g.fill([-6, 0, -6], [6, 2, 6], WATER, LIQUID)))).toContain('0,0,0');
    // A doorway one cell deep: what falls into it rolls out on either side.
    const door = lies(over((g) => g.fill([-1, 0, 0], [1, 1, 0], WATER, OPENING)));
    expect(door.length).toBeGreaterThan(0);
    for (const c of door) expect(c).not.toMatch(/^(-1|0|1),[01],0$/);
    expect(lies(over((g) => g.fill([-1, 1, -1], [1, 1, 1], WOOD, PROP)))).toEqual([]);
    expect(lies(over(() => undefined, (_x, y) => (y < 2 && y >= 0 ? NO_CELL.unloaded : 0)))).toEqual([]);
  });

  it('falls on when what it lay on breaks', () => {
    const g = new Cells().fill([-6, -6, -6], [6, -6, 6], EARTH, TERRAIN).fill([-3, 0, -3], [3, 0, 3], WOOD, FLOOR).fill([0, 1, 0], [0, 1, 0], RUBBLE, TERRAIN, 12).fill([3, 1, 0], [3, 1, 0], EARTH, TERRAIN, 12);
    const out = hit([g], [-3, 0, -3], [3, 0, 3], 15);
    expect(grains(out, [g])).toBe(12);
    g.take(...out.built, ...out.rubble);
    // Wood leaves nothing: what lies there is the heap that lay on it. Earth somebody laid there is not rubble.
    expect([g.value(0, 1, 0), g.shape(3, 1, 0)]).toEqual([0, 12]);
  });

  it('comes down on both sides of a wall, however much lower the ground lies on one, and leaves no strip on what still stands', () => {
    // A floor inside, the ground three cells under it outside; the wall's lowest course stays.
    const g = new Cells().fill([-9, -6, -9], [9, -4, 9], EARTH, TERRAIN).fill([-9, -3, 0], [9, -1, 9], WOOD, FLOOR).fill([-9, 0, 0], [9, 6, 0], CONCRETE, WALL);
    const out = hit([g], [-2, 1, 0], [2, 3, 0], 15);
    const held = (from: number, to: number): number => out.rubble.flatMap((w) => cellsOf(w).map((c, i) => (c[2] >= from && c[2] <= to ? valueShape(w.values[i]!) - Math.max(0, g.shape(...c)) : 0))).reduce((n, v) => n + v, 0);
    expect(held(1, 9)).toBeGreaterThan(out.broken * SHAPE_FULL * 0.2);
    expect(held(-9, -1)).toBeGreaterThan(out.broken * SHAPE_FULL * 0.2);
    expect(held(0, 0)).toBe(0);
  });

  it('is none when the hit says so', () => {
    expect(hit([wallOnEarth()], [0, 0, 0], [0, 0, 0], 15, false).rubble).toEqual([]);
  });
});

describe('a turned house', () => {
  /** A house of 9 × 9 cells with a floor over the world's ground, turned by 30 degrees. */
  const world = (): Cells => new Cells().fill([-30, -2, -30], [30, -1, 30], EARTH, TERRAIN);
  const house = (): Cells => new Cells(7, [2.3, 0.25, -1.7], Math.PI / 6, (x, y, z) => (Math.min(x, y, z) < -16 || Math.max(x, y, z) > 15 ? NO_CELL.outside : 0)).fill([-4, 0, -4], [4, 0, 4], WOOD, FLOOR).fill([-4, 1, 4], [4, 5, 4], CONCRETE, WALL);

  it('takes its rubble on its floor, and past it the world\'s ground does', () => {
    const [w, h] = [world(), house()];
    const out = hit([h, w], [-1, 1, 4], [1, 3, 4], 15);
    expect(out.broken).toBe(9);
    const [inside, outside] = [7, 0].map((id) => out.rubble.find((r) => r.grid === id));
    expect(inside!.values.length).toBeGreaterThan(2);
    expect(outside!.values.length).toBeGreaterThan(2);
    for (const [x, y, z] of cellsOf(inside!)) expect([x >= -4 && x <= 4, y >= 1, z <= 4]).toEqual([true, true, true]);
    // The world's rubble lies outside the house: no cell of the house holds its middle.
    for (const [x, y, z] of cellsOf(outside!)) {
      const [a, b, c] = h.toGrid(x + 0.5, y + 0.5, z + 0.5).map(Math.floor) as [number, number, number];
      expect(h.value(a, b, c)).toBeLessThanOrEqual(0);
    }
  });

  it('stands in the way of what falls beside it, however it is turned', () => {
    for (const turn of [0, 0.2, Math.PI / 6, Math.PI / 4, 1.1]) for (const along of [-3, 0, 2]) {
      // Four walls and no floor: only they keep the heap at their foot out.
      const h = new Cells(7, [2.3, 0, -1.7], turn);
      for (const [lo, hi] of [[[-4, 0, -4], [4, 5, -4]], [[-4, 0, 4], [4, 5, 4]], [[-4, 0, -4], [-4, 5, 4]], [[4, 0, -4], [4, 5, 4]]] as const) h.fill(lo, hi, WOOD, WALL);
      const [x, , z] = h.toWorld(6.2, 0, along + 0.5).map(Math.floor) as [number, number, number];
      const w = world().fill([x, 1, z], [x, 7, z], CONCRETE, WALL);
      const out = hit([w, h], [x, 1, z], [x, 7, z], 15);
      expect(grains(out, [w, h])).toBe(7 * SHAPE_FULL);
      for (const [a, b, c] of cellsOf(out.rubble[0]!)) {
        const [lx, , lz] = h.toGrid(a + 0.5, b + 0.5, c + 0.5);
        expect(Math.max(Math.abs(lx! - 0.5), Math.abs(lz! - 0.5)), `turned ${turn}, at ${along}`).toBeGreaterThan(4.5);
      }
    }
  });
});

describe('a hit told to other machines', () => {
  it('comes to the same cells, told as few numbers, the wall and its rubble apart', () => {
    const [w, h] = [new Cells().fill([-30, -9, -30], [30, -8, 30], EARTH, TERRAIN), new Cells(7, [2.3, 0.25, -1.7], Math.PI / 6).fill([-4, 1, 4], [4, 5, 4], CONCRETE, WALL)];
    const out = hit([h, w], [-2, 1, 4], [2, 4, 4], 15);
    const told = tellHit(out, [h, w]);
    expect(told).toHaveLength(2);
    const sorted = (list: readonly GridWrites[]): string[] => list.flatMap((g) => cellsOf(g).map((c, i) => `${g.grid}:${c.join()}=${g.values[i]}`)).sort();
    expect(sorted(heardCells(JSON.parse(JSON.stringify(told[0]!.cells)))!)).toEqual(sorted(out.built));
    expect(sorted(heardCells(JSON.parse(JSON.stringify(told[1]!.cells)))!)).toEqual(sorted(out.rubble));
    // The rubble lies far under the wall: a machine that has only one of them loaded waits for the other alone.
    const [wall, heap] = told.map((t) => t.region as unknown as { min: number[]; max: number[] });
    expect(heap!.max[1]!).toBeLessThan(wall!.min[1]!);
    const count = out.built.reduce((n, g) => n + g.values.length, 0);
    expect(JSON.stringify(told[0]!.cells).length).toBeLessThan(count * 8);
  });

  it('is refused when it is not one', () => {
    for (const wrong of [null, {}, [3], [[0, 1]], [[0, 2 ** 31, 0, 0, 0, 1, 1, 0]], [[0, 1.5, 0, 0, 0, 1, 1, 0]], [[0, 0, 0, 0, 0, 0, 1, 0]], [[0, 0, 0, 0, 0, 1, 1, -1]], [[0, 0, 40000, 0, 0, 1, 1, 0]]]) expect(heardCells(wrong)).toBeNull();
  });
});
