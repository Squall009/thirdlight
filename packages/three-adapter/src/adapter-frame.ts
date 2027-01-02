/**
 * The adapter's frame (runtime.md frame ordering): the runtime is the single
 * frame driver and `draw` runs as its `onFrame`: the scene set, transforms
 * and hidden objects as the runtime has them, the view, looks, effects and
 * animation, then what each view draws for this camera, the environment, and
 * the draw itself (held while the programs it needs are compiled ahead).
 *
 * Kept apart from the adapter so the frame's order is written in one place.
 */
import { frameTimeMs } from './frame-time';
import type { SpringView } from './spring-bones';
import { voxelWorldDecalsOf } from './voxel-world-decals';
import * as THREE from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { frameArbiter, frameTurns, threadProfiler as P } from '@thirdlight/shared';
import { applyStampedCut, coverReach } from './stamped-draw-cut';

import { PRECOMPILE_STALL_MS, PRECOMPILE_WAIT_MS } from './adapter-types';
import { putBackOnThrow, type OwnTargetRenderer } from './own-target-draw';
import { seenFrustum } from './aimed-camera';
import { batchMembersOf } from './batch-members';
import type { AutoBatcher } from './batching';
import { buildPacerOf } from './build-pacer';
import { drawWithAsyncPipelines, setPrecompileSyncBuild, type AsyncPipelineOptions } from './node-builds';
import { dedupedSceneCasters, dedupedSceneDrawables } from './program-warmer';
import type { AdapterEffects } from './adapter-effects';
import type { AdapterParts } from './adapter-parts';
import type { AdapterSprites, SpritesWritten } from './adapter-sprites';
import { WaitingRequests } from './adapter-scenes';
import type { DecalRequestLike } from './decal-projectors';
import { adapterError, type AdapterError } from './errors';
import { EntityLooks, type EntityLook } from './entity-looks';
import type { PictureBeside } from './environment';
import { SETTLED_PRECOMPILE, type Precompile } from './environment-nodes';
import { ktx2FrameDrawn } from './ktx2';
import type { LightValueOverride } from './lights-shadows';
import { resolveVoxelWorld, type FogVolumeOverride, type InteractorOverride, type ResolvedVoxelDraw } from '@thirdlight/project-model';
import type { MaterialMappingLike } from './material-swaps';
import type { PartWritesLike } from './part-writes';
import { addSeat, inSeat, takesSeats } from './renderer-seats';
import { HiddenInPictures } from './pictures-hidden';
import type { PictureRuntime, ScenePicture } from './scene-picture';
import { movedAnything } from './render-graph';
import type { AnyRenderer } from './renderer-factory';
import { transparentRunsOf } from './transparent-runs';
import { groundPoolsOf, type OwnDraws } from './voxel-ground-pool';
import { decalBoxesSince, decalReaches, decalReachStamp, drawsDecals } from './projected-decals';
import { staticDrawsFrame } from './material-looks';
import { updateSceneMatrices } from './scene-matrices';
import { motionFrameBegins } from './motion-vectors';
import type { MaterialRenderChangeLike } from './runtime-materials';

/** The frame's stages as spans of the page's thread in the frame profiler, by the budget category each is spent in. */
const FS = Object.freeze({
  sync: P.span('scene sync', 'render'),
  effects: P.span('effects', 'effects'),
  animation: P.span('animation poses', 'characters'),
  sprites: P.span('sprites', 'characters'),
  textures: P.span('texture streaming', 'props'),
  decals: P.span('decals', 'props'),
  level: P.span('level views', 'render'),
  surfaceLight: P.span('surface light', 'lighting'),
  copies: P.span('stored copies and cover', 'props'),
  interaction: P.span('interaction field', 'effects'),
  lights: P.span('lights, shadows and environment', 'lighting'),
  materials: P.span('materials', 'props'),
  cull: P.span('levels of detail and culling', 'render'),
  batches: P.span('batches', 'props'),
  draw: P.span('draw submit', 'render'),
});

/** The interaction field's stage (what presses gathered, the field's pass, the ripples and fog presence that read it). */
export const INTERACTION_SPAN = FS.interaction;

/** No fog volume values written (a runtime that writes none). */
const NO_FOG_OVERRIDES: ReadonlyMap<string, FogVolumeOverride> = new Map();
const NO_INTERACTOR_OVERRIDES: ReadonlyMap<string, InteractorOverride> = new Map();

type FrameResult = { ok: true } | { ok: false; error: AdapterError };

/** Kinds of thrown frames reported at most. */
const THROWN_KEPT = 8;
/** Of the time the start's models take to come in, how much goes to frames that prepare what nobody sees yet. */
const UNSEEN_SHARE = 0.1;
/** The same of the time the programs of a scene that comes in unseen take, and the voxel worlds round it: its frames find what is next. */
const ARRIVAL_SHARE = 0.25;
/** The longest (ms) no frame is drawn there. */
const ARRIVAL_REST_MS = 1000;
/** No wind: the clouds stay where their start puts them. */
const STILL_AIR = Object.freeze({ dirX: 1, dirZ: 0, speed: 0 });

/** What the runtime hands the frame beyond the interpolated state (each optional: a runtime may lack it). */
type FrameRuntime = PictureRuntime & {
  entityLooks?: () => ReadonlyMap<string, EntityLook>;
  lightOverrides?: () => ReadonlyMap<string, LightValueOverride>;
  writtenVisuals?: () => SpritesWritten & { readonly fogVolumes: ReadonlyMap<string, FogVolumeOverride>; readonly interactors: ReadonlyMap<string, InteractorOverride>; readonly parts?: PartWritesLike };
  takeDecalRequests?: () => DecalRequestLike[];
  takeMaterialChanges?: () => MaterialRenderChangeLike[];
  materialSwaps?: () => ReadonlyMap<string, MaterialMappingLike>;
  isPaused?: boolean;
  /** The simulation's clock at the moment drawn (absent: no game runs, as in the editor's Scene view). */
  drawnSeconds?: number;
};

export class AdapterFrame {
  /** What the simulation hides, from all pictures and from some, and the render graph's revision it was last hidden at. */
  private readonly hidden = new HiddenInPictures();
  private hiddenAt = -1;
  /** Whether every object was put where the runtime has it once (from then on only what moved or was realized is). */
  private everyPlaced = false;
  /** What scripts asked of objects that are still on their way. */
  private readonly waitingEffects = new WaitingRequests<Parameters<AdapterEffects['frame']>[0][number]>((id) => this.p.scenes.comes(id));
  private readonly waitingDecals = new WaitingRequests<DecalRequestLike>((id) => this.p.scenes.comes(id));
  /** The last frame was skipped (WebGPURenderer still initialising, or a precompile holds the present). */
  skipped = false;
  /** A frame was drawn (the renderer info holds its counts). */
  drawn = false;
  /** Frames drawn so far (what a capture's and the GPU errors' frame numbers count). */
  frames = 0;
  /** The MSAA samples last stamped on the canvas. */
  msaaMark = -1;
  private drawsMark = -1;
  /** The exposure last stamped on the canvas (two decimals). */
  private exposureMark = '';
  /** What frames threw, already reported. */
  private readonly thrown = new Set<string>();
  /** The last drawn frame's counts. */
  readonly counts = { drawCalls: 0, triangles: 0 };
  /** When the first render call began (for `onFrameDrawn`). */
  private firstRenderCallAt: number | null = null;
  /** When the last frame that did its work ended, and how long that took (ms). */
  private readonly worked = { at: Number.NEGATIVE_INFINITY, ms: 0 };
  private lightOverridesKey = '';
  /** The per-object look overrides shown (`ctx.look`). */
  private readonly looks: EntityLooks;
  private readonly passSize = new THREE.Vector2();
  /** What each picture sees as the pose test reads it, and the shadowed local lights' reach (scratch). */
  private readonly frustums: THREE.Frustum[] = [];
  private readonly springs: SpringView = { seconds: 0, at: 0, held: 0, lenses: [], lines: 0, wind: null };
  private readonly poseLights: number[] = [];
  private readonly cutDraws = new Map<string, ResolvedVoxelDraw | null>();
  private readonly cutCovers = new Map<string, number | null>();
  /** The transform sync for `forEachInterpolated` (one function for the adapter's life): into the world table. */
  private readonly applyInterpolated = (id: string, position: readonly number[], rotation: readonly number[], scale: readonly number[]): void => {
    this.p.graph.world.setLocal(id, position, rotation, scale);
  };

  private readonly at = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
  /** One object goes where the runtime has it now. */
  private placeAlone(id: string): void {
    const { position, rotation, scale } = this.at;
    if (this.p.opts.runtime.readInterpolated!(id, position, rotation, scale)) this.applyInterpolated(id, position, rotation, scale);
  }

  private readonly ownDraws: OwnDraws = {
    any: () => this.p.level.seeThrough.fading || drawsDecals(this.p.scene),
    of: (o, camera) => (this.p.level.seeThrough.fading && this.p.level.seeThrough.bitsFor(o, camera) !== 0 ? 'whole' : decalReaches(this.p.scene, o) ? 'marks' : null),
    stamp: () => (this.p.level.seeThrough.fading ? null : decalReachStamp(this.p.scene)),
    changedSince: (stamp) => decalBoxesSince(this.p.scene, stamp),
  };
  private pendingPipelines = 0;
  private syncCompileJob: Precompile | null = null;
  /** While a frame is drawn that programs are built beside: the pipelines it began, and whether shadows wait for theirs too. */
  private live: (AsyncPipelineOptions & { readonly pending: Promise<void>[] }) | null = null;
  private beside: { readonly of: readonly ScenePicture[]; readonly list: PictureBeside[] } = { of: [], list: [] };
  /** Since when the first picture waits for its stored copies and its effects alone. */
  private passesSince: number | null = null;
  /** The quality change a paused game's picture waits for: since when, and the game's clock then (null: none). */
  private rebuild: { readonly since: number; readonly at: number | undefined } | null = null;

  get pipelinesReady(): boolean {
    return this.pendingPipelines === 0;
  }

  constructor(private readonly p: AdapterParts) {
    this.looks = new EntityLooks({ node: (id) => p.graph.node(id), regroup: (id) => p.regroupEntity(id), materialChanges: () => p.materials.changes });
    transparentRunsOf(p.scene)?.heed(this.ownDraws);
  }

  private get rt(): FrameRuntime {
    return this.p.opts.runtime as FrameRuntime;
  }

  /** A look override is forgotten (its entity was released). */
  forgetLook(id: string): void {
    this.looks.forget(id);
  }

  /**
   * The scene set, the transforms and the world matrices as the runtime has them now, and what it hides (a frame
   * does this first; an editing host between frames, before it reads matrices).
   */
  syncWorld(): AdapterError | null {
    const { opts, graph, scenes } = this.p;
    // A runtime that hands out its interpolated transforms in reused arrays is read without a per-frame copy.
    if (opts.runtime.forEachInterpolated !== undefined) {
      scenes.sync();
      // Only the entities that moved (a runtime that tracks them), and those realized since: a newly realized
      // entity starts from its authored transform. (Every one where the runtime does not tell one alone; unchanged
      // values change nothing.)
      const moved = opts.runtime.forEachMoved?.(this.applyInterpolated);
      const alone = moved !== undefined && this.everyPlaced && opts.runtime.readInterpolated !== undefined;
      const fresh = scenes.takeRealized();
      if (moved === false || ((moved === undefined || (!alone && (fresh.length > 0 || !this.everyPlaced))) && !opts.runtime.forEachInterpolated(this.applyInterpolated))) {
        return adapterError('render_failed', 'runtime state unavailable: runtime is disposed');
      }
      this.everyPlaced = true;
      if (alone) for (const id of fresh) this.placeAlone(id);
    } else {
      const st = opts.runtime.getInterpolatedState();
      if (!st.ok) return adapterError('render_failed', `runtime state unavailable: ${st.error.message}`);
      scenes.sync();
      for (const tr of st.state.transforms) graph.world.setLocal(tr.id, tr.position, tr.rotation, tr.scale);
    }
    // The world matrices, and every static drawable placed by its entity's.
    graph.update();
    this.syncHidden();
    return null;
  }

  /** The objects the simulation hides disappear (and come back on a restart), with their children. (What it hides from some pictures: `leftOut`.) */
  private syncHidden(): void {
    const { graph, level, lights, pictures } = this.p;
    if (!this.hidden.read(pictures.shown) && graph.revision === this.hiddenAt) return;
    this.hiddenAt = graph.revision;
    const before = this.p.state.hiddenIds;
    const hidden = (this.p.state.hiddenIds = graph.setHidden(this.hidden.all));
    for (const id of level.splines.ids()) level.splines.setHidden(id, hidden.has(id));
    level.scatter.cover.setMeshesHidden(hidden);
    let lightsTouched = false;
    for (const id of before) if (!hidden.has(id) && lights.has(id)) lightsTouched = true;
    for (const id of hidden) if (!before.has(id) && lights.has(id)) lightsTouched = true;
    // A light object hidden or switched off (or back) changes which lights are on.
    if (lightsTouched) this.p.selectLights();
  }

  /**
   * The light values scripts wrote (`ctx.entity(id).set('light', …)`): colour and intensity become the light's
   * authored values (presets blend from them; a new run's empty list restores the document's), range is a point
   * or spot light's distance, the masks its light layers. Applied when the list or the light set changed.
   */
  private applyLightOverrides(): void {
    const ov = this.rt.lightOverrides?.();
    if (ov === undefined) return;
    const { lights, environment, entities } = this.p;
    const look = environment.look;
    const key = ov.size === 0 && this.lightOverridesKey === '' ? '' : `${lights.revision}|${JSON.stringify([...ov])}`;
    if (key === this.lightOverridesKey) return;
    this.lightOverridesKey = key;
    // A light a mask turned plain or layered was realized again: the lights that are on are picked again.
    if (lights.applyOverrides(ov, look.blendActive, (id) => (entities.docs.get(id)?.components as { light?: { range?: number } } | undefined)?.light?.range ?? 0)) this.p.selectLights();
    // A running blend blends from the written values.
    if (look.blendActive) look.appliedKey = '';
    if (ov.size === 0) this.lightOverridesKey = '';
  }

  /** The renderer, ready to draw (null: the frame is skipped or failed, as `out` says). */
  private liveRenderer(out: { result: FrameResult }): AnyRenderer | null {
    const { renderer } = this.p;
    if (renderer.contextLost) {
      // The context is currently lost: render nothing (three.js re-initializes its own GL state on
      // `webglcontextrestored`, which clears this flag).
      out.result = { ok: false, error: adapterError('render_context_lost', 'the WebGL context is lost; the frame was not rendered and the context will be restored by the browser') };
      return null;
    }
    const err = renderer.ensure(this.p.state.disposed);
    if (err) {
      out.result = { ok: false, error: err };
      return null;
    }
    const handle = renderer.handle!;
    this.skipped = false;
    const hInfo = handle.info();
    renderer.lastInfo = hInfo;
    if (hInfo.state === 'failed') {
      out.result = { ok: false, error: adapterError('render_unsupported', `the renderer could not start: ${hInfo.reason}`.slice(0, 256)) };
      return null;
    }
    if (hInfo.state === 'lost') {
      // A lost device may be memory the driver took back: the cache-like budgets hold the floor from here, and the
      // tab's next start too.
      if (hInfo.api === 'webgpu' || hInfo.backend === 'webgpu') this.p.qualityControl.memory.stop('device-lost');
      out.result = { ok: false, error: adapterError('render_context_lost', `the frame was not rendered: ${hInfo.reason}`.slice(0, 256)) };
      return null;
    }
    const live = handle.current();
    if (live === null || !handle.ready()) {
      // WebGPURenderer initialises asynchronously; frames are skipped (not an error) until it is ready.
      this.skipped = true;
      return null;
    }
    renderer.adopt(handle, live);
    if (this.p.qualityControl.settled()) renderer.programs.follow(this.p.qualityControl.level().id);
    return live;
  }

  /**
   * The first picture has its stored copies and what plays in it: it waits for the programs that pick the copies and for
   * the effects' passes, built beside the programs of the start, as long as for a compile that has stopped moving (these
   * say nothing of how far they are).
   */
  private passesHold(now: number): boolean {
    const { occlusion, effects } = this.p;
    return !this.drawn && (occlusion.copiesComing || effects.player?.building === true) && now - (this.passesSince ??= now) < PRECOMPILE_STALL_MS;
  }

  /**
   * Whether this frame leaves the page to the models the first picture waits for. Nobody sees what a frame prepares
   * then, and what it costs in a big level (its casters, its culling, its shadows, each frame anew) is taken from
   * them; it is done now and then all the same, because what it asks for has to be on its way.
   */
  private leavesToModels(now: number): boolean {
    const { models, precompile } = this.p;
    return !this.drawn && !models.startIn && now - this.worked.at < this.worked.ms / UNSEEN_SHARE && precompile.startWaits(this.startHeld, now);
  }

  /**
   * Whether this frame leaves the page to what a scene that comes in unseen still waits for: nobody misses it. Its
   * programs, for which none of its frames waits, and the voxel worlds round its cameras, whose chunks, light and
   * textures come in beside the frames. Once they are there every frame is drawn: what is found by drawing it is made
   * before the first one that is seen.
   */
  private leavesToArrivals(now: number): boolean {
    const { unseen, precompile, scenes, opts } = this.p;
    if (!unseen.on || !this.drawn || scenes.underway || now - this.worked.at >= Math.min(ARRIVAL_REST_MS, this.worked.ms / ARRIVAL_SHARE)) return false;
    return !precompile.idle() || opts.voxelLevels?.arriving?.() === true;
  }

  /**
   * A paused game's picture stands still anyway: after a quality change the last one stays until everything in it has
   * its programs again, and nothing is seen to go and come back. No longer than for any precompile, and not in a game
   * that goes on behind the menu, for others play in it.
   */
  private pausedHold(now: number): boolean {
    const { isPaused, drawnSeconds } = this.rt;
    if (isPaused !== true || !this.p.level.warmer.rebuilding()) {
      this.rebuild = null;
      return false;
    }
    this.rebuild ??= { since: now, at: drawnSeconds };
    return drawnSeconds === this.rebuild.at && now - this.rebuild.since < PRECOMPILE_WAIT_MS;
  }

  /** The picture stands still until a quality change is ready. */
  get preparing(): boolean {
    return this.skipped && this.rebuild !== null;
  }

  /** The start's content is still on its way: the first present waits for it. */
  private readonly startHeld = (): boolean => !this.p.models.startIn || this.p.level.clipped?.holdsStart() === true || this.p.sprites?.holdsStart === true;

  /**
   * One frame; `force`: drawn even while a precompile runs (a capture needs this frame's picture). Whatever throws in
   * it is its failed result: the last picture stays, and the page's own frame goes on.
   */
  draw(force: boolean): FrameResult {
    try {
      return this.drawNow(force);
    } catch (e) {
      return this.failed(e);
    }
  }

  private drawNow(force: boolean): FrameResult {
    const p = this.p;
    if (p.state.disposed) return { ok: false, error: adapterError('adapter_disposed', 'adapter is disposed') };
    const frameStart = performance.now();
    motionFrameBegins();
    const renderStart = p.opts.onFrameDrawn !== undefined ? frameStart : 0;
    if (this.firstRenderCallAt === null) this.firstRenderCallAt = renderStart;
    const out: { result: FrameResult } = { result: { ok: true } };
    const renderer = this.liveRenderer(out);
    if (renderer === null) return out.result;
    p.afterReady.follow(renderer as unknown as object);
    // While a precompile runs (or the start's models come in, or what a scene nobody sees yet waits for), a skipped
    // frame does none of the frame's work (the transform sync, the batches): the compile gets the main thread, and the
    // frame after it starts from now.
    const pacer = buildPacerOf(renderer as unknown as object);
    if (!force && (p.precompile.running(performance.now()) || this.leavesToModels(frameStart) || this.leavesToArrivals(frameStart))) {
      this.skipped = true;
      frameArbiter.held();
      pacer.quiet();
      return { ok: true };
    }
    frameArbiter.beginFrame(frameStart);
    frameTurns.begin(this, frameStart);
    const webgpu = p.renderer.backend === 'webgpu';
    const pending: Promise<void>[] = [];
    try {
      staticDrawsFrame(renderer);
      p.pictures.choose(p.pictures.further.length > 0 && takesSeats(renderer));
      P.begin(FS.sync);
      const worldError = this.syncWorld();
      P.end(FS.sync);
      if (worldError !== null) return { ok: false, error: worldError };
      // A scene that comes in unseen is put in its place, all of it, before anything is made for it: what is made for a
      // part of it and the lights there are by then is made again once the rest is there.
      if (!force && p.unseen.on && this.drawn && p.scenes.underway) {
        this.skipped = true;
        frameArbiter.held();
        pacer.quiet();
        return { ok: true };
      }
      p.pictures.follow({ docs: p.entities.docs, graph: p.graph, held: p.held });
      this.stepPresentation(!force && !this.drawn);
      const { camera } = p.pictures.first;
      this.prepareScene(renderer);
      // Shadows on before the draw (and before the precompile below, so the programs are built with
      // them); the first frame with the key light's shadow is its probe: if it throws, shadows go off
      // (soft degradation: the `shadows`/`shadowReason` pair is the diagnostic) and it is drawn again without.
      P.begin(FS.lights);
      const probing = p.lights.beforeFrame(renderer);
      p.surfaceLight?.prepare(renderer);
      p.probes.beforeFrame(renderer as unknown as Parameters<typeof p.probes.beforeFrame>[0], p.pictures.places);
      try {
        p.environment.beforeFrame(renderer, p.environmentFrame);
        for (const q of p.pictures.shown) {
          p.environment.renderer?.setFocus(q.view?.focus ?? null, q.camera);
          p.environment.renderer?.setExposure(q.view?.exposure ?? null, q.view?.autoExposureLoaded === true, q === p.pictures.first ? undefined : q.camera);
        }
      } finally {
        P.end(FS.lights);
      }
      // No present that would build programs in the frame — they are built ahead
      // (renderer.compileAsync) before the first present and after a scene took another's place; frames
      // are skipped meanwhile (the last picture stays). A capture draws regardless.
      // Held draws' shadow programs are built by the key light's and the lamps' shadow passes over them alone. The
      // device makes their pipelines on its own threads; the first picture waits for those of what it shows.
      const shadows = (objects: readonly THREE.Object3D[]): Precompile => {
        const pipelines: Promise<void>[] | null = webgpu ? [] : null;
        p.lights.warmShadowCasters(renderer, p.scene, objects, pipelines);
        p.clusters.warmShadowCasters(renderer, objects, pipelines);
        return pipelines === null || pipelines.length === 0 ? SETTLED_PRECOMPILE : { ...SETTLED_PRECOMPILE, pipelines: Promise.allSettled(pipelines) };
      };
      const unseen = (): boolean => !this.drawn || p.unseen.on;
      const chainPrecompile = unseen() ? () => unseen() && !p.state.disposed && !p.renderer.contextLost && p.renderer.handle?.ready() === true : null;
      // The lights a named voxel world brings join before this frame's programs are built.
      voxelWorldDecalsOf(p.scene)?.beforePrograms?.();
      const stands = !force && this.pausedHold(performance.now());
      const heldByPrecompile =
        !force &&
        (p.precompile.holds(
          this.startHeld,
          p.state.camera === null
            ? null
            : (objects, reason) => {
                // The next picture has all its programs, built for its lights: none goes on under those gone, or with what no
                // lamp needs now, and the light of its sky is there.
                if (reason === 'start' || reason === 'scene' || reason === 'quality') {
                  p.turns.cut();
                  p.environment.renderer?.settle();
                  p.lights.followCamera(p.pictures.cameras);
                  p.clusters.syncLight(true);
                }
                const targetObjects =
                  objects === undefined && (reason === 'start' || reason === 'scene')
                    ? (() => {
                        const deduped = dedupedSceneDrawables(p.scene, camera);
                        return deduped.length > 0 ? deduped : undefined;
                      })()
                    : objects;
                // A lamp that comes near for the first time draws all round it at once: what casts has its programs by then.
                if (unseen() && (reason === 'start' || reason === 'scene')) shadows(dedupedSceneCasters(p.scene, p.level.warmer.representatives()));
                const held = reason !== 'background';
                const sync = !this.drawn && held;
                const target = renderer as unknown as object;
                if (!sync) {
                  this.syncCompileJob = null;
                  setPrecompileSyncBuild(target, false);
                  return p.compileFrame(renderer, targetObjects, held);
                }
                setPrecompileSyncBuild(target, true);
                let job: Precompile;
                try {
                  job = p.compileFrame(renderer, targetObjects, held);
                } catch (e) {
                  this.syncCompileJob = null;
                  setPrecompileSyncBuild(target, false);
                  throw e;
                }
                this.syncCompileJob = job;
                const clearSync = (): void => {
                  if (this.syncCompileJob !== job) return;
                  this.syncCompileJob = null;
                  setPrecompileSyncBuild(target, false);
                };
                void job.done.then(clearSync, clearSync);
                return job;
              },
          shadows,
          chainPrecompile,
        ) || this.passesHold(performance.now()) || stands);
      if (!force && !heldByPrecompile && this.syncCompileJob !== null) {
        this.syncCompileJob = null;
        setPrecompileSyncBuild(renderer as unknown as object, false);
      }
      if (heldByPrecompile) {
        if (probing) p.lights.probeAgain();
        this.skipped = true;
        frameArbiter.held();
        pacer.quiet();
        return { ok: true };
      }
      P.begin(FS.draw);
      if (!force) p.precompile.presented();
      // A capture shows the look as it is now, not the one the frames go on with until the next is ready.
      else p.environment.renderer?.atOnce();
      const deferShadow = this.drawn
        ? (object: THREE.Object3D, done: () => void): void => {
            p.precompile.wantShadows([[object]], true, () => {
              done();
              if (!p.state.disposed) p.opts.onChange?.();
            });
            if (!p.state.disposed) p.opts.onChange?.();
          }
        : undefined;
      this.live = force || !webgpu ? null : { pending, shadows: this.drawn, ...(deferShadow !== undefined ? { deferShadow } : {}) };
      try {
        return this.drawLive(renderer, camera, () => this.present(renderer, camera, probing, frameStart, renderStart));
      } finally {
        this.live = null;
        P.end(FS.draw);
        if (!force) {
          p.turns.frameDrawn();
          // A running game: what works beside the drawing shares what the next frames have left.
          if (p.opts.slicedScenes === true) frameArbiter.shown(performance.now());
          // Programs being built ahead go on in what this frame leaves; those of a scene nobody sees yet have the page.
          p.unseen.presented();
          if (p.unseen.on) pacer.quiet();
          else pacer.frameDrawn(frameStart, frameArbiter.intervalMs ?? 1000 / 60);
          ktx2FrameDrawn(pacer);
        }
      }
    } finally {
      frameArbiter.endFrame();
      this.worked.at = performance.now();
      this.worked.ms = this.worked.at - frameStart;
      this.pendingPipelines += pending.length;
      for (const pipeline of pending) {
        // An on-demand view needs another frame as each variant becomes usable.
        const settled = (): void => {
          this.pendingPipelines -= 1;
          if (!p.state.disposed) p.opts.onChange?.();
        };
        void pipeline.then(settled, settled);
      }
    }
  }

  /** The effects, the materials' time and the models' animation step with the frame (presentation only). */
  private stepPresentation(opening: boolean): void {
    const p = this.p;
    if (p.effects.player !== null) {
      p.effects.player.opening = opening;
      const rt = this.rt as FrameRuntime & { takeEffectRequests?: () => Parameters<typeof p.effects.frame>[0] };
      P.begin(FS.effects);
      const requests = this.waitingEffects.ready(rt.takeEffectRequests?.() ?? []);
      // A fluid's splash rings the ripple field too (whether or not the project has the splash's effect).
      for (const r of requests) if (r.op === 'play' && r.fluid?.kind === 'splash') p.materials.library?.splash(r.position[0] ?? 0, r.position[2] ?? 0, r.fluid.strength);
      p.effects.frame(requests, (id) => p.graph.nodeFor(id), p.state.hiddenIds, rt.isPaused === true, p.state.camera === null ? [] : p.pictures.cameras, (now) => (now - p.clockStart) / 1000, p.renderer.canvas);
      p.effects.prepare(p.afterReady.scenesReady && p.precompile.idle() && p.level.warmer.stats().waiting === 0 && rt.isPaused !== true);
      P.end(FS.effects);
    }
    const library = p.materials.library;
    const seconds = (frameTimeMs() - p.clockStart) / 1000;
    // Water that moves is drawn where the simulation holds it now.
    const moved = (this.rt as FrameRuntime & { takeWaterSurfaces?: () => Float32Array[] }).takeWaterSurfaces?.() ?? [];
    library?.waterMoved(moved, p.state.camera === null ? [] : p.pictures.cameras, seconds);
    if (library !== null && library.animated()) library.tick(seconds, this.rt.drawnSeconds);
    // The sky's clouds on the same clock, along the global wind (still air without materials).
    p.environment.renderer?.driftClouds(seconds, library?.globalWind() ?? STILL_AIR);
  }

  /**
   * The models' animation step for this frame's pictures: the role controllers step, the characters some view or
   * shadow draws are posed where it shows (pose-seen.ts), what hangs swings (hanging-cloth.ts), and the hierarchies of
   * both are composed (their bones and drawables follow).
   */
  private animate(): void {
    const p = this.p;
    const { shown, eyes } = p.pictures;
    P.begin(FS.animation);
    // (Which sets are near enough to be loaded: they take frames to come.)
    if (frameTurns.has(0)) p.models.focusSets(eyes);
    p.models.attachSets(this.drawn);
    const { frustums } = this;
    frustums.length = shown.length;
    shown.forEach(({ camera }, i) => {
      if (camera.parent === null && camera.matrixWorldAutoUpdate) camera.updateMatrixWorld();
      seenFrustum(camera, (frustums[i] ??= new THREE.Frustum()));
    });
    const occlusion = p.occlusion;
    p.models.animate(p.graph, { frustums, keyCover: p.lights.keyShadowCover(), lights: p.clusters.shadowCasterReach(this.poseLights), hiddenWhole: (m) => occlusion.answeredHidden(m), lenses: shown }, this.springView());
    p.graph.poseAnimated(p.models.asBefore);
    P.end(FS.animation);
  }

  /** What the spring joints read of this frame: the clock (still while the game is paused), the views, the wind. */
  private springView(): SpringView {
    const p = this.p;
    const v = this.springs;
    const seconds = (frameTimeMs() - p.clockStart) / 1000;
    if (this.rt.isPaused === true) v.held += seconds - v.at;
    v.at = seconds;
    v.seconds = seconds - v.held;
    v.lenses.length = v.lines = 0;
    for (const { camera, lines } of p.pictures.shown) {
      v.lenses.push(camera.position.x, camera.position.y, camera.position.z, Math.tan((camera.fov * Math.PI) / 360) / (camera.zoom || 1));
      v.lines = Math.max(v.lines, lines);
    }
    const { library } = p.materials;
    v.wind = library === null ? null : { at: (x, z, out) => library.windAtPoint(x, z, seconds, out), most: (x, z) => library.windMostAt(x, z), revision: library.windRevision() };
    return v;
  }

  /** Each picture's size, then everything there is to draw for all of them together, culled. */
  private prepareScene(renderer: AnyRenderer): void {
    const p = this.p;
    const { graph, level, viewCull } = p;
    const { first, shown } = p.pictures;
    const { camera } = first;
    p.lights.followCamera(p.pictures.cameras);
    // The voxel worlds' near ground is each picture's own, and how far it reaches the picture's far plane.
    p.opts.voxelLevels?.seen?.(shown);
    // The follow shadow and the size first — the shadow probe is a real frame (it compiles the scene's
    // pipelines), drawn as the game will draw it.
    for (const q of shown) this.seated(renderer, q, () => q.fit(renderer, p.opts.voxelLevels?.nearReach));
    // Posed once the views and the key light's maps are placed for this frame: what they draw decides who is posed.
    this.animate();
    // What the cameras see decides which texture mips stream in or out (presentation only). Not while a GPU
    // measurement runs: a hidden pass's textures would be let go and read again, their uploads landing in the
    // measured frames.
    P.begin(FS.textures);
    if (!p.gpuLoad.measuring) p.textureRoom?.step(performance.now());
    if (!p.gpuLoad.measuring) p.opts.textureStreamer?.update(p.scene, shown, false, graph.parkedObjects().apart, renderer, batchMembersOf(p.scene));
    P.end(FS.textures);
    P.begin(FS.decals);
    this.decalsBeforeFrame(renderer);
    P.end(FS.decals);
    for (const q of shown) q.report();
    P.begin(FS.level);
    // Splines released and not realized again go now (one realized again kept drawing until its new data is in).
    level.splines.update();
    P.end(FS.level);
    // The static surfaces' light resident round the eyes, and what of it the lights' changes since the last frame
    // made stale.
    P.begin(FS.surfaceLight);
    this.p.surfaceLight?.beforeFrame(renderer, this.p.lights, p.pictures.places, !this.drawn && p.precompile.startWaits(this.startHeld));
    P.end(FS.surfaceLight);
    // Clipped decals follow their surfaces (chunks made, objects realized) and themselves.
    P.begin(FS.decals);
    level.clipped?.beforeFrame();
    P.end(FS.decals);
    // (The near shadows follow the last frame's eye: the view is culled for this one further down.)
    P.begin(FS.copies);
    level.scatter.stored.update(viewCull.view);
    P.end(FS.copies);
    // The light values scripts wrote, then the environment preset blend
    // (the running game's, or the editor's preview) before the draw.
    P.begin(FS.lights);
    this.applyLightOverrides();
    // The fog volume values scripts wrote: the environment frame reads the volumes with them.
    // The interactor values too: the interaction field presses with them this frame.
    const written = this.rt.writtenVisuals?.();
    p.entities.fogVolumeOverrides = written?.fogVolumes ?? NO_FOG_OVERRIDES;
    p.entities.interactorOverrides = written?.interactors ?? NO_INTERACTOR_OVERRIDES;
    // The parts scripts put on characters: a changed slot loads its part (the old one drawn until then).
    p.models.syncParts(written?.parts, (id) => p.entities.docs.get(id)?.components);
    p.environment.applyBlend();
    P.end(FS.lights);
    // The sprites' pictures for these views (before the batches: another picture may be another group).
    P.begin(FS.sprites);
    p.sprites?.frame(renderer as unknown as Parameters<AdapterSprites['frame']>[0], p.pictures.cameras.map((c, i) => ({ camera: c, frustum: this.frustums[i]! })), p.state.hiddenIds, written);
    p.environment.renderer?.setAnimating(movedAnything(graph.writes) || p.materials.library?.animated() === true || p.sprites?.animating() === true);
    P.end(FS.sprites);
    P.begin(FS.materials);
    this.materialsBeforeFrame();
    P.end(FS.materials);
    P.begin(FS.cull);
    this.cullViews(renderer);
    P.end(FS.cull);
    // The local lights' lists for these cameras (after the rooms' walk: a light in a room no portal shows is left out).
    P.begin(FS.lights);
    p.clusters.frame(renderer as unknown as Parameters<typeof p.clusters.frame>[0], p.pictures.cameras, false);
    P.end(FS.lights);
  }

  /** The decal pages that arrived go to the GPU; the projected decals' table and index follow their decals. */
  private decalsBeforeFrame(renderer: AnyRenderer): void {
    const p = this.p;
    const pages = p.materials.decalPages;
    // The canvas says so (an export has no other in-page diagnostics surface).
    if (pages?.upload(renderer as unknown as { initTexture?(t: THREE.Texture): void }) === true && typeof p.renderer.canvas?.setAttribute === 'function') {
      const o = pages.observe();
      p.renderer.canvas.setAttribute('data-tl-decal-pages', `${o.pages}|${o.layers}|${o.bytes}|${o.onGpu}`);
    }
    // Moved, added, spawned by scripts, their images arrived.
    p.materials.projectors?.beforeFrame(renderer as never, this.waitingDecals.ready(this.rt.takeDecalRequests?.() ?? []), (id) => p.graph.node(id) ?? null, this.rt.isPaused === true, p.pictures.places);
  }

  /** Material swaps whose materials have loaded, then the parameters scripts changed, then the looks, which go on copies of what the objects wear (before regrouping). */
  private materialsBeforeFrame(): void {
    const { materials } = this.p;
    if (materials.swaps !== null) materials.swaps.update(this.rt.materialSwaps?.());
    const materialChanges = this.rt.takeMaterialChanges?.() ?? [];
    if (materialChanges.length > 0) {
      materials.runtime?.apply(materialChanges);
      for (const c of materialChanges) this.p.regroupEntity(c.entityId);
    }
    this.looks.sync(this.rt.entityLooks?.());
  }

  /**
   * The stamped objects cut for the pictures' eyes (stamped-draw-cut.ts): the render graph takes the set when it changed;
   * the large plants by the same rule (voxel-plants-draw.ts), both read from the levels the page draws its worlds at
   * where it knows them; ground cover within its world's cover reach (the ground's cover tint by it); the kit pieces to their end. Every distance is the world's resolved draw
   * distances at the level drawn.
   */
  private cutStamped(): void {
    const p = this.p;
    const { eyes } = p.pictures;
    const level = p.qualityControl.level();
    const cut = p.entities.stampCut;
    const levels = p.opts.voxelLevels ?? null;
    // A model's fade runs on the clock: the Scene view, drawing on demand, is asked for frames until it is done.
    applyStampedCut(cut, p.graph, p.opts.models, level, eyes, levels, undefined, () => p.opts.onChange?.());
    const draws = this.cutDraws;
    draws.clear();
    const drawOf = (world: string): ResolvedVoxelDraw | null => (draws.has(world) ? draws.get(world)! : (draws.set(world, cut.reachOf(world, level, (c, l) => resolveVoxelWorld(c, l).draw)), draws.get(world)!));
    const mask = levels === null ? null : { levels, draw: drawOf };
    // The kit pieces end at their world's resolved end (they draw only on level-0 chunks, so the end is the ring's), and
    // the ground takes its cover's colour by its world's cover reach.
    levels?.setDrawEnds?.(drawOf);
    p.level.scatter.plants.update(eyes, (world) => cut.reachOf(world, level), mask);
    const covers = this.cutCovers;
    covers.clear();
    p.level.scatter.cover.setDensity(level.groundCover ?? 1);
    p.level.scatter.cover.setReach((world) => {
      if (!covers.has(world)) covers.set(world, cut.reachOf(world, level, coverReach));
      return covers.get(world)!;
    });
  }

  /** LODs, batches, the view cull, rooms, isolation, what the view holds and its own character, shadow budgets, cover, occlusion, see-through. */
  private cullViews(renderer: AnyRenderer): void {
    const p = this.p;
    const { graph, level, viewCull, batcher } = p;
    const { cameras, shown } = p.pictures;
    const { camera, view } = p.pictures.first;
    // Stamped objects past their world's detail reach leave the scene (their cells are drawn there), before the batches.
    this.cutStamped();
    // The level of detail each LOD draws attached (the batcher and the draw see only that one).
    graph.lodTuning.beginFrame();
    graph.updateLods(cameras);
    if (graph.fadeLevels(cameras)) p.opts.onChange?.();
    // Regroup the repeated objects and copy their matrices (after every transform and look change).
    p.isolation.beforeBatch();
    p.held.mark(view === null ? null : camera);
    p.leftOut.beforeBatch(shown, this.hidden.some);
    level.seeThrough.beforeBatch(shown);
    P.begin(FS.batches);
    if (batcher !== null) {
      batcher.update(camera);
      batcher.upload(renderer as unknown as Parameters<AutoBatcher['upload']>[0]);
    }
    P.end(FS.batches);
    // The palettes of the characters a batch draws, from the bones as posed and moved.
    p.models.realization?.paletteFrame(p.models.asBefore);
    if (batcher === null) {
      updateSceneMatrices(p.scene);
      if (camera.parent === null && camera.matrixWorldAutoUpdate) camera.updateMatrixWorld();
    }
    // Then what each batch, chunk and merged cell has in view leads its draw, and what moved is handed on (copy sets
    // keep their casters where the key light's maps, followed to this camera above, take them).
    viewCull.view.setShadowCover(p.lights.keyShadowCover(), p.clusters.shadowCasterReach(this.poseLights).length > 0);
    viewCull.update(cameras);
    level.movers.update({ eyes: viewCull.view.eyes, count: viewCull.view.eyeCount });
    p.isolation.sweep();
    p.leftOut.hide();
    // Ground cover around the view's eye, and the eye every pass reads distance from (foliage's wind distance).
    P.begin(FS.copies);
    level.scatter.cover.update(viewCull.view);
    P.end(FS.copies);
    // The wind zones where their objects stand now (the wind map round the eye is filled again only when they or the eye's square change).
    p.materials.library?.setWindZones(p.entities.windZonesNow());
    p.materials.library?.setViewEyes({ eyes: viewCull.view.eyes, count: viewCull.view.eyeCount });
    p.materials.library?.setPictures(cameras);
    // The fluid programs draw the costly terms of the level's tier for them (made again only when it changes), the fog its own tier's.
    p.materials.library?.fluid.setTier(p.qualityControl.tier('water'), p.qualityControl.tier('fog'));
    // Then what is hidden behind what is in front of it (what the frustum, the rooms and isolation left drawn, and
    // the cover chosen for this view).
    p.occlusion.update();
    level.seeThrough.update(renderer, shown);
    // The voxel worlds' surfaces drawn together, all but those a decal or a see-through subject has to find on their own.
    // The nearest of them are carved for each picture, as finely as it shows.
    for (const pool of groundPoolsOf(p.scene)) {
      pool.update(viewCull.view, this.ownDraws, renderer);
      pool.carve(renderer as unknown as WebGPURenderer, viewCull.view, shown);
    }
    // What presses into the interaction field, and its pass (after see-through has followed the scripts' subject list).
    P.begin(FS.interaction);
    level.interactors.update(renderer as never, cameras);
    // The ripples on the fluids, from what pressed and what splashed (on the interaction field's clock).
    // Fog's presence field too, from what pressed (only while a density window holds interactive fog).
    p.materials.library?.fluidFrame(renderer as never, cameras, frameTimeMs() / 1000);
    P.end(FS.interaction);
    // Draws made hidden this frame are shown to the precompile below (after every view wrote its draws).
    level.warmer.frame();
    // Merged cells still building in the background, a moved static object waiting to rejoin its cell, or near ground
    // about to be carved: a host drawing on demand draws again.
    let again = batcher?.pending() === true;
    for (const pool of groundPoolsOf(p.scene)) again ||= pool.coming;
    if (again) p.opts.onChange?.();
  }

  /** Draw what `camera` sees: programs that are missing yet are built beside the frames, where these go on (`live`). */
  private drawLive<T>(renderer: AnyRenderer, camera: THREE.Camera, draw: () => T): T {
    const { live } = this;
    return live === null ? draw() : drawWithAsyncPipelines(renderer, this.p.scene, camera, live.pending, draw, live);
  }

  /** The further pictures as they are drawn beside the first (the same list until one comes or goes). */
  private besides(): readonly PictureBeside[] {
    const { pictures } = this.p;
    const { further } = pictures;
    if (this.beside.of !== further) {
      const list = further.map((q) => ({
        camera: q.camera,
        get shown() {
          return pictures.shown.includes(q);
        },
        draw: (draw: () => void) => {
          const renderer = this.p.renderer.current()!;
          this.seated(renderer, q, () => this.drawLive(renderer, q.camera, draw));
          q.drawn += 1;
        },
      }));
      this.beside = { of: further, list };
    }
    // Those that read the same square of the sun's shadow one after another, with the first picture those of its own: each square's map is drawn once.
    const { lights } = this.p;
    return this.beside.list.sort((a, b) => lights.squareOf(b.camera) - lights.squareOf(a.camera));
  }

  /** Draw the pictures: the further ones, then the first. */
  private drawPictures(renderer: AnyRenderer): void {
    const p = this.p;
    const { first } = p.pictures;
    const further = p.pictures.further.length > 0 ? this.besides() : undefined;
    const e = p.environment.renderer;
    if (e !== null) {
      e.render(first.camera, p.gpuLoad.bypassesPost, further, this.enter);
      return;
    }
    for (const q of further ?? []) {
      if (!q.shown) continue;
      q.draw(() => {
        this.enter(q.camera);
        renderer.render(p.scene, q.camera);
      });
    }
    this.enter(first.camera);
    renderer.render(p.scene, first.camera);
  }

  /** The picture `camera` sees is drawn next: what the scene has one of takes what it has for that picture. */
  private readonly enter = (camera: THREE.Camera): void => {
    this.p.clusters.enter(camera);
    this.p.lights.enter(camera);
    this.p.materials.library?.enter(camera);
    this.p.level.voxelDecals.enter?.(camera);
    this.p.effects.enter(camera);
    this.p.sprites?.enter(camera);
  };

  /** Do something to the renderer as `q`'s canvas has it. */
  private seated<T>(renderer: AnyRenderer, q: ScenePicture, act: () => T): T {
    if (q === this.p.pictures.first) return act();
    const canvas = q.canvas.canvas;
    addSeat(renderer, canvas, q.camera);
    return inSeat(renderer, canvas, act);
  }

  /** The size the scene pass draws at: the canvas's at the render scale drawn now. */
  private scenePassSize(renderer: AnyRenderer): [number, number] {
    const size = (renderer as unknown as { getDrawingBufferSize(v: THREE.Vector2): THREE.Vector2 }).getDrawingBufferSize(this.passSize);
    const s = this.p.renderControl.diagnostics().scale;
    return [size.x * s, size.y * s];
  }

  /** The draw, its counts on the canvas, and what follows a drawn frame. */
  private present(renderer: AnyRenderer, camera: THREE.PerspectiveCamera, probing: boolean, frameStart: number, renderStart: number): FrameResult {
    const p = this.p;
    const env = () => p.environment.renderer;
    p.level.clipped?.presented();
    const frameInfo = (renderer as { info?: { render?: { drawCalls: number; triangles: number } } }).info?.render ?? { drawCalls: 0, triangles: 0 };
    const drawsBefore = frameInfo.drawCalls;
    const trianglesBefore = frameInfo.triangles;
    // A capture during a precompile draws with the renderer's own target and outputs (the compile holds the pass's).
    const job = p.precompile.job();
    const draw = (): void => {
      const whole = (): void =>
        putBackOnThrow(renderer as unknown as OwnTargetRenderer, p.scene, () => {
          p.clusters.drawShadows(renderer as unknown as Parameters<typeof p.clusters.drawShadows>[0], camera);
          this.drawPictures(renderer);
        });
      if (job !== null) job.aside(whole);
      else whole();
    };
    try {
      const prevAuto = p.scene.matrixWorldAutoUpdate;
      p.scene.matrixWorldAutoUpdate = false;
      try {
        try {
          draw();
        } catch (e) {
          if (!probing) throw e;
          p.lights.disableShadows(renderer);
          draw();
        }
      } finally {
        p.scene.matrixWorldAutoUpdate = prevAuto;
      }
      this.markFrame(renderer, frameInfo.drawCalls - drawsBefore, frameInfo.triangles - trianglesBefore);
      if (p.gpuLoad.active && job === null) {
        const [w, h] = this.scenePassSize(renderer);
        p.gpuLoad.afterDraw(renderer as never, p.scene, camera, w, h);
      }
    } catch (e) {
      return this.failed(e);
    }
    this.drawn = true;
    this.frames += 1;
    p.sprites?.drawn();
    p.batcher?.drawn();
    p.renderer.gpuErrors.frameDrawn(this.frames);
    p.probes.frameDrawn();
    p.gpuTiming.afterFrame(renderer);
    const drawnAt = performance.now();
    p.gpuLoad.presented(drawnAt, renderer);
    p.renderControl.frameDrawn(env(), drawnAt, drawnAt - frameStart, p.gpuTiming, renderer);
    const scenes = p.scenes;
    scenes.presented();
    // The rest of a scene on its way comes with the frames after this one.
    if (scenes.underway) p.opts.onChange?.();
    if (p.opts.onFrameDrawn !== undefined) {
      const realized = scenes.frameRealized.splice(0);
      try {
        const pre = p.precompile.takeSettled();
        p.opts.onFrameDrawn({ realizedScenes: realized, renderMs: performance.now() - renderStart, firstCallAt: this.firstRenderCallAt ?? renderStart, ...(pre !== null ? { precompile: { startedAt: pre.startedAt, ms: pre.ms } } : {}), draws: this.counts.drawCalls, sceneRevision: scenes.realizedRevision });
      } catch {
        /* a timing hook never breaks a frame */
      }
    }
    return { ok: true };
  }

  /** A frame that throws leaves the picture black or old, and a page may show nothing of the result: each kind once in the console, with where it came from. */
  private failed(e: unknown): FrameResult {
    const text = String(e);
    if (!this.thrown.has(text) && this.thrown.size < THROWN_KEPT) {
      this.thrown.add(text);
      console.error(`[thirdlight] a frame could not be drawn: ${text}`, e);
    }
    return { ok: false, error: adapterError('render_failed', `render failed: ${text}`) };
  }

  /** The MSAA samples and this frame's draw calls on the canvas (the export's only diagnostics surface). */
  private markFrame(renderer: AnyRenderer, draws: number, triangles: number): void {
    const p = this.p;
    const env = p.environment.renderer;
    const samples = env !== null ? env.samples() : renderer.samples;
    const canvas = p.renderer.canvas;
    if (samples !== this.msaaMark && typeof canvas?.setAttribute === 'function') {
      this.msaaMark = samples;
      canvas.setAttribute('data-tl-msaa', String(samples));
    }
    this.counts.drawCalls = Math.max(0, draws);
    this.counts.triangles = Math.max(0, triangles);
    // The exposure drawn (pages without another diagnostics surface: the export); written when it changes.
    const exposure = (renderer as { toneMappingExposure?: number }).toneMappingExposure;
    const mark = typeof exposure === 'number' ? exposure.toFixed(2) : '';
    if (mark !== this.exposureMark && typeof canvas?.setAttribute === 'function') {
      this.exposureMark = mark;
      canvas.setAttribute('data-tl-exposure', mark);
    }
    if (this.counts.drawCalls !== this.drawsMark && typeof canvas?.setAttribute === 'function') {
      this.drawsMark = this.counts.drawCalls;
      canvas.setAttribute('data-tl-draws', String(this.drawsMark));
    }
  }
}
