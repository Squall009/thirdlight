/**
 * The loose bodies of the physics port: colliders whose body falls, rolls,
 * stacks and is pushed (`StaticColliderSpec3D.dynamic`, an object's
 * `physicsBody`), and what happens between them and the characters.
 *
 * The characters are swept capsules, not bodies the solver moves, so what a
 * character and a loose body do to each other is worked out before the
 * character's sweep (`meet`): the body is pushed ahead of it with what its
 * weight and strength can do, and the character gets back what a body that
 * runs into it leaves it with. A light thing is out of the way before the
 * sweep reaches it; a heavy one is still there and stops the character.
 *
 * Pure types: no physics library, no I/O.
 */
import type { PlanShape } from './plan-shapes';
import type { CharacterMoveResult3D, PhysicsQuat, PhysicsVec3 } from './ports';

/** How a loose body turns: any way, only about its upright axis (it never falls over), or not at all. */
export type LooseBodyTurn = 'free' | 'upright' | 'fixed';

/** What a loose body is made of (every value given: the runtime fills in the defaults). */
export interface LooseBodySpec3D {
  /** kg (null: its shapes' volume times `density`). */
  readonly mass: number | null;
  /** kg/m³. */
  readonly density: number;
  /** How it grips what it touches: 0 slides as on ice; against another loose body the smaller of the two counts. */
  readonly friction: number;
  /** 0: it stops where it lands, 1: it comes back up as fast as it fell; between two loose bodies the larger counts. */
  readonly bounce: number;
  /** 1/s: how quickly its speed fades. */
  readonly drag: number;
  /** 1/s: how quickly its spin fades (what stops a rolling ball). */
  readonly spinDrag: number;
  /** How strongly gravity pulls it (1: as everything; 0: it hangs in the air; below 0: it rises). */
  readonly gravityScale: number;
  readonly turn: LooseBodyTurn;
  /** It stays exactly where it was put until something touches it. */
  readonly asleep: boolean;
  /** m/s: a knock that changes its speed by less than this is not reported. */
  readonly impactSpeed: number;
  /** How strongly a fluid lifts it (1: by the weight of what it pushes aside; 0: not at all). */
  readonly buoyancy: number;
  /** How strongly a fluid holds it back, and takes it along (1: as a thing of its size). */
  readonly fluidDrag: number;
}

/** The fluid round a loose body: a surface as good as flat as far as the body reaches. */
export interface FluidRound3D {
  /** The height of the surface over (or under) the body's centre of mass. */
  readonly surfaceY: number;
  /** Unit vector up out of the surface. */
  readonly normal: Readonly<PhysicsVec3>;
  /** m/s: where the fluid goes. */
  readonly flow: Readonly<PhysicsVec3>;
  /** m/s: how fast the surface rises there. */
  readonly rise: number;
  /** m/s: the share of that which its waves make. */
  readonly heave: number;
  /** m: how far down its waves stir it: so deep under the surface it moves a third as much as at the surface. */
  readonly stirs: number;
  /** kg/m³. */
  readonly density: number;
  /** How thick it is: 1 as water, 10 holds a slow body back ten times as much. */
  readonly thickness: number;
}

/** The fluid at a loose body with its centre of mass at `middle`, its lowest point at the height `low` and all of it within `reach` m of its middle (null: none there). */
export type FluidAt3D = (entityId: string, middle: Readonly<PhysicsVec3>, low: number, reach: number) => FluidRound3D | null;

/** What a character brings to the loose bodies it meets. */
export interface CharacterPush3D {
  /** kg: what it hits with, and what presses on the body it stands on. */
  readonly weight: number;
  /** N: how hard it can push along the ground, at a standstill. */
  readonly force: number;
  /** m/s: how fast a thing goes when its legs can add nothing any more (half as fast, it pushes half as hard). */
  readonly speed: number;
}

/** How a character went in the last step that the port does not move itself (`leadCharacter`); `applied` in m. */
export interface LedCharacter3D extends Pick<CharacterMoveResult3D, 'applied' | 'grounded' | 'groundEntityId'> {
  /**
   * m: it leans on what is as close ahead of it, and pushes that as if it
   * touched it, a little slower the wider the gap (0: it leans on nothing).
   * It sees late how a body went on that it pushes: pushed only where it
   * touches the body, that would stop and go.
   */
  readonly leans: number;
}

/** What loose bodies do to a character that is about to move. */
export interface BodyMeeting3D {
  /** m: what its move gains this step (the body under it carries it, one that runs into it moves it on). */
  readonly move: Readonly<PhysicsVec3>;
  /** m: how far the body under it takes it along in this step (zero: it stands on none). */
  readonly ride: Readonly<PhysicsVec3>;
  /** m/s: the speed a body that ran into it leaves it with (zero: none did). */
  readonly shove: Readonly<PhysicsVec3>;
}

/** A knock a loose body took. */
export interface BodyKnock3D {
  readonly entityId: string;
  /** What it hit or was hit by (null: nothing the port knows, or the first character when `character`). */
  readonly other: string | null;
  /** The other side is a player character (`other`: its id, null for the port's first). */
  readonly character: boolean;
  /** m/s: how much its speed changed. */
  readonly speed: number;
  /** Where (world). */
  readonly point: Readonly<PhysicsVec3>;
  /** Unit vector from the other side toward the body. */
  readonly normal: Readonly<PhysicsVec3>;
}

/** Where a loose body is and how it moves. */
export interface LooseBodyState3D {
  readonly position: PhysicsVec3;
  readonly rotation: PhysicsQuat;
  /** m/s. */
  readonly velocity: PhysicsVec3;
  /** rad/s about each world axis. */
  readonly spin: PhysicsVec3;
  readonly asleep: boolean;
}

/**
 * Somebody among the loose bodies whom the game moves and no character
 * controller (a person, an animal): how big they are and where, and how fast
 * they go on from there.
 */
export interface Bystander3D {
  readonly id: string;
  readonly shape: Readonly<PlanShape>;
  /** m/s. */
  readonly speed: Readonly<PhysicsVec3>;
  /** kg: what runs into them, and what they walk into, meets this. */
  readonly weight: number;
  /** Nothing moves them. */
  readonly firm: boolean;
}

/** What the loose bodies did to a bystander in a step. */
export interface BystanderShove3D {
  /** m/s: by how much their speed changed. */
  readonly speedX: number;
  readonly speedZ: number;
  /** m: how far they were moved besides, out of a body they stood in or up to one they walked into. */
  readonly x: number;
  readonly z: number;
  /** The body that pressed hardest (null: none touches them any more), and the way it presses them: a unit vector along the ground, straight away from its side (zero: from above). */
  readonly by: string | null;
  readonly wayX: number;
  readonly wayZ: number;
}
export type BystanderShoved3D = (id: string, shove: BystanderShove3D) => void;

/** Called with each loose body that moved in the last step (its pose in the world; read at once, the objects are reused). */
export type LooseBodyMoved = (entityId: string, position: Readonly<PhysicsVec3>, rotation: Readonly<PhysicsQuat>) => void;

/** The loose bodies of a port's world. Calls that name a body it does not hold do nothing and answer false (or undefined). */
export interface LooseBodies3D {
  /** How many loose bodies the world holds. */
  readonly count: number;
  /**
   * A character (absent id: the first) is about to sweep `move` (m): push
   * the loose bodies in its way, let the one it stands on carry its weight,
   * and answer what they do to it. Call it before `stageCharacterMove`, once
   * a step; the answer's `move` is added to the staged move. One that is not
   * moved by the port says how it went (`led`) and where it wants to go.
   */
  meet(move: Readonly<PhysicsVec3>, push: CharacterPush3D, characterId?: string, led?: LedCharacter3D): BodyMeeting3D;
  /**
   * Who else is among the bodies in the coming step: the bodies meet them
   * with their weight, and roll, bounce off or are shoved along by them.
   * Call it before `step()`, each step; whoever is not named is not there.
   */
  among(people: readonly Bystander3D[]): void;
  /**
   * What the fluids do to the bodies in them in the coming step: lift them,
   * hold them back and take them along. Call it before `step()`, each step
   * (null: there are no fluids). Every body in motion is asked for, and of
   * those at rest the ones in `resting`: one of them moves on when the fluid
   * round it is not where it was when the body came to rest.
   */
  afloat(fluid: FluidAt3D | null, resting?: readonly string[]): void;
  /** After `step()`, once: every body that moved goes to `moved` (by id), what the bodies did to those `among` them to `shoved`, and the knocks of the step are returned. */
  afterStep(moved: LooseBodyMoved, shoved?: BystanderShoved3D): readonly BodyKnock3D[];
  /** Change a body's motion by an impulse (kg·m/s) at a world point (absent: its centre of mass). */
  push(entityId: string, impulse: Readonly<PhysicsVec3>, at?: Readonly<PhysicsVec3>): boolean;
  /** Set a body's speed (m/s), and its spin (rad/s; absent: kept). */
  setVelocity(entityId: string, velocity: Readonly<PhysicsVec3>, spin?: Readonly<PhysicsVec3>): boolean;
  /** Put a body somewhere, at rest (absent rotation: as it is). */
  place(entityId: string, position: Readonly<PhysicsVec3>, rotation?: Readonly<PhysicsQuat>): boolean;
  /** Where a body is and how it moves. */
  state(entityId: string): LooseBodyState3D | undefined;
  /** A body as a save holds it (its pose, motion and rest), put back exactly. */
  restore(entityId: string, state: LooseBodyState3D): boolean;
  /** kg (undefined: not a loose body). */
  mass(entityId: string): number | undefined;
  /** Let a body lie still where it is until something touches or moves it. */
  rest(entityId: string): void;
  /** Hold a body still outside the loaded collision (it touches nothing), or let it go on as it was. */
  suspend(entityId: string, suspended: boolean): void;
  /** Where the bodies start: a rebuilt world (`restartWorld`) makes each there, at rest. */
  startAt(entityId: string, position: Readonly<PhysicsVec3>, rotation: Readonly<PhysicsQuat>): void;
}
