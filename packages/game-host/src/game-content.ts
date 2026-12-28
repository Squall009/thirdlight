/**
 * What a game's simulation is made of, read from a build's runtime content:
 * the runtime snapshot (the authored start with what the manifest and the
 * catalog's facts carry), the physics world's start and the voxel worlds'
 * tables. A page composes its game from it and the headless game server its
 * own, so both run the same game from the same build. Nothing here draws or
 * loads the renderer: its types are read, never its code.
 */
import type { InputConfigLike } from '@thirdlight/input';
import { defaultInputFor, isStampedModelRow, PHYSICS_3D_MODULE_ID, spriteTimings, type GraphicsMenuConfig, type ModelColliderTable, type OnlineConfig, type PlayersConfig, type SaveSchema, type SpriteSheet } from '@thirdlight/project-model';
import {
  audioDurationsFromAssetRows,
  effectParametersOf,
  materialCatalogOf,
  modelBoundsFromAssetRows,
  modesForRuntime,
  physics3DConfigOf,
  resolveSnapshotHierarchy,
  uiDocumentsForRuntime,
  voxelCoverTable,
  withDialogueUiDocument,
  type GameMode,
  type GameplaySettings,
  type PhysicsInitConfig3D,
  type RosterEntry,
  type RuntimeDialogueData,
  type RuntimeEventCue,
  type RuntimeSnapshot,
  type TimelineAsset,
  type UiDocument,
  type UiTheme,
  type VoxelCoverTable,
  type VoxelMaterialSources,
} from '@thirdlight/runtime';
import type { EffectDefLike, EnvironmentLike, LightingBakeLike, MaterialDefLike, MaterialFunctionLike, VoxelKitRecordLike, WindLike } from '@thirdlight/three-adapter';

import { partRigsOf, type RuntimeCatalog, type RuntimeContent } from './runtime-content';
import type { ManifestBufferRow, ManifestContentFileRowLike, ManifestSceneRow, SceneLookLike } from './scene-catalog';
import type { ShellConfigLike } from './shell';

/** The runtime-content manifest as a game reads it (the catalog's blocks already folded in by `openRuntimeContent`). */
export interface GamePageManifest {
  manifestVersion: number;
  type: string;
  projectId: string;
  revision: number;
  snapshotId: string;
  capturedAt: string;
  sceneDigest: string;
  contentDigest: string;
  settingsDigest: string;
  mediaDigest: string;
  settings: GameplaySettings;
  tags?: { bit: number; name: string }[];
  /** Project materials and the environment (bound by the buildId). */
  materials?: MaterialDefLike[];
  /** The material functions graph materials call. */
  materialFunctions?: MaterialFunctionLike[];
  /** The visual effects (particle system graphs). */
  effects?: EffectDefLike[];
  /** The project UI documents and themes (the game host draws them). */
  uiDocuments?: UiDocument[];
  uiThemes?: UiTheme[];
  /** The dialogue runner's data (conversations, speakers, settings). */
  dialogue?: RuntimeDialogueData;
  /** The game modes (the runtime switches them; the first is the start mode). */
  modes?: GameMode[];
  /** The players the game is for (absent: one, on every device). */
  players?: PlayersConfig;
  /** How the game is played online (absent: on one machine only). */
  online?: OnlineConfig;
  environment?: EnvironmentLike & { wind?: WindLike; graphicsMenu?: GraphicsMenuConfig };
  /** The scenes' bakes. */
  lighting?: Record<string, LightingBakeLike>;
  /** The animator controllers. */
  animators?: { controllerId: string }[];
  /** The sprite sheets the game's sprites show. */
  spriteSheets?: SpriteSheet[];
  /** Model rigs (sockets are resolved on them). */
  rigs?: Record<string, unknown>;
  /** The models' `_COL` parts (colliders `{type: 'model'}` are made of them). */
  modelColliders?: ModelColliderTable;
  /** The prefab definitions scripts spawn. */
  prefabs?: { prefabId: string }[];
  /** What scripts may load by address or label (a v4 build; a v5 catalog reads them when asked). */
  loadable?: readonly LoadableEntryLike[];
  /** The block types and cell fields block layers use. */
  blockTypes?: unknown[];
  cellFields?: unknown[];
  /** The input actions. */
  input?: InputConfigLike;
  /** The named collision layers. */
  collisionLayers?: readonly string[];
  saveSchema?: SaveSchema;
  /** The timelines. */
  timelines?: TimelineAsset[];
  /** The event → cue table. */
  eventCues?: RuntimeEventCue[];
  /** The game shell (menus and HUD documents, the scene list). */
  shell?: ShellConfigLike;
  /** Every scene of a v4 project and the instance-set buffers. */
  scenes?: ManifestSceneRow[];
  buffers?: ManifestBufferRow[];
  /** The content files the document lists (materials, UI documents, dialogue and buffers above come from them). */
  contentFiles?: ManifestContentFileRowLike[];
  /** The asset rows the start needs (a v5 catalog; a v4 build lists them all). */
  assets: Array<{ assetId: string; version: number; path: string; kind: string; sourceDigest: string; sourceByteLength: number }>;
  /** The resolved media identity: cue slots and one `modelAnimation` row per entity. */
  media: { cues: Record<string, unknown>; animation: Array<{ entityId: string; assetId: string; version: number; profileDigest: string; roles: Record<string, unknown> }> };
  buildId: string;
}

/** What a script may load by name: an entry of the build's loadable index. */
export interface LoadableEntryLike {
  readonly kind: string;
  readonly id: string;
  readonly address?: string;
  readonly labels?: readonly string[];
}

/** What a build's assets and resources are named for scripts (`ctx.assets.load(key)`). */
export interface LoadableNames {
  /**
   * The ids a key names, sorted: its address first, else an asset or a resource with that id, else every entry
   * carrying that label. Rejects when nothing in this build is named so.
   */
  ids(key: string): Promise<string[]>;
  /** A project resource (a prefab, a material, an effect, an animator, a sprite sheet) by its id. */
  resource(id: string): unknown;
}

/** The names of a build's assets and resources, one rule for a page and a headless game. */
export function loadableNamesOf(manifest: GamePageManifest, catalog: RuntimeCatalog): LoadableNames {
  const resources = new Map<string, unknown>();
  for (const p of manifest.prefabs ?? []) resources.set(p.prefabId, p);
  for (const x of manifest.materials ?? []) resources.set(x.materialId, x);
  for (const x of manifest.materialFunctions ?? []) resources.set((x as { graphId: string }).graphId, x);
  for (const x of manifest.effects ?? []) resources.set((x as { effectId: string }).effectId, x);
  for (const x of manifest.animators ?? []) resources.set(x.controllerId, x);
  for (const x of manifest.spriteSheets ?? []) resources.set(x.sheetId, x);
  return {
    async ids(key) {
      const entries: readonly LoadableEntryLike[] = catalog.version === 4 ? (manifest.loadable ?? []) : await catalog.loadable();
      const addressed = entries.find((e) => e.address === key);
      if (addressed !== undefined) return [addressed.id];
      if ((await catalog.lookup(key)) !== undefined || resources.has(key)) return [key];
      const labelled = [...new Set(entries.filter((e) => e.labels?.includes(key) === true).map((e) => e.id))].sort();
      if (labelled.length === 0) throw new Error(`nothing in this build is named "${key.slice(0, 64)}" (an asset id, an address or a label)`);
      return labelled;
    },
    resource: (id) => resources.get(id),
  };
}

/** The build's voxel materials (those with a voxel part): what the worlds' tables and `ctx.voxels.materialOf` read. */
export function voxelMaterialsOf(manifest: GamePageManifest): VoxelMaterialSources {
  return ((manifest.materials ?? []) as unknown as VoxelMaterialSources).filter((m) => m.voxel !== undefined);
}

/** The build's models whose static objects its voxel worlds hold as prop cells: their asset facts name stamp materials. */
export function voxelStampedModelsOf(facts: readonly Readonly<Record<string, unknown>>[]): string[] {
  return facts.filter((f) => isStampedModelRow(f) && typeof f['assetId'] === 'string').map((f) => f['assetId'] as string);
}

/**
 * What grows on the build's voxel ground: its dressings (the catalog's `dressings` block) and the voxel materials that
 * name them; with the catalog's model facts (`facts`: their stamp materials), where the large species stand in the cells.
 */
export function voxelCoverOf(manifest: GamePageManifest, facts: readonly Readonly<Record<string, unknown>>[] = []): VoxelCoverTable {
  return voxelCoverTable({ ...(manifest as unknown as Parameters<typeof voxelCoverTable>[0]), assets: facts });
}

/** The build's voxel kits (none: every world draws plain voxel edges). */
export function voxelKitsOf(manifest: GamePageManifest): VoxelKitRecordLike[] {
  return (manifest as { voxelKits?: VoxelKitRecordLike[] }).voxelKits ?? [];
}

/** A scene's own wind as the game draws it (its look's, else the project's): what the simulation's waves read while it is active. */
export function sceneWindOf(looks: ReadonlyMap<string, SceneLookLike | null>, manifest: GamePageManifest, sceneId: string): unknown {
  return looks.get(sceneId)?.wind ?? manifest.environment?.wind ?? null;
}

/** The default plane of the first scene the game starts in (null: none, or a build without scene rows). */
export const startPlaneOf = (rows: readonly { start: boolean; plane?: unknown }[] | undefined): unknown => rows?.find((r) => r.start)?.plane ?? null;

/** The actions a game without its own input gets: the side-view set (a 1D move) when it starts on a scene's plane, else the 3D set. */
export const defaultInputOf = (startPlane: unknown): InputConfigLike => defaultInputFor(startPlane !== null) as InputConfigLike;

/** The runtime snapshot: the authored start with what the verified manifest and the catalog's facts carry. */
export function runtimeSnapshotOf(authored: RuntimeSnapshot, content: RuntimeContent<GamePageManifest>, sceneRows: RuntimeSnapshot['scenes'] | null): { snapshot: RuntimeSnapshot; modeRows: ReturnType<typeof modesForRuntime>; uiDocs: ReturnType<typeof withDialogueUiDocument> } {
  const manifest = content.manifest;
  const facts = content.facts;
  const modelBounds = modelBoundsFromAssetRows(facts as readonly { assetId: string; kind?: string; bounds?: unknown }[]);
  const audioDurations = audioDurationsFromAssetRows(facts as readonly { assetId: string; kind?: string; durationMs?: unknown }[]);
  const materialCatalog = materialCatalogOf(manifest.materials as Parameters<typeof materialCatalogOf>[0], facts as Parameters<typeof materialCatalogOf>[1]);
  // The engine's dialogue document joins the project's when the game has conversations.
  const uiDocs = withDialogueUiDocument(manifest.uiDocuments, manifest.dialogue ?? null);
  const uiRows = uiDocumentsForRuntime(uiDocs, manifest.players);
  const modeRows = modesForRuntime(manifest.modes, manifest.input ?? defaultInputOf(startPlaneOf(manifest.scenes)));
  const presetIds = (manifest.environment?.presets ?? []).map((p) => p.presetId);
  const snapshot = resolveSnapshotHierarchy({
    ...authored,
    ...(manifest.animators !== undefined ? { animators: manifest.animators } : {}),
    // How long each picture of the sprite sheets shows (where a picture is cut from its image is the renderer's).
    ...(manifest.spriteSheets !== undefined ? { sprites: spriteTimings(manifest.spriteSheets) } : {}),
    // The prefabs scripts spawn.
    ...(manifest.prefabs !== undefined ? { prefabs: manifest.prefabs } : {}),
    ...(manifest.blockTypes !== undefined ? { blockTypes: manifest.blockTypes } : {}),
    ...(manifest.cellFields !== undefined ? { cellFields: manifest.cellFields } : {}),
    // A pickup without a size collects over its model's recorded bounds.
    ...(modelBounds !== undefined ? { modelBounds } : {}),
    // The model rigs sockets are resolved on.
    ...(manifest.rigs !== undefined ? { rigs: manifest.rigs } : {}),
    // The models' collision parts colliders `{type: 'model'}` are made of.
    ...(manifest.modelColliders !== undefined ? { modelColliders: manifest.modelColliders } : {}),
    // The graph materials' parameters scripts set per object (ctx.materials).
    ...(materialCatalog !== undefined ? { materialCatalog } : {}),
    // The effects' public parameters scripts change on a running play (ctx.effects.setParams).
    ...(manifest.effects !== undefined && manifest.effects.length > 0 ? { effectParameters: effectParametersOf(manifest.effects as Parameters<typeof effectParametersOf>[0]) } : {}),
    // The materials a swap may name (every material the game ships).
    ...(manifest.materials !== undefined ? { materialIds: manifest.materials.map((m) => m.materialId) } : {}),
    // The parts a script may put on a character, with the rig each is made for.
    ...((partRigs) => (partRigs !== undefined ? { partRigs } : {}))(partRigsOf(content)),
    ...(manifest.saveSchema !== undefined ? { saveSchema: manifest.saveSchema } : {}),
    ...(uiRows !== undefined ? { uiDocuments: uiRows } : {}),
    ...(manifest.dialogue !== undefined ? { dialogue: manifest.dialogue } : {}),
    ...(manifest.timelines !== undefined && manifest.timelines.length > 0 ? { timelines: manifest.timelines } : {}),
    ...(manifest.eventCues !== undefined && manifest.eventCues.length > 0 ? { eventCues: manifest.eventCues } : {}),
    // The shell's scene list (the `scene` UI event walks it).
    ...(manifest.shell?.scenes !== undefined ? { sceneList: manifest.shell.scenes } : {}),
    // Script sounds' finished events are computed from the recorded durations.
    ...(audioDurations !== undefined ? { audioDurations } : {}),
    ...(modeRows !== undefined ? { modes: modeRows } : {}),
    ...(manifest.players !== undefined ? { players: manifest.players } : {}),
    // The environment preset ids scripts switch and blend to (ctx.environment).
    ...(presetIds.length > 0 ? { environmentPresets: presetIds } : {}),
    ...(sceneRows !== null ? { scenes: sceneRows } : {}),
  } as unknown as RuntimeSnapshot);
  return { snapshot, modeRows, uiDocs };
}

/** The simulation modules a build names (from every scene of the project, not only the start scene). */
export function moduleIdsOf(manifest: GamePageManifest): string[] {
  return (manifest as unknown as { modules?: Array<{ id: string }> }).modules?.map((m) => m.id) ?? [];
}

/**
 * The physics world the game starts with (null: it plays without one). A plain
 * scene (no player controller) has none unless another scene, a prefab or a
 * script needs the backend: the world then starts without a player. (`roster`:
 * who is in the game when it starts; absent: the players the project starts with.)
 */
export function physicsConfigOf(manifest: GamePageManifest, snapshot: RuntimeSnapshot, roster?: readonly RosterEntry[]): PhysicsInitConfig3D | null {
  return physics3DConfigOf(snapshot.scene.entities as never, manifest.settings, {
    layers: manifest.collisionLayers ?? [],
    required: moduleIdsOf(manifest).includes(PHYSICS_3D_MODULE_ID),
    ...(snapshot.modelColliders !== undefined ? { modelColliders: snapshot.modelColliders } : {}),
    ...(snapshot.players !== undefined ? { players: snapshot.players } : {}),
    ...(roster !== undefined ? { roster } : {}),
  });
}

/** What a build is made of, as text: machines play it online together when theirs is the same. When it was exported, and its revision number, are no part of it. */
export function onlineBuildOf(manifest: GamePageManifest): string {
  const { catalog } = manifest as { catalog?: { digest?: string } };
  return [manifest.projectId, catalog?.digest ?? manifest.contentDigest, manifest.sceneDigest, manifest.settingsDigest].map((x) => x.slice(0, 32)).join('.');
}
