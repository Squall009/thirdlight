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
 * - The fluids' engine effects (runtime `fluid-effects.ts`, the effect requests the renderer takes): a splash once
 *   for each fast entry (the gravity body dropped in, a step off the bank) and none for a slow one (a body let down
 *   onto the surface); a wake at its rate while a swimmer moves through the lake, none once it is still or drifts
 *   with the river; mist at the falls of a pool on a raised block north-west of the river (its rim pours 4 m down to
 *   the ground) when the camera is near, and none beside the still lake (more than the mist's reach from the block).
 * - Ambient water sound (runtime `fluid-ambience.ts`, the audio commands the page takes): loops from the block's
 *   falls, the flowing river and the lake's shore near the listener, pooled by grid cell, the nearest to a bound.
 * Counts and positions, never times.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
  type AudioCommand,
  type BehaviorArtifact,
  type EffectRequest,
  type FluidEventRecord,
  type Runtime,
  type VoxelWorldConnection,
  type VoxelWorldPorts,
  type WaterAt,
  type WaterHit,
  AMBIENT_MAX_EMITTERS,
  AMBIENT_SPATIAL,
  MIST_MAX_PLAYS,
  SPLASH_MIN_SPEED_MS,
  WAKE_INTERVAL_S,
  WAKE_MIN_SPEED_MS,
} from '@thirdlight/runtime';
import { FLUID_EFFECT_IDS, fixedStepHzOf } from '@thirdlight/project-model';
import { chunkGrid, createWorldStore, FALL_SEARCH_CELLS, SHAPE_FULL, VOXEL_ROLE, VOXEL_SIZE_M, WorkerPool, type PaletteStore } from '@thirdlight/voxel';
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
  // Its ambient sound set (asset ids only: nothing is decoded in a simulation).
  { materialId: 'water', name: 'Water', shader: 'standard', voxel: { id: MAT.water, use: 'liquid', fluid: { waves: { amplitude: 0.3 }, sound: { still: 'snd-lap', flowing: 'snd-stream', falling: 'snd-fall' } } }, physical: { density: 1000 } },
];

let dir = '';
let workerFile = '';

/**
 * Ground (rock) to 0 m over ±32 m; the lake x 0–12 m, z −6–6 m, water to −0.5 m over a bed at −5 m; the river x −20 –
 * −4 m, z −2–2 m, water to −0.5 m over −2 m; a raised block x −16 – −13 m, z 8–12 m of rock to 3 m with a pool on it
 * to 4 m and no rim (its four sides are falls 4 m down to the ground).
 */
function fluidWorld(): PaletteStore {
  const s = createWorldStore(grid);
  for (let x = -64; x < 64; x++)
    for (let z = -64; z < 64; z++) {
      const lake = x >= 0 && x < 24 && z >= -12 && z < 12;
      const river = x >= -40 && x < -8 && z >= -4 && z < 4;
      const block = x >= -32 && x < -26 && z >= 16 && z < 24;
      const bed = lake ? -10 : river ? -4 : 0;
      for (let y = -14; y < (block ? 6 : bed); y++) putVoxel(s, x, y, z, MAT.rock, C.terrain);
      if (block) for (let y = 6; y < 8; y++) putVoxel(s, x, y, z, MAT.water, C.liquid, SHAPE_FULL);
      else for (let y = bed; y < -1; y++) putVoxel(s, x, y, z, MAT.water, C.liquid, SHAPE_FULL);
    }
  return s;
}

beforeAll(async () => {
  const base = join(REPO, 'dist', 'voxel-bench');
  mkdirSync(base, { recursive: true });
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
  /** Ticks of the test's frame clock so far (60 a second). */
  ticks(): number;
  /** The effect requests the renderer would have taken, with the tick they were taken at. */
  readonly fx: (EffectRequest & { taken: number })[];
  /** The audio commands the page would have taken. */
  readonly audio: AudioCommand[];
  /** The fluid events in `ctx.water.events()`, and those in the player script's `ctx.events`. */
  readonly water: FluidEventRecord[];
  readonly owned: FluidEventRecord[];
  /** Runs `fn` with the script's ctx in its next step. */
  inStep<R>(fn: (ctx: Any) => R): Promise<R>;
  /** Runs `fn` with the script's ctx in every step from now (null: none). */
  each: { fn: ((ctx: Any) => void) | null };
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
  const each: Game['each'] = { fn: null };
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
      each.fn?.(ctx);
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
  const fx: (EffectRequest & { taken: number })[] = [];
  const audio: AudioCommand[] = [];
  let ticks = 0;
  const tick = (): void => {
    now.t += DT;
    const t = rt.tick(now.t);
    ticks += 1;
    for (const r of rt.takeEffectRequests!()) fx.push({ ...r, taken: ticks });
    audio.push(...(rt.takeAudioRequests?.() ?? []));
    if (!t.ok) {
      const d = (rt as Any).getDiagnostics();
      throw new Error(`tick failed: ${JSON.stringify(t.error)} ${JSON.stringify(d.ok ? d.diagnostics.errors.slice(-3) : d).slice(0, 1500)}`);
    }
  };
  const g: Game = {
    rt,
    ticks: () => ticks,
    fx,
    audio,
    log,
    water,
    owned,
    wind,
    each,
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

const ofKind = (g: Game, kind: 'splash' | 'wake' | 'mist', op: 'play' | 'stop' = 'play'): (EffectRequest & { taken: number })[] => g.fx.filter((r) => r.source === 'fluid' && r.op === op && (op === 'stop' || r.fluid?.kind === kind));

describe("the fluids' effects", () => {
  it('a fast entry splashes once (with its ring\'s strength), a slow one not; a swimmer leaves a wake at its rate while it moves', { timeout: 180_000 }, async () => {
    // Dropped from 3 m (fast); let down 5 cm over the surface (about 2.4 m/s when its underside is 10 cm in: slow).
    const rock = { id: 'rock', components: { transform: T([6, 3, 4]), gravity: { size: [0.5, 0.5, 0.5] } } };
    const slow = { id: 'slow', components: { transform: T([9, -0.2, -4]), gravity: { size: [0.5, 0.5, 0.5] } } };
    const g = await game([-2, STAND_Y, 0], {}, (s) => (s > 0 ? { x: 1, y: 0 } : { x: 0, y: 0 }), [rock, slow]);
    try {
      await g.ready();
      for (let i = 0; i < 40 && !(g.log.length > 0 && g.log[g.log.length - 1]!.p[0]! > 14); i++) await g.steps(60);
      const enters = g.water.filter((e) => e.type === 'fluidEnter');
      expect(enters.map((e) => e.entity).sort()).toEqual(['player', 'rock', 'slow']);
      const fast = enters.filter((e) => -e.speed >= SPLASH_MIN_SPEED_MS);
      expect(fast.map((e) => e.entity)).toContain('rock');
      expect(fast.map((e) => e.entity), JSON.stringify(enters.map((e) => [e.entity, e.speed]))).not.toContain('slow');
      // One splash a fast entry, at its point on the surface, the Basic Kit's effect, its strength for the ripples' ring.
      const splashes = ofKind(g, 'splash');
      expect(splashes.length).toBe(fast.length);
      const atRock = splashes.filter((r) => Math.hypot(r.position[0] - 6, r.position[2] - 4) < 0.01);
      expect(atRock.length).toBe(1);
      expect(atRock[0]).toMatchObject({ effectId: FLUID_EFFECT_IDS.splash, entityId: null });
      expect(atRock[0]!.position[1]).toBeCloseTo(-0.5, 6);
      expect(atRock[0]!.fluid!.strength).toBeGreaterThan(0.5);
      expect(splashes.filter((r) => Math.hypot(r.position[0] - 9, r.position[2] + 4) < 0.5)).toEqual([]);
      // Wakes while the player swims across (2 m/s through still water): one each quarter second of moving, on the surface behind it.
      // Wakes while it swims across at its 2 m/s through still water: one each quarter second of moving, on the surface
      // behind it; over the 9 m from x 1 m to 10 m (4.5 s) about 18.
      const wakes = ofKind(g, 'wake');
      const across = wakes.filter((w) => w.position[0] > 1 && w.position[0] < 10).length;
      expect(across).toBeGreaterThanOrEqual(16);
      expect(across).toBeLessThanOrEqual(20);
      for (const w of wakes) {
        expect(w.effectId).toBe(FLUID_EFFECT_IDS.wake);
        expect(w.position[0]).toBeGreaterThanOrEqual(-0.5);
        expect(w.position[0]).toBeLessThan(12.5);
        expect(Math.abs(w.position[1] + 0.5)).toBeLessThan(0.01);
      }
      // A quarter second apart (15 ticks of the test's 60 a second), counted in the simulation's steps.
      const gaps = wakes.slice(1).map((w, i) => w.taken - wakes[i]!.taken);
      expect(gaps.filter((d) => d === WAKE_INTERVAL_S * 60).length).toBeGreaterThan(gaps.length / 2);
    } finally {
      g.dispose();
    }
  });

  it('an object a script moves through the lake (an interactor, no body) goes in once and leaves a wake at its rate; a still one leaves none', { timeout: 180_000 }, async () => {
    // Origins half a metre under the still level (-0.5 m): the wader walked across at 0.63 m/s, the post never moved.
    const wader = { id: 'wader', components: { transform: T([2, -1, -4]), interactor: {} } };
    const post = { id: 'post', components: { transform: T([9, -1, 4]), interactor: {} } };
    const g = await game([-2, STAND_Y, 0], {}, () => ({ x: 0, y: 0 }), [wader, post]);
    try {
      await g.ready();
      const from = g.fx.length;
      // Four seconds of script moves, one a step (each lands at its step's end).
      const perStep = 0.63 / fixedStepHzOf(SETTINGS as { fixed_step_hz?: number });
      let x = 2;
      g.each.fn = (ctx) => {
        x += perStep;
        ctx.entity('wader').set('transform', { position: [x, -1, -4] });
      };
      await g.steps(240);
      g.each.fn = null;
      const enters = g.water.filter((e) => e.type === 'fluidEnter').map((e) => e.entity);
      expect(enters.filter((id) => id === 'wader')).toEqual(['wader']);
      expect(enters.filter((id) => id === 'post')).toEqual(['post']);
      const wakes = g.fx.slice(from).filter((r) => r.source === 'fluid' && r.op === 'play' && r.fluid?.kind === 'wake');
      // One each quarter second of moving: about 16 over the four seconds, all on the wader's line behind it, none at the post.
      expect(wakes.length).toBeGreaterThanOrEqual(14);
      expect(wakes.length).toBeLessThanOrEqual(17);
      for (const w of wakes) {
        expect(w.effectId).toBe(FLUID_EFFECT_IDS.wake);
        expect(Math.abs(w.position[2] + 4)).toBeLessThan(0.01);
        expect(w.position[0]).toBeGreaterThan(1.5);
        expect(w.position[0]).toBeLessThan(x);
        expect(Math.abs(w.position[1] + 0.5)).toBeLessThan(0.01);
      }
      const gaps = wakes.slice(1).map((w, i) => w.taken - wakes[i]!.taken);
      expect(gaps.filter((d) => d === WAKE_INTERVAL_S * 60).length).toBeGreaterThan(gaps.length / 2);
    } finally {
      g.dispose();
    }
  });

  it('a swimmer that stops leaves no more wake, nor one carried along the river', { timeout: 180_000 }, async () => {
    const go = { on: false };
    const g = await game([6, -0.95, 0], {}, () => (go.on ? { x: 1, y: 0 } : { x: 0, y: 0 }));
    try {
      await g.ready();
      go.on = true;
      await g.steps(60);
      go.on = false;
      await g.steps(180);
      const wakes = ofKind(g, 'wake');
      expect(wakes.length).toBeGreaterThan(0);
      // Still for the last two seconds: none.
      expect(wakes.filter((w) => w.taken > g.ticks() - 120)).toEqual([]);
    } finally {
      g.dispose();
    }
    const r = await game([-18, -0.95, 0], {});
    try {
      await r.ready();
      // Carried along the flow (it turns to it within half a second), it moves through no water: no wake after that.
      await r.steps(30);
      const from = r.fx.length;
      const at = r.log[r.log.length - 1]!;
      await r.steps(120);
      const to = r.log[r.log.length - 1]!;
      expect(to.swimming).toBe(true);
      expect(to.p[0]! - at.p[0]!).toBeGreaterThan(3);
      expect(r.fx.slice(from).filter((w) => w.fluid?.kind === 'wake')).toEqual([]);
    } finally {
      r.dispose();
    }
  });

  it('throws mist at the falls near the camera, the nearest few, at their feet; none beside a still lake', { timeout: 180_000 }, async () => {
    const g = await game([-10, STAND_Y, 9], {});
    try {
      await g.ready();
      await g.steps(150);
      // The plays still running (a sweep made while the block's chunks were arriving may have chosen others first).
      const running = (): (EffectRequest & { taken: number })[] => {
        const stopped = new Set(ofKind(g, 'mist', 'stop').map((r) => r.handle));
        return ofKind(g, 'mist').filter((r) => !stopped.has(r.handle));
      };
      const mist = running();
      expect(mist.length).toBeGreaterThan(0);
      expect(mist.length).toBeLessThanOrEqual(MIST_MAX_PLAYS);
      for (const m of mist) {
        expect(m.effectId).toBe(FLUID_EFFECT_IDS.mist);
        // At a fall's foot: on the ground, half a metre out from one of the block's four lips.
        expect(m.position[1]).toBeCloseTo(0, 6);
        const out = Math.abs(m.position[0] + 16.5) < 1e-6 || Math.abs(m.position[0] + 12.5) < 1e-6 || Math.abs(m.position[2] - 7.5) < 1e-6 || Math.abs(m.position[2] - 12.5) < 1e-6;
        expect(out, JSON.stringify(m.position)).toBe(true);
      }
      // The block's four sides, one fall each.
      expect(mist.length).toBe(4);
      // Standing where it is, the chosen falls stay: no stop, no second play of one.
      const requests = g.fx.length;
      await g.steps(120);
      expect(g.fx.slice(requests).filter((r) => r.source === 'fluid' && r.fluid?.kind !== 'wake')).toEqual([]);
    } finally {
      g.dispose();
    }
    // In the lake's east end: the block lies more than the mist's 24 m west.
    const lake = await game([11, -0.95, -5], {});
    try {
      await lake.ready();
      await lake.steps(150);
      expect(ofKind(lake, 'mist').map((m) => m.position)).toEqual([]);
    } finally {
      lake.dispose();
    }
  });
});

/** The raised block's cells (x −17 … −12 m, y 0 … 4.5 m, z 7 … 13 m): its pool, its four lips and their feet. */
const BLOCK_BOX = Object.freeze({ minX: -34, maxX: -24, minY: 0, maxY: 9, minZ: 14, maxZ: 26 });

/**
 * Until the runtime's own fall query (what the ambience's and the mist's sweeps read, `fallsIn`) finds the block's four
 * falls with their feet: a loop keeps the place it started at, and the derived liquid of one side's chunk can land
 * after its cells answer `ctx.voxels.get` (a check on a loaded host pooled three falls half a metre off for that).
 */
async function blockLoaded(g: Game): Promise<void> {
  const t0 = performance.now();
  // The sides pouring with a foot found (one fall a side, the way it pours its side).
  const falls = (): number => new Set(((g.rt as Any).entities.voxels.fallsIn(BLOCK_BOX) as Array<{ height: number; normal: readonly number[] }>).filter((f) => f.height < FALL_SEARCH_CELLS * VOXEL_SIZE_M).map((f) => f.normal.join(','))).size;
  while (performance.now() - t0 < 60_000) {
    const ok = await g.inStep((ctx) => ctx.water.at(-14.5, 3.75, 10) !== null);
    if (ok && falls() === 4) return;
    await sleep(5);
  }
  throw new Error(`the block's falls did not load (${falls()} of 4 found)`);
}

/** The ambient loops sounding: engine plays (negative handles) not stopped since. */
function ambientLoops(g: Game): Extract<AudioCommand, { op: 'play' }>[] {
  const stopped = new Set(g.audio.filter((c) => c.op === 'stop' && c.handle < 0).map((c) => (c as { handle: number }).handle));
  return g.audio.filter((c): c is Extract<AudioCommand, { op: 'play' }> => c.op === 'play' && c.handle < 0 && !stopped.has(c.handle));
}

describe("the fluids' ambient sound", () => {
  it('places loops from the falls, the flowing river and the shores near the listener, pooled to a bound, from the fluid\'s sound set', { timeout: 180_000 }, async () => {
    const g = await game([-10, STAND_Y, 9], {});
    try {
      await g.ready();
      // The block's pool and the ground beside its four lips loaded before the first sweep: a loop keeps the place it
      // started at, so a sweep made while one side's chunk was arriving pools the falls it saw (a check on a loaded host
      // placed the four falls' loop half a metre off for that).
      await blockLoaded(g);
      // The wait above steps the game, so sweeps ran while it waited, and one that ended while a side's chunk was
      // still arriving started the falls' loop where the falls it saw pooled: begun again from here, the loops are
      // placed from the whole block.
      await g.inStep(() => (g.rt as Any).entities.voxels.ambience.reset());
      await g.steps(150);
      const loops = ambientLoops(g);
      // Bounded: more pools sound round the listener (the lake's shore alone spans four pool cells) than play.
      expect(loops.length).toBe(AMBIENT_MAX_EMITTERS);
      for (const l of loops) expect([l.loop, l.bus, l.spatial]).toEqual([true, 'sfx', AMBIENT_SPATIAL]);
      const of = (asset: string): number[][] => loops.filter((l) => l.assetId === asset).map((l) => [...l.position!]);
      // The block's four falls pooled into one emitter (one pool cell) at their lips' middle, at the surface.
      expect(of('snd-fall')).toEqual([[-14.5, 4, 10]]);
      // The river flows (its guide) along its whole width: an emitter a pool cell it spans (three along x, two across z).
      const stream = of('snd-stream');
      expect(stream.length).toBe(6);
      for (const p of stream) expect(p[0]! > -20 && p[0]! < -4 && p[1] === -0.5 && p[2]! > -2 && p[2]! < 2, JSON.stringify(p)).toBe(true);
      // The nearest of the lake's shore pools: at its west bank (x 0 … 0.5 m), on the surface.
      const lap = of('snd-lap');
      expect(lap.length).toBe(1);
      expect(lap[0]![0]! >= 0 && lap[0]![0]! <= 0.5 && lap[0]![1] === -0.5, JSON.stringify(lap)).toBe(true);
      // Standing where it is, the chosen loops stay: no stop, no second play.
      const commands = g.audio.length;
      await g.steps(120);
      expect(g.audio.slice(commands).filter((c) => (c.op === 'play' || c.op === 'stop') && c.handle < 0)).toEqual([]);
    } finally {
      g.dispose();
    }
  });
});
