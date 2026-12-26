/**
 * Whether what a character ran into is a wall, where Rapier's character sweep
 * says it is one.
 *
 * The sweep finds a contact by closing in on it numerically, and right at the
 * skin that now and then ends on a point that is not on the obstacle at all:
 * the ground a character walks on is then reported as a wall straight in its
 * way (measured with rapier3d 0.20.0 on open level ground: once in 700 steps
 * on a floor of 40 m, twice as often on one of 200 m, one step in a hundred
 * along the diagonal of a box). So it is asked of the obstacle itself, from
 * its nearest point to where the character touches it.
 */
import * as RAPIER from '@dimforge/rapier3d-compat';
import type { PhysicsVec3 } from '@thirdlight/runtime';

import { CONTACT_POINT_EPS, FIELD_PROBE } from './constants';

const DOWN = { x: 0, y: -1, z: 0 };

/** Whether a direction lies flatter than the normal of the steepest slope a character walks up (`climbCos`: its cosine); null: it has no direction. */
function flat(v: PhysicsVec3, climbCos: number, least = 0): boolean | null {
  const length = Math.hypot(v.x, v.y, v.z);
  return length > least ? Math.hypot(v.x, v.z) > climbCos * length : null;
}

/** Whether a collision of the sweep is one with a wall: with what is steeper there than the character walks up. */
export function meetsWall(hit: RAPIER.CharacterCollision, climbCos: number): boolean {
  if (flat(hit.normal1, climbCos) !== true) return false;
  const c = hit.collider;
  if (c === null) return true;
  // Where the character touches it, in the world.
  const p = hit.witness2;
  if (c.shapeType() === RAPIER.ShapeType.HeightField) {
    // A field's nearest point is looked for in all of its cells; the face over or under the point is found at once.
    const face = c.castRayAndGetNormal(new RAPIER.Ray({ x: p.x, y: p.y + FIELD_PROBE, z: p.z }, DOWN), 2 * FIELD_PROBE, true);
    return (face === null ? null : flat(face.normal, climbCos)) ?? true;
  }
  const near = c.projectPoint(p, false);
  // Inside it, or touching it: there is no way from one point to the other.
  if (near === null || near.isInside) return true;
  return flat({ x: p.x - near.point.x, y: p.y - near.point.y, z: p.z - near.point.z }, climbCos, CONTACT_POINT_EPS) ?? true;
}
