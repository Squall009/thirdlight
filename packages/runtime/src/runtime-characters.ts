/**
 * The physics bridge: the colliders in the physics world, the player
 * controllers and their placements (respawns, arrivals, a save's placement,
 * scripts' placements and walks), the physics queries scripts make, the
 * active player spawn and `ctx.lifecycle`.
 *
 * Bodies over streamed ground that is not loaded are suspended here
 * (`body-suspension.ts`): one rule for the characters, patrols and gravity
 * bodies.
 *
 * Placements go through the port here, where a port failure fail-stops the
 * run.
 */
import { bumpRangeOf, type EntityV3 } from '@thirdlight/project-model';
import { threadProfiler } from '@thirdlight/shared';

import type { AudioMixer } from './audio-mixer';
import type { GameplayBlocks } from './blocks';
import { bodyControlOf } from './body-control';
import { BodySuspension } from './body-suspension';
import { CharacterDirector } from './character-director';
import type { Character3DStatus, Steering } from './character-moves';
import { CharacterBodySystem } from './character-bodies';
import { CHARACTER_IMPULSE_MAX, CharacterPlacement, ControllerPlacements, type PlacementElsewhere } from './character-placement';
import { ColliderSystem } from './collider-system';
import type { EntityAccess } from './entity-access';
import { clipMessage } from './errors';
import { phaseScopedState } from './guard';
import { ImpactSounds } from './impact-sounds';
import type { KeptObjects } from './kept';
import { LooseBodySystem } from './loose-bodies';
import { NavSystem } from './nav-system';
import { NearPlayers } from './near-players';
import { PhysicsQueries } from './physics-queries';
import { PlaneLocks } from './plane-locks';
import { PhysicsPortFailure, PlayerControllers } from './player-controllers';
import type { Vec2 } from './ports';
import type { NetObjects } from './net-objects';
import type { RuntimeSplines } from './splines';
import type { RuntimeFaults } from './runtime-faults';
import type { RuntimeInput } from './runtime-input';
import type { RuntimePhases } from './runtime-phases';
import type { RuntimePlayers } from './runtime-players';
import type { RuntimeScenes } from './runtime-scenes';
import type { RuntimeSim } from './runtime-sim';
import { LIFECYCLE_RESTART_DEPRECATED } from './scene-control';
import type { LiveTagIndex } from './scene-set';
import type { Going } from './motion-path';
import type { BehaviorBody, BehaviorLifecycle, ModuleResetContext } from './types';
import type { ImpactEventRecord } from './types-behavior';
import type { RuntimeViews } from './views';
import type { RuntimeVoxels } from './voxel-worlds';
import { SensesSystem } from './senses';
import { Sight } from './sight';
import { STEP_SPAN } from './step-spans';
import { WalkerSystem } from './walkers';

const NOBODY: ReadonlySet<string> = new Set();

/** The parts the physics bridge reaches (read when used: some are made after it). */
export interface CharacterHost {
  readonly blocks: GameplayBlocks | null;
  readonly audio: Pick<AudioMixer, 'play'>;
  readonly splines: RuntimeSplines;
  readonly views: RuntimeViews;
  readonly kept: KeptObjects;
  readonly scenes: RuntimeScenes;
  readonly phases: RuntimePhases;
  readonly entityAccess: EntityAccess;
  readonly netObjects: Pick<NetObjects, 'follows'>;
  readonly input: RuntimeInput;
  readonly queryTags: LiveTagIndex | null;
  /** A run restart at the next step boundary (`ctx.lifecycle.restart`). */
  requestRestart(): void;
  /** Where the active camera's yaw comes from, if not the camera brain (null: the brain's view). */
  yawSource(): (() => number | undefined) | null;
  /** Who plays and what each drives: several players sent to one place stand beside each other, and which characters are copies made for them. */
  readonly players: Pick<RuntimePlayers, 'view' | 'spread' | 'isCopy' | 'sight'>;
  /** Who puts the characters that another machine of an online game decides (null: all are this machine's). */
  readonly online: PlacementElsewhere | null;
  /** The scenes' voxel worlds (their collision streams like the terrains'). */
  readonly voxels: Pick<RuntimeVoxels, 'ground' | 'api' | 'floating'>;
}

export class RuntimeCharacters {
  /** The colliders in the physics world: placed where their objects are, and those that follow a moving object. */
  readonly colliders: ColliderSystem;
  /** Where the players and the views are: round them people and things do something to each other. */
  readonly nearby: NearPlayers;
  /** The objects physics moves (crates, barrels, balls). */
  readonly bodies: LooseBodySystem;
  /** The people and animals that can be bumped into. */
  readonly people: CharacterBodySystem;
  /** What both sound like when they hit something. */
  private readonly impactSounds: ImpactSounds;
  /** `ctx.body`: pushing, throwing and placing them. */
  readonly bodyControl: BehaviorBody;
  /** The player controllers (several share the view in local co-op; the first is what a call naming none means). */
  readonly controllers: PlayerControllers;
  /** Respawns, arrivals, a save's placement and script placements of each player controller, and the way it faces. */
  readonly placement: ControllerPlacements;
  /** Placements, walks, turns, impulses and a cutscene's hold on the player controllers (`ctx.character`, the character track). */
  readonly director: CharacterDirector;
  /** `ctx.physics` (and the engine modules' queries) with the step's query budget. */
  readonly queries: PhysicsQueries;
  /** `ctx.nav`: the floors of what is solid in the physics world, and the ways over them. */
  readonly nav: NavSystem;
  /** Those who walk by themselves, and `ctx.walker`. */
  readonly walkers: WalkerSystem;
  /** Those who notice others, and `ctx.senses`. */
  readonly senses: SensesSystem;
  /** The plane locks scripts set and clear (applied at step boundaries). */
  readonly planes: PlaneLocks;
  /** `ctx.lifecycle`: respawn, the spawn point and the restart. */
  readonly lifecycle: BehaviorLifecycle;
  /** Which bodies the engine moves are outside the loaded collision this step (they stand still). */
  readonly suspension: BodySuspension;
  /** The player spawn respawns use (null: the first one loaded, else where the player started). */
  activeSpawn: string | null = null;
  /** `port.step()` calls. */
  physicsSteps = 0;
  /** How those go about whom something moves that knows it: the player characters, whoever walks by themselves, and whoever can be bumped into. */
  readonly going = {
    has: (id: string): boolean => this.controllers.has(id) || this.people.has(id) || this.walkers.has(id),
    of: (id: string): Going => {
      if (this.controllers.has(id)) return this.controllers.going(id);
      const seen = this.people.going(id);
      // Their own way, unless somebody has pushed them off it.
      return seen.steering !== null ? seen : { ...seen, steering: this.walkers.steering(id) };
    },
  };

  constructor(
    private readonly sim: RuntimeSim,
    private readonly faults: RuntimeFaults,
    private readonly host: CharacterHost,
    a: { controllerEntityIds: readonly string[]; allFurther: boolean; initialEntities: readonly EntityV3[]; modelColliders?: import('@thirdlight/project-model').ModelColliderTable },
  ) {
    const sim_ = sim;
    // Voxel worlds' collision streams too: a body waits over a column whose chunk bodies are not in yet.
    this.suspension = new BodySuspension((x, z, y) => host.voxels.ground.loadedAt(x, z, y), () => host.voxels.ground.active);
    this.colliders = new ColliderSystem({
      get physics3d() {
        return sim_.physics3d;
      },
      curr: () => sim.curr,
      parentOf: (id) => sim.parentOf(id),
      inactive: () => host.entityAccess.inactive(),
      ownedIds: () => sim.entries.flatMap((entry) => entry.owners),
      componentsOf: (id) => host.scenes.entityDocument(id)?.components as unknown as Readonly<Record<string, unknown>> | undefined,
      warn: (message) => faults.log('thirdlight.runtime:colliders', 'warn', message),
      planeOf: (id) => this.planes.scriptPlane(id),
      away: () => host.online?.away ?? NOBODY,
    }, a.modelColliders);
    const placeOf = (id: string, add: (x: number, z: number) => void): void => {
      const p = sim.curr.get(id)?.position;
      if (p !== undefined) add(p[0], p[2]);
    };
    this.nearby = new NearPlayers(bumpRangeOf(sim.settings), sim.hz, (add) => {
      for (const id of this.controllers.ids) placeOf(id, add);
      // What else somebody drives: a vehicle.
      for (const { entityId } of host.players.view()) if (entityId !== null && !this.controllers.has(entityId)) placeOf(entityId, add);
      host.views.eyes((from, target) => {
        add(from[0]!, from[2]!);
        if (target !== null) placeOf(target, add);
      });
    });
    this.bodies = new LooseBodySystem({
      hz: sim.hz,
      get physics3d() {
        return sim_.physics3d;
      },
      nearby: this.nearby,
      get ground() {
        return host.voxels.ground;
      },
      waits: (id, waits) => this.suspension.waits(id, waits),
      curr: () => sim.curr,
      prev: () => sim.prev,
      parentOf: (id) => sim.parentOf(id),
      loose: () => this.colliders.loose(),
      led: () => this.colliders.led(),
      reachOf: (id) => this.colliders.reachOf(id),
      boxOf: (id, rotation) => this.colliders.boxOf(id, rotation),
      startsAsleep: (id) => this.colliders.startsAsleep(id),
      firstPlayer: () => this.controllers.first,
      bystanders: () => this.people.bystanders(),
      fluids: (speedOf) => host.voxels.floating.before(sim.stepIndex, sim.hz, speedOf),
      dropped: (id) => host.voxels.floating.forget(id),
      shoved: (id, shove) => this.people.shoved(id, shove),
      struck: (e, weight) => this.people.struck(e, weight),
      stepIndex: () => sim.stepIndex,
      impacts: (list) => this.impacts(list),
    });
    const players = (): readonly string[] => this.controllers.ids.filter((id) => sim.curr.has(id) && !this.suspension.has(id));
    const throwPlayer = (id: string, v: readonly [number, number, number]): void => void this.director.control.impulse(v.map((x) => Math.max(-CHARACTER_IMPULSE_MAX, Math.min(CHARACTER_IMPULSE_MAX, x))), id);
    this.people = new CharacterBodySystem({
      hz: sim.hz,
      gravityY: sim.settings.gravity_y,
      get physics3d() {
        return sim_.physics3d;
      },
      looseBodies: this.bodies,
      nearby: this.nearby,
      curr: () => sim.curr,
      prev: () => sim.prev,
      parentOf: (id) => sim.parentOf(id),
      inactive: () => host.entityAccess.inactive(),
      suspended: (id) => this.suspension.has(id),
      fallSpeed: (id) => host.blocks?.primitives.fallSpeed(id) ?? null,
      facing: (id) => host.blocks?.facers.facingOf(id) ?? null,
      planeOf: (id) => this.planes.planeOf(id),
      followsServer: (id) => host.netObjects.follows(id) || host.online?.away.has(id) === true,
      players,
      player: (id) => this.controllers.bodyOf(id),
      throwPlayer,
      lies: (id, down) => this.colliders.lies(id, down),
      stepIndex: () => sim.stepIndex,
      impacts: (list) => this.impacts(list),
    });
    this.impactSounds = new ImpactSounds({
      hz: sim.hz,
      soundOf: (id) => this.colliders.soundOf(id) ?? this.people.soundOf(id),
      listeners: () => {
        const at: (readonly number[])[] = [];
        host.views.eyes((from) => at.push(from));
        return at;
      },
      play: (assetId, options) => void host.audio.play(assetId, options),
    });
    type Module3D = { character3DStatus?(id?: string): Character3DStatus | null; character3DSteering?(id: string): Steering | null };
    const is3D = (entry: { readonly instance: unknown }): boolean => typeof (entry.instance as Module3D).character3DStatus === 'function';
    const module3D = (): Module3D | undefined => sim.entries.find(is3D)?.instance as Module3D | undefined;
    const bodyAhead = (id: string, x: number, z: number, standsOn: string | null): string | null => {
      const p = sim.curr.get(id)?.position;
      const b = p === undefined ? null : this.controllers.bodyOf(id);
      return b === null ? null : this.colliders.ledBodyAt(b.radius, Math.max(0, (b.top - b.bottom) / 2 - b.radius), { x: p![0] + b.x + x, y: p![1] + (b.bottom + b.top) / 2, z: p![2] + b.z + z }, standsOn);
    };
    this.controllers = new PlayerControllers({
      hz: sim.hz,
      settings: sim.settings,
      physics3d: sim.physics3d,
      curr: () => sim.curr,
      currentPhase: () => sim.currentPhase,
      carry3D: (id) => host.blocks?.carry.of(id) ?? [0, 0, 0],
      ride3D: (id) => host.blocks?.carry.ride(id) ?? [0, 0, 0],
      flushCollision: () => host.splines.flush(sim.physics3d),
      countStep: () => void (this.physicsSteps += 1),
      status3D: (id) => module3D()?.character3DStatus?.(id) ?? null,
      steering3D: (id) => module3D()?.character3DSteering?.(id) ?? null,
      placed: (id) => host.blocks?.placed(id),
      resized: (id, capsule) => host.blocks?.setCapsule(id, capsule),
      suspended: (id) => this.suspension.has(id),
      meet: (move, push, portId, led) => this.bodies.meet(move, push, portId, led),
      get bodyAhead() {
        return host.online === null ? undefined : bodyAhead;
      },
      thrown: (id, v) => host.online?.thrownElsewhere(id, v),
      bump: (id, move) => this.people.meet(id, move),
      steps: () => this.bodies.beforePhysics(),
      stepped: () => this.bodies.afterPhysics(),
    }, a.controllerEntityIds, a.initialEntities, a.allFurther);
    this.placement = new ControllerPlacements(this.controllers.ids, (id) => this.buildPlacement(id), (sceneId) => host.scenes.isLoading(sceneId), { first: () => this.controllers.first, isCopy: (id) => host.players.isCopy(id), elsewhere: () => host.online });
    const controllers = this.controllers;
    this.director = new CharacterDirector({
      hz: () => sim.hz, settings: () => sim.settings, resolve: (id) => controllers.resolve(id), transform: (id) => sim.curr.get(id), entityDocument: (id) => host.scenes.entityDocument(id),
      channels: (id) => host.phases.channelsOf(id), placeFacing: (id, degrees) => this.placement.of(id)?.placeFacing(degrees), turn: (id, yaw) => this.placement.of(id)?.turn(yaw),
      canPlace: () => sim.physics3d !== undefined, addImpulse: (id, v) => controllers.addImpulse(id, v), letGo: (id) => controllers.askLetGo(id),
      intentsChanged: () => host.phases.changed(), warn: (message) => faults.log('thirdlight.runtime:character', 'warn', message), loading: () => host.scenes.anyLoading(), moveAction: (id) => controllers.actionsOf(id)?.move,
      setPlane: (id, plane) => this.planes.request(id, plane), hasStance: (id, stance) => controllers.hasStance(id, stance), elsewhere: (id) => host.online?.away.has(id) === true,
    });
    const colliders = this.colliders;
    this.planes = new PlaneLocks({
      get physics3d() { return sim_.physics3d; },
      isCharacter: (id) => controllers.has(id),
      hasBody: (id) => colliders.has(id),
      setCharacterPlane: (id, plane) => void controllers.setPlane(id, plane),
      characterPlane: (id) => controllers.planeOf(id),
      componentsOf: (id) => host.scenes.entityDocument(id)?.components as unknown as Readonly<Record<string, unknown>> | undefined,
      curr: () => sim.curr,
      parentOf: (id) => sim.parentOf(id),
    });
    if (sim.physics3d !== undefined) this.colliders.track(a.initialEntities);
    this.people.track(a.initialEntities);
    this.bodyControl = bodyControlOf({
      bodies: this.bodies,
      people: this.people,
      reachOf: (id) => colliders.reachOf(id),
      boxOf: (id, rotation) => colliders.boxOf(id, rotation),
      players: () => players().map((id) => ({ id, weight: controllers.weightOf(id)! })),
      transform: (id) => sim.curr.get(id),
      throwPlayer,
    });
    this.queries = new PhysicsQueries({
      get physics3d() { return sim_.physics3d; },
      controllers,
      get views() { return host.views; },
      get splines() { return host.splines; },
      get tags() { return host.queryTags; },
      planes: this.planes,
      scenePlaneOf: (id) => host.scenes.planeOf(id),
      suspension: this.suspension,
      pointer: () => (host.players.sight ?? host.input).pointer(),
      stepIndex: () => sim.stepIndex,
      warn: (m) => faults.log('thirdlight.runtime:physics', 'warn', m),
    });
    const sight = new Sight({
      get physics3d() { return sim_.physics3d; },
      seenThrough: (id) => colliders.seenThrough(id),
      parentOf: (id) => sim.parentOf(id),
      lit: (world, from, along, distance) => {
        const voxels = host.voxels.api.world(world);
        return voxels === null ? null : voxels.raycast([from.x, from.y, from.z], [along.x, along.y, along.z], distance, { stop: 'light' }) === null;
      },
    });
    this.nav = new NavSystem({ solids: () => sim.physics3d?.solids, hz: sim.hz, slopeDeg: sim.settings.max_slope_climb_deg, sight });
    this.walkers = new WalkerSystem({
      hz: sim.hz,
      nav: this.nav,
      people: this.people,
      solid: () => sim.physics3d !== undefined,
      curr: () => sim.curr,
      parentOf: (id) => sim.parentOf(id),
      inactive: () => host.entityAccess.inactive(),
      suspended: (id) => this.suspension.has(id),
      elsewhere: (id) => host.online?.away.has(id) === true,
      stepIndex: () => sim.stepIndex,
      facers: () => host.blocks?.facers ?? null,
      fallSpeed: (id) => host.blocks?.primitives.fallSpeed(id) ?? null,
      speedOf: (id) => {
        const [now, last] = [sim.curr.get(id)?.position, sim.prev.get(id)?.position];
        return now === undefined || last === undefined ? 0 : Math.hypot(now[0] - last[0], now[2] - last[2]) * sim.hz;
      },
      endPatrol: (id) => void host.blocks?.primitives.setPatrolActive(id, false),
      tell: (e) => host.blocks?.primitives.tell(e),
    });
    this.walkers.track(a.initialEntities);
    this.senses = new SensesSystem({
      hz: sim.hz,
      sight,
      people: this.people,
      nearby: this.nearby,
      get tags() { return host.queryTags; },
      curr: () => sim.curr,
      parentOf: (id) => sim.parentOf(id),
      inactive: () => host.entityAccess.inactive(),
      suspended: (id) => this.suspension.has(id),
      elsewhere: (id) => host.online?.away.has(id) === true,
      stepIndex: () => sim.stepIndex,
      facers: () => host.blocks?.facers ?? null,
      boxOf: (id, rotation) => colliders.boxOf(id, rotation),
      tell: (e) => host.blocks?.primitives.tell(e),
      warn: (m) => faults.log('thirdlight.runtime:senses', 'warn', m),
    });
    this.senses.track(a.initialEntities);
    this.lifecycle = this.buildLifecycle();
  }

  /** The start of a step, before the scripts run: the floors follow what moved, the ways asked for are looked for, and so are those whom somebody looks out for. */
  lookAbout(): void {
    threadProfiler.begin(STEP_SPAN.nav);
    this.nav.step();
    threadProfiler.end(STEP_SPAN.nav);
    this.senses.step();
  }

  /** What ran into what in this step: scripts hear of it, and it sounds. */
  private impacts(list: readonly ImpactEventRecord[]): void {
    for (const e of list) this.host.blocks?.primitives.tell(e);
    this.impactSounds.play(this.sim.stepIndex, list);
  }

  /**
   * The step boundary, after the streaming rings moved: who and what is near a
   * player is found out, and the characters (at their positions), the
   * gameplay blocks' bodies, people and loose objects are tested against the
   * loaded collision; those outside stand still this step.
   */
  suspendBodies(): void {
    const curr = this.sim.curr;
    const blocks = this.host.blocks;
    // Where the fine ground replaced a voxel world's coarse floor under a character this step, the character is put on
    // it: lifted out where the fine ground holds it inside, set down where the floor held it over the fine ground.
    for (const id of this.controllers.ids) {
      const t = curr.get(id);
      if (t === undefined) continue;
      const rise = this.host.voxels.ground.riseAt(t.position[0], t.position[1], t.position[2]);
      if (rise !== null) this.controllers.place3D(id, t.position[0], rise, t.position[2]);
    }
    this.nearby.step();
    this.people.beginStep();
    this.suspension.update((test) => {
      for (const id of this.controllers.ids) {
        const t = curr.get(id);
        if (t !== undefined) test(id, t.position[0], t.position[2], t.position[1]);
      }
      blocks?.primitives.suspensionPoints(test);
      this.people.suspensionPoints(test);
      this.walkers.suspensionPoints(test);
    });
    this.bodies.beginStep();
  }

  /** A player controller's placement view of the runtime (placements go through the ports here, where a failure fail-stops). */
  private buildPlacement(controllerId: string): CharacterPlacement {
    const sim = this.sim;
    const host = this.host;
    return new CharacterPlacement({
      controllerId: () => controllerId,
      transform: (id) => sim.curr.get(id),
      entityDocument: (id) => host.scenes.entityDocument(id),
      sceneLoading: (sceneId) => host.scenes.isLoading(sceneId),
      setActiveSpawn: (spawnId) => {
        this.activeSpawn = spawnId;
      },
      arrivalMissed: (message) => this.faults.record({ code: 'scene_invalid', message: clipMessage(message), stepIndex: sim.stepIndex, reason: 'transfer' }),
      isKept: (id) => host.kept.has(id),
      listedSpawnOf: (sceneId) => host.scenes.listedSpawnOf(sceneId),
      spread: (place) => host.players.spread(controllerId, place),
      place3D: (x, y, z) => this.controllers.place3D(controllerId, x, y, z),
      intents: () => host.phases.channelsOf(controllerId),
      intentsChanged: () => host.phases.changed(),
      setImpulse: (v) => this.controllers.setImpulse(controllerId, v),
      // The way it faces too (the controller's yaw, as characterState().facing reads it).
      lastMotion: () => this.controllers.lastMotion(controllerId),
      hz: () => sim.hz,
    });
  }

  /** Build one `ModuleResetContext` (the character was placed). */
  resetContext(reset: 'replay' | 'transfer', ordinal: number, target: Vec2, writableOwners: ReadonlySet<string>, characterId?: string): ModuleResetContext {
    const sim = this.sim;
    return Object.freeze({
      reason: reset,
      stepIndex: ordinal,
      playerCenter: Object.freeze({ ...target }),
      ...(characterId !== undefined ? { characterId } : {}),
      state: phaseScopedState({
        order: sim.order,
        entities: sim.entities,
        stepIndex: sim.stepIndex,
        simTime: sim.simTime,
        prev: sim.prev,
        curr: sim.curr,
        writableOwners,
      }),
    });
  }

  /** Where the active player spawn is (null: none is loaded). */
  spawnPlace(): readonly [number, number, number] | null {
    const id = this.respawnSpawn();
    const t = id !== null ? this.sim.curr.get(id) : undefined;
    return t === undefined ? null : [t.position[0], t.position[1], t.position[2]];
  }

  /** The player spawns loaded now, in entity order. */
  private playerSpawnIds(): string[] {
    const out: string[] = [];
    for (const id of this.sim.order) if (this.sim.entities.get(id)?.componentKinds?.includes('playerSpawn') === true) out.push(id);
    return out;
  }

  /** The spawn a respawn uses: the active one, else the first (null: there is none). */
  private respawnSpawn(): string | null {
    return this.activeSpawn ?? this.playerSpawnIds()[0] ?? null;
  }

  /** Where a respawn puts a player controller: the spawn's position, else where it started (null: no such controller). */
  private respawnTarget(spawnId: string | null, player: string): [number, number, number] | null {
    const t = spawnId !== null ? this.sim.curr.get(spawnId) : undefined;
    if (t !== undefined) return [t.position[0], t.position[1], t.position[2]];
    const data = this.sim.entities.get(player);
    return data === undefined ? null : [data.transform.position[0], data.transform.position[1], data.transform.position[2]];
  }

  private buildLifecycle(): BehaviorLifecycle {
    const spawnOk = (id: unknown): id is string => typeof id === 'string' && this.sim.entities.get(id)?.componentKinds?.includes('playerSpawn') === true;
    return Object.freeze({
      respawn: (spawnId?: string, entityId?: string): boolean => {
        const player = typeof entityId === 'string' || entityId === undefined ? this.controllers.resolve(entityId) : undefined;
        if (player === undefined) return false;
        if (spawnId !== undefined && spawnId !== '' && !spawnOk(spawnId)) return false;
        if (spawnId !== undefined && spawnId !== '') this.activeSpawn = spawnId;
        const spawn = this.respawnSpawn();
        const target = this.respawnTarget(spawn, player);
        if (target === null) return false;
        const placement = this.placement.of(player);
        placement?.requestRespawn(target, spawn !== null ? placement.spawnYaw(spawn) : undefined);
        return true;
      },
      setSpawn: (spawnId: string): boolean => {
        if (!spawnOk(spawnId)) return false;
        this.activeSpawn = spawnId;
        return true;
      },
      spawnPoint: (): string => this.respawnSpawn() ?? '',
      restart: (): boolean => {
        this.host.requestRestart();
        this.faults.problem(LIFECYCLE_RESTART_DEPRECATED.code, `ctx.lifecycle.restart() is deprecated and will be removed (it restarts the whole run); use ${LIFECYCLE_RESTART_DEPRECATED.replacement} — see the migration notes`);
        return true;
      },
    });
  }

  /** A run's start at a step boundary, the first run's and every restart's alike (the physics world, the bodies); false after a fail-stop. */
  startRun(): boolean {
    try {
      // The planes scripts set go back to the authored ones before the world is rebuilt.
      this.planes.restart();
      this.impactSounds.reset();
      const failed = this.colliders.startRun();
      if (failed !== null) throw new PhysicsPortFailure('threw', failed);
      this.bodies.startRun();
      this.controllers.startRun();
      this.people.startRun();
      this.nav.startRun();
      this.walkers.startRun();
      this.senses.startRun();
    } catch (e) {
      this.faults.failStopFromError(e, this.sim.stepIndex);
    }
    return this.sim.stateName !== 'failed';
  }

  /** The plane locks scripts asked for in the last step take effect (false after a fail-stop). */
  applyPlanes(): boolean {
    try {
      this.planes.applyAtBoundary();
    } catch (e) {
      this.faults.failStopFromError(e, this.sim.stepIndex);
    }
    return this.sim.stateName !== 'failed';
  }

  /** Bring the moving colliders up to date at a step boundary (false after a fail-stop). */
  syncColliders(): boolean {
    const failed = this.colliders.sync();
    if (failed === null) {
      this.bodies.remade();
      return true;
    }
    this.faults.failStop('physics_port_error', 'script_colliders', failed, this.sim.stepIndex);
    return false;
  }

  /**
   * The active camera's yaw for the 3D character's move input —
   * radians about +Y (0 looking along −Z) — or undefined (world axes). It is
   * the camera brain's committed view (resolved in the simulation at the
   * end of the previous step, so a replay reads the same yaw); without virtual cameras the character moves along world axes. An
   * injected source (`CharacterHost.yawSource`) takes precedence. With a
   * player's number: the yaw of the view that player looks through.
   */
  cameraYaw3D(slot?: number): number | undefined {
    const source = this.host.yawSource();
    if (source !== null) {
      const v = source();
      return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
    }
    return this.host.views.yaw(slot);
  }

  /**
   * Objects were switched off or on (with their children): their colliders
   * leave the physics world (and come back where they are now); a port
   * failure fail-stops.
   */
  activeChanged(off: readonly string[], on: readonly string[]): void {
    this.people.activeChanged(off, on);
    this.walkers.activeChanged();
    this.senses.activeChanged();
    const colliderOf = (id: string): boolean => !this.controllers.has(id) && this.sim.entities.get(id)?.hasCollider === true;
    const leaving = off.filter(colliderOf);
    const coming = on.filter(colliderOf);
    if (leaving.length === 0 && coming.length === 0) return;
    this.bodies.gone(leaving);
    const failed = this.colliders.activeChanged(leaving, coming);
    if (failed !== null) this.faults.failStop('physics_port_error', 'entity_active', failed, this.sim.stepIndex);
  }
}
