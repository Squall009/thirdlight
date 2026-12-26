/**
 * Explicitly versioned v3 logical types (scene `schemaVersion` 3, the six
 * appended components, the bounded `content.game` block and the `audio`
 * asset kind), built on `types.ts` and `types-v2.ts`.
 *
 * These describe the STRICT canonical output of the v3 normalizers: only
 * the v3 defaults are filled, component/field order is the v3 registry
 * order, and only present fields are emitted. Inputs to the entry points
 * are `unknown`; the boundary re-checks every rule.
 */

import type { AnimatorComponent, AnimatorController } from './animator';
import type { InputConfig } from './input';
import type { GraphDocument } from './graph';
import type { HealthComponent, MoverComponent, SwitchComponent, TriggerComponent } from './blocks';
import type { LightingMap } from './lighting';
import type { EnvironmentConfig, FogVolumeComponent, MaterialDef } from './materials';
import type {
  AssetMetrics,
  AssetVersion,
  BehaviorRecord,
  BehaviorTrust,
  EntityComponentsV2,
  PrefabDefinition,
  SettingsMap,
} from './types-v2';
import type { Vec3 } from './types';
import type { LocalLightMode } from './local-lights';

// ---- scene schemaVersion 3 registry ----------------------------------

/** The v3 registry, in canonical order (v2 registry plus six). */
export const V3_REGISTRY = [
  'transform',
  'model',
  'box',
  'camera',
  'behavior',
  'prefab',
  'collider',
  'controller',
  'playerSpawn',
  'light',
  'surface',
  'modelAnimation',
  'folder',
] as const;
export type ComponentV3 = (typeof V3_REGISTRY)[number];

/**
 * An instance set — one entity, many copies of one model placed
 * by a binary buffer of `count` transforms (10 little-endian float32 each:
 * position xyz, rotation quaternion xyzw, scale xyz), stored by SHA-256 like
 * an asset source. Rendered as instanced meshes; the copies have no ids.
 */
export interface InstancesComponent {
  /** `piece`: one named piece of a multi-piece GLB (absent = the whole file). */
  asset: { assetId: string; piece?: string };
  /** SHA-256 (64 lowercase hex) of the buffer bytes; byte length = count × 40. */
  buffer: string;
  count: number;
  /** The copies cast the directional light's realtime shadow (absent: false). */
  castShadow?: boolean;
  /** The copies show realtime shadows falling on them (absent: true). */
  receiveShadow?: boolean;
  /** This set's chunk size (m), 1–4096 (absent: the project's `instance_chunk_m`, else 32). */
  chunkSize?: number;
  /** The light layers the copies are in, a bit mask (light-layers.ts; absent: every layer). */
  lightLayers?: number;
  /** How local lights reach the copies (local-lights.ts; absent: their material's mode, else per pixel). */
  localLights?: LocalLightMode;
  /** The decal layers projected decals mark the copies in, a bit mask (decals.ts; absent: every layer). */
  decalLayers?: number;
  /** The copies thin to a dither round a subject behind them (see-through.ts; absent: true). */
  seeThrough?: boolean;
  /** The copies' vertex paint: a sparse copy → slot table and a slot pool per mesh (vertex-paint.ts; absent: none painted). */
  paint?: import('./vertex-paint').InstancePaint;
  /** Density falloff: the screen size where copies start thinning, where they reach `densityMin`, and that share (absent: `model-lod.ts` defaults). */
  densityStart?: number;
  densityEnd?: number;
  densityMin?: number;
  /**
   * Each copy picks its own level of detail (absent: false, the chunk's level for all its copies): truer where
   * a chunk spans a switch point, at a draw per level in each such chunk.
   */
  lodPerCopy?: boolean;
  /**
   * The copies' position box in the set's frame and their largest scale, written by the backend from the buffer
   * (instance-bounds.ts; a client's own is replaced). Absent: the set loads whole.
   */
  bounds?: import('./instance-bounds').InstanceBounds;
  /**
   * The screen size (share of the view's height) below which a copy is drawn as its model's impostor, one quad baked
   * from the model, out to the set's end by size (`SCATTER_LIMITS.impostorSize`; absent: its meshes all the way).
   */
  impostorSize?: number;
}

/** Floats per instance in an instance buffer. */
export const INSTANCE_FLOATS = 10;
/** Most copies in one instance set. */
export const MAX_INSTANCES = 65_536;

/** Spawn marker. A left/right `facing` is upgraded to `yaw` by the loader. */
export interface PlayerSpawnComponent {
  /** v4: the character's yaw on arrival, degrees about +Y (0: facing +Z). */
  yaw?: number;
}

/** The kinds of light a `light` component is (v3 projects: directional and ambient only). */
export const LIGHT_TYPES = ['directional', 'ambient', 'point', 'spot', 'hemisphere', 'area'] as const;

/**
 * A light. An `area` light (area-lights.ts) has a size and no direction: a
 * `rect` lies in the object's local XZ plane, centred on the object (`width`
 * along local X, `height` along local Z), a `line` runs `width` long along
 * local X; it faces local −Y (unrotated: a ceiling panel shining down) unless
 * `twoSided`.
 */
export interface LightComponent {
  /** v4 adds point, spot, hemisphere and area. */
  type: (typeof LIGHT_TYPES)[number];
  /** `^#[0-9a-f]{6}$`; canonical lowercase. */
  color: string;
  /** [0, 8]. */
  intensity: number;
  /** Required iff `type === 'directional'`; each `|v| <= 1`, `||v|| >= 1e-6`. */
  direction?: Vec3;
  /** Directional, point, spot and area; the normalizer fills `false` on a directional light, `true` on an area light. */
  castShadow?: boolean;
  /** Directional: shadow map width = height in texels (absent: 1024). */
  shadowMapSize?: number;
  /** Directional: depth bias of the shadow test (absent: -0.0005). */
  shadowBias?: number;
  /** Directional: offset along the surface normal in metres (absent: 0.02). */
  shadowNormalBias?: number;
  /** Directional: half the side of the shadowed square around the camera, metres (v4 games; absent: 24). */
  shadowExtent?: number;
  /** Point/spot/area: the reach in meters (0 = unlimited). */
  range?: number;
  /** Point/spot: light falloff (2 = physical). */
  decay?: number;
  /** Spot: the cone half-angle in degrees. */
  angle?: number;
  /** Spot: the soft edge (0-1). */
  penumbra?: number;
  /** Hemisphere: the ground colour (`color` is the sky). */
  groundColor?: string;
  /** Area: a rectangle or a line (filled: `rect`). */
  shape?: 'rect' | 'line';
  /** Area: a rect's side along local X or a line's length, metres in (0, 50] (filled: 1). */
  width?: number;
  /** Area, rect only: its side along local Z, metres in (0, 50] (filled: 0.5). */
  height?: number;
  /** Area: shines from both faces, not only toward local −Y (filled: false). */
  twoSided?: boolean;
  /** `baked` lights only feed light baking; `mixed` bakes indirect light (absent = realtime). */
  mode?: 'baked' | 'mixed';
  /** Spot: a texture asset projected through the cone (three's `SpotLight.map`). Point: one projected all round it (an octahedral picture, straight down in its middle). */
  cookie?: string;
  /** v4: the light layers it lights, a bit mask (light-layers.ts; absent: every layer). */
  lightMask?: number;
  /** v4, directional, point, spot and area: only objects in these light layers cast its shadow (absent: every layer). */
  shadowCasterMask?: number;
}

/** A copied surface value row (never a linked resource). */
export interface SurfaceComponent {
  /** `^#[0-9a-f]{6}$`; canonical lowercase. No default (present component fills `#b0b0b0`). */
  color: string;
  roughness: number;
  metalness: number;
  emissive: string;
  emissiveIntensity: number;
  /** A static glowing box's light mode, as a light's `mode` (absent: `GLOW_MODE_DEFAULT`, baked). */
  emissiveMode?: 'realtime' | 'mixed';
}

/**
 * One rigid animation role binding. This type fixes the role key set,
 * all-three-required, that each binding is a non-empty JSON object owned by
 * the version, and the byte bound; the binding's media fields are checked
 * against the asset.
 */
export type AnimationRoleBinding = Record<string, unknown>;

/** The animation role keys, in their fixed order (the importer, the commands, the protocol and the editor list them). */
export const ANIMATION_ROLE_KEYS = Object.freeze(['idle', 'run', 'airborne'] as const);
export type AnimationRoleKey = (typeof ANIMATION_ROLE_KEYS)[number];

/** Animated model instance. */
export interface ModelAnimationComponent {
  /** Resolves in `content.assets` with `kind === 'model'`. */
  assetId: string;
  /** `1 <= version <= that record's currentVersion`. */
  version: number;
  roles: {
    idle: AnimationRoleBinding;
    run: AnimationRoleBinding;
    airborne: AnimationRoleBinding;
  };
}

/** v3 component set (canonical order = {@link V3_REGISTRY}). */
export interface EntityComponentsV3 extends EntityComponentsV2 {
  /** v4 only: source material name (or "*") → materialId. */
  materials?: Record<string, string>;
  /** v4 only: overrides of graph-material parameters (materialId → parameter → value). */
  materialParams?: Record<string, Record<string, number | number[] | string>>;
  /** v4 only: a box of fog around the entity. */
  fogVolume?: FogVolumeComponent;
  /** v4 only: a visual effect played from the entity. */
  effect?: import('./effects').EffectComponent;
  /** v4 only: a virtual camera shot the camera brain can cut or blend to. */
  virtualCamera?: import('./cameras').VirtualCameraComponent;
  /** v4 only: a path rail cameras ride (offsets from the entity). */
  cameraPath?: import('./cameras').CameraPathComponent;
  /** v4 only: a camera region (a track camera's dead zone, bounds and distance while its target is inside). */
  cameraRegion?: import('./cameras').CameraRegionComponent;
  /** v4 only: a box the probe bake fills with probes (baked indirect light). */
  probeVolume?: import('./probe-grids').ProbeVolumeComponent;
  /** v4 only: a decal: a box that marks the surfaces inside it. */
  decal?: import('./decals').DecalComponent;
  /** v4 only: a box or sphere that overrides the scene's wind inside it. */
  windZone?: import('./wind').WindZoneComponent;
  /** v4 only: how the object parts foliage while it is a view subject. */
  interactor?: import('./interactor').InteractorComponent;
  /** v4 only: one of the project's voxel worlds, streamed while the scene is loaded. */
  voxelWorld?: import('./voxel-world').VoxelWorldComponent;
  /** v4 only: a building's definition, written into its own grid of a voxel world by the backend. */
  voxelStructure?: import('./voxel-structure').VoxelStructureComponent;
  /** v4 only: open or shut state of a prop standing in an opening of a voxel structure. */
  voxelPortal?: import('./voxel-portal').VoxelPortalComponent;
  /** v4 only: a lake's definition (level, liquid, reach; the seed is the object's position), its liquid voxels written by the backend. */
  waterBody?: import('./water-body').WaterBodyComponent;
  /** v4 only: a bank of fog as a box (size, gas, density, fade; it stands on the object's position), its gas voxels written by the backend. */
  fogBody?: import('./fog-body').FogBodyComponent;
  /** v4 only: its collider falls, rolls, stacks and is pushed by the characters. */
  physicsBody?: import('./physics-body').PhysicsBodyComponent;
  /** v4 only: a person or an animal that players and other characters push aside. */
  characterBody?: import('./character-body').CharacterBodyComponent;
  /** v4 only: it walks to places by itself. */
  walker?: import('./walker').WalkerComponent;
  /** v4 only: it sees and hears others, and remembers where they were. */
  senses?: import('./senses').SensesComponent;
  /** v4 only: who decides the object in an online game. */
  sharing?: import('./sharing').SharingComponent;
  /** v4 only: the parts the object's model wears, by slot (`parts.ts`). */
  parts?: import('./parts').PartsComponent;
  /** v4 only: a flat figure from a sprite sheet, standing on the object's place. */
  sprite?: import('./sprite').SpriteComponent;
  /** v4 only: vertex paint on the object's model meshes or its generated mesh's paths. */
  vertexPaint?: import('./vertex-paint').VertexPaintComponent;
  /** v4 only: a heightfield terrain (retired: kept as stored, read by nothing; retired-formats.ts). */
  terrain?: import('./retired-formats').RetiredObject;
  /** v4 only: a curve through points (roads, rivers, rails) and what is made along it. */
  spline?: import('./spline').SplineComponent;
  /** v4 only: generated architecture (retired: kept as stored, read by nothing; retired-formats.ts). */
  architecture?: import('./retired-formats').RetiredObject;
  /** v4 only: rides on a named node of another entity's model (with an offset). */
  socketAttach?: import('./sockets').SocketAttachComponent;
  /** v4 only: held in a virtual camera's view at a fixed place in its picture. */
  viewAttach?: import('./view-attach').ViewAttachComponent;
  /** v4 only: the animator controller that plays the model's clips. */
  animator?: AnimatorComponent;
  /** v4 only: gameplay building blocks. */
  mover?: MoverComponent;
  trigger?: TriggerComponent;
  switch?: SwitchComponent;
  health?: HealthComponent;
  /** v4 only: generic primitives (a collectible, a patrol walker, a hitbox). */
  collectible?: import('./blocks').CollectibleComponent;
  patrol?: import('./blocks').PatrolComponent;
  hitbox?: import('./blocks').HitboxComponent;
  /** v4 only: a volume the character climbs in, and a body that falls. */
  climbVolume?: import('./blocks').ClimbVolumeComponent;
  gravity?: import('./blocks').GravityComponent;
  /** v4 only: a network identity, and motion from a server's snapshots or paths. */
  netObject?: import('./blocks').NetObjectComponent;
  netTransform?: import('./blocks').NetTransformComponent;
  /** v4 only: what of the object a character may hold and jump over, and a ledge placed by hand. */
  climbable?: import('./climb-marks').ClimbMark;
  ledge?: import('./climb-marks').LedgeComponent;
  playerSpawn?: PlayerSpawnComponent;
  light?: LightComponent;
  surface?: SurfaceComponent;
  modelAnimation?: ModelAnimationComponent;
  /** Scene schemaVersion 4 only: an instance set. */
  instances?: InstancesComponent;
  /** v4 only: a retired block layer (its cells are the scene's `blocks`), kept as read. */
  blockLayer?: import('./retired-formats').RetiredObject;
  /** v4 only: a retired block footprint, kept as read. */
  blockFootprint?: import('./retired-formats').RetiredObject;
  /** v4 only: the behavior group the entity's behavior belongs to (game modes tick groups). */
  behaviorGroup?: import('./modes').BehaviorGroupComponent;
}

/**
 * Hierarchy flags every entity may carry. Only non-default values
 * are stored: `active: false` (the entity and its subtree are left out of the
 * game and hidden in the editor), `locked: true` (editor only: not pickable
 * or movable in the viewport), `static: true` (the object does not move).
 * A folder passes all three down to its whole subtree; any inactive ancestor
 * makes its subtree inactive.
 */
export interface EntityFlagsV3 {
  active?: false;
  /**
   * The object starts hidden: loaded, simulated and colliding, but not drawn
   * (with its children) until a script or a timeline shows it. Not on folders
   * (they are not in the game).
   */
  visible?: false;
  locked?: true;
  static?: true;
  /**
   * The object, its children and its scripts stay alive across scene loads,
   * unloads, reloads and a save's `applyWorld` (Unity's DontDestroyOnLoad):
   * only its own scene is gone; it is never destroyed with it. On a root
   * object (or one filed in folders) only: a kept object under an object that
   * is not kept goes with its parent (Play says so).
   */
  keepLoaded?: true;
  /**
   * The entity's own tag bits (unsigned 32-bit mask; bit i =
   * the tag with `bit: i` in `content.tags`). Stored only when non-zero. The
   * effective mask is this OR the masks of every folder above it.
   */
  tags?: number;
}

/** One named tag; `bit` (0–31) is fixed for the tag's life. */
export interface TagDefinition {
  bit: number;
  name: string;
}

/** At most this many tags per project: one per bit of the 32-bit tag mask queries filter by. */
export const MAX_TAGS = 32;

export interface EntityV3 extends EntityFlagsV3 {
  id: string;
  name?: string;
  parentId?: string;
  /** Under a linked copy (`parentId`): the path of the copy's part the object hangs from (absent: the copy's root). */
  parentPart?: string;
  components: EntityComponentsV3;
}

/**
 * Folder marker: organisation only. A folder carries no transform
 * and no other component, and sits at the root or inside another folder, so
 * it never moves what is filed in it.
 */
export type FolderComponent = Record<string, never>;

/** A folder's components: the marker and nothing else. */
export type FolderComponentsV3 = { folder: FolderComponent } & {
  [K in keyof EntityComponentsV3]?: undefined;
};

export interface FolderEntityV3 extends EntityFlagsV3 {
  id: string;
  name?: string;
  parentId?: string;
  components: FolderComponentsV3;
}

/** An authored scene entity: an object (with a transform) or a folder. */
export type SceneEntityV3 = EntityV3 | FolderEntityV3;

export function isFolderEntity(e: { components: object }): e is FolderEntityV3 {
  return (e.components as { folder?: unknown }).folder !== undefined;
}

/** The authored scene: objects and folders. */
export interface SceneV3 {
  schemaVersion: 3;
  sceneId: string;
  revision: number;
  entities: SceneEntityV3[];
}

/**
 * A scene document of schemaVersion 4 — one file per scene in a
 * project (`scenes/<sceneId>.json`). Same entities as v3 (plus instance sets
 * and exit zones) and at most one camera; its display name is in the
 * project's scene index (`content.scenes`).
 */
export interface SceneV4 {
  schemaVersion: 4;
  sceneId: string;
  revision: number;
  /** The scene's look: sky, fog, post-processing, wind (absent: the engine defaults). The active scene's applies when several are loaded. */
  environment?: import('./materials').SceneEnvironment;
  /**
   * The plane the scene's bodies are locked to (absent: none, free in 3D): a
   * collider or controller without a `plane` of its own takes it (`plane:
   * null` frees one), and a script's `{x, y}` queries run on it.
   */
  defaultPlane?: import('./plane-lock').PlaneLock;
  /** What the upgrade of a former 2D project converted here, until each item is saved again (`migrated-2d.ts`). */
  migratedFrom2D?: import('./migrated-2d').Migrated2DMarks;
  entities: SceneEntityV3[];
  /** Retired block layers' cells and regions, kept as read (absent = none). */
  blocks?: import('./block-chunk-binary').BlockLayerData[];
}

/**
 * A scene as the game loads it (`resolveSceneHierarchy`): no folders, no
 * inactive entities; every entity carries its effective flags.
 */
export interface ResolvedSceneV3 {
  /** 3, or 4 for a scene of a v4 project (the runtime treats both alike). */
  schemaVersion: 3 | 4;
  sceneId: string;
  revision: number;
  entities: EntityV3[];
}

// ---- content: audio kind and content.game ---------------------

/** The v3 asset-kind discriminator. */
/** `texture`: a standalone PNG/JPEG/WebP image. */
/** `font`: a TTF/OTF/WOFF2/WOFF for the project UI. */
/** `audio`: any Ogg Vorbis/Opus, MP3, WAV or FLAC file (`audio-assets.ts`). */
export type AssetKind = 'model' | 'audio' | 'texture' | 'font';

/**
 * The `gltf-glb` recipe member (the v2 shape). `extensions` is present iff `profile === 'gltf-glb'`.
 */
export interface GltfGlbRecipeV3 {
  profile: 'gltf-glb';
  recipeVersion: 1;
  toolchain: Record<string, string>;
  extensions: string[];
}

/**
 * A v3 import recipe: the `gltf-glb` member for a
 * `model` version, the `audio` member for an `audio` version.
 */
export type ImportRecipeV3 = GltfGlbRecipeV3 | import('./audio-assets').AudioRecipe;

/**
 * The metrics member depends on the record's `kind` — the GLB
 * decoded-resource member for `model`, the header facts for `audio`.
 */
export type AssetMetricsV3 = AssetMetrics | import('./audio-assets').AudioMetrics;

export interface AssetVersionV3 extends Omit<AssetVersion, 'importRecipe' | 'metrics'> {
  importRecipe: ImportRecipeV3;
  metrics: AssetMetricsV3;
}

/** A model's stored COLOR_0 setting (absent: data); see `AssetRecordV3.vertexColors`. */
export type StoredVertexColors = 'tint' | 'trim';

export interface AssetRecordV3 {
  assetId: string;
  kind: AssetKind;
  displayName: string;
  currentVersion: number;
  versions: AssetVersionV3[];
  /**
   * Model only: how COLOR_0 is used. Absent = `data` (the attribute is shader
   * data such as foliage bend weights, never multiplied into the albedo);
   * `tint` = the glTF default (vertex colour multiplies the base colour);
   * `trim` = the file was authored with trim data in COLOR_0 (R occlusion,
   * B wetness): it moves off COLOR_0 into the trim data attribute as the
   * model loads, so COLOR_0 means layer weights and wetness everywhere.
   */
  vertexColors?: StoredVertexColors;
  /** Model only: the default material mapping of every placement (source material name or "*" → materialId). */
  materials?: Record<string, string>;
  /**
   * Model only: the import setting "extract textures" — the file's images
   * become texture assets the model draws with (absent: they stay inside the
   * file).
   */
  extractTextures?: true;
  /**
   * Model only: the texture asset each image of the current version was
   * extracted into (the file's image index → texture assetId).
   */
  textures?: Record<string, string>;
  /**
   * Model only (v4): an animation-only file — its clips play on
   * the model asset named here (matched by bone names). Absent = the file's
   * clips are for its own nodes.
   */
  clipsFor?: string;
  /**
   * Model only (v4): a part of the model asset named here — a skinned mesh
   * authored on that rig's skeleton, worn in an object's `parts` slots and
   * bound to the rig's bones by name (`parts.ts`). Absent = not a part.
   */
  partFor?: string;
  /** The labels a script may load the asset by (ascending, unique; absent = none). */
  labels?: string[];
  /** The name a script may load the asset by (unique in the project; absent = none). */
  address?: string;
  /** Audio only: how the file is held when played (absent: the default for its length). */
  loadType?: import('./audio-assets').AudioLoadType;
  /** Audio only: false = read only when played (absent: read with the scene that uses it). */
  preload?: false;
  /** Texture only: stream its mips (absent: on for a KTX2 chain over 1024 px; `texture-streaming.ts`). */
  streaming?: boolean;
  /** Model only: its LOD group settings — switch points and cull size (absent: the defaults; `model-lod.ts`). */
  lod?: import('./model-lod').ModelLodSettings;
  /** Model only: the collision capsule a player made from it starts with (`model-capsule.ts`). */
  capsule?: import('./model-capsule').ModelCapsule;
  /** Model only: what of it counts as an occluder — only its `_OCC` nodes, or nothing (absent: auto; `model-occluders.ts`). */
  occluder?: import('./model-occluders').ModelOccluderMode;
  /** Model only: the voxel materials its stamped cells carry (absent: made by its first stamp; `model-stamp.ts`). */
  voxelStamp?: import('./model-stamp').ModelVoxelStamp;
}

/** The v3 content block: the accepted five keys plus the required `game`. */
export interface ContentCatalogV3 {
  assets: AssetRecordV3[];
  prefabs: PrefabDefinition[];
  behaviors: BehaviorRecord[];
  settings: SettingsMap;
  behaviorTrust: BehaviorTrust;
  /** The v3 envelope's game block (always null; v4 content has no such key). */
  game: null;
  /** The project tag registry, ascending `bit`; absent = no tags. */
  tags?: TagDefinition[];
}

/**
 * The v4 project content block (`content.json`) — v3's plus the
 * scenes the game starts with (without the v3 `game` key).
 */
export interface ContentCatalogV4 extends Omit<ContentCatalogV3, 'game'> {
  /** The project's scenes, in the order the editor lists them (one file each). */
  scenes: SceneIndexEntry[];
  /** The scenes loaded when the game starts (a subset of `scenes`). */
  startScenes: string[];
  /** The project materials (absent = none). */
  materials?: MaterialDef[];
  /** The project's part of the environment: the default quality and the presets (each scene carries its own look). */
  environment?: EnvironmentConfig;
  /** Baked lighting per scene (absent = no bakes). */
  lighting?: LightingMap;
  /** Animator controllers (absent = none). */
  animators?: AnimatorController[];
  /** Input actions and bindings (absent = the defaults). */
  input?: InputConfig;
  /** Standalone graph documents (absent = none). */
  graphs?: GraphDocument[];
  /** Visual effects (absent = none). */
  effects?: import('./effects').EffectDef[];
  /** Shared script libraries behaviors import as `@lib/<id>` (absent = none). */
  scriptLibraries?: import('./script-libraries').ScriptLibrary[];
  /** Retired block types, kept as read (absent = none). */
  blockTypes?: import('./retired-formats').RetiredObject[];
  /** Retired cell fields, kept as read (absent = none). */
  cellFields?: import('./retired-formats').RetiredObject[];
  /** Retired block stamps, kept as read (absent = none). */
  blockStamps?: import('./retired-formats').RetiredObject[];
  /** Retired level kits, kept as read (absent = none). */
  kits?: import('./retired-formats').RetiredObject[];
  /** Voxel kits: a material type's detail pieces per case and section (shipped whole; absent = none). */
  voxelKits?: import('./voxel-kit').VoxelKit[];
  /** Dressings: what grows on the voxel materials that name them, as ordered species entries (shipped with the materials that name them; absent = none). */
  dressings?: import('./dressing').DressingDef[];
  /** Sprite sheets: images cut into frames, and animations of them (shipped when an object uses one or a script may load it; absent = none). */
  spriteSheets?: import('./sprite-sheet').SpriteSheet[];
  /** Biomes: the ground materials a voxel world's biome layer gives, by rules (authoring only, never shipped; absent = none). */
  biomes?: import('./biome').BiomeDef[];
  /** The project's physical profiles (by id; one with an engine profile's id overrides it; absent = the engine's only). */
  materialProfiles?: import('./material-profiles').MaterialProfile[];
  /** Project UI documents drawn by the game host (absent = none). */
  uiDocuments?: import('./ui-documents').UiDocument[];
  /** UI themes (named styles and icons documents share; absent = none). */
  uiThemes?: import('./ui-documents').UiTheme[];
  /** Game modes (the first is the start mode; absent = none). */
  modes?: import('./modes').GameMode[];
  /** The behavior group names entities may carry (absent = none). */
  behaviorGroups?: string[];
  /** The event → cue table (sounds the host plays for signals and events; absent = none). */
  eventCues?: import('./event-cues').EventCue[];
  /** The game shell (menus and HUD as UI documents, the ordered scene list). */
  shell?: import('./shell').GameShell;
  /** Timelines (sequencer assets; absent = none). */
  timelines?: import('./timelines').TimelineAsset[];
  /**
   * The project's named collision layers (absent = only the
   * implicit "default" layer). A collider lists the layers it is in (absent:
   * "default"); script queries filter by layer. 3D physics only.
   */
  collisionLayers?: string[];
  /** The project save document and settings document schema (absent = no project saves). */
  saveSchema?: import('./save-schema').SaveSchema;
  /** Conversations (node graphs of kind `dialogue`; absent = none). */
  dialogues?: import('./dialogue').DialogueDocument[];
  /** The speaker registry (absent = none). */
  speakers?: import('./dialogue').DialogueSpeaker[];
  /** Dialogue engine settings (absent = the defaults). */
  dialogueSettings?: import('./dialogue').DialogueSettings;
  /** The resources a script may load by address or label (their resource files hold them; absent = none). */
  loadable?: import('./loadable').LoadableEntry[];
  /** The light layers' names by bit (light-layers.ts; editor labels only; absent = "Layer 1" … "Layer 8"). */
  lightLayers?: string[];
  /** The network endpoints scripts open by id (net-endpoints.ts; absent = none). */
  netEndpoints?: import('./net-endpoints').NetEndpoint[];
  /** The players the game is for (players.ts; absent = one). */
  players?: import('./players').PlayersConfig;
  /** How the game is played online (online.ts; absent = on one machine). */
  online?: import('./online').OnlineConfig;
}

/** One scene in the project's scene index. */
export interface SceneIndexEntry {
  sceneId: string;
  name: string;
}

/**
 * The model-owned v3 authoring envelope. `retry` is workspace-owned: it is required
 * present and carried through unchanged — the model never rewrites it.
 */
export interface AuthoringEnvelopeV3 {
  storageVersion: 3;
  type: 'authoring-state';
  projectId: string;
  scene: SceneV3;
  content: ContentCatalogV3;
  retry: unknown;
}

/**
 * The built-in surface presets, as frozen value rows.
 */
export const SURFACE_PRESET_NAMES = ['matte-ground', 'signal-red', 'emissive-accent'] as const;
export type SurfacePresetName = (typeof SURFACE_PRESET_NAMES)[number];
export const SURFACE_PRESETS: Readonly<Record<SurfacePresetName, SurfaceComponent>> =
  Object.freeze({
    'matte-ground': Object.freeze({
      color: '#6f6f6f',
      roughness: 0.95,
      metalness: 0,
      emissive: '#000000',
      emissiveIntensity: 0,
    }),
    'signal-red': Object.freeze({
      color: '#d42a1e',
      roughness: 0.55,
      metalness: 0,
      emissive: '#3a0703',
      emissiveIntensity: 0.35,
    }),
    'emissive-accent': Object.freeze({
      color: '#2f7fd4',
      roughness: 0.4,
      metalness: 0.1,
      emissive: '#1bc8ff',
      emissiveIntensity: 1.2,
    }),
  }) as Readonly<Record<SurfacePresetName, SurfaceComponent>>;

/** The v3/v4 scene limit values (contract material: fixtures reference them). */
export const SCENE_LIMITS_V3 = Object.freeze({
  playerSpawns: 16,
  lightsDirectional: 1,
  lightsAmbient: 1,
  audioVersions: 8,
  animationProfileBytes: 4_096,
});

