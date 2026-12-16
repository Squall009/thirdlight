# Script API types (from `Vec3`)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

Every declaration the script API reaches, as the runtime declares it (doc comments included), in the order the API reaches them.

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
