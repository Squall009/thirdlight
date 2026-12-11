# Command op arguments (setTags to writeKitTestScene)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

Each op's arguments as the validator types them. The full validation rules for a document value are its descriptor's (components and content pages).

<a id="op-setTags"></a>
## setTags

Writes: [`content.tags`](content-blocks-animators.md#content-tags).

Arguments (`args`):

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

<a id="op-setTimeline"></a>
## setTimeline

Writes: [`content.timelines`](content-blocks-animators.md#content-timelines).

Arguments (`args`):

```ts
{ timeline: TimelineAsset }
```

Types: [`TimelineAsset`](types-p-u.md#type-timeline-asset).

<a id="op-setTransform"></a>
## setTransform

Arguments (`args`):

```ts
interface SetTransformArgs {
  entityId: string;
  transform: PartialTransformArgs;
}
```

<a id="op-setUiDocument"></a>
## setUiDocument

Writes: [`content.uiDocuments`](content-blocks-animators.md#content-uiDocuments).

Arguments (`args`):

```ts
{ document: UiDocument }
```

Types: [`UiDocument`](types-p-u.md#type-ui-document).

<a id="op-setUiTheme"></a>
## setUiTheme

Writes: [`content.uiThemes`](content-blocks-animators.md#content-uiThemes).

Arguments (`args`):

```ts
{ theme: UiTheme }
```

Types: [`UiTheme`](types-p-u.md#type-ui-theme).

<a id="op-setVoxelKit"></a>
## setVoxelKit

Writes: [`content.voxelKits`](content-blocks-animators.md#content-voxelKits).

Arguments (`args`):

```ts
{ kit: VoxelKit }
```

Types: [`VoxelKit`](types-u-w.md#type-voxel-kit).

<a id="op-undo"></a>
## undo

Arguments (`args`):

```ts
/** undo/redo args: exactly the empty object (strictly enforced at runtime). */
interface EmptyArgs {
  // intentionally empty — any field is rejected (field_unexpected)
}
```

<a id="op-unpackPrefab"></a>
## unpackPrefab

Arguments (`args`):

```ts
/** `unpackPrefab`: the copy becomes plain objects (ids kept). */
interface UnpackPrefabArgs {
  entityId: string;
}
```

<a id="op-updateEntity"></a>
## updateEntity

Arguments (`args`):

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

<a id="op-updatePrefab"></a>
## updatePrefab

Writes: [`content.prefabs`](content-blocks-loadable.md#content-prefabs).

Arguments (`args`):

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

<a id="op-writeKitTestScene"></a>
## writeKitTestScene

A voxel world op: it rides the same command route and envelope (the editor and MCP send it alike) but changes the voxel world `args.world` (its files under `voxels/<world>/`), not the project: its optional `expectedRevision` is the world's revision (a stale one is refused with `revision_conflict`), and the project's one `undo` / `redo` take it back and apply it again in order with the scene edits. It answers the world's new revision, the changed chunks, the box of cells it can have touched and the derived parts made stale; the connected editor gets the same as a `voxelsChanged` event. A scene written over the same scene changes no voxel and is refused with `no_change`.

Arguments (`args`):

```ts
{ world: string; origin: [number, number, number]; material: number }
```
