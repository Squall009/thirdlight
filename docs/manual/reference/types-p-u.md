# Types (PrefabPartRemoval to UiDocument)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The declarations the ops' arguments and the JSON-valued fields name, as the source declares them (doc comments included).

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
  localId: string;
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
  /** Partial map of declared keys; omitted keys take their declaration default. */
  values?: Record<string, PropertyValue>;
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
   */
  values?: Record<string, unknown>[];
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
const SETTINGS_ENGINE_BINDINGS: readonly ["music", "sfx", "ui", "quality", "frameRateCap", "ambientOcclusion", "renderScale", "dynamicResolution", "master", "voice", "padStyle", "textureMemory"];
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
   * ambientOcclusion: an enum of off/ssao/gtao; renderScale: a number within 0.5–1; dynamicResolution: a bool;
   * padStyle: an enum of auto/xbox/playstation/switch/generic, the pad button labels shown; textureMemory: a number
   * within 1–`MEMORY_SCALE_MAX`, the scale of the cache-like GPU budgets: it lowers the machine's, and raises it only
   * where the figure the GPU is judged by was not reported: a discrete card's own memory (the desktop build reports none),
   * a shared GPU's system memory. Raise it only on a card that has the memory: past it a game may slow down, not fail).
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

<a id="type-stair-facing"></a>
### StairFacing

Declared in `packages/voxel/src/structures/definition.ts`.

```ts
/** Which way a stair climbs. */
type StairFacing = '+x' | '-x' | '+z' | '-z';
```

<a id="type-stamp-edit"></a>
### StampEdit

Declared in `packages/voxel/src/edit-command.ts`.

```ts
/**
 * A voxelized mesh placed with a transform: world = origin + scale × yaw(local),
 * yaw about the vertical axis given as [cos, sin] (resolved by the tool).
 * `stamp.hash` names the exact shape (stampShapeHash), so a changed stamp
 * asset is refused rather than silently giving different voxels.
 */
interface StampEdit extends EditBase, PaintOnly {
  readonly kind: 'stamp';
  readonly stamp: { readonly id: string; readonly hash: string };
  readonly origin: readonly [number, number, number];
  readonly yaw: readonly [number, number];
  readonly scale: number;
  readonly mode: EditMode;
  readonly voxel?: EditVoxel;
  readonly smooth: boolean;
}
```

<a id="type-stored-vertex-colors"></a>
### StoredVertexColors

Declared in `packages/project-model/src/types-v3.ts`.

```ts
/** A model's stored COLOR_0 setting (absent: data); see `AssetRecordV3.vertexColors`. */
type StoredVertexColors = 'tint' | 'trim';
```

<a id="type-stroke-surface-sample"></a>
### StrokeSurfaceSample

Declared in `packages/project-model/src/instance-brush.ts`.

```ts
/** The surface under one candidate: its height and the normal's X and Z (Y follows); null: nothing there. */
type StrokeSurfaceSample = [number, number, number] | null;
```

<a id="type-structure-opening"></a>
### StructureOpening

Declared in `packages/voxel/src/structures/definition.ts`.

```ts
interface StructureOpening {
  readonly id: string;
  /** The polygon whose edge it is on. */
  readonly polygon: string;
  /** Edge k of that polygon: point k to point k + 1. */
  readonly edge: number;
  readonly storey: number;
  /** Cells from the edge's start to the opening's first cell. */
  readonly at: number;
  readonly width: number;
  readonly height: number;
  /** Cells between the storey's floor and the opening's bottom (0: a door). */
  readonly sill: number;
  /** The id of the child object of the structure that fills it (a door leaf, a window pane, with a `voxelPortal`), never a model id; one naming no such child is dropped with an `opening_prop_dropped` warning. */
  readonly prop?: string;
}
```

<a id="type-structure-stair"></a>
### StructureStair

Declared in `packages/voxel/src/structures/definition.ts`.

```ts
interface StructureStair {
  readonly id: string;
  /** The polygon it stands in. */
  readonly polygon: string;
  /** The storey it climbs from (to the next). */
  readonly from: number;
  /** The first step's cell, [x, z]. */
  readonly at: readonly [number, number];
  readonly facing: StairFacing;
}
```

<a id="type-surface-bake"></a>
### SurfaceBake

Declared in `packages/project-model/src/lighting.ts`.

```ts
/**
 * The saved result of the live lighting: what WebGL 2, the low tier and
 * exports draw, and what live tiers start from.
 *
 * `files` are texture assets, each a 16-bit RGBA PNG used as a byte
 * container (the three-adapter's `surface-bake-file.ts` writes and reads
 * it): concatenated, their bytes are one saved file holding the tiles'
 * places, the cache's pages (RGBA half floats) and the probes' tiles as the
 * probe lighting draws them. The rest is a summary for the editor and the
 * stale check.
 */
interface SurfaceBake {
  /** ISO-8601 time of the bake. */
  createdAt: string;
  files: string[];
  /** The cache level its tiles were saved at (0: 10 cm texels, each level doubles). */
  level: number;
  /** Cache tiles, pages and texels saved, probes saved, and the files' bytes. */
  tiles: number;
  pages: number;
  probes: number;
  bytes: number;
  /** The run's time to settle (ms). */
  millis: number;
  /** Hashes of the baked/mixed lights and the static objects at bake time (stale check). */
  lightsHash: string;
  staticsHash: string;
  /** The texture sky's turn the probes saw (degrees; absent: 0). */
  skyRotation?: number;
  /** Terrain rings saved (absent: none, or a bake made before terrain was saved). */
  rings?: number;
}
```

<a id="type-surface-mode"></a>
### SurfaceMode

Declared in `packages/voxel/src/edit-command.ts`.

```ts
/**
 * What only a brush does: it moves what is there instead of writing a voxel.
 * - `smooth` relaxes the ground's surface under the brush (no voxel), or the
 *   density of the gas its voxel names;
 * - `flatten` moves the ground's surface toward the plane at `height`.
 */
type SurfaceMode = 'smooth' | 'flatten';
```

<a id="type-surface-preset-name"></a>
### SurfacePresetName

Declared in `packages/commands/src/change-types.ts`.

```ts
/** The three built-in surface-preset names. */
type SurfacePresetName = 'matte-ground' | 'signal-red' | 'emissive-accent';
```

<a id="type-timeline-easings"></a>
### TIMELINE_EASINGS

Declared in `packages/project-model/src/timelines.ts`.

```ts
/** How a value moves from the previous key to this one (`step`: holds the previous value, then jumps). */
const TIMELINE_EASINGS: readonly ["linear", "step", "easeIn", "easeOut", "easeInOut"];
```

<a id="type-timeline-track-types"></a>
### TIMELINE_TRACK_TYPES

Declared in `packages/project-model/src/timelines.ts`.

```ts
const TIMELINE_TRACK_TYPES: readonly ["camera", "transform", "animator", "audio", "dialogue", "effect", "activation", "signal", "fade", "letterbox", "wait", "material", "materialSwap", "environment", "mode", "character"];
```

<a id="type-timeline-asset"></a>
### TimelineAsset

Declared in `packages/project-model/src/timelines.ts`.

```ts
interface TimelineAsset {
  timelineId: string;
  name: string;
  duration: number;
  slots?: TimelineSlot[];
  markers?: TimelineMarker[];
  tracks: TimelineTrack[];
  /** An input action that skips the timeline while it plays. */
  skipAction?: string;
  /** Plays when a run starts (default bindings). */
  playOnStart?: boolean;
  /** Plays when this signal fires (default bindings). */
  playOnSignal?: string;
}
```

<a id="type-timeline-easing"></a>
### TimelineEasing

Declared in `packages/project-model/src/timelines.ts`.

```ts
type TimelineEasing = (typeof TIMELINE_EASINGS)[number];
```

<a id="type-timeline-key"></a>
### TimelineKey

Declared in `packages/project-model/src/timelines.ts`.

```ts
interface TimelineKey {
  /** Seconds from the timeline's start (0 – duration). */
  time: number;
  /** A clip's length (seconds): effect, sfx. */
  duration?: number;
  easing?: TimelineEasing;
  // camera
  camera?: string;
  release?: boolean;
  blend?: 'cut' | 'linear' | 'eased';
  blendTime?: number;
  progress?: [number, number];
  // transform
  position?: [number, number, number];
  rotation?: [number, number, number, number];
  scale?: [number, number, number];
  // animator / audio
  kind?: 'set' | 'trigger' | 'play' | 'music' | 'release' | 'stinger' | 'sfx';
  name?: string;
  value?: TimelineValue | boolean;
  fade?: number;
  layer?: number;
  asset?: string;
  volume?: number;
  loop?: boolean;
  at?: string;
  /** Stinger / sfx: how late (ms) it may still start when its file is not ready yet (absent: the engine's default). */
  maxLateMs?: number;
  // dialogue
  dialogue?: string;
  node?: string;
  wait?: boolean;
  // effect
  effect?: string;
  params?: Record<string, number | number[] | string>;
  // activation
  active?: boolean;
  // materialSwap: slot (a model's material name, or "*") → materialId; null: the authored material again
  materials?: Record<string, string | null>;
  // signal
  onSkip?: 'fire' | 'drop';
  // fade
  color?: string;
  // wait
  action?: string;
  timeout?: number;
  // environment
  preset?: string;
  // mode: the game mode; character: place | walk
  mode?: string;
  // character
  /** Degrees about +Y (0 faces +Z, 90 faces +X): where a character faces once placed or arrived, or now. */
  facing?: number;
  /** A walk key: at the run speed. */
  run?: boolean;
  /** Switch the character's controller off (it stays where it is: no input, no gravity) or on. */
  enabled?: boolean;
}
```

<a id="type-timeline-marker"></a>
### TimelineMarker

Declared in `packages/project-model/src/timelines.ts`.

```ts
interface TimelineMarker {
  name: string;
  time: number;
}
```

<a id="type-timeline-slot"></a>
### TimelineSlot

Declared in `packages/project-model/src/timelines.ts`.

```ts
interface TimelineSlot {
  /** The name tracks use (`[A-Za-z_][A-Za-z0-9_]{0,31}`). */
  name: string;
  /** The default binding (an entity id); a play call may bind another. */
  entity?: string;
}
```

<a id="type-timeline-track"></a>
### TimelineTrack

Declared in `packages/project-model/src/timelines.ts`.

```ts
interface TimelineTrack {
  /** Unique in the timeline. */
  trackId: string;
  type: TimelineTrackType;
  name?: string;
  /** A muted track does nothing (editing aid). */
  muted?: boolean;
  /** The bound object (a slot name): transform, animator, activation, material. */
  target?: string;
  keys: TimelineKey[];
  /** camera: what happens at the end (absent: release). */
  end?: 'release' | 'keep';
  endBlend?: 'cut' | 'linear' | 'eased';
  endBlendTime?: number;
  /** fade / letterbox: keep the last value after the timeline ends (absent: cleared). */
  hold?: boolean;
  /** audio: give the music back to the game flow when the timeline ends. */
  releaseMusic?: boolean;
  /** material: the parameter key and, optionally, the one material. */
  param?: string;
  material?: string;
  /** character: the player's input still moves the character while the track plays (absent: the track holds it). */
  playerInput?: boolean;
}
```

<a id="type-timeline-track-type"></a>
### TimelineTrackType

Declared in `packages/project-model/src/timelines.ts`.

```ts
type TimelineTrackType = (typeof TIMELINE_TRACK_TYPES)[number];
```

<a id="type-timeline-value"></a>
### TimelineValue

Declared in `packages/project-model/src/timelines.ts`.

```ts
type TimelineValue = number | number[] | string;
```

<a id="type-trim-cell"></a>
### TrimCell

Declared in `packages/project-model/src/trim-sheet.ts`.

```ts
/** A decal cell's place on the sheet: a named rectangle in pixels, [x, y] its top-left corner counted from the image's top-left. */
interface TrimCell {
  /** The cell's name (an id), unique among the sheet's cells; decal materials name it. */
  name: string;
  /** [x, y, width, height] in pixels, inside the sheet. */
  rect: [number, number, number, number];
}
```

<a id="type-trim-region"></a>
### TrimRegion

Declared in `packages/project-model/src/voxel-trim-layout.ts`.

```ts
/**
 * The trim layouts for voxel kit detail pieces, as the kit check reads
 * them (docs/architecture/voxel-trim-layout.md, v1): a kit's layout is
 * its own choice, a recommendation, never a standard. The one named
 * layout, `detail-trim`, is the engine's example, so its rows stay
 * labelled draft; a kit declaring its own sheet layout is checked against
 * that, labelled as the kit's.
 *
 * Pixels are on the authored sheet (glTF convention: v from the top). A
 * field or strip tiles in u (any u is inside it); a cap is one square
 * cell. A UV must stay half a texel inside its region.
 */
interface TrimRegion {
  readonly id: string;
  readonly kind: 'field' | 'strip' | 'profiled' | 'cap';
  /** The region's real height (field, strips) or side (caps), metres. */
  readonly metres: number;
  /** Usable pixel rows, top to bottom (exclusive end). */
  readonly y: readonly [number, number];
  /** Usable pixel columns of a cap cell (absent: tiles in u). */
  readonly x?: readonly [number, number];
}
```

<a id="type-trim-row"></a>
### TrimRow

Declared in `packages/project-model/src/trim-sheet.ts`.

```ts
/** A row's place on the sheet: pixel rows `top` (inclusive) to `bottom` (exclusive), counted from the image's top. */
interface TrimRow {
  /** The semantic slot the row fills (an id: `floor`, `lower_wall`, …); unique on the sheet. */
  slot: string;
  top: number;
  bottom: number;
  /** Pixels per metre along u for this row (absent: the sheet's). */
  texelDensity?: number;
  /** The row tiles in v too (its padding continues its wrap, and strips may stack it up a wall). */
  tileV?: boolean;
}
```

<a id="type-trim-sheet"></a>
### TrimSheet

Declared in `packages/project-model/src/trim-sheet.ts`.

```ts
/** A trim sheet's row table (a trim material's `trim`). */
interface TrimSheet {
  /** The sheet's size in pixels [width, height] (level 0 of its textures). */
  size: [number, number];
  /** Pixels per metre along u (each row may set its own). */
  texelDensity: number;
  /** Pixels above and below every row that repeat its edge (or continue its wrap). */
  padding: number;
  /** At least one row, or none on a decal page (a sheet with cells, used as a decal source): every reader takes none. */
  rows: TrimRow[];
  /** Decal cells (absent: none). */
  cells?: TrimCell[];
  /**
   * Rows are drawn at their real metre height (absent: the way sheets were
   * drawn before, each part fitted to a whole number of rows — stored sheets
   * keep their look until this is turned on). See `trimRunMapping`.
   */
  realHeight?: boolean;
}
```

<a id="type-ui-action"></a>
### UiAction

Declared in `packages/project-model/src/ui-documents.ts`.

```ts
/** What a button click (or an input submit, a cancel, a focus) does. */
type UiAction =
  /** Raise a UI event to scripts (on the next input frame). */
  | { do: 'event'; name: string; value?: UiScalar | UiBinding }
  /** An engine action of the game shell (resume, quit to title, save, load, set a setting, …). */
  | { do: 'engine'; action: UiEngineAction; screen?: 'title' | 'pause' | 'settings' | 'controls' | 'save' | 'load'; scene?: string; slot?: string; setting?: SettingsEngineBinding; value?: number | string; step?: number; input?: string; device?: 'keyboardMouse' | 'gamepad'; index?: number; part?: 'negative' | 'positive' | 'up' | 'down' | 'left' | 'right'; policy?: 'swap' | 'refuse' | 'allow' }
  /** Show / hide / toggle a UI document (through the input frame, so replays hold). */
  | { do: 'show' | 'hide' | 'toggle'; doc: string }
  /** Play a tween of this document (presentation only). */
  | { do: 'play'; tween: string; widget?: string }
  /** Switch to a game mode (through the input frame, so replays hold). */
  | { do: 'mode'; mode: string }
  /**
   * A dialogue input (on the next input frame, so replays hold):
   * advance (or reveal the rest of the line), choose (the list item's index,
   * or `value`), skip (toggle skipping seen lines), auto (toggle
   * auto-advance), backlog (toggle the backlog view).
   */
  | { do: 'dialogue'; input: UiDialogueInput; value?: number }
  /**
   * Submit a text input of this document (`input`: its id; one in the same list item first): its `onSubmit` runs with
   * its text as Enter would (a password's once, secret), without taking the focus from where it is.
   */
  | { do: 'submit'; input: string };
```

<a id="type-ui-bindable"></a>
### UiBindable

Declared in `packages/project-model/src/ui-documents.ts`.

```ts
type UiBindable<T> = T | UiBinding;
```

<a id="type-ui-binding"></a>
### UiBinding

Declared in `packages/project-model/src/ui-documents.ts`.

```ts
/** A value from the view model: `{ "bind": "path" }` (`"!path"` negates a boolean). */
interface UiBinding {
  bind: string;
}
```

<a id="type-ui-color"></a>
### UiColor

Declared in `packages/project-model/src/ui-documents.ts`.

```ts
/** A colour: `#rgb`, `#rrggbb` or `#rrggbbaa`. */
type UiColor = string;
```

<a id="type-ui-dialogue-input"></a>
### UiDialogueInput

Declared in `packages/project-model/src/ui-documents.ts`.

```ts
type UiDialogueInput = 'advance' | 'choose' | 'skip' | 'auto' | 'backlog';
```

<a id="type-ui-document"></a>
### UiDocument

Declared in `packages/project-model/src/ui-documents.ts`.

```ts
interface UiDocument {
  uiDocumentId: string;
  name: string;
  /** Z-order layer (−100–100, higher on top; absent 0). Documents of one layer stack in show order. */
  layer?: number;
  /** A modal document blocks the documents under it and takes the focus (absent false). */
  modal?: boolean;
  /** Take the keyboard/gamepad focus when shown (absent: `modal`). */
  focus?: boolean;
  /** The input action map active while it has the focus (absent: every map stays active). */
  actionMap?: string;
  theme?: string;
  /**
   * Scale with the view: `reference` [w, h] px drawn to fit the view
   * (`fit`), its width or its height, to cover it (`cover`: the box larger
   * than the view, centred) or to fit and grow the box to the view's aspect
   * (`expand`: anchors 0 and 1 are the view's edges).
   */
  scale?: { reference: [number, number]; mode: UiScaleMode };
  styles?: Record<string, UiStyle>;
  icons?: Record<string, UiIcon>;
  tweens?: Record<string, UiTween>;
  showTween?: string;
  hideTween?: string;
  initialFocus?: string;
  /** What the cancel input (Back, pad B) does while it has the focus. */
  onCancel?: UiAction | UiAction[];
  /** The sounds of every widget that takes the pointer or the focus, unless its style or itself names one. */
  sounds?: UiSounds;
  /** Texture asset ids fetched and decoded when the document opens (before widgets reference them). */
  preloadImages?: string[];
  root: UiWidget;
}
```
