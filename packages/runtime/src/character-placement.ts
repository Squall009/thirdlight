/**
 * Where the player character is put, and when: a respawn, a scene
 * transition's (or the scene list's) arrival at a spawn, a loaded save's
 * placement once its scenes are in, a script's `character_place`, and the
 * way the character faces as it is placed (a spawn's yaw, a placement's
 * facing, a save's facing).
 *
 * Each placement waits for its moment and is applied at one point of the
 * step, so every host (the page, the simulation worker, a replay) places the
 * character at the same step: arrivals and a save's placement at the step
 * boundary once their scenes are loaded; a respawn in the next intent phase
 * (a script placing the character that step wins). The physics port calls stay in the runtime (they fail-stop
 * the run); this module decides what is placed where.
 */
import { controllerCapsuleOf, controllerCapsuleOffsetZ, type EntityV3 } from '@thirdlight/project-model';

import type { SavedCharacter, WorldSave } from './project-saves';
import type { MutableControllerChannels } from './mutable-intents';
import type { TransformState } from './types-simulation';

/** The largest impulse component a script may give the character (m/s; a safety limit, far above a jump). */
export const CHARACTER_IMPULSE_MAX = 100;

/**
 * How far over a place its character starts (metres): a capsule whose lowest point is on a slope is inside the slope
 * (by about this much at 40 degrees with a 0.35 m radius). It settles onto the ground in the first steps.
 */
const STANDING_CLEARANCE_M = 0.1;

/** A place a character stands at: the point under its feet (world metres) and the way it faces (degrees about +Y; absent: as it is). */
export interface StandingPlace {
  readonly position: readonly [number, number, number];
  readonly yaw?: number;
}

/**
 * Where an arrival puts the character: at a player spawn, which respawns use from then on, or standing at a place (a
 * test start's; with a spawn, respawns still use that).
 */
export interface ArrivalTarget {
  readonly spawnId?: string;
  readonly place?: StandingPlace;
}

type Vec3 = [number, number, number];

/** What placement reads from and asks of the runtime. */
export interface CharacterPlacementHost {
  /** The player character this placement moves (a controller's entity), if the game has one. */
  controllerId(): string | undefined;
  /** An object's transform this step (written in place). */
  transform(id: string): TransformState | undefined;
  /** An object's document (a spawn's yaw is read from it). */
  entityDocument(id: string): EntityV3 | undefined;
  sceneLoading(sceneId: string): boolean;
  /** The spawn respawns use from now on. */
  setActiveSpawn(spawnId: string): void;
  /** An arrival whose spawn is not there (the character stays). */
  arrivalMissed(message: string): void;
  /** Whether an object is kept loaded across scene unloads. */
  isKept(id: string): boolean;
  /** The spawn of the shell's scene list entry for a scene, if it has one. */
  listedSpawnOf(sceneId: string): string | undefined;
  /** Where this character goes when everybody is sent to one place (several players stand beside each other; absent: at it). */
  spread?(place: Vec3): Vec3;
  /** Put the character at an origin from rest (throws a port failure). */
  place3D(x: number, y: number, z: number): void;
  /** The character's intent channels of this step (a placement is its `characterPlace`). */
  intents(): MutableControllerChannels;
  /** The intent view changed. */
  intentsChanged(): void;
  /** Replace the impulse waiting for the character's next controller phase (a save's velocity). */
  setImpulse(v: Vec3): void;
  /** The character's last applied move (per step) and the way it faces (degrees). */
  lastMotion(): { applied?: { x: number; y: number; z?: number }; facing?: number };
  /** Steps per second. */
  hz(): number;
}

export class CharacterPlacement {
  /** A respawn (or a restart's placement) waiting for the next intent phase: where the character goes. */
  private respawn: Vec3 | null = null;
  /** The yaw (radians) the character faces on its next placement (a spawn's yaw). */
  private pendingYaw: number | null = null;
  /** This step's yaw for the controller (null: none was set). */
  private stepYaw: number | null = null;
  /** It was put somewhere else this step. */
  private placedNow = false;
  /** The facing (radians about +Y) a script's character_place of this step asked for. */
  private placeYaw: number | null = null;
  /** An arrival (a scene transition's, a start's) waiting for its scene (then the character moves there). */
  private arrival: { to: ArrivalTarget; waitFor: string } | null = null;
  /** A loaded save's character placement, once the scenes it waits for are in. */
  private restore: { position: readonly [number, number, number]; velocity: readonly [number, number, number]; facing?: number; waitFor: readonly string[] } | null = null;

  constructor(private readonly host: CharacterPlacementHost) {}

  /** The yaw this step's placement turned the character to (for the controller), or null. */
  get stepFacing(): number | null {
    return this.stepYaw;
  }

  /** A respawn at a target (`ctx.lifecycle.respawn`, the respawn intent), facing a yaw (radians; absent: as it is). */
  requestRespawn(target: Vec3, yaw?: number): void {
    this.respawn = target;
    this.pendingYaw = yaw ?? null;
  }

  /** Where the character is about to be put and the yaw it gets there (radians; null: as it is); null: it stays where it is. */
  get going(): { readonly position: Readonly<Vec3>; readonly yaw: number | null } | null {
    return this.respawn === null ? null : { position: this.respawn, yaw: this.pendingYaw };
  }

  /** A script's `character_place` asked for a facing (degrees; undefined: it keeps its way). */
  placeFacing(degrees: number | undefined): void {
    this.placeYaw = degrees !== undefined ? (degrees * Math.PI) / 180 : null;
  }

  /** The character arrives at a spawn or a place once a scene is loaded. */
  arriveAt(to: ArrivalTarget, waitFor: string): void {
    this.arrival = { to, waitFor };
  }

  /** A pending arrival at one of these (unloaded) spawns is dropped (one at a place needs no spawn). */
  dropArrivalAt(ids: ReadonlySet<string>): void {
    const to = this.arrival?.to;
    if (to?.spawnId !== undefined && to.place === undefined && ids.has(to.spawnId)) this.arrival = null;
  }

  /**
   * A kept player arrives at a listed scene's spawn (`shell.scenes[].spawn`)
   * when that scene loads, however it was loaded — unless the load already
   * names an arrival (a transition, the scene list) or a save is placing it.
   */
  arriveAtListedSpawn(sceneId: string): void {
    const player = this.host.controllerId();
    if (player === undefined || !this.host.isKept(player) || this.arrival !== null || this.restore !== null) return;
    const spawn = this.host.listedSpawnOf(sceneId);
    if (spawn !== undefined) this.arrival = { to: { spawnId: spawn }, waitFor: sceneId };
  }

  /**
   * A run restart: nothing asked of the placement in the last run outlives it
   * (a respawn or an arrival still waiting, a save's placement, a spawn's or
   * a script's facing); the runtime puts the character where it started.
   */
  restartRun(): void {
    this.respawn = null;
    this.arrival = null;
    this.restore = null;
    this.pendingYaw = null;
    this.stepYaw = null;
    this.placedNow = false;
    this.placeYaw = null;
  }

  /** The start set is restored: arrivals, a save's placement and a spawn facing do not outlive the run. */
  startSetRestored(): void {
    this.arrival = null;
    this.restore = null;
    this.pendingYaw = null;
  }

  /** A new step: no yaw for the controller yet, nothing placed. */
  beginStep(): void {
    this.stepYaw = null;
    this.placedNow = false;
  }

  /**
   * What happened to the character this step besides its own moves (a view
   * through its eyes goes along): the yaw it was turned to (radians; null: it
   * was not) and whether it was put somewhere else; null: neither.
   */
  get moved(): { readonly yaw: number | null; readonly placed: boolean } | null {
    return this.stepYaw === null && !this.placedNow ? null : { yaw: this.stepYaw, placed: this.placedNow };
  }

  /**
   * At a step boundary: a scene transition's arrival once its scene is
   * loaded, then a loaded save's placement once its scenes are (each placed
   * as a respawn, in the next intent phase).
   */
  atBoundary(): void {
    if (this.arrival !== null) this.runArrival();
    if (this.restore !== null) this.runRestore();
  }

  /** A step without an intent phase places a respawn now (throws a port failure). */
  respawn3DNow(): void {
    if (this.respawn === null) return;
    const [x, y, z] = this.respawn;
    this.respawn = null;
    this.host.place3D(x, y, z);
    this.placedNow = true;
    // A spawn's yaw turns the character as it is placed.
    if (this.pendingYaw !== null) {
      this.stepYaw = this.pendingYaw;
      this.face3D(this.pendingYaw);
    }
    this.pendingYaw = null;
  }

  /**
   * After the intent phase, before the controller runs: a respawn places
   * the character unless a script placed it this step; a script's
   * `character_place` takes effect (turned to its facing, as a spawn's yaw).
   * Throws a port failure.
   */
  afterIntentPhase(): void {
    const intents = this.host.intents();
    if (this.respawn !== null) {
      if (intents.characterPlace === null) {
        const [x, y, z] = this.respawn;
        intents.characterPlace = { x, y, z };
        this.host.intentsChanged();
        if (this.pendingYaw !== null) {
          this.stepYaw = this.pendingYaw;
          this.face3D(this.pendingYaw);
        }
      }
      this.respawn = null;
      this.pendingYaw = null;
    }
    if (intents.characterPlace !== null) {
      if (this.placeYaw !== null) {
        this.stepYaw = this.placeYaw;
        this.face3D(this.placeYaw);
        this.host.intentsChanged();
      }
      const place = intents.characterPlace;
      this.host.place3D(place.x, place.y, place.z);
      this.placedNow = true;
    }
    this.placeYaw = null;
  }

  /**
   * Turn the character to a yaw (radians about +Y) without placing it — its
   * transform now and its controller this step (as a placement's facing).
   */
  turn(yaw: number): void {
    this.stepYaw = yaw;
    this.face3D(yaw);
    this.host.intentsChanged();
  }

  /** Where the character is in a save: its position, velocity (m/s) and the way it faces (degrees). */
  captureCharacter(): SavedCharacter | null {
    const id = this.host.controllerId();
    const t = id !== undefined ? this.host.transform(id) : undefined;
    if (t === undefined) return null;
    const { applied: r, facing } = this.host.lastMotion();
    const hz = this.host.hz();
    const v = (n: number | undefined): number => {
      const x = (n ?? 0) * hz;
      return Number.isFinite(x) ? Math.max(-CHARACTER_IMPULSE_MAX, Math.min(CHARACTER_IMPULSE_MAX, x)) : 0;
    };
    return { position: [t.position[0], t.position[1], t.position[2]], velocity: [v(r?.x), v(r?.y), v(r?.z)], ...(facing !== undefined && Number.isFinite(facing) ? { facing: normalizedDegrees(facing) } : {}) };
  }

  /** A loaded save: the character goes where it was (`c`; null: it stays) once the saved scenes are in (`atBoundary`); no arrival is left waiting. */
  restoreFrom(world: WorldSave, c: SavedCharacter | null): void {
    this.arrival = null;
    this.restore = c === null || this.host.controllerId() === undefined ? null : { position: c.position, velocity: c.velocity, ...(c.facing !== undefined ? { facing: c.facing } : {}), waitFor: [...world.scenes] };
  }

  /** Whether a save's placement is waiting. */
  get restoring(): boolean {
    return this.restore !== null;
  }

  /** Where the character was to be put in this step and the yaw it gets there (radians; null: as it is); null: nowhere. Nothing of it is left: another machine does it. */
  takeGoing(): { readonly position: Readonly<Vec3>; readonly yaw: number | null } | null {
    const intents = this.host.intents();
    const place = intents.characterPlace;
    const to = place !== null ? { position: [place.x, place.y, place.z] as const, yaw: this.placeYaw } : this.going;
    if (place !== null) {
      intents.characterPlace = null;
      this.host.intentsChanged();
    }
    this.respawn = null;
    this.pendingYaw = null;
    this.placeYaw = null;
    return to;
  }

  /** Turn the character to a yaw (radians about +Y) — its transform now, its controller with the placement. */
  private face3D(yaw: number): void {
    const id = this.host.controllerId();
    const t = id !== undefined ? this.host.transform(id) : undefined;
    if (t === undefined) return;
    t.rotation[0] = 0;
    t.rotation[1] = Math.sin(yaw / 2);
    t.rotation[2] = 0;
    t.rotation[3] = Math.cos(yaw / 2);
  }

  /** The arrival of a scene transition or a start, once its scene is loaded. */
  private runArrival(): void {
    const a = this.arrival;
    if (a === null || this.host.sceneLoading(a.waitFor)) return;
    this.arrival = null;
    const { spawnId, place } = a.to;
    const spawn = spawnId !== undefined ? this.spawnOf(spawnId) : null;
    if (spawn === null && place === undefined) {
      this.host.arrivalMissed(`scene transition spawn "${spawnId}" is not loaded; the character stays`);
      return;
    }
    // The spawn becomes the one respawns use (ctx.lifecycle).
    if (spawn !== null) this.host.setActiveSpawn(spawnId!);
    const to = place !== undefined ? this.originOver(place.position) : spawn!.position;
    this.respawn = this.host.spread?.(to) ?? to;
    const yaw = place !== undefined ? place.yaw : spawn!.yaw;
    this.pendingYaw = yaw !== undefined ? (yaw * Math.PI) / 180 : null;
  }

  /** The way a loaded player spawn has a character face (radians about +Y; undefined: as it is). */
  spawnYaw(id: string): number | undefined {
    const yaw = this.spawnOf(id)?.yaw;
    return yaw === undefined ? undefined : (yaw * Math.PI) / 180;
  }

  /** A loaded player spawn's position and the way it faces (degrees; undefined: any); null: it is not loaded. */
  private spawnOf(id: string): { position: Vec3; yaw: number | undefined } | null {
    const t = this.host.transform(id);
    const marker = (this.host.entityDocument(id)?.components as { playerSpawn?: { yaw?: unknown } } | undefined)?.playerSpawn;
    if (t === undefined || marker === undefined) return null;
    return { position: [t.position[0], t.position[1], t.position[2]], yaw: typeof marker.yaw === 'number' && Number.isFinite(marker.yaw) ? marker.yaw : undefined };
  }

  /** The character's origin when its capsule stands just over a point. */
  private originOver(p: readonly [number, number, number]): Vec3 {
    const id = this.host.controllerId();
    const controller = id !== undefined ? this.host.entityDocument(id)?.components.controller : undefined;
    const capsule = controllerCapsuleOf(controller);
    return [p[0] - capsule.offset[0], p[1] + capsule.height / 2 - capsule.offset[1] + STANDING_CLEARANCE_M, p[2] - controllerCapsuleOffsetZ(controller)];
  }

  /** A loaded save's placement once no scene it waits for is loading. */
  private runRestore(): void {
    const r = this.restore;
    if (r === null || r.waitFor.some((sceneId) => this.host.sceneLoading(sceneId))) return;
    this.restore = null;
    this.respawn = [r.position[0], r.position[1], r.position[2]];
    // A saved facing turns the character as it is placed (an older save keeps it as it is).
    this.pendingYaw = r.facing !== undefined ? (r.facing * Math.PI) / 180 : null;
    const [vx, vy, vz] = r.velocity;
    if (vx !== 0 || vy !== 0 || vz !== 0) this.host.setImpulse([vx, vy, vz]);
  }
}

/** The machines of an online game, as the placements know them: some characters are another one's to put. */
export interface PlacementElsewhere {
  /** The objects another machine decides. */
  readonly away: ReadonlySet<string>;
  /** This is a player's machine: the server says where everybody arrives. */
  readonly guest: boolean;
  /** A character another machine decides goes somewhere (a yaw in radians; absent: as it is): it is told, or left to it. */
  placedElsewhere(id: string, position: readonly [number, number, number], yaw?: number): boolean;
  /** Something here throws a character another machine decides (m/s): that machine is told. */
  thrownElsewhere(id: string, velocity: readonly [number, number, number]): void;
}

/** Degrees in [-180, 180) (a facing as a save keeps it). */
function normalizedDegrees(d: number): number {
  const x = ((((d + 180) % 360) + 360) % 360) - 180;
  return Object.is(x, -0) ? 0 : x;
}

const NONE: readonly string[] = Object.freeze([]);

/**
 * Every player controller's placement — one `CharacterPlacement` each, in
 * controller order. A respawn or a script's placement
 * names its controller; a scene transition's arrival, a listed scene's spawn
 * (each kept controller) and a run restart place them all; a save keeps the
 * first (the one a call that names none means) under `character` and the
 * others under `characters`, but for the players' copies of the character
 * prefab, which are in no save. A controller
 * that arrives while a loaded save waits for its scenes is placed by it too.
 */
export class ControllerPlacements {
  private readonly list: { readonly id: string; readonly placement: CharacterPlacement }[];
  /** A loaded save while a scene it waits for is still loading (a player arriving with one is placed by it). */
  private waitingSave: WorldSave | null = null;
  /** The controllers the loaded save says nothing of: until its places take effect, and in the boundary they did. */
  private unsaved: string[] = [];
  private leftNow: readonly string[] = NONE;
  /** A start's place while the game has no player (one of its scenes or scripts brings it): the first that comes starts there. */
  private waitingStart: { to: ArrivalTarget; waitFor: string } | null = null;

  constructor(
    ids: readonly string[],
    private readonly make: (id: string) => CharacterPlacement,
    private readonly sceneLoading: (sceneId: string) => boolean,
    /** The controller a call that names none means, which ones are a player's copy of the character prefab, and who puts those another machine decides (null: there are none). */
    private readonly players: { first(): string | undefined; isCopy(id: string): boolean; elsewhere(): PlacementElsewhere | null },
  ) {
    this.list = ids.map((id) => ({ id, placement: make(id) }));
  }

  /** A player controller that arrived while the game runs. */
  add(id: string): void {
    const placement = this.make(id);
    this.list.push({ id, placement });
    if (this.waitingSave !== null) this.restoreOne(this.waitingSave, id, placement);
    if (this.waitingStart !== null) placement.arriveAt(this.waitingStart.to, this.waitingStart.waitFor);
    this.waitingStart = null;
  }

  /** What was to put a character another machine decides goes to that machine. */
  private handOver(): void {
    const elsewhere = this.players.elsewhere();
    if (elsewhere === null || elsewhere.away.size === 0) return;
    for (const { id, placement } of this.list) {
      const to = elsewhere.away.has(id) ? placement.takeGoing() : null;
      if (to !== null) elsewhere.placedElsewhere(id, to.position, to.yaw ?? undefined);
    }
  }

  /** A controller that left the game for good. */
  remove(id: string): void {
    const i = this.list.findIndex((x) => x.id === id);
    if (i >= 0) this.list.splice(i, 1);
  }

  /** A controller's character in a save: the first's is `character`, the others' are under `characters`. */
  private savedOf(world: WorldSave, id: string): SavedCharacter | null {
    return (id === this.players.first() ? world.character : null) ?? world.characters?.[id] ?? null;
  }

  private restoreOne(world: WorldSave, id: string, placement: CharacterPlacement): void {
    const saved = this.savedOf(world, id);
    if (saved === null) this.unsaved.push(id);
    placement.restoreFrom(world, saved);
  }

  /** In the boundary a loaded save's places took effect: the controllers it says nothing of (none at any other). */
  get leftBySave(): readonly string[] {
    return this.leftNow;
  }

  /** A controller's placement (undefined: not a controller). */
  of(id: string): CharacterPlacement | undefined {
    return this.list.find((x) => x.id === id)?.placement;
  }

  /** Whether a save's placement is waiting for any controller. */
  get restoring(): boolean {
    return this.list.some((x) => x.placement.restoring);
  }

  /** At a step boundary, every controller's waiting arrival and save placement. */
  atBoundary(): void {
    for (const x of this.list) x.placement.atBoundary();
    this.handOver();
    this.leftNow = NONE;
    if (this.waitingSave === null || this.waitingSave.scenes.some((sceneId) => this.sceneLoading(sceneId))) return;
    this.waitingSave = null;
    this.leftNow = this.unsaved;
    this.unsaved = [];
  }

  beginStep(): void {
    for (const x of this.list) x.placement.beginStep();
  }

  /** After the intent phase: each controller's respawn or script placement (throws a port failure). */
  afterIntentPhase(): void {
    this.handOver();
    for (const x of this.list) x.placement.afterIntentPhase();
  }

  /** A step without an intent phase places each waiting respawn now (throws a port failure). */
  respawn3DNow(): void {
    for (const x of this.list) x.placement.respawn3DNow();
  }

  restartRun(): void {
    this.waitingSave = null;
    this.waitingStart = null;
    for (const x of this.list) x.placement.restartRun();
  }

  startSetRestored(): void {
    this.waitingSave = null;
    for (const x of this.list) x.placement.startSetRestored();
  }

  dropArrivalAt(ids: ReadonlySet<string>): void {
    for (const x of this.list) x.placement.dropArrivalAt(ids);
  }

  /** Every controller arrives at a spawn once a scene is loaded (a transition, the scene list). */
  arriveAt(spawnId: string, waitFor: string): void {
    if (this.players.elsewhere()?.guest === true) return;
    for (const x of this.list) x.placement.arriveAt({ spawnId }, waitFor);
  }

  /** A test start: every controller begins at a spawn or a place once a scene is loaded; with none in the game yet, the first that comes starts at the place. */
  startAt(to: ArrivalTarget, waitFor: string): void {
    if (this.list.length === 0 && to.place !== undefined) this.waitingStart = { to, waitFor };
    for (const x of this.list) x.placement.arriveAt(to, waitFor);
  }

  /** Every kept controller arrives at a listed scene's spawn when it loads. */
  arriveAtListedSpawn(sceneId: string): void {
    if (this.players.elsewhere()?.guest === true) return;
    for (const x of this.list) x.placement.arriveAtListedSpawn(sceneId);
  }

  /** A loaded save: the first controller from `character`, the others from `characters` (absent: they stay). */
  restoreFrom(world: WorldSave): void {
    this.waitingSave = world;
    this.unsaved = [];
    for (const x of this.list) this.restoreOne(world, x.id, x.placement);
  }

  /** The controllers in a save: the first as `character`, the others as `characters` (absent with one). */
  capture(): Pick<WorldSave, 'character' | 'characters'> {
    const firstId = this.players.first();
    const first = firstId !== undefined ? (this.of(firstId)?.captureCharacter() ?? null) : null;
    const more: Record<string, SavedCharacter> = {};
    for (const { id, placement } of this.list) {
      const c = id !== firstId && !this.players.isCopy(id) ? placement.captureCharacter() : null;
      if (c !== null) more[id] = c;
    }
    return Object.keys(more).length > 0 ? { character: first, characters: more } : { character: first };
  }
}
