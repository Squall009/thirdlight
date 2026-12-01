/**
 * Fluids in the running game at real boundaries: a real runtime (instantiateRuntime) with the 3D character
 * controller on the engine's physics backend (Rapier through physics-rapier's port), a world of region files on disk
 * streamed by `worker_threads` workers, and a script reading `ctx.water`. The world: flat ground with its top at 0 m,
 * a lake 12 m × 12 m east of the origin (its surface at −0.5 m, its bed at −5 m, its banks 0.5 m over the water) and a
 * river channel west of it (surface −0.5 m, bed −2 m) with a flow guide along +x.
 *
 * - `ctx.water.at` over the lake, in it, in the river (its flow), on dry ground; a ray down onto and up through the
 *   lake's surface; the scene's own wind reaches the waves (a calm scene flat, a gale not).
 * - A character walking into the lake swims, floats at its float depth, crosses and climbs out over the far bank;
 *   its fluid events fire once each way, in `ctx.water.events()` and in its own script's `ctx.events`; a gravity
 *   body dropped in goes in once. The same walk locked to a plane (2D) alike, never leaving its plane.
 * - A character in the river with no input drifts downstream along the flow.
 * Counts and positions, never times.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPhysicsPort3D } from '@thirdlight/physics-rapier';
import {
  character3DSpec,
  createBehaviorModuleSpec,
  createSimulationRegistry,
  instantiateRuntime,
  physics3DConfigOf,
  registerSimulationModule,
  type ActionFrame,
  type BehaviorArtifact,
  type FluidEventRecord,
  type Runtime,
  type VoxelWorldConnection,
  type VoxelWorldPorts,
  type WaterAt,
  type WaterHit,
} from '@thirdlight/runtime';
import { chunkGrid, createWorldStore, SHAPE_FULL, VOXEL_ROLE, WorkerPool, type PaletteStore } from '@thirdlight/voxel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RegionSet } from './regions';
import { putVoxel } from './scenes';
import { bundleWorker, DiskRegions, nodePoolWorker, REPO, TEST_WORLD_ID } from './stream-node';
import { MAT } from './world-kit';

type Any = any;
const grid = chunkGrid(32);
const C = VOXEL_ROLE;
const HZ = 60;
const DT = 1 / HZ;
const T = (position: number[]) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
const SETTINGS = { gravity_y: -20, run_speed: 4, jump_velocity: 8, max_fall_speed: -20, max_slope_climb_deg: 45, min_slope_slide_deg: 30 };
/** The default capsule (1.8 m) standing on ground at 0 m. */
const STAND_Y = 0.91;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const CALM = { direction: [1, 0], strength: 0, gust: 0, gustFrequency: 0.3, turbulence: 0 };
const GALE = { direction: [1, 0], strength: 1, gust: 0, gustFrequency: 0.3, turbulence: 0 };
const MATERIALS = [
  { materialId: 'rock', name: 'Rock', shader: 'standard', voxel: { id: MAT.rock, use: 'terrain' } },
  // Waves 0.3 m high in a full wind: what the scene's wind turns on and off.
  { materialId: 'water', name: 'Water', shader: 'standard', voxel: { id: MAT.water, use: 'liquid', fluid: { waves: { amplitude: 0.3 } } }, physical: { density: 1000 } },
];

let dir = '';
let workerFile = '';

/** Ground (rock) to 0 m over ±32 m; the lake x 0–12 m, z −6–6 m, water to −0.5 m over a bed at −5 m; the river x −20 – −4 m, z −2–2 m, water to −0.5 m over −2 m. */
function fluidWorld(): PaletteStore {
  const s = createWorldStore(grid);
  for (let x = -64; x < 64; x++)
    for (let z = -64; z < 64; z++) {
      const lake = x >= 0 && x < 24 && z >= -12 && z < 12;
      const river = x >= -40 && x < -8 && z >= -4 && z < 4;
      const bed = lake ? -10 : river ? -4 : 0;
      for (let y = -14; y < bed; y++) putVoxel(s, x, y, z, MAT.rock, C.terrain);
      for (let y = bed; y < -1; y++) putVoxel(s, x, y, z, MAT.water, C.liquid, SHAPE_FULL);
    }
  return s;
}

beforeAll(async () => {
  const base = join(REPO, 'dist', 'voxel-bench');
  dir = mkdtempSync(join(base, 'fluid-physics-'));
  workerFile = await bundleWorker('stream-worker-node', join(base, `fluid-physics-worker-${process.pid}.mjs`));
  const set = new RegionSet(fluidWorld(), 'stacked', 512, TEST_WORLD_ID);
  for (const [name, b] of set.allFiles()) writeFileSync(join(dir, name), b);
}, 120_000);

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(workerFile, { force: true });
});

function artifact(behaviorId: string, step: (ctx: Any) => void): BehaviorArtifact {
  return { behaviorId, sourceDigest: 'a'.repeat(64), manifestDigest: 'b'.repeat(64), outputDigest: 'c'.repeat(64), ownedTransforms: [], requiredModules: [], enginePins: [], namespace: { default: { instantiate: () => ({}), step: (_s: unknown, ctx: never) => step(ctx), dispose: () => {} } } };
}

interface StepLog {
  readonly step: number;
  readonly p: readonly number[];
  readonly swimming: boolean;
}

interface Game {
  readonly rt: Runtime;
  /** Every step's player position and swim state (from its script). */
  readonly log: StepLog[];
  /** The fluid events in `ctx.water.events()`, and those in the player script's `ctx.events`. */
  readonly water: FluidEventRecord[];
  readonly owned: FluidEventRecord[];
  /** Runs `fn` with the script's ctx in its next step. */
  inStep<R>(fn: (ctx: Any) => R): Promise<R>;
  steps(n: number): Promise<void>;
  /** Steps until the player's column is loaded and it stands (or swims) still. */
  ready(): Promise<void>;
  wind: { value: unknown };
  dispose(): void;
}

/** A game on the fluid world: the player at `start` with `controller`, pushed by `input(step)` ([move x, move y], jump held). */
async function game(start: readonly number[], controller: Record<string, unknown>, input: (step: number) => { x: number; y: number; jump?: boolean } = () => ({ x: 0, y: 0 }), extra: readonly Any[] = []): Promise<Game> {
  const entities = [
    { id: 'world', components: { transform: T([0, 0, 0]), voxelWorld: { world: 'w', ring: { loadRadius: 32, loadHeight: 32 }, collision: { radius: 16, height: 16 } } } },
    { id: 'player', components: { transform: T([...start]), controller, behavior: { behaviorId: 'probe', values: {} } } },
    { id: 'river-guide', components: { transform: T([0, 0, 0]), spline: { points: [{ at: [-22, -0.5, 0] }, { at: [-2, -0.5, 0] }], width: 4, flow: { speed: 2, falloff: 1 } } } },
    ...extra,
  ];
  const physics = physics3DConfigOf(entities, SETTINGS);
  const r = await createPhysicsPort3D(physics as never);
  if (!r.ok) throw new Error(r.error.message);
  const wind = { value: CALM as unknown };
  const pools: WorkerPool[] = [];
  const disks: DiskRegions[] = [];
  const ports: VoxelWorldPorts = {
    materials: MATERIALS as never,
    sceneWind: () => wind.value as never,
    open: async (): Promise<VoxelWorldConnection> => {
      const disk = new DiskRegions(dir);
      disks.push(disk);
      const pool = new WorkerPool({ size: 2, create: () => nodePoolWorker(workerFile), timeoutMs: 30_000, maxQueued: 256 });
      pools.push(pool);
      return { grid, worldId: TEST_WORLD_ID, source: disk.source(grid, 'stacked', 512), pool };
    },
  };
  const log: StepLog[] = [];
  const water: FluidEventRecord[] = [];
  const owned: FluidEventRecord[] = [];
  let seenWater: unknown = null;
  let seenOwned: unknown = null;
  let job: ((ctx: Any) => void) | null = null;
  const spec = createBehaviorModuleSpec({
    declaration: { properties: [] } as never,
    artifact: artifact('probe', (ctx) => {
      if (ctx.water.events() !== seenWater) {
        seenWater = ctx.water.events();
        water.push(...ctx.water.events());
      }
      const evs = (ctx.events ?? []) as Any[];
      if (evs !== seenOwned) {
        seenOwned = evs;
        owned.push(...evs.filter((e) => e.type === 'fluidEnter' || e.type === 'fluidLeave'));
      }
      const st = ctx.physics.characterState('player');
      if (st !== undefined && (log.length === 0 || log[log.length - 1]!.step !== ctx.stepIndex)) log.push({ step: ctx.stepIndex, p: [st.position.x, st.position.y, st.position.z], swimming: st.swimming });
      const j = job;
      job = null;
      j?.(ctx);
    }),
  });
  const registry = createSimulationRegistry();
  registerSimulationModule(registry, spec.id, spec);
  registerSimulationModule(registry, character3DSpec.id, character3DSpec);
  const snapshot = {
    snapshotId: 'fluid@r1',
    projectId: 'fluid',
    revision: 1,
    scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities },
    scenes: [{ sceneId: 'scene-main', start: true, entityIds: entities.map((e) => e.id) }],
  };
  const frame = (i: number): ActionFrame => {
    const f = input(i);
    return { stepIndex: i, actions: { move: { v: f.x, x: f.x, y: f.y, p: 'none' }, ...(f.jump === true ? { jump: { v: 1, p: 'held' } } : {}) } } as never;
  };
  const res = instantiateRuntime({ snapshot, registry, modules: [spec.id, character3DSpec.id], actions: { sample: frame }, physics: r.port, settings: SETTINGS, clock: () => now.t, driver: { kind: 'manual' }, voxels: ports } as never);
  if (!res.ok) throw new Error(`instantiate failed: ${JSON.stringify(res.error)}`);
  const rt = res.runtime;
  const now = { t: 0 };
  expect(rt.start().ok).toBe(true);
  const tick = (): void => {
    now.t += DT;
    const t = rt.tick(now.t);
    if (!t.ok) {
      const d = (rt as Any).getDiagnostics();
      throw new Error(`tick failed: ${JSON.stringify(t.error)} ${JSON.stringify(d.ok ? d.diagnostics.errors.slice(-3) : d).slice(0, 1500)}`);
    }
  };
  const g: Game = {
    rt,
    log,
    water,
    owned,
    wind,
    inStep: async (fn) => {
      let out: { r: unknown } | null = null;
      job = (ctx) => void (out = { r: fn(ctx) });
      for (let i = 0; i < 100 && out === null; i++) tick();
      if (out === null) throw new Error('the script did not step');
      return (out as { r: never }).r;
    },
    steps: async (n) => {
      for (let i = 0; i < n; i++) {
        tick();
        if (i % 8 === 0) await sleep(1);
      }
    },
    ready: async () => {
      const t0 = performance.now();
      // Until the lake's and the river's cells answer (the ring is in) and the player's collision is loaded.
      while (performance.now() - t0 < 60_000) {
        const ok = await g.inStep((ctx) => ctx.water.at(6, -1, 0) !== null && ctx.water.at(-12, -1, 0) !== null && ctx.physics.isSuspended?.('player') !== true);
        if (ok) return;
        await sleep(5);
      }
      throw new Error('the world did not load');
    },
    dispose: () => {
      rt.dispose();
      for (const p of pools) p.close();
      for (const d of disks) void d.close();
    },
  };
  return g;
}

describe('ctx.water on a real world', () => {
  it('answers over and in the lake, in the river, on dry ground; a ray finds the surface; the scene wind reaches the waves', { timeout: 120_000 }, async () => {
    const g = await game([-2, STAND_Y, 10], {});
    try {
      await g.ready();
      const q = await g.inStep((ctx) => ({
        over: ctx.water.at(6, 1, 0) as WaterAt | null,
        inLake: ctx.water.at(6, -3, 0) as WaterAt | null,
        river: ctx.water.at(-12, -1, 0) as WaterAt | null,
        dry: ctx.water.at(-2, 0.5, 10) as WaterAt | null,
        high: ctx.water.at(6, 4, 0) as WaterAt | null,
        down: ctx.water.raycast([6, 5, 0], [0, -1, 0], 20) as WaterHit | null,
        up: ctx.water.raycast([6, -3, 0], [0, 1, 0], 20) as WaterHit | null,
        miss: ctx.water.raycast([-2, 5, 10], [0, -1, 0], 20) as WaterHit | null,
      }));
      // A calm scene: the surface is the cells' level.
      expect(q.over).toMatchObject({ inFluid: false, material: MAT.water, surfaceY: -0.5, stillY: -0.5, bedY: -5, depth: -1.5, density: 1000 });
      expect(q.over!.speed).toBe(0);
      expect(q.inLake).toMatchObject({ inFluid: true, surfaceY: -0.5, bedY: -5, depth: 2.5 });
      expect(q.river).toMatchObject({ inFluid: true, surfaceY: -0.5, bedY: -2 });
      // The guide's 2 m/s along +x (its speed scale 1) inside its band.
      expect(q.river!.flow[0]).toBeCloseTo(2, 1);
      expect(Math.abs(q.river!.flow[2])).toBeLessThan(0.01);
      expect(q.dry).toBeNull();
      // 4.5 m over the surface: past the 4 m a point is looked down from.
      expect(q.high).toBeNull();
      expect(q.down).toMatchObject({ fromBelow: false, material: MAT.water });
      expect(q.down!.distance).toBeCloseTo(5.5, 3);
      expect(q.down!.point[1]).toBeCloseTo(-0.5, 6);
      expect(q.up!.fromBelow).toBe(true);
      expect(q.up!.distance).toBeCloseTo(2.5, 3);
      expect(q.miss).toBeNull();
      // The scene's wind: calm, every step flat; a gale, the surface moves off the level.
      const calm: number[] = [];
      for (let i = 0; i < 20; i++) calm.push(await g.inStep((ctx) => ctx.water.at(6, 1, 0).surfaceY));
      expect(new Set(calm)).toEqual(new Set([-0.5]));
      g.wind.value = GALE;
      const gale: number[] = [];
      for (let i = 0; i < 20; i++) gale.push(await g.inStep((ctx) => ctx.water.at(6, 1, 0).surfaceY));
      expect(gale.filter((y) => Math.abs(y + 0.5) > 0.01).length).toBeGreaterThan(10);
    } finally {
      g.dispose();
    }
  });
});

/** Checks a walk west to east across the lake: swims, floats, climbs out on the far bank; one event each way. */
function expectCrossing(g: Game): void {
  const swim = g.log.filter((l) => l.swimming);
  expect(swim.length).toBeGreaterThan(60);
  // Floating mid-lake: its feet 0.75 × 1.8 m under the calm surface (origin −0.5 − 1.35 + 0.9).
  const mid = swim.filter((l) => l.p[0]! > 8 && l.p[0]! < 11);
  expect(mid.length).toBeGreaterThan(0);
  for (const l of mid) expect(Math.abs(l.p[1]! - -0.95)).toBeLessThan(0.1);
  const last = g.log[g.log.length - 1]!;
  expect(last.swimming).toBe(false);
  expect(last.p[0]).toBeGreaterThan(12.5);
  expect(Math.abs(last.p[1]! - STAND_Y)).toBeLessThan(0.05);
  const mine = g.water.filter((e) => e.entity === 'player');
  expect(mine.map((e) => e.type)).toEqual(['fluidEnter', 'fluidLeave']);
  expect(mine[0]!.material).toBe(MAT.water);
  expect(mine[0]!.point[0]).toBeGreaterThanOrEqual(0);
  expect(mine[1]!.point[0]).toBeGreaterThan(11);
  expect(g.owned.filter((e) => e.entity === 'player').map((e) => e.type)).toEqual(['fluidEnter', 'fluidLeave']);
}

describe('swimming', () => {
  it('a character walks into the lake, swims across floating, climbs out over the far bank; events once each way', { timeout: 180_000 }, async () => {
    const rock = { id: 'rock', components: { transform: T([6, 3, 4]), gravity: { size: [0.5, 0.5, 0.5] } } };
    const g = await game([-2, STAND_Y, 0], {}, (s) => (s > 0 ? { x: 1, y: 0 } : { x: 0, y: 0 }), [rock]);
    try {
      await g.ready();
      for (let i = 0; i < 40 && !(g.log.length > 0 && g.log[g.log.length - 1]!.p[0]! > 14); i++) await g.steps(60);
      expectCrossing(g);
      // The gravity body fell in once and stays in.
      expect(g.water.filter((e) => e.entity === 'rock').map((e) => e.type)).toEqual(['fluidEnter']);
    } finally {
      g.dispose();
    }
  });

  it('locked to a plane (2D) it swims and climbs out alike, never leaving the plane', { timeout: 180_000 }, async () => {
    const g = await game([-2, STAND_Y, 0], { plane: { axis: 'z', origin: 0 } }, (s) => (s > 0 ? { x: 1, y: 0 } : { x: 0, y: 0 }));
    try {
      await g.ready();
      for (let i = 0; i < 40 && !(g.log.length > 0 && g.log[g.log.length - 1]!.p[0]! > 14); i++) await g.steps(60);
      expectCrossing(g);
      for (const l of g.log) expect(l.p[2]).toBe(0);
    } finally {
      g.dispose();
    }
  });

  it('a character in the river with no input drifts downstream along the flow', { timeout: 120_000 }, async () => {
    const g = await game([-18, -0.95, 0], {});
    try {
      await g.ready();
      const from = g.log[g.log.length - 1]!;
      await g.steps(120);
      const to = g.log[g.log.length - 1]!;
      expect(to.swimming).toBe(true);
      // About the guide's 2 m/s for 2 s (the turn to it takes a quarter of a second); across the flow it stays.
      expect(to.p[0]! - from.p[0]!).toBeGreaterThan(3);
      expect(Math.abs(to.p[2]! - from.p[2]!)).toBeLessThan(0.05);
    } finally {
      g.dispose();
    }
  });
});
