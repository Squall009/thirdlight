# Types (VoxelLightMode to WindOctave)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The declarations the ops' arguments and the JSON-valued fields name, as the source declares them (doc comments included).

<a id="type-voxel-light-mode"></a>
### VoxelLightMode

Declared in `packages/project-model/src/quality-levels.ts`.

```ts
type VoxelLightMode = (typeof VOXEL_LIGHT_MODES)[number];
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
