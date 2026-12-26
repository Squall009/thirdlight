/**
 * A grounded character's walk over fixed, flat ground: a floor or a ramp it
 * climbs, one box or a mesh of many triangles.
 *
 * The ground lies at the skin, where Rapier's sweep reads its normal tilted
 * now and then. On a floor one to three steps of a hundred kept a tenth of
 * their move or less (the floor taken for an obstacle), and the height
 * wavered by up to 7 mm, or sank by 130 along the exact diagonal of a 120 m
 * box; on a ramp the pace wavered by 13 % and the height by 14 mm (all
 * measured). Seen from outside that is little; seen through the character's
 * eyes the ground shakes. So the step is held to what the face under the
 * character makes of it: a move across that came out otherwise is swept again
 * from just over the skin, where the ground is out of its way and everything
 * else still stops it (beside walls its end is worked out from them,
 * wall-slide.ts), and it ends at its skin over the face, unless something
 * beside it holds it up. Where the ground is not one flat face from the step's
 * start to its end (an edge, a foot of a ramp, a bump) the sweep stands.
 */
import * as RAPIER from '@dimforge/rapier3d-compat';
import type { PhysicsVec3 } from '@thirdlight/runtime';

import { GROUND_NORMAL_TOLERANCE, GROUND_ROUNDING, REST_SETTLE_TOLERANCE, SAME_GROUND, SKIN_LIFT_MARGIN, WALK_TOLERANCE } from './constants';
import type { SettleWorld } from './settle3d';
import { slideAlongWalls, type WallLine } from './wall-slide';

const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };
const DOWN = { x: 0, y: -1, z: 0 };
/** How far under the capsule's lowest point its ground is looked for (m): the ground snap reaches as far on a ramp. */
const REACH = 0.15;

/** What the walk reads of its character. */
export interface GroundWalker {
  readonly capsule: RAPIER.Capsule;
  /** Its own collider, and what else none of its queries sees (undefined: nothing; a filter called back for every collider near costs more than the query). */
  readonly collider: RAPIER.Collider;
  readonly others: ((c: RAPIER.Collider) => boolean) | undefined;
  readonly skin: number;
  /** The cosine of the steepest slope it stands on without sliding down. */
  readonly holdCos: number;
  /** The cosine of the steepest slope it walks up on a collider. */
  climbCosOf(c: RAPIER.Collider): number;
  /** The controller's sweep of a move from a centre, its ground snap off. */
  sweep(from: PhysicsVec3, move: PhysicsVec3): PhysicsVec3;
}

/** A flat face: its unit normal, the normal times any point of it, and the cosine of the steepest slope its character walks up on it. */
interface Face {
  readonly normal: PhysicsVec3;
  readonly at: number;
  readonly climbCos: number;
}

/** A step's walk over one flat face. */
export interface GroundWalk {
  /** The movement (the sweep's own object where it stands as it is). */
  readonly move: PhysicsVec3;
  /** The walls at its side, which the next step looks at again (null: it has to look what is there). */
  readonly beside: readonly WallLine[] | null;
  /** Walls bounded it. */
  readonly wall: boolean;
  /** It was swept again: the controller's collisions are that sweep's. */
  readonly again: boolean;
  /** The face under where it ends. */
  readonly floor: Face;
}

/** The fixed face under a capsule centred at `centre` that its character walks up (null: none within reach, or it is too steep, or it moves). */
function faceUnder(w: SettleWorld, c: GroundWalker, centre: PhysicsVec3): Face | null {
  // From the middle of the capsule's lower ball: one that sank into the ground still finds it.
  const from = { x: centre.x, y: centre.y - c.capsule.halfHeight, z: centre.z };
  const hit = w.world.castRayAndGetNormal(new RAPIER.Ray(from, DOWN), (c.capsule.radius + REACH) * 1.5, true, undefined, undefined, c.collider, undefined, c.others);
  if (hit === null || !w.fixed(hit.collider)) return null;
  const { x, y, z } = hit.normal;
  const length = Math.hypot(x, y, z);
  const climbCos = c.climbCosOf(hit.collider);
  if (!(length > 0) || y / length < climbCos - GROUND_NORMAL_TOLERANCE) return null;
  const normal = { x: x / length, y: y / length, z: z / length };
  return { normal, at: normal.x * from.x + normal.y * (from.y - hit.timeOfImpact) + normal.z * from.z, climbCos };
}

/** The height of a capsule's centre resting at its skin over a face, at `x`, `z`. */
const restOn = (f: Face, c: GroundWalker, x: number, z: number): number => (f.at + c.capsule.radius + c.skin - f.normal.x * x - f.normal.z * z) / f.normal.y + c.capsule.halfHeight;

/**
 * What a face makes of a commanded move, as Rapier slides it: uphill and
 * across the slope the move without its part into the face, without the slip
 * its small fall would bring where the character holds; downhill, where the
 * ground falls away faster than it does, the whole move across, down with the
 * ground.
 */
function alongFace(commanded: PhysicsVec3, n: PhysicsVec3, holds: boolean): PhysicsVec3 {
  const across = commanded.x * n.x + commanded.z * n.z;
  const into = across + commanded.y * n.y;
  if (into >= 0) return { x: commanded.x, y: -across / n.y, z: commanded.z };
  const slid = { x: commanded.x - into * n.x, y: commanded.y - into * n.y, z: commanded.z - into * n.z };
  if (!holds || slid.y >= 0 || across > 0) return slid;
  const steep = Math.hypot(n.x, n.z);
  const contour = { x: -n.z / steep, z: n.x / steep };
  const along = commanded.x * contour.x + commanded.z * contour.z;
  return { x: contour.x * along, y: 0, z: contour.z * along };
}

/**
 * Whether a capsule `over` above where the face under its middle puts it
 * could not drop as far: it stands on an edge beside that face. (A little
 * narrower, so that a wall at its skin is not taken for one.)
 */
function heldUp(w: SettleWorld, c: GroundWalker, centre: PhysicsVec3, over: number): boolean {
  const slim = new RAPIER.Capsule(c.capsule.halfHeight, Math.max(c.capsule.radius - REST_SETTLE_TOLERANCE, c.capsule.radius / 2));
  const hit = w.world.castShape(centre, IDENTITY, DOWN, slim, c.skin, over, false, undefined, undefined, c.collider, undefined, c.others);
  return hit !== null && hit.time_of_impact < over - REST_SETTLE_TOLERANCE;
}

/** Whether two faces are the same flat ground. */
const same = (a: Face, b: Face | null): b is Face => b !== null && a.normal.x * b.normal.x + a.normal.y * b.normal.y + a.normal.z * b.normal.z > 1 - 1e-6 && Math.abs(a.at - b.at) < SAME_GROUND;

/**
 * A step's walk from `start` (the capsule's centre) that was asked to be
 * `commanded` and that the sweep made `swept` of. Walls are looked for only
 * where the sweep met one (`wall`) or fell short, or where the last step left
 * some at its side (`beside`; null: it is not known). Null: the sweep stands,
 * the ground is not flat from where it starts to where it would end.
 */
export function groundWalk(w: SettleWorld, c: GroundWalker, start: PhysicsVec3, commanded: PhysicsVec3, swept: PhysicsVec3, wall: boolean, beside: readonly WallLine[] | null): GroundWalk | null {
  const face = faceUnder(w, c, start);
  if (face === null) return null;
  const walk = alongFace(commanded, face.normal, face.normal.y > c.holdCos);
  const wanted = Math.hypot(walk.x, walk.z);
  const got = Math.hypot(swept.x, swept.z);
  const short = Math.abs(got - wanted) > wanted * WALK_TOLERANCE;
  let end = swept;
  let again = false;
  // Also where the sweep got its whole way: at the skin of a wall it misses that wall now and then, and goes into it.
  const slide = wall || short || beside === null || beside.length > 0 ? slideAlongWalls(w, c, start, walk, face.normal, beside ?? []) : 'open';
  if (typeof slide === 'object') end = { x: slide.x, y: swept.y, z: slide.z };
  else if (short) {
    const lift = Math.max(0, restOn(face, c, start.x, start.z) + SKIN_LIFT_MARGIN / face.normal.y - start.y);
    const m = c.sweep({ x: start.x, y: start.y + lift, z: start.z }, walk);
    again = true;
    if (Math.abs(Math.hypot(m.x, m.z) - wanted) < Math.abs(got - wanted)) end = { x: m.x, y: lift + m.y, z: m.z };
  }
  const there = { x: start.x + end.x, y: start.y + end.y, z: start.z + end.z };
  const floor = faceUnder(w, c, there);
  if (!same(face, floor)) return null;
  const over = there.y - restOn(face, c, there.x, there.z);
  // On something beside the face (a curb, a steeper face it leans on): what held it is the sweep's to say.
  if (over > GROUND_ROUNDING && heldUp(w, c, there, over)) return null;
  const stands = end === swept && over >= 0 && over <= GROUND_ROUNDING;
  return { move: stands ? swept : { x: end.x, y: end.y - over, z: end.z }, beside: typeof slide === 'object' ? slide.beside : slide === 'open' ? [] : null, wall: typeof slide === 'object' && slide.wall, again, floor };
}

/** The way a sweep was pushed out of the ground it began in, which no collision of it reports: the surface's normal (null: it was not pushed). */
export function pushedOut(moved: PhysicsVec3, commanded: PhysicsVec3): PhysicsVec3 | null {
  const e = { x: moved.x - commanded.x, y: moved.y - commanded.y, z: moved.z - commanded.z };
  const length = Math.hypot(e.x, e.y, e.z);
  return length > 1e-9 ? { x: e.x / length, y: e.y / length, z: e.z / length } : null;
}
