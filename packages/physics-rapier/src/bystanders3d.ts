/**
 * People and animals among the loose bodies. The game moves them (a patrol, a
 * script, somebody who pushed them), so they are no bodies of the world, but
 * a barrel that rolls into one of them hits somebody of a certain weight, and
 * who walks into a crate shoves it along or is stopped by it.
 *
 * Each of them who is near a loose body has a stand-in in the world for as
 * long: an upright body of its size and weight that only loose bodies touch.
 * Before the world's step it is put where they are, as fast as they go
 * (`among`). How far the solver moved it from its way, and what became of its
 * speed, is what the loose bodies did to them (`read`); where they go with
 * that is the game's to say, and the next step begins from there.
 *
 * - They stand on the ground by themselves: a stand-in moves along it only,
 *   and never turns.
 * - One who gives way to nothing is a post, or a wall that moves.
 * - What lies no higher than a step they walk over, as they walk over the
 *   rest of the ground; small light things are kicked on, as by a player.
 * - One who stands still wakes nobody: a plank that leans on them comes to
 *   rest, and they with it.
 * - A stand-in counts as a character to every query, ray and sweep: none of
 *   them sees it.
 */
import type { Bystander3D, BystanderShove3D, BystanderShoved3D } from '@thirdlight/runtime';
import * as RAPIER from '@dimforge/rapier3d-compat';

import { colliderLowAlong, colliderReach } from './collider-bounds3d';
import { BYSTANDER_GONE_SECONDS, BYSTANDER_GRIP, BYSTANDER_MARGIN, BYSTANDER_MOVE_MIN, BYSTANDER_SHOVE_MIN, BYSTANDER_STEP, BYSTANDER_STEP_SHARE, BYSTANDER_STILL } from './constants';
import type { CollisionGroups } from './groups3d';

/** A loose body as those near it meet it. */
export interface NearLoose {
  readonly id: string;
  readonly body: RAPIER.RigidBody;
  readonly colliders: readonly RAPIER.Collider[];
  /** It may move in the coming step. */
  readonly awake: boolean;
  /** It is out of the world for now. */
  readonly off: boolean;
}

/** What the stand-ins reach in the port. */
export interface BystandersParts {
  world(): RAPIER.World;
  readonly hz: number;
  readonly groups: CollisionGroups;
  /** Whose collider this is (undefined: the port's own). */
  entityOf(handle: number): string | undefined;
  /** Stand-ins came or went (`handles`). */
  changed(): void;
  /** Whether somebody of this weight and radius kicks a loose body on with their feet. */
  kicks(id: string, weight: number, radius: number): boolean;
}

/** A loose body along x: where it is, how far it reaches, and how high it is (NaN: to be looked at again). */
interface Row {
  readonly loose: NearLoose;
  /** It is among those that lie still. */
  rests: boolean;
  x: number;
  y: number;
  z: number;
  readonly reach: number;
  top: number;
  /** m/s. */
  speed: number;
  /** Somebody is near it in this step, and somebody who does not walk over it. */
  seen: boolean;
  met: boolean;
  /** Its colliders let the stand-ins through. */
  under: boolean;
}

interface StandIn {
  readonly id: string;
  readonly body: RAPIER.RigidBody;
  readonly colliders: readonly RAPIER.Collider[];
  /** What it was made as. */
  readonly radius: number;
  readonly half: number;
  readonly height: number;
  readonly weight: number;
  firm: boolean;
  /** Where it was put before the step, and how fast. */
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  /** The steps it was needed and put in place in last. */
  neededAt: number;
  putAt: number;
}

const DOWNWARD = { x: 0, y: -1, z: 0 };
/** What presses less level than this (the length of its direction along the ground) presses from above. */
const LEVEL = 0.1;

export class Bystanders3D {
  private readonly there = new Map<string, StandIn>();
  private readonly idOf = new Map<number, string>();
  private readonly rowOf = new Map<NearLoose, Row>();
  /** Those that lie still, and those that may move, each in order along x. */
  private still: Row[] = [];
  private readonly moving: Row[] = [];
  /** Those somebody is near in this step. */
  private readonly seen: Row[] = [];
  /** The loose bodies the rows are of, how far the farthest reaching one reaches (m), and how fast the fastest is (m/s). */
  private listed: readonly NearLoose[] = [];
  private widest = 0;
  private fastest = 0;
  private steps = 0;
  private readonly t = { x: 0, y: 0, z: 0 };
  private readonly v = { x: 0, y: 0, z: 0 };

  constructor(private readonly d: BystandersParts) {}

  /** The stand-ins' colliders. */
  handles(): Iterable<number> {
    return this.idOf.keys();
  }

  /** Whose stand-in a collider is (undefined: none's). */
  entityOf(handle: number): string | undefined {
    return this.idOf.get(handle);
  }

  /** The world was made anew: nothing of them is left in it. */
  forget(): void {
    if (this.there.size === 0) return;
    this.there.clear();
    this.idOf.clear();
    this.d.changed();
  }

  /** The last loose body left: nobody needs a stand-in. */
  clear(): void {
    if (this.there.size === 0) return;
    for (const s of this.there.values()) this.remove(s);
    this.d.changed();
  }

  // ---- before the step -------------------------------------------------------------------

  /** Who is among these loose bodies in the coming step. `loose` is another list when bodies came or went; `awake`: those of them that may move. */
  among(people: readonly Bystander3D[], loose: readonly NearLoose[], awake: Iterable<NearLoose>): void {
    this.steps += 1;
    if (loose !== this.listed) this.list(loose);
    this.look(awake);
    const come: Bystander3D[] = [];
    if (loose.length > 0) {
      for (const p of people) {
        const s = this.there.get(p.id);
        const near = this.near(p, s !== undefined);
        if (near === 'none') continue;
        if (s !== undefined) s.neededAt = this.steps;
        else if (near === 'moves') come.push(p);
      }
      this.letThrough();
    }
    let changed = this.leave(people);
    // In one order, whatever order they were named in.
    for (const p of come.sort((a, b) => (a.id < b.id ? -1 : 1))) {
      this.make(p);
      changed = true;
    }
    if (changed) this.d.changed();
    if (this.there.size > 0) for (const p of people) this.put(p);
  }

  /** Loose bodies came or went. */
  private list(loose: readonly NearLoose[]): void {
    this.listed = loose;
    const here = new Set(loose);
    for (const l of this.rowOf.keys()) if (!here.has(l)) this.rowOf.delete(l);
    this.still = this.still.filter((r) => here.has(r.loose));
    this.moving.splice(0, Infinity, ...this.moving.filter((r) => here.has(r.loose)));
    this.widest = 0;
    for (const l of loose) {
      let r = this.rowOf.get(l);
      if (r === undefined) {
        r = { loose: l, rests: false, x: 0, y: 0, z: 0, reach: reachOf(l), top: NaN, speed: 0, seen: false, met: false, under: false };
        this.rowOf.set(l, r);
        this.moving.push(r);
      }
      this.widest = Math.max(this.widest, r.reach);
    }
  }

  private pose(r: Row): void {
    const { body } = r.loose;
    const t = body.translation(this.t);
    r.x = t.x;
    r.y = t.y;
    r.z = t.z;
    r.top = NaN;
    const v = body.linvel(this.v);
    r.speed = Math.hypot(v.x, v.y, v.z);
  }

  /** Where the loose bodies are now. */
  private look(awake: Iterable<NearLoose>): void {
    const { moving } = this;
    const before = moving.length;
    for (const l of awake) {
      const r = this.rowOf.get(l);
      if (r === undefined || !r.rests) continue;
      r.rests = false;
      moving.push(r);
    }
    if (moving.length > before) this.still = this.still.filter((r) => r.rests);
    this.fastest = 0;
    let n = 0;
    for (const r of moving) {
      this.pose(r);
      if (r.loose.awake) {
        this.fastest = Math.max(this.fastest, r.speed);
        moving[n] = r;
        n += 1;
      } else {
        r.rests = true;
        r.speed = 0;
        this.still.push(r);
      }
    }
    if (n < moving.length) this.still.sort((a, b) => a.x - b.x);
    moving.length = n;
    // Hardly any passes another in a step.
    for (let i = 1; i < n; i += 1) {
      const r = moving[i]!;
      let j = i - 1;
      for (; j >= 0 && moving[j]!.x > r.x; j -= 1) moving[j + 1] = moving[j]!;
      moving[j + 1] = r;
    }
  }

  /** Whether somebody is near a loose body they do not walk over: `moves`, when it or they do; `rests`, when neither. */
  private near(p: Bystander3D, known: boolean): 'none' | 'rests' | 'moves' {
    const pace = Math.hypot(p.speed.x, p.speed.z);
    const moves = this.nearSome(this.moving, this.fastest, p, pace);
    const rests = this.nearSome(this.still, 0, p, pace);
    return moves || (rests && pace > BYSTANDER_STILL) ? 'moves' : rests && known ? 'rests' : 'none';
  }

  /** Whether somebody who goes at `pace` (m/s) is near one of these, none of which is faster than `fastest`, that they do not walk over. */
  private nearSome(rows: readonly Row[], fastest: number, p: Bystander3D, pace: number): boolean {
    const { shape: s } = p;
    const across = s.half + s.radius;
    const step = s.low + Math.min(BYSTANDER_STEP, BYSTANDER_STEP_SHARE * (s.high - s.low));
    // Two steps ahead: a stand-in is there before anything reaches it.
    const ahead = 2 / this.d.hz;
    const most = across + this.widest + BYSTANDER_MARGIN + (pace + fastest) * ahead;
    let first = 0;
    for (let end = rows.length; first < end; ) {
      const mid = (first + end) >> 1;
      if (rows[mid]!.x < s.x - most) first = mid + 1;
      else end = mid;
    }
    let met = false;
    for (let i = first; i < rows.length && rows[i]!.x <= s.x + most; i += 1) {
      const r = rows[i]!;
      if (r.loose.off) continue;
      const far = across + r.reach + BYSTANDER_MARGIN + (pace + r.speed) * ahead;
      const [dx, dz] = [r.x - s.x, r.z - s.z];
      if (dx * dx + dz * dz > far * far || r.y - r.reach > s.high + r.speed * ahead + BYSTANDER_MARGIN || r.y + r.reach < s.low - r.speed * ahead) continue;
      if (Number.isNaN(r.top)) r.top = topOf(r.loose);
      if (!r.seen) this.seen.push(r);
      r.seen = true;
      if (r.top < step && !this.d.kicks(r.loose.id, p.weight, s.radius)) continue;
      r.met = met = true;
    }
    return met;
  }

  /** What everybody near walks over lets their stand-ins through. */
  private letThrough(): void {
    for (const r of this.seen) {
      if (r.under === r.met) {
        r.under = !r.met;
        for (const c of r.loose.colliders) this.d.groups.meets(c, r.met);
      }
      r.seen = r.met = false;
    }
    this.seen.length = 0;
  }

  /** Stand-ins go of those who are not here any more, and of those nothing was near for a while. */
  private leave(people: readonly Bystander3D[]): boolean {
    if (this.there.size === 0) return false;
    const here = new Map(people.map((p) => [p.id, p]));
    let changed = false;
    for (const s of this.there.values()) {
      const p = here.get(s.id);
      const long = (this.steps - s.neededAt) / this.d.hz > BYSTANDER_GONE_SECONDS;
      if (p !== undefined && !long && p.shape.radius === s.radius && p.shape.half === s.half && Math.abs(p.shape.high - p.shape.low - s.height) < 1e-6 && p.weight === s.weight) continue;
      this.remove(s);
      changed = true;
      // Only their size changed: they are made anew at once.
      if (p !== undefined && !long) this.make(p);
    }
    return changed;
  }

  private remove(s: StandIn): void {
    for (const c of s.colliders) this.idOf.delete(c.handle);
    this.d.world().removeRigidBody(s.body);
    this.there.delete(s.id);
  }

  private make(p: Bystander3D): void {
    const world = this.d.world();
    const { radius, half, low, high } = p.shape;
    const height = high - low;
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(p.shape.x, (low + high) / 2, p.shape.z).lockRotations().enabledTranslations(true, false, true).setGravityScale(0));
    // The sides are upright down to the ground; what lands on a head slides off it.
    const round = half > 0 ? 0 : radius;
    const sides = Math.max(1e-3, (height - round) / 2);
    const parts = [
      RAPIER.ColliderDesc.cylinder(sides, radius).setTranslation(0, sides - height / 2, half),
      ...(half > 0 ? [RAPIER.ColliderDesc.cylinder(sides, radius).setTranslation(0, sides - height / 2, -half), RAPIER.ColliderDesc.cuboid(radius, sides, half).setTranslation(0, sides - height / 2, 0)] : [RAPIER.ColliderDesc.ball(radius).setTranslation(0, height / 2 - radius, 0)]),
    ];
    const weight = Number.isFinite(p.weight) ? p.weight : 1;
    const colliders = parts.map((desc) => world.createCollider(this.d.groups.standIn(desc).setMass(weight / parts.length).setFriction(BYSTANDER_GRIP), body));
    for (const c of colliders) this.idOf.set(c.handle, p.id);
    this.there.set(p.id, { id: p.id, body, colliders, radius, half, height, weight: p.weight, firm: false, x: NaN, y: NaN, z: NaN, vx: 0, vz: 0, neededAt: this.steps, putAt: -1 });
  }

  /** A stand-in is put where they are, as fast as they go. */
  private put(p: Bystander3D): void {
    const s = this.there.get(p.id);
    if (s === undefined) return;
    const { shape, speed: v } = p;
    const y = (shape.low + shape.high) / 2;
    const walks = Math.hypot(v.x, v.y, v.z) > BYSTANDER_STILL;
    const moved = Math.hypot(shape.x - s.x, y - s.y, shape.z - s.z);
    // Asleep, with those who lean on it.
    if (s.body.isSleeping() && !walks && moved < BYSTANDER_MARGIN / 10) return;
    const wake = walks || !(moved < BYSTANDER_MARGIN / 10);
    const firm = p.firm || !Number.isFinite(p.weight);
    if (firm !== s.firm) {
      s.firm = firm;
      s.body.setBodyType(firm ? RAPIER.RigidBodyType.KinematicVelocityBased : RAPIER.RigidBodyType.Dynamic, wake);
    }
    const at = this.t;
    at.x = s.x = shape.x;
    at.y = s.y = y;
    at.z = s.z = shape.z;
    s.body.setTranslation(at, wake);
    if (shape.half > 0) {
      const turned = Math.atan2(shape.ax, shape.az) / 2;
      s.body.setRotation({ x: 0, y: Math.sin(turned), z: 0, w: Math.cos(turned) }, wake);
    }
    s.vx = v.x;
    s.vz = v.z;
    s.body.setLinvel(v, wake);
    s.putAt = this.steps;
  }

  // ---- after the step --------------------------------------------------------------------

  /** What the loose bodies did to each of them in the step. */
  read(shoved: BystanderShoved3D): void {
    if (this.there.size === 0) return;
    const dt = 1 / this.d.hz;
    for (const s of this.there.values()) {
      if (s.putAt !== this.steps || s.firm || s.body.isSleeping()) continue;
      const v = s.body.linvel(this.v);
      const t = s.body.translation(this.t);
      const [speedX, speedZ] = [v.x - s.vx, v.z - s.vz];
      const [x, z] = [t.x - s.x - v.x * dt, t.z - s.z - v.z * dt];
      if (Math.hypot(speedX, speedZ) < BYSTANDER_SHOVE_MIN && Math.hypot(x, z) < BYSTANDER_MOVE_MIN) continue;
      shoved(s.id, { x, z, speedX, speedZ, ...this.pressing(s) });
    }
  }

  /** The loose body that pressed hardest on a stand-in, and which way (null: none touches it any more). */
  private pressing(s: StandIn): Pick<BystanderShove3D, 'by' | 'wayX' | 'wayZ'> {
    const world = this.d.world();
    let most = 0;
    let by: string | null = null;
    let [wayX, wayZ] = [0, 0];
    for (const c of s.colliders) {
      world.contactPairsWith(c, (o) => {
        world.contactPair(c, o, (manifold, flipped) => {
          let sum = 0;
          for (let i = 0; i < manifold.numContacts(); i += 1) sum += manifold.contactImpulse(i);
          if (sum <= most) return;
          most = sum;
          by = this.d.entityOf(o.handle) ?? null;
          // The normal goes from the first of the two to the second.
          const n = manifold.normal();
          const level = (flipped ? 1 : -1) * Math.hypot(n.x, n.z);
          [wayX, wayZ] = Math.abs(level) > LEVEL ? [n.x / level, n.z / level] : [0, 0];
        });
      });
    }
    return { by, wayX, wayZ };
  }
}

/** m: how far a loose body reaches from where it is. */
function reachOf(l: NearLoose): number {
  const t = l.body.translation();
  return l.colliders.reduce((far, c) => {
    const at = c.translation();
    return Math.max(far, Math.hypot(at.x - t.x, at.y - t.y, at.z - t.z) + colliderReach(c));
  }, 0);
}

/** m: how high a loose body is as it lies now. */
const topOf = (l: NearLoose): number => -Math.min(...l.colliders.map((c) => colliderLowAlong(c, DOWNWARD)));
