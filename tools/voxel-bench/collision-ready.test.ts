/**
 * When the runtime's voxel world lets a body stand on its ground, at real
 * boundaries: the runtime's world host streaming region files on disk
 * through `worker_threads` workers running the bundled worker, its chunk
 * bodies in the engine's Rapier port. A chunk's first `chunk` event comes
 * with the sections that could derive; one whose apron reaches a chunk not
 * loaded yet waits. Here a neighbour's load is held, so the chunk under
 * the point has had its event and a body while the sections next to that
 * neighbour (the ground under the point) have none: the column must not
 * count as settled until they do, or a body let go there falls through.
 * (A section waiting for a chunk that is not coming, at the load ring's
 * edge, counts as the world's edge, as it is drawn.)
 *
 * Where no fine collision has come (its derives held back), a body comes to
 * rest on the coarse floor made of the far cache's 2 m ground (level-2 nodes
 * downsampled by the engine's own mip code from the same world, served from
 * memory as the far cache's reads are), standing or moving at 60 m/s; once
 * the fine ground arrives it replaces the floor and the body ends on it,
 * neither falling through nor thrown up.
 *
 * Bodies and structure grids: a body standing on a room's floor in a
 * structure grid (a 3 m ceiling, its roof within the hand-over's reach) when
 * the world's fine ground replaces the coarse floor under it stays on that
 * floor; a body the fine ground holds inside it is lifted out onto it; and a
 * body placed in a room whose grid has not streamed in waits for the grid's
 * floor instead of falling through it onto the world's ground; a body standing
 * at the cells' surface beside a dug wall's foot, where the soft ground's
 * rounding of the inner corner lies over the cells, ends on that surface,
 * never under it.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPhysicsPort3D } from '@thirdlight/physics-rapier';
import { VoxelWorldHost, worldReadyAround, type VoxelHostEvents } from '@thirdlight/runtime';
import { anchoredDefinition, boxChunks, chunkBoxCells, BUILDING_GENERATOR, BUILDING_GENERATOR_VERSION, chunkGrid, chunkOfKey, createDenseChunk, createWorldStore, downsampleMip, encodeDenseChunk, FAR_GROUND_LEVEL, FarNodeIndex, gridChunkExtent, mipChildren, mipNodeKey, parseStructureDefinition, VOXEL_ROLE, VOXEL_SIZE_M, WorkerPool, type ChunkSource, type DenseChunk, type FarNodeSource, type JobRequest, type MipNode, type PaletteStore, type PoolWorker, type RegionChunkRead, type VoxelRecord, type VoxelStreamer } from '@thirdlight/voxel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RegionSet } from './regions';
import { bundleWorker, DiskRegions, nodePoolWorker, REPO, TEST_WORLD_ID, writeWorldRegions } from './stream-node';
import { cliffWorld, hillyWorld } from './worlds';

const grid = chunkGrid(32);
const HALF = 128;
let dir = '';
let workerFile = '';
/** The ground's top cell (y) at the column tested. */
let groundY = 0;
/** The world as written (every chunk): the fine ground's oracle and the far cache's source. */
let oracle: PaletteStore;
/** The cliff world as written (the floor's cliff case). */
let cliffOracle: PaletteStore;
/** The column tested (cells): the last cell of chunk 0 along x, next to chunk 1, whose load is held. */
const X = 31;
const Z = 4;

beforeAll(async () => {
  const base = join(REPO, 'dist', 'voxel-bench');
  mkdirSync(base, { recursive: true });
  dir = mkdtempSync(join(base, 'collision-ready-'));
  workerFile = await bundleWorker('stream-worker-node', join(base, `collision-ready-worker-${process.pid}.mjs`));
  oracle = createWorldStore(grid);
  writeWorldRegions(hillyWorld({ footprint: 2 * HALF }).grids[0]!, grid, join(dir, 'world'), 'stacked', 512, -HALF, -HALF, HALF, HALF, oracle);
  const v: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  for (groundY = 200; groundY > -200 && oracle.voxelAt(X, groundY, Z, v).material === 0; groundY--);
  cliffOracle = createWorldStore(grid);
  writeWorldRegions(cliffWorld({ footprint: 2 * HALF }).grids[0]!, grid, join(dir, 'cliff'), 'stacked', 512, -HALF, -HALF, HALF, HALF, cliffOracle);
  // Flat ground with its top at y 0, its far cache made from it or from the same ground 2 m lower; a room in grid 1.
  flat = flatStore(0);
  flatLow = flatStore(-2);
  flatHigh = flatStore(1.5);
  writeStore(flat, join(dir, 'flat'), 0);
  room = roomStore();
  writeStore(room, join(dir, 'room'), 1);
  writeStore(wallFootStore(), join(dir, 'wall-foot'), 0);
}, 120_000);

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(workerFile, { force: true });
});

/** A worker whose load replies for chunks `held` names wait in `queue` until the test lets them go. */
function gatedWorker(held: (m: JobRequest) => boolean, queue: Array<() => void>): PoolWorker {
  const w = nodePoolWorker(workerFile);
  const ids = new Set<number>();
  return {
    post: (m, t) => {
      if (held(m)) ids.add(m.id);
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

const events: VoxelHostEvents = { changed: () => undefined, answered: () => undefined, nextWait: () => 0, saved: () => undefined, nextSave: () => 0, mismatch: () => undefined,
      pathAnswered: () => undefined,
      reachAnswered: () => undefined,
      nextQuery: () => 0, warn: (m) => console.warn(m) };

describe('a voxel world under a body', () => {
  it('counts a column settled only once every section of its chunks has its result, not at a chunk’s first event', async () => {
    const r = await createPhysicsPort3D({
      character: { position: { x: 0, y: 0, z: 0 }, radius: 0.3, halfHeight: 0.5, offset: { x: 0, y: 0.8, z: 0 } },
      noCharacter: true,
      statics: [],
      solver: { hz: 60, gravityY: -9.81 },
      controller: { offsetSkin: 0.01, groundSnap: 0.1, maxSlopeClimbRad: 0.8, minSlopeSlideRad: 0.9, autostep: false },
    });
    if (!r.ok) throw new Error(r.error.message);
    const cy = Math.floor(groundY / grid.edge);
    const queue: Array<() => void> = [];
    // The chunk beside the ground's chunk (+x): its load is held (its worker stays busy with it, so the pool has spares).
    const holds = (m: JobRequest): boolean => {
      if (m.kind !== 'load') return false;
      const c = (m.input as { chunk?: { cx: number; cy: number; cz: number } }).chunk;
      return c !== undefined && c.cx === 1 && c.cy === cy && c.cz === 0;
    };
    const disk = new DiskRegions(join(dir, 'world'));
    // The chunks that have had their first `chunk` event (what the host marks derived).
    const chunkEvents = new Set<string>();
    let streamer: VoxelStreamer | null = null;
    const host = new VoxelWorldHost(
      { world: 'w', ring: { loadRadius: 32, loadHeight: 32 }, collision: { radius: 16, height: 16 } } as never,
      null,
      {
        open: async () => ({
          grid,
          worldId: TEST_WORLD_ID,
          source: disk.source(grid, 'stacked', 512),
          pool: new WorkerPool({ size: 4, create: () => gatedWorker(holds, queue), timeoutMs: 60_000, maxQueued: 256 }),
          present: (s) => {
            streamer = s;
            s.on((e) => {
              if (e.type === 'chunk') chunkEvents.add(`${e.cx},${e.cy},${e.cz}`);
            });
          },
        }),
      },
      r.port,
      events,
      () => 0,
    );
    const at: [number, number, number] = [(X + 0.5) * VOXEL_SIZE_M, (groundY + 2) * VOXEL_SIZE_M, (Z + 0.5) * VOXEL_SIZE_M];
    const step = (): void => host.step({ stream: [at], collide: [at] });
    const until = async (what: string, ok: () => boolean, ms = 30_000): Promise<void> => {
      const t0 = performance.now();
      while (!ok()) {
        if (performance.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
        step();
        await new Promise((d) => setTimeout(d, 5));
      }
    };
    // The column's chunks have all had their first event (the ground chunk's sections next to chunk 1 wait on it).
    await until('the world to open', () => streamer !== null);
    await until('the ground chunk’s first event, with chunk 1 held', () => chunkEvents.has(`0,${cy},0`) && queue.length > 0);
    for (let i = 0; i < 30; i++) step();
    expect(streamer!.isResident(1, cy, 0)).toBe(false);
    expect(streamer!.chunkReady(0, cy, 0)).toBe(false);
    // The column is not settled: the ground under the point is in a section still waiting.
    expect(host.collisionReadyAt(at[0], at[2])).toBe(false);
    // Nor is the world ready round a body standing there (its scene's `ctx.scenes.ready`), its focus chunk drawn or not.
    expect(worldReadyAround(host, [at], [at])).toBe(false);
    // Chunk 1 lands: every section derives, and the column settles on the ground's body.
    for (const go of queue.splice(0)) go();
    await until('the column to settle', () => host.collisionReadyAt(at[0], at[2]));
    await until('the world to be ready round the body', () => worldReadyAround(host, [at], [at]));
    // The column may settle on the chunk's collision-only result first (its body stands for the ground until the full
    // result lands): under load that result can come a step before the full one, so the full one is waited for.
    await until('the ground chunk\u2019s full result', () => streamer!.chunkReady(0, cy, 0));
    expect(streamer!.chunkReady(0, cy, 0)).toBe(true);
    // The ground under the point collides now, at the ground's top (within a cell: the terrain mesher's slopes).
    const top = at[1] + 4;
    const hit = r.port.raycast({ x: at[0], y: top, z: at[2] }, { x: 0, y: -1, z: 0 }, 20);
    expect(hit).not.toBeNull();
    expect(Math.abs(top - hit!.distance - (groundY + 1) * VOXEL_SIZE_M)).toBeLessThanOrEqual(VOXEL_SIZE_M);
    host.dispose();
    await disk.close();
  }, 120_000);
});

/**
 * The world's far cache at the floor's level, from memory: level-1 then level-2 nodes downsampled from the world's
 * chunks by the engine's mip code, stored as the far cache stores a node (its codec bytes), its index listing them.
 */
function farSource(store: PaletteStore): FarNodeSource {
  const L = FAR_GROUND_LEVEL;
  let below = new Map<string, DenseChunk | null>();
  const c = { cx: 0, cy: 0, cz: 0 };
  let present: MipNode[] = [];
  for (const key of store.chunkKeys()) {
    chunkOfKey(grid, key, c);
    present.push({ level: 0, nx: c.cx, ny: c.cy, nz: c.cz });
  }
  const bytes = new Map<string, Uint8Array>();
  const index = new FarNodeIndex(grid, L, L);
  for (let level = 1; level <= L; level++) {
    const parents = new Map<string, MipNode>();
    for (const n of present) {
      const p: MipNode = { level, nx: n.nx >> 1, ny: n.ny >> 1, nz: n.nz >> 1 };
      parents.set(mipNodeKey(p), p);
    }
    const next = new Map<string, DenseChunk | null>();
    for (const [key, n] of parents) {
      const kids = mipChildren(n).map((k): DenseChunk | null => {
        if (level > 1) return below.get(mipNodeKey(k)) ?? null;
        const d = createDenseChunk(grid);
        return store.exportChunk(k.nx, k.ny, k.nz, d) ? d : null;
      });
      const out = createDenseChunk(grid);
      next.set(key, downsampleMip(grid, kids, out) ? out : null);
      if (level === L && next.get(key) !== null) {
        const b = encodeDenseChunk(grid, out)!;
        bytes.set(key, b);
        index.add(n, b.byteLength);
      }
    }
    below = next;
    present = [...parents.values()];
  }
  return {
    grid,
    minLevel: L,
    maxLevel: L,
    index: async () => index,
    read: async (level, nodes) => nodes.map((n): RegionChunkRead => {
      const b = bytes.get(mipNodeKey({ level, nx: n.cx, ny: n.cy, nz: n.cz }));
      return b === undefined ? { cx: n.cx, cy: n.cy, cz: n.cz, kind: 'air' } : { cx: n.cx, cy: n.cy, cz: n.cz, kind: 'stored', bytes: b.slice(), raw: true };
    }),
    invalidate: () => undefined,
    memoryBytes: () => 0,
  };
}

/** The rings a floor rig's world streams with (metres), and the camera's height over the body (the stream focus). */
interface FloorRigRings {
  readonly ring: { readonly loadRadius: number; readonly loadHeight: number };
  readonly collision: { readonly radius: number; readonly height: number };
  readonly cameraUp: number;
}

/** The coarse floor's test rig: the runtime's world host over the world with its chunk reads held, a character on Rapier. */
async function floorRig(world = 'world', oracle: PaletteStore = defaultOracle(), rings: FloorRigRings = { ring: { loadRadius: 48, loadHeight: 32 }, collision: { radius: 16, height: 16 }, cameraUp: 0 }) {
  const r = await createPhysicsPort3D({
    character: { position: { x: 0, y: 0, z: 0 }, radius: 0.3, halfHeight: 0.5, offset: { x: 0, y: 0.8, z: 0 } },
    statics: [],
    solver: { hz: 60, gravityY: -9.81 },
    controller: { offsetSkin: 0.01, groundSnap: 0.1, maxSlopeClimbRad: 0.8, minSlopeSlideRad: 0.9, autostep: false },
  });
  if (!r.ok) throw new Error(r.error.message);
  const port = r.port;
  // The world's chunk reads are held until let go (the workers stay free): only the far cache's ground is there.
  let hold = true;
  const queue: Array<() => void> = [];
  const disk = new DiskRegions(join(dir, world));
  const chunks = disk.source(grid, 'stacked', 512);
  const source = new Proxy(chunks, {
    get(t, k) {
      if (k === 'read') return (list: Parameters<typeof chunks.read>[0]) => (hold ? new Promise<Awaited<ReturnType<typeof chunks.read>>>((ok) => queue.push(() => void chunks.read(list).then(ok))) : chunks.read(list));
      const v = Reflect.get(t, k) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    },
  });
  let streamer: VoxelStreamer | null = null;
  const host = new VoxelWorldHost(
    { world: 'w', ring: rings.ring, collision: rings.collision } as never,
    // The far field is not drawn here: the floor reads the far cache all the same.
    { id: 'test', lighting: 'low', voxelFarField: 'off' } as never,
    {
      open: async () => ({
        grid,
        worldId: TEST_WORLD_ID,
        source,
        pool: new WorkerPool({ size: 4, create: () => nodePoolWorker(workerFile), timeoutMs: 60_000, maxQueued: 256 }),
        far: farSource(oracle),
        present: (s) => {
          streamer = s;
        },
      }),
    },
    port,
    events,
    () => 0,
  );
  const v: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  /** The fine ground's top (metres) under a point: its highest solid cell's top. */
  const fineGround = (x: number, z: number): number => {
    const cx = Math.floor(x / VOXEL_SIZE_M), cz = Math.floor(z / VOXEL_SIZE_M);
    let y = 200;
    while (y > -200 && oracle.voxelAt(cx, y, cz, v).material === 0) y--;
    return (y + 1) * VOXEL_SIZE_M;
  };
  // A minimal character driver on the port: gravity while not grounded, a horizontal speed, held while its column
  // has no collision (the runtime's suspension rule) and lifted where the fine ground replaced its floor over it.
  const HZ = 60;
  let fall = 0;
  let pos = { x: 0, y: 0, z: 0 };
  let speed = 0;
  const floorPrefix = 'voxel:w:floor:';
  /** The coarse floor's top (metres) over a point (null: no floor there now). */
  const floorTop = (x: number, z: number): number | null => {
    const h = port.raycast?.({ x, y: 400, z }, { x: 0, y: -1, z: 0 }, 800, { accept: (id: string) => id.startsWith(floorPrefix) }) ?? null;
    return h === null ? null : 400 - h.distance;
  };
  /** The fine collision's top (metres) under a point, looked for from `over` metres over `y` (null: none within 10 m). */
  const fineTop = (x: number, y: number, z: number, over = 2): number | null => {
    const h = port.raycast?.({ x, y: y + over, z }, { x: 0, y: -1, z: 0 }, over + 10, { accept: (id: string) => id.startsWith('voxel:w:') && !id.startsWith(floorPrefix) }) ?? null;
    return h === null ? null : y + over - h.distance;
  };
  /** Each hand-over of the floor under the body: its height before, where the hand-over put it, the fine top there. */
  const handOvers: Array<{ x: number; before: number; after: number; fine: number | null }> = [];
  const trace: Array<{ x: number; y: number; from: number; ground: number; grounded: boolean; held: boolean; handed: number }> = [];
  const tick = (): void => {
    const at: [number, number, number] = [pos.x, pos.y, pos.z];
    const from = pos.y;
    const handed0 = host.stats().floors?.handedOver ?? 0;
    const onFloor = floorTop(pos.x, pos.z) !== null;
    host.step({ stream: [[pos.x, pos.y + rings.cameraUp, pos.z]], collide: [at], collideVelocity: [[speed, 0, 0]] });
    const handed = (host.stats().floors?.handedOver ?? 0) - handed0;
    const rise = host.riseAt(pos.x, pos.y, pos.z);
    if (rise !== null) {
      port.placeCharacter({ x: pos.x, y: rise, z: pos.z });
      pos = { ...pos, y: rise };
      fall = 0;
    }
    if (onFloor && floorTop(pos.x, pos.z) === null) handOvers.push({ x: pos.x, before: from, after: pos.y, fine: fineTop(pos.x, pos.y, pos.z) });
    const held = !host.collisionReadyAt(pos.x, pos.z, pos.y);
    port.suspendCharacter(held);
    if (!held) {
      fall = Math.min(fall + 9.81 / HZ, 60);
      port.stageCharacterMove({ x: speed / HZ, y: -fall / HZ, z: 0 });
    }
    const res = port.step();
    pos = { x: res.position.x, y: res.position.y, z: res.position.z };
    if (res.grounded) fall = 0;
    trace.push({ x: pos.x, y: pos.y, from, ground: fineGround(pos.x, pos.z), grounded: res.grounded, held, handed });
  };
  const run = async (what: string, ok: () => boolean, ms = 30_000): Promise<void> => {
    const t0 = performance.now();
    while (!ok()) {
      if (performance.now() - t0 > ms) throw new Error(`timed out waiting for ${what}: ${JSON.stringify({ last: trace.slice(-3), floors: host.stats().floors })}`);
      tick();
      await new Promise((d) => setTimeout(d, 2));
    }
  };
  await run('the world to open', () => streamer !== null);
  /** Lets the held chunk reads go (fine collision comes in). */
  const release = (): void => {
    hold = false;
    for (const go of queue.splice(0)) go();
  };
  const place = (p: { x: number; y: number; z: number }): void => {
    pos = p;
    fall = 0;
    port.placeCharacter(p);
    trace.length = 0;
  };
  return { host, port, trace, handOvers, tick, run, release, fineGround, floorTop, place, disk, streamer: () => streamer!, setSpeed: (v: number) => (speed = v) };
}

function defaultOracle(): PaletteStore {
  return oracle;
}

describe('the coarse floor', () => {
  it('rests a body where only far data is resident, standing and moving at 60 m/s, then hands it to the fine ground: never through, never thrown up (real workers, real Rapier)', async () => {
    const { host, trace, tick, run, release, fineGround, place, disk, streamer, setSpeed } = await floorRig();
    // Dropped 3 m over the ground near the world's −x edge (it is 128 m square round the origin, so the flight below
    // stays over it), with no fine collision anywhere: it comes to rest on the floor.
    const START = { x: -50.25, z: 2.25 };
    place({ x: START.x, y: fineGround(START.x, START.z) + 3, z: START.z });
    await run('the body to rest on the floor', () => trace.length > 30 && trace.slice(-30).every((t) => t.grounded && !t.held));
    const stats = host.stats();
    expect(stats.floors!.count).toBeGreaterThan(0);
    expect(streamer().metrics().resident).toBe(0);
    // On the floor: within a coarse cell (2 m) of the fine ground, either way (the coarse ground's error; a body under
    // the fine top is lifted onto it at the hand-over).
    const COARSE_M = VOXEL_SIZE_M * 2 ** FAR_GROUND_LEVEL;
    const rest = trace.at(-1)!;
    expect(Math.abs(rest.y - rest.ground)).toBeLessThanOrEqual(COARSE_M);
    // Moving at 60 m/s over the floor for 1.5 s (90 m): it never drops under the fine ground by more than the floor's error.
    setSpeed(60);
    trace.length = 0;
    for (let i = 0; i < 90; i++) {
      tick();
      await new Promise((d) => setTimeout(d, 2));
    }
    setSpeed(0);
    expect(trace.at(-1)!.x - trace[0]!.x).toBeGreaterThan(10);
    for (const t of trace) expect(t.y, `at x ${t.x.toFixed(1)}`).toBeGreaterThanOrEqual(t.ground - COARSE_M);
    // Standing again, the world's chunks are let in: the floor hands over, and the body ends on the fine ground.
    trace.length = 0;
    await run('the body to rest', () => trace.length > 30 && trace.slice(-30).every((t) => t.grounded && !t.held));
    const before = trace.at(-1)!;
    release();
    const top = Math.max(before.y, before.ground);
    trace.length = 0;
    await run('the floor to hand over and the body to rest on the fine ground', () => (host.stats().floors?.handedOver ?? 0) > 0 && trace.length > 60 && trace.slice(-30).every((t) => t.grounded && !t.held));
    let lowest = Infinity;
    for (const t of trace) {
      lowest = Math.min(lowest, t.y - t.ground);
      expect(t.y).toBeGreaterThanOrEqual(t.ground - COARSE_M);
      // Never thrown up: no higher than where it stood or the fine ground's top, by more than the lift's skin.
      expect(t.y).toBeLessThanOrEqual(top + 0.1);
    }
    const end = trace.at(-1)!;
    expect(Math.abs(end.y - end.ground)).toBeLessThanOrEqual(VOXEL_SIZE_M + 0.05);
    console.log(`floor ${JSON.stringify({ floors: host.stats().floors, restOnFloorAboveGround: Number((rest.y - rest.ground).toFixed(2)), lowestAfterHandOver: Number(lowest.toFixed(2)), moved: Number((before.x - START.x).toFixed(1)), endAboveGround: Number((end.y - end.ground).toFixed(2)) })}`);
    host.dispose();
    await disk.close();
  }, 180_000);

  it('on a cliff: a body on the steepest floor cells rests or slides, one under the floor\'s surface there waits instead of falling through, and both end on the fine ground at the hand-over (real workers, real Rapier)', async () => {
    const { host, trace, run, release, fineGround, floorTop, place, disk } = await floorRig('cliff', cliffOracle);
    const COARSE_M = VOXEL_SIZE_M * 2 ** FAR_GROUND_LEVEL;
    // The steepest place of the world: the largest step of the fine ground over a coarse cell, away from its edges.
    let steep = { x: 0, z: 0, step: 0 };
    for (let x = -100.25; x < 100; x += 1) for (let z = -100.25; z < 100; z += 1) {
      const g = fineGround(x, z), gx = fineGround(x + COARSE_M, z), gz = fineGround(x, z + COARSE_M);
      // Columns the oracle's scan found no ground in (under its reach) are left out.
      if (Math.min(g, gx, gz) <= -99) continue;
      const step = Math.max(Math.abs(g - gx), Math.abs(g - gz));
      if (step > steep.step) steep = { x, z, step };
    }
    // The cliff: 20 m over a coarse cell.
    expect(steep.step).toBeGreaterThan(10);
    // Dropped 3 m over the fine ground there with no fine collision: it rests on the floor or slides down it, never under the fine ground.
    place({ x: steep.x, y: fineGround(steep.x, steep.z) + 3, z: steep.z });
    await run('the body to rest on the steep floor', () => trace.length > 30 && trace.slice(-30).every((t) => t.grounded && !t.held));
    for (const t of trace) expect(t.y, `at ${t.x.toFixed(2)}`).toBeGreaterThanOrEqual(t.ground - COARSE_M);
    // Where the floor lies highest over the fine ground near it (a corner takes the highest coarse top round it).
    let under = { x: 0, z: 0, gap: -Infinity };
    for (let dx = -6; dx <= 6; dx += 0.25) for (let dz = -6; dz <= 6; dz += 0.25) {
      const x = steep.x + dx, z = steep.z + dz;
      const top = floorTop(x, z);
      if (top === null) continue;
      const g = fineGround(x, z);
      // Clear of the cliff's face by more than the capsule's radius: a body placed into the face is another case.
      if ([-0.75, 0, 0.75].some((ox) => [-0.75, 0, 0.75].some((oz) => fineGround(x + ox, z + oz) > g + VOXEL_SIZE_M))) continue;
      const gap = top - g;
      if (gap > under.gap) under = { x, z, gap };
    }
    expect(under.gap).toBeGreaterThan(1);
    // Placed on the fine ground's top there, under the floor's surface (what a placed player or a slide off a floor's
    // edge meets): no collision under it, so it waits; it never falls through the world.
    const ground = fineGround(under.x, under.z);
    place({ x: under.x, y: ground + 0.2, z: under.z });
    await run('two seconds', () => trace.length >= 120);
    const waited = trace.filter((t) => t.held).length;
    for (const t of trace) expect(t.y, 'under the floor').toBeGreaterThanOrEqual(ground - VOXEL_SIZE_M);
    // The fine ground comes in: the floor hands over and the body ends on it.
    release();
    trace.length = 0;
    await run('the hand-over on the cliff', () => (host.stats().floors?.handedOver ?? 0) > 0 && trace.length > 60 && trace.slice(-30).every((t) => t.grounded && !t.held));
    for (const t of trace) expect(t.y, 'at the hand-over').toBeGreaterThanOrEqual(t.ground - VOXEL_SIZE_M);
    const end = trace.at(-1)!;
    expect(Math.abs(end.y - end.ground)).toBeLessThanOrEqual(VOXEL_SIZE_M + 0.05);
    console.log(`cliff ${JSON.stringify({ steep, under: { ...under, gap: Number(under.gap.toFixed(2)) }, waited, endAboveGround: Number((end.y - end.ground).toFixed(2)), floors: host.stats().floors })}`);
    host.dispose();
    await disk.close();
  }, 180_000);
});

describe('the coarse floor under a tall collision ring', () => {
  /** A 16 m tall collision ring, the camera (the stream focus) 10 m over the body: rows over the ground's top are asked. */
  const TALL: FloorRigRings = { ring: { loadRadius: 48, loadHeight: 32 }, collision: { radius: 16, height: 16 }, cameraUp: 10 };
  /** The most a hand-over may move a body: the coarse floor's error over the fine ground (a 2 m cell). */
  const COARSE_M = VOXEL_SIZE_M * 2 ** FAR_GROUND_LEVEL;

  it('hands every floor near a body over to the fine ground with the camera 10 m over it, the body put on the fine ground in the same step (real workers, real Rapier)', async () => {
    const { host, trace, handOvers, run, release, fineGround, place, disk } = await floorRig('world', oracle, TALL);
    const START = { x: -20.25, z: 2.25 };
    place({ x: START.x, y: fineGround(START.x, START.z) + 1, z: START.z });
    await run('the body to rest on the floor', () => trace.length > 30 && trace.slice(-30).every((t) => t.grounded && !t.held));
    expect(host.stats().floors!.count).toBeGreaterThan(0);
    release();
    trace.length = 0;
    await run('every floor round the body handed over and the body at rest on the fine ground', () => host.stats().floors!.count === 0 && trace.length > 60 && trace.slice(-30).every((t) => t.grounded && !t.held), 60_000);
    // The floor under the body went once, and the body stood on the fine ground from that step: no fall, no jump.
    expect(handOvers).toHaveLength(1);
    const h = handOvers[0]!;
    expect(h.fine).not.toBeNull();
    expect(Math.abs(h.after - h.fine!)).toBeLessThanOrEqual(0.1);
    expect(Math.abs(h.after - h.before)).toBeLessThanOrEqual(COARSE_M);
    const end = trace.at(-1)!;
    expect(Math.abs(end.y - end.ground)).toBeLessThanOrEqual(VOXEL_SIZE_M + 0.05);
    console.log(`tall ring ${JSON.stringify({ floors: host.stats().floors, handOver: Number((h.after - h.before).toFixed(2)), endAboveGround: Number((end.y - end.ground).toFixed(2)) })}`);
    host.dispose();
    await disk.close();
  }, 180_000);

  it('a body at 150 m/s over 8 chunk columns under the tall ring is held up at every step, each hand-over under it putting it on the fine ground within the floor\'s error (real workers, real Rapier)', async () => {
    const { host, trace, handOvers, run, release, fineGround, floorTop, place, disk, setSpeed } = await floorRig('world', oracle, TALL);
    // From near the world's −x edge to near its +x edge (it is 128 m square round the origin): 8 chunk columns of 16 m.
    const START = { x: -62.25, z: 2.25 };
    const END_X = 61;
    const STOP_X = -20;
    place({ x: START.x, y: fineGround(START.x, START.z) + 1, z: START.z });
    await run('the body to rest on the floor', () => trace.length > 30 && trace.slice(-30).every((t) => t.grounded && !t.held));
    // Moving: the fine ground streams in round it and the floors hand over as it goes, then at rest where it stops.
    release();
    setSpeed(150);
    trace.length = 0;
    await run('the body to cross the world', () => trace.length > 0 && trace.at(-1)!.x >= END_X, 120_000);
    // Back to the hill's top and stop there: near the world's edge the ground under the floor lies past what the ring
    // round the camera loads, so a floor there rightly stays.
    setSpeed(-150);
    await run('the body to come back', () => trace.at(-1)!.x <= STOP_X, 120_000);
    const crossing = trace.length;
    const handedMoving = handOvers.length;
    setSpeed(0);
    await run('the floor under the body handed over and the body at rest', () => floorTop(trace.at(-1)!.x, START.z) === null && trace.length > crossing + 60 && trace.slice(-30).every((t) => t.grounded && !t.held), 60_000);
    const columns = new Set(trace.map((t) => Math.floor(t.x / (grid.edge * VOXEL_SIZE_M))));
    expect(columns.size).toBeGreaterThanOrEqual(8);
    // Held up at every step: never under the fine ground by more than the floor's error; standing (not flying off a
    // crest at that speed), never over it by more either.
    for (const t of trace) {
      expect(t.y, `at x ${t.x.toFixed(1)}`).toBeGreaterThanOrEqual(t.ground - COARSE_M);
      if (t.grounded) expect(t.y, `at x ${t.x.toFixed(1)}`).toBeLessThanOrEqual(t.ground + COARSE_M + 0.1);
    }
    // Each hand-over under the body put it on the fine ground at once, by no more than the floor's error.
    expect(handOvers.length).toBeGreaterThan(0);
    let largest = 0;
    for (const h of handOvers) {
      expect(h.fine, `at x ${h.x.toFixed(1)}`).not.toBeNull();
      expect(Math.abs(h.after - h.fine!), `on the fine ground at x ${h.x.toFixed(1)}`).toBeLessThanOrEqual(0.1);
      const change = Math.abs(h.after - h.before);
      expect(change, `at x ${h.x.toFixed(1)}`).toBeLessThanOrEqual(COARSE_M);
      largest = Math.max(largest, change);
    }
    console.log(`150 m/s ${JSON.stringify({ steps: trace.length, crossing, held: trace.filter((t) => t.held).length, columns: columns.size, handOvers: handOvers.length, handedMoving, largestHandOverChange: Number(largest.toFixed(2)), floors: host.stats().floors })}`);
    host.dispose();
    await disk.close();
  }, 240_000);
});

/** The flat world as written (the fine ground, top at y 0) and the same ground with its top at `-2 m` (a far cache lower than it). */
let flat: PaletteStore;
let flatLow: PaletteStore;
/** The same ground with its top at `1.5 m` (a far cache higher than it). */
let flatHigh: PaletteStore;
/** The room's grid as written. */
let room: PaletteStore;
const STONE = 9;

/** Ground over a 128 m square round the origin, its top cell's top at `top` metres. */
function flatStore(top: number): PaletteStore {
  const s = createWorldStore(grid);
  const g = { material: 3, role: VOXEL_ROLE.terrain, shape: 15, wetness: 0 };
  const y1 = Math.round(top / VOXEL_SIZE_M);
  for (let x = -HALF; x < HALF; x++) for (let z = -HALF; z < HALF; z++) for (let y = y1 - 8; y < y1; y++) s.setVoxel(x, y, z, g);
  return s;
}

/**
 * The flat ground (top at y 0) dug two cells (1 m) down over x ≥ 0 m: a wall 1 m high along z at x 0, its foot an inner
 * corner natural ground's soft fit rounds, so beside the wall the surface lies above the dug floor's cells.
 */
function wallFootStore(): PaletteStore {
  const s = flatStore(0);
  const air: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  for (let x = 0; x < HALF; x++) for (let z = -HALF; z < HALF; z++) for (let y = -2; y < 0; y++) s.setVoxel(x, y, z, air);
  return s;
}

/** A closed room by the building generator: 6 × 5 m, its floor row 0, walls 3 m (rows 1 … 6), a flat roof (row 7). */
function roomStore(): PaletteStore {
  const def = anchoredDefinition(
    parseStructureDefinition({
      footprint: [{ id: 'room', points: [[0, 0], [12, 0], [12, 10], [0, 10]] }],
      storeys: 1,
      storeyHeight: 7,
      foundationDepth: 0,
      roof: { shape: 'flat', overhang: 0, axis: 'x' },
      materials: { wall: STONE, floor: STONE, roof: STONE, foundation: STONE, stair: STONE },
      openings: [],
      stairs: [],
      generator: BUILDING_GENERATOR_VERSION,
    }),
  );
  const s = createWorldStore(grid);
  const out = createDenseChunk(grid);
  for (const c of boxChunks(grid, BUILDING_GENERATOR.box(def))) if (BUILDING_GENERATOR.chunk(def, grid, c.cx, c.cy, c.cz, out)) s.importChunk(c.cx, c.cy, c.cz, out);
  return s;
}

/** Writes a store's region files (grid `gridId`) into a folder; their names. */
function writeStore(store: PaletteStore, folder: string, gridId: number): string[] {
  mkdirSync(folder, { recursive: true });
  const names: string[] = [];
  for (const [name, b] of new RegionSet(store, 'stacked', 512, TEST_WORLD_ID, gridId).allFiles()) {
    writeFileSync(join(folder, name), b);
    names.push(name);
  }
  return names;
}

/** A chunk source whose reads wait while `held()` says so, until `release` lets them go. */
function heldReads(src: ChunkSource, held: () => boolean, queue: Array<() => void>): ChunkSource {
  return new Proxy(src, {
    get(t, k) {
      if (k === 'read') return (list: Parameters<typeof src.read>[0]) => (held() ? new Promise<Awaited<ReturnType<typeof src.read>>>((ok) => queue.push(() => void src.read(list).then(ok))) : src.read(list));
      const v = Reflect.get(t, k) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    },
  });
}

/** How far from the dug wall a body's axis stands: the capsule's radius and a little. */
const WALL_GAP_M = 0.31;

/** The room's grid placed with its inside's middle over the origin, its cell 0 at height `y` (metres). */
const ROOM_AT = (y: number): [number, number, number] => [-3, y, -2.5];

/**
 * The runtime's world host over the flat world (its far cache from `far`, none if absent) and the room's grid at
 * height `gridY`, the world's and the grid's reads held as asked, a character on Rapier driven as the runtime does:
 * lifted where `riseAt` says, held while `collisionReadyAt` says no.
 */
async function roomRig(o: { world?: string; far?: PaletteStore; holdWorld: boolean; holdGrid: boolean; gridY: number | null; at: { x: number; y: number; z: number } }) {
  const r = await createPhysicsPort3D({
    character: { position: { x: 0, y: 0, z: 0 }, radius: 0.3, halfHeight: 0.5, offset: { x: 0, y: 0.8, z: 0 } },
    statics: [],
    solver: { hz: 60, gravityY: -9.81 },
    controller: { offsetSkin: 0.01, groundSnap: 0.1, maxSlopeClimbRad: 0.8, minSlopeSlideRad: 0.9, autostep: false },
  });
  if (!r.ok) throw new Error(r.error.message);
  const port = r.port;
  const hold = { world: o.holdWorld, grid: o.holdGrid };
  const worldQueue: Array<() => void> = [];
  const gridQueue: Array<() => void> = [];
  const disk = new DiskRegions(join(dir, o.world ?? 'flat'));
  const roomDisk = new DiskRegions(join(dir, 'room'));
  const roomSource = roomDisk.source(grid, 'stacked', 512, 64, 1);
  const names = [...new RegionSet(room, 'stacked', 512, TEST_WORLD_ID, 1).allFiles()].map(([n]) => n);
  const extent = await gridChunkExtent(roomSource, 'stacked', names);
  let streamer: VoxelStreamer | null = null;
  const host = new VoxelWorldHost(
    { world: 'w', ring: { loadRadius: 48, loadHeight: 32 }, collision: { radius: 16, height: 16 } } as never,
    { id: 'test', lighting: 'low', voxelFarField: 'off' } as never,
    {
      open: async () => ({
        grid,
        worldId: TEST_WORLD_ID,
        source: heldReads(disk.source(grid, 'stacked', 512), () => hold.world, worldQueue),
        pool: new WorkerPool({ size: 4, create: () => nodePoolWorker(workerFile), timeoutMs: 60_000, maxQueued: 256 }),
        ...(o.far !== undefined ? { far: farSource(o.far) } : {}),
        grids: o.gridY === null ? [] : [{ place: { gridId: 1, position: ROOM_AT(o.gridY), yawRad: 0, box: chunkBoxCells(extent!, grid.edge) }, source: heldReads(roomSource, () => hold.grid, gridQueue), extent }],
        present: (s) => {
          streamer = s;
        },
      }),
    },
    port,
    events,
    () => 0,
  );
  let fall = 0;
  // The world opens round where the body will be placed: its first reads are those its ground needs.
  let pos = { ...o.at };
  port.placeCharacter(pos);
  const trace: Array<{ y: number; grounded: boolean; held: boolean; rise: number | null }> = [];
  const tick = (): void => {
    const at: [number, number, number] = [pos.x, pos.y, pos.z];
    host.step({ stream: [at], collide: [at], collideVelocity: [[0, 0, 0]] });
    const rise = host.riseAt(pos.x, pos.y, pos.z);
    if (rise !== null) {
      port.placeCharacter({ x: pos.x, y: rise, z: pos.z });
      pos = { ...pos, y: rise };
      fall = 0;
    }
    const held = !host.collisionReadyAt(pos.x, pos.z, pos.y);
    port.suspendCharacter(held);
    if (!held) {
      fall = Math.min(fall + 9.81 / 60, 60);
      port.stageCharacterMove({ x: 0, y: -fall / 60, z: 0 });
    }
    const res = port.step();
    pos = { x: res.position.x, y: res.position.y, z: res.position.z };
    if (res.grounded) fall = 0;
    trace.push({ y: pos.y, grounded: res.grounded, held, rise });
  };
  const run = async (what: string, ok: () => boolean, ms = 30_000): Promise<void> => {
    const t0 = performance.now();
    while (!ok()) {
      if (performance.now() - t0 > ms) throw new Error(`timed out waiting for ${what}: ${JSON.stringify({ last: trace.slice(-3), floors: host.stats().floors })}`);
      tick();
      await new Promise((d) => setTimeout(d, 2));
    }
  };
  await run('the world to open', () => streamer !== null);
  const place = (p: { x: number; y: number; z: number }): void => {
    pos = p;
    fall = 0;
    port.placeCharacter(p);
    trace.length = 0;
  };
  const release = (what: 'world' | 'grid'): void => {
    hold[what] = false;
    for (const go of (what === 'world' ? worldQueue : gridQueue).splice(0)) go();
  };
  const resting = (): boolean => trace.length > 30 && trace.slice(-30).every((t) => t.grounded && !t.held);
  // Every floor, not the first: the floors round the body hand over in the order their ground comes, and the one under
  // it can be the last.
  const handedOverAndResting = (): boolean => (host.stats().floors?.handedOver ?? 0) > 0 && host.stats().floors!.count === 0 && trace.length > 60 && resting();
  const close = async (): Promise<void> => {
    host.dispose();
    await disk.close();
    await roomDisk.close();
  };
  return { host, port, trace, tick, run, place, release, resting, handedOverAndResting, close, streamer: () => streamer! };
}

/** The room's floor top and ceiling (metres over the grid's cell 0) under its middle, read from its cells. */
function roomHeights(): { floor: number; ceiling: number } {
  const v: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  const solid = (y: number): boolean => room.voxelAt(6, y, 5, v).material !== 0;
  let y = 0;
  while (!solid(y)) y++;
  while (solid(y)) y++;
  const floor = y * VOXEL_SIZE_M;
  while (!solid(y)) y++;
  return { floor, ceiling: y * VOXEL_SIZE_M };
}

describe('bodies and structure grids at the hand-over and at load', () => {
  it('a body standing on a room\'s floor under a 3 m ceiling stays there when the fine ground replaces the coarse floor under it (real workers, real Rapier)', async () => {
    const { floor, ceiling } = roomHeights();
    // The ceiling is within the hand-over's look over the body: the roof is what a ray down from over it meets first.
    expect(ceiling - floor).toBe(3);
    // On the room's floor (its slab lies over the world's ground) with no fine world collision yet: the coarse floor under it.
    const at = { x: 0.1, y: floor + 0.05, z: 0.1 };
    const rig = await roomRig({ far: flat, holdWorld: true, holdGrid: false, gridY: 0, at });
    rig.place(at);
    await rig.run('the body to rest on the room\'s floor', rig.resting);
    expect(rig.streamer().metrics().resident).toBe(0);
    expect(rig.host.stats().floors!.count).toBeGreaterThan(0);
    expect(Math.abs(rig.trace.at(-1)!.y - floor)).toBeLessThan(0.1);
    // The world's chunks come in: the floor is handed over under the body, which stays on the room's floor.
    rig.release('world');
    rig.trace.length = 0;
    await rig.run('the hand-over and a rest', rig.handedOverAndResting);
    const floors = rig.host.stats().floors!;
    expect(rig.trace.filter((t) => t.rise !== null), 'no lift').toEqual([]);
    expect(floors.lifted).toBe(0);
    for (const t of rig.trace) expect(Math.abs(t.y - floor), 'on the room\'s floor').toBeLessThan(0.1);
    console.log(`room ${JSON.stringify({ floor, ceiling, floors, end: Number(rig.trace.at(-1)!.y.toFixed(3)) })}`);
    await rig.close();
  }, 180_000);

  it('a body the fine ground holds inside it at the hand-over is lifted out onto it (real workers, real Rapier)', async () => {
    // The far cache's ground lies 2 m under the fine ground: the body rests on the coarse floor inside the fine ground.
    const at = { x: 0.1, y: -1.9, z: 0.1 };
    const rig = await roomRig({ far: flatLow, holdWorld: true, holdGrid: false, gridY: null, at });
    rig.place(at);
    await rig.run('the body to rest on the coarse floor', rig.resting);
    const rest = rig.trace.at(-1)!.y;
    expect(rest).toBeLessThan(-1.5);
    rig.release('world');
    rig.trace.length = 0;
    await rig.run('the hand-over and a rest', rig.handedOverAndResting);
    const lifts = rig.trace.filter((t) => t.rise !== null);
    expect(lifts.length).toBeGreaterThan(0);
    // Onto the fine ground's top (y 0), not over it.
    for (const t of lifts) expect(Math.abs(t.rise! - 0)).toBeLessThan(0.05);
    expect(Math.abs(rig.trace.at(-1)!.y)).toBeLessThan(0.1);
    console.log(`inside ${JSON.stringify({ rest: Number(rest.toFixed(3)), floors: rig.host.stats().floors, end: Number(rig.trace.at(-1)!.y.toFixed(3)) })}`);
    await rig.close();
  }, 180_000);

  it('a body standing on a coarse floor 1.5 m over the fine ground is set down on it at the hand-over, in the same step, never airborne (real workers, real Rapier)', async () => {
    // The far cache's ground lies 1.5 m over the fine ground: the body rests on the coarse floor over the fine ground.
    const at = { x: 0.1, y: 1.6, z: 0.1 };
    const rig = await roomRig({ far: flatHigh, holdWorld: true, holdGrid: false, gridY: null, at });
    rig.place(at);
    await rig.run('the body to rest on the coarse floor', rig.resting);
    const rest = rig.trace.at(-1)!.y;
    expect(rest).toBeGreaterThan(1.4);
    rig.release('world');
    rig.trace.length = 0;
    await rig.run('the hand-over and a rest', rig.handedOverAndResting);
    const downs = rig.trace.filter((t) => t.rise !== null);
    expect(downs).toHaveLength(1);
    // Onto the fine ground's top (y 0) by the floor's height over it, and standing from that step on: no fall.
    expect(Math.abs(downs[0]!.rise! - 0)).toBeLessThan(0.05);
    const from = rig.trace.indexOf(downs[0]!);
    for (const t of rig.trace.slice(from)) expect(t.grounded && Math.abs(t.y) < 0.1, 'on the fine ground from the hand-over on').toBe(true);
    for (const t of rig.trace.slice(0, from)) expect(Math.abs(t.y - rest), 'on the floor until the hand-over').toBeLessThan(0.05);
    expect(rig.host.stats().floors!.lowered).toBe(1);
    console.log(`set down ${JSON.stringify({ rest: Number(rest.toFixed(3)), change: Number((rest - downs[0]!.rise!).toFixed(3)), floors: rig.host.stats().floors })}`);
    await rig.close();
  }, 180_000);

  it('a body placed in a room whose grid has not streamed in waits for the grid\'s floor, then stands on it, never falling through to the world\'s ground (real workers, real Rapier)', async () => {
    const { floor } = roomHeights();
    // The room's floor stands 3 m over the world's ground (on posts), so a body let go before it collides falls 3 m.
    const GRID_Y = 3;
    const top = GRID_Y + floor;
    const start = { x: 0.1, y: top + 0.05, z: 0.1 };
    const rig = await roomRig({ holdWorld: false, holdGrid: true, gridY: GRID_Y, at: start });
    rig.place(start);
    // The world's collision in the body's column is in place (read at a point of that column outside the room's chunks).
    await rig.run('the world\'s ground under the body', () => rig.host.collisionReadyAt(14, 14, 1));
    rig.trace.length = 0;
    for (let i = 0; i < 60; i++) {
      rig.tick();
      await new Promise((d) => setTimeout(d, 2));
    }
    // The grid's reads are held: the body waits where it was placed.
    expect(rig.trace.every((t) => t.held), 'held while the room has no collision').toBe(true);
    expect(rig.host.collisionReadyAt(start.x, start.z, start.y)).toBe(false);
    for (const t of rig.trace) expect(t.y).toBeCloseTo(start.y, 3);
    // The room comes in: once its collision ring round the body is in, the body is let go and stands on its floor.
    rig.release('grid');
    rig.trace.length = 0;
    await rig.run('the room\'s floor and a rest', rig.resting);
    expect(rig.host.collisionReadyAt(start.x, start.z, start.y)).toBe(true);
    for (const t of rig.trace) expect(t.y, 'never under the room\'s floor').toBeGreaterThan(top - 0.1);
    expect(Math.abs(rig.trace.at(-1)!.y - top)).toBeLessThan(0.1);
    await rig.close();
  }, 180_000);

  it('a body standing at the cells\' surface at a dug wall\'s foot, under the soft ground\'s rounding there, ends on that surface at the hand-over, never under it (real workers, real Rapier)', async () => {
    // The far cache's ground lies at the dug floor (−1 m), the body against the wall: the body rests on the coarse floor at the cells' surface.
    const at = { x: WALL_GAP_M, y: -0.95, z: 0.1 };
    const rig = await roomRig({ world: 'wall-foot', far: flatStore(-1), holdWorld: true, holdGrid: false, gridY: null, at });
    rig.place(at);
    await rig.run('the body to rest on the coarse floor', rig.resting);
    expect(Math.abs(rig.trace.at(-1)!.y + 1)).toBeLessThan(0.1);
    rig.release('world');
    rig.trace.length = 0;
    await rig.run('the hand-over and a rest', rig.handedOverAndResting);
    // The fine collision's surface over the body's column: the soft ground, which the wall foot's rounding lifts over −1 m.
    const hit = rig.port.raycast?.({ x: at.x, y: 2, z: at.z }, { x: 0, y: -1, z: 0 }, 10, { accept: (id: string) => id.startsWith('voxel:w:') && !id.startsWith('voxel:w:floor:') }) ?? null;
    expect(hit).not.toBeNull();
    const surface = 2 - hit!.distance;
    const end = rig.trace.at(-1)!.y;
    const lowest = Math.min(...rig.trace.map((t) => t.y));
    console.log(`wall foot ${JSON.stringify({ surface: Number(surface.toFixed(3)), end: Number(end.toFixed(3)), lowest: Number(lowest.toFixed(3)), floors: rig.host.stats().floors })}`);
    // Its feet on the surface at its axis (a capsule standing on a slope has them over it), never under it.
    expect(end, 'feet not under the soft surface').toBeGreaterThanOrEqual(surface - 0.02);
    expect(end - surface, 'lifted onto it, not over it').toBeLessThan(0.1);
    expect(lowest, 'never under the cells').toBeGreaterThan(-1.1);
    await rig.close();
  }, 180_000);
});
