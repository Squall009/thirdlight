/**
 * A character's capsule made lower or taller while the world runs (it
 * crouches, lies down, gets up). Its lowest point stays where it is, so
 * nothing under it moves and a standing character stays on its ground. It
 * grows only where the taller capsule then fits: what is over its head keeps
 * it low.
 */
import * as RAPIER from '@dimforge/rapier3d-compat';
import type { PhysicsVec3 } from '@thirdlight/runtime';

import { CLEARANCE_PENETRATION_EPS } from './constants';

/** A character's capsule as the port keeps it: radius, the centre line's half height, the centre from its origin. */
export interface CapsuleShape3D {
  readonly radius: number;
  readonly halfHeight: number;
  readonly offset: PhysicsVec3;
}

/** The parts of a character a change of height reads and writes. */
export interface ResizedCharacter3D {
  collider: RAPIER.Collider;
  readonly tuning: { readonly offsetSkin: number };
  /** Its capsule as made (a run's restart gives it back). */
  readonly authored: CapsuleShape3D;
  shape: CapsuleShape3D;
  overlapCapsule: RAPIER.Capsule;
  readonly position: PhysicsVec3;
}

const UPRIGHT = { x: 0, y: 0, z: 0, w: 1 };

const centreOf = (b: ResizedCharacter3D, shape: CapsuleShape3D): PhysicsVec3 => ({ x: b.position.x + shape.offset.x, y: b.position.y + shape.offset.y, z: b.position.z + shape.offset.z });

/** The authored capsule at another half height, its lowest point where the authored one's is. */
function shapeAt(authored: CapsuleShape3D, halfHeight: number): CapsuleShape3D {
  if (halfHeight === authored.halfHeight) return authored;
  return { radius: authored.radius, halfHeight, offset: { x: authored.offset.x, y: authored.offset.y - (authored.halfHeight - halfHeight), z: authored.offset.z } };
}

/** How deep a capsule at `c` is in a collider (0: a touch at most). */
function depthIn(collider: RAPIER.Collider, capsule: RAPIER.Capsule, c: PhysicsVec3): number {
  const contact = collider.contactShape(capsule, c, UPRIGHT, 0);
  return contact === null ? 0 : Math.max(0, -contact.distance);
}

/**
 * Whether a taller capsule fits where the character is, with the gap its controller keeps left over its head too (else
 * it would get up into what then stops its every move). What it already overlaps as it is (something pushed into it) is
 * in the way only where the taller one is deeper in it.
 */
function fits(world: RAPIER.World, b: ResizedCharacter3D, shape: CapsuleShape3D, sees: (c: RAPIER.Collider) => boolean): boolean {
  const gap = b.tuning.offsetSkin;
  const capsule = new RAPIER.Capsule(shape.halfHeight + gap / 2, shape.radius);
  const centre = centreOf(b, shape);
  const at = { x: centre.x, y: centre.y + gap / 2, z: centre.z };
  let free = true;
  world.intersectionsWithShape(at, UPRIGHT, capsule, (collider) => {
    const depth = depthIn(collider, capsule, at);
    if (depth <= CLEARANCE_PENETRATION_EPS) return true;
    if (depth <= depthIn(collider, b.overlapCapsule, centreOf(b, b.shape)) + CLEARANCE_PENETRATION_EPS) return true;
    free = false;
    return false;
  }, undefined, undefined, b.collider, undefined, sees);
  return free;
}

/**
 * Give a character's capsule another half height (its lowest point stays), taller only where it then fits. False:
 * something is in the way, and nothing changed. `probe`: only say whether it would. `sees`: the colliders that may be
 * in the way (no character, no one-way collider: both let its head through; no loose body it lifts).
 */
export function resizeCharacter3D(world: RAPIER.World, b: ResizedCharacter3D, halfHeight: number, sees: (c: RAPIER.Collider) => boolean, probe: boolean): boolean {
  if (!(Number.isFinite(halfHeight) && halfHeight >= 0 && halfHeight <= b.authored.halfHeight + 1e-9)) throw new Error(`resizeCharacter: halfHeight must be a finite number in [0, ${b.authored.halfHeight}] (its own capsule's)`);
  const shape = shapeAt(b.authored, halfHeight);
  if (shape.halfHeight > b.shape.halfHeight && !fits(world, b, shape, sees)) return false;
  if (probe || shape.halfHeight === b.shape.halfHeight) return true;
  b.shape = shape;
  b.overlapCapsule = new RAPIER.Capsule(shape.halfHeight, shape.radius);
  b.collider.setHalfHeight(shape.halfHeight);
  b.collider.setTranslation(centreOf(b, shape));
  return true;
}

/** Every character at its own height again (a run starts over: the rebuilt world makes their capsules from this). */
export function restoreHeights3D(characters: Iterable<ResizedCharacter3D>): void {
  for (const b of characters) {
    b.shape = b.authored;
    b.overlapCapsule = new RAPIER.Capsule(b.authored.halfHeight, b.authored.radius);
  }
}
