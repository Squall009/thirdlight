/**
 * Component-level validators shared by the v3/v4 scene and content models
 * (model, behavior, prefab provenance, collider/controller and their physics
 * transform rules; the transform/box/camera field rules).
 *
 * Pure and total: same input → same result, never throws, never reads files.
 */
import { ID_RE } from './validate';

import {
  checkFiniteNumber,
  transformFieldErrors,
  checkVector,
  canonicalTransform,
  fieldMissing,
  fieldType,
  fieldValue,
  idInvalid,
  isPlainObject,
  isValidName,
  MAX_LEN,
  pointerSegment,
  unexpectedField,
  withFound,
} from './validate';
import type { ModelErrorV2 } from './errors';
import { COLLIDER_OPTIONAL_FIELDS, isColliderOptionalField } from './collider-fields';
import { MAX_COLLIDER_EXTENT, colliderShapeParts, limitsError, validateColliderShape } from './collider-shapes';
import { canonicalPlaneField, planeLockOf, validatePlaneLock } from './plane-lock';
import { CONTROLLER_PARKOUR_FIELDS, validateControllerParkour } from './controller-parkour';
import { CONTROLLER_PUSH_FIELDS, CONTROLLER_PUSH_LIMITS } from './controller-push';
import { isPlayerSlot, MAX_PLAYERS } from './players';

export { COLLIDER_3D_LIMITS, COLLIDER_3D_SHAPES, CONVEX_TOL, MAX_COLLIDER_EXTENT, MAX_POLYGON_VERTICES, MIN_POLYGON_AREA, canonicalCollider, canonicalShape, colliderShapeParts, colliderShapePoints, COLLIDER_PRIMITIVE_TYPES, COLLIDER_SHAPE_TYPES } from './collider-shapes';
import type { ColliderShape, ControllerComponent, TransformComponent } from './types-v2';
import { validateLightLayerMask } from './light-layers';
import { validateDecalLayerMask } from './decals';
import { validateLocalLightMode } from './local-lights';
import { validateMeshCoverRules } from './mesh-scatter';
import { modelLodProblems } from './model-lod';
import { validateModelSkeleton } from './parts';
import { validateModelSprings } from './springs';

export const ID_RE_V2 = ID_RE;
export const PROPERTY_KEY_RE = /^[a-z][a-z0-9_]{0,63}$/;

/** How far a quaternion's x and y may stray from 0 and still turn about Z only (a turn within the XY plane). */
export const PLANE_ROTATION_TOLERANCE = 1e-6;

const KNOWN_MODEL_FIELDS = new Set(['asset', 'piece', 'castShadow', 'receiveShadow', 'lightLayers', 'localLights', 'decalLayers', 'occluder', 'seeThrough', 'scatter', 'affectsLighting', 'stamp', 'stampNoCollide', 'lod', 'skeleton', 'springs']);
const KNOWN_MODEL_ASSET_FIELDS = new Set(['assetId']);
const KNOWN_BEHAVIOR_FIELDS = new Set(['behaviorId', 'values']);
const KNOWN_PREFAB_FIELDS = new Set(['prefabId', 'localId']);
const KNOWN_COLLIDER_FIELDS = new Set(['shape']);

const KNOWN_TRANSFORM_FIELDS = new Set(['position', 'rotation', 'scale']);
const KNOWN_BOX_FIELDS = new Set(['size', 'material', 'castShadow', 'receiveShadow', 'lightLayers', 'localLights', 'decalLayers', 'occluder', 'seeThrough']);
const KNOWN_MATERIAL_FIELDS = new Set(['color']);
const KNOWN_CAMERA_FIELDS = new Set(['type', 'fovY', 'near', 'far']);

// ---- small helpers -----------------------------------------------------------


function isPropertyValueShape(v: unknown): boolean {
  if (v === null) return true;
  if (typeof v === 'number') return Number.isFinite(v);
  if (typeof v === 'boolean' || typeof v === 'string') return true;
  if (Array.isArray(v)) {
    return v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
  }
  return false;
}

// ---- components --------------------------------------------------------------

export function validateModelComponent(c: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(c)) {
    errors.push(fieldType(path, c, 'object'));
    return;
  }
  const asset = c['asset'];
  if (asset === undefined) {
    errors.push(fieldMissing(`${path}/asset`, 'asset'));
  } else if (!isPlainObject(asset)) {
    errors.push(fieldType(`${path}/asset`, asset, 'object'));
  } else {
    const assetId = asset['assetId'];
    if (assetId === undefined) {
      errors.push(fieldMissing(`${path}/asset/assetId`, 'assetId'));
    } else if (typeof assetId !== 'string') {
      errors.push(fieldType(`${path}/asset/assetId`, assetId, 'string'));
    } else if (!ID_RE_V2.test(assetId)) {
      errors.push(idInvalid(`${path}/asset/assetId`, assetId));
    }
    for (const k of Object.keys(asset)) {
      if (!KNOWN_MODEL_ASSET_FIELDS.has(k)) {
        errors.push(unexpectedField(`${path}/asset/${pointerSegment(k)}`, k, 'assetId'));
      }
    }
  }
  validateModelPiece(c['piece'], `${path}/piece`, errors);
  validateShadowFlags(c, path, errors);
  validateOccluderFlag(c, path, errors);
  // Whether it is stamped into a voxel world's lighting occupancy (voxel-world.ts; absent: false).
  if (c['affectsLighting'] !== undefined && typeof c['affectsLighting'] !== 'boolean') errors.push(fieldType(`${path}/affectsLighting`, c['affectsLighting'], 'boolean'));
  // `false` keeps it out of a voxel world's prop overlay (absent or true: stamped where the rules say).
  if (c['stamp'] !== undefined && typeof c['stamp'] !== 'boolean') errors.push(fieldType(`${path}/stamp`, c['stamp'], 'boolean'));
  if (c['stampNoCollide'] !== undefined && typeof c['stampNoCollide'] !== 'boolean') errors.push(fieldType(`${path}/stampNoCollide`, c['stampNoCollide'], 'boolean'));
  // Its own switch points in place of its model's (absent: the model's).
  if (c['lod'] !== undefined) errors.push(...modelLodProblems(c['lod'], `${path}/lod`));
  // Ground cover on its upward faces (mesh-scatter.ts; absent: none).
  if (c['scatter'] !== undefined) validateMeshCoverRules(c['scatter'], `${path}/scatter`, errors);
  // Read by nothing; a project that has it keeps it.
  validateModelSkeleton(c['skeleton'], `${path}/skeleton`, errors);
  // How much its hair, cloth and soft tissue swing (absent: as its file says).
  validateModelSprings(c['springs'], `${path}/springs`, errors);
  for (const k of Object.keys(c)) {
    if (!KNOWN_MODEL_FIELDS.has(k)) errors.push(unexpectedField(`${path}/${pointerSegment(k)}`, k, 'asset, piece, castShadow, receiveShadow, lightLayers, localLights, decalLayers, occluder, seeThrough, scatter, affectsLighting, stamp, stampNoCollide, lod, skeleton, springs'));
  }
}

/**
 * Optional `castShadow` / `receiveShadow` booleans of a visible
 * object (box, model, instance set). Absent = true: solid geometry blocks the
 * light and shows the shadows falling on it in any genre; a decal, a glow or a
 * distant backdrop turns them off.
 */
export function validateShadowFlags(c: Record<string, unknown>, path: string, errors: ModelErrorV2[]): void {
  for (const k of ['castShadow', 'receiveShadow'] as const) {
    if (c[k] !== undefined && typeof c[k] !== 'boolean') errors.push(fieldType(`${path}/${k}`, c[k], 'boolean'));
  }
  // The light layers it is in (light-layers.ts; absent: every layer).
  validateLightLayerMask(c['lightLayers'], `${path}/lightLayers`, errors, 1);
  // How local lights reach it (local-lights.ts; absent: its material's mode, else the default for its kind).
  validateLocalLightMode(c['localLights'], `${path}/localLights`, errors);
  // The decal layers projected decals mark it in (decals.ts; absent: every layer, none on a skinned model).
  validateDecalLayerMask(c['decalLayers'], `${path}/decalLayers`, errors, 0);
  // Whether it thins round a subject behind it (see-through.ts; absent: true).
  if (c['seeThrough'] !== undefined && typeof c['seeThrough'] !== 'boolean') errors.push(fieldType(`${path}/seeThrough`, c['seeThrough'], 'boolean'));
}

/**
 * Optional `occluder` of a box or a model: false keeps it from hiding what is
 * behind it from the view (occlusion culling never counts it as an
 * occluder; absent: true, as solid geometry does).
 */
function validateOccluderFlag(c: Record<string, unknown>, path: string, errors: ModelErrorV2[]): void {
  if (c['occluder'] !== undefined && typeof c['occluder'] !== 'boolean') errors.push(fieldType(`${path}/occluder`, c['occluder'], 'boolean'));
}

/**
 * Optional `piece`: one named piece of a multi-piece GLB (the base name of its
 * `<piece>_LOD<n>`/`<piece>_COL` nodes, or a top-level node name). Absent =
 * the whole file.
 */
export function validateModelPiece(piece: unknown, path: string, errors: ModelErrorV2[]): void {
  if (piece === undefined) return;
  if (typeof piece !== 'string') errors.push(fieldType(path, piece, 'string'));
  else if (!isValidName(piece)) {
    errors.push(fieldValue(path, piece, 'string, 1-128 chars, no control characters', 'piece must be 1-128 characters without control characters'));
  }
}

export function validateBehaviorComponent(c: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(c)) {
    errors.push(fieldType(path, c, 'object'));
    return;
  }
  const behaviorId = c['behaviorId'];
  if (behaviorId === undefined) {
    errors.push(fieldMissing(`${path}/behaviorId`, 'behaviorId'));
  } else if (typeof behaviorId !== 'string') {
    errors.push(fieldType(`${path}/behaviorId`, behaviorId, 'string'));
  } else if (!ID_RE_V2.test(behaviorId)) {
    errors.push(idInvalid(`${path}/behaviorId`, behaviorId));
  }
  const values = c['values'];
  if (values === undefined) {
    errors.push(fieldMissing(`${path}/values`, 'values'));
  } else if (!isPlainObject(values)) {
    errors.push(fieldType(`${path}/values`, values, 'object'));
  } else {
    for (const k of Object.keys(values)) {
      if (!PROPERTY_KEY_RE.test(k)) {
        errors.push(
          fieldValue(
            `${path}/values/${pointerSegment(k)}`,
            k,
            'property key ^[a-z][a-z0-9_]{0,63}$',
            'behavior property keys must match the declared key syntax',
          ),
        );
      }
      const v = values[k];
      if (!isPropertyValueShape(v)) {
        errors.push(
          fieldValue(
            `${path}/values/${pointerSegment(k)}`,
            v,
            'number | boolean | string | [number, number, number] | null',
            'behavior property value does not match the seven-type value vocabulary',
          ),
        );
      }
    }
  }
  for (const k of Object.keys(c)) {
    if (!KNOWN_BEHAVIOR_FIELDS.has(k)) {
      errors.push(unexpectedField(`${path}/${pointerSegment(k)}`, k, 'behaviorId, values'));
    }
  }
}

export function validatePrefabProvenance(c: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(c)) {
    errors.push(fieldType(path, c, 'object'));
    return;
  }
  for (const field of ['prefabId', 'localId'] as const) {
    const v = c[field];
    if (v === undefined) {
      errors.push(fieldMissing(`${path}/${field}`, field));
    } else if (typeof v !== 'string') {
      errors.push(fieldType(`${path}/${field}`, v, 'string'));
    } else if (!ID_RE_V2.test(v)) {
      errors.push(idInvalid(`${path}/${field}`, v));
    }
  }
  for (const k of Object.keys(c)) {
    if (!KNOWN_PREFAB_FIELDS.has(k)) {
      errors.push(unexpectedField(`${path}/${pointerSegment(k)}`, k, 'prefabId, localId'));
    }
  }
}

/**
 * Collision layers. A 3D project names up to
 * `MAX_COLLISION_LAYERS` layers in `content.collisionLayers`; together with
 * the implicit "default" layer (every collider without `layers`) they are the
 * 16 membership bits of the physics engine's collision groups. A collider
 * lists the layers it is in; a script query's filter names the layers it
 * sees. The names are identifiers (letters, digits, _; 1–32 characters).
 */
export const DEFAULT_COLLISION_LAYER = 'default';
/** Named layers besides `default`: Rapier's collision groups are 16 bits. */
export const MAX_COLLISION_LAYERS = 15;
const LAYER_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;

/** The project's layer list (`content.collisionLayers`). */
export function validateCollisionLayers(v: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!Array.isArray(v)) {
    errors.push(fieldType(path, v, 'array'));
    return;
  }
  if (v.length > MAX_COLLISION_LAYERS) {
    errors.push(withFound({ code: 'field_value', path, message: `a project names at most ${MAX_COLLISION_LAYERS} collision layers (with "default", 16)`, expected: `at most ${MAX_COLLISION_LAYERS} names` }, v.length));
    return;
  }
  const seen = new Set<string>();
  v.forEach((name, i) => {
    if (typeof name !== 'string' || !LAYER_NAME_RE.test(name)) errors.push(withFound({ code: 'field_value', path: `${path}/${i}`, message: 'a layer name is a letter or _ then up to 31 letters, digits or _', expected: 'an identifier' }, name));
    else if (name === DEFAULT_COLLISION_LAYER) errors.push(withFound({ code: 'field_value', path: `${path}/${i}`, message: '"default" is the implicit layer of every collider without layers; it is not listed', expected: 'another name' }, name));
    else if (seen.has(name)) errors.push(withFound({ code: 'field_value', path: `${path}/${i}`, message: 'layer names are unique', expected: 'a new name' }, name));
    else seen.add(name);
  });
}

/** A collider's `layers` (1–16 unique names; whether they exist is the project composition's check). */
export function validateColliderLayers(v: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!Array.isArray(v) || v.length < 1 || v.length > MAX_COLLISION_LAYERS + 1) {
    errors.push(withFound({ code: 'field_value', path, message: `layers lists 1–${MAX_COLLISION_LAYERS + 1} collision layer names`, expected: 'a list of layer names' }, v));
    return;
  }
  const seen = new Set<string>();
  v.forEach((name, i) => {
    if (typeof name !== 'string' || !LAYER_NAME_RE.test(name)) errors.push(withFound({ code: 'field_value', path: `${path}/${i}`, message: 'a layer name is a letter or _ then up to 31 letters, digits or _', expected: 'an identifier' }, name));
    else if (seen.has(name)) errors.push(withFound({ code: 'field_value', path: `${path}/${i}`, message: 'a collider lists each layer once', expected: 'unique names' }, name));
    else seen.add(name);
  });
}

/** The collider value without its optional fields, for the shape validation. */
export function colliderCore(col: unknown): unknown {
  if (!isPlainObject(col) || !COLLIDER_OPTIONAL_FIELDS.some((k) => col[k] !== undefined)) return col;
  return Object.fromEntries(Object.entries(col).filter(([k]) => !isColliderOptionalField(k)));
}

export function validateColliderComponent(c: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(c)) {
    errors.push(fieldType(path, c, 'object'));
    return;
  }
  const shape = c['shape'];
  if (shape === undefined) {
    errors.push(fieldMissing(`${path}/shape`, 'shape'));
  } else {
    validateColliderShape(shape, `${path}/shape`, errors);
  }
  for (const k of Object.keys(c)) {
    if (!KNOWN_COLLIDER_FIELDS.has(k)) errors.push(unexpectedField(`${path}/${pointerSegment(k)}`, k, 'shape'));
  }
}

/**
 * The default character capsule when a controller carries none —
 * 0.3 m radius and 1.8 m total height (an adult human standing: about 0.6 m
 * across the shoulders, 1.8 m tall), centred on the entity. Every project
 * made before the capsule became data plays with exactly this shape.
 */
export const DEFAULT_CONTROLLER_CAPSULE: Readonly<{ radius: number; height: number; offset: readonly [number, number] }> = Object.freeze({
  radius: 0.3,
  height: 1.8,
  offset: Object.freeze([0, 0]) as readonly [number, number],
});

/** The capsule ranges (m) — far beyond any character, small enough to keep the solver sane. */
export const CAPSULE_LIMITS = Object.freeze({ minRadius: 0.05, maxRadius: 5, minHeight: 0.1, maxHeight: 20, maxOffset: 5 });

/** The capsule centre's offset along Z (a 3D project; the offset's optional third component, else 0). */
export function controllerCapsuleOffsetZ(controller: unknown): number {
  const c = isPlainObject(controller) ? controller['capsule'] : undefined;
  const o = isPlainObject(c) && Array.isArray(c['offset']) ? (c['offset'] as unknown[]) : [];
  return typeof o[2] === 'number' && Number.isFinite(o[2]) ? o[2] : 0;
}

/** The capsule a controller component describes (the default when it has none). */
export function controllerCapsuleOf(controller: unknown): { radius: number; height: number; offset: [number, number] } {
  const c = isPlainObject(controller) ? controller['capsule'] : undefined;
  if (!isPlainObject(c)) return { radius: DEFAULT_CONTROLLER_CAPSULE.radius, height: DEFAULT_CONTROLLER_CAPSULE.height, offset: [0, 0] };
  const o = Array.isArray(c['offset']) ? (c['offset'] as unknown[]) : [0, 0];
  const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  return {
    radius: num(c['radius'], DEFAULT_CONTROLLER_CAPSULE.radius),
    height: num(c['height'], DEFAULT_CONTROLLER_CAPSULE.height),
    offset: [num(o[0], 0), num(o[1], 0)],
  };
}

/**
 * The character's movement tuning when a controller carries none —
 * exactly the values every project played with before they became data (so
 * recorded replays stay valid). Generic
 * reasons: 40 / 60 m/s² reach a 4 m/s run in 0.1 s and stop in under 0.07 s
 * (responsive but not instant, any walking character); 0.05 s coyote time
 * and a 1/15 s (8 steps at 120 Hz) jump buffer are the usual few-frame
 * forgiveness windows; releasing jump early keeps half the upward speed
 * (variable jump height); a 0.1 m ground snap holds a walker on gentle
 * slopes and small bumps; the 0.01 m skin is the physics gap that keeps the
 * character from resting exactly on surfaces; autostep is off (a side-view character
 * climbs by jumping) and climbs 0.25 m (above a 0.18 m stair step) when on.
 */
export const DEFAULT_CONTROLLER_TUNING: Readonly<{
  acceleration: number;
  deceleration: number;
  coyoteTime: number;
  jumpBuffer: number;
  jumpRelease: number;
  groundSnap: number;
  skin: number;
  autostep: boolean;
  autostepHeight: number;
}> = Object.freeze({
  acceleration: 40,
  deceleration: 60,
  coyoteTime: 0.05,
  jumpBuffer: 8 / 120,
  jumpRelease: 0.5,
  groundSnap: 0.1,
  skin: 0.01,
  autostep: false,
  autostepHeight: 0.25,
});

type TuningNumberKey = 'acceleration' | 'deceleration' | 'coyoteTime' | 'jumpBuffer' | 'jumpRelease' | 'groundSnap' | 'skin' | 'autostepHeight';

/** The tuning ranges — wide enough for any character, narrow enough to keep the solver and the step counters sane. */
export const CONTROLLER_TUNING_LIMITS: Readonly<Record<TuningNumberKey, { readonly min: number; readonly max: number }>> = Object.freeze({
  acceleration: { min: 0.1, max: 1000 },
  deceleration: { min: 0.1, max: 1000 },
  coyoteTime: { min: 0, max: 1 },
  jumpBuffer: { min: 0, max: 1 },
  jumpRelease: { min: 0, max: 1 },
  groundSnap: { min: 0, max: 1 },
  skin: { min: 0.001, max: 0.1 },
  autostepHeight: { min: 0.01, max: 2 },
});

/** The controller's tuning fields, in canonical order. */
export const CONTROLLER_TUNING_FIELDS = ['acceleration', 'deceleration', 'coyoteTime', 'jumpBuffer', 'jumpRelease', 'groundSnap', 'skin', 'autostep', 'autostepHeight'] as const;
/**
 * The character's settings when a controller carries none.
 * Genre-neutral reasons: a 2 m/s walk is a brisk human walk (people walk at
 * 1.2–1.5 m/s; a game walks a little faster so a map never drags); half the
 * ground acceleration in the air steers a jump without mid-air U-turns;
 * gravity is the project's (scale 1); most characters can hop, so jumping is
 * on (turn it off for a game that only walks); a 0.3 m step-up climbs a stair
 * riser (0.15–0.2 m) or a kerb without a jump, well below knee height; a
 * ledge climb is off (not every game climbs) and, when on, pulls up onto
 * ledges up to 1.2 m (chest height of the default 1.8 m capsule) in 0.6 s;
 * 720°/s turns a half circle in a quarter second (responsive, never a snap)
 * and the character faces where it moves, not where the camera looks (a game
 * whose character strafes turns "face the view" on); the move input is read relative to
 * the live camera's heading (pushing up walks away from the camera, as most
 * third-person controllers do; `world` reads it along the world axes). Run speed, jump speed and the
 * slope limit are absent: the project's `run_speed`, `jump_velocity` and
 * `max_slope_climb_deg` settings apply.
 */
export const DEFAULT_CHARACTER_3D: Readonly<{
  walkSpeed: number;
  airControl: number;
  gravityScale: number;
  jump: boolean;
  stepHeight: number;
  ledgeClimb: boolean;
  ledgeHeight: number;
  ledgeClimbTime: number;
  turnSpeed: number;
  faceMovement: boolean;
  faceView: boolean;
  runToggle: boolean;
  moveFrame: CharacterMoveFrame;
}> = Object.freeze({
  walkSpeed: 2,
  airControl: 0.5,
  gravityScale: 1,
  jump: true,
  stepHeight: 0.3,
  ledgeClimb: false,
  ledgeHeight: 1.2,
  ledgeClimbTime: 0.6,
  turnSpeed: 720,
  faceMovement: true,
  faceView: false,
  runToggle: false,
  moveFrame: 'view',
});

/**
 * What the 3D character's move input is relative to: `view` — the heading of
 * the live camera of the view (world axes while no camera is live); `world` —
 * the world axes (up pushes along −Z, right along +X) whatever the camera does.
 */
export const CHARACTER_MOVE_FRAMES = ['view', 'world'] as const;
export type CharacterMoveFrame = (typeof CHARACTER_MOVE_FRAMES)[number];

/**
 * How a controller moves (its movement profile; either works free in 3D or
 * locked to a plane):
 * - `character` — a walking character: walk and run speeds, less control in
 *   the air, steps up to `stepHeight`, optional ledge climbs, the slope it
 *   cannot stand on slides it down;
 * - `arcade` — the arcade rules (those of the removed 2D controller): one run speed (the project's
 *   `run_speed`, or `runSpeed`), the acceleration and deceleration on the
 *   ground and in the air alike, a jump cut by releasing early that also ends
 *   the jump's rise, steps climbed only with `autostep` (up to
 *   `autostepHeight`) and the ground snap as set, a character resting on a
 *   slope steeper than the slide angle slides down at the run speed, and it
 *   does not turn to face its movement (absent `faceMovement`). On a plane
 *   the move input's x runs along the plane (+X on a Z plane, −Z on an X
 *   plane: right for a camera on the plane's positive side).
 */
export const CONTROLLER_PROFILES = ['character', 'arcade'] as const;
export type ControllerProfile = (typeof CONTROLLER_PROFILES)[number];

type Character3DNumberKey = 'walkSpeed' | 'runSpeed' | 'airControl' | 'gravityScale' | 'jumpSpeed' | 'slopeLimit' | 'stepHeight' | 'ledgeHeight' | 'ledgeClimbTime' | 'turnSpeed';

/** The 3D settings' ranges (a step-up below 0.01 m is off; a turn speed of 0 turns at once). */
export const CHARACTER_3D_LIMITS: Readonly<Record<Character3DNumberKey, { readonly min: number; readonly max: number }>> = Object.freeze({
  walkSpeed: { min: 0, max: 50 },
  runSpeed: { min: 0, max: 50 },
  airControl: { min: 0, max: 1 },
  gravityScale: { min: 0, max: 10 },
  jumpSpeed: { min: 0, max: 50 },
  slopeLimit: { min: 1, max: 89 },
  stepHeight: { min: 0, max: 1 },
  ledgeHeight: { min: 0.1, max: 5 },
  ledgeClimbTime: { min: 0.05, max: 5 },
  turnSpeed: { min: 0, max: 36000 },
});

/** The 3D character fields, in canonical order (after the tuning fields). */
export const CONTROLLER_3D_FIELDS = ['walkSpeed', 'runSpeed', 'airControl', 'gravityScale', 'jump', 'jumpSpeed', 'slopeLimit', 'stepHeight', 'ledgeClimb', 'ledgeHeight', 'ledgeClimbTime', 'turnSpeed', 'faceMovement', 'moveFrame', 'profile'] as const;
const CONTROLLER_3D_BOOLEANS: readonly string[] = ['jump', 'ledgeClimb', 'faceMovement'];

/**
 * The input actions the controller reads (frame version 2 has no
 * fixed move/jump channels). Defaults `move` and `jump`: the names of the
 * default input actions every new project has (any genre's walking
 * character moves and jumps with them); a project may point its character at
 * other actions. Several player controllers (local co-op) each name their
 * own (`move_p2`, …), bound to that player's keys or gamepad (a binding's
 * `pad`). `runAction` (3D: held, it runs) defaults to `run`.
 */
export const CONTROLLER_ACTION_FIELDS = ['moveAction', 'jumpAction', 'runAction'] as const;
export const CONTROLLER_ACTION_DEFAULTS = Object.freeze({ moveAction: 'move', jumpAction: 'jump', runAction: 'run' });
const CONTROLLER_ACTION_RE = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;

/** The action names a controller reads (each absent field at its default). */
export function controllerActionsOf(controller: unknown): { move: string; jump: string; run: string } {
  const c = isPlainObject(controller) ? controller : {};
  const name = (k: (typeof CONTROLLER_ACTION_FIELDS)[number]): string => (typeof c[k] === 'string' && CONTROLLER_ACTION_RE.test(c[k] as string) ? (c[k] as string) : CONTROLLER_ACTION_DEFAULTS[k]);
  return { move: name('moveAction'), jump: name('jumpAction'), run: name('runAction') };
}

/**
 * Climbing and walls (both dimensions). Climbing needs no switch:
 * a character climbs only inside a `climbVolume` (a scene without one plays
 * as before). Wall slide and wall jump are off by default (not every game
 * clings to walls). Genre-neutral reasons: a 2 m/s climb is the default 3D
 * walk (half the default run: a ladder or a net is slower than running on the
 * ground); a 2 m/s wall slide is a controlled slip, a fifteenth of the
 * default 30 m/s fall cap; a wall jump leaves at the run speed and the jump
 * speed (absent: the character's own, so it matches its normal jump).
 */
export const DEFAULT_CONTROLLER_MOVEMENT: Readonly<{ climbSpeed: number; wallSlide: boolean; wallSlideSpeed: number; wallJump: boolean }> = Object.freeze({
  climbSpeed: 2,
  wallSlide: false,
  wallSlideSpeed: 2,
  wallJump: false,
});
/** The climb and wall fields' ranges (m/s). */
export const CONTROLLER_MOVEMENT_LIMITS: Readonly<Record<'climbSpeed' | 'wallSlideSpeed' | 'wallJumpAway' | 'wallJumpUp' | 'wallJumpLock', { readonly min: number; readonly max: number }>> = Object.freeze({
  climbSpeed: { min: 0.1, max: 50 },
  wallSlideSpeed: { min: 0, max: 50 },
  wallJumpAway: { min: 0, max: 50 },
  wallJumpUp: { min: 0, max: 50 },
  /** s: how long a wall jump keeps the input from steering (absent: until the top of the jump). */
  wallJumpLock: { min: 0, max: 5 },
});
/** The climb and wall fields, in canonical order (after the action names). */
export const CONTROLLER_MOVEMENT_FIELDS = ['climbSpeed', 'climbAction', 'wallSlide', 'wallSlideSpeed', 'wallJump', 'wallJumpAway', 'wallJumpUp', 'wallJumpLock'] as const;
const CONTROLLER_MOVEMENT_BOOLEANS: readonly string[] = ['wallSlide', 'wallJump'];

/** The resolved climb and wall settings (`wallJumpAway`/`wallJumpUp` absent: the caller's run and jump speeds). */
export interface ControllerMovementSettings {
  climbSpeed: number;
  /** The input action whose value (an axis1d) or y (an axis2d) climbs; null: the move action's y. */
  climbAction: string | null;
  wallSlide: boolean;
  wallSlideSpeed: number;
  wallJump: boolean;
  wallJumpAway: number | null;
  wallJumpUp: number | null;
  /** Seconds the input does not steer after a wall jump (null: until the top of the jump). A landing always ends it. */
  wallJumpLock: number | null;
}

/** The climb and wall settings a controller describes (each absent field at its default). */
export function controllerMovementOf(controller: unknown): ControllerMovementSettings {
  const c = isPlainObject(controller) ? controller : {};
  const d = DEFAULT_CONTROLLER_MOVEMENT;
  const num = (k: string): number | null => (typeof c[k] === 'number' && Number.isFinite(c[k]) ? (c[k] as number) : null);
  const bool = (k: string, fallback: boolean): boolean => (typeof c[k] === 'boolean' ? (c[k] as boolean) : fallback);
  return {
    climbSpeed: num('climbSpeed') ?? d.climbSpeed,
    climbAction: typeof c['climbAction'] === 'string' && CONTROLLER_ACTION_RE.test(c['climbAction'] as string) ? (c['climbAction'] as string) : null,
    wallSlide: bool('wallSlide', d.wallSlide),
    wallSlideSpeed: num('wallSlideSpeed') ?? d.wallSlideSpeed,
    wallJump: bool('wallJump', d.wallJump),
    wallJumpAway: num('wallJumpAway'),
    wallJumpUp: num('wallJumpUp'),
    wallJumpLock: num('wallJumpLock'),
  };
}

/**
 * Swimming (both dimensions). Needs no switch: a character swims only where a
 * fluid over its feet is deep enough, so a scene without one plays as before.
 * Genre-neutral reasons: it swims where the fluid stands at 0.6 of its height
 * over its feet (a walker wades to the chest, and past it the ground no longer
 * carries it); it floats with 0.75 of its height under the surface (head and
 * shoulders out); it swims at 2 m/s, the default climb speed (slower than the
 * default run, as moving through water is); and it pulls itself out onto a
 * bank whose top is up to 1 m over the surface (about an arm's reach from a
 * floating height), over its ledge climb time.
 */
export const DEFAULT_CONTROLLER_SWIM: Readonly<{ swimDepth: number; swimFloat: number; swimSpeed: number; swimClimbOut: number }> = Object.freeze({
  swimDepth: 0.6,
  swimFloat: 0.75,
  swimSpeed: 2,
  swimClimbOut: 1,
});
/** The swim fields' ranges (shares of the capsule's height; m/s; m). */
export const CONTROLLER_SWIM_LIMITS: Readonly<Record<'swimDepth' | 'swimFloat' | 'swimSpeed' | 'swimClimbOut', { readonly min: number; readonly max: number }>> = Object.freeze({
  swimDepth: { min: 0.2, max: 1 },
  swimFloat: { min: 0.2, max: 1 },
  swimSpeed: { min: 0.1, max: 50 },
  swimClimbOut: { min: 0, max: 5 },
});
/** The swim fields, in canonical order (after the climb and wall fields). */
export const CONTROLLER_SWIM_FIELDS = ['swimDepth', 'swimFloat', 'swimSpeed', 'swimClimbOut'] as const;

/** The resolved swim settings. */
export interface ControllerSwimSettings {
  /** Share of its height the fluid stands over its feet where it starts swimming. */
  swimDepth: number;
  /** Share of its height under the surface while it floats. */
  swimFloat: number;
  /** m/s. */
  swimSpeed: number;
  /** m: the highest bank over the surface it climbs out onto. */
  swimClimbOut: number;
}

/** The swim settings a controller describes (each absent field at its default). */
export function controllerSwimOf(controller: unknown): ControllerSwimSettings {
  const c = isPlainObject(controller) ? controller : {};
  const d = DEFAULT_CONTROLLER_SWIM;
  const num = (k: keyof ControllerSwimSettings): number => (typeof c[k] === 'number' && Number.isFinite(c[k]) ? (c[k] as number) : d[k]);
  return { swimDepth: num('swimDepth'), swimFloat: num('swimFloat'), swimSpeed: num('swimSpeed'), swimClimbOut: num('swimClimbOut') };
}

/**
 * Stances: a character stands, crouches or lies down (prone). Crouching and lying down are off by default (not every
 * game has them), so a character without them moves as before. In each it is lower (its feet stay where they are, so it
 * passes under what is over its head) and slower, and it gets up only where it has room.
 * Genre-neutral reasons, for the default 1.8 m capsule: a crouching adult is about two thirds as tall (1.2 m) and moves
 * at half the default walk; one lying down takes about 0.6 m (the default capsule's lowest: twice its radius) and
 * crawls at a quarter of it. A crouch is held (it lasts as long as the need for it), lying down is switched (nobody
 * holds a key for minutes). A quarter of a second from one stance to the next is as fast as people duck.
 */
export const CONTROLLER_STANCES = ['stand', 'crouch', 'prone'] as const;
export type ControllerStance = (typeof CONTROLLER_STANCES)[number];
export const DEFAULT_CONTROLLER_STANCE: Readonly<{
  crouch: boolean;
  crouchHeight: number;
  crouchSpeed: number;
  crouchToggle: boolean;
  crouchAction: string;
  prone: boolean;
  proneHeight: number;
  proneSpeed: number;
  proneToggle: boolean;
  proneAction: string;
  stanceTime: number;
}> = Object.freeze({
  crouch: false,
  crouchHeight: 1.2,
  crouchSpeed: 1,
  crouchToggle: false,
  crouchAction: 'crouch',
  prone: false,
  proneHeight: 0.6,
  proneSpeed: 0.5,
  proneToggle: true,
  proneAction: 'prone',
  stanceTime: 0.25,
});
/** The stance fields' ranges (m, m/s, s; a stance time of 0 changes at once). */
export const CONTROLLER_STANCE_LIMITS: Readonly<Record<'crouchHeight' | 'crouchSpeed' | 'proneHeight' | 'proneSpeed' | 'stanceTime', { readonly min: number; readonly max: number }>> = Object.freeze({
  crouchHeight: { min: CAPSULE_LIMITS.minHeight, max: CAPSULE_LIMITS.maxHeight },
  crouchSpeed: { min: 0, max: 50 },
  proneHeight: { min: CAPSULE_LIMITS.minHeight, max: CAPSULE_LIMITS.maxHeight },
  proneSpeed: { min: 0, max: 50 },
  stanceTime: { min: 0, max: 5 },
});
/** The stance fields, in canonical order (after the swim fields). */
export const CONTROLLER_STANCE_FIELDS = ['crouch', 'crouchHeight', 'crouchSpeed', 'crouchToggle', 'crouchAction', 'prone', 'proneHeight', 'proneSpeed', 'proneToggle', 'proneAction', 'stanceTime'] as const;
/** How it faces, in canonical order (after the stance fields). */
export const CONTROLLER_FACING_FIELDS = ['faceView'] as const;
/** How it runs, in canonical order (after how it faces): the character profile's run input switches the run on and off. */
export const CONTROLLER_RUN_FIELDS = ['runToggle'] as const;
/** Who drives it, in canonical order (after how it runs): the slot of a player of the game (players.ts; absent: the first). */
export const CONTROLLER_PLAYER_FIELDS = ['player'] as const;
const CONTROLLER_STANCE_BOOLEANS: readonly string[] = ['crouch', 'crouchToggle', 'prone', 'proneToggle'];
const CONTROLLER_STANCE_ACTIONS: readonly string[] = ['crouchAction', 'proneAction'];

/** One low stance of a controller. */
export interface ControllerLowStance {
  /** m: the capsule's whole height in it. */
  height: number;
  /** m/s. */
  speed: number;
  /** A press of its input switches it on and off (false: it lasts while the input is held). */
  toggle: boolean;
  /** The input action that asks for it. */
  action: string;
}

/** The stances a controller describes besides standing (null: it does not have that one). */
export interface ControllerStanceSettings {
  crouch: ControllerLowStance | null;
  prone: ControllerLowStance | null;
  /** Seconds from one stance to another. */
  time: number;
}

/**
 * The stances a controller describes (each absent field at its default). A low stance is no lower than its capsule can
 * be (twice the radius) and no higher than the capsule standing.
 */
export function controllerStancesOf(controller: unknown): ControllerStanceSettings {
  const c = isPlainObject(controller) ? controller : {};
  const d = DEFAULT_CONTROLLER_STANCE;
  const capsule = controllerCapsuleOf(controller);
  const num = (k: keyof typeof CONTROLLER_STANCE_LIMITS): number => (typeof c[k] === 'number' && Number.isFinite(c[k]) ? (c[k] as number) : d[k]);
  const low = (kind: 'crouch' | 'prone'): ControllerLowStance | null => {
    if (c[kind] !== true) return null;
    const action = c[`${kind}Action`];
    const toggle = c[`${kind}Toggle`];
    return {
      height: Math.min(capsule.height, Math.max(2 * capsule.radius, num(`${kind}Height`))),
      speed: num(`${kind}Speed`),
      toggle: typeof toggle === 'boolean' ? toggle : d[`${kind}Toggle`],
      action: typeof action === 'string' && CONTROLLER_ACTION_RE.test(action) ? action : d[`${kind}Action`],
    };
  };
  return { crouch: low('crouch'), prone: low('prone'), time: num('stanceTime') };
}

/** Every v4 controller field, in canonical order. */
export const CONTROLLER_FIELDS: readonly string[] = ['capsule', ...CONTROLLER_TUNING_FIELDS, ...CONTROLLER_3D_FIELDS, ...CONTROLLER_ACTION_FIELDS, ...CONTROLLER_MOVEMENT_FIELDS, ...CONTROLLER_SWIM_FIELDS, ...CONTROLLER_STANCE_FIELDS, ...CONTROLLER_PARKOUR_FIELDS, ...CONTROLLER_PUSH_FIELDS, ...CONTROLLER_FACING_FIELDS, ...CONTROLLER_RUN_FIELDS, ...CONTROLLER_PLAYER_FIELDS, 'plane'];

/** The resolved 3D character settings (the controller's data, else the defaults and the project settings). */
export interface Character3DSettings {
  walkSpeed: number;
  runSpeed: number;
  acceleration: number;
  deceleration: number;
  airControl: number;
  /** m/s² along Y (negative: down) — the project's `gravity_y` × `gravityScale`. */
  gravityY: number;
  /** m/s (negative), the project's `max_fall_speed`. */
  maxFallSpeed: number;
  jump: boolean;
  jumpSpeed: number;
  coyoteTime: number;
  jumpBuffer: number;
  jumpRelease: number;
  /** Degrees: the steepest walkable slope. */
  slopeLimit: number;
  /** m: the ground snap distance the port uses — at least the step-up height (a character that climbs a riser walks down it too). */
  groundSnap: number;
  skin: number;
  /** m, 0 = off. */
  stepHeight: number;
  ledgeClimb: boolean;
  ledgeHeight: number;
  ledgeClimbTime: number;
  /** Degrees per second, 0 = at once. */
  turnSpeed: number;
  faceMovement: boolean;
  /** It faces where the live camera looks while that camera follows it. */
  faceView: boolean;
  /** A press of the run input switches the run on and off; letting go of the move input ends it. */
  runToggle: boolean;
  moveFrame: CharacterMoveFrame;
  profile: ControllerProfile;
}

/**
 * The tolerance of a support normal tested against an angle's cosine (is a
 * contact ground, too steep to stand on): the physics port's grounding and
 * the controller's slide and climb tests use the same one.
 */
export const GROUND_NORMAL_TOLERANCE = 1e-6;

/**
 * The 3D character settings a controller describes, with the
 * project settings it defers to (`run_speed`, `jump_velocity`, `gravity_y`,
 * `max_fall_speed`, `max_slope_climb_deg`).
 */
export function character3DSettingsOf(controller: unknown, settings: { run_speed: number; jump_velocity: number; gravity_y: number; max_fall_speed: number; max_slope_climb_deg: number }): Character3DSettings {
  const c = isPlainObject(controller) ? controller : {};
  const t = controllerTuningOf(controller);
  const d = DEFAULT_CHARACTER_3D;
  const num = (k: string, fallback: number): number => {
    const v = c[k];
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  };
  const bool = (k: string, fallback: boolean): boolean => (typeof c[k] === 'boolean' ? (c[k] as boolean) : fallback);
  const profile: ControllerProfile = c['profile'] === 'arcade' ? 'arcade' : 'character';
  // The arcade profile steps up only with autostep (its own height) and keeps its ground snap as set.
  const stepHeight = profile === 'arcade' ? (t.autostep ? t.autostepHeight : 0) : num('stepHeight', d.stepHeight);
  return {
    walkSpeed: num('walkSpeed', d.walkSpeed),
    runSpeed: num('runSpeed', settings.run_speed),
    acceleration: t.acceleration,
    deceleration: t.deceleration,
    airControl: num('airControl', d.airControl),
    gravityY: settings.gravity_y * num('gravityScale', d.gravityScale),
    maxFallSpeed: settings.max_fall_speed,
    jump: bool('jump', d.jump),
    jumpSpeed: num('jumpSpeed', settings.jump_velocity),
    coyoteTime: t.coyoteTime,
    jumpBuffer: t.jumpBuffer,
    jumpRelease: t.jumpRelease,
    slopeLimit: num('slopeLimit', settings.max_slope_climb_deg),
    groundSnap: profile === 'arcade' ? t.groundSnap : Math.min(1, Math.max(t.groundSnap, stepHeight)),
    skin: t.skin,
    stepHeight: stepHeight >= 0.01 ? stepHeight : 0,
    ledgeClimb: bool('ledgeClimb', d.ledgeClimb),
    ledgeHeight: num('ledgeHeight', d.ledgeHeight),
    ledgeClimbTime: num('ledgeClimbTime', d.ledgeClimbTime),
    turnSpeed: num('turnSpeed', d.turnSpeed),
    faceMovement: bool('faceMovement', profile === 'arcade' ? false : d.faceMovement),
    faceView: bool('faceView', d.faceView),
    runToggle: bool('runToggle', d.runToggle),
    moveFrame: (CHARACTER_MOVE_FRAMES as readonly unknown[]).includes(c['moveFrame']) ? (c['moveFrame'] as CharacterMoveFrame) : d.moveFrame,
    profile,
  };
}

/** The tuning a controller component describes (each absent field at its default). */
export function controllerTuningOf(controller: unknown): { -readonly [K in keyof typeof DEFAULT_CONTROLLER_TUNING]: (typeof DEFAULT_CONTROLLER_TUNING)[K] } {
  const c = isPlainObject(controller) ? controller : {};
  const d = DEFAULT_CONTROLLER_TUNING;
  const num = (k: TuningNumberKey): number => {
    const v = c[k];
    return typeof v === 'number' && Number.isFinite(v) ? v : d[k];
  };
  return {
    acceleration: num('acceleration'),
    deceleration: num('deceleration'),
    coyoteTime: num('coyoteTime'),
    jumpBuffer: num('jumpBuffer'),
    jumpRelease: num('jumpRelease'),
    groundSnap: num('groundSnap'),
    skin: num('skin'),
    autostep: typeof c['autostep'] === 'boolean' ? (c['autostep'] as boolean) : d.autostep,
    autostepHeight: num('autostepHeight'),
  };
}

/** The canonical controller, rebuilt field by field (the capsule's radius, height and optional offset, then the tuning fields present). */
export function canonicalController(controller: unknown): ControllerComponent {
  const src = isPlainObject(controller) ? controller : {};
  const c = src['capsule'];
  const out: Record<string, unknown> = {};
  if (isPlainObject(c)) {
    const o = c['offset'];
    out['capsule'] = {
      radius: c['radius'] as number,
      height: c['height'] as number,
      ...(Array.isArray(o) ? { offset: (o.length === 3 ? [o[0] as number, o[1] as number, o[2] as number] : [o[0] as number, o[1] as number]) as [number, number] } : {}),
    };
  }
  for (const k of CONTROLLER_TUNING_FIELDS) if (src[k] !== undefined) out[k] = src[k];
  // The 3D character fields (absent keeps the old canonical bytes).
  for (const k of CONTROLLER_3D_FIELDS) if (src[k] !== undefined) out[k] = src[k];
  // The action names (absent keeps the old canonical bytes).
  for (const k of CONTROLLER_ACTION_FIELDS) if (src[k] !== undefined) out[k] = src[k];
  // Climbing and walls (absent keeps the old canonical bytes).
  for (const k of CONTROLLER_MOVEMENT_FIELDS) if (src[k] !== undefined) out[k] = src[k];
  // Swimming (absent keeps the old canonical bytes).
  for (const k of CONTROLLER_SWIM_FIELDS) if (src[k] !== undefined) out[k] = src[k];
  // Stances (absent keeps the old canonical bytes).
  for (const k of CONTROLLER_STANCE_FIELDS) if (src[k] !== undefined) out[k] = src[k];
  // Ledges, walls and obstacles (absent keeps the old canonical bytes).
  for (const k of CONTROLLER_PARKOUR_FIELDS) if (src[k] !== undefined) out[k] = src[k];
  // Weight and push strength (absent keeps the old canonical bytes).
  for (const k of CONTROLLER_PUSH_FIELDS) if (src[k] !== undefined) out[k] = src[k];
  // How it faces (absent keeps the old canonical bytes).
  for (const k of CONTROLLER_FACING_FIELDS) if (src[k] !== undefined) out[k] = src[k];
  // How it runs (absent keeps the old canonical bytes).
  for (const k of CONTROLLER_RUN_FIELDS) if (src[k] !== undefined) out[k] = src[k];
  // Who drives it (absent keeps the old canonical bytes).
  for (const k of CONTROLLER_PLAYER_FIELDS) if (src[k] !== undefined) out[k] = src[k];
  // The plane lock (absent: the scene's default, and the old canonical bytes; null: free).
  const plane = canonicalPlaneField(src);
  if (plane.plane !== undefined) out['plane'] = plane.plane;
  return out as ControllerComponent;
}

export function validateControllerComponent(c: unknown, path: string, errors: ModelErrorV2[], version: 2 | 3 | 4 = 2): void {
  if (!isPlainObject(c)) {
    errors.push(fieldType(path, c, 'object'));
    return;
  }
  for (const k of Object.keys(c)) {
    if (CONTROLLER_FIELDS.includes(k) && version === 4) continue;
    errors.push(unexpectedField(`${path}/${pointerSegment(k)}`, k, version === 4 ? CONTROLLER_FIELDS.join(', ') : '{} (no fields before v4)'));
  }
  if (version !== 4) return;
  // The movement tuning.
  for (const [key, lim] of Object.entries(CONTROLLER_TUNING_LIMITS)) {
    const v = c[key];
    if (v === undefined) continue;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < lim.min || v > lim.max) {
      errors.push(fieldValue(`${path}/${key}`, v, `a number ${lim.min}-${lim.max}`, `controller ${key} must be ${lim.min}-${lim.max}`));
    }
  }
  if (c['autostep'] !== undefined && typeof c['autostep'] !== 'boolean') errors.push(fieldType(`${path}/autostep`, c['autostep'], 'boolean'));
  // The 3D character settings (validated in every project; only a 3D project reads them).
  for (const [key, lim] of Object.entries(CHARACTER_3D_LIMITS)) {
    const v = c[key];
    if (v === undefined) continue;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < lim.min || v > lim.max) {
      errors.push(fieldValue(`${path}/${key}`, v, `a number ${lim.min}-${lim.max}`, `controller ${key} must be ${lim.min}-${lim.max}`));
    }
  }
  for (const key of CONTROLLER_3D_BOOLEANS) if (c[key] !== undefined && typeof c[key] !== 'boolean') errors.push(fieldType(`${path}/${key}`, c[key], 'boolean'));
  if (c['moveFrame'] !== undefined && !(CHARACTER_MOVE_FRAMES as readonly unknown[]).includes(c['moveFrame'])) errors.push(fieldValue(`${path}/moveFrame`, c['moveFrame'], CHARACTER_MOVE_FRAMES.join(' | '), 'controller moveFrame is view or world'));
  if (c['profile'] !== undefined && !(CONTROLLER_PROFILES as readonly unknown[]).includes(c['profile'])) errors.push(fieldValue(`${path}/profile`, c['profile'], CONTROLLER_PROFILES.join(' | '), 'controller profile is character or arcade'));
  // Climbing and walls.
  for (const [key, lim] of Object.entries(CONTROLLER_MOVEMENT_LIMITS)) {
    const v = c[key];
    if (v === undefined) continue;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < lim.min || v > lim.max) {
      errors.push(fieldValue(`${path}/${key}`, v, `a number ${lim.min}-${lim.max}`, `controller ${key} must be ${lim.min}-${lim.max}`));
    }
  }
  for (const key of CONTROLLER_MOVEMENT_BOOLEANS) if (c[key] !== undefined && typeof c[key] !== 'boolean') errors.push(fieldType(`${path}/${key}`, c[key], 'boolean'));
  // Swimming.
  for (const [key, lim] of Object.entries(CONTROLLER_SWIM_LIMITS)) {
    const v = c[key];
    if (v === undefined) continue;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < lim.min || v > lim.max) {
      errors.push(fieldValue(`${path}/${key}`, v, `a number ${lim.min}-${lim.max}`, `controller ${key} must be ${lim.min}-${lim.max}`));
    }
  }
  // Stances.
  for (const [key, lim] of Object.entries(CONTROLLER_STANCE_LIMITS)) {
    const v = c[key];
    if (v === undefined) continue;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < lim.min || v > lim.max) {
      errors.push(fieldValue(`${path}/${key}`, v, `a number ${lim.min}-${lim.max}`, `controller ${key} must be ${lim.min}-${lim.max}`));
    }
  }
  // Weight and push strength.
  for (const [key, lim] of Object.entries(CONTROLLER_PUSH_LIMITS)) {
    const v = c[key];
    if (v === undefined) continue;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < lim.min || v > lim.max) {
      errors.push(fieldValue(`${path}/${key}`, v, `a number ${lim.min}-${lim.max}`, `controller ${key} must be ${lim.min}-${lim.max}`));
    }
  }
  for (const key of [...CONTROLLER_STANCE_BOOLEANS, ...CONTROLLER_FACING_FIELDS, ...CONTROLLER_RUN_FIELDS]) if (c[key] !== undefined && typeof c[key] !== 'boolean') errors.push(fieldType(`${path}/${key}`, c[key], 'boolean'));
  validatePlaneLock(c['plane'], `${path}/plane`, errors);
  // The player who drives it.
  if (c['player'] !== undefined && !isPlayerSlot(c['player'])) errors.push(fieldValue(`${path}/player`, c['player'], `an integer 1-${MAX_PLAYERS}`, 'controller player is the slot of a player of the game'));
  // Ledges, walls and obstacles.
  validateControllerParkour(c, path, errors);
  // The input actions it reads.
  for (const key of [...CONTROLLER_ACTION_FIELDS, ...CONTROLLER_STANCE_ACTIONS, 'climbAction', 'letGoAction']) {
    const v = c[key];
    if (v !== undefined && (typeof v !== 'string' || !CONTROLLER_ACTION_RE.test(v))) errors.push(fieldValue(`${path}/${key}`, v, 'an input action name (a letter or _, then up to 31 letters, digits or _)', `controller ${key} names an input action`));
  }
  if (c['capsule'] !== undefined) validateCapsule(c['capsule'], `${path}/capsule`, errors);
}

/** A character's capsule {radius, height, offset?} (a controller's own, or what a model asset brings for one). */
export function validateCapsule(capsule: unknown, cp: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(capsule)) {
    errors.push(fieldType(cp, capsule, 'object { radius, height, offset? }'));
    return;
  }
  for (const k of Object.keys(capsule)) {
    if (k !== 'radius' && k !== 'height' && k !== 'offset') errors.push(unexpectedField(`${cp}/${pointerSegment(k)}`, k, 'radius, height, offset'));
  }
  const L = CAPSULE_LIMITS;
  const range = (key: 'radius' | 'height', min: number, max: number): number | null => {
    const v = capsule[key];
    if (v === undefined) {
      errors.push(fieldMissing(`${cp}/${key}`, key));
      return null;
    }
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) {
      errors.push(fieldValue(`${cp}/${key}`, v, `a number ${min}-${max} (m)`, `capsule ${key} must be ${min}-${max} m`));
      return null;
    }
    return v;
  };
  const radius = range('radius', L.minRadius, L.maxRadius);
  const height = range('height', L.minHeight, L.maxHeight);
  if (radius !== null && height !== null && height < 2 * radius) {
    errors.push(fieldValue(`${cp}/height`, height, `>= 2 x radius (${2 * radius})`, 'the capsule height includes both end caps, so it is at least twice the radius'));
  }
  const offset = capsule['offset'];
  if (offset !== undefined) {
    // An optional third component (z): the capsule's place in depth.
    const ok = Array.isArray(offset) && (offset.length === 2 || offset.length === 3) && offset.every((v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= L.maxOffset);
    if (!ok) errors.push(fieldValue(`${cp}/offset`, offset, `[x, y] or [x, y, z], each within ±${L.maxOffset} m`, 'capsule offset is [x, y] (or [x, y, z]) in metres from the entity origin'));
  }
}

// ---- component registry, conflicts, physics transforms -----------------------

function effectiveTransform(comps: Record<string, unknown>): TransformComponent {
  return canonicalTransform(comps['transform']);
}

export function validatePhysicsTransform(
  comps: Record<string, unknown>,
  parentId: unknown,
  path: string,
  hasController: boolean,
  errors: ModelErrorV2[],
  /**
   * `true` for a v2/v3 document, whose physics was the old plane: its rules
   * (unit scale, rotation about Z only) are kept for those formats until
   * the upgrade moves them on. A v4 scene's rules are the project-level ones
   * (`physicsScaleErrors`, `physicsRotationErrors`).
   */
  legacyPlane = true,
): void {
  // A collider may sit on a child and follows its parent; the character's
  // body and a mover's are posed in world space by their own systems, so
  // those stay roots.
  if (typeof parentId === 'string' && (hasController || comps['mover'] !== undefined)) {
    errors.push(
      withFound(
        {
          code: 'physics_transform_unsupported',
          path: `${path}`,
          message: hasController ? 'the controller entity must be a root (parentId absent or null)' : "a mover's collider entity must be a root (parentId absent or null); a collider on its child follows it",
          reason: 'parented',
          expected: 'parentId absent or null',
        },
        parentId,
      ),
    );
  }
  if (legacyPlane) legacyPlaneTransformErrors(comps, path, hasController, errors);
}

const scaleError = (path: string, scale: unknown, message: string, expected: string): ModelErrorV2 =>
  withFound({ code: 'physics_transform_unsupported', path: `${path}/transform/scale`, message, reason: 'scale', expected }, scale);
const uprightError = (path: string, rotation: unknown): ModelErrorV2 =>
  withFound({ code: 'physics_transform_unsupported', path: `${path}/transform/rotation`, message: 'the controller entity must be upright (identity rotation)', reason: 'upright', expected: '[0, 0, 0, 1]' }, rotation);

/** A v2/v3 document's old plane rules: unit scale, rotated about Z only, the controller upright. */
function legacyPlaneTransformErrors(comps: Record<string, unknown>, path: string, hasController: boolean, errors: ModelErrorV2[]): void {
  const t = effectiveTransform(comps);
  const [sx, sy, sz] = t.scale;
  if (sx !== 1 || sy !== 1 || sz !== 1) errors.push(scaleError(path, t.scale, 'a physics-bearing entity must be at unit scale [1, 1, 1]', '[1, 1, 1]'));
  const [qx, qy, qz, qw] = t.rotation;
  if (Math.abs(qx) > PLANE_ROTATION_TOLERANCE || Math.abs(qy) > PLANE_ROTATION_TOLERANCE) {
    errors.push(
      withFound(
        {
          code: 'physics_transform_unsupported',
          path: `${path}/transform/rotation`,
          message: 'a physics-bearing entity may be rotated about the Z axis only',
          reason: 'rotation',
          expected: `[x, y, z, w] with |x| <= ${PLANE_ROTATION_TOLERANCE} and |y| <= ${PLANE_ROTATION_TOLERANCE}`,
        },
        t.rotation,
      ),
    );
  } else if (hasController && !(qz === 0 && qw === 1)) errors.push(uprightError(path, t.rotation));
}

/**
 * The scale rule of a physics-bearing entity: a box, hull or mesh collider
 * takes any positive scale per axis (applied to its shape along the
 * entity's axes), a sphere, capsule or cylinder a positive uniform one (a
 * non-uniformly scaled sphere is no sphere); a controller stays at unit scale.
 */
export function physicsScaleErrors(comps: Record<string, unknown>, path: string, hasController: boolean, errors: ModelErrorV2[]): void {
  const t = effectiveTransform(comps);
  const [sx, sy, sz] = t.scale;
  if (sx === 1 && sy === 1 && sz === 1) return;
  if (hasController) {
    errors.push(scaleError(path, t.scale, 'a physics-bearing entity must be at unit scale [1, 1, 1]', '[1, 1, 1]'));
    return;
  }
  const shape = isPlainObject(comps['collider']) ? (comps['collider'] as Record<string, unknown>)['shape'] : undefined;
  const roundPart = colliderShapeParts(shape).find((p) => p['type'] === 'sphere' || p['type'] === 'capsule' || p['type'] === 'cylinder');
  const type = roundPart !== undefined ? roundPart['type'] : isPlainObject(shape) ? shape['type'] : undefined;
  // A compound holding a sphere or a capsule scales uniformly too.
  const round = roundPart !== undefined;
  const positive = sx > 0 && sy > 0 && sz > 0;
  if (positive && (!round || (sx === sy && sy === sz))) return;
  errors.push(scaleError(path, t.scale, round ? `a ${String(type)} collider takes a positive uniform scale [s, s, s]` : 'a collider takes a positive scale on every axis', round ? '[s, s, s], s > 0' : '[x, y, z], each > 0'));
}

/** The rotation rule of a physics-bearing entity: a collider takes any rotation; the controller stays upright (the capsule stands along Y). */
export function physicsRotationErrors(comps: Record<string, unknown>, path: string, hasController: boolean, errors: ModelErrorV2[]): void {
  const t = effectiveTransform(comps);
  const [qx, qy, qz, qw] = t.rotation;
  if (hasController && !(qx === 0 && qy === 0 && qz === 0 && qw === 1)) errors.push(uprightError(path, t.rotation));
}

/** `transform` field validation for the v2 registry (the same rules as the scene transform). */
export function validateTransformV2(t: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(t)) {
    errors.push(fieldType(path, t, 'object'));
    return;
  }
  errors.push(...transformFieldErrors<ModelErrorV2>(t, path));
  for (const k of Object.keys(t)) {
    if (!KNOWN_TRANSFORM_FIELDS.has(k)) errors.push(unexpectedField(`${path}/${pointerSegment(k)}`, k, 'position, rotation, scale'));
  }
}

export function validateBoxV2(b: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(b)) {
    errors.push(fieldType(path, b, 'object'));
    return;
  }
  checkVector(b['size'], `${path}/size`, 3, { positive: true, absMax: MAX_LEN }, `each 0 < v <= ${MAX_LEN} meters`, errors);
  const mat = b['material'];
  if (mat !== undefined) {
    if (!isPlainObject(mat)) {
      errors.push(fieldType(`${path}/material`, mat, 'object'));
    } else {
      const color = mat['color'];
      if (color !== undefined) {
        if (typeof color !== 'string') errors.push(fieldType(`${path}/material/color`, color, 'string'));
        else if (!/^#[0-9a-fA-F]{6}$/.test(color)) {
          errors.push(
            fieldValue(`${path}/material/color`, color, '#rrggbb (6 hex digits)', 'material color must be #rrggbb (case-insensitive; canonical form is lowercase)'),
          );
        }
      }
      for (const k of Object.keys(mat)) {
        if (!KNOWN_MATERIAL_FIELDS.has(k)) errors.push(unexpectedField(`${path}/material/${pointerSegment(k)}`, k, 'color'));
      }
    }
  }
  validateShadowFlags(b, path, errors);
  validateOccluderFlag(b, path, errors);
  for (const k of Object.keys(b)) {
    if (!KNOWN_BOX_FIELDS.has(k)) errors.push(unexpectedField(`${path}/${pointerSegment(k)}`, k, 'size, material, castShadow, receiveShadow, lightLayers, localLights, decalLayers, occluder, seeThrough'));
  }
}

export function validateCameraV2(c: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(c)) {
    errors.push(fieldType(path, c, 'object'));
    return;
  }
  const type = c['type'];
  if (type !== undefined) {
    if (typeof type !== 'string') errors.push(fieldType(`${path}/type`, type, 'string'));
    else if (type !== 'perspective') errors.push(fieldValue(`${path}/type`, type, '"perspective" (only M1 value)', 'camera type must be "perspective"'));
  }
  if (c['fovY'] !== undefined) checkFiniteNumber(c['fovY'], `${path}/fovY`, { positive: true, maxExcl: 180 }, '0 < v < 180 degrees', errors);
  const near = c['near'];
  if (near !== undefined) checkFiniteNumber(near, `${path}/near`, { positive: true, absMax: MAX_LEN }, `0 < v <= ${MAX_LEN} meters`, errors);
  const effectiveNear = typeof near === 'number' && Number.isFinite(near) ? (near as number) : 0.1;
  if (c['far'] !== undefined) checkFiniteNumber(c['far'], `${path}/far`, { minExcl: effectiveNear, absMax: MAX_LEN }, `near < v <= ${MAX_LEN} meters`, errors);
  for (const k of Object.keys(c)) {
    if (!KNOWN_CAMERA_FIELDS.has(k)) errors.push(unexpectedField(`${path}/${pointerSegment(k)}`, k, 'type, fovY, near, far'));
  }
}

