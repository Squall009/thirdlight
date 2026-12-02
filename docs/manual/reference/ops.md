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
  /** createEntity only. */
  createdId?: string;
  /** v4 projects: the scene the command edited (absent for scene-index changes). */
  sceneId?: string;
  change: ChangeData;
  /** undo/redo only: the requestId of the original forward command. */
  appliedOf?: string;
  /** undo/redo only: the origin of that original command (or null). */
  originOfApplied?: Origin | null;
  history: HistoryDepths;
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
| [`acknowledgeBehaviorTrust`](ops-detail-a-u.md#op-acknowledgeBehaviorTrust) | AcknowledgeBehaviorTrustArgs | `behaviorTrust` |
| [`applyPrefabOverrides`](ops-detail-a-u.md#op-applyPrefabOverrides) | PrefabOverrideTargetArgs | `prefabs` |
| [`applySurfacePreset`](ops-detail-a-u.md#op-applySurfacePreset) | ApplySurfacePresetArgs |  |
| [`colliderFromModel`](ops-detail-a-u.md#op-colliderFromModel) | ColliderFromModelArgs |  |
| [`commitScriptLibraryStage`](ops-detail-a-u.md#op-commitScriptLibraryStage) | { stageId: string } |  |
| [`createEntities`](ops-detail-a-u.md#op-createEntities) | { entities: (CreateEntityArgs & { ref?: string })[] } |  |
| [`createEntity`](ops-detail-a-u.md#op-createEntity) | CreateEntityArgs |  |
| [`createFolder`](ops-detail-a-u.md#op-createFolder) | CreateFolderArgs |  |
| [`createPrefab`](ops-detail-a-u.md#op-createPrefab) | CreatePrefabArgs | `prefabs` |
| [`createPrefabVariant`](ops-detail-a-u.md#op-createPrefabVariant) | CreatePrefabVariantArgs | `prefabs` |
| [`createScene`](ops-detail-a-u.md#op-createScene) | SceneIndexArgs | `scenes` |
| [`createVoxelWorld`](ops-detail-a-u.md#op-createVoxelWorld) | { world: string; start?: { kind: 'empty' } \| { kind: 'flat'; height: number; material: number; min: [number, number]; ma |  |
| [`deleteAnimator`](ops-detail-a-u.md#op-deleteAnimator) | { controllerId: string } | `animators` |
| [`deleteAsset`](ops-detail-a-u.md#op-deleteAsset) | { assetId: string } | `assets` |
| [`deleteBehavior`](ops-detail-a-u.md#op-deleteBehavior) | { behaviorId: string } | `behaviors` |
| [`deleteBlockStamp`](ops-detail-a-u.md#op-deleteBlockStamp) | { stampId: string } |  |
| [`deleteBlockType`](ops-detail-a-u.md#op-deleteBlockType) | { blockId: string } |  |
| [`deleteDialogue`](ops-detail-a-u.md#op-deleteDialogue) | { dialogueId: string } | `dialogues` |
| [`deleteDressing`](ops-detail-a-u.md#op-deleteDressing) | { dressingId: string } | `dressings` |
| [`deleteEffect`](ops-detail-a-u.md#op-deleteEffect) | { effectId: string } | `effects` |
| [`deleteEntity`](ops-detail-a-u.md#op-deleteEntity) | DeleteEntityArgs |  |
| [`deleteGraph`](ops-detail-a-u.md#op-deleteGraph) | { graphId: string } | `graphs` |
| [`deleteKit`](ops-detail-a-u.md#op-deleteKit) | { kitId: string } |  |
| [`deleteMaterial`](ops-detail-a-u.md#op-deleteMaterial) | { materialId: string } | `materials` |
| [`deleteMaterialProfile`](ops-detail-a-u.md#op-deleteMaterialProfile) | { profileId: string } | `materialProfiles` |
| [`deletePrefab`](ops-detail-a-u.md#op-deletePrefab) | { prefabId: string } | `prefabs` |
| [`deleteScene`](ops-detail-a-u.md#op-deleteScene) | SceneIndexArgs | `scenes` |
| [`deleteScriptLibrary`](ops-detail-a-u.md#op-deleteScriptLibrary) | { libraryId: string } | `scriptLibraries` |
| [`deleteSpeaker`](ops-detail-a-u.md#op-deleteSpeaker) | { speakerId: string } | `speakers` |
| [`deleteTimeline`](ops-detail-a-u.md#op-deleteTimeline) | { timelineId: string } | `timelines` |
| [`deleteUiDocument`](ops-detail-a-u.md#op-deleteUiDocument) | { uiDocumentId: string } | `uiDocuments` |
| [`deleteUiTheme`](ops-detail-a-u.md#op-deleteUiTheme) | { uiThemeId: string } | `uiThemes` |
| [`deleteVoxelKit`](ops-detail-a-u.md#op-deleteVoxelKit) | { voxelKitId: string } | `voxelKits` |
| [`deleteVoxelWorld`](ops-detail-a-u.md#op-deleteVoxelWorld) | { world: string } |  |
| [`editBlocks`](ops-detail-a-u.md#op-editBlocks) | { entityId: string; edits: unknown[] } |  |
| [`editTerrain`](ops-detail-a-u.md#op-editTerrain) | { entityId: string } |  |
| [`editVoxels`](ops-detail-a-u.md#op-editVoxels) | { world: string; command: VoxelEditCommand } |  |
| [`graphEdit`](ops-detail-a-u.md#op-graphEdit) | { owner: { kind: string; id: string }; ops: GraphOp[] } | `effects`, `dialogues`, `graphs` |
| [`importAssets`](ops-detail-a-u.md#op-importAssets) | ImportAssetsArgs | `assets` |
| [`importHeightmap`](ops-detail-a-u.md#op-importHeightmap) | { world: string } & HeightmapArgs |  |
| [`importResources`](ops-detail-a-u.md#op-importResources) | ImportResourcesArgs |  |
| [`instantiatePrefab`](ops-detail-a-u.md#op-instantiatePrefab) | InstantiatePrefabArgs | `prefabs` |
| [`moveEntities`](ops-detail-a-u.md#op-moveEntities) | MoveEntitiesArgs |  |
| [`moveResources`](ops-detail-a-u.md#op-moveResources) | MoveResourcesArgs |  |
| [`paintInstances`](ops-detail-a-u.md#op-paintInstances) | PaintInstancesArgs |  |
| [`paintVertices`](ops-detail-a-u.md#op-paintVertices) | PaintVerticesArgs |  |
| [`pasteEntities`](ops-detail-a-u.md#op-pasteEntities) | PasteEntitiesArgs |  |
| [`plantsAdd`](ops-detail-a-u.md#op-plantsAdd) | { world: string; dressing: string; species: number; at: [number, number, number]; yaw: number; scale: number } |  |
| [`plantsErase`](ops-detail-a-u.md#op-plantsErase) | { world: string; plant: string } |  |
| [`plantsMove`](ops-detail-a-u.md#op-plantsMove) | { world: string; plant: string; at: [number, number, number]; yaw: number; scale: number } |  |
| [`plantsRestore`](ops-detail-a-u.md#op-plantsRestore) | { world: string; plant: string } |  |
| [`publishAsset`](ops-detail-a-u.md#op-publishAsset) | PublishAssetArgs | `assets` |
| [`publishBehavior`](ops-detail-a-u.md#op-publishBehavior) | PublishBehaviorArgs | `behaviors` |
| [`redo`](ops-detail-a-u.md#op-redo) | EmptyArgs |  |
| [`regenerateStructures`](ops-detail-a-u.md#op-regenerateStructures) | Record<string, never> |  |
| [`renameEffect`](ops-detail-a-u.md#op-renameEffect) | { effectId: string; name: string } | `effects` |
| [`renameFolder`](ops-detail-a-u.md#op-renameFolder) | RenameFolderArgs |  |
| [`renameScene`](ops-detail-a-u.md#op-renameScene) | SceneIndexArgs | `scenes` |
| [`renameVoxelWorld`](ops-detail-a-u.md#op-renameVoxelWorld) | { world: string; to: string } |  |
| [`revertPrefabOverrides`](ops-detail-a-u.md#op-revertPrefabOverrides) | PrefabOverrideTargetArgs |  |
| [`revokeBehaviorTrust`](ops-detail-a-u.md#op-revokeBehaviorTrust) | { sourceDigest: string } | `behaviorTrust` |
| [`setAddress`](ops-detail-a-u.md#op-setAddress) | SetAddressArgs | `loadable`, `assets` |
| [`setAnimator`](ops-detail-a-u.md#op-setAnimator) | { controller: AnimatorController } | `animators` |
| [`setAssetOptions`](ops-detail-a-u.md#op-setAssetOptions) | SetAssetOptionsArgs | `assets` |
| [`setBehaviorGroups`](ops-detail-a-u.md#op-setBehaviorGroups) | { groups: string[] } | `behaviorGroups` |
| [`setBehaviorProperties`](ops-detail-a-u.md#op-setBehaviorProperties) | SetBehaviorPropertiesArgs |  |
| [`setBlockStamp`](ops-detail-a-u.md#op-setBlockStamp) | { stamp: RetiredObject } |  |
| [`setBlockType`](ops-detail-a-u.md#op-setBlockType) | { block: RetiredObject } |  |
| [`setCellFields`](ops-detail-a-u.md#op-setCellFields) | { fields: RetiredObject[] } |  |
| [`setCollisionLayers`](ops-detail-a-u.md#op-setCollisionLayers) | { layers: string[] } | `collisionLayers` |
| [`setComponent`](ops-detail-a-u.md#op-setComponent) | SetComponentArgs |  |
| [`setDialogue`](ops-detail-a-u.md#op-setDialogue) | { dialogue: { dialogueId: string; name: string; graph?: GraphData } } | `dialogues` |
| [`setDialogueSettings`](ops-detail-a-u.md#op-setDialogueSettings) | { settings: DialogueSettings \| null } | `dialogueSettings` |
| [`setDressing`](ops-detail-a-u.md#op-setDressing) | { dressing: DressingDef } | `dressings` |
| [`setEffect`](ops-detail-a-u.md#op-setEffect) | { effect: EffectDef } | `effects` |
| [`setEnvironment`](ops-detail-a-u.md#op-setEnvironment) | { environment: EnvironmentConfig \| SceneEnvironment; sceneId?: string } | `environment` |
| [`setEventCues`](ops-detail-a-u.md#op-setEventCues) | { cues: EventCue[] } | `eventCues` |
| [`setGraph`](ops-detail-a-u.md#op-setGraph) | { graph: GraphDocument } | `graphs` |
| [`setInput`](ops-detail-a-u.md#op-setInput) | { input: InputConfig \| null } | `input` |
| [`setKit`](ops-detail-a-u.md#op-setKit) | { kit: RetiredObject } |  |
| [`setLabels`](ops-detail-a-u.md#op-setLabels) | SetLabelsArgs | `loadable`, `assets` |
| [`setLighting`](ops-detail-a-u.md#op-setLighting) | { sceneId: string; lighting: LightingBake \| null } | `lighting` |
| [`setLightLayers`](ops-detail-a-u.md#op-setLightLayers) | { layers: string[] } | `lightLayers` |
| [`setMaterial`](ops-detail-a-u.md#op-setMaterial) | { material: MaterialDef } | `materials` |
| [`setMaterialProfile`](ops-detail-a-u.md#op-setMaterialProfile) | { profile: MaterialProfile } | `materialProfiles` |
| [`setModes`](ops-detail-a-u.md#op-setModes) | { modes: GameMode[] } | `modes` |
| [`setSaveSchema`](ops-detail-a-u.md#op-setSaveSchema) | { schema: SaveSchema \| null } | `saveSchema` |
| [`setScenePlane`](ops-detail-a-u.md#op-setScenePlane) | { sceneId: string; plane: PlaneLock \| null } |  |
| [`setScriptLibrary`](ops-detail-a-u.md#op-setScriptLibrary) | ScriptLibraryPatch | `scriptLibraries` |
| [`setSettings`](ops-detail-a-u.md#op-setSettings) | SetSettingsArgs | `settings` |
| [`setShell`](ops-detail-a-u.md#op-setShell) | { shell: GameShell \| null } | `shell` |
| [`setSpeaker`](ops-detail-a-u.md#op-setSpeaker) | { speaker: DialogueSpeaker } | `speakers` |
| [`setStartScenes`](ops-detail-a-u.md#op-setStartScenes) | SceneIndexArgs | `startScenes` |
| [`setTags`](ops-detail-a-u.md#op-setTags) | SetTagsArgs | `tags` |
| [`setTimeline`](ops-detail-a-u.md#op-setTimeline) | { timeline: TimelineAsset } | `timelines` |
| [`setTransform`](ops-detail-a-u.md#op-setTransform) | SetTransformArgs |  |
| [`setUiDocument`](ops-detail-a-u.md#op-setUiDocument) | { document: UiDocument } | `uiDocuments` |
| [`setUiTheme`](ops-detail-a-u.md#op-setUiTheme) | { theme: UiTheme } | `uiThemes` |
| [`setVoxelKit`](ops-detail-a-u.md#op-setVoxelKit) | { kit: VoxelKit } | `voxelKits` |
| [`undo`](ops-detail-a-u.md#op-undo) | EmptyArgs |  |
| [`unpackPrefab`](ops-detail-a-u.md#op-unpackPrefab) | UnpackPrefabArgs |  |
| [`updateEntity`](ops-detail-u-w.md#op-updateEntity) | UpdateEntityArgs |  |
| [`updatePrefab`](ops-detail-u-w.md#op-updatePrefab) | UpdatePrefabArgs | `prefabs` |
| [`writeKitTestScene`](ops-detail-u-w.md#op-writeKitTestScene) | { world: string; origin: [number, number, number]; material: number } |  |
