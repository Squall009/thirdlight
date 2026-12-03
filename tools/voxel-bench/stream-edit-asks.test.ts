/**
 * Two edits that touch no derive section in common but change one drawn level-1 node swap together, both of them
 * (real `worker_threads` workers, region files on disk; the shared world: stream-fixture.ts).
 *
 * Each edit is a level-0 group of its own; the node they change makes one mip group of both, which waits until both
 * have asked and the seams reading the node are rebuilt, then tells every asker at once. The first told swaps and
 * commits the mip group, which ends every ask: an ask ended that way was skipped, so the other edit never swapped,
 * its sections' results held for ever and its chunks never drawn (the lamps pictures' run-time paints: level 1 drawn
 * over a room's floor, where level 0 never came).
 */
import { join } from 'node:path';
import { applyEdit, canonicalEditCommand, chunkOfKey, createWorldStore, jobRadius, voxel, VOXEL_ROLE, VoxelStreamer, WORLD_RULES, type StreamRing, type SwapReport } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';
import { DiskRegions } from './stream-node';
import { copyOracle, dir, disks, grid, oracle, pool, useStreamWorld } from './stream-fixture';

useStreamWorld();

describe('streamer: edits sharing a drawn node', () => {
  it('two edits in different sections under one drawn level-1 node beside level 0 both swap, in one task', async () => {
    const disk = new DiskRegions(join(dir, 'world'));
    disks.push(disk);
    let minCy = Infinity;
    let maxCy = -Infinity;
    for (const k of oracle.chunkKeys()) {
      const c = chunkOfKey(grid, k);
      minCy = Math.min(minCy, c.cy);
      maxCy = Math.max(maxCy, c.cy);
    }
    const midY = ((minCy + maxCy + 1) * 32) / 2;
    const half = ((maxCy - minCy + 1) * 32) / 2 + 64;
    const ring: StreamRing = { loadRadius: 256, unloadRadius: 288, loadHeight: half, unloadHeight: half + 32, nearRadius: 96 };
    // Level 0 within 48 cells; the level-1 node x 1 (cells 64–127) is drawn beside it, a seam on its face toward level 0.
    const s = new VoxelStreamer({ store: createWorldStore(grid), source: disk.source(grid, 'stacked', 512), pool: pool(4), ring, budgetBytes: 256 * 1024 * 1024, dependencyRadius: jobRadius(WORLD_RULES), derive: true, rules: WORLD_RULES, sectionEdge: 32, deriveMsPerUpdate: 10_000, mips: [{ level: 1, radius: 160 }], levels: { radii: [48], hysteresis: 0 } });
    const mips = s.mips!;
    let task = 0;
    let open = false;
    const swaps: Array<{ task: number; report: SwapReport }> = [];
    s.on((e) => {
      if (!open) {
        open = true;
        task++;
        queueMicrotask(() => (open = false));
      }
      if (e.type === 'swap') swaps.push({ task, report: e.report });
    });
    const truth = copyOracle();
    const v = voxel();
    const surface = (x: number, z: number): number => {
      for (let y = 300; y > -300; y--) if (truth.voxelAt(x, y, z, v).material !== 0 && v.role !== VOXEL_ROLE.liquid) return y;
      throw new Error(`no ground at ${x}, ${z}`);
    };
    s.setFocus(0, midY, 0);
    await s.settle();

    // Two spots in the node (1, ny, 0), in chunks z 0 and z 1 of chunk column x 3: a dig of 3 cells and the rules'
    // reach round it stay inside its own chunk, so the two edits share no section.
    const spots: Array<[number, number, number]> = [];
    for (let x = 100; x <= 116 && spots.length === 0; x += 4) {
      const a: [number, number, number] = [x, surface(x, 10), 10];
      const b: [number, number, number] = [x, surface(x, 54), 54];
      if (a[1] >> 6 === b[1] >> 6) spots.push(a, b);
    }
    expect(spots.length, 'two spots under one level-1 node').toBe(2);
    const ny = spots[0]![1] >> 6;
    expect(mips.lod.drawn.drawn(1, 1, ny, 0)).toBe(true);
    // A seam reads the node: the mip group's seams are rebuilt in workers, so it is told it is ready after both asked.
    expect(mips.seams.reads(1, 1, ny, 0)).toBe(true);

    swaps.length = 0;
    const groups = spots.map((at) => {
      const dig = canonicalEditCommand({ v: 2, grid: 0, kind: 'brush', shape: 'sphere', size: [3, 3, 3], points: [...at], mode: 'dig', smooth: false });
      const group = s.edit(dig).group;
      applyEdit({ store: () => truth }, dig);
      return group;
    });
    await s.settle();

    // Two level-0 groups (no section in common), each swapped once, in one task; the node went in with them.
    const of = (g: number) => swaps.filter((w) => w.report.groups.includes(g));
    for (const g of groups) expect(of(g).length, `edit group ${g} swapped (swaps: ${JSON.stringify(swaps.map((w) => w.report.groups))})`).toBe(1);
    expect(of(groups[0]!)[0]).not.toBe(of(groups[1]!)[0]);
    expect(of(groups[0]!)[0]!.task).toBe(of(groups[1]!)[0]!.task);
    expect(swaps.some((w) => w.report.nodes.some(([l, x, y, z]) => l === 1 && x === 1 && y === ny && z === 0))).toBe(true);
  }, 180_000);
});
