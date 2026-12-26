/**
 * Where a player who joins stands: beside one who is already there, on
 * ground at about the same height and with nothing in between, so a friend
 * who picks up a gamepad in the middle of a level is where the others are.
 * With no such place they stand where that one stands (players do not
 * collide with each other).
 */
import type { PhysicsPort3D, PhysicsVec3 } from './ports';

/** The ways tried, degrees from where the one beside whom looks: to the sides first, then behind, ahead last. */
const WAYS = [90, -90, 135, -135, 180, 45, -45, 0];
/** The gap kept between two players (metres). */
const GAP_M = 0.35;
/** How much higher or lower the ground beside may be (metres). */
const STEP_UP_M = 0.4;
const STEP_DOWN_M = 1.2;
/** How far over the ground a character starts (metres): it settles onto it in its first steps. */
const CLEARANCE_M = 0.05;
const DOWN: PhysicsVec3 = { x: 0, y: -1, z: 0 };

/** The one beside whom: where they are and look, and their capsule. */
export interface Anchor {
  readonly position: readonly [number, number, number];
  /** Radians about +Y (0 faces +Z). */
  readonly yaw: number;
  /** Their capsule's radius, and how far its lowest point is under their position. */
  readonly radius: number;
  readonly feet: number;
  /** The port's name for their character. */
  readonly characterId: string | undefined;
}

/**
 * The place for the `nth` who joins beside `a` (0, 1, …: several who come at
 * once take different sides), as the position of an object like theirs.
 */
export function placeBeside(port: Pick<PhysicsPort3D, 'characterClearance' | 'characterSweep' | 'raycast'> | undefined, a: Anchor, nth: number): [number, number, number] {
  const reach = 2 * a.radius + GAP_M;
  const from: PhysicsVec3 = { x: a.position[0], y: a.position[1] + STEP_UP_M, z: a.position[2] };
  for (let i = 0; i < WAYS.length; i += 1) {
    const turn = a.yaw + (WAYS[(i + nth) % WAYS.length]! * Math.PI) / 180;
    const x = a.position[0] + Math.sin(turn) * reach;
    const z = a.position[2] + Math.cos(turn) * reach;
    if (port === undefined) return [x, a.position[1], z];
    // Nothing between them: the capsule itself goes over, lifted by the step.
    if ((port.characterSweep?.(from, { x: x - from.x, y: 0, z: z - from.z }, a.characterId) ?? 1) < 1) continue;
    const ground = port.raycast?.({ x, y: from.y, z }, DOWN, STEP_UP_M + a.feet + STEP_DOWN_M) ?? null;
    if (ground === null) continue;
    const at: PhysicsVec3 = { x, y: from.y - ground.distance + a.feet + CLEARANCE_M, z };
    if (port.characterClearance?.(at, a.characterId).reason === 'blocked') continue;
    return [at.x, at.y, at.z];
  }
  return [a.position[0], a.position[1], a.position[2]];
}
