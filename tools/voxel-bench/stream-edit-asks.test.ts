/**
 * What a streamer says of an edit's swap (real `worker_threads` workers, region files on disk; the shared world:
 * stream-fixture.ts).
 *
 * Two edits that touch no derive section in common but change one drawn level-1 node swap together, both of them.
 * Each edit is a level-0 group of its own; the node they change makes one mip group of both, which waits until both
 * have asked and the seams reading the node are rebuilt, then tells every asker at once. The first told swaps and
 * commits the mip group, which ends every ask: an ask ended that way was skipped, so the other edit never swapped,
 * its sections' results held for ever and its chunks never drawn (the lamps pictures' run-time paints: level 1 drawn
 * over a room's floor, where level 0 never came).
 *
 * A paint's swap says the shapes stand, whatever its chunks took from streaming before it.
 */
import { join } from 'node:path';
import { canonicalEditCommand, chunkOfKey, createWorldStore, jobRadius, voxel, VOXEL_ROLE, VoxelStreamer, WORLD_RULES, type PaletteStore, type StreamRing, type SwapReport, type VoxelEditCommand } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';
import { DiskRegions } from './stream-node';
import { dir, disks, grid, oracle, pool, RING, useStreamWorld } from './stream-fixture';

useStreamWorld();

/** The top cell of the ground in column (x, z) of a store. */
function surfaceOf(store: PaletteStore, x: number, z: number): number {
  const v = voxel();
  for (let y = 300; y > -300; y--) if (store.voxelAt(x, y, z, v).material !== 0 && v.role !== VOXEL_ROLE.liquid) return y;
  throw new Error(`no ground at ${x}, ${z}`);
}

/** Level 0 within 48 cells, the level-1 node x 1 (cells 64–127) drawn beside it with a seam on its face toward level 0; and two digs in it that share no section. */
async function drawnNode(): Promise<{ s: VoxelStreamer; swaps: Array<{ task: number; report: SwapReport }>; digs: VoxelEditCommand[]; node: (r: SwapReport) => boolean }> {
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
  const surface = (x: number, z: number): number => surfaceOf(oracle, x, z);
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
  return {
    s,
    swaps,
    digs: spots.map((at) => canonicalEditCommand({ v: 2, grid: 0, kind: 'brush', shape: 'sphere', size: [3, 3, 3], points: [...at], mode: 'dig', smooth: false })),
    node: (r) => r.nodes.some(([l, x, y, z]) => l === 1 && x === 1 && y === ny && z === 0),
  };
}

describe('streamer: edits sharing a drawn node', () => {
  it('two edits in different sections under one drawn level-1 node beside level 0 both swap, in one task', async () => {
    const { s, swaps, digs, node } = await drawnNode();
    const groups = digs.map((dig) => s.edit(dig).group);
    await s.settle();

    // Two level-0 groups (no section in common), each swapped once, in one task; the node went in with them.
    const of = (g: number) => swaps.filter((w) => w.report.groups.includes(g));
    for (const g of groups) expect(of(g).length, `edit group ${g} swapped (swaps: ${JSON.stringify(swaps.map((w) => w.report.groups))})`).toBe(1);
    expect(of(groups[0]!)[0]).not.toBe(of(groups[1]!)[0]);
    expect(of(groups[0]!)[0]!.task).toBe(of(groups[1]!)[0]!.task);
    expect(swaps.some((w) => node(w.report))).toBe(true);
  }, 180_000);

  it('an edit made while the node is on its way for another waits for that one: each shows by itself, the node with both', async () => {
    const { s, swaps, digs, node } = await drawnNode();
    const edit = async (dig: VoxelEditCommand): Promise<{ group: number; jobs: number }> => {
      const { group } = s.edit(dig);
      // The task's end alone: no worker has answered.
      for (let i = 0; i < 4; i++) await Promise.resolve();
      return { group, jobs: s.metrics().deriving };
    };
    const first = await edit(digs[0]!);
    const second = await edit(digs[1]!);
    expect(first.jobs).toBeGreaterThan(0);
    expect(second.jobs).toBe(first.jobs);
    expect(s.idle()).toBe(false);
    await s.settle();
    expect(swaps.map((w) => w.report.groups)).toEqual([[first.group], [second.group]]);
    expect(swaps.map((w) => node(w.report))).toEqual([true, true]);
    expect([s.counters.staleRefused, s.mips!.counters.staleRefused]).toEqual([0, 0]);
  }, 180_000);
});

describe('streamer: what a swap brought', () => {
  it('a paint is only shader data though its chunks streamed in since the last swap; a dig is not', async () => {
    const disk = new DiskRegions(join(dir, 'world'));
    disks.push(disk);
    const s = new VoxelStreamer({ store: createWorldStore(grid), source: disk.source(grid, 'stacked', 512), pool: pool(2), ring: RING, budgetBytes: 256 * 1024 * 1024, dependencyRadius: jobRadius(WORLD_RULES), derive: true, rules: WORLD_RULES });
    const swaps: SwapReport[] = [];
    s.on((e) => {
      if (e.type === 'swap') swaps.push(e.report);
    });
    const y = surfaceOf(oracle, 4, 4);
    s.setFocus(4, y, 4);
    await s.settle();
    expect(s.derivedOf(0, y >> 5, 0)?.assembly, 'the chunk under the focus derived').toBeTruthy();
    const box = { min: [3, y, 3], max: [5, y, 5] } as const;
    const swapOf = async (group: number): Promise<SwapReport> => {
      await s.settle();
      return swaps.find((r) => r.groups.includes(group))!;
    };
    const paint = await swapOf(s.edit(canonicalEditCommand({ v: 2, grid: 0, kind: 'fill', ...box, mode: 'paint', voxel: { material: 42, role: VOXEL_ROLE.terrain, wetness: 5 } })).group);
    expect(paint.chunks).toContainEqual([0, y >> 5, 0]);
    expect(paint.shaderOnly).toBe(true);
    const dig = await swapOf(s.edit(canonicalEditCommand({ v: 2, grid: 0, kind: 'fill', ...box, mode: 'dig' })).group);
    expect(dig.chunks).toContainEqual([0, y >> 5, 0]);
    expect(dig.shaderOnly).toBe(false);
  }, 60_000);
});
