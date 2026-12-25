# Types (AcknowledgeBehaviorTrustArgs to FLUID_FIELDS)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The declarations the ops' arguments and the JSON-valued fields name, as the source declares them (doc comments included).

<a id="type-acknowledge-behavior-trust-args"></a>
### AcknowledgeBehaviorTrustArgs

Declared in `packages/commands/src/types.ts`.

```ts
/** `acknowledgeBehaviorTrust` args. */
interface AcknowledgeBehaviorTrustArgs {
  sourceDigest: string;
}
```

<a id="type-ambient-occlusion-kinds"></a>
### AMBIENT_OCCLUSION_KINDS

Declared in `packages/project-model/src/render-settings.ts`.

```ts
/**
 * The kinds of ambient occlusion. `ssao`: fast screen-space occlusion at half
 * resolution (what new projects are made with); `gtao`: ground-truth AO,
 * darker and more exact in creases, about twice the cost (what a project that
 * does not set the kind draws, as every project did before the setting
 * existed); `off`: none. Either darkens only the indirect light (ambient, sky
 * and probe light), never the
 * direct light of the sun and per-pixel lamps, and only where a scene's look
 * turns ambient occlusion on.
 */
const AMBIENT_OCCLUSION_KINDS: readonly ["off", "ssao", "gtao"];
```

<a id="type-ambient-occlusion-kind"></a>
### AmbientOcclusionKind

Declared in `packages/project-model/src/render-settings.ts`.

```ts
type AmbientOcclusionKind = (typeof AMBIENT_OCCLUSION_KINDS)[number];
```

<a id="type-animation-role-binding-value"></a>
### AnimationRoleBindingValue

Declared in `packages/commands/src/types.ts`.

```ts
/** One rigid animation role binding. */
interface AnimationRoleBindingValue {
  clipIndex: number;
  clipName: string;
}
```

<a id="type-animator-condition-ops"></a>
### ANIMATOR_CONDITION_OPS

Declared in `packages/project-model/src/animator.ts`.

```ts
const ANIMATOR_CONDITION_OPS: readonly ["greater", "less", "equals", "notEquals", "true", "false", "trigger"];
```

<a id="type-animator-parameter-types"></a>
### ANIMATOR_PARAMETER_TYPES

Declared in `packages/project-model/src/animator.ts`.

```ts
const ANIMATOR_PARAMETER_TYPES: readonly ["float", "int", "bool", "trigger"];
```

<a id="type-animator-blend-child"></a>
### AnimatorBlendChild

Declared in `packages/project-model/src/animator.ts`.

```ts
/** One clip of a 1D blend tree. */
interface AnimatorBlendChild {
  threshold: number;
  clip: AnimatorClipRef;
  /**
   * The ground speed (m/s) the clip was authored for. The tree matches its
   * parameter only when every child has one (a tree being filled in clip by
   * clip plays as authored until then).
   */
  speed?: number;
  position?: [number, number];
}
```

<a id="type-animator-clip-ref"></a>
### AnimatorClipRef

Declared in `packages/project-model/src/animator.ts`.

```ts
interface AnimatorClipRef {
  assetId: string;
  clip: string;
  /** Seconds (the clip's length in the file). */
  duration: number;
}
```

<a id="type-animator-condition"></a>
### AnimatorCondition

Declared in `packages/project-model/src/animator.ts`.

```ts
interface AnimatorCondition {
  parameter: string;
  op: AnimatorConditionOp;
  value?: number;
}
```

<a id="type-animator-condition-op"></a>
### AnimatorConditionOp

Declared in `packages/project-model/src/animator.ts`.

```ts
type AnimatorConditionOp = (typeof ANIMATOR_CONDITION_OPS)[number];
```

<a id="type-animator-controller"></a>
### AnimatorController

Declared in `packages/project-model/src/animator.ts`.

```ts
interface AnimatorController {
  controllerId: string;
  name: string;
  parameters: AnimatorParameter[];
  /** The base layer's states, transitions and entry state. */
  states: AnimatorState[];
  transitions: AnimatorTransition[];
  entry: string;
  events: AnimatorEvent[];
  /** Override layers over the base layer (absent = the base layer only). */
  layers?: AnimatorLayer[];
  /**
   * Morph targets (blend shapes) whose weight follows a float
   * parameter, clamped to 0–1 (absent = none; scripts may set others).
   */
  morphs?: AnimatorMorphBinding[];
  /** The base layer's graph layout (editor-only). */
  layout?: AnimatorLayout;
}
```

<a id="type-animator-event"></a>
### AnimatorEvent

Declared in `packages/project-model/src/animator.ts`.

```ts
interface AnimatorEvent {
  /** The clip (by asset and name) and the time in it (seconds). */
  assetId: string;
  clip: string;
  time: number;
  name: string;
}
```

<a id="type-animator-layer"></a>
### AnimatorLayer

Declared in `packages/project-model/src/animator.ts`.

```ts
/** An override layer (drawn over the base layer and the layers before it). */
interface AnimatorLayer {
  name: string;
  /** The bone (node) names this layer drives, as the model's skeleton names them; empty = every bone. */
  mask: string[];
  /** 0–1: how much the layer replaces the layers under it on its bones. */
  weight: number;
  /** A float parameter (clamped to 0–1) the weight is multiplied by. */
  weightParameter?: string;
  states: AnimatorState[];
  transitions: AnimatorTransition[];
  entry: string;
  /** This layer's graph layout (editor-only). */
  layout?: AnimatorLayout;
}
```

<a id="type-animator-layout"></a>
### AnimatorLayout

Declared in `packages/project-model/src/animator.ts`.

```ts
/**
 * Editor-only layout of one graph of a controller (a layer's
 * state machine or a blend tree's clips) in the graph editor: where its
 * fixed nodes sit, its groups and comments, and its collapsed nodes. Optional
 * (absent = auto-layout); the game never reads it and exports drop it.
 */
interface AnimatorLayout {
  /** The Entry node's top-left (graph units). */
  entry?: [number, number];
  /** The Any State node's top-left. */
  any?: [number, number];
  /** A blend tree's Blend node's top-left. */
  output?: [number, number];
  groups?: GraphGroup[];
  comments?: GraphComment[];
  /** Ids of collapsed nodes (states, blend clips "C<i>", or "ENTRY"/"ANY"/"OUT"). */
  collapsed?: string[];
}
```

<a id="type-animator-morph-binding"></a>
### AnimatorMorphBinding

Declared in `packages/project-model/src/animator.ts`.

```ts
/** One morph target driven by a parameter. */
interface AnimatorMorphBinding {
  /** The morph target's name in the model's meshes. */
  target: string;
  /** A float parameter of the controller (its value, clamped to 0–1, is the weight). */
  parameter: string;
}
```

<a id="type-animator-motion"></a>
### AnimatorMotion

Declared in `packages/project-model/src/animator.ts`.

```ts
type AnimatorMotion =
  | { kind: 'clip'; clip: AnimatorClipRef }
  | {
      kind: 'blend1d';
      parameter: string;
      /**
       * `speed`: the ground speed (m/s) the clip was authored for. When every
       * child has one, the tree reads its parameter as a ground speed and
       * scales time so the blended speed matches it (Unity's homogeneous
       * speed): feet stay planted across the whole range, not only at the
       * thresholds. `position`: where the graph editor draws the clip
       * (editor-only).
       */
      children: AnimatorBlendChild[];
      /** The blend tree graph's layout (editor-only). */
      layout?: AnimatorLayout;
    }
  /** Override layers only: nothing plays (the layers under it show through). */
  | { kind: 'empty' }
  /** A sprite's controller: an animation of the sheet its object shows, by its name. */
  | { kind: 'sprite'; animation: string };
```

<a id="type-animator-parameter"></a>
### AnimatorParameter

Declared in `packages/project-model/src/animator.ts`.

```ts
interface AnimatorParameter {
  name: string;
  type: AnimatorParameterType;
  /** Number for float/int, boolean for bool; triggers start unset. */
  default?: number | boolean;
}
```

<a id="type-animator-parameter-type"></a>
### AnimatorParameterType

Declared in `packages/project-model/src/animator.ts`.

```ts
type AnimatorParameterType = (typeof ANIMATOR_PARAMETER_TYPES)[number];
```

<a id="type-animator-state"></a>
### AnimatorState

Declared in `packages/project-model/src/animator.ts`.

```ts
interface AnimatorState {
  id: string;
  name: string;
  motion: AnimatorMotion;
  /** Playback speed (× the speed parameter when there is one). */
  speed: number;
  speedParameter?: string;
  loop: boolean;
  /** Where the editor draws the state. */
  position?: [number, number];
}
```

<a id="type-animator-transition"></a>
### AnimatorTransition

Declared in `packages/project-model/src/animator.ts`.

```ts
interface AnimatorTransition {
  /** A state id, or "*" (any state). */
  from: string;
  to: string;
  conditions: AnimatorCondition[];
  /** Crossfade in seconds. */
  duration: number;
  /** Normalized time of the source state after which the transition may fire (absent = any time). */
  exitTime?: number;
  /** "source": a newer transition from the current state may cut in during the crossfade. */
  interruption?: 'none' | 'source';
}
```

<a id="type-antialias-kinds"></a>
### ANTIALIAS_KINDS

Declared in `packages/project-model/src/materials.ts`.

```ts
/**
 * The anti-aliasing kinds a look draws with: none (MSAA only), FXAA, SMAA,
 * or temporal upscaling (`taau`: anti-aliased and upscaled from the render
 * scale over frames; where a view cannot run it, SMAA).
 */
const ANTIALIAS_KINDS: readonly ["none", "fxaa", "smaa", "taau"];
```

<a id="type-antialias-kind"></a>
### AntialiasKind

Declared in `packages/project-model/src/materials.ts`.

```ts
type AntialiasKind = (typeof ANTIALIAS_KINDS)[number];
```

<a id="type-apply-surface-preset-args"></a>
### ApplySurfacePresetArgs

Declared in `packages/commands/src/types.ts`.

```ts
/** `applySurfacePreset` args. */
interface ApplySurfacePresetArgs {
  entityId: string;
  preset: SurfacePresetName;
}
```

<a id="type-asset-kind"></a>
### AssetKind

Declared in `packages/project-model/src/types-v3.ts`.

```ts
/** `audio`: any Ogg Vorbis/Opus, MP3, WAV or FLAC file (`audio-assets.ts`). */
type AssetKind = 'model' | 'audio' | 'texture' | 'font';
```

<a id="type-asset-metrics"></a>
### AssetMetrics

Declared in `packages/project-model/src/types-v2.ts`.

```ts
/** The bounded decoded-resource metrics. */
interface AssetMetrics {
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
```

<a id="type-audio-recipe"></a>
### AudioRecipe

Declared in `packages/project-model/src/audio-assets.ts`.

```ts
interface AudioRecipe {
  profile: 'audio';
  recipeVersion: 1;
  toolchain: Record<string, string>;
}
```

<a id="type-biome-def"></a>
### BiomeDef

Declared in `packages/project-model/src/biome.ts`.

```ts
interface BiomeDef {
  biomeFormat: number;
  biomeId: string;
  name: string;
  colour: string;
  depthM: number;
  rules: BiomeRule[];
  fallback: number;
}
```

<a id="type-biome-map-args"></a>
### BiomeMapArgs

Declared in `packages/workspace/src/voxel-world-answers.ts`.

```ts
/**
 * A biome map's fields (`importBiomeMap`'s and a layers start's `biomes`): `image` a colour image of the game folder
 * (PNG, JPEG, WebP or 24/32-bit BMP); `colours` its table, `{colour: '#rrggbb', biome}` each naming a project biome;
 * `tolerance` the colour distance a pixel may lie from a row's colour and still take its biome (default 32);
 * `metresPerPixel` and `origin` its placement as a heightmap's (default: the heightmap's).
 */
interface BiomeMapArgs {
  image: string;
  colours: Array<{ colour: string; biome: string }>;
  tolerance?: number;
  metresPerPixel?: number;
  origin?: [number, number];
}
```

<a id="type-biome-rule"></a>
### BiomeRule

Declared in `packages/project-model/src/biome.ts`.

```ts
/** One rule: a voxel material id, and where it holds (absent: everywhere). */
interface BiomeRule {
  material: number;
  conditions?: DressingConditions;
}
```

<a id="type-box-args"></a>
### BoxArgs

Declared in `packages/commands/src/entity-types.ts`.

```ts
/** Box args for createEntity: only when `kind` is `"box"`. */
interface BoxArgs {
  size?: readonly number[];
  material?: { color?: string };
}
```

<a id="type-brush-edit"></a>
### BrushEdit

Declared in `packages/voxel/src/edit-command.ts`.

```ts
/** A brush stroke: one shape dragged through dab centres; a cell's coverage is the most any dab gives it. */
interface BrushEdit extends EditBase, PaintOnly {
  readonly kind: 'brush';
  readonly shape: BrushShape;
  readonly size: readonly [number, number, number];
  /** Dab centres, x y z flat, in cells (at least one dab). */
  readonly points: readonly number[];
  readonly mode: BrushMode;
  /** Absent for `dig`, `degas`, `flatten` and a `smooth` of the ground; a `smooth` or a `gas` names the gas. */
  readonly voxel?: EditVoxel;
  /**
   * A soft rim: partial density there for `add` and `dig` (projected
   * materials) and for `gas` and `degas`; for `smooth` and `flatten` the
   * stroke's weight falls with the coverage instead of ending at half of it.
   */
  readonly smooth: boolean;
  /** `flatten` only: the plane's height in cells. */
  readonly height?: number;
  /** Version 6, `smooth` and `flatten` only (0 … 1; absent: 1): the share of the way to its target a column moves where the brush's weight is whole. */
  readonly strength?: number;
  /** `gas` and `degas` only (1 … 15): the density written, or taken out, where the brush covers a whole cell. */
  readonly density?: number;
}
```

<a id="type-brush-falloff"></a>
### BrushFalloff

Declared in `packages/project-model/src/paint-brush.ts`.

```ts
type BrushFalloff = 'smooth' | 'linear' | 'constant' | 'curve';
```

<a id="type-brush-mask"></a>
### BrushMask

Declared in `packages/project-model/src/paint-brush.ts`.

```ts
/**
 * A stroke's noise mask: world-anchored fractal value noise (`value-noise.ts`)
 * a dab's weight is multiplied by at each point. Anchored to the target's
 * frame, not to the brush, so tiles, chunks and repeated strokes meet without
 * a seam.
 */
interface BrushMask {
  /** Metres one lattice cell of the first octave spans. */
  scale: number;
  /** How sharply the noise turns from 0 to 1 around the threshold (1: as it is). */
  contrast: number;
  /** The noise value (0–1) that maps to half weight: higher leaves more unpainted. */
  threshold: number;
  /** Layers of detail (1–5). */
  octaves: number;
  /** Another seed, another pattern (a whole number). */
  seed: number;
}
```

<a id="type-brush-mode"></a>
### BrushMode

Declared in `packages/voxel/src/edit-command.ts`.

```ts
/** A brush's mode. */
type BrushMode = EditMode | SurfaceMode | GasMode;
```

<a id="type-brush-shape"></a>
### BrushShape

Declared in `packages/voxel/src/edit-command.ts`.

```ts
/**
 * Brush shapes; `size` is half extents in cells on x, y, z. A sphere's are
 * all its radius and a cylinder's x and z its radius: the canonical form
 * fills them in from size[0] (and size[1]), so one stroke has one payload.
 */
type BrushShape = 'sphere' | 'box' | 'cylinder';
```

<a id="type-brush-vec3"></a>
### BrushVec3

Declared in `packages/project-model/src/instance-brush.ts`.

```ts
type BrushVec3 = [number, number, number];
```

<a id="type-cell-meta-value"></a>
### CellMetaValue

Declared in `packages/project-model/src/block-chunk-binary.ts`.

```ts
/** A metadata value a stored cell holds: bool, number (int/float) or string. */
type CellMetaValue = boolean | number | string;
```

<a id="type-collider-from-model-args"></a>
### ColliderFromModelArgs

Declared in `packages/commands/src/collider-model-ops.ts`.

```ts
/** `colliderFromModel` args: the object and what to make. */
interface ColliderFromModelArgs {
  entityId: string;
  kind: ModelColliderKind;
}
```

<a id="type-converted-from"></a>
### ConvertedFrom

Declared in `packages/project-model/src/types-v2.ts`.

```ts
/** The original a converted asset version was made from. */
type ConvertedFrom =
  | {
      format: 'fbx';
      sourceDigest: string;
      sourceByteLength: number;
      sourcePath?: string;
      converter: { name: 'blender'; version: string };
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
```

<a id="type-copy-edit"></a>
### CopyEdit

Declared in `packages/voxel/src/edit-command.ts`.

```ts
/**
 * A box of cells copied to another place of the same grid (edit-copy.ts):
 * every source cell is read before the first write, so boxes that overlap
 * are exact. The box is turned by `turn` quarter turns about the vertical,
 * then mirrored across its own middle (`mirror`), by index arithmetic; `to`
 * is the cell the turned box's min corner lands on. `move` leaves the
 * source cells air (those the copy does not write over); `skipAir` writes
 * nothing where the source holds air. Defaults (turn 0, no mirror, false)
 * are left out of the canonical form, so one copy has one payload.
 */
interface CopyEdit extends EditBase {
  readonly v: 4 | 5 | 6 | 7 | 8 | 9;
  readonly kind: 'copy';
  /** The source cells, both corners inclusive. */
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly to: readonly [number, number, number];
  readonly turn?: 1 | 2 | 3;
  readonly mirror?: 'x' | 'z';
  readonly move?: true;
  readonly skipAir?: true;
}
```

<a id="type-create-entity-args"></a>
### CreateEntityArgs

Declared in `packages/commands/src/entity-types.ts`.

```ts
interface CreateEntityArgs {
  /** `folder`: organisation only — no transform, box, model or components. */
  kind: 'group' | 'box' | 'model' | 'folder';
  parentId?: string | null;
  name?: string;
  /** The entity flags and tags, as `updateEntity` sets them (absent: active, visible, unlocked, not static, not kept loaded, no tags). */
  active?: boolean;
  visible?: boolean;
  locked?: boolean;
  static?: boolean;
  keepLoaded?: boolean;
  /** Tag names of the project's registry. */
  tags?: string[];
  transform?: PartialTransformArgs;
  /** Only when `kind` is `"box"`. */
  box?: BoxArgs;
  /** Only when `kind` is `"model"` (required then). */
  model?: ModelArgs;
  /**
   * The add-capable components created in the same transaction:
   * `collider`, `controller`, `playerSpawn`, `light`, `surface`,
   * `modelAnimation`; never `null`.
   */
  components?: Record<string, unknown>;
  /** Copies a built-in preset row onto `components.surface`. */
  surfacePreset?: SurfacePresetName;
  /**
   * `folder` only: objects created inside the new folder in the same
   * transaction (one undo), e.g. every piece of a multi-piece model. Each is
   * a `box`/`model`/`group` create without `parentId` or `children`.
   */
  children?: CreateEntityArgs[];
}
```

<a id="type-create-folder-args"></a>
### CreateFolderArgs

Declared in `packages/commands/src/move-ops.ts`.

```ts
/** `createFolder` args: the folder to make (its parents are made too). */
interface CreateFolderArgs {
  folder: string;
}
```

<a id="type-create-prefab-args"></a>
### CreatePrefabArgs

Declared in `packages/commands/src/types.ts`.

```ts
/** `createPrefab` args. */
interface CreatePrefabArgs {
  /** ID syntax; not already in `content.prefabs`. */
  prefabId: string;
  /** 1–128 chars, no control characters. */
  displayName: string;
  /** Existing entity ID in the current scene. */
  sourceEntityId: string;
}
```

<a id="type-create-prefab-variant-args"></a>
### CreatePrefabVariantArgs

Declared in `packages/commands/src/prefab-link-types.ts`.

```ts
/** `createPrefabVariant`: a new prefab made of one linked copy of `basePrefabId`. */
interface CreatePrefabVariantArgs {
  basePrefabId: string;
  prefabId: string;
  displayName: string;
}
```

<a id="type-cursor-mode"></a>
### CursorMode

Declared in `packages/project-model/src/input.ts`.

```ts
/** The cursor while a map is active — free (visible, moves) or locked (hidden, held in the view; the movement still counts). */
type CursorMode = 'free' | 'locked';
```

<a id="type-damage-stage-span"></a>
### DamageStageSpan

Declared in `packages/voxel/src/damage-stages.ts`.

```ts
/** One stage's integrity range (both ends included, 1 … 14) and, for stages 2 and 3, the pieces each neighbour face carries. */
interface DamageStageSpan {
  readonly min: number;
  readonly max: number;
  /** Stages 2 and 3: damage pieces a face toward the hole (1 … {@link DAMAGE_PIECES_MAX}; absent: the default). */
  readonly pieces?: number;
}
```

<a id="type-decal-cell-ref"></a>
### DecalCellRef

Declared in `packages/project-model/src/decals.ts`.

```ts
/** A decal material's cell of a trim sheet: the sheet (a trim material) and the cell's name in its `cells`. */
interface DecalCellRef {
  sheet: string;
  cell: string;
}
```

<a id="type-decal-page-layer-ref"></a>
### DecalPageLayerRef

Declared in `packages/project-model/src/decal-pages.ts`.

```ts
interface DecalPageLayerRef {
  /** The texture array (a texture asset id of the build). */
  texture: string;
  layer: number;
}
```

<a id="type-decal-page-ref"></a>
### DecalPageRef

Declared in `packages/project-model/src/decal-pages.ts`.

```ts
/** The place a build hands the runtime with a decal material (`decalPage`): the rectangle and each set's array and layer. */
interface DecalPageRef {
  /** [u0, v0, u1, v1] on the page, 0–1 from its top-left, inset half a texel. */
  rect: [number, number, number, number];
  /** The deepest mip level sampling may reach. */
  mip: number;
  albedo?: DecalPageLayerRef;
  normal?: DecalPageLayerRef;
  orm?: DecalPageLayerRef;
}
```

<a id="type-declared-property"></a>
### DeclaredProperty

Declared in `packages/project-model/src/types-v2.ts`.

```ts
interface DeclaredProperty {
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
```

<a id="type-delete-entity-args"></a>
### DeleteEntityArgs

Declared in `packages/commands/src/types.ts`.

```ts
interface DeleteEntityArgs {
  entityId: string;
  /**
   * More objects deleted with `entityId` (each with its subtree), in the same
   * transaction: one revision, one undo — a delete of a multi-selection.
   * Distinct, without `entityId`; a child named with its parent goes with it.
   */
  entityIds?: string[];
}
```

<a id="type-delete-resources-args"></a>
### DeleteResourcesArgs

Declared in `packages/commands/src/delete-resources.ts`.

```ts
/** `deleteResources` args: the items, and the folders with everything the project holds in them. */
interface DeleteResourcesArgs {
  items?: MoveItemRef[];
  folders?: string[];
}
```

<a id="type-dialogue-document"></a>
### DialogueDocument

Declared in `packages/project-model/src/dialogue.ts`.

```ts
interface DialogueDocument {
  dialogueId: string;
  name: string;
  graph: GraphData;
}
```

<a id="type-dialogue-settings"></a>
### DialogueSettings

Declared in `packages/project-model/src/dialogue.ts`.

```ts
interface DialogueSettings {
  /** Characters per second of the typewriter reveal; 0 = the whole line at once (absent: 40). */
  textSpeed?: number;
  /** Lines advance by themselves after the voice clip (or the reveal) ends, unless a line says otherwise (absent: false). */
  autoAdvance?: boolean;
  /** Seconds between the end of a line's voice/reveal and an auto-advance (absent: 0.5). */
  autoDelay?: number;
  /** Music and SFX level while a voice line plays (0–1; absent: 0.4; 1 = no ducking). */
  duck?: number;
  /** Lines kept in the backlog (absent: 50). */
  backlog?: number;
  /** The UI document the runner shows (absent: the engine's default dialogue document). */
  document?: string;
  /** A UI theme the engine's default document uses (its styles override the default look). */
  theme?: string;
  /** How late (ms) a line's voice may still start when its file is not ready yet; later it is dropped and the line plays silent (absent: 1000). */
  voiceMaxLateMs?: number;
}
```

<a id="type-dialogue-speaker"></a>
### DialogueSpeaker

Declared in `packages/project-model/src/dialogue.ts`.

```ts
interface DialogueSpeaker {
  speakerId: string;
  /** Shown on the name plate. */
  name: string;
  /** The name plate colour (`#rrggbb`; absent: the document's style). */
  color?: string;
  /** Expression id → texture asset (absent: no portrait). */
  portraits?: Record<string, string>;
  /** The expression a line without one shows (absent: `neutral`, else the first portrait by id). */
  defaultExpression?: string;
  /** A voice profile id (project data, e.g. what a voice pipeline or a script keys on). */
  voiceProfile?: string;
  /** An audio asset played while this speaker's text reveals (not on voiced lines). */
  blip?: string;
  /** Characters between two blips (absent: 2). */
  blipEvery?: number;
  /** Blip volume 0–1 (absent: 0.6). */
  blipVolume?: number;
}
```

<a id="type-dig-edit"></a>
### DigEdit

Declared in `packages/voxel/src/edit-command.ts`.

```ts
/** Cells emptied (the runtime's dig). */
interface DigEdit extends EditBase {
  readonly kind: 'dig';
  readonly cells: readonly number[];
}
```

<a id="type-dressing-area-sides"></a>
### DRESSING_AREA_SIDES

Declared in `packages/voxel/src/dressing-rules.ts`.

```ts
/** Which side of an area box a species grows on. */
const DRESSING_AREA_SIDES: readonly ["inside", "outside"];
```

<a id="type-dressing-classes"></a>
### DRESSING_CLASSES

Declared in `packages/project-model/src/dressing.ts`.

```ts
/** What a species is placed as. */
const DRESSING_CLASSES: readonly ["cover", "large"];
```

<a id="type-dressing-format"></a>
### DRESSING_FORMAT

Declared in `packages/project-model/src/dressing.ts`.

```ts
/** The dressing record format this build writes and reads. */
const DRESSING_FORMAT: 1;
```

<a id="type-dressing-area-box"></a>
### DressingAreaBox

Declared in `packages/voxel/src/dressing-rules.ts`.

```ts
/** One box of an `area` condition: its least and greatest corners (world metres) and the side the species grows on. */
interface DressingAreaBox {
  readonly grow: DressingAreaSide;
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}
```

<a id="type-dressing-area-side"></a>
### DressingAreaSide

Declared in `packages/voxel/src/dressing-rules.ts`.

```ts
type DressingAreaSide = (typeof DRESSING_AREA_SIDES)[number];
```

<a id="type-dressing-class"></a>
### DressingClass

Declared in `packages/project-model/src/dressing.ts`.

```ts
type DressingClass = (typeof DRESSING_CLASSES)[number];
```

<a id="type-dressing-conditions"></a>
### DressingConditions

Declared in `packages/voxel/src/dressing-rules.ts`.

```ts
/** A species' conditions, as its dressing stores them (each absent: any). */
interface DressingConditions {
  material?: readonly number[];
  role?: readonly string[];
  slope?: FadeRange;
  height?: FadeRange;
  sky?: boolean;
  wetness?: FadeRange;
  waterDepth?: FadeRange;
  materialEdge?: FadeRange;
  construction?: FadeRange;
  noise?: DressingNoise;
  area?: readonly DressingAreaBox[];
}
```

<a id="type-dressing-def"></a>
### DressingDef

Declared in `packages/project-model/src/dressing.ts`.

```ts
/** A dressing asset. */
interface DressingDef {
  dressingFormat: typeof DRESSING_FORMAT;
  dressingId: string;
  name: string;
  species: DressingSpecies[];
}
```

<a id="type-dressing-noise"></a>
### DressingNoise

Declared in `packages/voxel/src/dressing-rules.ts`.

```ts
/** The noise condition: a range over the noise's value, with the noise's own scale (metres) and seed. */
interface DressingNoise extends FadeRange {
  scale: number;
  seed?: number;
}
```

<a id="type-dressing-species"></a>
### DressingSpecies

Declared in `packages/project-model/src/dressing.ts`.

```ts
/** One species entry of a dressing. */
interface DressingSpecies {
  /** The model asset placed. */
  model: string;
  /** One piece of the model's file (absent: the whole file). */
  piece?: string;
  class: DressingClass;
  /** Candidates per m². */
  density: number;
  /** Metres kept between the entry's copies (absent: 0). */
  spacing?: number;
  /** Metres other species' plants keep from this species' plants: the larger of two plants' wins (absent: 0). */
  clearOthers?: number;
  /** Random uniform scale between these (absent: [1, 1]). */
  scale?: [number, number];
  /** Random turn about up, 0 to this many degrees (absent: 360). */
  yaw?: number;
  /** 0 upright, 1 along the ground's normal (absent: 0). */
  align?: number;
  /** Cover only: the model axis turned down the fall line of the ground (absent: a random turn by `yaw`); with it `yaw` is a spread round the fall line (absent: 0). */
  hang?: HangAxis;
  /** Cover only: each plant stands on the surface of the liquid standing over its ground, level (absent: on the ground, under any liquid). */
  float?: boolean;
  /** Metres each plant is lowered into its ground (absent: 0; a large plant's foot is stored lowered). */
  sink?: number;
  /** Picks the entry's jitter, sizes and turns with its place in the list (absent: 0). */
  seed?: number;
  /** Where it grows (absent: on every surface of a material that names the dressing). */
  conditions?: DressingConditions;
  /** Large only: the plants cast the key light's shadow (absent: false). */
  castShadow?: boolean;
  /** Large only, with `castShadow`: only plants within this many metres of the camera cast (absent: every drawn plant). */
  shadowDistance?: number;
  /** Large only: a soft dark disc of this radius (m, at the plant's scale) on the ground under each plant near the camera (absent: none). */
  blobShadow?: number;
  /** Large only: a plant smaller on screen than this share of the view's height is drawn as an impostor (absent: its meshes all the way). */
  impostorSize?: number;
  /** Cover only: metres from the camera it reaches (absent: the cover path's default, `SCATTER_COVER_DISTANCE_DEFAULT`). */
  coverDistance?: number;
  /** How readily the plants give way to passing subjects, a factor on each one's push (0: never; absent: 1). */
  bendAway?: number;
  /** The plants' own LOD switch points and cull size, in place of their model's (a shrub sharing a tree's file; absent: the model's). */
  lod?: ModelLodSettings;
}
```

<a id="type-edit-base"></a>
### EditBase

Declared in `packages/voxel/src/edit-command.ts`.

```ts
interface EditBase {
  readonly v: EditVersion;
  /** The grid edited: 0 the world grid, else a structure's own grid. */
  readonly grid: number;
  /** Version 5, a stroke that opens ground: made with the water table's preview on (absent: off). */
  readonly waterTable?: true;
  /** Version 8, the world grid only: the id of the layer the stroke lands on (absent: the world's edit layer). */
  readonly layer?: number;
}
```

<a id="type-edit-mode"></a>
### EditMode

Declared in `packages/voxel/src/edit-command.ts`.

```ts
/**
 * What a stroke does to the cells it covers:
 * - `place` writes its voxel whatever was there;
 * - `add` writes only into air or liquid (and, when smooth, grows a cell of
 *   its own material), never replacing other solid voxels;
 * - `dig` removes (when smooth, lowers the density, emptying a cell to air);
 * - `paint` changes material, role and wetness of non-air cells and keeps
 *   their shape; when its voxel names no role, each cell keeps its own.
 *   From version 7 it leaves liquid and gas cells, and with `only` paints
 *   just the cells of the materials named.
 */
type EditMode = 'place' | 'add' | 'dig' | 'paint';
```

<a id="type-edit-sprite-sheet-args"></a>
### EditSpriteSheetArgs

Declared in `packages/commands/src/sprite-sheet-ops.ts`.

```ts
/** `editSpriteSheet`'s args: a patch, whose pages may leave their size out, and a grid to cut. */
interface EditSpriteSheetArgs extends Omit<SpriteSheetPatch, 'pages'> {
  sheetId: string;
  pages?: (Omit<SpritePage, 'size'> & { size?: [number, number] })[];
  grid?: SpriteGrid;
}
```

<a id="type-edit-version"></a>
### EditVersion

Declared in `packages/voxel/src/edit-command.ts`.

```ts
/** A version this build reads. */
type EditVersion = 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
```

<a id="type-edit-voxel"></a>
### EditVoxel

Declared in `packages/voxel/src/edit-command.ts`.

```ts
/** The voxel a stroke writes: its shape comes from the stroke (full, or its coverage when smooth). */
interface EditVoxel {
  readonly material: number;
  /** Left out only by a `paint`: each cell keeps its role. */
  readonly role?: number;
  readonly wetness: number;
}
```

<a id="type-effect-parameter-types"></a>
### EFFECT_PARAMETER_TYPES

Declared in `packages/project-model/src/effects.ts`.

```ts
const EFFECT_PARAMETER_TYPES: readonly ["float", "vec3", "color"];
```

<a id="type-effect-def"></a>
### EffectDef

Declared in `packages/project-model/src/effects.ts`.

```ts
interface EffectDef {
  effectId: string;
  name: string;
  /** Seconds of one cycle (bursts and the effect time refer to it). */
  duration: number;
  /** true: the cycle restarts at the end; false: spawning stops and the effect ends when its particles are gone. */
  loop: boolean;
  /** The random seed (0 – 2^32−1). */
  seed: number;
  /** Culling bounds around the origin (metres, effect space). */
  bounds: { center: [number, number, number]; size: [number, number, number] };
  /** Exposed parameters (absent = none; list order is the Inspector's). */
  parameters?: EffectParameter[];
  /** The particle systems, in evaluation order (events reach later systems in the same step). */
  systems: EffectSystem[];
}
```

<a id="type-effect-parameter"></a>
### EffectParameter

Declared in `packages/project-model/src/effects.ts`.

```ts
/** An exposed parameter of an effect (read by Parameter nodes of its systems). */
interface EffectParameter {
  /** An identifier (Parameter nodes and overrides name it). */
  key: string;
  type: EffectParameterType;
  /** float: a number; vec3: 3 numbers; color: "#rrggbb". */
  default: number | number[] | string;
  min?: number;
  max?: number;
  /** Public (absent) = objects may override it; private = the effect's own value only. */
  visibility?: 'public' | 'private';
  label?: string;
  group?: string;
  tooltip?: string;
}
```

<a id="type-effect-parameter-type"></a>
### EffectParameterType

Declared in `packages/project-model/src/effects.ts`.

```ts
type EffectParameterType = (typeof EFFECT_PARAMETER_TYPES)[number];
```

<a id="type-effect-system"></a>
### EffectSystem

Declared in `packages/project-model/src/effects.ts`.

```ts
interface EffectSystem {
  systemId: string;
  name: string;
  /** Capacity: at most this many living particles (the executor may cap lower, e.g. the CPU fallback). */
  maxParticles: number;
  /** local: particles move with the origin; world: they stay where they were born. */
  space: 'local' | 'world';
  /** The system's graph (kind `effect`). */
  graph: GraphData;
}
```

<a id="type-empty-args"></a>
### EmptyArgs

Declared in `packages/commands/src/types.ts`.

```ts
/** undo/redo args: exactly the empty object (strictly enforced at runtime). */
interface EmptyArgs {
  // intentionally empty — any field is rejected (field_unexpected)
}
```

<a id="type-environment-light-types"></a>
### ENVIRONMENT_LIGHT_TYPES

Declared in `packages/project-model/src/environment-presets.ts`.

```ts
/** A preset light entry may name every kind of light by type. */
const ENVIRONMENT_LIGHT_TYPES: readonly ["directional", "ambient", "point", "spot", "hemisphere", "area"];
```

<a id="type-environment-config"></a>
### EnvironmentConfig

Declared in `packages/project-model/src/materials.ts`.

```ts
/**
 * The project's part of the environment (`content.environment`): the quality
 * levels and the one a game starts at (the player's setting, so
 * project-wide) and the presets (named looks scripts switch or blend to,
 * laid over the active scene's look).
 */
interface EnvironmentConfig {
  /** The level a game starts at, one of the levels' ids (absent: the highest; players change it in the settings menu). */
  quality?: string;
  /** Named looks scripts switch or blend to at run time (environment-presets.ts). */
  presets?: EnvironmentPreset[];
  /** The project's quality levels, lowest first (quality-levels.ts; absent: the engine's low, medium and high). */
  qualityLevels?: QualityLevelConfig[];
}
```

<a id="type-environment-light-type"></a>
### EnvironmentLightType

Declared in `packages/project-model/src/environment-presets.ts`.

```ts
type EnvironmentLightType = (typeof ENVIRONMENT_LIGHT_TYPES)[number];
```

<a id="type-environment-look-parts"></a>
### EnvironmentLookParts

Declared in `packages/project-model/src/environment-presets.ts`.

```ts
/** The look parts a preset (or a script's patch) sets. */
interface EnvironmentLookParts {
  sky?: SkyConfig;
  fog?: FogConfig;
  heightFog?: HeightFogConfig;
  post?: PostConfig;
  lights?: EnvironmentPresetLight[];
  lightmap?: EnvironmentPresetLightmap;
  /** The scene's wetness under this look (0–1; absent: the base look's). */
  wetness?: number;
}
```

<a id="type-environment-preset"></a>
### EnvironmentPreset

Declared in `packages/project-model/src/environment-presets.ts`.

```ts
interface EnvironmentPreset extends EnvironmentLookParts {
  presetId: string;
  name: string;
}
```

<a id="type-environment-preset-light"></a>
### EnvironmentPresetLight

Declared in `packages/project-model/src/environment-presets.ts`.

```ts
/** One light entry: which lights (one of entity / tag / type; none: every light) and the values it sets. */
interface EnvironmentPresetLight {
  entity?: string;
  tag?: string;
  type?: EnvironmentLightType;
  color?: string;
  intensity?: number;
  /** Directional/spot: where the light points ([x, y, z], not all 0). */
  direction?: [number, number, number];
  /** Hemisphere: the ground colour. */
  groundColor?: string;
}
```

<a id="type-environment-preset-lightmap"></a>
### EnvironmentPresetLightmap

Declared in `packages/project-model/src/environment-presets.ts`.

```ts
interface EnvironmentPresetLightmap {
  /** Multiplies the baked light (absent: 1). */
  intensity?: number;
  /** Tints the baked light (absent: white). */
  tint?: string;
}
```

<a id="type-event-cue-buses"></a>
### EVENT_CUE_BUSES

Declared in `packages/project-model/src/event-cues.ts`.

```ts
const EVENT_CUE_BUSES: readonly ["sfx", "music", "voice", "ui"];
```

<a id="type-event-cue-sources"></a>
### EVENT_CUE_SOURCES

Declared in `packages/project-model/src/event-cues.ts`.

```ts
const EVENT_CUE_SOURCES: readonly ["signal", "event"];
```

<a id="type-event-cue"></a>
### EventCue

Declared in `packages/project-model/src/event-cues.ts`.

```ts
interface EventCue {
  on: (typeof EVENT_CUE_SOURCES)[number];
  /** The signal's name, or the event's type (or an animator clip event's name). */
  name: string;
  /** Only this object's events (`on: "event"`; absent: any object's). */
  entity?: string;
  /** The audio asset played. */
  assetId: string;
  /** 0–1 (absent: 1). */
  volume?: number;
  /** The mixer bus (absent: sfx). */
  bus?: (typeof EVENT_CUE_BUSES)[number];
  /** How late (ms) it may still start when its file is not ready yet; later it is dropped (absent: the engine's default). */
  maxLateMs?: number;
}
```

<a id="type-fade-range"></a>
### FadeRange

Declared in `packages/shared/src/fade-range.ts`.

```ts
/** A condition's range: 1 within [min, max] (an absent end is open), fading to 0 over `fade` beyond each end. */
interface FadeRange {
  min?: number;
  max?: number;
  /** How far past an end the condition fades out (the range's unit; absent or 0: a hard edge). */
  fade?: number;
}
```

<a id="type-far-field-modes"></a>
### FAR_FIELD_MODES

Declared in `packages/voxel/src/far-field.ts`.

```ts
/**
 * How a voxel world is drawn past its near rings: `mesh` (the far tree's
 * nodes meshed from their voxel mips), `bricks` (the same nodes as distance
 * bricks, ray marched) or `off` (nothing past the load ring). Bricks are
 * the far field (the owner's chosen direction, held at the cap on the floor
 * GPU); meshes stay as the fallback a level or a page can switch to.
 */
const FAR_FIELD_MODES: readonly ["off", "mesh", "bricks"];
```

<a id="type-far-field-mode"></a>
### FarFieldMode

Declared in `packages/voxel/src/far-field.ts`.

```ts
type FarFieldMode = (typeof FAR_FIELD_MODES)[number];
```

<a id="type-field-value"></a>
### FieldValue

Declared in `packages/project-model/src/voxel-fluid.ts`.

```ts
type FieldValue<F> = F extends { kind: 'color' | 'texture' | 'audio' } ? string : F extends { kind: 'bool' } ? boolean : F extends { kind: 'vec2' } ? [number, number] : number;
```

<a id="type-fill-edit"></a>
### FillEdit

Declared in `packages/voxel/src/edit-command.ts`.

```ts
/** A box of whole cells, both corners inclusive. */
interface FillEdit extends EditBase, PaintOnly {
  readonly kind: 'fill';
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly mode: EditMode;
  readonly voxel?: EditVoxel;
  /** Version 9: the columns of the box it writes (absent: every column). */
  readonly mask?: FillMask;
}
```

<a id="type-fill-mask"></a>
### FillMask

Declared in `packages/voxel/src/edit-mask.ts`.

```ts
/** A fill's mask: run lengths over its box's columns, or a polygon in metres. */
type FillMask = { readonly runs: readonly number[] } | { readonly polygon: readonly number[] };
```

<a id="type-flood-edit"></a>
### FloodEdit

Declared in `packages/voxel/src/edit-command.ts`.

```ts
/**
 * A medium filled to a level from a seed, through the open cells joined to
 * it (the level fill, water/level-fill.ts): refused, naming where it leaks,
 * when it would pass its reach or the world's edge. Air as the value drains
 * the media it reaches instead.
 */
interface FloodEdit extends EditBase {
  readonly v: 3 | 4 | 5 | 6 | 7 | 8 | 9;
  readonly kind: 'flood';
  /** The cell the fill starts from (above the level: from the level's row in its column). */
  readonly seed: readonly [number, number, number];
  /** The surface's height in cells: a cell fills while its bottom lies below it. */
  readonly level: number;
  readonly value: FloodValue;
  /** How far the fill may spread, in cells: between column centres from the seed's column, and in rows under the cell it starts from. */
  readonly reach: number;
  /** A gas only: the metres under the level over which its density falls from full to none at the level. */
  readonly fade?: number;
}
```

<a id="type-flood-value"></a>
### FloodValue

Declared in `packages/voxel/src/edit-command.ts`.

```ts
/** What a flood writes: a medium's material and role, or air (both 0), which drains. */
interface FloodValue {
  readonly material: number;
  readonly role: number;
}
```

<a id="type-fluid-fields"></a>
### FLUID_FIELDS

Declared in `packages/project-model/src/voxel-fluid.ts`.

```ts
/**
 * The block's groups and fields with their ranges: generous physical bounds, so any real liquid fits (absorption and
 * scattering past 100 a metre are opaque within a centimetre; waves past 20 m high or 1 km long are not a surface's).
 */
const FLUID_FIELDS: Readonly<{ readonly look: { readonly deepColor: { readonly kind: "color"; }; readonly shallowColor: { readonly kind: "color"; }; readonly absorption: { readonly kind: "number"; readonly min: 0; readonly max: 100; }; readonly scattering: { readonly kind: "number"; readonly min: 0; readonly max: 100; }; readonly roughness: { readonly kind: "number"; readonly min: 0; readonly max: 1; }; readonly refraction: { readonly kind: "number"; readonly min: 0; readonly max: 1; }; readonly normalMap: { readonly kind: "texture"; }; readonly normalScale: { readonly kind: "number"; readonly min: 0; readonly max: 4; }; readonly normalTiling: { readonly kind: "number"; readonly min: 0.01; readonly max: 100; }; readonly fresnel: { readonly kind: "number"; readonly min: 0; readonly max: 10; }; readonly glow: { readonly kind: "bool"; }; }; readonly waves: { readonly amplitude: { readonly kind: "number"; readonly min: 0; readonly max: 20; }; readonly wavelength: { readonly kind: "number"; readonly min: 0.1; readonly max: 1000; }; readonly steepness: { readonly kind: "number"; readonly min: 0; readonly max: 1; }; readonly count: { readonly kind: "number"; readonly min: 0; readonly max: 8; readonly int: true; }; readonly windTurn: { readonly kind: "number"; readonly min: 0; readonly max: 1; }; readonly windDrive: { readonly kind: "number"; readonly min: 0; readonly max: 4; }; }; readonly flow: { readonly speedScale: { readonly kind: "number"; readonly min: 0; readonly max: 10; }; readonly stretch: { readonly kind: "number"; readonly min: 0; readonly max: 4; }; readonly drift: { readonly kind: "vec2"; readonly min: -10; readonly max: 10; }; readonly flowRate: { readonly kind: "number"; readonly min: 0; readonly max: 100; }; }; readonly foam: { readonly shoreWidth: { readonly kind: "number"; readonly min: 0; readonly max: 20; }; readonly speedThreshold: { readonly kind: "number"; readonly min: 0; readonly max: 50; }; readonly interaction: { readonly kind: "number"; readonly min: 0; readonly max: 4; }; readonly texture: { readonly kind: "texture"; }; }; readonly caustics: { readonly on: { readonly kind: "bool"; }; readonly strength: { readonly kind: "number"; readonly min: 0; readonly max: 4; }; readonly scale: { readonly kind: "number"; readonly min: 0.1; readonly max: 100; }; }; readonly underwater: { readonly fogColor: { readonly kind: "color"; }; readonly density: { readonly kind: "number"; readonly min: 0; readonly max: 100; }; readonly tint: { readonly kind: "color"; }; readonly muffle: { readonly kind: "number"; readonly min: 0; readonly max: 1; }; }; readonly sound: { readonly still: { readonly kind: "audio"; }; readonly flowing: { readonly kind: "audio"; }; readonly falling: { readonly kind: "audio"; }; }; }>;
```
