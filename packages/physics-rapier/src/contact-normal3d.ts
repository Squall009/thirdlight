/**
 * The normal of a contact Rapier's character sweep reports, checked where it
 * says the character ran into a wall.
 *
 * The sweep finds a contact by closing in on it numerically, and right at the
 * skin that now and then ends on a point that is not on the obstacle at all:
 * the ground a character walks on is then reported as a wall straight in its
 * way, and the step ends there (measured with rapier3d 0.20.0 on open level
 * ground: once in 700 steps on a floor of 40 m, twice as often on one of
 * 200 m). A controller that takes its speed from what a wall left of a step
 * lost most of it each time. A real wall's normal is a little off for the
 * same reason, by up to a few degrees.
 *
 * So a wall's normal is taken from the obstacle itself: from its nearest
 * point to where the character touches it.
 */
import * as RAPIER from '@dimforge/rapier3d-compat';
import type { PhysicsVec3 } from '@thirdlight/runtime';

import { CONTACT_POINT_EPS, FIELD_PROBE } from './constants';

const DOWN = { x: 0, y: -1, z: 0 };

/** The vector at length 1, or null when it has none. */
function unit(v: PhysicsVec3, least = 0): PhysicsVec3 | null {
  const len = Math.hypot(v.x, v.y, v.z);
  return len > least ? { x: v.x / len, y: v.y / len, z: v.z / len } : null;
}

/**
 * The outward normal (length 1) of what the character met, null when the
 * contact has none. `climbCos`: the cosine of the steepest slope it walks up,
 * what is steeper is a wall.
 */
export function contactNormal(hit: RAPIER.CharacterCollision, climbCos: number): PhysicsVec3 | null {
  const told = unit(hit.normal1);
  const c = hit.collider;
  if (told === null || c === null || Math.hypot(told.x, told.z) <= climbCos) return told;
  // Where the character touches it, in the world.
  const p = hit.witness2;
  if (c.shapeType() === RAPIER.ShapeType.HeightField) {
    // A field's nearest point is looked for in all of its cells; the face over or under the point is found at once.
    const face = c.castRayAndGetNormal(new RAPIER.Ray({ x: p.x, y: p.y + FIELD_PROBE, z: p.z }, DOWN), 2 * FIELD_PROBE, true);
    return (face === null ? null : unit(face.normal)) ?? told;
  }
  const near = c.projectPoint(p, false);
  // Inside it, or touching it: there is no way from one point to the other.
  if (near === null || near.isInside) return told;
  return unit({ x: p.x - near.point.x, y: p.y - near.point.y, z: p.z - near.point.z }, CONTACT_POINT_EPS) ?? told;
}
