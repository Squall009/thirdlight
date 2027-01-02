/**
 * Logical types of the v2 model (components, content catalog, prefabs,
 * declared properties, physics components, behavior records and trust,
 * captured content view). The v3/v4 types (`types-v3.ts`) are built from
 * these.
 *
 * These describe the STRICT canonical output of the normalizers:
 * defaults filled, fixed key order, only present fields emitted. Inputs to
 * the entry points are `unknown`; the boundary re-checks every rule.
 */

import type { LocalLightMode } from './local-lights';
import type { ScatterRule } from './scatter';
import type { PlaneLock } from './plane-lock';
import type { ParkourTake } from './controller-parkour';
import type {
  BoxComponent,
  CameraComponent,
  Quat,
  TransformComponent,
  Vec3,
} from './types';
import type { EntityComponentsV3 } from './types-v3';

// ---- components ------------------------------------------

/** `components.model`: a whole-GLB reference by stable opaque id. */
export interface ModelAssetRef {
  assetId: string;
}

export interface ModelComponent {
  asset: ModelAssetRef;
  /**
   * One named piece of a multi-piece GLB (the base name of its
   * `<piece>_LOD<n>`/`<piece>_COL` nodes, or a top-level node name); absent =
   * the whole file.
   */
  piece?: string;
  /** Casts the directional light's realtime shadow (absent: true). */
  castShadow?: boolean;
  /** Shows realtime shadows falling on it (absent: true). */
  receiveShadow?: boolean;
  /** The light layers it is in, a bit mask (light-layers.ts; absent: every layer). */
  lightLayers?: number;
  /** How local lights reach it (local-lights.ts; absent: its material's mode, else per pixel). */
  localLights?: LocalLightMode;
  /** The decal layers projected decals mark it in, a bit mask (decals.ts; absent: every layer, none on a skinned model). */
  decalLayers?: number;
  /** Hides what is behind it from the view for occlusion culling (absent: true; the model's `occluder` import setting says with which geometry). */
  occluder?: boolean;
  /** Thins to a dither round a subject behind it (see-through.ts; absent: true). */
  seeThrough?: boolean;
  /** Ground cover on its upward faces (cover rules, `scatter.ts`; made near the camera, never stored; absent: none). */
  scatter?: ScatterRule[];
  /** Blocks light in a voxel world's lighting occupancy (its shape stamped round it, never into the world's voxels; absent: false). */
  affectsLighting?: boolean;
  /**
   * `false`: never stamped into a voxel world's prop overlay, though it is Static and its model has a stamp
   * (`stampedObjects`; absent or true: stamped where the rules say so).
   */
  stamp?: boolean;
  /**
   * `true`: stamped as ever (light, walk graph, far colour, cover), but its whole prop cells give no collision: its
   * own `collider` is what bodies meet (`stampCellsPass`; absent or false: its cells collide).
   */
  stampNoCollide?: boolean;
  /**
   * This object's own LOD switch points and cull size, in place of its model's (`setAssetOptions` `lod`): one piece
   * of a file shared with larger pieces switches at its own sizes (absent: the model's).
   */
  lod?: import('./model-lod').ModelLodSettings;
  /** Read by nothing: every model draws its skinned meshes from one skeleton. An object that has it keeps it. */
  skeleton?: import('./parts').ModelSkeletonMode;
  /** How much its hair, cloth and soft tissue swing here, where its file has spring joints (absent: as the file says). */
  springs?: import('./springs').ModelSprings;
}

/** Seven-type property value vocabulary. */
export type PropertyValue =
  | number
  | boolean
  | string
  | [number, number, number]
  | null;

/** `components.behavior`: values keyed by the resolved declaration. */
export interface BehaviorComponent {
  behaviorId: string;
  values: Record<string, PropertyValue>;
}

/** `components.prefab`: informational provenance, never inheritance. */
export interface PrefabProvenanceComponent {
  prefabId: string;
  localId: string;
}

export interface ColliderBoxShape {
  type: 'box';
  hx: number;
  hy: number;
  /** The half depth along Z (m; absent: half the collider's `depth`). */
  hz?: number;
}

export interface ColliderPolygonShape {
  type: 'polygon';
  vertices: [number, number][];
}

/** A sphere centred on the entity. */
export interface ColliderSphereShape {
  type: 'sphere';
  radius: number;
}

/**
 * A capsule standing along the entity's local Y,
 * centred on the entity — `height` is the total height, end caps included
 * (>= 2 x radius), the controller capsule's convention.
 */
export interface ColliderCapsuleShape {
  type: 'capsule';
  radius: number;
  height: number;
}

/**
 * A cylinder standing along the entity's local Y, centred on the entity —
 * `height` is its full height (flat ends). A flat circle's solid form:
 * turned so its axis is the plane's normal.
 */
export interface ColliderCylinderShape {
  type: 'cylinder';
  radius: number;
  height: number;
}

/**
 * The convex hull of `points` ([x, y, z] in the entity's frame) — usually
 * generated from a model's `_COL` node or its geometry, stored as data.
 */
export interface ColliderConvexShape {
  type: 'convex';
  points: [number, number, number][];
}

/**
 * Static only: a triangle mesh — `vertices`
 * ([x, y, z] in the entity's frame) and `triangles` (index triples into
 * them), usually generated from a model's `_COL` node or its geometry.
 */
export interface ColliderMeshShape {
  type: 'mesh';
  vertices: [number, number, number][];
  triangles: [number, number, number][];
}

/**
 * Where a shape sits in its object's frame: `center` [x, y, z] in metres
 * and `rotation` a unit quaternion [x, y, z, w]. Absent: centred, unrotated.
 */
export interface ColliderShapePose {
  center?: [number, number, number];
  rotation?: [number, number, number, number];
}

/** One primitive shape, placed by its pose. */
export type ColliderPrimitiveShape = (ColliderBoxShape | ColliderPolygonShape | ColliderSphereShape | ColliderCapsuleShape | ColliderCylinderShape | ColliderConvexShape | ColliderMeshShape) & ColliderShapePose;

/** Several primitive shapes on one object (one body), each with its own pose. */
export interface ColliderCompoundShape {
  type: 'compound';
  shapes: ColliderPrimitiveShape[];
}

/**
 * Every convex part of the object's model's `_COL` node (its piece's, or
 * every `_COL` node of a single-piece file), read from the model file when
 * the game is built, so a changed model needs no edit.
 */
export interface ColliderModelShape {
  type: 'model';
}

/** The collider shape vocabulary. */
export type ColliderShape = ColliderPrimitiveShape | ColliderCompoundShape | ColliderModelShape;

/** What a follow camera does at a collider between it and its target: it stops in front of it, or looks past it. */
export type ColliderCameraMode = 'stop' | 'pass';
/** What eyes do at a collider: they see what is in front of it, or through it. */
export type ColliderSightMode = 'stop' | 'pass';

export interface ColliderComponent {
  shape: ColliderShape;
  /** v4 only: the character passes from below and the sides, lands from above. */
  oneWay?: true;
  /** v4, 3D: the collision layers the collider is in (absent: "default"). */
  layers?: string[];
  /** The plane its body is locked to (absent: its scene's default plane, else free; null: free in all six degrees of freedom). */
  plane?: PlaneLock | null;
  /** The depth (m) a flat shape (a box without hz, a polygon) is given (absent: 1 m). */
  depth?: number;
  /** What a follow camera does at it (absent: it looks past people, animals and loose objects and stops at everything else). */
  camera?: ColliderCameraMode;
  /** Whether those who notice others (`senses`) see through it (absent: they do not). */
  sight?: ColliderSightMode;
  /** How much of a sound is gone behind it, 0 (a fence) to 1 (absent: by size or 0.5 for a closed door; acoustics.ts). */
  muffle?: number;
  /** How well it throws sound back, 0 (soft) to 1 (bright; absent: 0.4; ignored when muffle is 0). */
  echo?: number;
}

/**
 * v4 scenes: the player character's collision capsule. `height`
 * is the total height (end caps included, >= 2 x radius); `offset` places the
 * capsule's centre relative to the entity origin (default [0, 0]).
 */
export interface ControllerCapsule {
  radius: number;
  height: number;
  /** May carry a third component (z). */
  offset?: [number, number] | [number, number, number];
}

/**
 * The player controller: the optional capsule (v4; absent =
 * `DEFAULT_CONTROLLER_CAPSULE`) and the optional movement tuning (v4;
 * absent = `DEFAULT_CONTROLLER_TUNING`, the values every project played
 * with before they became data).
 */
export interface ControllerComponent {
  capsule?: ControllerCapsule;
  /** m/s² toward the commanded run speed. */
  acceleration?: number;
  /** m/s² toward a slower (or zero) commanded speed. */
  deceleration?: number;
  /** Seconds after leaving an edge in which a jump still starts. */
  coyoteTime?: number;
  /** Seconds a jump press is remembered before landing. */
  jumpBuffer?: number;
  /** Upward speed kept when the jump is released early (0–1). */
  jumpRelease?: number;
  /** Metres the character is pulled down onto ground below it each step. */
  groundSnap?: number;
  /** Metres of gap the character keeps from the world. */
  skin?: number;
  /** Climbs steps up to `autostepHeight` without jumping. */
  autostep?: boolean;
  /** Metres: the highest step autostep climbs. */
  autostepHeight?: number;
  /** m/s walking (absent: 2). */
  walkSpeed?: number;
  /** 3D: m/s while the `run` action is held (absent: the project's run_speed). */
  runSpeed?: number;
  /** 3D: share of the acceleration available in the air (0–1, absent: 0.5). */
  airControl?: number;
  /** 3D: multiplies the project's gravity (absent: 1). */
  gravityScale?: number;
  /** 3D: whether the character can jump (absent: true). */
  jump?: boolean;
  /** 3D: m/s upward at a jump (absent: the project's jump_velocity). */
  jumpSpeed?: number;
  /** 3D: degrees, the steepest walkable slope (absent: the project's max_slope_climb_deg). */
  slopeLimit?: number;
  /** 3D: metres the character steps up without a jump (absent: 0.3; 0: off). */
  stepHeight?: number;
  /** 3D: pull up onto ledges up to `ledgeHeight` (absent: false). */
  ledgeClimb?: boolean;
  /** 3D: metres, the highest ledge it climbs (absent: 1.2). */
  ledgeHeight?: number;
  /** 3D: seconds a ledge climb takes (absent: 0.6). */
  ledgeClimbTime?: number;
  /** 3D: degrees per second it turns (absent: 720; 0: at once). */
  turnSpeed?: number;
  /** 3D: turn to face the movement direction (absent: true). */
  faceMovement?: boolean;
  /** 3D: what the move input is relative to — the live camera's heading or the world axes (absent: `view`). */
  moveFrame?: 'view' | 'world';
  /** The movement profile — `character` (walk/run, air control, step-up, ledges) or `arcade` (the arcade rules: run speed only, autostep, the slide policy) (absent: `character`). */
  profile?: 'character' | 'arcade';
  /** The input action that moves it (absent: `move`). */
  moveAction?: string;
  /** The input action that makes it jump (absent: `jump`). */
  jumpAction?: string;
  /** 3D: the input action (a button) that makes it run while held (absent: `run`). */
  runAction?: string;
  /** m/s it moves inside a climb volume (absent: 2). */
  climbSpeed?: number;
  /** The input action (an axis) that climbs: its value, or a 2D axis' y (absent: the move action's y). */
  climbAction?: string;
  /** Falling while pushing into a wall slides down it at `wallSlideSpeed` at most (absent: false). */
  wallSlide?: boolean;
  /** m/s (absent: 2). */
  wallSlideSpeed?: number;
  /** Jump in the air off a wall it touches (absent: false). */
  wallJump?: boolean;
  /** m/s away from the wall at a wall jump (absent: the run speed). */
  wallJumpAway?: number;
  /** m/s upward at a wall jump (absent: the jump speed). */
  wallJumpUp?: number;
  /** Seconds a wall jump keeps the input from steering (absent: until the top of the jump; a landing ends it). */
  wallJumpLock?: number;
  /** Share of its height a fluid stands over its feet where it swims (absent: 0.6). */
  swimDepth?: number;
  /** Share of its height under the surface while it floats (absent: 0.75). */
  swimFloat?: number;
  /** m/s it swims (absent: 2). */
  swimSpeed?: number;
  /** m: the highest bank over the surface it climbs out onto (absent: 1). */
  swimClimbOut?: number;
  /** The crouch input lowers it (absent: false). */
  crouch?: boolean;
  /** m: its capsule's whole height crouched (absent: 1.2; at least twice its radius, at most its height). */
  crouchHeight?: number;
  /** m/s it moves crouched (absent: 1). */
  crouchSpeed?: number;
  /** A press of the crouch input switches the crouch on and off (absent: false, it lasts while held). */
  crouchToggle?: boolean;
  /** The input action (a button) that crouches (absent: "crouch"). */
  crouchAction?: string;
  /** The prone input lays it down (absent: false). */
  prone?: boolean;
  /** m: its capsule's whole height lying down (absent: 0.6; at least twice its radius, at most its height). */
  proneHeight?: number;
  /** m/s it crawls lying down (absent: 0.5). */
  proneSpeed?: number;
  /** A press of the prone input switches lying down on and off (absent: true; false: it lasts while held). */
  proneToggle?: boolean;
  /** The input action (a button) that lays it down (absent: "prone"). */
  proneAction?: string;
  /** Seconds from one stance to another (absent: 0.25; 0: at once). */
  stanceTime?: number;
  /** The edges it grabs and hangs from (absent: `marked`). */
  ledgeGrab?: ParkourTake;
  /** The walls it climbs (absent: `marked`). */
  wallClimb?: ParkourTake;
  /** The obstacles it jumps over (absent: `marked`). */
  vault?: ParkourTake;
  /** m: how far over the top of its head its hands hold a ledge (absent: 0.25). */
  ledgeReach?: number;
  /** m/s it moves along a ledge (absent: 1.2). */
  ledgeSpeed?: number;
  /** m: the highest ledge over its feet it jumps up a wall to (absent: 3.5). */
  ledgeJump?: number;
  /** m: the farthest it leaps from one ledge to another (absent: 2). */
  ledgeLeap?: number;
  /** s: how long it takes to climb onto a ledge it hangs from (absent: 0.9). */
  climbUpTime?: number;
  /** m: the highest obstacle over its feet it jumps over (absent: 1.2). */
  vaultHeight?: number;
  /** m: the deepest obstacle it passes over; it ends up on a deeper one (absent: 1.2). */
  vaultDepth?: number;
  /** The input action that lets go of a ledge or a wall (absent: none). */
  letGoAction?: string;
  /** kg: what it hits things with, and what presses on what it stands on (absent: 80). */
  weight?: number;
  /** kg: the heaviest thing it shoves along flat ground (absent: 100; 0: it only bumps things). */
  pushStrength?: number;
  /** It faces where the live camera looks while that camera follows it, moving or not (absent: false; over `faceMovement`). */
  faceView?: boolean;
  /** 3D: a press of the run input switches the run on and off, and letting go of the move input ends it (absent: false, it lasts while held). */
  runToggle?: boolean;
  /** The slot of the player who drives it (players.ts; absent: 1, the first). */
  player?: number;
  /** The plane the character is locked to (absent: its scene's default plane, else free; null: free). */
  plane?: PlaneLock | null;
}

/** v2 component registry order: transform, model, box, camera, behavior, prefab, collider, controller. */
export interface EntityComponentsV2 {
  transform: TransformComponent;
  model?: ModelComponent;
  box?: BoxComponent;
  camera?: CameraComponent;
  behavior?: BehaviorComponent;
  prefab?: PrefabProvenanceComponent;
  collider?: ColliderComponent;
  controller?: ControllerComponent;
}

// ---- content catalog ----------------------------------------------------

/** The import recipe (recorded per version; part of the derived-cache key). */
export interface ImportRecipe {
  profile: 'gltf-glb';
  recipeVersion: 1;
  toolchain: Record<string, string>;
  extensions: string[];
}

/** The bounded decoded-resource metrics. */
export interface AssetMetrics {
  nodes: number;
  meshes: number;
  primitives: number;
  materials: number;
  images: number;
  textures: number;
  vertices: number;
  triangles: number;
  animations: number;
  animationChannels: number;
  clipDurationMs: number;
  decodedGeometryBytes: number;
  decodedImageBytes: number;
  /**
   * The axis-aligned box of the model's vertices in its own space
   * (metres, node transforms applied), recorded at import; absent for
   * versions imported before.
   */
  bounds?: { min: [number, number, number]; max: [number, number, number] };
}

/** The original a converted asset version was made from. */
export type ConvertedFrom =
  | {
      format: 'fbx';
      sourceDigest: string;
      sourceByteLength: number;
      sourcePath?: string;
      converter: { name: 'blender'; version: string };
      /** The levels generated in the GLB Blender made of it, as a GLB's own. */
      lods?: number[];
    }
  | {
      /**
       * A GLB converted at import: its images extracted into texture assets
       * (the model's `textures` names them; the stored GLB has a one-pixel
       * stand-in for each), and/or levels of detail generated (`lods`).
       */
      format: 'glb';
      sourceDigest: string;
      sourceByteLength: number;
      sourcePath?: string;
      converter: { name: 'texture-extract'; version: string };
      /**
       * The triangle shares levels 1… were generated at by the mesh
       * simplifier (the "generate LODs" import setting; absent: none were). A
       * re-import of the file generates them again.
       */
      lods?: number[];
    }
  | {
      /** A PNG, JPEG or WebP texture encoded to KTX2 at import. */
      format: 'png' | 'jpeg' | 'webp';
      sourceDigest: string;
      sourceByteLength: number;
      sourcePath?: string;
      converter: { name: 'ktx2-encoder'; version: string };
      /** color: ETC1S, sRGB; normal: UASTC, linear, normal-map mips; data: UASTC, linear. */
      encoding: 'color' | 'normal' | 'data';
    };

/** One channel of a packed texture: a channel of a texture asset's version, or a constant. */
export type PackedChannel = { assetId: string; digest: string; channel: 'r' | 'g' | 'b' | 'a' } | { value: number };

/**
 * A KTX2 texture (an array when it has several layers) packed at
 * import from texture assets, channel by channel: per layer its R, G, B and A
 * sources.
 */
export interface PackedFrom {
  layers: PackedChannel[][];
  converter: { name: 'ktx2-encoder'; version: string };
  encoding: 'color' | 'normal' | 'data';
  /**
   * Per layer: made from texels transcoded out of a lossy KTX2 and encoded
   * again (false: joined as stored, or encoded from a lossless image).
   * Absent on textures packed before KTX2 sources were taken.
   */
  reencoded?: boolean[];
}

export interface AssetVersion {
  version: number;
  sourceDigest: string;
  sourceByteLength: number;
  /**
   * Optional: the bytes are a file in the game folder (a folder project's
   * marker folder), not a stored blob. A project-relative path with forward
   * slashes (see `isValidSourcePath`); `sourceDigest` still pins the bytes.
   */
  sourcePath?: string;
  /**
   * Optional: the GLB was converted at import from another format (FBX by
   * headless Blender). The GLB is this version's stored bytes; this records
   * the original — its digest and size, its path in the game folder when it
   * is referenced in place (else it is stored as a blob too) — and the
   * converter, so a changed original can be re-imported.
   */
  convertedFrom?: ConvertedFrom;
  /** A texture packed from texture assets (channel by channel, layer by layer). */
  packedFrom?: PackedFrom;
  importRecipe: ImportRecipe;
  metrics: AssetMetrics;
  /**
   * Model only: the joint names of each skin of a skinned file, in skin order then joint order (`parts.ts`).
   * Absent: not skinned, or imported before joints were recorded.
   */
  skin?: import('./parts').ModelSkinJoints[];
  importedAt: string;
  publishedRevision: number;
}

export interface AssetRecord {
  assetId: string;
  kind: 'model';
  displayName: string;
  currentVersion: number;
  versions: AssetVersion[];
}

// ---- prefabs and declared properties ------------------------------------

export type PropertyType =
  | 'number'
  | 'boolean'
  | 'string'
  | 'enum'
  | 'vec3'
  | 'entityRef'
  | 'assetRef';

export interface PropertyBounds {
  min: Vec3;
  max: Vec3;
}

export interface DeclaredProperty {
  key: string;
  label: string;
  type: PropertyType;
  default: PropertyValue;
  min?: number;
  max?: number;
  step?: number;
  maxLength?: number;
  values?: string[];
  bounds?: PropertyBounds;
  /**
   * Who may see and set the property. `public` (the default; the
   * canonical form omits it) is shown in the Inspector of every object
   * carrying the behavior and overridable per object; `private` is neither
   * shown nor overridable — the script always reads `default`.
   */
  visibility?: PropertyVisibility;
  /** The Inspector section the property is listed in (1–64 characters). */
  group?: string;
  /** A heading shown above the property in the Inspector (1–64 characters). */
  header?: string;
  /** The hover help of the property's field (1–256 characters). */
  tooltip?: string;
}

/** Declared-property visibility (Unity-like public/private). */
export type PropertyVisibility = 'public' | 'private';

export interface PropertyDeclaration {
  properties: DeclaredProperty[];
}

/**
 * Definition-entity component subset: transform, model, box, behavior;
 * in v4 content also the gameplay components a spawned or placed
 * copy carries too (`PREFAB_V4_COMPONENTS`).
 */
export interface PrefabComponentsV2 extends PrefabComponentsV4Extra {
  transform: TransformComponent;
  model?: ModelComponent;
  box?: BoxComponent;
  behavior?: BehaviorComponent;
  /** A nested copy of another prefab (then the entity carries only this and its transform). */
  prefab?: import('./prefab-links').PrefabLinkComponent;
}

/** The v4-only prefab components (same shapes as on a scene entity). */
export interface PrefabComponentsV4Extra {
  collider?: EntityComponentsV3['collider'];
  surface?: EntityComponentsV3['surface'];
  materials?: EntityComponentsV3['materials'];
  /** Overrides of graph-material parameters. */
  materialParams?: EntityComponentsV3['materialParams'];
  /** A visual effect played from the entity. */
  effect?: EntityComponentsV3['effect'];
  /** A copy writes its footprint into the block cells beneath it. */
  blockFootprint?: EntityComponentsV3['blockFootprint'];
  /** A copy's behavior group. */
  behaviorGroup?: EntityComponentsV3['behaviorGroup'];
  /** A decal the copy carries (or `ctx.decals.spawn` leaves). */
  decal?: EntityComponentsV3['decal'];
  animator?: EntityComponentsV3['animator'];
  mover?: EntityComponentsV3['mover'];
  trigger?: EntityComponentsV3['trigger'];
  switch?: EntityComponentsV3['switch'];
  /** Generic health and primitives travel with a copy. */
  health?: EntityComponentsV3['health'];
  collectible?: EntityComponentsV3['collectible'];
  patrol?: EntityComponentsV3['patrol'];
  hitbox?: EntityComponentsV3['hitbox'];
  climbVolume?: EntityComponentsV3['climbVolume'];
  gravity?: EntityComponentsV3['gravity'];
  netObject?: EntityComponentsV3['netObject'];
  netTransform?: EntityComponentsV3['netTransform'];
  climbable?: EntityComponentsV3['climbable'];
  ledge?: EntityComponentsV3['ledge'];
  audioSource?: { assetId: string; volume: number; range: number; distanceModel?: 'linear' | 'inverse' | 'exponential'; refDistance?: number; rolloff?: number; muffle?: number; echo?: number };
  faceMovement?: import('./blocks').FaceMovementComponent;
  /** A player character, its spawn, lights and cameras: a prefab holds what a scene object can (`PREFAB_V4_COMPONENTS`). */
  controller?: EntityComponentsV3['controller'];
  playerSpawn?: EntityComponentsV3['playerSpawn'];
  light?: EntityComponentsV3['light'];
  modelAnimation?: EntityComponentsV3['modelAnimation'];
  fogVolume?: EntityComponentsV3['fogVolume'];
  virtualCamera?: EntityComponentsV3['virtualCamera'];
  cameraPath?: EntityComponentsV3['cameraPath'];
  cameraRegion?: EntityComponentsV3['cameraRegion'];
  probeVolume?: EntityComponentsV3['probeVolume'];
  windZone?: EntityComponentsV3['windZone'];
  interactor?: EntityComponentsV3['interactor'];
  physicsBody?: EntityComponentsV3['physicsBody'];
  characterBody?: EntityComponentsV3['characterBody'];
  walker?: EntityComponentsV3['walker'];
  senses?: EntityComponentsV3['senses'];
  sharing?: EntityComponentsV3['sharing'];
  socketAttach?: EntityComponentsV3['socketAttach'];
  viewAttach?: EntityComponentsV3['viewAttach'];
  parts?: EntityComponentsV3['parts'];
  sprite?: EntityComponentsV3['sprite'];
  spline?: EntityComponentsV3['spline'];
  architecture?: EntityComponentsV3['architecture'];
}

export interface PrefabEntity {
  localId: string;
  name?: string;
  parentLocalId?: string;
  /** The object's tag mask (as an entity's `tags`), given to every copy. Stored only when non-zero. */
  tags?: number;
  components: PrefabComponentsV2;
}

export interface PrefabDefinition {
  prefabId: string;
  displayName: string;
  createdRevision: number;
  /** The project revision its contents were last replaced at (`updatePrefab`); absent: never replaced. */
  updatedRevision?: number;
  /**
   * The least number a new part's local id may take (`<prefix>-N`): every
   * numbered local id the definition ever held is below it, so a part an
   * update drops never has its id given to a different part (copies placed
   * earlier still name it). Written by `updatePrefab`; absent: never updated.
   */
  nextLocalNumber?: number;
  entityCount: number;
  depth: number;
  entities: PrefabEntity[];
}

// ---- behaviors and trust -------------------------------------------------

/** The prepared source record (only ever written by the preparation path). */
export interface BehaviorSourceRecord {
  sourceDigest: string;
  sourceByteLength: number;
  entryPath: string;
  fileCount: number;
  manifestDigest: string;
  outputDigest: string;
  outputByteLength: number;
  requiredModules: string[];
  /**
   * The transforms the script may write (entity ids, or "@self" =
   * each carrier's own), as its container declared them; stored only when
   * non-empty (older records stay byte-identical). Before, the record dropped
   * them, so Play and the export ran every script without its owners.
   */
  ownedTransforms?: string[];
  /**
   * `true` when the source declares its properties in code
   * (`export const properties = { … }` in src/index.ts) and the compiler
   * derived the record's declaration from it; absent otherwise (older
   * records stay byte-identical). Editors show such a declaration read-only.
   */
  declaredInCode?: true;
  /**
   * `'graph'` when the published source was generated from the
   * behavior's visual-script graph (`BehaviorRecord.graph`); absent for a
   * TypeScript source (older records stay byte-identical).
   */
  kind?: 'graph';
  /**
   * The script library versions (`@lib/<id>` imports, direct and
   * through other libraries) the output was compiled against, ascending by
   * libraryId; absent when the source imports none (older records stay
   * byte-identical).
   */
  libraries?: import('./script-libraries').BehaviorLibraryPin[];
  publishedRevision: number;
}

export interface BehaviorRecord {
  behaviorId: string;
  displayName: string;
  declaration: PropertyDeclaration;
  source: BehaviorSourceRecord | null;
  publishedRevision: number;
  /**
   * v4 content only: the visual script — a graph of kind
   * `behavior`, edited with `graphEdit {owner: {kind: "behavior", id}}`.
   * Present = the behavior is a visual script; publishing compiles it (the
   * published `source` then has `kind: 'graph'`). The game never reads it.
   */
  graph?: import('./graph').GraphData;
  /**
   * v4, visual scripts only: the script's functions — graphs
   * of kind `behavior-function`, edited with `graphEdit {owner: {kind:
   * "behavior", id: "<behaviorId>#<functionId>"}}` (a function exists while
   * its graph has nodes). Absent = none (sorted by id).
   */
  functions?: import('./behavior-graph').BehaviorFunctionRecord[];
}

export interface TrustEntry {
  sourceDigest: string;
  acknowledgedRevision: number;
}

export interface BehaviorTrust {
  entries: TrustEntry[];
}

// ---- settings ----------------------------------------------------

export type SettingsValue = number | boolean | string;
export type SettingsMap = Record<string, SettingsValue>;

/** The six-key gameplay settings registry value. */
export interface GameplaySettings {
  gravity_y: number;
  run_speed: number;
  jump_velocity: number;
  max_fall_speed: number;
  max_slope_climb_deg: number;
  min_slope_slide_deg: number;
  /** Engine settings, present only when the project sets them (absent: the engine default). */
  fixed_step_hz?: number;
  /** m along the ground: how far from a player or a camera people, animals and loose objects still bump into each other (absent: `BUMP_RANGE_DEFAULT`). */
  bump_range_m?: number;
  audio_voices?: number;
  music_fade_s?: number;
  animation_crossfade_s?: number;
  /** m along the ground: how far from a player or a camera animators run in every step, not a few times a second (absent: `ANIMATION_RANGE_DEFAULT`). */
  animation_range_m?: number;
  /** The renderer backend (0 WebGL legacy, 1 auto, 2 WebGPU, 3 WebGL 2; absent: 0). */
  render_backend?: number;
  /** Where the simulation runs in Play and the export (1 a worker, 2 the page's main thread; absent: 1). */
  sim_thread?: number;
  /** An upper bound on the texture budget of Play and the export in MiB (absent: the machine's budget, at least `TEXTURE_BUDGET_DEFAULT_MB`). */
  texture_budget_mb?: number;
  /** The most frames per second Play and the export draw (30, 60, 120; absent or 0: none, the display's rate). */
  frame_rate_cap?: number;
  /** Frames a second the game runs while its page is hidden, drawing nothing (absent: `DEFAULT_HIDDEN_STEP_HZ`). */
  hidden_step_hz?: number;
  /** The kind of ambient occlusion where a look turns it on (0 off, 1 SSAO, 2 GTAO; absent: SSAO). */
  ambient_occlusion?: number;
  /** The share of the screen's resolution Play and the export draw at (0.5–1; absent: 1). */
  render_scale?: number;
  /** Whether the render scale drops while the GPU runs over budget (0 off, 1 on; absent: off). */
  dynamic_resolution?: number;
  /** Whether every quality level draws the display's own pixels, none smoothed over time or enlarged softly (0 off, 1 on; absent: off). */
  sharp_pixels?: number;
  /** Whether what solid objects hide is left out of the view (0 off, 1 auto: none for now, 2 on; absent: auto). */
  occlusion_culling?: number;
  /** Retired with world streaming: the value a project kept, read by nothing in the engine. */
  streaming_budget_mb?: number;
  /** Retired with generated architecture: the value a project kept, read by nothing in the engine. */
  architecture_ship_meshes?: number;
  /** The voxel world's piece seed: which of a kit slot's meshes each piece draws (`VOXEL_PIECE_SEED_KEY`; absent: 0). */
  voxel_piece_seed?: number;
  /** The most voxel workers a page runs (`VOXEL_WORKERS_KEY`; absent: the engine's count). It only lowers that count. */
  voxel_workers?: number;
  /** See-through round the camera's target or the subjects a script names (0 off, 1 on; absent: off). The keys are `SEE_THROUGH_SETTING_KEYS` (see-through.ts, with their defaults and limits). */
  see_through?: number;
  /** The see-through circle's radius, a share of the view's height (absent: `SEE_THROUGH_DEFAULTS.radius`). */
  see_through_radius?: number;
  /** The share of the see-through radius its edge softens over (absent: `SEE_THROUGH_DEFAULTS.softness`). */
  see_through_softness?: number;
  /** How far see-through thins what is in front at most (below 1; absent: `SEE_THROUGH_DEFAULTS.maxFade`). */
  see_through_max_fade?: number;
  /** Metres a surface must be nearer the camera than the subject's body, along its own view ray, to fade (absent: `SEE_THROUGH_DEFAULTS.depthMargin`). */
  see_through_depth_margin_m?: number;
  /** Seconds see-through eases in or out round a subject (absent: `SEE_THROUGH_DEFAULTS.fadeTime`). */
  see_through_fade_s?: number;
  /** Metres the volume from the camera to a subject's body is widened by when its occluders are found (absent: `SEE_THROUGH_DEFAULTS.padding`). */
  see_through_padding_m?: number;
}

// ---- content block and captured view ---------------------------------

export interface ContentCatalog {
  assets: AssetRecord[];
  prefabs: PrefabDefinition[];
  behaviors: BehaviorRecord[];
  settings: SettingsMap;
  behaviorTrust: BehaviorTrust;
}

export interface CapturedAsset {
  assetId: string;
  version: number;
  sourceDigest: string;
  sourceByteLength: number;
  importRecipe: ImportRecipe;
}

export interface CapturedContent {
  contentVersion: 1;
  projectId: string;
  revision: number;
  assets: CapturedAsset[];
  contentDigest: string;
}

/** Re-exported base shapes used by the v2 signatures. */
export type { BoxComponent, CameraComponent, Quat, TransformComponent, Vec3 };
