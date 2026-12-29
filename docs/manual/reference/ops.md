# Command ops

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

Every edit of a project is a command (the one mutation path; the editor and MCP send the same ops). A request names its `op`, the project, the revision it expects and its `args`; the backend validates it strictly (an unknown field is refused) and answers with the new revision and the change, or an error naming the field.

<a id="op-request"></a>
## The request

```ts
/**
 * The mutation request envelope. This type documents the wire
 * shape; `applyMutation` accepts `unknown` and validates strictly.
 */
interface MutationRequest {
  op: MutationOp;
  projectId: string;
  expectedRevision: number;
  /** `req-` + 32 lowercase hex chars (client-generated CSPRNG). */
  requestId: string;
  origin?: Origin;
  args: MutationArgs;
}
```

Results:

```ts
/** Mutation success; canonical key order in emitted payloads. */
interface MutationSuccess {
  ok: true;
  // Content ops use the same success payload.
  op: MutationOp;
  projectId: string;
  requestId: string;
  /** expectedRevision + 1 (every successful mutation advances by exactly 1). */
  revision: number;
  /** Always `false` from the pure layer; workspace replays set `true`. */
  duplicated: false;
  /** The object a create or a paste made (its first). */
  createdId?: string;
  /** pasteEntities: each copied object's copy (what is under one comes with it and is not named), in the order the objects have in the scene. */
  copies?: ObjectCopy[];
  /** v4 projects: the scene the command edited (absent for scene-index changes). */
  sceneId?: string;
  change: ChangeData;
  /** undo/redo only: the requestId of the original forward command. */
  appliedOf?: string;
  /** undo/redo only: the origin of that original command (or null). */
  originOfApplied?: Origin | null;
  history: HistoryDepths;
  /** What the command did otherwise than written, though it was applied (e.g. an opening's prop it named, dropped). */
  warnings?: readonly CommandWarning[];
}

/**
 * Mutation failure. `op`/`projectId`/`requestId` are echoed only
 * when parseable (strings; `op` capped at 32 chars, `requestId` at 64).
 */
interface MutationFailure {
  ok: false;
  op?: string;
  projectId?: string;
  requestId?: string;
  error: CommandError;
}
```

<a id="op-index"></a>
## Every op

| Op | Arguments | Writes |
|---|---|---|
| [`acknowledgeBehaviorTrust`](ops-detail-a-r.md#op-acknowledgeBehaviorTrust) | AcknowledgeBehaviorTrustArgs | `behaviorTrust` |
| [`addVoxelLayer`](ops-detail-a-r.md#op-addVoxelLayer) | { world: string; kind: 'sculpt' \| 'height' \| 'paint' \| 'biome'; name?: string; below?: number } |  |
| [`applyPrefabOverrides`](ops-detail-a-r.md#op-applyPrefabOverrides) | PrefabOverrideTargetArgs | `prefabs` |
| [`applySurfacePreset`](ops-detail-a-r.md#op-applySurfacePreset) | ApplySurfacePresetArgs |  |
| [`colliderFromModel`](ops-detail-a-r.md#op-colliderFromModel) | ColliderFromModelArgs |  |
| [`commitScriptLibraryStage`](ops-detail-a-r.md#op-commitScriptLibraryStage) | { stageId: string } |  |
| [`createEntities`](ops-detail-a-r.md#op-createEntities) | { entities: (CreateEntityArgs & { ref?: string })[] } |  |
| [`createEntity`](ops-detail-a-r.md#op-createEntity) | CreateEntityArgs |  |
| [`createFolder`](ops-detail-a-r.md#op-createFolder) | CreateFolderArgs |  |
| [`createPrefab`](ops-detail-a-r.md#op-createPrefab) | CreatePrefabArgs | `prefabs` |
| [`createPrefabVariant`](ops-detail-a-r.md#op-createPrefabVariant) | CreatePrefabVariantArgs | `prefabs` |
| [`createScene`](ops-detail-a-r.md#op-createScene) | SceneIndexArgs | `scenes` |
| [`createVoxelWorld`](ops-detail-a-r.md#op-createVoxelWorld) | { world: string; start?: { kind: 'empty' } \| { kind: 'flat'; height: number; material: number; min: [number, number]; ma |  |
| [`deleteAnimator`](ops-detail-a-r.md#op-deleteAnimator) | { controllerId: string } | `animators` |
| [`deleteAsset`](ops-detail-a-r.md#op-deleteAsset) | { assetId: string } | `assets` |
| [`deleteBehavior`](ops-detail-a-r.md#op-deleteBehavior) | { behaviorId: string } | `behaviors` |
| [`deleteBiome`](ops-detail-a-r.md#op-deleteBiome) | { biomeId: string } | `biomes` |
| [`deleteBlockStamp`](ops-detail-a-r.md#op-deleteBlockStamp) | { stampId: string } |  |
| [`deleteBlockType`](ops-detail-a-r.md#op-deleteBlockType) | { blockId: string } |  |
| [`deleteDialogue`](ops-detail-a-r.md#op-deleteDialogue) | { dialogueId: string } | `dialogues` |
| [`deleteDressing`](ops-detail-a-r.md#op-deleteDressing) | { dressingId: string } | `dressings` |
| [`deleteEffect`](ops-detail-a-r.md#op-deleteEffect) | { effectId: string } | `effects` |
| [`deleteEntity`](ops-detail-a-r.md#op-deleteEntity) | DeleteEntityArgs |  |
| [`deleteGraph`](ops-detail-a-r.md#op-deleteGraph) | { graphId: string } | `graphs` |
| [`deleteKit`](ops-detail-a-r.md#op-deleteKit) | { kitId: string } |  |
| [`deleteMaterial`](ops-detail-a-r.md#op-deleteMaterial) | { materialId: string } | `materials` |
| [`deleteMaterialProfile`](ops-detail-a-r.md#op-deleteMaterialProfile) | { profileId: string } | `materialProfiles` |
| [`deletePrefab`](ops-detail-a-r.md#op-deletePrefab) | { prefabId: string } | `prefabs` |
| [`deleteResources`](ops-detail-a-r.md#op-deleteResources) | DeleteResourcesArgs | `assets` |
| [`deleteScene`](ops-detail-a-r.md#op-deleteScene) | SceneIndexArgs | `scenes` |
| [`deleteScriptLibrary`](ops-detail-a-r.md#op-deleteScriptLibrary) | { libraryId: string } | `scriptLibraries` |
| [`deleteSpeaker`](ops-detail-a-r.md#op-deleteSpeaker) | { speakerId: string } | `speakers` |
| [`deleteSpriteSheet`](ops-detail-a-r.md#op-deleteSpriteSheet) | { sheetId: string } | `spriteSheets` |
| [`deleteTimeline`](ops-detail-a-r.md#op-deleteTimeline) | { timelineId: string } | `timelines` |
| [`deleteUiDocument`](ops-detail-a-r.md#op-deleteUiDocument) | { uiDocumentId: string } | `uiDocuments` |
| [`deleteUiTheme`](ops-detail-a-r.md#op-deleteUiTheme) | { uiThemeId: string } | `uiThemes` |
| [`deleteVoxelKit`](ops-detail-a-r.md#op-deleteVoxelKit) | { voxelKitId: string } | `voxelKits` |
| [`deleteVoxelLayer`](ops-detail-a-r.md#op-deleteVoxelLayer) | { world: string; layer: number } |  |
| [`deleteVoxelWorld`](ops-detail-a-r.md#op-deleteVoxelWorld) | { world: string } |  |
| [`editBlocks`](ops-detail-a-r.md#op-editBlocks) | { entityId: string; edits: unknown[] } |  |
| [`editLayer`](ops-detail-a-r.md#op-editLayer) | { world: string; command: { v: 1; world: string; layer: number; op: 'raise' \| 'lower' \| 'smooth' \| 'flatten' \| 'paint' \| |  |
| [`editSpriteSheet`](ops-detail-a-r.md#op-editSpriteSheet) | EditSpriteSheetArgs | `spriteSheets` |
| [`editTerrain`](ops-detail-a-r.md#op-editTerrain) | { entityId: string } |  |
| [`editVoxels`](ops-detail-a-r.md#op-editVoxels) | { world: string; command: VoxelEditCommand } |  |
| [`graphEdit`](ops-detail-a-r.md#op-graphEdit) | { owner: { kind: string; id: string }; ops: GraphOp[] } | `effects`, `dialogues`, `graphs` |
| [`importAssets`](ops-detail-a-r.md#op-importAssets) | ImportAssetsArgs | `assets` |
| [`importBiomeMap`](ops-detail-a-r.md#op-importBiomeMap) | { world: string; layer?: number } & BiomeMapArgs |  |
| [`importCity`](ops-detail-a-r.md#op-importCity) | { world: string; folder: string; layer?: number; origin?: [number, number]; materials?: Record<string, number>; under?: |  |
| [`importHeightmap`](ops-detail-a-r.md#op-importHeightmap) | { world: string; layer?: number } & HeightmapArgs |  |
| [`importResources`](ops-detail-a-r.md#op-importResources) | ImportResourcesArgs |  |
| [`instantiatePrefab`](ops-detail-a-r.md#op-instantiatePrefab) | InstantiatePrefabArgs | `prefabs` |
| [`moveEntities`](ops-detail-a-r.md#op-moveEntities) | MoveEntitiesArgs |  |
| [`moveResources`](ops-detail-a-r.md#op-moveResources) | MoveResourcesArgs |  |
| [`moveVoxelLayer`](ops-detail-a-r.md#op-moveVoxelLayer) | { world: string; layer: number; below?: number } |  |
| [`paintInstances`](ops-detail-a-r.md#op-paintInstances) | PaintInstancesArgs |  |
| [`paintVertices`](ops-detail-a-r.md#op-paintVertices) | PaintVerticesArgs |  |
| [`pasteEntities`](ops-detail-a-r.md#op-pasteEntities) | PasteEntitiesArgs |  |
| [`plantsAdd`](ops-detail-a-r.md#op-plantsAdd) | { world: string; dressing: string; species: number; at: [number, number, number]; yaw: number; scale: number } \| { world |  |
| [`plantsErase`](ops-detail-a-r.md#op-plantsErase) | { world: string; plant: string } \| { world: string; at: [number, number, number]; radius: number } |  |
| [`plantsMove`](ops-detail-a-r.md#op-plantsMove) | { world: string; plant: string; at: [number, number, number]; yaw: number; scale: number } |  |
| [`plantsRestore`](ops-detail-a-r.md#op-plantsRestore) | { world: string; plant: string } |  |
| [`publishAsset`](ops-detail-a-r.md#op-publishAsset) | PublishAssetArgs | `assets` |
| [`publishBehavior`](ops-detail-a-r.md#op-publishBehavior) | PublishBehaviorArgs | `behaviors` |
| [`redo`](ops-detail-a-r.md#op-redo) | EmptyArgs |  |
| [`regenerateStructures`](ops-detail-a-r.md#op-regenerateStructures) | Record<string, never> |  |
| [`renameEffect`](ops-detail-a-r.md#op-renameEffect) | { effectId: string; name: string } | `effects` |
| [`renameFolder`](ops-detail-a-r.md#op-renameFolder) | RenameFolderArgs |  |
| [`renameScene`](ops-detail-r-w.md#op-renameScene) | SceneIndexArgs | `scenes` |
| [`renameVoxelWorld`](ops-detail-r-w.md#op-renameVoxelWorld) | { world: string; to: string } |  |
| [`revertPrefabOverrides`](ops-detail-r-w.md#op-revertPrefabOverrides) | PrefabOverrideTargetArgs |  |
| [`revokeBehaviorTrust`](ops-detail-r-w.md#op-revokeBehaviorTrust) | { sourceDigest: string } | `behaviorTrust` |
| [`rewriteSplines`](ops-detail-r-w.md#op-rewriteSplines) | { world: string } |  |
| [`setAddress`](ops-detail-r-w.md#op-setAddress) | SetAddressArgs | `loadable`, `assets` |
| [`setAnimator`](ops-detail-r-w.md#op-setAnimator) | { controller: AnimatorController } | `animators` |
| [`setAssetOptions`](ops-detail-r-w.md#op-setAssetOptions) | SetAssetOptionsArgs | `assets` |
| [`setBehaviorGroups`](ops-detail-r-w.md#op-setBehaviorGroups) | { groups: string[] } | `behaviorGroups` |
| [`setBehaviorProperties`](ops-detail-r-w.md#op-setBehaviorProperties) | SetBehaviorPropertiesArgs |  |
| [`setBiome`](ops-detail-r-w.md#op-setBiome) | { biome: BiomeDef } | `biomes` |
| [`setBlockStamp`](ops-detail-r-w.md#op-setBlockStamp) | { stamp: RetiredObject } |  |
| [`setBlockType`](ops-detail-r-w.md#op-setBlockType) | { block: RetiredObject } |  |
| [`setCellFields`](ops-detail-r-w.md#op-setCellFields) | { fields: RetiredObject[] } |  |
| [`setCollisionLayers`](ops-detail-r-w.md#op-setCollisionLayers) | { layers: string[] } | `collisionLayers` |
| [`setComponent`](ops-detail-r-w.md#op-setComponent) | SetComponentArgs |  |
| [`setDialogue`](ops-detail-r-w.md#op-setDialogue) | { dialogue: { dialogueId: string; name: string; graph?: GraphData } } | `dialogues` |
| [`setDialogueSettings`](ops-detail-r-w.md#op-setDialogueSettings) | { settings: DialogueSettings \| null } | `dialogueSettings` |
| [`setDressing`](ops-detail-r-w.md#op-setDressing) | { dressing: DressingDef } | `dressings` |
| [`setEffect`](ops-detail-r-w.md#op-setEffect) | { effect: EffectDef } | `effects` |
| [`setEnvironment`](ops-detail-r-w.md#op-setEnvironment) | { environment: EnvironmentConfig \| SceneEnvironment; sceneId?: string } | `environment` |
| [`setEventCues`](ops-detail-r-w.md#op-setEventCues) | { cues: EventCue[] } | `eventCues` |
| [`setGraph`](ops-detail-r-w.md#op-setGraph) | { graph: GraphDocument } | `graphs` |
| [`setInput`](ops-detail-r-w.md#op-setInput) | { input: InputConfig \| null } | `input` |
| [`setKit`](ops-detail-r-w.md#op-setKit) | { kit: RetiredObject } |  |
| [`setLabels`](ops-detail-r-w.md#op-setLabels) | SetLabelsArgs | `loadable`, `assets` |
| [`setLighting`](ops-detail-r-w.md#op-setLighting) | { sceneId: string; lighting: LightingBake \| null } | `lighting` |
| [`setLightLayers`](ops-detail-r-w.md#op-setLightLayers) | { layers: string[] } | `lightLayers` |
| [`setMaterial`](ops-detail-r-w.md#op-setMaterial) | { material: MaterialDef } | `materials` |
| [`setMaterialProfile`](ops-detail-r-w.md#op-setMaterialProfile) | { profile: MaterialProfile } | `materialProfiles` |
| [`setModes`](ops-detail-r-w.md#op-setModes) | { modes: GameMode[] } | `modes` |
| [`setNetEndpoints`](ops-detail-r-w.md#op-setNetEndpoints) | { endpoints: NetEndpoint[] } | `netEndpoints` |
| [`setOnline`](ops-detail-r-w.md#op-setOnline) | SetOnlineArgs | `online` |
| [`setPlayers`](ops-detail-r-w.md#op-setPlayers) | SetPlayersArgs | `players` |
| [`setSaveSchema`](ops-detail-r-w.md#op-setSaveSchema) | { schema: SaveSchema \| null } | `saveSchema` |
| [`setScenePlane`](ops-detail-r-w.md#op-setScenePlane) | { sceneId: string; plane: PlaneLock \| null } |  |
| [`setScriptLibrary`](ops-detail-r-w.md#op-setScriptLibrary) | ScriptLibraryPatch | `scriptLibraries` |
| [`setSettings`](ops-detail-r-w.md#op-setSettings) | SetSettingsArgs | `settings` |
| [`setShell`](ops-detail-r-w.md#op-setShell) | { shell: GameShell \| null } | `shell` |
| [`setSpeaker`](ops-detail-r-w.md#op-setSpeaker) | { speaker: DialogueSpeaker } | `speakers` |
| [`setSpriteSheet`](ops-detail-r-w.md#op-setSpriteSheet) | { sheet: SpriteSheet } | `spriteSheets` |
| [`setStartScenes`](ops-detail-r-w.md#op-setStartScenes) | SceneIndexArgs | `startScenes` |
| [`setTags`](ops-detail-r-w.md#op-setTags) | SetTagsArgs | `tags` |
| [`setTimeline`](ops-detail-r-w.md#op-setTimeline) | { timeline: TimelineAsset } | `timelines` |
| [`setTransform`](ops-detail-r-w.md#op-setTransform) | SetTransformArgs |  |
| [`setUiDocument`](ops-detail-r-w.md#op-setUiDocument) | { document: UiDocument } | `uiDocuments` |
| [`setUiTheme`](ops-detail-r-w.md#op-setUiTheme) | { theme: UiTheme } | `uiThemes` |
| [`setVoxelKit`](ops-detail-r-w.md#op-setVoxelKit) | { kit: VoxelKit } | `voxelKits` |
| [`setVoxelLayer`](ops-detail-r-w.md#op-setVoxelLayer) | { world: string; layer: number; on?: boolean; name?: string; biomes?: string[] } |  |
| [`undo`](ops-detail-r-w.md#op-undo) | EmptyArgs |  |
| [`unpackPrefab`](ops-detail-r-w.md#op-unpackPrefab) | UnpackPrefabArgs |  |
| [`updateAssets`](ops-detail-r-w.md#op-updateAssets) | UpdateAssetsArgs | `assets` |
| [`updateEntity`](ops-detail-r-w.md#op-updateEntity) | UpdateEntityArgs |  |
| [`updatePrefab`](ops-detail-r-w.md#op-updatePrefab) | UpdatePrefabArgs | `prefabs` |
| [`writeKitTestScene`](ops-detail-r-w.md#op-writeKitTestScene) | { world: string; origin: [number, number, number]; material: number } |  |
