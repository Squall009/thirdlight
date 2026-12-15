/**
 * A world's load on the page's voxel worker budget at real boundaries: a hilly world written as region files on disk,
 * a streamer deriving it with the world rules, its pool leased from a budget on a 16-thread machine (12 workers,
 * `worker_threads` running the bundled stream worker). The load (some 300 chunks) sends jobs to every one of the 12:
 * the distinct workers that answered are counted, never a time.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { chunkGrid, createWorldStore, jobRadius, VoxelStreamer, VoxelWorkerBudget, WORLD_RULES, type PoolWorker, type StreamRing, type WorkerPool } from '@thirdlight/voxel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bundleWorker, DiskRegions, nodePoolWorker, REPO, writeWorldRegions } from './stream-node';
import { hillyWorld } from './worlds';

const grid = chunkGrid(32);
/** The area written (cells): 10 × 10 chunk columns round the origin. */
const HALF = 160;
const RING: StreamRing = { loadRadius: 160, unloadRadius: 192, loadHeight: 48, unloadHeight: 64, nearRadius: 32 };

let dir = '';
let workerFile = '';
const pools: WorkerPool[] = [];
const disks: DiskRegions[] = [];

beforeAll(async () => {
  const base = join(REPO, 'dist', 'voxel-bench');
  mkdirSync(base, { recursive: true });
  dir = mkdtempSync(join(base, 'worker-budget-load-'));
  workerFile = await bundleWorker('stream-worker-node', join(base, `worker-budget-load-worker-${process.pid}.mjs`));
  writeWorldRegions(hillyWorld({ footprint: 2 * HALF }).grids[0]!, grid, dir, 'stacked', 512, -HALF, -HALF, HALF, HALF);
}, 120_000);

afterAll(async () => {
  for (const p of pools) p.close();
  for (const d of disks) await d.close();
  rmSync(dir, { recursive: true, force: true });
  rmSync(workerFile, { force: true });
});

describe('a world’s load on the page’s worker budget', () => {
  it('16 threads: the pool gets 12 real workers and a load of about 300 chunks sends jobs to all 12', async () => {
    const budget = new VoxelWorkerBudget(() => 16);
    /** Replies each worker (by its index in the pool) gave. */
    const answered = new Map<number, number>();
    const counted = (index: number): PoolWorker => {
      const w = nodePoolWorker(workerFile);
      return { ...w, listen: (on, err) => w.listen((d) => (answered.set(index, (answered.get(index) ?? 0) + 1), on(d)), err) };
    };
    const pool = budget.open({ create: counted, timeoutMs: 60_000, maxQueued: 256, queuedPerWorker: 64 });
    pools.push(pool);
    expect(pool.size).toBe(12);
    const disk = new DiskRegions(dir);
    disks.push(disk);
    const streamer = new VoxelStreamer({ store: createWorldStore(grid), source: disk.source(grid, 'stacked', 512), pool, ring: RING, budgetBytes: 512 * 1024 * 1024, dependencyRadius: jobRadius(WORLD_RULES), derive: true, rules: WORLD_RULES, sectionEdge: 16, deriveMsPerUpdate: 10_000, mips: [] });
    streamer.setFocus(0, 0, 0);
    await streamer.settle();
    const m = streamer.metrics();
    process.stdout.write(`worker-budget load: ${m.resident} chunks resident, ${pool.stats.done} jobs done over ${answered.size} workers (${[...answered.values()].join(', ')})\n`);
    expect(m.resident).toBeGreaterThanOrEqual(250);
    expect(pool.stats.done).toBeGreaterThanOrEqual(m.resident);
    expect(answered.size).toBe(12);
    for (const n of answered.values()) expect(n).toBeGreaterThan(0);
  }, 300_000);
});
