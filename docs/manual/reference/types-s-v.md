# Types (SettingsField to VoxelKitDamage)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The declarations the ops' arguments and the JSON-valued fields name, as the source declares them (doc comments included).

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
   * An engine setting this field drives (music/sfx/ui: a number 0–1; quality: an enum of the project's quality level ids (low/medium/high unless it lists its own); frameRateCap: an enum of 30/60/120/none;
   * ambientOcclusion: an enum of off/ssao/gtao; renderScale: a number within 0.5–1; dynamicResolution: a bool).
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
interface StampEdit extends EditBase {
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
  /** The prop that fills it (a door, a window), when one is chosen. */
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

<a id="type-surface-rule"></a>
### SurfaceRule

Declared in `packages/project-model/src/surface-rules.ts`.

```ts
interface SurfaceRule {
  /** What the rule is called in the editor ("Rock on steep slopes"; absent: a summary of its conditions). Paints nothing. */
  name?: string;
  /** The material layer it paints (block layers: 0-3, the four their paint carries). */
  layer: number;
  /** How much of its layer it gives where every condition holds (0-1; absent: 1). */
  strength?: number;
  /** Only tops or only walls (a face whose box-mapping projection is sideways; terrain is all tops); absent: both. */
  face?: 'top' | 'wall';
  /** World height (metres). */
  height?: RuleRange;
  /** Slope from level (degrees: 0 flat, 90 a wall). */
  slope?: RuleRange;
  /** Cavity (metres): how far the ground `radius` metres around lies above the point — positive in hollows, negative on ridges. */
  cavity?: RuleRange & { radius?: number };
  /** A noise mask (0-1) over world space, its bumps `scale` metres apart. */
  noise?: RuleRange & { scale: number; seed?: number };
  /** The share (0-1) the rules before this one left to `layer` ("where rock is below 0.3"). */
  weight?: RuleRange & { layer: number };
  /** Block layers only: the block types it paints (terrain never matches a rule that names them). */
  blocks?: string[];
  /** Block layers only: cell metadata the cell must hold (its own value or its block type's). */
  meta?: Record<string, CellMetaValue>;
}
```

<a id="type-terrain-blocks-layer"></a>
### TerrainBlocksLayer

Declared in `packages/project-model/src/terrain-layers.ts`.

```ts
/** Block layers standing on the terrain (`terrain-blocks.ts`). */
interface TerrainBlocksLayer extends LayerCommon {
  kind: 'blocks';
  /** The block layer objects the ground meets (absent: every block layer of the scene). */
  blockLayers?: string[];
  /** cut (absent): holes under the blocks; flatten: the ground kept, just under them. */
  mode?: TerrainBlocksMode;
  /** Metres over which the ground round them fades from their border's height and paint to its own (absent: `TERRAIN_BLOCKS_BLEND_DEFAULT`). */
  blend?: number;
  /** Stored only when false: the blocks' paint does not carry across the border. */
  paint?: boolean;
}
```

<a id="type-terrain-blocks-mode"></a>
### TerrainBlocksMode

Declared in `packages/project-model/src/terrain-blocks.ts`.

```ts
type TerrainBlocksMode = 'cut' | 'flatten';
```

<a id="type-terrain-erosion-layer"></a>
### TerrainErosionLayer

Declared in `packages/project-model/src/terrain-layers.ts`.

```ts
interface TerrainErosionLayer extends LayerCommon {
  kind: 'erosion';
  /** What its runs changed, per tile (absent tiles: nothing). */
  tiles?: TerrainLayerTileRef[];
  /** The settings it last ran with (the tools offer them again). */
  settings?: ErosionSettings;
}
```

<a id="type-terrain-layer"></a>
### TerrainLayer

Declared in `packages/project-model/src/terrain-layers.ts`.

```ts
type TerrainLayer = TerrainStampsLayer | TerrainErosionLayer | TerrainSplinesLayer | TerrainBlocksLayer;
```

<a id="type-terrain-layer-tile-ref"></a>
### TerrainLayerTileRef

Declared in `packages/project-model/src/terrain-layers.ts`.

```ts
/** One tile's stored erosion difference (a blob named by digest). */
interface TerrainLayerTileRef {
  x: number;
  z: number;
  data: string;
}
```

<a id="type-terrain-sculpt-kind"></a>
### TerrainSculptKind

Declared in `packages/project-model/src/terrain-edit.ts`.

```ts
type TerrainSculptKind = 'raise' | 'lower' | 'smooth' | 'flatten' | 'noise';
```

<a id="type-terrain-splines-layer"></a>
### TerrainSplinesLayer

Declared in `packages/project-model/src/terrain-layers.ts`.

```ts
interface TerrainSplinesLayer extends LayerCommon {
  kind: 'splines';
}
```

<a id="type-terrain-stamp"></a>
### TerrainStamp

Declared in `packages/project-model/src/terrain-layers.ts`.

```ts
/** One heightmap brush placed on the terrain. */
interface TerrainStamp {
  /** The texture asset whose first channel (16- or 8-bit PNG) is the shape. */
  asset: string;
  /** World centre (x, z). */
  at: [number, number];
  /** Metres along a side (the image is square on the ground whatever its pixels). */
  size: number;
  /** Degrees about +y (as an object's yaw; absent: 0). */
  rotation?: number;
  /** Metres the image's white stands for (negative digs); black is 0. */
  height: number;
  /** add (absent): raised by the shape; max: raised up to it; min: cut down to it. */
  mode?: TerrainStampMode;
  /** max/min: the world height of the shape's 0 (absent: the terrain object's y). */
  y?: number;
  /** The share of the side (0–0.5) over which the stamp fades in from its edges (absent: 0.15). */
  falloff?: number;
}
```

<a id="type-terrain-stamp-mode"></a>
### TerrainStampMode

Declared in `packages/project-model/src/terrain-layers.ts`.

```ts
type TerrainStampMode = 'add' | 'max' | 'min';
```

<a id="type-terrain-stamps-layer"></a>
### TerrainStampsLayer

Declared in `packages/project-model/src/terrain-layers.ts`.

```ts
interface TerrainStampsLayer extends LayerCommon {
  kind: 'stamps';
  /** Applied in order. */
  stamps: TerrainStamp[];
}
```

<a id="type-terrain-tile-ref"></a>
### TerrainTileRef

Declared in `packages/project-model/src/terrain.ts`.

```ts
/** One tile of the grid: its coordinates and, when it is not flat and bare, its data blob's digest. */
interface TerrainTileRef {
  x: number;
  z: number;
  /** SHA-256 of the tile's blob (absent: flat at 0 m, unpainted, no holes). */
  data?: string;
  /** SHA-256 of the tile's scatter blob: the scatter rules' copies on it and their hand edits (`terrain-scatter.ts`; absent: none). */
  scatter?: string;
  /**
   * SHA-256 of the tile as sculpted and painted by hand, before the splines
   * that reach it carved, flattened and painted it (`terrain-splines.ts`;
   * absent: no spline or edit layer reaches it, `data` is the hand-made
   * tile). Kept so a spline moved or a layer changed gives the ground back;
   * never drawn or shipped.
   */
  base?: string;
}
```

<a id="type-thermal-erosion"></a>
### ThermalErosion

Declared in `packages/project-model/src/terrain-erosion.ts`.

```ts
/** Thermal erosion's settings (absent fields take {@link THERMAL_DEFAULTS}). */
interface ThermalErosion {
  /** Passes over the rectangle. */
  iterations?: number;
  /** The angle of repose (degrees): steeper slopes shed ground. */
  talus?: number;
  /** The share of the excess a pass moves (0–1]. */
  amount?: number;
}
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
  | { do: 'dialogue'; input: UiDialogueInput; value?: number };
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
  root: UiWidget;
}
```

<a id="type-ui-easing"></a>
### UiEasing

Declared in `packages/project-model/src/ui-documents.ts`.

```ts
type UiEasing = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'back';
```

<a id="type-ui-engine-action"></a>
### UiEngineAction

Declared in `packages/project-model/src/ui-documents.ts`.

```ts
type UiEngineAction =
  | 'resume'
  | 'pause'
  | 'restartLevel'
  | 'newGame'
  | 'continue'
  | 'quitToTitle'
  | 'settings'
  | 'load'
  | 'save'
  | 'back'
  | 'setSetting'
  | 'mute'
  | 'unmute'
  // Rebinding (the host's bindings API): listen for an action's input, stop listening, reset one action or all.
  | 'rebind'
  | 'cancelRebind'
  | 'resetBindings'
  // The game shell — open one of its screens (`screen`); move on to the next listed scene (deprecated: the game loads its levels).
  | 'open'
  | 'nextScene'
  // A scene's objects as authored again (`scene`; absent: the active scene) — `ctx.scenes.reload`.
  | 'reloadScene'
  // Load or unload the scene named by `scene` — `ctx.scenes.load` / `ctx.scenes.unload` for a button.
  | 'loadScene'
  | 'unloadScene';
```

<a id="type-ui-icon"></a>
### UiIcon

Declared in `packages/project-model/src/ui-documents.ts`.

```ts
/** An icon glyph for rich text (`[icon=name]`): a texture, or a part of it. */
interface UiIcon {
  asset: string;
  /** [x, y, width, height] in image pixels (absent: the whole image). */
  rect?: [number, number, number, number];
}
```

<a id="type-ui-scalar"></a>
### UiScalar

Declared in `packages/project-model/src/ui-documents.ts`.

```ts
type UiScalar = number | string | boolean | null;
```

<a id="type-ui-scale-mode"></a>
### UiScaleMode

Declared in `packages/project-model/src/ui-documents.ts`.

```ts
type UiScaleMode = 'fit' | 'width' | 'height' | 'cover' | 'expand';
```

<a id="type-ui-sounds"></a>
### UiSounds

Declared in `packages/project-model/src/ui-documents.ts`.

```ts
/** Sounds a widget plays on the `ui` bus (audio assets): a click (any activation), the pointer coming over it, the focus moving to it. */
interface UiSounds {
  click?: string;
  hover?: string;
  focus?: string;
}
```

<a id="type-ui-style"></a>
### UiStyle

Declared in `packages/project-model/src/ui-documents.ts`.

```ts
interface UiStyle extends UiStyleValues {
  /** The sounds of the widgets in this style (under a widget's own). */
  sounds?: UiSounds;
  hover?: UiStyleValues;
  focus?: UiStyleValues;
  pressed?: UiStyleValues;
  disabled?: UiStyleValues;
}
```

<a id="type-ui-style-values"></a>
### UiStyleValues

Declared in `packages/project-model/src/ui-documents.ts`.

```ts
/** The closed set of style properties (never raw CSS). */
interface UiStyleValues {
  color?: UiColor;
  background?: UiColor;
  /** A texture asset drawn behind the widget (stretched, or 9-sliced with `slice`). */
  backgroundImage?: string;
  /** 9-slice insets of `backgroundImage` in image pixels: [top, right, bottom, left]. */
  slice?: [number, number, number, number];
  opacity?: number;
  /** A font asset of the project, or a generic family: sans, serif, mono, rounded. */
  font?: string;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  align?: 'left' | 'center' | 'right';
  lineHeight?: number;
  letterSpacing?: number;
  /** One number (all sides) or [top, right, bottom, left], px. */
  padding?: number | [number, number, number, number];
  radius?: number;
  borderWidth?: number;
  borderColor?: UiColor;
  /** A text shadow colour (1 px down, 2 px blur). */
  textShadow?: UiColor;
  /** A box shadow colour (4 px down, 12 px blur). */
  shadow?: UiColor;
}
```

<a id="type-ui-theme"></a>
### UiTheme

Declared in `packages/project-model/src/ui-documents.ts`.

```ts
interface UiTheme {
  uiThemeId: string;
  name: string;
  styles: Record<string, UiStyle>;
  icons?: Record<string, UiIcon>;
}
```

<a id="type-ui-tween"></a>
### UiTween

Declared in `packages/project-model/src/ui-documents.ts`.

```ts
interface UiTween {
  kind: UiTweenKind;
  /** Seconds. */
  duration: number;
  delay?: number;
  easing?: UiEasing;
  /** fade: opacity; scale/stamp: scale; slide: progress (1 = `distance` away, 0 = in place). */
  from?: number;
  to?: number;
  /** slide: where it comes from. */
  direction?: 'left' | 'right' | 'up' | 'down';
  /** slide: px. */
  distance?: number;
}
```

<a id="type-ui-tween-kind"></a>
### UiTweenKind

Declared in `packages/project-model/src/ui-documents.ts`.

```ts
type UiTweenKind = 'fade' | 'slide' | 'scale' | 'stamp';
```

<a id="type-ui-widget"></a>
### UiWidget

Declared in `packages/project-model/src/ui-documents.ts`.

```ts
interface UiWidget {
  id?: string;
  type: UiWidgetType;
  // Placement in a panel (a stack/grid/list parent flows its children; only `size` and `grow` apply there).
  anchor?: [number, number];
  pivot?: [number, number];
  /** Px from the anchor; each axis a number or a view-model binding. */
  offset?: [UiBindable<number>, UiBindable<number>];
  /** Each axis a number, null (sized to the content) or a view-model binding. */
  size?: [UiBindable<number> | null, UiBindable<number> | null];
  stretch?: 'x' | 'y' | 'both';
  margin?: [number, number, number, number];
  grow?: number;
  style?: string | string[];
  css?: UiStyle;
  visible?: UiBindable<boolean>;
  enabled?: UiBindable<boolean>;
  /** How opaque the widget and its children are (0–1), over its style's opacity; a number or a binding. */
  opacity?: UiBindable<number>;
  /** Degrees clockwise about the widget's pivot (its centre in a stack, grid or list); a number or a binding. */
  rotation?: UiBindable<number>;
  focusable?: boolean;
  /** This widget's sounds (over its styles' and the document's). */
  sounds?: UiSounds;
  nav?: { up?: string; down?: string; left?: string; right?: string; next?: string; prev?: string };
  worldAnchor?: UiWorldAnchor;
  onFocus?: UiAction | UiAction[];
  // Containers.
  children?: UiWidget[];
  direction?: 'row' | 'column' | 'grid' | 'right' | 'left' | 'up' | 'down';
  gap?: number;
  align?: 'start' | 'center' | 'end' | 'stretch';
  justify?: 'start' | 'center' | 'end' | 'between' | 'around';
  wrap?: boolean;
  columns?: number;
  cellSize?: [number, number];
  // text / button / input
  text?: string;
  /**
   * Text: the widget's text is the rich text at this view-model
   * path (markup parsed, braces are plain text) instead of `text`.
   */
  content?: UiBinding;
  /** Text: only the first N visible characters show (a typewriter; the rest keeps its place, hidden). */
  reveal?: UiBindable<number>;
  // image
  image?: UiBindable<string>;
  /** Show a save slot's picture instead of a texture (a slot number or a binding to one; nothing while it has none). */
  saveSlot?: UiBindable<number>;
  slice?: [number, number, number, number];
  fit?: 'stretch' | 'contain' | 'cover';
  tint?: UiColor;
  // bar
  value?: UiBindable<number> | UiBinding;
  min?: UiBindable<number>;
  max?: UiBindable<number>;
  shape?: 'linear' | 'radial';
  fillColor?: UiColor;
  fillStyle?: string;
  /** A number or a view-model binding (degrees, 0 = up). */
  startAngle?: UiBindable<number>;
  // button
  onClick?: UiAction | UiAction[];
  // list
  items?: UiBinding;
  template?: UiWidget;
  /**
   * The field of each item naming it (`id`): an item keeps its widgets, and
   * the focus, while its key stays in the array, wherever it moves. Absent:
   * items are kept by their index.
   */
  itemKey?: string;
  // input
  placeholder?: string;
  maxLength?: number;
  onSubmit?: UiAction | UiAction[];
}
```

<a id="type-ui-widget-type"></a>
### UiWidgetType

Declared in `packages/project-model/src/ui-documents.ts`.

```ts
type UiWidgetType = 'panel' | 'stack' | 'grid' | 'text' | 'image' | 'bar' | 'button' | 'list' | 'input';
```

<a id="type-ui-world-anchor"></a>
### UiWorldAnchor

Declared in `packages/project-model/src/ui-documents.ts`.

```ts
/** Follow a world point or an entity (projected through the rendered camera each frame). */
interface UiWorldAnchor {
  entity?: UiBindable<string>;
  point?: [number, number, number];
  /** World offset from the entity or point (m). */
  offset?: [number, number, number];
  /** Keep it on screen at the edge while the target is off screen (else it hides). */
  clamp?: boolean;
  /** px from the screen edge when clamped. */
  margin?: number;
  /** A child widget shown only while clamped, turned towards the target (`--tl-angle`). */
  indicator?: string;
}
```

<a id="type-unpack-prefab-args"></a>
### UnpackPrefabArgs

Declared in `packages/commands/src/prefab-link-types.ts`.

```ts
/** `unpackPrefab`: the copy becomes plain objects (ids kept). */
interface UnpackPrefabArgs {
  entityId: string;
}
```

<a id="type-update-entity-args"></a>
### UpdateEntityArgs

Declared in `packages/commands/src/entity-types.ts`.

```ts
/** `updateEntity` args: at least one field besides `entityId` (`parentId` null = make root). */
interface UpdateEntityArgs {
  entityId: string;
  name?: string;
  parentId?: string | null;
  active?: boolean;
  visible?: boolean;
  locked?: boolean;
  static?: boolean;
  /** The object (with its children and scripts) survives scene loads, unloads and reloads. */
  keepLoaded?: boolean;
  /** The entity's own tags, by name (replaces the whole set; [] clears). */
  tags?: string[];
}
```

<a id="type-update-prefab-args"></a>
### UpdatePrefabArgs

Declared in `packages/commands/src/types.ts`.

```ts
/** `updatePrefab` args. */
interface UpdatePrefabArgs {
  /** An existing prefab; its id stays. */
  prefabId: string;
  /** The object whose subtree becomes the prefab's contents (absent: the contents stay, and `displayName` renames it). */
  fromEntity?: string;
  /** A new name (absent: the prefab keeps its own). */
  displayName?: string;
}
```

<a id="type-v3-owned-component"></a>
### V3OwnedComponent

Declared in `packages/commands/src/change-types.ts`.

```ts
/**
 * The six v3 add-capable components.
 * `playerSpawn` is a field-less marker; the rest are partial-replaceable.
 */
type V3OwnedComponent =
  | 'playerSpawn'
  | 'light'
  | 'surface'
  | 'modelAnimation'
  /** v4 scenes only: an instance set. */
  | 'instances'
  /** v4 scenes only: the object's material mapping. */
  | 'materials'
  /** v4 scenes only: a fog volume. */
  | 'fogVolume'
  /** v4 scenes only: a grid of blocks. */
  | 'blockLayer'
  /** v4 scenes only: the metadata a prop writes into the block cells beneath it. */
  | 'blockFootprint'
  /** v4 scenes only: an animator controller on a model. */
  | 'animator'
  /** v4 scenes only: gameplay building blocks. */
  | 'mover'
  | 'trigger'
  | 'switch'
  | 'health'
  | 'audioSource'
  | 'faceMovement'
  /** v4 scenes only: overrides of graph-material parameters. */
  | 'materialParams'
  /** v4 scenes only: a visual effect played from the entity. */
  | 'effect'
  /** v4 scenes only: a virtual camera shot and a camera path. */
  | 'virtualCamera'
  | 'cameraPath'
  /** v4 scenes only: rides on a node of another entity's model. */
  | 'socketAttach'
  /** v4 scenes only: the behavior group the entity's behavior belongs to. */
  | 'behaviorGroup'
  /** v4 scenes only: generic primitives. */
  | 'collectible'
  | 'patrol'
  | 'hitbox'
  /** v4 scenes only: a climb volume and a gravity body. */
  | 'climbVolume'
  | 'gravity'
  /** v4 scenes only: a camera region. */
  | 'cameraRegion'
  /** v4 scenes only: a box the probe bake fills with probes. */
  | 'probeVolume'
  /** v4 scenes only: a heightfield of tiles. */
  | 'terrain'
  /** v4 scenes only: a curve through points (roads, rivers, rails). */
  | 'spline'
  /** v4 scenes only: generated architecture (parameters; geometry made at load). */
  | 'architecture'
  /** v4 scenes only: a decal (a projector box; a clipped one's mesh is made at load). */
  | 'decal'
  /** v4 scenes only: vertex paint on a model's meshes or a generated mesh's paths (written by paintVertices). */
  | 'vertexPaint'
  /** v4 scenes only: a box or sphere overriding the scene's wind. */
  | 'windZone'
  /** v4 scenes only: how a view subject parts foliage. */
  | 'interactor'
  /** v4 scenes only: one of the project's voxel worlds, streamed while the scene is loaded. */
  | 'voxelWorld'
  /** v4 scenes only: a building's definition, written into its own grid of a voxel world by the backend. */
  | 'voxelStructure'
  /** v4 scenes only: open or shut state of a prop standing in an opening of a voxel structure. */
  | 'voxelPortal'
  /** v4 scenes only: a lake's definition, its liquid voxels written by the backend. */
  | 'waterBody'
  /** v4 scenes only: a box of fog's definition, its gas voxels written by the backend. */
  | 'fogBody';
```

<a id="type-vec3"></a>
### Vec3

Declared in `packages/project-model/src/types.ts`.

```ts
/** Three finite numbers (meters), in canonical order. */
type Vec3 = [number, number, number];
```

<a id="type-vertex-paint-brush"></a>
### VertexPaintBrush

Declared in `packages/project-model/src/vertex-paint-stroke.ts`.

```ts
interface VertexPaintBrush {
  /** Metres in the world. */
  radius: number;
  /** How far toward full (or, erasing, toward 0) one dab moves a vertex at its centre, (0, 1]. */
  strength: number;
  /** smooth (absent), linear or constant (`paint-brush.ts`). */
  falloff?: BrushFalloff;
  /** 0–3: R, G, B, A. */
  channel: number;
  /**
   * More channels painted alike with `channel` (each moved by the same amount): a layered surface's base is what
   * R, G and B leave, so painting it erases all three at once. Absent: `channel` alone.
   */
  channels?: number[];
  erase?: boolean;
  /** A curve falloff's share of the radius at full strength (0–0.95; absent: 0.5). */
  hardness?: number;
  /** The most of the way one stroke takes a vertex, (0, 1] (strength is one dab's); absent: no ceiling. */
  opacity?: number;
  /** Noise a dab's weight is multiplied by, anchored to the world (seamless across objects and strokes); absent: none. */
  mask?: BrushMask;
}
```

<a id="type-vertex-paint-mesh"></a>
### VertexPaintMesh

Declared in `packages/project-model/src/vertex-paint.ts`.

```ts
/** One painted mesh: its name, what it was painted on, and its paint's blob. */
interface VertexPaintMesh {
  /** The node's path from the model's scene root and the primitive (`Body/Hull#0`). */
  mesh: string;
  /** The mesh's vertex count when painted. */
  vertices: number;
  /** The first {@link PAINT_POSITIONS_HASH_LENGTH} hex of the SHA-256 of its positions as float32 (`paintPositionsHash`). */
  positions: string;
  /** SHA-256 of the paint: 4 bytes a vertex (an instance set's: the slots' runs one after another). */
  paint: string;
}
```

<a id="type-vertex-paint-stroke"></a>
### VertexPaintStroke

Declared in `packages/project-model/src/vertex-paint-stroke.ts`.

```ts
interface VertexPaintStroke {
  dabs: PaintVec3[];
  brush: VertexPaintBrush;
  /** A model: only this mesh (absent: every mesh of the object's model, its piece's when it shows one). */
  mesh?: string;
  /** An instance set: the copy painted (its address: its place in the set's buffer). */
  copy?: number;
  /** A generated mesh: the path painted (`outline:<id>`, `building:<id>`, `element:<id>`, `spline`). */
  path?: string;
  /** With `path`: the faces painted (left or right of travel, or the faces looking up or down). */
  side?: PathPaintSide;
}
```

<a id="type-voxel-kit-format"></a>
### VOXEL_KIT_FORMAT

Declared in `packages/project-model/src/voxel-kit.ts`.

```ts
/** The kit record's format, final: a later format adds fields only; a reader refuses any format but the one it knows. */
const VOXEL_KIT_FORMAT: 1;
```

<a id="type-voxel-material-uses"></a>
### VOXEL_MATERIAL_USES

Declared in `packages/project-model/src/voxel-materials.ts`.

```ts
/** What a voxel material is used for. */
const VOXEL_MATERIAL_USES: readonly ["construction", "terrain", "liquid", "gas"];
```

<a id="type-voxel-surfaces"></a>
### VOXEL_SURFACES

Declared in `packages/project-model/src/voxel-materials.ts`.

```ts
/** The surfaces a voxel material dresses (picked by role and face direction). */
const VOXEL_SURFACES: readonly ["wall", "floor", "ceiling"];
```

<a id="type-voxel-texture-maps"></a>
### VOXEL_TEXTURE_MAPS

Declared in `packages/project-model/src/voxel-materials.ts`.

```ts
/**
 * The maps of a texture set (texture layout v1 as amended): albedo with the height 0–1 in its alpha (1 the surface;
 * an albedo without one gets a height from its brightness, as a layered surface's does), the tangent-space normal
 * (its alpha unused), occlusion/roughness/metal.
 */
const VOXEL_TEXTURE_MAPS: readonly ["albedo", "normal", "orm"];
```

<a id="type-voxel-edit-command"></a>
### VoxelEditCommand

Declared in `packages/voxel/src/edit-command.ts`.

```ts
type VoxelEditCommand = BrushEdit | FillEdit | StampEdit | SetEdit | DigEdit | FloodEdit;
```

<a id="type-voxel-gas-look"></a>
### VoxelGasLook

Declared in `packages/project-model/src/voxel-materials.ts`.

```ts
/** A gas's plain look: its colour, and the density per metre a cell at full density (shape 15) holds. */
interface VoxelGasLook {
  /** "#rrggbb", lower case (absent: {@link VOXEL_MATERIAL_LIMITS.gasColorDefault}). */
  color?: string;
  /** Per metre, 0–{@link VOXEL_MATERIAL_LIMITS.gasDensityMax} (absent: {@link VOXEL_MATERIAL_LIMITS.gasDensityDefault}). */
  density?: number;
}
```

<a id="type-voxel-kit"></a>
### VoxelKit

Declared in `packages/project-model/src/voxel-kit.ts`.

```ts
interface VoxelKit {
  kitFormat: typeof VOXEL_KIT_FORMAT;
  voxelKitId: string;
  name: string;
  /** The kit's own revision (a positive integer the author moves). */
  version: number;
  /** The material type the kit dresses (an id; the material model names the types). */
  materialType: string;
  /** Test binding: the voxel material ids this kit applies to (ascending, each once; absent: none). */
  materials?: number[];
  /** Slot (case id) → its meshes (an empty kit is valid: every edge stays a plain voxel edge). */
  slots: Record<string, VoxelKitSlot>;
  /** How far every piece moves into the solid and twists, a scale of the engine's stagger (0–{@link VOXEL_KIT_LIMITS.jitterMax}; absent: 1). */
  jitter?: number;
  /** The named trim layout the pieces' UVs follow (absent: none, or the kit's own `sheetLayout`). */
  trimLayout?: string;
  /**
   * The layout of the kit's own sheet (instead of a named `trimLayout`): its side and density and its regions
   * (field, strip, profiled strip, cap), so its strips get world-anchored U and the trim checks. Voxel faces keep
   * the 4 × 4 m tiling textures whatever a kit declares.
   */
  sheetLayout?: VoxelKitSheetLayout;
  /** Its damage stages and crack texture (absent: the engine's). */
  damage?: VoxelKitDamage;
  /** Its roofs fill the wall tops under them up to their underside (absent: false, the walls keep their steps). */
  wallTopFill?: boolean;
  /** The game's own data for the whole kit, never read by the engine. */
  gameData?: VoxelKitJson;
}
```

<a id="type-voxel-kit-damage"></a>
### VoxelKitDamage

Declared in `packages/project-model/src/voxel-kit.ts`.

```ts
/** A kit's damage stages (voxel damage-stages.ts; absent fields: the engine's). */
interface VoxelKitDamage {
  /** Cracks: the integrity range (1-14) whose block is drawn with the crack overlay (null: the kit has no crack stage). */
  stage1?: DamageStageSpan | null;
  /** A hole whose neighbour faces carry many pieces of the `damage-stage-2` slot (`pieces` a face). */
  stage2?: DamageStageSpan | null;
  /** A hole whose neighbour faces carry fewer pieces of the `damage-stage-3` slot. */
  stage3?: DamageStageSpan | null;
  /** The crack overlay's map (its red channel) over one 4 × 4 m construction tile, replacing the engine's. */
  crackTexture?: VoxelKitImage;
}
```
