/**
 * What loose bodies (crates, barrels, balls) and the people and animals among
 * them do to each other. The physics world has them collide by weight
 * (`LooseBodies3D.among`): it is told who is there and how fast they go
 * (`among`), and what it answers becomes of them here (`shoved`).
 *
 * - Who walks into a crate is as slow as it is from then on. Their legs win
 *   the pace back as hard as somebody can push, so a light one goes along with
 *   them and a heavy one stops them.
 * - A shove leaves them with a speed they catch in a step or two, a hit too
 *   hard for their balance throws them.
 * - Nobody shoves a crate before them all day, or lets one shove them: they go
 *   round it on the side where less of it is in their way, along a whole row of
 *   them if need be, and try the other side when they get nowhere. One that
 *   lies right where they belong they shove off it, or stop before it.
 * - A hit is as hard as if somebody of their own weight had run into them with
 *   the same punch (energy). So a football is felt but sends nobody anywhere.
 *   One that is hard enough for them is told, once, whether it moved them or
 *   only knocked the body back (`struck`: a crate that fell on their head).
 */
import type { BumpBody } from './bump-body';
import { walks } from './bump-contacts';
import { Lately } from './lately';
import type { PhysicsVec3 } from './ports';
import type { Bystander3D, BystanderShove3D, LooseBodyState3D } from './ports-bodies';
import type { ImpactEventRecord } from './types-behavior';

/** m/s: two that come together, or somebody who walks, slower than this stand. */
const STANDS = 0.1;
/** Round what goes along with them they go at this share of their pace, round what stops them or comes at them as fast as the two come together, up to so many m/s. */
const DRIFTS = 0.35;
const FASTEST_ROUND = 1.5;
/** m: a body whose middle is this little to one side of their way is right before them, and either side will do. */
const AHEAD = 0.05;
/** s, m: who is held up again within this time keeps to the side they chose, unless they got no further than this on it. */
const KEEPS_SIDE = 0.6;
const GETS_ON = 0.1;

/** What is asked of the loose bodies. */
export interface LooseBodiesAsked {
  /** Where one is and how it moves, and its weight in kg (undefined: it is none). */
  state(id: string): LooseBodyState3D | undefined;
  weightOf(id: string): number | undefined;
  /** Whether one stands over the point (x, z) of the ground, anywhere from `low` to `high`. */
  covers(id: string, x: number, z: number, low: number, high: number): boolean;
}

/** Somebody as the physics world is told of them. */
class Stander implements Bystander3D {
  readonly speed: PhysicsVec3 = { x: 0, y: 0, z: 0 };
  /** The side they go round on: 1 to the right of their way, -1 to the left. */
  private side: 1 | -1 = 1;
  /** When something held them up last, and when and where they looked last whether they get on (s of the run, m). */
  private heldAt = -Infinity;
  private lookedAt = 0;
  private x = 0;
  private z = 0;

  constructor(readonly body: BumpBody) {}

  get id(): string {
    return this.body.id;
  }
  get shape(): BumpBody['shape'] {
    return this.body.shape;
  }
  get weight(): number {
    return this.body.settings.weight;
  }
  /** Whom a wall holds from behind nothing moves either. */
  get firm(): boolean {
    return this.body.firm || this.body.pinned.before;
  }

  /** Something holds them up at `now`, its middle `right` metres to the right of their way: the side they go round it on. */
  sideOf(right: number, now: number): 1 | -1 {
    const anew = now - this.heldAt > KEEPS_SIDE;
    this.heldAt = now;
    if (!anew && now - this.lookedAt < KEEPS_SIDE) return this.side;
    const { x, z } = this.body.shape;
    if (anew) {
      if (Math.abs(right) > AHEAD) this.side = right > 0 ? -1 : 1;
    } else if (Math.hypot(x - this.x, z - this.z) < GETS_ON) this.side = this.side === 1 ? -1 : 1;
    this.lookedAt = now;
    this.x = x;
    this.z = z;
    return this.side;
  }
}

export class LooseContacts {
  private standers = new WeakMap<BumpBody, Stander>();
  private readonly lately = new Lately();
  /** s of the run. */
  private time = 0;

  constructor(private readonly bodies: LooseBodiesAsked) {}

  /** A run starts. */
  reset(): void {
    this.standers = new WeakMap();
    this.lately.reset();
    this.time = 0;
  }

  /** A step of `dt` s begins: those who are among the bodies in it, where they are and how fast they go on. */
  among(here: readonly BumpBody[], dt: number): readonly Bystander3D[] {
    this.time += dt;
    this.lately.pass(dt);
    const out: Stander[] = [];
    for (const b of here) {
      if (b.off) continue;
      const s = this.standerOf(b);
      b.heads(s.speed);
      out.push(s);
    }
    return out;
  }

  private standerOf(b: BumpBody): Stander {
    let s = this.standers.get(b);
    if (s === undefined) {
      s = new Stander(b);
      this.standers.set(b, s);
    }
    return s;
  }

  /** The bodies did this to somebody in the step: the impact it was for them (null: none). */
  shoved(b: BumpBody, shove: BystanderShove3D, dt: number, stepIndex: number): ImpactEventRecord | null {
    // Out of one they stood in, up to one they walk into.
    b.step(shove.x, shove.z);
    const { speedX, speedZ, by } = shove;
    const gained = Math.hypot(speedX, speedZ);
    if (gained === 0) return null;
    const [nx, nz] = [speedX / gained, speedZ / gained];
    const body = by === null ? undefined : this.bodies.state(by);
    const weight = (by === null ? undefined : this.bodies.weightOf(by)) ?? Infinity;
    // What of the speed the two came together with is theirs to make up. Two of one weight share it, so twice that is what their balance is measured by.
    const theirs = 1 / (1 + b.settings.weight / weight);
    const thrown = 2 * (gained - theirs * walks(-b.legs.x * nx - b.legs.z * nz)) > b.settings.balance;
    if (thrown) b.tumbles(speedX, speedZ);
    else b.slowed(speedX, speedZ);
    if (by === null || body === undefined) return null;
    if (!thrown && !b.settles(() => this.bodies.covers(by, b.shape.x - b.offX, b.shape.z - b.offZ, b.shape.low, b.shape.high))) this.goesRound(b, body, shove.wayX, shove.wayZ, dt);
    const { shape: s } = b;
    const y = Math.max(s.low, Math.min(s.high, body.position.y));
    return this.felt(b, { type: 'impact', entity: b.id, other: by, speed: gained / theirs, point: Object.freeze([s.x - nx * s.radius, y, s.z - nz * s.radius] as const), normal: Object.freeze([nx, 0, nz] as const), stepIndex }, weight);
  }

  /** A body of `weight` kg was knocked by somebody, as told by the body (`e`, for them): the impact it was for them (null: none, or it is told already). */
  struck(b: BumpBody, e: ImpactEventRecord, weight: number): ImpactEventRecord | null {
    // The body tells what became of its own speed: the lighter it is, the more of what the two came together with.
    return this.felt(b, { ...e, speed: e.speed * (1 + weight / b.settings.weight) }, weight);
  }

  /** An impact as somebody feels it whom something of `weight` kg met at `e.speed` m/s (null: too soft for them, or they feel it already). */
  private felt(b: BumpBody, e: ImpactEventRecord, weight: number): ImpactEventRecord | null {
    const speed = e.speed * Math.sqrt(2 / (1 + b.settings.weight / weight));
    if (speed < b.settings.impactSpeed || !this.lately.fresh(b.id, e.other)) return null;
    b.told.feels(e.normal[0], e.normal[2]);
    return { ...e, speed };
  }

  /** Something in their way, or that comes at them, presses them along the unit vector (nx, nz): they go along its side, round it. */
  private goesRound(b: BumpBody, body: LooseBodyState3D, nx: number, nz: number, dt: number): void {
    const { legs, shape } = b;
    const pace = Math.hypot(legs.x, legs.z);
    const [relX, relZ] = [legs.x - body.velocity.x, legs.z - body.velocity.z];
    const closing = Math.hypot(relX, relZ);
    if (closing < STANDS && pace < STANDS) return;
    // The way the two come together; along together, the way they go.
    const [ux, uz] = closing >= STANDS ? [relX / closing, relZ / closing] : [legs.x / pace, legs.z / pace];
    // It pushes them along, or brushes past them.
    if (nx * ux + nz * uz >= 0) return;
    const side = this.standerOf(b).sideOf((body.position.z - shape.z) * ux - (body.position.x - shape.x) * uz, this.time);
    // To the right as they face it, or to the left; their own way may lead there too, or back.
    const [tx, tz] = [nz * side, -nx * side];
    const far = (Math.min(FASTEST_ROUND, Math.max(closing, DRIFTS * pace)) - legs.x * tx - legs.z * tz) * dt;
    if (far <= 0) return;
    if (pace > 0) b.goRound(tx * far, tz * far);
    else b.sidestep(tx * far, tz * far);
  }
}
