/**
 * A scene's ready and a far cache the backend is still building: the runtime's world host with its real streamer and
 * far field, over a far source a test drives (building or not, its index pending, landing or refused) and a near
 * source of air, its jobs run by the stream worker's own handlers in this thread. A cache under construction holds no
 * ready and is said once in Problems; one being read (not building) holds until its first nodes are drawn; a refused
 * index, a far field turned off and an empty index hold nothing. The page's programs are the scene's last wait: a
 * report with some wanted or building holds it (named `programs`), one with only far draws' holds it unless the far
 * cache is being built.
 */
import { memoryBudgetBytes, VOXEL_FAR_CACHE_BUILDING_PROBLEM } from '@thirdlight/project-model';
import { chunkGrid, createDenseChunk, FAR_GPU_BUDGET_BYTES_BY_TIER, createWorldStore, encodeDenseChunk, FarNodeIndex, mipNodeKey, serveJobs, streamJobHandlers, VOXEL_ROLE, WorkerPool, type ChunkSource, type FarNodeSource, type JobRequest, type PoolWorker, type RegionChunkRead } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';
import { ENGINE_STATS_NONE, EngineStatsHolder, engineStatsReportOf, worldBudgetsOfReport, PROGRAMS_WAIT, type ProgramsState } from './engine-stats';
import { worldWaitAround } from './voxel-ready';
import { createBehaviorModuleSpec, createSimulationRegistry, instantiateRuntime, neutralFrame, registerSimulationModule, SCENE_READY_WAIT_S, type BehaviorArtifact } from './index';
import { RuntimeVoxels, type VoxelWorldsView } from './voxel-worlds';
import { VOXEL_CHUNK_UNREADABLE, VoxelWorldHost, type VoxelHostEvents } from './voxel-world-host';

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

function drivenFar(o: { empty?: boolean; coarser?: boolean } = {}): DrivenFar {
  const bytes = groundNodeBytes();
  // `coarser`: a level above the nodes too (each over four of them), so a budget decides how many open.
  const top = o.coarser === true ? LEVEL + 1 : LEVEL;
  const index = new FarNodeIndex(grid, LEVEL, top);
  const stored = new Set<string>();
  if (o.empty !== true)
    for (let level = LEVEL; level <= top; level++) {
      const half = 4 >> (level - LEVEL);
      for (let nx = -half; nx < half; nx++)
        for (let nz = -half; nz < half; nz++) {
          const n = { level, nx, ny: -1, nz };
          index.add(n, bytes.byteLength);
          stored.add(mipNodeKey(n));
        }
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
      maxLevel: top,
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

/** The runtime's world host over `near` (air) and `far` past it; its Problems lines and a stepper. */
function rig(far: FarNodeSource, level: Record<string, unknown> | null = null, near: ChunkSource = air) {
  const problems: { code: string; message: string }[] = [];
  const events: VoxelHostEvents = { changed: () => undefined, answered: () => undefined, nextWait: () => 0, saved: () => undefined, nextSave: () => 0, mismatch: () => undefined, pathAnswered: () => undefined, reachAnswered: () => undefined, nextQuery: () => 0, warn: () => undefined, problem: (code, message) => void problems.push({ code, message }) };
  const pool = new WorkerPool({ size: 2, create: inThreadWorker, timeoutMs: 60_000, maxQueued: 256 });
  const host = new VoxelWorldHost({ world: 'w', ring: { loadRadius: 16, loadHeight: 16 } } as never, level as never, { open: async () => ({ grid, worldId: WORLD_ID, source: near, pool, far }) }, undefined, events, () => 0);
  const step = (): void => host.step({ stream: [FOCUS], collide: [] });
  /** Steps (letting jobs answer) until `ok`, at most `n` rounds; answers whether it came. */
  const until = async (ok: () => boolean, n = 2000): Promise<boolean> => {
    for (let i = 0; i < n; i++) {
      if (ok()) return true;
      step();
      await new Promise((r) => setTimeout(r, 2));
    }
    return ok();
  };
  const wait = (first = true): string | null => worldWaitAround(host, [FOCUS], [], first);
  const close = (): void => {
    host.dispose();
    pool.close();
  };
  return { host, problems, step, until, wait, close };
}

describe('a scene’s ready while the far cache is being built', () => {
  it('ground round the focus that cannot be read holds no ready: it stays missing, and Problems names its file', async () => {
    const far = drivenFar();
    far.refuse('no far cache');
    const hurt = (c: { cx: number; cy: number; cz: number }): boolean => c.cx === 0 && c.cz === 0;
    const near: ChunkSource = { read: async (cs) => cs.map((c): RegionChunkRead => ({ cx: c.cx, cy: c.cy, cz: c.cz, ...(hurt(c) ? { kind: 'damaged', reason: 'region r.0.0.0.vxr: stored bytes checksum mismatch' } : { kind: 'air' }) })), memoryBytes: () => 0 };
    const r = rig(far.source, null, near);
    try {
      expect(await r.until(() => r.host.stream !== null && r.wait() === null)).toBe(true);
      expect(r.host.stream!.metrics().damaged).toBeGreaterThan(0);
      const lines = r.problems.filter((p) => p.code === VOXEL_CHUNK_UNREADABLE).map((p) => p.message);
      expect(new Set(lines)).toEqual(new Set(['voxel world "w": ground that could not be read is missing (region r.0.0.0.vxr: stored bytes checksum mismatch)']));
    } finally {
      r.close();
    }
  });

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

/** The runtime's worlds over one world a page draws (every chunk shown), the page's reports taken by the stats holder. */
function pagedWorlds(far: FarNodeSource, inWorker = false, streamWork?: (run: (ms: number) => void) => void) {
  const pool = new WorkerPool({ size: 2, create: inThreadWorker, timeoutMs: 60_000, maxQueued: 256 });
  const view: VoxelWorldsView = { cameras: () => [{ view: 'main', at: FOCUS }], positionOf: () => FOCUS, characters: () => [], worldTransform: () => undefined, propShape: () => null, warn: () => undefined } as unknown as VoxelWorldsView;
  const voxels = new RuntimeVoxels({ open: async () => ({ grid, worldId: WORLD_ID, source: air, pool, far, pageDrew: () => true }), ...(streamWork !== undefined ? { streamWork } : {}) } as never, undefined, view);
  voxels.add([{ id: 'world-o', components: { voxelWorld: { world: 'w', ring: { loadRadius: 16, loadHeight: 16 } } } } as never]);
  const stats = new EngineStatsHolder(() => 0);
  /**
   * The page reports its light settled and its programs as `programs` (absent: a page that reports none); in a worker
   * the report is what the page sends it (checked, then structured-cloned).
   */
  const report = (programs?: ProgramsState): void => {
    const raw = { ...ENGINE_STATS_NONE, frameMs: { avg: 16, worst: 16 }, cpuMs: { avg: 4, worst: 4 }, lighting: { tier: 'low', live: false, settled: true, nearSettled: true, ...(programs !== undefined ? { programs } : {}) } };
    expect(stats.set(inWorker ? structuredClone(engineStatsReportOf(raw)) : raw)).toBe(true);
  };
  const ids = new Set(['world-o']);
  const waits = (): string[] => voxels.waitsFor(ids, stats.nearLight);
  const until = async (ok: () => boolean, n = 2000): Promise<boolean> => {
    for (let i = 0; i < n; i++) {
      if (ok()) return true;
      voxels.beginStep();
      await new Promise((r) => setTimeout(r, 2));
    }
    return ok();
  };
  const close = (): void => {
    voxels.dispose();
    pool.close();
  };
  return { voxels, report, waits, until, close, ready: () => voxels.readyFor(ids, stats.nearLight) };
}

describe('a scene’s ready and the page’s programs', () => {
  it('waiting programs hold ready and are named last; the report after they settle releases it', async () => {
    const far = drivenFar();
    far.land();
    const w = pagedWorlds(far.source);
    try {
      // Drawn round the focus, the far field in view: the light and the programs are the last waits.
      expect(await w.until(() => w.waits().length === 1 && w.waits()[0] === 'the light round the camera and its near textures')).toBe(true);
      w.report('waiting');
      expect(w.waits()).toEqual([PROGRAMS_WAIT]);
      expect(w.ready()).toBe(false);
      for (let i = 0; i < 20; i++) w.voxels.beginStep();
      expect(w.waits()).toEqual([PROGRAMS_WAIT]);
      // Only far draws' programs left, the cache not being built: they still hold.
      w.report('far');
      expect(w.waits()).toEqual([PROGRAMS_WAIT]);
      w.report('settled');
      expect(w.waits()).toEqual([]);
      expect(w.ready()).toBe(true);
    } finally {
      w.close();
    }
  }, 60_000);

  it('in a worker the page’s programs reach the simulation: waiting holds ready, settled releases it, none reported holds nothing', async () => {
    const far = drivenFar();
    far.land();
    const w = pagedWorlds(far.source, true);
    try {
      expect(await w.until(() => w.waits().length === 1 && w.waits()[0] === 'the light round the camera and its near textures')).toBe(true);
      w.report('waiting');
      expect(w.waits()).toEqual([PROGRAMS_WAIT]);
      expect(w.ready()).toBe(false);
      w.report('settled');
      expect(w.waits()).toEqual([]);
      expect(w.ready()).toBe(true);
      w.report('waiting');
      expect(w.ready()).toBe(false);
      w.report();
      expect(w.waits()).toEqual([]);
      expect(w.ready()).toBe(true);
    } finally {
      w.close();
    }
  }, 60_000);

  it('far draws’ programs of a far field being built hold nothing; other programs still do', async () => {
    const far = drivenFar();
    far.building = true;
    const w = pagedWorlds(far.source);
    try {
      expect(await w.until(() => w.waits().length === 1 && w.waits()[0] === 'the light round the camera and its near textures')).toBe(true);
      w.report('far');
      expect(w.waits()).toEqual([]);
      w.report('waiting');
      expect(w.waits()).toEqual([PROGRAMS_WAIT]);
    } finally {
      w.close();
    }
  }, 60_000);
});

describe('a scene held by the page’s programs', () => {
  it('a load that waits to be ready ends no later than SCENE_READY_WAIT_S after it, its timeout naming the programs', async () => {
    const far = drivenFar();
    far.land();
    const pool = new WorkerPool({ size: 2, create: inThreadWorker, timeoutMs: 60_000, maxQueued: 256 });
    const artifact: BehaviorArtifact = {
      behaviorId: 'loader',
      sourceDigest: 'a'.repeat(64),
      manifestDigest: 'b'.repeat(64),
      outputDigest: 'c'.repeat(64),
      ownedTransforms: [],
      requiredModules: [],
      enginePins: [],
      namespace: { default: { instantiate: () => ({ asked: false }), step: (st: { asked: boolean }, ctx: { scenes: { load(id: string): void } }) => {
        if (!st.asked) ctx.scenes.load('scene-main');
        st.asked = true;
      }, dispose: () => undefined } } as never,
    };
    const spec = createBehaviorModuleSpec({ declaration: { properties: [] } as never, artifact });
    const registry = createSimulationRegistry();
    registerSimulationModule(registry, spec.id, spec);
    const T = { rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
    const entities = [
      { id: 'cam-main', components: { transform: { position: [0, 4, 12], ...T }, camera: { type: 'perspective', fovY: 45, near: 0.1, far: 100 } } },
      { id: 'world-o', components: { transform: { position: [0, 0, 0], ...T }, voxelWorld: { world: 'w', ring: { loadRadius: 16, loadHeight: 16 } } } },
      { id: 'box-loader', components: { transform: { position: [0, -5, 0], ...T }, behavior: { behaviorId: 'loader', values: {} } } },
    ];
    const now = { t: 0 };
    const res = instantiateRuntime({
      snapshot: { snapshotId: 'pr-0001@r1', projectId: 'pr-0001', revision: 1, scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities }, scenes: [{ sceneId: 'scene-main', start: true, entityIds: entities.map((e) => e.id) }] },
      registry,
      modules: [spec.id],
      actions: { sample: (i: number) => neutralFrame(i) },
      settings: {},
      clock: () => now.t,
      driver: { kind: 'manual' },
      voxels: { open: async () => ({ grid, worldId: WORLD_ID, source: air, pool, far: far.source, pageDrew: () => true }) },
    } as never);
    if (!res.ok) throw new Error(`instantiate failed: ${JSON.stringify(res.error)}`);
    const rt = res.runtime;
    // The scene_ready_timeout warning, as the runtime logs it beside its Problem.
    const timeouts = (): string[] => (rt.getDiagnostics() as { diagnostics: { errors: { code: string; message: string }[] } }).diagnostics.errors.map((e) => e.message).filter((m) => m.includes('was not ready'));
    try {
      expect(rt.start().ok).toBe(true);
      // The page reports every frame: its light settled, a program still wanted.
      const stats = { ...ENGINE_STATS_NONE, frameMs: { avg: 16, worst: 16 }, cpuMs: { avg: 4, worst: 4 }, lighting: { tier: 'low', live: false, settled: true, nearSettled: true, programs: 'waiting' } };
      const DT = 1 / 60;
      let heldS = 0;
      while (timeouts().length === 0 && now.t < SCENE_READY_WAIT_S + 5) {
        now.t += DT;
        expect(rt.tick(now.t).ok).toBe(true);
        rt.setStats!(stats);
        if (rt.sceneLoadingView?.()?.transition !== null) heldS = now.t;
        await new Promise((r) => setTimeout(r, 0));
      }
      expect(timeouts()).toHaveLength(1);
      expect(timeouts()[0]).toMatch(/waiting for programs\)$/);
      // Held from the load until the timeout, never past the wait.
      expect(heldS).toBeGreaterThan(SCENE_READY_WAIT_S - 1);
      expect(heldS).toBeLessThanOrEqual(SCENE_READY_WAIT_S);
      expect(rt.sceneLoadingView?.()?.transition ?? null).toBeNull();
    } finally {
      rt.dispose();
      pool.close();
    }
  }, 120_000);
});

describe("the voxel worlds' budgets from the page's reports", () => {
  /** The page's report at `high`, with the budgets beside the quality id where given. */
  const reportAt = (stats: EngineStatsHolder, farGpu?: number, stream = 2 ** 30): void => {
    expect(stats.set({ ...ENGINE_STATS_NONE, quality: 'high', frameMs: { avg: 16, worst: 16 }, cpuMs: { avg: 4, worst: 4 }, ...(farGpu !== undefined ? { worldBudgets: { farGpu, stream } } : {}) })).toBe(true);
  };

  it('2× the bytes beside the quality id: 2× the far budget and more nodes admitted; absent (or the page stopped at its floor): the floor', async () => {
    const far = drivenFar({ coarser: true });
    far.land();
    const w = pagedWorlds(far.source);
    const stats = new EngineStatsHolder(() => 0);
    const tell = (): void => w.voxels.setQuality(stats.now().quality, stats.worldBudgets());
    const metrics = () => w.voxels.hosts()[0]!.stream!.far!.metrics();
    /** Steps until the far field has nothing left to make or select, then its drawn nodes and bytes. */
    const settled = async (): Promise<{ drawn: number; gpu: number; budget: number }> => {
      let still = 0;
      await w.until(() => {
        const m = metrics();
        // `pending` omits nodes already in `ready` awaiting throttled commits, so require `drawn === nodes` before reading `gpu.drawn`.
        still = m.jobs === 0 && m.pending === 0 && m.drawn === m.nodes ? still + 1 : 0;
        return still > 40;
      }, 4000);
      const m = metrics();
      return { drawn: m.drawn, gpu: m.gpu.drawn, budget: m.gpu.budget };
    };
    try {
      reportAt(stats);
      tell();
      expect(await w.until(() => w.voxels.hosts()[0]?.stream?.far?.firsts.drawn != null)).toBe(true);
      const all = await settled();
      // No bytes told: the tier's floor; every node of the small cache fits it.
      expect(all.budget).toBe(FAR_GPU_BUDGET_BYTES_BY_TIER.high);
      expect(all.drawn).toBeGreaterThan(8);
      // A budget a quarter of what they take, then twice that: twice the budget, more nodes admitted, each inside it.
      const quarter = Math.floor(all.gpu / 4);
      reportAt(stats, quarter);
      tell();
      const one = await settled();
      expect(one.budget).toBe(quarter);
      expect(one.drawn).toBeLessThan(all.drawn);
      expect(one.gpu).toBeLessThanOrEqual(quarter);
      reportAt(stats, 2 * quarter, 3 * 2 ** 30);
      tell();
      // The chunks' budget beside it.
      expect(w.voxels.hosts()[0]!.stream!.budgetBytes).toBe(3 * 2 ** 30);
      const two = await settled();
      expect(two.budget).toBe(2 * quarter);
      expect(two.drawn).toBeGreaterThan(one.drawn);
      expect(two.gpu).toBeLessThanOrEqual(2 * quarter);
      // A report without the bytes (a page at its floor: none told, or stopped after an out-of-memory): the floor again.
      reportAt(stats);
      tell();
      expect((await settled()).budget).toBe(FAR_GPU_BUDGET_BYTES_BY_TIER.high);
      expect(w.voxels.hosts()[0]!.stream!.budgetBytes).toBe(memoryBudgetBytes({ lighting: 'high' }, 'voxelStream'));
      reportAt(stats, memoryBudgetBytes({ lighting: 'high' }, 'farGpu', null));
      tell();
      expect((await settled()).budget).toBe(FAR_GPU_BUDGET_BYTES_BY_TIER.high);
    } finally {
      w.close();
    }
  }, 120_000);

  it('a report carries the budgets only as positive numbers, never into scripts’ stats', () => {
    const stats = new EngineStatsHolder(() => 0);
    reportAt(stats, 3 * 2 ** 30);
    const told = stats.worldBudgets();
    expect(told).toEqual({ farGpu: 3 * 2 ** 30, stream: 2 ** 30 });
    // The same record while it reads the same: the worlds take their distances again only at a change.
    reportAt(stats, 3 * 2 ** 30);
    expect(stats.worldBudgets()).toBe(told);
    expect('worldBudgets' in stats.now()).toBe(false);
    for (const bad of [0, -5, Number.NaN]) {
      reportAt(stats, bad);
      expect(stats.worldBudgets()).toBeNull();
    }
    expect(worldBudgetsOfReport({ worldBudgets: { farGpu: '9', stream: 9 } })).toBeNull();
  });
});

describe('a host that runs the streaming work between steps', () => {
  it('the steps alone load nothing; once the host runs the rounds the scene gets ready', async () => {
    const far = drivenFar();
    far.land();
    let run: ((ms: number) => void) | null = null;
    const w = pagedWorlds(far.source, false, (r) => void (run = r));
    try {
      const drawn = (): boolean => w.waits().length === 1 && w.waits()[0] === 'the light round the camera and its near textures';
      expect(await w.until(drawn, 50)).toBe(false);
      expect(w.voxels.stats()[0]!.resident).toBe(0);
      expect(
        await w.until(() => {
          run!(6);
          return drawn();
        }),
      ).toBe(true);
      w.report();
      expect(w.ready()).toBe(true);
      expect(w.voxels.stats()[0]!.resident).toBeGreaterThan(0);
    } finally {
      w.close();
    }
  });
});
