/**
 * A running game with fluids for tests: a real runtime (instantiateRuntime) with the 3D character controller on the
 * engine's physics backend (Rapier through physics-rapier's port), a world of region files on disk streamed by
 * `worker_threads` workers, and a script reading `ctx.water`. The world: flat ground with its top at 0 m, a lake
 * 12 m × 12 m east of the origin (its surface at −0.5 m, its bed at −5 m, its banks 0.5 m over the water), a river
 * channel west of it (surface −0.5 m, bed −2 m) with a flow guide along +x, and a pool on a raised block north-west of
 * the river whose rim pours 4 m down to the ground.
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
} from '@thirdlight/runtime';
import { chunkGrid, createWorldStore, SHAPE_FULL, VOXEL_ROLE, WorkerPool, type PaletteStore } from '@thirdlight/voxel';
import { afterAll, beforeAll, expect } from 'vitest';
import { RegionSet } from './regions';
import { putVoxel } from './scenes';
import { bundleWorker, DiskRegions, nodePoolWorker, REPO, TEST_WORLD_ID } from './stream-node';
import { MAT } from './world-kit';

export type Any = any;
const grid = chunkGrid(32);
const C = VOXEL_ROLE;
export const HZ = 60;
const DT = 1 / HZ;
export const T = (position: number[]) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
export const SETTINGS = { gravity_y: -20, run_speed: 4, jump_velocity: 8, max_fall_speed: -20, max_slope_climb_deg: 45, min_slope_slide_deg: 30 };
/** The default capsule (1.8 m) standing on ground at 0 m. */
export const STAND_Y = 0.91;
export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
export const CALM = { direction: [1, 0], strength: 0, gust: 0, gustFrequency: 0.3, turbulence: 0 };
export const GALE = { direction: [1, 0], strength: 1, gust: 0, gustFrequency: 0.3, turbulence: 0 };
export const MATERIALS = [
  { materialId: 'rock', name: 'Rock', shader: 'standard', voxel: { id: MAT.rock, use: 'terrain' } },
  // Waves 0.3 m high in a full wind: what the scene's wind turns on and off.
  // Its ambient sound set (asset ids only: nothing is decoded in a simulation).
  { materialId: 'water', name: 'Water', shader: 'standard', voxel: { id: MAT.water, use: 'liquid', fluid: { waves: { amplitude: 0.3 }, sound: { still: 'snd-lap', flowing: 'snd-stream', falling: 'snd-fall' } } }, physical: { density: 1000 } },
];

/** The world's region files, and the worker that streams them. */
interface Files {
  readonly dir: string;
  readonly worker: string;
}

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

function artifact(behaviorId: string, step: (ctx: Any) => void): BehaviorArtifact {
  return { behaviorId, sourceDigest: 'a'.repeat(64), manifestDigest: 'b'.repeat(64), outputDigest: 'c'.repeat(64), ownedTransforms: [], requiredModules: [], enginePins: [], namespace: { default: { instantiate: () => ({}), step: (_s: unknown, ctx: never) => step(ctx), dispose: () => {} } } };
}

export interface StepLog {
  readonly step: number;
  readonly p: readonly number[];
  readonly swimming: boolean;
}

export interface Game {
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

/** A game on the fluid world: the player at `start` with `controller`, pushed by `input(step)` ([move x, move y], jump held), other objects (`extra`) and project settings besides `SETTINGS` (`more`). */
async function game(files: Files, start: readonly number[], controller: Record<string, unknown>, input: (step: number) => { x: number; y: number; jump?: boolean } = () => ({ x: 0, y: 0 }), extra: readonly Any[] = [], more: Readonly<Record<string, number>> = {}): Promise<Game> {
  const settings = { ...SETTINGS, ...more };
  const entities = [
    { id: 'world', components: { transform: T([0, 0, 0]), voxelWorld: { world: 'w', ring: { loadRadius: 32, loadHeight: 32 }, collision: { radius: 16, height: 16 } } } },
    { id: 'player', components: { transform: T([...start]), controller, behavior: { behaviorId: 'probe', values: {} } } },
    { id: 'river-guide', components: { transform: T([0, 0, 0]), spline: { points: [{ at: [-22, -0.5, 0] }, { at: [-2, -0.5, 0] }], width: 4, flow: { speed: 2, falloff: 1 } } } },
    ...extra,
  ];
  const physics = physics3DConfigOf(entities, settings);
  const r = await createPhysicsPort3D(physics as never);
  if (!r.ok) throw new Error(r.error.message);
  const wind = { value: CALM as unknown };
  const pools: WorkerPool[] = [];
  const disks: DiskRegions[] = [];
  const ports: VoxelWorldPorts = {
    materials: MATERIALS as never,
    sceneWind: () => wind.value as never,
    open: async (): Promise<VoxelWorldConnection> => {
      const disk = new DiskRegions(files.dir);
      disks.push(disk);
      const pool = new WorkerPool({ size: 2, create: () => nodePoolWorker(files.worker), timeoutMs: 30_000, maxQueued: 256 });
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
    saveSchema: { version: 1, slots: 1, sections: ['components'] },
  };
  const frame = (i: number): ActionFrame => {
    const f = input(i);
    return { stepIndex: i, actions: { move: { v: f.x, x: f.x, y: f.y, p: 'none' }, ...(f.jump === true ? { jump: { v: 1, p: 'held' } } : {}) } } as never;
  };
  const res = instantiateRuntime({ snapshot, registry, modules: [spec.id, character3DSpec.id], actions: { sample: frame }, physics: r.port, settings, clock: () => now.t, driver: { kind: 'manual' }, voxels: ports } as never);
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

export type StartGame = (start: readonly number[], controller: Record<string, unknown>, input?: (step: number) => { x: number; y: number; jump?: boolean }, extra?: readonly Any[], more?: Readonly<Record<string, number>>) => Promise<Game>;

/** The world's files for the tests of one file, made before them and removed after; answers how a game on it starts. */
export function fluidGames(name: string): StartGame {
  let files: Files = { dir: '', worker: '' };
  beforeAll(async () => {
    const base = join(REPO, 'dist', 'voxel-bench');
    mkdirSync(base, { recursive: true });
    files = { dir: mkdtempSync(join(base, `${name}-`)), worker: await bundleWorker('stream-worker-node', join(base, `${name}-worker-${process.pid}.mjs`)) };
    const set = new RegionSet(fluidWorld(), 'stacked', 512, TEST_WORLD_ID);
    for (const [file, bytes] of set.allFiles()) writeFileSync(join(files.dir, file), bytes);
  }, 120_000);
  afterAll(() => {
    rmSync(files.dir, { recursive: true, force: true });
    rmSync(files.worker, { force: true });
  });
  return (...how) => game(files, ...how);
}
