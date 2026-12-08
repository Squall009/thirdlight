/**
 * A fog body's writer on made worlds, written a chunk at a time as the
 * backend writes it: the cells inside the box at the density the fade
 * gives, everything that is not open left as it was, a box wider than 200 m,
 * a move and a resize, a ground edit inside the box, two bodies over one
 * cell, a deletion, a structure's wall over a cell, a clip (a structure
 * grid's box) and which cells are a body's own.
 */
import { describe, expect, it } from 'vitest';
import { MATERIAL_AIR, recordValue, SHAPE_FULL, valueMaterial, valueRole, valueShape, VOXEL_ROLE } from '../record';
import { isGasRole } from '../role-traits';
import type { CellBox } from '../stroke';
import { FILL_OUTSIDE, type FillWorld } from '../water/level-fill';
import { valueNoise01 } from '@thirdlight/shared';
import { FOG_PATCH_SEED, fogBodySpec, fogCellBox, fogChunks, fogChunkWrites, fogDensityAt, fogOwnsCell, fogPatchWeight, fogRegions, type FogBodySpec } from './body';

const M = 0.5;
const SHIFT = 5;
const MIST = 50;
const SMOKE = 51;
const ROCK = recordValue(7, VOXEL_ROLE.terrain, SHAPE_FULL, 0);
const WALL = recordValue(8, VOXEL_ROLE.wall, SHAPE_FULL, 0);
const OPENING = recordValue(8, VOXEL_ROLE.opening, 0, 0);
const WATER = recordValue(40, VOXEL_ROLE.liquid, SHAPE_FULL, 0);
const gas = (m: number, d: number): number => recordValue(m, VOXEL_ROLE.gas, d, 0);

/** Ground under row 0 (rock), a hollow of `hollow` cells deep in a square, air over it; cells set by hand on top; outside |x|, |z| ≥ `edge` cells is outside the world. */
class MadeWorld implements FillWorld {
  readonly set = new Map<string, number>();
  stopped = new Set<string>();
  constructor(private readonly edge = 64, private readonly hollow: CellBox | null = null) {}
  ground(x: number, y: number, z: number): number {
    const h = this.hollow;
    const inHollow = h !== null && x >= h.minX && x <= h.maxX && z >= h.minZ && z <= h.maxZ && y >= h.minY;
    return y < 0 && !inHollow ? ROCK : 0;
  }
  value(x: number, y: number, z: number): number {
    if (Math.abs(x) >= this.edge || Math.abs(z) >= this.edge) return FILL_OUTSIDE;
    return this.set.get(`${x},${y},${z}`) ?? this.ground(x, y, z);
  }
  stops(x: number, y: number, z: number): boolean {
    return this.stopped.has(`${x},${y},${z}`);
  }
  put(x: number, y: number, z: number, v: number): void {
    this.set.set(`${x},${y},${z}`, v);
  }
  /** A rewrite as the backend makes it: a chunk's writes made before the next chunk is read. Returns the cells written. */
  run(regions: readonly CellBox[], bodies: readonly FogBodySpec[], gone: readonly FogBodySpec[] = []): number {
    let n = 0;
    for (const c of fogChunks(regions, SHIFT)) {
      const w = fogChunkWrites(c, SHIFT, regions, bodies, gone, this);
      for (let i = 0; i < w.values.length; i++) this.put(w.cells[3 * i]!, w.cells[3 * i + 1]!, w.cells[3 * i + 2]!, w.values[i]!);
      n += w.values.length;
    }
    return n;
  }
  /** The same rewrite with the chunks taken in the opposite order. */
  runBackwards(regions: readonly CellBox[], bodies: readonly FogBodySpec[]): void {
    for (const c of fogChunks(regions, SHIFT).reverse()) {
      const w = fogChunkWrites(c, SHIFT, regions, bodies, [], this);
      for (let i = 0; i < w.values.length; i++) this.put(w.cells[3 * i]!, w.cells[3 * i + 1]!, w.cells[3 * i + 2]!, w.values[i]!);
    }
  }
    /** Every cell set to a value other than the ground's, as a sorted list. */
  snapshot(): string[] {
    return [...this.set].filter(([k, v]) => {
      const [x, y, z] = k.split(',').map(Number) as [number, number, number];
      return v !== this.ground(x, y, z);
    }).map(([k, v]) => `${k}=${v}`).sort();
  }
}

/** A body written whole (as a command writes a new one). */
const make = (w: MadeWorld, b: FogBodySpec, all: readonly FogBodySpec[] = [b]): number => w.run(fogRegions([b], all, []), all);

describe('a fog body', () => {
  it('fills the open cells of its box over a hollow and open ground, at the density the fade gives, and nothing else', () => {
    // A 4 x 4 m hollow 2 m deep in the middle of an 8 x 3 x 8 m box standing on the hollow's floor (y = -2 m).
    const hollow: CellBox = { minX: -4, maxX: 3, minY: -4, maxY: -1, minZ: -4, maxZ: 3 };
    const w = new MadeWorld(64, hollow);
    // In the hollow: a wall block, an opening, water, another gas, and thin fog of the body's own gas.
    w.put(-4, -4, -4, WALL);
    w.put(-3, -4, -4, OPENING);
    w.put(-2, -4, -4, WATER);
    w.put(-1, -4, -4, gas(SMOKE, 4));
    w.put(0, -4, -4, gas(MIST, 2));
    const b = fogBodySpec([0, -2, 0], [8, 3, 8], MIST, 10, 1, M);
    expect(fogCellBox(b)).toEqual({ minX: -8, maxX: 7, minY: -4, maxY: 1, minZ: -8, maxZ: 7 });
    const before = new Map([...w.set]);
    make(w, b);
    for (const [k, v] of before) if (k !== '0,-4,-4') expect(w.set.get(k), k).toBe(v);
    let filled = 0;
    for (let x = -10; x <= 9; x++) {
      for (let z = -10; z <= 9; z++) {
        for (let y = -6; y <= 3; y++) {
          const v = w.value(x, y, z);
          const was = before.get(`${x},${y},${z}`) ?? w.ground(x, y, z);
          const inside = x >= -8 && x <= 7 && y >= -4 && y <= 1 && z >= -8 && z <= 7;
          if (!inside || (was !== 0 && valueMaterial(was) !== MIST)) {
            expect(v, `${x},${y},${z}`).toBe(was);
            continue;
          }
          // The fade: metres from the cell's middle to the nearest side or the top, over 1 m.
          const d = Math.min((x + 0.5) * M + 4, 4 - (x + 0.5) * M, (z + 0.5) * M + 4, 4 - (z + 0.5) * M, 1 - (y + 0.5) * M);
          const want = Math.round(10 * Math.min(1, d / 1));
          if (want === 0) expect(v).toBe(0);
          else {
            expect(isGasRole(valueRole(v)) && valueMaterial(v) === MIST, `${x},${y},${z}`).toBe(true);
            expect(valueShape(v), `${x},${y},${z}`).toBe(want);
            filled++;
          }
        }
      }
    }
    // The hollow's floor in the middle is full: the bottom is not faded.
    expect(valueShape(w.value(0, -4, 0))).toBe(10);
    // The top row's cells are thin (a quarter metre under the top), the rim's too.
    expect(valueShape(w.value(0, 1, 0))).toBe(3);
    expect(valueShape(w.value(-8, 0, 0))).toBe(3);
    // The thin fog of its own gas in the hollow is the body's now.
    expect(valueShape(w.value(0, -4, -4))).toBe(Math.round(10 * Math.min(1, (0.5 * 0.5 + 2) / 1)));
    // Ground under the open ground round the hollow holds none.
    expect(w.value(-8, -1, -8)).toBe(ROCK);
    expect(filled).toBeGreaterThan(16 * 16 * 2);
    // Written again over itself: nothing changes.
    expect(make(w, b)).toBe(0);
  });

  it('is a hard box with no fade', () => {
    const w = new MadeWorld();
    const b = fogBodySpec([0, 0, 0], [2, 1, 2], MIST, 7, 0, M);
    expect(make(w, b)).toBe(4 * 2 * 4);
    for (let x = -2; x <= 1; x++) for (let z = -2; z <= 1; z++) for (let y = 0; y <= 1; y++) expect(w.value(x, y, z)).toBe(gas(MIST, 7));
    expect(w.value(2, 0, 0)).toBe(0);
    expect(w.value(0, 2, 0)).toBe(0);
  });

  it('writes a box wider than 200 m, a chunk at a time', () => {
    const w = new MadeWorld(1000);
    const b = fogBodySpec([3, 0, -7], [240, 2, 210], MIST, 6, 1, M);
    const cells = make(w, b);
    // 480 x 420 columns, four rows; the fade thins the rim and the top row.
    const box = fogCellBox(b)!;
    expect(box.maxX - box.minX + 1).toBe(480);
    expect(box.maxZ - box.minZ + 1).toBe(420);
    expect(fogChunks([box], SHIFT).length).toBe(16 * 14);
    let want = 0;
    for (let x = box.minX; x <= box.maxX; x++) for (let z = box.minZ; z <= box.maxZ; z++) for (let y = 0; y <= 3; y++) if (fogDensityAt(b, x, y, z) > 0) want++;
    expect(cells).toBe(want);
    expect(cells).toBeGreaterThan(780_000);
    // Inside: full under the top's fade; the top row a quarter metre under the top; the far rim as the near one.
    expect(w.value(6, 0, -14)).toBe(gas(MIST, 6));
    expect(w.value(6, 3, -14)).toBe(gas(MIST, 2));
    expect(w.value(box.maxX, 0, -14)).toBe(gas(MIST, 2));
    expect(w.value(box.maxX + 1, 0, -14)).toBe(0);
  });

  it('moves and resizes: its old cells go, the new are written, another gas stays', () => {
    const w = new MadeWorld();
    const a = fogBodySpec([0, 0, 0], [4, 1, 4], MIST, 8, 0, M);
    make(w, a);
    w.put(-1, 0, -1, gas(SMOKE, 5));
    const moved = fogBodySpec([10, 0, 0], [6, 1.5, 2], MIST, 8, 0, M);
    w.run(fogRegions([a, moved], [moved], []), [moved], [a]);
    for (let x = -4; x <= 3; x++) for (let z = -4; z <= 3; z++) for (let y = 0; y <= 1; y++) expect(w.value(x, y, z), `${x},${y},${z}`).toBe(x === -1 && y === 0 && z === -1 ? gas(SMOKE, 5) : 0);
    const nb = fogCellBox(moved)!;
    for (let x = nb.minX; x <= nb.maxX; x++) for (let z = nb.minZ; z <= nb.maxZ; z++) for (let y = nb.minY; y <= nb.maxY; y++) expect(w.value(x, y, z)).toBe(gas(MIST, 8));
    expect(nb).toEqual({ minX: 14, maxX: 25, minY: 0, maxY: 2, minZ: -2, maxZ: 1 });
  });

  it('follows a ground edit at its box: raised ground kept with no gas in it, a pit under its bottom left open', () => {
    const w = new MadeWorld();
    const b = fogBodySpec([0, 0, 0], [8, 2, 8], MIST, 12, 1, M);
    make(w, b);
    // A dig of a 1 x 1 m pit two cells deep, and ground raised 1 m over the gas beside it (written over the gas).
    for (const [x, z] of [[0, 0], [0, 1], [1, 0], [1, 1]] as const) for (const y of [-1, -2]) w.put(x, y, z, 0);
    for (const [x, z] of [[-3, -3], [-3, -2]] as const) for (const y of [0, 1]) w.put(x, y, z, ROCK);
    const edit: CellBox = { minX: -3, maxX: 1, minY: -2, maxY: 1, minZ: -3, maxZ: 1 };
    w.run(fogRegions([], [b], [edit]), [b]);
    expect(fogDensityAt(b, 0, -1, 0)).toBe(-1);
    // The box stands on y = 0: the pit is under its bottom, so only rows inside the box are filled.
    for (const [x, z] of [[0, 0], [1, 1]] as const) for (const y of [-1, -2]) expect(w.value(x, y, z)).toBe(0);
    for (const [x, z] of [[-3, -3], [-3, -2]] as const) for (const y of [0, 1]) expect(w.value(x, y, z)).toBe(ROCK);
  });

  it('fills a pit dug inside its box', () => {
    const w = new MadeWorld();
    const b = fogBodySpec([0, -2, 0], [8, 4, 8], MIST, 12, 1, M);
    make(w, b);
    expect(w.value(0, -2, 0)).toBe(ROCK);
    for (const y of [-1, -2, -3]) w.put(0, y, 0, 0);
    w.run(fogRegions([], [b], [{ minX: 0, maxX: 0, minY: -3, maxY: -1, minZ: 0, maxZ: 0 }]), [b]);
    for (const y of [-1, -2, -3]) expect(w.value(0, y, 0)).toBe(gas(MIST, 12));
  });

  it('two bodies over a cell: the denser wins, never a sum', () => {
    const w = new MadeWorld();
    const a = fogBodySpec([0, 0, 0], [4, 1, 4], MIST, 6, 0, M);
    const b = fogBodySpec([2, 0, 0], [4, 1, 4], SMOKE, 9, 0, M);
    const c = fogBodySpec([-2, 0, 0], [4, 1, 4], MIST, 3, 0, M);
    const all = [a, b, c];
    w.run(fogRegions(all, all, []), all);
    expect(w.value(1, 0, 0)).toBe(gas(SMOKE, 9));
    expect(w.value(-1, 0, 0)).toBe(gas(MIST, 6));
    expect(w.value(-5, 0, 0)).toBe(gas(MIST, 3));
    expect(w.value(5, 0, 0)).toBe(gas(SMOKE, 9));
    // The smoke body goes: its cells over the mist take the mist again.
    w.run(fogRegions([b], [a, c], []), [a, c], [b]);
    expect(w.value(1, 0, 0)).toBe(gas(MIST, 6));
    expect(w.value(5, 0, 0)).toBe(0);
  });

  it('deleted, its gas goes and the world is as before it', () => {
    const w = new MadeWorld(64, { minX: -2, maxX: 1, minY: -2, maxY: -1, minZ: -2, maxZ: 1 });
    w.put(3, 0, 3, gas(SMOKE, 4));
    const first = w.snapshot();
    const b = fogBodySpec([0, -1, 0], [6, 2, 6], MIST, 9, 1.5, M);
    make(w, b);
    expect(w.snapshot()).not.toEqual(first);
    w.run(fogRegions([b], [], []), [], [b]);
    expect(w.snapshot()).toEqual(first);
    expect(valueMaterial(w.value(0, -1, 0))).toBe(MATERIAL_AIR);
  });

  it('leaves a cell a structure stops, and cells outside the world', () => {
    const w = new MadeWorld(4);
    w.stopped.add('0,0,0');
    const b = fogBodySpec([0, 0, 0], [8, 1, 8], MIST, 5, 0, M);
    const n = make(w, b);
    expect(w.value(0, 0, 0)).toBe(0);
    expect(w.value(1, 0, 0)).toBe(gas(MIST, 5));
    // 7 x 7 columns inside the world's edge, two rows, less the stopped cell.
    expect(n).toBe(7 * 7 * 2 - 1);
  });
  it('with patchiness 0 writes exactly the even fill (the same cells and bytes as a body without patches)', () => {
    const plain = new MadeWorld(1000);
    const zero = new MadeWorld(1000);
    const even = fogBodySpec([0.25, -1, 3], [40, 6, 34], MIST, 11, 2, M);
    const patched = fogBodySpec([0.25, -1, 3], [40, 6, 34], MIST, 11, 2, M, { patchiness: 0, metres: 3 });
    expect(make(plain, even)).toBe(make(zero, patched));
    expect(zero.snapshot()).toEqual(plain.snapshot());
    // Every cell at round(density × the fade's share), the rule before patches.
    const box = fogCellBox(even)!;
    for (let x = box.minX; x <= box.maxX; x++) {
      for (let z = box.minZ; z <= box.maxZ; z++) {
        for (let y = Math.max(0, box.minY); y <= box.maxY; y++) {
          const cx = x + 0.5;
          const cy = y + 0.5;
          const cz = z + 0.5;
          const d = Math.min(cx - even.minX, even.maxX - cx, cz - even.minZ, even.maxZ - cz, even.maxY - cy);
          const want = Math.round(11 * Math.min(1, d / even.fade));
          expect(zero.value(x, y, z)).toBe(want > 0 ? gas(MIST, want) : 0);
        }
      }
    }
  });

  it('with patchiness p clears about a share p of a wide body\'s ground: a cleared column holds no gas at any height, thin columns are lower and thinner', () => {
    const shares: string[] = [];
    for (const p of [0.3, 0.6, 0.9]) {
      // A 64 x 5 x 64 m body of 4 m patches: 16 patches across.
      const b = fogBodySpec([0, 0, 0], [64, 5, 64], MIST, 12, 1, M, { patchiness: p, metres: 4 });
      const box = fogCellBox(b)!;
      let clear = 0;
      let cols = 0;
      let lowFull = 0;
      let lowThin = 0;
      let full = 0;
      let thin = 0;
      for (let x = box.minX; x <= box.maxX; x++) {
        for (let z = box.minZ; z <= box.maxZ; z++) {
          cols++;
          const w = fogPatchWeight(b, x, z);
          let top = -1;
          let peak = 0;
          for (let y = box.minY; y <= box.maxY; y++) {
            const d = fogDensityAt(b, x, y, z);
            if (d > 0) top = y;
            peak = Math.max(peak, d);
          }
          if (w === 0) {
            // A cleared column: no gas at any height.
            expect(top, `${x},${z}`).toBe(-1);
            clear++;
          } else if (w === 1) {
            full++;
            lowFull += top;
            // Away from the sides' fade a full column reaches the body's density.
            const inner = Math.min(x + 0.5 - b.minX, b.maxX - x - 0.5, z + 0.5 - b.minZ, b.maxZ - z - 0.5) >= b.fade;
            if (inner) expect(peak).toBe(12);
          } else if (w < 0.5) {
            thin++;
            lowThin += top;
            expect(peak).toBeLessThanOrEqual(Math.round(12 * w));
          }
        }
      }
      const share = clear / cols;
      shares.push(`${p}: ${share.toFixed(3)}`);
      expect(Math.abs(share - p), `p ${p} cleared ${share}`).toBeLessThan(0.06);
      // A thin column's top stands lower than a full one's.
      if (thin > 0 && full > 0) expect(lowThin / thin).toBeLessThan(lowFull / full - 2);
    }
    console.log(`fog patches, cleared share of a 64 m body at 4 m patches: ${shares.join(', ')}`);
  });

  it('with patchiness: a column\'s top is lowered to T = minY + h × (0.4 + 0.6 w), the fade measured to T, each cell round(density × fade × w)', () => {
    const w = new MadeWorld(1000);
    const b = fogBodySpec([0, 0, 0], [40, 6, 40], MIST, 13, 1.5, M, { patchiness: 0.5, metres: 6 });
    make(w, b);
    const box = fogCellBox(b)!;
    let soft = 0;
    for (let x = box.minX; x <= box.maxX; x++) {
      for (let z = box.minZ; z <= box.maxZ; z++) {
        const n = valueNoise01((x + 0.5) / (6 / M), (z + 0.5) / (6 / M), FOG_PATCH_SEED);
        const t = Math.min(1, Math.max(0, (n - 0.02) / 0.96));
        const u = t * t * (3 - 2 * t);
        const wt = Math.min(1, Math.max(0, (u - 0.5) / 0.25));
        expect(fogPatchWeight(b, x, z)).toBeCloseTo(wt, 12);
        if (wt > 0 && wt < 1) soft++;
        const top = b.minY + (b.maxY - b.minY) * (0.4 + 0.6 * wt);
        for (let y = box.minY; y <= box.maxY; y++) {
          const cx = x + 0.5;
          const cy = y + 0.5;
          const cz = z + 0.5;
          const d = Math.min(cx - b.minX, b.maxX - cx, cz - b.minZ, b.maxZ - cz, top - cy);
          const want = wt === 0 || cy >= top ? 0 : Math.round(13 * Math.min(1, d / b.fade) * wt);
          expect(w.value(x, y, z), `${x},${y},${z}`).toBe(want > 0 ? gas(MIST, want) : 0);
        }
      }
    }
    expect(soft).toBeGreaterThan(0);
  });

  it('two bodies side by side agree on the pattern: together they write what one body over both boxes writes', () => {
    const patches = { patchiness: 0.7, metres: 5 };
    const one = new MadeWorld(1000);
    make(one, fogBodySpec([0, 0, 0], [40, 3, 20], MIST, 12, 0, M, patches));
    const two = new MadeWorld(1000);
    const left = fogBodySpec([-10, 0, 0], [20, 3, 20], MIST, 12, 0, M, patches);
    const right = fogBodySpec([10, 0, 0], [20, 3, 20], MIST, 12, 0, M, patches);
    make(two, left, [left, right]);
    make(two, right, [left, right]);
    expect(two.snapshot()).toEqual(one.snapshot());
  });

  it('writes the same patches whatever order its chunks are taken in', () => {
    const b = fogBodySpec([3, -1, -7], [70, 5, 45], MIST, 13, 1.5, M, { patchiness: 0.6, metres: 9 });
    const forwards = new MadeWorld(1000);
    make(forwards, b);
    const backwards = new MadeWorld(1000);
    backwards.runBackwards(fogRegions([b], [b], []), [b]);
    expect(fogChunks(fogRegions([b], [b], []), SHIFT).length).toBeGreaterThan(4);
    expect(backwards.snapshot()).toEqual(forwards.snapshot());
  });

  it('clipped to a grid\'s box writes only the cells inside it, its fade still measured to its own box', () => {
    const w = new MadeWorld();
    const whole = fogBodySpec([0, 0, 0], [4, 2, 4], MIST, 8, 1, M);
    const clip: CellBox = { minX: -4, maxX: 1, minY: 0, maxY: 2, minZ: -3, maxZ: 3 };
    const b: FogBodySpec = { ...whole, clip };
    expect(fogCellBox(b)).toEqual({ minX: -4, maxX: 1, minY: 0, maxY: 2, minZ: -3, maxZ: 3 });
    const n = make(w, b);
    let inside = 0;
    for (let x = -5; x <= 4; x++) for (let z = -5; z <= 4; z++) for (let y = 0; y <= 4; y++) {
      const d = fogDensityAt(whole, x, y, z);
      const inClip = x >= clip.minX && x <= clip.maxX && y >= clip.minY && y <= clip.maxY && z >= clip.minZ && z <= clip.maxZ;
      expect(w.value(x, y, z), `${x},${y},${z}`).toBe(inClip && d > 0 ? gas(MIST, d) : 0);
      if (inClip && d > 0) inside++;
    }
    expect(n).toBe(inside);
    expect(inside).toBeGreaterThan(0);
  });

  it('owns its gas inside its box alone: another gas, another place or another kind of cell is not its', () => {
    const b = fogBodySpec([0, 0, 0], [2, 1, 2], MIST, 7, 0, M);
    expect(fogOwnsCell([b], 0, 0, 0, gas(MIST, 3))).toBe(true);
    expect(fogOwnsCell([b], 0, 0, 0, gas(SMOKE, 3))).toBe(false);
    expect(fogOwnsCell([b], 5, 0, 0, gas(MIST, 3))).toBe(false);
    expect(fogOwnsCell([b], 0, 0, 0, WALL)).toBe(false);
    expect(fogOwnsCell([b], 0, 0, 0, 0)).toBe(false);
    expect(fogOwnsCell([{ ...b, clip: { minX: 1, maxX: 4, minY: 0, maxY: 4, minZ: -4, maxZ: 4 } }], 0, 0, 0, gas(MIST, 3))).toBe(false);
  });
});
