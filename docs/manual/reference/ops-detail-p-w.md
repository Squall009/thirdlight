# Command op arguments (publishBehavior to writeKitTestScene)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

Each op's arguments as the validator types them. The full validation rules for a document value are its descriptor's (components and content pages).

<a id="op-publishBehavior"></a>
## publishBehavior

Writes: [`content.behaviors`](content-blocks-prefabs.md#content-behaviors).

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

Writes: [`content.scenes`](content-blocks-behavior-groups.md#content-scenes).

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

Writes: [`content.behaviorTrust`](content-blocks-prefabs.md#content-behaviorTrust).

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

Writes: [`content.loadable`](content-blocks-behavior-groups.md#content-loadable), [`content.assets`](content-blocks-behavior-groups.md#content-assets).

Arguments (`args`):

```ts
/** `setAddress` args: one item's address (null: none). */
interface SetAddressArgs {
  kind: string;
  id: string;
  address: string | null;
}
```

<a id="op-setAnimator"></a>
## setAnimator

Writes: [`content.animators`](content-blocks-animators.md#content-animators).

Arguments (`args`):

```ts
{ controller: AnimatorController }
```

Types: [`AnimatorController`](types-a-f.md#type-animator-controller).

<a id="op-setAssetOptions"></a>
## setAssetOptions

Writes: [`content.assets`](content-blocks-behavior-groups.md#content-assets).

Arguments (`args`):

```ts
interface SetAssetOptionsArgs {
  assetId: string;
  vertexColors?: 'data' | StoredVertexColors;
  /** The default material mapping of every placement (null = none). */
  materials?: Record<string, string> | null;
  /** An animation-only file whose clips play on this model asset's rig (null = its clips are its own). */
  clipsFor?: string | null;
  /** A part worn on this model asset's rig, bound to its bones by name (null = not a part). */
  partFor?: string | null;
  /** The asset file's path in the game folder (any kind): a file moved there keeps its asset and every reference to it. */
  sourcePath?: string;
  /** Audio only: how the game holds the file (null = the default for its length). */
  loadType?: 'decode-on-load' | 'decode-while-playing' | 'stream' | null;
  /** Audio only: read with the scene that uses it (true, the default) or only when played. */
  preload?: boolean;
  /** Texture only: stream its mips (null = the default: on for a KTX2 texture over 1024 px). */
  streaming?: boolean | null;
  /** Model only: its LOD group settings — switch points and cull size (null = the defaults). */
  lod?: ModelLodSettings | null;
  /** The collision capsule a player made from the model starts with (null: none). */
  capsule?: ModelCapsule | null;
  /** Model only: what of it counts as an occluder — auto (its `_OCC` nodes, else its opaque surfaces; stored as absence), occ or none. */
  occluder?: ModelOccluderMode;
  /** Model only: the voxel materials its stamped cells carry, its solid and its cover cells' (null = none chosen: its next stamp makes them). */
  voxelStamp?: ModelVoxelStamp | null;
}
```

<a id="op-setBehaviorGroups"></a>
## setBehaviorGroups

Writes: [`content.behaviorGroups`](content-blocks-behavior-groups.md#content-behaviorGroups).

Arguments (`args`):

```ts
{ groups: string[] }
```

<a id="op-setBehaviorProperties"></a>
## setBehaviorProperties

Arguments (`args`):

```ts
/** `setBehaviorProperties` args. */
interface SetBehaviorPropertiesArgs {
  entityId: string;
  /** `null` removes the component. */
  behaviorId: string | null;
  /** Partial map of declared keys; an omitted key keeps the object's own value, or takes its declaration default when it has none. */
  values?: Record<string, PropertyValue>;
  /**
   * More objects that take the same script and `values` (each keeps its other
   * values), in the same transaction: one revision, one undo — an edit of a
   * multi-selection. Distinct, without `entityId`.
   */
  entityIds?: string[];
}
```

<a id="op-setBiome"></a>
## setBiome

Writes: [`content.biomes`](content-blocks-animators.md#content-biomes).

Arguments (`args`):

```ts
{ biome: BiomeDef }
```

Types: [`BiomeDef`](types-a-f.md#type-biome-def).

<a id="op-setBlockStamp"></a>
## setBlockStamp

A retired system's op: block layers, heightfield terrain, generated architecture and level kits were removed, and a project that holds their data keeps it as stored ([Retired level systems](../features/migration.md#retired-level-systems)). It would create or change that data, so it is always refused with `retired_format`.

Arguments (`args`):

```ts
{ stamp: RetiredObject }
```

Types: [`RetiredObject`](types-o-s.md#type-retired-object).

<a id="op-setBlockType"></a>
## setBlockType

A retired system's op: block layers, heightfield terrain, generated architecture and level kits were removed, and a project that holds their data keeps it as stored ([Retired level systems](../features/migration.md#retired-level-systems)). It would create or change that data, so it is always refused with `retired_format`.

Arguments (`args`):

```ts
{ block: RetiredObject }
```

Types: [`RetiredObject`](types-o-s.md#type-retired-object).

<a id="op-setCellFields"></a>
## setCellFields

A retired system's op: block layers, heightfield terrain, generated architecture and level kits were removed, and a project that holds their data keeps it as stored ([Retired level systems](../features/migration.md#retired-level-systems)). It would create or change that data, so it is always refused with `retired_format`.

Arguments (`args`):

```ts
{ fields: RetiredObject[] }
```

Types: [`RetiredObject`](types-o-s.md#type-retired-object).

<a id="op-setCollisionLayers"></a>
## setCollisionLayers

Writes: [`content.collisionLayers`](content-blocks-behavior-groups.md#content-collisionLayers).

Arguments (`args`):

```ts
{ layers: string[] }
```

<a id="op-setComponent"></a>
## setComponent

Arguments (`args`):

```ts
/** `setComponent` args. */
interface SetComponentArgs {
  entityId: string;
  component: OwnedComponent;
  /** Non-empty partial object of that component's fields; `null` removes an
   *  add-capable component (the collider/controller pair and the six v3 ones) and is
   *  never a removal for `box`/`camera`/`model`. */
  value: Record<string, unknown> | null;
  /**
   * More objects that take the same `value` (each merged into its own
   * component, as `entityId`'s is), in the same transaction: one revision,
   * one undo — an edit of a multi-selection. Distinct, without `entityId`.
   */
  entityIds?: string[];
  /**
   * With `entityIds`: each further object's own partial value, in the same
   * order (absent: `value` for each) — a field edited on a multi-selection
   * whose other parts differ per object (one decal's width among sizes).
   * `null` removes the component from that object.
   */
  values?: (Record<string, unknown> | null)[];
}
```

<a id="op-setDialogue"></a>
## setDialogue

Writes: [`content.dialogues`](content-blocks-behavior-groups.md#content-dialogues).

Arguments (`args`):

```ts
{ dialogue: { dialogueId: string; name: string; graph?: GraphData } }
```

Types: [`GraphData`](types-f-n.md#type-graph-data).

<a id="op-setDialogueSettings"></a>
## setDialogueSettings

Writes: [`content.dialogueSettings`](content-blocks-behavior-groups.md#content-dialogueSettings).

Arguments (`args`):

```ts
{ settings: DialogueSettings | null }
```

Types: [`DialogueSettings`](types-a-f.md#type-dialogue-settings).

<a id="op-setDressing"></a>
## setDressing

Writes: [`content.dressings`](content-blocks-animators.md#content-dressings).

Arguments (`args`):

```ts
{ dressing: DressingDef }
```

Types: [`DressingDef`](types-a-f.md#type-dressing-def).

<a id="op-setEffect"></a>
## setEffect

Writes: [`content.effects`](content-blocks-animators.md#content-effects).

Arguments (`args`):

```ts
{ effect: EffectDef }
```

Types: [`EffectDef`](types-a-f.md#type-effect-def).

<a id="op-setEnvironment"></a>
## setEnvironment

Writes: [`content.environment`](content-blocks-environment.md#content-environment).

Arguments (`args`):

```ts
{ environment: EnvironmentConfig | SceneEnvironment; sceneId?: string }
```

Types: [`EnvironmentConfig`](types-a-f.md#type-environment-config), [`SceneEnvironment`](types-o-s.md#type-scene-environment).

<a id="op-setEventCues"></a>
## setEventCues

Writes: [`content.eventCues`](content-blocks-behavior-groups.md#content-eventCues).

Arguments (`args`):

```ts
{ cues: EventCue[] }
```

Types: [`EventCue`](types-a-f.md#type-event-cue).

<a id="op-setGraph"></a>
## setGraph

Writes: [`content.graphs`](content-blocks-behavior-groups.md#content-graphs).

Arguments (`args`):

```ts
{ graph: GraphDocument }
```

Types: [`GraphDocument`](types-f-n.md#type-graph-document).

<a id="op-setInput"></a>
## setInput

Writes: [`content.input`](content-blocks-environment.md#content-input).

Arguments (`args`):

```ts
{ input: InputConfig | null }
```

Types: [`InputConfig`](types-f-n.md#type-input-config).

<a id="op-setKit"></a>
## setKit

A retired system's op: block layers, heightfield terrain, generated architecture and level kits were removed, and a project that holds their data keeps it as stored ([Retired level systems](../features/migration.md#retired-level-systems)). It would create or change that data, so it is always refused with `retired_format`.

Arguments (`args`):

```ts
{ kit: RetiredObject }
```

Types: [`RetiredObject`](types-o-s.md#type-retired-object).

<a id="op-setLabels"></a>
## setLabels

Writes: [`content.loadable`](content-blocks-behavior-groups.md#content-loadable), [`content.assets`](content-blocks-behavior-groups.md#content-assets).

Arguments (`args`):

```ts
/** `setLabels` args: labels added to and removed from every item named. */
interface SetLabelsArgs {
  items: LoadableItemRef[];
  add?: string[];
  remove?: string[];
}
```

<a id="op-setLighting"></a>
## setLighting

Writes: [`content.lighting`](content-blocks-prefabs.md#content-lighting).

Arguments (`args`):

```ts
{ sceneId: string; lighting: LightingBake | null }
```

Types: [`LightingBake`](types-f-n.md#type-lighting-bake).

<a id="op-setLightLayers"></a>
## setLightLayers

Writes: [`content.lightLayers`](content-blocks-behavior-groups.md#content-lightLayers).

Arguments (`args`):

```ts
{ layers: string[] }
```

<a id="op-setMaterial"></a>
## setMaterial

Writes: [`content.materials`](content-blocks-materials.md#content-materials).

Arguments (`args`):

```ts
{ material: MaterialDef }
```

Types: [`MaterialDef`](types-f-n.md#type-material-def).

<a id="op-setMaterialGroups"></a>
## setMaterialGroups

A voxel world op: it rides the same command route and envelope (the editor and MCP send it alike) but changes the voxel world `args.world` (its files under `voxels/<world>/`), not the project: its optional `expectedRevision` is the world's revision (a stale one is refused with `revision_conflict`), and the project's one `undo` / `redo` take it back and apply it again in order with the scene edits. It answers the world's new revision, the changed chunks, the box of cells it can have touched and the derived parts made stale; the connected editor gets the same as a `voxelsChanged` event. A world's [material groups](../features/voxel/material-groups.md) set whole: one call breaks up a painted material over the whole world, however large. A member is refused with `invalid_args` when its group names it twice or is the material it breaks up, when a group's percentages pass 100, or when a material has two groups; the same groups again are refused with `no_change`. The groups are the stack's own layer, over every layer but the props row: `setVoxelLayer` switches it off and on. The ids are not checked against the project's materials (an id no material has draws a flat stand-in colour). The answer's `layers.queued` counts the chunk columns left to compile.

Arguments (`args`):

```ts
{ world: string; groups: Array<{ material: number; members: Array<{ material: number; percent: number; patchM?: number }> }>; seed?: number }
```

<a id="op-setMaterialProfile"></a>
## setMaterialProfile

Writes: [`content.materialProfiles`](content-blocks-animators.md#content-materialProfiles).

Arguments (`args`):

```ts
{ profile: MaterialProfile }
```

Types: [`MaterialProfile`](types-f-n.md#type-material-profile).

<a id="op-setModes"></a>
## setModes

Writes: [`content.modes`](content-blocks-animators.md#content-modes).

Arguments (`args`):

```ts
{ modes: GameMode[] }
```

Types: [`GameMode`](types-f-n.md#type-game-mode).

<a id="op-setNetEndpoints"></a>
## setNetEndpoints

Writes: [`content.netEndpoints`](content-blocks-behavior-groups.md#content-netEndpoints).

Arguments (`args`):

```ts
{ endpoints: NetEndpoint[] }
```

Types: [`NetEndpoint`](types-f-n.md#type-net-endpoint).

<a id="op-setOnline"></a>
## setOnline

Writes: [`content.online`](content-blocks-behavior-groups.md#content-online).

Arguments (`args`):

```ts
SetOnlineArgs
```

Types: [`SetOnlineArgs`](types-o-s.md#type-set-online-args).

<a id="op-setPlayers"></a>
## setPlayers

Writes: [`content.players`](content-blocks-behavior-groups.md#content-players).

Arguments (`args`):

```ts
SetPlayersArgs
```

Types: [`SetPlayersArgs`](types-o-s.md#type-set-players-args).

<a id="op-setSaveSchema"></a>
## setSaveSchema

Writes: [`content.saveSchema`](content-blocks-behavior-groups.md#content-saveSchema).

Arguments (`args`):

```ts
{ schema: SaveSchema | null }
```

Types: [`SaveSchema`](types-o-s.md#type-save-schema).

<a id="op-setScenePlane"></a>
## setScenePlane

Arguments (`args`):

```ts
{ sceneId: string; plane: PlaneLock | null }
```

Types: [`PlaneLock`](types-o-s.md#type-plane-lock).

<a id="op-setScriptLibrary"></a>
## setScriptLibrary

Writes: [`content.scriptLibraries`](content-blocks-animators.md#content-scriptLibraries).

Arguments (`args`):

```ts
ScriptLibraryPatch
```

Types: [`ScriptLibraryPatch`](types-o-s.md#type-script-library-patch).

<a id="op-setSettings"></a>
## setSettings

Writes: [`content.settings`](content-blocks-behavior-groups.md#content-settings).

Arguments (`args`):

```ts
/** `setSettings` args. */
interface SetSettingsArgs {
  /** Non-empty partial map over the declared keys. */
  settings: SettingsMap;
}
```

<a id="op-setShell"></a>
## setShell

Writes: [`content.shell`](content-blocks-behavior-groups.md#content-shell).

Arguments (`args`):

```ts
{ shell: GameShell | null }
```

Types: [`GameShell`](types-f-n.md#type-game-shell).

<a id="op-setSpeaker"></a>
## setSpeaker

Writes: [`content.speakers`](content-blocks-behavior-groups.md#content-speakers).

Arguments (`args`):

```ts
{ speaker: DialogueSpeaker }
```

Types: [`DialogueSpeaker`](types-a-f.md#type-dialogue-speaker).

<a id="op-setSpriteSheet"></a>
## setSpriteSheet

Writes: [`content.spriteSheets`](content-blocks-animators.md#content-spriteSheets).

Arguments (`args`):

```ts
{ sheet: SpriteSheet }
```

Types: [`SpriteSheet`](types-s-v.md#type-sprite-sheet).

<a id="op-setStartScenes"></a>
## setStartScenes

Writes: [`content.startScenes`](content-blocks-behavior-groups.md#content-startScenes).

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

<a id="op-setTags"></a>
## setTags

Writes: [`content.tags`](content-blocks-behavior-groups.md#content-tags).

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

Writes: [`content.timelines`](content-blocks-behavior-groups.md#content-timelines).

Arguments (`args`):

```ts
{ timeline: TimelineAsset }
```

Types: [`TimelineAsset`](types-s-v.md#type-timeline-asset).

<a id="op-setTransform"></a>
## setTransform

Arguments (`args`):

```ts
interface SetTransformArgs {
  entityId: string;
  transform: PartialTransformArgs;
  /**
   * More objects placed with `entityId` in the same transaction: one
   * revision, one undo — a multi-selection moved together. Distinct, without
   * `entityId`.
   */
  entityIds?: string[];
  /** With `entityIds`: each further object's own partial transform, in the same order (absent: `transform` for each). */
  transforms?: PartialTransformArgs[];
}
```

<a id="op-setUiDocument"></a>
## setUiDocument

Writes: [`content.uiDocuments`](content-blocks-animators.md#content-uiDocuments).

Arguments (`args`):

```ts
{ document: UiDocument }
```

Types: [`UiDocument`](types-s-v.md#type-ui-document).

<a id="op-setUiTheme"></a>
## setUiTheme

Writes: [`content.uiThemes`](content-blocks-behavior-groups.md#content-uiThemes).

Arguments (`args`):

```ts
{ theme: UiTheme }
```

Types: [`UiTheme`](types-s-v.md#type-ui-theme).

<a id="op-setVoxelKit"></a>
## setVoxelKit

Writes: [`content.voxelKits`](content-blocks-animators.md#content-voxelKits).

Arguments (`args`):

```ts
{ kit: VoxelKit }
```

Types: [`VoxelKit`](types-v-w.md#type-voxel-kit).

<a id="op-setVoxelLayer"></a>
## setVoxelLayer

A voxel world op: it rides the same command route and envelope (the editor and MCP send it alike) but changes the voxel world `args.world` (its files under `voxels/<world>/`), not the project: its optional `expectedRevision` is the world's revision (a stale one is refused with `revision_conflict`), and the project's one `undo` / `redo` take it back and apply it again in order with the scene edits. It answers the world's new revision, the changed chunks, the box of cells it can have touched and the derived parts made stale; the connected editor gets the same as a `voxelsChanged` event. A layer of the world's stack renamed, or switched on or off (`layer` its id); a biome layer's table given `biomes` (project biome ids: those it lacks get the next ids, so the biome brush can paint them; refused `biome_not_found` for a biome the project lacks, `layer_wrong_kind` on another kind; no compiled cell changes). A layer switched that holds anything (or the spline layer, over its splines' boxes) compiles its regions again; a name changes no cell. The props row (the stamped objects' overlay, the stack's top row) switched off hides the overlay in the editor only: an export always ships it. The base layer is always on (`invalid_args`); an unknown layer is refused with `layer_not_found`, a switch that changes nothing with `no_change`. One undo step on the project's line.

Arguments (`args`):

```ts
{ world: string; layer: number; on?: boolean; name?: string; biomes?: string[] }
```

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

<a id="op-updateAssets"></a>
## updateAssets

Writes: [`content.assets`](content-blocks-behavior-groups.md#content-assets).

Arguments (`args`):

```ts
/** `updateAssets` args. */
interface UpdateAssetsArgs {
  /** The assets to look at (absent, and no folders either: every asset whose file changed). */
  assetIds?: string[];
  /** Folders of the game folder: the assets whose files are in them, at any depth. */
  folders?: string[];
  /** How the named PNG, JPEG and WebP textures are imported from now on: encoded to KTX2 with this encoding, or `none` (as they are). */
  ktx2?: 'none' | 'color' | 'normal' | 'data';
  /** Whether the named models' images are texture assets from now on. */
  extractTextures?: boolean;
  /** Whether the named models get generated levels of detail from now on. */
  generateLods?: boolean;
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
  /** Tags put on the ones each object has, by name (not with `tags`). */
  addTags?: string[];
  /** Tags taken off the ones each object has, by name (not with `tags`). */
  removeTags?: string[];
  /**
   * More objects that take the same flags and tags, in the same transaction:
   * one revision, one undo — an edit of a multi-selection. Distinct, without
   * `entityId`; not with `name` (one object's own) or `parentId`
   * (`moveEntities` files several).
   */
  entityIds?: string[];
}
```

<a id="op-updatePrefab"></a>
## updatePrefab

Writes: [`content.prefabs`](content-blocks-prefabs.md#content-prefabs).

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
