/**
 * The streaming core round several views (a split screen's stream has one a picture), against real boundaries:
 * `worker_threads` workers and region files on disk (the shared world: stream-fixture.ts). What one view gets round it
 * is proven in stream.test.ts and stream-levels.test.ts; here only what a second view changes.
 */
import { join } from 'node:path';
import { chunkDistance2, ChunkDrawBatcher, chunkInWorld, chunkKey, createWorldStore, inLoadRing, inViewPart, jobRadius, levelNodeDistance, NEAR_COVER_HIDDEN, VoxelStreamer, WORLD_RULES, type Focus, type NearCoverWire, type StreamRing, type ViewPart } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';
import { checkLevels } from './lod-checks';
import { DiskRegions } from './stream-node';
import { dir, disks, grid, HALF, oracle, pool, sleep, useStreamWorld } from './stream-fixture';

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

  it('tells each picture its part of the near ground: what the only view would have, and none of the other\'s', async () => {
    /** The near draws and the cover each view's picture shows, the views where they are told to be and the stream at rest. */
    const pictures = (views: Record<string, Focus>): Promise<Record<string, { near: Set<string>; cover: NearCoverWire }>> => {
      const s = streamer(256 * 1024 * 1024);
      const drawn = new Set<string>();
      let parts: readonly ViewPart[] = [];
      const covers = new Map<string | null, NearCoverWire>();
      new ChunkDrawBatcher('w', s, 32, (b) => {
        for (const c of b.chunks) {
          const key = `${c.level ?? 0}:${c.cx},${c.cy},${c.cz}`;
          if (c.kind === 'draw') drawn.add(key);
          else if (c.kind === 'remove') drawn.delete(key);
        }
        if (b.nearCover !== undefined) covers.set(null, b.nearCover);
        for (const p of b.parts ?? []) if (p.nearCover !== undefined) covers.set(p.view, p.nearCover);
        parts = b.parts ?? parts;
      });
      const shown = (view: string): { near: Set<string>; cover: NearCoverWire } => {
        const part = parts.find((p) => p.view === view);
        const inPart = (key: string): boolean => {
          const [level, at] = key.split(':') as [string, string];
          const side = 32 * 2 ** Number(level);
          const [nx, , nz] = at.split(',').map(Number) as [number, number, number];
          return part === undefined || inViewPart(part, nx * side, nz * side, side);
        };
        return { near: new Set([...drawn].filter(inPart)), cover: covers.get(part === undefined ? null : view)! };
      };
      const all = Object.entries(views).map(([view, at]) => ({ ...at, view }));
      // The second comes to a first who has their ground.
      s.setViews(all.slice(0, 1));
      return s.settle().then(async () => {
        s.setViews(all);
        await s.settle();
        await sleep(20);
        return Object.fromEntries(Object.keys(views).map((view) => [view, shown(view)]));
      });
    };
    const [{ main: alone }, both] = await Promise.all([pictures({ main: THERE }), pictures({ main: HERE, 'player-2': THERE })]);
    const { main: first, 'player-2': second } = both;
    expect(alone!.near.size).toBeGreaterThan(50);
    expect([...alone!.near].filter((k) => !second!.near.has(k))).toEqual([]);
    // Past the only view's: at most the coarse nodes of the other's ground that reach into its own.
    const reach = RING.unloadRadius + 32;
    const across = (key: string): number => {
      const [level, at] = key.split(':') as [string, string];
      const [nx, ny, nz] = at.split(',').map(Number) as [number, number, number];
      return levelNodeDistance(grid, [THERE], { level: Number(level), nx, ny, nz });
    };
    expect([...second!.near].filter((k) => across(k) > reach)).toEqual([]);
    expect([...second!.near].filter((k) => k.startsWith('0:')).sort()).toEqual([...alone!.near].filter((k) => k.startsWith('0:')).sort());
    // Where the far field is left out for the only view it is for this one, and the first's ground is not in it.
    const hidden = (c: NearCoverWire): Set<string> => new Set([...c.cells].flatMap((v, i) => (v !== NEAR_COVER_HIDDEN ? [] : [`${c.min[0] + (i % c.size[0])},${c.min[1] + (Math.floor(i / c.size[0]) % c.size[1])},${c.min[2] + Math.floor(i / (c.size[0] * c.size[1]))}`])));
    const mine = hidden(second!.cover);
    expect(hidden(alone!.cover).size).toBeGreaterThan(50);
    expect([...hidden(alone!.cover)].filter((k) => !mine.has(k))).toEqual([]);
    expect(first!.cover.min[0] + first!.cover.size[0]).toBeLessThan(8);
    expect(first!.near.size).toBeGreaterThan(50);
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
