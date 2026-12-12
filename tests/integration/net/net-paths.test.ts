/**
 * Path following of a networked transform on a real voxel world: rolling
 * ground (region files on disk, streamed by `worker_threads` workers), a
 * script that gives two objects paths from typed arrays on the server's
 * clock (`ctx.net.objects.paths`), and the engine moving them in the
 * transform phase.
 *
 * - The walker's path is flat (y 0, as a server that knows no heights sends
 *   it); with `ground` it stands on the world's surface at every step: its
 *   height is the surface's under it, read from the world, and it faces along
 *   its travel.
 * - Its waypoint and arrival events come in the step whose server time first
 *   reaches start + distance / speed, the arrival at the end of the path; the
 *   script reads them in the next step.
 * - A second object with a set facing angle and `ground` off keeps the path's
 *   height and that yaw.
 * - Snapshot-interpolated objects stand on the surface the same way: one fed
 *   flat snapshots (y 0) with `ground` stands at the surface's height under it
 *   at every step; one with `ground` off keeps the snapshots' height.
 * - Movers, waypoint patrols and networked paths advance through one
 *   follower: the redefinition check finds no other definition of it.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type VoxelWorldConnection, type VoxelWorldPorts } from '@thirdlight/runtime';
import { chunkGrid, createWorldStore, WorkerPool } from '@thirdlight/voxel';

import { RegionSet } from '../../../tools/voxel-bench/regions';
import { flatGround } from '../../../tools/voxel-bench/scenes';
import { bundleWorker, DiskRegions, nodePoolWorker, REPO, TEST_WORLD_ID } from '../../../tools/voxel-bench/stream-node';
import { definitionsIn, findCopies } from '../../../tools/check-redefinitions.mjs';
import { startNet, T } from './net-objects-harness';

type Any = any;
const grid = chunkGrid(32);
const OFFSET = 987_654.5;
const CELL = 0.5;
/** The ground's top (cells) of column (x, z) (cells): rolling, at most one cell between neighbours. */
const topOf = (x: number, z: number): number => Math.floor(6 + 3 * Math.sin(x / 12) + 2 * Math.cos(z / 10));
/** The surface's height (m) under a point (m). */
const heightAt = (x: number, z: number): number => topOf(Math.floor(x / CELL), Math.floor(z / CELL)) * CELL;

let base = '';
let dir = '';
let workerFile = '';

beforeAll(async () => {
  const out = join(REPO, 'dist', 'voxel-bench');
  mkdirSync(out, { recursive: true });
  base = mkdtempSync(join(out, 'net-paths-'));
  workerFile = await bundleWorker('stream-worker-node', join(out, `net-paths-worker-${process.pid}.mjs`));
  const s = createWorldStore(grid);
  for (let x = -64; x < 64; x++) for (let z = -64; z < 64; z++) flatGround(s, x, x + 1, z, z + 1, 4, topOf(x, z));
  dir = join(base, 'hills');
  mkdirSync(dir);
  const set = new RegionSet(s, 'stacked', 512, TEST_WORLD_ID);
  for (const [file, bytes] of set.allFiles()) writeFileSync(join(dir, file), bytes);
}, 120_000);

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
  rmSync(workerFile, { force: true });
});

describe('path following (netTransform)', () => {
  it('stands on the surface at every step, faces its travel, and arrives at the server\'s time', { timeout: 120_000 }, async () => {
    const pools: WorkerPool[] = [];
    const disks: DiskRegions[] = [];
    const ports: VoxelWorldPorts = {
      open: async (): Promise<VoxelWorldConnection> => {
        const disk = new DiskRegions(dir);
        disks.push(disk);
        const pool = new WorkerPool({ size: 1, create: () => nodePoolWorker(workerFile), timeoutMs: 30_000, maxQueued: 256 });
        pools.push(pool);
        return { grid, worldId: TEST_WORLD_ID, source: disk.source(grid, 'stacked', 512), pool };
      },
    };
    // The walker's flat path (y 0) round three corners; the marker's short one at a set yaw, off the ground.
    const walk = [[-15, 0, -10], [5, 0, -10], [5, 0, 12], [-10, 0, 12]] as const;
    const SPEED = 3;
    const lengths = walk.slice(1).map((p, i) => Math.hypot(p[0] - walk[i]![0], p[2] - walk[i]![2]));
    const total = lengths.reduce((a, b) => a + b, 0);
    let start = 0;
    let send: ((ctx: Any, now: number) => void) | null = null;
    const seen: { kind: string; netId: number; index: number }[] = [];
    const h = startNet(
      [
        { id: 'world', components: { transform: T([0, 0, 0]), voxelWorld: { world: 'hills', ring: { loadRadius: 32, loadHeight: 32 }, collision: { radius: 16, height: 16 } } } },
        { id: 'walker', components: { transform: T([0, 20, 0]), netObject: { space: 'game', netId: 1 }, netTransform: {} } },
        { id: 'marker', components: { transform: T([0, 20, 0]), netObject: { space: 'game', netId: 2 }, netTransform: { ground: false } } },
      ],
      OFFSET,
      (ctx, now) => {
        for (const e of ctx.net.objects.events('game')) seen.push({ kind: e.kind, netId: e.netId, index: e.index });
        const s = send;
        send = null;
        s?.(ctx, now);
      },
      ports,
    );
    try {
      // The world streams in around the camera: wait until every column the walk crosses answers.
      const along: [number, number][] = [];
      for (let i = 1; i < walk.length; i++) for (let k = 0; k <= 40; k++) along.push([walk[i - 1]![0] + ((walk[i]![0] - walk[i - 1]![0]) * k) / 40, walk[i - 1]![2] + ((walk[i]![2] - walk[i - 1]![2]) * k) / 40]);
      const api = h.rt.entities.voxels.api;
      for (let i = 0; i < 2000 && !along.every(([x, z]) => api.surfaceAt(x, heightAt(x, z) + 0.25, z) !== null); i++) {
        h.tick();
        await new Promise((r) => setTimeout(r, 5));
      }
      for (const [x, z] of along) expect(api.surfaceAt(x, heightAt(x, z) + 0.25, z)?.height).toBe(heightAt(x, z));

      // Both paths start half a second of server time from now.
      start = h.server() + 500;
      send = (ctx) => {
        const ids = new Uint32Array([1, 2]);
        const starts = new Float64Array([start, start]);
        const speeds = new Float32Array([SPEED, 1]);
        const counts = new Uint16Array([4, 2]);
        const points = new Float32Array([...walk.flat(), 0, 1.5, 0, 4, 1.5, 0]);
        const facings = new Float32Array([NaN, 1]);
        expect(ctx.net.objects.paths('game', { ids, starts, speeds, counts, points, facings })).toBe(2);
      };
      const reachedAt: Record<string, number> = {};
      let stepsOnGround = 0;
      let prevServer = h.server();
      const arrivalTime = start + (total / SPEED) * 1000;
      const pointTimes = [lengths[0]!, lengths[0]! + lengths[1]!].map((d) => start + (d / SPEED) * 1000);
      for (let i = 0; i < 120 * 22; i++) {
        if (h.tick() !== 1) {
          prevServer = h.server();
          continue;
        }
        const t = h.server();
        for (const e of h.rt.net.objects.api.events('game') as { kind: string; netId: number; index: number }[]) {
          const key = `${e.netId}:${e.kind}:${e.index}`;
          expect(reachedAt[key]).toBeUndefined();
          reachedAt[key] = t;
          // The step whose server time first reached the point's time.
          const due = e.netId === 2 ? start + 4000 : e.kind === 'arrived' ? arrivalTime : pointTimes[e.index - 1]!;
          expect(t).toBeGreaterThanOrEqual(due);
          expect(prevServer).toBeLessThan(due);
        }
        prevServer = t;
        if (t < start) continue;
        const w = h.transform('walker');
        // On the surface under it, read from the world, at every step.
        expect(w.position[1]).toBe(heightAt(w.position[0]!, w.position[2]!));
        expect(w.position[1]).toBe(api.surfaceAt(w.position[0], w.position[1] + 0.25, w.position[2])?.height);
        stepsOnGround += 1;
        // Facing along its travel: the stretch it is on (or ended on; on a corner itself either is right).
        const d = Math.min(total, ((t - start) / 1000) * SPEED);
        const onCorner = [lengths[0]!, lengths[0]! + lengths[1]!].some((c) => Math.abs(d - c) < 1e-4);
        const seg = d < lengths[0]! ? 0 : d < lengths[0]! + lengths[1]! ? 1 : 2;
        const yaw = 2 * Math.atan2(w.rotation[1]!, w.rotation[3]!);
        const want = Math.atan2(walk[seg + 1]![0] - walk[seg]![0], walk[seg + 1]![2] - walk[seg]![2]);
        if (!onCorner) expect(Math.abs(Math.atan2(Math.sin(yaw - want), Math.cos(yaw - want)))).toBeLessThan(1e-6);
        // Its x and z are the path's at the server's time.
        const m = h.transform('marker');
        expect(m.position[1]).toBeCloseTo(1.5, 6);
        expect(2 * Math.atan2(m.rotation[1]!, m.rotation[3]!)).toBeCloseTo(1, 6);
        expect(m.position[0]).toBeCloseTo(Math.min(4, (t - start) / 1000), 5);
      }
      expect(stepsOnGround).toBeGreaterThan(120 * 15);
      // Every event once, in order; the script read the same ones a step later.
      expect(Object.keys(reachedAt).sort()).toEqual(['1:arrived:3', '1:waypoint:1', '1:waypoint:2', '2:arrived:1']);
      expect(reachedAt['1:waypoint:1']!).toBeLessThan(reachedAt['1:waypoint:2']!);
      expect(seen).toEqual([
        { kind: 'arrived', netId: 2, index: 1 },
        { kind: 'waypoint', netId: 1, index: 1 },
        { kind: 'waypoint', netId: 1, index: 2 },
        { kind: 'arrived', netId: 1, index: 3 },
      ]);
      // It ended on the last point, on the ground there.
      const end = h.transform('walker');
      expect(end.position[0]).toBeCloseTo(-10, 4);
      expect(end.position[2]).toBeCloseTo(12, 4);
      expect(end.position[1]).toBe(heightAt(-10, 12));
    } finally {
      h.dispose();
      for (const p of pools) p.close();
      for (const d of disks) void d.close();
    }
  });

  it('stands snapshot-interpolated objects on the surface with ground, keeps their height without', { timeout: 120_000 }, async () => {
    const pools: WorkerPool[] = [];
    const disks: DiskRegions[] = [];
    const ports: VoxelWorldPorts = {
      open: async (): Promise<VoxelWorldConnection> => {
        const disk = new DiskRegions(dir);
        disks.push(disk);
        const pool = new WorkerPool({ size: 1, create: () => nodePoolWorker(workerFile), timeoutMs: 30_000, maxQueued: 256 });
        pools.push(pool);
        return { grid, worldId: TEST_WORLD_ID, source: disk.source(grid, 'stacked', 512), pool };
      },
    };
    // A straight run at 3 m/s from x -15 along z 3, sent as flat snapshots every step.
    const SPEED = 3;
    const FLY_Y = 2.5;
    let start = Infinity;
    const h = startNet(
      [
        { id: 'world', components: { transform: T([0, 0, 0]), voxelWorld: { world: 'hills', ring: { loadRadius: 32, loadHeight: 32 }, collision: { radius: 16, height: 16 } } } },
        { id: 'runner', components: { transform: T([0, 20, 0]), netObject: { space: 'game', netId: 1 }, netTransform: {} } },
        { id: 'flyer', components: { transform: T([0, 20, 0]), netObject: { space: 'game', netId: 2 }, netTransform: { ground: false } } },
      ],
      OFFSET,
      (ctx, now) => {
        // The script's clock is local; the server's runs OFFSET ahead.
        const t = now + OFFSET;
        if (t < start) return;
        const x = Math.min(15, -15 + ((t - start) / 1000) * SPEED);
        const ids = new Uint32Array([1, 2]);
        const times = new Float64Array([t, t]);
        const positions = new Float32Array([x, 0, 3, x, FLY_Y, 3]);
        expect(ctx.net.objects.snapshots('game', { ids, times, positions })).toBe(2);
      },
      ports,
    );
    try {
      const api = h.rt.entities.voxels.api;
      const along: number[] = [];
      for (let x = -15; x <= 15; x += 0.5) along.push(x);
      for (let i = 0; i < 2000 && !along.every((x) => api.surfaceAt(x, heightAt(x, 3) + 0.25, 3) !== null); i++) {
        h.tick();
        await new Promise((r) => setTimeout(r, 5));
      }
      for (const x of along) expect(api.surfaceAt(x, heightAt(x, 3) + 0.25, 3)?.height).toBe(heightAt(x, 3));
      start = h.server();
      let grounded = 0;
      const heights = new Set<number>();
      for (let i = 0; i < 120 * 11; i++) {
        if (h.tick() !== 1) continue;
        // Drawn `delay` behind: from the second snapshot on, it stands between two.
        if (h.server() < start + 200) continue;
        const r = h.transform('runner');
        expect(r.position[1]).toBe(heightAt(r.position[0]!, r.position[2]!));
        heights.add(r.position[1]!);
        grounded += 1;
        expect(h.transform('flyer').position[1]).toBeCloseTo(FLY_Y, 5);
      }
      expect(grounded).toBeGreaterThan(120 * 9);
      // The run crossed rolling ground: it stood at more than one height.
      expect(heights.size).toBeGreaterThan(2);
      expect(h.transform('runner').position[0]).toBeCloseTo(15, 4);
    } finally {
      h.dispose();
      for (const p of pools) p.close();
      for (const d of disks) void d.close();
    }
  });

  it('movers, waypoint patrols and networked paths share one follower', () => {
    const owner = 'packages/runtime/src/path-follower.ts';
    // Read as if it were another file (the check leaves the owner's own definitions out).
    const names = definitionsIn(readFileSync(join(REPO, owner), 'utf8'), 'elsewhere.ts').map((d: { name: string }) => d.name);
    expect(names).toEqual(expect.arrayContaining(['pathLengths', 'advancePath', 'pathPosition', 'reversePath', 'seekPath']));
    expect(findCopies(REPO).filter((c: { family: string }) => c.family === 'path-follower')).toEqual([]);
    for (const user of ['packages/runtime/src/blocks.ts', 'packages/runtime/src/primitives.ts', 'packages/runtime/src/net-motion.ts']) {
      expect(readFileSync(join(REPO, user), 'utf8'), user).toMatch(/from '\.\/path-follower'/);
    }
  }, 120_000);
});
