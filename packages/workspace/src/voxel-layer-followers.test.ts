/**
 * A layer compile's far follow, on real files with the far cache built: a world-wide change compiled in batches
 * nearest the camera is rebuilt in far batches in the same order (the ring round the camera in the first rebuild,
 * every later one farther), each holding at most its batch rule's columns and one compile batch, never the world;
 * the last batch's far changes are built when the compile settles, not after the batch time. Counts, never time.
 */
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkGrid, createWorldStore, encodeColumnGrid, PAINT_GRID, readValue, recordValue, SHAPE_FULL, VOXEL_ROLE, type ChunkCoord, type VoxelRecord } from '@thirdlight/voxel';
import { hexToBytes } from '@thirdlight/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { zstdCompress } from './voxel-world-files';
import { manifestBytes, parseVoxelWorldManifest, readVoxelWorldManifest, writeVoxelWorld, VOXEL_WORLD_MANIFEST } from './voxel-world-manifest';
import { layerFolder, type VoxelLayer } from './voxel-world-layers';
import { inProcessFarJobs, type FarCacheJobs } from './voxel-far-jobs';
import { VoxelWorlds } from './voxel-worlds';

const grid = chunkGrid(32);
const WORLD_ID = 'b0112233445566778899aabbccddeeff';
const root = join(tmpdir(), `tl-layer-followers-${process.pid}-${Date.now().toString(36)}`);
afterAll(() => rmSync(root, { recursive: true, force: true }));

const air: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
const ROCK = recordValue(2, VOXEL_ROLE.terrain, SHAPE_FULL, 0);
const SAND = 9;
/** The ground: 20 × 4 chunk columns over two region columns, 8 cells deep. */
const COLS_X = 20;
const COLS_Z = 4;
/** The far follow's batch rule here: a rebuild at 40 chunk columns gathered (the time never reached). */
const FAR_BATCH = { columns: 40, ms: 600_000 };

/** A layered world on disk: the base a copy of the world grid's files, one paint layer with no file yet. */
function layeredWorld(): { projectDir: string; layers: VoxelLayer[] } {
  const projectDir = join(root, 'p');
  const worldDir = join(projectDir, 'voxels', 'w');
  mkdirSync(worldDir, { recursive: true });
  const s = createWorldStore(grid);
  for (let x = 0; x < COLS_X * 32; x++) for (let z = 0; z < COLS_Z * 32; z++) for (let y = 0; y < 8; y++) s.setVoxel(x, y, z, readValue(ROCK, air));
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
  return { projectDir, layers: layered.layers! as VoxelLayer[] };
}

/** The paint layer's grid of region column `rx`: sand at full weight over its first `cols` chunk columns of x. */
function paintGrid(rx: number, cols: number): Uint8Array {
  const tiles = Array.from({ length: cols * COLS_Z }, (_, i) => ({ tx: i % cols, tz: Math.floor(i / cols), tile: { kind: 'uniform' as const, values: [SAND, 255] } }));
  return encodeColumnGrid({ worldId: hexToBytes(WORLD_ID), layerId: 1, rx, rz: 0, edge: 32, footprint: 512, form: PAINT_GRID }, tiles, zstdCompress)!;
}

describe("a layer compile's far follow", () => {
  it('rebuilds a world-wide change in far batches nearest the camera first, each bounded, the last at settle', async () => {
    const { projectDir, layers } = layeredWorld();
    const real = inProcessFarJobs();
    const rebuilds: ChunkCoord[][] = [];
    const jobs: FarCacheJobs = {
      ...real,
      rebuild: (...a) => {
        rebuilds.push([...a[2]].map((c) => ({ cx: c.cx, cy: c.cy, cz: c.cz })));
        return real.rebuild(...a);
      },
    };
    const worlds = new VoxelWorlds({ projectDir: (id) => (id === 'p' ? projectDir : null), farJobs: jobs, farFollowBatch: FAR_BATCH });
    let info = await worlds.farInfo('p', 'w');
    for (let i = 0; i < 600 && !info.ok; i++) {
      await new Promise((ok) => setTimeout(ok, 20));
      info = await worlds.farInfo('p', 'w');
    }
    expect(info.ok).toBe(true);
    // The world opened with no compiled keys: its first compile is let finish before the change.
    const opened = (await worlds.layers.settled('p', 'w'))!.stats?.batchColumns.length ?? 0;
    await worlds.farSettled('p', 'w');
    rebuilds.length = 0;
    // The camera over the world's +x end.
    const fx = COLS_X - 1;
    const fz = 1;
    await worlds.layers.focus('p', 'w', [fx * 32 + 5, fz * 32 + 5]);
    const a = await worlds.layers.change('p', 'w', { layers: layers.map((l) => (l.id === 1 ? ({ ...l, files: ['c.0.0.vxc', 'c.1.0.vxc'] } as VoxelLayer) : l)), files: [{ layer: 1, name: 'c.0.0.vxc', bytes: paintGrid(0, 16) }, { layer: 1, name: 'c.1.0.vxc', bytes: paintGrid(1, COLS_X - 16) }], from: 1, boxes: [{ minX: 0, minY: 0, minZ: 0, maxX: COLS_X * 32 - 1, maxY: 7, maxZ: COLS_Z * 32 - 1 }] });
    expect(a.ok && (a as unknown as { layers: { queued: number } }).layers.queued).toBe(COLS_X * COLS_Z);
    const settled = (await worlds.layers.settled('p', 'w'))!;
    // The last far batch is started when the compile settles (its time is ten minutes), with no one asking for the cache.
    const gathered = (): number => rebuilds.reduce((n, r) => n + new Set(r.map((c) => `${c.cx},${c.cz}`)).size, 0);
    for (let i = 0; i < 600 && gathered() < COLS_X * COLS_Z; i++) await new Promise((ok) => setTimeout(ok, 20));
    expect(gathered()).toBe(COLS_X * COLS_Z);
    await worlds.farSettled('p', 'w');
    const batches = settled.stats!.batchColumns.slice(opened);
    expect(batches.length).toBeGreaterThan(1);
    const columnsOf = (r: readonly ChunkCoord[]): Set<string> => new Set(r.map((c) => `${c.cx},${c.cz}`));
    const ring = (k: string): number => {
      const [cx, cz] = k.split(',').map(Number);
      return Math.max(Math.abs(cx! - fx), Math.abs(cz! - fz));
    };
    expect(rebuilds.length).toBeGreaterThan(1);
    const sets = rebuilds.map(columnsOf);
    // The first rebuild holds the ring round the camera (the compile's first batch: 5 × 4 columns here, the world's end).
    expect(batches[0]).toBe(20);
    const ringColumns = Array.from({ length: COLS_X * COLS_Z }, (_, i) => `${i % COLS_X},${Math.floor(i / COLS_X)}`).filter((k) => ring(k) <= 4);
    expect(ringColumns.every((k) => sets[0]!.has(k))).toBe(true);
    // Every later rebuild lies no nearer than the one before it: the far field follows the camera's ring out.
    for (let i = 1; i < sets.length; i++) expect(Math.min(...[...sets[i]!].map(ring)), `rebuild ${i}`).toBeGreaterThanOrEqual(Math.max(...[...sets[i - 1]!].map(ring)));
    // Each held its batch rule's columns and one compile batch at most, never the world; together, every column once.
    for (const s of sets) expect(s.size).toBeLessThan(FAR_BATCH.columns + Math.max(...batches));
    expect(sets.reduce((n, s) => n + s.size, 0)).toBe(COLS_X * COLS_Z);
    expect(new Set(sets.flatMap((s) => [...s])).size).toBe(COLS_X * COLS_Z);
  }, 120_000);
});
