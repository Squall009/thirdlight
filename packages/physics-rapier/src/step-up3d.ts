/**
 * Stepping a 3D character up a step it walks into, the two ways the port
 * does it: it lifts it onto the step at once, or (the arcade rule) rides it
 * up over the step's edge.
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

const IDENTITY_Q = { x: 0, y: 0, z: 0, w: 1 };

/** A step-up in progress: the level way onto the step (unit), how high the step is (m) and how many steps of the world it has taken so far. */
export interface Stepping {
  readonly x: number;
  readonly z: number;
  readonly rise: number;
  steps: number;
}

/** What stepping reads of a character: its capsule, its own Rapier controller, its tuning, radius and centre offset, where it is and whether it is just being lifted onto a step. */
export interface StepBody {
  readonly collider: RAPIER.Collider;
  readonly controller: RAPIER.KinematicCharacterController;
  readonly tuning: PhysicsInitConfig3D['controller'];
  readonly shape: { readonly radius: number; readonly halfHeight: number; readonly offset: PhysicsVec3 };
  readonly position: PhysicsVec3;
  readonly stepping: Stepping | null;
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
 * under a point is walkable, at most `below` metres under its feet, `kicks`
 * whether its feet kick a collider on, and `maxSteps` how many steps of the
 * world a step-up may take.
 */
export function createStepUp<B extends StepBody>(deps: {
  world: () => RAPIER.World;
  at: (b: B, p: PhysicsVec3) => PhysicsVec3;
  filter: () => ((c: RAPIER.Collider) => boolean) | undefined;
  walkableUnder: (b: B, p: PhysicsVec3, below?: number) => boolean;
  kicks: (b: B, c: RAPIER.Collider) => boolean;
  maxSteps: number;
}): {
  stepUp: (b: B, walk: StepWalk, standing: boolean) => SteppedUp | null;
  stepsUp: (b: B, toward: PhysicsVec3, gap: number) => boolean;
  onTop: (b: B, p: PhysicsVec3, rise: number) => boolean;
} {
  const { world, at, filter, walkableUnder, kicks, maxSteps } = deps;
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

  /** The part of the way `by` that a capsule `radius` wide and as high as the character gets from where the character is at `p`, before it touches anything. */
  const free = (b: B, radius: number, p: PhysicsVec3, by: PhysicsVec3): number => {
    const body = new RAPIER.Capsule(b.shape.halfHeight + b.shape.radius - radius, radius);
    return world().castShape(at(b, p), IDENTITY_Q, by, body, 0, 1, true, undefined, undefined, b.collider, undefined, filter())?.time_of_impact ?? 1;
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
    const up = sweepFrom(b.controller, b.collider, at(b, from), at(b, b.position), { x: 0, y: stepLift + 2 * skin, z: 0 }, filter(), b.tuning.groundSnap).y;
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
    // High over the floor it came down on something beside it, on steep stairs the next one's edge: as near as it can stand, then.
    const near = way.edge + 1e-3;
    return rise !== null && near < on && !walkableUnder(b, above(on, rise), 2 * skin) ? (standsAt(near) ?? rise) : rise;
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
   * The port's own way up (Rapier's autostep missed risers above about
   * 0.15 m with a capsule, measured with rapier3d 0.20.0: a 0.2 m riser
   * blocked a walking capsule of radius 0.3 m whatever its minimum width):
   * a character that a step stopped, or took some of its way, is lifted by
   * the step's height at once and has the rest of its way up there, then
   * goes on at that height until its centre is over the top (`stepping`) —
   * the rounded bottom of a capsule would otherwise slide back off the edge.
   * On stairs it goes on from one step to the next the same way. A taller
   * block or a wall is not climbed.
   */
  const liftUp = (b: B, walk: StepWalk): SteppedUp | null => {
    const { before, commanded, swept } = walk;
    const met = { x: before.x + swept.x, y: before.y + swept.y, z: before.z + swept.z };
    // A push so slight that it would not get it far enough over an edge in the time a step-up may take goes along the step.
    for (const way of waysOnto(b, walk, untilItStands(b, b.shape.radius + b.tuning.offsetSkin) / maxSteps)) {
      const rise = stepProbe(b, met, way);
      if (rise === null) continue;
      const lifted = { x: met.x, y: met.y + rise, z: met.z };
      // Its own body has to get onto the edge as well (between two posts the narrower one passes).
      const far = untilItStands(b, way.edge) + b.tuning.offsetSkin;
      if (free(b, b.shape.radius, lifted, { x: way.x * far, y: 0, z: way.z * far }) < 1) continue;
      const on = sweepFrom(b.controller, b.collider, at(b, lifted), at(b, before), { x: commanded.x - swept.x, y: 0, z: commanded.z - swept.z }, filter(), b.tuning.groundSnap);
      const move = { x: swept.x + on.x, y: swept.y + rise + on.y, z: swept.z + on.z };
      const top = onTop(b, { x: before.x + move.x, y: before.y + move.y, z: before.z + move.z }, rise);
      return { move, grounded: true, stepping: top ? null : { x: way.x, z: way.z, rise, steps: 0 } };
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
  return { stepUp, stepsUp, onTop };
}
