/**
 * A layered world's compile never waits behind its followers and keeps its threads busy through a write, on real
 * files: a far rebuild held open (the far jobs' rebuild waiting on the test) stops neither the compile's batches nor
 * a command, and once it lets go the far field still follows every batch to the world's revision; while the world's
 * queue is held, the runner folds the next batch (jobs in flight reach the threads it has) and holds no more than two
 * batches' answers. Counts and bytes, never time.
 */
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkGrid, createWorldStore, encodeColumnGrid, PAINT_GRID, readValue, recordValue, SHAPE_FULL, VOXEL_ROLE, type CellBox, type VoxelRecord } from '@thirdlight/voxel';
import { hexToBytes } from '@thirdlight/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { zstdCompress } from './voxel-world-files';
import { manifestBytes, parseVoxelWorldManifest, readVoxelWorldManifest, writeVoxelWorld, VOXEL_WORLD_MANIFEST } from './voxel-world-manifest';
import { layerFolder, type VoxelLayer } from './voxel-world-layers';
import { compiledLayers, regionColumnKey, SourceDigests } from './voxel-layer-keys';
import { writeCompiledKeys } from './voxel-layer-files';
import { foldLayerColumn } from './voxel-layer-column';
import { inProcessFarJobs, runLayerTaskHere, type FarCacheJobs } from './voxel-far-jobs';
import { farCacheDir, farCacheStale } from './voxel-far-cache';
import { farSnapshotDir } from './voxel-far-snapshot';
import { queued } from './voxel-world-open';
import { VoxelWorlds } from './voxel-worlds';

const grid = chunkGrid(32);
const WORLD_ID = 'c0112233445566778899aabbccddeeff';
const root = join(tmpdir(), `tl-layer-queue-${process.pid}-${Date.now().toString(36)}`);
afterAll(() => rmSync(root, { recursive: true, force: true }));

const air: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
const ROCK = recordValue(2, VOXEL_ROLE.terrain, SHAPE_FULL, 0);
const SAND = 9;
const MUD = 11;
/** Chunk columns along z; along x each world says. */
const COLS_Z = 4;
/** Chunk columns a region file holds along x. */
const REGION_COLS = 16;

/** A layered world of rock 8 cells deep over `colsX` × 4 chunk columns: the base a copy of its files, one paint layer with no file yet; compiled keys current. */
function layeredWorld(name: string, colsX: number): { projectDir: string; worldDir: string; layers: VoxelLayer[] } {
  const projectDir = join(root, name);
  const worldDir = join(projectDir, 'voxels', 'w');
  mkdirSync(worldDir, { recursive: true });
  const s = createWorldStore(grid);
  for (let x = 0; x < colsX * 32; x++) for (let z = 0; z < COLS_Z * 32; z++) for (let y = 0; y < 8; y++) s.setVoxel(x, y, z, readValue(ROCK, air));
  writeVoxelWorld(worldDir, { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, s);
  const m = readVoxelWorldManifest(worldDir);
  mkdirSync(join(worldDir, layerFolder(0)), { recursive: true });
  for (const f of m.regions) copyFileSync(join(worldDir, 'grid-0', f), join(worldDir, layerFolder(0), f));
  const layers = [
    { id: 0, kind: 'base', name: 'Base', on: true, files: [...m.regions], settings: {} },
    { id: 1, kind: 'paint', name: 'Sand', on: true, files: [], settings: { depthM: 1 } },
  ];
  const layered = parseVoxelWorldManifest({ ...JSON.parse(new TextDecoder().decode(manifestBytes(m))), layers, nextLayer: 2 });
  writeFileSync(join(worldDir, VOXEL_WORLD_MANIFEST), manifestBytes(layered));
  const keys = new Map<string, string>();
  for (const f of m.regions) {
    const [, rx, , rz] = f.split('.').map(Number);
    keys.set(f, regionColumnKey(worldDir, layered, compiledLayers(layered.layers!), rx!, rz!, new SourceDigests()));
  }
  writeCompiledKeys(worldDir, keys, null);
  return { projectDir, worldDir, layers: layered.layers! as VoxelLayer[] };
}

/** The paint layer's grid of region column `rx`: `material` at full weight over its first `cols` chunk columns of x (every z). */
function paintGrid(rx: number, cols: number, material: number): Uint8Array {
  const tiles = Array.from({ length: cols * COLS_Z }, (_, i) => ({ tx: i % cols, tz: Math.floor(i / cols), tile: { kind: 'uniform' as const, values: [material, 255] } }));
  return encodeColumnGrid({ worldId: hexToBytes(WORLD_ID), layerId: 1, rx, rz: 0, edge: 32, footprint: 512, form: PAINT_GRID }, tiles, zstdCompress)!;
}

/** The paint layer over the whole world (`material` everywhere), as a layer change of every column. */
function paintAll(layers: readonly VoxelLayer[], colsX: number, material: number): Parameters<VoxelWorlds['layers']['change']>[2] {
  const regions = Math.ceil(colsX / REGION_COLS);
  const names = Array.from({ length: regions }, (_, rx) => `c.${rx}.0.vxc`);
  return {
    layers: layers.map((l) => (l.id === 1 ? ({ ...l, files: names } as VoxelLayer) : l)),
    files: names.map((name, rx) => ({ layer: 1, name, bytes: paintGrid(rx, Math.min(REGION_COLS, colsX - rx * REGION_COLS), material) })),
    from: 1,
    boxes: [{ minX: 0, minY: 0, minZ: 0, maxX: colsX * 32 - 1, maxY: 7, maxZ: COLS_Z * 32 - 1 }],
  };
}

/** After {@link paintAll} with sand: chunk column (0, 0) painted mud instead, a change of that column alone (compiled inside its command). */
function mudAtCorner(): Parameters<VoxelWorlds['layers']['change']>[2] {
  const tiles = Array.from({ length: REGION_COLS * COLS_Z }, (_, i) => ({ tx: i % REGION_COLS, tz: Math.floor(i / REGION_COLS), tile: { kind: 'uniform' as const, values: [i === 0 ? MUD : SAND, 255] } }));
  const bytes = encodeColumnGrid({ worldId: hexToBytes(WORLD_ID), layerId: 1, rx: 0, rz: 0, edge: 32, footprint: 512, form: PAINT_GRID }, tiles, zstdCompress)!;
  const one: CellBox = { minX: 0, minY: 0, minZ: 0, maxX: 31, maxY: 7, maxZ: 31 };
  return { files: [{ layer: 1, name: 'c.0.0.vxc', bytes }], from: 1, boxes: [one] };
}

/** Every chunk column folded from scratch and compared with the compiled files: the cells that differ. */
function differs(worldDir: string, colsX: number): number {
  const m = readVoxelWorldManifest(worldDir);
  let cells = 0;
  for (let cx = 0; cx < colsX; cx++) {
    for (let cz = 0; cz < COLS_Z; cz++) {
      const rx = Math.floor(cx / REGION_COLS);
      cells += foldLayerColumn({ kind: 'column', worldDir, world: { worldId: m.worldId, edge: m.edge, layout: m.layout, footprint: m.footprint }, layers: m.layers!, compiled: m.regions.filter((f) => f.startsWith(`r.${rx}.`)), cx, cz }).cells;
    }
  }
  return cells;
}

const turns = async (n: number): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise<void>((ok) => setImmediate(ok));
};

describe("a layered world's compile and its followers", () => {
  it('writes batches and answers a command while a far rebuild is held open; the far field then follows every batch', async () => {
    const COLS_X = 20;
    const { projectDir, worldDir, layers } = layeredWorld('held', COLS_X);
    const real = inProcessFarJobs();
    let holding = false;
    let released = false;
    let release!: () => void;
    const gate = new Promise<void>((ok) => (release = ok));
    let entered!: () => void;
    const inRebuild = new Promise<void>((ok) => (entered = ok));
    const rebuilt = new Set<string>();
    const read: string[] = [];
    const jobs: FarCacheJobs = {
      ...real,
      rebuild: async (...a) => {
        read.push(a[0]);
        for (const c of a[2]) rebuilt.add(`${c.cx},${c.cz}`);
        if (holding) {
          holding = false;
          entered();
          await gate;
        }
        return real.rebuild(...a);
      },
    };
    // A far rebuild at 8 chunk columns gathered: the compile's first batch starts one.
    const worlds = new VoxelWorlds({ projectDir: (id) => (id === 'p' ? projectDir : null), farJobs: jobs, farFollowBatch: { columns: 8, ms: 600_000 } });
    let info = await worlds.farInfo('p', 'w');
    for (let i = 0; i < 600 && !info.ok; i++) {
      await new Promise((ok) => setTimeout(ok, 20));
      info = await worlds.farInfo('p', 'w');
    }
    expect(info.ok).toBe(true);
    await worlds.layers.focus('p', 'w', [(COLS_X - 1) * 32 + 5, 1 * 32 + 5]);
    rebuilt.clear();
    holding = true;
    const a = await worlds.layers.change('p', 'w', paintAll(layers, COLS_X, SAND));
    expect(a.ok && (a as unknown as { layers: { queued: number } }).layers.queued).toBe(COLS_X * COLS_Z);
    await inRebuild;
    const w = worlds.worlds.openNow('p', 'w')!;
    const before = worlds.layers.compiler.stats(w)!.batches;
    // The rebuild is held: the compile goes on to the end, batch by batch, through the world's queue.
    const settled = (await worlds.layers.settled('p', 'w'))!;
    expect(released).toBe(false);
    expect(settled.pending).toEqual({ columns: 0, regions: 0 });
    expect(settled.stats!.batches - before).toBeGreaterThan(0);
    // A command (a layer change compiled inside it, one chunk column) is answered while the rebuild is held.
    const command = await worlds.layers.change('p', 'w', mudAtCorner());
    expect(command.ok ? null : command.error).toBeNull();
    expect((command as unknown as { layers: { queued: number } }).layers.queued).toBe(0);
    expect(released).toBe(false);
    // The rebuild read the world's files linked as they stood, not the world's folder.
    expect(read[read.length - 1]).toBe(farSnapshotDir(farCacheDir(projectDir, 'w')));
    released = true;
    release();
    await worlds.farSettled('p', 'w');
    // Every column the compile wrote was rebuilt, and the far cache stands at the world's revision.
    expect(rebuilt.size).toBe(COLS_X * COLS_Z);
    expect(farCacheStale(farCacheDir(projectDir, 'w'), readVoxelWorldManifest(worldDir))).toBeNull();
    expect(existsSync(farSnapshotDir(farCacheDir(projectDir, 'w')))).toBe(false);
    expect(differs(worldDir, COLS_X)).toBe(0);
    worlds.close();
  }, 120_000);

  it('hands what changed during a whole far build to the far follow when it lands: a command is answered while that rebuild is held', async () => {
    const COLS_X = 20;
    const { projectDir, worldDir, layers } = layeredWorld('landing', COLS_X);
    const real = inProcessFarJobs();
    let releaseBuild!: () => void;
    const buildGate = new Promise<void>((ok) => (releaseBuild = ok));
    let building!: () => void;
    const inBuild = new Promise<void>((ok) => (building = ok));
    let releaseRebuild!: () => void;
    const rebuildGate = new Promise<void>((ok) => (releaseRebuild = ok));
    let rebuilding!: () => void;
    const inRebuild = new Promise<void>((ok) => (rebuilding = ok));
    const read: string[] = [];
    const jobs: FarCacheJobs = {
      ...real,
      build: async (...a) => {
        building();
        await buildGate;
        return real.build(...a);
      },
      rebuild: async (...a) => {
        read.push(a[0]);
        rebuilding();
        await rebuildGate;
        return real.rebuild(...a);
      },
    };
    const worlds = new VoxelWorlds({ projectDir: (id) => (id === 'p' ? projectDir : null), farJobs: jobs });
    // The whole build begins (held), then the world is painted all over while it runs.
    expect((await worlds.farInfo('p', 'w')).ok).toBe(false);
    await inBuild;
    const a = await worlds.layers.change('p', 'w', paintAll(layers, COLS_X, SAND));
    expect(a.ok).toBe(true);
    await worlds.layers.settled('p', 'w');
    releaseBuild();
    // It lands; its catch-up is the follow's rebuild, on the files linked as they stood, outside the queue.
    await inRebuild;
    expect(read).toEqual([farSnapshotDir(farCacheDir(projectDir, 'w'))]);
    const command = await worlds.layers.change('p', 'w', mudAtCorner());
    expect(command.ok ? null : command.error).toBeNull();
    expect(read).toHaveLength(1);
    releaseRebuild();
    await worlds.farSettled('p', 'w');
    expect(farCacheStale(farCacheDir(projectDir, 'w'), readVoxelWorldManifest(worldDir))).toBeNull();
    expect(differs(worldDir, COLS_X)).toBe(0);
    worlds.close();
  }, 120_000);

  it("folds the next batch while the world's queue holds a batch's write: jobs in flight reach the threads, two batches held at most", async () => {
    const COLS_X = 40;
    const THREADS = 4;
    const { projectDir, worldDir, layers } = layeredWorld('pipelined', COLS_X);
    let jobs = 0;
    const farJobs: FarCacheJobs = {
      ...inProcessFarJobs(),
      // Each fold answers on a later turn, as a thread's does: several are in flight at once.
      layers: (task) => {
        jobs++;
        return new Promise((ok) => setImmediate(() => ok(runLayerTaskHere(task))));
      },
      layerThreads: THREADS,
    };
    const worlds = new VoxelWorlds({ projectDir: (id) => (id === 'p' ? projectDir : null), farJobs });
    await worlds.layers.focus('p', 'w', [10 * 32 + 5, 1 * 32 + 5]);
    const a = await worlds.layers.change('p', 'w', paintAll(layers, COLS_X, SAND));
    expect(a.ok && (a as unknown as { layers: { queued: number } }).layers.queued).toBe(COLS_X * COLS_Z);
    // A command holds the world's queue before the first batch is written.
    const w = worlds.worlds.openNow('p', 'w')!;
    let release!: () => void;
    const gate = new Promise<void>((ok) => (release = ok));
    void queued(w, () => gate);
    // Until the runner stops starting folds (its batches written: none; its answers held: two batches' at most).
    let seen = -1;
    for (let i = 0; i < 400 && seen !== jobs; i++) {
      seen = jobs;
      await turns(50);
    }
    const ring = 9 * COLS_Z;
    const stats = worlds.layers.compiler.stats(w)!;
    expect(stats.batches).toBe(0);
    expect(stats.peakInFlight).toBe(THREADS);
    // The first batch (the ring round the camera) folded, and the next folded while its write waited.
    expect(jobs).toBeGreaterThan(ring);
    expect(jobs).toBeLessThanOrEqual(ring + 64);
    expect(jobs).toBeLessThan(COLS_X * COLS_Z);
    release();
    const settled = (await worlds.layers.settled('p', 'w'))!;
    expect(settled.stats!.batchColumns[0]).toBe(ring);
    expect(settled.stats!.batchColumns.reduce((n, k) => n + k, 0)).toBe(COLS_X * COLS_Z);
    expect(settled.pending).toEqual({ columns: 0, regions: 0 });
    expect(differs(worldDir, COLS_X)).toBe(0);
    worlds.close();
  }, 120_000);
});
