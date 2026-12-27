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
import type { CameraViewInfo, DrawnLens } from '@thirdlight/runtime';
import { frameArbiter, threadProfiler as P } from '@thirdlight/shared';
import { applyStampedCut, coverReach } from './stamped-draw-cut';

import { PRECOMPILE_STALL_MS } from './adapter-types';
import { putBackOnThrow, type OwnTargetRenderer } from './own-target-draw';
import type { AutoBatcher } from './batching';
import { buildPacerOf } from './build-pacer';
import { CameraSteps } from './camera-steps';
import { drawWithAsyncPipelines, setPrecompileSyncBuild } from './node-builds';
import { dedupedSceneDrawables } from './program-warmer';
import type { AdapterEffects } from './adapter-effects';
import type { AdapterParts } from './adapter-parts';
import type { AdapterSprites, SpritesWritten } from './adapter-sprites';
import { WaitingRequests } from './adapter-scenes';
import type { DecalRequestLike } from './decal-projectors';
import { adapterError, type AdapterError } from './errors';
import { ViewFarPlane } from './far-depth';
import { SETTLED_PRECOMPILE, type Precompile } from './environment-nodes';
import { ktx2FrameDrawn } from './ktx2';
import type { LightValueOverride } from './lights-shadows';
import { resolveVoxelWorld, type FogVolumeOverride, type InteractorOverride, type ResolvedVoxelDraw } from '@thirdlight/project-model';
import type { MaterialMappingLike } from './material-swaps';
import type { PartWritesLike } from './part-writes';
import { takesSeats } from './renderer-seats';
import { setEntityLook } from './node-materials';
import { movedAnything } from './render-graph';
import type { AnyRenderer } from './renderer-factory';
import { groundPoolsOf, type OwnDraws } from './voxel-ground-pool';
import { decalBoxesSince, decalReaches, decalReachStamp, drawsDecals } from './projected-decals';
import { staticDrawsFrame } from './static-draws';
import { updateSceneMatrices } from './scene-matrices';
import { materialVariantsFrame } from './material-variant';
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

/** The hidden set while the runtime hides nothing. */
export const NO_HIDDEN: ReadonlySet<string> = new Set();
/** No fog volume values written (a runtime that writes none). */
const NO_FOG_OVERRIDES: ReadonlyMap<string, FogVolumeOverride> = new Map();
const NO_INTERACTOR_OVERRIDES: ReadonlyMap<string, InteractorOverride> = new Map();

type LookLike = { readonly emissive?: string; readonly emissiveIntensity?: number; readonly tint?: string };
type FrameResult = { ok: true } | { ok: false; error: AdapterError };

/** No wind: the clouds stay where their start puts them. */
/** Kinds of thrown frames reported at most. */
const THROWN_KEPT = 8;
const STILL_AIR = Object.freeze({ dirX: 1, dirZ: 0, speed: 0 });
const sameLook = (a: LookLike, b: LookLike): boolean => a.emissive === b.emissive && a.emissiveIntensity === b.emissiveIntensity && a.tint === b.tint;
const meshCount = (root: THREE.Object3D): number => {
  let n = 0;
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh === true) n += 1;
  });
  return n;
};

/** What the runtime hands the frame beyond the interpolated state (each optional: a runtime may lack it). */
type FrameRuntime = {
  hiddenEntities?: () => ReadonlySet<string>;
  entityLooks?: () => ReadonlyMap<string, LookLike>;
  lightOverrides?: () => ReadonlyMap<string, LightValueOverride>;
  writtenVisuals?: () => SpritesWritten & { readonly fogVolumes: ReadonlyMap<string, FogVolumeOverride>; readonly interactors: ReadonlyMap<string, InteractorOverride>; readonly parts?: PartWritesLike };
  /** (`aim`: where the middle of the view lies in the picture; absent: in its middle.) */
  readCameraView?: (p: number[], r: number[]) => (Pick<DrawnLens, 'fovY' | 'near' | 'far' | 'between'> & { readonly aim?: { readonly x: number; readonly y: number } }) | null;
  setCameraViewport?: (w: number, h: number) => boolean;
  takeDecalRequests?: () => DecalRequestLike[];
  takeMaterialChanges?: () => MaterialRenderChangeLike[];
  materialSwaps?: () => ReadonlyMap<string, MaterialMappingLike>;
  isPaused?: boolean;
  /** The simulation's clock at the moment drawn (absent: no game runs, as in the editor's Scene view). */
  drawnSeconds?: number;
  /** The view on screen: the live camera and what it follows, its auto-exposure and where its target is. */
  cameraView?: () => CameraView | null;
};
type CameraView = Partial<CameraViewInfo>;

export class AdapterFrame {
  /** The hidden set last derived from (the runtime hands out the same set while nothing changes). */
  private hiddenSeen: { set: ReadonlySet<string> | null; size: number; revision: number } = { set: null, size: 0, revision: -1 };
  /** The scene set's `placed` at the last transform sync (a change: every transform is read again). */
  private syncedPlaces = -1;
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
  private readonly reportedViewport: [number, number] = [0, 0];
  private lightOverridesKey = '';
  /** The per-object look overrides shown (ctx.look), with the mesh count they were put on. */
  private readonly shownLooks = new Map<string, { look: LookLike; meshes: number }>();
  private readonly viewPos: number[] = [0, 0, 0];
  private readonly viewRot: number[] = [0, 0, 0, 1];
  private readonly passSize = new THREE.Vector2();
  /** The view's far plane: the lens's, raised to hold the near field's reach. */
  private readonly farPlane = new ViewFarPlane();
  private readonly cameraSteps = new CameraSteps();
  /** The frame's view as the pose test reads it, and the shadowed local lights' reach (scratch). */
  private readonly poseFrustum = new THREE.Frustum();
  private readonly springs: SpringView = { seconds: 0, at: 0, held: 0, eye: new THREE.Vector3(), tanHalf: 1, windAt: null };
  private readonly poseMatrix = new THREE.Matrix4();
  private readonly poseLights: number[] = [];
  private readonly cutDraws = new Map<string, ResolvedVoxelDraw | null>();
  private readonly cutCovers = new Map<string, number | null>();
  private readonly fluidEye: [number, number, number] = [0, 0, 0];
  /** The transform sync for `forEachInterpolated` (one function for the adapter's life): into the world table. */
  private readonly applyInterpolated = (id: string, position: readonly number[], rotation: readonly number[], scale: readonly number[]): void => {
    this.p.graph.world.setLocal(id, position, rotation, scale);
  };

  private readonly ownDraws: OwnDraws = {
    any: () => this.p.level.seeThrough.fading || drawsDecals(this.p.scene),
    of: (o, camera) => (this.p.level.seeThrough.fading && this.p.level.seeThrough.bitsFor(o, camera) !== 0) || decalReaches(this.p.scene, o),
    stamp: () => (this.p.level.seeThrough.fading ? null : decalReachStamp(this.p.scene)),
    changedSince: (stamp) => decalBoxesSince(this.p.scene, stamp),
  };
  private pendingPipelines = 0;
  private syncCompileJob: Precompile | null = null;
  /** Since when the first picture waits for its stored copies alone. */
  private copiesSince: number | null = null;

  get pipelinesReady(): boolean {
    return this.pendingPipelines === 0;
  }

  constructor(private readonly p: AdapterParts) {}

  private get rt(): FrameRuntime {
    return this.p.opts.runtime as FrameRuntime;
  }

  /** A look override is forgotten (its entity was released). */
  forgetLook(id: string): void {
    this.shownLooks.delete(id);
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
      // Only the entities that moved (a runtime that tracks them); every one when entities came, as a newly
      // realized entity starts from its authored transform (a scene that comes a few objects a frame: once all of
      // it is there). Unchanged values change nothing.
      const moved = opts.runtime.forEachMoved?.(this.applyInterpolated);
      const all = moved === undefined || scenes.placed !== this.syncedPlaces;
      this.syncedPlaces = scenes.placed;
      if (moved === false || (all && !opts.runtime.forEachInterpolated(this.applyInterpolated))) {
        return adapterError('render_failed', 'runtime state unavailable: runtime is disposed');
      }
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

  /** The objects the simulation hides disappear (and come back on a restart), with their children. */
  private syncHidden(): void {
    const { graph, level, entities, lights } = this.p;
    const hiddenOwn = this.rt.hiddenEntities?.() ?? NO_HIDDEN;
    const seen = this.hiddenSeen;
    if (hiddenOwn === seen.set && hiddenOwn.size === seen.size && graph.revision === seen.revision) return;
    this.hiddenSeen = { set: hiddenOwn, size: hiddenOwn.size, revision: graph.revision };
    const before = this.p.state.hiddenIds;
    const hidden = (this.p.state.hiddenIds = graph.setHidden(hiddenOwn));
    for (const id of level.splines.ids()) level.splines.setHidden(id, hidden.has(id));
    level.scatter.cover.setMeshesHidden(hidden);
    let lightsTouched = false;
    for (const id of before) if (!hidden.has(id) && lights.has(id)) lightsTouched = true;
    for (const id of hidden) if (!before.has(id) && lights.has(id)) lightsTouched = true;
    // A light object hidden or switched off (or back) changes which lights are on.
    if (lightsTouched) this.p.selectLights();
  }

  /** The view as the runtime's camera brain resolved it (the engine owns the view), interpolated like every transform, and stepped where its camera asks for it. */
  private applyResolvedCamera(view: CameraView | null): void {
    const camera = this.p.state.camera;
    if (camera === null) return;
    const { viewPos, viewRot } = this;
    const lens = this.rt.readCameraView?.(viewPos, viewRot) ?? null;
    if (lens === null) return;
    camera.position.set(viewPos[0]!, viewPos[1]!, viewPos[2]!);
    camera.quaternion.set(viewRot[0]!, viewRot[1]!, viewRot[2]!, viewRot[3]!);
    camera.fov = lens.fovY;
    camera.near = lens.near;
    camera.aim.set(lens.aim?.x ?? 0, lens.aim?.y ?? 0);
    this.farPlane.setLens(camera, lens.far);
    camera.far = lens.far;
    if (view !== null) this.cameraSteps.follow(camera, view, this.p.entities.docs, this.p.graph);
    // What is held in the view goes with this very camera (before anything asks where things stand).
    this.p.held.place(camera, view?.held, lens.between ?? 1);
  }

  /**
   * The simulation's per-object look overrides (ctx.look): applied when one changes, and again when the object's
   * meshes change (a model that finished loading after the override was set); cleared ones give the object its
   * own look back.
   */
  private syncEntityLooks(): void {
    const looks = this.rt.entityLooks?.();
    const shown = this.shownLooks;
    if (looks === undefined || (looks.size === 0 && shown.size === 0)) return;
    const graph = this.p.graph;
    for (const id of [...shown.keys()]) {
      if (looks.has(id)) continue;
      const obj = graph.node(id);
      if (obj !== undefined) setEntityLook(obj, null);
      shown.delete(id);
      this.p.regroupEntity(id);
    }
    for (const [id, look] of looks) {
      const obj = graph.node(id);
      if (obj === undefined) continue;
      const was = shown.get(id);
      const meshes = meshCount(obj);
      if (was !== undefined && sameLook(was.look, look) && was.meshes === meshes) continue;
      setEntityLook(obj, look);
      shown.set(id, { look, meshes });
      this.p.regroupEntity(id);
    }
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
    const handle = renderer.handle;
    if (handle === null) {
      // A further picture of a renderer that is not there yet.
      this.skipped = true;
      return null;
    }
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
    if (renderer.shares && !takesSeats(live)) {
      out.result = { ok: false, error: adapterError('render_unsupported', 'this renderer draws one picture only (several need WebGPU)') };
      return null;
    }
    renderer.adopt(handle, live);
    return live;
  }

  /**
   * The first picture has its stored copies in it: it waits for the programs that pick them, built beside those of the
   * start, as long as for a compile that has stopped moving (these say nothing of how far they are).
   */
  private copiesHold(now: number): boolean {
    return !this.drawn && this.p.occlusion.copiesComing && now - (this.copiesSince ??= now) < PRECOMPILE_STALL_MS;
  }

  /** The start's content is still on its way: the first present waits for it. */
  private readonly startHeld = (): boolean => !this.p.models.startIn || this.p.level.clipped?.holdsStart() === true || this.p.sprites?.holdsStart === true || (this.p.renderer.shares && (!this.p.scenes.whole || this.p.models.setsWait));

  /** A picture goes on that this frame must not hold up: this one's, or those it comes beside. */
  private get goesOn(): boolean {
    return this.drawn || this.p.renderer.joins;
  }

  /**
   * One frame; `force`: drawn even while a precompile runs (a capture needs this frame's picture). Whatever throws in
   * it is its failed result: the last picture stays, and the page's own frame goes on.
   */
  draw(force: boolean): FrameResult {
    try {
      return this.p.renderer.inPicture(() => this.drawNow(force));
    } catch (e) {
      return this.failed(e);
    }
  }

  /** A frame but for its picture (`SceneAdapter.keepUp`). */
  keepUp(exposure: number | null): void {
    try {
      this.p.renderer.inPicture(() => this.drawNow(false, true));
      if (exposure !== null) this.p.environment.renderer?.exposeFrom(exposure);
    } catch (e) {
      this.failed(e);
    }
  }

  private drawNow(force: boolean, unseen = false): FrameResult {
    const p = this.p;
    if (p.state.disposed) return { ok: false, error: adapterError('adapter_disposed', 'adapter is disposed') };
    // A frame with further pictures began with the first of them.
    const frameStart = frameArbiter.startedAt ?? performance.now();
    const renderStart = p.opts.onFrameDrawn !== undefined ? frameStart : 0;
    if (this.firstRenderCallAt === null) this.firstRenderCallAt = renderStart;
    const out: { result: FrameResult } = { result: { ok: true } };
    const renderer = this.liveRenderer(out);
    if (renderer === null) return out.result;
    p.afterReady.follow(renderer as unknown as object);
    // While a precompile runs, a skipped frame does none of the frame's work (the transform
    // sync, the batches): the compile gets the main thread, and the frame after it starts from now.
    // What is built between frames waits for those of the renderer's own adapter: a further picture that is held holds no other.
    const pacer = p.renderer.shares ? null : buildPacerOf(renderer as unknown as object);
    if (!force && p.precompile.running(performance.now())) {
      this.skipped = true;
      frameArbiter.held();
      pacer?.quiet();
      return { ok: true };
    }
    frameArbiter.beginFrame(frameStart);
    const webgpu = p.renderer.backend === 'webgpu';
    const pending: Promise<void>[] = [];
    try {
      staticDrawsFrame(renderer);
      materialVariantsFrame(renderer);
      P.begin(FS.sync);
      const worldError = this.syncWorld();
      P.end(FS.sync);
      if (worldError !== null) return { ok: false, error: worldError };
      const view = this.rt.cameraView?.() ?? null;
      this.applyResolvedCamera(view);
      this.syncEntityLooks();
      this.stepPresentation();
      const camera = p.state.camera!;
      this.prepareView(renderer, camera, view);
      // Shadows on before the draw (and before the precompile below, so the programs are built with
      // them); the first frame with the key light's shadow is its probe: if it throws, shadows go off
      // (soft degradation: the `shadows`/`shadowReason` pair is the diagnostic) and it is drawn again without.
      P.begin(FS.lights);
      const probing = p.lights.beforeFrame(renderer);
      p.surfaceLight?.prepare(renderer);
      p.probes.beforeFrame(renderer as unknown as Parameters<typeof p.probes.beforeFrame>[0], camera);
      try {
        p.environment.renderer?.setFocus(view?.focus ?? null);
        p.environment.beforeFrame(renderer, p.environmentFrame);
        p.environment.renderer?.setExposure(view?.exposure ?? null, view?.autoExposureLoaded === true);
      } finally {
        P.end(FS.lights);
      }
      // No present that would build programs in the frame — they are built ahead
      // (renderer.compileAsync) before the first present and after a scene took another's place; frames
      // are skipped meanwhile (the last picture stays). A capture draws regardless.
      // Held draws' shadow programs are built by the key light's and the lamps' shadow passes over them alone. Before
      // the first picture their pipelines are made at once: nothing is seen to stand still, and it has its shadows.
      // (One can begin in a task of its own, after the last one's end: the renderer is in its first picture's hands then.)
      const shadows = (objects: readonly THREE.Object3D[]): Precompile => p.renderer.inPicture(() => {
        const pipelines: Promise<void>[] | null = this.goesOn && webgpu ? [] : null;
        p.lights.warmShadowCasters(renderer, p.scene, objects, pipelines);
        p.clusters.warmShadowCasters(renderer, objects, pipelines);
        return pipelines === null || pipelines.length === 0 ? SETTLED_PRECOMPILE : { ...SETTLED_PRECOMPILE, pipelines: Promise.allSettled(pipelines) };
      });
      const chainPrecompile = this.goesOn ? null : () => !this.drawn && !p.state.disposed && !p.renderer.contextLost && p.renderer.handle?.ready() === true;
      // The lights a named voxel world brings join before this frame's programs are built.
      voxelWorldDecalsOf(p.scene)?.beforePrograms?.();
      const heldByPrecompile =
        !force &&
        (p.precompile.holds(
          this.startHeld,
          p.state.camera === null
            ? null
            : (objects, reason) => p.renderer.inPicture(() => {
                // The next picture has all its programs, built for its lights: none goes on under those gone, or with what no
                // lamp needs now, and the light of its sky is there.
                if (reason === 'start' || reason === 'scene' || reason === 'quality') {
                  p.turns.cut();
                  p.environment.renderer?.settle();
                  p.lights.followCamera(camera);
                  p.clusters.syncLight(true);
                }
                const targetObjects =
                  objects === undefined && (reason === 'start' || reason === 'scene')
                    ? (() => {
                        const deduped = dedupedSceneDrawables(p.scene, camera);
                        return deduped.length > 0 ? deduped : undefined;
                      })()
                    : objects;
                const sync = !this.drawn && reason !== 'background' && pacer !== null;
                const target = renderer as unknown as object;
                if (!sync) {
                  this.syncCompileJob = null;
                  // (A further picture leaves it as the renderer's own adapter has it.)
                  if (pacer !== null) setPrecompileSyncBuild(target, false);
                  return p.compileFrame(renderer, targetObjects);
                }
                setPrecompileSyncBuild(target, true);
                let job: Precompile;
                try {
                  job = p.compileFrame(renderer, targetObjects);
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
              }),
          shadows,
          chainPrecompile,
        ) || this.copiesHold(performance.now()));
      if (!force && !heldByPrecompile && this.syncCompileJob !== null) {
        this.syncCompileJob = null;
        setPrecompileSyncBuild(renderer as unknown as object, false);
      }
      if (heldByPrecompile) {
        if (probing) p.lights.probeAgain();
        this.skipped = true;
        frameArbiter.held();
        pacer?.quiet();
        return { ok: true };
      }
      if (unseen) {
        if (probing) p.lights.probeAgain();
        return { ok: true };
      }
      P.begin(FS.draw);
      if (!force) p.precompile.presented();
      // A capture shows the look as it is now, not the one the frames go on with until the next is ready.
      else p.environment.renderer?.atOnce();
      const present = () => this.present(renderer, camera, probing, frameStart, renderStart);
      try {
        return force || !webgpu ? present() : drawWithAsyncPipelines(renderer, p.scene, camera, pending, present, { shadows: this.goesOn });
      } finally {
        P.end(FS.draw);
        if (!force) {
          p.turns.frameDrawn();
          // A running game: what works beside the drawing shares what the next frames have left.
          if (p.opts.slicedScenes === true) frameArbiter.shown(performance.now());
          // Programs being built ahead go on in what this frame leaves.
          if (pacer !== null) {
            pacer.frameDrawn(frameStart, frameArbiter.intervalMs ?? 1000 / 60);
            ktx2FrameDrawn(pacer);
          }
        }
      }
    } finally {
      frameArbiter.endFrame();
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
  private stepPresentation(): void {
    const p = this.p;
    if (p.effects.player !== null) {
      const rt = this.rt as FrameRuntime & { takeEffectRequests?: () => Parameters<typeof p.effects.frame>[0] };
      P.begin(FS.effects);
      const requests = this.waitingEffects.ready(rt.takeEffectRequests?.() ?? []);
      // A fluid's splash rings the ripple field too (whether or not the project has the splash's effect).
      for (const r of requests) if (r.op === 'play' && r.fluid?.kind === 'splash') p.materials.library?.ripples.splash(r.position[0] ?? 0, r.position[2] ?? 0, r.fluid.strength);
      p.effects.frame(requests, (id) => p.graph.nodeFor(id), p.state.hiddenIds, rt.isPaused === true, p.state.camera, (now) => (now - p.clockStart) / 1000, p.renderer.canvas);
      p.effects.prepare(p.afterReady.scenesReady && p.precompile.idle() && p.level.warmer.stats().waiting === 0 && rt.isPaused !== true);
      P.end(FS.effects);
    }
    const library = p.materials.library;
    const seconds = (frameTimeMs() - p.clockStart) / 1000;
    if (library !== null && library.animated()) library.tick(seconds, this.rt.drawnSeconds);
    // The sky's clouds on the same clock, along the global wind (still air without materials).
    p.environment.renderer?.driftClouds(seconds, library?.globalWind() ?? STILL_AIR);
  }

  /**
   * The models' animation step for this frame's view, a picture of so many `lines`: the role controllers step, the
   * characters some view or shadow draws are posed where it shows (pose-seen.ts) and their hierarchies composed (their
   * bones and drawables follow the clips).
   */
  private animate(camera: THREE.PerspectiveCamera, lines: number): void {
    const p = this.p;
    P.begin(FS.animation);
    p.models.focusSets(camera.position);
    p.models.attachSets(this.goesOn);
    if (camera.parent === null && camera.matrixWorldAutoUpdate) camera.updateMatrixWorld();
    this.poseFrustum.setFromProjectionMatrix(this.poseMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), camera.coordinateSystem, (camera as { reversedDepth?: boolean }).reversedDepth === true);
    const occlusion = p.occlusion;
    p.models.animate(p.graph, { frustum: this.poseFrustum, keyCover: p.lights.keyShadowCover(), lights: p.clusters.shadowCasterReach(this.poseLights), hiddenWhole: (m) => occlusion.answeredHidden(m), lens: { camera, lines } }, this.springView(camera));
    p.graph.poseAnimated(p.models.skipped);
    P.end(FS.animation);
  }

  /** What the characters' spring joints read of this frame: the clock (still while the game is paused), the view, the wind. */
  private springView(camera: THREE.PerspectiveCamera): SpringView {
    const p = this.p;
    const v = this.springs;
    const seconds = (frameTimeMs() - p.clockStart) / 1000;
    if (this.rt.isPaused === true) v.held += seconds - v.at;
    v.at = seconds;
    v.seconds = seconds - v.held;
    v.eye.setFromMatrixPosition(camera.matrixWorld);
    v.tanHalf = Math.tan((camera.fov * Math.PI) / 360) / (camera.zoom || 1);
    v.windAt = p.materials.library === null ? null : (x, z, out) => p.materials.library!.windAtPoint(x, z, seconds, out);
    return v;
  }

  /** The canvas size, then everything each view draws for this camera, culled. */
  private prepareView(renderer: AnyRenderer, camera: THREE.PerspectiveCamera, view: CameraView | null): void {
    const p = this.p;
    const { graph, level, viewCull } = p;
    p.lights.followCamera(camera);
    // The follow shadow and the size first — the shadow probe is a real frame (it compiles the scene's
    // pipelines), drawn as the game will draw it.
    const [w, h] = p.renderer.fit(renderer);
    camera.aspect = w / h;
    // A voxel world's near field is drawn to its cover's reach whatever the lens's far plane: the far field's depth is
    // the camera's own only up to its split (far-depth.ts), and a near surface past the split loses to the far hits behind it.
    const reach = p.opts.voxelLevels?.nearReach?.(camera.position.x, camera.position.y, camera.position.z) ?? null;
    this.farPlane.apply(camera, reach);
    camera.updateProjectionMatrix();
    // Posed once the view and the key light's maps are placed for this frame: what they draw decides who is posed.
    this.animate(camera, h * renderer.getPixelRatio());
    // What the camera sees decides which texture mips stream in or out (presentation only). Not while a GPU
    // measurement runs: a hidden pass's textures would be let go and read again, their uploads landing in the
    // measured frames.
    P.begin(FS.textures);
    if (!p.gpuLoad.measuring) p.opts.textureStreamer?.update(p.scene, camera, h * renderer.getPixelRatio(), false, graph.parkedObjects(), renderer);
    P.end(FS.textures);
    P.begin(FS.decals);
    this.decalsBeforeFrame(renderer);
    P.end(FS.decals);
    // The viewport the view is drawn in (screen↔world projection in scripts uses its aspect).
    if (w !== this.reportedViewport[0] || h !== this.reportedViewport[1]) {
      this.reportedViewport[0] = w;
      this.reportedViewport[1] = h;
      this.rt.setCameraViewport?.(w, h);
    }
    P.begin(FS.level);
    // Splines released and not realized again go now (one realized again kept drawing until its new data is in).
    level.splines.update();
    P.end(FS.level);
    // The static surfaces' light resident round the eye (what the views above hold now), and what of it the
    // lights' changes since the last frame made stale.
    P.begin(FS.surfaceLight);
    this.p.surfaceLight?.beforeFrame(renderer, this.p.lights, viewCull.view.eye, !this.goesOn && p.precompile.startWaits(this.startHeld));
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
    // The sprites' pictures for this view (before the batches: another picture may be another group).
    P.begin(FS.sprites);
    p.sprites?.frame(renderer as unknown as Parameters<AdapterSprites['frame']>[0], { camera, frustum: this.poseFrustum, hidden: p.state.hiddenIds }, written);
    p.environment.renderer?.setAnimating(movedAnything(graph.writes) || p.materials.library?.animated() === true || p.sprites?.animating() === true);
    P.end(FS.sprites);
    P.begin(FS.materials);
    this.materialsBeforeFrame();
    P.end(FS.materials);
    P.begin(FS.cull);
    this.cullView(renderer, camera, view);
    P.end(FS.cull);
    // The local lights' lists for this camera (after the rooms' walk: a light in a room no portal shows is left out).
    P.begin(FS.lights);
    p.clusters.frame(renderer as unknown as Parameters<typeof p.clusters.frame>[0], camera);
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
    p.materials.projectors?.beforeFrame(renderer as never, this.waitingDecals.ready(this.rt.takeDecalRequests?.() ?? []), (id) => p.graph.node(id) ?? null, this.rt.isPaused === true);
  }

  /** Material swaps whose materials have loaded, then the parameters scripts changed (before regrouping). */
  private materialsBeforeFrame(): void {
    const { materials } = this.p;
    if (materials.swaps !== null) materials.swaps.update(this.rt.materialSwaps?.());
    const materialChanges = this.rt.takeMaterialChanges?.() ?? [];
    if (materialChanges.length > 0) {
      materials.runtime?.apply(materialChanges);
      for (const c of materialChanges) this.p.regroupEntity(c.entityId);
    }
  }

  /**
   * The stamped objects cut for this camera (stamped-draw-cut.ts): the render graph takes the set when it changed;
   * the large plants by the same rule (voxel-plants-draw.ts), both read from the levels the page draws its worlds at
   * where it knows them; ground cover within its world's cover reach (the ground's cover tint by it); the kit pieces to their end. Every distance is the world's resolved draw
   * distances at the level drawn.
   */
  private cutStamped(camera: THREE.PerspectiveCamera): void {
    const p = this.p;
    const level = p.qualityControl.level();
    const cut = p.entities.stampCut;
    const levels = p.opts.voxelLevels ?? null;
    // A model's fade runs on the clock: the Scene view, drawing on demand, is asked for frames until it is done.
    applyStampedCut(cut, p.graph, p.opts.models, level, camera, levels, undefined, () => p.opts.onChange?.());
    const eye = camera.matrixWorld.elements;
    const draws = this.cutDraws;
    draws.clear();
    const drawOf = (world: string): ResolvedVoxelDraw | null => (draws.has(world) ? draws.get(world)! : (draws.set(world, cut.reachOf(world, level, (c, l) => resolveVoxelWorld(c, l).draw)), draws.get(world)!));
    const mask = levels === null ? null : { levels, draw: drawOf };
    // The kit pieces end at their world's resolved end (they draw only on level-0 chunks, so the end is the ring's), and
    // the ground takes its cover's colour by its world's cover reach.
    levels?.setDrawEnds?.(drawOf);
    p.level.scatter.plants.update(eye[12]!, eye[14]!, (world) => cut.reachOf(world, level), mask);
    const covers = this.cutCovers;
    covers.clear();
    p.level.scatter.cover.setReach((world) => {
      if (!covers.has(world)) covers.set(world, cut.reachOf(world, level, coverReach));
      return covers.get(world)!;
    });
  }

  /** LODs, batches, the view cull, rooms, isolation, what the view holds and its own character, shadow budgets, cover, occlusion, see-through. */
  private cullView(renderer: AnyRenderer, camera: THREE.PerspectiveCamera, view: CameraView | null): void {
    const p = this.p;
    const { graph, level, viewCull, batcher } = p;
    // Stamped objects past their world's detail reach leave the scene (their cells are drawn there), before the batches.
    this.cutStamped(camera);
    // The level of detail each LOD draws attached (the batcher and the draw see only that one).
    graph.lodTuning.beginFrame();
    graph.updateLods(camera);
    // Regroup the repeated objects and copy their matrices (after every transform and look change).
    p.isolation.beforeBatch();
    p.held.mark(view === null ? null : camera);
    p.leftOut.beforeBatch(view?.leftOut);
    level.seeThrough.beforeBatch(camera);
    P.begin(FS.batches);
    if (batcher !== null) {
      batcher.update(camera);
      batcher.upload(renderer as unknown as Parameters<AutoBatcher['upload']>[0]);
    }
    P.end(FS.batches);
    // The palettes of the characters a batch draws, from the bones as posed and moved.
    p.models.realization?.paletteFrame(p.models.skipped);
    if (batcher === null) {
      updateSceneMatrices(p.scene);
      if (camera.parent === null && camera.matrixWorldAutoUpdate) camera.updateMatrixWorld();
    }
    // Then what each batch, chunk and merged cell has in view leads its draw, and what moved is handed on (copy sets
    // keep their casters where the key light's maps, followed to this camera above, take them).
    viewCull.view.setShadowCover(p.lights.keyShadowCover(), p.clusters.shadowCasterReach(this.poseLights).length > 0);
    viewCull.update(camera);
    level.movers.update();
    p.isolation.sweep();
    p.leftOut.hide();
    // Ground cover around the view's eye, and the eye every pass reads distance from (foliage's wind distance).
    P.begin(FS.copies);
    level.scatter.cover.update(viewCull.view);
    P.end(FS.copies);
    // The wind zones where their objects stand now (the wind map round the eye is filled again only when they or the eye's square change).
    p.materials.library?.setWindZones(p.entities.windZonesNow());
    p.materials.library?.setViewEye(viewCull.view.eye[0]!, viewCull.view.eye[1]!, viewCull.view.eye[2]!);
    // The fluid programs draw the costly terms the view's lighting tier has (made again only when it changes).
    p.materials.library?.fluid.setTier(p.qualityControl.tier());
    // Then what is hidden behind what is in front of it (what the frustum, the rooms and isolation left drawn, and
    // the cover chosen for this view).
    p.occlusion.update();
    level.seeThrough.update(renderer, camera);
    // The voxel worlds' surfaces drawn together, all but those a decal or a see-through subject has to find on their own.
    for (const pool of groundPoolsOf(p.scene)) pool.update(viewCull.view, this.ownDraws);
    // What presses into the interaction field, and its pass (after see-through has followed the scripts' subject list).
    P.begin(FS.interaction);
    level.interactors.update(renderer as never, camera);
    // The ripples on the fluids, from what pressed and what splashed (on the interaction field's clock).
    // Fog's presence field too, from what pressed (only while a density window holds interactive fog).
    this.fluidEye[0] = viewCull.view.eye[0]!;
    this.fluidEye[1] = viewCull.view.eye[1]!;
    this.fluidEye[2] = viewCull.view.eye[2]!;
    p.materials.library?.fluidFrame(renderer as never, this.fluidEye, frameTimeMs() / 1000);
    P.end(FS.interaction);
    // Draws made hidden this frame are shown to the precompile below (after every view wrote its draws).
    level.warmer.frame();
    // Merged cells still building in the background, or a moved static object waiting to rejoin its cell: a host drawing on demand draws again.
    if (batcher?.pending() === true) p.opts.onChange?.();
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
      const render = (): void => {
        const e = env();
        if (e !== null) e.render(camera, p.gpuLoad.bypassesPost);
        else renderer.render(p.scene, camera);
      };
      const whole = (): void => putBackOnThrow(renderer as unknown as OwnTargetRenderer, p.scene, render);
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
    if (!p.renderer.shares) p.gpuTiming.afterFrame(renderer);
    const drawnAt = performance.now();
    p.gpuLoad.presented(drawnAt, renderer);
    p.renderControl.frameDrawn(env(), drawnAt, drawnAt - frameStart, p.gpuTiming);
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
