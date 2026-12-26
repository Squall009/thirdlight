/**
 * Stepping a 3D character up a step it walks into, the two ways the port
 * does it: it goes on at the step's height at once, its body following over
 * the edge without losing any of its way, or (the arcade rule) it rides up
 * over the edge and loses speed doing so.
 *
 * Whether it can stand on what it walked into is looked for the way the step
 * faces, not the way the character goes: one that comes at a slant slides
 * along the step long before its own way brings it over the edge. And it is
 * looked for with a body narrower than its own, which fits on the treads of
 * stairs that are shallower than the character is wide.
 */
import * as RAPIER from '@dimforge/rapier3d-compat';
import type { PhysicsInitConfig3D, PhysicsVec3 } from '@thirdlight/runtime';

import { STEP_FOOT, STEP_PUSH_EPS, STEP_ROOM, STEP_STOPPED } from './constants';
import { sweepFrom } from './settle3d';
import type { WallLine, WallWalk } from './wall-slide';

const IDENTITY_Q = { x: 0, y: 0, z: 0, w: 1 };

/**
 * A step-up in progress: the level way onto the step (unit) and where along
 * it the step's edge is, how high the step is (m), how many steps of the
 * world it has taken so far, and how far under the height it is lifted to
 * its body is (m).
 */
export interface Stepping {
  readonly x: number;
  readonly z: number;
  readonly edge: number;
  readonly rise: number;
  steps: number;
  under: number;
}

/** What stepping reads of a character: its capsule, its own Rapier controller, its tuning, radius and centre offset, where it is, whether it is just being lifted onto a step, and the walls it goes along (which it keeps up to date meanwhile). */
export interface StepBody {
  readonly collider: RAPIER.Collider;
  readonly controller: RAPIER.KinematicCharacterController;
  readonly tuning: PhysicsInitConfig3D['controller'];
  readonly shape: { readonly radius: number; readonly halfHeight: number; readonly offset: PhysicsVec3 };
  readonly position: PhysicsVec3;
  readonly stepping: Stepping | null;
  beside: readonly WallLine[] | null;
}

/** A wall a character's sweep met: its unit normal (toward the character) and what it belongs to. */
export interface WallMet {
  readonly normal: PhysicsVec3;
  readonly collider: RAPIER.Collider | null;
}

/** A grounded character's step across: from where, what was asked for, what its sweep made of it, and the walls it met. */
export interface StepWalk {
  readonly before: PhysicsVec3;
  readonly commanded: PhysicsVec3;
  readonly swept: PhysicsVec3;
  readonly walls: readonly WallMet[];
}

/** A step-up's move for the whole step of the world, whether the character stands on something after it, and what is left of it (null: it is up). */
export interface SteppedUp {
  readonly move: PhysicsVec3;
  readonly grounded: boolean;
  readonly stepping: Stepping | null;
}

/** A level way onto a step: its direction (unit), and how far off the step's edge is (m, from the middle of the character that touches it). */
interface Way {
  readonly x: number;
  readonly z: number;
  readonly edge: number;
}

/**
 * The step-ups of a world. `at` places a character's centre at its origin
 * plus offset, `filter` is the sweeps' collider filter now (it changes with
 * the characters a world holds), `walkableUnder` whether the floor straight
 * under a point is walkable, at most `below` metres under its feet, `slide`
 * where a level way from a point ends beside walls and `held` a sweep from it
 * taken back from the walls it went along (wall-slide.ts), `kicks` whether
 * its feet kick a collider on, and `maxSteps` how many steps of the world a
 * step-up may take.
 */
export function createStepUp<B extends StepBody>(deps: {
  world: () => RAPIER.World;
  at: (b: B, p: PhysicsVec3) => PhysicsVec3;
  filter: () => ((c: RAPIER.Collider) => boolean) | undefined;
  walkableUnder: (b: B, p: PhysicsVec3, below?: number) => boolean;
  slide: (b: B, p: PhysicsVec3, by: PhysicsVec3) => WallWalk | 'open' | 'other';
  held: (b: B, p: PhysicsVec3, swept: PhysicsVec3) => PhysicsVec3;
  kicks: (b: B, c: RAPIER.Collider) => boolean;
  maxSteps: number;
}): {
  stepUp: (b: B, walk: StepWalk, standing: boolean) => SteppedUp | null;
  stepsUp: (b: B, toward: PhysicsVec3, gap: number) => boolean;
  onTop: (b: B, p: PhysicsVec3, rise: number) => boolean;
  levelWay: (b: B, p: PhysicsVec3, by: PhysicsVec3, sweep: () => PhysicsVec3) => PhysicsVec3;
  liftedFrom: (b: B) => PhysicsVec3;
  overEdge: (b: B, from: PhysicsVec3, move: PhysicsVec3) => PhysicsVec3;
} {
  const { world, at, filter, walkableUnder, slide, held, kicks, maxSteps } = deps;
  const stepLiftOf = (b: B): number => (b.tuning.autostep ? (b.tuning.autostepHeight ?? 0.25) : 0);

  /** Whether a character lifted by `rise` to `p` has the step's top under its centre (nearer than the ground it came from). */
  const onTop = (b: B, p: PhysicsVec3, rise: number): boolean => walkableUnder(b, p, b.tuning.offsetSkin + rise / 2);

  /** The way onto what a character touches in the direction `toward` (unit). */
  const wayTo = (b: B, toward: PhysicsVec3): Way => {
    const level = Math.hypot(toward.x, toward.z);
    return { x: toward.x / level, z: toward.z / level, edge: (b.shape.radius + b.tuning.offsetSkin) * level };
  };

  /**
   * The same way found on what it touches, from the middle of its round
   * bottom: the sweep's own direction is now and then some degrees off,
   * which makes a walk along a step one onto it. Null where its bottom does
   * not touch it (and for a heightfield, which is looked through as a whole).
   */
  const nearestWay = (b: B, p: PhysicsVec3, collider: RAPIER.Collider): Way | null => {
    if (collider.shapeType() === RAPIER.ShapeType.HeightField) return null;
    const c = at(b, p);
    const y = c.y - b.shape.halfHeight;
    const near = collider.projectPoint({ x: c.x, y, z: c.z }, false);
    if (near === null || near.isInside) return null;
    const to = { x: near.point.x - c.x, y: near.point.y - y, z: near.point.z - c.z };
    const edge = Math.hypot(to.x, to.z);
    if (!(edge > 0) || Math.hypot(edge, to.y) > b.shape.radius + 3 * b.tuning.offsetSkin) return null;
    return { x: to.x / edge, z: to.z / edge, edge };
  };

  /** How far a character goes on until it is far enough over an edge `off` metres before its middle to stand on it. */
  const untilItStands = (b: B, off: number): number => Math.max(0, off - b.shape.radius * Math.sin(b.tuning.maxSlopeClimbRad));

  /** The part of the way `by` that a capsule `radius` wide and as high as the character gets from where the character is at `p`, before it goes into anything (out of what it stands in, it goes). */
  const free = (b: B, radius: number, p: PhysicsVec3, by: PhysicsVec3): number => {
    const body = new RAPIER.Capsule(b.shape.halfHeight + b.shape.radius - radius, radius);
    return world().castShape(at(b, p), IDENTITY_Q, by, body, 0, 1, false, undefined, undefined, b.collider, undefined, filter())?.time_of_impact ?? 1;
  };

  /**
   * Whether what a character at `p` touches is too high for a step, or has
   * something tall right behind its edge: a ray just over the highest step
   * there can be, and one where its body would be widest up there. Along a
   * wall this is all that stepping up costs.
   */
  const walled = (b: B, p: PhysicsVec3, way: Way): boolean => {
    const { radius, halfHeight } = b.shape;
    const lift = stepLiftOf(b) + 2 * b.tuning.offsetSkin;
    const c = at(b, p);
    const meets = (height: number, length: number): boolean => world().castRay(new RAPIER.Ray({ x: c.x, y: c.y - halfHeight - radius + height, z: c.z }, { x: way.x, y: 0, z: way.z }), length, true, undefined, undefined, b.collider, undefined, filter()) !== null;
    return meets(lift, radius + 3 * b.tuning.offsetSkin) || meets(lift + radius, way.edge + radius * STEP_ROOM);
  };

  /**
   * How high the step is that a character at `from` touches, if there is
   * room for it up there and a tread to put a foot on (null: no). Its body
   * goes up; from there a narrower one of the same height goes on until its
   * middle is over the edge, and down.
   */
  const stepProbe = (b: B, from: PhysicsVec3, way: Way): number | null => {
    const { radius } = b.shape;
    const skin = b.tuning.offsetSkin;
    const stepLift = stepLiftOf(b);
    const high = stepLift + 2 * skin;
    const room = free(b, radius, from, { x: 0, y: high, z: 0 });
    const up = room < 1 ? high * room - skin : high;
    if (!(up > 1e-3)) return null;
    const foot = radius * STEP_FOOT;
    const over = radius + 2 * skin;
    const part = free(b, foot, { x: from.x, y: from.y + up, z: from.z }, { x: way.x * over, y: 0, z: way.z * over });
    // (Short of what stopped it: a cast down along something it touches would end at once.)
    const on = part < 1 ? Math.max(0, over * part - skin) : over;
    const down = up + skin;
    const above = (far: number, y: number): PhysicsVec3 => ({ x: from.x + way.x * far, y: from.y + y, z: from.z + way.z * far });
    /** How high it stands when it comes down `far` metres on (the narrow body lands on the step itself; the character stands its skin over it). */
    const standsAt = (far: number): number | null => {
      const rise = up - down * free(b, foot, above(far, up), { x: 0, y: -down, z: 0 }) + skin;
      return rise > 1e-3 && rise <= stepLift + skin + 1e-6 && onTop(b, above(far, rise), rise) ? rise : null;
    };
    const rise = standsAt(on);
    const near = way.edge + 1e-3;
    if (near >= on || (rise !== null && walkableUnder(b, above(on, rise), 2 * skin))) return rise;
    // It came down on something beside it, not on the floor under it (on steep stairs the next one's edge): as near as it can stand, then.
    return standsAt(near) ?? rise;
  };

  /** The ways onto what a character walked into that is not a wall to it, where this step's move goes on into it by at least `least` metres. */
  const waysOnto = (b: B, { before, commanded, swept, walls }: StepWalk, least: number): Way[] => {
    const ways: Way[] = [];
    const met = { x: before.x + swept.x, y: before.y + swept.y, z: before.z + swept.z };
    const stopped = Math.hypot(swept.x, swept.z) < Math.hypot(commanded.x, commanded.z) * STEP_STOPPED;
    const push = (way: Way): number => commanded.x * way.x + commanded.z * way.z;
    for (const { normal, collider } of walls) {
      const told = wayTo(b, { x: -normal.x, y: -normal.y, z: -normal.z });
      // What its feet kick on is a step only once it has nowhere to go.
      if (!(push(told) > 0) || (!stopped && collider !== null && kicks(b, collider)) || walled(b, met, told)) continue;
      const way = (collider === null ? null : nearestWay(b, met, collider)) ?? told;
      if (push(way) >= least && !ways.some((w) => w.x * way.x + w.z * way.z > 0.99)) ways.push(way);
    }
    return ways;
  };

  /** Whether a character steps onto what it meets after `gap` metres in the direction `toward` (unit) (or is just being lifted onto something). */
  const stepsUp = (b: B, toward: PhysicsVec3, gap: number): boolean => {
    if (!b.tuning.autostep || b.stepping !== null) return b.stepping !== null;
    const way = wayTo(b, toward);
    const there = { x: b.position.x + way.x * gap, y: b.position.y, z: b.position.z + way.z * gap };
    return !walled(b, there, way) && stepProbe(b, there, way) !== null;
  };

  /**
   * How far a character at `p` gets of the level way `by`: beside walls as
   * they let it, before anything else as far as `sweep` says (which misses a
   * wall it goes along now and then, and goes into it).
   */
  const levelWay = (b: B, p: PhysicsVec3, by: PhysicsVec3, sweep: () => PhysicsVec3): PhysicsVec3 => {
    const end = slide(b, p, by);
    if (end === 'open') return by;
    if (end === 'other') return held(b, p, sweep());
    b.beside = end.beside ?? b.beside;
    return { x: end.x, y: 0, z: end.z };
  };

  /** Where a character goes on from: while it is lifted onto a step from the height it is lifted to, not from where its body rests. */
  const liftedFrom = (b: B): PhysicsVec3 => (b.stepping === null ? b.position : { x: b.position.x, y: b.position.y + b.stepping.under, z: b.position.z });

  /**
   * What `move` from there is for its body: on its way up it is where its
   * round bottom touches the step's edge, never lower than it was. So it goes
   * up over the edge by and by, as it comes down over one, and stands on it
   * when it stops halfway. (Worked out: a cast down along a wall it touches
   * ends at once now and then.)
   */
  const overEdge = (b: B, from: PhysicsVec3, move: PhysicsVec3): PhysicsVec3 => {
    const { stepping } = b;
    const up = from.y + move.y - b.position.y;
    if (stepping === null) return { x: move.x, y: up, z: move.z };
    const round = b.shape.radius + b.tuning.offsetSkin;
    const before = stepping.edge - (from.x + move.x) * stepping.x - (from.z + move.z) * stepping.z;
    const under = before > 0 ? round - Math.sqrt(Math.max(0, round * round - before * before)) : 0;
    stepping.under = Math.max(0, Math.min(under, up));
    return { x: move.x, y: up - stepping.under, z: move.z };
  };

  /**
   * The port's own way up (Rapier's autostep missed risers above about
   * 0.15 m with a capsule, measured with rapier3d 0.20.0: a 0.2 m riser
   * blocked a walking capsule of radius 0.3 m whatever its minimum width):
   * a character that a step stopped, or took some of its way, is lifted by
   * the step's height and has the rest of its way up there, then goes on at
   * that height until its centre is over the top (`stepping`) — the rounded
   * bottom of a capsule would otherwise slide back off the edge. Its body
   * follows on the edge (`overEdge`). On stairs it goes on from one step to
   * the next the same way. A taller block or a wall is not climbed.
   */
  const liftUp = (b: B, walk: StepWalk): SteppedUp | null => {
    const { before, commanded } = walk;
    // A push so slight that it would not get it far enough over an edge in the time a step-up may take goes along the step.
    const ways = waysOnto(b, walk, untilItStands(b, b.shape.radius + b.tuning.offsetSkin) / maxSteps);
    if (ways.length === 0) return null;
    const swept = held(b, before, walk.swept);
    const met = { x: before.x + swept.x, y: before.y + swept.y, z: before.z + swept.z };
    for (const way of ways) {
      const rise = stepProbe(b, met, way);
      if (rise === null) continue;
      const lifted = { x: met.x, y: met.y + rise, z: met.z };
      // Its own body has to get onto the edge as well (between two posts the narrower one passes).
      const far = untilItStands(b, way.edge) + b.tuning.offsetSkin;
      if (free(b, b.shape.radius, lifted, { x: way.x * far, y: 0, z: way.z * far }) < 1) continue;
      const rest = { x: commanded.x - swept.x, y: 0, z: commanded.z - swept.z };
      const on = levelWay(b, lifted, rest, () => sweepFrom(b.controller, b.collider, at(b, lifted), at(b, before), rest, filter(), b.tuning.groundSnap));
      const move = { x: swept.x + on.x, y: swept.y + rise + on.y, z: swept.z + on.z };
      const top = onTop(b, { x: before.x + move.x, y: before.y + move.y, z: before.z + move.z }, rise);
      return { move, grounded: true, stepping: top ? null : { x: way.x, z: way.z, edge: met.x * way.x + met.z * way.z + way.edge, rise, steps: 0, under: 0 } };
    }
    return null;
  };

  /**
   * The arcade autostep (`autostepRide`), Rapier's stair rule with the
   * port's probe: a grounded character whose sweep met a wall with some of
   * its move left over, where it could stand on the step, is lifted from
   * where the sweep stopped to touch the step's top, moved on by up to its
   * radius, and the rest of the move (the lift taken back down included) is
   * swept from there — which drops it back onto the edge, so a capsule rides
   * up over a riser across several steps, losing speed.
   */
  const rideUp = (b: B, walk: StepWalk): SteppedUp | null => {
    const { before, commanded, swept: first } = walk;
    const { controller, collider } = b;
    const ways = waysOnto(b, walk, STEP_PUSH_EPS);
    if (ways.length === 0) return null;
    // Rapier steps where the sweep met the wall, before any snap to the ground: the sweep again without
    // it, unless the sweep moved it exactly as asked up and down (no snap moved it, as on flat ground).
    const swept = Math.abs(first.y - commanded.y) > 1e-9 ? sweepFrom(controller, collider, at(b, before), at(b, before), commanded, filter(), b.tuning.groundSnap) : first;
    const met = { x: before.x + swept.x, y: before.y + swept.y, z: before.z + swept.z };
    const left = { x: commanded.x - swept.x, z: commanded.z - swept.z };
    for (const way of ways) {
      const into = left.x * way.x + left.z * way.z;
      const rise = into > STEP_PUSH_EPS ? stepProbe(b, met, way) : null;
      if (rise === null) continue;
      // The probe's rise keeps the skin under it; Rapier's lift ends touching the top.
      const lift = Math.max(0, rise - b.tuning.offsetSkin);
      const far = Math.min(into, way.edge);
      const part = free(b, b.shape.radius, { x: met.x, y: met.y + rise, z: met.z }, { x: way.x * far, y: 0, z: way.z * far });
      const nudge = part < 1 ? far * part - b.tuning.offsetSkin : far;
      if (!(nudge > 0)) continue;
      const from = at(b, { x: met.x + way.x * nudge, y: met.y + lift, z: met.z + way.z * nudge });
      const rest = { x: left.x - way.x * nudge, y: -lift, z: left.z - way.z * nudge };
      const ride = (snap: number | null): PhysicsVec3 => {
        const on = sweepFrom(controller, collider, from, at(b, before), rest, filter(), snap);
        return { x: swept.x + way.x * nudge + on.x, y: swept.y + lift + on.y, z: swept.z + way.z * nudge + on.z };
      };
      // Rapier snaps a move to the ground only when the whole move does not rise: a ride up the edge is not pulled back down.
      let move = ride(b.tuning.groundSnap);
      if (!(move.y > 1e-5)) move = ride(null);
      return { move, grounded: controller.computedGrounded(), stepping: null };
    }
    return null;
  };

  /** A grounded character's move up the step that stopped it or took some of its way (null: there is none it gets up). `standing`: whether its sweep ended on the ground. */
  const stepUp = (b: B, walk: StepWalk, standing: boolean): SteppedUp | null => (b.tuning.autostepRide === true ? rideUp(b, walk) : standing ? liftUp(b, walk) : null);
  return { stepUp, stepsUp, onTop, levelWay, liftedFrom, overEdge };
}
