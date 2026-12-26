/**
 * The clips of a matching motion as they are read from the model's rig: where
 * the body's joints are in every frame, and the path the clip takes its object
 * along.
 *
 * One bone carries a clip: a root bone made for it, or the hips. Where it goes
 * is the object's part (its controller moves it there); what it does besides
 * stays in the pose, relative to the path. What the path is depends on what
 * the clip is for:
 *
 * - **Going about**: the bone's place on the ground and its facing. Hips sway
 *   with each step, so their path is smoothed.
 * - **Holding on** to an edge or a wall: its place across the wall and up it.
 * - **A move made once** (a vault, a leap): where the object stands when it
 *   starts, facing the way it does at the end. The way itself is the game's,
 *   laid out anew each time (`match-once.ts`).
 *
 * **In the air** an object rises and falls by itself. A jump in a clip that
 * goes about is found by the feet, and the rise of the body as something
 * thrown is taken out of the pose there.
 *
 * Read at 30 frames a second. Pure and deterministic, like the poser it reads
 * with.
 */
import { composeMat4, mat4, mulMat4, smoothSamples, type Mat4 } from '@thirdlight/shared';
import { findFeet, findHands, type MatchUse, type ModelRigChannel } from '@thirdlight/project-model';

import type { AnimatorMatchClipLike, AnimatorMatchLike } from './animator';
import { goOn, seen, stepTo, type PathPoint } from './path-point';
import { sampleChannel, type RigPoser } from './rig-pose';

/** What a matching motion plays from. */
export type MatchMotionLike = Pick<AnimatorMatchLike, 'clips' | 'root' | 'feet'>;

/** What a character does, as clips are chosen by it (`stand`: it goes about upright). */
export type Use = MatchUse | 'stand';

/** How a clip takes its object along: over the ground, across a wall, or the way the game lays out for a move made once. */
export type Goes = 'ground' | 'wall' | 'once';
export const goesOf = (use: Use): Goes => (use === 'stand' || use === 'crouch' || use === 'prone' || use === 'air' ? 'ground' : use === 'hang' || use === 'wall' ? 'wall' : 'once');

/** Frames a second the clips are read at. */
const RATE = 30;
/** Half the width of the smoothing of a path the hips carry (seconds). */
const HIPS_SMOOTHING = 0.4;
/** A looping clip's first and last frame differ by less than this much of the legs' length (the feet's and the hips' places), and this much of it a second (the hips' speed). */
const LOOP_PLACE = 0.02;
const LOOP_SPEED = 0.35;
/** A bone that gets this much of the legs' length away from where a clip has it at the start carries the clip. */
const CARRIES = 0.5;
/** Places of a clip looked at to find that bone. */
const LOOKS = 9;
/**
 * A clip is in the air while both feet are this much over their height at
 * rest (of the legs' length), when that lasts (seconds) and the body rises (of
 * the legs' length): a stride of a run does neither.
 */
const FLIES_OVER = 0.08;
const FLIES_FOR = 0.2;
const FLIES_UP = 0.05;
/** Seconds a body gathers itself for a jump: nobody who is not jumping plays them. */
export const GATHERS = 0.6;

/** The nodes a motion is read at. */
export interface MotionNodes {
  readonly root: number;
  readonly hips: number;
  readonly feet: readonly [number, number];
  /** The toes' joints (the feet themselves in a rig without them). */
  readonly balls: readonly [number, number];
  /** Null: the names of its bones tell of no hands. */
  readonly hands: readonly [number, number] | null;
}

/** The legs' length at rest, in the model's units. */
export function legsOf(poser: RigPoser, nodes: Pick<MotionNodes, 'hips' | 'feet'>): number {
  const [hips, foot] = [poser.nodeMatrix(nodes.hips, null, mat4()), poser.nodeMatrix(nodes.feet[0], null, mat4())];
  return Math.max(1e-6, Math.hypot(hips[12]! - foot[12]!, hips[13]! - foot[13]!, hips[14]! - foot[14]!));
}

/** The nodes a clip is read at: the chains down to them, parents first. */
function chainsTo(poser: RigPoser, nodes: readonly number[]): number[] {
  const all = new Set<number>();
  for (const node of nodes) for (let i = node; i >= 0; i = poser.rig.nodes[i]!.parent) all.add(i);
  return [...all].sort((a, b) => a - b);
}

/** The topmost of `nodes` (parents first) that goes somewhere in one of the clips, or null. */
function carrierOf(poser: RigPoser, clips: readonly AnimatorMatchClipLike[], nodes: readonly number[], legs: number): number | null {
  const placeAt = (node: number, clip: AnimatorMatchClipLike, time: number): Mat4 => poser.nodeMatrix(node, { state: '', clips: [{ assetId: clip.assetId, clip: clip.clip, time, weight: 1 }] }, mat4());
  const goes = (node: number): boolean =>
    clips.some((clip) => {
      const from = placeAt(node, clip, 0);
      return Array.from({ length: LOOKS - 1 }, (_, i) => placeAt(node, clip, (clip.duration * (i + 1)) / (LOOKS - 1))).some((m) => Math.hypot(m[12]! - from[12]!, m[13]! - from[13]!, m[14]! - from[14]!) > CARRIES * legs);
    });
  return nodes.find(goes) ?? null;
}

/** The nodes of a motion on a rig, or why it cannot be read there. */
export function nodesOf(poser: RigPoser, motion: MatchMotionLike): MotionNodes | string {
  const named = motion.feet ?? findFeet(poser.rig.nodes);
  if (named === null) return 'no feet are found by the names of the model\'s bones (name them: the left foot and the right one)';
  const missing = [...(motion.root !== undefined ? [motion.root] : []), ...named].find((n) => poser.nodeIndex(n) < 0);
  if (missing !== undefined) return `the model has no bone "${missing}"`;
  const feet: [number, number] = [poser.nodeIndex(named[0]), poser.nodeIndex(named[1])];
  const up = (node: number): number[] => chainsTo(poser, [node]).reverse();
  const hips = up(feet[0]).find((n) => up(feet[1]).includes(n));
  if (hips === undefined) return `its feet "${named[0]}" and "${named[1]}" are on no common body`;
  const ballOf = (foot: number): number => {
    const toes = poser.rig.nodes.findIndex((n) => n.parent === foot);
    return toes < 0 ? foot : toes;
  };
  const hands = findHands(poser.rig.nodes);
  return {
    root: motion.root !== undefined ? poser.nodeIndex(motion.root) : (carrierOf(poser, motion.clips, up(hips).reverse(), legsOf(poser, { hips, feet })) ?? hips),
    hips,
    feet,
    balls: [ballOf(feet[0]), ballOf(feet[1])],
    hands: hands === null ? null : [poser.nodeIndex(hands[0]), poser.nodeIndex(hands[1])],
  };
}

/** What the reading of a clip knows of the model: the root bone's rest pose, whether the hips carry it, the legs' length and how high its feet are at rest. */
export interface ReadModel {
  readonly nodes: MotionNodes;
  readonly rest: Mat4;
  readonly legs: number;
  readonly balls: readonly [number, number];
}

/** Places of a joint by frame, in the model's space. */
type Track = readonly (readonly number[])[];

/** A piece of a clip in the air: from the last frame with a foot near the ground to the first one with a foot there again, and how high something thrown rises in it. */
export interface Flight {
  readonly from: number;
  readonly to: number;
  readonly rise: number;
}

/** One clip as it was read. */
export interface ReadClip {
  readonly ref: AnimatorMatchClipLike;
  readonly use: Use;
  readonly count: number;
  /** Seconds from one frame to the next. */
  readonly step: number;
  /** It ends in the pose and the motion it starts with. */
  readonly loops: boolean;
  /** By frame, in the model's space: where the object is, the root bone's matrix, and the joints. */
  readonly path: readonly PathPoint[];
  readonly root: readonly Mat4[];
  /** The way the root bone faces, as the turn since its rest pose takes the model's front (radians, without jumps). */
  readonly facing: readonly number[];
  readonly hips: Track;
  readonly feet: readonly [Track, Track];
  /** The joints the feet stand on. */
  readonly balls: readonly [Track, Track];
  readonly hands: readonly [Track, Track] | null;
  readonly flights: readonly Flight[];
}

/** The joints of a clip by frame (null: the build has no such clip). */
type Joints = Pick<ReadClip, 'count' | 'step' | 'root' | 'facing' | 'hips' | 'feet' | 'balls' | 'hands'>;

/** The turn of a matrix since the rest pose about the up axis: where it takes the model's front (radians). */
function facingOf(m: Mat4, rest: Mat4): number {
  // +Z in the rest pose's own axes, and back out through the matrix: only a scale is left in both, the same one.
  const at = (row: number): number => m[row]! * rest[2]! + m[4 + row]! * rest[6]! + m[8 + row]! * rest[10]!;
  return Math.atan2(at(0), at(2));
}

function readJoints(poser: RigPoser, clip: AnimatorMatchClipLike, { nodes, rest }: ReadModel): Joints | null {
  const channels = poser.channelsOf(clip.assetId, clip.clip);
  if (channels === null) return null;
  const count = Math.max(1, Math.round(clip.duration * RATE) + 1);
  const step = count > 1 ? clip.duration / (count - 1) : 1 / RATE;
  const driven = chainsTo(poser, [nodes.root, ...nodes.balls, ...(nodes.hands ?? [])]).map((node) => {
    return { rest: poser.rig.nodes[node]!, node, t: channels[node * 3], r: channels[node * 3 + 1], s: channels[node * 3 + 2], world: mat4() };
  });
  const at = new Map(driven.map((d) => [d.node, d.world]));
  const local = mat4();
  const [t, r, s] = [[0, 0, 0], [0, 0, 0, 1], [1, 1, 1]];
  const root: Mat4[] = [];
  const facing: number[] = [];
  const tracks = new Map<number, number[][]>([nodes.hips, ...nodes.feet, ...nodes.balls, ...(nodes.hands ?? [])].map((n) => [n, []]));
  for (let f = 0; f < count; f += 1) {
    const time = f * step;
    for (const d of driven) {
      const read = (ch: ModelRigChannel | undefined, rest: readonly number[], out: number[]): number[] => {
        if (ch !== undefined) sampleChannel(ch, time, out);
        return ch === undefined ? (rest as number[]) : out;
      };
      composeMat4(local, read(d.t, d.rest.t, t), read(d.r, d.rest.r, r), read(d.s, d.rest.s, s));
      const parent = at.get(d.rest.parent);
      if (parent === undefined) d.world.set(local);
      else mulMat4(d.world, parent, local);
    }
    const m = at.get(nodes.root)!.slice();
    const yaw = facingOf(m, rest);
    const last = facing[f - 1] ?? yaw;
    root.push(m);
    facing.push(last + Math.atan2(Math.sin(yaw - last), Math.cos(yaw - last)));
    for (const [node, places] of tracks) places.push(Array.from(at.get(node)!.subarray(12, 15)));
  }
  const pair = (of: readonly [number, number]): [Track, Track] => [tracks.get(of[0])!, tracks.get(of[1])!];
  return { count, step, root, facing, hips: tracks.get(nodes.hips)!, feet: pair(nodes.feet), balls: pair(nodes.balls), hands: nodes.hands === null ? null : pair(nodes.hands) };
}

const minus = (a: readonly number[], b: readonly number[]): number[] => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
const lengthOf = (v: readonly number[]): number => Math.hypot(v[0]!, v[1]!, v[2]!);

/** A path under hips that carry it: without the sway of each step. A loop's is smoothed across its end. */
function withoutSway(points: readonly PathPoint[], step: number, loops: boolean): PathPoint[] {
  const half = Math.max(1, Math.round(HIPS_SMOOTHING / step));
  const last = points.length - 1;
  const pad = loops ? half : 0;
  const once = stepTo(points[0]!, points[last]!);
  const back = stepTo(points[last]!, points[0]!);
  const at = (f: number): PathPoint => {
    if (f < 0) return goOn(goOn(points[0]!, back), stepTo(points[0]!, at(f + last)));
    if (f > last) return goOn(goOn(points[0]!, once), stepTo(points[0]!, at(f - last)));
    return points[f]!;
  };
  const row = Array.from({ length: points.length + 2 * pad }, (_, i) => at(i - pad));
  const [x, y, z, yaw] = (['x', 'y', 'z', 'yaw'] as const).map((k) => smoothSamples(row.map((p) => p[k]), half));
  return points.map((_, f) => ({ x: x![f + pad]!, y: y![f + pad]!, z: z![f + pad]!, yaw: yaw![f + pad]! }));
}

/**
 * Whether a clip ends as it starts: feet and hips in the same place about the path, and the hips moving alike (a foot's
 * speed says nothing there: it may just come down).
 */
function loopsAt(j: Joints, path: readonly PathPoint[], legs: number): boolean {
  const last = j.count - 1;
  if (last < 2) return false;
  const turned = (f: number, v: readonly number[]): number[] => {
    const [x, z] = seen(path[f]!.yaw, v[0]!, v[2]!);
    return [x, v[1]!, z];
  };
  const placeAt = (track: Track, f: number): number[] => turned(f, minus(track[f]!, [path[f]!.x, path[f]!.y, path[f]!.z]));
  const [on, back] = [minus(j.hips[1]!, j.hips[0]!), minus(j.hips[last]!, j.hips[last - 1]!)];
  const jolt = lengthOf(minus(turned(0, on), turned(last, back))) / j.step;
  return jolt < LOOP_SPEED * legs && [j.hips, ...j.feet].every((track) => lengthOf(minus(placeAt(track, 0), placeAt(track, last))) < LOOP_PLACE * legs);
}

/** The path of a clip, and whether it loops. */
function pathOf(j: Joints, use: Use, model: ReadModel): { path: PathPoint[]; loops: boolean } {
  const { nodes, rest, legs } = model;
  const hipsCarry = nodes.root === nodes.hips;
  const goes = goesOf(use);
  if (goes === 'ground') {
    const points = j.root.map((m, f): PathPoint => ({ x: m[12]!, y: 0, z: m[14]!, yaw: j.facing[f]! }));
    const loops = loopsAt(j, points, legs);
    return { path: hipsCarry ? withoutSway(points, j.step, loops) : points, loops };
  }
  // Where the object stands at the start: at the root bone, or in a rig without one at the model's origin.
  const first = j.root[0]!;
  const at: PathPoint = hipsCarry ? { x: 0, y: 0, z: 0, yaw: 0 } : { x: first[12]!, y: first[13]! - rest[13]!, z: first[14]!, yaw: j.facing[0]! };
  if (goes === 'once') {
    const turned = j.facing[j.count - 1]! - j.facing[0]!;
    return { path: j.root.map(() => ({ ...at, yaw: at.yaw + turned })), loops: false };
  }
  const points = j.root.map((m): PathPoint => ({ x: at.x + m[12]! - first[12]!, y: at.y + m[13]! - first[13]!, z: at.z, yaw: at.yaw }));
  const loops = loopsAt(j, points, legs);
  if (!hipsCarry) return { path: points, loops };
  const even = withoutSway(points, j.step, loops);
  const by = even[0]!;
  return { path: even.map((p) => ({ ...p, x: p.x - by.x + at.x, y: p.y - by.y + at.y })), loops };
}

/** How high something thrown rises between two frames of a clip: the parabola nearest to how the hips go there. */
function riseIn(j: Joints, from: number, to: number): number {
  const [a, b] = [j.hips[from]![1]!, j.hips[to]![1]!];
  let [sum, square] = [0, 0];
  for (let f = from; f <= to; f += 1) {
    const u = (f - from) / Math.max(1, to - from);
    const arc = 4 * u * (1 - u);
    sum += (j.hips[f]![1]! - a - (b - a) * u) * arc;
    square += arc * arc;
  }
  return square > 0 ? Math.max(0, sum / square) : 0;
}

/** The jumps in a clip. One made for the air without a foot near the ground is one as a whole. */
function flightsOf(j: Joints, use: Use, model: ReadModel): Flight[] {
  if (goesOf(use) !== 'ground') return [];
  const { legs } = model;
  const high = (f: number): boolean => j.balls.every((ball, side) => ball[f]![1]! > model.balls[side]! + FLIES_OVER * legs);
  const out: Flight[] = [];
  let ground = -1;
  for (let f = 0; f < j.count; f += 1) {
    if (high(f)) continue;
    if (ground >= 0 && (f - ground) * j.step >= FLIES_FOR) {
      const rise = riseIn(j, ground, f);
      if (rise > FLIES_UP * legs) out.push({ from: ground, to: f, rise });
    }
    ground = f;
  }
  return use === 'air' && out.length === 0 ? [{ from: 0, to: j.count - 1, rise: riseIn(j, 0, j.count - 1) }] : out;
}

/** A clip read at the motion's nodes; null: the build has no such clip. */
export function readClip(poser: RigPoser, ref: AnimatorMatchClipLike, model: ReadModel): ReadClip | null {
  const joints = readJoints(poser, ref, model);
  if (joints === null) return null;
  const use = ref.use ?? 'stand';
  const { path, loops } = pathOf(joints, use, model);
  const flights = flightsOf(joints, use, model);
  if (!loops || use === 'air') return { ...joints, ref, use, path, loops, flights };
  // A hop on the spot ends as it starts, but does not go round. When jumps are all there is of a clip, they are its gait.
  const between = flights.reduce((left, { from, to }) => left - (to - from) * joints.step - GATHERS, ref.duration);
  const hops = flights.length > 0 && between > 0;
  return { ...joints, ref, use, path, loops: !hops, flights: hops ? flights : [] };
}

/** A clip's path by frame, on past its end: straight on at the last speed, and a loop's from its start again. */
export class ClipPath {
  /** What a looping clip's path goes in one pass, or what another's goes in a frame past its end. */
  private readonly on: PathPoint;

  constructor(private readonly points: readonly PathPoint[], private readonly loops: boolean) {
    const last = points.length - 1;
    // The last speed, over a few frames.
    const back = Math.min(3, last);
    const from = points[last - back]!;
    const to = points[last]!;
    const speed = (a: number, b: number): number => (back > 0 ? (b - a) / back : 0);
    this.on = loops ? stepTo(points[0]!, to) : { x: speed(from.x, to.x), y: speed(from.y, to.y), z: speed(from.z, to.z), yaw: 0 };
  }

  /** The path at frame `f` (any number from 0). */
  at(f: number): PathPoint {
    const last = this.points.length - 1;
    if (f <= last || last === 0) {
      const i = Math.min(last, Math.floor(f));
      const a = this.points[i]!;
      const b = this.points[Math.min(last, i + 1)]!;
      const k = Math.min(1, f - i);
      return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k, yaw: a.yaw + (b.yaw - a.yaw) * k };
    }
    const end = this.points[last]!;
    if (!this.loops) return { x: end.x + this.on.x * (f - last), y: end.y + this.on.y * (f - last), z: end.z + this.on.z * (f - last), yaw: end.yaw };
    return goOn(goOn(this.points[0]!, this.on), stepTo(this.points[0]!, this.at(f - last)));
  }
}
