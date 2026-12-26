/**
 * An actor's captured movement put on a character's skeleton.
 *
 * - **Turns.** Each bone follows one of the actor's joints: what the joint
 *   turned since the actor stood still turns the bone from its rest pose. A
 *   rest pose is not how the actor stood (arms out, feet straight), so each
 *   bone first gets the turn between the two: a limb's from where it points,
 *   and from the way its knee or elbow bends in the capture.
 * - **Feet.** The two bodies differ a little in their proportions, so the
 *   legs are bent until the feet stand where the actor's stood. While the
 *   ball of a foot rests on the ground it is held on one spot, at the height
 *   it has in the rest pose.
 * - **The path.** Where the actor went, and which way they faced, is taken
 *   out of the hips and put on the `root` bone: a point on the ground under
 *   the body that moves and turns without the sway of each step. Every other
 *   bone is posed on top of it.
 */
import { quatMultiply, smoothSamples, type Quat } from '@thirdlight/shared';

import type { BvhMotion } from './bvh.mts';
import { about, add, angleAbout, between, cross, dot, inverse, length, mix, rotate, scale, sub, turns, unit, yawTurn, type Vec3 } from './math.mts';

/** A bone of the character's skeleton at rest (parents come before their children). */
export interface Bone {
  readonly name: string;
  readonly parent: number;
  readonly translation: Vec3;
  readonly rotation: Quat;
}

/** A clip on the character: each bone's turn under its parent in every frame, and the two bones that also move. */
export interface CharacterClip {
  readonly frames: number;
  readonly rotations: ReadonlyMap<string, readonly Quat[]>;
  readonly translations: ReadonlyMap<string, readonly Vec3[]>;
  /** How far the feet that stand slid before they were held (metres a second, the mean), and the frames in which a leg was too short. */
  readonly slid: number;
  readonly short: number;
}

/** The actor's joint each bone follows. */
const FOLLOWS: Readonly<Record<string, string>> = {
  hips: 'Hips', spine: 'Spine', chest: 'Spine1', neck: 'Neck', head: 'Head',
  shoulder_L: 'LeftShoulder', upperarm_L: 'LeftArm', lowerarm_L: 'LeftForeArm', hand_L: 'LeftHand',
  shoulder_R: 'RightShoulder', upperarm_R: 'RightArm', lowerarm_R: 'RightForeArm', hand_R: 'RightHand',
  upperleg_L: 'LeftUpLeg', lowerleg_L: 'LeftLeg', foot_L: 'LeftFoot', toe_L: 'LeftToeBase',
  upperleg_R: 'RightUpLeg', lowerleg_R: 'RightLeg', foot_R: 'RightFoot', toe_R: 'RightToeBase',
};
/** The limbs, from the body outwards: the bone, and the actor's joint at its far end. */
const LIMBS: readonly (readonly (readonly [bone: string, end: string])[])[] = [
  [['upperarm_L', 'LeftForeArm'], ['lowerarm_L', 'LeftHand'], ['hand_L', 'LeftHandEnd']],
  [['upperarm_R', 'RightForeArm'], ['lowerarm_R', 'RightHand'], ['hand_R', 'RightHandEnd']],
  [['upperleg_L', 'LeftLeg'], ['lowerleg_L', 'LeftFoot']],
  [['upperleg_R', 'RightLeg'], ['lowerleg_R', 'RightFoot']],
];
const SIDES = ['L', 'R'] as const;

/** A foot's ball stands while it is this low over its height at rest (m) and this slow (m/s). */
const STANDS_BELOW = 0.035;
const STANDS_SLOWER = 0.45;
/** Frames over which a held foot is let go. */
const LET_GO = 4;
/** A knee or an elbow bent less than this (radians) says nothing about the way it bends. */
const BENT = 0.35;
/** Half the width of a path's smoothing (seconds), when a take asks for no other: about one step to each side. */
const PATH_HALF = 0.4;

const UP: Vec3 = [0, 1, 0];
/** A Blender bone points along its own y. */
const ALONG: Vec3 = [0, 1, 0];
const flat = (v: Vec3): Vec3 => [v[0], 0, v[2]];
const headingOf = (v: Vec3): number => Math.atan2(v[0], v[2]);

interface Rest {
  readonly turn: ReadonlyMap<string, Quat>;
  readonly place: ReadonlyMap<string, Vec3>;
}

function restOf(bones: readonly Bone[]): Rest {
  const turn = new Map<string, Quat>();
  const place = new Map<string, Vec3>();
  for (const b of bones) {
    const parent = b.parent < 0 ? null : bones[b.parent]!.name;
    turn.set(b.name, parent === null ? b.rotation : quatMultiply(turn.get(parent)!, b.rotation));
    place.set(b.name, parent === null ? b.translation : add(place.get(parent)!, rotate(turn.get(parent)!, b.translation)));
  }
  return { turn, place };
}

/** Where a joint between two bones points as it bends (at right angles to the line past it), and how much it is bent (radians). */
function bend(from: Vec3, joint: Vec3, to: Vec3): { way: Vec3; angle: number } {
  const line = unit(sub(to, from));
  const out = sub(joint, from);
  const angle = Math.acos(Math.min(1, Math.max(-1, dot(unit(out), unit(sub(to, joint))))));
  return { way: unit(sub(out, scale(line, dot(out, line)))), angle };
}

export class Retarget {
  private readonly rest: Rest;
  /** Bone → the turn from its rest pose to how the actor stood. */
  private readonly stand = new Map<string, Quat>();
  /** Metres of the character a unit of the capture. */
  private readonly size: number;
  /** The ground under the character's rest pose (its lowest: the root bone). */
  private readonly ground: number;

  /**
   * `standing`: a frame of `calm` in which the actor stands still and
   * upright; `moving`: captures with bent knees and elbows.
   */
  constructor(
    private readonly bones: readonly Bone[],
    private readonly calm: BvhMotion,
    private readonly standing: number,
    moving: readonly BvhMotion[],
  ) {
    this.rest = restOf(bones);
    this.ground = this.rest.place.get('root')![1];
    const leg = (at: (name: string) => Vec3, a: string, b: string, c: string): number => length(sub(at(b), at(a))) + length(sub(at(c), at(b)));
    this.size = leg((n) => this.rest.place.get(n)!, 'upperleg_L', 'lowerleg_L', 'foot_L') / leg((n) => this.actor(n), 'LeftUpLeg', 'LeftLeg', 'LeftFoot');

    const facing = yawTurn(headingOf(cross(sub(this.actor('LeftUpLeg'), this.actor('RightUpLeg')), UP)));
    for (const bone of Object.keys(FOLLOWS)) this.stand.set(bone, facing);
    for (const limb of LIMBS) this.standLimb(limb, facing, moving);
    for (const side of SIDES) {
      const [foot, toe] = [`foot_${side}`, `toe_${side}`];
      const own = headingOf(sub(this.rest.place.get(toe)!, this.rest.place.get(foot)!));
      const actor = headingOf(sub(this.actor(FOLLOWS[toe]!), this.actor(FOLLOWS[foot]!)));
      for (const b of [foot, toe]) this.stand.set(b, yawTurn(actor - own));
    }
  }

  private actor(joint: string): Vec3 {
    return this.calm.position.get(joint)![this.standing]!;
  }

  private standLimb(limb: (typeof LIMBS)[number], facing: Quat, moving: readonly BvhMotion[]): void {
    let turn = facing;
    limb.forEach(([bone, end], i) => {
      const joint = FOLLOWS[bone]!;
      const points = unit(sub(this.actor(end), this.actor(joint)));
      turn = turns(between(rotate(turn, rotate(this.rest.turn.get(bone)!, ALONG)), points), turn);
      if (i === 0) {
        // The way the knee or elbow bends: at rest from the bones, the actor's from the frames in which it is well bent.
        const [middle, far] = [limb[1]![0], limb[1]![1]];
        const farBone = far.endsWith('Hand') ? `hand_${bone.slice(-1)}` : `foot_${bone.slice(-1)}`;
        const own = rotate(turn, bend(this.rest.place.get(bone)!, this.rest.place.get(middle)!, this.rest.place.get(farBone)!).way);
        let sum: Vec3 = [0, 0, 0];
        for (const m of moving) {
          for (let f = 0; f < m.frames; f += 1) {
            const b = bend(m.position.get(joint)![f]!, m.position.get(end)![f]!, m.position.get(far)![f]!);
            if (b.angle > BENT) sum = add(sum, scale(rotate(inverse(m.rotation.get(joint)![f]!), b.way), b.angle));
          }
        }
        const theirs = rotate(this.calm.rotation.get(joint)![this.standing]!, unit(sum));
        turn = turns(about(points, angleAbout(points, own, theirs)), turn);
      }
      this.stand.set(bone, turn);
    });
  }

  /** The clip of `motion` from frame `from` to frame `to` (both in it), its path starting at the origin and facing +z, smoothed over `pathHalf` seconds to each side. */
  clip(motion: BvhMotion, from = 0, to = motion.frames - 1, pathHalf = PATH_HALF): CharacterClip {
    const frames = to - from + 1;
    const joint = (name: string, f: number): Vec3 => motion.position.get(name)![from + f]!;
    const place = (name: string, f: number): Vec3 => scale(joint(name, f), this.size);
    const each = <T,>(make: (f: number) => T): T[] => Array.from({ length: frames }, (_, f) => make(f));

    // Every bone's turn in the world.
    const world = new Map<string, Quat[]>();
    for (const [bone, name] of Object.entries(FOLLOWS)) {
      const still = inverse(this.calm.rotation.get(name)![this.standing]!);
      const own = quatMultiply(this.stand.get(bone)!, this.rest.turn.get(bone)!);
      world.set(bone, each((f) => turns(motion.rotation.get(name)![from + f]!, still, own)));
    }

    // The hips where the middle of the hip joints was, at the character's height.
    const middle = (at: (n: string) => Vec3, l: string, r: string): Vec3 => mix(at(l), at(r), 0.5);
    const rest = (n: string): Vec3 => this.rest.place.get(n)!;
    const legsAtRest = middle(rest, 'upperleg_L', 'upperleg_R');
    const legsStanding = middle((n) => this.actor(n), 'LeftUpLeg', 'RightUpLeg')[1] * this.size;
    const hipsOverLegs = rotate(inverse(this.rest.turn.get('hips')!), sub(rest('hips'), legsAtRest));
    const hips = each((f) => {
      const m = middle((n) => place(n, f), 'LeftUpLeg', 'RightUpLeg');
      return add([m[0], m[1] - legsStanding + legsAtRest[1] - this.ground, m[2]], rotate(world.get('hips')![f]!, hipsOverLegs));
    });

    const { slid, short } = this.placeFeet(motion, from, frames, hips, world);

    // The path on the ground: under the middle of the body, facing the mean of hips and shoulders (they swing against each other).
    const half = Math.max(2, Math.round(pathHalf / motion.frameTime));
    const under = each((f) => mix(hips[f]!, add(place('Neck', f), [0, 0, 0]), 0.35));
    const across = (l: string, r: string, f: number): Vec3 => unit(flat(sub(joint(l, f), joint(r, f))));
    const heading: number[] = [];
    each((f) => {
      const h = headingOf(cross(add(across('LeftUpLeg', 'RightUpLeg', f), across('LeftArm', 'RightArm', f)), UP));
      const last = heading[heading.length - 1] ?? h;
      heading.push(last + Math.atan2(Math.sin(h - last), Math.cos(h - last)));
    });
    const yaw = smoothSamples(heading, half);
    const x = smoothSamples(under.map((p) => p[0]), half);
    const z = smoothSamples(under.map((p) => p[2]), half);

    const start = yawTurn(-yaw[0]!);
    const root = each((f): Vec3 => rotate(start, [x[f]! - x[0]!, 0, z[f]! - z[0]!]));
    const rootTurn = each((f) => quatMultiply(yawTurn(yaw[f]! - yaw[0]!), this.rest.turn.get('root')!));
    const rotations = new Map<string, Quat[]>([['root', rootTurn]]);
    for (const [bone, qs] of world) {
      const parent = this.bones[this.bones.find((b) => b.name === bone)!.parent]!.name;
      const above = parent === 'root' ? rootTurn : world.get(parent)!.map((q) => quatMultiply(start, q));
      rotations.set(bone, qs.map((q, f) => turns(inverse(above[f]!), start, q)));
    }
    // Neighbouring keys on one side of the sphere: a player mixes them the short way.
    for (const qs of rotations.values()) for (let f = 1; f < qs.length; f += 1) if (qs[f]!.reduce((s, v, k) => s + v * qs[f - 1]![k]!, 0) < 0) qs[f] = qs[f]!.map((v) => -v) as Quat;
    const translations = new Map<string, Vec3[]>([
      ['root', root.map((p): Vec3 => [p[0], this.ground, p[2]])],
      ['hips', each((f) => rotate(inverse(rootTurn[f]!), sub(rotate(start, sub(hips[f]!, [x[0]!, 0, z[0]!])), root[f]!)))],
    ]);
    return { frames, rotations, translations, slid, short };
  }

  /** Bend the legs (and lower the hips where one is too short) until the feet are where the actor's were; feet that stand are held. */
  private placeFeet(motion: BvhMotion, from: number, frames: number, hips: Vec3[], world: Map<string, Quat[]>): { slid: number; short: number } {
    const over = (n: string): Vec3 => sub(this.rest.place.get(n)!, [0, this.ground, 0]);
    const own = (bone: string, child: string): Vec3 => rotate(inverse(this.rest.turn.get(bone)!), sub(over(child), over(bone)));
    let slid = 0;
    let stood = 0;
    const legs = SIDES.map((side) => {
      const [upper, lower, foot, toe] = [`upperleg_${side}`, `lowerleg_${side}`, `foot_${side}`, `toe_${side}`];
      const joint = FOLLOWS[toe]!;
      const height = over(toe)[1];
      const ball = Array.from({ length: frames }, (_, f): Vec3 => {
        const p = scale(motion.position.get(joint)![from + f]!, this.size);
        return [p[0], p[1] - this.actor(joint)[1] * this.size + height, p[2]];
      });
      const speed = ball.map((_, f) => length(sub(ball[Math.min(frames - 1, f + 1)]!, ball[Math.max(0, f - 1)]!)) / (motion.frameTime * (Math.min(frames - 1, f + 1) - Math.max(0, f - 1))));
      const stands = ball.map((p, f) => p[1] < height + STANDS_BELOW && speed[f]! < STANDS_SLOWER);
      const held = ball.map((): Vec3 | null => null);
      for (let f = 0; f < frames; f += 1) {
        if (!stands[f]) continue;
        let end = f;
        while (end + 1 < frames && stands[end + 1]) end += 1;
        if (end > f) {
          const spot = ball.slice(f, end + 1).reduce((s, p) => add(s, p), [0, 0, 0] as Vec3);
          for (let k = f; k <= end; k += 1) {
            held[k] = sub([spot[0] / (end - f + 1), height, spot[2] / (end - f + 1)], ball[k]!);
            slid += speed[k]!;
            stood += 1;
          }
        }
        f = end;
      }
      // Between two holds the correction of each fades out.
      const target = ball.map((p, f) => {
        if (held[f] !== null) return add(p, held[f]!);
        let sum: Vec3 = p;
        for (const way of [-1, 1]) for (let k = 1; k <= LET_GO; k += 1) {
          const h = held[f + way * k];
          if (h === undefined) break;
          if (h !== null) {
            sum = add(sum, scale(h, 1 - k / (LET_GO + 1)));
            break;
          }
        }
        return sum;
      });
      return { upper, lower, foot, hip: own('hips', upper), thigh: own(upper, lower), shin: own(lower, foot), sole: own(foot, toe), target };
    });

    const reach = length(legs[0]!.thigh) + length(legs[0]!.shin);
    const ankle = (leg: (typeof legs)[number], f: number): Vec3 => sub(leg.target[f]!, rotate(world.get(leg.foot)![f]!, leg.sole));
    // How far the hips must come down for both legs to reach (a little kept in hand, so a knee never locks).
    const needed = hips.map((h, f) => {
      let drop = 0;
      for (const leg of legs) {
        const hip = add(h, rotate(world.get('hips')![f]!, leg.hip));
        const to = sub(ankle(leg, f), hip);
        const flatWay = Math.hypot(to[0], to[2]);
        const most = reach * 0.999;
        if (length(to) > most && flatWay < most) drop = Math.max(drop, -to[1] - Math.sqrt(most * most - flatWay * flatWay));
      }
      return drop;
    });
    const eased = needed.map((_, f) => {
      let most = 0;
      for (let k = -6; k <= 6; k += 1) most = Math.max(most, (needed[f + k] ?? 0) * (0.5 + 0.5 * Math.cos((Math.PI * k) / 7)));
      return most;
    });
    hips.forEach((h, f) => (hips[f] = [h[0], h[1] - eased[f]!, h[2]]));

    for (const leg of legs) {
      for (let f = 0; f < frames; f += 1) {
        const hip = add(hips[f]!, rotate(world.get('hips')![f]!, leg.hip));
        const thigh = rotate(world.get(leg.upper)![f]!, leg.thigh);
        const shin = rotate(world.get(leg.lower)![f]!, leg.shin);
        const to = sub(ankle(leg, f), hip);
        const [a, b] = [length(thigh), length(shin)];
        const d = Math.min(a + b - 1e-4, Math.max(Math.abs(a - b) + 1e-4, length(to)));
        const line = unit(to);
        const out = unit(sub(thigh, scale(line, dot(thigh, line))));
        const cos = (a * a + d * d - b * b) / (2 * a * d);
        const knee = add(scale(line, a * cos), scale(out, a * Math.sqrt(Math.max(0, 1 - cos * cos))));
        world.get(leg.upper)![f] = quatMultiply(between(thigh, knee), world.get(leg.upper)![f]!);
        world.get(leg.lower)![f] = quatMultiply(between(shin, sub(scale(line, d), knee)), world.get(leg.lower)![f]!);
      }
    }
    return { slid: stood > 0 ? slid / stood : 0, short: needed.filter((n) => n > 0.002).length };
  }
}
