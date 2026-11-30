import { describe, expect, it } from 'vitest';
import { recordValue, SHAPE_FULL, valueShape, valueWetness, VOXEL_ROLE } from '../record';
import { FILL_OUTSIDE, liquidValue } from './level-fill';
import { FluidSettle, NO_SETTLE_SOURCES, SETTLE_CELLS_PER_TICK, type SettleSources } from './settle';

const WATER = 40;
const LAVA = 41;
const ROCK = recordValue(7, VOXEL_ROLE.terrain, SHAPE_FULL, 0);
const k = (x: number, y: number, z: number): string => `${x},${y},${z}`;

/** A world held as a map (absent: air), its base the cells as first given; `outside` cells read as not resident. */
class MapWorld {
  readonly now = new Map<string, number>();
  readonly base: Map<string, number>;
  outside: (x: number, y: number, z: number) => boolean = () => false;
  constructor(cells: Map<string, number>) {
    for (const [c, v] of cells) this.now.set(c, v);
    this.base = new Map(cells);
  }
  reader() {
    return {
      value: (x: number, y: number, z: number) => (this.outside(x, y, z) ? FILL_OUTSIDE : (this.now.get(k(x, y, z)) ?? 0)),
      base: (x: number, y: number, z: number) => (this.outside(x, y, z) ? FILL_OUTSIDE : (this.base.get(k(x, y, z)) ?? 0)),
    };
  }
  apply(w: { cells: Int32Array; values: Uint32Array }): void {
    for (let i = 0; i < w.values.length; i++) this.now.set(k(w.cells[3 * i]!, w.cells[3 * i + 1]!, w.cells[3 * i + 2]!), w.values[i]!);
  }
  volume(material: number): number {
    let n = 0;
    for (const v of this.now.values()) if ((v & 0xfff) === material && v > 0) n += valueShape(v);
    return n;
  }
}

/** A flat rock floor (y 0) with walls round [0, w) × [0, d), and a pool of `material` filling x < split to `fill` rows. */
function trough(w: number, d: number, split: number, rows: number, material = WATER): Map<string, number> {
  const m = new Map<string, number>();
  for (let x = -1; x <= w; x++) for (let z = -1; z <= d; z++) {
    m.set(k(x, 0, z), ROCK);
    const wall = x < 0 || x >= w || z < 0 || z >= d;
    for (let y = 1; y <= rows + 2; y++) {
      if (wall) m.set(k(x, y, z), ROCK);
      else if (x < split && y <= rows) m.set(k(x, y, z), liquidValue(material, SHAPE_FULL));
    }
  }
  return m;
}

function run(world: MapWorld, s: FluidSettle, ticks: number): number {
  let n = 0;
  for (; n < ticks && !s.asleep; n++) world.apply(s.tick());
  return n;
}

describe('the settle', () => {
  it('moves a wall of water into the open half and keeps every fill step', () => {
    const world = new MapWorld(trough(12, 3, 4, 2));
    const before = world.volume(WATER);
    const s = new FluidSettle(world.reader(), 5, () => 1);
    s.wakeBox({ minX: 0, maxX: 11, minY: 1, maxY: 2, minZ: 0, maxZ: 2 });
    const ticks = run(world, s, 2000);
    expect(s.asleep).toBe(true);
    expect(ticks).toBeLessThan(2000);
    expect(world.volume(WATER)).toBe(before);
    // At rest every column's surface lies within a step of every other's.
    const tops: number[] = [];
    for (let x = 0; x < 12; x++) for (let z = 0; z < 3; z++) {
      let t = 0;
      for (let y = 1; y <= 4; y++) t += valueShape(world.now.get(k(x, y, z)) ?? 0) * ((world.now.get(k(x, y, z)) ?? 0) > 0 ? 1 : 0);
      tops.push(t);
    }
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1);
    expect(s.stats.added).toBe(0);
  });

  it('gives the same cells whatever order the cells were woken in', () => {
    const a = new MapWorld(trough(10, 4, 3, 3));
    const b = new MapWorld(trough(10, 4, 3, 3));
    const sa = new FluidSettle(a.reader(), 5, () => 1);
    const sb = new FluidSettle(b.reader(), 5, () => 1);
    sa.wakeBox({ minX: 0, maxX: 9, minY: 1, maxY: 3, minZ: 0, maxZ: 3 });
    for (let x = 9; x >= 0; x--) for (let z = 3; z >= 0; z--) for (let y = 3; y >= 1; y--) if (b.now.get(k(x, y, z)) !== undefined) sb.wake(x, y, z);
    for (let t = 0; t < 40; t++) {
      a.apply(sa.tick());
      b.apply(sb.tick());
      expect([...b.now].sort()).toEqual([...a.now].sort());
    }
  });

  it('moves lava at its flow rate: less than water in the same ticks', () => {
    const spread = (material: number, rate: number): number => {
      const world = new MapWorld(trough(30, 1, 2, 2, material));
      const s = new FluidSettle(world.reader(), 5, () => rate);
      s.wakeBox({ minX: 0, maxX: 29, minY: 1, maxY: 2, minZ: 0, maxZ: 0 });
      for (let t = 0; t < 40; t++) world.apply(s.tick());
      let far = 0;
      for (let x = 0; x < 30; x++) if ((world.now.get(k(x, 1, 0)) ?? 0) > 0) far = x;
      return far;
    };
    const water = spread(WATER, 1);
    const lava = spread(LAVA, 0.05);
    expect(water).toBeGreaterThan(lava);
    expect(lava).toBeGreaterThan(1);
  });

  it('refills a source to what the world ships, and seeps a dug cell under the water table full', () => {
    const cells = trough(6, 1, 6, 2);
    const world = new MapWorld(cells);
    // A drain: the pool's floor dug to a pit under x 5 (row 0 open, rock under it and round it).
    for (let x = -1; x <= 6; x++) for (let z = -1; z <= 1; z++) {
      world.base.set(k(x, -1, z), ROCK);
      world.now.set(k(x, -1, z), ROCK);
    }
    world.now.delete(k(5, 0, 0));
    const src: SettleSources = { ...NO_SETTLE_SOURCES, bodies: [{ seed: [0, 1, 0], level: 3, material: WATER, reach: 64 }] };
    const s = new FluidSettle(world.reader(), 5, () => 1, src);
    s.wakeBox({ minX: 5, maxX: 5, minY: 0, maxY: 0, minZ: 0, maxZ: 0 });
    run(world, s, 500);
    expect(s.asleep).toBe(true);
    // Every shipped cell full again, the pit full too: the source added what went down.
    for (let x = 0; x < 6; x++) for (let y = 1; y <= 2; y++) expect(valueShape(world.now.get(k(x, y, 0))!)).toBe(SHAPE_FULL);
    expect(world.now.get(k(5, 0, 0))).toBe(liquidValue(WATER, SHAPE_FULL));
    expect(s.stats.added).toBeGreaterThan(0);

    // Ground everywhere in x 0–4 down to row -3, but (3, -1), an open cell the world ships (a dry basin under the table).
    const ground = new Map<string, number>();
    for (let x = -1; x <= 5; x++) for (let z = -1; z <= 1; z++) for (let y = -3; y <= 0; y++) if (!(x === 3 && y === -1 && z === 0)) ground.set(k(x, y, z), ROCK);
    const dry = new MapWorld(ground);
    // (1, -1) dug at run time: only the dug one seeps (full: the table's level is over its row), the basin stays dry.
    dry.now.delete(k(1, -1, 0));
    const t = new FluidSettle(dry.reader(), 5, () => 1, { ...NO_SETTLE_SOURCES, table: { level: 0.5, material: WATER } });
    t.wakeBox({ minX: 1, maxX: 3, minY: -1, maxY: -1, minZ: 0, maxZ: 0 });
    run(dry, t, 10);
    expect(dry.now.get(k(1, -1, 0))).toBe(liquidValue(WATER, SHAPE_FULL));
    expect(dry.now.get(k(3, -1, 0)) ?? 0).toBe(0);
    expect(t.asleep).toBe(true);
  });

  it('parks cells against a chunk that is not resident and wakes them when it arrives', () => {
    const world = new MapWorld(trough(12, 1, 4, 1));
    world.outside = (x) => x >= 8;
    const s = new FluidSettle(world.reader(), 3, () => 1);
    s.wakeBox({ minX: 0, maxX: 7, minY: 1, maxY: 1, minZ: 0, maxZ: 0 });
    run(world, s, 500);
    expect(s.asleep).toBe(true);
    expect(s.parkedCount).toBeGreaterThan(0);
    world.outside = () => false;
    s.resident(1, 0, 0);
    expect(s.activeCount).toBeGreaterThan(0);
    run(world, s, 500);
    expect((world.now.get(k(10, 1, 0)) ?? 0) > 0).toBe(true);
  });

  it('wets the bank beside a surface it writes, never drier', () => {
    const world = new MapWorld(trough(6, 1, 2, 1));
    const s = new FluidSettle(world.reader(), 5, () => 1);
    s.wakeBox({ minX: 0, maxX: 5, minY: 1, maxY: 1, minZ: 0, maxZ: 0 });
    run(world, s, 200);
    // The wall cells over the surface (row 1, its waterline in the row) took the bank's wetness.
    expect(valueWetness(world.now.get(k(0, 1, -1))!)).toBeGreaterThan(0);
    expect(s.stats.banks).toBeGreaterThan(0);
  });

  it('moves at most its cells a tick and carries the rest in order', () => {
    const world = new MapWorld(trough(120, 120, 60, 2));
    const s = new FluidSettle(world.reader(), 5, () => 1);
    s.wakeBox({ minX: 0, maxX: 119, minY: 1, maxY: 2, minZ: 0, maxZ: 119 });
    run(world, s, 50);
    expect(s.stats.movedMax).toBeLessThanOrEqual(SETTLE_CELLS_PER_TICK);
    expect(s.stats.carried).toBeGreaterThan(0);
  });
});
