/**
 * The compile runner of layered worlds, on real files: a change dirties
 * exactly its chunk columns grown by reach; a small one compiles inside its
 * command, a large one in batches nearest the focus (the ring round it
 * first, a moved focus re-ordering the rest); every compiled column equals
 * the uncached fold; a cache hit folds only the layers from the selected one
 * up and gives the same bytes; the cache keeps to its budget; a runner
 * stopped mid-way finishes at the next open; an untouched region's compiled
 * file is a hard link to the base's; what is held at once is the columns in
 * flight. Counts and bytes, never time.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkGrid, createWorldStore, encodeColumnGrid, PAINT_GRID, readValue, recordValue, SHAPE_FULL, VOXEL_ROLE, type CellBox, type PaletteStore, type VoxelRecord } from '@thirdlight/voxel';
import { hexToBytes } from '@thirdlight/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { RegionWorld, zstdCompress } from './voxel-world-files';
import { manifestBytes, parseVoxelWorldManifest, readVoxelWorldManifest, writeVoxelWorld, VOXEL_WORLD_MANIFEST } from './voxel-world-manifest';
import { layerFolder, type VoxelLayer } from './voxel-world-layers';
import { COMPILED_KEYS_FILE, layerCacheDir, readCompiledKeys, readLayerCacheKeys, writeCompiledKeys } from './voxel-layer-files';
import { compiledLayers, layerDirtyColumns, regionColumnKey, SourceDigests } from './voxel-layer-keys';
import { foldLayerColumn } from './voxel-layer-column';
import { VoxelWorlds } from './voxel-worlds';
import type { VoxelCommandApplied } from './voxel-world-answers';

const grid = chunkGrid(32);
const WORLD_ID = 'a0112233445566778899aabbccddeeff';
const root = join(tmpdir(), `tl-layer-runner-${process.pid}-${Date.now().toString(36)}`);
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;

const r: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
const ROCK = recordValue(2, VOXEL_ROLE.terrain, SHAPE_FULL, 0);
const SAND = 9;
const MUD = 11;
/** The ground: 640 × 128 cells (20 × 4 chunk columns over two region columns), 8 cells deep. */
const COLS_X = 20;
const COLS_Z = 4;

/** A layered world on disk: the base (a copy or links of the world grid's files), an empty sculpt layer, two paint layers; compiled keys current unless `keys` is false. */
function layeredWorld(o: { link?: boolean; keys?: boolean } = {}): { projectDir: string; worldDir: string; layers: VoxelLayer[] } {
  const projectDir = join(root, `p${++n}`);
  const worldDir = join(projectDir, 'voxels', 'w');
  mkdirSync(worldDir, { recursive: true });
  const s = createWorldStore(grid);
  for (let x = 0; x < COLS_X * 32; x++) for (let z = 0; z < COLS_Z * 32; z++) for (let y = 0; y < 8; y++) s.setVoxel(x, y, z, readValue(ROCK, r));
  writeVoxelWorld(worldDir, { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, s);
  const m = readVoxelWorldManifest(worldDir);
  mkdirSync(join(worldDir, layerFolder(0)), { recursive: true });
  for (const f of m.regions) copyFileSync(join(worldDir, 'grid-0', f), join(worldDir, layerFolder(0), f));
  const layers = [
    { id: 0, kind: 'base', name: 'Base', on: true, files: [...m.regions], settings: {} },
    { id: 1, kind: 'sculpt', name: 'Hand edits', on: true, files: [], settings: {} },
    { id: 2, kind: 'paint', name: 'Sand', on: true, files: [], settings: { depthM: 1 } },
    { id: 3, kind: 'paint', name: 'Mud', on: true, files: [], settings: { depthM: 1 } },
  ];
  const json = { ...JSON.parse(new TextDecoder().decode(manifestBytes(m))), layers, nextLayer: 4 };
  const layered = parseVoxelWorldManifest(json);
  writeFileSync(join(worldDir, VOXEL_WORLD_MANIFEST), manifestBytes(layered));
  if (o.keys !== false) {
    const keys = new Map<string, string>();
    for (const f of m.regions) {
      const [, rx, , rz] = f.split('.').map(Number);
      keys.set(f, regionColumnKey(worldDir, layered, compiledLayers(layered.layers!), rx!, rz!, new SourceDigests()));
    }
    writeCompiledKeys(worldDir, keys, null);
  }
  return { projectDir, worldDir, layers: layered.layers! as VoxelLayer[] };
}

/** A paint layer's grid of one region: `material` at full weight over the chunk columns `tiles` gives (region tile coordinates). */
function paintGrid(layerId: number, rx: number, material: number | ((tx: number, tz: number) => number), tiles: ReadonlyArray<readonly [number, number]>): Uint8Array {
  const at = typeof material === 'number' ? () => material : material;
  return encodeColumnGrid({ worldId: hexToBytes(WORLD_ID), layerId, rx, rz: 0, edge: 32, footprint: 512, form: PAINT_GRID }, tiles.map(([tx, tz]) => ({ tx, tz, tile: { kind: 'uniform' as const, values: [at(tx, tz), 255] } })), zstdCompress)!;
}

const allTiles = (cols: number): Array<[number, number]> => Array.from({ length: cols * COLS_Z }, (_, i) => [i % cols, Math.floor(i / cols)]);
const WHOLE: CellBox = { minX: 0, minY: 0, minZ: 0, maxX: COLS_X * 32 - 1, maxY: 7, maxZ: COLS_Z * 32 - 1 };

/** The stack with paint layer `id` listing `files`. */
const withFiles = (layers: readonly VoxelLayer[], id: number, files: string[]): VoxelLayer[] => layers.map((l) => (l.id === id ? ({ ...l, files } as VoxelLayer) : l));

/** Every chunk column folded from scratch and compared with the compiled files: the cells that differ. */
function differs(worldDir: string): number {
  const m = readVoxelWorldManifest(worldDir);
  let cells = 0;
  for (let cx = 0; cx < COLS_X; cx++) {
    for (let cz = 0; cz < COLS_Z; cz++) {
      const rx = Math.floor(cx / 16);
      const out = foldLayerColumn({ kind: 'column', worldDir, world: { worldId: m.worldId, edge: m.edge, layout: m.layout, footprint: m.footprint }, layers: m.layers!, compiled: m.regions.filter((f) => f.startsWith(`r.${rx}.`)), cx, cz });
      cells += out.cells;
    }
  }
  return cells;
}

const worldsOf = (projectDir: string, feed?: (c: VoxelCommandApplied) => void, extra: Partial<ConstructorParameters<typeof VoxelWorlds>[0]> = {}): VoxelWorlds => new VoxelWorlds({ projectDir: (id) => (id === 'p' ? projectDir : null), onLayersCompiled: (_p, c) => feed?.(c), ...extra });

describe('dirty columns', () => {
  it('a box dirties exactly the chunk columns it meets, grown by the reach of the layers above the change', () => {
    const { layers } = layeredWorld();
    const box = (x0: number, x1: number): CellBox[] => [{ minX: x0, minY: 0, minZ: 0, maxX: x1, maxY: 3, maxZ: 31 }];
    expect([...layerDirtyColumns(layers, 2, box(32, 63), 32)]).toEqual(['1,0']);
    expect(layerDirtyColumns(layers, 2, box(10, 70), 32).size).toBe(3);
    // A layer above that reads the composite round each cell (a biome's rules, 16 columns) grows the box by that each way.
    const above = [...layers, { id: 9, kind: 'biome', name: 'Biomes', on: true, files: [], settings: { blend: { widthM: 12, jitterM: 3, seed: 1 }, biomes: [], nextBiome: 1 } } as unknown as VoxelLayer];
    expect([...layerDirtyColumns(above, 2, box(32, 63), 32)].sort()).toEqual(['0,-1', '0,0', '0,1', '1,-1', '1,0', '1,1', '2,-1', '2,0', '2,1']);
    // Off, it reads nothing.
    expect(layerDirtyColumns(above.map((l) => (l.id === 9 ? { ...l, on: false } : l)), 2, box(32, 63), 32).size).toBe(1);
  });
});

describe('the compile runner', () => {
  it('compiles a small change inside its command, the same bytes as the uncached fold', async () => {
    const { projectDir, worldDir, layers } = layeredWorld();
    const worlds = worldsOf(projectDir);
    const a = await worlds.layers.change('p', 'w', { layers: withFiles(layers, 2, ['c.0.0.vxc']), files: [{ layer: 2, name: 'c.0.0.vxc', bytes: paintGrid(2, 0, SAND, [[3, 2]]) }], from: 2, boxes: [{ minX: 96, minY: 0, minZ: 64, maxX: 127, maxY: 7, maxZ: 95 }] });
    expect(a.ok ? null : a.error).toBeNull();
    if (!a.ok) return;
    expect((a as unknown as { layers: { queued: number } }).layers.queued).toBe(0);
    // The column's top cell (row 7) painted: one chunk changed, 32 × 32 cells (a paint of 1 m reaches two cells: 7 and 6).
    expect(a.chunks).toEqual([[3, 0, 2]]);
    expect(a.cells).toBe(32 * 32 * 2);
    const settled = await worlds.layers.settled('p', 'w');
    expect(settled?.stats).toMatchObject({ inCommand: 1, batches: 0, columns: 1 });
    expect(differs(worldDir)).toBe(0);
    // Its region's key is written once nothing of it waits: the world opens current.
    const fresh = worldsOf(projectDir);
    expect((await fresh.layers.settled('p', 'w'))?.stats?.columns ?? 0).toBe(0);
  });

  it('writes a large change in batches: the ring round the focus first, a moved focus re-ordering the rest', async () => {
    const { projectDir, worldDir, layers } = layeredWorld();
    const batches: Array<ReadonlyArray<readonly [number, number, number]>> = [];
    let worlds!: VoxelWorlds;
    worlds = worldsOf(projectDir, (c) => {
      batches.push(c.chunks);
      // After the first batch the camera flies to the world's corner.
      if (batches.length === 1) worlds.layers.compiler.focus(worlds.worlds.openNow('p', 'w')!, [0, 0]);
    });
    await worlds.layers.focus('p', 'w', [10 * 32 + 5, 4 * 32 + 5]);
    const a = await worlds.layers.change('p', 'w', { layers: withFiles(layers, 2, ['c.0.0.vxc', 'c.1.0.vxc']), files: [{ layer: 2, name: 'c.0.0.vxc', bytes: paintGrid(2, 0, SAND, allTiles(16)) }, { layer: 2, name: 'c.1.0.vxc', bytes: paintGrid(2, 1, SAND, allTiles(16).filter(([tx]) => tx < 4)) }], from: 2, boxes: [WHOLE] });
    expect(a.ok && (a as unknown as { layers: { queued: number } }).layers.queued).toBe(COLS_X * COLS_Z);
    const settled = (await worlds.layers.settled('p', 'w'))!;
    const ring = (c: readonly [number, number, number], fx: number, fz: number): number => Math.max(Math.abs(c[0] - fx), Math.abs(c[2] - fz));
    // The first batch: every column within 4 of (10, 4), and nothing else (9 × 4 here: the world is 4 columns deep).
    expect(batches[0]!.length).toBe(36);
    expect(batches[0]!.every((c) => ring(c, 10, 4) <= 4)).toBe(true);
    // Then the ring round the new focus, whole, in the first batch begun after the move: the batch folding while the
    // first was written (the next batch folds during a write) ends with what it took by the old order.
    const moved = batches.findIndex((b, i) => i > 0 && b.length === 5 * 4 && b.every((c) => ring(c, 0, 0) <= 4));
    expect(moved === 1 || moved === 2).toBe(true);
    if (moved === 2) expect(batches[1]!.every((c) => ring(c, 0, 0) > 4)).toBe(true);
    // Then 64 columns a batch at most, nearest first.
    expect(settled.stats!.batchColumns.slice(moved + 1).every((k) => k <= 64)).toBe(true);
    expect(settled.stats!.batchColumns.reduce((s, k) => s + k, 0)).toBe(COLS_X * COLS_Z);
    expect(settled.pending).toEqual({ columns: 0, regions: 0 });
    expect(differs(worldDir)).toBe(0);
    // Held at once: the columns in flight (one a thread here), each a column of 32 × 32 × 32 cells (no ring).
    expect(settled.stats!.peakInFlight).toBe(1);
    expect(settled.stats!.peakHeldCells).toBe(32 * 32 * 32);
    // Both regions' keys written, after their files.
    const keys = readCompiledKeys(worldDir)!;
    expect([...keys.keys()].sort()).toEqual(readVoxelWorldManifest(worldDir).regions);
  });

  it('writes a large change without loading the region files; one in memory already holds what its file does', async () => {
    const { projectDir, worldDir, layers } = layeredWorld();
    const worlds = worldsOf(projectDir);
    await worlds.layers.settled('p', 'w');
    const world = worlds.worlds.openNow('p', 'w')!.world;
    await world.ensure([{ cx: 0, cy: 0, cz: 0 }]);
    expect(world.counters.loads).toBe(1);
    await worlds.layers.change('p', 'w', { layers: withFiles(layers, 2, ['c.0.0.vxc', 'c.1.0.vxc']), files: [{ layer: 2, name: 'c.0.0.vxc', bytes: paintGrid(2, 0, SAND, allTiles(16)) }, { layer: 2, name: 'c.1.0.vxc', bytes: paintGrid(2, 1, SAND, allTiles(4)) }], from: 2, boxes: [WHOLE] });
    expect((await worlds.layers.settled('p', 'w'))!.stats!.columns).toBe(COLS_X * COLS_Z);
    expect(differs(worldDir)).toBe(0);
    expect([world.counters.loads, world.loaded(0, 0, 0, 0), world.loaded(0, 16, 0, 0)]).toEqual([1, true, false]);
    const files = (await RegionWorld.open(join(worldDir, 'grid-0'), world.opts, readVoxelWorldManifest(worldDir).regions)).world;
    const top = (s: PaletteStore, cx: number): number => s.voxelAt(cx * 32 + 5, 7, 5, r).material;
    expect([top(world.store, 3), top(files.store, 3), top(files.store, 18)]).toEqual([SAND, SAND, SAND]);
    for (let cx = 0; cx < 16; cx++) for (let cz = 0; cz < COLS_Z; cz++) expect(world.store.encodeChunk(cx, 0, cz)).toEqual(files.store.encodeChunk(cx, 0, cz));
  });

  it('a runner stopped mid-way finishes the stale regions when the world opens again', async () => {
    const { projectDir, worldDir, layers } = layeredWorld();
    let worlds!: VoxelWorlds;
    let landed = 0;
    worlds = worldsOf(projectDir, () => {
      // The backend stops after the first batch.
      if (++landed === 1) worlds.close('p');
    });
    await worlds.layers.focus('p', 'w', [0, 0]);
    const keysBefore = readFileSync(join(worldDir, COMPILED_KEYS_FILE));
    await worlds.layers.change('p', 'w', { layers: withFiles(layers, 3, ['c.0.0.vxc', 'c.1.0.vxc']), files: [{ layer: 3, name: 'c.0.0.vxc', bytes: paintGrid(3, 0, MUD, allTiles(16)) }, { layer: 3, name: 'c.1.0.vxc', bytes: paintGrid(3, 1, MUD, allTiles(4)) }], from: 3, boxes: [WHOLE] });
    await new Promise((ok) => setTimeout(ok, 50));
    expect(landed).toBe(1);
    expect(differs(worldDir)).toBeGreaterThan(0);
    // Neither region finished: no key moved.
    expect(readFileSync(join(worldDir, COMPILED_KEYS_FILE))).toEqual(keysBefore);
    const again = worldsOf(projectDir);
    const settled = (await again.layers.settled('p', 'w'))!;
    expect(settled.stats!.columns).toBe(2 * 16 * 16);
    expect(differs(worldDir)).toBe(0);
    expect(readFileSync(join(worldDir, COMPILED_KEYS_FILE))).not.toEqual(keysBefore);
    // Current now: a third open compiles nothing.
    const third = worldsOf(projectDir);
    expect((await third.layers.settled('p', 'w'))!.stats?.columns ?? 0).toBe(0);
  });

  it('links an untouched compiled region to the base layer file, and keeps a changed one its own', async () => {
    const { projectDir, worldDir } = layeredWorld({ keys: false });
    const worlds = worldsOf(projectDir);
    const settled = (await worlds.layers.settled('p', 'w'))!;
    // No key: both regions compiled at open, nothing changed, both files linked.
    expect(settled.stats!.columns).toBe(2 * 16 * 16);
    expect(settled.stats!.links).toBe(2);
    for (const f of readVoxelWorldManifest(worldDir).regions) expect(statSync(join(worldDir, 'grid-0', f)).ino).toBe(statSync(join(worldDir, layerFolder(0), f)).ino);
    expect(existsSync(join(worldDir, COMPILED_KEYS_FILE))).toBe(true);
  });
});

describe('the cache below the selected layer', () => {
  it('a hit folds only the layers from the selected one up, the same bytes as the uncached fold; a change below drops it', async () => {
    const { projectDir, worldDir, layers } = layeredWorld();
    const worlds = worldsOf(projectDir);
    // Sand under the selected layer first, compiled.
    let stack = withFiles(layers, 2, ['c.0.0.vxc', 'c.1.0.vxc']);
    await worlds.layers.change('p', 'w', { layers: stack, files: [{ layer: 2, name: 'c.0.0.vxc', bytes: paintGrid(2, 0, SAND, allTiles(16)) }, { layer: 2, name: 'c.1.0.vxc', bytes: paintGrid(2, 1, SAND, allTiles(4)) }], from: 2, boxes: [WHOLE] });
    await worlds.layers.settled('p', 'w');
    await worlds.layers.select('p', 'w', 3);
    const cached = (await worlds.layers.settled('p', 'w'))!;
    expect(cached.stats!.cacheRegions).toBe(2);
    expect([...readLayerCacheKeys(projectDir, 'w', 3)!.keys()].sort()).toEqual(['r.0.0.0.vxr', 'r.1.0.0.vxr']);
    const before = { ...cached.stats! };
    // Mud on the selected layer, over 8 columns: each starts from the cache and folds the selected layer alone.
    stack = withFiles(stack, 3, ['c.0.0.vxc']);
    await worlds.layers.change('p', 'w', { layers: stack, files: [{ layer: 3, name: 'c.0.0.vxc', bytes: paintGrid(3, 0, MUD, allTiles(8).slice(0, 8)) }], from: 3, boxes: [{ minX: 0, minY: 0, minZ: 0, maxX: 255, maxY: 7, maxZ: 31 }] });
    const after = (await worlds.layers.settled('p', 'w'))!.stats!;
    expect(after.cacheHits - before.cacheHits).toBe(8);
    expect(after.evaluated - before.evaluated).toBe(8);
    expect(differs(worldDir)).toBe(0);
    // A change below the selected layer drops the cache where it reaches (and makes it again).
    await worlds.layers.change('p', 'w', { files: [{ layer: 2, name: 'c.0.0.vxc', bytes: paintGrid(2, 0, (tx, tz) => (tx === 0 && tz === 0 ? MUD : SAND), allTiles(16)) }], from: 2, boxes: [{ minX: 0, minY: 0, minZ: 0, maxX: 31, maxY: 7, maxZ: 31 }] });
    const dropped = (await worlds.layers.settled('p', 'w'))!.stats!;
    expect(dropped.cacheDropped - after.cacheDropped).toBe(1);
    expect(dropped.cacheRegions - after.cacheRegions).toBe(1);
    expect(differs(worldDir)).toBe(0);
    // Only the selected layer's cache is kept: selecting another drops it.
    await worlds.layers.select('p', 'w', 2);
    await worlds.layers.settled('p', 'w');
    expect(existsSync(layerCacheDir(projectDir, 'w', 3))).toBe(false);
  });

  it('keeps to its byte budget, least recently used region dropped first', async () => {
    const { projectDir, layers } = layeredWorld();
    const one = worldsOf(projectDir);
    await one.layers.change('p', 'w', { layers: withFiles(layers, 2, ['c.0.0.vxc']), files: [{ layer: 2, name: 'c.0.0.vxc', bytes: paintGrid(2, 0, SAND, allTiles(16)) }], from: 2, boxes: [WHOLE] });
    await one.layers.select('p', 'w', 3);
    await one.layers.settled('p', 'w');
    const dir = layerCacheDir(projectDir, 'w', 3);
    const sizes = readdirSync(dir).filter((f) => f.endsWith('.vxr')).map((f) => statSync(join(dir, f)).size);
    expect(sizes.length).toBe(2);
    one.close();
    // A budget for one region and a bit: the second region made drops the first.
    rmSync(dir, { recursive: true, force: true });
    const tight = worldsOf(projectDir, undefined, { layerCacheBudgetBytes: Math.max(...sizes) + 1 });
    await tight.layers.focus('p', 'w', [0, 0]);
    await tight.layers.select('p', 'w', 3);
    const s = (await tight.layers.settled('p', 'w'))!.stats!;
    expect(s.cacheRegions).toBe(2);
    expect(s.cacheDropped).toBe(1);
    // The nearer region was made first, so it went: the farther one is kept.
    expect([...readLayerCacheKeys(projectDir, 'w', 3)!.keys()]).toEqual(['r.1.0.0.vxr']);
    expect(readdirSync(dir).filter((f) => f.endsWith('.vxr'))).toEqual(['r.1.0.0.vxr']);
  });
});
