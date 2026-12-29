/**
 * Ground cover as a world streams, on the made world of dressing-world.ts:
 * the real cover stream and the real draw batcher over a chunk store, the
 * cover job in a real worker. Every drawn chunk column gets its cover after
 * its draw; an edit makes again only what its feeds reach and sends only
 * what changed; a road takes the grass and grows its verge; a dig, a pool
 * and a dressing change are followed; fog changes nothing; a prop is kept
 * clear and followed when it moves; a column's cover goes with its chunks.
 */
import { rmSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALL_DERIVED_PARTS,
  buildApron,
  ChunkCoverStream,
  ChunkDrawBatcher,
  chunkDistance2,
  COVER_FED_BY,
  COVER_NEAR_M,
  DERIVED_PART,
  deriveSectionsWithApron,
  DirtyTracker,
  jobRadius,
  joinSectionsForDraw,
  PLACEHOLDER_RULES,
  SHAPE_FULL,
  surfaceFieldsInputOf,
  valueMaterial,
  valueRole,
  valueShape,
  valueWetness,
  VOXEL_SIZE_M,
  VoxelOverlay,
  WorkerPool,
  type ChunkCoverWire,
  type ChunkDrawBatch,
  type JoinedDraw,
  type PaletteStore,
  type PoolJob,
  type StreamEvent,
} from '@thirdlight/voxel';
import { coverPointAt, voxelCoverPoints, voxelCoverTable, type CoverPoint, type VoxelCoverInput, type VoxelCoverSet, type VoxelCoverTable } from '@thirdlight/project-model';

import { cell, DRESSINGS, FLOWER_SPECIES, GRASS, GRASS_SPECIES, grid, M, MATERIALS, R, REED_SPECIES, ROAD, TABLE, WATER, world } from './dressing-world';
import { bundleWorker, nodePoolWorker, REPO } from './stream-node';

const SECTION = 16;
const RADIUS = jobRadius(PLACEHOLDER_RULES);
const MIST = 31;

let workerFile = '';
let pool: WorkerPool;

beforeAll(async () => {
  workerFile = await bundleWorker('stream-worker-node', join(REPO, 'dist', 'voxel-bench', `cover-stream-worker-${process.pid}.mjs`));
  pool = new WorkerPool({ size: 2, create: () => nodePoolWorker(workerFile), timeoutMs: 30_000, maxQueued: 64 });
}, 120_000);

afterAll(() => {
  pool?.close();
  if (workerFile !== '') rmSync(workerFile, { force: true });
});

const tick = (): Promise<void> => new Promise((ok) => setTimeout(ok, 2));
/** What a chunk's event says when `changed` of it is another than it was, anywhere in the chunk. */
const news = (changed: number) => ({ shaderOnly: (changed & DERIVED_PART.mesh) === 0, reliefOnly: false, parts: changed, changed, within: { minX: 0, minY: 0, minZ: 0, maxX: grid.edge - 1, maxY: grid.edge - 1, maxZ: grid.edge - 1 }, surfaces: new Map<number, number>() });
const key = (cx: number, cz: number): string => `${cx},${cz}`;
const pointsOfAll = (sets: readonly VoxelCoverSet[]): number => sets.reduce((n, x) => n + x.points.count, 0);
const pointsOf = (set: VoxelCoverSet | undefined): CoverPoint[] => (set === undefined ? [] : Array.from({ length: set.points.count }, (_, i) => coverPointAt(set.points, i)));
const sameBytes = (a: Float32Array, b: Float32Array): boolean => a.byteLength === b.byteLength && Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));

/** Where a view stands in the made world (cells), and the columns a chunk of is said to be still on its way. */
interface RigView {
  readonly at: { readonly x: number; readonly y: number; readonly z: number };
  readonly coming: Set<string>;
}

/**
 * The made world streamed: every chunk loaded and drawn through the real batcher, its cover made by the real stream in
 * the pool. With a `view` the near field is said to be still streaming round it (`near.waiting`) from the start.
 */
function rig(table: VoxelCoverTable = TABLE, view: RigView | null = null): {
  store: PaletteStore;
  cover: ChunkCoverStream;
  batches: ChunkDrawBatch[];
  /** What each column holds where the world is drawn, as the batches left it. */
  held: Map<string, readonly VoxelCoverSet[]>;
  joins: { count: number };
  emit(e: StreamEvent): void;
  settle(): Promise<void>;
  /** The cover wires of the batches since `from`. */
  wires(from: number): ChunkCoverWire[];
  resident: Set<string>;
  /** What stands on the world besides its voxels (a structure's stamp), as the stream asks it a chunk at a time. */
  stamps: { built: ((cx: number, cy: number, cz: number) => Uint8Array | null) | null };
  /** Jobs of the near field said to wait in the pool (what the stream reads before it asks). */
  near: { waiting: number };
  /** Every cover job's input as the stream asked it, in order, and the jobs themselves. */
  inputs: VoxelCoverInput[];
  jobs: PoolJob[];
} {
  const store = world();
  const listeners: Array<(e: StreamEvent) => void> = [];
  const resident = new Set<string>();
  const joins = { count: 0 };
  const stamps: { built: ((cx: number, cy: number, cz: number) => Uint8Array | null) | null } = { built: null };
  const near = { waiting: view === null ? 0 : 1 };
  const inputs: VoxelCoverInput[] = [];
  const jobs: PoolJob[] = [];
  const joined = (cx: number, cy: number, cz: number, cells: Uint16Array): JoinedDraw => {
    joins.count++;
    const n = grid.edge / SECTION;
    const ids = Array.from({ length: n * n * n }, (_, i) => i);
    const results = deriveSectionsWithApron(grid, PLACEHOLDER_RULES, buildApron(store, cx, cy, cz, RADIUS), (out) => store.exportChunk(cx, cy, cz, out), SECTION, ids);
    return joinSectionsForDraw(grid.edge, SECTION, results.map((r) => r.assembly), cells);
  };
  const batches: ChunkDrawBatch[] = [];
  const held = new Map<string, readonly VoxelCoverSet[]>();
  let flush: () => void = () => {};
  // The batcher's hooks name the stream, which is made with the batcher's `cover`.
  let cover: ChunkCoverStream | null = null;
  const batcher = new ChunkDrawBatcher(
    'w',
    { grid, on: (l) => void listeners.push(l), joinedChunk: (cx, cy, cz, _t, cells) => joined(cx, cy, cz, cells), setPart: () => true },
    SECTION,
    (b) => {
      batches.push(b);
      for (const c of b.cover ?? []) {
        if (c.sets === undefined) held.delete(key(c.cx, c.cz));
        else held.set(key(c.cx, c.cz), c.sets as unknown as VoxelCoverSet[]);
      }
    },
    { schedule: (f) => (flush = f), inPlace: true, cover: { drawn: (cx, cy, cz, parts) => cover?.drawn(cx, cy, cz, parts), removed: (cx, cy, cz) => cover?.removed(cx, cy, cz) } },
  );
  const made = new ChunkCoverStream({
    stream: {
      grid,
      gridId: 0,
      tracker: new DirtyTracker(),
      on: (l) => void listeners.push(l as (e: StreamEvent) => void),
      isResident: (cx, cy, cz) => resident.has(`${cx},${cy},${cz}`),
      store,
      overlay: new VoxelOverlay(store, 'runtime'),
      ...(view === null ? {} : { columns: { place: (cx: number, cy: number, cz: number) => chunkDistance2(grid, view.at, cx, cy, cz), coming: (cx: number, cz: number) => view.coming.has(key(cx, cz)) } }),
    },
    pool: { submit: (job) => (jobs.push(job), inputs.push(job.input as VoxelCoverInput), pool.submit(job)), cancelQueued: (id) => pool.cancelQueued(id), size: pool.size, get waiting() { return pool.waiting + near.waiting; } },
    send: (w) => batcher.cover(w),
    built: (cx, cy, cz) => stamps.built?.(cx, cy, cz) ?? null,
  });
  cover = made;
  made.setTable(table);
  const emit = (e: StreamEvent): void => {
    if (e.type === 'loaded') resident.add(`${e.cx},${e.cy},${e.cz}`);
    if (e.type === 'unloaded') resident.delete(`${e.cx},${e.cy},${e.cz}`);
    listeners.forEach((l) => l(e));
    flush();
  };
  const settle = async (): Promise<void> => {
    await tick();
    for (let i = 0; i < 20_000 && !made.settled; i++) await tick();
    expect(made.settled).toBe(true);
    flush();
  };
  for (let cx = 0; cx < 4; cx++) for (let cy = 0; cy < 2; cy++) for (let cz = 0; cz < 4; cz++) emit({ type: 'loaded', cx, cy, cz });
  for (let cx = 0; cx < 4; cx++) for (let cy = 0; cy < 2; cy++) for (let cz = 0; cz < 4; cz++) emit({ type: 'chunk', cx, cy, cz, ...news(ALL_DERIVED_PARTS) });
  return { store, cover: made, batches, held, joins, emit, settle, wires: (from) => batches.slice(from).flatMap((b) => b.cover ?? []), resident, stamps, near, inputs, jobs };
}

/** The cover of column (cx, cz) made in this thread from the store as it is (what a job answers for chunk rows 0 and 1). */
function fresh(store: PaletteStore, cx: number, cz: number, table: VoxelCoverTable = TABLE, clear?: Float32Array): VoxelCoverSet[] {
  return voxelCoverPoints({ fields: surfaceFieldsInputOf(store, cx, cz, -1, 1).input, rows: [0, 1], table, ...(clear !== undefined ? { clear } : {}) }).sets;
}

function expectSame(a: readonly VoxelCoverSet[] | undefined, b: readonly VoxelCoverSet[], what: string): void {
  const got = a ?? [];
  expect(got.map((s) => [s.dressing, s.species, s.points.count]), what).toEqual(b.map((s) => [s.dressing, s.species, s.points.count]));
  got.forEach((s, i) => expect(sameBytes(s.points.data, b[i]!.points.data), `${what}: ${s.dressing} ${s.species}`).toBe(true));
}

/** The row of a column's highest cell that is a body (ground or built). */
function topRow(store: PaletteStore, x: number, z: number): number {
  const v = { material: 0, role: 0, shape: 0, wetness: 0 };
  for (let y = 2 * grid.edge - 1; y >= 0; y--) {
    store.voxelAt(x, y, z, v);
    if (v.material !== 0 && v.role !== R.liquid && v.role !== R.gas) return y;
  }
  return -1;
}

/** Whether a point (metres) lies over the square of columns [x0, x1) × [z0, z1), grown by `pad` metres. */
const inSquare = (p: CoverPoint, x0: number, x1: number, z0: number, z1: number, pad = 0): boolean => p.x > x0 * M - pad && p.x < x1 * M + pad && p.z > z0 * M - pad && p.z < z1 * M + pad;
const species = (sets: readonly VoxelCoverSet[] | undefined, dressing: string, index: number): CoverPoint[] => pointsOf((sets ?? []).find((s) => s.dressing === dressing && s.species === index));

/** A square of the wet meadow of chunk column (2, 1), clear of the road strips, the hill and the house. */
const PATCH = { x0: 82, x1: 90, z0: 44, z1: 52 };
const PATCH_COLUMN = [2, 1] as const;


/** Metres a keep-clear box reaches past a column (a species' largest spacing: `SURFACE_DISTANCE_CAP_M`). */
const CLEAR_REACH_M = 8;
/** A column's side in metres. */
const COLUMN_M = grid.edge * M;

/**
 * `n` made keep-clear boxes (0.3–1.2 m across, 3–8 m up: over the meadow's ground) spread over a square 400 m round
 * the made world (64 m a side), so most lie far from every column and some stand on its ground; each named by its id.
 */
function madeBoxes(n: number): { ids: string[]; boxes: Float32Array } {
  let seed = 0x2545f491;
  const next = (): number => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const boxes = new Float32Array(n * 6);
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const w = 0.3 + 0.9 * next();
    const x = -168 + 400 * next();
    const z = -168 + 400 * next();
    boxes.set([x, 3, z, x + w, 8, z + w], i * 6);
    ids.push(`prop-${i}`);
  }
  return { ids, boxes };
}

/** The boxes of a list as sorted text (one a box), to compare two lists as sets. */
const boxSet = (b: Float32Array | undefined): string[] => (b === undefined ? [] : Array.from({ length: b.length / 6 }, (_, i) => Array.from(b.subarray(i * 6, i * 6 + 6)).join(',')).sort());

/** Whether a box reaches column (cx, cz): within {@link CLEAR_REACH_M} of the column's footprint on both axes. */
const reaches = (b: Float32Array, o: number, cx: number, cz: number): boolean =>
  b[o + 3]! + CLEAR_REACH_M >= cx * COLUMN_M && b[o]! - CLEAR_REACH_M < (cx + 1) * COLUMN_M && b[o + 5]! + CLEAR_REACH_M >= cz * COLUMN_M && b[o + 2]! - CLEAR_REACH_M < (cz + 1) * COLUMN_M;

/** A keep-clear list that counts its box tests: `clearedByProp` reads its length once a box tested (and once a call, at the loop's end). */
class CountedBoxes extends Float32Array {
  reads = 0;
  override get length(): number {
    this.reads++;
    return super.length;
  }
}

/** Each column's newest cover job input. */
function lastInputs(inputs: readonly VoxelCoverInput[]): Map<string, VoxelCoverInput> {
  const out = new Map<string, VoxelCoverInput>();
  for (const i of inputs) out.set(key(i.fields.cx, i.fields.cz), i);
  return out;
}

describe('ground cover as a voxel world streams', () => {
  it('gives every drawn column its cover from a real worker, after its draw: points on the surface, each species on the material that names its dressing', { timeout: 120_000 }, async () => {
    const r = rig();
    // The chunks' draws left before any cover: a mesh never waits for cover.
    expect(r.batches.length).toBeGreaterThan(0);
    expect(r.batches.every((b) => b.cover === undefined)).toBe(true);
    const drawn = r.batches.flatMap((b) => b.chunks).filter((c) => c.kind === 'draw').length;
    expect(drawn).toBeGreaterThan(16);
    await r.settle();
    const stats = r.cover.stats();
    expect(stats.columns).toBe(16);
    expect(stats.covered).toBe(16);
    expect(stats.points).toBeGreaterThan(5000);
    expect(stats.jobs).toBeGreaterThanOrEqual(16);
    expect(stats.live + stats.waiting).toBe(0);
    let grass = 0;
    for (let cx = 0; cx < 4; cx++) for (let cz = 0; cz < 4; cz++) {
      const sets = r.held.get(key(cx, cz));
      // The bytes this thread gives for the same cells: one arithmetic, page and worker.
      expectSame(sets, fresh(r.store, cx, cz), `column ${cx},${cz}`);
      for (const p of species(sets, 'meadow', GRASS_SPECIES)) {
        grass++;
        const row = Math.ceil(p.y / M - 1e-6) - 1;
        const cells = [-0.005, 0.005].flatMap((dx) => [-0.005, 0.005].map((dz) => cell(Math.floor((p.x + dx) / M), row, Math.floor((p.z + dz) / M))));
        // On grass, at the height its cell's fill gives, with nothing solid over it.
        const on = cells.find((v) => valueMaterial(v) === GRASS && Math.abs((row + valueShape(v) / SHAPE_FULL) * M - p.y) < 1e-4);
        expect(on, `grass at ${p.x},${p.y},${p.z}`).toBeDefined();
        expect(p.x >= cx * 16 && p.x <= (cx + 1) * 16 && p.z >= cz * 16 && p.z <= (cz + 1) * 16).toBe(true);
      }
    }
    expect(grass).toBeGreaterThan(3000);
    process.stderr.write(`voxel cover stream bench: ${stats.jobs} cover jobs of the made world in a worker, ${(stats.workerMs / stats.jobs).toFixed(1)} ms a chunk column (${stats.points} points held)\n`);
    r.cover.close();
  });

  it('a road painted across a meadow: its grass goes, flowers grow at its verge, and only the columns the change feeds are made again', { timeout: 120_000 }, async () => {
    const r = rig();
    await r.settle();
    const before = new Map(r.held);
    const jobs = r.cover.stats().jobs;
    const from = r.batches.length;
    const joins = r.joins.count;
    const { x0, x1, z0, z1 } = PATCH;
    expect(species(before.get(key(...PATCH_COLUMN)), 'meadow', GRASS_SPECIES).filter((p) => inSquare(p, x0, x1, z0, z1, -0.02)).length).toBeGreaterThan(20);
    // Far from any other material no flower stands at the square's far side.
    const verge = (p: CoverPoint): boolean => inSquare(p, x1, x1 + 3, z0, z1, -0.02);
    expect(species(before.get(key(...PATCH_COLUMN)), 'meadow', FLOWER_SPECIES).filter(verge)).toEqual([]);
    for (let x = x0; x < x1; x++) for (let z = z0; z < z1; z++) {
      const y = topRow(r.store, x, z);
      const v = cell(x, y, z);
      r.store.setVoxel(x, y, z, { material: ROAD, role: valueRole(v), shape: valueShape(v), wetness: valueWetness(v) });
    }
    // A material change feeds the shader data alone: the chunk's surfaces stand.
    r.emit({ type: 'chunk', cx: 2, cy: 0, cz: 1, ...news(DERIVED_PART.shader | DERIVED_PART.liquid | DERIVED_PART.gas) });
    await r.settle();
    const after = r.held.get(key(...PATCH_COLUMN));
    expect(species(after, 'meadow', GRASS_SPECIES).filter((p) => inSquare(p, x0, x1, z0, z1, -0.02))).toEqual([]);
    expect(species(after, 'meadow', FLOWER_SPECIES).filter(verge).length).toBeGreaterThan(0);
    // Made again: the column and the eight round it, no other; sent: only those whose plants changed.
    expect(r.cover.stats().jobs - jobs).toBe(9);
    const sent = r.wires(from).map((w) => key(w.cx, w.cz));
    expect(sent).toContain(key(...PATCH_COLUMN));
    for (const k of sent) {
      const [cx, cz] = k.split(',').map(Number) as [number, number];
      expect(Math.abs(cx - 2) <= 1 && Math.abs(cz - 1) <= 1, k).toBe(true);
    }
    expect(sent.length).toBeLessThan(9);
    expect(r.cover.stats().same).toBeGreaterThan(0);
    // Every column is what one pass over the edited world gives: the untouched ones byte for byte what they were.
    for (let cx = 0; cx < 4; cx++) for (let cz = 0; cz < 4; cz++) {
      expectSame(r.held.get(key(cx, cz)), fresh(r.store, cx, cz), `after the road ${cx},${cz}`);
      if (!sent.includes(key(cx, cz))) expect(r.held.get(key(cx, cz))).toBe(before.get(key(cx, cz)));
    }
    // The paint drew no chunk again but the one painted (its shader data): no other join.
    expect(r.joins.count - joins).toBe(1);
    r.cover.close();
  });

  it('follows a dig to the new ground, grows reeds when water stands in it, and makes nothing again for fog', { timeout: 120_000 }, async () => {
    const r = rig();
    await r.settle();
    const { x0, x1, z0, z1 } = PATCH;
    const floor = new Map<string, number>();
    for (let x = x0; x < x1; x++) for (let z = z0; z < z1; z++) {
      const y = topRow(r.store, x, z);
      const v = cell(x, y, z);
      // Two cells down: the pit's floor is whole ground of the same material.
      for (const d of [0, 1]) r.store.setVoxel(x, y - d, z, { material: 0, role: 0, shape: 0, wetness: 0 });
      r.store.setVoxel(x, y - 2, z, { material: valueMaterial(v), role: R.terrain, shape: SHAPE_FULL, wetness: 0 });
      floor.set(`${x},${z}`, y - 2);
    }
    r.emit({ type: 'chunk', cx: 2, cy: 0, cz: 1, ...news(ALL_DERIVED_PARTS) });
    await r.settle();
    const inPit = (p: CoverPoint): boolean => inSquare(p, x0, x1, z0, z1, -0.02);
    const dug = species(r.held.get(key(...PATCH_COLUMN)), 'meadow', GRASS_SPECIES).filter(inPit);
    expect(dug.length).toBeGreaterThan(20);
    // No plant left in the air: each stands on the pit's floor.
    for (const p of dug) expect(p.y).toBeCloseTo((floor.get(`${Math.floor(p.x / M)},${Math.floor(p.z / M)}`)! + 1) * M, 4);
    expectSame(r.held.get(key(...PATCH_COLUMN)), fresh(r.store, ...PATCH_COLUMN), 'after the dig');
    expect(species(r.held.get(key(...PATCH_COLUMN)), 'meadow', REED_SPECIES).filter(inPit)).toEqual([]);

    // Water 0.3 m deep in the pit: a change between air and liquid feeds the liquid part alone.
    for (let x = x0; x < x1; x++) for (let z = z0; z < z1; z++) r.store.setVoxel(x, floor.get(`${x},${z}`)! + 1, z, { material: WATER, role: R.liquid, shape: 9, wetness: 0 });
    let jobs = r.cover.stats().jobs;
    r.emit({ type: 'chunk', cx: 2, cy: 0, cz: 1, ...news(DERIVED_PART.liquid) });
    await r.settle();
    expect(r.cover.stats().jobs - jobs).toBe(9);
    expect(species(r.held.get(key(...PATCH_COLUMN)), 'meadow', REED_SPECIES).filter(inPit).length).toBeGreaterThan(5);
    expect(species(r.held.get(key(...PATCH_COLUMN)), 'meadow', GRASS_SPECIES).filter(inPit)).toEqual([]);
    expectSame(r.held.get(key(...PATCH_COLUMN)), fresh(r.store, ...PATCH_COLUMN), 'after the water');

    // Fog over the meadow of another chunk: no rule reads gas, so nothing is asked and nothing is sent.
    expect(COVER_FED_BY & DERIVED_PART.gas).toBe(0);
    for (let x = 8; x < 20; x++) for (let z = 8; z < 20; z++) r.store.setVoxel(x, topRow(r.store, x, z) + 2, z, { material: MIST, role: R.gas, shape: 12, wetness: 0 });
    jobs = r.cover.stats().jobs;
    const from = r.batches.length;
    r.emit({ type: 'chunk', cx: 0, cy: 0, cz: 0, ...news(DERIVED_PART.gas) });
    await r.settle();
    expect(r.cover.stats().jobs).toBe(jobs);
    expect(r.wires(from)).toEqual([]);
    expect(r.batches.slice(from).flatMap((b) => b.chunks).map((c) => c.kind)).toEqual(['gas']);
    r.cover.close();
  });

  it('asks for the ground near a view while the near field still streams: nearest first, each column once all it reads is there, and none further off', { timeout: 120_000 }, async () => {
    // In the corner column, with a chunk of the column (2, 2) still on its way: it and the eight round it read that chunk.
    const view: RigView = { at: { x: grid.edge / 2, y: grid.edge / 2, z: grid.edge / 2 }, coming: new Set([key(2, 2)]) };
    const r = rig(TABLE, view);
    // Long enough for a column asked too early to show.
    const pause = async (): Promise<void> => {
      for (let i = 0; i < 100; i++) await tick();
    };
    const made = async (n: number): Promise<string[]> => {
      for (let i = 0; i < 20_000 && r.cover.stats().jobs < n; i++) await tick();
      await pause();
      return r.inputs.map((i) => key(i.fields.cx, i.fields.cz));
    };
    const away = (k: string): number => {
      const [cx, cz] = k.split(',').map(Number) as [number, number];
      return chunkDistance2(grid, view.at, cx, 0, cz);
    };
    const nearestFirst = (list: readonly string[]): void => expect(list.map(away)).toEqual([...list].map(away).sort((a, b) => a - b));
    const rim = ['0,0', '0,1', '0,2', '0,3', '1,0', '2,0', '3,0'];
    const first = await made(rim.length);
    expect([...first].sort()).toEqual(rim);
    nearestFirst(first);
    // Nor are they asked in the background when the workers run out of work for a moment.
    r.near.waiting = 0;
    await pause();
    expect(r.inputs.length).toBe(rim.length);
    r.near.waiting = 1;
    // The chunk is there: the columns round it follow; the far corner is past the reach and waits for the near field.
    view.coming.clear();
    const far = 3 * grid.edge * Math.SQRT2 * VOXEL_SIZE_M;
    expect(far).toBeGreaterThan(COVER_NEAR_M);
    const all = await made(15);
    expect(all.length).toBe(15);
    expect(all).not.toContain('3,3');
    nearestFirst(all.slice(rim.length));
    // Those went in line with the chunks' own jobs, by the same measure.
    for (const [i, j] of r.jobs.entries()) expect([j.lane, j.background ?? false, j.distance], all[i]).toEqual(['near', false, away(all[i]!)]);
    // A change of a column that has its cover waits as ever.
    r.emit({ type: 'chunk', cx: 0, cy: 0, cz: 0, ...news(ALL_DERIVED_PARTS) });
    await pause();
    expect(r.inputs.length).toBe(15);
    r.near.waiting = 0;
    await r.settle();
    expect(r.inputs.length).toBe(15 + 4 + 1);
    expect(r.jobs.slice(15).every((j) => j.background === true)).toBe(true);
    for (let cx = 0; cx < 4; cx++) for (let cz = 0; cz < 4; cz++) expectSame(r.held.get(key(cx, cz)), fresh(r.store, cx, cz), `${cx},${cz}`);
    r.cover.close();
  });

  it('makes nothing again for a chunk of air that comes, and the columns round one that is read again', { timeout: 120_000 }, async () => {
    const r = rig();
    await r.settle();
    const jobs = r.cover.stats().jobs;
    r.emit({ type: 'loaded', cx: 1, cy: 2, cz: 1 });
    await r.settle();
    expect(r.cover.stats().jobs).toBe(jobs);
    // Read again (its content was refreshed): what it held before is not known here.
    r.emit({ type: 'loaded', cx: 1, cy: 2, cz: 1 });
    await r.settle();
    expect(r.cover.stats().jobs).toBe(jobs + 9);
    r.cover.close();
  });

  it('a dressing change makes the cover again with no chunk drawn again; no dressing lets every column go', { timeout: 120_000 }, async () => {
    const r = rig();
    await r.settle();
    const jobs = r.cover.stats().jobs;
    const joins = r.joins.count;
    let from = r.batches.length;
    const grassBefore = species(r.held.get(key(0, 0)), 'meadow', GRASS_SPECIES).length;
    // The meadow's grass at a quarter of its density.
    const sparse = DRESSINGS.map((d) => (d.dressingId !== 'meadow' ? d : { ...d, species: d.species.map((s, i) => (i === GRASS_SPECIES ? { ...s, density: 1 } : s)) }));
    const table = voxelCoverTable({ materials: MATERIALS as never, dressings: sparse });
    r.cover.setTable(table);
    await r.settle();
    expect(r.cover.stats().jobs - jobs).toBe(16);
    expect(r.joins.count).toBe(joins);
    expect(r.batches.slice(from).flatMap((b) => b.chunks)).toEqual([]);
    const grassAfter = species(r.held.get(key(0, 0)), 'meadow', GRASS_SPECIES).length;
    expect(grassAfter).toBeGreaterThan(0);
    expect(grassAfter).toBeLessThan(grassBefore / 2);
    // The species' rule travels with its points: what draws them reads the new density's rule.
    expect((r.held.get(key(0, 0))!.find((s) => s.dressing === 'meadow' && s.species === GRASS_SPECIES)!.rule as { density: number }).density).toBe(1);
    for (let cx = 0; cx < 4; cx++) for (let cz = 0; cz < 4; cz++) expectSame(r.held.get(key(cx, cz)), fresh(r.store, cx, cz, table), `sparse ${cx},${cz}`);
    // The same table again asks nothing.
    r.cover.setTable(voxelCoverTable({ materials: MATERIALS as never, dressings: sparse }));
    await r.settle();
    expect(r.cover.stats().jobs - jobs).toBe(16);
    // Coverage first: while work of the near field waits for a worker, cover asks for none; once it has gone, it does.
    r.near.waiting = 3;
    r.cover.setTable(TABLE);
    for (let i = 0; i < 100; i++) await tick();
    expect(r.cover.stats().jobs - jobs).toBe(16);
    expect(r.cover.stats().live).toBe(0);
    expect(r.cover.stats().waiting).toBe(16);
    r.near.waiting = 0;
    await r.settle();
    expect(r.cover.stats().jobs - jobs).toBe(32);
    r.cover.setTable(table);
    await r.settle();
    // Two changes in a row, the second while the first one's job runs: that job's answer is of a table that is gone
    // and is never sent; the columns end on what they held, so nothing is sent at all.
    from = r.batches.length;
    const dropped = r.cover.stats().dropped;
    r.cover.setTable(TABLE);
    await tick();
    expect(r.cover.stats().live).toBeGreaterThan(0);
    r.cover.setTable(table);
    await r.settle();
    expect(r.cover.stats().dropped).toBeGreaterThan(dropped);
    expect(r.wires(from)).toEqual([]);
    const jobsNow = r.cover.stats().jobs;
    // Nothing grows: every column lets its cover go, with no job.
    from = r.batches.length;
    r.cover.setTable(null);
    await r.settle();
    expect(r.cover.stats().jobs).toBe(jobsNow);
    expect(r.held.size).toBe(0);
    expect(r.wires(from).length).toBe(16);
    expect(r.cover.stats().points).toBe(0);
    r.cover.close();
  });

  it('keeps clear of a prop, and makes the columns near its old and new place again when it moves', { timeout: 120_000 }, async () => {
    const r = rig();
    await r.settle();
    // A cart on the meadow of column (0, 0), then moved onto column (1, 0)'s.
    const at = (x0: number, z0: number): Float32Array => new Float32Array([x0, 3, z0, x0 + 3, 8, z0 + 2]);
    const under = (b: Float32Array) => (p: CoverPoint): boolean => p.x >= b[0]! && p.x <= b[3]! && p.z >= b[2]! && p.z <= b[5]!;
    const first = at(5, 5);
    const second = at(18, 6);
    expect(species(r.held.get(key(0, 0)), 'meadow', GRASS_SPECIES).filter(under(first)).length).toBeGreaterThan(10);
    let jobs = r.cover.stats().jobs;
    r.cover.setClear({ ids: ['cart'], boxes: first });
    await r.settle();
    // The columns within a species' largest spacing of the box: (0, 0) alone holds it 5 m from its borders… and those 8 m off.
    const near = r.cover.stats().jobs - jobs;
    expect(near).toBeGreaterThanOrEqual(1);
    expect(near).toBeLessThanOrEqual(4);
    expect(species(r.held.get(key(0, 0)), 'meadow', GRASS_SPECIES).filter(under(first))).toEqual([]);
    expectSame(r.held.get(key(0, 0)), fresh(r.store, 0, 0, TABLE, first), 'with the cart');
    jobs = r.cover.stats().jobs;
    r.cover.setClear({ ids: ['cart'], boxes: second });
    await r.settle();
    expect(r.cover.stats().jobs - jobs).toBeLessThanOrEqual(6);
    expect(species(r.held.get(key(0, 0)), 'meadow', GRASS_SPECIES).filter(under(first)).length).toBeGreaterThan(10);
    expect(species(r.held.get(key(1, 0)), 'meadow', GRASS_SPECIES).filter(under(second))).toEqual([]);
    for (const [cx, cz] of [[0, 0], [1, 0]] as const) expectSame(r.held.get(key(cx, cz)), fresh(r.store, cx, cz, TABLE, second), `cart moved ${cx},${cz}`);
    // The same boxes again ask nothing.
    jobs = r.cover.stats().jobs;
    r.cover.setClear({ ids: ['cart'], boxes: second.slice() });
    await r.settle();
    expect(r.cover.stats().jobs).toBe(jobs);
    // A structure's stamp lands over a square of column (0, 0) (its floor, the row over the ground): told of it, the
    // stream makes the column and the eight round it again, and nothing grows under the floor.
    const floor = { x0: 20, x1: 28, z0: 20, z1: 28 };
    const underFloor = (p: CoverPoint): boolean => inSquare(p, floor.x0, floor.x1, floor.z0, floor.z1, -0.02);
    expect(species(r.held.get(key(0, 0)), 'meadow', GRASS_SPECIES).filter(underFloor).length).toBeGreaterThan(20);
    r.stamps.built = (cx, cy, cz) => {
      if (cx !== 0 || cy !== 0 || cz !== 0) return null;
      const mask = new Uint8Array(grid.cellsPerChunk);
      for (let x = floor.x0; x < floor.x1; x++) for (let z = floor.z0; z < floor.z1; z++) mask[(x * grid.edge + z) * grid.edge + topRow(r.store, x, z) + 1] = 1;
      return mask;
    };
    r.cover.builtChanged(0, 0);
    await r.settle();
    expect(r.cover.stats().jobs - jobs).toBe(4);
    expect(species(r.held.get(key(0, 0)), 'meadow', GRASS_SPECIES).filter(underFloor)).toEqual([]);
    r.cover.close();
  });

  it('lets a column\'s cover go in the batch that removes its last chunk, keeps the rows still drawn, and asks nothing once closed', { timeout: 120_000 }, async () => {
    const r = rig();
    await r.settle();
    // The hill's column: its top chunk goes first (its top face's lichen with it), the ground chunk stays drawn.
    const hill = [0, 1] as const;
    const upper = (p: CoverPoint): boolean => Math.ceil(p.y / M - 1e-6) - 1 >= grid.edge;
    const all = (r.held.get(key(...hill)) ?? []).flatMap((s) => pointsOf(s));
    expect(all.filter(upper).length).toBe(0);
    // The house's upper storey is in the upper chunks: dust on its boards.
    const house = [3, 2] as const;
    const dust = (): CoverPoint[] => (r.held.get(key(...house)) ?? []).flatMap((s) => pointsOf(s)).filter(upper);
    expect(dust().length).toBeGreaterThan(0);
    // The upper chunk is no longer drawn at level 0 (the level choice took it; it stays resident): its points go with its draw.
    r.emit({ type: 'levels', reason: 'swap', added: [], removed: [{ level: 0, nx: 3, ny: 1, nz: 2 }] });
    await r.settle();
    expect(dust()).toEqual([]);
    expect(r.held.get(key(...house))!.length).toBeGreaterThan(0);
    // The detail ring moved off a column and back: drawn again, its own cover is made, and no column beside it.
    let jobsThen = r.cover.stats().jobs;
    const ringColumn = [{ level: 0, nx: 1, ny: 0, nz: 1 }, { level: 0, nx: 1, ny: 1, nz: 1 }];
    r.emit({ type: 'levels', reason: 'swap', added: [], removed: ringColumn });
    await r.settle();
    expect(r.held.has(key(1, 1))).toBe(false);
    expect(r.cover.stats().jobs).toBe(jobsThen);
    r.emit({ type: 'levels', reason: 'swap', added: ringColumn, removed: [] });
    await r.settle();
    expectSame(r.held.get(key(1, 1)), fresh(r.store, 1, 1), 'drawn again');
    expect(r.cover.stats().jobs - jobsThen).toBe(1);
    jobsThen = r.cover.stats().jobs;
    // The last chunk of the column: its cover goes in the same batch as the chunk's draw.
    const from = r.batches.length;
    r.emit({ type: 'unloaded', cx: 3, cy: 0, cz: 2 });
    const batch = r.batches[from]!;
    expect(batch.chunks.map((c) => [c.kind, c.cx, c.cy, c.cz])).toEqual([['remove', 3, 0, 2]]);
    expect(batch.cover).toEqual([{ cx: 3, cz: 2 }]);
    expect(r.held.has(key(...house))).toBe(false);
    await r.settle();
    expect(r.cover.stats().columns).toBe(15);
    expect(r.cover.stats().jobs).toBe(jobsThen);
    // Closed with jobs out: they are given up, and their answers are not sent.
    const jobs = r.cover.stats().jobs;
    r.cover.setTable(voxelCoverTable({ materials: MATERIALS as never, dressings: DRESSINGS.slice(0, 3) }));
    await tick();
    expect(r.cover.stats().live).toBeGreaterThan(0);
    const sentBefore = r.batches.length;
    r.cover.close();
    expect(r.cover.stats().live).toBe(0);
    expect(r.cover.stats().columns).toBe(0);
    for (let i = 0; i < 40; i++) await tick();
    expect(r.batches.length).toBe(sentBefore);
    expect(r.cover.stats().jobs).toBe(jobs);
    // Nothing more is asked of a closed stream.
    r.cover.drawn(0, 0, 0, ALL_DERIVED_PARTS);
    r.cover.setTable(TABLE);
    await tick();
    expect(r.cover.stats().live).toBe(0);
  });

  it('hands each column\'s job only the keep-clear boxes within its reach, binned once when the list changes', { timeout: 120_000 }, async () => {
    const r = rig();
    await r.settle();
    const list = madeBoxes(5000);
    const from = r.inputs.length;
    r.cover.setClear(list);
    await r.settle();
    const asked = lastInputs(r.inputs.slice(from));
    // Every column holds boxes within its reach (the made boxes stand on the meadow too), so every column is asked again.
    expect(asked.size).toBe(16);
    for (const [k, input] of asked) {
      const [cx, cz] = k.split(',').map(Number) as [number, number];
      const want: number[] = [];
      for (let o = 0; o < list.boxes.length; o += 6) if (reaches(list.boxes, o, cx, cz)) want.push(...list.boxes.subarray(o, o + 6));
      expect(boxSet(input.clear), `column ${k}`).toEqual(boxSet(new Float32Array(want)));
      // A column 16 m a side with 8 m round it sees about 1/120 of a 400 m square's boxes, never the whole list.
      expect(want.length / 6).toBeLessThan(list.ids.length / 20);
    }
    // A box moved far from the world reaches no column: nothing is asked, and no job holds it.
    const moved = { ids: list.ids, boxes: list.boxes.slice() };
    const far = list.boxes.findIndex((_, i) => i % 6 === 0 && list.boxes[i]! > 200);
    moved.boxes[far] = 230;
    moved.boxes[far + 3] = 231;
    const jobs = r.cover.stats().jobs;
    r.cover.setClear(moved);
    await r.settle();
    expect(r.cover.stats().jobs).toBe(jobs);
    r.cover.close();
  });

  it('grows the same cover bytes with the binned boxes as with the whole list of 5,000, for a fraction of the box tests', { timeout: 180_000 }, async () => {
    const r = rig();
    await r.settle();
    const list = madeBoxes(5000);
    const from = r.inputs.length;
    r.cover.setClear(list);
    await r.settle();
    const asked = lastInputs(r.inputs.slice(from));
    let whole = 0;
    let binned = 0;
    let cleared = 0;
    for (let cx = 0; cx < 4; cx++)
      for (let cz = 0; cz < 4; cz++) {
        // Before: every job held the whole list (made here in this thread, as a job then did); after: what the stream sent.
        const before = new CountedBoxes(list.boxes);
        const want = fresh(r.store, cx, cz, TABLE, before);
        expectSame(r.held.get(key(cx, cz)), want, `column ${cx},${cz}`);
        const bin = asked.get(key(cx, cz))!.clear;
        const after = new CountedBoxes(bin ?? new Float32Array(0));
        expectSame(fresh(r.store, cx, cz, TABLE, after), want, `column ${cx},${cz} in this thread`);
        whole += before.reads;
        binned += after.reads;
        cleared += pointsOfAll(fresh(r.store, cx, cz, TABLE)) - pointsOfAll(want);
      }
    // The boxes keep some cover off (the comparison is of a list that does something), and the bins test a small share of the boxes.
    expect(cleared).toBeGreaterThan(0);
    expect(binned * 20).toBeLessThan(whole);
    r.cover.close();
  });
});
