/**
 * Feet that stand hold their ground. A character is moved by its controller
 * and its clips are mixed, so a foot the animation has standing would slide a
 * little; here it stays on the spot it came down on until the animation lifts
 * it, and the leg bends to reach it.
 *
 * - A foot stands by its ball (the joint of the toes, or the foot itself in a
 *   rig without them), so the heel lifts and the foot rolls off as animated.
 * - While it stands, the difference between the spot and where the animation
 *   has the ball moves the ankle, and the thigh and the shin turn to reach it
 *   (two bones: the knee stays in the plane it bends in). The foot keeps its
 *   own rotation.
 * - A spot further away than a leg could hold is let go. What is left of a
 *   difference goes while the foot is in the air: it sets off from rest and
 *   catches up, as a foot does.
 * - Nobody rests in half a stride: once the character has come to rest, a foot
 *   that stands far from where the animation has it is lifted a little and put
 *   there, one after the other.
 *
 * Otherwise heights stay the animation's. Stepped with the simulation, from
 * the pose it is given. Pure and deterministic.
 */
import { composeMat4, decomposeMat4, mat4, mulMat4, quatMultiply, smoothstep, type Mat4, type Quat } from '@thirdlight/shared';

import type { AnimatorPlacedBone, AnimatorPose } from './animator';
import { quatConj } from './look-at';
import type { RigPoser } from './rig-pose';

type Vec3 = [number, number, number];

/** How soon a let-go foot is where the animation has it: its difference goes as a damped spring's, this many radians a second. From rest half of it is gone in 0.07 s. */
const COMES_BACK = 25;
/** A foot is let go when the spot is this much of the leg's length from where the animation has it. */
const LETS_GO = 0.35;
/** At rest a foot is put in its place when it is this far from it (of the leg's length): in so many seconds, lifted so high in between. */
const MISPLACED = 0.09;
const PUT_IN = 0.32;
const LIFTED = 0.05;
/** A leg never straightens more than this much of its length (a locked knee snaps). */
const REACH = 0.998;
/** Differences below this much of a leg's length are none. */
const NONE = 1e-4;

/** A leg by its nodes, from the thigh down; the ball is the foot itself in a rig without toes. */
interface Leg {
  readonly nodes: readonly [thigh: number, shin: number, foot: number, ball: number];
  /** Its length at rest, in the model's units. */
  readonly length: number;
}

interface Standing {
  /** The spot on the ground (world x, z), or null in the air. */
  spot: [number, number] | null;
  /** What the ball is moved by now (world), and how fast that changes (a second). */
  by: Vec3;
  going: Vec3;
  /** It is being put in its place: since when (seconds), and what it was moved by then (null: it is not). */
  put: { time: number; readonly from: Vec3 } | null;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const size = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const along = (a: Vec3, k: number, b: Vec3 = [0, 0, 0]): Vec3 => [b[0] + a[0] * k, b[1] + a[1] * k, b[2] + a[2] * k];
const unit = (a: Vec3): Vec3 => along(a, 1 / Math.max(1e-12, size(a)));
const placeOf = (m: Mat4): Vec3 => [m[12]!, m[13]!, m[14]!];

/** The shortest turn from the direction `a` to the direction `b` (never a half turn here: a leg's bones move a little). */
function between(a: Vec3, b: Vec3): Quat {
  const [p, q] = [unit(a), unit(b)];
  const c: Vec3 = [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
  const w = 1 + dot(p, q);
  const n = 1 / Math.max(1e-9, Math.hypot(c[0], c[1], c[2], w));
  return [c[0] * n, c[1] * n, c[2] * n, w * n];
}

/** Where an object stands in the world: its place on the ground, its facing and its scale. */
export interface Stand {
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
  readonly scale: number;
}

/** A foot in the air: what it was moved by goes, until less than `none` of it is left. */
function comeBack(s: Standing, none: number, dt: number): void {
  const left = Math.exp(-COMES_BACK * dt);
  const pull = along(s.by, COMES_BACK, s.going);
  s.by = along(along(pull, dt, s.by), left);
  s.going = along(along(pull, -COMES_BACK * dt, s.going), left);
  if (size(s.by) < none && size(s.going) * dt < none) [s.by, s.going] = [[0, 0, 0], [0, 0, 0]];
}

export class PlantedFeet {
  /** The feet's nodes, the left one first. */
  readonly nodes: readonly [number, number];
  private readonly legs: readonly Leg[];
  private readonly standing: Standing[];
  /** The nodes down to the balls, parents first, and their matrices in the model's space. */
  private readonly chain: readonly number[];
  private readonly at = new Map<number, Mat4>();
  private readonly local = mat4();
  private readonly trs = { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] };

  private constructor(private readonly poser: RigPoser, legs: readonly [Leg, Leg]) {
    this.legs = legs;
    this.nodes = [legs[0].nodes[2], legs[1].nodes[2]];
    this.standing = legs.map(() => ({ spot: null, by: [0, 0, 0], going: [0, 0, 0], put: null }));
    const all = new Set<number>();
    for (const leg of legs) for (let i: number = leg.nodes[3]; i >= 0; i = poser.rig.nodes[i]!.parent) all.add(i);
    this.chain = [...all].sort((a, b) => a - b);
    for (const node of this.chain) this.at.set(node, mat4());
  }

  /** The legs above these feet, or null when one is no leg (a thigh and a shin over a foot). */
  static of(poser: RigPoser, feet: readonly [string, string]): PlantedFeet | null {
    const { nodes } = poser.rig;
    const legOf = (name: string): Leg | null => {
      const foot = poser.nodeIndex(name);
      const shin = foot < 0 ? -1 : nodes[foot]!.parent;
      const thigh = shin < 0 ? -1 : nodes[shin]!.parent;
      if (thigh < 0 || nodes[thigh]!.parent < 0) return null;
      const toes = nodes.findIndex((n) => n.parent === foot);
      const rest = [thigh, shin, foot].map((n) => placeOf(poser.nodeMatrix(n, null, mat4())));
      const length = size(sub(rest[1]!, rest[0]!)) + size(sub(rest[2]!, rest[1]!));
      return length > 0 ? { nodes: [thigh, shin, foot, toes < 0 ? foot : toes], length } : null;
    };
    const [left, right] = [legOf(feet[0]), legOf(feet[1])];
    return left === null || right === null ? null : new PlantedFeet(poser, [left, right]);
  }

  /** The object was put somewhere else, or starts over: no foot stands anywhere yet. */
  reset(): void {
    for (const s of this.standing) {
      s.spot = null;
      s.by = [0, 0, 0];
      s.going = [0, 0, 0];
      s.put = null;
    }
  }

  /** What the object stands on moved it by (x, z): the spots go along. */
  carry(x: number, z: number): void {
    for (const s of this.standing) if (s.spot !== null) s.spot = [s.spot[0] + x, s.spot[1] + z];
  }

  /**
   * One step on: the legs' bones for the pose the clips gave, with the feet
   * the animation has standing (`down`) on their spots. `rests`: the character
   * has come to rest.
   */
  step(pose: AnimatorPose, stand: Stand, down: readonly [boolean, boolean], dt: number, rests = false): AnimatorPlacedBone[] {
    const holds = this.standing.some((s, i) => down[i] || s.spot !== null || size(s.by) > 0);
    if (!holds) return [];
    this.readChain(pose);
    const [c, k] = [Math.cos(stand.yaw), Math.sin(stand.yaw)];
    const out: AnimatorPlacedBone[] = [];
    if (rests) this.putOne(stand.scale);
    this.legs.forEach((leg, i) => {
      const s = this.standing[i]!;
      const ball = placeOf(this.at.get(leg.nodes[3])!);
      const x = stand.x + (ball[0] * c + ball[2] * k) * stand.scale;
      const z = stand.z + (ball[2] * c - ball[0] * k) * stand.scale;
      const length = leg.length * stand.scale;
      const was = s.by;
      if (!down[i]) [s.spot, s.put] = [null, null];
      else if (s.spot === null && s.put === null) s.spot = [x + s.by[0], z + s.by[2]];
      if (s.spot !== null && Math.hypot(s.spot[0] - x, s.spot[1] - z) > LETS_GO * length) s.spot = null;
      if (s.put !== null) this.goOnPutting(s, s.put, length, dt);
      else if (s.spot === null) comeBack(s, NONE * length, dt);
      else s.by = [s.spot[0] - x, 0, s.spot[1] - z];
      if (s.put !== null || s.spot !== null) s.going = along(sub(s.by, was), 1 / dt);
      if (size(s.by) === 0) return;
      const by: Vec3 = [(s.by[0] * c - s.by[2] * k) / stand.scale, s.by[1] / stand.scale, (s.by[0] * k + s.by[2] * c) / stand.scale];
      out.push(...this.reach(leg, by));
    });
    return out;
  }

  /** The foot furthest from its place is lifted, unless one is on its way or both stand well. */
  private putOne(scale: number): void {
    if (this.standing.some((s) => s.spot === null)) return;
    const off = this.standing.map((s, i) => size(s.by) / (this.legs[i]!.length * scale));
    const s = this.standing[off[1]! > off[0]! ? 1 : 0]!;
    if (Math.max(...off) < MISPLACED) return;
    s.spot = null;
    s.put = { time: 0, from: s.by };
  }

  /** A foot on its way to its place. */
  private goOnPutting(s: Standing, put: { time: number; readonly from: Vec3 }, length: number, dt: number): void {
    put.time += dt;
    const k = smoothstep(0, PUT_IN, put.time);
    s.by = along(put.from, 1 - k, [0, LIFTED * length * Math.sin(Math.PI * k), 0]);
    if (put.time >= PUT_IN) [s.by, s.put] = [[0, 0, 0], null];
  }

  private readChain(pose: AnimatorPose): void {
    const { t, r, s } = this.trs;
    for (const node of this.chain) {
      this.poser.localTRS(node, pose, t, r, s);
      composeMat4(this.local, t, r, s);
      const parent = this.at.get(this.poser.rig.nodes[node]!.parent);
      if (parent === undefined) this.at.get(node)!.set(this.local);
      else mulMat4(this.at.get(node)!, parent, this.local);
    }
  }

  /** The leg's bones with the ankle moved by `by` (the model's space), the foot's own rotation kept. */
  private reach(leg: Leg, by: Vec3): AnimatorPlacedBone[] {
    const { nodes } = this.poser.rig;
    const [thigh, shin, foot] = leg.nodes;
    const [hip, knee, ankle] = [thigh, shin, foot].map((n) => placeOf(this.at.get(n)!)) as [Vec3, Vec3, Vec3];
    const [upper, lower] = [sub(knee, hip), sub(ankle, knee)];
    const [a, b] = [size(upper), size(lower)];
    const to = sub(along(by, 1, ankle), hip);
    const far = Math.min((a + b) * REACH, Math.max(Math.abs(a - b) * 1.001, size(to)));
    const line = unit(to);
    // The knee's side of the line from hip to ankle, as it bends now.
    const now = unit(sub(ankle, hip));
    const side = sub(upper, along(now, dot(upper, now)));
    const out = unit(sub(side, along(line, dot(side, line))));
    const cos = (a * a + far * far - b * b) / (2 * a * far);
    const bent = along(out, a * Math.sqrt(Math.max(0, 1 - cos * cos)), along(line, a * cos));
    const turned = [this.turnOf(nodes[thigh]!.parent), ...[thigh, shin, foot].map((n) => this.turnOf(n))] as [Quat, Quat, Quat, Quat];
    const newThigh = quatMultiply(between(upper, bent), turned[1]);
    const newShin = quatMultiply(between(lower, sub(along(line, far), bent)), turned[2]);
    return [
      { node: nodes[thigh]!.name, rotation: quatMultiply(quatConj(turned[0]), newThigh) },
      { node: nodes[shin]!.name, rotation: quatMultiply(quatConj(newThigh), newShin) },
      { node: nodes[foot]!.name, rotation: quatMultiply(quatConj(newShin), turned[3]) },
    ];
  }

  private turnOf(node: number): Quat {
    const r: Quat = [0, 0, 0, 1];
    decomposeMat4(this.at.get(node)!, [0, 0, 0], r, [1, 1, 1]);
    return r;
  }
}
