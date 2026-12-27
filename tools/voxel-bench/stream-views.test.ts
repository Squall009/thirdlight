/**
 * The streaming core round several views (a split screen's stream has one a picture), against real boundaries:
 * `worker_threads` workers and region files on disk (the shared world: stream-fixture.ts). What one view gets round it
 * is proven in stream.test.ts and stream-levels.test.ts; here only what a second view changes.
 */
import { join } from 'node:path';
import { chunkDistance2, chunkInWorld, chunkKey, createWorldStore, inLoadRing, jobRadius, levelNodeDistance, VoxelStreamer, WORLD_RULES, type Focus, type StreamRing } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';
import { checkLevels } from './lod-checks';
import { DiskRegions } from './stream-node';
import { dir, disks, grid, HALF, oracle, pool, useStreamWorld } from './stream-fixture';

useStreamWorld();

const RING: StreamRing = { loadRadius: 176, unloadRadius: 200, loadHeight: 96, unloadHeight: 128, nearRadius: 48 };
const LEVELS = { radii: [32, 96], hysteresis: 8 };
/** Two places on the hilly square with nothing of the one's ring in the other's. */
const HERE: Focus = { x: -HALF + 56, y: 40, z: 0 };
const THERE: Focus = { x: HALF - 56, y: 40, z: 40 };

function streamer(budget: number, levels = true): VoxelStreamer {
  const disk = new DiskRegions(join(dir, 'world'));
  disks.push(disk);
  return new VoxelStreamer({
    store: createWorldStore(grid),
    source: disk.source(grid, 'stacked', 512),
    pool: pool(3),
    ring: RING,
    budgetBytes: budget,
    dependencyRadius: jobRadius(WORLD_RULES),
    derive: true,
    rules: WORLD_RULES,
    sectionEdge: 32,
    ...(levels ? { mips: [{ level: 1, radius: 176 }, { level: 2, radius: 176 }], levels: LEVELS } : {}),
  });
}

/** The chunks with ground in them that the load ring round a place holds. */
function groundRound(at: Focus): { cx: number; cy: number; cz: number }[] {
  const out: { cx: number; cy: number; cz: number }[] = [];
  const stored = new Set(oracle.chunkKeys());
  for (let cx = (at.x - RING.loadRadius) >> 5; cx <= (at.x + RING.loadRadius) >> 5; cx++) {
    for (let cz = (at.z - RING.loadRadius) >> 5; cz <= (at.z + RING.loadRadius) >> 5; cz++) {
      for (let cy = -4; cy <= 4; cy++) {
        if (chunkInWorld(grid, cx, cy, cz) && inLoadRing(grid, RING, at, cx, cy, cz) && stored.has(chunkKey(grid, cx, cy, cz))) out.push({ cx, cy, cz });
      }
    }
  }
  return out;
}

describe('streamer round two views (workers, region files on disk)', () => {
  it('loads and draws round each what the only view would have, and lets the second\'s ground go when it leaves', async () => {
    const s = streamer(256 * 1024 * 1024);
    const lod = s.mips!.lod;
    const drawn = (at: Focus): string[] =>
      [...lod.drawn.nodes()].filter((n) => levelNodeDistance(grid, [at], n) <= RING.loadRadius).map((n) => `${n.level}:${n.nx},${n.ny},${n.nz}`).sort();
    s.setFocus(THERE.x, THERE.y, THERE.z);
    await s.settle();
    const alone = drawn(THERE);
    expect(alone.filter((k) => k.startsWith('0:')).length).toBeGreaterThan(0);
    expect(alone.filter((k) => k.startsWith('1:')).length).toBeGreaterThan(0);
    s.setFocus(HERE.x, HERE.y, HERE.z);
    await s.settle();
    const first = drawn(HERE);
    // The second view comes to the first.
    s.setViews([HERE, THERE]);
    await s.settle();
    for (const at of [HERE, THERE]) {
      const ground = groundRound(at);
      expect(ground.length).toBeGreaterThan(50);
      expect(ground.filter((c) => !s.isResident(c.cx, c.cy, c.cz))).toEqual([]);
    }
    expect([drawn(HERE), drawn(THERE)]).toEqual([first, alone]);
    const c = checkLevels(lod.drawn.nodes());
    expect([c.doubled, c.unbalanced]).toEqual([0, 0]);
    // It leaves: only the first's ring stays, drawn as it was.
    s.setViews([HERE]);
    await s.settle();
    expect(drawn(HERE)).toEqual(first);
    for (const g of groundRound(THERE)) expect(s.isResident(g.cx, g.cy, g.cz)).toBe(false);
  }, 60_000);

  it('drops what is farthest from both when the one budget is full: each keeps its near ground', async () => {
    const s = streamer(256 * 1024 * 1024, false);
    s.setViews([HERE, THERE]);
    await s.settle();
    s.budgetBytes = Math.floor(s.metrics().bytes.total * 0.45);
    s.update();
    await s.settle();
    expect(s.counters.evictions).toBeGreaterThan(0);
    const cut = (at: Focus): { kept: number; far: number } => {
      const all = groundRound(at).map((c) => ({ d2: chunkDistance2(grid, at, c.cx, c.cy, c.cz), here: s.isResident(c.cx, c.cy, c.cz) }));
      return { kept: all.filter((c) => c.here).length, far: Math.min(...all.filter((c) => !c.here).map((c) => c.d2)) };
    };
    const [a, b] = [cut(HERE), cut(THERE)];
    expect(Math.min(a.kept, b.kept)).toBeGreaterThan(10);
    // The ground is cut off at about the same distance round each (a chunk's width either way).
    expect(Math.abs(Math.sqrt(a.far) - Math.sqrt(b.far))).toBeLessThan(32);
    expect(Math.sqrt(Math.min(a.far, b.far))).toBeGreaterThan(48);
  }, 60_000);

  it('keeps what is still inside a view\'s own bounds while another goes far away', async () => {
    const s = streamer(256 * 1024 * 1024, false);
    s.setViews([HERE, HERE]);
    await s.settle();
    const mine = groundRound(HERE);
    for (let i = 1; i <= 8; i++) {
      s.setViews([HERE, { x: HERE.x + ((THERE.x - HERE.x) * i) / 8, y: 40, z: 5 * i }]);
      s.update();
      expect(mine.filter((c) => !s.isResident(c.cx, c.cy, c.cz))).toEqual([]);
    }
    await s.settle();
    const last = { x: THERE.x, y: 40, z: 40 };
    expect(groundRound(last).filter((c) => !s.isResident(c.cx, c.cy, c.cz))).toEqual([]);
  }, 60_000);
});
