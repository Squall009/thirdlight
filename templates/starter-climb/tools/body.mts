/**
 * A body's pose from where its hips, hands and feet are: what an animator
 * sets by hand with inverse kinematics, as code. The bones are the starter
 * character's (one bone a hand, a clavicle each side, no twist bones), each
 * pointing along its own Y to the next.
 *
 * Places are in the space the pose is made in (the ledge's, the wall's), with
 * +Y up, +Z the way the character faces and +X to its left.
 */
import type { Quat } from '@thirdlight/shared';

import { about, add, cross, dot, fromAxes, inverse, length, rotate, scale, sub, turns, unit, type Vec3 } from '../../starter-motion/tools/math.mts';

export interface Bone {
  readonly name: string;
  readonly parent: number;
  readonly translation: Vec3;
  readonly rotation: Quat;
}

/** A hand: its wrist, the way its fingers point and its palm faces, and the way its elbow points. */
export interface Hand {
  readonly at: Vec3;
  readonly fingers: Vec3;
  readonly palm: Vec3;
  readonly elbow: Vec3;
}

/** A foot: its ankle, how it is turned from flat on the ground pointing ahead (degrees: toes down, to its left, on its left edge), the bend of its toes, and the way its knee points. */
export interface Foot {
  readonly at: Vec3;
  readonly turn: Vec3;
  readonly toes: number;
  readonly knee: Vec3;
}

/** Angles are degrees: nodding forward, turning to the left, leaning to the right. */
export interface Body {
  readonly hips: Vec3;
  readonly pelvis: Vec3;
  /** The chest from the pelvis, over the whole back. */
  readonly back: Vec3;
  /** The head from the chest. */
  readonly head: Vec3;
  /** Left, right. */
  readonly hands: readonly [Hand, Hand];
  readonly feet: readonly [Foot, Foot];
}

export type Pose = ReadonlyMap<string, Quat>;

const RAD = Math.PI / 180;
const X: Vec3 = [1, 0, 0];
const Y: Vec3 = [0, 1, 0];
const Z: Vec3 = [0, 0, 1];
/** Nod, turn, lean as one turn: the lean first. */
export const turnOf = ([nod, turn, lean]: Vec3): Quat => turns(about(Y, turn * RAD), about(X, nod * RAD), about(Z, lean * RAD));

/** How the back's bend is shared by the two bones over the pelvis, and the head's by the two over the chest. */
const SPINE = 0.45;
const NECK = 0.4;
/** The clavicle goes up with an arm that points up and forward with one that points ahead (degrees, all the way). */
const CLAVICLE_UP = 32;
const CLAVICLE_AHEAD = 14;
/** Which part of a hand's turn about the forearm the forearm takes: the rest is at the wrist. */
const FOREARM_TWIST = 0.6;
/** Limbs never quite straighten. */
const STRAIGHT = 0.9985;

export class BodyRig {
  private readonly index = new Map<string, number>();
  private readonly restTurn: Quat[] = [];
  readonly restAt: Vec3[] = [];
  /** The farthest a wrist or an ankle was from where it was asked to be since the last `takeMiss` (m), and which. */
  private miss = { by: 0, what: '' };

  constructor(readonly bones: readonly Bone[]) {
    bones.forEach((b, i) => {
      this.index.set(b.name, i);
      const p = b.parent;
      this.restTurn.push(p < 0 ? b.rotation : turns(this.restTurn[p]!, b.rotation));
      this.restAt.push(p < 0 ? b.translation : add(this.restAt[p]!, rotate(this.restTurn[p]!, b.translation)));
    });
  }

  private bone(name: string): number {
    const i = this.index.get(name);
    if (i === undefined) throw new Error(`the skeleton has no bone "${name}"`);
    return i;
  }

  takeMiss(): { by: number; what: string } {
    const m = this.miss;
    this.miss = { by: 0, what: '' };
    return m;
  }

  /** The bones' local turns and the hips' place in their parent for a body whose object's origin is at `origin`. */
  solve(body: Body, origin: Vec3): { hips: Vec3; pose: Pose } {
    const at = new Map<string, Vec3>();
    const world = new Map<string, Quat>();
    const local = new Map<string, Quat>();
    const root = this.bone('root');
    world.set('root', this.restTurn[root]!);
    local.set('root', this.bones[root]!.rotation);
    at.set('root', this.restAt[root]!);
    const put = (name: string, turn: Quat): void => {
      const i = this.bone(name);
      const parent = this.bones[this.bones[i]!.parent]!.name;
      world.set(name, turn);
      local.set(name, turns(inverse(world.get(parent)!), turn));
      if (name !== 'hips') at.set(name, add(at.get(parent)!, rotate(world.get(parent)!, this.bones[i]!.translation)));
    };
    const hips = sub(body.hips, origin);
    at.set('hips', hips);
    const pelvis = turnOf(body.pelvis);
    put('hips', turns(pelvis, this.restTurn[this.bone('hips')]!));
    const back = turnOf(body.back);
    const part = (q: Quat, k: number): Quat => {
      const half = Math.acos(Math.min(1, Math.abs(q[3])));
      return half < 1e-6 ? [0, 0, 0, 1] : about(unit(scale([q[0], q[1], q[2]], Math.sign(q[3]) || 1)), 2 * half * k);
    };
    put('spine', turns(world.get('hips')!, part(back, SPINE), this.bones[this.bone('spine')]!.rotation));
    const chest = turns(pelvis, back);
    put('chest', turns(chest, this.restTurn[this.bone('chest')]!));
    const head = turnOf(body.head);
    put('neck', turns(chest, part(head, NECK), this.restTurn[this.bone('neck')]!));
    put('head', turns(chest, head, this.restTurn[this.bone('head')]!));
    for (const side of [0, 1] as const) {
      this.arm(side, body.hands[side], origin, chest, at, world, put);
      this.leg(side, body.feet[side], origin, at, world, put);
    }
    const parent = this.bones[this.bone('hips')]!.parent;
    const inRoot = rotate(inverse(this.restTurn[parent]!), sub(hips, this.restAt[parent]!));
    return { hips: inRoot, pose: local };
  }

  /** The joint between two bones of lengths `a` and `b` whose ends are at `from` and `to`, on the side `pole`; and the end they reach. */
  private joint(from: Vec3, to: Vec3, pole: Vec3, a: number, b: number, what: string): { mid: Vec3; end: Vec3; hinge: Vec3 } {
    const way = sub(to, from);
    const far = length(way);
    const reach = Math.min(Math.max(far, Math.abs(a - b) + 0.02), (a + b) * STRAIGHT);
    if (Math.abs(far - reach) > this.miss.by) this.miss = { by: Math.abs(far - reach), what };
    const d = unit(way);
    const side = unit(sub(pole, scale(d, dot(pole, d))));
    const x = (reach * reach + a * a - b * b) / (2 * reach);
    const h = Math.sqrt(Math.max(0, a * a - x * x));
    return { mid: add(from, add(scale(d, x), scale(side, h))), end: add(from, scale(d, reach)), hinge: unit(cross(side, d)) };
  }

  /** The turn of a bone that points along `y` and bends about `hinge`, whose own axis for that bend is `own`. */
  private aimed(y: Vec3, hinge: Vec3, own: Vec3): Quat {
    const mine = fromAxes(own, Y, cross(own, Y));
    return turns(fromAxes(hinge, y, cross(hinge, y)), inverse(mine));
  }

  /** The axis a joint bends about, in the frame of the bone before it: from how it is bent at rest. */
  private bendAxis(name: string): Vec3 {
    const q = this.bones[this.bone(name)]!.rotation;
    const v: Vec3 = [q[0] * Math.sign(q[3]), 0, q[2] * Math.sign(q[3])];
    return unit(v);
  }

  private arm(side: 0 | 1, hand: Hand, origin: Vec3, chest: Quat, at: Map<string, Vec3>, world: Map<string, Quat>, put: (name: string, turn: Quat) => void): void {
    const s = side === 0 ? '_L' : '_R';
    const out = side === 0 ? 1 : -1;
    const wrist = sub(hand.at, origin);
    const upper = this.bones[this.bone(`lowerarm${s}`)]!.translation[1];
    const lower = this.bones[this.bone(`hand${s}`)]!.translation[1];
    // The clavicle follows the arm, then goes as far as it takes to reach.
    const rest = this.restTurn[this.bone(`shoulder${s}`)]!;
    const joint = (up: number, ahead: number): Vec3 => {
      put(`shoulder${s}`, turns(chest, about(Z, out * up * RAD), about(Y, -out * ahead * RAD), rest));
      return add(at.get(`shoulder${s}`)!, rotate(world.get(`shoulder${s}`)!, this.bones[this.bone(`upperarm${s}`)]!.translation));
    };
    const way = rotate(inverse(chest), unit(sub(wrist, joint(0, 0))));
    const up = Math.max(0, Math.min(1, (way[1] + 0.25) / 1.25)) * CLAVICLE_UP;
    const ahead = Math.max(-0.4, way[2]) * CLAVICLE_AHEAD;
    const from = joint(up, ahead);
    const j = this.joint(from, wrist, hand.elbow, upper, lower, `hand${s}`);
    const axis = this.bendAxis(`lowerarm${s}`);
    put(`upperarm${s}`, this.aimed(unit(sub(j.mid, from)), j.hinge, axis));
    const forearm = this.aimed(unit(sub(j.end, j.mid)), j.hinge, axis);
    // The palm faces along the elbow's axis of bend on the left, against it on the right: the one hand is the other's mirror image, a turn's axis is not.
    const fingers = unit(hand.fingers);
    const palm = unit(sub(hand.palm, scale(fingers, dot(hand.palm, fingers))));
    const own = scale(axis, out);
    const wanted = turns(fromAxes(palm, fingers, cross(palm, fingers)), inverse(fromAxes(own, Y, cross(own, Y))));
    const from0 = turns(inverse(forearm), wanted);
    const twist = 2 * Math.atan2(from0[1], from0[3]);
    const about1 = twist > Math.PI ? twist - 2 * Math.PI : twist < -Math.PI ? twist + 2 * Math.PI : twist;
    put(`lowerarm${s}`, turns(forearm, about(Y, about1 * FOREARM_TWIST)));
    put(`hand${s}`, wanted);
  }

  private leg(side: 0 | 1, foot: Foot, origin: Vec3, at: Map<string, Vec3>, world: Map<string, Quat>, put: (name: string, turn: Quat) => void): void {
    const s = side === 0 ? '_L' : '_R';
    const upper = this.bones[this.bone(`lowerleg${s}`)]!.translation[1];
    const lower = this.bones[this.bone(`foot${s}`)]!.translation[1];
    const hip = add(at.get('hips')!, rotate(world.get('hips')!, this.bones[this.bone(`upperleg${s}`)]!.translation));
    const j = this.joint(hip, sub(foot.at, origin), foot.knee, upper, lower, `foot${s}`);
    const axis = this.bendAxis(`lowerleg${s}`);
    put(`upperleg${s}`, this.aimed(unit(sub(j.mid, hip)), j.hinge, axis));
    put(`lowerleg${s}`, this.aimed(unit(sub(j.end, j.mid)), j.hinge, axis));
    const turned = turnOf(foot.turn);
    put(`foot${s}`, turns(turned, this.restTurn[this.bone(`foot${s}`)]!));
    put(`toe${s}`, turns(turned, about(X, -foot.toes * RAD), this.restTurn[this.bone(`toe${s}`)]!));
  }
}
