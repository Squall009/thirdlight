/**
 * Who moves whom when a player character, a person or an animal meet.
 *
 * - **How much.** Two who are in each other are moved apart. A player shoves
 *   somebody along by its strength against their weight: walking on, it pushes
 *   a person before it at a good half of its pace, a hen at nearly all of it
 *   and a cow at a seventh, and is itself as slow as they are. So it wades
 *   through a crowd, and is stopped by a guard who does not give way. Between
 *   two others the lighter one goes further. What the world does not let
 *   somebody go (they have a wall behind them), the player does not go either.
 * - **Which way.** Not ahead of the one who comes, but off to the side they
 *   already are on (`slipOf`).
 * - **How hard.** Two who meet faster than they can keep their feet share
 *   their momentum by weight, as in any collision without a bounce: both reel,
 *   or the bull goes on and the player flies.
 * - **Making room.** Somebody who sees a player coming goes out of the way
 *   before they touch.
 *
 * It works on shapes and speeds; how far somebody gets, and what becomes of
 * them afterwards, is the body's (`bump-body.ts`).
 */
import type { BumpBody, BumpWorld } from './bump-body';
import { Lately } from './lately';
import { covers, nearerEnd, planContact, planReach, sameHeight, slipOf, touching, type PlanContact, type PlanShape, type Slip } from './plan-shapes';

/** A player character among them. */
export interface Bumper {
  readonly id: string;
  /** kg: what it hits with, and the heaviest thing it shoves along flat ground. */
  readonly weight: number;
  readonly strength: number;
  /** Its capsule, where it is. */
  readonly shape: PlanShape;
  /** m/s, along the ground. */
  speedX: number;
  speedZ: number;
}

/** Two met who did not touch before. */
export interface Bump {
  readonly a: string;
  readonly b: string;
  /** m/s: how fast they came together. */
  readonly speed: number;
  /** Where, and the unit vector from `a` toward `b`. */
  readonly point: readonly [number, number, number];
  readonly nx: number;
  readonly nz: number;
}

/** m/s: two who stand in each other from the start are moved apart no faster than this. */
const APART = 3;
/** A player is moved in pieces of this share of its radius, so that it passes through nobody. */
const PIECE = 0.5;
/** One who is pushed may be pushed into the next one: the round is gone through this often. */
const ROUNDS = 2;
/** m/s: a player slower than this stands, and steps aside for who walks into it. */
const STANDS = 0.2;
/** m/s: a push slower than this is none, the two stand in touch. */
const TOUCH = 0.1;
/** m/s: two who walk along together (an arm round the other) may stand in each other as they do where they belong. */
const TOGETHER = 0.05;
/** m/s: walking into somebody at this pace trips nobody who walks: it does not count against their balance. */
const BRISK = 2;
/** m/s, m: how quickly somebody makes room, and how much of it. */
const SIDESTEP = 2.5;
const ROOM = 0.12;

export class BumpContacts {
  /** m/s: what the last player's move ended in leaves it with (`meet`). */
  readonly shove = { x: 0, z: 0 };
  /** The step's bumps, in the order they happened. */
  readonly bumps: Bump[] = [];
  private readonly contact = planContact();
  private readonly homes = planContact();
  private readonly slip: Slip = { x: 0, z: 0, stretch: 1 };
  private readonly slipToo: Slip = { x: 0, z: 0, stretch: 1 };
  private readonly lately = new Lately();

  /** A run starts. */
  reset(): void {
    this.lately.reset();
    this.bumps.length = 0;
  }

  /** A step is over. */
  endStep(dt: number): void {
    this.lately.pass(dt);
    this.bumps.length = 0;
  }

  // ---- a player ------------------------------------------------------------------------------

  /**
   * A player character is about to go by (x, z) metres among these bodies: it
   * pushes them aside, and `out` is how far that leaves it to go (`shove`:
   * what a hard bump adds to its speed). False when it met nobody.
   */
  meet(p: Bumper, bodies: Iterable<BumpBody>, w: BumpWorld, x: number, z: number, out: { x: number; z: number }): boolean {
    const me = p.shape;
    this.shove.x = this.shove.z = 0;
    p.speedX = x / w.dt;
    p.speedZ = z / w.dt;
    const near: BumpBody[] = [];
    let far = 0;
    for (const b of bodies) {
      const toward = Math.hypot(p.speedX - b.ride.x, p.speedZ - b.ride.z) * w.dt;
      if (b.off || !inReach(me, b.shape, toward + Math.hypot(b.ride.x, b.ride.z) * w.dt + b.reach)) continue;
      near.push(b);
      far = Math.max(far, toward);
    }
    if (near.length === 0) return false;
    const [fromX, fromZ] = [me.x, me.z];
    const pieces = Math.max(1, Math.ceil(far / (PIECE * me.radius)));
    let met = false;
    for (let i = 0; i < pieces; i += 1) {
      me.x += x / pieces;
      me.z += z / pieces;
      for (const b of near) b.stance.rides((i + 1) / pieces, w.dt);
      for (let round = 0, any = true; round < ROUNDS && any; round += 1) {
        any = false;
        for (const b of near) {
          if (!sameHeight(me, b.shape) || !touching(me, b.shape, this.contact)) continue;
          this.shoves(p, b, w, w.dt / pieces);
          any = met = true;
        }
      }
    }
    out.x = me.x - fromX;
    out.z = me.z - fromZ;
    me.x = fromX;
    me.z = fromZ;
    return met;
  }

  /** A player shoves one body in a piece of its step (`dt` s): it goes as far as it does, the player loses the rest. */
  private shoves(p: Bumper, b: BumpBody, w: BumpWorld, dt: number): void {
    const c = this.contact;
    const [px, pz] = [p.speedX - b.ride.x, p.speedZ - b.ride.z];
    const [vx, vz] = [px - b.ownX, pz - b.ownZ];
    // How fast the two come together on their own feet, and how fast the body goes away already.
    const closing = along(c, vx, vz);
    const leaves = along(c, b.leftX, b.leftZ);
    const hard = this.lately.fresh(p.id, b.id) && this.knock(p, b, closing - leaves);
    const depth = resolved(c.depth, closing, w.dt);
    let room = 0;
    if (!b.firm && p.strength > 0) {
      const share = p.strength / (p.strength + b.settings.weight);
      const slip = slipOf(c.nx, c.nz, vx, vz, this.slip);
      const far = seconds(depth, closing * dt, share, 0, leaves * dt);
      const own = -along(c, b.ownX, b.ownZ);
      goesAside(b, slip, far, hard ? 0 : share * driven(closing, own), own);
      const got = b.go(w, true);
      room = Math.max(0, along(c, got.x, got.z));
    }
    b.past = brushing(c, vx - b.leftX, vz - b.leftZ);
    const cut = depth - room;
    if (cut <= 0) return;
    // One who stands does not get pushed along in front of a walker either.
    const stands = Math.hypot(px, pz) < STANDS;
    const slip = slipOf(-c.nx, -c.nz, stands ? b.ownX : 0, stands ? b.ownZ : 0, this.slip);
    p.shape.x += slip.x * cut * slip.stretch;
    p.shape.z += slip.z * cut * slip.stretch;
  }

  /** Where a player stands at the end of a step: who walked into it gives way as far as it can; the rest moves the player in its next step. */
  around(p: Bumper, bodies: Iterable<BumpBody>, w: BumpWorld, thrown: (x: number, z: number) => void): void {
    for (const b of bodies) {
      if (!b.awake || b.off || !sameHeight(p.shape, b.shape) || !touching(p.shape, b.shape, this.contact)) continue;
      const c = this.contact;
      const [vx, vz] = [p.speedX - b.ride.x - b.ownX - b.leftX - b.backX, p.speedZ - b.ride.z - b.ownZ - b.leftZ - b.backZ];
      const closing = along(c, vx, vz);
      this.shove.x = this.shove.z = 0;
      if (this.lately.fresh(p.id, b.id) && this.knock(p, b, closing)) thrown(this.shove.x, this.shove.z);
      if (b.firm) continue;
      const slip = this.wayRound(b, p.shape, c.nx, c.nz, vx, vz, this.slip);
      moves(b, slip, Math.min(1, p.strength / b.settings.weight) * resolved(c.depth, closing, w.dt), 0, -along(c, b.ownX, b.ownZ));
      b.past = brushing(c, vx, vz);
    }
  }

  /** Somebody makes room for a player who would run into them within the time they look ahead. */
  makeRoom(p: Bumper, b: BumpBody, w: BumpWorld): void {
    const ahead = b.settings.stepAside;
    if (ahead <= 0 || b.firm || b.off || !sameHeight(p.shape, b.shape)) return;
    const [rx, rz] = [b.shape.x - p.shape.x, b.shape.z - p.shape.z];
    const [vx, vz] = [p.speedX - b.ride.x - b.ownX, p.speedZ - b.ride.z - b.ownZ];
    const speed = Math.hypot(vx, vz);
    if (speed < STANDS) return;
    // When the two are nearest, and how far apart then.
    const time = (rx * vx + rz * vz) / (speed * speed);
    if (time <= 0) return;
    const both = planReach(p.shape) + b.reach;
    const [missX, missZ] = [rx - vx * time, rz - vz * time];
    const miss = Math.hypot(missX, missZ);
    const until = time - both / speed;
    const needs = both + ROOM - miss;
    if (until > ahead || needs <= 0) return;
    // To the side it already is on; dead ahead of the player, to the player's left.
    const [sx, sz] = miss > 1e-3 ? [missX / miss, missZ / miss] : [vz / speed, -vx / speed];
    const far = Math.min(SIDESTEP, needs / Math.max(until, w.dt)) * w.dt;
    b.sidestep(sx * far, sz * far, needs);
  }

  // ---- two others ----------------------------------------------------------------------------

  /** Two bodies that are not players, where they are about to be: apart again, each by the other's weight. */
  apart(a: BumpBody, b: BumpBody, w: BumpWorld): void {
    if ((a.firm && b.firm) || a.off || b.off || !sameHeight(a.shape, b.shape) || !touching(a.shape, b.shape, this.contact)) return;
    const c = this.contact;
    const over = c.depth - this.together(a, b);
    if (over <= 0) return;
    const [rideX, rideZ] = [a.ride.x - b.ride.x, a.ride.z - b.ride.z];
    const [vx, vz] = [rideX + a.ownX + a.leftX + a.backX - b.ownX - b.leftX - b.backX, rideZ + a.ownZ + a.leftZ + a.backZ - b.ownZ - b.leftZ - b.backZ];
    const [onA, onB] = [along(c, a.ownX, a.ownZ), -along(c, b.ownX, b.ownZ)];
    const [leavesA, leavesB] = [-along(c, a.leftX, a.leftZ), along(c, b.leftX, b.leftZ)];
    const closing = onA + onB + along(c, rideX, rideZ);
    const hard = this.lately.fresh(a.id, b.id) && this.knockEach(a, b, closing - leavesA - leavesB);
    const depth = resolved(over, closing - Math.min(0, leavesA) - Math.min(0, leavesB), w.dt);
    const [wa, wb] = [a.settings.weight, b.settings.weight];
    // Who is only on its way back walks round the others.
    const back = a.returning === b.returning ? null : a.returning;
    const toB = a.firm ? 1 : b.firm ? 0 : back === null ? wa / (wa + wb) : back ? 0 : 1;
    const farB = seconds(depth, Math.max(0, closing) * w.dt, toB, leavesA * w.dt, leavesB * w.dt);
    const past = brushing(c, vx, vz);
    const shoved = !hard && back === null;
    nearerEnd(b.shape, a.shape, END);
    const slipB = this.wayRound(b, a.shape, c.nx, c.nz, vx, vz, this.slip, END.x, END.z);
    nearerEnd(a.shape, b.shape, END);
    const slipA = this.wayRound(a, b.shape, -c.nx, -c.nz, -vx, -vz, this.slipToo, END.x, END.z);
    if (toB > 0) {
      moves(b, slipB, farB, shoved ? toB * driven(closing - Math.min(0, leavesA), onB) : 0, onB);
      b.past = past;
    }
    if (toB < 1) {
      moves(a, slipA, depth - farB, shoved ? (1 - toB) * driven(closing - Math.min(0, leavesB), onA) : 0, onA);
      a.past = past;
    }
  }

  /** The way `b` goes out of the way of `other`, who comes at it at (vx, vz) and pushes it along (nx, nz): round it, or straight back when it wants no further. */
  private wayRound(b: BumpBody, other: PlanShape, nx: number, nz: number, vx: number, vz: number, out: Slip, endX?: number, endZ?: number): Slip {
    if (!b.settles(() => covers(other, b.shape.x - b.offX - b.wantX, b.shape.z - b.offZ - b.wantZ))) return slipOf(nx, nz, vx, vz, out, endX, endZ);
    out.x = nx;
    out.z = nz;
    out.stretch = 1;
    return out;
  }

  /** m: how far two stand in each other where they belong, while neither goes away from the other by itself. */
  private together(a: BumpBody, b: BumpBody): number {
    if (Math.hypot(a.ownX + a.ride.x - b.ownX - b.ride.x, a.ownZ + a.ride.z - b.ownZ - b.ride.z) > TOGETHER) return 0;
    const [ax, az, bx, bz] = [a.shape.x, a.shape.z, b.shape.x, b.shape.z];
    a.shape.x -= a.offX + a.wantX;
    a.shape.z -= a.offZ + a.wantZ;
    b.shape.x -= b.offX + b.wantX;
    b.shape.z -= b.offZ + b.wantZ;
    const depth = touching(a.shape, b.shape, this.homes) ? this.homes.depth : 0;
    a.shape.x = ax;
    a.shape.z = az;
    b.shape.x = bx;
    b.shape.z = bz;
    return depth;
  }

  // ---- bumps ---------------------------------------------------------------------------------

  /** A player and a body come together: told, and when it is too hard to keep their feet, thrown apart. */
  private knock(p: Bumper, b: BumpBody, closing: number): boolean {
    const c = this.contact;
    if (this.tell(p.id, p.shape, b.id, b.shape, closing, b.settings.impactSpeed)) b.told.feels(c.nx, c.nz);
    if (closing - walks(-along(c, b.ownX, b.ownZ)) <= b.settings.balance) return false;
    const [forP, forB] = shared(closing, p.weight, false, b.settings.weight, b.firm);
    this.shove.x -= c.nx * forP;
    this.shove.z -= c.nz * forP;
    // Never thrown back further than it came: several at once are one wall.
    const back = -(this.shove.x * p.speedX + this.shove.z * p.speedZ);
    const came = p.speedX * p.speedX + p.speedZ * p.speedZ;
    if (came > 0 && back > came) {
      this.shove.x *= came / back;
      this.shove.z *= came / back;
    }
    if (forB > 0) {
      const slip = slipOf(c.nx, c.nz, p.speedX - b.ride.x - b.ownX, p.speedZ - b.ride.z - b.ownZ, this.slip);
      b.throw(slip.x * forB, slip.z * forB);
    }
    return true;
  }

  private knockEach(a: BumpBody, b: BumpBody, closing: number): boolean {
    const c = this.contact;
    const { nx, nz } = c;
    if (this.tell(a.id, a.shape, b.id, b.shape, closing, Math.min(a.settings.impactSpeed, b.settings.impactSpeed))) {
      a.told.feels(-nx, -nz);
      b.told.feels(nx, nz);
    }
    const felt = closing - walks(along(c, a.ownX, a.ownZ)) - walks(-along(c, b.ownX, b.ownZ));
    if (felt <= Math.min(a.firm ? Infinity : a.settings.balance, b.firm ? Infinity : b.settings.balance)) return false;
    const [forA, forB] = shared(closing, a.settings.weight, a.firm, b.settings.weight, b.firm);
    if (forA > 0) a.throw(-nx * forA, -nz * forA);
    if (forB > 0) b.throw(nx * forB, nz * forB);
    return true;
  }

  /** Two came together at `speed` m/s: whether that is fast enough (`from`) to be told. */
  private tell(a: string, sa: PlanShape, b: string, sb: PlanShape, speed: number, from: number): boolean {
    if (speed < from || speed <= 0) return false;
    const c = this.contact;
    this.bumps.push({ a, b, speed, point: [c.x, (Math.max(sa.low, sb.low) + Math.min(sa.high, sb.high)) / 2, c.z], nx: c.nx, nz: c.nz });
    return true;
  }
}

const END = { x: 0, z: 0 };

/** Whether a shape comes within `more` metres of another's middle. */
function inReach(a: PlanShape, b: PlanShape, more: number): boolean {
  const far = planReach(a) + more;
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  return dx * dx + dz * dz < far * far;
}

/** m: how much of an overlap is resolved in a step: what came about by moving at once, what was there from the start little by little. */
const resolved = (depth: number, closing: number, dt: number): number => Math.min(depth, (Math.max(0, closing) + APART) * dt);

/** How much of a speed or a way is along the line from the first of two to the second. */
const along = (c: Readonly<PlanContact>, x: number, z: number): number => x * c.nx + z * c.nz;

/** m/s: what of two coming together is the other one's doing, for one who itself comes at `own` m/s. */
const driven = (closing: number, own: number): number => Math.max(0, closing - Math.max(0, own));

/**
 * m: how much of an overlap the second of two makes up for. The second's
 * `share` of what they `came` together in this step is its part, the rest the
 * first one's, less what each goes out of the way already (`first`, `second`);
 * an overlap from before they share alike.
 */
function seconds(depth: number, came: number, share: number, first: number, second: number): number {
  const needsFirst = Math.max(0, (1 - share) * came - first);
  const needsSecond = Math.max(0, share * came - second);
  const needs = needsFirst + needsSecond;
  return depth <= needs ? (depth * needsSecond) / needs : needsSecond + share * (depth - needs);
}

/** m/s: what of somebody's own way toward what they meet is a walk, which trips nobody. */
export const walks = (toward: number): number => Math.min(BRISK, Math.max(0, toward));

/** m/s that two who meet at `closing` m/s along the line between them lose and gain, by their weights (firm: it does not move). */
function shared(closing: number, wa: number, firmA: boolean, wb: number, firmB: boolean): [number, number] {
  if (firmA) return [0, closing];
  if (firmB) return [closing, 0];
  return [(closing * wb) / (wa + wb), (closing * wa) / (wa + wb)];
}

/** m/s: how fast the first one of a contact goes past the second one's side; positive: it takes that side along to the second one's left. */
const brushing = (c: Readonly<PlanContact>, vx: number, vz: number): number => c.nx * vz - c.nz * vx;

/** A body goes `room` metres out of the other's way, shoved at `speed` m/s. Next to nothing: its own steps took it there, on its way (`own` m/s toward the other) or back to where it belongs. */
function goesAside(b: BumpBody, slip: Readonly<Slip>, room: number, speed: number, own: number): void {
  const far = room * slip.stretch;
  if (speed > TOUCH) b.push(slip.x, slip.z, far, speed * slip.stretch);
  else if (own > TOUCH) b.goRound(slip.x * far, slip.z * far);
  else b.step(slip.x * far, slip.z * far);
}

/** The same at the end of a step, where a body is moved only once: the ones that come after find it there at once. */
function moves(b: BumpBody, slip: Readonly<Slip>, room: number, speed: number, own: number): void {
  goesAside(b, slip, room, speed, own);
  b.shape.x += slip.x * room * slip.stretch;
  b.shape.z += slip.z * room * slip.stretch;
}
