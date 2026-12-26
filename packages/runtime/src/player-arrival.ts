/**
 * Where a player who joins stands: beside one who is already there, on
 * ground at about the same height and with nothing in between, so a friend
 * who picks up a gamepad in the middle of a level is where the others are.
 * With no such place they stand where that one stands (players do not
 * collide with each other).
 *
 * A voxel world's collision comes after its objects: at a start, and in a
 * far place everybody is sent to, nothing is known of the ground yet. They
 * all stand in the one place then (held there, as every body over ground
 * that has not come), and step beside once it has.
 */
import { controllerCapsuleOf } from '@thirdlight/project-model';
import { yawOf } from './character-moves';
import type { PhysicsPort3D, PhysicsVec3 } from './ports';
import type { PlayersHost } from './runtime-players';

/** The ways tried, degrees from where the one beside whom looks: to the sides first, then behind, ahead last. */
const WAYS = [90, -90, 135, -135, 180, 45, -45, 0];
/** The gap kept between two players (metres). */
const GAP_M = 0.35;
/** How much higher or lower the ground beside may be (metres). */
const STEP_UP_M = 0.4;
const STEP_DOWN_M = 1.2;
/** How far over the ground a character starts (metres): it settles onto it in its first steps. */
const CLEARANCE_M = 0.05;
/** One who was put in the place everybody came to and is this far from it by now (metres) went away by themselves. */
const STILL_THERE_M = 0.25;
const DOWN: PhysicsVec3 = { x: 0, y: -1, z: 0 };

type Place = [number, number, number];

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

/** Finds everybody their place, and keeps who has to wait for the ground to step beside the others. */
export class PlayerArrivals {
  /** Who stands in the one place everybody came to until its ground is there, with which side is theirs. */
  private readonly crowded = new Map<string, { readonly place: Place; readonly nth: number }>();

  constructor(private readonly host: Pick<PlayersHost, 'controllers' | 'physics3d' | 'transform' | 'document' | 'going' | 'place' | 'grounded'>) {}

  /** The yaw a character has, or gets where it is about to be put. */
  yawAt(id: string): number {
    const t = this.host.transform(id);
    return this.host.going(id)?.yaw ?? (t !== undefined ? yawOf(t.rotation) : 0);
  }

  /** The place beside a character for the `nth` who comes to it (null: it is not in the game). */
  beside(id: string, nth: number): Place | null {
    const at = this.host.going(id)?.position ?? this.host.transform(id)?.position;
    return at === undefined ? null : this.near(id, [at[0]!, at[1]!, at[2]!], this.yawAt(id), nth);
  }

  /** The place for the `nth` who comes where everybody goes to one place; `like`: a character as they are. */
  near(like: string | null, place: Place, yaw: number, nth: number): Place {
    if (!this.host.grounded(place)) return place;
    const capsule = controllerCapsuleOf((like === null ? undefined : (this.host.document(like)?.components as { controller?: unknown } | undefined))?.controller);
    return placeBeside(this.host.physics3d, { position: place, yaw, radius: capsule.radius, feet: capsule.height / 2 - capsule.offset[1], characterId: like === null ? undefined : this.host.controllers.portId(like) }, nth);
  }

  /** A character was put where this said, as the `nth` (-1: at the place itself, for good): with the ground still to come it is beside the others only later. */
  came(id: string, place: Place, nth: number): void {
    if (nth < 0 || this.host.grounded(place)) this.crowded.delete(id);
    else this.crowded.set(id, { place, nth });
  }

  /** The start of a step: whoever waited for the ground to come steps beside the others. */
  settle(): void {
    for (const [id, { place, nth }] of this.crowded) {
      const at = this.host.transform(id)?.position;
      const still = at !== undefined && Math.hypot(at[0]! - place[0], at[2]! - place[2]) < STILL_THERE_M;
      if (still && !this.host.grounded(place)) continue;
      this.crowded.delete(id);
      if (still) this.host.place(id, this.near(id, place, this.yawAt(id), nth));
    }
  }

  /** A new run: nobody waits any more. */
  forget(): void {
    this.crowded.clear();
  }
}
