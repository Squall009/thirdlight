/**
 * Plays of one GPU effect share its compute passes: a batch holds slots for
 * many plays of the same effect definition, each system's particles of every
 * slot live in one set of storage buffers, and one dispatch per pass steps
 * every slot (`GpuSystem`). What differs per play — its time, origin,
 * parameters, wind and this step's births — is a row block of the batch's slot
 * table, a storage buffer written on the CPU and uploaded once per step. So a
 * frame's compute work is a fixed number of calls per effect, not per play:
 * the main thread's share per play is its CPU planning and a few floats.
 *
 * What a play draws is read where the passes left it: the particles of every
 * system of every effect lie in one buffer, the order of those that blend in
 * another, and a draw is told where its own begin. Nothing is copied for it,
 * and it binds nothing of its own.
 */
import { emptied } from '@thirdlight/shared';
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import { compileEffect, EFFECT_MOVERS, EffectInstance, FLOCK_STEPS, Rng, type EffectMover, type EffectOrigin, type EffectProgram, type StepInput, type SystemProgram } from '@thirdlight/effects';

import { releaseStorage } from './dispose';
import { cpuSystemsOf, GpuSystem, MAX_RUNS, SLOT_FLAG_RESET, SLOT_FLAG_STEP, type GpuParticleMemory, type GpuSlotReader } from './effects-gpu';
import type { GpuDepthUniforms, SharedUniforms } from './effects-gpu-blocks';
import { EffectsJoint } from './effects-gpu-joint';
import { GPU_STATE_STRIDE } from './effects-gpu-particle';
import { EffectSort, type SortedSystem } from './effects-sort';
import { permutationTable, type N } from './effects-tsl';
import { KeptDispatches } from './kept-dispatches';
import { readTogether } from './read-together';
import { SharedStorage, type StoragePart, type StorageRun } from './shared-storage';

const TSL: N = TSLTyped;
const { uniform, instancedArray } = TSL;

/** Engine tuning: the particles a batch holds over its GPU systems — its slot count is this over a play's particles. */
export const GPU_BATCH_PARTICLES = 16384;
/** Engine tuning: the most slots a batch has (its slot table is uploaded each step); more plays open more batches. */
export const GPU_BATCH_SLOTS = 64;
/** Particles the plays' shared memory has room for at first: a town's fires, smoke and dust, so that it seldom grows in play. */
const MEMORY_PARTICLES = 65536;
/** Slots whose free places they count at first. */
const MEMORY_SLOTS = 4096;

/** Slots of a batch whose plays each hold `particlesPerPlay` particles on the GPU. */
export function batchSlots(particlesPerPlay: number): number {
  return Math.max(1, Math.min(GPU_BATCH_SLOTS, Math.floor(GPU_BATCH_PARTICLES / Math.max(1, particlesPerPlay))));
}

/**
 * A slot's rows (vec4) in the slot table: time, origin (with whether the play spawns in the position's w, and the step's
 * number in the scale's), the previous position (with how many movers in its w), wind; then parameters; then births per
 * GPU system; then the movers, when a system flees them.
 */
export const SLOT_ROW = { time: 0, position: 1, rotation: 2, scale: 3, previous: 4, wind: 5, gust: 6, params: 7 } as const;

export interface SlotLayout {
  /** Rows per slot. */
  readonly rows: number;
  /** Each effect parameter's row and type. */
  readonly params: ReadonlyMap<string, { row: number; type: string }>;
  /** Each GPU system's births row (count, first serial's bits), followed by `MAX_RUNS` run rows (start, count, distance). */
  readonly spawn: readonly number[];
  /** The first of the `EFFECT_MOVERS` movers' rows (world position, reach); null: no system asks for them. */
  readonly movers: number | null;
}

export function slotLayout(params: readonly { key: string; type: string }[], gpuSystems: number, movers = false): SlotLayout {
  let row: number = SLOT_ROW.params;
  const map = new Map<string, { row: number; type: string }>();
  for (const p of params) map.set(p.key, { row: row++, type: p.type });
  const spawn: number[] = [];
  for (let j = 0; j < gpuSystems; j++) {
    spawn.push(row);
    row += 1 + MAX_RUNS;
  }
  return { rows: movers ? row + EFFECT_MOVERS : row, params: map, spawn, movers: movers ? row : null };
}

/** The slot table on the CPU: floats, and the same memory as unsigned integers (serial numbers keep all 32 bits). */
export interface SlotTable {
  readonly layout: SlotLayout;
  readonly floats: Float32Array;
  readonly bits: Uint32Array;
}

export function slotTable(layout: SlotLayout, slots: number): SlotTable {
  const floats = new Float32Array(slots * layout.rows * 4);
  return { layout, floats, bits: new Uint32Array(floats.buffer) };
}

const at = (t: SlotTable, slot: number, row: number): number => (slot * t.layout.rows + row) * 4;

/** A play's values for one step. */
export interface SlotStep {
  dt: number;
  /** Cycle time at the step's start (the reference evaluates the step there). */
  time: number;
  worldTime: number;
  /** How many steps the play took before this one (a flock's cells have places of their own each step). */
  step: number;
  flags: number;
  current: EffectOrigin;
  previousPosition: readonly number[];
  /** Whether the play spawns as the step begins (its held particles then do not age). */
  playing: boolean;
  /** What moves about the scene near the play (absent: nothing). */
  movers?: readonly EffectMover[];
}

export function writeSlotStep(t: SlotTable, slot: number, s: SlotStep): void {
  const f = t.floats;
  let o = at(t, slot, SLOT_ROW.time);
  f[o] = s.dt;
  f[o + 1] = s.time;
  f[o + 2] = s.worldTime;
  f[o + 3] = s.flags;
  o = at(t, slot, SLOT_ROW.position);
  f.set(s.current.position.slice(0, 3), o);
  f[o + 3] = s.playing ? 1 : 0;
  o = at(t, slot, SLOT_ROW.rotation);
  f.set(s.current.rotation.slice(0, 4), o);
  o = at(t, slot, SLOT_ROW.scale);
  f.set(s.current.scale.slice(0, 3), o);
  f[o + 3] = s.step % FLOCK_STEPS;
  o = at(t, slot, SLOT_ROW.previous);
  f.set(s.previousPosition.slice(0, 3), o);
  if (t.layout.movers === null) return;
  const movers = (s.movers ?? []).slice(0, EFFECT_MOVERS);
  f[o + 3] = movers.length;
  movers.forEach((m, i) => f.set([m.position[0], m.position[1], m.position[2], m.radius], at(t, slot, t.layout.movers! + i)));
}

/** A system's planned births of one step (`EffectInstance.plans()`). */
export interface SpawnPlan {
  serialBase: number;
  count: number;
  runs: readonly { count: number; distance: boolean }[];
}

/** Write one GPU system's births (at most its capacity: the rest would be refused anyway). */
export function writeSlotSpawn(t: SlotTable, slot: number, gpuIndex: number, capacity: number, plan: SpawnPlan | undefined): void {
  const row = t.layout.spawn[gpuIndex]!;
  const o = at(t, slot, row);
  const count = plan === undefined ? 0 : Math.max(0, Math.min(plan.count, capacity));
  t.floats[o] = count;
  t.bits[o + 1] = count > 0 ? plan!.serialBase >>> 0 : 0;
  let start = 0;
  for (let r = 0; r < MAX_RUNS; r++) {
    const run = count > 0 ? plan!.runs[r] : undefined;
    const q = at(t, slot, row + 1 + r);
    t.floats[q] = start;
    t.floats[q + 1] = run?.count ?? 0;
    t.floats[q + 2] = run?.distance === true ? 1 : 0;
    start += run?.count ?? 0;
  }
}

/** After a dispatch: every slot idle until its play steps again (no flags, no births). */
export function clearSlotSteps(t: SlotTable, slots: Iterable<number>): void {
  for (const slot of slots) {
    t.floats[at(t, slot, SLOT_ROW.time) + 3] = 0;
    for (const row of t.layout.spawn) t.floats[at(t, slot, row)] = 0;
  }
}

/** A play's constants: its parameters and the wind. */
export function writeSlotConstants(t: SlotTable, slot: number, params: (key: string) => readonly number[] | null, wind: { direction: readonly number[]; strength: number; gust: number; gustFrequency: number; turbulence: number }): void {
  for (const [key, p] of t.layout.params) {
    const v = params(key) ?? [0];
    const o = at(t, slot, p.row);
    t.floats.set([v[0] ?? 0, v[1] ?? 0, v[2] ?? 0, p.type === 'color' ? (v[3] ?? 1) : (v[3] ?? 0)], o);
  }
  const d = new THREE.Vector3(wind.direction[0] ?? 0, 0, wind.direction[1] ?? 0);
  if (d.lengthSq() > 1e-24) d.normalize();
  else d.set(0, 0, 0);
  t.floats.set([d.x, d.y, d.z, wind.strength], at(t, slot, SLOT_ROW.wind));
  t.floats.set([wind.gust, wind.gustFrequency, wind.turbulence, 0], at(t, slot, SLOT_ROW.gust));
}

/** Free slots handed out lowest first (the table's uploaded prefix stays short). */
export class SlotPool {
  /** The free ones, highest first. */
  private readonly free: number[];
  /** One past the highest slot in use (0: none). Every step of every batch asks for it. */
  extent = 0;
  constructor(readonly size: number) {
    this.free = Array.from({ length: size }, (_, i) => size - 1 - i);
  }
  acquire(): number | null {
    const slot = this.free.pop() ?? null;
    if (slot !== null) this.extent = Math.max(this.extent, slot + 1);
    return slot;
  }
  release(slot: number): void {
    this.free.push(slot);
    this.free.sort((a, b) => b - a);
    let end = this.size;
    for (const f of this.free) {
      if (f !== end - 1) break;
      end = f;
    }
    this.extent = end;
  }
  get used(): number {
    return this.size - this.free.length;
  }
}

/** One system of one play: where what its draw reads lies. */
export interface GpuPlaySystem {
  readonly program: SystemProgram;
  readonly capacity: number;
  /** Its particles are drawn in the order an eye sees them in, farthest first. */
  readonly sorted: boolean;
  /** The buffer its particles are in, and the first of them. */
  readonly state: { readonly node: N; readonly first: number };
  /** The buffer of the order they are drawn in, counted from its first particle, and where that begins and for how many (null: as they lie). */
  readonly order: { readonly node: N; readonly first: number; readonly size: number } | null;
}

export interface GpuExecutorOptions {
  params?: Readonly<Record<string, number | number[] | string>>;
  wind?: { direction: readonly number[]; strength: number; gust: number; gustFrequency: number; turbulence: number };
  /** The executor's particle cap per system. */
  capacityLimit: number;
  /** Systems whose outputs blend with alpha (their slots are sorted back to front). */
  sortedSystems: ReadonlySet<string>;
  /** The scene depth the player draws for scene-depth collision (null: none; such blocks then do nothing). */
  depthTexture?: THREE.Texture | null;
  /** The particle cap of the systems simulated on the CPU (the CPU executor's; absent: `capacityLimit`). */
  cpuCapacityLimit?: number;
  /** A model asset's mesh (mesh-surface shapes of CPU-simulated systems). */
  mesh?: (assetId: string) => import('@thirdlight/effects').EffectMesh | null;
  /**
   * The batches this play joins (the player's: one per renderer). Absent: a
   * batch of its own, stepped and gathered at once (the Effect tab's preview).
   */
  batches?: GpuEffectBatches;
}

type EffectDef = import('@thirdlight/effects').EffectInstance['effect'];

/** What a batch has the graphics card do in a step. */
interface BatchStep {
  /** The passes that read what changed otherwise than in `table`, and those about which nothing else changes. */
  readonly passes: readonly N[];
  readonly fixed: readonly N[];
  /** The slot table, which goes up before them (null: nothing stepped). */
  readonly table: THREE.BufferAttribute | null;
}
const NO_STEP: BatchStep = { passes: [], fixed: [], table: null };

/** Plays of one effect definition in shared buffers: the slot table, the systems over every slot, the permutation table and the depth. */
export class GpuEffectBatch {
  readonly systems: GpuSystem[];
  readonly table: SlotTable;
  readonly pool: SlotPool;
  readonly depth: GpuDepthUniforms;
  private readonly tableNode: N;
  private readonly perm: N;
  /** Slots written since the last dispatch. */
  private stepped = new Set<number>();
  /** The systems some slot has births for in the next dispatch. */
  private births = new Set<GpuSystem>();

  /** The options its buffers and passes were built for ({@link batchOptionsKey}): a play with others joins another batch. */
  readonly optionsKey: string;

  constructor(
    readonly effect: EffectDef,
    program: EffectProgram,
    cpuSystems: ReadonlySet<number>,
    options: GpuExecutorOptions,
    slots: number,
    /** Where the particles are seen from that are sorted next (a buffer of one vec4). */
    eye: N,
    memory: GpuParticleMemory,
    private readonly joint: () => EffectsJoint | null = () => null,
  ) {
    this.optionsKey = batchOptionsKey(options);
    const gpuPrograms = program.systems.filter((s) => !cpuSystems.has(s.index));
    this.table = slotTable(slotLayout(effect.parameters ?? [], gpuPrograms.length, gpuPrograms.some((s) => s.flees)), slots);
    this.pool = new SlotPool(slots);
    this.tableNode = instancedArray(this.table.floats, 'vec4');
    this.perm = instancedArray(permutationTable(effect.seed, (s) => {
      const r = new Rng(s);
      return () => r.next();
    }), 'uint');
    const usesDepth = program.systems.some((s) => s.chains.update.some((b) => b.type === 'update.collide.depth'));
    this.depth = { viewProj: uniform(new THREE.Matrix4()), view: uniform(new THREE.Matrix4()), near: uniform(0.1), far: uniform(100), texture: usesDepth ? (options.depthTexture ?? null) : null, size: uniform(new THREE.Vector2(1, 1)), enabled: usesDepth };
    const reader = this.reader(effect.duration);
    this.systems = gpuPrograms.map((s, j) => new GpuSystem(s, reader, j, effect.seed, options.sortedSystems.has(s.systemId), slots, eye, memory));
  }

  /** The slot table as the passes read it: each value a var declared where the pass asks for it (in scope for the whole pass). */
  private reader(duration: number): GpuSlotReader {
    const layout = this.table.layout;
    const table = this.tableNode;
    const row = (slot: N, r: number): N => table.element(slot.mul(layout.rows).add(r));
    return {
      shared: (slot: N): SharedUniforms => {
        const time = row(slot, SLOT_ROW.time).toVar();
        const wind = row(slot, SLOT_ROW.wind).toVar();
        const gust = row(slot, SLOT_ROW.gust).toVar();
        const position = row(slot, SLOT_ROW.position).toVar();
        const previous = row(slot, SLOT_ROW.previous).toVar();
        const params = new Map<string, { node: N; type: string }>();
        for (const [key, p] of layout.params) {
          const v = row(slot, p.row);
          params.set(key, { node: (p.type === 'float' ? v.x : p.type === 'vec3' ? v.xyz : v).toVar(), type: p.type });
        }
        return {
          dt: time.x,
          time: time.y,
          worldTime: time.z,
          duration: TSL.float(duration),
          origin: { position: position.xyz, rotation: row(slot, SLOT_ROW.rotation).toVar(), scale: row(slot, SLOT_ROW.scale).xyz.toVar() },
          prevPosition: previous.xyz,
          playing: position.w,
          movers: { count: TSL.int(layout.movers === null ? 0 : previous.w), at: (i: N): N => row(slot, TSL.uint(i).add(TSL.uint(layout.movers ?? 0))) },
          wind: { dir: wind.xyz, strength: wind.w, gust: gust.x, freq: gust.y, turb: gust.z },
          params,
          depth: this.depth,
          perm: this.perm,
        };
      },
      flags: (slot: N): N => row(slot, SLOT_ROW.time).w,
      step: (slot: N): N => TSL.uint(row(slot, SLOT_ROW.scale).w),
      spawn: (slot: N, gpuIndex: number) => {
        const r0 = layout.spawn[gpuIndex]!;
        const head = row(slot, r0).toVar();
        return {
          count: head.x,
          serialBase: TSL.floatBitsToUint(head.y),
          runs: Array.from({ length: MAX_RUNS }, (_, r) => row(slot, r0 + 1 + r).toVar()),
        };
      },
    };
  }

  /** The camera the depth texture was drawn with (world → view → clip) and its size in pixels. */
  setDepthCamera(camera: THREE.Camera & { near?: number; far?: number }, width: number, height: number): void {
    const d = this.depth;
    (d.viewProj.value as THREE.Matrix4).multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    (d.view.value as THREE.Matrix4).copy(camera.matrixWorldInverse);
    d.near.value = camera.near ?? 0.1;
    d.far.value = camera.far ?? 100;
    (d.size.value as THREE.Vector2).set(width, height);
  }

  /** The play in `slot` has these parameters and this wind from now on. */
  setPlay(slot: number, params: (key: string) => readonly number[] | null, wind: Parameters<typeof writeSlotConstants>[3]): void {
    const { table } = this;
    writeSlotConstants(table, slot, params, wind);
    const written = (key: string): number[] | null => {
      const p = table.layout.params.get(key);
      if (p === undefined) return null;
      const o = at(table, slot, p.row);
      return [...table.floats.subarray(o, o + (p.type === 'float' ? 1 : p.type === 'vec3' ? 3 : 4))];
    };
    for (const s of this.systems) s.setPlay(slot, written);
  }

  /** A slot was written for the next dispatch, with its births of each GPU system. */
  markStepped(slot: number): void {
    this.stepped.add(slot);
    const { floats, layout } = this.table;
    const time = at(this.table, slot, SLOT_ROW.time);
    const clear = floats[time + 3] === SLOT_FLAG_RESET;
    const held = floats[at(this.table, slot, SLOT_ROW.position) + 3]! > 0.5;
    for (let j = 0; j < this.systems.length; j++) {
      const s = this.systems[j]!;
      const births = floats[at(this.table, slot, layout.spawn[j]!)]!;
      s.plan(slot, floats[time]!, clear, held, births);
      if (births > 0) this.births.add(s);
    }
  }

  /** What the passes all systems share do of the next dispatch. */
  private addJobs(joint: EffectsJoint): void {
    const { floats, bits, layout } = this.table;
    for (const slot of this.stepped) {
      const o = at(this.table, slot, 0);
      const clear = floats[o + 3] === SLOT_FLAG_RESET;
      const held = floats[o + SLOT_ROW.position * 4 + 3]! > 0.5;
      for (let j = 0; j < this.systems.length; j++) {
        const s = this.systems[j]!;
        if (s.joint === null) continue;
        const r = o + layout.spawn[j]! * 4;
        const births = floats[r]!;
        const moves = s.moves(slot);
        if (!moves && births <= 0) continue;
        joint.add({
          system: s.joint, slot, floats, time: o + SLOT_ROW.time * 4, position: o + SLOT_ROW.position * 4, rotation: o + SLOT_ROW.rotation * 4, scale: o + SLOT_ROW.scale * 4,
          before: o + SLOT_ROW.previous * 4, wind: o + SLOT_ROW.wind * 4, gust: o + SLOT_ROW.gust * 4, runs: r + 4,
          duration: this.effect.duration, ages: !(held && s.program.held), clear, moves, births, serialBase: bits[r + 1]!,
        });
      }
    }
  }

  /** The next dispatch (nothing when no slot stepped). */
  takeStep(): BatchStep {
    if (this.stepped.size === 0) return NO_STEP;
    const joint = this.joint();
    if (joint !== null) this.addJobs(joint);
    if (!this.systems.some((s) => s.readsTable)) return NO_STEP;
    const table = this.tableNode.value as THREE.BufferAttribute;
    table.clearUpdateRanges();
    table.addUpdateRange(0, this.pool.extent * this.table.layout.rows * 4);
    const passes = this.systems.flatMap((s) => s.stepPasses(this.pool.extent, this.births.has(s)));
    // (What collides with the picture's depth reads the camera it was drawn with.)
    return this.depth.enabled ? { passes, fixed: [], table } : { passes: [], fixed: passes, table };
  }

  /** What puts the particles of its sorted systems in order, back to front as the eye sees them. */
  sortPasses(): readonly N[] {
    return this.systems.flatMap((s) => s.sortPasses(this.pool.extent));
  }

  /** After the dispatch: the stepped slots idle until written again. */
  stepDone(): void {
    if (this.stepped.size === 0) return;
    clearSlotSteps(this.table, this.stepped);
    this.stepped = emptied(this.stepped);
    this.births = emptied(this.births);
    for (const s of this.systems) s.stepDone();
  }

  dispose(renderer?: THREE.WebGPURenderer | null): void {
    for (const s of this.systems) s.dispose(renderer);
    const buffers = [this.tableNode.value, this.perm.value];
    for (const b of buffers) b?.dispose?.();
    releaseStorage(renderer, buffers);
  }
}

const textureKeys = new WeakMap<THREE.Texture, number>();
let nextTextureKey = 1;

/**
 * What of a play's options a batch is built with: the capacities (its buffers), the sorted systems (its passes) and
 * the depth texture (its collide pass). Plays of one effect share a batch only when these match; their parameters,
 * wind and meshes are each play's own (the slot's constants, the planner).
 */
export function batchOptionsKey(options: GpuExecutorOptions): string {
  const t = options.depthTexture ?? null;
  let depth = 0;
  if (t !== null) {
    depth = textureKeys.get(t) ?? nextTextureKey++;
    textureKeys.set(t, depth);
  }
  return `${options.capacityLimit}|${depth}|${[...options.sortedSystems].sort().join(',')}`;
}

/** Every batch of a renderer: plays join them, and a frame dispatches each step and the sorts once for all. */
export class GpuEffectBatches {
  private readonly byEffect = new Map<EffectDef, GpuEffectBatch[]>();
  private readonly dispatches = new KeptDispatches();
  /** The batches with a play whose particles are to be sorted. */
  private unordered = new Set<GpuEffectBatch>();
  /** The plays themselves, and what sorts them, where that is done for all together (null: each system has a sort of its own). */
  private unorderedPlays = new Set<GpuEffectExecutor>();
  readonly sort: EffectSort | null;
  /** Where what is sorted next is seen from: in a buffer the sorts share, so that nothing of their own changes from one eye to the next. */
  readonly eye: N = instancedArray(1, 'vec4');

  /** Where the particles of all of them lie. */
  readonly memory: GpuParticleMemory;
  /** The passes all their systems share (null: there are none yet, or each has its own). */
  private joint: EffectsJoint | null = null;
  /** Bumped by every step: a read-back issued since the last one can be shared. */
  private generation = 0;
  private readonly reading = new Map<StoragePart, { generation: number; counts: Promise<Int32Array> }>();

  /** `renderer`: the one they run on, which makes their memory larger where it has to be; `single`: one slot a batch (a play of its own); `sortTogether`: the particles of all plays are sorted by the same passes; `joined`: what can be is moved by passes all of them share. */
  constructor(renderer: THREE.WebGPURenderer | null = null, private readonly single = false, sortTogether = false, joined = false) {
    const room = single ? 1 : MEMORY_PARTICLES;
    // (A pass recorded as it was would go on with the buffer there was.)
    const grown = (): void => this.dispatches.forget();
    this.memory = {
      state: new SharedStorage('vec4', GPU_STATE_STRIDE * 4, room, 'tl-effect-particles', renderer, grown),
      order: new SharedStorage('uint', 1, room, 'tl-effect-order', renderer, grown),
      lists: new SharedStorage('uint', 1, 2 * room, 'tl-effect-lists', renderer, grown),
      counts: new SharedStorage('int', 1, single ? 1 : MEMORY_SLOTS, 'tl-effect-free', renderer, grown, true),
      join: (program, seed, slots, place) => {
        if (!joined) return null;
        this.joint ??= new EffectsJoint(place.state.part, place.lists.part, place.counts.part, renderer, grown);
        return this.joint.join(program, seed, slots, place);
      },
      sortedTogether: sortTogether,
    };
    this.sort = sortTogether ? new EffectSort(this.eye, renderer, grown) : null;
  }

  /** A free slot in a batch of this effect built with these options (`batchOptionsKey`; a new batch when every one is full). */
  acquire(effect: EffectDef, optionsKey: string, make: (slots: number) => GpuEffectBatch, particlesPerPlay: number): { batch: GpuEffectBatch; slot: number } {
    const list = this.byEffect.get(effect) ?? [];
    for (const batch of list) {
      if (batch.optionsKey !== optionsKey) continue;
      const slot = batch.pool.acquire();
      if (slot !== null) return { batch, slot };
    }
    const batch = make(this.single ? 1 : batchSlots(particlesPerPlay));
    list.push(batch);
    this.byEffect.set(effect, list);
    return { batch, slot: batch.pool.acquire()! };
  }

  /** `play` left its slot; an empty batch is freed. */
  release(play: GpuEffectExecutor, batch: GpuEffectBatch, slot: number, renderer?: THREE.WebGPURenderer | null): void {
    this.unorderedPlays.delete(play);
    batch.pool.release(slot);
    if (batch.pool.used > 0) return;
    const list = this.byEffect.get(batch.effect) ?? [];
    const i = list.indexOf(batch);
    if (i >= 0) list.splice(i, 1);
    if (list.length === 0) this.byEffect.delete(batch.effect);
    this.unordered.delete(batch);
    batch.dispose(renderer);
  }

  /** A batch of plays of `effect`, in the memory all of them share. */
  batchOf(effect: EffectDef, program: EffectProgram, cpuSystems: ReadonlySet<number>, options: GpuExecutorOptions, slots: number): GpuEffectBatch {
    return new GpuEffectBatch(effect, program, cpuSystems, options, slots, this.eye, this.memory, () => this.joint);
  }

  /** Every pass the systems of `batch` can be run by. */
  passesOf(batch: GpuEffectBatch): N[] {
    return [...(batch.systems.some((s) => s.joint !== null) ? this.joint!.passes : []), ...batch.systems.flatMap((s) => s.passes())];
  }

  /** How many places are free in the slots whose run this is, slot by slot (read back; reads asked for before the next step share one). */
  async freeCounts(renderer: THREE.WebGPURenderer, { part, at: first }: StorageRun, slots: number): Promise<Int32Array> {
    let read = this.reading.get(part);
    if (read === undefined || read.generation !== this.generation) {
      read = { generation: this.generation, counts: readTogether(renderer, part.node.value as THREE.BufferAttribute).then((b) => new Int32Array(b)) };
      this.reading.set(part, read);
    }
    return (await read.counts).subarray(first, first + slots);
  }

  /** Dispatch the written step of every batch: one compute call. */
  flushStep(renderer: THREE.WebGPURenderer): void {
    const batches = [...this.byEffect.values()].flat();
    const steps = batches.map((b) => b.takeStep());
    const joint = this.joint?.takeStep();
    this.dispatches.run(renderer, {
      passes: steps.flatMap((s) => s.passes),
      fixed: steps.flatMap((s) => s.fixed),
      chain: joint?.passes ?? [],
      written: [...steps.flatMap((s) => s.table ?? []), ...(joint?.written ?? [])],
    });
    for (const b of batches) b.stepDone();
    this.generation += 1;
  }

  /** A play's particles are put in order by the next `flushDraw` (with every other play's of its batch, where the batch has sorts of its own). */
  requestOrder(play: GpuEffectExecutor, batch: GpuEffectBatch): void {
    if (this.sort === null) this.unordered.add(batch);
    else this.unorderedPlays.add(play);
  }

  /** Sort what was asked for, back to front for this camera. */
  flushDraw(renderer: THREE.WebGPURenderer, camera: THREE.Vector3): void {
    if (this.unordered.size === 0 && this.unorderedPlays.size === 0) return;
    const at = this.eye.value as THREE.BufferAttribute;
    at.setXYZ(0, camera.x, camera.y, camera.z);
    if (this.sort === null) this.dispatches.run(renderer, { fixed: Array.from(this.unordered, (b) => b.sortPasses()).flat(), written: [at] });
    else {
      const { passes, written } = this.sort.over(Array.from(this.unorderedPlays, (p) => p.sortedSystems()).flat());
      this.dispatches.run(renderer, { fixed: passes, written: [at, ...written] });
    }
    this.unordered = emptied(this.unordered);
    this.unorderedPlays = emptied(this.unorderedPlays);
  }

  get batchCount(): number {
    let n = 0;
    for (const list of this.byEffect.values()) n += list.length;
    return n;
  }

  dispose(renderer?: THREE.WebGPURenderer | null): void {
    for (const list of this.byEffect.values()) for (const b of list) b.dispose(renderer);
    this.sort?.dispose(renderer);
    releaseStorage(renderer, [this.eye.value]);
    this.joint?.dispose(renderer);
    this.joint = null;
    for (const of of [this.memory.state, this.memory.order, this.memory.lists, this.memory.counts]) of.dispose(renderer);
    this.byEffect.clear();
    this.unordered = emptied(this.unordered);
    this.unorderedPlays = emptied(this.unorderedPlays);
  }
}

/** A playing effect on the GPU (one per play; pooled by the player): its planner and its slot in a batch. */
export class GpuEffectExecutor {
  /** Plans the GPU systems' births and simulates the CPU systems (`cpuSystems`). */
  readonly planner: EffectInstance;
  /** The systems run on the GPU (each knows its index: `program.index`). */
  readonly systems: GpuPlaySystem[];
  /** Those whose particles have an order to be drawn in. */
  readonly blended: readonly GpuPlaySystem[];
  /** The systems (by index) simulated on the CPU beside them: `planner.systems[i]` holds their particles. */
  readonly cpuSystems: ReadonlySet<number>;
  private readonly batches: GpuEffectBatches;
  private readonly own: boolean;
  private readonly batch: GpuEffectBatch;
  private readonly slot: number;
  private needsReset = true;
  private disposed = false;

  constructor(
    readonly effect: EffectDef,
    options: GpuExecutorOptions,
  ) {
    // Compiled with the GPU cap, as the planner is: the batch's buffers hold these capacities.
    const program = compileEffect(effect, { capacityLimit: options.capacityLimit });
    const cpuSystems = cpuSystemsOf(program);
    this.cpuSystems = new Set(cpuSystems);
    this.planner = new EffectInstance(effect, {
      planOnly: true,
      capacityLimit: options.capacityLimit,
      simulate: cpuSystems,
      ...(options.cpuCapacityLimit !== undefined ? { simulateCapacityLimit: options.cpuCapacityLimit } : {}),
      ...(options.params !== undefined ? { params: options.params } : {}),
      ...(options.wind !== undefined ? { wind: options.wind as never } : {}),
      ...(options.mesh !== undefined ? { mesh: options.mesh } : {}),
    });
    this.own = options.batches === undefined;
    this.batches = options.batches ?? new GpuEffectBatches(null, true);
    const perPlay = program.systems.reduce((n, s) => n + (this.cpuSystems.has(s.index) ? 0 : s.capacity), 0);
    const { batch, slot } = this.batches.acquire(effect, batchOptionsKey(options), (slots) => this.batches.batchOf(effect, program, this.cpuSystems, options, slots), perPlay);
    this.batch = batch;
    this.slot = slot;
    batch.setPlay(slot, (key) => this.planner.parameter(key), this.planner.windConfig());
    this.systems = batch.systems.map((s) => ({
      program: s.program,
      capacity: s.capacity,
      sorted: s.sorted,
      state: { node: s.state.part.node, first: s.state.at + slot * s.capacity },
      order: s.order === null ? null : { node: s.order.part.node, first: s.order.at + slot * s.sortSize, size: s.sortSize },
    }));
    this.blended = this.systems.filter((s) => s.sorted);
  }

  /** The camera the depth texture was drawn with (world → view → clip) and its size in pixels. */
  setDepthCamera(camera: THREE.Camera & { near?: number; far?: number }, width: number, height: number): void {
    this.batch.setDepthCamera(camera, width, height);
  }

  get usesDepth(): boolean {
    return this.batch.depth.enabled;
  }

  get diagnostics(): readonly import('@thirdlight/effects').EffectDiagnostic[] {
    return this.planner.diagnostics;
  }

  /** Change public parameters (the planner's, and the slot's constants the passes read at the next dispatch). */
  setParameters(values: Readonly<Record<string, number | readonly number[] | string>>): number {
    const n = this.planner.setParameters(values);
    if (n > 0) this.batch.setPlay(this.slot, (key) => this.planner.parameter(key), this.planner.windConfig());
    return n;
  }

  /** Clears every particle and starts over (the next step clears the slot first). */
  restart(): void {
    this.planner.restart();
    this.needsReset = true;
  }

  /** Every pass this play can run: its batch's. */
  passes(): N[] {
    const { sort } = this.batches;
    const together = sort === null ? [] : [...new Set(this.blended.flatMap((s) => sort.passesFor(s.state.node, s.order!.node, s.order!.size)))];
    return [...this.batches.passesOf(this.batch), ...together];
  }

  /** Its systems whose particles are sorted, as a sort of all plays takes them. */
  sortedSystems(): SortedSystem[] {
    const { layout, floats } = this.batch.table;
    const o = (this.slot * layout.rows + SLOT_ROW.position) * 4;
    const origin = floats.subarray(o, o + 12);
    return this.blended.map((s) => ({ size: s.order!.size, order: s.order!.first, orders: s.order!.node, state: s.state.node, first: s.state.first, capacity: s.capacity, origin: s.program.space === 'world' ? null : origin }));
  }

  /** Apply a pending restart now (clears the slot without a step: the Effect tab's preview seeking to time 0). */
  resetNow(renderer: THREE.WebGPURenderer): void {
    if (!this.needsReset) return;
    const o = this.planner.origins().current;
    writeSlotStep(this.batch.table, this.slot, { dt: 0, time: 0, worldTime: 0, step: 0, flags: SLOT_FLAG_RESET, current: o, previousPosition: o.position, playing: this.planner.spawning() });
    this.batch.systems.forEach((s, j) => writeSlotSpawn(this.batch.table, this.slot, j, s.capacity, undefined));
    this.batch.markStepped(this.slot);
    this.needsReset = false;
    this.batches.flushStep(renderer);
  }

  /** Plan one step and write it into the slot; the batches dispatch it (at once for a batch of its own). */
  step(renderer: THREE.WebGPURenderer, dt: number, input: StepInput): void {
    if (!(dt > 0)) return;
    const before = this.planner.origins().current;
    const playing = this.planner.spawning();
    this.planner.step(dt, input);
    const { current } = this.planner.origins();
    // The reference evaluates the step with the time at its start (cycle time of t0) and its number from there.
    const t0 = this.planner.time - dt;
    const D = this.effect.duration;
    const t = this.batch.table;
    writeSlotStep(t, this.slot, { dt, time: this.effect.loop ? t0 % D : Math.min(t0, D), worldTime: input.worldTime ?? t0, step: this.planner.stepIndex - 1, flags: this.needsReset ? SLOT_FLAG_RESET : SLOT_FLAG_STEP, current, previousPosition: before.position, playing, ...(input.movers !== undefined ? { movers: input.movers } : {}) });
    this.needsReset = false;
    const plans = this.planner.plans();
    this.batch.systems.forEach((s, j) => writeSlotSpawn(t, this.slot, j, s.capacity, plans[s.program.index]));
    this.batch.markStepped(this.slot);
    if (this.own) this.batches.flushStep(renderer);
  }

  /** Before a frame is drawn. Not stepped since it took its slot (a paused frame, the first one), that may still hold an earlier play's particles. */
  settle(renderer: THREE.WebGPURenderer): void {
    if (this.needsReset) this.resetNow(renderer);
  }

  /** Before what `eye` sees is drawn: sort the particles that blend order-dependently for it (with the frame's others). */
  sort(renderer: THREE.WebGPURenderer, eye: THREE.Vector3): void {
    this.settle(renderer);
    if (this.blended.length === 0) return;
    this.batches.requestOrder(this, this.batch);
    if (this.own) this.batches.flushDraw(renderer, eye);
  }

  /** Spawning is over (a finished one-shot or a stop): the player then asks the GPU whether particles remain. */
  get spawning(): boolean {
    return this.planner.alive;
  }

  async living(renderer: THREE.WebGPURenderer): Promise<number> {
    return (await this.livingBySystem(renderer)).reduce((a, n) => a + n, 0);
  }

  /** Living particles per system, by index (GPU systems read back; CPU systems counted now). */
  async livingBySystem(renderer: THREE.WebGPURenderer): Promise<number[]> {
    const free = await Promise.all(this.batch.systems.map((s) => this.batches.freeCounts(renderer, s.counts, s.slots)));
    const out = this.planner.systems.map((s) => s.count);
    this.batch.systems.forEach((s, j) => (out[s.program.index] = s.capacity - free[j]![this.slot]!));
    return out;
  }

  /** Release the slot (`renderer`: the one that ran it, so that what its batch has is freed now; see `releaseStorage`). */
  dispose(renderer?: THREE.WebGPURenderer | null): void {
    if (this.disposed) return;
    this.disposed = true;
    this.batches.release(this, this.batch, this.slot, renderer);
    if (this.own) this.batches.dispose(renderer);
  }
}
