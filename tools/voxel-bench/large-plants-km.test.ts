/**
 * The large-plant set of a world of 1 km², made once and cached on disk as
 * the benches' worlds are: every tile made on the far cache worker's threads
 * (the backend's worker script bundled, its `plants` jobs), a tile's bytes
 * the same as this thread makes them, and every plant stamped by the prop
 * overlay's writer. Records the time and the plant count; asserts no bound.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import esbuild from 'esbuild';
import { decodePlantTile, type DressingSpecies, type VoxelCoverTable } from '@thirdlight/project-model';
import { createWorldStore, propStampBox, type PropPlace } from '@thirdlight/voxel';
import { plantTileJob, propChunkWrites, worldPlantTiles, writeVoxelWorld, type PlantTileResult, type PlantTileTask, type PropPlacement } from '@thirdlight/workspace';
import { threadPoolRun } from '../../packages/backend/src/far-cache-threads';
import { benchDir } from './bench-dirs';
import { testTreeGlb } from './prop-stamp-models';
import { grid, MATS, placeAt, stampOf } from './prop-world';
import { REPO } from './stream-node';
import { generatorDigest, loadAreaCached } from './world-cache';
import { MAT } from './world-kit';
import { plainWorld } from './worlds';

const SIDE = 2000; // cells: 1 km
const TREE: DressingSpecies = { model: 'tree', class: 'large', density: 0.004, spacing: 9, scale: [0.5, 1.5] };
const TABLE: VoxelCoverTable = { dressings: [{ dressingId: 'woods', species: [TREE] }], materials: [[MAT.grass, 0]] };

/** The 1 km² world's folder, written once a generator digest (a world folder is plain files: read again on every run). */
function kmWorld(): string {
  const dir = join(benchDir('plant-worlds'), `plain-${SIDE}-${generatorDigest()}`);
  if (existsSync(join(dir, 'world.json'))) return dir;
  const store = createWorldStore(grid);
  loadAreaCached(plainWorld({ footprint: SIDE }).grids[0]!, store, 0, 0, SIDE, SIDE);
  writeVoxelWorld(dir, { worldId: '1b2c3d4e5f60718293a4b5c6d7e8f901', edge: 32, layout: 'stacked', footprint: 512 }, store);
  return dir;
}

describe('the large-plant set of a 1 km² world', () => {
  it('is made on the far cache worker\'s threads, the same bytes as in this thread, and stamped by the overlay writer', async () => {
    const t0 = performance.now();
    const dir = kmWorld();
    const tWorld = performance.now() - t0;
    const tiles = worldPlantTiles(dir, []);
    expect(tiles.length).toBe(16);
    const tasks: PlantTileTask[] = tiles.map((tile) => ({ worldDir: dir, grids: [], tile, table: TABLE, whole: new Int32Array(0) }));
    const outFile = join(REPO, 'dist', 'voxel-bench', `far-cache-worker-${process.pid}.mjs`);
    await esbuild.build({ entryPoints: [join(REPO, 'packages', 'backend', 'src', 'far-cache-worker.ts')], bundle: true, platform: 'node', format: 'esm', target: 'node22', outfile: outFile, logLevel: 'warning', external: ['esbuild'] });
    const t1 = performance.now();
    const made: PlantTileResult[] = [];
    for await (const r of threadPoolRun<PlantTileTask, PlantTileResult>(new URL(`file://${outFile}`), 'plants', tasks)) made.push(r);
    const tTiles = performance.now() - t1;
    expect(made.length).toBe(16);
    const plants = made.flatMap((r) => (r.bytes === null ? [] : [...decodePlantTile(new Uint8Array(r.bytes)).plants]));
    expect(plants.length).toBeGreaterThan(0);
    // Two tiles made again in this thread: the same bytes.
    for (const i of [0, 9]) {
      const mine = plantTileJob(tasks[i]!);
      const theirs = made.find((r) => r.tile[0] === mine.tile[0] && r.tile[1] === mine.tile[1])!;
      expect(Buffer.from(theirs.bytes!).equals(Buffer.from(mine.bytes!)), `tile ${mine.tile}`).toBe(true);
    }
    // Every plant stamped (the test tree) by the overlay writer, from no cells.
    const stamp = stampOf(testTreeGlb({ kind: 'dense' }));
    const after = new Map<string, PropPlacement>();
    for (const p of plants) {
      const place: PropPlace = placeAt([p.at[0], p.at[1], p.at[2]], p.yaw, p.scale);
      const box = propStampBox(stamp, place);
      const id = `plant:${p.dressing}:${p.species}:${p.key[0]},${p.key[1]}`;
      after.set(id, { entityId: id, lattice: 0, place, stamp, materials: MATS, lo: box.lo, hi: box.hi, key: JSON.stringify([0, place]) });
    }
    const t2 = performance.now();
    const plan = propChunkWrites(grid, new Map(), after);
    for (const w of plan.writes) void w.cells;
    const tStamp = performance.now() - t2;
    const tileMs = made.map((r) => r.ms);
    console.info(`[plants] 1 km² (${tiles.length} tiles, world ${tWorld.toFixed(0)} ms to make or read): ${plants.length} plants; tiles ${tTiles.toFixed(0)} ms on the worker threads (a tile ${Math.min(...tileMs).toFixed(0)}-${Math.max(...tileMs).toFixed(0)} ms); stamped ${plan.writes.length} chunks in ${tStamp.toFixed(0)} ms`);
  }, 540_000);
});
