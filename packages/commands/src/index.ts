/**
 * @thirdlight/commands — public surface: types (mutation envelopes, results, errors,
 * change/inverse data), the pure apply function (the forward/inverse
 * application core of the mutation pipeline), the history model, the
 * bounded content queries, and `ERROR_CODES`.
 *
 * The content ops cover assets, components, declared properties, settings,
 * behavior publication, trust acknowledgment and prefabs (`createPrefab`,
 * `instantiatePrefab`, the `removePrefab` undo change), with
 * `queryAssets`/`queryBehaviors`/`queryPrefabs`. Prepared blobs are identifiers/validated data only: this package never
 * reads files or mutates the workspace.
 *
 * The workspace package is the sole command executor: it runs the full
 * pipeline —
 * project resolution, deduplication, pause check, then `applyMutation`
 * (steps 4–6), then the durability write, publish, and acknowledge.
 *
 * Pure logic: no filesystem, no transport, no UI, no three.js, no Node
 * built-ins (the only allowed edge is
 * `project-model`, used for scene/content re-validation of resulting
 * documents, the ID syntax, and canonical byte comparison).
 *
 * All entry points are total: malformed requests yield structured error
 * results, never thrown exceptions; the input state is never mutated.
 */

// Entry points (the ONLY mutation path into command state — the workspace
// service's runCommand calls `applyMutation` and nothing else; AGENTS.md:
// no duplicate scene mutation paths).
export { admitRequest, applyMutation, createCommandState } from './apply';

// Bounded content queries (read-only), including `queryGameConfig` and the
// `queryEntities` component filter helper.
export {
  contentCounts,
  filterEntitiesByComponent,
  queryAssets,
  queryBehaviors,
  queryGameConfig,
  queryPrefabs,
} from './queries';

// Objects copied by id, read as a paste takes them: what the workspace gives
// the paste of copies that go into another scene, and a client that copies.
export { copiedObjects, pasteBeside, pasteElsewhere } from './copy-values';
export type { CopiedRoot, CopySource } from './copy-values';
export { validatePasteArgs } from './paste-ops';
export { prefabStage, stageScene } from './prefab-stage-edit';

// Error model and constants.
export { ERROR_CODES, MAX_REQUEST_BYTES, MAX_REVISION } from './errors';
export type { CommandErrorCode } from './errors';

// Types (envelopes, results, change/inverse data, history, state, queries).
export type {
  AcknowledgeBehaviorTrustArgs,
  AnimationRoleBindingValue,
  ApplySurfacePresetArgs,
  ApplySurfacePresetChange,
  CommandAssetRecord,
  CommandAssetVersion,
  ContentDocument,
  CopiedObjectsResult,
  EntitiesQueryResult,
  GameConfigQueryResult,
  ModelAnimationRolesValue,
  PublishAssetAnimation,
  SurfacePresetName,
  V3OwnedComponent,
  AcknowledgeBehaviorTrustChange,
  AcknowledgeBehaviorTrustInverse,
  ApplyOutcome,
  AssetSummary,
  BehaviorQueryEntry,
  BehaviorSummary,
  BoxArgs,
  ChangeData,
  ChangedField,
  CommandError,
  CommandState,
  ContentCounts,
  ContentMutationOp,
  CreateEntityArgs,
  CreateEntityChange,
  CreatePrefabArgs,
  CreatePrefabChange,
  UpdatePrefabArgs,
  UpdatePrefabChange,
  UpdatePrefabInverse,
  DeleteEntityArgs,
  DeleteEntityChange,
  DeleteInverse,
  EmptyArgs,
  ErrorClass,
  ForwardChange,
  ForwardOp,
  HistoryDepths,
  HistoryEntry,
  HistoryState,
  InstantiatePrefabArgs,
  InstantiatePrefabChange,
  InstantiatePrefabEntry,
  InverseSpec,
  M1MutationOp,
  ModelArgs,
  MutationArgs,
  MutationFailure,
  MutationOp,
  MutationRequest,
  MutationResult,
  MutationSuccess,
  CommandWarning,
  PreparedBehaviorSourceFact,
  Origin,
  OwnedComponent,
  PartialTransformArgs,
  PrefabMutationOp,
  PrefabQueryEntry,
  PrefabSummary,
  PropertyOverride,
  PublishAssetArgs,
  PublishAssetChange,
  PublishAssetInverse,
  PublishBehaviorArgs,
  PublishBehaviorChange,
  PublishBehaviorInverse,
  QueryResult,
  RemovePrefabChange,
  RemovePrefabInverse,
  RemoveAssetChange,
  RestorePrefabInverse,
  CreateEntitiesArgs,
  DeleteAssetArgs,
  ImportAssetsArgs,
  ImportAssetsChange,
  PreparedAssetUpdate,
  PreparedAssetUpdateItem,
  UpdateAssetsArgs,
  UpdateAssetsChange,
  UpdateAssetsInverse,
  LoadableItemRef,
  LoadingItemChange,
  LoadingValue,
  SetAddressArgs,
  SetLabelsArgs,
  SetLoadingChange,
  SetLoadingInverse,
  ImportResourcesChange,
  CreateFolderArgs,
  FileMove,
  FolderMove,
  MoveItemRef,
  MoveResourcesArgs,
  MoveResourcesChange,
  PreparedMoves,
  DeleteResourcesArgs,
  DeleteResourcesChange,
  KindIds,
  KeptItem,
  PreparedDelete,
  RenameFolderArgs,
  PreparedResourceImport,
  PreparedResourceRecord,
  AdoptedScene,
  PreparedAssetImport,
  PreparedAssetImportItem,
  DeletePrefabArgs,
  RestoreSubtreeChange,
  RestoreSubtreeEntry,
  RestoreSubtreeInverse,
  SceneDocument,
  SetBehaviorPropertiesArgs,
  SetBehaviorPropertiesChange,
  SetBehaviorPropertiesInverse,
  SetComponentArgs,
  SetComponentChange,
  SetComponentInverse,
  SetSettingsArgs,
  SetSettingsChange,
  SetSettingsInverse,
  SetTransformArgs,
  SetTransformChange,
  UpdateEntityChange,
  UpdateEntityArgs,
  EntityHeader,
  EntityHeaderField,
  MoveEntitiesArgs,
  MoveEntitiesChange,
  MoveEntitiesInverse,
  MovedEntity,
  SetTagsArgs,
  SetTagsChange,
  SetCollisionLayersChange,
  SetLightLayersChange,
  SetNetEndpointsChange,
  SetOnlineArgs,
  SetOnlineChange,
  SetOnlineInverse,
  SetPlayersArgs,
  SetPlayersChange,
  SetPlayersInverse,
  SetSaveSchemaChange,
  SetAssetOptionsArgs,
  SetAssetOptionsChange,
  ObjectCopy,
  PastedObject,
  PasteEntitiesArgs,
  PasteEntitiesChange,
  SetMaterialChange,
  SetEnvironmentChange,
  SetTagsInverse,
  SetTransformInverse,
  GraphOwner,
  GraphEditArgs,
  GraphEditChange,
  SetAnimatorChange,
  SetAnimatorInverse,
  GraphEditInverse,
  SetGraphArgs,
  DeleteGraphArgs,
  SetGraphChange,
  SetEffectChange,
  SetKitChange,
  SetVoxelKitChange,
  SetDressingChange,
  SetSpriteSheetChange,
  EditSpriteSheetChange,
  SetBiomeChange,
  SetMaterialProfileChange,
  SetEffectInverse,
  SetScriptLibraryChange,
  SetScriptLibraryInverse,
  SetScriptLibrariesChange,
  SetScriptLibrariesInverse,
  ScriptLibraryStageFact,
  SetUiChange,
  SetUiInverse,
  SetModesChange,
  SetModesInverse,
  SetModesArgs,
  SetBehaviorGroupsChange,
  SetBehaviorGroupsInverse,
  SetBehaviorGroupsArgs,
  SetEventCuesChange,
  SetEventCuesInverse,
  SetEventCuesArgs,
  SetShellChange,
  SetShellInverse,
  SetShellArgs,
  SetTimelineChange,
  SetTimelineInverse,
  SetTimelineArgs,
  DeleteTimelineArgs,
  SetUiDocumentArgs,
  DeleteUiDocumentArgs,
  SetUiThemeArgs,
  DeleteUiThemeArgs,
  DialogueKind,
  SetDialogueChange,
  SetDialogueInverse,
  SetDialogueArgs,
  DeleteDialogueArgs,
  SetSpeakerArgs,
  DeleteSpeakerArgs,
  SetDialogueSettingsArgs,
  SetScriptLibraryArgs,
  DeleteScriptLibraryArgs,
  CommitScriptLibraryStageArgs,
  SetEffectArgs,
  DeleteEffectArgs,
  RenameEffectArgs,
  SetGraphInverse,
  EditBlocksArgs,
  SetBlockTypeChange,
  SetBlockTypeInverse,
  SetBlockTypeArgs,
  DeleteBlockTypeArgs,
  SetCellFieldsChange,
  SetCellFieldsInverse,
  SetCellFieldsArgs,
  SetBlockStampChange,
  SetBlockStampInverse,
  SetBlockStampArgs,
  DeleteBlockStampArgs,
} from './types';
// Block-layer commands and the helpers queries and projections share.
export { voxelKitsOf } from './voxel-kit-ops';
export { dressingsOf } from './dressing-ops';
export { spriteSheetsOf, type EditSpriteSheetArgs } from './sprite-sheet-ops';
export { biomesOf } from './biome-ops';
export { instanceFloatsOf, planInstanceStroke, validatePaintInstancesArgs, type PaintInstancesArgs, type PreparedInstanceStroke } from './instance-stroke-ops';
export { planVertexPaint, validatePaintVerticesArgs, type PaintVerticesArgs, type PreparedVertexPaint, type VertexPaintBlob, type VertexPaintReads } from './vertex-paint-ops';
export { planModelCollider, validateColliderFromModelArgs, type ColliderFromModelArgs, type PreparedModelCollider } from './collider-model-ops';
export { blockStampsOf, blockTypesOf, cellFieldsOf, layerDataOf, withLayerData } from './retired-block-ops';
export { applyFollows, withFollows, type ComponentFollow, type FollowChange } from './follow-ops';
// Graph commands (owner kinds and the shared apply used by undo/redo).
export { GRAPH_OWNER_KINDS, GRAPH_OWNERS, editOwnerGraph, parseBehaviorOwnerId, type GraphOwnerAdapter } from './graph-ops';

// Asset and prefab deletion (the in-use refusal the workspace also raises), bulk creation.
export { contentInUse, type DeletedKind } from './delete-content-ops';
export { MUTATION_OPS_EXPECTED, parseOrigin } from './validate-request';
export { MUTATION_OPS, VOXEL_WORLD_OPS, isVoxelWorldOp, type VoxelWorldOp, STRUCTURE_OPS, isStructureOp, type StructureOp, QUERY_OPS, isQueryOp, type QueryOp } from './mutation-ops';
// A catalog record from import facts (the host rebuilds a lost sidecar's record the way an import makes one).
export { createdAssetRecord } from './content-ops';
export { validatePublishAssetArgs } from './validate-content-args';
export { withLoadingValues } from './loadable-ops';
// The project window's file operations: the ops, and a change the other way (the host moves files by it).
export { FILE_MOVE_OPS, reversedMoves, validateCreateFolderArgs, validateMoveResourcesArgs, validateRenameFolderArgs } from './move-ops';
// Many items deleted at once: the args' check, and the content without a set of records (the host tries which ones can go).
export { validateDeleteResourcesArgs, withoutRecords } from './delete-resources';
export { validateUpdateAssetsArgs } from './update-assets';
// What an object of a linked copy is (its copy, linked prefab, part and the copy's overrides), for readers.
export { describePrefabCopy, type PrefabCopyInfo } from './prefab-copy-info';
// The bone check of a part against its rig (a folder import leaves out each file that fails it).
export { partBonesRefusal } from './part-options';
