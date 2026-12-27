/**
 * Paths over every resident chunk, at real boundaries: the runtime's world host over region files on disk, streamed
 * and derived in `worker_threads` workers running the bundled worker, Rapier holding the bodies; a flat 128 m world
 * and a closed 6 × 5 m house with a door, made by the building generator, in structure grid 1 (neutral fixtures).
 *
 * - The load ring's height ends inside the house's chunk (its top sections reach a chunk not coming) and inside the
 *   world's ground chunk (its lower sections likewise): each chunk is walked from the sections that have results, so
 *   a path on the house's floor and one on the world's ground are found, never `unknown` for want of the stranded
 *   sections.
 * - A path asked while the house's chunk is resident and its results are still being derived waits for them (it is
 *   not answered `unknown`), and is found once they land.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPhysicsPort3D } from '@thirdlight/physics-rapier';
import { VoxelWorldHost, type VoxelHostEvents } from '@thirdlight/runtime';
import { anchoredDefinition, boxChunks, chunkBoxCells, BUILDING_GENERATOR, BUILDING_GENERATOR_VERSION, chunkGrid, createDenseChunk, createWorldStore, gridChunkExtent, parseStructureDefinition, VOXEL_ROLE, VOXEL_SIZE_M, WALK_QUERY_WAIT_SERVES, WorkerPool, type JobRequest, type LinkedWalkQueries, type PoolWorker, type VoxelStreamer, type WalkGraph } from '@thirdlight/voxel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RegionSet } from './regions';
import { bundleWorker, DiskRegions, nodePoolWorker, REPO, TEST_WORLD_ID } from './stream-node';

const grid = chunkGrid(32);
const M = VOXEL_SIZE_M;
const STONE = 9;
/** Where the house's grid stands (its cell 0, metres): its floor slab on the world's ground (top at y 0). */
const AT: [number, number, number] = [-3, 0, -2.5];
type PathAnswer = Parameters<VoxelHostEvents['pathAnswered']>[0];
let dir = '';
let workerFile = '';
let houseFiles: string[] = [];

function writeStore(store: ReturnType<typeof createWorldStore>, folder: string, gridId: number): string[] {
  mkdirSync(folder, { recursive: true });
  const out: string[] = [];
  for (const [name, b] of new RegionSet(store, 'stacked', 512, TEST_WORLD_ID, gridId).allFiles()) {
    writeFileSync(join(folder, name), b);
    out.push(name);
  }
  return out;
}

beforeAll(async () => {
  const base = join(REPO, 'dist', 'voxel-bench');
  mkdirSync(base, { recursive: true });
  dir = mkdtempSync(join(base, 'grid-walk-'));
  workerFile = await bundleWorker('stream-worker-node', join(base, `grid-walk-worker-${process.pid}.mjs`));
  const ground = createWorldStore(grid);
  const g = { material: 3, role: VOXEL_ROLE.terrain, shape: 15, wetness: 0 };
  for (let x = -128; x < 128; x++) for (let z = -128; z < 128; z++) for (let y = -8; y < 0; y++) ground.setVoxel(x, y, z, g);
  writeStore(ground, join(dir, 'world'), 0);
  // 6 × 5 m, walls 3 m, a flat roof, a 1.5 m door in its front wall (z 0).
  const def = anchoredDefinition(
    parseStructureDefinition({
      footprint: [{ id: 'room', points: [[0, 0], [12, 0], [12, 10], [0, 10]] }],
      storeys: 1,
      storeyHeight: 7,
      foundationDepth: 0,
      roof: { shape: 'flat', overhang: 0, axis: 'x' },
      materials: { wall: STONE, floor: STONE, roof: STONE, foundation: STONE, stair: STONE },
      openings: [{ id: 'door', polygon: 'room', edge: 0, storey: 0, at: 5, width: 3, height: 5, sill: 0 }],
      stairs: [],
      generator: BUILDING_GENERATOR_VERSION,
    }),
  );
  const house = createWorldStore(grid);
  const out = createDenseChunk(grid);
  for (const c of boxChunks(grid, BUILDING_GENERATOR.box(def))) if (BUILDING_GENERATOR.chunk(def, grid, c.cx, c.cy, c.cz, out)) house.importChunk(c.cx, c.cy, c.cz, out);
  houseFiles = writeStore(house, join(dir, 'house'), 1);
}, 120_000);

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(workerFile, { force: true });
});

/** A worker whose replies to the jobs other than loads for the house's chunk (grid 1, chunk 0 0 0) wait in `queue` while `hold.on`. */
function gatedWorker(hold: { on: boolean }, queue: Array<() => void>): PoolWorker {
  const w = nodePoolWorker(workerFile);
  const ids = new Set<number>();
  return {
    post: (m: JobRequest, t) => {
      const c = (m.input as { chunk?: { grid: number; cx: number; cy: number; cz: number } }).chunk;
      if (hold.on && m.kind !== 'load' && c?.grid === 1 && c.cx === 0 && c.cy === 0 && c.cz === 0) ids.add(m.id);
      w.post(m, t);
    },
    listen: (onMessage, onError) =>
      w.listen((d) => {
        if (ids.has((d as { id: number }).id)) queue.push(() => onMessage(d));
        else onMessage(d);
      }, onError),
    terminate: () => w.terminate(),
  };
}

/**
 * The runtime's world host over the flat world and the house, with a load ring 32 m high and its focus on a body
 * standing on the house's floor; the house grid's derives held while `hold.on`.
 */
async function rig(hold: { on: boolean }) {
  const r = await createPhysicsPort3D({ character: { position: { x: 0, y: 0, z: 0 }, radius: 0.3, halfHeight: 0.5, offset: { x: 0, y: 0.8, z: 0 } }, noCharacter: true, statics: [], solver: { hz: 60, gravityY: -9.81 }, controller: { offsetSkin: 0.01, groundSnap: 0.1, maxSlopeClimbRad: 0.8, minSlopeSlideRad: 0.9, autostep: false } });
  if (!r.ok) throw new Error(r.error.message);
  const answers: PathAnswer[] = [];
  let q = 0;
  const events: VoxelHostEvents = { changed: () => undefined, answered: () => undefined, nextWait: () => 0, saved: () => undefined, nextSave: () => 0, mismatch: () => undefined, pathAnswered: (a) => answers.push(a), reachAnswered: () => undefined, nextQuery: () => ++q, warn: () => undefined };
  const queue: Array<() => void> = [];
  const disk = new DiskRegions(join(dir, 'world'));
  const houseDisk = new DiskRegions(join(dir, 'house'));
  const source = houseDisk.source(grid, 'stacked', 512, 64, 1);
  const extent = await gridChunkExtent(source, 'stacked', houseFiles);
  let streamer: VoxelStreamer | null = null;
  const host = new VoxelWorldHost(
    { world: 'w', ring: { loadRadius: 48, loadHeight: 32 }, collision: { radius: 16, height: 16 } } as never,
    { id: 'test', lighting: 'low', voxelFarField: 'off' } as never,
    {
      open: async () => ({
        grid,
        worldId: TEST_WORLD_ID,
        source: disk.source(grid, 'stacked', 512),
        pool: new WorkerPool({ size: 4, create: () => gatedWorker(hold, queue), timeoutMs: 60_000, maxQueued: 256 }),
        grids: [{ place: { gridId: 1, position: AT, yawRad: 0, box: chunkBoxCells(extent!, grid.edge) }, source, extent }],
        present: (s) => {
          streamer = s;
        },
      }),
    },
    r.port,
    events,
    () => 0,
  );
  // A body on the house's floor (its top 0.5 m over the grid's cell 0): the stream focus and the collision focus.
  const body: [number, number, number] = [AT[0] + 3, AT[1] + 1, AT[2] + 3];
  // `serve` false: the world steps and its paths are not served (a query's wait is bounded in serves, not time).
  let serves = 0;
  const step = (serve = true): void => {
    host.step({ stream: [body], collide: [body], collideVelocity: [[0, 0, 0]] });
    if (serve && host.servePaths(4)) serves++;
  };
  const run = async (what: string, ok: () => boolean, ms = 60_000, serve = true): Promise<void> => {
    const t0 = performance.now();
    while (!ok()) {
      if (performance.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
      step(serve);
      await new Promise((d) => setTimeout(d, 5));
    }
  };
  await run('the world to open', () => streamer !== null);
  const house = (): { streamer: VoxelStreamer; walk: WalkGraph } => (host as unknown as { grids: Array<{ streamer: VoxelStreamer; walk: WalkGraph }> }).grids[0]!;
  const release = (): void => {
    hold.on = false;
    for (const go of queue.splice(0)) go();
  };
  const close = async (): Promise<void> => {
    host.dispose();
    await disk.close();
    await houseDisk.close();
  };
  // Whether the house grid's graph, its links and the world's chunks under it are made (what a path into it waits for).
  const houseCurrent = (): boolean => (host as unknown as { paths: { linked: LinkedWalkQueries } }).paths.linked.gridsCurrent([1]);
  return { host, answers, step, run, house, world: () => streamer!, release, close, houseCurrent, serves: () => serves };
}

/** Two places on the house's floor (world metres, a cell over the floor), and whether a point lies inside its walls. */
const FROM: [number, number, number] = [AT[0] + 1.5, AT[1] + 1, AT[2] + 1.5];
const TO: [number, number, number] = [AT[0] + 4.5, AT[1] + 1, AT[2] + 3.5];
const inHouse = (p: readonly number[]): boolean => p[0]! > AT[0] && p[0]! < AT[0] + 6 && p[2]! > AT[2] && p[2]! < AT[2] + 5 && Math.abs(p[1]! - (AT[1] + 0.5)) < 1e-6;

describe('the walk graph over every resident chunk', () => {
  it('walks a chunk whose sections at the load ring\'s height are stranded: a path on a house\'s floor and one on the world\'s ground are found (real workers, real Rapier)', async () => {
    const r = await rig({ on: false });
    await r.run('the house\'s chunk and the world\'s ground in, their graphs made', () => {
      const h = r.house();
      return h.streamer.chunkReady(0, 0, 0) && r.world().chunkReady(0, -1, 0) && !h.walk.pending && !(r.host.walkGraph?.pending ?? true);
    });
    // The case: the ring's height ends at the house's chunk's top (the chunk over it is not coming) and in the world's
    // ground chunk's bottom (the chunk under it likewise), so a section of each has no result and none is coming.
    const per = 2;
    const strandedIn = (s: VoxelStreamer, cy: number): number => {
      let n = 0;
      for (let sx = 0; sx < per; sx++) for (let sy = 0; sy < per; sy++) for (let sz = 0; sz < per; sz++) if (s.sectionStranded(sx, cy * per + sy, sz)) n++;
      return n;
    };
    expect(r.house().streamer.isResident(0, 1, 0)).toBe(false);
    expect(strandedIn(r.house().streamer, 0)).toBeGreaterThan(0);
    expect(strandedIn(r.world(), -1)).toBeGreaterThan(0);
    // Both chunks are walked from the sections that have results.
    expect(r.house().walk.chunkAt(0, 0, 0)).not.toBeNull();
    expect(r.host.walkGraph!.chunkAt(0, -1, 0)).not.toBeNull();
    // A path across the house's floor, and one across the world's ground in front of it.
    const inside = r.host.findPath(FROM, TO);
    const outside = r.host.findPath([8, 0.25, -8], [14, 0.25, -12]);
    await r.run('both answered', () => r.answers.length === 2);
    const a = r.answers.find((x) => x.path === inside)!;
    const b = r.answers.find((x) => x.path === outside)!;
    expect(a.status, JSON.stringify(a)).toBe('found');
    expect(a.stale).toBeUndefined();
    for (const p of a.points) expect(inHouse(p), `${p}`).toBe(true);
    expect(b.status, JSON.stringify(b)).toBe('found');
    expect(b.points.at(-1)![1]).toBeCloseTo(0, 6);
    await r.close();
  }, 180_000);

  it('a path asked while the house\'s chunk is resident and still deriving waits for its results, then is found (real workers)', async () => {
    const hold = { on: true };
    const r = await rig(hold);
    // The house's chunk is in, its derives held: no results yet, and they are coming.
    await r.run('the house\'s chunk resident', () => r.house().streamer.isResident(0, 0, 0));
    expect(r.house().streamer.chunkReady(0, 0, 0)).toBe(false);
    expect(r.house().streamer.resultsComing(0, 0, 0)).toBe(true);
    const id = r.host.findPath(FROM, TO);
    for (let i = 0; i < 30; i++) {
      r.step();
      await new Promise((d) => setTimeout(d, 5));
    }
    // Not answered while its results are on their way (never `unknown` for a resident place).
    expect(r.answers, JSON.stringify(r.answers)).toEqual([]);
    const held = r.serves();
    expect(held).toBeGreaterThan(0);
    r.release();
    // The results land and the house's graph and links are made with no serve between: the query's wait is counted in
    // serves (its bound), and this rig steps far faster than a frame, so serving while a loaded host derives could
    // spend the bound before the results land, whatever the product does.
    await r.run('the house\'s results made', () => r.house().streamer.chunkReady(0, 0, 0) && !r.house().walk.pending && r.houseCurrent(), 60_000, false);
    expect(r.answers).toEqual([]);
    await r.run('the path answered', () => r.answers.length > 0);
    // It waited every serve the results were held, and was answered within its bound.
    expect(r.serves()).toBeLessThan(WALK_QUERY_WAIT_SERVES);
    const a = r.answers[0]!;
    expect(a.path).toBe(id);
    expect(a.status, JSON.stringify(a)).toBe('found');
    expect(a.stale).toBeUndefined();
    for (const p of a.points) expect(inHouse(p), `${p}`).toBe(true);
    await r.close();
  }, 180_000);
});
