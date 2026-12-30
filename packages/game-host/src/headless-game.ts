/**
 * A build's game run with no page: the same simulation from the same content,
 * with nobody to draw it for, no sounds and no input devices. A game server
 * runs one; tests run one beside a page's.
 *
 * It is made of the build's runtime content as a game page is
 * (`game-content.ts`), so both run the same game. Its owner drives it, one
 * `frame` at a time on its own clock: the fixed steps the time allows, then
 * what the steps asked of their host — scenes read and handed over, the names
 * scripts load by resolved, saves stored. What only a picture or a speaker
 * would take (sounds, effects, decals, material changes, UI values) is taken
 * and dropped, so nothing piles up.
 *
 * Nothing here knows Node or a browser: files, scripts, the physics backend,
 * storage and the network are its owner's.
 */
import { fixedStepHzOf, hiddenCatchUpSeconds, type ActionSource, type NetPort, type OnlineSetup, type PhysicsPort3D, type RosterEntry, type Runtime, type RuntimeSnapshot, type SaveMeta, type SimulationModuleSpec, type VoxelWorldPorts } from '@thirdlight/runtime';

import { loadableNamesOf, moduleIdsOf, onlineBuildOf, physicsConfigOf, runtimeSnapshotOf, sceneWindOf, voxelCoverOf, voxelMaterialsOf, voxelStampedModelsOf, type GamePageManifest } from './game-content';
import { composeGameRuntime, linkBehaviorModules, type ManifestBehaviorRow } from './host';
import type { Physics3DModule } from './physics-global';
import { createProjectSaveService, readProjectSettings, unavailableProjectSaveBackend, type ProjectSaveBackend, type ProjectSaveService, type SlotAnswer } from './project-saves';
import type { RuntimeContent } from './runtime-content';
import { bufferResolver, prepareSceneCatalog, startingIn, type SceneCatalogIo, type SceneLookLike } from './scene-catalog';
import { PageSplineBlobs } from './spline-blobs';
import type { SaveStorage } from './storage';

/** The longest a frame streams voxel worlds after its steps (ms, about): the rest of its time is the next steps'. */
const STREAM_AFTER_MS = 4;

export interface HeadlessGameOptions {
  /** The opened runtime content (`openRuntimeContent`). */
  readonly content: RuntimeContent<GamePageManifest>;
  /** The scene the game starts with: a build's `scene.json`, checked against its manifest. */
  readonly scene: unknown;
  /** Another scene to start in, and the mode to start with (absent: as the project starts). */
  readonly startScene?: string;
  readonly startMode?: string;
  /** The build's files by their manifest and catalog paths, and the hash they are checked with. */
  readonly io: SceneCatalogIo;
  /** Import one compiled script of the build by its manifest path. */
  readonly importModule: (path: string) => Promise<unknown>;
  /** The physics backend (asked only by a game that needs one). */
  readonly loadPhysics3D: () => Promise<Physics3DModule>;
  /** The simulation modules beyond the runtime's own, as a page's entry passes its. */
  readonly moduleSpecs?: readonly SimulationModuleSpec[];
  /** How the build's voxel worlds open (absent: none do). */
  readonly voxelPorts?: VoxelWorldPorts;
  /** Where the game's saves and settings are kept (absent: kept nowhere, refused). */
  readonly saves?: { readonly backend: ProjectSaveBackend; readonly settings?: SaveStorage; readonly namespace: string };
  /** Where the scripts' own connections (`ctx.net`) lead (absent: nowhere). */
  readonly net?: NetPort;
  /** Script variables in place from the first step. */
  readonly variables?: Readonly<Record<string, boolean | number | string>>;
  /** The input frames (absent: nobody presses anything). */
  readonly actions?: ActionSource;
  /** Who is in the game when it starts (absent: the players the project starts with; `[]`: nobody plays at this machine). */
  readonly roster?: readonly RosterEntry[];
  /** The sockets of the game's online sessions and, for a server, its rules (absent: it is played on this machine only). */
  readonly online?: Omit<OnlineSetup, 'build'>;
  /** What the author should know: a script's error, a deprecated call. */
  readonly onProblem?: (code: string, message: string) => void;
}

export interface HeadlessGame {
  readonly runtime: Runtime;
  /** Fixed steps a second. */
  readonly stepHz: number;
  /**
   * One frame at `now` (seconds, a clock that never runs backwards): the steps due since the last one, at most
   * `catchUpSeconds` of them, then what they asked for. Returns whether the game still runs.
   */
  frame(now: number, catchUpSeconds?: number): boolean;
  /** Why the game stopped by itself: a script asked to quit, or an error ended the run (null: it runs). */
  readonly ended: 'quit' | 'failed' | null;
  /** The saves' service (null: the game declares no saves). */
  readonly saves: ProjectSaveService | null;
  /** Save the game as it stands into a slot, between two frames. Resolves once it is stored (null), or to why it is not. */
  save(slot: number, meta?: SaveMeta): Promise<string | null>;
  /** Go on from a slot's save. Resolves once a frame's step has it in the game (null), or to why it is not. */
  load(slot: number): Promise<string | null>;
  /** Wait for the saves asked for so far, then end the simulation. */
  dispose(): Promise<void>;
}

/** The next answer about a slot: null when it went well, else why it did not. */
function answerFor(slot: number, hear: (heard: (answer: SlotAnswer) => void) => () => void): Promise<string | null> {
  return new Promise((resolve) => {
    const stop = hear((a) => {
      if (a.slot !== slot) return;
      stop();
      resolve(a.ok ? null : (a.reason ?? 'the storage refused it'));
    });
  });
}

/** Nobody at the controls. */
const NO_INPUT: ActionSource = Object.freeze({ sample: (stepIndex: number) => ({ stepIndex }) });

/** The game time a headless frame may catch up at `hz` frames a second: its own interval, as a hidden page's. */
export const headlessCatchUpSeconds = hiddenCatchUpSeconds;

/** Start a build's game with no page. Throws, having released everything, when the content or a script does not load. */
export async function startHeadlessGame(o: HeadlessGameOptions): Promise<HeadlessGame> {
  const { content, io } = o;
  const manifest = content.manifest;
  const looks = new Map<string, SceneLookLike | null>();
  const start = manifest.scenes === undefined || o.startScene === undefined ? { rows: manifest.scenes, scene: o.scene } : await startingIn(o.startScene, { revision: manifest.revision, rows: manifest.scenes, players: (manifest.players as { readonly character?: unknown } | undefined)?.character !== undefined }, io);
  const catalog = start.rows !== undefined ? await prepareSceneCatalog(start.rows, io, content.catalog, (sceneId, look) => looks.set(sceneId, look)) : null;
  const authored = { snapshotId: manifest.snapshotId, projectId: manifest.projectId, revision: manifest.revision, scene: start.scene, ...(manifest.tags !== undefined ? { tags: manifest.tags } : {}) } as unknown as RuntimeSnapshot;
  const { snapshot } = runtimeSnapshotOf(authored, content, catalog?.rows ?? null);

  // The splines' made data (their colliders), read before the game starts and with each scene loaded later.
  const splines = new PageSplineBlobs(manifest.buffers !== undefined ? bufferResolver(manifest.buffers, io) : null);
  await splines.preload(snapshot.scene.entities);

  const linked = manifest as unknown as { behaviors?: ManifestBehaviorRow[]; enginePins?: { id: string; version: string; apiVersion: number }[] };
  const behaviorModules = await linkBehaviorModules(linked.behaviors ?? [], linked.enginePins ?? [], o.importModule);

  const physicsConfig = physicsConfigOf(manifest, snapshot, o.roster);
  let physics: PhysicsPort3D | undefined;
  if (physicsConfig !== null) {
    const made = await (await o.loadPhysics3D()).createPhysicsPort3D(physicsConfig as never);
    if (!made.ok) throw new Error(`the physics backend did not start: ${made.error.code}${made.error.message !== undefined ? ` (${made.error.message})` : ''}`);
    physics = made.port as PhysicsPort3D;
  }

  let streamWork: ((ms: number) => boolean) | null = null;
  const voxels: VoxelWorldPorts | undefined =
    o.voxelPorts === undefined
      ? undefined
      : {
          ...o.voxelPorts,
          materials: voxelMaterialsOf(manifest),
          cover: voxelCoverOf(manifest, content.facts),
          stampedModels: voxelStampedModelsOf(content.facts),
          sceneWind: (id) => sceneWindOf(looks, manifest, id) as ReturnType<NonNullable<VoxelWorldPorts['sceneWind']>>,
          streamWork: (run) => void (streamWork = run),
        };

  const composed = composeGameRuntime({
    snapshot,
    settings: manifest.settings,
    ...(physics !== undefined ? { physics } : {}),
    behaviorModules,
    modules: moduleIdsOf(manifest),
    ...(o.moduleSpecs !== undefined ? { moduleSpecs: o.moduleSpecs } : {}),
    actions: o.actions ?? NO_INPUT,
    driver: { kind: 'manual' },
    canQuit: true,
    ...(o.variables !== undefined ? { variables: o.variables } : {}),
    ...(o.startMode !== undefined && snapshot.modes !== undefined ? { startMode: o.startMode } : {}),
    ...(snapshot.saveSchema !== undefined ? { projectSettings: readProjectSettings(snapshot.saveSchema, o.saves?.settings, o.saves?.namespace ?? '') } : {}),
    ...(o.net !== undefined ? { net: o.net } : {}),
    ...(voxels !== undefined ? { voxels } : {}),
    ...(o.roster !== undefined ? { roster: o.roster } : {}),
    ...(o.online !== undefined ? { online: { ...o.online, build: onlineBuildOf(manifest) } } : {}),
  });
  if (!composed.ok) {
    physics?.dispose?.();
    throw new Error(`the game did not start: ${composed.error.code} (${composed.error.message})`);
  }
  return new Running(o, composed.runtime, catalog?.loadScene ?? null, splines, () => streamWork);
}

class Running implements HeadlessGame {
  readonly stepHz: number;
  readonly saves: ProjectSaveService | null;
  ended: 'quit' | 'failed' | null = null;
  private disposed = false;
  private readonly names: ReturnType<typeof loadableNamesOf>;
  private readonly stopSplines: () => void;

  constructor(
    private readonly o: HeadlessGameOptions,
    readonly runtime: Runtime,
    private readonly loadScene: ((sceneId: string) => ReturnType<Awaited<ReturnType<typeof prepareSceneCatalog>>['loadScene']>) | null,
    private readonly splines: PageSplineBlobs,
    private readonly streaming: () => ((ms: number) => unknown) | null,
  ) {
    const manifest = o.content.manifest;
    this.stepHz = fixedStepHzOf(manifest.settings);
    this.names = loadableNamesOf(manifest, o.content.catalog);
    this.stopSplines = splines.feed((data) => runtime.addSplineData?.(data));
    this.saves =
      manifest.saveSchema === undefined
        ? null
        : createProjectSaveService({
            schema: manifest.saveSchema,
            backend: o.saves?.backend ?? unavailableProjectSaveBackend('this game keeps no saves here'),
            namespace: o.saves?.namespace ?? '',
            ...(o.saves?.settings !== undefined ? { settingsStorage: o.saves.settings } : {}),
            queue: (event) => void (this.disposed ? undefined : runtime.queueSaveEvent?.(event)),
            log: (message) => o.onProblem?.('save_storage', message),
          });
    void this.saves?.start();
  }

  frame(now: number, catchUpSeconds?: number): boolean {
    if (this.disposed || this.ended !== null) return false;
    const rt = this.runtime;
    const ran = rt.tick(now, catchUpSeconds);
    this.serve();
    if (rt.takeAppRequest?.()?.quit === true) this.ended = 'quit';
    else if (!ran.ok || rt.diagnosticsHead?.().state === 'failed') this.ended = 'failed';
    if (this.ended !== null) return false;
    this.streaming()?.(STREAM_AFTER_MS);
    return true;
  }

  async save(slot: number, meta: SaveMeta = {}): Promise<string | null> {
    const { saves, runtime } = this;
    if (saves === null) return 'this game keeps no saves';
    const asked = runtime.requestSave!(slot, { ...meta, thumbnail: false });
    if (!asked.ok) return asked.error.message;
    const stored = answerFor(slot, (heard) => saves.onSaved(heard));
    saves.handle(runtime.takeSaveRequests!());
    return stored;
  }

  async load(slot: number): Promise<string | null> {
    const { saves } = this;
    if (saves === null) return 'this game keeps no saves';
    const loaded = answerFor(slot, (heard) => saves.onLoaded(heard));
    await saves.loadSlot(slot);
    return loaded;
  }

  /** What the steps asked of their host. */
  private serve(): void {
    const rt = this.runtime;
    for (const request of rt.takeSceneRequests?.() ?? []) void this.giveScene(request.sceneId);
    for (const request of rt.takeAssetRequests?.() ?? []) if (request.op === 'load') void this.answerLoad(request.handle, request.key);
    this.saves?.handle(rt.takeSaveRequests?.() ?? []);
    for (const p of rt.takeProblems?.() ?? []) this.o.onProblem?.(p.code, p.message);
    // What a page would draw, play or show.
    rt.takeAudioRequests?.();
    rt.takeEffectRequests?.();
    rt.takeDecalRequests?.();
    rt.takeWaterSurfaces?.();
    rt.takeMaterialChanges?.();
    rt.takeUiOutput?.();
    rt.takeBindingRequests?.();
    rt.takePadRequests?.();
  }

  private async giveScene(sceneId: string): Promise<void> {
    try {
      if (this.loadScene === null) throw new Error('this build lists no scenes to load');
      const entities = await this.loadScene(sceneId);
      await this.splines.preload(entities);
      if (!this.disposed) this.runtime.provideScene?.(sceneId, { ok: true, entities });
    } catch (e) {
      if (!this.disposed) this.runtime.provideScene?.(sceneId, { ok: false, message: e instanceof Error ? e.message : String(e) });
    }
  }

  /** A script's load: the simulation needs what the name stands for, not the files (nobody draws or hears them). */
  private async answerLoad(handle: number, key: string): Promise<void> {
    try {
      const assets = await this.names.ids(key);
      if (!this.disposed) this.runtime.queueAssetAnswer?.({ handle, ok: true, assets });
    } catch (e) {
      if (!this.disposed) this.runtime.queueAssetAnswer?.({ handle, ok: false, message: (e instanceof Error ? e.message : String(e)).slice(0, 256) });
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.saves?.handle(this.runtime.takeSaveRequests?.() ?? []);
    await this.saves?.idle({ withoutPicture: true });
    this.disposed = true;
    this.stopSplines();
    this.runtime.stop();
    this.runtime.dispose();
  }
}
