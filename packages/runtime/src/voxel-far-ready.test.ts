/**
 * A scene's ready and a far cache the backend is still building: the runtime's world host with its real streamer and
 * far field, over a far source a test drives (building or not, its index pending, landing or refused) and a near
 * source of air, its jobs run by the stream worker's own handlers in this thread. A cache under construction holds no
 * ready and is said once in Problems; one being read (not building) holds until its first nodes are drawn; a refused
 * index, a far field turned off and an empty index hold nothing.
 */
import { VOXEL_FAR_CACHE_BUILDING_PROBLEM } from '@thirdlight/project-model';
import { chunkGrid, createDenseChunk, createWorldStore, encodeDenseChunk, FarNodeIndex, mipNodeKey, serveJobs, streamJobHandlers, VOXEL_ROLE, WorkerPool, type ChunkSource, type FarNodeSource, type JobRequest, type PoolWorker, type RegionChunkRead } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';
import { worldWaitAround } from './voxel-ready';
import { VoxelWorldHost, type VoxelHostEvents } from './voxel-world-host';

const grid = chunkGrid(32);
const LEVEL = 1;
const WORLD_ID = new Uint8Array(16).fill(7);
const FOCUS: [number, number, number] = [0, 1, 0];

/** The stream worker's handlers served in this thread, as a pool worker (messages cloned, buffers moved, as a worker's are). */
function inThreadWorker(): PoolWorker {
  const toWorker: Array<(ev: { readonly data: unknown }) => void> = [];
  let toPool: ((d: unknown) => void) | null = null;
  serveJobs(
    {
      addEventListener: (_type, l) => void toWorker.push(l),
      postMessage: (m, t) => {
        const data = structuredClone(m, { transfer: t });
        setTimeout(() => toPool?.(data), 0);
      },
    },
    streamJobHandlers({
      decompress: () => {
        throw new Error('no compressed chunk is served here');
      },
    }),
  );
  return {
    post: (m: JobRequest, t) => {
      const data = structuredClone(m, { transfer: t });
      setTimeout(() => toWorker.forEach((l) => l({ data })), 0);
    },
    listen: (onMessage) => {
      toPool = onMessage;
    },
    terminate: () => undefined,
  };
}

const air: ChunkSource = { read: async (cs) => cs.map((c): RegionChunkRead => ({ cx: c.cx, cy: c.cy, cz: c.cz, kind: 'air' })), memoryBytes: () => 0 };

/** One far node's stored bytes: its lower half ground. */
function groundNodeBytes(): Uint8Array {
  const s = createWorldStore(grid);
  const g = { material: 3, role: VOXEL_ROLE.terrain, shape: 15, wetness: 0 };
  for (let x = 0; x < grid.edge; x++) for (let z = 0; z < grid.edge; z++) for (let y = 0; y < grid.edge / 2; y++) s.setVoxel(x, y, z, g);
  const d = createDenseChunk(grid);
  s.exportChunk(0, 0, 0, d);
  return encodeDenseChunk(grid, d)!;
}

/** A far cache a test drives: building or not (and its words), its index given, refused or held pending. */
interface DrivenFar {
  readonly source: FarNodeSource;
  building: boolean;
  land(): void;
  refuse(why: string): void;
}

function drivenFar(o: { empty?: boolean } = {}): DrivenFar {
  const bytes = groundNodeBytes();
  const index = new FarNodeIndex(grid, LEVEL, LEVEL);
  const stored = new Set<string>();
  if (o.empty !== true)
    for (let nx = -4; nx < 4; nx++)
      for (let nz = -4; nz < 4; nz++) {
        const n = { level: LEVEL, nx, ny: -1, nz };
        index.add(n, bytes.byteLength);
        stored.add(mipNodeKey(n));
      }
  let settle: { ok: (i: FarNodeIndex) => void; no: (e: Error) => void } | null = null;
  const pending = new Promise<FarNodeIndex>((ok, no) => (settle = { ok, no }));
  const d: DrivenFar = {
    building: false,
    land: () => settle!.ok(index),
    refuse: (why) => settle!.no(new Error(why)),
    source: {
      grid,
      minLevel: LEVEL,
      maxLevel: LEVEL,
      index: () => pending,
      read: async (level, nodes) => nodes.map((n): RegionChunkRead => (stored.has(mipNodeKey({ level, nx: n.cx, ny: n.cy, nz: n.cz })) ? { cx: n.cx, cy: n.cy, cz: n.cz, kind: 'stored', bytes: bytes.slice(), raw: true } : { cx: n.cx, cy: n.cy, cz: n.cz, kind: 'air' })),
      invalidate: () => undefined,
      memoryBytes: () => 0,
      building: () => d.building,
      buildingWords: () => (d.building ? "voxel world w's far cache is being built (format 6 → 7; 3 region columns written); ask again shortly" : null),
    },
  };
  return d;
}

/** The runtime's world host over air near and `far` past it; its Problems lines and a stepper. */
function rig(far: FarNodeSource, level: Record<string, unknown> | null = null) {
  const problems: { code: string; message: string }[] = [];
  const events: VoxelHostEvents = { changed: () => undefined, answered: () => undefined, nextWait: () => 0, saved: () => undefined, nextSave: () => 0, mismatch: () => undefined, pathAnswered: () => undefined, reachAnswered: () => undefined, nextQuery: () => 0, warn: () => undefined, problem: (code, message) => void problems.push({ code, message }) };
  const pool = new WorkerPool({ size: 2, create: inThreadWorker, timeoutMs: 60_000, maxQueued: 256 });
  const host = new VoxelWorldHost({ world: 'w', ring: { loadRadius: 16, loadHeight: 16 } } as never, level as never, { open: async () => ({ grid, worldId: WORLD_ID, source: air, pool, far }) }, undefined, events, () => 0);
  const step = (): void => host.step({ stream: FOCUS, collide: [] });
  /** Steps (letting jobs answer) until `ok`, at most `n` rounds; answers whether it came. */
  const until = async (ok: () => boolean, n = 2000): Promise<boolean> => {
    for (let i = 0; i < n; i++) {
      if (ok()) return true;
      step();
      await new Promise((r) => setTimeout(r, 2));
    }
    return ok();
  };
  const wait = (first = true): string | null => worldWaitAround(host, FOCUS, [], first);
  const close = (): void => {
    host.dispose();
    pool.close();
  };
  return { host, problems, step, until, wait, close };
}

describe('a scene’s ready while the far cache is being built', () => {
  it('building and pending: ready once the near field is, no wait on the far field, one Problem in the backend’s words; it lands: drawn, building cleared, ready never dropped', async () => {
    const far = drivenFar();
    far.building = true;
    const r = rig(far.source);
    try {
      expect(await r.until(() => r.host.stream !== null && r.wait() === null)).toBe(true);
      expect(r.host.stream!.far!.holdsReady).toBe(false);
      expect(r.host.stream!.far!.firsts.index).toBeNull();
      expect(r.problems).toHaveLength(1);
      expect(r.problems[0]!.code).toBe(VOXEL_FAR_CACHE_BUILDING_PROBLEM);
      expect(r.problems[0]!.message).toMatch(/^voxel world w's far cache is being built \(format 6 → 7; 3 region columns written\); ask again shortly — nothing is drawn past the near rings until it lands/);
      expect(r.host.stats().far).toMatchObject({ building: true, drawn: 0 });
      for (let i = 0; i < 20; i++) r.step();
      expect(r.problems).toHaveLength(1);

      // The scene was ready: from here it asks without the near and far fields (`once`), and the build lands.
      far.building = false;
      far.land();
      let dropped = 0;
      const drawn = await r.until(() => {
        if (r.wait(false) !== null) dropped++;
        return r.host.stream!.far!.firsts.drawn !== null;
      });
      expect(drawn).toBe(true);
      expect(dropped).toBe(0);
      expect(r.host.stats().far).toMatchObject({ building: false });
      expect((r.host.stats().far as { drawn: number }).drawn).toBeGreaterThan(0);
      expect(r.problems).toHaveLength(1);
      // A later build is said again (one line a build).
      far.building = true;
      r.step();
      expect(r.problems).toHaveLength(2);
    } finally {
      r.close();
    }
  }, 60_000);

  it('a build landing while the scene still waits holds it again until the first far nodes are drawn', async () => {
    const far = drivenFar();
    far.building = true;
    const r = rig(far.source);
    try {
      expect(await r.until(() => r.host.stream !== null && r.wait() === null)).toBe(true);
      far.building = false;
      far.land();
      // No latch: not ready yet (first-ready asks), the far field holds until drawn, then releases.
      expect(r.wait()).toBe('the far field');
      expect(await r.until(() => r.wait() === null)).toBe(true);
      expect(r.host.stream!.far!.firsts.drawn).not.toBeNull();
    } finally {
      r.close();
    }
  }, 60_000);

  it('not building and pending: the scene waits, naming the far field; no Problem', async () => {
    const far = drivenFar();
    const r = rig(far.source);
    try {
      expect(await r.until(() => r.host.stream !== null && r.wait() !== 'the world opening' && r.wait() !== 'near chunks drawn round the focus')).toBe(true);
      for (let i = 0; i < 50; i++) r.step();
      expect(r.wait()).toBe('the far field');
      expect(r.host.stream!.far!.holdsReady).toBe(true);
      expect(r.problems).toHaveLength(0);
      expect(r.host.stats().far).toMatchObject({ building: false });
    } finally {
      r.close();
    }
  }, 60_000);

  it('a refused index, a far field turned off and an empty index hold nothing', async () => {
    const refused = drivenFar();
    const a = rig(refused.source);
    const off = rig(drivenFar().source, { id: 'test', lighting: 'low', voxelFarField: 'off' });
    const emptyFar = drivenFar({ empty: true });
    const c = rig(emptyFar.source);
    try {
      refused.refuse('far cache: HTTP 500');
      emptyFar.land();
      for (const r of [a, off, c]) expect(await r.until(() => r.host.stream !== null && r.wait() === null)).toBe(true);
      expect(a.host.stream!.far!.problem).toBe('far cache: HTTP 500');
      expect(c.host.stream!.far!.firsts.index).not.toBeNull();
      for (const r of [a, off, c]) {
        expect(r.host.stream!.far!.holdsReady).toBe(false);
        expect(r.problems).toHaveLength(0);
      }
    } finally {
      for (const r of [a, off, c]) r.close();
    }
  }, 60_000);
});
