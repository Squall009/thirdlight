/**
 * Every frame of a matching motion's clips, and what can be asked of them.
 *
 * By time: where a clip's path goes, where the bone that carries it is about
 * that path, which feet stand, how the body is. By use: the search among the
 * moments a character goes about or holds on with (`frame-search.ts`), and the
 * pieces a move made once is played from.
 *
 * - **Past a clip's end** its path goes straight on at the last speed. A clip
 *   that ends in the pose and the motion it starts with loops: its path goes
 *   on from its start.
 * - **A jump** in a clip that goes about is a piece for the air. Nobody on
 *   their feet plays into it: the clip ends for them before it gathers itself
 *   for the jump, and begins again where it lands.
 *
 * Pure and deterministic, like the poser it reads with.
 */
import { decomposeMat4, invertMat4, mat4, quatMultiply, type Mat4, type Quat } from '@thirdlight/shared';

import { AHEAD_SIZE, BODY_SIZE, describeAhead, FEET_AT, FEET_SPEED, FrameSearch, HANDS_AT, HIPS_AT, HIPS_SPEED, MATCH_AHEAD, PATH_FACING } from './frame-search';
import { ClipPath, GATHERS, goesOf, legsOf, nodesOf, readClip, type Goes, type MatchMotionLike, type ReadClip, type ReadModel, type Use } from './motion-clips';
import { goOn, seen, stepTo, type PathPoint } from './path-point';
import type { RigPoser } from './rig-pose';

/** One clip of the set. */
export interface MatchClip {
  readonly assetId: string;
  readonly clip: string;
  readonly duration: number;
  readonly use: Use;
  readonly goes: Goes;
  /** Its first frame in the set, how many it has and the seconds from one to the next. */
  readonly first: number;
  readonly count: number;
  readonly step: number;
  readonly loops: boolean;
}

/** A piece of a clip that a move made once is played from. */
export interface MatchPiece {
  readonly clip: number;
  /** Seconds in the clip. */
  readonly from: number;
  readonly to: number;
  /** Where the clip takes its object from the one to the other, as seen by one that faces the way it does at the end; and the highest that gets over its start. */
  readonly way: PathPoint;
  readonly top: number;
}

/** Seconds at the end of a clip that no search picks: a clip chosen there would be over before it has faded in. */
const TAIL = 0.3;

/** A foot stands while its ball is this near to its height at rest and this slow (of the legs' length, and a second). */
const STANDS_LOW = 0.06;
const STANDS_STILL = 0.8;

/** A clip stands where its path leads less far than this in a third of a second (of the legs' length), and turns less (radians). */
const RESTS = 0.05;

/** A set none of whose clips goes this much of the legs' length a second has no path to match. */
const TRAVELS = 0.3;

/** Numbers of a frame's path and of its place: the root bone's translation and rotation relative to the path. */
const PATH = 4;
const PLACE = 7;

/** The uses in the order their clips are laid out in: somebody who is pushed plays from the clips for that and those they stand with. */
const order = (use: Use): number => ['stand', 'pushed', 'crouch', 'prone', 'air', 'hang', 'wall'].indexOf(use);

export class MotionFrames {
  readonly clips: MatchClip[] = [];
  readonly count: number;
  /** The legs' length in the model's units: the measure of a body's paces. */
  readonly legs: number;
  /** The root bone's node name, and the feet's. */
  readonly root: string;
  readonly feet: readonly [left: string, right: string];
  /** The hips carry the clips: where they go is partly how the body holds itself. */
  readonly hipsCarry: boolean;
  /** Its rig's hands are known. */
  readonly hasHands: boolean;
  /** By frame: the path, the root bone about it, the path ahead and the body (the model's units). */
  private readonly path: Float64Array;
  private readonly place: Float64Array;
  private readonly ahead: Float32Array;
  private readonly bodies: Float32Array;
  /** 1: a search may pick it. */
  private readonly open: Uint8Array;
  /** Seconds a character on its feet may play on from it, and for how many of them it goes on standing (0: it goes somewhere). */
  private readonly left: Float32Array;
  private readonly rests: Float32Array;
  /** Which feet stand: 1 the first, 2 the second. */
  private readonly down: Uint8Array;
  private readonly clipOf: Uint16Array;
  private readonly searches = new Map<Use, FrameSearch>();
  private readonly pieces = new Map<Use, MatchPiece[]>();
  /** The root bone's parent at rest, inverted: its rotation and its matrix. */
  private readonly toParent: Mat4;
  private readonly toParentTurn: Quat;

  /** The frames of a motion on a rig, or why there are none. */
  static of(poser: RigPoser, motion: MatchMotionLike): MotionFrames | string {
    const nodes = nodesOf(poser, motion);
    if (typeof nodes === 'string') return nodes;
    const rest = (node: number): Mat4 => poser.nodeMatrix(node, null, mat4());
    const model: ReadModel = { nodes, rest: rest(nodes.root), legs: legsOf(poser, nodes), balls: [rest(nodes.balls[0])[13]!, rest(nodes.balls[1])[13]!] };
    const read: ReadClip[] = [];
    for (const clip of motion.clips) {
      const r = readClip(poser, clip, model);
      if (r === null) return `the build has no clip "${clip.clip}" for it`;
      read.push(r);
    }
    if (!read.some((r) => r.use === 'stand')) return 'none of its clips is for going about on foot';
    // One use's frames lie together.
    read.sort((a, b) => order(a.use) - order(b.use) || (a.use < b.use ? -1 : a.use > b.use ? 1 : 0));
    const frames = new MotionFrames(poser, model, read);
    return frames.fastest('stand') < TRAVELS * frames.legs ? `none of its clips goes anywhere: the bone "${frames.root}" stays on the spot in all of them (clips made "in place" have no path to match)` : frames;
  }

  private constructor(poser: RigPoser, model: ReadModel, read: readonly ReadClip[]) {
    const { nodes } = model;
    this.root = poser.rig.nodes[nodes.root]!.name;
    this.feet = [poser.rig.nodes[nodes.feet[0]]!.name, poser.rig.nodes[nodes.feet[1]]!.name];
    this.legs = model.legs;
    this.hipsCarry = nodes.root === nodes.hips;
    this.hasHands = nodes.hands !== null;
    const parent = poser.rig.nodes[nodes.root]!.parent;
    this.toParent = invertMat4(mat4(), parent < 0 ? mat4() : poser.nodeMatrix(parent, null, mat4()));
    this.toParentTurn = [0, 0, 0, 1];
    decomposeMat4(this.toParent, [0, 0, 0], this.toParentTurn, [1, 1, 1]);

    this.count = read.reduce((n, r) => n + r.count, 0);
    this.path = new Float64Array(this.count * PATH);
    this.place = new Float64Array(this.count * PLACE);
    this.ahead = new Float32Array(this.count * AHEAD_SIZE);
    this.bodies = new Float32Array(this.count * BODY_SIZE);
    this.open = new Uint8Array(this.count);
    this.left = new Float32Array(this.count);
    this.rests = new Float32Array(this.count);
    this.down = new Uint8Array(this.count);
    this.clipOf = new Uint16Array(this.count);
    const low = model.balls.map((y) => y + STANDS_LOW * this.legs);
    let first = 0;
    for (const r of read) {
      this.addClip(r, first, low);
      first += r.count;
    }
    const framesFor = (use: Use): number => this.clips.reduce((n, c) => n + (c.use === use ? c.count : 0), 0);
    for (const use of new Set(read.map((r) => r.use))) {
      if (goesOf(use) === 'once' || use === 'air' || use === 'pushed') continue;
      const usual = framesFor(use);
      const range = { first: this.clips.find((c) => c.use === use)!.first, count: usual + (use === 'stand' ? framesFor('pushed') : 0), usual, ahead: this.ahead, bodies: this.bodies, open: this.open, left: this.left, rests: this.rests };
      this.searches.set(use, goesOf(use) === 'ground' ? new FrameSearch(range, null, false) : new FrameSearch(range, this.legs, this.hasHands));
    }
  }

  private addClip(r: ReadClip, first: number, low: readonly number[]): void {
    const { count, step, loops, use, path } = r;
    const clip = this.clips.length;
    const goes = goesOf(use);
    this.clips.push({ assetId: r.ref.assetId, clip: r.ref.clip, duration: r.ref.duration, use, goes, first, count, step, loops });
    this.addPieces(r, clip, goes);
    const last = count - 1;
    // How something thrown rises in a jump, which the object does by itself.
    const lift = new Float64Array(count);
    for (const { from, to, rise } of r.flights) {
      for (let f = from; f <= to; f += 1) lift[f] = rise * 4 * ((f - from) / Math.max(1, to - from)) * ((to - f) / Math.max(1, to - from));
    }
    /** How a point moves at frame `f` (units a second), across a loop's end too. */
    const speedOf = (places: readonly (readonly number[])[], f: number): number[] => {
      const between = (a: number, b: number): number[] => [places[b]![0]! - places[a]![0]!, places[b]![1]! - places[a]![1]!, places[b]![2]! - places[a]![2]!];
      if (last === 0) return [0, 0, 0];
      if (!loops || (f !== 0 && f !== last)) {
        const [a, b] = [Math.max(0, f - 1), Math.min(last, f + 1)];
        return between(a, b).map((v) => v / ((b - a) * step));
      }
      // The frame before the first is the last but one, as the path stands there.
      const [back, on] = [between(last - 1, last), between(0, 1)];
      const [bx, bz] = seen(path[last]!.yaw, back[0]!, back[2]!);
      const [ox, oz] = seen(path[0]!.yaw, on[0]!, on[2]!);
      const mid = goOn({ x: 0, y: 0, z: 0, yaw: path[f]!.yaw }, { x: (bx + ox) / 2, y: 0, z: (bz + oz) / 2, yaw: 0 });
      return [mid.x / step, (back[1]! + on[1]!) / 2 / step, mid.z / step];
    };
    const goesOnTo = new ClipPath(path, loops);
    const [t, q]: [number[], Quat] = [[0, 0, 0], [0, 0, 0, 1]];
    for (let f = 0; f < count; f += 1) {
      const p = path[f]!;
      const i = first + f;
      const up = p.y + lift[f]!;
      this.path.set([p.x, p.y, p.z, p.yaw], i * PATH);
      this.clipOf[i] = clip;
      decomposeMat4(r.root[f]!, t, q, [1, 1, 1]);
      const [px, pz] = seen(p.yaw, t[0]! - p.x, t[2]! - p.z);
      this.place.set([px, t[1]! - up, pz, ...quatMultiply([0, Math.sin(-p.yaw / 2), 0, Math.cos(-p.yaw / 2)], q)], i * PLACE);
      const body = i * BODY_SIZE;
      const put = (at: number, x: number, y: number, z: number): void => {
        const [sx, sz] = seen(p.yaw, x, z);
        this.bodies.set([sx, y, sz], body + at);
      };
      const putPlace = (at: number, v: readonly number[]): void => put(at, v[0]! - p.x, v[1]! - up, v[2]! - p.z);
      const putSpeed = (at: number, v: readonly number[]): void => put(at, v[0]!, v[1]!, v[2]!);
      this.bodies[body + HIPS_AT] = r.hips[f]![1]! - up;
      putSpeed(HIPS_SPEED, speedOf(r.hips, f));
      for (const side of [0, 1] as const) {
        putSpeed(FEET_SPEED + side * 3, speedOf(r.feet[side], f));
        putPlace(FEET_AT + side * 3, r.feet[side][f]!);
        if (r.hands !== null) putPlace(HANDS_AT + side * 3, r.hands[side][f]!);
        const ball = speedOf(r.balls[side], f);
        if (goes === 'ground' && r.balls[side][f]![1]! < low[side]! && Math.hypot(ball[0]!, ball[2]!) < STANDS_STILL * this.legs) this.down[i]! |= 1 << side;
      }
      if (goes !== 'once') describeAhead(this.ahead, i * AHEAD_SIZE, MATCH_AHEAD.map((seconds) => stepTo(p, goesOnTo.at(f + seconds / step))), goes === 'wall');
    }
    this.close(r, first);
    if (goes !== 'once') this.rest(first, count, step, loops);
  }

  /** For how long a clip goes on standing from each of its frames. */
  private rest(first: number, count: number, step: number, loops: boolean): void {
    const stands = (i: number): boolean => {
      const at = i * AHEAD_SIZE;
      return Math.hypot(this.ahead[at]!, this.ahead[at + 1]!) < RESTS * this.legs && Math.abs(this.ahead[at + PATH_FACING]!) < RESTS;
    };
    let on = loops ? Infinity : 0;
    for (let i = first; loops && i < first + count; i += 1) if (!stands(i)) on = 0;
    for (let i = first + count - 1; i >= first; i -= 1) this.rests[i] = on = stands(i) ? on + step : 0;
  }

  /** The pieces of a clip for moves made once: its jumps, or all of it. */
  private addPieces(r: ReadClip, clip: number, goes: Goes): void {
    const add = (use: Use, piece: MatchPiece): void => {
      this.pieces.set(use, [...(this.pieces.get(use) ?? []), piece]);
    };
    for (const { from, to, rise } of r.flights) add('air', { clip, from: from * r.step, to: to * r.step, way: this.seenAtEnd(r, from, to), top: rise });
    if (goes !== 'once') return;
    const height = (f: number): number => r.root[f]![13]! - r.root[0]![13]!;
    add(r.use, { clip, from: 0, to: r.ref.duration, way: this.seenAtEnd(r, 0, r.count - 1), top: r.root.reduce((top, _, f) => Math.max(top, height(f)), 0) });
  }

  /** The way of the bone that carries a clip between two frames, as seen by an object that faces the way it does at the second. */
  private seenAtEnd(r: ReadClip, from: number, to: number): PathPoint {
    const [a, b] = [r.root[from]!, r.root[to]!];
    const end = r.path[to]!.yaw;
    const [x, z] = seen(end, b[12]! - a[12]!, b[14]! - a[14]!);
    return { x, y: b[13]! - a[13]!, z, yaw: r.facing[to]! - r.facing[from]! };
  }

  /** How long a character on its feet or holding on may play on from each frame of a clip, and where a search may put it in. */
  private close(r: ReadClip, first: number): void {
    const { count, step, loops } = r;
    if (goesOf(r.use) === 'once' || r.use === 'air') return;
    if (loops || count === 1) {
      this.left.fill(Infinity, first, first + count);
      // A loop's last frame is its first again.
      this.open.fill(1, first, first + Math.max(1, count - 1));
      return;
    }
    let from = 0;
    for (const { stretchEnds, goesOnAt } of [...r.flights.map((j) => ({ stretchEnds: j.from - Math.ceil(GATHERS / step), goesOnAt: j.to })), { stretchEnds: count - 1, goesOnAt: count }]) {
      const tail = Math.min(stretchEnds - from, Math.ceil(TAIL / step));
      for (let f = from; f <= stretchEnds; f += 1) {
        this.left[first + f] = (stretchEnds - f) * step;
        this.open[first + f] = f <= stretchEnds - tail ? 1 : 0;
      }
      from = goesOnAt;
    }
  }

  /** How fast the clips for a use go at their fastest (units a second, over a third of a second). */
  fastest(use: Use): number {
    let most = 0;
    for (const c of this.clips) {
      if (c.use !== use) continue;
      const span = Math.min(c.count - 1, Math.round(MATCH_AHEAD[0]! / c.step));
      for (let f = 0; span > 0 && f + span < c.count; f += 1) {
        const [a, b] = [(c.first + f) * PATH, (c.first + f + span) * PATH];
        most = Math.max(most, Math.hypot(this.path[b]! - this.path[a]!, this.path[b + 1]! - this.path[a + 1]!, this.path[b + 2]! - this.path[a + 2]!) / (span * c.step));
      }
    }
    return most;
  }

  /** The search among the moments for a use (null: no clip is for it, or it is a move made once). */
  search(use: Use): FrameSearch | null {
    return this.searches.get(use) ?? null;
  }

  /** The pieces a move made once is played from (none: no clip is for it). */
  once(use: Use): readonly MatchPiece[] {
    return this.pieces.get(use) ?? [];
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

  /** Seconds a character may play on from a time of a clip: until it ends, or gathers itself for a jump. */
  lasts(clip: number, time: number): number {
    return this.left[this.frameAt(clip, time)]!;
  }

  /** Whether each foot stands at a time of a clip. */
  standing(clip: number, time: number): readonly [boolean, boolean] {
    const down = this.down[this.frameAt(clip, time)]!;
    return [(down & 1) !== 0, (down & 2) !== 0];
  }

  /** The path ahead at a time of a clip, as `describeAhead` writes it. */
  aheadAt(clip: number, time: number): Float32Array {
    const at = this.frameAt(clip, time) * AHEAD_SIZE;
    return this.ahead.subarray(at, at + AHEAD_SIZE);
  }

  /** The body at a time of a clip, as its object sees it: that is on the clip's path, or where `at` has it from there. */
  bodyAt(clip: number, time: number, at: PathPoint | null, out: Float64Array): void {
    const from = this.frameAt(clip, time) * BODY_SIZE;
    for (let k = 0; k < BODY_SIZE; k += 1) out[k] = this.bodies[from + k]!;
    if (at === null) return;
    out[HIPS_AT]! -= at.y;
    for (let k = HIPS_SPEED; k < BODY_SIZE; k += 3) {
      const place = k >= FEET_AT;
      const [x, z] = seen(at.yaw, out[k]! - (place ? at.x : 0), out[k + 2]! - (place ? at.z : 0));
      out.set([x, out[k + 1]! - (place ? at.y : 0), z], k);
    }
  }

  /** What the clip's path does from `from` to `to` seconds (a looping clip's `to` may lie past its end), in the path's frame at `from`. */
  travel(clip: number, from: number, to: number): PathPoint {
    const c = this.clips[clip]!;
    if (c.loops && to > c.duration) return goOn(this.travel(clip, from, c.duration), this.travel(clip, 0, Math.min(c.duration, to - c.duration)));
    const at = (time: number): PathPoint => {
      const f = Math.min(c.count - 1, Math.max(0, time / c.step));
      const i = Math.floor(f);
      const [a, b, k] = [(c.first + i) * PATH, (c.first + Math.min(c.count - 1, i + 1)) * PATH, f - i];
      const mix = (n: number): number => this.path[a + n]! + (this.path[b + n]! - this.path[a + n]!) * k;
      return { x: mix(0), y: mix(1), z: mix(2), yaw: mix(3) };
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
}
