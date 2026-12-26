# Script API types (from `VoxelSurfaceGas`)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

Every declaration the script API reaches, as the runtime declares it (doc comments included), in the order the API reaches them.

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

<a id="script-type-climb-mark"></a>
## `ClimbMark`

```ts
export interface ClimbMark {
  /** The edges along its top can be grabbed (absent: true). */
  ledges?: boolean;
  /** Its sides can be climbed (absent: false). */
  walls?: boolean;
  /** A character jumps over it where it is low enough (absent: true). */
  vault?: boolean;
}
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

<a id="script-type-parkour-moves"></a>
## `PARKOUR_MOVES`

```ts
/**
 * What a character does with its hands: `grab` (it catches an edge or a
 * wall), `hang` (it holds an edge, still or moving along it), `corner` (it
 * goes round a corner of what it holds), `climbUp` (onto a top), `jumpUp` (up
 * a wall to an edge), `leap` (from one hold to the next), `wall` (it climbs a
 * wall) or `vault` (over an obstacle or onto it). An animator is told which
 * by its place in this list, counted from 1.
 */
export const PARKOUR_MOVES: readonly ["grab", "hang", "corner", "climbUp", "jumpUp", "leap", "wall", "vault"];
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
