/**
 * The order edits go to the derives in (stream-edits.ts), with real `worker_threads` workers over region files on disk
 * (the shared world: stream-fixture.ts): a task's edits together, work on its way let finish, and never part of an edit
 * drawn.
 *
 * What is drawn is checked at every swap, not only at the end: each section of the chunks a swap names equals a fresh
 * derive of the world holding the edits swapped so far, whole, and no other.
 *
 * "Whether something was asked for yet" is read after the task's microtasks alone: no worker's answer can come in
 * between (it needs a task of its own), so the count of live jobs says it whatever the machine is doing.
 */
import { join } from 'node:path';
import { mulberry32 } from '@thirdlight/shared';
import {
  applyEdit,
  canonicalEditCommand,
  collisionPassBox,
  createWorldStore,
  dependentChunks,
  deriveSectionFromStore,
  editBounds,
  encodeDerived,
  jobRadius,
  sectionsOfChunk,
  voxel,
  VOXEL_ROLE,
  VOXEL_SIZE_M,
  VoxelStreamer,
  WORLD_RULES,
  type PaletteStore,
  type SwapReport,
  type VoxelEditCommand,
  type VoxelStreamerOptions,
} from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';
import { DiskRegions } from './stream-node';
import { copyOracle, dir, disks, expectChunksEqual, grid, oracle, pool, RING, useStreamWorld } from './stream-fixture';

useStreamWorld();

type P3 = readonly [number, number, number];

/** The top cell of the ground in column (x, z). */
function surfaceOf(store: PaletteStore, x: number, z: number): number {
  const v = voxel();
  for (let y = 300; y > -300; y--) if (store.voxelAt(x, y, z, v).material !== 0 && v.role !== VOXEL_ROLE.liquid) return y;
  throw new Error(`no ground at ${x}, ${z}`);
}

const ball = (at: P3, r: number, mode: 'dig' | 'place', material = 40): VoxelEditCommand => canonicalEditCommand({ v: 2, grid: 0, kind: 'brush', shape: 'sphere', size: [r, r, r], points: [...at], mode, smooth: false, ...(mode === 'dig' ? {} : { voxel: { material, role: VOXEL_ROLE.wall, wetness: 0 } }) });

/** The microtasks of this task run: what an edit asks for when its task ends is asked for. */
const taskEnds = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};
/** A turn of the event loop: workers' answers come in. */
const turn = (): Promise<void> => new Promise((r) => setImmediate(r));

/**
 * A streamer whose drawn sections are checked at every swap against the world with the swapped edits in it. An ask sends
 * everything it can (no time runs out), unless a test says otherwise.
 */
class Watched {
  readonly s: VoxelStreamer;
  readonly swaps: SwapReport[] = [];
  /** The world as it should be drawn: the edits whose groups have swapped, in the order they were made. */
  drawn: PaletteStore = copyOracle();
  /** The world as it reads: every edit made. */
  read: PaletteStore = copyOracle();
  readonly wrong: string[] = [];
  /** The group of the last {@link clear} (0: none). */
  private cleared = 0;
  private waiting: { readonly group: number; readonly cmd: VoxelEditCommand }[] = [];

  constructor(workers: number, opts: Partial<VoxelStreamerOptions> = {}) {
    const disk = new DiskRegions(join(dir, 'world'));
    disks.push(disk);
    this.s = new VoxelStreamer({ store: createWorldStore(grid), source: disk.source(grid, 'stacked', 512), pool: pool(workers), ring: RING, budgetBytes: 256 * 1024 * 1024, dependencyRadius: jobRadius(WORLD_RULES), derive: true, rules: WORLD_RULES, mips: [], editDeriveMsPerUpdate: 10_000, ...opts });
    this.s.on((e) => {
      if (e.type === 'swap') this.swapped(e.report);
    });
  }

  async at(x: number, y: number, z: number): Promise<void> {
    this.s.setFocus(x, y, z);
    await this.s.settle();
    this.swaps.length = 0;
  }

  edit(cmd: VoxelEditCommand): number {
    const { group } = this.s.edit(cmd);
    applyEdit({ store: () => this.read }, cmd);
    this.waiting.push({ group, cmd });
    return group;
  }

  /** The sections an edit reaches, by key text. */
  reach(cmd: VoxelEditCommand): Set<string> {
    return new Set(dependentChunks(this.s.sections, editBounds(grid, cmd), this.s.radius).map((c) => `${c.cx},${c.cy},${c.cz}`));
  }

  /** How often each of some groups was in a swap. */
  times(groups: readonly number[]): number[] {
    return groups.map((g) => this.swaps.filter((r) => r.groups.includes(g)).length);
  }

  /** The swap a group was in, by its place among the swaps. */
  swapOf(group: number): number {
    return this.swaps.findIndex((r) => r.groups.includes(group));
  }

  /** Every edit is dropped: the returned group's swap brings the files' world back. */
  clear(): number {
    const group = this.s.clearOverlay();
    this.waiting = [];
    this.read = copyOracle();
    this.cleared = group;
    if (this.swapOf(group) >= 0) this.drawn = copyOracle();
    return group;
  }

  /** The swapped edits go into the drawn world; every section of the swap's chunks then equals a fresh derive of it. */
  private swapped(r: SwapReport): void {
    this.swaps.push(r);
    if (r.groups.includes(this.cleared)) this.drawn = copyOracle();
    for (const e of this.waiting) if (r.groups.includes(e.group)) applyEdit({ store: () => this.drawn }, e.cmd);
    this.waiting = this.waiting.filter((e) => !r.groups.includes(e.group));
    this.check(r.chunks, `swap ${this.swaps.length}`);
  }

  check(chunks: readonly P3[], what: string): void {
    const { s } = this;
    for (const [cx, cy, cz] of chunks) {
      for (const { sx, sy, sz } of sectionsOfChunk(grid, s.sections, cx, cy, cz)) {
        const got = s.derivedOf(sx, sy, sz, true)?.assembly ?? null;
        if (got === null) continue;
        const want = encodeDerived(deriveSectionFromStore(this.drawn, s.sections, sx, sy, sz, WORLD_RULES));
        if (Buffer.compare(Buffer.from(encodeDerived(got)), Buffer.from(want)) !== 0) this.wrong.push(`${what}: section ${sx},${sy},${sz}`);
      }
    }
  }
}

describe('streamer: the order edits are asked for in', () => {
  it("a task's hits on one place derive its sections once, and swap as one", async () => {
    const w = new Watched(2);
    const y = surfaceOf(oracle, 8, 8);
    await w.at(8, y, 8);
    const hits = Array.from({ length: 10 }, (_, i) => ball([6 + (i % 4), y - (i >> 2), 8], 3, 'dig'));
    const derives = w.s.counters.derives;
    const groups = hits.map((h) => w.edit(h));
    // Nothing is asked for while the task goes on, though every read sees the hits.
    expect(w.s.metrics().deriving).toBe(0);
    expect(expectChunksEqual(w.s, w.read)).toBeGreaterThan(30);
    await taskEnds();
    const jobs = w.s.metrics().deriving;
    expect(jobs).toBeGreaterThan(0);
    await w.s.settle();
    expect(w.swaps).toHaveLength(1);
    expect([...w.swaps[0]!.groups].sort((a, b) => a - b)).toEqual(groups);
    const reached = new Set(hits.flatMap((h) => [...w.reach(h)]));
    expect(w.s.counters.derives - derives).toBe(reached.size);
    expect(w.swaps[0]!.jobs).toBe(jobs);
    expect(w.s.counters.staleRefused).toBe(0);
    expect(w.wrong).toEqual([]);
  }, 60_000);

  it('an edit waits for one it shares a section with, and so does one sharing a section with that; one elsewhere does not', async () => {
    const w = new Watched(2);
    const y = surfaceOf(oracle, 8, 8);
    await w.at(8, y, 8);
    // Along x: the first at 8; the second beside it, over its section's face at 16; the third only meets the second; the fourth is far off.
    const first = ball([8, y, 8], 2, 'dig');
    const second = ball([19, y, 8], 5, 'place');
    const third = ball([37, y, 8], 4, 'dig', 41);
    const fourth = ball([-40, y, -40], 3, 'place');
    const shared = (a: VoxelEditCommand, b: VoxelEditCommand): boolean => [...w.reach(a)].some((k) => w.reach(b).has(k));
    expect([shared(first, second), shared(second, third), shared(first, third), shared(fourth, first) || shared(fourth, second) || shared(fourth, third)]).toEqual([true, true, false, false]);

    const jobsAfter = async (cmd: VoxelEditCommand): Promise<[number, number]> => {
      const group = w.edit(cmd);
      await taskEnds();
      return [group, w.s.metrics().deriving];
    };
    const [a, jobsA] = await jobsAfter(first);
    expect(jobsA).toBeGreaterThan(0);
    const [b, jobsB] = await jobsAfter(second);
    const [c, jobsC] = await jobsAfter(third);
    expect([jobsB, jobsC]).toEqual([jobsA, jobsA]);
    const [d, jobsD] = await jobsAfter(fourth);
    expect(jobsD).toBeGreaterThan(jobsA);
    // An update does not send what waits either, and says there is more to do.
    w.s.update();
    expect(w.s.metrics().deriving).toBe(jobsD);
    expect([w.s.idle(), w.s.idle(true)]).toEqual([false, false]);
    // Every read sees them all.
    expect(expectChunksEqual(w.s, w.read)).toBeGreaterThan(30);

    await w.s.settle();
    expect(w.times([a, b, c, d])).toEqual([1, 1, 1, 1]);
    expect(w.swaps.find((r) => r.groups.includes(a))!.groups).toEqual([a]);
    expect(w.swapOf(b)).toBeGreaterThan(w.swapOf(a));
    // The second and the third go in the same ask; they share a section, so they are one swap.
    expect(w.swapOf(c)).toBe(w.swapOf(b));
    expect(w.s.counters.staleRefused).toBe(0);
    expect(w.wrong).toEqual([]);
    expect(w.s.idle()).toBe(true);
  }, 60_000);

  it('digging at every turn without a pause: each swap lands while it goes on, nothing is derived for nothing', async () => {
    const w = new Watched(2);
    const y = surfaceOf(oracle, 8, 8);
    await w.at(8, y, 8);
    // A tunnel dug on and on, a cell a turn: each hit shares sections with the one before. Joined to the work on its way
    // (what a rebuild of anything else does), each would start it anew, and nothing would show before the digging stopped.
    const groups: number[] = [];
    let turns = 0;
    for (; w.swaps.length < 6 && turns < 3000; turns++) {
      groups.push(w.edit(ball([-24 + (turns % 48), y - 4 - (Math.floor(turns / 48) % 8), 8], 3, turns % 5 === 4 ? 'place' : 'dig')));
      await turn();
      w.s.update();
    }
    expect(w.swaps.length, `swaps in ${turns} turns of digging`).toBeGreaterThanOrEqual(6);
    await w.s.settle();
    expect(w.s.counters.staleRefused).toBe(0);
    expect(w.times(groups)).toEqual(groups.map(() => 1));
    expect(w.wrong).toEqual([]);
    expect(expectChunksEqual(w.s, w.read)).toBeGreaterThan(30);
  }, 120_000);

  it('an edit that waits goes along with a rebuild of anything else that would show part of it', async () => {
    const w = new Watched(2);
    const y = surfaceOf(oracle, 8, 8);
    await w.at(8, y, 8);
    const a = w.edit(ball([20, y, 8], 2, 'dig'));
    await taskEnds();
    // Over the face between two chunks (x 32): it shares a section with the first in the one and none in the other.
    const b = w.edit(ball([31, y, 8], 3, 'dig'));
    await taskEnds();
    const jobs = w.s.metrics().deriving;
    // An object that lets bodies through is put in the other chunk, which is derived again whole at once.
    w.s.setCollisionPass('door', collisionPassBox([20, y * VOXEL_SIZE_M, 2], [0, 0, 0, 1], [0.5, 1, 0.5], VOXEL_SIZE_M));
    expect(w.s.metrics().deriving).toBeGreaterThan(jobs);
    await w.s.settle();
    expect(w.swaps).toHaveLength(1);
    expect(w.swaps[0]!.groups).toEqual(expect.arrayContaining([a, b]));
    expect(w.wrong).toEqual([]);
  }, 60_000);

  it('what an update had no time left to send goes out before the next edit writes there: no edit is drawn with part of the next', async () => {
    // Time for one chunk's jobs an ask.
    const w = new Watched(2, { editDeriveMsPerUpdate: 0.01 });
    const y = surfaceOf(oracle, 0, 0);
    await w.at(0, y, 0);
    const first = ball([0, y, 0], 6, 'dig');
    const a = w.edit(first);
    await taskEnds();
    const jobs = w.s.metrics().deriving;
    const chunks = new Set([...w.reach(first)].map((k) => k.split(',').map((c) => Number(c) >> 1).join()));
    expect(jobs).toBeLessThan(chunks.size);
    // Across the corner the first one's chunks meet in, so it reaches sections of each.
    const b = w.edit(ball([0, y, 0], 3, 'place'));
    expect(w.s.metrics().deriving).toBeGreaterThan(jobs);
    await w.s.settle();
    expect(w.times([a, b])).toEqual([1, 1]);
    expect(w.swapOf(b)).toBeGreaterThan(w.swapOf(a));
    expect(w.s.counters.staleRefused).toBe(0);
    expect(w.wrong).toEqual([]);
  }, 60_000);

  it('the edits dropped while some wait: the swap that answers brings everything back to the files', async () => {
    const w = new Watched(2);
    const y = surfaceOf(oracle, 8, 8);
    await w.at(8, y, 8);
    // A hole that is drawn; then a second one on its way, and the first filled as it was, which waits for the second.
    const hole = ball([12, y, 8], 2, 'dig');
    w.edit(hole);
    await w.s.settle();
    const v = voxel();
    w.edit(ball([18, y, 8], 2, 'dig'));
    await taskEnds();
    const jobs = w.s.metrics().deriving;
    const b = editBounds(grid, hole);
    for (let x = b.minX; x <= b.maxX; x++) for (let i = b.minY; i <= b.maxY; i++) for (let z = b.minZ; z <= b.maxZ; z++) {
      oracle.voxelAt(x, i, z, v);
      if (v.material !== 0) w.edit(canonicalEditCommand({ v: 2, grid: 0, kind: 'set', cells: [x, i, z], voxel: { ...v } }));
    }
    await taskEnds();
    expect(w.s.metrics().deriving).toBe(jobs);
    // Everything goes: the overlay no longer says that anything differs where the first hole is still drawn.
    const group = w.clear();
    await w.s.settle();
    expect(w.swapOf(group)).toBeGreaterThanOrEqual(0);
    w.check([[0, y >> grid.shift, 0]], 'after the clear');
    expect(w.wrong).toEqual([]);
    expect(w.s.idle()).toBe(true);
    expect(expectChunksEqual(w.s, oracle)).toBeGreaterThan(30);
  }, 60_000);

  it('hits of every kind at random over one place: none is ever drawn in part, and each is reported once', async () => {
    const next = mulberry32(20261226);
    const roll = (n: number): number => Math.floor(next() * n);
    // With time for a chunk or two an ask, until five swaps have landed; and with objects coming in between, whose
    // chunks are derived again at once with all that waits there (so how many swaps land depends on the machine).
    for (const { editDeriveMsPerUpdate, objects } of [{ editDeriveMsPerUpdate: 0.05, objects: false }, { editDeriveMsPerUpdate: 10_000, objects: true }]) {
      const w = new Watched(2, { editDeriveMsPerUpdate });
      const y = surfaceOf(oracle, 8, 8);
      await w.at(8, y, 8);
      const groups: number[] = [];
      const swapped = (): number => w.swaps.filter((r) => r.sections > 0).length;
      let turns = 0;
      for (; objects ? turns < 200 : swapped() < 5 && turns < 1500; turns++) {
        for (let k = roll(3); k > 0; k--) {
          const at: P3 = [roll(56) - 20, y + roll(9) - 6, roll(56) - 20];
          const r = 1 + roll(5);
          const paint = canonicalEditCommand({ v: 2, grid: 0, kind: 'fill', min: at.map((c) => c - r), max: at.map((c) => c + r), mode: 'paint', voxel: { material: 41 + roll(3), role: VOXEL_ROLE.terrain, wetness: roll(8) } });
          groups.push(w.edit([ball(at, r, 'dig'), ball(at, r, 'place', 41 + roll(3)), paint][roll(3)]!));
        }
        if (objects && turns % 40 === 20) w.s.setCollisionPass('gate', collisionPassBox([roll(28) - 10, y * VOXEL_SIZE_M, roll(28) - 10], [0, 0, 0, 1], [0.5, 1, 0.5], VOXEL_SIZE_M));
        await turn();
        if (roll(4) > 0) w.s.update();
      }
      if (!objects) {
        expect(swapped(), `swaps in ${turns} turns`).toBeGreaterThanOrEqual(5);
        expect(w.s.counters.staleRefused).toBe(0);
      }
      await w.s.settle();
      expect(w.wrong).toEqual([]);
      expect(w.times(groups)).toEqual(groups.map(() => 1));
      expect(expectChunksEqual(w.s, w.read)).toBeGreaterThan(30);
    }
  }, 180_000);
});
