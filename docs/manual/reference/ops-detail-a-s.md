# Command op arguments (acknowledgeBehaviorTrust to setAddress)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

Each op's arguments as the validator types them. The full validation rules for a document value are its descriptor's (components and content pages).

<a id="op-acknowledgeBehaviorTrust"></a>
## acknowledgeBehaviorTrust

Writes: [`content.behaviorTrust`](content-blocks-dialogue-settings.md#content-behaviorTrust).

Arguments (`args`):

```ts
/** `acknowledgeBehaviorTrust` args. */
interface AcknowledgeBehaviorTrustArgs {
  sourceDigest: string;
}
```

<a id="op-addVoxelLayer"></a>
## addVoxelLayer

A voxel world op: it rides the same command route and envelope (the editor and MCP send it alike) but changes the voxel world `args.world` (its files under `voxels/<world>/`), not the project: its optional `expectedRevision` is the world's revision (a stale one is refused with `revision_conflict`), and the project's one `undo` / `redo` take it back and apply it again in order with the scene edits. It answers the world's new revision, the changed chunks, the box of cells it can have touched and the derived parts made stale; the connected editor gets the same as a `voxelsChanged` event. A manual layer (`sculpt`, `height` or `paint`) added to the world's layer stack, under `below` (a layer's id) or under the props row; it holds nothing, so no compiled cell changes. A world that is no stack yet becomes one first: its region files its base layer, what its splines and bodies wrote taken out of the base, its Hand edits layers (a sculpt and a paint layer, where strokes naming no layer land) made with it. A `biome` layer may be added too, empty (its map painted by the biome brush or filled by `importBiomeMap`), above the stack's highest heightmap layer when no `below` is given. Another generated kind is refused with `layer_not_manual`, a stamp layer with `layer_not_built`, an unknown `below` with `layer_not_found`. One undo step: undo takes the layer out again (the world stays a stack), redo adds it again. The answer's `layers.layer` is the new layer's id.

Arguments (`args`):

```ts
{ world: string; kind: 'sculpt' | 'height' | 'paint' | 'biome'; name?: string; below?: number }
```

<a id="op-applyPrefabOverrides"></a>
## applyPrefabOverrides

Writes: [`content.prefabs`](content-blocks-dialogue-settings.md#content-prefabs).

Arguments (`args`):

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

<a id="op-applySurfacePreset"></a>
## applySurfacePreset

Arguments (`args`):

```ts
/** `applySurfacePreset` args. */
interface ApplySurfacePresetArgs {
  entityId: string;
  preset: SurfacePresetName;
}
```

<a id="op-colliderFromModel"></a>
## colliderFromModel

Arguments (`args`):

```ts
/** `colliderFromModel` args: the object and what to make. */
interface ColliderFromModelArgs {
  entityId: string;
  kind: ModelColliderKind;
}
```

<a id="op-commitScriptLibraryStage"></a>
## commitScriptLibraryStage

Arguments (`args`):

```ts
{ stageId: string }
```

<a id="op-createEntities"></a>
## createEntities

Arguments (`args`):

```ts
{ entities: (CreateEntityArgs & { ref?: string })[] }
```

Also `sceneId?: string` (read before validation): The scene every new object goes into. Required unless the items' `parentId`s name objects (all of one scene, which must match a named scene). Missing both: refused with `field_missing` at `/args/sceneId`.

Types: [`CreateEntityArgs`](types-a-f.md#type-create-entity-args).

<a id="op-createEntity"></a>
## createEntity

Arguments (`args`):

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

Also `sceneId?: string` (read before validation): The scene the new object goes into. Required unless `parentId` names an object (then the object's scene; naming both, they must match). Missing both: refused with `field_missing` at `/args/sceneId`.

<a id="op-createFolder"></a>
## createFolder

Arguments (`args`):

```ts
/** `createFolder` args: the folder to make (its parents are made too). */
interface CreateFolderArgs {
  folder: string;
}
```

<a id="op-createPrefab"></a>
## createPrefab

Writes: [`content.prefabs`](content-blocks-dialogue-settings.md#content-prefabs).

Arguments (`args`):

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

<a id="op-createPrefabVariant"></a>
## createPrefabVariant

Writes: [`content.prefabs`](content-blocks-dialogue-settings.md#content-prefabs).

Arguments (`args`):

```ts
/** `createPrefabVariant`: a new prefab made of one linked copy of `basePrefabId`. */
interface CreatePrefabVariantArgs {
  basePrefabId: string;
  prefabId: string;
  displayName: string;
}
```

<a id="op-createScene"></a>
## createScene

Writes: [`content.scenes`](content-blocks-dialogue-settings.md#content-scenes).

Arguments (`args`):

```ts
/** The args of the four scene-index ops, tagged with the op. */
type SceneIndexArgs =
  /** `environmentFrom`: a scene whose look the new scene copies (absent: the engine defaults). */
  | { op: 'createScene'; sceneId?: string; name: string; environmentFrom?: string }
  | { op: 'renameScene'; sceneId: string; name: string }
  | { op: 'deleteScene'; sceneId: string }
  | { op: 'setStartScenes'; sceneIds: string[] };
```

<a id="op-createVoxelWorld"></a>
## createVoxelWorld

A voxel world op: it rides the same command route and envelope (the editor and MCP send it alike) but changes the voxel world `args.world` (its files under `voxels/<world>/`), not the project: its optional `expectedRevision` is the world's revision (a stale one is refused with `revision_conflict`), and the project's one `undo` / `redo` take it back and apply it again in order with the scene edits. It answers the world's new revision, the changed chunks, the box of cells it can have touched and the derived parts made stale; the connected editor gets the same as a `voxelsChanged` event. A name whose folder is there already (a world or any folder) is refused with `world_exists`; a heightmap start whose image the readers cannot read with `heightmap_unreadable` (its format named); a flat or heightmap start whose material is not a terrain voxel material with `material_not_terrain` (`material_not_found` when no material has that id); a name, height or rectangle out of bounds with `invalid_request`. A heightmap start with `materials` (see `importHeightmap`) makes a world that is no stack, the cells an import into an empty world writes; a `layers` start refuses it with `materials_layered`. A `layers` start (`{kind: 'layers', heightmap, biomes?}`) makes a whole stack from one import: an empty base, the heightmap's layer, a biome layer from the colour map `biomes` (placed as the heightmap is unless it gives its own `metresPerPixel` and `origin`; see `importBiomeMap`), the Hand edits layers and the props row; the world opened compiles its biomes' ground. A colour naming a biome the project lacks is refused with `biome_not_found`; the answer's `biomeMap` is the colour report. It takes no `expectedRevision` (a new world starts at revision 0). Its undo removes the folder it wrote and is refused with `world_in_use` while the world holds an edit made after it; its redo writes the same bytes. The editor sends it from a voxel world object's **New world…** in the Inspector.

Arguments (`args`):

```ts
{ world: string; start?: { kind: 'empty' } | { kind: 'flat'; height: number; material: number; min: [number, number]; max: [number, number] } | ({ kind: 'heightmap' } & HeightmapArgs) | { kind: 'layers'; heightmap: HeightmapArgs; biomes?: BiomeMapArgs } }
```

Types: [`BiomeMapArgs`](types-a-f.md#type-biome-map-args), [`HeightmapArgs`](types-f-p.md#type-heightmap-args).

<a id="op-deleteAnimator"></a>
## deleteAnimator

Writes: [`content.animators`](content-blocks-animators.md#content-animators).

Arguments (`args`):

```ts
{ controllerId: string }
```

<a id="op-deleteAsset"></a>
## deleteAsset

Writes: [`content.assets`](content-blocks-dialogue-settings.md#content-assets).

Arguments (`args`):

```ts
{ assetId: string }
```

<a id="op-deleteBehavior"></a>
## deleteBehavior

Writes: [`content.behaviors`](content-blocks-dialogue-settings.md#content-behaviors).

Arguments (`args`):

```ts
{ behaviorId: string }
```

<a id="op-deleteBiome"></a>
## deleteBiome

Writes: [`content.biomes`](content-blocks-animators.md#content-biomes).

Arguments (`args`):

```ts
{ biomeId: string }
```

<a id="op-deleteBlockStamp"></a>
## deleteBlockStamp

A retired system's op: block layers, heightfield terrain, generated architecture and level kits were removed, and a project that holds their data keeps it as stored ([Retired level systems](../features/migration.md#retired-level-systems)). It removes that data, and passes.

Arguments (`args`):

```ts
{ stampId: string }
```

<a id="op-deleteBlockType"></a>
## deleteBlockType

A retired system's op: block layers, heightfield terrain, generated architecture and level kits were removed, and a project that holds their data keeps it as stored ([Retired level systems](../features/migration.md#retired-level-systems)). It removes that data, and passes.

Arguments (`args`):

```ts
{ blockId: string }
```

<a id="op-deleteDialogue"></a>
## deleteDialogue

Writes: [`content.dialogues`](content-blocks-animators.md#content-dialogues).

Arguments (`args`):

```ts
{ dialogueId: string }
```

<a id="op-deleteDressing"></a>
## deleteDressing

Writes: [`content.dressings`](content-blocks-animators.md#content-dressings).

Arguments (`args`):

```ts
{ dressingId: string }
```

<a id="op-deleteEffect"></a>
## deleteEffect

Writes: [`content.effects`](content-blocks-animators.md#content-effects).

Arguments (`args`):

```ts
{ effectId: string }
```

<a id="op-deleteEntity"></a>
## deleteEntity

Arguments (`args`):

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

<a id="op-deleteGraph"></a>
## deleteGraph

Writes: [`content.graphs`](content-blocks-dialogue-settings.md#content-graphs).

Arguments (`args`):

```ts
{ graphId: string }
```

<a id="op-deleteKit"></a>
## deleteKit

A retired system's op: block layers, heightfield terrain, generated architecture and level kits were removed, and a project that holds their data keeps it as stored ([Retired level systems](../features/migration.md#retired-level-systems)). It removes that data, and passes.

Arguments (`args`):

```ts
{ kitId: string }
```

<a id="op-deleteMaterial"></a>
## deleteMaterial

Writes: [`content.materials`](content-blocks-materials.md#content-materials).

Arguments (`args`):

```ts
{ materialId: string }
```

<a id="op-deleteMaterialProfile"></a>
## deleteMaterialProfile

Writes: [`content.materialProfiles`](content-blocks-animators.md#content-materialProfiles).

Arguments (`args`):

```ts
{ profileId: string }
```

<a id="op-deletePrefab"></a>
## deletePrefab

Writes: [`content.prefabs`](content-blocks-dialogue-settings.md#content-prefabs).

Arguments (`args`):

```ts
{ prefabId: string }
```

<a id="op-deleteResources"></a>
## deleteResources

Writes: [`content.assets`](content-blocks-dialogue-settings.md#content-assets).

Arguments (`args`):

```ts
/** `deleteResources` args: the items, and the folders with everything the project holds in them. */
interface DeleteResourcesArgs {
  items?: MoveItemRef[];
  folders?: string[];
}
```

<a id="op-deleteScene"></a>
## deleteScene

Writes: [`content.scenes`](content-blocks-dialogue-settings.md#content-scenes).

Arguments (`args`):

```ts
/** The args of the four scene-index ops, tagged with the op. */
type SceneIndexArgs =
  /** `environmentFrom`: a scene whose look the new scene copies (absent: the engine defaults). */
  | { op: 'createScene'; sceneId?: string; name: string; environmentFrom?: string }
  | { op: 'renameScene'; sceneId: string; name: string }
  | { op: 'deleteScene'; sceneId: string }
  | { op: 'setStartScenes'; sceneIds: string[] };
```

<a id="op-deleteScriptLibrary"></a>
## deleteScriptLibrary

Writes: [`content.scriptLibraries`](content-blocks-animators.md#content-scriptLibraries).

Arguments (`args`):

```ts
{ libraryId: string }
```

<a id="op-deleteSpeaker"></a>
## deleteSpeaker

Writes: [`content.speakers`](content-blocks-animators.md#content-speakers).

Arguments (`args`):

```ts
{ speakerId: string }
```

<a id="op-deleteTimeline"></a>
## deleteTimeline

Writes: [`content.timelines`](content-blocks-dialogue-settings.md#content-timelines).

Arguments (`args`):

```ts
{ timelineId: string }
```

<a id="op-deleteUiDocument"></a>
## deleteUiDocument

Writes: [`content.uiDocuments`](content-blocks-animators.md#content-uiDocuments).

Arguments (`args`):

```ts
{ uiDocumentId: string }
```

<a id="op-deleteUiTheme"></a>
## deleteUiTheme

Writes: [`content.uiThemes`](content-blocks-animators.md#content-uiThemes).

Arguments (`args`):

```ts
{ uiThemeId: string }
```

<a id="op-deleteVoxelKit"></a>
## deleteVoxelKit

Writes: [`content.voxelKits`](content-blocks-animators.md#content-voxelKits).

Arguments (`args`):

```ts
{ voxelKitId: string }
```

<a id="op-deleteVoxelLayer"></a>
## deleteVoxelLayer

A voxel world op: it rides the same command route and envelope (the editor and MCP send it alike) but changes the voxel world `args.world` (its files under `voxels/<world>/`), not the project: its optional `expectedRevision` is the world's revision (a stale one is refused with `revision_conflict`), and the project's one `undo` / `redo` take it back and apply it again in order with the scene edits. It answers the world's new revision, the changed chunks, the box of cells it can have touched and the derived parts made stale; the connected editor gets the same as a `voxelsChanged` event. A manual layer (`sculpt`, `height`, `paint`, `stamp`) taken out of the world's stack; its folder is moved aside into the project's cache (`cache/voxel-layer-trash/`), so the undo brings it back byte for byte, and the regions it held anything in compile again. The base, the props row and the generated layers are refused with `layer_not_manual`, the stack's only sculpt layer (where strokes naming no layer land) with `invalid_args`, an unknown layer with `layer_not_found`. One undo step on the project's line; what lies aside is removed by a later backend process.

Arguments (`args`):

```ts
{ world: string; layer: number }
```

<a id="op-deleteVoxelWorld"></a>
## deleteVoxelWorld

A voxel world op: it rides the same command route and envelope (the editor and MCP send it alike) but changes the voxel world `args.world` (its files under `voxels/<world>/`), not the project: its optional `expectedRevision` is the world's revision (a stale one is refused with `revision_conflict`), and the project's one `undo` / `redo` take it back and apply it again in order with the scene edits. It answers the world's new revision, the changed chunks, the box of cells it can have touched and the derived parts made stale; the connected editor gets the same as a `voxelsChanged` event. A world any scene's object names (its `voxelWorld`, a structure, a water or fog body) is refused with `world_in_use`, the answer's `error.named` listing each (scene, object, component); a name that holds no world with `world_not_found`. It takes no `expectedRevision`. The folder and its far cache are moved aside, not erased: one undo puts them back as they were, byte for byte; redo moves them aside again (skipped and named when a folder of that name was made meanwhile). The answer's `moved` is `{from: world, to: null}`. The editor sends it from a voxel world object's **Delete a world…** in the Inspector, after a confirm.

Arguments (`args`):

```ts
{ world: string }
```

<a id="op-editBlocks"></a>
## editBlocks

A retired system's op: block layers, heightfield terrain, generated architecture and level kits were removed, and a project that holds their data keeps it as stored ([Retired level systems](../features/migration.md#retired-level-systems)). It would create or change that data, so it is always refused with `retired_format`.

Arguments (`args`):

```ts
{ entityId: string; edits: unknown[] }
```

<a id="op-editLayer"></a>
## editLayer

A voxel world op: it rides the same command route and envelope (the editor and MCP send it alike) but changes the voxel world `args.world` (its files under `voxels/<world>/`), not the project: its optional `expectedRevision` is the world's revision (a stale one is refused with `revision_conflict`), and the project's one `undo` / `redo` take it back and apply it again in order with the scene edits. It answers the world's new revision, the changed chunks, the box of cells it can have touched and the derived parts made stale; the connected editor gets the same as a `voxelsChanged` event. A column stroke on a layered world's height or paint layer (`command.layer`), a biome layer's map (`op: 'biome'`, `biome` an id of the layer's table, refused `biome_not_found` otherwise: a 1 m sample takes it where the stroke covers at least half its columns), or a 2D layer's mask: the layer's grid files change, never a voxel, and the stack's compile writes the world grid after it (inside the command when small, the answer's `layers.queued` columns later in batches); the answer's `layers.samples` counts the samples it changed. No chunk or column cap: a stroke's undo is the grid tiles it changed. A generated layer is refused with `layer_not_manual`, a layer of another kind with `layer_wrong_kind` (a voxel stroke, `editVoxels`, edits a sculpt layer), a world that is no stack or an unknown layer with `layer_not_found`, a stack holding a layer the compile does not evaluate yet with `layer_not_built`, a stroke that changes no sample with `no_change`. One undo step: undo writes the tiles back and compiles again (a mask the stroke switched on goes when no file of it is left), redo writes them again.

Arguments (`args`):

```ts
{ world: string; command: { v: 1; world: string; layer: number; op: 'raise' | 'lower' | 'smooth' | 'flatten' | 'paint' | 'erase' | 'maskPaint' | 'maskErase'; dabs: number[]; radius: number; rim: number; strength?: number; material?: number; target?: number } }
```

<a id="op-editTerrain"></a>
## editTerrain

A retired system's op: block layers, heightfield terrain, generated architecture and level kits were removed, and a project that holds their data keeps it as stored ([Retired level systems](../features/migration.md#retired-level-systems)). It would create or change that data, so it is always refused with `retired_format`.

Arguments (`args`):

```ts
{ entityId: string }
```

<a id="op-editVoxels"></a>
## editVoxels

A voxel world op: it rides the same command route and envelope (the editor and MCP send it alike) but changes the voxel world `args.world` (its files under `voxels/<world>/`), not the project: its optional `expectedRevision` is the world's revision (a stale one is refused with `revision_conflict`), and the project's one `undo` / `redo` take it back and apply it again in order with the scene edits. It answers the world's new revision, the changed chunks, the box of cells it can have touched and the derived parts made stale; the connected editor gets the same as a `voxelsChanged` event. A stroke that changes no voxel is refused with `no_change`. In a layered world it lands on a sculpt layer (`command.layer`, or the Hand edits layer when it names none), never on the world grid: the stack's compile writes the grid after it (inside the command when small, the answer's `layers.queued` columns later in batches). A stroke naming a generated layer is refused with `layer_not_manual`, a height or paint layer with `layer_wrong_kind`; a stack holding a layer the compile does not evaluate yet with `layer_not_built`. Any other write a layered world's grid would take directly (a water or fog body) is refused with `world_grid_compiled`; a spline writes there through the stack's spline layer (the boxes it leaves and takes compiled again, no record kept). From `v: 9` a `fill` takes a `mask`, the columns of its box it writes between its two heights: `{runs}` (run lengths over the box's columns, x fastest, then +z, the first run unset), `{polygon}` (x z corners in metres; a column whose centre is inside), or `{image}` (a file of the game folder, one pixel a column from the box's min corner, its size the box's columns; a pixel above half its range is set), read by the backend into runs before the stroke runs (an image the readers cannot read, or of another size, is refused with `invalid_args` at `/args/command/mask/image`). Player bounds are such a fill of the `barrier` role (12): drawn nowhere, it blocks walkers and collides; `queryVoxels {world, roles}` counts them.

Arguments (`args`):

```ts
{ world: string; command: VoxelEditCommand }
```

Types: [`VoxelEditCommand`](types-u-w.md#type-voxel-edit-command).

<a id="op-graphEdit"></a>
## graphEdit

Writes: [`content.effects`](content-blocks-animators.md#content-effects), [`content.dialogues`](content-blocks-animators.md#content-dialogues), [`content.graphs`](content-blocks-dialogue-settings.md#content-graphs).

Arguments (`args`):

```ts
{ owner: { kind: string; id: string }; ops: GraphOp[] }
```

Types: [`GraphOp`](types-f-p.md#type-graph-op).

<a id="op-importAssets"></a>
## importAssets

Writes: [`content.assets`](content-blocks-dialogue-settings.md#content-assets).

Arguments (`args`):

```ts
/** `importAssets` args. */
interface ImportAssetsArgs {
  /** The folder, relative to the game folder (forward slashes). */
  folder: string;
  /** Labels every imported asset gets (besides those its own sidecar names). */
  labels?: string[];
  /** How PNG/JPEG textures in the folder are imported: encoded to KTX2 with this encoding (absent: as they are). */
  ktx2?: 'color' | 'normal' | 'data';
  /** Whether new models' images are extracted into texture assets (absent: yes; read by the host that prepares the files). */
  extractTextures?: boolean;
  /** Whether new GLB models without authored levels get generated ones (absent: no; read by the host that prepares the files). */
  generateLods?: boolean;
  /**
   * Every new model of the folder a part of this rig (a model asset of the catalog), set before conversion so its
   * first version has its skinned levels; files already imported keep their record's.
   */
  partFor?: string;
}
```

<a id="op-importBiomeMap"></a>
## importBiomeMap

A voxel world op: it rides the same command route and envelope (the editor and MCP send it alike) but changes the voxel world `args.world` (its files under `voxels/<world>/`), not the project: its optional `expectedRevision` is the world's revision (a stale one is refused with `revision_conflict`), and the project's one `undo` / `redo` take it back and apply it again in order with the scene edits. It answers the world's new revision, the changed chunks, the box of cells it can have touched and the derived parts made stale; the connected editor gets the same as a `voxelsChanged` event. A colour map (`image`: PNG, JPEG, WebP or 24/32-bit BMP of the game folder) read into a world's biome layer: the one `layer` names (refused `layer_wrong_kind` unless a biome layer), else the stack's lowest, else a new one above its highest heightmap layer (a world that is no stack yet becomes one first). Each 1 m sample takes the pixel under its centre; `colours` maps `#rrggbb` to a project biome, a colour no row lists takes the nearest row within `tolerance` (a colour distance, default 32), else no biome (the layer passes there). Placed by `metresPerPixel` and `origin`, the stack's lowest heightmap layer's when left out. The layer's table gains the biomes the rows name; the grids the map no longer reaches go; the world opened again compiles what changed. The answer's `biomeMap` reports each row's pixels (exact, and `near`: taken within the tolerance), the pixels and commonest colours no row matched, and the samples given a biome. A biome the project lacks is refused with `biome_not_found`, an image the readers cannot read with `heightmap_unreadable`, a colour listed twice with `invalid_request`, while a Play reads the world with `world_in_play`. One undo step on the project's line: undo puts the layer's grids and the stack back, redo the import's.

Arguments (`args`):

```ts
{ world: string; layer?: number } & BiomeMapArgs
```

Types: [`BiomeMapArgs`](types-a-f.md#type-biome-map-args).

<a id="op-importHeightmap"></a>
## importHeightmap

A voxel world op: it rides the same command route and envelope (the editor and MCP send it alike) but changes the voxel world `args.world` (its files under `voxels/<world>/`), not the project: its optional `expectedRevision` is the world's revision (a stale one is refused with `revision_conflict`), and the project's one `undo` / `redo` take it back and apply it again in order with the scene edits. It answers the world's new revision, the changed chunks, the box of cells it can have touched and the derived parts made stale; the connected editor gets the same as a `voxelsChanged` event. A heightmap written into an existing world over the image's extent (the same fields as a heightmap start). Into a layered world it sets a heightmap layer instead: the one `layer` names (refused `layer_wrong_kind` unless a heightmap layer), else the stack's lowest, else a new one above the base; the compile follows, and its undo sets the stack and the layer's grids back. An image the readers cannot read is refused with `heightmap_unreadable`, its format named; a material not a terrain voxel material with `material_not_terrain`; a world no folder holds with `world_not_found`; an image whose every sample is the no-data value with `no_change`; one past the world's cells with `invalid_request`; while a Play reads the world with `world_in_play`. Its optional `expectedRevision` is the world's. The answer's `heightmap` counts what the write held at most (image rows, region files) and wrote (tiles, chunks). `materials: {image, depth?}` gives each column its own material (an integer lossless image of the heights' pixel size and placement, each sample a terrain voxel material id, 0 the import's `material`): the pixel nearest the column's centre fills its surface cell and the cells under it down to `depth` metres (default 4, 0.5 … 32 in 0.5 m steps), `material` below; every value is checked before any write (`material_not_found` or `material_not_terrain` naming the value), another pixel size is refused `materials_size`, a lossy or float image `materials_unreadable`, a layered world `materials_layered`; the answer's `materials` counts the columns each id took. One undo step: undo puts the world's region files back byte for byte (kept aside in the project's cache), redo puts the import's back; the world's strokes made before are skipped (named) at the next step, as after a rename. The editor sends it from a voxel world object's **Import heightmap…** in the Inspector.

Arguments (`args`):

```ts
{ world: string; layer?: number } & HeightmapArgs
```

Types: [`HeightmapArgs`](types-f-p.md#type-heightmap-args).

<a id="op-importResources"></a>
## importResources

Arguments (`args`):

```ts
/** `importResources` takes no args: the host prepared what the files hold. */
type ImportResourcesArgs = Record<string, never>;
```

<a id="op-instantiatePrefab"></a>
## instantiatePrefab

Writes: [`content.prefabs`](content-blocks-dialogue-settings.md#content-prefabs).

Arguments (`args`):

```ts
/** `instantiatePrefab` args. */
interface InstantiatePrefabArgs {
  /** Existing definition. */
  prefabId: string;
  /** Existing entity ID or `null` (default `null`). */
  parentId?: string | null;
  /** Partial transform applied to the instance root only. */
  transform?: PartialTransformArgs;
  /** ≤ 64 `{ localId, key, value }`; `(localId, key)` unique. */
  overrides?: readonly PropertyOverride[];
}
```

Also `sceneId?: string` (read before validation): The scene the copy goes into. Required unless `parentId` names an object (then the object's scene; naming both, they must match). Missing both: refused with `field_missing` at `/args/sceneId`.

<a id="op-moveEntities"></a>
## moveEntities

Arguments (`args`):

```ts
/**
 * `moveEntities`: any number of entities (one request's bytes), moved with their subtrees
 * under `parentId` (null = root), just before the sibling `beforeId` or
 * (absent/null) after the parent's last child. World transforms are kept.
 */
interface MoveEntitiesArgs {
  entityIds: string[];
  parentId: string | null;
  beforeId?: string | null;
  /** Another scene to move them into (the host gives the command that scene as `otherScene`). */
  sceneId?: string;
}
```

<a id="op-moveResources"></a>
## moveResources

Arguments (`args`):

```ts
/** `moveResources` args: the items and folders moved into `to` (a folder of the game folder; `""`: its top). */
interface MoveResourcesArgs {
  items?: MoveItemRef[];
  folders?: string[];
  to: string;
}
```

<a id="op-moveVoxelLayer"></a>
## moveVoxelLayer

A voxel world op: it rides the same command route and envelope (the editor and MCP send it alike) but changes the voxel world `args.world` (its files under `voxels/<world>/`), not the project: its optional `expectedRevision` is the world's revision (a stale one is refused with `revision_conflict`), and the project's one `undo` / `redo` take it back and apply it again in order with the scene edits. It answers the world's new revision, the changed chunks, the box of cells it can have touched and the derived parts made stale; the connected editor gets the same as a `voxelsChanged` event. A layer of the world's stack moved under `below` (a layer's id; absent: under the props row, the top of what compiles). Order decides who wins where two layers write: the higher one. The base stays at the bottom and the props row at the top (`invalid_args`), as does a layer moved under itself or under the base; an unknown layer or `below` is refused with `layer_not_found`, a move to where it already is with `no_change`. The regions the moved layer holds anything in compile again (in batches when they are many, the answer's `layers.queued`). One undo step on the project's line.

Arguments (`args`):

```ts
{ world: string; layer: number; below?: number }
```

<a id="op-paintInstances"></a>
## paintInstances

Arguments (`args`):

```ts
/** `paintInstances` args: the instance set and one stroke. */
interface PaintInstancesArgs extends InstanceStroke {
  entityId: string;
}
```

<a id="op-paintVertices"></a>
## paintVertices

Arguments (`args`):

```ts
/** `paintVertices` args: the object and one stroke. */
interface PaintVerticesArgs extends VertexPaintStroke {
  entityId: string;
}
```

<a id="op-pasteEntities"></a>
## pasteEntities

Arguments (`args`):

```ts
/**
 * `pasteEntities`: create copies of full entity values in one transaction
 * (Duplicate, Copy/Paste — also across scenes). See `paste-ops.ts`.
 */
interface PasteEntitiesArgs {
  entities: { id: string; parentId?: string; components: Record<string, unknown> }[];
  /** The parent of the pasted roots (null = scene root); absent = each root's own parentId. */
  parentId?: string | null;
  /** Added to the positions of the copies placed in world space. */
  offset?: [number, number, number];
}
```

Also `sceneId?: string` (read before validation): The scene the pasted objects go into. Required unless `parentId` names an object (then the object's scene; naming both, they must match). Missing both: refused with `field_missing` at `/args/sceneId`.

<a id="op-plantsAdd"></a>
## plantsAdd

A voxel world op: it rides the same command route and envelope (the editor and MCP send it alike) but changes the voxel world `args.world` (its files under `voxels/<world>/`), not the project: its optional `expectedRevision` is the world's revision (a stale one is refused with `revision_conflict`), and the project's one `undo` / `redo` take it back and apply it again in order with the scene edits. It answers the world's new revision, the changed chunks, the box of cells it can have touched and the derived parts made stale; the connected editor gets the same as a `voxelsChanged` event. A large plant of species `species` of dressing `dressing` added where the rules put none (named `+<n>` by its place among the added). Every add is a change: a plant more. The editor sends it from the Plants rail's Add (a click on the ground). As a brush, `radius` (metres, at most 64) in place of `yaw` and `scale`: the species' own candidates within `radius` of `at` (its density, spacing, size and turn ranges) on ground whose material names `dressing`, its conditions not asked, none within its spacing of a plant of its species or within the larger `clearOthers` of another's, each added as one added plant, one step; nothing to add is refused with `no_change`, a species no material grows as large with `invalid_args`. The Plants rail's Grow sends it.

Arguments (`args`):

```ts
{ world: string; dressing: string; species: number; at: [number, number, number]; yaw: number; scale: number } | { world: string; dressing: string; species: number; at: [number, number, number]; radius: number }
```

<a id="op-plantsErase"></a>
## plantsErase

A voxel world op: it rides the same command route and envelope (the editor and MCP send it alike) but changes the voxel world `args.world` (its files under `voxels/<world>/`), not the project: its optional `expectedRevision` is the world's revision (a stale one is refused with `revision_conflict`), and the project's one `undo` / `redo` take it back and apply it again in order with the scene edits. It answers the world's new revision, the changed chunks, the box of cells it can have touched and the derived parts made stale; the connected editor gets the same as a `voxelsChanged` event. A large plant taken away (the large-plant set's overrides, `plants/overrides.json`; its cells leave the prop overlay in the same step): `plant` a generated one's candidate key `<dressing>:<species>:<ix>,<iz>` (erased whatever its rules say, until restored) or `+<n>` for an added one (gone). A plant erased already is refused with `no_change`; one the lists do not hold with `plant_not_found`. The editor sends it from the world editor's Plants rail (Delete on a picked plant). As a brush, `at` and `radius` (metres, at most 64) in place of `plant`: every plant standing within `radius` across the ground of `at` erased (generated ones by their keys, added ones gone), one step; none there is refused with `no_change`. The Plants rail's Clear sends it.

Arguments (`args`):

```ts
{ world: string; plant: string } | { world: string; at: [number, number, number]; radius: number }
```

<a id="op-plantsMove"></a>
## plantsMove

A voxel world op: it rides the same command route and envelope (the editor and MCP send it alike) but changes the voxel world `args.world` (its files under `voxels/<world>/`), not the project: its optional `expectedRevision` is the world's revision (a stale one is refused with `revision_conflict`), and the project's one `undo` / `redo` take it back and apply it again in order with the scene edits. It answers the world's new revision, the changed chunks, the box of cells it can have touched and the derived parts made stale; the connected editor gets the same as a `voxelsChanged` event. A large plant stood at `at` (world metres, its foot), turned `yaw` degrees about up, at size `scale`, kept so through every generation of its tile while its candidate stands. A plant moved to where it stands is refused with `no_change`; one the lists do not hold, or erased, with `plant_not_found`. The editor sends it from the Plants rail (a drag of a picked plant's foot over the ground, a typed turn or size).

Arguments (`args`):

```ts
{ world: string; plant: string; at: [number, number, number]; yaw: number; scale: number }
```

<a id="op-plantsRestore"></a>
## plantsRestore

A voxel world op: it rides the same command route and envelope (the editor and MCP send it alike) but changes the voxel world `args.world` (its files under `voxels/<world>/`), not the project: its optional `expectedRevision` is the world's revision (a stale one is refused with `revision_conflict`), and the project's one `undo` / `redo` take it back and apply it again in order with the scene edits. It answers the world's new revision, the changed chunks, the box of cells it can have touched and the derived parts made stale; the connected editor gets the same as a `voxelsChanged` event. A generated plant's erase or move taken back: it stands as its rules make it (an added plant is erased instead). A plant with no erase or move to take back is refused with `no_change`. The editor sends it from the Plants rail's Restore.

Arguments (`args`):

```ts
{ world: string; plant: string }
```

<a id="op-publishAsset"></a>
## publishAsset

Writes: [`content.assets`](content-blocks-dialogue-settings.md#content-assets).

Arguments (`args`):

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

<a id="op-publishBehavior"></a>
## publishBehavior

Writes: [`content.behaviors`](content-blocks-dialogue-settings.md#content-behaviors).

Arguments (`args`):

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

<a id="op-redo"></a>
## redo

Arguments (`args`):

```ts
/** undo/redo args: exactly the empty object (strictly enforced at runtime). */
interface EmptyArgs {
  // intentionally empty — any field is rejected (field_unexpected)
}
```

<a id="op-regenerateStructures"></a>
## regenerateStructures

A structure op: it rides the same command route and envelope (`expectedRevision` the project's) and the backend runs it as a project command on structure objects (`voxelStructure`), writing their voxels with it: the scene edit and the voxel strokes are one undo step. It answers the project result with `voxels` (each world's stroke: cells, kept and absorbed overrides, misfits). Nothing to regenerate is refused with `no_change`.

Arguments (`args`):

```ts
Record<string, never>
```

<a id="op-renameEffect"></a>
## renameEffect

Writes: [`content.effects`](content-blocks-animators.md#content-effects).

Arguments (`args`):

```ts
{ effectId: string; name: string }
```

<a id="op-renameFolder"></a>
## renameFolder

Arguments (`args`):

```ts
/** `renameFolder` args: a folder and its new name (one path segment). */
interface RenameFolderArgs {
  folder: string;
  name: string;
}
```

<a id="op-renameScene"></a>
## renameScene

Writes: [`content.scenes`](content-blocks-dialogue-settings.md#content-scenes).

Arguments (`args`):

```ts
/** The args of the four scene-index ops, tagged with the op. */
type SceneIndexArgs =
  /** `environmentFrom`: a scene whose look the new scene copies (absent: the engine defaults). */
  | { op: 'createScene'; sceneId?: string; name: string; environmentFrom?: string }
  | { op: 'renameScene'; sceneId: string; name: string }
  | { op: 'deleteScene'; sceneId: string }
  | { op: 'setStartScenes'; sceneIds: string[] };
```

<a id="op-renameVoxelWorld"></a>
## renameVoxelWorld

A voxel world op: it rides the same command route and envelope (the editor and MCP send it alike) but changes the voxel world `args.world` (its files under `voxels/<world>/`), not the project: its optional `expectedRevision` is the world's revision (a stale one is refused with `revision_conflict`), and the project's one `undo` / `redo` take it back and apply it again in order with the scene edits. It answers the world's new revision, the changed chunks, the box of cells it can have touched and the derived parts made stale; the connected editor gets the same as a `voxelsChanged` event. A new name a folder already holds, or that objects of the scenes name, is refused with `world_exists`; a bad name or the same name with `invalid_request`; a name that holds no world with `world_not_found`. It takes no `expectedRevision`. The folder and its far cache move to the new name and every object naming the world is pointed at it by `setComponent` commands run with it (answered in `scenes`, each on the change feed): one undo step that takes both back, names and files; its redo renames again. The answer's `world` is the new name and `moved` `{from, to}`. A world's strokes made before still on the undo line are skipped (named) at the next step. The editor sends it from a voxel world object's **Rename world…** in the Inspector.

Arguments (`args`):

```ts
{ world: string; to: string }
```

<a id="op-revertPrefabOverrides"></a>
## revertPrefabOverrides

Arguments (`args`):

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

<a id="op-revokeBehaviorTrust"></a>
## revokeBehaviorTrust

Writes: [`content.behaviorTrust`](content-blocks-dialogue-settings.md#content-behaviorTrust).

Arguments (`args`):

```ts
{ sourceDigest: string }
```

<a id="op-rewriteSplines"></a>
## rewriteSplines

A voxel world op: it rides the same command route and envelope (the editor and MCP send it alike) but changes the voxel world `args.world` (its files under `voxels/<world>/`), not the project: its optional `expectedRevision` is the world's revision (a stale one is refused with `revision_conflict`), and the project's one `undo` / `redo` take it back and apply it again in order with the scene edits. It answers the world's new revision, the changed chunks, the box of cells it can have touched and the derived parts made stale; the connected editor gets the same as a `voxelsChanged` event. Every spline of the scenes that writes into the world written again by today's spline writer, as a changed spline is (one stroke, one undo step on the project's line; hand edits kept by the fit rule). Refused with `no_change` when every spline already holds what the writer writes, or none writes into the world. The project's Problems name the splines it would change when the project opens (`splines_need_rewriting`).

Arguments (`args`):

```ts
{ world: string }
```

<a id="op-setAddress"></a>
## setAddress

Writes: [`content.loadable`](content-blocks-dialogue-settings.md#content-loadable), [`content.assets`](content-blocks-dialogue-settings.md#content-assets).

Arguments (`args`):

```ts
/** `setAddress` args: one item's address (null: none). */
interface SetAddressArgs {
  kind: string;
  id: string;
  address: string | null;
}
```
