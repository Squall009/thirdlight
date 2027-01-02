/**
 * The effect player — plays the project's visual effects in a
 * three.js scene (Play, exported games, the Scene view's edit-mode preview).
 *
 * Executors (one graph semantics, two executors):
 * - `webgpu` (the renderer draws on WebGPU): TSL compute passes over storage
 *   buffers (`effects-gpu.ts`), instanced draws from the buffers, GPU
 *   back-to-front sort for alpha blending. Caps: `EFFECT_CAPS.webgpu`.
 * - `cpu` (the WebGL 2 backend, and on WebGPU the effects the GPU executor
 *   does not run — events between systems): the reference evaluator of
 *   `@thirdlight/effects` over typed arrays, drawn instanced (CPU
 *   back-to-front sort). Lower caps: `EFFECT_CAPS.cpu`.
 *
 * On WebGPU an effect's systems whose particles are used on the CPU (lights,
 * ribbons/trails, mesh-surface shapes) are simulated on the CPU beside its
 * GPU systems, in the same step (`cpuSystemReason`), at the CPU caps; the
 * diagnostics list each system's executor.
 *
 * Plays come from `effect` components (play on start; restart/stop on
 * signals), scripts (`ctx.effects.play/stop`) and gameplay hooks — the last
 * two arrive as the runtime's presentation requests. Effects are visual
 * only: nothing here is read by the game simulation.
 *
 * Pooling: a finished one-shot play keeps its executor and draw objects in a
 * per-effect pool (up to `POOL_PER_EFFECT`) and the next play of that effect
 * restarts it (no new buffers, no pipeline compile).
 */
import * as THREE from 'three/webgpu';

import { pageFlagOn } from '@thirdlight/shared';
import { compileEffect, EffectInstance, type CompiledNode, type EffectMesh, type EffectMover, type EffectOrigin, type EffectProgram, type StepInput, type SystemState } from '@thirdlight/effects';

import { CpuParticleSource, createOutputRenderer, emitsLight, GpuParticleSource, LightPool, outputSorted, placeEffectDraws, type DrawContext, type FrameInfo, type OutputRenderer } from './effects-draw';
import { cpuSystemReasons, GPU_SORT_LIMIT, gpuUnsupportedReason } from './effects-gpu';
import { EffectsAhead } from './effects-ahead';
import { GpuEffectBatches, GpuEffectExecutor } from './effects-gpu-batch';
import { EFFECTS_JOINT_URL_PARAM } from './effects-gpu-joint';
import { moversNear } from './effects-movers';
import { EffectPassBuilds } from './effects-passes';
import { EffectShapes } from './effects-share';
import { EffectStartBudget } from './effects-start-budget';
import { EffectViews } from './effects-views';
import { toSeenPlace } from './held-sight';
import { decodeTexture } from './material-library';
import { applyVertexColorMode, isDrawnPart, type VertexColorMode } from './pieces';
import { pageSearch } from './renderer-factory';
import { SHARED_SORT_URL_PARAM } from './sort-together';
import type { GlbLoaderPort } from './visual';

/** An effect definition (the manifest's `content.effects[]` rows; project-model `EffectDef`). */
export type EffectDefLike = import('@thirdlight/effects').EffectInstance['effect'];

/** The `effect` component (project-model `EffectComponent`). */
export interface EffectComponentLike {
  readonly effectId: string;
  readonly playOnStart?: boolean;
  readonly params?: Readonly<Record<string, number | readonly number[] | string>>;
  readonly signal?: string;
  readonly stopSignal?: string;
}

/** A presentation request (the runtime's `EffectRequest`). */
export interface EffectRequestLike {
  readonly op: 'play' | 'stop' | 'set';
  readonly effectId: string;
  readonly handle: number;
  readonly entityId: string | null;
  readonly position: readonly number[];
  readonly params: Readonly<Record<string, number | readonly number[] | string>> | null;
  readonly source: string;
  /** A fluid effect's kind and strength (the runtime's fluid effects only). */
  readonly fluid?: { readonly kind: string; readonly strength: number };
}

/**
 * Engine limits per executor (documented in docs/manual/features/effects.md): particles
 * per system (a system's `maxParticles` is capped to it), particles
 * allocated over every playing effect (a play past it is refused), playing
 * effects at once.
 */
export interface EffectCaps {
  readonly particlesPerSystem: number;
  readonly particlesTotal: number;
  readonly instances: number;
}
export const EFFECT_CAPS: { readonly webgpu: EffectCaps; readonly cpu: EffectCaps } = {
  webgpu: { particlesPerSystem: 262_144, particlesTotal: 1_048_576, instances: 64 },
  /** The CPU fallback: typed-array simulation on the main thread. */
  cpu: { particlesPerSystem: 4_096, particlesTotal: 16_384, instances: 64 },
};
/**
 * `scene.userData[EFFECTS_CPU_KEY]`: the main-thread time of the effects'
 * update (steps, CPU simulation, draw preparation), a running mean in ms per
 * frame, and `gpuPlays`, the plays the GPU executor ran in the last frame —
 * for tools reading the scene (the perf harness).
 */
export const EFFECTS_CPU_KEY = 'tlEffectsCpu';
/** Weight of the newest frame in that running mean (about the last 60 frames). */
const CPU_MEAN_WEIGHT = 1 / 60;

/** Finished plays kept per effect for reuse. */
export const POOL_PER_EFFECT = 4;

/** The longest simulation step (s): a slower frame is split into up to MAX_SUBSTEPS steps (then time slows). */
const MAX_STEP = 1 / 30;
const MAX_SUBSTEPS = 4;

/**
 * A play in no picture goes on in one step for the frames of as many, as long as that is no longer than a step may be:
 * its particles are where they are nobody's business until it comes into view, when it takes the step it is owed at
 * once. Each has its own turn, so the frames share the work.
 */
const UNSEEN_TURNS = 4;

export interface EffectsDiagnostics {
  /** The executor for this backend: `webgpu` on WebGPU, `cpu` on WebGL 2 (null: no renderer yet). */
  executor: 'webgpu' | 'cpu' | null;
  caps: { particlesPerSystem: number; particlesTotal: number; instances: number; sortLimit: number | null };
  /** Effects playing now, and their living particles (GPU counts are read back every half second). */
  playing: number;
  particles: number;
  /** Plays refused at a cap, and requests naming no effect of the game. */
  refused: number;
  unknownEffects: string[];
  /** Up to 16 playing effects: which executor runs each, and why an effect runs on the CPU on WebGPU. */
  instances: { effectId: string; executor: 'webgpu' | 'cpu'; particles: number; reason?: string; systems: EffectSystemExecutor[] }[];
  /** Compile problems (errors and warnings) of the played effects, up to 16. */
  problems: string[];
  /** Point lights in use of the shared pool. */
  lights: number;
  /** Point-light slots the pool holds (0 until an effect of the game emits light; it grows with the lights asked for, never a cap). */
  lightPool: number;
  /** Starts waiting for the build budget (`EFFECT_PLAY_BUILDS_PER_FRAME`), and the GPU batches of passes held. */
  waiting: number;
  batches: number;
}

/** Which executor simulates one system of a playing effect, and why the CPU when its effect runs on the GPU. */
export interface EffectSystemExecutor {
  systemId: string;
  executor: 'webgpu' | 'cpu';
  reason?: string;
}

export interface EffectsPlayerOptions {
  scene: THREE.Scene;
  defs: readonly EffectDefLike[];
  /** The global wind (the Wind block); absent: the engine default. */
  wind?: { direction: readonly number[]; strength: number; gust: number; gustFrequency: number; turbulence: number } | null;
  loadTexture(assetId: string): Promise<THREE.Texture | null>;
  /** A model asset's scene (mesh particles, mesh-surface shapes); absent: those draw nothing. */
  loadModel?(assetId: string): Promise<THREE.Object3D | null>;
  /** A project material's compiled material (shading `material`). */
  projectMaterial?(materialId: string): THREE.Material | null;
  /** Build these draws' programs in the background, none of them drawn meanwhile (a play made ahead). */
  warmDraws?(draws: readonly THREE.Mesh[]): void;
  /** The Scene view's preview: an attached component play that finished starts again (after `replayDelay` s). */
  replayFinished?: boolean;
}

export interface EffectsPlayer {
  /** The renderer the effects draw with (after it is ready; again after a backend change). */
  setRenderer(renderer: THREE.WebGPURenderer, api: 'webgpu' | 'webgl2'): void;
  setDefs(defs: readonly EffectDefLike[]): void;
  /** An entity's `effect` component: plays from `object` (following it); `play` false: waits for a signal or a script. */
  attach(entityId: string, object: THREE.Object3D, component: EffectComponentLike, play: boolean): void;
  detach(entityId: string): void;
  /**
   * An effect the scene names (an `effect` component that waits, a script's
   * property value) has its play made ahead on WebGPU: its compute passes
   * dispatched once over an empty slot, so their pipelines are built while
   * the scene loads, not in the frame the effect first shows; the play waits
   * in the pool for that first show. Nothing on WebGL 2 (CPU plays build
   * nothing ahead).
   */
  warm(effectId: string, params: Readonly<Record<string, number | readonly number[] | string>> | null): void;
  /**
   * Make the next effect no play was made of ahead (`warm`, with no parameters of its own), on WebGPU: false when
   * every one is. A script plays an effect by its id, which nothing in a scene names. Costs its frame a build of the
   * effect's passes, so the caller picks a quiet one.
   */
  prepareNext(): boolean;
  /** How many of the project's effects were made ahead (or could not be), of how many (none on WebGL 2). */
  prepared(): { readonly done: number; readonly total: number };
  /** Stop spawning on an attached entity while it is hidden (collected, defeated); resume when it shows again. */
  setAttachedActive(entityId: string, active: boolean): void;
  /** A runtime presentation request (`objectOf`: an entity's object, for plays on an entity). */
  request(req: EffectRequestLike, objectOf: (entityId: string) => THREE.Object3D | undefined): void;
  /**
   * Step every playing effect by the frame's seconds and prepare its draw (before the scene renders), once for the
   * pictures of these cameras. `movers`: what moves about the scene, asked for only when a play has particles that keep
   * away from it.
   */
  update(frameSeconds: number, cameras: readonly THREE.Camera[], worldTime?: number, movers?: () => readonly EffectMover[]): void;
  /**
   * One of those pictures is drawn next: particles that blend order-dependently are brought into the order this camera
   * sees them in, those of the plays it sees (of one picture alone `update` has done it).
   */
  enter(camera: THREE.Camera): void;
  /**
   * Hidden (a GPU measurement): nothing is stepped, dispatched or drawn; shown
   * again, every play goes on from where it stood.
   */
  setShown(on: boolean): void;
  /**
   * The first picture is still to come and waits for the plays in it (`building`): `update` starts all of them and has
   * what they lack built side by side, for them to go on once it is there, instead of by their first steps. Said before
   * each `update`.
   */
  opening: boolean;
  /** Something that plays waits for its passes' programs. */
  readonly building: boolean;
  /** Whether something plays (the caller keeps drawing frames while true). */
  readonly active: boolean;
  diagnostics(): EffectsDiagnostics;
  dispose(): void;
}

interface Playing extends EffectPlayParts {
  effectId: string;
  def: EffectDefLike;
  /** Followed object (attached plays) and the offset from it, or a fixed world position. */
  object: THREE.Object3D | null;
  offset: THREE.Vector3;
  position: THREE.Vector3;
  /** Where it stood when it was last asked (the same object while it stands). */
  at: EffectOrigin | null;
  handle: number;
  entityId: string | null;
  /** An entity's own component play (kept while the entity exists; restarted by its signal). */
  component: boolean;
  /** The overrides it was built or last changed with, and their key (a pooled play is reused for the same key). */
  overrides: Readonly<Record<string, number | readonly number[] | string>> | null;
  params: string;
  /** GPU: living particles as last read back, and whether a read is in flight. */
  gpuLiving: number;
  gpuReading: boolean;
  gpuReadAt: number;
  finished: boolean;
  /** Waiting for model assets its graphs need (mesh shapes). */
  pending: boolean;
  /** Its passes' programs are being built (effects-passes.ts): it starts when they are there. */
  building: boolean;
  hidden: boolean;
  /** Seconds since its last step (0 while it steps in every frame). */
  owed: number;
  /** Its draws were prepared to be seen the last time (true at first: it takes a step at once, and is hidden where no picture sees it). */
  drawn: boolean;
  /** Which of {@link UNSEEN_TURNS} frames is its own while no picture sees it. */
  readonly turn: number;
  /** Disposed: nothing more is built for it. */
  gone?: true;
}

function paramsKey(p: Readonly<Record<string, unknown>> | null | undefined): string {
  return p === null || p === undefined ? '' : JSON.stringify(Object.keys(p).sort().map((k) => [k, p[k]]));
}

/** Where particles in no order are seen from (and those of a play made ahead: its slot is empty). */
const NOWHERE = new THREE.Vector3();

function meshesOf(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  root.traverse((o) => void ((o as THREE.Mesh).isMesh === true && out.push(o as THREE.Mesh)));
  return out;
}

/** A new play's GPU read-back state: no particles read yet, no read in flight. */
const NOT_READ = { gpuLiving: 0, gpuReading: false, gpuReadAt: 0 } as const;

/** Ask the GPU, twice a second (`clock`: the played seconds), how many particles of a play live: a one-shot that spawns no more ends with the last of them. */
function countLiving(rec: Playing, renderer: THREE.WebGPURenderer, clock: number): void {
  const { gpu } = rec;
  if (gpu === null || rec.gpuReading || clock - rec.gpuReadAt < 0.5) return;
  const over = !gpu.spawning;
  rec.gpuReading = true;
  rec.gpuReadAt = clock;
  const read = (n: number | null): void => {
    rec.gpuReading = false;
    if (n === null) return;
    rec.gpuLiving = n;
    if (over && n === 0 && !gpu.spawning) rec.finished = true;
  };
  void gpu.living(renderer).then(read, () => read(null));
}

type ParamValues = Readonly<Record<string, number | readonly number[] | string>>;

/** A script's play changed (`ctx.effects.setParams`): the values merged over what it plays with, before it begins as after. */
function retunePlays(req: EffectRequestLike, playing: readonly Playing[], waiting: EffectStartBudget<Playing, ParamValues | null>): void {
  const merged = (o: ParamValues | null): ParamValues => Object.freeze({ ...(o ?? {}), ...(req.params ?? {}) });
  waiting.retune((w) => !w.component && w.handle === req.handle, merged);
  for (const rec of playing) {
    if (rec.component || rec.handle !== req.handle) continue;
    rec.overrides = merged(rec.overrides);
    // A pooled play is matched by this key: it now plays with the merged values.
    rec.params = paramsKey(rec.overrides);
    rec.cpu?.setParameters(req.params ?? {});
    rec.gpu?.setParameters(req.params ?? {});
  }
}

/** Each model an effect asks for, read once: `meshes` holds what a read one gives a shape to sample (null: nothing). */
function modelReads(read: (assetId: string) => Promise<THREE.Object3D | null>): { load(assetId: string): Promise<THREE.Object3D | null>; meshes: ReadonlyMap<string, EffectMesh | null> } {
  const models = new Map<string, Promise<THREE.Object3D | null>>();
  const meshes = new Map<string, EffectMesh | null>();
  const load = (assetId: string): Promise<THREE.Object3D | null> => {
    let p = models.get(assetId);
    if (p === undefined) {
      p = read(assetId).catch(() => null);
      models.set(assetId, p);
      void p.then((root) => meshes.set(assetId, root !== null ? effectMeshOf(root) : null));
    }
    return p;
  };
  return { load, meshes };
}

/** The models an effect's graphs sample on the CPU (mesh-surface shapes). */
function shapeModels(def: EffectDefLike): string[] {
  const out = new Set<string>();
  for (const s of def.systems) for (const n of s.graph.nodes) if (n.type === 'init.position.mesh') {
    const m = (n as { data?: Record<string, unknown> }).data?.['model'];
    if (typeof m === 'string' && m !== '') out.add(m);
  }
  return [...out];
}

const pos = new THREE.Vector3();
const quat = new THREE.Quaternion();
const scl = new THREE.Vector3();
const reach = new THREE.Vector3();

/**
 * Where a play stands now (its object's pose and offset, or its fixed position), also written into `out`. One that
 * stands where it stood is answered with the very origin given before: most of a scene's plays stand still, and each is
 * asked in every picture.
 */
function originOf(rec: Pick<Playing, 'object' | 'offset' | 'position' | 'at'>, out: THREE.Matrix4): EffectOrigin {
  quat.identity();
  scl.set(1, 1, 1);
  if (rec.object !== null) {
    rec.object.updateWorldMatrix(true, false);
    rec.object.matrixWorld.decompose(pos, quat, scl);
    toSeenPlace(rec.object, pos.add(reach.copy(rec.offset).multiply(scl).applyQuaternion(quat)));
  } else {
    pos.copy(rec.position);
  }
  out.compose(pos, quat, scl);
  const was = rec.at;
  if (was !== null && standsAt(was)) return was;
  return (rec.at = { position: [pos.x, pos.y, pos.z], rotation: [quat.x, quat.y, quat.z, quat.w], scale: [scl.x, scl.y, scl.z] });
}

/** Whether an origin is the place just worked out. */
function standsAt({ position: p, rotation: q, scale: s }: EffectOrigin): boolean {
  return p[0] === pos.x && p[1] === pos.y && p[2] === pos.z && q[0] === quat.x && q[1] === quat.y && q[2] === quat.z && q[3] === quat.w && s[0] === scl.x && s[1] === scl.y && s[2] === scl.z;
}

/** An effect's bounds (authored in effect space, round its origin) in the world, written into `out`. */
function boundsAt(def: EffectDefLike, origin: THREE.Matrix4, out: THREE.Box3): THREE.Box3 {
  const { center: c, size: s } = def.bounds;
  return out.setFromCenterAndSize(pos.set(c[0], c[1], c[2]), reach.set(s[0], s[1], s[2])).applyMatrix4(origin);
}

let nextTurn = 0;

/** A play as it is made: of no object yet, placed at the origin. */
const playOf = (def: EffectDefLike, params: Playing['overrides'], parts: EffectPlayParts, pending: boolean): Playing => ({
  ...parts,
  effectId: def.effectId,
  def,
  object: null,
  offset: new THREE.Vector3(),
  position: new THREE.Vector3(),
  at: null,
  handle: 0,
  entityId: null,
  component: false,
  overrides: params,
  params: paramsKey(params),
  ...NOT_READ,
  finished: false,
  pending,
  building: false,
  hidden: false,
  owed: 0,
  drawn: true,
  turn: (nextTurn = (nextTurn + 1) % UNSEEN_TURNS),
});

const NO_STEPS = { steps: 0, dt: 0 };
const stepOut = { steps: 0, dt: 0 };

interface ReadyPlay {
  rec: Playing;
  input: { origin: EffectOrigin | undefined; worldTime: number | undefined; movers: readonly EffectMover[] | undefined };
  matrix: THREE.Matrix4;
  seen: number;
  steps: number;
  dt: number;
}

/** Store a ready play entry in `readyPool[index]`, reusing the slot and its `input` object. */
function writeReadyEntry(
  readyPool: ReadyPlay[],
  index: number,
  rec: Playing,
  origin: EffectOrigin,
  matrix: THREE.Matrix4,
  seen: number,
  steps: number,
  dt: number,
  movers: readonly EffectMover[] | undefined,
): void {
  let entry = readyPool[index];
  if (entry === undefined) {
    entry = { rec, input: { origin, worldTime: undefined, movers }, matrix, seen, steps, dt };
    readyPool.push(entry);
    return;
  }
  entry.rec = rec;
  entry.input.origin = origin;
  entry.input.worldTime = undefined;
  entry.input.movers = movers;
  entry.matrix = matrix;
  entry.seen = seen;
  entry.steps = steps;
  entry.dt = dt;
}

/** Run all queued substeps across `readyPool[0..readyCount)`, flushing GPU batches after each substep. */
function runReadySubsteps(
  readyPool: readonly ReadyPlay[],
  readyCount: number,
  most: number,
  worldTime: number | undefined,
  renderer: THREE.WebGPURenderer,
  batches: GpuEffectBatches,
): void {
  for (let k = 0; k < most; k++) {
    for (let i = 0; i < readyCount; i += 1) {
      const { rec, input, steps, dt } = readyPool[i]!;
      if (k >= steps) continue;
      if (worldTime !== undefined) input.worldTime = worldTime - dt * (steps - k - 1);
      if (rec.cpu !== null) rec.cpu.step(dt, input as StepInput);
      else if (rec.gpu !== null) rec.gpu.step(renderer, dt, input as StepInput);
    }
    batches.flushStep(renderer);
  }
}

/** The steps `rec` takes in a frame of `dtAll` seconds that `seen` of the pictures show it in, and how long each is; it owes what it does not take. `turns`: whose turn it is ({@link UNSEEN_TURNS}). */
function stepsOf(rec: Playing, dtAll: number, seen: number, turns: number): { readonly steps: number; readonly dt: number } {
  rec.owed += dtAll;
  const waits = seen === 0 && !rec.drawn && rec.turn !== turns && rec.owed + dtAll <= MAX_STEP + 1e-9;
  if (waits || rec.owed <= 0) return NO_STEPS;
  const steps = Math.max(1, Math.ceil(rec.owed / MAX_STEP - 1e-9));
  stepOut.steps = steps;
  stepOut.dt = rec.owed / steps;
  rec.owed = 0;
  return stepOut;
}

export function createEffectsPlayer(options: EffectsPlayerOptions): EffectsPlayer {
  const scene = options.scene;
  let defs = new Map(options.defs.map((d) => [d.effectId, d]));
  let [renderer, shown]: [THREE.WebGPURenderer | null, boolean] = [null, true];
  let api: 'webgpu' | 'webgl2' | null = null;
  const playing: Playing[] = [];
  const pool = new Map<string, Playing[]>();
  /** The GPU plays' shared passes on the current renderer. */
  const joined = pageFlagOn(pageSearch(), EFFECTS_JOINT_URL_PARAM);
  const sortTogether = new URLSearchParams(pageSearch()).get(SHARED_SORT_URL_PARAM) === 'on';
  let batches = new GpuEffectBatches();
  const attached = new Map<string, { object: THREE.Object3D; component: EffectComponentLike; play: Playing | null }>();
  const lights = new LightPool(scene);
  /** Starts past this frame's build budget, in the order asked: each starts its play when its turn comes. */
  const waiting = new EffectStartBudget<Playing, Readonly<Record<string, number | readonly number[] | string>> | null>();
  // Before the first frame: a light added mid-play would recompile every lit material.
  if (options.defs.some(emitsLight)) lights.reserve(options.defs);
  let refused = 0;
  const unknown = new Set<string>();
  const problems = new Set<string>();
  let clock = 0;
  /** Whose turn it is among the plays that no picture sees. */
  let turns = 0;
  /** `meshes`: what the models read so far give to sample. */
  const { load: loadModel, meshes } = modelReads((id) => options.loadModel?.(id) ?? Promise.resolve(null));
  /** The effects asked to be made ahead (by id and parameters), made again on a new renderer. */
  const warmWanted = new Map<string, { effectId: string; params: Readonly<Record<string, number | readonly number[] | string>> | null }>();
  const ahead = new EffectsAhead();
  const passBuilds = new EffectPassBuilds();

  /** The nodes (and programs) every play's draws share. */
  const shapes = new EffectShapes();
  const drawContext = (): DrawContext => ({
    webgpu: api === 'webgpu',
    loadTexture: options.loadTexture,
    loadModel,
    projectMaterial: (id) => options.projectMaterial?.(id) ?? null,
    lights,
    shapes,
  });
  const caps = (): EffectCaps => (api === 'webgpu' ? EFFECT_CAPS.webgpu : EFFECT_CAPS.cpu);

  function allocated(): number {
    return playing.reduce((a, p) => a + p.capacity, 0);
  }

  function create(def: EffectDefLike, params: Readonly<Record<string, number | readonly number[] | string>> | null, ahead = false): Playing | null {
    if (renderer === null || api === null) return null;
    const choice = chooseEffectExecutor(def, api);
    for (const d of choice.program.diagnostics) if (d.severity !== 'info') problems.add(`${def.effectId}/${d.systemId}: ${d.message}`.slice(0, 200));
    if (playing.length >= caps().instances || allocated() + choice.capacity > caps().particlesTotal) {
      refused += 1;
      return null;
    }
    // Mesh-surface shapes are sampled on the CPU on either executor.
    const needs = shapeModels(def);
    for (const m of needs) void loadModel(m);
    const pending = needs.some((m) => !meshes.has(m));
    const parts = buildEffectPlay(def, params, choice, drawContext(), { ...(options.wind ? { wind: options.wind } : {}), mesh: (id) => meshes.get(id) ?? null, batches });
    const rec = playOf(def, params, parts, pending);
    passBuilds.begin(rec, renderer, ahead);
    return rec;
  }

  /** A play of an effect (from the pool when a finished one with the same parameters waits there). */
  function start(effectId: string, params: Readonly<Record<string, number | readonly number[] | string>> | null): Playing | null {
    const def = defs.get(effectId);
    if (def === undefined) {
      if (unknown.size < 16) unknown.add(effectId);
      return null;
    }
    const key = paramsKey(params);
    const free = pool.get(effectId);
    const i = free?.findIndex((r) => r.params === key && r.executor === (api === 'webgpu' && r.gpu !== null ? 'webgpu' : r.executor)) ?? -1;
    let rec: Playing | null = null;
    if (free !== undefined && i >= 0) {
      rec = free.splice(i, 1)[0]!;
      if (playing.length >= caps().instances || allocated() + rec.capacity > caps().particlesTotal) {
        free.push(rec);
        refused += 1;
        return null;
      }
      restart(rec);
    } else {
      rec = create(def, params);
      if (rec !== null) waiting.counted();
    }
    if (rec === null) return null;
    playing.push(rec);
    scene.add(Object.assign(rec.group, { visible: shown }));
    return rec;
  }

  /** Whether a finished play of `effectId` with these parameters waits in the pool (its start builds nothing). */
  const pooled = (effectId: string, params: Readonly<Record<string, number | readonly number[] | string>> | null): boolean => pool.get(effectId)?.some((r) => r.params === paramsKey(params)) ?? false;

  /** Start a play now, or queue it behind the build budget (`begin` gets the play once it starts). */
  function startOrWait(effectId: string, params: Readonly<Record<string, number | readonly number[] | string>> | null, who: { entityId: string | null; handle: number; component: boolean }, begin: (p: Playing) => void): void {
    if (!defs.has(effectId)) start(effectId, params);
    else waiting.startOrWait({ effectId, params, ...who, begin }, pooled(effectId, params), () => start(effectId, params));
  }

  function restart(rec: Playing): void {
    rec.cpu?.restart();
    rec.gpu?.restart();
    rec.finished = false;
    rec.gpuLiving = 0;
    rec.gpuReadAt = clock;
    rec.owed = 0;
    rec.drawn = true;
  }

  function stopSpawning(rec: Playing): void {
    rec.cpu?.stop();
    rec.gpu?.planner.stop();
  }

  function release(rec: Playing, keep: boolean): void {
    const i = playing.indexOf(rec);
    if (i >= 0) playing.splice(i, 1);
    rec.group.removeFromParent();
    const list = pool.get(rec.effectId) ?? [];
    if (keep && !rec.component && list.length < POOL_PER_EFFECT && defs.get(rec.effectId) === rec.def) {
      rec.object = null;
      rec.entityId = null;
      rec.handle = 0;
      list.push(rec);
      pool.set(rec.effectId, list);
      return;
    }
    destroy(rec);
  }

  const destroy = (rec: Playing): void => {
    rec.gone = true;
    disposeEffectPlay(rec, renderer);
  };

  /** Make a play of an effect ahead and leave it in the pool (see `warm`); false when there is nothing to make. */
  function warmNow(effectId: string, params: Readonly<Record<string, number | readonly number[] | string>> | null): boolean {
    if (renderer === null || api !== 'webgpu') return false;
    const def = defs.get(effectId);
    if (def === undefined) return false;
    const key = paramsKey(params);
    const list = pool.get(effectId) ?? [];
    if (list.some((r) => r.params === key) || playing.some((r) => r.effectId === effectId && r.params === key) || list.length >= POOL_PER_EFFECT) return false;
    const rec = create(def, params, true);
    if (rec === null) return false;
    if (rec.gpu === null && options.warmDraws === undefined) {
      destroy(rec);
      return false;
    }
    if (rec.gpu !== null && !rec.building) {
      // Every pass once (the step's, then the sort), another play's builds being all there.
      rec.gpu.resetNow(renderer);
      rec.gpu.sort(renderer, NOWHERE);
      batches.flushDraw(renderer, NOWHERE);
    }
    options.warmDraws?.(meshesOf(rec.group));
    rec.finished = true;
    list.push(rec);
    pool.set(effectId, list);
    return true;
  }

  const box = new THREE.Box3();
  /** This frame's pictures. */
  const views = new EffectViews();
  /** Each ready play's origin this frame (reused across frames). */
  const originMatrices: THREE.Matrix4[] = [];
  /** The plays in sight of a picture this frame whose particles each picture has in an order of its own, with the pictures that see them (one picture alone: none). */
  const ordered: { rec: Playing; matrix: THREE.Matrix4; seen: number }[] = [];
  /** Ready play entries reused across frames. */
  const readyPool: ReadyPlay[] = [];

  const cpuStat = { ms: 0, gpuPlays: 0 };
  scene.userData[EFFECTS_CPU_KEY] = cpuStat;
  /** The time of the last frame's `enter`s, counted with the next update's (ms). */
  let entersMs = 0;

  function update(frameSeconds: number, cameras: readonly THREE.Camera[], worldTime?: number, movers?: () => readonly EffectMover[]): void {
    if (renderer === null || !shown) return;
    const started = performance.now();
    try {
      views.look(cameras, renderer.coordinateSystem);
      updatePlays(frameSeconds, worldTime, movers);
    } finally {
      cpuStat.ms += (performance.now() - started + entersMs - cpuStat.ms) * CPU_MEAN_WEIGHT;
      entersMs = 0;
    }
  }

  function enter(camera: THREE.Camera): void {
    if (renderer === null || !shown || ordered.length === 0) return;
    const started = performance.now();
    const view = views.of(camera);
    if (view === undefined) return;
    for (const { rec, matrix, seen } of ordered) if ((seen & view.bit) !== 0 && rec.group.parent !== null) orderEffectPlay(rec, renderer, matrix, view.eye);
    batches.flushDraw(renderer, view.eye);
    entersMs += performance.now() - started;
  }

  function updatePlays(frameSeconds: number, worldTime?: number, movers?: () => readonly EffectMover[]): void {
    if (renderer === null) return;
    waiting.startWaiting((w) => pooled(w.effectId, w.params), (w) => start(w.effectId, w.params));
    // The next frame's budget counts from here (its requests arrive before its update).
    waiting.frameEnd();
    const dtAll = Math.max(0, Math.min(frameSeconds, MAX_STEP * MAX_SUBSTEPS));
    clock += dtAll;
    ordered.length = 0;
    lights.begin();
    let gpuPlays = 0;
    for (let i = 0, len = playing.length; i < len; i += 1) if (playing[i]!.gpu !== null) gpuPlays += 1;
    cpuStat.gpuPlays = gpuPlays;
    turns = (turns + 1) % UNSEEN_TURNS;
    let readyCount = 0;
    let most = 0;
    for (let i = 0, len = playing.length; i < len; i += 1) {
      const rec = playing[i]!;
      if (rec.pending) {
        rec.pending = shapeModels(rec.def).some((m) => !meshes.has(m));
        if (rec.pending) continue;
      }
      if (passBuilds.holds(rec, renderer)) continue;
      const matrix = (originMatrices[readyCount] ??= new THREE.Matrix4());
      const origin = originOf(rec, matrix);
      const seen = rec.hidden ? 0 : views.seeing(boundsAt(rec.def, matrix, box));
      const { steps, dt } = stepsOf(rec, dtAll, seen, turns);
      if (steps > most) most = steps;
      const nearMovers = steps > 0 && rec.flees && movers !== undefined ? moversNear(movers(), box, views.eyes) : undefined;
      writeReadyEntry(readyPool, readyCount, rec, origin, matrix, seen, steps, dt, nearMovers);
      readyCount += 1;
    }
    // Plays take their substeps together: each substep's GPU work for all of them is one dispatch (the batches).
    runReadySubsteps(readyPool, readyCount, most, worldTime, renderer, batches);
    for (let i = 0; i < readyCount; i += 1) {
      const { rec, matrix, seen } = readyPool[i]!;
      if (seen !== 0) placeEffectDraws(rec.group, boundsAt(rec.def, matrix, box));
      // (Of one no picture sees, only that it is hidden.)
      if (seen !== 0 || rec.drawn) {
        prepareEffectPlay(rec, renderer, matrix, { visible: seen !== 0, leftOut: seen === 0 ? 0 : views.every & ~seen }, dtAll);
        rec.drawn = seen !== 0;
      }
      if (seen !== 0 && ordersParticles(rec)) {
        if (views.all.length === 1) orderEffectPlay(rec, renderer, matrix, views.all[0]!.eye);
        else ordered.push({ rec, matrix, seen });
      }
      // Finished: a one-shot whose spawning ended and whose particles are gone.
      if (rec.cpu !== null && rec.owed === 0 && !rec.cpu.alive) rec.finished = true;
      countLiving(rec, renderer, clock);
      if (rec.finished && !rec.component) release(rec, true);
      else if (rec.finished && rec.component && options.replayFinished === true) restart(rec);
    }
    batches.flushDraw(renderer, views.all[0]?.eye ?? NOWHERE);
    lights.end();
  }

  const api_: EffectsPlayer = {
    setRenderer(r, backend) {
      if (renderer === r && api === backend) return;
      // A new renderer (backend change, device loss): every executor starts over on it.
      for (const rec of [...playing]) {
        release(rec, false);
      }
      for (const list of pool.values()) for (const rec of list) destroy(rec);
      pool.clear();
      batches.dispose(renderer);
      shapes.release();
      batches = new GpuEffectBatches(r, false, sortTogether, joined);
      waiting.drop((w) => w.component); // components start again below; scripts' waiting starts are kept
      renderer = r;
      api = backend;
      ahead.forget(defs.values());
      for (const [id, a] of attached) {
        a.play = null;
        if (a.component.playOnStart !== false || a.play !== null) api_.attach(id, a.object, a.component, a.component.playOnStart !== false);
      }
      for (const w of warmWanted.values()) warmNow(w.effectId, w.params);
    },
    warm(effectId, params) {
      // Any string may be offered (a script's property values): only the project's effects are kept.
      if (!defs.has(effectId)) return;
      const key = `${effectId}|${paramsKey(params)}`;
      if (!warmWanted.has(key)) warmWanted.set(key, { effectId, params });
      warmNow(effectId, params);
    },
    prepareNext: () => renderer !== null && api === 'webgpu' && ahead.next(defs.values(), (id) => warmNow(id, null)),
    prepared: () => (api === 'webgpu' ? ahead.progress(defs) : { done: 0, total: 0 }),
    get opening() {
      return passBuilds.opening;
    },
    set opening(on) {
      passBuilds.opening = waiting.unseen = on;
    },
    get building() {
      return playing.some((r) => r.building);
    },
    setDefs(list) {
      defs = new Map(list.map((d) => [d.effectId, d]));
      if (list.some(emitsLight)) lights.reserve(list);
      // Plays of a changed or removed effect end; attached components start again with the new definition.
      for (const rec of [...playing]) if (defs.get(rec.effectId) !== rec.def) release(rec, false);
      for (const [id, list2] of [...pool]) {
        if (list2.some((r) => defs.get(id) !== r.def)) {
          for (const r of list2) destroy(r);
          pool.delete(id);
        }
      }
      for (const [id, a] of attached) if (a.play === null || !playing.includes(a.play)) api_.attach(id, a.object, a.component, a.component.playOnStart !== false);
    },
    attach(entityId, object, component, play) {
      const prev = attached.get(entityId);
      if (prev?.play) release(prev.play, false);
      const rec: { object: THREE.Object3D; component: EffectComponentLike; play: Playing | null } = { object, component, play: null };
      attached.set(entityId, rec);
      waiting.drop((w) => w.component && w.entityId === entityId);
      if (!play || renderer === null) return;
      startOrWait(component.effectId, component.params ?? null, { entityId, handle: 0, component: true }, (p) => {
        p.object = object;
        p.entityId = entityId;
        p.component = true;
        rec.play = p;
      });
    },
    detach(entityId) {
      const a = attached.get(entityId);
      if (a?.play) release(a.play, false);
      attached.delete(entityId);
      waiting.drop((w) => w.entityId === entityId);
      for (const rec of [...playing]) if (rec.entityId === entityId) release(rec, false);
    },
    setAttachedActive(entityId, active) {
      for (const rec of playing) {
        if (rec.entityId !== entityId) continue;
        if (rec.hidden === !active) continue;
        rec.hidden = !active;
        if (!active) stopSpawning(rec);
        else if (rec.component) {
          rec.cpu?.play();
          rec.gpu?.planner.play();
        }
      }
    },
    request(req, objectOf) {
      if (req.op === 'set') return retunePlays(req, playing, waiting);
      if (req.op === 'stop') {
        // No handle and no entity: a run restart stops every script play, and forgets its handle (the new run counts from 1 again).
        const all = req.handle === 0 && req.entityId === null;
        // A start still waiting for the budget is dropped as a play would stop.
        waiting.drop((w) => !w.component && (all ? w.handle > 0 : (req.handle > 0 && w.handle === req.handle) || (req.handle === 0 && req.entityId !== null && w.entityId === req.entityId)));
        for (const rec of playing) {
          if (all ? rec.handle > 0 : (req.handle > 0 && rec.handle === req.handle) || (req.handle === 0 && req.entityId !== null && rec.entityId === req.entityId)) stopSpawning(rec);
          if (all) rec.handle = 0;
        }
        return;
      }
      // An entity's component signal: restart its own play.
      if (req.source === 'component' && req.entityId !== null) {
        const a = attached.get(req.entityId);
        if (a === undefined) return;
        if (a.play !== null && playing.includes(a.play)) {
          restart(a.play);
          return;
        }
        api_.attach(req.entityId, a.object, a.component, true);
        return;
      }
      const object = req.entityId !== null ? objectOf(req.entityId) : undefined;
      if (req.entityId !== null && object === undefined) return;
      startOrWait(req.effectId, req.params, { entityId: req.entityId, handle: req.handle, component: false }, (p) => {
        p.handle = req.handle;
        p.entityId = req.entityId;
        p.object = object ?? null;
        p.offset.set(req.position[0] ?? 0, req.position[1] ?? 0, req.position[2] ?? 0);
        p.position.set(req.position[0] ?? 0, req.position[1] ?? 0, req.position[2] ?? 0);
      });
    },
    update,
    enter,
    setShown: (on) => void ((shown = on), playing.forEach((rec) => void (rec.group.visible = on))),
    get active(): boolean {
      return playing.length > 0 || waiting.count > 0;
    },
    diagnostics: () => effectsDiagnostics({ api, caps: caps(), playing, refused, unknown, problems, lights, waiting: waiting.count, batches: batches.batchCount }),
    dispose() {
      waiting.clear();
      for (const rec of [...playing]) release(rec, false);
      for (const list of pool.values()) for (const rec of list) destroy(rec);
      pool.clear();
      batches.dispose(renderer);
      shapes.dispose();
      attached.clear();
      lights.dispose();
      if (scene.userData[EFFECTS_CPU_KEY] === cpuStat) delete scene.userData[EFFECTS_CPU_KEY];
    },
  };
  return api_;
}

/** Which executor plays an effect on a backend, why (on WebGPU, when not the GPU), and the particles it allocates. */
export interface EffectExecutorChoice {
  readonly program: EffectProgram;
  readonly executor: 'webgpu' | 'cpu';
  readonly reason: string | null;
  readonly capacity: number;
  /** Each system's executor (on WebGPU some systems of a GPU-run effect are simulated on the CPU). */
  readonly systems: EffectSystemExecutor[];
}

export function chooseEffectExecutor(def: EffectDefLike, api: 'webgpu' | 'webgl2'): EffectExecutorChoice {
  const program = compileEffect(def);
  const perSystem = cpuSystemReasons(program);
  // An effect none of whose systems runs on the GPU plays on the CPU executor alone (no planner beside it, no read-back).
  const allOnCpu = perSystem.length > 0 && perSystem.every((r) => r !== null) ? perSystem[0]! : null;
  const gpuReason = api === 'webgpu' ? (gpuUnsupportedReason(program) ?? allOnCpu) : 'the WebGL 2 backend has no compute: the CPU executor';
  const executor: 'webgpu' | 'cpu' = api === 'webgpu' && gpuReason === null ? 'webgpu' : 'cpu';
  const systems = program.systems.map((s, i): EffectSystemExecutor => {
    const why = executor === 'webgpu' ? perSystem[i]! : null;
    return { systemId: s.systemId, executor: executor === 'webgpu' && why === null ? 'webgpu' : 'cpu', ...(why !== null ? { reason: why } : {}) };
  });
  const capacity = def.systems.reduce((a, s, i) => a + Math.min(s.maxParticles, (systems[i]?.executor === 'webgpu' ? EFFECT_CAPS.webgpu : EFFECT_CAPS.cpu).particlesPerSystem), 0);
  return { program, executor, reason: api === 'webgpu' ? gpuReason : null, capacity, systems };
}

/** One play's executor and draw objects (the player's plays and the Effect tab's preview). */
export interface EffectPlayParts {
  executor: 'webgpu' | 'cpu';
  reason?: string;
  /** Each system's executor. */
  systems: EffectSystemExecutor[];
  cpu: EffectInstance | null;
  gpu: GpuEffectExecutor | null;
  renderers: { system: number; renderer: OutputRenderer; source: CpuParticleSource | GpuParticleSource }[];
  /** The particles simulated on the CPU that some output draws from their buffers (`sorted`: in the order an eye sees them in). */
  fills: { source: CpuParticleSource; sorted: boolean }[];
  group: THREE.Group;
  capacity: number;
  /** Some of its particles keep away from what moves about the scene. */
  flees: boolean;
}

/** What the player reports (its state at the call). */
function effectsDiagnostics(o: { api: 'webgpu' | 'webgl2' | null; caps: EffectCaps; playing: readonly Playing[]; refused: number; unknown: ReadonlySet<string>; problems: ReadonlySet<string>; lights: LightPool; waiting: number; batches: number }): EffectsDiagnostics {
  const c = o.caps;
  let particles = 0;
  const instances: EffectsDiagnostics['instances'] = [];
  for (const rec of o.playing) {
    const n = rec.cpu !== null ? rec.cpu.systems.reduce((a, s) => a + s.count, 0) : rec.gpuLiving;
    particles += n;
    if (instances.length < 16) instances.push({ effectId: rec.effectId, executor: rec.executor, particles: n, ...(rec.reason !== undefined ? { reason: rec.reason } : {}), systems: rec.systems });
  }
  return {
    executor: o.api === null ? null : o.api === 'webgpu' ? 'webgpu' : 'cpu',
    caps: { particlesPerSystem: c.particlesPerSystem, particlesTotal: c.particlesTotal, instances: c.instances, sortLimit: o.api === 'webgpu' ? GPU_SORT_LIMIT : null },
    playing: o.playing.length,
    particles,
    refused: o.refused,
    unknownEffects: [...o.unknown],
    instances,
    problems: [...o.problems].slice(0, 16),
    lights: o.lights.active,
    lightPool: o.lights.size,
    waiting: o.waiting,
    batches: o.batches,
  };
}

/** The Output blocks of a play's system `index`, drawn from its `source`. */
function addOutputs(parts: EffectPlayParts, index: number, sys: SystemState, source: CpuParticleSource | GpuParticleSource, ctx: DrawContext): void {
  const cpu = source instanceof CpuParticleSource;
  const drawn: OutputRenderer[] = [];
  for (const b of sys.program.chains.output) {
    const r = createOutputRenderer(b, source, cpu ? sys : null, ctx);
    if (r === null) continue;
    parts.renderers.push({ system: index, renderer: r, source });
    if (r.object !== null) parts.group.add(r.object);
    if (r.drawsSource) drawn.push(r);
  }
  if (cpu && drawn.length > 0) parts.fills.push({ source, sorted: drawn.some((r) => r.sorted) });
}

/** Build a play of `def` on the chosen executor: the simulation and an Output renderer per output block (under `group`). */
export function buildEffectPlay(
  def: EffectDefLike,
  params: Readonly<Record<string, number | readonly number[] | string>> | null,
  choice: EffectExecutorChoice,
  ctx: DrawContext,
  o: { wind?: EffectsPlayerOptions['wind']; mesh?: (assetId: string) => EffectMesh | null; batches?: GpuEffectBatches },
): EffectPlayParts {
  const p = params !== null ? (params as Record<string, number | number[] | string>) : undefined;
  const cap = choice.executor === 'webgpu' ? EFFECT_CAPS.webgpu : EFFECT_CAPS.cpu;
  const group = new THREE.Group();
  group.name = `effect ${def.effectId}`;
  const parts: EffectPlayParts = { executor: choice.executor, ...(choice.reason !== null ? { reason: choice.reason } : {}), systems: choice.systems, cpu: null, gpu: null, renderers: [], fills: [], group, capacity: choice.capacity, flees: choice.program.systems.some((s) => s.flees) };
  if (choice.executor === 'webgpu') {
    const sorted = new Set(choice.program.systems.filter((s) => s.chains.output.some((b) => outputSorted(b))).map((s) => s.systemId));
    const gpu = new GpuEffectExecutor(def, {
      capacityLimit: cap.particlesPerSystem,
      cpuCapacityLimit: EFFECT_CAPS.cpu.particlesPerSystem,
      sortedSystems: sorted,
      ...(p !== undefined ? { params: p } : {}),
      ...(o.wind ? { wind: o.wind } : {}),
      mesh: (id) => o.mesh?.(id) ?? null,
      ...(o.batches !== undefined ? { batches: o.batches } : {}),
    });
    parts.gpu = gpu;
    // In system order (draw order follows it): GPU systems draw from their buffers, CPU ones from the planner's particles.
    const bySystem = new Map(gpu.systems.map((sys) => [sys.program.index, sys]));
    gpu.planner.systems.forEach((state, i) => {
      const onGpu = bySystem.get(i);
      addOutputs(parts, i, state, onGpu !== undefined ? new GpuParticleSource(onGpu) : new CpuParticleSource(state), ctx);
    });
  } else {
    const cpu = new EffectInstance(def, { capacityLimit: cap.particlesPerSystem, ...(p !== undefined ? { params: p } : {}), ...(o.wind ? { wind: o.wind as never } : {}), mesh: (id) => o.mesh?.(id) ?? null });
    parts.cpu = cpu;
    cpu.systems.forEach((sys, i) => addOutputs(parts, i, sys, new CpuParticleSource(sys), ctx));
  }
  return parts;
}

/** Whether a play has particles to be drawn in the order an eye sees them in. */
const ordersParticles = (parts: EffectPlayParts): boolean => (parts.gpu !== null && parts.gpu.blended.length > 0) || parts.fills.some((f) => f.sorted);

const filled = (source: CpuParticleSource, sorted: boolean, eye: THREE.Vector3, originMatrix: THREE.Matrix4): void => source.fill(sorted, eye, source.space === 'local' ? originMatrix : null);

/**
 * Prepare what every picture draws of a play, after its steps (`seconds` in all): the particles that have no order, and
 * each output's values. `sight`: whether some picture sees it, and those that do not.
 */
export function prepareEffectPlay(parts: EffectPlayParts, renderer: THREE.WebGPURenderer, originMatrix: THREE.Matrix4, sight: Pick<FrameInfo, 'visible' | 'leftOut'>, seconds: number): void {
  if (sight.visible) {
    parts.gpu?.settle(renderer);
    for (const { source, sorted } of parts.fills) if (!sorted) filled(source, false, NOWHERE, originMatrix);
  }
  const inputOf = (system: number) => (block: CompiledNode, key: string): number[] => (parts.cpu ?? parts.gpu!.planner).outputInput(system, block, key);
  for (const r of parts.renderers) r.renderer.update({ ...sight, originMatrix: r.source.space === 'local' ? originMatrix : IDENTITY_MATRIX, seconds, input: inputOf(r.system) });
}

/** Bring a play's particles that blend order-dependently into the order `eye` sees them in, farthest first (after `prepareEffectPlay`). */
export function orderEffectPlay(parts: EffectPlayParts, renderer: THREE.WebGPURenderer, originMatrix: THREE.Matrix4, eye: THREE.Vector3): void {
  parts.gpu?.sort(renderer, eye);
  for (const { source, sorted } of parts.fills) if (sorted) filled(source, true, eye, originMatrix);
}

/** Release a play's GPU buffers, geometries and materials (`renderer`: the one it ran on, which frees its compute buffers now). */
export function disposeEffectPlay(parts: EffectPlayParts, renderer: THREE.WebGPURenderer | null): void {
  for (const r of parts.renderers) r.renderer.dispose();
  parts.gpu?.dispose(renderer);
  parts.renderers.length = 0;
  parts.group.removeFromParent();
}

const IDENTITY_MATRIX = new THREE.Matrix4();

/** A model's triangles in its own space (every mesh it draws up close, in the model's frame) for mesh-surface shapes. */
export function effectMeshOf(root: THREE.Object3D): EffectMesh | null {
  const positions: number[] = [];
  const indices: number[] = [];
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const v = new THREE.Vector3();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh !== true || !isDrawnPart(m, root)) return;
    const g = m.geometry;
    const pos = g.getAttribute('position');
    if (pos === undefined) return;
    const base = positions.length / 3;
    const toRoot = new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld);
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(toRoot);
      positions.push(v.x, v.y, v.z);
    }
    const index = g.getIndex();
    if (index !== null) for (let i = 0; i < index.count; i++) indices.push(base + index.getX(i));
    else for (let i = 0; i < pos.count; i++) indices.push(base + i);
  });
  return positions.length > 0 ? { positions: new Float32Array(positions), indices: new Uint32Array(indices) } : null;
}

/** An asset row of the game's manifest (what the effect option needs of it). */
export interface EffectAssetRowLike {
  readonly assetId: string;
  readonly version: number;
  readonly kind: string;
  readonly sourceDigest: string;
  readonly sourceByteLength: number;
  /** A model's images extracted into texture assets (image index → texture assetId). */
  readonly textures?: Readonly<Record<string, string>>;
  /** How a model's vertex colours are used (absent: as data its shaders read, not drawn). */
  readonly vertexColors?: VertexColorMode;
}

/**
 * The scene adapter's `effects` option from a verified manifest (Play and
 * the export build it the same way): textures decoded and models parsed from
 * the wrapper-verified bytes (never a URL). An asset is found as every other
 * reader finds it: the manifest's rows known at open, then the build's
 * catalog (`findRow`: a v5 build lists only what the start needs). One that
 * cannot be found, read or decoded is named once (`onProblem`,
 * `effect_asset_missing`): its particles draw untextured (white), its mesh
 * shapes nothing.
 */
export function effectsOptionFrom(input: {
  defs: readonly EffectDefLike[];
  wind: { direction: readonly number[]; strength: number; gust: number; gustFrequency: number; turbulence: number } | null;
  assets: readonly EffectAssetRowLike[];
  /** A row the manifest's assets lack, from the build's catalog (absent: the manifest's alone). */
  findRow?: (assetId: string) => Promise<EffectAssetRowLike | undefined>;
  /** May read on demand (a promise), checked by the page. */
  bytes: (assetId: string, version: number) => ArrayBuffer | undefined | Promise<ArrayBuffer | undefined>;
  /** The GLB loader port (mesh particles, mesh-surface shapes); absent: those draw nothing. */
  loader?: GlbLoaderPort;
  /** A texture's decode (default the page's {@link decodeTexture}). */
  decode?: (bytes: ArrayBuffer) => Promise<THREE.Texture | null>;
  onProblem?: (code: string, message: string) => void;
}): { defs: readonly EffectDefLike[]; wind: EffectsPlayerOptions['wind']; loadTexture: (assetId: string) => Promise<THREE.Texture | null>; loadModel?: (assetId: string) => Promise<THREE.Object3D | null> } {
  const row = async (kind: string, assetId: string): Promise<EffectAssetRowLike | undefined> => {
    const r = input.assets.find((a) => a.kind === kind && a.assetId === assetId) ?? (await input.findRow?.(assetId).catch(() => undefined));
    return r !== undefined && r.kind === kind ? r : undefined;
  };
  const named = new Set<string>();
  const missing = (kind: string, assetId: string, why: string): null => {
    if (!named.has(`${kind}:${assetId}`)) {
      named.add(`${kind}:${assetId}`);
      input.onProblem?.('effect_asset_missing', `effect ${kind} ${assetId}: ${why}; ${kind === 'texture' ? 'its particles draw untextured (white)' : 'its mesh shapes draw nothing'}`);
    }
    return null;
  };
  const decode = input.decode ?? (async (b: ArrayBuffer) => (await decodeTexture(b)) as unknown as THREE.Texture | null);
  const loader = input.loader;
  const loadTexture = async (assetId: string): Promise<THREE.Texture | null> => {
    const r = await row('texture', assetId);
    if (r === undefined) return missing('texture', assetId, 'not a texture of this build');
    const buf = await input.bytes(r.assetId, r.version);
    if (buf === undefined) return missing('texture', assetId, 'its bytes could not be read');
    const t = await decode(buf).catch(() => null);
    return t ?? missing('texture', assetId, 'it could not be decoded');
  };
  return {
    defs: input.defs,
    wind: input.wind,
    loadTexture,
    ...(loader !== undefined
      ? {
          loadModel: async (assetId: string): Promise<THREE.Object3D | null> => {
            const r = await row('model', assetId);
            if (r === undefined) return missing('model', assetId, 'not a model of this build');
            const buf = await input.bytes(r.assetId, r.version);
            if (buf === undefined) return missing('model', assetId, 'its bytes could not be read');
            // A mesh whose file had its images extracted draws them from their texture assets.
            const images = r.textures !== undefined ? { images: { map: r.textures, load: loadTexture } } : {};
            const glb = await loader.load(new Uint8Array(buf), { signal: new AbortController().signal, descriptor: { assetId: r.assetId, version: r.version, sourceDigest: r.sourceDigest, sourceByteLength: r.sourceByteLength }, ...images });
            const root = glb.createInstance() as unknown as THREE.Object3D;
            applyVertexColorMode(root, r.vertexColors ?? 'data');
            return root;
          },
        }
      : {}),
  };
}
