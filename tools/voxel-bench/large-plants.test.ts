/**
 * The large-plant set made from a world's files: a tile's list is the same
 * made in any tile order and in a worker_threads worker running the
 * workspace's tile job bundled; plants of a [0.5, 1.5] species stand at the
 * sizes of their range, turned by the range of the species' yaw, and each
 * stamps at its own size (the stamp's sapling check, run through the set:
 * whole cells against the 1× stamp's within the edge allowance, the trunk
 * whole in every row); hand-placed props' whole cells keep a plant off;
 * the spacing keeps the plants apart. The world is a square of ground round
 * the corner where four tiles meet, so every tile holds plants near its edges.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import esbuild from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decodePlantTile, PLANT_TILE_M, type DressingSpecies, type LargePlant, type VoxelCoverTable } from '@thirdlight/project-model';
import { createWorldStore, recordValue, SHAPE_FULL, VOXEL_ROLE } from '@thirdlight/voxel';
import { plantTileJob, writeVoxelWorld, type PlantTileTask } from '@thirdlight/workspace';
import { testTreeGlb, TEST_TREE } from './prop-stamp-models';
import { cellsOf, DEG, grid, M, placeAt, stampOf, wholeOf } from './prop-world';
import { REPO } from './stream-node';
import { loadAreaCached } from './world-cache';
import { MAT } from './world-kit';
import { plainWorld } from './worlds';

/** The ground (cells): a square of the plain world 128 m a side round the corner where four tiles meet (256 m, 256 m). */
const AREA = { lo: 384, hi: 640 };
const TREE: DressingSpecies = { model: 'tree', class: 'large', density: 0.02, spacing: 6, scale: [0.5, 1.5], yaw: 360 };
const table = (species: DressingSpecies = TREE): VoxelCoverTable => ({ dressings: [{ dressingId: 'woods', species: [{ model: 'grass', class: 'cover', density: 2 }, species] }], materials: [[MAT.grass, 0]] });
const TILES: Array<[number, number]> = [[0, 0], [1, 0], [0, 1], [1, 1]];

let base = '';
let worldDir = '';
const task = (tile: readonly [number, number], t = table(), whole = new Int32Array(0)): PlantTileTask => ({ worldDir, grids: [], tile, table: t, whole });
const plantsOf = (bytes: Uint8Array | null): LargePlant[] => (bytes === null ? [] : [...decodePlantTile(bytes).plants]);

beforeAll(() => {
  mkdirSync(join(REPO, 'dist', 'voxel-bench'), { recursive: true });
  base = mkdtempSync(join(REPO, 'dist', 'voxel-bench', 'large-plants-'));
  worldDir = join(base, 'world');
  const store = createWorldStore(grid);
  loadAreaCached(plainWorld({ footprint: 1024 }).grids[0]!, store, AREA.lo, AREA.lo, AREA.hi, AREA.hi);
  writeVoxelWorld(worldDir, { worldId: '0a1b2c3d4e5f60718293a4b5c6d7e8f9', edge: 32, layout: 'stacked', footprint: 512 }, store);
}, 120_000);

afterAll(() => rmSync(base, { recursive: true, force: true }));

describe('the large-plant set', () => {
  it('makes the same tiles in any order and in a worker', async () => {
    const forward = TILES.map((t) => plantTileJob(task(t)));
    const back = [...TILES].reverse().map((t) => plantTileJob(task(t))).reverse();
    for (let i = 0; i < TILES.length; i++) {
      expect(forward[i]!.bytes, `tile ${TILES[i]}`).not.toBeNull();
      expect(Buffer.from(back[i]!.bytes!).equals(Buffer.from(forward[i]!.bytes!)), `tile ${TILES[i]} in reverse order`).toBe(true);
    }
    const counts = forward.map((r) => r.plants);
    console.info(`[plants] 2 × 2 tiles of 256 m, a 64 m square of ground in each: ${counts.join(', ')} plants; ${forward.map((r) => r.ms.toFixed(0)).join(', ')} ms`);
    // Each tile holds only its own candidates; together no two plants are closer than the spacing.
    const all = forward.flatMap((r, i) => plantsOf(r.bytes).map((p) => ({ p, tile: TILES[i]! })));
    for (const { p, tile } of all) {
      expect(Math.floor(p.at[0] / PLANT_TILE_M), `plant ${p.key} in tile ${tile}`).toBe(tile[0]);
      expect(Math.floor(p.at[2] / PLANT_TILE_M)).toBe(tile[1]);
    }
    const near = (a: LargePlant, b: LargePlant): number => Math.hypot(a.at[0] - b.at[0], a.at[2] - b.at[2]);
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) if (Math.abs(all[i]!.p.at[0] - all[j]!.p.at[0]) < TREE.spacing!) expect(near(all[i]!.p, all[j]!.p)).toBeGreaterThanOrEqual(TREE.spacing!);
    // The workspace's tile job bundled as one module, run in a worker_threads worker, from the same files.
    const built = await esbuild.build({
      stdin: {
        contents: `
          import { parentPort, workerData } from 'node:worker_threads';
          import { plantTileJob } from './packages/workspace/src/voxel-plants.ts';
          parentPort.postMessage(workerData.tasks.map((t) => plantTileJob(t).bytes));`,
        resolveDir: REPO,
        loader: 'ts',
      },
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      write: false,
      logLevel: 'warning',
    });
    const code = built.outputFiles[0]!.text;
    const fromWorker = await new Promise<Array<Uint8Array | null>>((resolve, reject) => {
      const w = new Worker(new URL(`data:text/javascript,${encodeURIComponent(code)}`), { workerData: { tasks: [...TILES].reverse().map((t) => task(t)) } });
      w.once('message', (m: Array<Uint8Array | null>) => {
        void w.terminate();
        resolve(m.reverse());
      });
      w.once('error', reject);
    });
    for (let i = 0; i < TILES.length; i++) expect(Buffer.from(fromWorker[i]!).equals(Buffer.from(forward[i]!.bytes!)), `tile ${TILES[i]} in a worker`).toBe(true);
  }, 120_000);

  it('gives each plant a size and a turn of its species\' ranges, and each stamps at its own size', () => {
    const plants = plantsOf(plantTileJob(task([0, 0])).bytes);
    expect(plants.length).toBeGreaterThan(30);
    const scales = plants.map((p) => p.scale);
    expect(Math.min(...scales)).toBeGreaterThanOrEqual(0.5);
    expect(Math.max(...scales)).toBeLessThanOrEqual(1.5);
    // Spread over the range (not one size): the lowest and highest tenths both hold plants.
    expect(scales.some((s) => s < 0.6) && scales.some((s) => s > 1.4)).toBe(true);
    expect(plants.some((p) => p.yaw > 180) && plants.some((p) => p.yaw < 180)).toBe(true);
    // Its foot on the ground (the plain world's surface is about 2 m ± 1 m).
    for (const p of plants) expect(p.at[1]).toBeGreaterThan(0.5);
    const DENSE = stampOf(testTreeGlb({ kind: 'dense' }));
    for (const p of plants.slice(0, 24)) {
      const place = (s: number) => placeAt([p.at[0], p.at[1], p.at[2]], p.yaw, s);
      const big = wholeOf(cellsOf(DENSE, place(1))).length;
      const mine = wholeOf(cellsOf(DENSE, place(p.scale)));
      // The sapling check at the plant's own size: whole cells against the 1× stamp's by the cube of the size,
      // within the cells a one-cell layer round its trunk's turned box adds; the trunk whole in every row.
      const turn = Math.abs(Math.cos(p.yaw * DEG)) + Math.abs(Math.sin(p.yaw * DEG));
      const side = (TEST_TREE.trunkSide * p.scale * turn) / M;
      const height = (TEST_TREE.trunkHeight * p.scale) / M;
      const allowance = (Math.ceil(side) + 1) ** 2 * (Math.ceil(height) + 1) - Math.floor(side) ** 2 * Math.floor(height);
      expect(Math.abs(mine.length - big * p.scale ** 3), `plant ${p.key} at ${p.scale.toFixed(2)}: ${mine.length} whole against ${big}`).toBeLessThanOrEqual(allowance);
      const foot = Math.floor(p.at[1] / M);
      for (let row = foot + 1; row < Math.floor((p.at[1] + TEST_TREE.trunkHeight * p.scale) / M); row++) expect(mine.some((w) => w[1] === row), `plant ${p.key} trunk row ${row}`).toBe(true);
    }
  });

  it('keeps plants off a hand-placed prop\'s whole cells', () => {
    const plants = plantsOf(plantTileJob(task([0, 0])).bytes);
    // A rock's whole cells laid over the ground under the first ten plants' feet.
    const whole: number[] = [];
    const v = recordValue(7, VOXEL_ROLE.prop, SHAPE_FULL, 0);
    for (const p of plants.slice(0, 10)) {
      const x = Math.floor(p.at[0] / M);
      const z = Math.floor(p.at[2] / M);
      const y = Math.floor(p.at[1] / M) + (p.at[1] / M === Math.floor(p.at[1] / M) ? 0 : 1);
      for (let dy = 0; dy < 3; dy++) whole.push(x, y + dy, z, v | 0);
    }
    const kept = plantsOf(plantTileJob(task([0, 0], table(), Int32Array.from(whole))).bytes);
    const keys = new Set(kept.map((p) => `${p.key}`));
    for (const p of plants.slice(0, 10)) expect(keys.has(`${p.key}`), `plant ${p.key} under a rock`).toBe(false);
    // The rest stand (a plant kept off frees its neighbours within the spacing, never takes one away).
    for (const p of plants.slice(10)) if (plants.slice(0, 10).every((q) => Math.hypot(q.at[0] - p.at[0], q.at[2] - p.at[2]) > 2 * TREE.spacing!)) expect(keys.has(`${p.key}`), `plant ${p.key} away from the rocks`).toBe(true);
  });
});
