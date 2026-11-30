# Types (AcknowledgeBehaviorTrustArgs to EffectParameter)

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
  | { kind: 'empty' };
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

<a id="type-architecture-fill-shapes"></a>
### ARCHITECTURE_FILL_SHAPES

Declared in `packages/project-model/src/architecture.ts`.

```ts
const ARCHITECTURE_FILL_SHAPES: readonly ["flat", "coffered", "barrel", "groin", "gable", "hip", "mansard"];
```

<a id="type-architecture-roof-shapes"></a>
### ARCHITECTURE_ROOF_SHAPES

Declared in `packages/project-model/src/architecture.ts`.

```ts
const ARCHITECTURE_ROOF_SHAPES: readonly ["flat", "gable", "hip", "mansard"];
```

<a id="type-architecture-building"></a>
### ArchitectureBuilding

Declared in `packages/project-model/src/architecture.ts`.

```ts
/**
 * A building: a room outline (its footprint, drawn with the inside to the
 * right of travel) with storeys, an inside preset (`preset`), a facade
 * (`outside`), doors and windows (`openings`), stairs and floor holes, plus
 * a roof over its top storey. One definition makes the exterior and the
 * interior, so windows, doors and storey heights match on both sides. The
 * interior is made in place (absent `interior`: cut-aways show it) or in a
 * scene of its own, its doors linked to the exterior's both ways.
 */
interface ArchitectureBuilding extends ArchitectureOutline {
  /** The roof over the top storey (absent: none). */
  roof?: ArchitectureRoof;
  /** The interior is a scene of its own (absent: in place). */
  interior?: ArchitectureBuildingInterior;
  /** A room program (a `room-program` graph) splitting the footprint into rooms at load (absent: one room; outlines naming the building as theirs replace it). */
  program?: string;
}
```

<a id="type-architecture-building-interior"></a>
### ArchitectureBuildingInterior

Declared in `packages/project-model/src/architecture.ts`.

```ts
/**
 * Where a building's interior is made when it is a scene of its own: that
 * scene (not the building's) gets the interior at the building's place
 * moved by `offset`, made by the build from this definition, so its walls,
 * openings and storeys are the exterior's.
 */
interface ArchitectureBuildingInterior {
  scene: string;
  /** Metres from the building's place to its interior's (absent: none: the interior stands where the building does). */
  offset?: [number, number, number];
}
```

<a id="type-architecture-element"></a>
### ArchitectureElement

Declared in `packages/project-model/src/architecture.ts`.

```ts
type ArchitectureElement = ArchitectureSweep | ArchitectureRepeat | ArchitectureFill;
```

<a id="type-architecture-fill"></a>
### ArchitectureFill

Declared in `packages/project-model/src/architecture.ts`.

```ts
interface ArchitectureFill extends ElementBase {
  kind: 'fill';
  /** A closed path (its points' heights are averaged into the fill's base). */
  path: ArchitecturePath;
  shape: ArchitectureFillShape;
  /** The slot the surface wears. */
  slot: string;
  /** The slot beams, ridges and gable ends wear (absent: `slot`). */
  trimSlot?: string;
  /** Metres above the path the surface (a ceiling's, a vault's springing, a roof's eaves) lies (absent: 0). */
  height?: number;
  /** Metres a vault or roof rises above `height` (absent: half the span for a vault, a quarter for a roof). */
  rise?: number;
  /** Which way a flat or coffered surface faces (absent: up for flat, down for coffered and vaults; roofs face out). */
  face?: 'up' | 'down';
  /** The vault's or ridge's axis: along the longer or the shorter side (absent: long). */
  axis?: 'long' | 'short';
  /** Metres between coffer beams (absent: 1.5) and their depth (absent: 0.2). */
  cell?: number;
  depth?: number;
  /** Metres a roof's eaves reach past the path (absent: 0). */
  overhang?: number;
  /** Mansard: the lower slope's height share of the rise (absent: 0.7) and metres it steps in (absent: a sixth of the span). */
  breakRise?: number;
  inset?: number;
  /** Closed paths cut out of a flat or coffered fill (stairwells; absent: none). */
  holes?: ArchitecturePath[];
}
```

<a id="type-architecture-fill-shape"></a>
### ArchitectureFillShape

Declared in `packages/project-model/src/architecture.ts`.

```ts
type ArchitectureFillShape = (typeof ARCHITECTURE_FILL_SHAPES)[number];
```

<a id="type-architecture-floor-hole"></a>
### ArchitectureFloorHole

Declared in `packages/project-model/src/architecture.ts`.

```ts
/** A hole in a room's floor slab (a stairwell, a shaft). */
interface ArchitectureFloorHole {
  /** The storey whose floor it is cut in (absent: 0). */
  storey?: number;
  /** A closed path (metres from the object; heights ignored). */
  path: ArchitecturePath;
}
```

<a id="type-architecture-mask"></a>
### ArchitectureMask

Declared in `packages/project-model/src/architecture.ts`.

```ts
/** A painted world mask: soft dabs [x, z, radius, weight] in metres from the object (its value at a point: the strongest dab there). */
interface ArchitectureMask {
  points: [number, number, number, number][];
}
```

<a id="type-architecture-model-ref"></a>
### ArchitectureModelRef

Declared in `packages/project-model/src/architecture.ts`.

```ts
/** A kit model placed by the generator (copies of it are instances). */
interface ArchitectureModelRef {
  assetId: string;
  piece?: string;
}
```

<a id="type-architecture-opening"></a>
### ArchitectureOpening

Declared in `packages/project-model/src/architecture.ts`.

```ts
/** An opening cut through a sweep: a door, window or arch. */
interface ArchitectureOpening {
  id: string;
  /** Metres along the path to the opening's middle. */
  at: number;
  width: number;
  /** Heights (m, in the profile's up) of the opening's sill and head. */
  bottom: number;
  top: number;
  /** The slot the reveals wear (absent: `frame`). */
  reveal?: string;
  /** A profile swept round the opening on the outer face, mitred at its corners (absent: none). */
  frame?: string;
  /** Faces the frame goes on (absent: outer). */
  frameSides?: 'outer' | 'inner' | 'both';
  /** A kit model placed at the opening instead of its reveals and frame (the hole is still cut). */
  model?: ArchitectureModelRef;
  /** A room's storey the opening is in (outlines only; absent: 0, the ground storey). */
  storey?: number;
  /** A pane (glass) fills the hole, on the {@link ARCHITECTURE_PANE_MATERIAL_SLOT} material slot (absent: false). */
  pane?: boolean;
}
```

<a id="type-architecture-outline"></a>
### ArchitectureOutline

Declared in `packages/project-model/src/architecture.ts`.

```ts
/**
 * An outline drawn on the object and the preset that styles it: the preset's
 * style graph makes its elements from the outline at load (`arch-style.ts`),
 * so restyling swaps the preset and never touches the outline.
 *
 * A closed outline is a room (drawn with its inside to the right of travel):
 * its walls (the style's sweeps marked `wall`) are shared with the rooms
 * beside it, each side styled by its own room; the room may have storeys,
 * an outside preset, holes in its floors and stairs (`arch-rooms.ts`). An
 * open outline is a run: a rail, a fence, a pipe.
 */
interface ArchitectureOutline {
  /** Unique among the component's outlines; the generated elements' ids start with it. */
  id: string;
  path: ArchitecturePath;
  /** An architecture preset (a project's graph or one of the engine's starters): a room's inside. */
  preset: string;
  /** Doors, windows and arches the style's sweeps that take openings cut (their frames: the style's, unless named). */
  openings?: ArchitectureOpening[];
  /** A room's outside: the preset whose wall faces and trims dress the walls' outer side (absent: the inside preset's own). */
  outside?: string;
  /** A room's storeys, stacked (absent: 1). */
  storeys?: number;
  /** Metres from one storey's floor to the next (absent: the top of the room's walls). */
  storeyHeight?: number;
  /** Holes in the room's floors (absent: none; stairs cut their own). */
  holes?: ArchitectureFloorHole[];
  /** Stairs in the room (absent: none). */
  stairs?: ArchitectureStair[];
  /** A room of a building (its id): its walls on the footprint are the building's, and the building furnishes it (absent: none). */
  building?: string;
  /** The room's type its furnishing set places props by (absent: none: not furnished). */
  roomType?: string;
  /**
   * A furnishing set (a `furnishing-set` graph) placing props and lights in
   * the room at load. A room drawn on its own reads its own, else the rooms
   * object's, else its block layer's (absent everywhere: none); a building
   * names one for all its rooms.
   */
  furnishing?: string;
  /** The seed of the furnishing (and a building's floor plan; absent: 0). */
  layoutSeed?: number;
  /** Props pinned by hand: they stay where they are when the furnishing is made again (absent: none). */
  pins?: ArchitecturePin[];
  /**
   * A kit model the style's repeats place instead of their own piece (a
   * run's railing or fence posts from a kit; absent: the style's piece).
   */
  repeatModel?: ArchitectureModelRef;
}
```

<a id="type-architecture-override"></a>
### ArchitectureOverride

Declared in `packages/project-model/src/architecture.ts`.

```ts
/** A segment or corner of a sweep (or a repeat's copy) made by a kit model instead. */
interface ArchitectureOverride {
  /** The element's id: one of `elements`, or one an outline or building makes (its id starts with theirs and a `-`). */
  element: string;
  /** The path segment (point i to i+1) replaced; or */
  segment?: number;
  /** the corner at point i, replaced `reach` metres either side (absent: 0.5). */
  corner?: number;
  reach?: number;
  model: ArchitectureModelRef;
  /**
   * A segment's model fills the segment (absent: true): stretched to its
   * length (made 1 m long along +X), or with `centre` one copy per cell.
   * Off: placed once at its own size.
   */
  stretch?: boolean;
  /**
   * The model is a kit piece: modelled one cell long along +X with its
   * origin at its bottom centre, as a block layer's edge pieces are, and
   * drawn one copy per cell along the segment (the layer's cell; 1 m off a
   * layer), or once at the segment's middle with stretch off (absent: false,
   * at the segment's start, the model made from 0 to 1 m along +X).
   */
  centre?: boolean;
}
```

<a id="type-architecture-path"></a>
### ArchitecturePath

Declared in `packages/project-model/src/architecture.ts`.

```ts
/** A path: points with straight segments, arcs or a smooth curve; open or closed. */
interface ArchitecturePath {
  /** Metres from the object's position. */
  points: [number, number, number][];
  /** Back from the last point to the first (absent: false). */
  closed?: boolean;
  /** Per segment (point i to i+1; closed: also last to first): an arc bulging to the right of travel when positive, the left when negative, as tan of a quarter of its angle (1 = a half circle; absent or 0: straight). */
  bulges?: number[];
  /** A smooth curve through the points (Hermite with Catmull-Rom tangents, as a spline) instead of straight segments (absent: false; bulges are then ignored). */
  curve?: boolean;
  /** Metres between samples on arcs and the curve (absent: {@link ARCHITECTURE_STEP_DEFAULT}). */
  step?: number;
  /** The offset operator: metres to the right of travel, corners mitred (absent: 0). */
  offset?: number;
  /** The chamfer operator: metres cut off each sharp corner (absent: 0). */
  chamfer?: number;
}
```

<a id="type-architecture-pin"></a>
### ArchitecturePin

Declared in `packages/project-model/src/architecture.ts`.

```ts
/** A prop pinned in a building or room: a generated prop kept (same id) or one put there by hand. */
interface ArchitecturePin {
  id: string;
  /** Its kit model (absent: a stand-in block `height` metres tall on its footprint). */
  model?: ArchitectureModelRef;
  /** A stand-in block's height (metres; only without a model). */
  height?: number;
  /** Its foot (metres from the object). */
  position: [number, number, number];
  /** Degrees about +Y turning its front (+Z) toward +X. */
  facing: number;
  /** Its footprint, width along its X and depth along its Z (metres; absent: half a metre square). */
  size?: [number, number];
}
```

<a id="type-architecture-profile"></a>
### ArchitectureProfile

Declared in `packages/project-model/src/architecture.ts`.

```ts
/** A 2D cross-section: [across, up] metres in the path's frame, across to the right of travel. */
interface ArchitectureProfile {
  /** Faces look to the right of the direction from one point to the next (a wall drawn bottom to top faces +across). */
  points: [number, number][];
  /** The trim row slot each segment wears (one per segment; "" leaves the segment open). */
  slots: string[];
  /** Back from the last point to the first (absent: false). */
  closed?: boolean;
  /** Normals averaged at inner points, for round mouldings drawn with many points (absent: false, hard edges). */
  smooth?: boolean;
  /** The chamfer operator: metres cut off each corner (absent: 0; the far level keeps the sharp corners). */
  chamfer?: number;
  /** A closed profile swept along an open path is closed at both ends with faces of this slot (absent: open ends). */
  cap?: string;
}
```

<a id="type-architecture-repeat"></a>
### ArchitectureRepeat

Declared in `packages/project-model/src/architecture.ts`.

```ts
interface ArchitectureRepeat extends ElementBase {
  kind: 'repeat';
  path: ArchitecturePath;
  /** Metres between copies along the path. */
  spacing: number;
  /** Metres from the path's start to the first copy (absent: 0) and the last place one may stand (absent: the end). */
  start?: number;
  end?: number;
  /** Also a copy at every sharp corner of the path (absent: false). */
  corners?: boolean;
  /** Copies turn to face along the path, their +X along it (absent: true). */
  align?: boolean;
  /** [across, up] metres from the path (absent: on it). */
  offset?: [number, number];
  /** Degrees each copy turns about up past facing along (absent: 0). */
  yaw?: number;
  /** Seeded variation per copy: degrees of turn and metres of shift along, either way (absent: none). */
  jitter?: { yaw?: number; along?: number };
  /** What is repeated: elements made once in the copy's frame and stamped, or a kit model's copies. */
  piece: { elements: (ArchitectureSweep | ArchitectureFill)[] } | { model: ArchitectureModelRef };
}
```

<a id="type-architecture-roof"></a>
### ArchitectureRoof

Declared in `packages/project-model/src/architecture.ts`.

```ts
/** A building's roof over its top storey, on its footprint. */
interface ArchitectureRoof {
  shape: ArchitectureRoofShape;
  /** The slot the roof wears (absent: {@link ARCHITECTURE_ROOF_SLOT_DEFAULT}) and its gable ends (absent: `slot`). */
  slot?: string;
  trimSlot?: string;
  /** Metres the roof rises over its eaves (absent: half the footprint's deepest inset, a quarter of a rectangle's width). */
  rise?: number;
  /** Metres the eaves reach past the walls (absent: {@link ARCHITECTURE_ROOF_OVERHANG_DEFAULT}). */
  overhang?: number;
  /** The ridge along the longer or shorter side (absent: long). */
  axis?: 'long' | 'short';
  /** Mansard: the lower slope's share of the rise and metres it steps in. */
  breakRise?: number;
  inset?: number;
}
```

<a id="type-architecture-roof-shape"></a>
### ArchitectureRoofShape

Declared in `packages/project-model/src/architecture.ts`.

```ts
type ArchitectureRoofShape = (typeof ARCHITECTURE_ROOF_SHAPES)[number];
```

<a id="type-architecture-stair"></a>
### ArchitectureStair

Declared in `packages/project-model/src/architecture.ts`.

```ts
/** A flight of stairs in a room: steps from the foot's middle to the head's (object frame), as wide as given. */
interface ArchitectureStair {
  id: string;
  /** The middle of the bottom step's front edge and of the top step's back edge (metres from the object). */
  from: [number, number, number];
  to: [number, number, number];
  width: number;
  /** How many steps (absent: the rise in steps of about {@link ARCHITECTURE_STAIR_RISER} m). */
  steps?: number;
}
```

<a id="type-architecture-sweep"></a>
### ArchitectureSweep

Declared in `packages/project-model/src/architecture.ts`.

```ts
interface ArchitectureSweep extends ElementBase {
  kind: 'sweep';
  path: ArchitecturePath;
  /** A profile name from the component's `profiles`. */
  profile: string;
  openings?: ArchitectureOpening[];
  /**
   * A room's wall (absent: false): where rooms on one outline set share a
   * wall it is made once, and on a block layer (`layer`) it blocks grid
   * walks across the cell edges it stands on and takes the layer's wall paint.
   */
  wall?: boolean;
  /** Colliders: a box under each level face of the profile (stairs, terraces) instead of the profile's bounds (absent: false). */
  stepped?: boolean;
  /** Per path segment (its index as text): the profile's slots worn along it instead (one per profile segment; absent: the profile's). */
  segmentSlots?: Record<string, string[]>;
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
interface BrushEdit extends EditBase {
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
  readonly v: 4;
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
  class: DressingClass;
  /** Candidates per m². */
  density: number;
  /** Metres kept between the entry's copies (absent: 0). */
  spacing?: number;
  /** Random uniform scale between these (absent: [1, 1]). */
  scale?: [number, number];
  /** Random turn about up, 0 to this many degrees (absent: 360). */
  yaw?: number;
  /** 0 upright, 1 along the ground's normal (absent: 0). */
  align?: number;
  /** Picks the entry's jitter, sizes and turns with its place in the list (absent: 0). */
  seed?: number;
  /** Where it grows (absent: on every surface of a material that names the dressing). */
  conditions?: DressingConditions;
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
 */
type EditMode = 'place' | 'add' | 'dig' | 'paint';
```

<a id="type-edit-version"></a>
### EditVersion

Declared in `packages/voxel/src/edit-command.ts`.

```ts
/** A version this build reads. */
type EditVersion = 2 | 3 | 4;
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
