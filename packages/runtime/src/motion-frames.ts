/**
 * The frames a matching motion chooses from: every frame of a set of clips,
 * each with a description of how it moves and where it goes next, and the
 * search for the frame that fits a wanted description best.
 *
 * - **The path.** One bone carries a clip over the ground: a root bone made
 *   for it, or the hips. Its place on the ground and its facing are the
 *   clip's path; hips sway with each step, so their path is smoothed. What
 *   the bone does besides (its height, its lean, the sway) stays in the pose,
 *   relative to the path.
 * - **A description** (27 numbers, in the path's own frame): where both feet
 *   are and how they move, how the hips move, and where the path will be and
 *   face a third, two thirds and a whole second later. Every group of numbers
 *   is scaled by how much it varies over the clips, so centimetres and
 *   metres a second weigh alike.
 * - **Past a clip's end** its path goes straight on at the last speed. A clip
 *   that ends in the pose and the motion it starts with loops: its path
 *   goes on from its start.
 * - **The search** is over every frame; frames lie in groups with the least
 *   and the most each number reaches in them, and a group that cannot hold a
 *   better frame is passed over.
 *
 * Read from the model's rig at 30 frames a second. Pure and deterministic,
 * like the poser it reads with.
 */
import { composeMat4, decomposeMat4, invertMat4, mat4, mulMat4, quatMultiply, smoothSamples, type Mat4, type Quat } from '@thirdlight/shared';
import { findFeet, type ModelRigChannel } from '@thirdlight/project-model';

import type { AnimatorClipLike, AnimatorMatchLike } from './animator';
import { sampleChannel, type RigPoser } from './rig-pose';

/** What a matching motion plays from. */
export type MatchMotionLike = Pick<AnimatorMatchLike, 'clips' | 'root' | 'feet'>;

/** A place on the ground and a facing (radians about +Y, 0 along +Z). */
export interface PathPoint {
  x: number;
  z: number;
  yaw: number;
}

/** A description to look for: its numbers (scaled) and how many of them count (a body that is in none of the frames is matched by its path alone). */
export interface WantedFrame {
  readonly numbers: Float64Array;
  size: number;
}

export const wantedFrame = (): WantedFrame => ({ numbers: new Float64Array(DESCRIPTION_SIZE), size: DESCRIPTION_SIZE });

/** One clip of the set. */
export interface MatchClip {
  readonly assetId: string;
  readonly clip: string;
  readonly duration: number;
  /** Its first frame in the set, how many it has and the seconds from one to the next. */
  readonly first: number;
  readonly count: number;
  readonly step: number;
  readonly loops: boolean;
}

/** Frames a second the clips are read at. */
const RATE = 30;
/** How far ahead the path is compared (seconds). */
export const MATCH_AHEAD: readonly number[] = Object.freeze([1 / 3, 2 / 3, 1]);
/** Seconds at the end of a clip that no search picks: a clip chosen there would be over before it has faded in. */
const TAIL = 0.3;
/** Half the width of the smoothing of a path the hips carry (seconds). */
const HIPS_SMOOTHING = 0.4;

/** The description: the path ahead first (the search gives up on a frame soonest by it), then the hips and the feet. */
const PATH_AT = 0;
const PATH_FACING = 6;
const HIPS_SPEED = 12;
const FEET_SPEED = 15;
const FEET_AT = 21;
export const DESCRIPTION_SIZE = 27;
/** The groups of numbers scaled together: where they start, how many, how much they count. */
const GROUPS: readonly (readonly [at: number, size: number, weight: number])[] = [
  [PATH_AT, 6, 1], [PATH_FACING, 6, 1.5], [HIPS_SPEED, 3, 1], [FEET_SPEED, 3, 1], [FEET_SPEED + 3, 3, 1], [FEET_AT, 3, 0.75], [FEET_AT + 3, 3, 0.75],
];

/**
 * A fade hides a small jump of the body well and any large one about as badly: a body this far from a frame's counts
 * half of it, one further away ever less. So a set of few clips, with nothing between a walk and a run, still gets from
 * the one to the other once the path asks for it.
 */
const FAR = 20;
const counted = (d: number): number => (d * FAR) / (d + FAR);
/** The distance that counts `c`. */
const uncounted = (c: number): number => (c < FAR ? (c * FAR) / (FAR - c) : Infinity);

/** Frames in a group the search can pass over, and groups in a larger one. */
const SMALL = 16;
const LARGE = 4;

/** A foot stands while its ball is this near to its height at rest and this slow (of the legs' length, and a second). */
const STANDS_LOW = 0.06;
const STANDS_STILL = 0.8;

/** A looping clip's first and last frame differ by less than this much of the legs' length (the feet's and the hips' places), and this much of it a second (the hips' speed). */
const LOOP_PLACE = 0.02;
const LOOP_SPEED = 0.35;
/** A set none of whose clips goes this much of the legs' length a second has no path to match. */
const TRAVELS = 0.3;
/** A bone that gets this much of the legs' length away from where a clip has it at the start carries the clip. */
const CARRIES = 0.5;
/** Places of a clip looked at to find that bone. */
const LOOKS = 9;

/** Numbers of a frame's {@link MotionFrames.place}: the root bone's translation and rotation relative to the path. */
const PLACE = 7;

/** `p` as seen from `from`: the vector turned into its frame. */
const seen = (from: PathPoint, x: number, z: number): [number, number] => {
  const c = Math.cos(from.yaw);
  const s = Math.sin(from.yaw);
  return [x * c - z * s, x * s + z * c];
};

/** `by` (a step in `at`'s own frame) taken from `at`. */
export function goOn(at: PathPoint, by: PathPoint): PathPoint {
  const c = Math.cos(at.yaw);
  const s = Math.sin(at.yaw);
  return { x: at.x + by.x * c + by.z * s, z: at.z - by.x * s + by.z * c, yaw: at.yaw + by.yaw };
}

/** The step that takes `from` to `to`, in `from`'s own frame. */
export function stepTo(from: PathPoint, to: PathPoint): PathPoint {
  const [x, z] = seen(from, to.x - from.x, to.z - from.z);
  return { x, z, yaw: to.yaw - from.yaw };
}

/** Write point `k` of the path ahead (a step in the path's own frame) into a description that starts at `at`. */
function describePath(out: Float64Array, at: number, k: number, to: PathPoint): void {
  out[at + PATH_AT + k * 2] = to.x;
  out[at + PATH_AT + k * 2 + 1] = to.z;
  out[at + PATH_FACING + k * 2] = Math.sin(to.yaw);
  out[at + PATH_FACING + k * 2 + 1] = Math.cos(to.yaw);
}

/** What is read of one clip before it is described: in every frame the root bone's matrix, the feet and the hips, in the model's space. */
interface RawClip {
  readonly count: number;
  readonly step: number;
  readonly root: readonly Mat4[];
  readonly feet: readonly [readonly number[][], readonly number[][]];
  /** The joints the feet stand on. */
  readonly balls: readonly [readonly number[][], readonly number[][]];
  readonly hips: readonly number[][];
}

/** The nodes a motion is read at. */
interface MotionNodes {
  readonly root: number;
  readonly hips: number;
  readonly feet: readonly [number, number];
  /** The toes' joints (the feet themselves in a rig without them). */
  readonly balls: readonly [number, number];
}

/** The nodes a clip is read at: the chains down to them, parents first. */
function chainsTo(poser: RigPoser, nodes: readonly number[]): number[] {
  const all = new Set<number>();
  for (const node of nodes) for (let i = node; i >= 0; i = poser.rig.nodes[i]!.parent) all.add(i);
  return [...all].sort((a, b) => a - b);
}

/** The topmost of `nodes` (parents first) that goes somewhere in one of the clips, or null. */
function carrierOf(poser: RigPoser, clips: readonly AnimatorClipLike[], nodes: readonly number[], foot: number): number | null {
  const placeAt = (node: number, clip: AnimatorClipLike | null, time: number): Mat4 =>
    poser.nodeMatrix(node, clip === null ? null : { state: '', clips: [{ assetId: clip.assetId, clip: clip.clip, time, weight: 1 }] }, mat4());
  const [hips, ankle] = [placeAt(nodes[nodes.length - 1]!, null, 0), placeAt(foot, null, 0)];
  const far = CARRIES * Math.hypot(hips[12]! - ankle[12]!, hips[13]! - ankle[13]!, hips[14]! - ankle[14]!);
  const goes = (node: number): boolean =>
    clips.some((clip) => {
      const from = placeAt(node, clip, 0);
      return Array.from({ length: LOOKS - 1 }, (_, i) => placeAt(node, clip, (clip.duration * (i + 1)) / (LOOKS - 1))).some((m) => Math.hypot(m[12]! - from[12]!, m[14]! - from[14]!) > far);
    });
  return nodes.find(goes) ?? null;
}

function readClip(poser: RigPoser, clip: AnimatorClipLike, nodes: MotionNodes, chain: readonly number[]): RawClip | null {
  const channels = poser.channelsOf(clip.assetId, clip.clip);
  if (channels === null) return null;
  const count = Math.max(1, Math.round(clip.duration * RATE) + 1);
  const step = count > 1 ? clip.duration / (count - 1) : 1 / RATE;
  const driven = chain.map((node) => {
    return { node, rest: poser.rig.nodes[node]!, t: channels[node * 3], r: channels[node * 3 + 1], s: channels[node * 3 + 2], world: mat4() };
  });
  const at = new Map(driven.map((d) => [d.node, d.world]));
  const local = mat4();
  const [t, r, s] = [[0, 0, 0], [0, 0, 0, 1], [1, 1, 1]];
  const place = (node: number): number[] => Array.from(at.get(node)!.subarray(12, 15));
  const raw = { count, step, root: [] as Mat4[], feet: [[], []] as [number[][], number[][]], balls: [[], []] as [number[][], number[][]], hips: [] as number[][] };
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
    raw.root.push(at.get(nodes.root)!.slice());
    for (const side of [0, 1]) {
      raw.feet[side]!.push(place(nodes.feet[side]!));
      raw.balls[side]!.push(place(nodes.balls[side]!));
    }
    raw.hips.push(place(nodes.hips));
  }
  return raw;
}

const minus = (a: readonly number[], b: readonly number[]): number[] => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
const lengthOf = (v: readonly number[]): number => Math.hypot(v[0]!, v[1]!, v[2]!);

/** A clip's path: places by frame, on past its end. */
class ClipPath {
  /** What a looping clip's path goes in one pass, or what another's goes in a frame past its end. */
  private readonly on: PathPoint;

  constructor(private readonly points: readonly PathPoint[], private readonly loops: boolean) {
    const last = points.length - 1;
    // The last speed, over a few frames.
    const back = Math.min(3, last);
    const from = points[last - back]!;
    const to = points[last]!;
    this.on = loops ? stepTo(points[0]!, to) : { x: back > 0 ? (to.x - from.x) / back : 0, z: back > 0 ? (to.z - from.z) / back : 0, yaw: 0 };
  }

  /** The path at frame `f` (any number from 0). */
  at(f: number): PathPoint {
    const last = this.points.length - 1;
    if (f <= last || last === 0) {
      const i = Math.min(last, Math.floor(f));
      const a = this.points[i]!;
      const b = this.points[Math.min(last, i + 1)]!;
      const k = Math.min(1, f - i);
      return { x: a.x + (b.x - a.x) * k, z: a.z + (b.z - a.z) * k, yaw: a.yaw + (b.yaw - a.yaw) * k };
    }
    const end = this.points[last]!;
    if (!this.loops) return { x: end.x + this.on.x * (f - last), z: end.z + this.on.z * (f - last), yaw: end.yaw };
    return goOn(goOn(this.points[0]!, this.on), stepTo(this.points[0]!, this.at(f - last)));
  }
}

/** Every frame of a motion's clips. */
export class MotionFrames {
  readonly clips: MatchClip[] = [];
  readonly count: number;
  /** The legs' length in the model's units: the measure of a body's paces. */
  readonly legs: number;
  /** The root bone's node name, and the feet's. */
  readonly root: string;
  readonly feet: readonly [left: string, right: string];
  /** Path (x, z, yaw) and root bone (relative to it) by frame. */
  private readonly path: Float64Array;
  private readonly place: Float64Array;
  /** Descriptions, scaled. */
  private readonly described: Float32Array;
  /** 1: a search may pick it. */
  private readonly open: Uint8Array;
  /** Which feet stand: 1 the first, 2 the second. */
  private readonly down: Uint8Array;
  private readonly clipOf: Uint16Array;
  private readonly mean = new Float64Array(DESCRIPTION_SIZE);
  private readonly scale = new Float64Array(DESCRIPTION_SIZE);
  /** Least and most of each number in groups of frames, and in groups of those. */
  private readonly small: Float32Array;
  private readonly large: Float32Array;
  /** The root bone's parent at rest, inverted: its rotation and its matrix. */
  private readonly toParent: Mat4;
  private readonly toParentTurn: Quat;

  /** The frames of a motion on a rig, or why there are none. */
  static of(poser: RigPoser, motion: MatchMotionLike): MotionFrames | string {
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
    const root = motion.root !== undefined ? poser.nodeIndex(motion.root) : (carrierOf(poser, motion.clips, up(hips).reverse(), feet[0]) ?? hips);
    const nodes: MotionNodes = { root, hips, feet, balls: [ballOf(feet[0]), ballOf(feet[1])] };
    const chain = chainsTo(poser, [nodes.root, ...nodes.balls]);
    const raw: { clip: AnimatorClipLike; raw: RawClip }[] = [];
    for (const clip of motion.clips) {
      const r = readClip(poser, clip, nodes, chain);
      if (r === null) return `the build has no clip "${clip.clip}" for it`;
      raw.push({ clip, raw: r });
    }
    const frames = new MotionFrames(poser, nodes, raw);
    const fastest = Math.max(...frames.clips.map((c) => frames.speedOf(c)));
    return fastest < TRAVELS * frames.legs ? `none of its clips goes anywhere: the bone "${frames.root}" stays on the spot in all of them (clips made "in place" have no path to match)` : frames;
  }

  private constructor(poser: RigPoser, nodes: MotionNodes, raw: readonly { clip: AnimatorClipLike; raw: RawClip }[]) {
    this.root = poser.rig.nodes[nodes.root]!.name;
    this.feet = [poser.rig.nodes[nodes.feet[0]]!.name, poser.rig.nodes[nodes.feet[1]]!.name];
    const rest = (node: number): Mat4 => poser.nodeMatrix(node, null, mat4());
    const at = (node: number): number[] => Array.from(rest(node).subarray(12, 15));
    this.legs = Math.max(1e-6, lengthOf(minus(at(nodes.hips), at(nodes.feet[0]))));
    const parent = poser.rig.nodes[nodes.root]!.parent;
    this.toParent = invertMat4(mat4(), parent < 0 ? mat4() : rest(parent));
    this.toParentTurn = [0, 0, 0, 1];
    decomposeMat4(this.toParent, [0, 0, 0], this.toParentTurn, [1, 1, 1]);
    const restTurn: Quat = [0, 0, 0, 1];
    decomposeMat4(rest(nodes.root), [0, 0, 0], restTurn, [1, 1, 1]);
    const fromRest: Quat = [-restTurn[0], -restTurn[1], -restTurn[2], restTurn[3]];

    this.count = raw.reduce((n, r) => n + r.raw.count, 0);
    this.path = new Float64Array(this.count * 3);
    this.place = new Float64Array(this.count * PLACE);
    this.described = new Float32Array(this.count * DESCRIPTION_SIZE);
    this.open = new Uint8Array(this.count);
    this.down = new Uint8Array(this.count);
    const low = nodes.balls.map((n) => at(n)[1]! + STANDS_LOW * this.legs);
    this.clipOf = new Uint16Array(this.count);
    const numbers = new Float64Array(this.count * DESCRIPTION_SIZE);
    let first = 0;
    for (const { clip, raw: r } of raw) {
      this.addClip(clip, r, first, fromRest, nodes.root === nodes.hips, low, numbers);
      first += r.count;
    }
    this.scaleBy(numbers);
    this.small = this.bounds(SMALL);
    this.large = this.bounds(SMALL * LARGE);
  }

  private addClip(clip: AnimatorClipLike, raw: RawClip, first: number, fromRest: Quat, hipsCarry: boolean, low: readonly number[], numbers: Float64Array): void {
    const { count, step } = raw;
    const turnsOf: Quat[] = [];
    const placesOf: number[][] = [];
    let points: PathPoint[] = [];
    raw.root.forEach((m) => {
      const [t, r]: [number[], Quat] = [[0, 0, 0], [0, 0, 0, 1]];
      decomposeMat4(m, t, r, [1, 1, 1]);
      turnsOf.push(r);
      placesOf.push(t);
      // The facing: where the turn since the rest pose takes the model's front.
      const [x, y, z, w] = quatMultiply(r, fromRest);
      const yaw = Math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y));
      const last = points[points.length - 1]?.yaw ?? yaw;
      points.push({ x: t[0]!, z: t[2]!, yaw: last + Math.atan2(Math.sin(yaw - last), Math.cos(yaw - last)) });
    });
    const loops = this.loopsAt(raw, points);
    if (hipsCarry) points = this.withoutSway(points, step, loops);
    const path = new ClipPath(points, loops);
    this.clips.push({ assetId: clip.assetId, clip: clip.clip, duration: clip.duration, first, count, step, loops });

    // The last frames of a clip that ends are no place to start.
    const tail = loops || count === 1 ? 0 : Math.min(count - 1, Math.ceil(TAIL / step));
    const last = count - 1;
    /** How a point moves at frame `f` (units a second), across a loop's end too. */
    const speedOf = (places: readonly (readonly number[])[], f: number): number[] => {
      if (last === 0) return [0, 0, 0];
      const across = loops && (f === 0 || f === last);
      if (!across) {
        const [a, b] = [Math.max(0, f - 1), Math.min(last, f + 1)];
        return minus(places[b]!, places[a]!).map((v) => v / ((b - a) * step));
      }
      // The frame before the first is the last but one, as the path stands there.
      const back = minus(places[last]!, places[last - 1]!);
      const on = minus(places[1]!, places[0]!);
      const [bx, bz] = seen(points[last]!, back[0]!, back[2]!);
      const [ox, oz] = seen(points[0]!, on[0]!, on[2]!);
      const mid = goOn({ x: 0, z: 0, yaw: points[f]!.yaw }, { x: (bx + ox) / 2, z: (bz + oz) / 2, yaw: 0 });
      return [mid.x / step, (back[1]! + on[1]!) / 2 / step, mid.z / step];
    };
    for (let f = 0; f < count; f += 1) {
      const p = points[f]!;
      const i = first + f;
      this.path.set([p.x, p.z, p.yaw], i * 3);
      this.clipOf[i] = this.clips.length - 1;
      this.open[i] = f < count - tail && !(loops && f === last && last > 0) ? 1 : 0;
      const [px, pz] = seen(p, placesOf[f]![0]! - p.x, placesOf[f]![2]! - p.z);
      this.place.set([px, placesOf[f]![1]!, pz, ...quatMultiply([0, Math.sin(-p.yaw / 2), 0, Math.cos(-p.yaw / 2)], turnsOf[f]!)], i * PLACE);
      const put = (at: number, x: number, y: number, z: number): void => {
        const [sx, sz] = seen(p, x, z);
        numbers.set([sx, y, sz], i * DESCRIPTION_SIZE + at);
      };
      const hips = speedOf(raw.hips, f);
      put(HIPS_SPEED, hips[0]!, hips[1]!, hips[2]!);
      raw.feet.forEach((places, side) => {
        const v = speedOf(places, f);
        put(FEET_SPEED + side * 3, v[0]!, v[1]!, v[2]!);
        put(FEET_AT + side * 3, places[f]![0]! - p.x, places[f]![1]!, places[f]![2]! - p.z);
        const ball = speedOf(raw.balls[side]!, f);
        if (raw.balls[side]![f]![1]! < low[side]! && Math.hypot(ball[0]!, ball[2]!) < STANDS_STILL * this.legs) this.down[i]! |= 1 << side;
      });
      MATCH_AHEAD.forEach((seconds, k) => {
        describePath(numbers, i * DESCRIPTION_SIZE, k, stepTo(p, path.at(f + seconds / step)));
      });
    }
  }

  /**
   * Whether a clip ends as it starts: feet and hips in the same place about the root, and the hips moving alike (a
   * foot's speed says nothing there: it may just come down).
   */
  private loopsAt(raw: RawClip, points: readonly PathPoint[]): boolean {
    const last = raw.count - 1;
    if (last < 2) return false;
    const seenAt = (f: number, v: readonly number[]): number[] => {
      const [x, z] = seen(points[f]!, v[0]!, v[2]!);
      return [x, v[1]!, z];
    };
    const placeAt = (places: readonly (readonly number[])[], f: number): number[] => seenAt(f, minus(places[f]!, [points[f]!.x, 0, points[f]!.z]));
    const [on, back] = [minus(raw.hips[1]!, raw.hips[0]!), minus(raw.hips[last]!, raw.hips[last - 1]!)];
    const jolt = lengthOf(minus(seenAt(0, on), seenAt(last, back))) / raw.step;
    return jolt < LOOP_SPEED * this.legs && [raw.hips, ...raw.feet].every((places) => lengthOf(minus(placeAt(places, 0), placeAt(places, last))) < LOOP_PLACE * this.legs);
  }

  /** The path under hips that carry it: without the sway of each step. A loop's is smoothed across its end. */
  private withoutSway(points: readonly PathPoint[], step: number, loops: boolean): PathPoint[] {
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
    const [x, z, yaw] = [row.map((p) => p.x), row.map((p) => p.z), row.map((p) => p.yaw)].map((v) => smoothSamples(v, half));
    return points.map((_, f) => ({ x: x![f + pad]!, z: z![f + pad]!, yaw: yaw![f + pad]! }));
  }

  /** Scale each group of numbers by how much it varies over the frames a search may pick. */
  private scaleBy(numbers: Float64Array): void {
    let n = 0;
    for (let i = 0; i < this.count; i += 1) {
      if (this.open[i] === 0) continue;
      n += 1;
      for (let k = 0; k < DESCRIPTION_SIZE; k += 1) this.mean[k]! += numbers[i * DESCRIPTION_SIZE + k]!;
    }
    for (let k = 0; k < DESCRIPTION_SIZE; k += 1) this.mean[k]! /= Math.max(1, n);
    const spread = new Float64Array(DESCRIPTION_SIZE);
    for (let i = 0; i < this.count; i += 1) {
      if (this.open[i] === 1) for (let k = 0; k < DESCRIPTION_SIZE; k += 1) spread[k]! += (numbers[i * DESCRIPTION_SIZE + k]! - this.mean[k]!) ** 2;
    }
    for (const [at, size, weight] of GROUPS) {
      let sum = 0;
      for (let k = at; k < at + size; k += 1) sum += Math.sqrt(spread[k]! / Math.max(1, n)) / size;
      for (let k = at; k < at + size; k += 1) this.scale[k] = sum > 1e-6 ? weight / sum : 0;
    }
    for (let i = 0; i < numbers.length; i += 1) this.described[i] = (numbers[i]! - this.mean[i % DESCRIPTION_SIZE]!) * this.scale[i % DESCRIPTION_SIZE]!;
  }

  private bounds(size: number): Float32Array {
    const groups = Math.ceil(this.count / size);
    const out = new Float32Array(groups * 2 * DESCRIPTION_SIZE);
    for (let g = 0; g < groups; g += 1) {
      const at = g * 2 * DESCRIPTION_SIZE;
      out.fill(Infinity, at, at + DESCRIPTION_SIZE);
      out.fill(-Infinity, at + DESCRIPTION_SIZE, at + 2 * DESCRIPTION_SIZE);
      for (let i = g * size; i < Math.min(this.count, (g + 1) * size); i += 1) {
        if (this.open[i] === 0) continue;
        for (let k = 0; k < DESCRIPTION_SIZE; k += 1) {
          const v = this.described[i * DESCRIPTION_SIZE + k]!;
          out[at + k] = Math.min(out[at + k]!, v);
          out[at + DESCRIPTION_SIZE + k] = Math.max(out[at + DESCRIPTION_SIZE + k]!, v);
        }
      }
    }
    return out;
  }

  /** How fast a clip goes over the ground at its fastest (units a second, over a third of a second). */
  private speedOf(c: MatchClip): number {
    const span = Math.min(c.count - 1, Math.round(MATCH_AHEAD[0]! / c.step));
    let most = 0;
    for (let f = 0; span > 0 && f + span < c.count; f += 1) {
      const [a, b] = [(c.first + f) * 3, (c.first + f + span) * 3];
      most = Math.max(most, Math.hypot(this.path[b]! - this.path[a]!, this.path[b + 1]! - this.path[a + 1]!) / (span * c.step));
    }
    return most;
  }

  /** The frame of clip `clip` nearest to `time`. */
  frameAt(clip: number, time: number): number {
    const c = this.clips[clip]!;
    return c.first + Math.min(c.count - 1, Math.max(0, Math.round(time / c.step)));
  }

  /** The clip a frame belongs to and its time in it. */
  whereIs(frame: number): { clip: number; time: number } {
    const clip = this.clipOf[frame]!;
    const c = this.clips[clip]!;
    return { clip, time: (frame - c.first) * c.step };
  }

  /** Whether each foot stands at a time of a clip. */
  standing(clip: number, time: number): readonly [boolean, boolean] {
    const down = this.down[this.frameAt(clip, time)]!;
    return [(down & 1) !== 0, (down & 2) !== 0];
  }

  /** What the clip's path does from `from` to `to` seconds (a looping clip's `to` may lie past its end), in the path's frame at `from`. */
  travel(clip: number, from: number, to: number): PathPoint {
    const c = this.clips[clip]!;
    if (c.loops && to > c.duration) {
      const rest = goOn({ x: 0, z: 0, yaw: 0 }, this.travel(clip, from, c.duration));
      return goOn(rest, this.travel(clip, 0, Math.min(c.duration, to - c.duration)));
    }
    const at = (time: number): PathPoint => {
      const f = Math.min(c.count - 1, Math.max(0, time / c.step));
      const i = Math.floor(f);
      const [a, b, k] = [(c.first + i) * 3, (c.first + Math.min(c.count - 1, i + 1)) * 3, f - i];
      const p = this.path;
      return { x: p[a]! + (p[b]! - p[a]!) * k, z: p[a + 1]! + (p[b + 1]! - p[a + 1]!) * k, yaw: p[a + 2]! + (p[b + 2]! - p[a + 2]!) * k };
    };
    return stepTo(at(from), at(to));
  }

  /** The root bone relative to the path at a time of a clip: three numbers of its place, then its rotation, in the model's space. */
  rootAt(clip: number, time: number, out: number[]): void {
    const c = this.clips[clip]!;
    const f = Math.min(c.count - 1, Math.max(0, time / c.step));
    const i = Math.floor(f);
    const [a, b, k] = [(c.first + i) * PLACE, (c.first + Math.min(c.count - 1, i + 1)) * PLACE, f - i];
    const p = this.place;
    let same = 0;
    for (let n = 3; n < PLACE; n += 1) same += p[a + n]! * p[b + n]!;
    for (let n = 0; n < PLACE; n += 1) out[n] = p[a + n]! * (1 - k) + (n >= 3 && same < 0 ? -1 : 1) * p[b + n]! * k;
  }

  /** A place and a rotation in the model's space as the root bone's own translation and rotation (under its parent). */
  underParent(place: readonly number[]): { translation: [number, number, number]; rotation: [number, number, number, number] } {
    const m = this.toParent;
    const [x, y, z] = [place[0]!, place[1]!, place[2]!];
    return {
      translation: [m[0]! * x + m[4]! * y + m[8]! * z + m[12]!, m[1]! * x + m[5]! * y + m[9]! * z + m[13]!, m[2]! * x + m[6]! * y + m[10]! * z + m[14]!],
      rotation: quatMultiply(this.toParentTurn, [place[3]!, place[4]!, place[5]!, place[6]!]),
    };
  }

  /** Look for the body as it is in `frame` (null: whatever it is) on the path through `ahead` (steps in the path's own frame, one for each of {@link MATCH_AHEAD}). */
  want(out: WantedFrame, frame: number | null, ahead: readonly PathPoint[]): void {
    const { numbers } = out;
    ahead.forEach((p, k) => describePath(numbers, 0, k, p));
    for (let k = 0; k < HIPS_SPEED; k += 1) numbers[k] = (numbers[k]! - this.mean[k]!) * this.scale[k]!;
    out.size = frame === null ? HIPS_SPEED : DESCRIPTION_SIZE;
    if (frame !== null) for (let k = HIPS_SPEED; k < DESCRIPTION_SIZE; k += 1) numbers[k] = this.described[frame * DESCRIPTION_SIZE + k]!;
  }

  /** How far a frame is from a wanted description: the squared distance of the paths, and what the bodies' counts (once it is past `most`, any number from there on). */
  distance(frame: number, wanted: WantedFrame, most = Infinity): number {
    const at = frame * DESCRIPTION_SIZE;
    const sum = (from: number, to: number, limit: number): number => {
      let d = 0;
      for (let k = from; k < to && d < limit; k += 1) d += (this.described[at + k]! - wanted.numbers[k]!) ** 2;
      return d;
    };
    const path = sum(0, HIPS_SPEED, most);
    return path >= most || wanted.size === HIPS_SPEED ? path : path + counted(sum(HIPS_SPEED, DESCRIPTION_SIZE, uncounted(most - path)));
  }

  /** The frame nearest to a wanted description, if one is nearer than `within`. */
  nearest(wanted: WantedFrame, within = Infinity): { frame: number; distance: number } | null {
    const { numbers, size } = wanted;
    let best = within;
    let found = -1;
    /** Whether a group may hold a nearer frame. */
    const may = (bounds: Float32Array, group: number): boolean => {
      const at = group * 2 * DESCRIPTION_SIZE;
      const under = (from: number, to: number, limit: number): number => {
        let sum = 0;
        for (let k = from; k < to && sum < limit; k += 1) {
          const v = numbers[k]!;
          const d = v < bounds[at + k]! ? bounds[at + k]! - v : v > bounds[at + DESCRIPTION_SIZE + k]! ? v - bounds[at + DESCRIPTION_SIZE + k]! : 0;
          sum += d * d;
        }
        return sum;
      };
      const path = under(0, HIPS_SPEED, best);
      if (path >= best || size === HIPS_SPEED) return path < best;
      const limit = uncounted(best - path);
      return under(HIPS_SPEED, DESCRIPTION_SIZE, limit) < limit;
    };
    const span = SMALL * LARGE;
    for (let g = 0; g * span < this.count; g += 1) {
      if (!may(this.large, g)) continue;
      for (let s = g * LARGE; s < (g + 1) * LARGE && s * SMALL < this.count; s += 1) {
        if (!may(this.small, s)) continue;
        for (let i = s * SMALL; i < Math.min(this.count, (s + 1) * SMALL); i += 1) {
          if (this.open[i] === 0) continue;
          const d = this.distance(i, wanted, best);
          if (d < best) {
            best = d;
            found = i;
          }
        }
      }
    }
    return found < 0 ? null : { frame: found, distance: best };
  }
}
