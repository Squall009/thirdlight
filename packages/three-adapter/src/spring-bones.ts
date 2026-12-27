/**
 * Spring joints: hair, cloaks, skirts and soft tissue that move by themselves on an animated character (VRM's spring
 * bones, Unity's Dynamic Bone, Godot's SpringBoneSimulator3D), and curtains, banners and strip doors on any other model
 * (hanging-cloth.ts).
 *
 * - The model's file says what swings: its skeleton's root node (any node) carries `extras.thirdlight.springs`
 *   ({@link parseSprings}), read from the instance's `userData`. A file without it costs nothing.
 * - A chain is joints, each the child of the one before; its points are the joints' ends. Every step moves the points
 *   as small weights in the air: their speed carries on, gravity pulls, the air (the scene's wind less the point's own
 *   speed, so a walk blows a cloak back) drags, and a spring brings them to where the pose wants them. Then the
 *   joints' lengths, the body's capsules and the chain's largest angle are put right.
 * - What the pose wants is the clip's own pose of the joint (`from: 'clip'`: a skirt keyed to follow the legs) or its
 *   pose at rest (`from: 'rest'`: hair, whose clips may hold a baked swing).
 * - Neighbours of a ring (a skirt's or a cloak's strips) are held at about their distance, so cloth neither tears open
 *   between two strips nor folds through itself.
 * - A chain with `touch` gives way to whoever walks into it too (spring-touch.ts).
 *
 * Presentation only: it runs on the page after the animator posed the model, never in the simulation, so replays,
 * saves and sockets do not know of it. A frame is cut into steps of a 60th of a second or less, at most
 * {@link SPRING_MAX_STEPS}, and a spring's step is exact for any length of it, so it looks much alike at any frame rate and
 * cannot blow up. A character that was not posed for a while, or was moved far at once, starts from its pose, without a whip.
 */
import { isPlainObject, sameData } from '@thirdlight/shared';
import * as THREE from 'three';

import { SpringTouch, type TouchBody } from './spring-touch';

/** What swings: each kind has an amount of its own. */
export const SPRING_KINDS = ['hair', 'cloth', 'body'] as const;
export type SpringKind = (typeof SPRING_KINDS)[number];

/** How much each kind swings on an object (0: off, the clip's own pose; 1: as the file says), and how much of the wind reaches it. */
export interface SpringAmounts {
  readonly hair?: number;
  readonly cloth?: number;
  readonly body?: number;
  readonly wind?: number;
}

/** The page flag that turns spring joints off (`?springs=off`: the clips' own pose, a diagnostic comparison). */
export const SPRINGS_URL_PARAM = 'springs';

/** Steps a second, at least. */
const SPRING_HZ = 60;
/** Steps a frame at most: below 15 frames a second they grow longer rather than cost more. */
export const SPRING_MAX_STEPS = 4;
/** Not posed for this long (s): it starts from its pose again. */
const SPRING_STALE_S = 0.3;
/** Moved further than this in one frame (m): set down elsewhere, not walked. */
const SPRING_JUMP_M = 2;
/** The fastest air (m/s) a point feels: a rider's cloak streams, it does not vanish. */
const SPRING_AIR_MAX = 14;
/** The air's speed (m/s) at which a chain's `air` is its drag as written: a jog. */
const AIR_AT = 4;
/** A skirt's strip goes round a leg this far to its side (m), as balls along each capsule, and no further than this from hanging (rad). */
const AROUND_BESIDE = 0.16;
const AROUND_BALLS = 5;
const AROUND_MOST = 1.75;
/** How fast it is led round them (rad/s). */
const AROUND_PACE = 8;
/** Seconds over which the swing fades in and out. */
const SPRING_FADE_S = 0.35;

export interface SpringCollider {
  readonly bone: string;
  /** The capsule's ends in the bone's frame (m), and its radius at each. */
  readonly a: readonly [number, number, number];
  readonly b: readonly [number, number, number];
  readonly ra: number;
  readonly rb: number;
}

export interface SpringChain {
  readonly kind: SpringKind;
  readonly joints: readonly string[];
  /** The end of the last joint in its own frame. */
  readonly end: readonly [number, number, number];
  readonly from: 'rest' | 'clip';
  /** From its pose (0) to how it hangs on the upright model (1), whatever its parent does: at the first joint and the last. */
  readonly upright: readonly [number, number];
  /** How fast it goes back to its pose: at the first joint and the last (Hz). */
  readonly stiffness: readonly [number, number];
  /** Speed lost inside the material (1/s). */
  readonly damping: number;
  /** Gravity on it (m/s²), beyond what the pose already shows. */
  readonly gravity: number;
  /** How much air moving at 4 m/s takes it along (1/s), more in faster air and a little even in slow: light cloth much, a braid little. */
  readonly air: number;
  /** How thick it is (m), for the colliders. */
  readonly radius: number;
  /** The most a joint turns away from its pose (degrees); one that gives way to somebody bends as far as they need. */
  readonly limit: number;
  /** The colliders it is kept out of, by index. */
  readonly colliders: readonly number[];
  /**
   * Which ways are outwards for it, in its parent's frame (a skirt's strip; none: no such side). It then goes round its
   * colliders rather than only out of them: a joint swings outwards until none lies outside it, so a leg that strides
   * past a strip between two steps, or that the clip put before it, still ends up under the cloth; and until it is not under the ground the model stands on.
   */
  readonly out: readonly (readonly [number, number, number])[];
  /** Whether it gives way to whoever walks into it (spring-touch.ts). */
  readonly touch: boolean;
}

export interface SpringSet {
  readonly colliders: readonly SpringCollider[];
  readonly chains: readonly SpringChain[];
  /** Chains side by side, by index; `closed`: the last is beside the first. */
  readonly rings: readonly { readonly chains: readonly number[]; readonly closed: boolean }[];
}

/** The air at a character: m/s along world x and z, and how unsteady it is (0–1). */
export interface SpringAir {
  x: number;
  z: number;
  turbulence: number;
}

const num = (v: unknown, lo: number, hi: number, or: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : or);
const vec = (v: unknown): [number, number, number] | null => (Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n)) ? [v[0] as number, v[1] as number, v[2] as number] : null);

/**
 * The springs of a file's `extras.thirdlight.springs` (null: none, or a version this engine does not know). A chain or
 * collider that is not whole is left out: a file's mistake costs its own swing, never the character.
 */
export function parseSprings(value: unknown): SpringSet | null {
  if (!isPlainObject(value) || value['version'] !== 1 || !Array.isArray(value['chains'])) return null;
  const colliders: SpringCollider[] = [];
  const colliderAt = new Map<number, number>();
  (Array.isArray(value['colliders']) ? (value['colliders'] as unknown[]) : []).forEach((c, i) => {
    if (!isPlainObject(c) || typeof c['bone'] !== 'string') return;
    const a = vec(c['a']);
    const b = vec(c['b']) ?? a;
    const ra = num(c['ra'], 0, 100, 0);
    if (a === null || b === null || ra <= 0) return;
    colliderAt.set(i, colliders.length);
    colliders.push({ bone: c['bone'], a, b, ra, rb: num(c['rb'], 0, 100, ra) });
  });
  const chains: SpringChain[] = [];
  const chainAt = new Map<number, number>();
  (value['chains'] as unknown[]).forEach((c, i) => {
    if (!isPlainObject(c) || !(SPRING_KINDS as readonly unknown[]).includes(c['kind'])) return;
    const joints = c['joints'];
    const end = vec(c['end']);
    if (!Array.isArray(joints) || joints.length === 0 || !joints.every((j) => typeof j === 'string') || end === null) return;
    const s = Array.isArray(c['stiffness']) ? (c['stiffness'] as unknown[]) : [c['stiffness'], c['stiffness']];
    const s0 = num(s[0], 0, 30, 1);
    const u = Array.isArray(c['upright']) ? (c['upright'] as unknown[]) : [c['upright'], c['upright']];
    const u0 = num(u[0], 0, 1, 0);
    chainAt.set(i, chains.length);
    chains.push({
      kind: c['kind'] as SpringKind,
      joints: joints as string[],
      end,
      from: c['from'] === 'clip' ? 'clip' : 'rest',
      upright: [u0, num(u[1], 0, 1, u0)],
      stiffness: [s0, num(s[1], 0, 30, s0)],
      damping: num(c['damping'], 0, 100, 2),
      gravity: num(c['gravity'], -100, 100, 0),
      air: num(c['air'], 0, 100, 0),
      radius: num(c['radius'], 0, 10, 0),
      limit: num(c['limit'], 0, 180, 60),
      colliders: (Array.isArray(c['colliders']) ? (c['colliders'] as unknown[]) : []).flatMap((k) => (typeof k === 'number' && colliderAt.has(k) ? [colliderAt.get(k)!] : [])),
      out: (Array.isArray(c['out']) ? (c['out'] as unknown[]) : []).slice(0, 4).flatMap((v) => {
        const way = vec(v);
        return way === null ? [] : [way];
      }),
      touch: (typeof c['touch'] === 'boolean' ? c['touch'] : value['touch']) === true,
    });
  });
  const rings = (Array.isArray(value['rings']) ? (value['rings'] as unknown[]) : []).flatMap((r) => {
    if (!isPlainObject(r) || !Array.isArray(r['chains']) || !r['chains'].every((k) => chainAt.has(k as number))) return [];
    return r['chains'].length > 1 ? [{ chains: (r['chains'] as number[]).map((k) => chainAt.get(k)!), closed: r['closed'] === true }] : [];
  });
  return chains.length > 0 ? { colliders, chains, rings } : null;
}

/** The springs a model instance's file asks for (the first node that carries them). */
export function springsOf(root: THREE.Object3D): SpringSet | null {
  let found: SpringSet | null = null;
  root.traverse((o) => {
    if (found !== null) return;
    const own = o.userData['thirdlight'] as unknown;
    if (isPlainObject(own) && own['springs'] !== undefined) found = parseSprings(own['springs']);
  });
  return found;
}

/** What the springs read of a frame. */
export interface SpringView {
  /** The springs' clock (s): the page's less the time the game was paused. */
  seconds: number;
  /** The page's clock last frame, and the time paused so far. */
  at: number;
  held: number;
  readonly eye: THREE.Vector3;
  /** The tangent of half the view's height. */
  tanHalf: number;
  /** The wind (null: still air). */
  wind: SpringWind | null;
}

/** The scene's wind at its ground points (wind-field.ts). */
export interface SpringWind {
  /** Now: its direction, its strength with gusts, how unsteady it is. */
  at(x: number, z: number, out: { x: number; z: number; amount: number; turbulence: number }): void;
  /** The strongest it can be there (0: still air). */
  most(x: number, z: number): number;
  /** Another number whenever it may have changed somewhere. */
  readonly revision: number;
}

/** Air speed (m/s) of a wind of strength 1: the engine's default breeze (0.5 and gusts) is a light wind of 2-4 m/s. */
export const WIND_MS = 5;

const _here = { x: 0, z: 0, amount: 0, turbulence: 0 };

/** The air at a ground point in `wind`, into `out`. */
export function springAir(wind: SpringWind | null, x: number, z: number, out: SpringAir): SpringAir {
  _here.x = _here.z = _here.amount = _here.turbulence = 0;
  wind?.at(x, z, _here);
  out.x = _here.x * _here.amount * WIND_MS;
  out.z = _here.z * _here.amount * WIND_MS;
  out.turbulence = _here.turbulence;
  return out;
}
/** The share of the view's height a character fills from which it swings, and below which it stops. */
const SPRING_SIZE_ON = 0.07;
const SPRING_SIZE_OFF = 0.05;

/** One chain bound to an instance's bones; its points lie in the shared arrays from `at`. */
interface Bound {
  readonly chain: SpringChain;
  readonly bones: readonly THREE.Object3D[];
  readonly parent: THREE.Object3D;
  /** The bones' rotations at rest, and where each one's end lies in its own frame. */
  readonly rest: readonly THREE.Quaternion[];
  readonly ends: readonly THREE.Vector3[];
  /** Which way each one lies in the model's own frame at rest. */
  readonly hang: readonly THREE.Vector3[];
  /** The rotations the clips gave this frame (put back before the next pose). */
  readonly clip: readonly THREE.Quaternion[];
  /** The first point's index: point 0 is the first joint itself. */
  readonly at: number;
  /** The parent's rotation and the first joint's place: the last frame's, this frame's. */
  readonly q0: THREE.Quaternion;
  readonly q1: THREE.Quaternion;
  readonly p0: THREE.Vector3;
  readonly p1: THREE.Vector3;
  readonly cosLimit: number;
  readonly sinLimit: number;
  /** The joints' lengths in the world this frame. */
  readonly length: Float64Array;
  /** Per joint and collider: the share of the capsule's thickness it is kept out by (what lies closer at rest may stay there). */
  readonly room: Float64Array;
  /** How far each joint is led round the colliders now (rad). */
  readonly led: Float64Array;
  /** An irregular breath of its own in the wind. */
  readonly phase: number;
}

/** What goes on from frame to frame beside the points and the chains' own. */
interface Run {
  last: number | null;
  clock: number;
  /** The length of the last step (s): what a point's two places make a speed with. */
  h: number;
  /** A step was made since it was last put into its pose. */
  stepped: boolean;
  /** How much it swings now (0–1), on the way to wanted or not. */
  shown: number;
  readonly rootAt: THREE.Vector3;
}

const _v = new THREE.Vector3();
const _d = new THREE.Vector3();
const _g = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _qp = new THREE.Quaternion();
const _qw = new THREE.Quaternion();
const _qt = new THREE.Quaternion();
const _qs = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _u = new THREE.Vector3();
const _qr = new THREE.Quaternion();
const _out = new THREE.Vector3();
const _up = new THREE.Vector3();
const _m0 = new THREE.Vector3();
const _box = new THREE.Box3();

/** Nobody near. */
const NOBODY: readonly TouchBody[] = [];
/** A joint is pushed aside no faster than this (m/s) and a body's own speed by the lever it has on it: one that is suddenly in the middle of the cloth moves it, it does not tear it. */
const TOUCH_PACE = 2;
const TOUCH_LEVER = 2;
/** How often a joint that a body is in the way of is put past it, once it hangs at its length. */
const TOUCH_TRIES = 3;

/** The springs of one drawn model. */
export class SpringBones {
  private readonly bound: Bound[] = [];
  private readonly colliderBones: THREE.Object3D[] = [];
  /** The bones whose places it reads, each after its parent (the instance's root left out). */
  private readonly order: THREE.Object3D[] = [];
  /** Per point: place, the step before's place, where the pose wants it. */
  private readonly x: Float64Array;
  private readonly was: Float64Array;
  private readonly aim: Float64Array;
  /** Capsules in the world: a, b, ra, rb: the last frame's, this frame's, this step's. */
  private readonly cap0: Float64Array;
  private readonly cap1: Float64Array;
  private readonly cap: Float64Array;
  /** Ring links: point, point, and their distance at rest (in the model's own units). */
  private links: { readonly a: number; readonly b: number; readonly rest: number }[];
  private readonly run: Run;
  private turned = false;
  /** The chains that can be touched (null: none can), and where their points were before they were. */
  private readonly touched: { readonly by: SpringTouch; readonly chains: readonly Bound[]; readonly before: Float64Array } | null;

  /** `like`: the springs of another instance of the same file for the same object, whose motion these show. */
  private constructor(
    private readonly root: THREE.Object3D,
    private readonly set: SpringSet,
    like: SpringBones | null,
  ) {
    const byName = new Map<string, THREE.Object3D>();
    root.traverse((o) => {
      if (o.name !== '' && !byName.has(o.name)) byName.set(o.name, o);
    });
    const index = new Map<number, number>();
    let at = 0;
    set.chains.forEach((chain, i) => {
      const bones = chain.joints.map((j) => byName.get(j));
      const parent = bones[0]?.parent ?? null;
      if (parent === null || !bones.every((b, k) => b !== undefined && (k === 0 || b.parent === bones[k - 1]))) return;
      const own = bones as THREE.Object3D[];
      const same = like?.bound[this.bound.length];
      index.set(i, this.bound.length);
      at += own.length + 1;
      if (same !== undefined) {
        this.bound.push({ ...same, bones: own, parent, clip: own.map((b) => b.quaternion.clone()) });
        return;
      }
      const limit = (chain.limit * Math.PI) / 180;
      this.bound.push({
        chain,
        bones: own,
        parent,
        rest: own.map((b) => b.quaternion.clone()),
        ends: own.map((_, k) => (k + 1 < own.length ? own[k + 1]!.position.clone() : new THREE.Vector3(...chain.end))),
        hang: own.map(() => new THREE.Vector3()),
        clip: own.map((b) => b.quaternion.clone()),
        at: at - own.length - 1,
        q0: new THREE.Quaternion(),
        q1: new THREE.Quaternion(),
        p0: new THREE.Vector3(),
        p1: new THREE.Vector3(),
        cosLimit: Math.cos(limit),
        sinLimit: Math.sin(limit),
        length: new Float64Array(own.length),
        room: new Float64Array(own.length * chain.colliders.length).fill(1),
        led: new Float64Array(own.length * chain.out.length),
        phase: i * 2.399,
      });
    });
    // A collider whose bone this model lacks sits at the root without thickness.
    this.colliderBones = set.colliders.map((c) => byName.get(c.bone) ?? root);
    this.orderBones();
    if (like !== null) {
      ({ x: this.x, was: this.was, aim: this.aim, cap0: this.cap0, cap1: this.cap1, cap: this.cap, links: this.links, run: this.run, tall: this.tall, touched: this.touched } = like);
      return;
    }
    this.x = new Float64Array(at * 3);
    this.was = new Float64Array(at * 3);
    this.aim = new Float64Array(at * 3);
    this.cap0 = new Float64Array(set.colliders.length * 8);
    this.cap1 = new Float64Array(set.colliders.length * 8);
    this.cap = new Float64Array(set.colliders.length * 8);
    this.links = [];
    this.run = { last: null, clock: 0, h: 1 / SPRING_HZ, stepped: false, shown: 0, rootAt: new THREE.Vector3() };
    this.bindLinks(index);
    this.bindRoom();
    this.touched = this.bindTouch();
  }

  /**
   * The springs of an instance standing at rest (null: its file has none, or none its bones fit). `like`: another
   * instance's of the same object (another player's picture of it): they swing as one, whichever is updated first.
   */
  static of(root: THREE.Object3D, like: SpringBones | null = null): SpringBones | null {
    const set = springsOf(root);
    if (set === null) return null;
    const s = new SpringBones(root, set, like !== null && sameData(like.set, set) ? like : null);
    return s.bound.length > 0 ? s : null;
  }

  /** The joints that swing (diagnostics). */
  get joints(): number {
    return this.bound.reduce((n, b) => n + b.bones.length, 0);
  }

  /** Whether any of it gives way to whoever walks into it. */
  get touchable(): boolean {
    return this.touched !== null;
  }

  /** Whether the air moves any of it. */
  get airy(): boolean {
    return this.bound.some((b) => b.chain.air > 0);
  }

  /** Whether it shows the same motion as `other`. */
  swingsWith(other: SpringBones): boolean {
    return this.run === other.run;
  }

  /** How fast its fastest point went in the last step (m/s; null: none was made since it was put into its pose). */
  pace(): number | null {
    if (!this.run.stepped) return null;
    let far = 0;
    for (let i = 0; i < this.x.length; i += 3) far = Math.max(far, Math.hypot(this.x[i]! - this.was[i]!, this.x[i + 1]! - this.was[i + 1]!, this.x[i + 2]! - this.was[i + 2]!));
    return far / this.run.h;
  }

  /** The box round its points where they are, and round the cloth beside them. */
  bounds(out: THREE.Box3): THREE.Box3 {
    return out.setFromArray(this.x).expandByScalar((this.touched?.by.beside ?? 0) * this.root.matrixWorld.getMaxScaleOnAxis());
  }

  /** The sphere its points never leave, however it swings, in the root's frame: for one whose chains hang on what does not move. */
  reach(out: THREE.Sphere): THREE.Sphere {
    this.place();
    _box.makeEmpty();
    for (const b of this.bound) _box.expandByPoint(b.p1);
    _box.getCenter(out.center);
    out.radius = 0;
    for (const b of this.bound) out.radius = Math.max(out.radius, b.p1.distanceTo(out.center) + b.length.reduce((n, l) => n + l, 0));
    return out.applyMatrix4(_m.copy(this.root.matrixWorld).invert());
  }

  /** The joints themselves: once the clips posed them, their own rotations are written here. */
  bones(): THREE.Object3D[] {
    return this.bound.flatMap((b) => b.bones);
  }

  /** The bones whose world matrices are read here: those the joints hang on and keep off, and those above them. */
  reads(): readonly THREE.Object3D[] {
    return this.order;
  }

  /** Links between neighbours at the same depth, their distances from the pose at rest (the constructor's). */
  private bindLinks(index: ReadonlyMap<number, number>): void {
    if (this.set.rings.length === 0) return;
    this.root.updateMatrixWorld(true);
    const scale = this.root.matrixWorld.getMaxScaleOnAxis() || 1;
    const place = (b: Bound, k: number, out: THREE.Vector3): THREE.Vector3 => out.copy(b.ends[k]!).applyMatrix4(b.bones[k]!.matrixWorld);
    for (const ring of this.set.rings) {
      const own = ring.chains.map((c) => index.get(c));
      for (let i = 0; i < own.length - (ring.closed && own.length > 2 ? 0 : 1); i += 1) {
        const a = own[i];
        const b = own[(i + 1) % own.length];
        if (a === undefined || b === undefined) continue;
        const A = this.bound[a]!;
        const B = this.bound[b]!;
        for (let k = 0; k < Math.min(A.bones.length, B.bones.length); k += 1) this.links.push({ a: A.at + k + 1, b: B.at + k + 1, rest: place(A, k, _v).distanceTo(place(B, k, _d)) / scale });
      }
    }
  }

  /** The chains that can be touched, and the links among them, which are theirs from now on. */
  private bindTouch(): SpringBones['touched'] {
    const chains = this.bound.filter((b) => b.chain.touch);
    if (chains.length === 0) return null;
    const own = new Set(chains.flatMap((b) => b.bones.map((_, k) => b.at + k + 1)));
    const links = this.links.filter((l) => own.has(l.a) && own.has(l.b));
    this.links = this.links.filter((l) => !links.includes(l));
    const strips = chains.map((b) => ({ at: b.at, length: b.length, thick: b.chain.radius }));
    return { by: new SpringTouch(this.x, strips, links), chains, before: new Float64Array(this.x.length) };
  }

  /** Hair combed against the neck and cloth resting on a hip lie inside a capsule at rest: there they may stay. */
  private bindRoom(): void {
    this.place();
    this.settle();
    this.cap.set(this.cap1);
    const at = _v.setFromMatrixPosition(this.root.matrixWorld).clone();
    for (let i = 0; i < this.x.length; i += 3) this.tall = Math.max(this.tall, Math.hypot(this.x[i]! - at.x, this.x[i + 1]! - at.y, this.x[i + 2]! - at.z));
    this.tall /= this.root.matrixWorld.getMaxScaleOnAxis() || 1;
    const upright = _q.setFromRotationMatrix(_m.extractRotation(this.root.matrixWorld)).invert();
    for (const b of this.bound) {
      _qw.copy(b.q1);
      for (let k = 0; k < b.bones.length; k += 1) {
        b.hang[k]!.copy(b.ends[k]!).normalize().applyQuaternion(_qw.multiply(b.rest[k]!)).applyQuaternion(upright);
        b.chain.colliders.forEach((j, c) => {
          let room = 1;
          for (const other of [b.at + k + 1, b.at + k]) {
            const [d, r] = this.apart((b.at + k + 1) * 3, j, other * 3);
            room = Math.min(room, (0.98 * d) / Math.max(1e-9, r + b.chain.radius));
          }
          b.room[k * b.chain.colliders.length + c] = room;
        });
      }
    }
  }

  /** How far a point (or the middle between it and another) is from a capsule's middle line, and how thick the capsule is there; `_v` is the way out. */
  private apart(i: number, j: number, other = i): readonly [number, number] {
    const { x, cap } = this;
    const e = j * 8;
    const dx = cap[e + 3]! - cap[e]!, dy = cap[e + 4]! - cap[e + 1]!, dz = cap[e + 5]! - cap[e + 2]!;
    const px = (x[i]! + x[other]!) / 2 - cap[e]!, py = (x[i + 1]! + x[other + 1]!) / 2 - cap[e + 1]!, pz = (x[i + 2]! + x[other + 2]!) / 2 - cap[e + 2]!;
    const dd = dx * dx + dy * dy + dz * dz;
    const t = dd > 1e-12 ? Math.min(1, Math.max(0, (px * dx + py * dy + pz * dz) / dd)) : 0;
    _v.set(px - dx * t, py - dy * t, pz - dz * t);
    this.near[0] = _v.length();
    this.near[1] = cap[e + 6]! + (cap[e + 7]! - cap[e + 6]!) * t;
    return this.near;
  }

  private readonly near: [number, number] = [0, 0];
  private close = false;
  /** From the model's origin to its furthest point that swings (its own units): about its height. */
  private tall = 0;
  private readonly air: SpringAir = { x: 0, z: 0, turbulence: 0 };

  private orderBones(): void {
    const taken = new Set<THREE.Object3D>([this.root]);
    const take = (o: THREE.Object3D): void => {
      if (taken.has(o)) return;
      if (o.parent !== null) take(o.parent);
      taken.add(o);
      this.order.push(o);
    };
    for (const b of this.bound) take(b.parent);
    for (const c of this.colliderBones) take(c);
  }

  /** Swing for this frame's view, wind, amounts and whoever is near (see {@link update}); whether it swung. */
  frame(view: SpringView, amounts: SpringAmounts, bodies: readonly TouchBody[] = NOBODY): boolean {
    this.root.updateWorldMatrix(true, false);
    _v.setFromMatrixPosition(this.root.matrixWorld);
    const share = (this.tall * this.root.matrixWorld.getMaxScaleOnAxis()) / Math.max(1e-6, 2 * _v.distanceTo(view.eye) * view.tanHalf);
    this.close = share >= (this.close ? SPRING_SIZE_OFF : SPRING_SIZE_ON);
    springAir(this.close || this.run.shown > 0 ? view.wind : null, _v.x, _v.z, this.air);
    this.update(view.seconds, amounts, this.air, this.close, bodies);
    return this.run.shown > 0;
  }

  /** The clips' own rotations back on the joints: before the animator's next pose (a joint no clip moves keeps what it has). */
  restore(): void {
    if (!this.turned) return;
    for (const b of this.bound) for (let k = 0; k < b.bones.length; k += 1) b.bones[k]!.quaternion.copy(b.clip[k]!);
    this.turned = false;
  }

  /** Forget the motion so far: the next frame starts from the pose. */
  reset(): void {
    this.run.last = null;
    this.run.shown = 0;
  }

  /**
   * Swing the joints of the model as posed now. `seconds`: the page's clock (standing still while the game is paused);
   * `wanted`: whether it is near enough to be worth it (fades out and in); `air`: the wind here; `bodies`: those near
   * enough to touch it.
   */
  update(seconds: number, amounts: SpringAmounts, air: Readonly<SpringAir>, wanted = true, bodies: readonly TouchBody[] = NOBODY): void {
    const passed = this.run.last === null ? Number.POSITIVE_INFINITY : seconds - this.run.last;
    const fresh = !(passed >= 0 && passed < SPRING_STALE_S);
    const dt = fresh ? 0 : passed;
    this.run.last = seconds;
    this.run.shown = fresh ? (wanted ? 1 : 0) : Math.min(1, Math.max(0, this.run.shown + ((wanted ? 1 : -1) * dt) / SPRING_FADE_S));
    if (this.run.shown === 0) {
      // Not looked at again until wanted: then from the pose.
      this.run.last = null;
      return;
    }
    this.place();
    _v.setFromMatrixPosition(this.root.matrixWorld);
    const moved = _v.distanceTo(this.run.rootAt);
    this.run.rootAt.copy(_v);
    const { touched } = this;
    if (fresh || moved > SPRING_JUMP_M) {
      this.settle();
      if (touched !== null && bodies.length > 0) {
        // Somebody stands in it already.
        this.giveWay(1, 1, bodies, amounts, Number.POSITIVE_INFINITY);
        this.was.set(this.x);
      }
    } else {
      const steps = Math.min(SPRING_MAX_STEPS, Math.ceil(dt * SPRING_HZ - 0.05));
      for (let k = 1; k <= steps; k += 1) this.step(k / steps, dt / steps, dt, amounts, air, bodies);
    }
    this.turn(amounts);
    for (const b of this.bound) {
      b.q0.copy(b.q1);
      b.p0.copy(b.p1);
    }
    this.cap0.set(this.cap1);
  }

  /** The places of the bones it reads, of the capsules and of the chains' starts, as posed now. */
  private place(): void {
    this.root.updateWorldMatrix(true, false);
    _qr.setFromRotationMatrix(_m.extractRotation(this.root.matrixWorld));
    for (const o of this.order) {
      // Placed already by what poses the model (model-pose.ts), which leaves the bones' own transforms at rest.
      if (!o.matrixWorldAutoUpdate) continue;
      if (o.matrixAutoUpdate) o.updateMatrix();
      o.matrixWorld.multiplyMatrices(o.parent!.matrixWorld, o.matrix);
    }
    const c = this.cap1;
    this.set.colliders.forEach((k, i) => {
      const m = this.colliderBones[i]!.matrixWorld;
      const scale = m.getMaxScaleOnAxis();
      _v.set(k.a[0], k.a[1], k.a[2]).applyMatrix4(m).toArray(c, i * 8);
      _v.set(k.b[0], k.b[1], k.b[2]).applyMatrix4(m).toArray(c, i * 8 + 3);
      const there = this.colliderBones[i] !== this.root;
      c[i * 8 + 6] = there ? k.ra * scale : 0;
      c[i * 8 + 7] = there ? k.rb * scale : 0;
    });
    for (const b of this.bound) {
      b.parent.matrixWorld.decompose(_v, b.q1, _s);
      b.p1.copy(b.bones[0]!.position).applyMatrix4(b.parent.matrixWorld);
      const scale = Math.max(_s.x, _s.y, _s.z);
      for (let k = 0; k < b.bones.length; k += 1) {
        b.length[k] = b.ends[k]!.length() * scale;
        b.clip[k]!.copy(b.bones[k]!.quaternion);
      }
    }
  }

  /** From the turn of the joint above in `_qw`: how the pose wants joint `k` turned (`_qw`) and which way it lies (`_g`), in the world. */
  private want(b: Bound, k: number): void {
    const c = b.chain;
    _qw.multiply(c.from === 'clip' ? b.clip[k]! : b.rest[k]!);
    _g.copy(b.ends[k]!).normalize().applyQuaternion(_qw);
    const share = c.upright[0] + ((c.upright[1] - c.upright[0]) * k) / Math.max(1, b.bones.length - 1);
    if (share <= 0) return;
    _u.copy(_g);
    _g.lerp(_s.copy(b.hang[k]!).applyQuaternion(_qr), share).normalize();
    _qw.premultiply(_q.setFromUnitVectors(_u, _g));
  }

  /** Every point where the pose wants it, at rest. */
  private settle(): void {
    for (const b of this.bound) {
      b.p1.toArray(this.x, b.at * 3);
      _qw.copy(b.q1);
      _v.copy(b.p1);
      for (let k = 0; k < b.bones.length; k += 1) {
        this.want(b, k);
        _v.addScaledVector(_g, b.length[k]!);
        _v.toArray(this.x, (b.at + k + 1) * 3);
      }
    }
    for (const b of this.bound) b.led.fill(0);
    this.was.set(this.x);
    this.run.h = 1 / SPRING_HZ;
    this.run.stepped = false;
  }

  /** One step of `h` seconds, the body `t` of its way through this frame's move of `frame` seconds. */
  private step(t: number, h: number, frame: number, amounts: SpringAmounts, air: Readonly<SpringAir>, bodies: readonly TouchBody[]): void {
    const { x, was, aim, cap, cap0, cap1 } = this;
    for (let i = 0; i < cap.length; i += 1) cap[i] = cap0[i]! + (cap1[i]! - cap0[i]!) * t;
    const reach = amounts.wind ?? 1;
    const before = this.run.h;
    this.run.h = h;
    this.run.stepped = true;
    this.run.clock += h;
    for (const b of this.bound) {
      if ((amounts[b.chain.kind] ?? 1) <= 0) continue;
      const c = b.chain;
      const n = b.bones.length;
      // Gusts smaller than a character, each strip its own: slow and quick breaths that never line up.
      const breath = air.turbulence * (0.6 * Math.sin(this.run.clock * 2.7 + b.phase) + 0.4 * Math.sin(this.run.clock * 6.1 + b.phase * 1.7));
      const wx = (air.x * (1 + 0.6 * breath) - air.z * 0.45 * breath) * reach;
      const wz = (air.z * (1 + 0.6 * breath) + air.x * 0.45 * breath) * reach;
      const wy = 0.25 * breath * Math.hypot(air.x, air.z) * reach;
      const keep = Math.exp(-c.damping * h);
      let o = b.at * 3;
      _v.lerpVectors(b.p0, b.p1, t);
      was[o] = x[o]!; was[o + 1] = x[o + 1]!; was[o + 2] = x[o + 2]!;
      x[o] = _v.x; x[o + 1] = _v.y; x[o + 2] = _v.z;
      // The body's own speed: what the material loses is what differs from it.
      const bx = (b.p1.x - b.p0.x) / frame, by = (b.p1.y - b.p0.y) / frame, bz = (b.p1.z - b.p0.z) / frame;
      _qw.slerpQuaternions(b.q0, b.q1, t);
      for (let k = 0; k < n; k += 1) {
        const i = o + 3;
        // Where the pose wants this point, from where the point before it really is.
        this.want(b, k);
        const len = b.length[k]!;
        const gx = x[o]! + _g.x * len, gy = x[o + 1]! + _g.y * len, gz = x[o + 2]! + _g.z * len;
        aim[i] = _g.x; aim[i + 1] = _g.y; aim[i + 2] = _g.z;
        const px = x[i]!, py = x[i + 1]!, pz = x[i + 2]!;
        let vx = (px - was[i]!) / before, vy = (py - was[i + 1]!) / before, vz = (pz - was[i + 2]!) / before;
        vx = bx + (vx - bx) * keep; vy = by + (vy - by) * keep; vz = bz + (vz - bz) * keep;
        if (c.air > 0) {
          let rx = wx - vx, ry = wy - vy, rz = wz - vz;
          const r = Math.hypot(rx, ry, rz);
          const felt = Math.min(r, SPRING_AIR_MAX);
          const less = r > 1e-9 ? felt / r : 0;
          rx *= less; ry *= less; rz *= less;
          // The air's push grows with the square of its speed.
          const take = 1 - Math.exp(-c.air * h * (0.2 + (0.8 * felt) / AIR_AT));
          vx += rx * take; vy += ry * take; vz += rz * take;
        }
        vy -= c.gravity * h;
        const f = 2 * Math.PI * (c.stiffness[0] + ((c.stiffness[1] - c.stiffness[0]) * k) / Math.max(1, n - 1));
        // The exact step of a spring between three places in time (it swings alike whatever the step's length), pulled to
        // where the pose wanted the point before the body went on: else a steady walk would throw it forward.
        const s = 2 - 2 * Math.cos(Math.min(Math.PI / 2, f * h));
        let nx = px + vx * h + (gx - bx * h - px) * s, ny = py + vy * h + (gy - by * h - py) * s, nz = pz + vz * h + (gz - bz * h - pz) * s;
        was[i] = px; was[i + 1] = py; was[i + 2] = pz;
        // (What can be touched hangs together by pulls that go both ways: `giveWay`.)
        if (!c.touch) {
          const l = len / (Math.hypot(nx - x[o]!, ny - x[o + 1]!, nz - x[o + 2]!) || 1);
          nx = x[o]! + (nx - x[o]!) * l; ny = x[o + 1]! + (ny - x[o + 1]!) * l; nz = x[o + 2]! + (nz - x[o + 2]!) * l;
        }
        x[i] = nx; x[i + 1] = ny; x[i + 2] = nz;
        if (!c.touch) this.right(b, k, i, o);
        // The next joint's pose goes on from how this one really lies.
        _d.set(x[i]! - x[o]!, x[i + 1]! - x[o + 1]!, x[i + 2]! - x[o + 2]!).normalize();
        _qw.premultiply(_q.setFromUnitVectors(_g, _d));
        o = i;
      }
    }
    if (this.links.length > 0) this.hold();
    if (this.touched !== null) {
      const { by, before: free } = this.touched;
      free.set(x);
      this.giveWay(t - h / frame, t, bodies, amounts, h * TOUCH_PACE + (TOUCH_LEVER * SpringTouch.furthest(bodies) * h) / frame);
      by.carry(was, free, h);
    }
    for (const b of this.bound) {
      if (b.chain.out.length === 0 || (amounts[b.chain.kind] ?? 1) <= 0) continue;
      for (let k = 0; k < b.bones.length; k += 1) {
        this.right(b, k, (b.at + k + 1) * 3, (b.at + k) * 3);
        for (let w = 0; w < b.chain.out.length; w += 1) this.around(b, k, (b.at + k + 1) * 3, (b.at + k) * 3, w, h);
      }
    }
  }

  /** A point put right: out of the body, not too far from its pose, at its length. */
  private right(b: Bound, k: number, i: number, o: number, folds = false): void {
    const { x, aim } = this;
    const c = b.chain;
    const len = b.length[k]!;
    for (let q = 0; q < c.colliders.length; q += 1) {
      const room = b.room[k * c.colliders.length + q]!;
      // The middle of the joint first (a knee between two joints), its end carried twice as far; then the end.
      for (let half = 1; half >= 0; half -= 1) {
        const [d, thick] = half === 1 ? this.apart(i, c.colliders[q]!, o) : this.apart(i, c.colliders[q]!);
        const r = (thick + c.radius) * room;
        if (thick <= 0 || d >= r || d < 1e-6) continue;
        const push = (r / d - 1) * (1 + half);
        x[i]! += _v.x * push; x[i + 1]! += _v.y * push; x[i + 2]! += _v.z * push;
      }
    }
    let dx = x[i]! - x[o]!, dy = x[i + 1]! - x[o + 1]!, dz = x[i + 2]! - x[o + 2]!;
    const l = Math.hypot(dx, dy, dz) || 1;
    dx /= l; dy /= l; dz /= l;
    const gx = aim[i]!, gy = aim[i + 1]!, gz = aim[i + 2]!;
    const cos = dx * gx + dy * gy + dz * gz;
    if (cos < b.cosLimit && !folds) {
      let sx = dx - gx * cos, sy = dy - gy * cos, sz = dz - gz * cos;
      const m = Math.hypot(sx, sy, sz);
      if (m > 1e-9) {
        sx /= m; sy /= m; sz /= m;
        dx = gx * b.cosLimit + sx * b.sinLimit; dy = gy * b.cosLimit + sy * b.sinLimit; dz = gz * b.cosLimit + sz * b.sinLimit;
      } else {
        dx = gx; dy = gy; dz = gz;
      }
    }
    x[i] = x[o]! + dx * len; x[i + 1] = x[o + 1]! + dy * len; x[i + 2] = x[o + 2]! + dz * len;
  }

  /**
   * What can be touched is put out of the bodies' way over the share `from`–`to` of this frame's move, then laid joint by
   * joint from its fixed end: at its length, within its largest angle, past a body rather than into it, and no further
   * from how it lay before the step than `most` (m) or than it went by itself.
   */
  private giveWay(from: number, to: number, bodies: readonly TouchBody[], amounts: SpringAmounts, most: number): void {
    const { x, was, aim } = this;
    const { by, chains, before } = this.touched!;
    by.give(bodies, from, to, this.root.matrixWorld.getMaxScaleOnAxis());
    // Over somebody it bends as sharply as it must, else it would hang into them.
    const folds = bodies.length > 0;
    chains.forEach((b, s) => {
      if ((amounts[b.chain.kind] ?? 1) <= 0) return;
      _qw.slerpQuaternions(b.q0, b.q1, to);
      for (let k = 0; k < b.bones.length; k += 1) {
        const o = (b.at + k) * 3, i = o + 3;
        this.want(b, k);
        aim[i] = _g.x; aim[i + 1] = _g.y; aim[i + 2] = _g.z;
        this.right(b, k, i, o, folds);
        for (let n = 0; n < TOUCH_TRIES && by.clear(s, k); n += 1) this.right(b, k, i, o, folds);
        _d.set(x[i]! - x[o]!, x[i + 1]! - x[o + 1]!, x[i + 2]! - x[o + 2]!).normalize();
        _u.set(was[i]! - was[o]!, was[i + 1]! - was[o + 1]!, was[i + 2]! - was[o + 2]!).normalize();
        const turns = _u.angleTo(_d);
        const free = _s.set(before[i]! - before[o]!, before[i + 1]! - before[o + 1]!, before[i + 2]! - before[o + 2]!).normalize().angleTo(_u);
        const may = Math.max(free, most / b.length[k]!);
        if (turns > may) {
          _q.setFromUnitVectors(_u, _d).slerp(_qs.identity(), 1 - may / turns);
          _d.copy(_u).applyQuaternion(_q);
          x[i] = x[o]! + _d.x * b.length[k]!; x[i + 1] = x[o + 1]! + _d.y * b.length[k]!; x[i + 2] = x[o + 2]! + _d.z * b.length[k]!;
        }
        _qw.premultiply(_q.setFromUnitVectors(_g, _d));
      }
    });
  }

  /** A joint swung outwards, in the upright plane through its outward way, until none of its colliders lies outside it. */
  private around(b: Bound, k: number, i: number, o: number, w: number, h: number): void {
    const { x, cap } = this;
    const c = b.chain;
    const way = c.out[w]!;
    const len = b.length[k]!;
    const scale = this.root.matrixWorld.getMaxScaleOnAxis();
    _up.set(0, 1, 0).applyQuaternion(_qr);
    _out.set(way[0], way[1], way[2]).applyQuaternion(b.q1);
    _out.addScaledVector(_up, -_out.dot(_up));
    if (_out.lengthSq() < 1e-9) return;
    _out.normalize();
    _s.crossVectors(_up, _out);
    const dx = x[i]! - x[o]!, dy = x[i + 1]! - x[o + 1]!, dz = x[i + 2]! - x[o + 2]!;
    const outward = dx * _out.x + dy * _out.y + dz * _out.z;
    const down = -(dx * _up.x + dy * _up.y + dz * _up.z);
    const angle = Math.atan2(outward, down);
    const beside = AROUND_BESIDE * scale;
    _m0.setFromMatrixPosition(this.root.matrixWorld);
    let more = 0;
    for (const j of c.colliders) {
      const e = j * 8;
      for (let n = 0; n < AROUND_BALLS; n += 1) {
        const t = n / (AROUND_BALLS - 1);
        const px = cap[e]! + (cap[e + 3]! - cap[e]!) * t - x[o]!, py = cap[e + 1]! + (cap[e + 4]! - cap[e + 1]!) * t - x[o + 1]!, pz = cap[e + 2]! + (cap[e + 5]! - cap[e + 2]!) * t - x[o + 2]!;
        const thick = cap[e + 6]! + (cap[e + 7]! - cap[e + 6]!) * t;
        if (thick <= 0) continue;
        const wide = thick + c.radius * scale;
        const side = (px * _s.x + py * _s.y + pz * _s.z) / (wide + beside);
        if (side <= -1 || side >= 1) continue;
        const r = wide * Math.sqrt(1 - side * side);
        const u = px * _out.x + py * _out.y + pz * _out.z, v = -(px * _up.x + py * _up.y + pz * _up.z);
        const far = Math.hypot(u, v);
        // Fades in: for one it has only just come near to, one behind it, one above it.
        const near = Math.min(1, (far - r) / (0.04 * scale), (len + 2.5 * r - far) / r, u / (0.04 * scale) + 1, v / (0.06 * scale) + (k === 0 ? 3 : 1.5));
        if (near <= 0) continue;
        more = Math.max(more, (Math.min(AROUND_MOST, Math.atan2(u, v) + Math.asin(Math.min(1, r / far))) - angle) * near);
      }
    }
    const flat = Math.hypot(outward, down);
    const high = (x[o]! - _m0.x) * _up.x + (x[o + 1]! - _m0.y) * _up.y + (x[o + 2]! - _m0.z) * _up.z;
    if (w === 0 && high < flat) more = Math.max(more, Math.acos(Math.max(0, high / flat)) - angle);
    // Led on and let go in a few frames, never at once.
    const at = w * b.bones.length + k;
    const last = b.led[at]!;
    more = b.led[at] = Math.min(last + AROUND_PACE * h, Math.max(last - AROUND_PACE * h, more));
    if (more <= 0) return;
    const go = Math.sin(angle + more) * flat - outward, fall = Math.cos(angle + more) * flat - down;
    x[i]! += _out.x * go - _up.x * fall; x[i + 1]! += _out.y * go - _up.y * fall; x[i + 2]! += _out.z * go - _up.z * fall;
  }

  /** Neighbours of a ring at about their distance, then every point put right once more. */
  private hold(): void {
    const { x } = this;
    const scale = this.root.matrixWorld.getMaxScaleOnAxis();
    for (const l of this.links) {
      const a = l.a * 3, b = l.b * 3;
      const dx = x[b]! - x[a]!, dy = x[b + 1]! - x[a + 1]!, dz = x[b + 2]! - x[a + 2]!;
      const d = Math.hypot(dx, dy, dz);
      if (d < 1e-9) continue;
      const rest = l.rest * scale;
      const want = Math.min(rest * 1.2, Math.max(rest * 0.6, d));
      const go = (0.5 * (want - d)) / d;
      x[a]! -= dx * go; x[a + 1]! -= dy * go; x[a + 2]! -= dz * go;
      x[b]! += dx * go; x[b + 1]! += dy * go; x[b + 2]! += dz * go;
    }
    for (const b of this.bound) if (!b.chain.touch) for (let k = 0; k < b.bones.length; k += 1) this.right(b, k, (b.at + k + 1) * 3, (b.at + k) * 3);
  }

  /** The joints turned so that they lie along their points. */
  private turn(amounts: SpringAmounts): void {
    const { x } = this;
    for (const b of this.bound) {
      const amount = Math.min(1, Math.max(0, amounts[b.chain.kind] ?? 1)) * this.run.shown;
      if (amount <= 0) continue;
      _qp.copy(b.q1);
      for (let k = 0; k < b.bones.length; k += 1) {
        const o = (b.at + k) * 3;
        _qw.copy(_qp);
        this.want(b, k);
        _d.set(x[o + 3]! - x[o]!, x[o + 4]! - x[o + 1]!, x[o + 5]! - x[o + 2]!).normalize();
        _qw.premultiply(_q.setFromUnitVectors(_g, _d));
        _qt.copy(_qp).invert().multiply(_qw);
        b.bones[k]!.quaternion.copy(amount < 1 ? _qs.slerpQuaternions(b.clip[k]!, _qt, amount) : _qt);
        _qp.copy(_qw);
      }
    }
    this.turned = true;
  }
}
