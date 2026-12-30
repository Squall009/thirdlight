/**
 * The op names: which mutation ops exist, which are forward (make history
 * entries), grouped by the format generation that brought them, and the
 * query ops. Plain lists
 * with no other imports, so the wire layer (protocol) and MCP read the very
 * list the validator checks against. Kept apart from the wire types so adding
 * an op does not grow that file.
 */
/** The five entity/history mutation ops. Queries are workspace-served. */
export const M1_MUTATION_OPS = ['createEntity', 'setTransform', 'deleteEntity', 'undo', 'redo'] as const;
export type M1MutationOp = (typeof M1_MUTATION_OPS)[number];

/**
 * The non-prefab content/property mutation ops. Prefab ops (`createPrefab`,
 * `instantiatePrefab`) are listed separately.
 */
export const CONTENT_MUTATION_OPS = ['publishAsset', 'publishBehavior', 'setBehaviorProperties', 'setComponent', 'setSettings', 'acknowledgeBehaviorTrust'] as const;
export type ContentMutationOp = (typeof CONTENT_MUTATION_OPS)[number];

/**
 * The prefab mutation ops.
 * `createPrefab` captures an immutable definition; `instantiatePrefab`
 * materializes independent copies in ONE transaction.
 */
export const PREFAB_MUTATION_OPS = [
  'createPrefab',
  'instantiatePrefab',
  // Linked copies: their overrides reverted or applied to the prefab, a copy unpacked, a variant of a prefab.
  'revertPrefabOverrides',
  'applyPrefabOverrides',
  'unpackPrefab',
  'createPrefabVariant',
] as const;
export type PrefabMutationOp = (typeof PREFAB_MUTATION_OPS)[number];

/**
 * The v3 presentation mutation ops:
 * `applySurfacePreset` copies a preset row.
 */
export const V3_MUTATION_OPS = [
  'applySurfacePreset',
  'updateEntity',
  // hierarchy + tags:
  'moveEntities',
  'setTags',
  'setAssetOptions',
  'pasteEntities',
  'setMaterial',
  'deleteMaterial',
  'setEnvironment',
  'setScenePlane',
  'setLighting',
  'setAnimator',
  'deleteAnimator',
  'setInput',
  'setCollisionLayers',
  'setLightLayers',
  'setNetEndpoints',
  'setSaveSchema',
  'createScene',
  'renameScene',
  'deleteScene',
  'setStartScenes',
  // graphs
  'setGraph',
  'deleteGraph',
  'graphEdit',
  // Visual effects
  'setEffect',
  'deleteEffect',
  'renameEffect',
  // Shared script libraries
  'setScriptLibrary',
  'deleteScriptLibrary',
  // Block layers
  'editBlocks',
  'setBlockType',
  'deleteBlockType',
  'setCellFields',
  'setBlockStamp',
  'deleteBlockStamp',
  // Kits
  'setKit',
  'deleteKit',
  // Voxel kits
  'setVoxelKit',
  'deleteVoxelKit',
  // Dressings
  'setDressing',
  'deleteDressing',
  // Sprite sheets
  'setSpriteSheet',
  'editSpriteSheet',
  'deleteSpriteSheet',
  // Biomes
  'setBiome',
  'deleteBiome',
  // Physical profiles
  'setMaterialProfile',
  'deleteMaterialProfile',
  // Project UI documents and themes
  'setUiDocument',
  'deleteUiDocument',
  'setUiTheme',
  'deleteUiTheme',
  'setDialogue',
  'deleteDialogue',
  'setSpeaker',
  'deleteSpeaker',
  'setDialogueSettings',
  // Game modes and behavior groups
  'setModes',
  'setBehaviorGroups',
  // The event → cue table
  'setEventCues',
  // The game shell
  'setShell',
  // The players the game is for
  'setPlayers',
  // How the game is played online
  'setOnline',
  // timelines
  'setTimeline',
  'deleteTimeline',
  // Asset and prefab deletion
  'deleteAsset',
  'deletePrefab',
  // A prefab's contents replaced from an object
  'updatePrefab',
  // A folder's files as assets
  'importAssets',
  'updateAssets',
  // Resource and scene files the file check found
  'importResources',
  // Bulk creation
  'createEntities',
  // Staged library edits (several patches, one commit)
  'commitScriptLibraryStage',
  // Labels and addresses (what scripts load by name)
  'setLabels',
  'setAddress',
  // The project window's file operations
  'moveResources',
  'renameFolder',
  'createFolder',
  // Many assets, resources and folders deleted at once
  'deleteResources',
  // The instance brush (one stroke)
  'paintInstances',
  // The vertex paint brush (one stroke)
  'paintVertices',
  'colliderFromModel',
  // A terrain edit (one stroke, import or conversion)
  'editTerrain',
  // Script deletion and trust withdrawal
  'deleteBehavior',
  'revokeBehaviorTrust',
] as const;
export type V3MutationOp = (typeof V3_MUTATION_OPS)[number];

/** Every implemented mutation op. */
export type MutationOp = M1MutationOp | ContentMutationOp | PrefabMutationOp | V3MutationOp;

/** Every mutation op a request may name (the one list: records, the host, the wire and MCP check against it). */
export const MUTATION_OPS: readonly MutationOp[] = [...M1_MUTATION_OPS, ...CONTENT_MUTATION_OPS, ...PREFAB_MUTATION_OPS, ...V3_MUTATION_OPS];

/**
 * The commands that take files in (a folder's, or assets' files imported
 * again): the backend reads, converts and encodes the files first, minutes
 * for thousands of pictures, and runs the command once that is done. The
 * same request sent again meanwhile waits for the same work.
 */
export const FILE_WORK_OPS = ['importAssets', 'updateAssets'] as const satisfies readonly MutationOp[];

export function isFileWorkOp(op: unknown): op is (typeof FILE_WORK_OPS)[number] {
  return typeof op === 'string' && (FILE_WORK_OPS as readonly string[]).includes(op);
}

/**
 * The voxel world ops: a new world made, one stroke edit, the engine's kit test scene
 * written into a box, a layer added to a world's stack, or a column stroke on a layer's grid. They ride the command route and envelope like every op (so the
 * editor and MCP send them the same way), but a voxel world keeps its own
 * revision and undo records beside its files, so the workspace's voxel worlds
 * apply them, not the project pipeline: they are not in MUTATION_OPS. They
 * are taken back and applied again by the project's one `undo` / `redo`,
 * which follows every edit, scene or voxel, in the order it was made.
 */
export const VOXEL_WORLD_OPS = ['createVoxelWorld', 'deleteVoxelWorld', 'renameVoxelWorld', 'importHeightmap', 'importBiomeMap', 'importCity', 'importVoxels', 'editVoxels', 'rewriteSplines', 'writeKitTestScene', 'plantsErase', 'plantsMove', 'plantsAdd', 'plantsRestore', 'addVoxelLayer', 'setVoxelLayer', 'moveVoxelLayer', 'deleteVoxelLayer', 'setMaterialGroups', 'editLayer'] as const;
export type VoxelWorldOp = (typeof VOXEL_WORLD_OPS)[number];

export function isVoxelWorldOp(op: unknown): op is VoxelWorldOp {
  return typeof op === 'string' && (VOXEL_WORLD_OPS as readonly string[]).includes(op);
}

/**
 * The structure ops: project commands the backend composes for structures
 * (regenerate all: every structure an older generator wrote gets the
 * generator's version, and its voxels are written again by it), the scene
 * edit and the voxel writes one undo step. Not in MUTATION_OPS: the backend
 * builds the project command they run (a `setComponent`).
 */
export const STRUCTURE_OPS = ['regenerateStructures'] as const;
export type StructureOp = (typeof STRUCTURE_OPS)[number];

export function isStructureOp(op: unknown): op is StructureOp {
  return typeof op === 'string' && (STRUCTURE_OPS as readonly string[]).includes(op);
}

/**
 * The query ops: reads of the last acknowledged state, served by the
 * workspace on the same command route (never a mutation, no history). The one
 * list: the wire's envelope check, the workspace's query envelope and its
 * dispatch read it.
 */
export const QUERY_OPS = [
  'queryProject',
  'queryEntity',
  'queryEntities',
  // The bounded content queries.
  'queryAssets',
  'queryPrefabs',
  'queryBehaviors',
  // The game config (the pure function is `commands`' `queryGameConfig`).
  'queryGameConfig',
  // The project index: what the project holds and what references what.
  'queryIndex',
  // Voxel worlds: the project's worlds, cells and surfaces at points, top heights, large plants by tile (served by the backend beside its worlds).
  'queryVoxels',
] as const;
export type QueryOp = (typeof QUERY_OPS)[number];

export function isQueryOp(op: unknown): op is QueryOp {
  return typeof op === 'string' && (QUERY_OPS as readonly string[]).includes(op);
}

/**
 * The forward ops that create history entries (undo/redo never do).
 * Every content/prefab mutation op is forward; its inverse is recorded in the
 * entry.
 */
export type ForwardOp =
  | 'createEntity'
  | 'setTransform'
  | 'deleteEntity'
  | ContentMutationOp
  | PrefabMutationOp
  | V3MutationOp;
