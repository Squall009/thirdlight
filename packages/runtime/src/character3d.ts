/**
 * The kinematic character controller — the simulation module
 * `thirdlight.character3d:controller` every game with a player controller
 * runs, free in 3D or locked to a plane (the arcade profile in
 * `character-arcade.ts`).
 *
 * Pure fixed-step logic over the injected ports, like the character controller module:
 * in the `controller` phase it turns the step's move vector (its controller's
 * move action: x, y), read relative to the active camera's yaw when a camera
 * provides one and the controller's `moveFrame` is `view`, else world axes; or a script's `control_move` /
 * `character_move` intent) into a velocity (walk or run speed, acceleration
 * and deceleration, less of both in the air), adds gravity and jumps, and
 * stages one move; the 3D port sweeps the capsule with Rapier's kinematic
 * character controller (walls block, slopes steeper than the limit are not
 * climbed, steps up to the step-up height are climbed and the snap walks it
 * down them). A ledge higher than a step (up to `ledgeHeight`) is climbed
 * over `ledgeClimbTime` when enabled: up alongside the wall, then onto the
 * top — only when the top is walkable and the capsule fits there. In the
 * `transform` phase it reads the port's result and turns the character about
 * +Y to face where it moves (its +Z forward, the glTF forward).
 *
 * Every counter is whole steps and every value comes from the simulation
 * (frame, intents, the previous result), so a recorded input run replays the
 * same positions in the page, the simulation worker and the export.
 */
import { CONTROLLER_ACTION_DEFAULTS, MODULE_IDS, character3DSettingsOf, controllerActionsOf, controllerCapsuleOf, controllerCapsuleOffsetZ, controllerMovementOf, controllerSwimOf } from '@thirdlight/project-model';
import { actionPhase } from './actions';
import { angleDelta, approach2, besideWall, CLIMB_GRAB_INPUT, climbInputOf, facingWanted, letsGo, moveOf, originOf, RunSwitch, speedsUp, turnToward, wallOf, writeFacing, yawOf, type Character3DStatus, type ControllerOne, type Steering } from './character-moves';
import { createArcadeOne } from './character-arcade';
import { LedgeClimb } from './character-ledge';
import { parkourOf } from './character-parkour';
import { CharacterStance } from './character-stance';
import { CharacterSwim } from './character-swim';

import type { ControllerIntents } from './intents';
import type { CharacterMoveResult3D, PhysicsVec3 } from './ports';
import type { EntityV3 } from '@thirdlight/project-model';
import type { ModuleConfig, RuntimeSnapshot, SimulationModuleSpec, SimulationPhaseModule, StepContext } from './types';

/** The module id (the model's). */
export const CHARACTER_3D_MODULE_ID = MODULE_IDS.character3d;

/** The name of the input action that switches walking to running while held (a controller's `runAction` default). */
export const RUN_ACTION = CONTROLLER_ACTION_DEFAULTS.runAction;

export type { Character3DStatus } from './character-moves';

/** Every player controller among entities, in their order (several share a view in local co-op; none: a game without a player yet). */
function findControllers(entities: readonly EntityV3[]): { id: string; controller: unknown; rotation: readonly number[] }[] {
  const found = entities.filter((e) => (e.components as { controller?: unknown }).controller !== undefined);
  return found.map((e) => {
    const t = e.components.transform;
    if (t === undefined) throw new Error(`${CHARACTER_3D_MODULE_ID} entity "${e.id}" has no transform component`);
    return { id: e.id, controller: (e.components as { controller?: unknown }).controller, rotation: t.rotation };
  });
}

/** One controller's channels when nothing was asked of it this step. */
const NO_INTENTS: ControllerIntents = Object.freeze({ move: null, jump: null });

/**
 * Build a 3D character controller instance: one controller per player
 * controller of the snapshot, each with its own state, tuning and input
 * actions; a further controller reads its intents under `intents.controllers`.
 * A player that arrives with a scene is added after them.
 */
export function createCharacter3DModule(snapshot: RuntimeSnapshot, cfg: ModuleConfig): SimulationPhaseModule & { character3DStatus(id?: string): Character3DStatus | null; character3DSteering(id: string): Steering | null } {
  if (!(cfg.fixedStepHz > 0) || !Number.isFinite(cfg.fixedStepHz)) throw new Error(`${CHARACTER_3D_MODULE_ID} requires a positive fixedStepHz`);
  const isPlayer = (id: string): boolean => all.some((one) => one.id === id);
  const all: ControllerOne[] = findControllers(snapshot.scene.entities).map((found) => controllerOf(found, cfg, isPlayer));
  // A new list when a player arrives: the runtime checks the new owners.
  let owners: readonly string[] = all.map((one) => one.id);
  return {
    get transformOwners() {
      return owners;
    },
    sceneLoaded(entities): void {
      const arrived = findControllers(entities).filter((found) => !all.some((one) => one.id === found.id));
      if (arrived.length === 0) return;
      for (const found of arrived) all.push(controllerOf(found, cfg, isPlayer));
      owners = all.map((one) => one.id);
    },
    step(phase, ctx): void {
      const first = ctx.intents.controller ?? all[0]?.id;
      for (const one of all) {
        // A controller whose object is not in the game (its scene is not loaded) does not move.
        if (!ctx.state.curr.has(one.id)) continue;
        // Outside the loaded collision it stands still, its velocity and timers kept for when its ground arrives.
        if (ctx.physics.isSuspended?.(one.id) === true) continue;
        // Each reads its own player's input and view; one that waits for its player, or that another machine moves, is not stepped.
        const own = ctx.forController !== undefined ? ctx.forController(one.id) : ctx;
        if (own === null) continue;
        const intents = one.id === first ? ctx.intents : (ctx.intents.controllers?.[one.id] ?? NO_INTENTS);
        if (phase === 'controller') one.controllerStep(own, intents);
        else if (phase === 'transform') one.transformStep(own);
      }
    },
    /**
     * The reset hook. A run restart starts every controller over as it was
     * created, so a restarted run repeats the first start; a placement (a
     * respawn, an arrival) reaches the controller as its `characterPlace`.
     */
    reset(ctx): void {
      if (ctx.characterId === undefined) for (const one of all) one.restart();
    },
    character3DStatus(id?: string): Character3DStatus | null {
      const one = id === undefined ? all[0] : all.find((x) => x.id === id);
      return one?.status() ?? null;
    },
    character3DSteering(id: string): Steering | null {
      return all.find((x) => x.id === id)?.steering() ?? null;
    },
    dispose(): void {
      /* plain data only */
    },
  };
}

/** One player controller with the movement profile its data names. */
function controllerOf(found: { id: string; controller: unknown; rotation: readonly number[] }, cfg: ModuleConfig, isPlayer: (entityId: string) => boolean): ControllerOne {
  return character3DSettingsOf(found.controller, cfg.settings).profile === 'arcade' ? createArcadeOne(found, cfg, isPlayer) : createOne(found, cfg, isPlayer);
}

/** One player controller of the character profile: its state between steps, and its controller and transform phases. */
function createOne(found: { id: string; controller: unknown; rotation: readonly number[] }, cfg: ModuleConfig, isPlayer: (entityId: string) => boolean): ControllerOne {
  const { id: charId, controller, rotation } = found;
  const hz = cfg.fixedStepHz;
  const dt = 1 / hz;
  const S = character3DSettingsOf(controller, cfg.settings);
  // The input actions it reads (frame version 2 has no fixed channels).
  const names = controllerActionsOf(controller);
  const running = new RunSwitch(S.runToggle);
  const capsule = controllerCapsuleOf(controller);
  const radius = capsule.radius;
  const halfHeight = Math.max(0, capsule.height / 2 - capsule.radius);
  const offset = { x: capsule.offset[0], y: capsule.offset[1], z: controllerCapsuleOffsetZ(controller) };
  /** From the origin down to the capsule's lowest point. */
  const feetBelowOrigin = halfHeight + radius - offset.y;
  const coyoteSteps = Math.max(0, Math.round(S.coyoteTime * hz));
  const bufferSteps = Math.max(0, Math.round(S.jumpBuffer * hz));
  const climbCos = Math.cos((S.slopeLimit * Math.PI) / 180);
  const turnStep = S.turnSpeed > 0 ? ((S.turnSpeed * Math.PI) / 180) * dt : Infinity;
  const queries = cfg.character3D;
  // Climbing and walls (wall jump away/up absent: the run and jump speeds).
  const M = controllerMovementOf(controller);
  const wallJumpAway = M.wallJumpAway ?? S.runSpeed;
  const wallJumpUp = M.wallJumpUp ?? S.jumpSpeed;
  let climbing: string | null = null;
  /** The last wall touched in the air: its outward normal (horizontal) and the steps it still counts for a wall jump. */
  let wallNormal: { x: number; z: number } | null = null;
  let wallCoyote = 0;
  /** After a wall jump the input does not steer: until the top of the jump, or for `wallJumpLock` (steps left). */
  let wallJumped = false;
  let wallLockSteps = 0;
  const wallLockTotal = M.wallJumpLock === null ? null : Math.round(M.wallJumpLock * hz);
  const SW = controllerSwimOf(controller);
  const swim = new CharacterSwim(SW, capsule.height, feetBelowOrigin, dt);
  const stance = new CharacterStance(charId, controller, hz);
  const parkour = parkourOf(charId, controller, cfg, { skin: S.skin, slopeLimit: S.slopeLimit, stepHeight: S.stepHeight, gravity: -S.gravityY, climbSpeed: M.climbSpeed, leapAway: wallJumpAway, leapUp: S.jump ? wallJumpUp : 0, turnStep }, isPlayer);

  let vx = 0;
  let vz = 0;
  let vy = 0;
  let yaw = yawOf(rotation);
  let coyote = coyoteSteps;
  let buffer = 0;
  /** Rising from a jump (the release cut applies once). */
  let jumping = false;
  let enabled = true;
  const ledge = new LedgeClimb({ id: charId, radius, offset, feetBelowOrigin, skin: S.skin, stepHeight: S.stepHeight, climbCos, steps: Math.round(S.ledgeClimbTime * hz) }, queries);
  let prev: CharacterMoveResult3D | undefined;
  /** What the last step on its feet (or in the air) steered it to: the velocity, the share of the acceleration it has, and the facing (null: kept). */
  let steer: { x: number; z: number; share: number; yaw: number | null } | null = null;

  const controllerStep = (ctx: StepContext, intents: ControllerIntents): void => {
    steer = null;
    if (intents.characterEnabled !== undefined && intents.characterEnabled !== null) enabled = intents.characterEnabled;
    if (intents.characterPlace !== undefined && intents.characterPlace !== null) {
      // The runtime has placed the character: it starts from rest there.
      vx = 0;
      vz = 0;
      vy = 0;
      jumping = false;
      ledge.stop();
      buffer = 0;
      coyote = 0;
      prev = undefined;
      climbing = null;
      wallNormal = null;
      wallCoyote = 0;
      wallJumped = false;
      wallLockSteps = 0;
      parkour.reset();
      stance.placed(ctx);
    }
    // A placement that faces a spawn's yaw.
    if (typeof intents.characterYaw === 'number' && Number.isFinite(intents.characterYaw)) yaw = intents.characterYaw;
    const o = originOf(ctx, charId);
    // The plane it is locked to: its speed along the normal is dropped, so none is kept for when it is freed.
    const plane = ctx.physics.planeOf?.(charId) ?? null;
    const keepToPlane = (): void => {
      if (plane?.axis === 'x') vx = 0;
      else if (plane?.axis === 'z') vz = 0;
    };
    if (!enabled) {
      // Switched off: it stays where it is (no input, no gravity); what it stands on still carries it.
      vx = 0;
      vz = 0;
      vy = 0;
      ledge.stop();
      climbing = null;
      parkour.reset();
      running.stop();
      ctx.physics.stageCharacterMove(charId, { x: 0, y: 0, z: 0 } as PhysicsVec3);
      return;
    }
    const onward = ledge.next(o);
    if (onward !== null) {
      ctx.physics.stageCharacterMove(charId, onward, true);
      return;
    }

    // Crouched, lying down or up again (what holds on, climbs or swims stands).
    stance.step(ctx, intents, climbing !== null || swim.swimming || parkour.active);

    // The move: a script's world direction, else the input vector turned by the camera's yaw.
    const action = ctx.action;
    const move = moveOf(ctx, intents, names, S.moveFrame);
    let dx = move.dx;
    let dz = move.dz;
    const run = running.step(ctx, intents, names.run, move);
    // Climbing — inside a climb volume the climb input moves it along the volume's up axis and the
    // move input across it (its part along the volume's across axis), at the climb speed, without gravity; a
    // jump press leaves (with a jump when it can jump), and so does moving out of the volume.
    const vol = ctx.climb?.volume(charId) ?? null;
    const climbY = climbInputOf(ctx, intents, names.move, M.climbAction);
    const jumpPhase = stance.jump(intents.jump ?? actionPhase(action, names.jump));
    let leapt = false;
    // What its hands do: ledges, walls, obstacles.
    const held = parkour.step(ctx.climb, {
      o,
      dx: plane?.axis === 'x' ? 0 : dx,
      dz: plane?.axis === 'z' ? 0 : dz,
      inputX: move.inputX,
      inputY: move.inputY,
      rise: plane !== null || M.climbAction !== null ? climbY : 0,
      jump: jumpPhase,
      wantsJump: jumpPhase === 'pressed' || buffer > 0,
      letGo: letsGo(ctx, intents, parkour.letGoAction),
      vx,
      vy,
      vz,
      yaw,
      grounded: prev?.grounded === true && prev.contacts.steepSlope !== true,
      busy: vol !== null || swim.swimming || !stance.standing,
      plane,
    });
    if (held !== null) {
      ({ vx, vy, vz } = held);
      if (S.faceMovement) yaw = held.yaw;
      climbing = null;
      jumping = false;
      buffer = 0;
      coyote = 0;
      wallCoyote = 0;
      wallJumped = false;
      if (held.holds) {
        swim.swimming = false;
        ctx.physics.stageCharacterMove(charId, { x: held.dx, y: held.dy, z: held.dz } as PhysicsVec3, true);
        return;
      }
      // It leapt off what it held, as off a wall (or fell from it).
      leapt = vy > 0;
      jumping = leapt;
      wallJumped = leapt;
      wallLockSteps = wallLockTotal ?? 0;
    }
    // In a fluid deep enough it swims (and from there climbs out onto a bank).
    const swum = swim.step(ctx, o, plane?.axis === 'x' ? 0 : dx, plane?.axis === 'z' ? 0 : dz, jumpPhase === 'pressed' || jumpPhase === 'held', M.climbAction === null ? 0 : Math.min(0, climbY), { vx, vy, vz });
    if (swum !== null) {
      climbing = null;
      jumping = false;
      buffer = 0;
      coyote = 0;
      wallCoyote = 0;
      ({ vx, vy, vz } = swum);
      const mag = Math.hypot(plane?.axis === 'x' ? 0 : dx, plane?.axis === 'z' ? 0 : dz);
      const ux = mag > 1e-9 ? (plane?.axis === 'x' ? 0 : dx) / mag : 0;
      const uz = mag > 1e-9 ? (plane?.axis === 'z' ? 0 : dz) / mag : 0;
      yaw = turnToward(yaw, facingWanted(ctx, charId, S, ux, uz, mag), turnStep);
      const out = mag > 0.1 && prev?.contacts.wall === true ? ledge.start(o, { x: ux, z: uz }, swum.surfaceY + SW.swimClimbOut - (o.y - feetBelowOrigin)) : null;
      if (out !== null) {
        swim.swimming = false;
        vx = 0;
        vz = 0;
        vy = 0;
        ctx.physics.stageCharacterMove(charId, out, true);
        return;
      }
      keepToPlane();
      ctx.physics.stageCharacterMove(charId, { x: vx * dt, y: vy * dt, z: vz * dt } as PhysicsVec3);
      return;
    }
    if (climbing !== null && vol === null) climbing = null;
    else if (climbing !== null && jumpPhase === 'pressed') {
      climbing = null;
      vy = S.jump ? S.jumpSpeed : 0;
      jumping = S.jump;
      buffer = 0;
      coyote = 0;
      leapt = true;
    } else if (vol !== null && (climbing !== null || (Math.abs(climbY) >= CLIMB_GRAB_INPUT && !(jumping && vy > 0)))) {
      climbing = vol.id;
      jumping = false;
      buffer = 0;
      coyote = 0;
      wallCoyote = 0;
      const along = Math.max(-1, Math.min(1, climbY));
      const across = Math.max(-1, Math.min(1, dx * vol.across[0] + dz * vol.across[2]));
      vx = (vol.up[0] * along + vol.across[0] * across) * M.climbSpeed;
      vy = (vol.up[1] * along + vol.across[1] * across) * M.climbSpeed;
      vz = (vol.up[2] * along + vol.across[2] * across) * M.climbSpeed;
      keepToPlane();
      ctx.physics.stageCharacterMove(charId, { x: vx * dt, y: vy * dt, z: vz * dt } as PhysicsVec3);
      return;
    }
    // On a plane only the input along it moves the character (and turns it).
    if (plane?.axis === 'x') dx = 0;
    else if (plane?.axis === 'z') dz = 0;
    const len = Math.hypot(dx, dz);
    const mag = Math.min(1, len);
    const ux = len > 1e-9 ? dx / len : 0;
    const uz = len > 1e-9 ? dz / len : 0;
    const speed = stance.speed(run ? S.runSpeed : S.walkSpeed) * mag;
    const tx = ux * speed;
    const tz = uz * speed;

    const onGround = prev?.grounded === true;
    const walkable = onGround && prev?.contacts.steepSlope !== true;
    // Acceleration while speeding up along the way it goes, deceleration otherwise; the air takes a share.
    const share = walkable ? 1 : S.airControl;
    const rate = (speedsUp(vx, vz, tx, tz) ? S.acceleration : S.deceleration) * share;
    // It turns toward the way it is pushed, or where the view looks.
    const facing = facingWanted(ctx, charId, S, ux, uz, mag);
    steer = { x: tx, z: tz, share, yaw: facing };
    // A wall jump keeps its push away from the wall until the top of the jump, or for
    // `wallJumpLock` (a landing ends it either way).
    if (wallJumped) {
      if (walkable || (wallLockTotal === null ? vy <= 0 : wallLockSteps <= 0)) wallJumped = false;
      else if (wallLockTotal !== null) wallLockSteps -= 1;
    }
    if (!wallJumped) [vx, vz] = approach2(vx, vz, tx, tz, rate * dt);

    // The wall it touches in the air (a move the wall took part of; wall slide and wall jump only).
    let wallNow: { x: number; z: number } | null = null;
    if ((M.wallSlide || M.wallJump) && prev !== undefined && !walkable && prev.contacts.wall) {
      const bx = prev.requested.x - prev.applied.x;
      const bz = prev.requested.z - prev.applied.z;
      const b = Math.hypot(bx, bz);
      if (b > 1e-7) wallNow = { x: -bx / b, z: -bz / b };
    }
    if (wallNow !== null) {
      wallNormal = wallNow;
      wallCoyote = coyoteSteps + 1;
    } else if (walkable) wallCoyote = 0;
    else wallCoyote = Math.max(0, wallCoyote - 1);
    // Jumping (the character controller's windows: coyote time after an edge, a buffered press, a release cut).
    const jump = leapt ? 'none' : jumpPhase;
    if (jump === 'pressed') buffer = bufferSteps + 1;
    let jumped = leapt;
    if (leapt) {
      // Left a climb volume with a jump (its speed is set above).
    } else if (S.jump && buffer > 0 && (walkable || coyote > 0) && S.jumpSpeed > 0) {
      vy = S.jumpSpeed;
      jumping = true;
      jumped = true;
      buffer = 0;
      coyote = 0;
    } else if (M.wallJump && buffer > 0 && !walkable && wallCoyote > 0 && wallNormal !== null) {
      // A wall jump — off the wall it touches (or just touched), away from it and up.
      vx = wallNormal.x * wallJumpAway;
      vz = wallNormal.z * wallJumpAway;
      vy = wallJumpUp;
      jumping = true;
      jumped = true;
      buffer = 0;
      coyote = 0;
      wallCoyote = 0;
      wallJumped = true;
      wallLockSteps = wallLockTotal ?? 0;
    } else if (jump === 'released' && jumping && vy > 0) {
      vy *= S.jumpRelease;
      jumping = false;
    }
    if (walkable && !jumped && vy <= 0) {
      vy = 0;
      jumping = false;
    }
    if (!jumped) vy = Math.max(S.maxFallSpeed, vy + S.gravityY * dt);
    // A wall slide — falling in the air while pushing into the wall it touches: no faster than the slide speed.
    if (M.wallSlide && wallNow !== null && tx * wallNow.x + tz * wallNow.z < -1e-9 && vy < -M.wallSlideSpeed) vy = -M.wallSlideSpeed;
    // A slope too steep to stand on slides the character down it (gravity along the surface, its horizontal part).
    if (onGround && !walkable && prev !== undefined) {
      const n = prev.supportNormal;
      const g = -S.gravityY * dt;
      vx += n.y * n.x * g;
      vz += n.y * n.z * g;
    }
    coyote = walkable ? coyoteSteps : Math.max(0, coyote - 1);
    if (buffer > 0) buffer -= 1;
    // scripts' impulses add to the velocity (the acceleration brings it back to the input's; up lifts it off the ground).
    const imp = intents.impulse;
    if (imp !== undefined) {
      vx += imp.x;
      vy += imp.y;
      vz += imp.z;
      if (imp.y > 0) {
        jumping = false;
        coyote = 0;
        buffer = 0;
      }
    }

    yaw = turnToward(yaw, facing, turnStep);

    // A ledge: pushing into a wall (the last step blocked the way it goes) with a climbable top ahead.
    if (S.ledgeClimb && mag > 0.1 && prev !== undefined && prev.contacts.wall && !jumped) {
      const wanted = Math.hypot(prev.requested.x, prev.requested.z);
      const got = Math.hypot(prev.applied.x, prev.applied.z);
      if (wanted > 1e-6 && got < wanted * 0.5) {
        const up = ledge.start(o, { x: ux, z: uz }, S.ledgeHeight);
        if (up !== null) {
          vx = 0;
          vz = 0;
          vy = 0;
          jumping = false;
          ctx.physics.stageCharacterMove(charId, up, true);
          return;
        }
      }
    }
    keepToPlane();
    ctx.physics.stageCharacterMove(charId, { x: vx * dt, y: vy * dt, z: vz * dt } as PhysicsVec3);
  };

  const transformStep = (ctx: StepContext): void => {
    const result = ctx.physics.characterResult(charId) as unknown as CharacterMoveResult3D | undefined;
    if (result !== undefined) {
      prev = result;
      if (!ledge.climbing && enabled && !parkour.active) {
        // A wall took some of the move: keep only the speed it really had (no speed builds up against a wall).
        if (result.contacts.wall) {
          const ax = result.applied.x / dt;
          const az = result.applied.z / dt;
          if (Math.hypot(ax, az) < Math.hypot(vx, vz)) {
            vx = ax;
            vz = az;
          }
        }
        if (result.contacts.head && vy > 0) {
          vy = 0;
          jumping = false;
        }
      }
    }
    if (S.faceMovement || S.faceView) writeFacing(ctx, charId, yaw);
  };

  /** A run restart: everything as when the module was created (the authored facing, the coyote window full, switched on). */
  const restart = (): void => {
    steer = null;
    vx = 0;
    vz = 0;
    vy = 0;
    yaw = yawOf(rotation);
    coyote = coyoteSteps;
    buffer = 0;
    jumping = false;
    enabled = true;
    ledge.stop();
    prev = undefined;
    climbing = null;
    wallNormal = null;
    wallCoyote = 0;
    wallJumped = false;
    wallLockSteps = 0;
    swim.swimming = false;
    parkour.reset();
    stance.restart();
    running.stop();
  };

  const steering = (): Steering | null => {
    if (steer === null || ledge.climbing) return null;
    const against = wallOf(prev);
    const [toX, toZ] = besideWall(steer.x, steer.z, against);
    return { vx, vz, toX, toZ, wish: [steer.x, steer.z], against, acceleration: S.acceleration * steer.share, deceleration: S.deceleration * steer.share, turn: steer.yaw === null ? (S.faceMovement || S.faceView ? 0 : null) : angleDelta(yaw, steer.yaw), turnSpeed: turnStep * hz };
  };

  return {
    id: charId,
    controllerStep,
    transformStep,
    restart,
    status: (): Character3DStatus => ({ enabled, climbing: ledge.climbing || parkour.active, climbVolume: climbing, swimming: swim.swimming, yaw, stance: stance.current, height: stance.height, parkour: parkour.state(), parkourWay: parkour.way() }),
    steering,
  };
}

/** The registered spec: phases controller and transform, every controller entity as its transform owner. */
export const character3DSpec: SimulationModuleSpec = {
  id: CHARACTER_3D_MODULE_ID,
  phases: ['controller', 'transform'],
  requiresPhysicsPort: true,
  create: createCharacter3DModule,
};
