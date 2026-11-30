# Types (VOXEL_KIT_FORMAT to WindOctave)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The declarations the ops' arguments and the JSON-valued fields name, as the source declares them (doc comments included).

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
type VoxelEditCommand = BrushEdit | FillEdit | StampEdit | SetEdit | DigEdit | FloodEdit | CopyEdit;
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

<a id="type-voxel-kit-image"></a>
### VoxelKitImage

Declared in `packages/project-model/src/voxel-kit.ts`.

```ts
/** An image asset version: the asset and the SHA-256 of the image bytes it was made from. */
interface VoxelKitImage {
  assetId: string;
  digest: string;
}
```

<a id="type-voxel-kit-json"></a>
### VoxelKitJson

Declared in `packages/project-model/src/voxel-kit.ts`.

```ts
/** A kit's game data (opaque JSON, `game-data.ts`). */
type VoxelKitJson = GameDataJson;
```

<a id="type-voxel-kit-mesh"></a>
### VoxelKitMesh

Declared in `packages/project-model/src/voxel-kit.ts`.

```ts
/** One authored mesh: a model asset, the digest of the GLB version it was made from, optionally one node of it. */
interface VoxelKitMesh {
  assetId: string;
  /** SHA-256 (64 lowercase hex) of the GLB bytes: the asset version's source digest. */
  digest: string;
  /** The node drawn when the file holds several pieces (absent: the whole model). */
  node?: string;
}
```

<a id="type-voxel-kit-sheet-layout"></a>
### VoxelKitSheetLayout

Declared in `packages/project-model/src/voxel-trim-layout.ts`.

```ts
/**
 * A sheet layout a kit declares for its own sheet (kit field `sheetLayout`): the authored sheet's side and density
 * and its regions, as a named layout holds them.
 */
interface VoxelKitSheetLayout {
  /** Authored sheet side, pixels. */
  size: number;
  /** Authored pixels a metre. */
  pxPerMetre: number;
  regions: Array<{ id: string; kind: TrimRegion['kind']; metres: number; y: [number, number]; x?: [number, number] }>;
}
```

<a id="type-voxel-kit-slot"></a>
### VoxelKitSlot

Declared in `packages/project-model/src/voxel-kit.ts`.

```ts
/** One filled slot: its meshes, and the game's data for it. */
interface VoxelKitSlot {
  /** One or more meshes (an empty slot is not stored: leave the slot out). */
  meshes: VoxelKitSlotMesh[];
  /** The game's own data for this slot (break, sound, physics …), never read by the engine. */
  gameData?: VoxelKitJson;
}
```

<a id="type-voxel-kit-slot-mesh"></a>
### VoxelKitSlotMesh

Declared in `packages/project-model/src/voxel-kit.ts`.

```ts
/** One mesh a slot holds: the mesh, the cube rotation that turns it into the slot's case orientation, its weight among the slot's meshes. */
interface VoxelKitSlotMesh {
  mesh: VoxelKitMesh;
  /** One of the 24 cube rotations (voxel `CUBE_ROTATIONS`, a fixed numbering; absent: 0, the identity). */
  rotation?: number;
  /** Relative weight among the slot's meshes (absent: 1). */
  weight?: number;
  /**
   * Draw the mesh mirrored across its case's run (the case's x, after the rotation), winding and normal-map
   * tangents flipped with it: one mesh serves both hands of a handed piece (absent: false).
   */
  mirror?: boolean;
}
```

<a id="type-voxel-material-use"></a>
### VoxelMaterialUse

Declared in `packages/project-model/src/voxel-materials.ts`.

```ts
type VoxelMaterialUse = (typeof VOXEL_MATERIAL_USES)[number];
```

<a id="type-voxel-surface"></a>
### VoxelSurface

Declared in `packages/project-model/src/voxel-materials.ts`.

```ts
type VoxelSurface = (typeof VOXEL_SURFACES)[number];
```

<a id="type-voxel-texture-map"></a>
### VoxelTextureMap

Declared in `packages/project-model/src/voxel-materials.ts`.

```ts
type VoxelTextureMap = (typeof VOXEL_TEXTURE_MAPS)[number];
```

<a id="type-voxel-texture-set"></a>
### VoxelTextureSet

Declared in `packages/project-model/src/voxel-materials.ts`.

```ts
/** One texture set: a texture asset per map (a map left out: the engine's flat stand-in). */
type VoxelTextureSet = Partial<Record<VoxelTextureMap, string>>;
```

<a id="type-wind-config"></a>
### WindConfig

Declared in `packages/project-model/src/materials.ts`.

```ts
interface WindConfig {
  /** Horizontal direction [x, z] (normalized by the runtime; not both zero). */
  direction: [number, number];
  /** Base strength (0 = still air). */
  strength: number;
  /** Extra strength of gusts. */
  gust: number;
  /** Gusts per second. */
  gustFrequency: number;
  /** Small-scale variation over space (0-1). */
  turbulence: number;
  /** The gust pattern: a texture asset read top-down over the world, its red channel 0–1 (absent: the engine's neutral noise). Global only. */
  noise?: string;
  /** Metres per second the gust pattern travels along the direction (absent: `gustFrequency` × `scale`, so as many gusts pass a point a second as before). */
  speed?: number;
  /** Metres the gust pattern spans before it repeats (absent: {@link WIND_DEFAULTS}). */
  scale?: number;
  /** A second, finer layer of the pattern so it does not visibly repeat: its size and speed as shares of the first (absent: {@link WIND_DEFAULTS}). Global only. */
  octave?: WindOctave;
}
```

<a id="type-wind-octave"></a>
### WindOctave

Declared in `packages/project-model/src/materials.ts`.

```ts
interface WindOctave {
  /** Its size as a share of `scale`. */
  scale: number;
  /** Its speed as a share of `speed`. */
  speed: number;
}
```
