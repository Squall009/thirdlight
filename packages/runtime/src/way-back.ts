/**
 * How somebody who was pushed away goes back to where they belong: after a
 * while, straight when nothing stands in between and the way they came
 * otherwise (`trail.ts`), setting off and stopping gently.
 *
 * What stops them on the straight way (an edge, a low wall, a cow) they go
 * round, the way they came.
 * When they do not get on at all they stand, and try again later: the player
 * may stand in their place, a door may have closed, crates may lie all round
 * them. One whom only the level keeps from home (they were thrown off a wall
 * they cannot climb) goes through it in the end, since a game needs its people
 * where it put them.
 *
 * Positions are on the ground (x, z), in the frame of whoever moves them.
 */
import { Trail } from './trail';

/** m/s²: how gently they start and stop. */
export const EASE = 4;
/** m: this near they are back. */
const BACK = 1e-3;
/** s: how often they look whether they can go straight. */
const LOOKS = 0.25;
/** s without getting on: the straight way is none, if they know another; and any way: they stand and wait. */
const HINDERED = 0.5;
const BLOCKED = 1.5;
/** Round something takes this many times as long; s they stand when that led nowhere. */
const DETOUR = 5;
const PAUSE = 8;
/** How often the level may block them before they go through it. */
const PATIENCE = 4;

/** How a step went: they are on the way, back, or have given up for now. */
export type Got = 'on' | 'back' | 'blocked';

export class WayBack {
  /** m/s: how fast they walk now (0: they do not). */
  speed = 0;
  /** They found no way for so long that they go through what holds them. */
  lost = false;
  private readonly trail = new Trail();
  /** s since somebody pushed them, or since they gave up. */
  private idle = 0;
  /** They go straight; that proved to be no way; s until they look again. */
  private straight = true;
  private round = false;
  private looksIn = 0;
  /** m: the nearest they came; s without getting nearer; whether the level held them then; how often it blocked them. */
  private nearest = Infinity;
  private stuck = 0;
  private walls = false;
  /** They walk round something that is in their way. */
  private detour = false;
  private tries = 0;
  private readonly to = { x: 0, z: 0 };

  /** How long after a push they start (s), and how fast they walk (m/s). */
  constructor(private readonly delay: number, private readonly most: number) {}

  /** They are where they belong, or set out from there. */
  reset(): void {
    this.trail.clear();
    this.disturbed();
  }

  /** Somebody pushed them again, or they made room: they wait, and start anew. */
  disturbed(): void {
    this.idle = this.tries = 0;
    this.lost = this.round = false;
    this.stands();
  }

  /** They do not walk now. */
  stands(): void {
    this.speed = this.looksIn = this.stuck = 0;
    this.nearest = Infinity;
    this.walls = this.detour = false;
  }

  /** They go round something in their way: for a while they may get no nearer. */
  rounds(): void {
    this.detour = true;
  }

  /** They are at (x, z) now and belong at (homeX, homeZ). */
  note(x: number, z: number, homeX: number, homeZ: number): void {
    this.trail.note(x, z, homeX, homeZ);
  }

  /** A step of `dt` s passes: whether they have waited long enough to walk. */
  rested(dt: number): boolean {
    this.idle += dt;
    return this.idle >= this.delay;
  }

  /** The step they make now from (x, z), into `out`. `sees`: whether nothing stands in the way of going (dx, dz) from there. */
  step(dt: number, x: number, z: number, homeX: number, homeZ: number, sees: (dx: number, dz: number) => boolean, out: { x: number; z: number }): void {
    this.looksIn -= dt;
    if (!this.trail.known) this.straight = true;
    else if (this.round) this.straight = false;
    else if (this.looksIn <= 0) {
      this.looksIn = LOOKS;
      this.straight = sees(homeX - x, homeZ - z);
    }
    const { to } = this;
    if (this.straight) {
      to.x = homeX;
      to.z = homeZ;
    } else this.trail.next(x, z, homeX, homeZ, to);
    this.speed = Math.min(this.most, this.speed + EASE * dt, Math.max(EASE * dt, Math.sqrt(2 * EASE * this.left(x, z, homeX, homeZ))));
    const far = Math.hypot(to.x - x, to.z - z);
    const share = far > 0 ? Math.min(1, (this.speed * dt) / far) : 0;
    out.x = (to.x - x) * share;
    out.z = (to.z - z) * share;
  }

  /** The step took them to (x, z); `held`: the level let them go less far than they wanted. */
  made(dt: number, x: number, z: number, homeX: number, homeZ: number, held: boolean): Got {
    if (Math.hypot(homeX - x, homeZ - z) < BACK) return 'back';
    const left = this.left(x, z, homeX, homeZ);
    if (left < this.nearest - 0.2 * this.speed * dt) {
      this.nearest = left;
      this.stuck = 0;
      this.walls = this.detour = false;
      return 'on';
    }
    this.stuck += dt;
    this.walls ||= held;
    const times = this.detour ? DETOUR : 1;
    if (this.straight && this.stuck >= times * HINDERED && this.trail.known && !this.trail.leadsBack(x, z, homeX, homeZ)) {
      this.stands();
      this.round = true;
      return 'on';
    }
    if (this.stuck < times * BLOCKED) return 'on';
    if (this.walls) this.tries += 1;
    this.lost = this.tries > PATIENCE;
    this.idle = this.detour ? -PAUSE : 0;
    this.stands();
    return 'blocked';
  }

  /** m: how far they still have to go. */
  private left(x: number, z: number, homeX: number, homeZ: number): number {
    return this.straight ? Math.hypot(homeX - x, homeZ - z) : this.trail.length(x, z, homeX, homeZ);
  }
}
