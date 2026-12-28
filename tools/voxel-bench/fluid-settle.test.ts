/**
 * The run-time settle on real worlds through the real streamer and the simulation thread's world host (real
 * `worker_threads` workers derive what it writes): a channel dug off one of the town's ponds fills to the pond's level
 * and the pond drops by what it moved; a source refills; a slow liquid moves less than water in the same ticks; two
 * runs (two load orders) give the same cells; a save taken mid-settle and restored settles to the same cells; the
 * tick's cell bound holds; a world at rest stays as it is; a cave opened to the sea fills to its level; a cell dug
 * under the water table fills while a dry basin the world ships stays dry. Counts, never times.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { VoxelWorldHost, type VoxelHostEvents } from '@thirdlight/runtime';
import {
  chunkGrid,
  courseIndex,
  courseSegments,
  createWorldStore,
  regionFilesColumns,
  isLiquidRole,
  SETTLE_SPANS_PER_TICK,
  SETTLE_STEP_UNITS,
  SETTLE_TICK_HZ,
  SHAPE_FULL,
  valueOf,
  valueRole,
  valueShape,
  VOXEL_ROLE,
  VOXEL_SIZE_M,
  WorkerPool,
  type PaletteStore,
  type SettleBody,
  type VoxelRecord,
  type VoxelStreamer,
  withWetness,
} from '@thirdlight/voxel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RegionSet } from './regions';
import { putVoxel } from './scenes';
import { bundleWorker, DiskRegions, nodePoolWorker, REPO, TEST_WORLD_ID } from './stream-node';
import { townWorld } from './town';
import { loadAreaCached } from './world-cache';
import { MAT } from './world-kit';

const grid = chunkGrid(32);
const m = VOXEL_SIZE_M;
const C = VOXEL_ROLE;
const R: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
const isWater = (v: number): boolean => v > 0 && (v & 0xfff) === MAT.water && isLiquidRole(valueRole(v));

let workerFile = '';
const dirs: string[] = [];

beforeAll(async () => {
  workerFile = await bundleWorker('stream-worker-node', join(REPO, 'dist', 'voxel-bench', `stream-worker-settle-${process.pid}.mjs`));
}, 120_000);

afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  rmSync(workerFile, { force: true });
});

/** A store's region files on disk (a folder of the test's). */
function onDisk(store: PaletteStore): string {
  mkdirSync(join(REPO, 'dist', 'voxel-bench'), { recursive: true });
  const dir = mkdtempSync(join(REPO, 'dist', 'voxel-bench', 'fluid-settle-'));
  dirs.push(dir);
  const set = new RegionSet(store, 'stacked', 512, TEST_WORLD_ID);
  for (const [name, b] of set.allFiles()) writeFileSync(join(dir, name), b);
  return dir;
}

interface Opened {
  readonly host: VoxelWorldHost;
  readonly s: VoxelStreamer;
  readonly saves: Uint8Array[];
  step: number;
  close(): Promise<void>;
}

/** A world host over a folder, every chunk of `box` (cells) resident; `path`: the foci it streams from first (a load order). */
async function open(dir: string, box: readonly [number, number, number, number, number, number], extra: Record<string, unknown> = {}, path: readonly (readonly [number, number, number])[] = []): Promise<Opened> {
  const disk = new DiskRegions(dir);
  let streamer = null as VoxelStreamer | null;
  const saves: Uint8Array[] = [];
  const events: VoxelHostEvents = { changed: () => undefined, answered: () => undefined, nextWait: () => 0, saved: (a) => a.bytes !== null && saves.push(a.bytes), nextSave: () => 0, mismatch: () => undefined, pathAnswered: () => undefined, reachAnswered: () => undefined, nextQuery: () => 0, warn: (msg) => console.warn(msg) };
  const pool = new WorkerPool({ size: 2, create: () => nodePoolWorker(workerFile), timeoutMs: 60_000, maxQueued: 1024 });
  let edit = 0;
  const host = new VoxelWorldHost({ world: 'w', ring: { loadRadius: 48, loadHeight: 24 }, collision: { radius: 8, height: 8 }, ...extra } as never, null, { open: async () => ({ grid, worldId: TEST_WORLD_ID, source: disk.source(grid, 'stacked', 512), columns: regionFilesColumns(grid, 'stacked', 512, readdirSync(dir)), pool, present: (st) => (streamer = st) }) }, undefined, events, () => ++edit);
  const mid: [number, number, number] = [((box[0] + box[3]) / 2) * m, ((box[1] + box[4]) / 2) * m, ((box[2] + box[5]) / 2) * m];
  const sh = grid.shift;
  const all = (s: VoxelStreamer): boolean => {
    for (let cx = box[0] >> sh; cx <= box[3] >> sh; cx++) for (let cy = box[1] >> sh; cy <= box[4] >> sh; cy++) for (let cz = box[2] >> sh; cz <= box[5] >> sh; cz++) if (!s.isResident(cx, cy, cz)) return false;
    return true;
  };
  for (const p of [...path, mid]) {
    for (let i = 0; i < 400; i++) {
      host.step({ stream: [[p[0], p[1], p[2]]], collide: [] });
      if (streamer !== null) await streamer.settle();
      else await new Promise((d) => setTimeout(d, 5));
      if (streamer !== null && (p !== mid ? i > 3 : all(streamer))) break;
    }
  }
  expect(streamer).not.toBeNull();
  expect(all(streamer!)).toBe(true);
  return {
    host,
    s: streamer!,
    saves,
    step: 0,
    close: async () => {
      host.dispose();
      await disk.close();
    },
  };
}

/** Settle ticks until it sleeps (or `max`): the ticks run. */
function settle(o: Opened, max: number): number {
  let n = 0;
  for (; n < max; n++) {
    const st = o.host.settleState!;
    if (n > 0 && st.active === 0) break;
    o.host.settleStep(++o.step, SETTLE_TICK_HZ);
  }
  return n;
}

/**
 * Every cell of a box as the host reads it now ("x,y,z=value" where not air); `dry`: without wetness (what a save keeps
 * by default: the banks the settle wets are not saved unless the game saves wetness).
 */
function cellsOf(s: VoxelStreamer, b: readonly [number, number, number, number, number, number], dry = false): string[] {
  const out: string[] = [];
  for (let x = b[0]; x <= b[3]; x++) for (let y = b[1]; y <= b[4]; y++) for (let z = b[2]; z <= b[5]; z++) {
    const v = dry ? withWetness(valueOf(s.voxelAt(x, y, z, R)), 0) : valueOf(s.voxelAt(x, y, z, R));
    if (v !== 0) out.push(`${x},${y},${z}=${v}`);
  }
  return out;
}

/** Water's fill steps in a box. */
function volume(read: (x: number, y: number, z: number) => number, b: readonly [number, number, number, number, number, number]): number {
  let n = 0;
  for (let x = b[0]; x <= b[3]; x++) for (let y = b[1]; y <= b[4]; y++) for (let z = b[2]; z <= b[5]; z++) {
    const v = read(x, y, z);
    if (isWater(v)) n += valueShape(v);
  }
  return n;
}

/** A column's water surface in steps from row 0 (null: no water in rows lo … hi). */
function surface(read: (x: number, y: number, z: number) => number, x: number, z: number, lo: number, hi: number): number | null {
  for (let y = hi; y >= lo; y--) {
    const v = read(x, y, z);
    if (isWater(v)) return y * SHAPE_FULL + valueShape(v);
  }
  return null;
}

/**
 * The town's pond the test breaches and where: the largest pond (its cells joined side by side in its top row), its
 * top row, and a trench `LEN` cells long dug out from a shore cell where the ground stands to the top row on both
 * sides of the trench and at its end, its floor a row under the top row.
 */
const LEN = 10;
interface Pond {
  readonly top: number;
  readonly cells: readonly (readonly [number, number])[];
  readonly trench: readonly [number, number, number, number, number, number];
  readonly box: readonly [number, number, number, number, number, number];
  readonly seed: readonly [number, number, number];
}

function townPond(store: PaletteStore): Pond {
  const read = (x: number, y: number, z: number): number => valueOf(store.voxelAt(x, y, z, R));
  const tops = new Map<string, number>();
  for (let x = 0; x < 256; x++) for (let z = 0; z < 256; z++) {
    for (let y = 80; y >= -8; y--) {
      const v = read(x, y, z);
      if (v === 0) continue;
      if (isWater(v)) tops.set(`${x},${z}`, y);
      break;
    }
  }
  const seen = new Set<string>();
  let best: [number, number][] = [];
  for (const k of tops.keys()) {
    if (seen.has(k)) continue;
    const comp: [number, number][] = [];
    const q = [k];
    seen.add(k);
    while (q.length > 0) {
      const c = q.pop()!;
      const [x, z] = c.split(',').map(Number) as [number, number];
      comp.push([x, z]);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const n = `${x + dx},${z + dz}`;
        if (tops.has(n) && !seen.has(n) && tops.get(n) === tops.get(c)) (seen.add(n), q.push(n));
      }
    }
    if (comp.length > best.length) best = comp;
  }
  const top = tops.get(`${best[0]![0]},${best[0]![1]}`)!;
  const ground = (x: number, y: number, z: number): boolean => {
    const v = read(x, y, z);
    return v !== 0 && !isWater(v) && !isLiquidRole(valueRole(v)) && (v & 0xfff) !== 0;
  };
  const inPond = new Set(best.map(([x, z]) => `${x},${z}`));
  for (const [x, z] of best) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      if (inPond.has(`${x + dx},${z + dz}`)) continue;
      let ok = true;
      for (let i = 1; i <= LEN + 1 && ok; i++) {
        const tx = x + dx * i;
        const tz = z + dz * i;
        for (let y = top - 1; y <= top && ok; y++) {
          ok &&= ground(tx, y, tz) && ground(tx + dz, y, tz + dx) && ground(tx - dz, y, tz - dx);
        }
      }
      if (!ok) continue;
      const xs = [x + dx, x + dx * LEN];
      const zs = [z + dz, z + dz * LEN];
      const trench = [Math.min(...xs), top - 1, Math.min(...zs), Math.max(...xs), top + 3, Math.max(...zs)] as const;
      const px = best.map((c) => c[0]);
      const pz = best.map((c) => c[1]);
      const box = [Math.min(...px, trench[0]) - 2, top - 12, Math.min(...pz, trench[2]) - 2, Math.max(...px, trench[3]) + 2, top + 4, Math.max(...pz, trench[5]) + 2] as const;
      return { top, cells: best, trench, box, seed: [x, top, z] };
    }
  }
  throw new Error('no shore of the largest pond has ground to dig a trench in');
}

const dig = (o: Opened, t: Pond['trench']): void => {
  const r = o.host.api.dig({ min: [t[0] * m, t[1] * m, t[2] * m], max: [(t[3] + 1) * m - 1e-3, (t[4] + 1) * m - 1e-3, (t[5] + 1) * m - 1e-3] });
  expect(r.ok).toBe(true);
};

describe('the settle on the town', () => {
  let store: PaletteStore;
  let dir = '';
  let pond: Pond;

  beforeAll(() => {
    store = createWorldStore(grid);
    loadAreaCached(townWorld({ footprint: 256 }).grids[0]!, store, 0, 0, 256, 256);
    pond = townPond(store);
    dir = onDisk(store);
  }, 120_000);

  it('leaves a world at rest as it is: no cell moves in 200 ticks with no edit', { timeout: 120_000 }, async () => {
    const o = await open(dir, pond.box);
    try {
      const before = cellsOf(o.s, pond.box);
      for (let i = 0; i < 200; i++) o.host.settleStep(++o.step, SETTLE_TICK_HZ);
      expect(o.s.overlay.changedCells).toBe(0);
      expect(o.host.settleState!.moved).toBe(0);
      expect(cellsOf(o.s, pond.box)).toEqual(before);
    } finally {
      await o.close();
    }
  });

  it('fills a channel dug off a pond to the pond\'s level, the pond lower by what moved, every step kept, the bound held', { timeout: 180_000 }, async () => {
    const o = await open(dir, pond.box);
    try {
      const read = (x: number, y: number, z: number): number => valueOf(o.s.voxelAt(x, y, z, R));
      const total = volume(read, pond.box);
      const pondBefore = pond.cells.reduce((n, [x, z]) => n + (surface(read, x, z, pond.top - 12, pond.top + 1) ?? 0), 0);
      dig(o, pond.trench);
      const ticks = settle(o, 4000);
      const st = o.host.settleState!;
      process.stderr.write(`${JSON.stringify({ pond: pond.cells.length, top: pond.top, ran: ticks, ...st })}\n`);
      expect(st.active).toBe(0);
      // Held to the unit (settle.test.ts); the cells, whole steps, stand within half a step a column of it.
      const columns = pond.cells.length + LEN;
      expect(Math.abs(volume(read, pond.box) - total), 'fill steps kept').toBeLessThanOrEqual(columns / 2);
      expect(st.added).toBe(0);
      const t = pond.trench;
      const channel: number[] = [];
      for (let x = t[0]; x <= t[3]; x++) for (let z = t[2]; z <= t[5]; z++) channel.push(surface(read, x, z, t[1], t[4]) ?? NaN);
      const pondNow = pond.cells.map(([x, z]) => surface(read, x, z, pond.top - 12, pond.top + 1) ?? NaN);
      const all = [...channel, ...pondNow];
      process.stderr.write(`${JSON.stringify({ channel, pondNow: [...new Set(pondNow)] })}\n`);
      expect(channel.every(Number.isFinite), 'the channel holds water to its end').toBe(true);
      expect(pondNow.every(Number.isFinite), 'every column of the pond holds water').toBe(true);
      expect(Math.max(...all) - Math.min(...all), 'one level within a step').toBeLessThanOrEqual(1);
      // The pond dropped by the steps the channel holds (its columns' surfaces summed: the pond's own rows).
      const inChannel = volume(read, t);
      expect(Math.abs(pondBefore - pondNow.reduce((a, b) => a + b, 0) - inChannel)).toBeLessThanOrEqual(columns / 2);
      expect(st.movedMax).toBeLessThanOrEqual(SETTLE_SPANS_PER_TICK);
    } finally {
      await o.close();
    }
  });

  it('refills a source to its level after the channel takes its water', { timeout: 180_000 }, async () => {
    const o = await open(dir, pond.box);
    try {
      const read = (x: number, y: number, z: number): number => valueOf(o.s.voxelAt(x, y, z, R));
      const base = (x: number, y: number, z: number): number => valueOf(o.s.store.voxelAt(x, y, z, R));
      // The pond's level: its top row's fill.
      const level = (pond.top * SHAPE_FULL + valueShape(base(pond.cells[0]![0], pond.top, pond.cells[0]![1]))) / SHAPE_FULL;
      const body: SettleBody = { seed: pond.seed, level, material: MAT.water, reach: 256 };
      o.host.setWater([body], [], () => 1);
      dig(o, pond.trench);
      settle(o, 4000);
      const st = o.host.settleState!;
      process.stderr.write(`${JSON.stringify(st)}\n`);
      expect(st.active).toBe(0);
      expect(st.added).toBeGreaterThan(0);
      for (const [x, z] of pond.cells) expect(surface(read, x, z, pond.top - 12, pond.top + 1)).toBe(surface(base, x, z, pond.top - 12, pond.top + 1));
      const t = pond.trench;
      // Every column of the channel at the source's level, a step either way (rest).
      for (let x = t[0]; x <= t[3]; x++) for (let z = t[2]; z <= t[5]; z++) expect(Math.abs(surface(read, x, z, t[1], t[4])! - Math.round(level * SHAPE_FULL))).toBeLessThanOrEqual(1);
    } finally {
      await o.close();
    }
  });

  it('stops where nobody is near, and goes on when somebody comes back', { timeout: 120_000 }, async () => {
    const o = await open(dir, pond.box);
    try {
      const read = (x: number, y: number, z: number): number => valueOf(o.s.voxelAt(x, y, z, R));
      const at: [number, number, number] = [pond.seed[0] * m, pond.top * m, pond.seed[2] * m];
      const visit = (p: readonly [number, number, number]): void => o.host.step({ stream: [p], collide: [] });
      visit(at);
      dig(o, pond.trench);
      for (let i = 0; i < 5; i++) o.host.settleStep(++o.step, SETTLE_TICK_HZ);
      expect(o.host.settleState!.active).toBeGreaterThan(0);
      // The world is loaded 48 m round the visitor, so water moves up to a chunk short of that: from 40 m off the pond's
      // cells are still loaded, and still.
      visit([at[0] + 40, at[1], at[2]]);
      for (let i = 0; i < 30; i++) o.host.settleStep(++o.step, SETTLE_TICK_HZ);
      const left = o.host.settleState!;
      const channel = volume(read, pond.trench);
      expect({ active: left.active, held: left.held }).toEqual({ active: 0, held: 0 });
      expect(left.frozenTiles).toBeGreaterThan(0);
      for (let i = 0; i < 100; i++) o.host.settleStep(++o.step, SETTLE_TICK_HZ);
      expect(o.host.settleState!.moved).toBe(left.moved);
      expect(volume(read, pond.trench)).toBe(channel);
      visit(at);
      settle(o, 4000);
      expect(volume(read, pond.trench)).toBeGreaterThan(channel);
    } finally {
      await o.close();
    }
  });

  it('moves a liquid of rate 0.05 (lava\'s) less than water in the same ticks', { timeout: 180_000 }, async () => {
    const reached = async (rate: number): Promise<number> => {
      const o = await open(dir, pond.box);
      try {
        o.host.setWater([], [], () => rate);
        dig(o, pond.trench);
        for (let i = 0; i < 60; i++) o.host.settleStep(++o.step, SETTLE_TICK_HZ);
        return volume((x, y, z) => valueOf(o.s.voxelAt(x, y, z, R)), pond.trench);
      } finally {
        await o.close();
      }
    };
    const water = await reached(1);
    const lava = await reached(0.05);
    process.stderr.write(`${JSON.stringify({ water, lava })}\n`);
    expect(lava).toBeGreaterThan(0);
    expect(water).toBeGreaterThan(lava);
  });

  it('gives the same cells in two runs loaded in two orders, and after a save taken mid-settle and restored', { timeout: 240_000 }, async () => {
    const far: [number, number, number] = [pond.box[0] * m - 40, pond.top * m, pond.box[2] * m - 40];
    const a = await open(dir, pond.box);
    let at15: string[];
    let rest: string[];
    let at15dry: string[];
    let restDry: string[];
    let save: Uint8Array;
    try {
      dig(a, pond.trench);
      for (let i = 0; i < 15; i++) a.host.settleStep(++a.step, SETTLE_TICK_HZ);
      at15 = cellsOf(a.s, pond.box);
      at15dry = cellsOf(a.s, pond.box, true);
      a.host.api.save();
      for (let i = 0; i < 50 && a.saves.length === 0; i++) await new Promise((d) => setTimeout(d, 10));
      save = a.saves[0]!;
      expect(save).toBeDefined();
      settle(a, 4000);
      rest = cellsOf(a.s, pond.box);
      restDry = cellsOf(a.s, pond.box, true);
    } finally {
      await a.close();
    }
    const b = await open(dir, pond.box, {}, [far, [pond.box[3] * m + 40, pond.top * m, pond.box[5] * m + 40]]);
    try {
      dig(b, pond.trench);
      for (let i = 0; i < 15; i++) b.host.settleStep(++b.step, SETTLE_TICK_HZ);
      expect(cellsOf(b.s, pond.box), 'the same cells after 15 ticks, loaded in another order').toEqual(at15);
      settle(b, 4000);
      expect(cellsOf(b.s, pond.box), 'the same cells at rest').toEqual(rest);
    } finally {
      await b.close();
    }
    const c = await open(dir, pond.box);
    try {
      expect(c.host.api.restore(save, 'save').ok).toBe(true);
      expect(cellsOf(c.s, pond.box, true), 'the save holds the cells as they were (but the banks\' wetness)').toEqual(at15dry);
      settle(c, 4000);
      expect(c.host.settleState!.active).toBe(0);
      // Its momentum is not saved, so it comes to rest another way: every column within a step of the first run's.
      const surfaces = (of: Iterable<string>): Map<string, number> => {
        const top = new Map<string, number>();
        for (const l of of) {
          const [at, v] = l.split('=') as [string, string];
          const [x, y, z] = at.split(',').map(Number) as [number, number, number];
          top.set(`${x},${z}`, Math.max(top.get(`${x},${z}`) ?? -Infinity, y * SHAPE_FULL + valueShape(Number(v))));
        }
        return top;
      };
      const first = surfaces(restDry.filter((l) => isWater(Number(l.split('=')[1]))));
      const again = surfaces(cellsOf(c.s, pond.box, true).filter((l) => isWater(Number(l.split('=')[1]))));
      const t = pond.trench;
      const columns = pond.cells.map(([x, z]) => `${x},${z}`);
      for (let x = t[0]; x <= t[3]; x++) for (let z = t[2]; z <= t[5]; z++) columns.push(`${x},${z}`);
      for (const at of columns) expect(Math.abs(again.get(at)! - first.get(at)!), at).toBeLessThanOrEqual(1);
    } finally {
      await c.close();
    }
  });
});

describe('the sea and the water table', () => {
  const LEVEL = 6; // metres: the sea's surface row 11 is full (row 12 starts at 6 m)
  /**
   * A world 96 cells square: a sea bed at 4 m (rows 0–7 rock) over which the sea stands to 6 m (its cells written as
   * the sea's composition writes them), and in the bed a pocket sealed under it (rows 2–4, x/z 40–45): dry.
   */
  function seaWorld(): PaletteStore {
    const s = createWorldStore(grid);
    for (let x = 0; x < 96; x++) for (let z = 0; z < 96; z++) {
      for (let y = 0; y < 8; y++) if (!(x >= 40 && x <= 45 && z >= 40 && z <= 45 && y >= 2 && y <= 4)) putVoxel(s, x, y, z, MAT.rock, C.terrain);
      for (let y = 8; y < 12; y++) putVoxel(s, x, y, z, MAT.water, C.liquid);
    }
    return s;
  }

  it('fills a cave a dig opens to the sea to the sea\'s level, the sea kept full', { timeout: 120_000 }, async () => {
    const box = [30, 0, 30, 56, 14, 56] as const;
    const o = await open(onDisk(seaWorld()), box, { sea: { level: LEVEL, material: MAT.water } });
    try {
      const read = (x: number, y: number, z: number): number => valueOf(o.s.voxelAt(x, y, z, R));
      // A shaft through the bed from the sea into the pocket.
      const r = o.host.api.dig({ min: [42 * m, 5 * m, 42 * m], max: [43 * m - 1e-3, 8 * m - 1e-3, 43 * m - 1e-3] });
      expect(r.ok).toBe(true);
      settle(o, 3000);
      const st = o.host.settleState!;
      process.stderr.write(`${JSON.stringify(st)}\n`);
      expect(st.active).toBe(0);
      // The pocket full under its top row; its top row, against the rock over it, within a step of full (the water
      // stands at the sea's level everywhere it reaches, a step either way at rest).
      for (let x = 40; x <= 45; x++) for (let z = 40; z <= 45; z++) {
        for (let y = 2; y <= 3; y++) expect(read(x, y, z), `pocket ${x},${y},${z}`).toBe(valueOf({ material: MAT.water, role: C.liquid, shape: SHAPE_FULL, wetness: 0 }));
        expect(valueShape(read(x, 4, z)), `pocket's top row ${x},${z}`).toBeGreaterThanOrEqual(SHAPE_FULL - 1);
      }
      for (let x = 30; x <= 56; x++) for (let z = 30; z <= 56; z++) expect(surface(read, x, z, 8, 13)).toBe(12 * SHAPE_FULL);
      // What it gave is what they hold, and a little more under pressure (a 32nd of the 7 cells over the pocket's roof).
      const gave = st.added / SETTLE_STEP_UNITS - volume(read, [40, 2, 40, 45, 7, 45]);
      expect(gave, 'the sea gave what the pocket and shaft hold').toBeGreaterThanOrEqual(0);
      expect(gave).toBeLessThanOrEqual(36 * 4);
    } finally {
      await o.close();
    }
  });

  /** Ground to 10 m (rows 0–19) but a dry basin the world ships (rows 14–19, x/z 20–24), a table at 8 m. */
  function tableWorld(): PaletteStore {
    const s = createWorldStore(grid);
    for (let x = 0; x < 64; x++) for (let z = 0; z < 64; z++) for (let y = 0; y < 20; y++) if (!(x >= 20 && x <= 24 && z >= 20 && z <= 24 && y >= 14)) putVoxel(s, x, y, z, MAT.soil, C.terrain);
    return s;
  }

  it('seeps a pit dug under the water table full to the table, leaving a dry basin the world ships dry', { timeout: 120_000 }, async () => {
    const box = [10, 0, 10, 50, 24, 50] as const;
    const o = await open(onDisk(tableWorld()), box, { waterTable: { level: 8.25, material: MAT.water } });
    try {
      const read = (x: number, y: number, z: number): number => valueOf(o.s.voxelAt(x, y, z, R));
      // A pit 3 × 3 from the surface down to row 12 (6 m), away from the basin; and a dig beside the basin above the table.
      expect(o.host.api.dig({ min: [40 * m, 12 * m, 40 * m], max: [43 * m - 1e-3, 20 * m - 1e-3, 43 * m - 1e-3] }).ok).toBe(true);
      expect(o.host.api.dig({ min: [26 * m, 18 * m, 20 * m], max: [27 * m - 1e-3, 20 * m - 1e-3, 21 * m - 1e-3] }).ok).toBe(true);
      settle(o, 1000);
      expect(o.host.settleState!.active).toBe(0);
      // Rows 12–15 full, row 16 (8 m – 8.5 m) to the table's half cell, nothing over it.
      for (let x = 40; x <= 42; x++) for (let z = 40; z <= 42; z++) expect(surface(read, x, z, 12, 19)).toBe(16 * SHAPE_FULL + Math.round(0.5 * SHAPE_FULL));
      for (let x = 20; x <= 24; x++) for (let z = 20; z <= 24; z++) expect(surface(read, x, z, 14, 19), 'the basin stays dry').toBeNull();
    } finally {
      await o.close();
    }
  });
  /**
   * The world's edge holds liquid as a wall: a world 64 cells square from the world's corner (its region box starts at
   * x 0, z 0; the chunks past it stream in as air), a sea bed at 4 m with the sea to 6 m along x 0–63, z 0–15 against
   * both edges, ground to 6 m elsewhere; a pit dug in the bed at the edge.
   */
  function edgeWorld(): PaletteStore {
    const s = createWorldStore(grid);
    for (let x = 0; x < 64; x++) for (let z = 0; z < 64; z++) {
      const sea = z < 16;
      for (let y = 0; y < 12; y++) {
        if (y < 8 || !sea) putVoxel(s, x, y, z, MAT.rock, C.terrain);
        else putVoxel(s, x, y, z, MAT.water, C.liquid);
      }
    }
    return s;
  }

  /** Settles to sleep within `max` ticks, then 200 ticks more write nothing; nothing lies past the world's edge. */
  function holdsAtEdge(o: Opened, max: number): void {
    const ran = settle(o, max);
    const st = o.host.settleState!;
    process.stderr.write(`${JSON.stringify({ ran, ...st, overlay: o.s.overlay.changedCells })}\n`);
    expect(st.active, 'the settle sleeps').toBe(0);
    const cells = o.s.overlay.changedCells;
    for (let i = 0; i < 200; i++) o.host.settleStep(++o.step, SETTLE_TICK_HZ);
    expect(o.s.overlay.changedCells, 'the overlay stops growing').toBe(cells);
    const read = (x: number, y: number, z: number): number => valueOf(o.s.voxelAt(x, y, z, R));
    expect(volume(read, [-8, -4, -8, -1, 14, 63]) + volume(read, [0, -4, -8, 63, 14, -1]), 'no water past the edge').toBe(0);
  }

  it('holds a sea woken at the world\'s edge: the dug pit fills, nothing pours off, the settle sleeps', { timeout: 120_000 }, async () => {
    const box = [-4, 0, -4, 24, 14, 24] as const;
    const o = await open(onDisk(edgeWorld()), box, { sea: { level: LEVEL, material: MAT.water } });
    try {
      const read = (x: number, y: number, z: number): number => valueOf(o.s.voxelAt(x, y, z, R));
      expect(o.host.api.dig({ min: [0, 6 * m, 4 * m], max: [2 * m - 1e-3, 8 * m - 1e-3, 6 * m - 1e-3] }).ok).toBe(true);
      holdsAtEdge(o, 400);
      for (let x = 0; x <= 1; x++) for (let z = 4; z <= 5; z++) for (let y = 6; y <= 7; y++) expect(valueShape(read(x, y, z)), `pit ${x},${y},${z}`).toBe(SHAPE_FULL);
    } finally {
      await o.close();
    }
  });

  it('holds a river\'s open end at the world\'s edge: its channel refills and sleeps', { timeout: 120_000 }, async () => {
    // A channel 2 cells wide (z 40–41) along x 0–30 in ground to 6 m, its water rows 10–11, open to the edge at x 0.
    const s = createWorldStore(grid);
    for (let x = 0; x < 64; x++) for (let z = 0; z < 64; z++) for (let y = 0; y < 12; y++) {
      const channel = x <= 30 && z >= 40 && z <= 41 && y >= 10;
      putVoxel(s, x, y, z, channel ? MAT.water : MAT.rock, channel ? C.liquid : C.terrain);
    }
    const box = [-4, 0, 30, 36, 14, 48] as const;
    const o = await open(onDisk(s), box);
    try {
      const course = courseIndex(courseSegments([15.5, 6, 20.5, 1, 0, 6, 20.5, 1], false), 2);
      o.host.setWater([], [{ course, material: MAT.water }], () => 1);
      // A cell of the channel's bed dug at its end: the river refills it, and its water at the edge is woken.
      expect(o.host.api.dig({ min: [0, 9 * m, 40 * m], max: [1 * m - 1e-3, 10 * m - 1e-3, 41 * m - 1e-3] }).ok).toBe(true);
      holdsAtEdge(o, 400);
    } finally {
      await o.close();
    }
  });
});
