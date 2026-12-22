# Script API types (from `VoxelSurfaceWater`)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

Every declaration the script API reaches, as the runtime declares it (doc comments included), in the order the API reaches them.

<a id="script-type-voxel-surface-water"></a>
## `VoxelSurfaceWater`

```ts
/** The water standing on a surface (`surfaceAt`). */
export interface VoxelSurfaceWater {
  /** The water's top (world metres). */
  readonly top: number;
  /** The top less the surface's height (metres). */
  readonly depth: number;
  /** The liquid's material id. */
  readonly material: number;
}
```

<a id="script-type-voxel-surface-gas"></a>
## `VoxelSurfaceGas`

```ts
/** The lowest bank of gas (fog, smoke) in the open space over a surface (`surfaceAt`). */
export interface VoxelSurfaceGas {
  /** Its lowest cell's floor and its highest cell's top (world metres). */
  readonly bottom: number;
  readonly top: number;
  /** The mean density of its cells, 0 … 1 of its material's full density. */
  readonly density: number;
  /** The gas's material id. */
  readonly material: number;
}
```

<a id="script-type-voxel-material-use"></a>
## `VoxelMaterialUse`

```ts
export type VoxelMaterialUse = (typeof VOXEL_MATERIAL_USES)[number];
```

<a id="script-type-resolved-physical"></a>
## `ResolvedPhysical`

```ts
/** A material's physics with every number filled in, as the game and the engine read it. */
export interface ResolvedPhysical {
  /** The profile it came from (absent: none named). */
  readonly profile?: string;
  readonly density: number;
  readonly friction: number;
  readonly restitution: number;
  /** Absent: not a liquid (no profile or override gives one). */
  readonly flowRate?: number;
}
```

<a id="script-type-material-game-data"></a>
## `MaterialGameData`

```ts
/** Opaque game data (any JSON within the kit format's depth bound). */
export type MaterialGameData = GameDataJson;
```

<a id="script-type-voxel-refused"></a>
## `VoxelRefused`

```ts
/** A change or restore not made, and why. */
export interface VoxelRefused {
  readonly ok: false;
  readonly reason: VoxelRefusal;
  readonly message: string;
}
```

<a id="script-type-script-write-code"></a>
## `ScriptWriteCode`

```ts
/** Why a write was refused (the runtime adds its own: see runtime `EntityWriteCode`). */
export type ScriptWriteCode = 'component_unknown' | 'patch_invalid' | 'field_unknown' | 'field_not_writable' | 'field_not_applicable' | 'field_value';
```

<a id="script-type-part-write-code"></a>
## `PartWriteCode`

```ts
/** Why a slot write was refused. */
export type PartWriteCode = 'entity_unknown' | 'part_no_rig' | 'part_slot' | 'part_unknown' | 'part_not_for_rig';
```

<a id="script-type-vec3"></a>
## `Vec3`

```ts
/** Three finite numbers (meters), in canonical order. */
export type Vec3 = [number, number, number];
```

<a id="script-type-save-sections"></a>
## `SAVE_SECTIONS`

```ts
export const SAVE_SECTIONS: readonly ["grid", "materials", "spawned", "storage", "environment", "dialogue", "components", "world"];
```

<a id="script-type-saved-character"></a>
## `SavedCharacter`

```ts
/** A player controller's place in a save: position, velocity (m/s) and, in 3D, its facing (degrees). */
export interface SavedCharacter {
  readonly position: readonly [number, number, number];
  readonly velocity: readonly [number, number, number];
  readonly facing?: number;
}
```

<a id="script-type-plane-axes"></a>
## `PLANE_AXES`

```ts
/** The world axes a plane's normal may lie along (Y is "up", so a plane through it would be a floor). */
export const PLANE_AXES: readonly ["x", "z"];
```

<a id="script-type-voxel-material-uses"></a>
## `VOXEL_MATERIAL_USES`

```ts
/** What a voxel material is used for. */
export const VOXEL_MATERIAL_USES: readonly ["construction", "terrain", "liquid", "gas"];
```

<a id="script-type-game-data-json"></a>
## `GameDataJson`

```ts
export type GameDataJson = null | boolean | number | string | GameDataJson[] | { [key: string]: GameDataJson };
```

<a id="script-type-voxel-refusal"></a>
## `VoxelRefusal`

```ts
/** Why a change was not made (nothing was written). */
export type VoxelRefusal = 'no_world' | 'not_resident' | 'invalid';
```
