/**
 * Pieces of a world arriving and leaving reach scripts in `ctx.voxels.changes`, on a real world (region files on disk,
 * streamed by `worker_threads` workers) round a running game's camera:
 *
 * - as the world streams in, `loaded` entries name each piece once (one entry a step at most, edit id 0), and every
 *   box named is resident by then;
 * - a smaller load ring (`setRings`) sends the pieces past it away: `unloaded` entries name each once, only pieces
 *   told loaded before, and none of them is resident any more; those left are still resident;
 * - a change of the game's keeps its own kind (`edit`, its id).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type VoxelChange, type VoxelWorldConnection, type VoxelWorldPorts } from '@thirdlight/runtime';
import { chunkGrid, createWorldStore, WorkerPool } from '@thirdlight/voxel';

import { RegionSet } from '../../../tools/voxel-bench/regions';
import { flatGround } from '../../../tools/voxel-bench/scenes';
import { bundleWorker, DiskRegions, nodePoolWorker, REPO, TEST_WORLD_ID } from '../../../tools/voxel-bench/stream-node';
import { startNet, T } from '../net/net-objects-harness';

type Any = any;
const grid = chunkGrid(32);

let base = '';
let dir = '';
let workerFile = '';

beforeAll(async () => {
  const out = join(REPO, 'dist', 'voxel-bench');
  mkdirSync(out, { recursive: true });
  base = mkdtempSync(join(out, 'residency-'));
  workerFile = await bundleWorker('stream-worker-node', join(out, `residency-worker-${process.pid}.mjs`));
  const s = createWorldStore(grid);
  for (let x = -64; x < 64; x++) for (let z = -64; z < 64; z++) flatGround(s, x, x + 1, z, z + 1, 4, 6);
  dir = join(base, 'flat');
  mkdirSync(dir);
  const set = new RegionSet(s, 'stacked', 512, TEST_WORLD_ID);
  for (const [file, bytes] of set.allFiles()) writeFileSync(join(dir, file), bytes);
}, 120_000);

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
  rmSync(workerFile, { force: true });
});

const keyOf = (b: VoxelChange['chunks'][number]): string => `${b.min.join(',')}|${b.max.join(',')}`;
/** A piece's box shrunk a little: the cells of that piece alone. */
const inside = (b: VoxelChange['chunks'][number]) => ({ min: [b.min[0] + 0.25, b.min[1] + 0.25, b.min[2] + 0.25] as const, max: [b.max[0] - 0.25, b.max[1] - 0.25, b.max[2] - 0.25] as const });

describe('residency in ctx.voxels.changes', () => {
  it('tells each piece arriving and leaving once, as it is resident and after it is gone; a change keeps its kind', { timeout: 120_000 }, async () => {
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
    const seen: { step: number; change: VoxelChange; residentNow: boolean[] }[] = [];
    let act: ((ctx: Any) => void) | null = null;
    const h = startNet(
      [{ id: 'world', components: { transform: T([0, 0, 0]), voxelWorld: { world: 'flat', ring: { loadRadius: 24, unloadRadius: 32, loadHeight: 8, unloadHeight: 16 }, collision: { radius: 8, height: 8 } } } }],
      0,
      (ctx) => {
        for (const c of ctx.voxels.changes as VoxelChange[]) seen.push({ step: ctx.stepIndex, change: c, residentNow: c.chunks.map((b) => ctx.voxels.isResident(inside(b)) as boolean) });
        const a = act;
        act = null;
        a?.(ctx);
      },
      ports,
    );
    const residency = (kind: 'loaded' | 'unloaded') => seen.filter((s) => s.change.kind === kind);
    const settle = async (done: () => boolean): Promise<void> => {
      for (let i = 0; i < 3000 && !done(); i++) {
        h.tick();
        await new Promise((r) => setTimeout(r, 5));
      }
    };
    try {
      const api = h.rt.entities.voxels.api;
      // Streamed in: every piece the camera's ring holds, told as it arrived.
      let quiet = 0;
      let count = -1;
      await settle(() => {
        quiet = api.isResident({ min: [-16, 0, -4], max: [16, 4, 28] }) && count === seen.length ? quiet + 1 : 0;
        count = seen.length;
        return quiet > 30;
      });
      const loaded = residency('loaded');
      expect(loaded.length).toBeGreaterThan(0);
      const boxes = loaded.flatMap((s) => s.change.chunks.map(keyOf));
      expect(new Set(boxes).size).toBe(boxes.length);
      for (const s of loaded) {
        expect(s.change.world).toBe('flat');
        expect(s.change.edit).toBe(0);
        expect(s.change.shaderOnly).toBe(false);
        expect(s.residentNow.every(Boolean)).toBe(true);
      }
      // One entry of a kind a step at most.
      expect(new Set(loaded.map((s) => s.step)).size).toBe(loaded.length);

      // A smaller ring: the pieces past it leave.
      act = (ctx) => expect(ctx.voxels.setRings({ ring: { loadRadius: 8, unloadRadius: 12 } }).ok).toBe(true);
      await settle(() => residency('unloaded').length > 0 && seen.slice(-1)[0]!.step < (h.rt.getDiagnostics().diagnostics.stepIndex as number) - 60);
      const gone = residency('unloaded');
      expect(gone.length).toBeGreaterThan(0);
      const goneBoxes = gone.flatMap((s) => s.change.chunks.map(keyOf));
      expect(new Set(goneBoxes).size).toBe(goneBoxes.length);
      const told = new Set(boxes);
      expect(goneBoxes.every((k) => told.has(k))).toBe(true);
      for (const s of gone) expect(s.residentNow.every((r) => !r)).toBe(true);
      // Those that stayed are resident still, and were never told gone.
      const left = new Set(goneBoxes);
      const stayed = loaded.flatMap((s) => s.change.chunks).filter((b) => !left.has(keyOf(b)));
      expect(stayed.length).toBeGreaterThan(0);
      for (const b of stayed) expect(api.isResident(inside(b))).toBe(true);

      // A change of the game's: its own kind and id.
      let answer: Any = null;
      act = (ctx) => void (answer = ctx.voxels.dig({ center: [4, 2.75, 8], radius: 1 }));
      await settle(() => seen.some((s) => s.change.kind === 'edit'));
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      const edit = answer.edit as number;
      const edits = seen.filter((s) => s.change.kind === 'edit');
      expect(edits.map((s) => s.change.edit)).toEqual([edit]);
      expect(edit).toBeGreaterThan(0);
    } finally {
      h.dispose();
      for (const p of pools) p.close();
      for (const d of disks) void d.close();
    }
  });
});
