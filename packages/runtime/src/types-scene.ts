/**
 * Runtime types of the snapshot and its scenes: the frozen snapshot a play
 * starts from, scene rows, loading and transitions, and what scripts see of
 * the world and its random streams.
 */

import type {
  AnimatorController,
  EntityV3,
  GameplaySettings as ModelGameplaySettings,
  PrefabDefinition,
  ResolvedSceneV3,
  TagDefinition,
  SpriteTiming,
} from '@thirdlight/project-model';

/** One entity of any supported normalized scene version. */
export type RuntimeSnapshotEntity = ResolvedSceneV3['entities'][number];

/**
 * A complete normalized scene document (`schemaVersion` 3, or 4 for the
 * merged start scenes).
 */
export interface RuntimeScene {
  schemaVersion: 3 | 4;
  sceneId: string;
  revision: number;
  entities: RuntimeSnapshotEntity[];
}

/**
 * The runtime snapshot — the ONLY input of a runtime
 * instance. `scene` is a complete normalized scene document. No
 * `game` wrapper field (the deleted game block).
 */
export interface RuntimeSnapshot {
  /** Exactly `<projectId>@r<revision>`. */
  snapshotId: string;
  projectId: string;
  /** Integer, 0 ≤ v ≤ 2^53−1; must equal `scene.revision`. */
  revision: number;
  scene: RuntimeScene;
  /**
   * v3 only, optional: the project tag registry (`content.tags`).
   * The entities carry their effective masks once the scene is resolved.
   */
  tags?: readonly TagDefinition[];
  /**
   * v4 only, optional: every scene of the project. `start`
   * scenes are merged into `scene` (their members listed in `entityIds`); the
   * others load on demand (`ctx.scenes.load`, an exit zone). Absent: the
   * whole snapshot scene is one fixed scene and the scene API is unavailable.
   */
  scenes?: readonly RuntimeSceneRow[];
  /** v4 only, optional: the project's animator controllers (`content.animators`). */
  animators?: readonly AnimatorController[];
  /** v4 only, optional: how long each picture of the project's sprite sheets shows (`spriteTimings` of `content.spriteSheets`). */
  sprites?: readonly SpriteTiming[];
  /** v4 only, optional: the project's prefab definitions (`ctx.spawn`). */
  prefabs?: readonly PrefabDefinition[];
  /**
   * v4 only, optional: model assetId -> its recorded bounds (the
   * asset's import metrics; the runtime never loads a model). A pickup
   * without a size collects over its model's bounds.
   */
  modelBounds?: Readonly<Record<string, ModelBounds>>;
  /**
   * v4 only, optional: audio assetId -> its recorded
   * duration in ms (the asset's import metrics). A script sound's `finished`
   * event is computed from it in the simulation.
   */
  audioDurations?: Readonly<Record<string, number>>;
  /**
   * v4 only, optional: model assetId -> its rig (nodes and node
   * animation channels, read from the GLB by the play/export closure) — the
   * data sockets are resolved on (the runtime never loads a model).
   */
  rigs?: Readonly<Record<string, import('@thirdlight/project-model').ModelRig>>;
  /** The models' `_COL` parts by asset and piece (a build's; colliders `{type: 'model'}` are made of them). */
  modelColliders?: import('@thirdlight/project-model').ModelColliderTable;
  /**
   * Optional: the graph materials' parameters, the model assets'
   * default mappings and the closure's textures (`ctx.materials` checks script
   * values against them; built from the manifest by `materialCatalogOf`).
   */
  materialCatalog?: import('./material-params').RuntimeMaterialCatalog;
  /** Optional: each shipped effect's public parameters (`ctx.effects.setParams` checks names and values against them; built by `effectParametersOf`). */
  effectParameters?: import('./presentation-requests').RuntimeEffectParameters;
  /** Optional: every project material the game ships (a material swap may name only these). */
  materialIds?: readonly string[];
  /** Optional: every part the game ships, with the rig (model asset) it is made for (`ctx.parts` wears only these, on that rig). */
  partRigs?: Readonly<Record<string, string>>;
  /** Optional: the players the game is for (`content.players`; absent: a game of one player). */
  players?: import('@thirdlight/project-model').PlayersConfig;
  /** Optional: the project save schema (`content.saveSchema`; `ctx.saves`). */
  saveSchema?: import('@thirdlight/project-model').SaveSchema;
  /** Optional: the ids of the environment presets (`environment.presets`; `ctx.environment`). */
  environmentPresets?: readonly string[];
  /**
   * v4 only, optional: the project's UI documents as the
   * simulation knows them (id, layer, modal) — `ctx.ui.show/hide` and a
   * frame's show/hide entries name them. The host draws the documents.
   */
  uiDocuments?: readonly import('@thirdlight/project-model').RuntimeUiDocumentRow[];
  /**
   * v4 only, optional: the compiled conversations, the speaker
   * registry and the dialogue settings (`ctx.dialogue`; built from the
   * manifest's `dialogue`).
   */
  dialogue?: import('@thirdlight/project-model').RuntimeDialogueData;
  /**
   * v4 only, optional: the project's game modes (the first is
   * the start mode) and each input action's map (the masking of inactive
   * maps). Absent: no modes — nothing of them runs or enters the digest.
   */
  modes?: import('@thirdlight/project-model').RuntimeModes;
  /** v4 only, optional: the project's timelines (`content.timelines`; `ctx.timeline`). */
  timelines?: readonly import('@thirdlight/project-model').TimelineAsset[];
  /** v4 only, optional: the event → cue table (`content.eventCues`); absent: no event sounds. */
  eventCues?: readonly RuntimeEventCue[];
  /** Optional: the shell's ordered scene list (`content.shell.scenes`): the spawns kept players arrive at, and the deprecated move the `scene` UI event and `ctx.shell` walk. */
  sceneList?: readonly ListedScene[];
}

/** One row of the event → cue table (project-model `EventCue`). */
export type RuntimeEventCue = import('@thirdlight/project-model').EventCue;

/** A model's axis-aligned bounds in its own space (metres). */
export interface ModelBounds {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

/** One scene of the project as the runtime knows it. */
export interface RuntimeSceneRow {
  sceneId: string;
  start: boolean;
  /** Start scenes: the ids of their (resolved) entities in the snapshot scene. */
  entityIds?: readonly string[];
  /** The scene's default plane (absent: none): its objects' `{x, y}` queries run on it when they have no plane of their own. */
  plane?: { readonly axis: 'x' | 'z'; readonly origin: number };
}

/** One entry of the shell's scene list (with the fade of a move to it). */
export interface ListedScene {
  readonly scene: string;
  readonly spawn?: string;
  readonly fade?: number;
  readonly fadeColor?: string;
}

/** Where a scene is in its load cycle. */
export type SceneStatus = 'unloaded' | 'loading' | 'loaded';

/**
 * Options of one scene load. `at` offsets the scene's root
 * entities (world units). Loads are keyed by scene id today; the batch shape
 * leaves room for keyed, repeated (instanced) loads of one scene later.
 */
export interface SceneLoadOptions {
  at?: readonly [number, number, number];
  /**
   * Scenes unloaded when this one is in (a transition). They
   * stay drawn until the loaded scene replaces them in the same step, so the
   * view never shows an empty world.
   */
  unload?: readonly string[];
  /** Seconds the view fades out before the swap and back in after it (0–5; absent: 0, no fade). */
  fade?: number;
  /** The fade's colour ("#rrggbb"; absent: black). */
  fadeColor?: string;
  /**
   * Whether the load is a transition that ends only once the scene is ready (`ctx.scenes.ready`): its voxel worlds
   * drawn and presented by the page round the camera, their light there settled, colliding round the players, their
   * far field in view, their shaders built. Until then `ctx.scenes.transition()` stays non-null in its `loading` phase (the scene is in, its
   * unloads done) and the view stays faded out, so a loading screen bound to the transition lifts on a drawn scene;
   * after `SCENE_READY_WAIT_S` (30 s of game time) it ends anyway and says so (a `scene_ready_timeout` problem and a
   * warning naming what was still waited for). On a scene already loaded and not yet ready it holds the view the same
   * way. Absent: true (every load waits, as the start scenes at Play's start and a trigger's transition do); `false`:
   * the transition ends as the scene arrives (a scene loaded in the background, nothing to hide).
   */
  waitReady?: boolean;
}

/**
 * A scene transition in progress (a load, a trigger's scene transition, a move along the shell's scene list, the
 * start scenes at a run's start): the scene it waits for, and where it is — `out` while the view fades out, `loading`
 * while the scene is read, prepared and drawn (until it is ready, unless the load said `waitReady: false`).
 */
export interface SceneTransitionView {
  readonly scene: string;
  /** `out` while the view fades out, `loading` while the scene is read, prepared and drawn (until it is ready). */
  readonly phase: 'out' | 'loading';
  /** How far the view has faded out (0–1; 1 for a transition without a fade). */
  readonly fade: number;
  /** The fade's length (seconds; 0: none) and colour. */
  readonly seconds: number;
  readonly color: string;
  /** The scenes it unloads once its scene is in. */
  readonly unload: readonly string[];
}

/**
 * Scene loading as the page reads it (a loading screen, the
 * fade): the scenes being loaded, the transition waiting (null: none) and
 * the last swap a transition made (the page fades back in once it has drawn
 * that scene set revision).
 */
export interface SceneLoadingView {
  readonly loading: readonly string[];
  readonly transition: SceneTransitionView | null;
  readonly swap: { readonly scene: string; readonly revision: number; readonly seconds: number; readonly color: string } | null;
}

/** The scene API a behavior script reaches as `ctx.scenes`. */
export interface BehaviorSceneControl {
  /**
   * Request a load; it completes at a later step boundary, and its transition ends once the scene is ready (see
   * `waitReady`). Loading or loaded ⇒ no-op, except that a load of a loaded scene not yet ready holds the view faded
   * out until it is.
   * @graphDefault waitReady true
   * @graphNode Load scene
   */
  load(sceneId: string, options?: SceneLoadOptions): void;
  /**
   * Request an unload at the next step boundary. Unloaded ⇒ no-op.
   * @graphNode Unload scene
   */
  unload(sceneId: string): void;
  /**
   * Request a reload at the next step boundary: the scene's objects return as authored (where it was loaded), the
   * copies its objects spawned go, its scripts start over (as at a run restart), its sounds stop. Kept objects,
   * `ctx.save`, the counters and the other scenes stay as they are; its players come back where it puts them. An
   * unloaded scene loads; a loading one ⇒ no-op.
   * @graphNode Reload scene
   */
  reload(sceneId: string): void;
  /**
   * Where a scene is in its load cycle.
   * @graphPure
   * @graphNode Scene status
   */
  status(sceneId: string): SceneStatus;
  /**
   * The loaded scene ids, in load order.
   * @graphPure
   * @graphNode Loaded scenes
   */
  loaded(): readonly string[];
  /**
   * Whether a scene is ready, after it is loaded: the voxel worlds its objects name are drawn round the camera's focus
   * (every chunk within 16 m drawn at full detail and shown by the page in a frame it presented, not only sent), their light round the camera
   * has settled (the light volume's bricks within about 8 m lit; nothing to wait for where the quality level draws no
   * volume), they collide under every character, have their far field in view (not while its far cache is still being
   * built: that is a `voxel_far_cache_building` problem) and every shader they will draw is built. A scene that names no voxel world is
   * ready when loaded. Only what can be drawn is waited for: a focus outside a world's box waits for the box's nearest
   * chunk while it is within the load ring, a character outside the world for nothing, and a world that could not be
   * opened (warned) holds nothing up. The light farther off may still be settling (`ctx.lighting.settled`). Once true
   * after the scene's load (or reload), the near field, the light, the far field and the shaders are not waited for again: it
   * stays true while a player digs or changes a lamp beside the camera (collision is still asked each time).
   * @graphPure
   * @graphNode Scene ready
   */
  ready(sceneId: string): boolean;
  /**
   * The scenes being loaded (asked for, not yet in), in request order.
   * @graphPure
   * @graphNode Loading scenes
   */
  loading(): readonly string[];
  /**
   * The scene transition in progress (its scene, `out` while the view fades out, `loading` while the scene loads and
   * until it is ready), or null: a loading screen shown while this is non-null lifts on a drawn scene.
   * @graphPure
   * @graphNode Scene transition
   */
  transition(): SceneTransitionView | null;
  /**
   * The active scene: its sky, fog, post-processing and wind are the look (the first start scene at first; a transition that unloads it makes its scene active).
   * @graphPure
   * @graphNode Active scene
   */
  active(): string | null;
  /**
   * Make a loaded scene the active one: its look blends in over `blend` seconds (0: at once). Applies with the step.
   * @graphNode Set active scene
   */
  setActive(sceneId: string, options?: SceneActivateOptions): void;
}

/** `ctx.scenes.setActive` options: the look's blend (seconds, 0–600) and its easing. */
export interface SceneActivateOptions {
  blend?: number;
  easing?: 'linear' | 'easeIn' | 'easeOut' | 'easeInOut';
}

/** `ctx.world.transform` options: the space the transform is read in (default `local`, to the parent). */
export interface WorldTransformOptions {
  space?: 'local' | 'world';
}

/** A read-only view of entity transforms (`ctx.world`). */
export interface BehaviorWorldView {
  /**
   * The entity's transform this step so far, local to its parent (as the Inspector shows it; a root object's is its world transform), or `undefined` when it is not loaded.
   * `{space: 'world'}` reads the world transform instead (as `worldTransform`).
   * @graphPure
   * @graphNode Transform of
   */
  transform(entityId: string, options?: WorldTransformOptions): Readonly<{ position: readonly [number, number, number]; rotation: readonly [number, number, number, number]; scale: readonly [number, number, number] }> | undefined;
  /**
   * The entity's world transform this step so far: its transform composed up its parents, where it is drawn. Under a parent scaled unevenly and turned, the scale is the length of each world axis. `undefined` when it is not loaded.
   * @graphPure
   * @graphNode World transform of
   */
  worldTransform(entityId: string): Readonly<{ position: readonly [number, number, number]; rotation: readonly [number, number, number, number]; scale: readonly [number, number, number] }> | undefined;
  /**
   * The first loaded entity whose name is exactly `name` (case-sensitive), or `undefined`.
   * Entities are searched in load order: the start scene in document order, then later scenes and spawned copies as they arrived.
   * @graphPure
   * @graphNode Find object by name
   */
  find(name: string): string | undefined;
  /**
   * Every loaded entity whose name is exactly `name` (case-sensitive), in load order (spawned copies included).
   * @graphPure
   * @graphNode Find objects by name
   */
  findAll(name: string): readonly string[];
  /**
   * Every loaded entity carrying a component of this kind (as stored on the entity, e.g. `'collider'`, `'light'`, `'behavior'`), in load order (spawned copies included).
   * @graphPure
   * @graphNode Find objects with component
   */
  withComponent(kind: string): readonly string[];
}

/**
 * One seeded random number stream (`ctx.random`, `ctx.random.stream(name)`).
 * Replay-safe: the numbers come from the project's `random_seed` setting mixed with the
 * script id, the object's id and the stream name, and advance only when drawn — a replay,
 * the simulation worker and the page all draw the same numbers. Each new run starts over.
 */
export interface BehaviorRandomStream {
  /**
   * A number in [0, 1) (a multiple of 2^-32).
   * @graphNode Seeded random
   */
  next(): number;
  /**
   * A number in [min, max).
   * @graphNode Seeded random range
   * @graphDefault max 1
   */
  range(min: number, max: number): number;
  /**
   * A whole number from `min` to `max`, both included (the bounds are rounded inward).
   * @graphNode Seeded random integer
   * @graphDefault max 6
   */
  int(min: number, max: number): number;
  /**
   * True with probability `p` (0: never, 1: always).
   * @graphNode Seeded chance
   * @graphDefault p 0.5
   */
  chance(p: number): boolean;
  /**
   * One item of `list` chosen evenly, or `undefined` when it is empty.
   * @graphNode skip a list's random item is Seeded random integer with the list's Get item
   */
  pick<T>(list: readonly T[]): T | undefined;
}

/**
 * `ctx.random` — the instance's main seeded stream, plus named sub-streams.
 */
export interface BehaviorRandom extends BehaviorRandomStream {
  /**
   * An independent named stream of this object (the same name gives the same stream):
   * draws from one never shift the numbers of another, so adding a draw for loot does
   * not change the numbers used for movement. Names: 1–64 characters of letters, digits,
   * `_ . : -`; at most 64 streams per object.
   * @graphLabel name stream
   */
  stream(name: string): BehaviorRandomStream;
}

/** One loaded scene as the runtime holds it (renderer/host view). */
export interface LoadedSceneBatch {
  readonly sceneId: string;
  readonly start: boolean;
  /** The scene's resolved entities (offset already applied), frozen. */
  readonly entities: readonly EntityV3[];
}

/** The scene set the renderer syncs to (`revision` bumps on every change). */
export interface SceneSetView {
  readonly revision: number;
  readonly batches: readonly LoadedSceneBatch[];
  readonly status: Readonly<Record<string, SceneStatus>>;
  /**
   * The live spawned entities (`ctx.spawn`), in spawn order
   * (parents before children), frozen. An id may come back in a later run
   * as a new object: renderers compare the objects, not only the ids.
   */
  readonly spawned: readonly EntityV3[];
}

/** A load the host must fetch (`takeSceneRequests`). */
export interface SceneLoadRequest {
  readonly sceneId: string;
  readonly at?: readonly [number, number, number];
}

/** The resolved gameplay settings. */
export type GameplaySettings = ModelGameplaySettings;