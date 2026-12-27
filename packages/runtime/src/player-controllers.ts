/**
 * The player controllers of a game: every object with a `controller`
 * component, in the snapshot's entity order. Several may share one view
 * (local co-op): each steps with its own input — its controller's actions —
 * and owns its own physics body, a character of the physics port (the first
 * controller is the port's first character, the others its further
 * `characters`, named by their object). A call that names no controller
 * means the first (index 0), so a game with one player works as it always did.
 * A game may start without one: a scene that brings a player controller
 * adds it while the game runs (`add`), a further character of the port from
 * then on. In a project with player settings any of them can come and go
 * with its player, so each is a further character of the port from the start
 * (`allFurther`), and a call without a name means the running script's own
 * character (`setOwn`), else the one the runtime chose (`setFirst`).
 *
 * A controller another machine moves (`setDriven`) is not stepped here: its
 * character goes where its object is put, and what it does there is what that
 * machine says of it (`tell`).
 *
 * This module holds what the runtime keeps per controller between steps (the
 * last physics result, the fall speed, scripts' impulses, the staged
 * moves) and runs the physics phase for all of them: every controller's move
 * is staged on the port, the port steps once, and each result is checked and
 * committed to its controller's transform.
 */
import { character3DSettingsOf, controllerActionsOf, controllerCapsuleOffsetZ, controllerMovementOf, controllerParkourOf, controllerPushOf, CONTROLLER_STANCES, controllerStancesOf, planeLockOf, pushForceOf, type ControllerStance } from '@thirdlight/project-model';

import { actionPhase, type ActionFrame } from './actions';
import type { PlayerBody } from './character-bodies';
import { clipMessage, EngineFailure } from './errors';
import { DuplicateMoveError, PhaseViolationError } from './guard';
import {
  validateCharacterMoveResult3D,
  type CharacterMoveResult3D,
  type CharacterParkourState,
  type CharacterState3D,
  type PhysicsPort3D,
  type PhysicsPlane,
  type PhysicsVec3,
  type Vec2,
} from './ports';
import type { BodyMeeting3D, CharacterPush3D, LedCharacter3D } from './ports-bodies';
import type { EntityV3 } from '@thirdlight/project-model';
import { capsuleAtHeight, character3DOf, character3DPhysicsOf, playerCapsuleOf } from './scene-set';
import { heldBack, REELS, yawOf, type Character3DStatus, type Steering } from './character-moves';
import type { Doing, Going } from './motion-path';
import type { PathPoint } from './path-point';
import type { CapsuleControl, GameplaySettings, PlayerCapsule, SimulationPhase, TransformState } from './types';

/** A physics port throw/validation failure (fail-stop `physics_port_error`). */
export class PhysicsPortFailure extends EngineFailure {
  readonly reason: string;
  constructor(reason: string, message: string) {
    super(message);
    this.name = 'PhysicsPortFailure';
    this.reason = reason;
  }
}

/** The ids of the player controllers among `entities`, in their order (the first is index 0). */
export function controllerIdsOf(entities: readonly { id: string; components?: unknown }[]): string[] {
  const out: string[] = [];
  for (const e of entities) if ((e.components as { controller?: unknown } | undefined)?.controller !== undefined) out.push(e.id);
  return out;
}

/** What the runtime keeps per player controller between steps. */
interface ControllerState {
  readonly id: string;
  /** The port's name for its body (undefined: the first character). */
  readonly portId: string | undefined;
  /** The input actions it reads: move, jump, and the climb action (null: the move action). */
  readonly actions: { readonly move: string; readonly jump: string; readonly climb: string | null };
  /** The stances its controller has. */
  readonly stances: readonly ControllerStance[];
  /** Every input action it reads that a game mode without gameplay holds. */
  readonly held: readonly string[];
  /** Its capsule as its controller describes it (standing), and how far its middle is from its object along z. */
  readonly capsule: PlayerCapsule;
  readonly offsetZ: number;
  /** Its step-up height and ground snap (the result check allows them). */
  readonly climb3D: { stepHeight: number; groundSnap: number };
  last3D: CharacterMoveResult3D | undefined;
  /** Its vertical speed under gravity while no module staged a move (m/s). */
  fallSpeed3d: number;
  /** The velocity (m/s) scripts' impulses add at its next controller phase (null: none). */
  impulse: [number, number, number] | null;
  /** A script asked it to let go of what it holds. */
  letGo: boolean;
  /** The plane its character is locked to (null: free). */
  plane: PhysicsPlane | null;
  /** The port holds its character still (outside the loaded collision). */
  suspended: boolean;
  /** What it brings to the loose bodies it meets, and the heaviest thing it shoves along (kg). */
  readonly push: CharacterPush3D;
  readonly strength: number;
  /** The speed (m/s) a body that ran into it leaves it with, on its way to the next controller phase (null: none). */
  shove: Readonly<PhysicsVec3> | null;
  /** m: how far the loose body under it takes it along in this step (null: none does). */
  ride: Readonly<PhysicsVec3> | null;
  /** m/s: what is left of what pushes and throws gave it along the ground. */
  reels: number;
  /** m: how far along x and z people and things kept it from going in the last step. */
  keptX: number;
  keptZ: number;
  /** It is moved here (false: another machine moves its object). */
  driven: boolean;
  /** Where its object was in the last step while another machine moves it (null: not seen yet). */
  led: PhysicsVec3 | null;
  /** What that machine says it does (null: nothing yet). */
  told: CharacterTold | null;
  /** How tall its capsule was made to be as tall as there (m; null: it stands). */
  ledHeight: number | null;
  /** What it leans on, while it is moved here (null: nothing). */
  leans: CharacterLean | null;
}

/** A character walks against a loose body that another machine moves: which one, and where it wants to go (m/s). That machine pushes the body for it. */
export interface CharacterLean {
  readonly on: string;
  readonly x: number;
  readonly z: number;
}

/** What a character does on the machine that moves it, for the others: how it stands, and what it stands on, holds on to or leans on. */
export interface CharacterTold extends Pick<Character3DStatus, 'enabled' | 'climbing' | 'climbVolume' | 'swimming' | 'stance' | 'height' | 'parkour' | 'parkourWay'> {
  readonly grounded: boolean;
  /** The object it stands on (null: none). */
  readonly ground: string | null;
  readonly leans: CharacterLean | null;
}

/** Numbers for another machine's pictures: hundredths are enough, and tenths for how fast somebody wants to go. */
const short = (n: number): number => Math.round(n * 100) / 100;
const shorter = (n: number): number => Math.round(n * 10) / 10;
const shortPoint = (p: PathPoint): PathPoint => ({ x: short(p.x), y: short(p.y), z: short(p.z), yaw: short(p.yaw) });

/** A character's legs give out at this many times its running speed: at that speed it pushes on nothing any more. */
const PUSH_SPEED_REACH = 2;
/** m: a loose body of another machine this close ahead of a character is in its way; it is pushed on for as long as the character keeps as close behind it. */
const LEAN_REACH = 0.25;
/** m/s: whoever wants to go slower than this leans on nothing. */
const LEAN_SPEED = 0.1;

/** What a controller's character brings to the loose bodies it meets: its weight, and the strength of its legs. */
function pushOf(controller: unknown, settings: GameplaySettings): CharacterPush3D {
  const { weight, pushStrength } = controllerPushOf(controller);
  return Object.freeze({ weight, force: pushForceOf(pushStrength, settings.gravity_y), speed: Math.max(0.1, PUSH_SPEED_REACH * character3DSettingsOf(controller, settings).runSpeed) });
}

/** What the controllers read from and ask of the runtime. */
export interface PlayerControllersHost {
  readonly hz: number;
  readonly settings: GameplaySettings;
  /** The physics port (absent: a game without physics; the controllers' moves go nowhere). */
  readonly physics3d: PhysicsPort3D | undefined;
  /** The live transforms (the runtime may swap the map). */
  curr(): Map<string, TransformState>;
  currentPhase(): SimulationPhase | undefined;
  /** The motion of what a controller stands on this step (and a mover's push). */
  carry3D(id: string): readonly [number, number, number];
  /** The part of that by which what it stands on or holds takes it along, without what pushes it. */
  ride3D(id: string): readonly [number, number, number];
  /** Cells written this step collide in this step's sweep (the block layers' colliders on the port). */
  flushCollision(): void;
  /** One more physics step ran. */
  countStep(): void;
  /** A controller's 3D module status (on, climbing, what it holds, its yaw, its stance), or null. */
  status3D(id: string): Partial<Character3DStatus> | null;
  /** How its input steers it (null: its feet do not carry it by it). */
  steering3D(id: string): Steering | null;
  /** A controller's capsule changed (it crouches, lies down, gets up). */
  resized(id: string, capsule: PlayerCapsule): void;
  /** A controller was placed (its face-movement models forget their last position). */
  placed(id: string): void;
  /** Whether a controller's character is outside the loaded collision this step (it stands still, its state kept). */
  suspended?(id: string): boolean;
  /** A character is about to make a move among the loose bodies: they are pushed, and this is what they do to it (null: the game has none). */
  meet?(move: Readonly<PhysicsVec3>, push: CharacterPush3D, portId: string | undefined, led?: LedCharacter3D): BodyMeeting3D | null;
  /** It is about to make a move among people and animals: they give way, `move` keeps what they leave it, and this is the speed a hard bump leaves it with (null: none). */
  bump?(id: string, move: PhysicsVec3): Readonly<PhysicsVec3> | null;
  /** The loose body moved by another machine that a character touches once it is `x`, `z` m farther, other than the one it stands on (null: none; absent: there is no other machine). */
  bodyAhead?(id: string, x: number, z: number, standsOn: string | null): string | null;
  /** Something here leaves a character with a speed (m/s) that another machine moves: that one is told. */
  thrown?(id: string, velocity: readonly [number, number, number]): void;
  /** The physics world is about to step (every character's move is staged), and it stepped and the characters are where it left them. */
  steps?(): void;
  stepped?(): void;
}

export class PlayerControllers {
  /** The controller objects, in snapshot order then as they were added (index 0 is the one a call without an object means). */
  private list: readonly string[] = Object.freeze([]);
  /** Every input action a controller reads (a game mode that switches gameplay off holds them all). */
  private names: readonly string[] = Object.freeze([]);
  private readonly byId = new Map<string, ControllerState>();
  /** What was told of characters that are not here yet. */
  private readonly early = new Map<string, CharacterTold>();
  /** The moves staged in this step's controller phase. */
  private readonly staged3d = new Map<string, PhysicsVec3>();
  /** The first controller, as the runtime chose it (undefined: index 0). */
  private chosen: string | undefined = undefined;
  /** The controller the running script belongs to (undefined: none, or the runtime does not say). */
  private own: () => string | undefined = () => undefined;

  constructor(
    private readonly host: PlayerControllersHost,
    ids: readonly string[],
    entities: readonly EntityV3[],
    allFurther = false,
  ) {
    // The port made the start set's players: the first is its own character, the others further ones (all of them with `allFurther`).
    ids.forEach((id, index) => this.register(id, (entities.find((e) => e.id === id)?.components as { controller?: unknown } | undefined)?.controller, index === 0 && !allFurther ? undefined : id));
  }

  /** The controller objects, in snapshot order then as they were added (index 0 is the one a call without an object means). */
  get ids(): readonly string[] {
    return this.list;
  }

  /** Every input action a controller reads (a game mode that switches gameplay off holds them all). */
  get actionNames(): readonly string[] {
    return this.names;
  }

  private register(id: string, controller: unknown, portId: string | undefined): void {
    const a = controllerActionsOf(controller);
    const climb = controllerMovementOf(controller).climbAction;
    const letGo = controllerParkourOf(controller).letGoAction;
    const c3 = character3DPhysicsOf(controller, this.host.settings.max_slope_climb_deg);
    const stances = controllerStancesOf(controller);
    const moves = character3DSettingsOf(controller, this.host.settings);
    const held = [a.move, a.jump, climb, letGo, stances.crouch?.action, stances.prone?.action].filter((name): name is string => typeof name === 'string');
    this.byId.set(id, {
      id,
      portId,
      actions: Object.freeze({ move: a.move, jump: a.jump, climb }),
      stances: CONTROLLER_STANCES.filter((s) => s === 'stand' || stances[s] !== null),
      held: Object.freeze(held),
      capsule: playerCapsuleOf(controller),
      climb3D: { stepHeight: c3.stepHeight, groundSnap: c3.groundSnap },
      last3D: undefined,
      fallSpeed3d: 0,
      impulse: null,
      letGo: false,
      plane: planeLockOf(controller),
      suspended: false,
      push: pushOf(controller, this.host.settings),
      strength: controllerPushOf(controller).pushStrength,
      offsetZ: controllerCapsuleOffsetZ(controller),
      shove: null,
      ride: null,
      reels: 0,
      keptX: 0,
      keptZ: 0,
      driven: true,
      led: null,
      told: this.early.get(id) ?? null,
      ledHeight: null,
      leans: null,
    });
    this.early.delete(id);
    this.list = Object.freeze([...this.list, id]);
    this.names = Object.freeze([...new Set([...this.names, ...held])]);
  }

  /**
   * A player controller that arrived with a scene: the
   * port makes its character where its object is (the same character a world
   * made with it at the start would hold), and it steps with the others from
   * the next physics phase. False when it is a player already. Throws a port
   * failure (a port that cannot add one, or refused it).
   */
  add(entity: EntityV3): boolean {
    if (this.byId.has(entity.id)) return false;
    const port = this.host.physics3d;
    try {
      if (typeof port?.addCharacter !== 'function') throw new PhysicsPortFailure('threw', `player controller "${entity.id}" arrived, but ${port === undefined ? 'the game has no physics port' : 'the physics port cannot add a character'}`);
      port.addCharacter(character3DOf(entity, this.host.settings));
    } catch (e) {
      throw e instanceof PhysicsPortFailure ? e : new PhysicsPortFailure('threw', `physics port addCharacter("${entity.id}") threw: ${messageOf(e)}`);
    }
    this.register(entity.id, (entity.components as { controller?: unknown }).controller, entity.id);
    // The port made it on its plane: its object starts there too.
    this.snapToPlane(entity.id);
    return true;
  }

  /** A controller's plane (null: free, or no such controller). */
  planeOf(id: string): PhysicsPlane | null {
    return this.byId.get(id)?.plane ?? null;
  }

  /** A controller's object put onto its character's plane (its coordinate along the normal set to the plane's). */
  private snapToPlane(id: string): void {
    const plane = this.byId.get(id)?.plane;
    const t = this.host.curr().get(id);
    if (plane === null || plane === undefined || t === undefined) return;
    t.position[plane.axis === 'x' ? 0 : 2] = plane.origin;
  }

  /**
   * Lock a controller's character to a plane, or free it (null), at a
   * step boundary: its body and its object snap onto the plane (a
   * placement: its face-movement models forget where they were); its speed
   * along the normal goes with the controller module's next move, which
   * keeps to the plane. False for an unknown controller or without a port.
   */
  setPlane(id: string, plane: PhysicsPlane | null): boolean {
    const port = this.host.physics3d;
    const c = this.byId.get(id);
    if (port === undefined || c === undefined) return false;
    if (typeof port.setCharacterPlane !== 'function') throw new PhysicsPortFailure('threw', 'the physics port cannot lock a character to a plane');
    let at: PhysicsVec3;
    try {
      at = port.setCharacterPlane(plane, c.portId);
    } catch (e) {
      throw new PhysicsPortFailure('threw', `physics port setCharacterPlane() threw: ${messageOf(e)}`);
    }
    c.plane = plane;
    if (plane === null) return true;
    const t = this.host.curr().get(id);
    if (t !== undefined) {
      t.position[0] = at.x;
      t.position[1] = at.y;
      t.position[2] = at.z;
    }
    this.host.placed(id);
    return true;
  }

  /**
   * A player whose object left the game for good (a destroyed spawned copy;
   * its id never comes back): its character leaves the physics world, and
   * the next player becomes the first. False when it is no player. Throws a
   * port failure.
   */
  remove(id: string): boolean {
    const c = this.byId.get(id);
    if (c === undefined) return false;
    if (c.portId !== undefined) {
      const port = this.host.physics3d;
      try {
        port?.removeCharacter?.(c.portId);
      } catch (e) {
        throw new PhysicsPortFailure('threw', `physics port removeCharacter("${id}") threw: ${messageOf(e)}`);
      }
    }
    this.byId.delete(id);
    this.staged3d.delete(id);
    this.list = Object.freeze(this.list.filter((x) => x !== id));
    this.names = Object.freeze([...new Set([...this.byId.values()].flatMap((x) => x.held))]);
    return true;
  }

  /** What a controller's character weighs (kg; undefined: no such controller). */
  weightOf(id: string): number | undefined {
    return this.byId.get(id)?.push.weight;
  }

  /** A controller's character as people and animals meet it: what it pushes with, its capsule as it is now and how fast it went in the last step (null: not a controller). */
  bodyOf(id: string): PlayerBody | null {
    const c = this.byId.get(id);
    const now = this.capsuleNow(id);
    if (c === undefined || now === null) return null;
    const went = c.last3D?.applied;
    return { weight: c.push.weight, strength: c.strength, radius: c.capsule.radius, x: c.capsule.offset.x, z: c.offsetZ, bottom: now.bottom, top: now.top, speedX: (went?.x ?? 0) * this.host.hz, speedZ: (went?.z ?? 0) * this.host.hz };
  }

  /** The first controller, or undefined without one. */
  get first(): string | undefined {
    return this.chosen !== undefined && this.byId.has(this.chosen) ? this.chosen : this.ids[0];
  }

  /** The controller a call that names none means now: the running script's own, else the first. */
  get meant(): string | undefined {
    return this.own() ?? this.first;
  }

  /** How the runtime tells which controller the running script belongs to. */
  setOwn(own: () => string | undefined): void {
    this.own = own;
  }

  /** Which controller is the first from now on (undefined: the first there is). */
  setFirst(id: string | undefined): void {
    this.chosen = id;
  }

  /** Whether a controller is moved here (true for every one unless `setDriven` said otherwise). */
  driven(id: string): boolean {
    return this.byId.get(id)?.driven !== false;
  }

  /**
   * Move a controller here, or let another machine move it: then its object
   * goes where it is put (a server's snapshots), its character goes along,
   * nothing steps it, no input reaches it, and it is a player to triggers,
   * bumps and scripts all the same. False: not a controller.
   */
  setDriven(id: string, driven: boolean): boolean {
    const c = this.byId.get(id);
    if (c === undefined) return false;
    if (c.driven === driven) return true;
    c.driven = driven;
    c.led = null;
    if (driven) c.told = null;
    c.leans = null;
    // Its own controller starts on its feet.
    if (driven && c.ledHeight !== null) this.fit(c, null);
    c.last3D = undefined;
    c.fallSpeed3d = 0;
    return true;
  }

  /** What a character that is moved here does, for the machines that show it (null: not moved here). */
  tells(id: string): CharacterTold | null {
    const c = this.byId.get(id);
    const now = c?.driven === true ? this.host.status3D(id) : null;
    if (c === undefined || !c.driven) return null;
    const parkour = now?.parkour ?? null;
    const way = now?.parkourWay ?? null;
    return {
      enabled: now?.enabled !== false,
      climbing: now?.climbing === true,
      climbVolume: now?.climbVolume ?? null,
      swimming: now?.swimming === true,
      stance: now?.stance ?? 'stand',
      height: now?.height ?? 2 * (c.capsule.halfHeight + c.capsule.radius),
      parkour: parkour === null ? null : { ...parkour, progress: short(parkour.progress), along: short(parkour.along), up: short(parkour.up) },
      parkourWay: way === null ? null : { ...way, whole: shortPoint(way.whole), gone: shortPoint(way.gone) },
      grounded: c.last3D?.grounded ?? true,
      ground: c.last3D?.groundEntityId ?? null,
      leans: c.leans,
    };
  }

  /** The loose body of another machine that a character leans on (null: none). */
  leansOn(id: string): string | null {
    const c = this.byId.get(id);
    return (c?.driven === false ? c.told?.leans : c?.leans)?.on ?? null;
  }

  /** What the machine that moves a character says it does (it may say so before the character is here, or is that machine's). */
  tell(id: string, told: CharacterTold): void {
    const c = this.byId.get(id);
    if (c === undefined) this.early.set(id, told);
    else c.told = told;
  }

  /** A character as its controller has it, or as the machine that moves it says. */
  private status(id: string): Partial<Character3DStatus> | null {
    const c = this.byId.get(id);
    return c?.driven === false ? c.told : this.host.status3D(id);
  }

  /** The capsule of a character another machine moves becomes as tall as it is there (null: as tall as it stands). */
  private fit(c: ControllerState, height: number | null): void {
    const capsule = height === null ? c.capsule : capsuleAtHeight(c.capsule, height);
    let done: boolean | undefined;
    try {
      done = this.host.physics3d?.resizeCharacter?.(capsule.halfHeight, c.portId);
    } catch (e) {
      throw new PhysicsPortFailure('threw', `physics port resizeCharacter() threw: ${messageOf(e)}`);
    }
    // Where it does not fit here it is tried again.
    if (done !== true) return;
    c.ledHeight = height;
    this.host.resized(c.id, capsule);
  }

  /** Whether an object is a player controller. */
  has(id: string): boolean {
    return this.byId.has(id);
  }

  /** The controller a call names (absent or empty: `meant`); undefined: not a controller. */
  resolve(id: string | undefined): string | undefined {
    if (id === undefined || id === '') return this.meant;
    return this.byId.has(id) ? id : undefined;
  }

  /** The port's name for a controller's body (undefined: the first character). */
  portId(id: string): string | undefined {
    return this.byId.get(id)?.portId;
  }

  /** The input actions a controller reads. */
  actionsOf(id: string): { readonly move: string; readonly jump: string; readonly climb: string | null } | undefined {
    return this.byId.get(id)?.actions;
  }

  /** A controller's last physics result, or undefined before its first step. */
  result(id: string): CharacterMoveResult3D | undefined {
    return this.byId.get(id)?.last3D;
  }

  /** Whether a controller stands on something (true before its first step: it starts at rest; one that holds on with its hands does not). */
  grounded(id: string): boolean {
    return (this.result(id)?.grounded ?? true) && this.heldEntityId(id) === null;
  }

  /** How a controller's character goes about, for the clips of its animators: where its input takes it, and what it does besides. */
  going(id: string): Going {
    const c = this.byId.get(id);
    // One that another machine moves is steered there: here only the way its object goes tells.
    const steering = c?.driven === false ? null : this.host.steering3D(id);
    const { reels, keptX, keptZ } = c ?? { reels: 0, keptX: 0, keptZ: 0 };
    const { hz } = this.host;
    return { steering: steering === null ? null : { ...heldBack(steering, keptX * hz, keptZ * hz), pushed: reels > REELS }, does: this.doing(id), carry: this.ride(id), turned: 0 };
  }

  /** m: how far what a controller stands on or holds on to took it along in the last step. */
  ride(id: string): readonly [number, number, number] {
    const c = this.byId.get(id);
    if (c === undefined || c.suspended) return NO_CARRY3;
    const by = this.host.ride3D(id);
    return c.ride === null ? by : [by[0] + c.ride.x, by[1] + c.ride.y, by[2] + c.ride.z];
  }

  /** Whether something carried a controller in the last step, how fast it rose, how low it is and what its hands did (on a ladder what they do on a wall). */
  private doing(id: string): Doing {
    const status = this.status(id);
    const { hz } = this.host;
    const { x, y, z } = this.result(id)?.applied ?? { x: 0, y: 0, z: 0 };
    const yaw = this.yaw(id);
    const ladder = status?.climbVolume != null ? { move: 'wall' as const, progress: 1, along: (z * Math.sin(yaw) - x * Math.cos(yaw)) * hz, up: y * hz, way: null } : null;
    return {
      grounded: this.grounded(id) || status?.swimming === true,
      vy: y * hz,
      stance: status?.stance ?? 'stand',
      hands: status?.parkour != null ? { ...status.parkour, way: status.parkourWay ?? null } : ladder,
    };
  }

  /** The way a character faces (radians): one another machine moves, as its object does. */
  private yaw(id: string): number {
    const turned = this.byId.get(id)?.driven === false ? this.host.curr().get(id)?.rotation : undefined;
    if (turned !== undefined) return yawOf(turned);
    const yaw = this.status(id)?.yaw;
    return typeof yaw === 'number' ? yaw : 0;
  }

  /** Whether a controller has a stance (standing: every one). */
  hasStance(id: string, stance: ControllerStance): boolean {
    return this.byId.get(id)?.stances.includes(stance) === true;
  }

  /** A controller's stance as its place in the list of stances (0 standing, 1 crouched, 2 lying down). */
  stance(id: string): number {
    return Math.max(0, (CONTROLLER_STANCES as readonly unknown[]).indexOf(this.status(id)?.stance));
  }

  /** A controller's capsule as tall as it is now, from its lowest to its highest point over its object's position, and whether it stands on something (null: not a controller). */
  capsuleNow(id: string): { readonly bottom: number; readonly top: number; readonly grounded: boolean } | null {
    const c = this.byId.get(id);
    if (c === undefined) return null;
    const full = 2 * (c.capsule.halfHeight + c.capsule.radius);
    const now = this.status(id)?.height;
    const bottom = c.capsule.offset.y - full / 2;
    return { bottom, top: bottom + (typeof now === 'number' ? now : full), grounded: this.grounded(id) };
  }

  /** The collider a controller stands on, or null. */
  groundEntityId(id: string): string | null {
    return this.result(id)?.groundEntityId ?? null;
  }

  /** The object a controller holds on to with its hands, or passes over with them (null: none): it moves with it as with its ground. */
  heldEntityId(id: string): string | null {
    return this.parkour(id)?.object ?? null;
  }

  /** What a controller does with its hands: the ledge, wall or obstacle it holds or passes (null: nothing). */
  parkour(id: string): CharacterParkourState | null {
    return this.status(id)?.parkour ?? null;
  }

  /** A controller's last applied move (per step) and the way it faces (degrees). */
  lastMotion(id: string): { applied?: { x: number; y: number; z?: number }; facing?: number } {
    const c = this.byId.get(id);
    if (c === undefined) return {};
    const state = this.characterState(id);
    return { ...(c.last3D !== undefined ? { applied: c.last3D.applied } : {}), ...(state !== undefined ? { facing: state.facing } : {}) };
  }

  // ---- impulses ---------------------------------------------------------------------------

  /** Add a script's impulse (m/s) for a controller's next controller phase. */
  addImpulse(id: string, v: readonly [number, number, number]): void {
    const c = this.byId.get(id);
    if (c === undefined) return;
    const a = c.impulse ?? [0, 0, 0];
    c.impulse = [a[0] + v[0], a[1] + v[1], a[2] + v[2]];
  }

  /** Replace a controller's waiting impulse (a save's velocity). */
  setImpulse(id: string, v: [number, number, number]): void {
    const c = this.byId.get(id);
    if (c !== undefined) c.impulse = v;
  }

  /** A controller's waiting impulse, or null. */
  impulseOf(id: string): readonly [number, number, number] | null {
    return this.byId.get(id)?.impulse ?? null;
  }

  /** A script has a controller let go of what it holds at its next controller phase. */
  askLetGo(id: string): void {
    const c = this.byId.get(id);
    if (c !== undefined) c.letGo = true;
  }

  /** Whether a script asked a controller to let go. */
  letsGo(id: string): boolean {
    return this.byId.get(id)?.letGo === true;
  }

  /** What scripts asked (impulses, to let go) reached the controllers (or a run starts over): none waits. Returns whether one did. */
  clearImpulses(): boolean {
    let any = false;
    for (const c of this.byId.values()) {
      if (c.impulse !== null || c.letGo) any = true;
      // It catches itself as it brakes.
      if (c.reels > 0) c.reels = Math.max(0, c.reels - (this.host.steering3D(c.id)?.deceleration ?? Infinity) / this.host.hz);
      if (c.impulse !== null) c.reels += Math.hypot(c.impulse[0], c.impulse[2]);
      c.impulse = null;
      c.letGo = false;
    }
    return any;
  }

  // ---- the controller and physics phases ---------------------------------------------------------

  /** A module stages a controller's move (controller phase only; once per controller and step). `held`: its hands hold it, its feet do not. */
  stage(entityId: string, delta: unknown, held = false): void {
    if (this.host.currentPhase() !== 'controller') {
      throw new PhaseViolationError('stageCharacterMove is callable only in the controller phase');
    }
    if (typeof entityId !== 'string' || !this.host.curr().has(entityId)) {
      throw new Error(`unknown character entity ${JSON.stringify(String(entityId))}`);
    }
    if (this.staged3d.has(entityId)) {
      throw new DuplicateMoveError(`entity "${entityId}" already staged a move in this step`);
    }
    if (!isFiniteVec2(delta)) {
      throw new Error('a staged character move must be a finite { x, y }');
    }
    const c = this.byId.get(entityId);
    // z optional: a module written for the plane moves in it.
    const z = (delta as { z?: unknown }).z;
    // A player controller moves with what it stands on (and a mover's push).
    const c3 = c !== undefined ? this.host.carry3D(entityId) : NO_CARRY3;
    // Lifted by what it stands on, its own fall is cancelled — the port poses the
    // movers after the sweep, so a grounded character's small fall would end inside the risen platform.
    // One that holds on with its hands moves down on purpose.
    const ownY = c3[1] > 0 && delta.y < 0 && !held ? 0 : delta.y;
    const moved3 = { x: delta.x + c3[0], y: ownY + c3[1], z: (typeof z === 'number' && Number.isFinite(z) ? z : 0) + c3[2] };
    if (c !== undefined && this.host.suspended?.(entityId) !== true) c.shove = this.meet(c, moved3);
    this.staged3d.set(entityId, moved3);
    this.host.physics3d?.stageCharacterMove(moved3, c?.portId, held);
  }

  /** A character among the loose bodies, then among people and animals: `move` takes what they do to it in this step; the speed they leave it with is answered (null: none). */
  private meet(c: ControllerState, move: PhysicsVec3): Readonly<PhysicsVec3> | null {
    const { x, z } = move;
    const met = this.host.meet?.(move, c.push, c.portId) ?? null;
    c.ride = met?.ride ?? null;
    if (met !== null) {
      move.x += met.move.x;
      // Lifted by the body it stands on, its own fall is cancelled (as on a mover).
      move.y = (met.move.y > 0 && move.y < 0 ? 0 : move.y) + met.move.y;
      move.z += met.move.z;
    }
    const thrown = this.host.bump?.(c.id, move) ?? null;
    [c.keptX, c.keptZ] = [x - move.x, z - move.z];
    const shove = { x: (met?.shove.x ?? 0) + (thrown?.x ?? 0), y: (met?.shove.y ?? 0) + (thrown?.y ?? 0), z: (met?.shove.z ?? 0) + (thrown?.z ?? 0) };
    return shove.x === 0 && shove.y === 0 && shove.z === 0 ? null : shove;
  }

  /** A character controller makes its character's capsule lower, or as tall again where it fits (`StepContext.capsule`). */
  readonly capsules: CapsuleControl = Object.freeze({
    resize: (entityId: string, height: number, probe?: boolean): boolean => {
      if (this.host.currentPhase() !== 'controller') throw new PhaseViolationError('capsule.resize is callable only in the controller phase');
      const c = this.byId.get(entityId);
      const port = this.host.physics3d;
      if (c === undefined || typeof port?.resizeCharacter !== 'function') return false;
      const capsule = capsuleAtHeight(c.capsule, height);
      let done: boolean;
      try {
        done = port.resizeCharacter(capsule.halfHeight, c.portId, probe);
      } catch (e) {
        throw new PhysicsPortFailure('threw', `physics port resizeCharacter() threw: ${messageOf(e)}`);
      }
      if (done && probe !== true) this.host.resized(entityId, capsule);
      return done;
    },
  });

  /** Drop every staged move (a step ended, or the runtime is disposed). */
  clearStaged(): void {
    if (this.staged3d.size > 0) this.staged3d.clear();
  }

  /** The physics phase (runtime, not a module): one validated port step for every controller (none without a port). */
  runPhysics(): void {
    if (this.host.physics3d !== undefined) this.runPhysics3D(this.host.physics3d);
  }

  /**
   * The physics phase — one validated `port.step()`. A
   * character falls under the project's gravity (`gravity_y` along Y, capped
   * at `max_fall_speed`) and rests on what it lands on (its fall speed is
   * zeroed while grounded); a move a module staged in the controller phase
   * replaces the fall. Walking, jumping and turning are the controller's.
   * The full position (x, y and z) is committed to each controller's transform.
   */
  runPhysics3D(port: PhysicsPort3D): void {
    // Cells written this step collide in this step's sweep.
    this.host.flushCollision();
    const curr = this.host.curr();
    const dt = 1 / this.host.hz;
    const plan = this.ids.map((id) => {
      const c = this.byId.get(id)!;
      const t = curr.get(id);
      const previous: PhysicsVec3 = t ? { x: t.position[0], y: t.position[1], z: t.position[2] } : { x: 0, y: 0, z: 0 };
      // Outside the loaded collision: no gravity, no move, no carry; its fall speed and last result wait for the ground.
      // One another machine moves is held as well, where its object is.
      const waits = this.host.suspended?.(id) === true;
      const suspended = waits || !c.driven;
      if (suspended !== c.suspended) {
        port.suspendCharacter?.(suspended, c.portId);
        c.suspended = suspended;
      }
      if (!c.driven && t !== undefined) this.follow(c, previous, port, waits);
      if (suspended) return { c, t, previous, requested: null };
      let requested = this.staged3d.get(id);
      // A controller whose object is not in the game (its scene is not loaded) keeps its body where it is.
      if (requested === undefined && t === undefined && c.portId !== undefined) return { c, t, previous, requested: null };
      if (requested === undefined) {
        const grounded = c.last3D?.grounded === true;
        c.fallSpeed3d = grounded ? 0 : Math.max(this.host.settings.max_fall_speed, c.fallSpeed3d + this.host.settings.gravity_y * dt);
        // Plus the platform it stands on (a mover's or script-driven collider's motion) and a mover's push.
        const c3 = this.host.carry3D(id);
        requested = { x: c3[0], y: c.fallSpeed3d * dt + c3[1], z: c3[2] };
        this.meet(c, requested);
        port.stageCharacterMove(requested, c.portId);
      }
      return { c, t, previous, requested };
    });
    // A world without a character (colliders for queries and movers): nothing falls.
    if (this.ids.length === 0) port.stageCharacterMove({ x: 0, y: 0, z: 0 });
    let raw: unknown;
    this.host.steps?.();
    this.host.countStep();
    try {
      raw = port.step();
    } catch (e) {
      throw new PhysicsPortFailure('threw', `physics port step() threw: ${messageOf(e)}`);
    }
    plan.forEach(({ c, t, previous, requested }) => {
      if (requested === null) return;
      const result = c.portId === undefined ? raw : port.lastResultOf?.(c.id);
      const check = validateCharacterMoveResult3D(result, previous, requested, c.climb3D);
      if (!check.ok) throw new PhysicsPortFailure('result', `physics port returned an invalid result${c.portId === undefined ? '' : ` for "${c.id}"`}: ${check.failure.detail}`);
      c.last3D = check.result;
      c.leans = this.leanOf(c, check.result.requested);
      // A landing (or a head bump) ends the fall; the next step starts from rest.
      if (check.result.grounded || check.result.contacts.head) c.fallSpeed3d = 0;
      if (t) {
        t.position[0] = check.result.position.x;
        t.position[1] = check.result.position.y;
        t.position[2] = check.result.position.z;
      }
      // What ran into it goes on moving it: its controller takes that speed in the next step, as an impulse, and brings it to rest.
      if (c.shove !== null) this.addImpulse(c.id, [c.shove.x, c.shove.y, c.shove.z]);
      c.shove = null;
    });
    this.clearStaged();
    this.host.stepped?.();
  }

  /** What a character walks against, of what another machine moves (null: nothing); `move`: what it asked for in the step (m). */
  private leanOf(c: ControllerState, move: Readonly<PhysicsVec3>): CharacterLean | null {
    if (this.host.bodyAhead === undefined) return null;
    const { hz } = this.host;
    const by = this.ride(c.id);
    // Held up by the body its controller asks for less and less: where its input takes it counts, not what carries it.
    const [x, z] = this.host.steering3D(c.id)?.wish ?? [(move.x - by[0]) * hz, (move.z - by[2]) * hz];
    const speed = Math.hypot(x, z);
    const on = speed < LEAN_SPEED ? null : this.host.bodyAhead(c.id, (x / speed) * LEAN_REACH, (z / speed) * LEAN_REACH, c.last3D?.groundEntityId ?? null);
    return on === null ? null : { on, x: shorter(x + by[0] * hz), z: shorter(z + by[2] * hz) };
  }

  /** What a character another machine moves does to the loose bodies here: it stands on them, runs into them and leans on them as if it moved here. */
  private pushes(c: ControllerState, moved: Readonly<PhysicsVec3>): void {
    const { hz } = this.host;
    // No faster than its legs: where the news of it was late, or put it somewhere else, it did not run there.
    const slowed = ({ x, y, z }: Readonly<PhysicsVec3>): PhysicsVec3 => {
      const k = Math.min(1, c.push.speed / Math.max(1e-9, Math.hypot(x, z) * hz));
      return { x: x * k, y: Math.max(y, this.host.settings.max_fall_speed / hz), z: z * k };
    };
    const lean = c.told?.leans ?? null;
    const shove = this.host.meet?.(slowed(lean === null ? moved : { x: lean.x / hz, y: moved.y, z: lean.z / hz }), c.push, c.portId, { ...c.last3D!, applied: slowed(moved), leans: lean === null ? 0 : LEAN_REACH })?.shove;
    if (shove !== undefined && (shove.x !== 0 || shove.y !== 0 || shove.z !== 0)) this.host.thrown?.(c.id, [shove.x, shove.y, shove.z]);
  }

  /** A character another machine moves goes where its object was put; how far it came reads as its move (people and things it runs into feel it). `waits`: the ground there is not loaded yet. */
  private follow(c: ControllerState, to: PhysicsVec3, port: PhysicsPort3D, waits: boolean): void {
    const from = c.led ?? to;
    const moved = { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z };
    if (c.led === null || moved.x !== 0 || moved.y !== 0 || moved.z !== 0) port.leadCharacter?.(to, c.portId);
    c.led = to;
    const { told } = c;
    const grounded = told?.grounded ?? Math.abs(moved.y) * this.host.hz < LED_STANDS_BELOW;
    c.last3D = { requested: moved, applied: moved, position: to, grounded, supportNormal: UP, contacts: grounded ? ON_THE_GROUND : NO_CONTACTS, snapped: false, ...(told?.ground != null ? { groundEntityId: told.ground } : {}) };
    const stands = 2 * (c.capsule.halfHeight + c.capsule.radius);
    if (told !== null && Math.abs(told.height - (c.ledHeight ?? stands)) > 1e-3) this.fit(c, Math.abs(told.height - stands) > 1e-3 ? told.height : null);
    if (!waits) this.pushes(c, moved);
  }

  /**
   * A player controller whose jump is pressed with down held while it
   * stands on a one-way platform drops through it (its jump reads as
   * released this step: `release`). Down is its climb
   * action's (else the `navigate` action's) y below −0.5. `frameOf`: the
   * frame with its player's input (null: it is not moved here).
   */
  dropThrough(frameOf: (id: string) => ActionFrame | null, release: (id: string, action: string) => void, isOneWay: (entityId: string | null) => boolean, steps: number): void {
    for (const id of this.ids) {
      const a = this.byId.get(id)!.actions;
      const action = frameOf(id);
      if (action === null || actionPhase(action, a.jump) !== 'pressed' || (action.actions?.[a.climb ?? 'navigate']?.y ?? 0) >= -0.5) continue;
      if (!isOneWay(this.groundEntityId(id))) continue;
      this.host.physics3d?.dropThrough?.(steps, this.portId(id));
      release(id, a.jump);
    }
  }

  // ---- placement -------------------------------------------------------------------------

  /** Put a controller at an origin (the port's clearance rules), from rest. */
  place3D(id: string, x: number, y: number, z: number): void {
    const port = this.host.physics3d;
    const c = this.byId.get(id);
    if (port === undefined || c === undefined) return;
    if (typeof port.placeCharacter !== 'function') throw new PhysicsPortFailure('threw', 'the physics port cannot place the character');
    // A character on a plane is placed on it (the port does the same).
    if (c.plane?.axis === 'x') x = c.plane.origin;
    else if (c.plane?.axis === 'z') z = c.plane.origin;
    try {
      port.placeCharacter({ x, y, z }, c.portId);
    } catch (e) {
      throw new PhysicsPortFailure('threw', `physics port placeCharacter() threw: ${messageOf(e)}`);
    }
    this.host.placed(id);
    const t = this.host.curr().get(id);
    if (t !== undefined) {
      t.position[0] = x;
      t.position[1] = y;
      t.position[2] = z;
    }
    c.last3D = undefined;
    c.fallSpeed3d = 0;
  }

  /**
   * The start of a run, the first and every restarted one alike: every
   * controller whose object is in the game starts where its transform now
   * says (a restart restored the authored one), from rest, holding nothing of
   * the last run (its last result, fall speed, impulse or staged move), in a
   * physics world rebuilt from the colliders it holds with the bodies there.
   * A world's query structures keep the history of what was added and moved
   * in it, and that history decides ties in a sweep (a body on the seam of
   * two block chunks went another way in the first run than after a
   * restart). A port without a rebuild places each body. Throws a port failure.
   */
  startRun(): void {
    this.clearImpulses();
    this.clearStaged();
    this.early.clear();
    for (const c of this.byId.values()) c.reels = 0;
    const curr = this.host.curr();
    const port = this.host.physics3d;
    const rebuild = typeof port?.restartWorld === 'function';
    const origins: { characterId?: string; position: { x: number; y: number; z: number } }[] = [];
    for (const id of this.ids) {
      const c = this.byId.get(id)!;
      c.last3D = undefined;
      c.fallSpeed3d = 0;
      c.shove = null;
      c.ride = null;
      c.led = null;
      c.told = null;
      c.ledHeight = null;
      c.leans = null;
      // It starts standing (the rebuilt world makes its capsule so).
      this.host.resized(id, c.capsule);
      const t = curr.get(id);
      if (t === undefined) continue;
      // A character on a plane starts on it.
      if (port !== undefined) this.snapToPlane(id);
      const [x, y, z] = [t.position[0], t.position[1], t.position[2]];
      if (!rebuild) {
        this.place3D(id, x, y, z);
        continue;
      }
      // The rebuilt world makes the body there: placing it first would only move it in the old world.
      origins.push({ ...(c.portId !== undefined ? { characterId: c.portId } : {}), position: { x, y, z } });
      this.host.placed(id);
    }
    if (!rebuild) return;
    try {
      port!.restartWorld!(origins);
    } catch (e) {
      throw new PhysicsPortFailure('threw', `physics port restartWorld() threw: ${messageOf(e)}`);
    }
  }

  /**
   * A timeline moves a controller: its body goes with it, from rest.
   * Returns where it went (on its plane, if it has one), or null when it is
   * no controller (or the game has no physics).
   */
  moveWithTimeline3D(id: string, position: readonly number[]): [number, number, number] | null {
    const port = this.host.physics3d;
    const c = this.byId.get(id);
    if (port === undefined || c === undefined || typeof port.placeCharacter !== 'function') return null;
    const at: [number, number, number] = [position[0]!, position[1]!, position[2]!];
    if (c.plane !== null) at[c.plane.axis === 'x' ? 0 : 2] = c.plane.origin;
    port.placeCharacter({ x: at[0], y: at[1], z: at[2] }, c.portId);
    c.last3D = undefined;
    c.fallSpeed3d = 0;
    return at;
  }

  // ---- reads -----------------------------------------------------------------------------

  /** `ctx.physics.characterState` — a controller after the last step (undefined before it, or for another object). */
  characterState(id: string): CharacterState3D | undefined {
    const c = this.byId.get(id);
    const r = c?.last3D;
    if (this.host.physics3d === undefined || r === undefined) return undefined;
    const status = this.status(id);
    const hz = this.host.hz;
    return Object.freeze({
      position: Object.freeze({ x: r.position.x, y: r.position.y, z: r.position.z }),
      velocity: Object.freeze({ x: r.applied.x * hz, y: r.applied.y * hz, z: r.applied.z * hz }),
      grounded: r.grounded && status?.parkour == null,
      contacts: Object.freeze({ ...r.contacts }),
      supportNormal: Object.freeze({ x: r.supportNormal.x, y: r.supportNormal.y, z: r.supportNormal.z }),
      groundEntityId: r.groundEntityId ?? null,
      enabled: status?.enabled !== false,
      climbing: status?.climbing === true,
      swimming: status?.swimming === true,
      stance: typeof status?.stance === 'string' ? (status.stance as ControllerStance) : 'stand',
      height: typeof status?.height === 'number' ? status.height : 2 * (c!.capsule.halfHeight + c!.capsule.radius),
      facing: (this.yaw(id) * 180) / Math.PI,
      parkour: status?.parkour != null ? Object.freeze({ ...status.parkour }) : null,
    });
  }
}

const UP: PhysicsVec3 = Object.freeze({ x: 0, y: 1, z: 0 });
const NO_CONTACTS = Object.freeze({ ground: false, wall: false, head: false, steepSlope: false });
const ON_THE_GROUND = Object.freeze({ ...NO_CONTACTS, ground: true });
/** One another machine moves stands on something while it goes up or down slower than this (m/s), until that machine says so itself. */
const LED_STANDS_BELOW = 0.5;
const NO_CARRY3: readonly [number, number, number] = Object.freeze([0, 0, 0]) as unknown as readonly [number, number, number];

function isFiniteVec2(v: unknown): v is Vec2 {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && typeof (v as Vec2).x === 'number' && typeof (v as Vec2).y === 'number' && Number.isFinite((v as Vec2).x) && Number.isFinite((v as Vec2).y);
}

function messageOf(e: unknown): string {
  if (typeof e === 'object' && e !== null && typeof (e as { message?: unknown }).message === 'string' && (e as { message: string }).message !== '') return clipMessage((e as { message: string }).message);
  return clipMessage(String(e));
}
