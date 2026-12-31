/**
 * The WebGPU executor of effect graphs — the same semantics as
 * the CPU reference (`@thirdlight/effects`), simulated in TSL compute passes.
 *
 * Per system: storage buffers of `capacity` particles (vec4s: position +
 * age, velocity + lifetime, colour, initial colour, size / initial size /
 * rotation / spin, mass / random / alive; the serial number) and a free
 * list (a stack of dead slots with an atomic count) — the pool: a birth
 * pops a slot, a death pushes it back, so births past the capacity are
 * refused exactly as on the CPU. Each step, per system in the effect's
 * order:
 *
 * 0. with a Flock block, the passes that add its neighbours up
 *    (`effects-gpu-flock.ts`);
 * 1. the update pass (one thread per slot): age, death at the lifetime,
 *    size and colour from their initial values, the Update chain's force and
 *    over-life blocks in chain order, explicit Euler, spin, then collisions
 *    and kills in chain order;
 * 2. the spawn pass (one thread per birth): the CPU plans how many particles
 *    the Spawn chain gives and numbers them (`EffectInstance` in plan-only
 *    mode: rates with their carried fraction, bursts, per metre moved); each
 *    thread pops a slot and runs the Initialize chain with the reference's
 *    random stream (hash of seed, system and serial; mulberry32 draws in the
 *    same order), so a particle starts where the CPU starts it (to float
 *    precision).
 *
 * Draw order for alpha-blended outputs comes from a sort of the slots by
 * view distance (list-sort.ts; back to front, dead slots last), up to
 * `GPU_SORT_LIMIT` slots.
 *
 * What this executor does not run: events between systems (they need
 * particle data back on the CPU: an effect using them plays wholly on the
 * CPU executor, with the reason in the diagnostics). Systems whose particles
 * are used on the CPU — lights, ribbons/trails, mesh-surface shapes — or with
 * more than four origin spawn blocks are simulated on the CPU beside the
 * effect's GPU systems, in the same step (`cpuSystemReason`).
 *
 * Scene-depth collision (`update.collide.depth`) is honoured here only: it
 * reads the previous frame's scene depth (a depth pre-pass the player
 * renders when an effect needs it).
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import { MIN_PARTICLE_LIFETIME, POST_INTEGRATION_BLOCKS, type EffectProgram, type SystemProgram } from '@thirdlight/effects';
import { emptied } from '@thirdlight/shared';

import { releaseStorage } from './dispose';
import { applyInit, applyPost, applyUpdate, worldPointOf, type SharedUniforms, type Space, type ValueCtx } from './effects-gpu-blocks';
import { GpuFlock } from './effects-gpu-flock';
import type { JointPlace, JointSystem } from './effects-gpu-joint';
import { bearParticle, clearParticle, GPU_STATE_FIELDS, moveOn, stepParticle, storedField, type Births, type PlayParticles } from './effects-gpu-particle';
import { blockNumber, type PlayParameter } from './effects-play-values';
import { hash32, type N, type OriginNodes } from './effects-tsl';
import { listSort, type ListSort } from './list-sort';
import type { SharedStorage, StorageRun } from './shared-storage';

/** TSL untyped (see effects-tsl.ts). */
const TSL: N = TSLTyped;
const { Fn, If, float, uint, vec3, select, instanceIndex, uniform } = TSL;

/** Engine limit: slots sorted for alpha blending (a power of two); beyond it alpha particles draw unsorted. */
export const GPU_SORT_LIMIT = 65536;
/** Origin spawn blocks one system may have on the GPU (their runs are rows of the slot table). */
export const MAX_RUNS = 4;
/** A slot's step flags in the slot table: stepped this dispatch, or cleared (every particle dead) before its births. */
export const SLOT_FLAG_STEP = 1;
export const SLOT_FLAG_RESET = 2;

/**
 * Why an effect cannot run on the GPU executor at all (null: it can, maybe
 * with some systems beside it on the CPU — `cpuSystemReason`). Only events
 * tie systems together: a system spawning from another's events needs that
 * system's particles on the CPU, so such an effect runs wholly on the CPU.
 */
export function gpuUnsupportedReason(program: EffectProgram): string | null {
  for (const s of program.systems) {
    for (const b of s.chains.spawn) if (b.type === 'spawn.event') return `system "${s.name}" spawns from events (events between systems run on the CPU executor)`;
  }
  return null;
}

/**
 * Why one system of a GPU-run effect is simulated on the CPU beside the
 * others (null: on the GPU). Its particles are used on the CPU — lights
 * follow them, ribbons join them, mesh-surface shapes sample a mesh there —
 * or it has more spawn blocks than the GPU's per-system uniforms hold.
 * Reading such a system back from the GPU would cost a buffer map a frame
 * and show it a frame late; these systems hold few particles, so the CPU
 * simulates them in the same step instead (`EffectInstance`'s `simulate`).
 */
export function cpuSystemReason(s: SystemProgram): string | null {
  for (const b of s.chains.output) {
    if (b.type === 'output.light') return `system "${s.name}" drives lights (its particles are simulated on the CPU)`;
    if (b.type === 'output.ribbon') return `system "${s.name}" draws ribbons/trails (their points are built on the CPU)`;
  }
  for (const b of s.chains.initialize) if (b.type === 'init.position.mesh') return `system "${s.name}" samples a mesh surface (on the CPU)`;
  if (s.chains.spawn.length > MAX_RUNS) return `system "${s.name}" has more than ${MAX_RUNS} spawn blocks`;
  return null;
}

/**
 * Why each system of an effect run by this executor is simulated on the CPU
 * (null: on the GPU): what must run there (`cpuSystemReason`). Small systems
 * stay on the GPU too: every play of an effect shares its passes
 * (`effects-gpu-batch.ts`), so a system costs no dispatch of its own.
 */
export function cpuSystemReasons(program: EffectProgram): (string | null)[] {
  return program.systems.map((s) => cpuSystemReason(s));
}

/** The systems (by index) of a GPU-run effect simulated on the CPU. */
export function cpuSystemsOf(program: EffectProgram): number[] {
  return cpuSystemReasons(program).flatMap((r, i) => (r !== null ? [i] : []));
}

/**
 * Particle state of one system. The six vec4 fields live interleaved in one
 * storage buffer (6 vec4 per slot: WebGPU guarantees only 8 storage buffers
 * per shader stage), the same for every system of every effect: what draws
 * them binds one buffer (`GpuParticleMemory`). Each field is a view of this
 * system's run in it, with `.element(i)`.
 */
export interface GpuParticleBuffers {
  posAge: N;
  velLife: N;
  color: N;
  baseColor: N;
  sizeRot: N;
  massRand: N;
  serial: N;
  dead: N;
  deadCount: N;
}
/** Where the particles of every system lie, and the order those are drawn in that blend. */
export interface GpuParticleMemory {
  readonly state: SharedStorage;
  readonly order: SharedStorage;
  /** Each system's free lists and, behind them, its particles' serial numbers. */
  readonly lists: SharedStorage;
  /** How many places are free in each slot of each system. */
  readonly counts: SharedStorage;
  /** The system among those one pass moves (null: it needs passes of its own). */
  join(program: SystemProgram, seed: number, slots: number, place: JointPlace): JointSystem | null;
  /** The systems of all effects are sorted together (`effects-sort.ts`): none has a sort of its own. */
  readonly sortedTogether: boolean;
}

/** How much longer than its last particle can live a system is thought to have one (seconds): the graphics card adds a life up in rounded steps. */
const LIFE_MARGIN = 0.25;

/** The longest a particle of `sys` stays in a play with these parameters, in seconds (Infinity: not known). */
export function longestLife(sys: SystemProgram, parameter: PlayParameter): number {
  const longest = sys.chains.initialize.filter((b) => b.type === 'init.lifetime').flatMap((b) => ['min', 'max'].map((k) => blockNumber(sys, b, k, parameter) ?? Infinity));
  // (One no block gives a life has a second.)
  return longest.length === 0 ? 1 : Math.max(MIN_PARTICLE_LIFETIME, ...longest);
}

/**
 * What a batch's systems read of each slot (a play): its effect-wide values
 * (`shared(slot)`, as vars declared where it is called) and this system's
 * births this step (`spawn(slot)`), from the batch's slot table.
 */
export interface GpuSlotReader {
  shared(slot: N): SharedUniforms;
  /** The step's flags (0 idle, 1 step, 2 clear the slot first: `SLOT_FLAG_*`). */
  flags(slot: N): N;
  /** The step's number (`SlotStep.step`). */
  step(slot: N): N;
  /** Births this step: count, first serial number and the origin spawn blocks' runs (start, count, distance). */
  spawn(slot: N, gpuIndex: number): { count: N; serialBase: N; runs: N[] };
}

const NONE: readonly N[] = [];

/** The passes, each run for its first `threads` threads: a batch has room for dozens of plays and mostly holds one or two. */
function over(passes: N[], threads: number): N[] {
  for (const pass of passes) pass.count = threads;
  return passes;
}

/**
 * One system of an effect for every play of a batch: each play owns a slot
 * of `capacity` particles in the same buffers, and one dispatch steps the
 * slots in use (a thread per particle; idle slots return at once).
 */
export class GpuSystem {
  readonly capacity: number;
  readonly slots: number;
  readonly buffers: GpuParticleBuffers;
  readonly sorted: boolean;
  /** The passes that move its particles on and give birth to them (null: the ones all systems share do, as `joint` tells them). */
  private readonly own: { readonly update: N; readonly spawn: N } | null;
  readonly joint: JointSystem | null;
  /** Its particles' run of the shared state, slot after slot, and that of the order they are drawn in (null: they have none), `sortSize` a slot. */
  readonly state: StorageRun;
  readonly order: StorageRun | null;
  private readonly lists: StorageRun;
  /** Its slots' run of the shared counts of free places. */
  readonly counts: StorageRun;
  /** Each slot's longest life of a particle, and for how much longer one of its particles may live (seconds). */
  private readonly longest: Float64Array;
  private readonly left: Float64Array;
  /** The slots whose particles the next step moves on or clears. */
  private moving = new Set<number>();
  /** What puts each slot's particles into the order they are drawn in (null: they have none). */
  private readonly sort: ListSort | null;
  readonly sortSize: number;
  /** What its particles read of those near them (its Flock block; null: none). */
  private readonly flock: GpuFlock | null;

  constructor(
    readonly program: SystemProgram,
    private readonly reader: GpuSlotReader,
    /** This system's place among its effect's GPU systems (its row in the slot table). */
    private readonly gpuIndex: number,
    effectSeed: number,
    sorted: boolean,
    slots: number,
    /** Where the particles are seen from that are sorted next (a buffer of one vec4). */
    eye: N,
    private readonly memory: GpuParticleMemory,
  ) {
    const C = program.capacity;
    this.capacity = C;
    this.slots = slots;
    const T = C * slots;
    this.longest = new Float64Array(slots).fill(Infinity);
    this.left = new Float64Array(slots);
    // (Each slot is cleared by its play's first step: its run may hold what another system left.)
    this.state = memory.state.take(T);
    this.lists = memory.lists.take(2 * T);
    this.counts = memory.counts.take(slots);
    const first = uniform(this.state.at, 'uint');
    const behind = (run: StorageRun, at: number): N => {
      const from = uniform(at, 'uint');
      return { element: (i: N): N => run.part.node.element(from.add(uint(i))) };
    };
    const field = (k: number): N => ({ element: (i: N): N => storedField(this.state.part.node, first.add(uint(i)), k) });
    this.buffers = {
      posAge: field(GPU_STATE_FIELDS.posAge),
      velLife: field(GPU_STATE_FIELDS.velLife),
      color: field(GPU_STATE_FIELDS.color),
      baseColor: field(GPU_STATE_FIELDS.baseColor),
      sizeRot: field(GPU_STATE_FIELDS.sizeRot),
      massRand: field(GPU_STATE_FIELDS.massRand),
      serial: behind(this.lists, this.lists.at + T),
      dead: behind(this.lists, this.lists.at),
      deadCount: behind(this.counts, this.counts.at),
    };
    this.sorted = sorted && C <= GPU_SORT_LIMIT;
    this.sortSize = this.sorted ? 2 ** Math.ceil(Math.log2(Math.max(2, C))) : 0;
    const b = this.buffers;
    this.flock =
      program.flock === null
        ? null
        : new GpuFlock(program.flock, C, slots, { alive: (i) => b.massRand.element(i).z.greaterThan(0.5), position: (i) => b.posAge.element(i).xyz, velocity: (i) => b.velLife.element(i).xyz }, { stepping: (slot) => this.stepping(reader.flags(slot).toVar()), step: (slot) => reader.step(slot) });
    this.joint = memory.join(program, effectSeed, slots, { state: this.state, lists: this.lists, counts: this.counts });
    this.own = this.joint !== null ? null : { update: this.buildUpdate(effectSeed)().compute(T).setName('tl-effects-own-move'), spawn: this.buildSpawn(effectSeed)().compute(T).setName('tl-effects-own-birth') };
    this.order = this.sorted ? memory.order.take(this.sortSize * slots) : null;
    this.sort = this.order === null || memory.sortedTogether ? null : listSort(this.sortSize, slots, (slot, local) => this.nearness(slot, local, eye), { node: this.order.part.node, at: uniform(this.order.at, 'uint') });
  }

  /** A pass's thread → its slot and the particle's index in the slot (`per` threads a slot). */
  private slotOf(per: number): { slot: N; local: N } {
    const slot = instanceIndex.div(uint(per)).toVar();
    return { slot, local: instanceIndex.sub(slot.mul(uint(per))).toVar() };
  }

  /** Whether a slot with these flags steps its particles (not idle, not cleared). */
  private stepping(flags: N): N {
    return flags.greaterThan(0.5).and(flags.lessThan(SLOT_FLAG_STEP + 0.5));
  }

  /** Where the particles move of the slot whose values these are. */
  private space(origin: OriginNodes): Space {
    return this.program.space === 'world' ? { effect: origin, inWorld: null } : { effect: null, inWorld: origin };
  }

  /** The particles of a slot. */
  private particles(slot: N): PlayParticles {
    const b = this.buffers;
    const first = slot.mul(uint(this.capacity)).toVar();
    const of = (buffer: N) => (i: N): N => buffer.element(first.add(i));
    return { capacity: this.capacity, field: (name, i) => of(b[name])(i), serial: of(b.serial), dead: of(b.dead), deadCount: b.deadCount.element(slot) };
  }

  private buildUpdate(effectSeed: number): N {
    const sys = this.program;
    const chain = sys.chains.update;
    const { flock } = this;
    return Fn(() => {
      const { slot, local } = this.slotOf(this.capacity);
      const sh = this.reader.shared(slot);
      const flags = this.reader.flags(slot).toVar();
      const of = this.particles(slot);
      If(flags.greaterThan(SLOT_FLAG_STEP + 0.5), () => {
        clearParticle(of, local);
      });
      const age = (older: N): N => (sys.held ? select(sh.playing.greaterThan(0.5), float(0), older) : older);
      stepParticle(of, local, this.stepping(flags), sh.dt, age, (p, serial, killed) => {
        const seed = hash32(uint(effectSeed >>> 0), uint(sys.index), serial).toVar();
        const ctx: ValueCtx = { sys, shared: sh, seed, p, space: this.space(sh.origin), flock: flock === null ? null : { view: (q) => flock.read(slot, q.pos, q.from), radius: flock.spec.radius } };
        const m = TSL.max(float(1e-4), p.mass);
        for (const blk of chain) if (!POST_INTEGRATION_BLOCKS.has(blk.type)) applyUpdate(blk, ctx, m);
        moveOn(p, sh.dt);
        for (const blk of chain) {
          if (!POST_INTEGRATION_BLOCKS.has(blk.type)) continue;
          If(killed.not(), () => {
            applyPost(blk, ctx, killed);
          });
        }
      });
    });
  }

  private buildSpawn(effectSeed: number): N {
    const sys = this.program;
    return Fn(() => {
      const { slot, local: k } = this.slotOf(this.capacity);
      const sh = this.reader.shared(slot);
      const plan = this.reader.spawn(slot, this.gpuIndex);
      If(float(k).lessThan(plan.count), () => {
        const births: Births = {
          serialBase: plan.serialBase,
          runs: plan.runs,
          seed: (serial) => hash32(uint(effectSeed >>> 0), uint(sys.index), serial),
          at: (t) => (sys.space === 'world' ? TSL.mix(sh.prevPosition, sh.origin.position, t) : vec3(0)),
        };
        bearParticle(this.particles(slot), k, births, (p, seed, rng) => {
          const ctx: ValueCtx = { sys, shared: sh, seed, p, space: this.space(sh.origin), flock: null };
          for (const blk of sys.chains.initialize) applyInit(blk, ctx, rng);
        });
      });
    });
  }

  /** What particle `local` of a slot is sorted by: how far it is from the eye, the farthest first, and dead ones last. */
  private nearness(slot: N, local: N, eye: N): N {
    const b = this.buffers;
    const C = this.capacity;
    const space = this.space(this.reader.shared(slot).origin);
    const key = float(3.4e38).toVar();
    If(local.lessThan(uint(C)), () => {
      const g = slot.mul(uint(C)).add(local);
      const alive = b.massRand.element(g).z.greaterThan(0.5);
      const world = worldPointOf(space, b.posAge.element(g).xyz);
      key.assign(select(alive, TSL.length(world.sub(eye.element(uint(0)).xyz)).negate(), float(3.0e38)));
    });
    return key;
  }

  /** The play in `slot` has these parameters from now on. */
  setPlay(slot: number, parameter: PlayParameter): void {
    this.longest[slot] = longestLife(this.program, parameter);
    this.joint?.setPlay(slot, parameter);
  }

  /** The next step of `slot`: its particles are cleared or grow `dt` older (unless they are `held`), then so many are born. */
  plan(slot: number, step: { clear: boolean; dt: number; held: boolean; births: number }): void {
    const left = this.left[slot]!;
    if (step.clear || left > 0) this.moving.add(slot);
    this.left[slot] = step.clear ? 0 : step.held && this.program.held ? left : left - step.dt;
    if (step.births > 0) this.left[slot] = Math.max(this.left[slot]!, this.longest[slot]! + LIFE_MARGIN);
  }

  /** Whether a particle of the play in `slot` may be alive once the planned step is done. */
  mayLive(slot: number): boolean {
    return this.left[slot]! > 0;
  }

  /** Whether the planned step has particles of `slot` to move on or to clear. */
  moves(slot: number): boolean {
    return this.moving.has(slot);
  }

  /** The planned step is done. */
  stepDone(): void {
    this.moving = emptied(this.moving);
  }

  /** The planned step's own passes over the first `slots` slots: the flock's neighbours added up, update (and clears), then the births (none are planned: `births` false). */
  stepPasses(slots: number, births: boolean): N[] {
    if (this.own === null) return [];
    const { update, spawn } = this.own;
    const moves = this.moving.size > 0;
    return [...(moves ? (this.flock?.stepPasses(slots) ?? []) : []), ...over([...(moves ? [update] : []), ...(births ? [spawn] : [])], slots * this.capacity)];
  }

  /** It reads the slot table: its passes of its own do, or its sort. */
  get readsTable(): boolean {
    return this.own !== null || this.sort !== null;
  }

  /** The passes that sort the first `slots` slots back to front (alpha-blended outputs; none: unsorted), in order. */
  sortPasses(slots: number): readonly N[] {
    this.sort?.over(slots);
    return this.sort?.passes ?? NONE;
  }

  /** Every pass of its own the system can run. */
  passes(): N[] {
    return [...(this.flock?.passes() ?? []), ...(this.own === null ? NONE : [this.own.update, this.own.spawn]), ...(this.sort?.passes ?? NONE)];
  }

  dispose(renderer?: THREE.WebGPURenderer | null): void {
    for (const n of this.passes()) n.dispose?.();
    this.flock?.dispose(renderer);
    const buffers = [...(this.sort?.buffers ?? NONE)].map((b) => (b as N | null)?.value ?? null);
    for (const b of buffers) b?.dispose?.();
    releaseStorage(renderer, buffers);
    this.joint?.dispose();
    const T = this.capacity * this.slots;
    this.memory.state.give(this.state, T);
    this.memory.lists.give(this.lists, 2 * T);
    this.memory.counts.give(this.counts, this.slots);
    if (this.order !== null) this.memory.order.give(this.order, this.sortSize * this.slots);
  }
}
