/**
 * Two passes for the particles of all effects: one moves them on, one gives
 * birth to them.
 *
 * A pass writes the particles' buffer, so the graphics card ends each before
 * it begins the next, and that wait is most of what a small pass costs. A
 * town's fires, smoke, dust and sparks are some sixty systems of a few dozen
 * particles, and with passes of its own for each the waits came to many times
 * the work. Here a step has one list of jobs, a system of a play each, and
 * every group of 64 threads is told which job it works on. A system's chains
 * are numbers as well: which block comes next, and what it is given. So one
 * program runs any of them, and it is compiled once.
 *
 * It does what a system's own passes do, block by block (both are written by
 * effects-gpu-blocks.ts and effects-gpu-particle.ts), with the same random
 * numbers. A system has passes of its own when a block of it needs more than
 * numbers (a flock's cells, the scene's depth, who moves about) or when what
 * is wired to one differs from particle to particle ({@link jointChains}).
 *
 * Only what has particles is a job: a play whose sparks are out costs its
 * smoke, and a slot nobody plays in costs nothing.
 */
import * as TSLTyped from 'three/tsl';
import * as THREE from 'three/webgpu';

import { grownCapacity } from '@thirdlight/shared';
import { POST_INTEGRATION_BLOCKS, Rng, type CompiledNode, type SystemProgram } from '@thirdlight/effects';

import { releaseStorage } from './dispose';
import { applyInit, applyPost, applyUpdate, axisBasis, type Block, type ParticleVars, type SharedUniforms, type StoredBlock, type ValueCtx } from './effects-gpu-blocks';
import { bearParticle, clearParticle, GPU_STATE_FIELDS, moveOn, stepParticle, storedField, type PlayParticles } from './effects-gpu-particle';
import { blockColor, blockNumber, blockVector, type PlayParameter } from './effects-play-values';
import { hash32, linearOf, permutationTable, TslNoise, type N, type OriginNodes } from './effects-tsl';
import { Runs, type StoragePart } from './shared-storage';

/** TSL untyped (see effects-tsl.ts). */
const TSL: N = TSLTyped;
const { Fn, If, Loop, Break, Switch, float, int, uint, vec3, vec4, instanceIndex, instancedArray, select } = TSL;

/** The page's switch: `?effectsJoint=off` gives every system passes of its own. */
export const EFFECTS_JOINT_URL_PARAM = 'effectsJoint';

/** Threads of a group, all of one job. */
const GROUP = 64;

/** What a block is given, and how many numbers that is (a curve's and a gradient's come last: they have as many as they need). */
type Kind = 'num' | 'vec' | 'color' | 'axis' | 'curve' | 'gradient';
const WIDTH = { num: 1, vec: 3, color: 4, axis: 9, curve: 0, gradient: 0 } as const;

interface JointBlock {
  readonly type: string;
  readonly values: Readonly<Record<string, Kind>>;
  /** The field its program is written by, and the value it has here (null: any but those the others of this type name). */
  readonly by?: readonly [field: string, value: unknown];
}

/** The block once for `value` of the field, once for any other. */
const either = (type: string, field: string, value: unknown, values: JointBlock['values']): JointBlock[] => [
  { type, values, by: [field, value] },
  { type, values, by: [field, null] },
];

const UPDATE_BLOCKS: readonly JointBlock[] = [
  { type: 'update.gravity', values: { acceleration: 'vec' } },
  { type: 'update.drag', values: { coefficient: 'num' } },
  { type: 'update.wind', values: { influence: 'num' } },
  { type: 'update.size.curve', values: { curve: 'curve' } },
  ...either('update.color.gradient', 'mode', 'set', { gradient: 'gradient' }),
  { type: 'update.turbulence', values: { frequency: 'num', speed: 'num', strength: 'num', octaves: 'num' } },
  { type: 'update.vortex', values: { center: 'vec', axis: 'vec', strength: 'num', pull: 'num' } },
  { type: 'update.attractor', values: { position: 'vec', radius: 'num', strength: 'num' } },
  { type: 'update.contain', values: { center: 'vec', size: 'vec', margin: 'num', strength: 'num' } },
  { type: 'update.velocity.curve', values: { curve: 'curve' } },
  ...either('update.collide.plane', 'kill', true, { point: 'vec', normal: 'vec', friction: 'num', bounce: 'num', lifetimeLoss: 'num' }),
  { type: 'update.kill.plane', values: { point: 'vec', normal: 'vec' } },
  ...either('update.kill.sphere', 'mode', 'outside', { center: 'vec', radius: 'num' }),
  ...either('update.kill.box', 'mode', 'inside', { center: 'vec', size: 'vec' }),
  { type: 'update.kill.speed', values: { speed: 'num' } },
];
/** The code of the step between the blocks before it and those after it: the move itself. */
const MOVE = UPDATE_BLOCKS.length;

const INIT_BLOCKS: readonly JointBlock[] = [
  { type: 'init.position.point', values: { offset: 'vec' } },
  ...either('init.position.sphere', 'surface', true, { center: 'vec', radius: 'num' }),
  ...either('init.position.box', 'surface', true, { center: 'vec', size: 'vec' }),
  ...either('init.position.circle', 'edge', true, { center: 'vec', radius: 'num', axis: 'axis' }),
  { type: 'init.position.cone', values: { center: 'vec', radius: 'num', angle: 'num', axis: 'axis' } },
  { type: 'init.position.line', values: { start: 'vec', end: 'vec' } },
  { type: 'init.velocity', values: { min: 'vec', max: 'vec' } },
  { type: 'init.velocity.direction', values: { speedMin: 'num', speedMax: 'num' } },
  { type: 'init.lifetime', values: { min: 'num', max: 'num' } },
  { type: 'init.size', values: { min: 'num', max: 'num' } },
  { type: 'init.color', values: { color: 'color' } },
  { type: 'init.color.gradient', values: { gradient: 'gradient' } },
  { type: 'init.rotation', values: { angleMin: 'num', angleMax: 'num', spinMin: 'num', spinMax: 'num' } },
  { type: 'init.mass', values: { min: 'num', max: 'num' } },
];

function codeOf(blocks: readonly JointBlock[], b: CompiledNode): number {
  return blocks.findIndex((j) => j.type === b.type && (j.by === undefined || j.by[1] === null || b.fields[j.by[0]] === j.by[1]));
}

/** A curve: how many segments, where it begins, its value there and at its end; a segment's start, its value, the way to the next one, its end and its length. */
function curveNumbers(keys: readonly number[]): number[] {
  const n = keys.length >> 1;
  if (n === 0) return [0, 0, 0, 0];
  const out = [n - 1, keys[0]!, keys[1]!, keys[n * 2 - 1]!];
  for (let i = 1; i < n; i++) {
    const [t0, v0, t1, v1] = keys.slice(i * 2 - 2, i * 2 + 2) as [number, number, number, number];
    out.push(...(t1 > t0 ? [t0, v0, v1 - v0, t1, t1 - t0] : [t0, v1, 0, t1, 1]));
  }
  return out;
}
const CURVE = { head: 4, segment: 5 } as const;

/** A gradient: how many segments, where it begins, its colour there and at its end; a segment's start, its end, its length and both colours. */
function gradientNumbers(stops: readonly number[]): number[] {
  const n = Math.floor(stops.length / 5);
  const at = (i: number): number[] => (n === 0 ? [1, 1, 1, 1] : stops.slice(i * 5 + 1, i * 5 + 5));
  const out = [Math.max(0, n - 1), stops[0] ?? 0, ...at(0), ...at(n - 1)];
  for (let i = 1; i < n; i++) {
    const [t0, t1] = [stops[(i - 1) * 5]!, stops[i * 5]!];
    out.push(t0, t1, t1 > t0 ? t1 - t0 : 1, ...at(t1 > t0 ? i - 1 : i), ...at(i));
  }
  return out;
}
const GRADIENT = { head: 10, segment: 11 } as const;

/** What a block is given in a play, in numbers (null: it is not the same for all its particles). */
function valuesOf(sys: SystemProgram, b: CompiledNode, key: string, kind: Kind, parameter: PlayParameter): readonly number[] | null {
  switch (kind) {
    case 'num': {
      const v = blockNumber(sys, b, key, parameter);
      // (Octaves are counted.)
      return v === null ? null : [key === 'octaves' ? Math.round(v) : v];
    }
    case 'vec':
      return blockVector(sys, b, key, parameter);
    case 'color':
      return blockColor(sys, b, key, parameter);
    case 'axis':
      return axisBasis(String(b.fields[key])).flat();
    case 'curve':
      return curveNumbers(b.fields[key] as number[]);
    case 'gradient':
      return gradientNumbers(b.fields[key] as number[]);
  }
}

/** A chain in numbers: how many blocks, then each one's code, how far on the next one is, and what it is given (null: it has one that takes more than numbers). */
function chainNumbers(sys: SystemProgram, chain: readonly CompiledNode[], blocks: readonly JointBlock[], parameter: PlayParameter): number[] | null {
  const out = [chain.length];
  for (const b of chain) {
    if (b.type === '') {
      out.push(MOVE, 2);
      continue;
    }
    const code = codeOf(blocks, b);
    if (code < 0) return null;
    const given: number[] = [];
    for (const [key, kind] of Object.entries(blocks[code]!.values)) {
      const v = valuesOf(sys, b, key, kind, parameter);
      if (v === null) return null;
      given.push(...v);
    }
    out.push(code, given.length + 2, ...given);
  }
  return out;
}

/** The place of the move among the blocks. */
const THE_MOVE = { type: '' } as CompiledNode;

/** Both chains of a system in numbers, for a play with these parameters (null: it needs passes of its own). */
export function jointChains(sys: SystemProgram, parameter: PlayParameter): { readonly update: number[]; readonly init: number[] } | null {
  const after = (b: CompiledNode): boolean => POST_INTEGRATION_BLOCKS.has(b.type);
  const chain = sys.chains.update;
  const update = chainNumbers(sys, [...chain.filter((b) => !after(b)), THE_MOVE, ...chain.filter(after)], UPDATE_BLOCKS, parameter);
  const init = chainNumbers(sys, sys.chains.initialize, INIT_BLOCKS, parameter);
  return update === null || init === null || sys.flock !== null ? null : { update, init };
}

/** A block of whatever play: its numbers begin at `at` of `numbers`. */
function storedBlock(block: JointBlock, numbers: N, at: N, noise: TslNoise): Block {
  const places = new Map<string, number>();
  let end = 0;
  for (const [key, kind] of Object.entries(block.values)) {
    places.set(key, end);
    end += WIDTH[kind];
  }
  const read = (key: string, k = 0): N => numbers.element(at.add(uint(places.get(key)! + k)));
  const three = (key: string, k = 0): N => vec3(read(key, k), read(key, k + 1), read(key, k + 2)).toVar();
  /** The first of a list of segments that ends at `t` or after it: `found` is told where its numbers are. */
  const segments = (key: string, t: N, { head, segment }: { head: number; segment: number }, endAt: number, first: () => void, found: (n: (k: number) => N) => void): void => {
    If(t.lessThanEqual(read(key, 1)), first).Else(() => {
      Loop({ start: uint(0), end: uint(read(key)), type: 'uint', condition: '<', name: 'segment' }, ({ segment: i }: Record<string, N>) => {
        const from = at.add(uint(places.get(key)! + head)).add(i.mul(uint(segment))).toVar();
        const n = (k: number): N => numbers.element(from.add(uint(k)));
        If(t.lessThanEqual(n(endAt)), () => {
          found(n);
          Break();
        });
      });
    });
  };
  const stored: StoredBlock = {
    num: (key) => read(key),
    vec: (key) => three(key),
    color: (key) => vec4(read(key, 0), read(key, 1), read(key, 2), read(key, 3)),
    basis: (key) => [three(key, 0), three(key, 3), three(key, 6)],
    noise,
    curve: (key, when) => {
      const t = when.toVar();
      const out = float(read(key, 3)).toVar();
      segments(key, t, CURVE, 3, () => void out.assign(read(key, 2)), (n) => void out.assign(n(1).add(n(2).mul(t.sub(n(0))).div(n(4)))));
      return out;
    },
    gradient: (key, when) => {
      const t = when.toVar();
      const four = (n: (k: number) => N, k: number): N => vec4(n(k), n(k + 1), n(k + 2), n(k + 3));
      const own = (k: number): N => read(key, k);
      const out = four(own, 6).toVar();
      segments(key, t, GRADIENT, 1, () => void out.assign(four(own, 2)), (n) => void out.assign(TSL.mix(four(n, 3), four(n, 7), t.sub(n(0)).div(n(2)))));
      return linearOf(out);
    },
  };
  const fields = block.by === undefined ? {} : { [block.by[0]]: block.by[1] };
  return { type: block.type, fields: fields as Block['fields'], wired: {}, stored };
}

/** A job's rows (vec4). Where a system's particles do not move in the world, `effect` is nowhere and turned no way, else `inWorld` is. */
const ROW = { time: 0, effect: 1, inWorld: 4, before: 7, wind: 8, gust: 9, system: 10, seeds: 11, births: 12, runs: 13 } as const;
const RUNS = 4;
const ROWS = ROW.runs + RUNS;

/** One system of one play, for a step. */
export interface JointStep {
  readonly system: JointSystem;
  readonly slot: number;
  /** The plays' numbers; what this one is lies in them, each part from its own place on (every play is asked at every step: no part of an array is made for one). */
  readonly floats: Float32Array;
  /** The step's seconds, the effect's time and the world's. */
  readonly time: number;
  readonly duration: number;
  /** Its particles grow older. */
  readonly ages: boolean;
  /** Position (3), rotation (4) and scale (3) of the play, and where it was. */
  readonly position: number;
  readonly rotation: number;
  readonly scale: number;
  readonly before: number;
  /** Direction (3) and strength; gust, its frequency, turbulence. */
  readonly wind: number;
  readonly gust: number;
  /** Clear its particles first. */
  readonly clear: boolean;
  /** Its particles are moved on or cleared (else it only has births). */
  readonly moves: boolean;
  readonly births: number;
  readonly serialBase: number;
  /** `RUNS` rows: start, count, distance. */
  readonly runs: number;
}

/** Writes row `r` of the job that begins at `o`. */
function put(f: Float32Array, o: number, r: number, a: number, b: number, c: number, d: number): void {
  const i = o + r * 4;
  f[i] = a;
  f[i + 1] = b;
  f[i + 2] = c;
  f[i + 3] = d;
}

/** Writes the play's place into three rows from row `r` on (null: the origin, upright, of size 1), with `a` behind the position and `b` behind the scale. */
function putPlace(f: Float32Array, o: number, r: number, s: JointStep | null, a: number, b: number): void {
  if (s === null) {
    put(f, o, r, 0, 0, 0, a);
    put(f, o, r + 1, 0, 0, 0, 1);
    put(f, o, r + 2, 1, 1, 1, b);
    return;
  }
  const { floats: t, position: p, rotation: q, scale: k } = s;
  put(f, o, r, t[p]!, t[p + 1]!, t[p + 2]!, a);
  put(f, o, r + 1, t[q]!, t[q + 1]!, t[q + 2]!, t[q + 3]!);
  put(f, o, r + 2, t[k]!, t[k + 1]!, t[k + 2]!, b);
}

/** Where a system's particles lie: its first in each buffer (the serial numbers behind the free lists). */
export interface JointPlace {
  readonly state: { readonly part: StoragePart; readonly at: number };
  readonly lists: { readonly part: StoragePart; readonly at: number };
  readonly counts: { readonly part: StoragePart; readonly at: number };
}

/** A system these passes run: where the numbers of its chains lie, once for all its plays or once for each. */
export class JointSystem {
  private readonly at: number;
  private readonly size: number;
  private readonly init: number;
  /** Some number of it depends on the play's parameters. */
  private readonly each: boolean;
  private readonly noise: number;
  private readonly total: number;

  constructor(
    private readonly joint: EffectsJoint,
    readonly program: SystemProgram,
    readonly seed: number,
    readonly slots: number,
    readonly place: JointPlace,
  ) {
    const { update, init } = jointChains(program, () => null)!;
    this.init = update.length;
    this.size = update.length + init.length;
    this.each = [...program.nodes.values()].some((n) => n.type === 'value.parameter');
    const noise = program.chains.update.some((b) => b.type === 'update.turbulence');
    const chains = this.size * (this.each ? slots : 1);
    this.total = chains + (noise ? 512 : 0);
    this.at = joint.numbers.take(this.total);
    this.noise = this.at + chains;
    joint.numbers.write(this.at, [...update, ...init]);
    if (noise) {
      const rng = (s: number): (() => number) => {
        const r = new Rng(s);
        return () => r.next();
      };
      joint.numbers.write(this.noise, permutationTable(seed, rng));
    }
  }

  /** The play in `slot` has these parameters from now on. */
  setPlay(slot: number, parameter: PlayParameter): void {
    if (!this.each) return;
    const { update, init } = jointChains(this.program, parameter)!;
    this.joint.numbers.write(this.at + slot * this.size, [...update, ...init]);
  }

  /** Where the numbers of a slot's Update and Initialize chains and of its noise begin. */
  numbersOf(slot: number): [update: number, init: number, noise: number] {
    const at = this.at + (this.each ? slot * this.size : 0);
    return [at, at + this.init, this.noise];
  }

  dispose(): void {
    this.joint.numbers.give(this.at, this.total);
  }
}

/** Numbers written here and read by the passes; what was written since they last ran goes up alone. */
class Numbers {
  readonly node: N;
  private array: Float32Array;
  private readonly runs: Runs;
  private readonly changed: { start: number; count: number }[] = [];

  constructor(
    start: number,
    private readonly renderer: THREE.WebGPURenderer | null,
    private readonly grown: () => void,
  ) {
    this.array = new Float32Array(start);
    this.runs = new Runs(start);
    this.node = instancedArray(this.array, 'float');
    (this.node.value as THREE.BufferAttribute).name = 'tl-effect-numbers';
  }

  take(count: number): number {
    const at = this.runs.take(count);
    if (at !== null) return at;
    const length = grownCapacity(this.array.length, this.runs.lengthFor(count), this.array.length);
    const array = new Float32Array(length);
    array.set(this.array);
    this.array = replaceBuffer(this.node, array, this.renderer) as Float32Array;
    this.runs.grow(length);
    this.changed.length = 0;
    this.grown();
    return this.runs.take(count)!;
  }

  give(at: number, count: number): void {
    this.runs.give(at, count);
  }

  write(at: number, values: ArrayLike<number>): void {
    this.array.set(values, at);
    this.changed.push({ start: at, count: values.length });
  }

  /** The buffer, if anything was written since this was last asked. */
  sent(): THREE.BufferAttribute[] {
    if (this.changed.length === 0) return [];
    const buffer = this.node.value as THREE.BufferAttribute;
    buffer.clearUpdateRanges();
    for (const c of this.changed) buffer.addUpdateRange(c.start, c.count);
    this.changed.length = 0;
    return [buffer];
  }
}

/** Give a storage node a buffer of `array` in place of its own. */
function replaceBuffer(node: N, array: Float32Array | Uint32Array, renderer: THREE.WebGPURenderer | null): Float32Array | Uint32Array {
  const old = node.value as THREE.StorageInstancedBufferAttribute;
  const next = new THREE.StorageInstancedBufferAttribute(array, old.itemSize);
  next.name = old.name;
  node.value = next;
  releaseStorage(renderer, [old]);
  return array;
}

/** The halves of a 32-bit number: a float holds either exactly. */
const high = (n: number): number => (n >>> 16) & 0xffff;
const low = (n: number): number => n & 0xffff;
const whole = (hi: N, lo: N): N => uint(hi).shiftLeft(uint(16)).bitOr(uint(lo));

/** The two passes, and the step they are to run next. */
export class EffectsJoint {
  readonly numbers: Numbers;
  readonly updatePass: N;
  readonly birthPass: N;
  /** The step's jobs, `ROWS` each. */
  private readonly jobs: N;
  private jobRows = new Float32Array(128 * ROWS * 4);
  private jobCount = 0;
  /** Which job each group works on and its first thread's particle: how many groups move particles and how many give birth, then a pair for each. */
  private readonly work: N;
  private workWords = new Uint32Array(1024);
  private readonly moving: number[] = [];
  private readonly bearing: number[] = [];
  /** How many groups the passes have: those beyond the step's end at once. It only grows, so that the passes stay as they were recorded. */
  private groups = 64;

  constructor(
    private readonly state: StoragePart,
    private readonly lists: StoragePart,
    private readonly counts: StoragePart,
    private readonly renderer: THREE.WebGPURenderer | null,
    /** A buffer was replaced by a larger one. */
    private readonly grown: () => void = () => undefined,
  ) {
    this.numbers = new Numbers(16384, renderer, grown);
    this.jobs = instancedArray(this.jobRows, 'vec4');
    this.work = instancedArray(this.workWords, 'uint');
    (this.jobs.value as THREE.BufferAttribute).name = 'tl-effect-jobs';
    (this.work.value as THREE.BufferAttribute).name = 'tl-effect-work';
    this.updatePass = this.buildUpdate()().compute(this.groups * GROUP, [GROUP]).setName('tl-effects-move');
    this.birthPass = this.buildBirth()().compute(this.groups * GROUP, [GROUP]).setName('tl-effects-birth');
  }

  /** The system, run by these passes from now on (null: it needs passes of its own, or its particles are not in the buffers these have). */
  join(program: SystemProgram, seed: number, slots: number, place: JointPlace): JointSystem | null {
    if (place.state.part !== this.state || place.lists.part !== this.lists || place.counts.part !== this.counts) return null;
    if (jointChains(program, () => null) === null) return null;
    return new JointSystem(this, program, seed, slots, place);
  }

  /** One more job of the next step. */
  add(s: JointStep): void {
    const job = this.jobCount++;
    if (this.jobCount * ROWS * 4 > this.jobRows.length) {
      const larger = new Float32Array(this.jobRows.length * 2);
      larger.set(this.jobRows);
      this.jobRows = larger;
    }
    const { system: sys, slot, floats: t } = s;
    const { program, place } = sys;
    const C = program.capacity;
    const f = this.jobRows;
    const o = job * ROWS * 4;
    const world = program.space === 'world';
    const stateAt = place.state.at + slot * C;
    const deadAt = place.lists.at + slot * C;
    put(f, o, ROW.time, t[s.time]!, t[s.time + 1]!, t[s.time + 2]!, s.ages ? 1 : 0);
    putPlace(f, o, ROW.effect, world ? s : null, s.duration, C);
    putPlace(f, o, ROW.inWorld, world ? null : s, stateAt, deadAt);
    put(f, o, ROW.before, world ? t[s.before]! : 0, world ? t[s.before + 1]! : 0, world ? t[s.before + 2]! : 0, place.counts.at + slot);
    put(f, o, ROW.wind, t[s.wind]!, t[s.wind + 1]!, t[s.wind + 2]!, t[s.wind + 3]!);
    put(f, o, ROW.gust, t[s.gust]!, t[s.gust + 1]!, t[s.gust + 2]!, s.clear ? 1 : 0);
    const numbers = sys.numbersOf(slot);
    put(f, o, ROW.system, numbers[0], numbers[1], numbers[2], program.index);
    put(f, o, ROW.seeds, high(sys.seed), low(sys.seed), high(s.serialBase), low(s.serialBase));
    // (The serial numbers of all its slots lie behind their free lists.)
    put(f, o, ROW.births, s.births, deadAt + sys.slots * C, 0, 0);
    for (let r = 0; r < RUNS; r++) put(f, o, ROW.runs + r, t[s.runs + r * 4]!, t[s.runs + r * 4 + 1]!, t[s.runs + r * 4 + 2]!, 0);
    if (s.moves) for (let i = 0; i < C; i += GROUP) this.moving.push(job, i);
    for (let i = 0; i < s.births; i += GROUP) this.bearing.push(job, i);
  }

  /** The passes of the step made of the jobs added since this was last asked, and what has to go up for them. */
  takeStep(): { readonly passes: readonly N[]; readonly written: readonly THREE.BufferAttribute[] } {
    const { moving, bearing } = this;
    if (this.jobCount === 0) return { passes: [], written: [] };
    const words = 2 + moving.length + bearing.length;
    if (this.workWords.length < words) this.workWords = new Uint32Array(grownCapacity(this.workWords.length, words, 1024));
    this.workWords.set([moving.length / 2, bearing.length / 2]);
    this.workWords.set(moving, 2);
    this.workWords.set(bearing, 2 + moving.length);
    const buffers = [
      [this.jobs, this.jobRows, this.jobCount * ROWS * 4],
      [this.work, this.workWords, words],
    ] as const;
    const written = buffers.map(([node, array, used]) => {
      if ((node.value as THREE.BufferAttribute).array !== array) {
        replaceBuffer(node, array, this.renderer);
        this.grown();
      }
      const buffer = node.value as THREE.BufferAttribute;
      buffer.clearUpdateRanges();
      buffer.addUpdateRange(0, used);
      return buffer;
    });
    while (this.groups * 2 < Math.max(moving.length, bearing.length)) this.groups *= 2;
    this.updatePass.count = this.birthPass.count = this.groups * GROUP;
    const passes = [...(moving.length > 0 ? [this.updatePass] : []), ...(bearing.length > 0 ? [this.birthPass] : [])];
    this.jobCount = moving.length = bearing.length = 0;
    return { passes, written: [...written, ...this.numbers.sent()] };
  }

  /** Every pass there is. */
  get passes(): readonly N[] {
    return [this.updatePass, this.birthPass];
  }

  dispose(renderer?: THREE.WebGPURenderer | null): void {
    for (const p of this.passes) p.dispose?.();
    releaseStorage(renderer, [this.jobs, this.work, this.numbers.node].map((n) => n.value));
  }

  /** Run `body` in each thread of a group that has work (`births`: that of the births), with its job's first row and its number in the job. */
  private each(births: boolean, body: (job: N, k: N) => void): void {
    const group = instanceIndex.div(uint(GROUP)).toVar();
    If(group.lessThan(this.work.element(uint(births ? 1 : 0))), () => {
      const at = group.mul(uint(2)).add(uint(2)).toVar();
      if (births) at.addAssign(this.work.element(uint(0)).mul(uint(2)));
      const job = this.work.element(at).mul(uint(ROWS)).toVar();
      body(job, this.work.element(at.add(uint(1))).add(instanceIndex.bitAnd(uint(GROUP - 1))).toVar());
    });
  }

  /** What the job at `job` says, each row a var declared here. */
  private read(job: N): { shared: SharedUniforms; before: N; ages: N; clear: N; inWorld: OriginNodes; of: PlayParticles; update: N; init: N; noise: TslNoise; seedOf: (serial: N) => N; births: N; serialBase: N; runs: N[] } {
    const row = (r: number): N => this.jobs.element(job.add(uint(r))).toVar();
    const time = row(ROW.time);
    const origin = (r: number): [OriginNodes, N, N] => {
      const position = row(r);
      const scale = row(r + 2);
      return [{ position: position.xyz, rotation: row(r + 1), scale: scale.xyz }, position.w, scale.w];
    };
    const [effect, duration, capacity] = origin(ROW.effect);
    const [inWorld, stateAt, deadAt] = origin(ROW.inWorld);
    const before = row(ROW.before);
    const wind = row(ROW.wind);
    const gust = row(ROW.gust);
    const system = row(ROW.system);
    const seeds = row(ROW.seeds);
    const births = row(ROW.births);
    const index = (v: N): N => uint(v).toVar();
    const [first, dead, serials, count] = [index(stateAt), index(deadAt), index(births.y), index(before.w)];
    const noiseAt = index(system.z);
    const of: PlayParticles = {
      capacity,
      field: (name, i) => storedField(this.state.node, first.add(i), GPU_STATE_FIELDS[name]),
      dead: (i) => this.lists.node.element(dead.add(i)),
      serial: (i) => this.lists.node.element(serials.add(i)),
      deadCount: this.counts.node.element(count),
    };
    const shared: SharedUniforms = {
      dt: time.x,
      time: time.y,
      worldTime: time.z,
      duration,
      origin: effect,
      prevPosition: before.xyz,
      playing: float(1),
      movers: { count: int(0), at: () => vec4(0) },
      wind: { dir: wind.xyz, strength: wind.w, gust: gust.x, freq: gust.y, turb: gust.z },
      params: new Map(),
      depth: { viewProj: null, view: null, near: null, far: null, texture: null, size: null, enabled: false },
      perm: this.numbers.node,
    };
    return {
      shared,
      before: before.xyz,
      ages: time.w.greaterThan(0.5),
      clear: gust.w.greaterThan(0.5),
      inWorld,
      of,
      update: index(system.x),
      init: index(system.y),
      noise: new TslNoise(this.numbers.node, noiseAt),
      seedOf: (serial) => hash32(whole(seeds.x, seeds.y), uint(system.w), serial),
      births: births.x,
      serialBase: whole(seeds.z, seeds.w),
      runs: Array.from({ length: RUNS }, (_, r) => row(ROW.runs + r)),
    };
  }

  /** Go along the chain at `at`: `apply` writes each block it may have, and is run for those it has until `ended`. */
  private along(at: N, blocks: readonly JointBlock[], noise: TslNoise, ended: N | null, apply: (b: Block) => void, move: (() => void) | null): void {
    const numbers = this.numbers.node;
    const next = at.add(uint(1)).toVar();
    Loop({ start: uint(0), end: uint(numbers.element(at)), type: 'uint', condition: '<', name: 'block' }, () => {
      if (ended !== null) If(ended, () => void Break());
      const code = int(numbers.element(next)).toVar();
      const given = next.add(uint(2)).toVar();
      next.addAssign(uint(numbers.element(next.add(uint(1)))));
      let cases = Switch(code);
      if (move !== null) cases = cases.Case(int(MOVE), move);
      blocks.forEach((b, i) => void (cases = cases.Case(int(i), () => apply(storedBlock(b, numbers, given, noise)))));
    });
  }

  private buildUpdate(): N {
    return Fn(() => {
      this.each(false, (at, local) => {
        const job = this.read(at);
        const { shared, of } = job;
        If(local.lessThan(uint(of.capacity)), () => {
          If(job.clear, () => {
            clearParticle(of, local);
          });
          stepParticle(of, local, job.clear.not(), shared.dt, (older) => select(job.ages, older, float(0)), (p, serial, killed) => {
            const seed = job.seedOf(serial).toVar();
            const ctx = this.context(job, p, seed);
            const m = TSL.max(float(1e-4), p.mass).toVar();
            const apply = (b: Block): void => (POST_INTEGRATION_BLOCKS.has(b.type) ? applyPost(b, ctx, killed) : applyUpdate(b, ctx, m));
            this.along(job.update, UPDATE_BLOCKS, job.noise, killed, apply, () => moveOn(p, shared.dt));
          });
        });
      });
    });
  }

  private buildBirth(): N {
    return Fn(() => {
      this.each(true, (at, k) => {
        const job = this.read(at);
        const { shared, of } = job;
        If(float(k).lessThan(job.births), () => {
          const births = { serialBase: job.serialBase, runs: job.runs, seed: job.seedOf, at: (t: N): N => TSL.mix(job.before, shared.origin.position, t) };
          bearParticle(of, k, births, (p, seed, rng) => {
            const ctx = this.context(job, p, seed);
            this.along(job.init, INIT_BLOCKS, job.noise, null, (b) => applyInit(b, ctx, rng), null);
          });
        });
      });
    });
  }

  private context(job: { shared: SharedUniforms; inWorld: OriginNodes }, p: ParticleVars, seed: N): ValueCtx {
    return { sys: null, shared: job.shared, seed, p, space: { effect: job.shared.origin, inWorld: job.inWorld }, flock: null };
  }
}
