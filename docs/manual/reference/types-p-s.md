# Types (PartialTransformArgs to SpriteTurn)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The declarations the ops' arguments and the JSON-valued fields name, as the source declares them (doc comments included).

<a id="type-partial-transform-args"></a>
### PartialTransformArgs

Declared in `packages/commands/src/entity-types.ts`.

```ts
/**
 * Partial transform args: any non-empty subset; a present field replaces the
 * whole field (arrays are never merged component-wise). Element values
 * (length, finiteness, ranges, quaternion norm) are re-checked by the
 * project-model validation of the resulting scene.
 */
interface PartialTransformArgs {
  position?: readonly number[];
  rotation?: readonly number[];
  scale?: readonly number[];
}
```

<a id="type-pasted-object"></a>
### PastedObject

Declared in `packages/commands/src/types.ts`.

```ts
/** An object's value as a paste takes it: what it is stored as, or read as (`queryEntities {copyOf}`). */
interface PastedObject {
  id: string;
  parentId?: string;
  components: Record<string, unknown>;
  [field: string]: unknown;
}
```

<a id="type-paste-entities-args"></a>
### PasteEntitiesArgs

Declared in `packages/commands/src/types.ts`.

```ts
/**
 * `pasteEntities`: create copies of objects in one transaction (Duplicate,
 * Copy/Paste — also across scenes). The objects are named (`entityIds`) or
 * their values given (`entities`): one of the two. See `paste-ops.ts`.
 */
interface PasteEntitiesArgs {
  /** Copies of these values, each with a new id. A root without a place of its own in the scene stands where its transform says. */
  entities?: PastedObject[];
  /**
   * Copies of these objects and everything under them, in document order,
   * each under its original's parent, at its original's place, and named a copy
   * of it ("Crate copy"). In another scene (`sceneId`) they stand at the same
   * place in the world.
   */
  entityIds?: string[];
  /** The parent of the pasted roots (null = scene root), where they stay where they are in the world; absent = each root's own parentId. */
  parentId?: string | null;
  /** Moves the copies by this much in the world. */
  offset?: [number, number, number];
}
```

<a id="type-path-paint-sides"></a>
### PATH_PAINT_SIDES

Declared in `packages/project-model/src/vertex-paint.ts`.

```ts
/** The sides of a path its paint is kept for: the faces to the left and right of travel, and the faces looking up or down. */
const PATH_PAINT_SIDES: readonly ["left", "right", "top"];
```

<a id="type-path-paint-grid"></a>
### PathPaintGrid

Declared in `packages/project-model/src/vertex-paint.ts`.

```ts
/** One side of one path's paint: a grid of points {@link PATH_PAINT_CELL} m apart. */
interface PathPaintGrid {
  /** The path: `outline:<id>`, `building:<id>`, `element:<id>` (architecture) or `spline`. */
  path: string;
  side: PathPaintSide;
  /** The grid's first point, in cells: along the path, and up (left/right) or across (top). */
  origin: [number, number];
  /** Points along and up/across. */
  size: [number, number];
  /** SHA-256 of the grid: 4 bytes a point, rows (up/across) of points along. */
  paint: string;
}
```

<a id="type-path-paint-side"></a>
### PathPaintSide

Declared in `packages/project-model/src/vertex-paint.ts`.

```ts
type PathPaintSide = (typeof PATH_PAINT_SIDES)[number];
```

<a id="type-physical-values"></a>
### PhysicalValues

Declared in `packages/project-model/src/material-profiles.ts`.

```ts
/** The physical numbers a profile or a material's `physical` block holds (each optional: absent = the next level's). */
interface PhysicalValues {
  /** Mass density, kg/m³. */
  density?: number;
  /** Coulomb friction coefficient (0 = ice-smooth). */
  friction?: number;
  /** Bounciness, 0 (none) – 1 (perfectly elastic). */
  restitution?: number;
  /** How fast a liquid spreads, relative to water (1); solids leave it out. */
  flowRate?: number;
}
```

<a id="type-plane-axes"></a>
### PLANE_AXES

Declared in `packages/project-model/src/plane-lock.ts`.

```ts
/** The world axes a plane's normal may lie along (Y is "up", so a plane through it would be a floor). */
const PLANE_AXES: readonly ["x", "z"];
```

<a id="type-plane-axis"></a>
### PlaneAxis

Declared in `packages/project-model/src/plane-lock.ts`.

```ts
type PlaneAxis = (typeof PLANE_AXES)[number];
```

<a id="type-plane-lock"></a>
### PlaneLock

Declared in `packages/project-model/src/plane-lock.ts`.

```ts
/** A plane: its normal's world axis and where it lies along that axis (m). */
interface PlaneLock {
  axis: PlaneAxis;
  origin: number;
}
```

<a id="type-player-arrive-places"></a>
### PLAYER_ARRIVE_PLACES

Declared in `packages/project-model/src/players.ts`.

```ts
/** Where a player who joins appears. */
const PLAYER_ARRIVE_PLACES: readonly ["beside", "spawn"];
```

<a id="type-player-join-ways"></a>
### PLAYER_JOIN_WAYS

Declared in `packages/project-model/src/players.ts`.

```ts
/** How further players come in on a machine. */
const PLAYER_JOIN_WAYS: readonly ["press", "script"];
```

<a id="type-player-screen-modes"></a>
### PLAYER_SCREEN_MODES

Declared in `packages/project-model/src/player-screens.ts`.

```ts
const PLAYER_SCREEN_MODES: readonly ["shared", "split", "dynamic"];
```

<a id="type-player-unplayed-ways"></a>
### PLAYER_UNPLAYED_WAYS

Declared in `packages/project-model/src/players.ts`.

```ts
/** What a placed character does while nobody plays it. */
const PLAYER_UNPLAYED_WAYS: readonly ["away", "stay"];
```

<a id="type-player-arrive-place"></a>
### PlayerArrivePlace

Declared in `packages/project-model/src/players.ts`.

```ts
type PlayerArrivePlace = (typeof PLAYER_ARRIVE_PLACES)[number];
```

<a id="type-player-join-way"></a>
### PlayerJoinWay

Declared in `packages/project-model/src/players.ts`.

```ts
type PlayerJoinWay = (typeof PLAYER_JOIN_WAYS)[number];
```

<a id="type-players-config"></a>
### PlayersConfig

Declared in `packages/project-model/src/players.ts`.

```ts
/** `content.players` (see the module header). */
interface PlayersConfig {
  max: number;
  local?: number;
  start?: number;
  join?: PlayerJoinWay;
  joinAction?: string;
  character?: string;
  arrive?: PlayerArrivePlace;
  unplayed?: PlayerUnplayed;
  screen?: PlayerScreen;
}
```

<a id="type-player-screen"></a>
### PlayerScreen

Declared in `packages/project-model/src/player-screens.ts`.

```ts
interface PlayerScreen {
  mode?: PlayerScreenMode;
  two?: (typeof TWO_PLAYER_LAYOUTS)[number];
  three?: (typeof THREE_PLAYER_LAYOUTS)[number];
  four?: (typeof FOUR_PLAYER_LAYOUTS)[number];
  line?: number;
  lineColor?: string;
  backAway?: number;
  joinTime?: number;
  lineTurns?: boolean;
}
```

<a id="type-player-screen-mode"></a>
### PlayerScreenMode

Declared in `packages/project-model/src/player-screens.ts`.

```ts
type PlayerScreenMode = (typeof PLAYER_SCREEN_MODES)[number];
```

<a id="type-player-unplayed"></a>
### PlayerUnplayed

Declared in `packages/project-model/src/players.ts`.

```ts
type PlayerUnplayed = (typeof PLAYER_UNPLAYED_WAYS)[number];
```

<a id="type-pointer-units"></a>
### POINTER_UNITS

Declared in `packages/project-model/src/input.ts`.

```ts
/**
 * What a movement of the pointer counts in. `view` (absent): percent of the
 * view, the same share of the screen whatever its size, for dragging and
 * pointing. `pixels`: hundreds of pixels, the same turn for the same
 * movement of the hand whatever the window's size, for looking around with
 * the mouse; while the cursor is locked the browser is then asked for the
 * mouse's own movement, without the system's pointer acceleration.
 */
const POINTER_UNITS: readonly ["view", "pixels"];
```

<a id="type-pointer-axis-name"></a>
### PointerAxisName

Declared in `packages/project-model/src/input.ts`.

```ts
/** One axis of the pointer's movement (x, y) or the wheel. */
type PointerAxisName = 'x' | 'y' | 'wheel';
```

<a id="type-pointer-button-name"></a>
### PointerButtonName

Declared in `packages/project-model/src/input.ts`.

```ts
/** The pointer buttons an action binds. */
type PointerButtonName = 'left' | 'right' | 'middle';
```

<a id="type-pointer-unit"></a>
### PointerUnit

Declared in `packages/project-model/src/input.ts`.

```ts
type PointerUnit = (typeof POINTER_UNITS)[number];
```

<a id="type-post-config"></a>
### PostConfig

Declared in `packages/project-model/src/materials.ts`.

```ts
interface PostConfig {
  toneMapping?: 'none' | 'aces' | 'agx' | 'neutral';
  exposure?: number;
  bloom?: { enabled: boolean; strength?: number; radius?: number; threshold?: number };
  /**
   * Colour grading. Lift (raises the blacks, −0.5–0.5, default 0),
   * gamma (mid-tones, 0.2–5, default 1: >1 brightens) and gain (scales the
   * whites, 0–4, default 1) — the defaults leave the image unchanged.
   */
  grading?: { contrast?: number; saturation?: number; brightness?: number; tint?: string; lut?: string; lift?: number; gamma?: number; gain?: number };
  vignette?: { enabled: boolean; darkness?: number; offset?: number };
  ssao?: { enabled: boolean; radius?: number; intensity?: number };
  /** Depth of field: `followTarget` focuses on what the live camera follows or looks at, and at `focus` metres where it has no target. */
  dof?: { enabled: boolean; focus?: number; followTarget?: boolean; aperture?: number; maxBlur?: number };
  /** `taau`: temporal upscaling (WebGPU in Play and exports; SMAA in its place elsewhere). */
  antialias?: AntialiasKind;
}
```

<a id="type-prefab-field-override"></a>
### PrefabFieldOverride

Declared in `packages/project-model/src/prefab-links.ts`.

```ts
/**
 * A changed or added field: `path` is `/`-separated from the part —
 * `name`, `tags`, `components/<component>` (an added or replaced component),
 * or deeper, `components/<component>/<field>/…` (one changed field; arrays
 * are replaced whole). The copy root's transform is the copy's own and is
 * never an override.
 */
interface PrefabFieldOverride {
  part: string;
  path: string;
  value: unknown;
}
```

<a id="type-prefab-field-removal"></a>
### PrefabFieldRemoval

Declared in `packages/project-model/src/prefab-links.ts`.

```ts
/** A removed component or field (`path` as above). */
interface PrefabFieldRemoval {
  part: string;
  path: string;
  remove: true;
}
```

<a id="type-prefab-override"></a>
### PrefabOverride

Declared in `packages/project-model/src/prefab-links.ts`.

```ts
/** One difference a copy keeps from its prefab, on the part `part` names. */
type PrefabOverride = PrefabFieldOverride | PrefabFieldRemoval | PrefabPartRemoval;
```

<a id="type-prefab-override-target-args"></a>
### PrefabOverrideTargetArgs

Declared in `packages/commands/src/prefab-link-types.ts`.

```ts
/**
 * Names the overrides of one copy: `entityId` is the copy (its root) or one
 * of its parts. `part` names a part of the copy by its part path (a removed
 * part has no object to name); `path` one field of that part (`name`,
 * `tags`, `components/<component>[/<field>…]`). `all` names every override
 * of the copy (and, to apply, the objects added to it). To apply, `entityId`
 * may also name an object added to a copy, alone: it becomes a part of that
 * copy's prefab (a linked copy added so nests in it).
 */
interface PrefabOverrideTargetArgs {
  entityId: string;
  part?: string;
  path?: string;
  all?: boolean;
}
```

<a id="type-prefab-part-removal"></a>
### PrefabPartRemoval

Declared in `packages/project-model/src/prefab-links.ts`.

```ts
/** A removed part, with every part under it. Never the root. */
interface PrefabPartRemoval {
  part: string;
  remove: true;
}
```

<a id="type-probe-bake"></a>
### ProbeBake

Declared in `packages/project-model/src/probe-grids.ts`.

```ts
interface ProbeBake {
  /** ISO-8601 time of the bake. */
  createdAt: string;
  /** The horizontal spacing the bake used where no volume set its own (the scene's probe spacing for the next bake). */
  spacing: number;
  bounces: number;
  grids: ProbeGridRecord[];
  /** Probes baked in all tiles; of those, moved out of geometry and filled from neighbours. */
  probes: number;
  moved: number;
  filled: number;
  /** GPU memory of the tiles' 3D textures (bytes). */
  gpuBytes: number;
  /** Hashes of the baked/mixed lights and the static objects at bake time (stale check). */
  lightsHash: string;
  staticsHash: string;
  /** The texture sky's turn the probes saw (degrees; absent: 0): another turn makes them stale. */
  skyRotation?: number;
}
```

<a id="type-probe-grid-box"></a>
### ProbeGridBox

Declared in `packages/project-model/src/probe-grids.ts`.

```ts
/** A tile: its world box and its probes per axis (probes sit on the box's corners and every spacing between). */
interface ProbeGridBox {
  min: Vec3;
  max: Vec3;
  resolution: Vec3;
}
```

<a id="type-probe-grid-record"></a>
### ProbeGridRecord

Declared in `packages/project-model/src/probe-grids.ts`.

```ts
interface ProbeGridRecord extends ProbeGridBox {
  /** The texture asset holding this tile's probes. */
  asset: string;
}
```

<a id="type-property-bounds"></a>
### PropertyBounds

Declared in `packages/project-model/src/types-v2.ts`.

```ts
interface PropertyBounds {
  min: Vec3;
  max: Vec3;
}
```

<a id="type-property-declaration"></a>
### PropertyDeclaration

Declared in `packages/project-model/src/types-v2.ts`.

```ts
interface PropertyDeclaration {
  properties: DeclaredProperty[];
}
```

<a id="type-property-override"></a>
### PropertyOverride

Declared in `packages/commands/src/types.ts`.

```ts
/** One declared-property override at instantiation. */
interface PropertyOverride {
  /** The part of the prefab (absent: its own object, the copy itself). */
  localId?: string;
  key: string;
  value: PropertyValue;
}
```

<a id="type-property-type"></a>
### PropertyType

Declared in `packages/project-model/src/types-v2.ts`.

```ts
type PropertyType =
  | 'number'
  | 'boolean'
  | 'string'
  | 'enum'
  | 'vec3'
  | 'entityRef'
  | 'assetRef';
```

<a id="type-property-value"></a>
### PropertyValue

Declared in `packages/project-model/src/types-v2.ts`.

```ts
/** Seven-type property value vocabulary. */
type PropertyValue =
  | number
  | boolean
  | string
  | [number, number, number]
  | null;
```

<a id="type-property-visibility"></a>
### PropertyVisibility

Declared in `packages/project-model/src/types-v2.ts`.

```ts
/** Declared-property visibility (Unity-like public/private). */
type PropertyVisibility = 'public' | 'private';
```

<a id="type-publish-asset-animation"></a>
### PublishAssetAnimation

Declared in `packages/commands/src/types.ts`.

```ts
/** The version-local mapping moved with a reimport. */
interface PublishAssetAnimation {
  entityId: string;
  roles: ModelAnimationRolesValue;
}
```

<a id="type-publish-asset-args"></a>
### PublishAssetArgs

Declared in `packages/commands/src/types.ts`.

```ts
/** `publishAsset` args. */
interface PublishAssetArgs {
  mode: 'create' | 'reimport';
  assetId: string;
  /** The kind discriminator: required on create; must match the record on reimport. */
  kind?: AssetKind;
  /** Display name; defaults to the assetId on create, unchanged on reimport. */
  displayName?: string;
  /** 64 lowercase hex; stage-free digest-addressed fact. */
  sourceDigest: string;
  sourceByteLength: number;
  /** A file referenced in place: its path relative to the game folder. */
  sourcePath?: string;
  /** The original a converted model was made from (FBX). */
  convertedFrom?: ConvertedFrom;
  /** A texture packed from texture assets (channel by channel, layer by layer). */
  packedFrom?: PackedFrom;
  importRecipe: ImportRecipe | ImportRecipeV3;
  metrics: AssetMetrics;
  /** A project-model timestamp; a prepared fact. */
  importedAt: string;
  /** Model only: the joint names of each skin of the file (absent: not skinned, or not read). */
  skin?: ModelSkinJoints[];
  /** Model create only: the new record's LOD group settings (`setAssetOptions` `lod`), as the backend reads them from the file. */
  lod?: ModelLodSettings;
  /** Model create only: the new record's capsule (`setAssetOptions` `capsule`), likewise. */
  capsule?: ModelCapsule;
  /** Model create only: the new record's material mapping (`setAssetOptions` `materials`), as the backend reads it from the file. */
  materials?: Record<string, string>;
  /** Atomic version-local role mapping. */
  animation?: PublishAssetAnimation;
  /**
   * Model only: the "extract textures" import setting (true: on; false: off,
   * the extracted textures are forgotten; absent: a create leaves it off, a
   * reimport keeps the record's).
   */
  extractTextures?: boolean;
  /** Model only: the texture asset each image of this version was extracted into (absent: none). */
  textures?: Record<string, string>;
  /**
   * Model create only ("Bake to model"): the object whose clipped decal this
   * model was cut from. In the same change (one undo) the asset's material
   * map names the decal's material for the file's `<material>_decal`
   * material, and the object's `decal` component is replaced by a `model` of
   * this asset. Refused unless the object carries a clipped decal and no model.
   */
  bakeDecal?: { entityId: string };
}
```

<a id="type-publish-behavior-args"></a>
### PublishBehaviorArgs

Declared in `packages/commands/src/types.ts`.

```ts
/** `publishBehavior` args. */
interface PublishBehaviorArgs {
  behaviorId: string;
  displayName: string;
  mode: 'declaration-create' | 'declaration-update' | 'source';
  declaration: PropertyDeclaration;
  /** Only with `mode: "source"`. */
  source?: { sourceDigest: string; sourceByteLength: number };
  /** Only with `mode: "declaration-create"` — the new behavior is a visual script with this graph. */
  graph?: GraphData;
}
```

<a id="type-quality-level-config"></a>
### QualityLevelConfig

Declared in `packages/project-model/src/quality-levels.ts`.

```ts
interface QualityLevelConfig {
  id: string;
  /** Shown in the editor and a game's settings screen (absent: the id). */
  name?: string;
  post?: QualityLevelPost;
  /** 0.5–1: the share of the screen's resolution the 3D view is drawn at (FSR 1 upscales). */
  renderScale?: number;
  /** 1–2: the most drawing-buffer pixels per CSS pixel (absent: 1). */
  pixelRatio?: number;
  /** MSAA samples (0 or 4; absent: the renderer's). */
  msaa?: MsaaSamples;
  /** The largest shadow map any light draws (a light's own larger size is lowered to it). */
  shadowMapSize?: number;
  ambientOcclusion?: AmbientOcclusionKind;
  /** 0.25–4: divides every LOD switch point and cull size (over the project's `lod_bias`). */
  lodBias?: number;
  dynamicResolution?: boolean;
  /** Occlusion culling at this level (absent: the project's `occlusion_culling`). */
  occlusionCulling?: OcclusionCulling;
  /** The lighting tier (absent: `DEFAULT_LIGHTING_TIER`): sets the five settings below where the level leaves them out. */
  lighting?: LightingTier;
  /** 16–2048: the surface cache's memory budget in MiB (absent: the tier's). */
  surfaceCacheMiB?: number;
  /** 0–8: the GPU time a frame may spend lighting stale surface-cache texels, ms (absent: the tier's; 0: saved light only). */
  surfaceLightMs?: number;
  /** Screen-space contact shadows on the sun's light (absent: the tier's). */
  contactShadows?: boolean;
  /** Reflections on glossy surfaces (absent: the tier's). */
  reflections?: ReflectionQuality;
  /** The shadow atlas's side in texels, one of `SHADOW_ATLAS_SIZES` (absent: the tier's). */
  shadowAtlas?: number;
  /** 0.25–4: scales every voxel world's ring distances (absent: the tier's, `VOXEL_RING_SCALES`). */
  voxelRings?: number;
  /** Texels a metre the voxel surfaces keep resident at most, one of `VOXEL_TEXEL_DENSITIES` (absent: the tier's, `VOXEL_TEXEL_DENSITY_BY_TIER`). */
  voxelTexelDensity?: number;
  /** Relief lattice steps a voxel cell in the relief ring, one of `RELIEF_STEPS` (0: no relief mesh; absent: the tier's, `RELIEF_STEPS_BY_TIER`). */
  voxelRelief?: number;
  /** What lights voxel worlds beside the direct light, one of `VOXEL_LIGHT_MODES` (absent: the tier's, `voxelLightVolume.enabled`). */
  voxelLight?: VoxelLightMode;
  /** How voxel worlds are drawn past their near rings, one of `FAR_FIELD_MODES` (absent: the tier's, `FAR_FIELD_BY_TIER`). */
  voxelFarField?: FarFieldMode;
  /** The on-screen error (pixels) a far node's cell may make before finer nodes are drawn, `FAR_ERROR_PIXELS_RANGE` (absent: the tier's, `FAR_ERROR_PIXELS_BY_TIER`). */
  voxelFarError?: number;
  /** The most frames a second drawn at the level, one of `FRAME_RATE_CAPS` (absent: none; the game's cap, where it sets one, still holds). */
  frameRateCap?: FrameRateCap;
}
```

<a id="type-quality-level-post"></a>
### QualityLevelPost

Declared in `packages/project-model/src/quality-levels.ts`.

```ts
/** A level's post-processing: per effect, the fields it changes (`enabled: false` turns the effect off). */
interface QualityLevelPost {
  bloom?: Partial<NonNullable<PostConfig['bloom']>>;
  ssao?: Partial<NonNullable<PostConfig['ssao']>>;
  dof?: Partial<NonNullable<PostConfig['dof']>>;
  /** The anti-aliasing kind where the scene's look has anti-aliasing ('none': off). */
  antialias?: NonNullable<PostConfig['antialias']>;
}
```

<a id="type-reflection-qualities"></a>
### REFLECTION_QUALITIES

Declared in `packages/project-model/src/quality-levels.ts`.

```ts
/** A level's reflections: none, or screen-space rays with traced fallback at a quality. */
const REFLECTION_QUALITIES: readonly ["off", "medium", "high"];
```

<a id="type-reflection-quality"></a>
### ReflectionQuality

Declared in `packages/project-model/src/quality-levels.ts`.

```ts
type ReflectionQuality = (typeof REFLECTION_QUALITIES)[number];
```

<a id="type-rename-folder-args"></a>
### RenameFolderArgs

Declared in `packages/commands/src/move-ops.ts`.

```ts
/** `renameFolder` args: a folder and its new name (one path segment). */
interface RenameFolderArgs {
  folder: string;
  name: string;
}
```

<a id="type-retired-object"></a>
### RetiredObject

Declared in `packages/project-model/src/retired-formats.ts`.

```ts
/** A retired value as stored: a JSON object kept as read. */
type RetiredObject = Record<string, unknown>;
```

<a id="type-rule-conditions"></a>
### RuleConditions

Declared in `packages/project-model/src/surface-rules.ts`.

```ts
/** The conditions material and scatter rules share: height, slope, cavity, noise, and on block layers block types and cell metadata. */
interface RuleConditions {
  height?: RuleRange;
  slope?: RuleRange;
  cavity?: RuleRange & { radius?: number };
  noise?: RuleRange & { scale: number; seed?: number };
  blocks?: string[];
  meta?: Record<string, CellMetaValue>;
}
```

<a id="type-rule-range"></a>
### RuleRange

Declared in `packages/project-model/src/surface-rules.ts`.

```ts
/** A condition's range (the shared definition: 1 within [min, max], fading to 0 over `fade` beyond each end). */
type RuleRange = FadeRange;
```

<a id="type-save-sections"></a>
### SAVE_SECTIONS

Declared in `packages/project-model/src/save-schema.ts`.

```ts
const SAVE_SECTIONS: readonly ["grid", "materials", "spawned", "storage", "environment", "dialogue", "components", "world"];
```

<a id="type-save-migration"></a>
### SaveMigration

Declared in `packages/project-model/src/save-schema.ts`.

```ts
interface SaveMigration {
  /** The version this migration upgrades from (to `from + 1`). */
  from: number;
  /** The script function registered with `ctx.saves.migration(name, fn)`. */
  name: string;
}
```

<a id="type-save-schema"></a>
### SaveSchema

Declared in `packages/project-model/src/save-schema.ts`.

```ts
interface SaveSchema {
  version: number;
  slots: number;
  migrations?: SaveMigration[];
  sections?: SaveSection[];
  /** `false`: without `world` in `sections` a save keeps no world (absent: the deprecated always-on world). */
  legacyWorld?: boolean;
  thumbnail?: SaveThumbnail;
  settings?: SettingsField[];
}
```

<a id="type-save-section"></a>
### SaveSection

Declared in `packages/project-model/src/save-schema.ts`.

```ts
type SaveSection = (typeof SAVE_SECTIONS)[number];
```

<a id="type-save-thumbnail"></a>
### SaveThumbnail

Declared in `packages/project-model/src/save-schema.ts`.

```ts
interface SaveThumbnail {
  width: number;
  height: number;
  format: 'jpeg' | 'webp';
  /** Encoder quality 0.1–1 (absent: 0.8). */
  quality?: number;
}
```

<a id="type-scatter-layer-condition"></a>
### ScatterLayerCondition

Declared in `packages/project-model/src/scatter.ts`.

```ts
/** A layer-share condition: the share (0-1) the ground shows of material `layer`. */
interface ScatterLayerCondition extends RuleRange {
  layer: number;
}
```

<a id="type-scatter-rule"></a>
### ScatterRule

Declared in `packages/project-model/src/scatter.ts`.

```ts
interface ScatterRule extends RuleConditions {
  /** Names the rule: its copies, hand edits and stored entries (1-32 of A-Z a-z 0-9 _ -). Part of its jitter, so two rules never share candidates. */
  id: string;
  /** The model placed (a model asset, one piece of it optionally). */
  asset: { assetId: string; piece?: string };
  /** Candidates per m² (each kept where the conditions hold fully). */
  density: number;
  /** No two of the rule's copies closer than this across the ground (m; absent: 0). */
  spacing?: number;
  /** Random uniform scale between these (absent: [1, 1]). */
  scale?: [number, number];
  /** Random turn about up, 0 to this many degrees (absent: 360). */
  yaw?: number;
  /** How far each copy leans to the ground's normal: 0 upright, 1 along it (absent: 0). */
  align?: number;
  /**
   * Ground cover from a dressing: the model axis turned to point down the fall line of the ground under each copy
   * (a vine, a curtain of moss, an icicle hanging down a cliff), `yaw` then a spread round it (absent: turned at
   * random by `yaw`). Not a stored rule's field.
   */
  hang?: HangAxis;
  /** Metres each copy is lowered into the ground (absent: 0). */
  sink?: number;
  /** Picks the jitter, scale and turn with the id (absent: 0). */
  seed?: number;
  /** Every listed layer's share must hold (absent: any ground). */
  layers?: ScatterLayerCondition[];
  /** Named block-layer regions kept clear (their columns, across the ground). */
  exclude?: string[];
  /** Drawing, as an instance set's: the copies cast the key light's shadow (absent: false — the foliage policy's default). */
  castShadow?: boolean;
  /**
   * With `castShadow`: only copies within this many metres of the camera
   * cast, into the moving shadow map (absent: every copy casts, into the
   * cached static map).
   */
  shadowDistance?: number;
  /** A soft dark disc of this radius (m, at the copy's scale) on the ground under each copy, near the camera: a contact shadow without a shadow map (absent: none). */
  blobShadow?: number;
  /** Drawing: the chunk size (m) the copies are culled and given levels of detail by (absent: {@link SCATTER_CHUNK_METERS_DEFAULT}). */
  chunkSize?: number;
  /** Drawing: the density falloff by screen size (as an instance set's; absent: none). */
  densityStart?: number;
  densityEnd?: number;
  densityMin?: number;
  /** Drawing: each copy picks its own level of detail (absent: true for scatter, whose chunks are large). */
  lodPerCopy?: boolean;
  /**
   * Drawing: a copy smaller on screen than this (the share of the view's
   * height its model covers, as the model's own levels switch: a larger copy
   * switches that much farther) is an octahedral impostor — one quad showing
   * the model from the side it is seen from, baked from the model once per
   * page — instead of its meshes (absent: its meshes all the way).
   */
  impostorSize?: number;
  /** Each copy carries the colliders of its model's `_COL` (absent: false; not with `cover`). */
  collide?: boolean;
  /**
   * Ground cover (grass, pebbles, small flowers): never stored — made near
   * the camera while the game runs, from the same rule and ground, thinning
   * out to nothing at `coverDistance` (absent: false, stored copies).
   */
  cover?: boolean;
  /** Ground cover: metres from the camera it reaches (absent: {@link SCATTER_COVER_DISTANCE_DEFAULT}). */
  coverDistance?: number;
  /** Drawing: the copies thin to a dither round a subject behind them (see-through.ts; absent: true). */
  seeThrough?: boolean;
  /**
   * Drawing: how readily the copies give way to interactors as they pass
   * (interactor.ts; a factor on each one's strength, 0: never; absent: 1).
   * Only a foliage material bends.
   */
  bendAway?: number;
  /**
   * Drawing: the copies' own LOD switch points and cull size, in place of their model's (`setAssetOptions` `lod`):
   * pieces that share a file with larger ones (a shrub beside a tree) switch at their own sizes (absent: the model's).
   */
  lod?: ModelLodSettings;
}
```

<a id="type-scene-environment"></a>
### SceneEnvironment

Declared in `packages/project-model/src/materials.ts`.

```ts
/**
 * A scene's look (sky, fog, post-processing, wind): each scene document
 * carries its own (`SceneV4.environment`). With several scenes loaded the
 * active scene's applies.
 */
interface SceneEnvironment {
  wind?: WindConfig;
  sky?: SkyConfig;
  fog?: FogConfig;
  /** Exponential height fog over the distance fog (absent: none). */
  heightFog?: HeightFogConfig;
  post?: PostConfig;
  /**
   * How wet the scene is (0 dry – 1 soaked; rain): materials that read the
   * Scene wetness node (the height-blended layers template) add it to their
   * painted wetness. Presets blend it (absent: 0).
   */
  wetness?: number;
}
```

<a id="type-scene-index-args"></a>
### SceneIndexArgs

Declared in `packages/commands/src/change-types.ts`.

```ts
/** The args of the four scene-index ops, tagged with the op. */
type SceneIndexArgs =
  /** `environmentFrom`: a scene whose look the new scene copies (absent: the engine defaults). */
  | { op: 'createScene'; sceneId?: string; name: string; environmentFrom?: string }
  | { op: 'renameScene'; sceneId: string; name: string }
  | { op: 'deleteScene'; sceneId: string }
  | { op: 'setStartScenes'; sceneIds: string[] };
```

<a id="type-script-library"></a>
### ScriptLibrary

Declared in `packages/project-model/src/script-libraries.ts`.

```ts
interface ScriptLibrary {
  /** The id behaviors import it by (`@lib/<libraryId>`). */
  libraryId: string;
  /** Shown in the editor. */
  name: string;
  /** Its files; `src/index.ts` is the module an import names. */
  files: ScriptLibraryFile[];
}
```

<a id="type-script-library-file"></a>
### ScriptLibraryFile

Declared in `packages/project-model/src/script-libraries.ts`.

```ts
interface ScriptLibraryFile {
  /** A container path, e.g. `src/index.ts` or `src/data/items.json`. */
  path: string;
  text: string;
}
```

<a id="type-script-library-patch"></a>
### ScriptLibraryPatch

Declared in `packages/project-model/src/script-libraries.ts`.

```ts
/** The `setScriptLibrary` args: a patch (unmentioned files are kept; `text: null` removes one). */
interface ScriptLibraryPatch {
  libraryId: string;
  /** Required when the library is new. */
  name?: string;
  files?: { path: string; text: string | null }[];
}
```

<a id="type-set-address-args"></a>
### SetAddressArgs

Declared in `packages/commands/src/loadable-ops.ts`.

```ts
/** `setAddress` args: one item's address (null: none). */
interface SetAddressArgs {
  kind: string;
  id: string;
  address: string | null;
}
```

<a id="type-set-asset-options-args"></a>
### SetAssetOptionsArgs

Declared in `packages/commands/src/types.ts`.

```ts
interface SetAssetOptionsArgs {
  assetId: string;
  vertexColors?: 'data' | StoredVertexColors;
  /** The default material mapping of every placement (null = none). */
  materials?: Record<string, string> | null;
  /** An animation-only file whose clips play on this model asset's rig (null = its clips are its own). */
  clipsFor?: string | null;
  /** A part worn on this model asset's rig, bound to its bones by name (null = not a part). */
  partFor?: string | null;
  /** The asset file's path in the game folder (any kind): a file moved there keeps its asset and every reference to it. */
  sourcePath?: string;
  /** Audio only: how the game holds the file (null = the default for its length). */
  loadType?: 'decode-on-load' | 'decode-while-playing' | 'stream' | null;
  /** Audio only: read with the scene that uses it (true, the default) or only when played. */
  preload?: boolean;
  /** Texture only: stream its mips (null = the default: on for a KTX2 texture over 1024 px). */
  streaming?: boolean | null;
  /** Model only: its LOD group settings — switch points and cull size (null = the defaults). */
  lod?: ModelLodSettings | null;
  /** The collision capsule a player made from the model starts with (null: none). */
  capsule?: ModelCapsule | null;
  /** Model only: what of it counts as an occluder — auto (its `_OCC` nodes, else its opaque surfaces; stored as absence), occ or none. */
  occluder?: ModelOccluderMode;
  /** Model only: the voxel materials its stamped cells carry, its solid and its cover cells' (null = none chosen: its next stamp makes them). */
  voxelStamp?: ModelVoxelStamp | null;
}
```

<a id="type-set-behavior-properties-args"></a>
### SetBehaviorPropertiesArgs

Declared in `packages/commands/src/types.ts`.

```ts
/** `setBehaviorProperties` args. */
interface SetBehaviorPropertiesArgs {
  entityId: string;
  /** `null` removes the component. */
  behaviorId: string | null;
  /** Partial map of declared keys; an omitted key keeps the object's own value, or takes its declaration default when it has none. */
  values?: Record<string, PropertyValue>;
  /**
   * More objects that take the same script and `values` (each keeps its other
   * values), in the same transaction: one revision, one undo — an edit of a
   * multi-selection. Distinct, without `entityId`.
   */
  entityIds?: string[];
}
```

<a id="type-set-component-args"></a>
### SetComponentArgs

Declared in `packages/commands/src/types.ts`.

```ts
/** `setComponent` args. */
interface SetComponentArgs {
  entityId: string;
  component: OwnedComponent;
  /** Non-empty partial object of that component's fields; `null` removes an
   *  add-capable component (the collider/controller pair and the six v3 ones) and is
   *  never a removal for `box`/`camera`/`model`. */
  value: Record<string, unknown> | null;
  /**
   * More objects that take the same `value` (each merged into its own
   * component, as `entityId`'s is), in the same transaction: one revision,
   * one undo — an edit of a multi-selection. Distinct, without `entityId`.
   */
  entityIds?: string[];
  /**
   * With `entityIds`: each further object's own partial value, in the same
   * order (absent: `value` for each) — a field edited on a multi-selection
   * whose other parts differ per object (one decal's width among sizes).
   * `null` removes the component from that object.
   */
  values?: (Record<string, unknown> | null)[];
}
```

<a id="type-set-edit"></a>
### SetEdit

Declared in `packages/voxel/src/edit-command.ts`.

```ts
/** Cells set exactly (the runtime's set: one command per gameplay action). */
interface SetEdit extends EditBase {
  readonly kind: 'set';
  /** Cells, x y z flat, integers. */
  readonly cells: readonly number[];
  readonly voxel: SetVoxel;
}
```

<a id="type-set-labels-args"></a>
### SetLabelsArgs

Declared in `packages/commands/src/loadable-ops.ts`.

```ts
/** `setLabels` args: labels added to and removed from every item named. */
interface SetLabelsArgs {
  items: LoadableItemRef[];
  add?: string[];
  remove?: string[];
}
```

<a id="type-set-online-args"></a>
### SetOnlineArgs

Declared in `packages/commands/src/online-ops.ts`.

```ts
/** `setOnline {online}` (the whole block; null: a game played on one machine). */
interface SetOnlineArgs {
  online: OnlineConfig | null;
}
```

<a id="type-set-players-args"></a>
### SetPlayersArgs

Declared in `packages/commands/src/players-ops.ts`.

```ts
/** `setPlayers {players}` (the whole block; null: a game of one player). */
interface SetPlayersArgs {
  players: PlayersConfig | null;
}
```

<a id="type-set-settings-args"></a>
### SetSettingsArgs

Declared in `packages/commands/src/types.ts`.

```ts
/** `setSettings` args. */
interface SetSettingsArgs {
  /** Non-empty partial map over the declared keys. */
  settings: SettingsMap;
}
```

<a id="type-set-tags-args"></a>
### SetTagsArgs

Declared in `packages/commands/src/types.ts`.

```ts
/**
 * `setTags`: the whole tag registry. An entry with `bit` keeps
 * that bit (a rename keeps the bit); an entry without one gets the lowest
 * free bit. A tag an entity still carries cannot be left out.
 */
interface SetTagsArgs {
  tags: { bit?: number; name: string }[];
}
```

<a id="type-settings-engine-bindings"></a>
### SETTINGS_ENGINE_BINDINGS

Declared in `packages/project-model/src/save-schema.ts`.

```ts
/** Engine settings a settings field may drive (the host applies them). */
const SETTINGS_ENGINE_BINDINGS: readonly ["music", "sfx", "ui", "quality", "frameRateCap", "ambientOcclusion", "renderScale", "dynamicResolution", "sharpPixels", "master", "voice", "padStyle", "textureMemory", "rumble", "triggerEffects"];
```

<a id="type-settings-engine-binding"></a>
### SettingsEngineBinding

Declared in `packages/project-model/src/save-schema.ts`.

```ts
type SettingsEngineBinding = (typeof SETTINGS_ENGINE_BINDINGS)[number];
```

<a id="type-settings-field"></a>
### SettingsField

Declared in `packages/project-model/src/save-schema.ts`.

```ts
interface SettingsField {
  key: string;
  type: 'bool' | 'number' | 'string' | 'enum';
  default: SettingsFieldValue;
  label?: string;
  min?: number;
  max?: number;
  /** enum: the choices. */
  values?: string[];
  /**
   * An engine setting this field drives (master/music/sfx/ui/voice: a number 0–1; quality: an enum of the project's quality level ids (low/medium/high unless it lists its own); frameRateCap: an enum of 30/60/120/none;
   * ambientOcclusion: an enum of off/ssao/gtao; renderScale: a number within 0.5–1; dynamicResolution, sharpPixels: a bool;
   * padStyle: an enum of auto/xbox/playstation/switch/generic, the pad button labels shown; textureMemory: a number
   * within 1–`MEMORY_SCALE_MAX`, the scale of the cache-like GPU budgets: it lowers the machine's, and raises it only
   * where the figure the GPU is judged by was not reported: a discrete card's own memory (the desktop build reports none),
   * a shared GPU's system memory. Raise it only on a card that has the memory: past it a game may slow down, not fail;
   * rumble, triggerEffects: a bool, or a number 0–1, how strongly the gamepad answers).
   */
  engine?: SettingsEngineBinding;
}
```

<a id="type-settings-field-value"></a>
### SettingsFieldValue

Declared in `packages/project-model/src/save-schema.ts`.

```ts
type SettingsFieldValue = boolean | number | string;
```

<a id="type-settings-map"></a>
### SettingsMap

Declared in `packages/project-model/src/types-v2.ts`.

```ts
type SettingsMap = Record<string, SettingsValue>;
```

<a id="type-settings-value"></a>
### SettingsValue

Declared in `packages/project-model/src/types-v2.ts`.

```ts
type SettingsValue = number | boolean | string;
```

<a id="type-set-transform-args"></a>
### SetTransformArgs

Declared in `packages/commands/src/types.ts`.

```ts
interface SetTransformArgs {
  entityId: string;
  transform: PartialTransformArgs;
  /**
   * More objects placed with `entityId` in the same transaction: one
   * revision, one undo — a multi-selection moved together. Distinct, without
   * `entityId`.
   */
  entityIds?: string[];
  /** With `entityIds`: each further object's own partial transform, in the same order (absent: `transform` for each). */
  transforms?: PartialTransformArgs[];
}
```

<a id="type-set-voxel"></a>
### SetVoxel

Declared in `packages/voxel/src/edit-command.ts`.

```ts
/** A voxel written exactly, shape included (runtime set). */
interface SetVoxel extends EditVoxel {
  readonly shape: number;
}
```

<a id="type-shell-screens"></a>
### SHELL_SCREENS

Declared in `packages/project-model/src/shell.ts`.

```ts
/** The shell's screens a project draws with its own UI documents. */
const SHELL_SCREENS: readonly ["title", "pause", "settings", "controls", "save", "load"];
```

<a id="type-shell-scene"></a>
### ShellScene

Declared in `packages/project-model/src/shell.ts`.

```ts
interface ShellScene {
  /** A scene of the project. */
  scene: string;
  /** The player spawn the character starts at (a playerSpawn object in that scene; absent: it stays where it is). */
  spawn?: string;
  /** Seconds the view fades out before a move to this scene and back in after it (0–5; absent: no fade). */
  fade?: number;
  /** The fade's colour (#rrggbb; absent: black). */
  fadeColor?: string;
}
```

<a id="type-shell-screen"></a>
### ShellScreen

Declared in `packages/project-model/src/shell.ts`.

```ts
type ShellScreen = (typeof SHELL_SCREENS)[number];
```

<a id="type-shell-simulate"></a>
### ShellSimulate

Declared in `packages/project-model/src/shell.ts`.

```ts
/** What runs while a shell screen shows. */
type ShellSimulate = 'pause' | 'scripts';
```

<a id="type-sky-config"></a>
### SkyConfig

Declared in `packages/project-model/src/materials.ts`.

```ts
/** The sky (background + image-based lighting). */
interface SkyConfig {
  /** procedural: physically based (Preetham); gradient: three colours; texture: an equirect or six-face image; color: solid. */
  mode: 'procedural' | 'gradient' | 'texture' | 'color';
  turbidity?: number;
  rayleigh?: number;
  mieCoefficient?: number;
  mieDirectionalG?: number;
  /** true (default): the sun sits opposite the scene's directional light; false: sunElevation/sunAzimuth. */
  sunFromLight?: boolean;
  sunElevation?: number;
  sunAzimuth?: number;
  /** The physical sky's clouds: the share of the sky they cover (0: clear) and how solid they are (0: none). They drift along the scene's global wind. */
  cloudCoverage?: number;
  cloudDensity?: number;
  /** Seconds of drift behind the clouds when the clock starts: every run (and replay) starts on the same sky. */
  cloudTime?: number;
  topColor?: string;
  horizonColor?: string;
  bottomColor?: string;
  color?: string;
  /** An equirectangular texture asset. */
  texture?: string;
  /** Six texture assets px, nx, py, ny, pz, nz (instead of `texture`). */
  cube?: [string, string, string, string, string, string];
  /**
   * A texture sky's turn about +Y in degrees (absent: 0), counter-clockwise
   * seen from above: the background and the image-based lighting turn
   * together, so a painted sun can be lined up with the key light.
   */
  rotation?: number;
  /** Background brightness. */
  intensity?: number;
  /** Image-based lighting strength from the sky (0 = none). */
  environmentIntensity?: number;
}
```

<a id="type-sprite-directions"></a>
### SPRITE_DIRECTIONS

Declared in `packages/project-model/src/sprite-sheet.ts`.

```ts
/** The directions in the order a figure turns through them, 45 degrees each, from facing the player to its left side. */
const SPRITE_DIRECTIONS: readonly ["front", "front-right", "right", "back-right", "back", "back-left", "left", "front-left"];
```

<a id="type-sprite-sheet-format"></a>
### SPRITE_SHEET_FORMAT

Declared in `packages/project-model/src/sprite-sheet.ts`.

```ts
const SPRITE_SHEET_FORMAT: 1;
```

<a id="type-sprite-turns"></a>
### SPRITE_TURNS

Declared in `packages/project-model/src/sprite.ts`.

```ts
/** Where a figure faces when it is not one side fixed to every view. */
const SPRITE_TURNS: readonly ["object", "movement"];
```

<a id="type-sprite-animation"></a>
### SpriteAnimation

Declared in `packages/project-model/src/sprite-sheet.ts`.

```ts
interface SpriteAnimation {
  name: string;
  /** Starts again at its end (absent: it stops on its last picture). */
  loop?: true;
  /** Plays its steps back before it ends or starts again. */
  pingPong?: true;
  steps: SpriteStepRow[];
  directions: Partial<Record<SpriteDirection, SpriteDirectionFrames>>;
}
```

<a id="type-sprite-direction"></a>
### SpriteDirection

Declared in `packages/project-model/src/sprite-sheet.ts`.

```ts
type SpriteDirection = (typeof SPRITE_DIRECTIONS)[number];
```

<a id="type-sprite-direction-frames"></a>
### SpriteDirectionFrames

Declared in `packages/project-model/src/sprite-sheet.ts`.

```ts
/** A direction's frames, one a step, or the direction it is the mirror image of. */
type SpriteDirectionFrames = string[] | { mirror: SpriteDirection };
```

<a id="type-sprite-frame-row"></a>
### SpriteFrameRow

Declared in `packages/project-model/src/sprite-sheet.ts`.

```ts
/** A frame as stored; {@link spriteFrame} reads it. */
type SpriteFrameRow = FrameRect | [...FrameRect, ...FrameTrim] | [...FrameRect, ...FrameTrim, pivotX: number, pivotY: number];
```

<a id="type-sprite-grid"></a>
### SpriteGrid

Declared in `packages/project-model/src/sprite-sheet-edit.ts`.

```ts
/** An even grid of cells on one page: the short way to say hundreds of frames. */
interface SpriteGrid {
  /** The page's place in the list (absent 0). */
  page?: number;
  /** A cell's width and height in pixels. */
  cell: [number, number];
  /** Pixels before the first cell, from the left and from the top (absent none). */
  margin?: [number, number];
  /** Pixels between two cells, across and down (absent none). */
  spacing?: [number, number];
  /** Columns and rows (absent: as many as fit). */
  count?: [number, number];
  /** The frames are called `<name>-<row>-<column>`, both from 0 (absent: `p<page>`). */
  name?: string;
}
```

<a id="type-sprite-page"></a>
### SpritePage

Declared in `packages/project-model/src/sprite-sheet.ts`.

```ts
interface SpritePage {
  /** The colour texture's asset id; its alpha cuts the figure out. */
  color: string;
  /** The page's size in pixels as the frames were cut from it. */
  size: [number, number];
  normal?: string;
  packed?: string;
  emissive?: string;
}
```

<a id="type-sprite-sheet"></a>
### SpriteSheet

Declared in `packages/project-model/src/sprite-sheet.ts`.

```ts
interface SpriteSheet {
  spriteSheetFormat: typeof SPRITE_SHEET_FORMAT;
  sheetId: string;
  name: string;
  pixelsPerMetre: number;
  pivot?: [number, number];
  palette?: string;
  pages: SpritePage[];
  frames: SpriteFrameRow[];
  animations: SpriteAnimation[];
}
```

<a id="type-sprite-sheet-patch"></a>
### SpriteSheetPatch

Declared in `packages/project-model/src/sprite-sheet-edit.ts`.

```ts
interface SpriteSheetPatch {
  name?: string;
  pixelsPerMetre?: number;
  /** Null: the sheet has none of its own (the middle of a frame's bottom edge). */
  pivot?: [number, number] | null;
  /** Null: the sheet is not an indexed one. */
  palette?: string | null;
  /** The whole list: a sheet has a handful of pages, and frames name them by their place. */
  pages?: SpritePage[];
  removeFrames?: string[];
  /** Frames added, or put in place of the one with their id. */
  frames?: SpriteFrameRow[];
  removeAnimations?: string[];
  /** Animations added, or put in place of the one with their name. */
  animations?: SpriteAnimation[];
}
```

<a id="type-sprite-step-row"></a>
### SpriteStepRow

Declared in `packages/project-model/src/sprite-sheet.ts`.

```ts
/** A step as stored: its milliseconds, then the names of the events it sends as it starts. */
type SpriteStepRow = [ms: number, ...events: string[]];
```

<a id="type-sprite-turn"></a>
### SpriteTurn

Declared in `packages/project-model/src/sprite.ts`.

```ts
type SpriteTurn = (typeof SPRITE_TURNS)[number];
```
