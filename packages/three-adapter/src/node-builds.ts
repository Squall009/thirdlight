/**
 * Node programs and pipelines kept across a re-bake, and what three builds
 * marked for the perf harness.
 *
 * three r186 shares a node build (and a pipeline, and a shader program)
 * between render objects with the same material and vertex layout, but
 * forgets it the moment its last user goes. An edit that makes objects again
 * (a terrain or spline re-bake: scatter sets, ground-cover squares, the
 * spline's mesh, the terrain's draws) drops the old objects before the new
 * ones are first drawn, so each new object built its program from scratch:
 * 10–28 ms of main thread per build, about 80–100 ms a re-bake, in frames
 * that should take 8. Here a build whose last user went is kept
 * {@link RELEASED_BUILD_KEEP_MS} longer (as are the pipelines and programs
 * three would release), so the object made in its place reuses it; one not
 * wanted again in that time is released as three would have. The pipelines and
 * programs let go last are kept past it ({@link RELEASED_PIPELINES_KEPT}).
 *
 * A build whose last user is a held instance set's draw is kept longer while
 * a pin asks for it ({@link pinBuilds}: the page's scenes are loaded), so a
 * walk back to props let go meanwhile builds nothing again.
 *
 * Marks: every node program built and every render pipeline made, timed
 * (`tl:node-build`, `tl:pipeline`, detail: object, material, ms, and
 * `ahead` when a precompile or a warm pass made it rather than a drawn
 * frame), which the perf harness reads per window to show what still builds
 * (kept bounded: `perf-marks.ts`).
 *
 * Private API of the pinned three version (`_nodes`, `_pipelines`), guarded:
 * missing, nothing is installed.
 */
import type * as THREE from 'three';

import { buildPacerOf } from './build-pacer';
import { beforeProgram } from './draw-hooks';
import { noteLeftOut, type PipelineRecord } from './left-out-draws';
import { perfMark } from './perf-marks';
import { resumePreCompile } from './precompile-turns';

/** The mark of a node program built (detail: object, material, ms). */
export const NODE_BUILD_MARK = 'tl:node-build';
/** The mark of a render pipeline made (detail: object, material, ms). */
export const PIPELINE_MARK = 'tl:pipeline';
/**
 * How long (ms) a node build, pipeline or program no object uses any more is
 * kept for one made in its place: a re-bake's new objects are drawn within a
 * second or two of the old ones going (the command's round trip, the blobs
 * read, the sets prepared on a worker). A level that follows another has the
 * last of what it brings, its characters, in the picture ten to twenty
 * seconds after the first was let go, and what a scene shows once to have
 * every program built is let go for the level that needs them.
 */
export const RELEASED_BUILD_KEEP_MS = 30_000;

/**
 * How many pipelines no object uses are kept past {@link RELEASED_BUILD_KEEP_MS} (and twice as many programs, a
 * pipeline having two), those let go last: they hold no object, geometry or picture, only a program's text and what
 * the GPU made of it. What is drawn now and then (a part broken off minutes into a level) then has its pipeline in the
 * frame it is first drawn; made again, it would be left out of the frames until the GPU has it.
 */
export const RELEASED_PIPELINES_KEPT = 256;

/**
 * How many node builds no object uses are kept past {@link RELEASED_BUILD_KEEP_MS} while their scenes stay, those let
 * go last. A loading screen builds what a level is made of, and most of it is seen minutes later: a wall's material
 * once somebody walks in, a pane's edge once it breaks. Built again then it is 10 to 20 ms of the page in one picture.
 * A build holds its material's nodes, so they go with the scenes ({@link pinBuilds}' release): with the second let go
 * since, as a menu's scene goes when the level begins, whose materials are often those the menu made ready.
 */
export const RELEASED_BUILDS_KEPT = 512;

/**
 * The page flag that shortens the hold (`?buildKeep=<ms>`, 0 up to RELEASED_BUILD_KEEP_MS): a leak test
 * that waits for every released program to really go waits the hold out after each loop; with a short hold
 * the same hold, sweep and release run, sooner.
 */
export const BUILD_KEEP_URL_PARAM = 'buildKeep';

/** The hold a page's query string asks for (ms; RELEASED_BUILD_KEEP_MS when absent or not a number). */
export function buildKeepFromUrl(search: string): number {
  const raw = new URLSearchParams(search).get(BUILD_KEEP_URL_PARAM);
  const v = raw === null || raw === '' ? Number.NaN : Number(raw);
  return Number.isFinite(v) && v >= 0 ? Math.min(RELEASED_BUILD_KEEP_MS, Math.round(v)) : RELEASED_BUILD_KEEP_MS;
}

interface RenderObjectLike {
  dispose?(): void;
  readonly isRenderObject?: boolean;
  /** Its pipeline, once one was asked for. */
  readonly pipeline?: object | null;
  readonly object?: { readonly name?: string; readonly material?: unknown } | null;
  readonly material?: { readonly name?: string; readonly type?: string; readonly isShadowPassMaterial?: boolean; readonly version?: number } | null;
  /** The material's version when it was last looked at. */
  version?: number | undefined;
  readonly camera?: object;
  readonly scene?: { readonly overrideMaterial?: unknown } | null;
  readonly passId?: unknown;
  /** The pass it is drawn in; `mrt`: what that writes besides its colour. */
  readonly context?: { readonly mrt?: { readonly outputNodes?: object } | null } | null;
  initialCacheKey?: unknown;
  initialNodesCacheKey?: unknown;
  getDynamicCacheKey?(): unknown;
  /** The key as the object's material, geometry and lights are now. */
  getCacheKey?(): unknown;
  getMaterialCacheKey?(): unknown;
  readonly initialGeometryCacheKey?: unknown;
  getGeometryCacheKey?(): unknown;
  readonly lightsNode?: unknown;
}

/** A node program a drawn frame built (not a precompile): its material's name and the pass it was built for. */
export interface FrameBuild {
  readonly material: string;
  /** `shadow` (a shadow map's), `override` (another override material's), three's pass id (`backSide`), else `colour`. */
  readonly pass: string;
}

/** Warm passes running now ({@link buildingAhead}): what they build is built ahead, not by a frame that draws it. */
let aheadDepth = 0;
/** Where the warm pass running now hands the pipelines it asks for (null: each is made before the pass goes on). */
let aheadPipelines: Promise<void>[] | null = null;

/**
 * Run `pass`, a real pass drawn only to build its draws' programs (a shadow pass over held draws alone): what it builds
 * is marked ahead, not as a drawn frame's build. With `pipelines` the driver makes the render pipelines on its own
 * threads, each there once its promise in the list settles; without, the GPU process makes them where the pass asks,
 * and every frame waits for it meanwhile.
 */
export function buildingAhead<T>(pass: () => T, pipelines: Promise<void>[] | null = null): T {
  const outer = aheadPipelines;
  aheadDepth += 1;
  aheadPipelines = pipelines;
  try {
    return pass();
  } finally {
    aheadDepth -= 1;
    aheadPipelines = outer;
  }
}

/** Who hears of the node programs a renderer's drawn frames build ({@link listenFrameBuilds}). */
const frameBuildListeners = new WeakMap<object, Set<(b: FrameBuild) => void>>();

/** Who hears when {@link installBuildReuse} finally evicts a node build or pipeline ({@link listenBuildReleased}). */
const buildReleasedListeners = new WeakMap<object, Set<(object: unknown) => void>>();

/** Pipelines whose async failure has already been logged once. */
const reportedFailedPipelines = new WeakSet<object>();
/** Materials the device refused a program of: what draws with one draws nothing. */
const refusedMaterials = new WeakSet<object>();

/** Whether the device refused a program built for `material` (over one of its limits): draws with it leave a hole. */
export function programRefused(material: object): boolean {
  return refusedMaterials.has(material);
}

/** `material`'s program was refused ({@link programRefused}). */
export function markRefused(material: object): void {
  refusedMaterials.add(material);
}

/**
 * Hear when a renderer's build reuse drops a node build or releases a pipeline
 * after its hold ends, so caches keyed by structural shader identity can
 * forget entries three no longer holds.
 */
export function listenBuildReleased(renderer: object, fn: (object: unknown) => void): () => void {
  let set = buildReleasedListeners.get(renderer);
  if (set === undefined) buildReleasedListeners.set(renderer, (set = new Set()));
  set.add(fn);
  return () => void set.delete(fn);
}

/**
 * Hear of every node program a drawn frame of `renderer` builds from now on (one its marks are installed on;
 * {@link installBuildMarks}): what a program built after the scene was ready is named by. Returns the way to stop.
 */
export function listenFrameBuilds(renderer: object, fn: (b: FrameBuild) => void): () => void {
  let set = frameBuildListeners.get(renderer);
  if (set === undefined) frameBuildListeners.set(renderer, (set = new Set()));
  set.add(fn);
  return () => void set.delete(fn);
}

/** What a render object's build is named by: the drawn material (the object's own in a shadow pass) and the pass. */
export function frameBuildOf(ro: RenderObjectLike): FrameBuild {
  const m = ro.material;
  const own = ro.object?.material as { name?: string; type?: string } | undefined;
  const named = (x: { name?: string; type?: string } | null | undefined): string => x?.name || x?.type || '';
  if (m?.isShadowPassMaterial === true) return { material: named(own), pass: 'shadow' };
  if (ro.scene?.overrideMaterial != null) return { material: named(own), pass: 'override' };
  return { material: named(m), pass: typeof ro.passId === 'string' && ro.passId !== '' ? ro.passId : 'colour' };
}

interface BuildStateLike {
  usedTimes: number;
}

interface NodeManagerLike {
  updateForRender?(ro: RenderObjectLike): void;
  getForRender(ro: RenderObjectLike, yieldFn?: unknown): unknown;
  getForRenderCacheKey?(ro: RenderObjectLike): unknown;
  getCacheKey?(scene: unknown, lightsNode: unknown): unknown;
  nodeBuilderCache?: Map<unknown, unknown>;
  get(o: object): { nodeBuilderState?: BuildStateLike };
  delete(o: object): unknown;
}

interface UsedLike {
  usedTimes: number;
  readonly cacheKey?: unknown;
  readonly code?: unknown;
  readonly stage?: string;
}

interface PipelinesLike {
  getForRender?(ro: RenderObjectLike, promises?: Promise<void>[] | null): unknown;
  _getRenderPipeline(ro: RenderObjectLike, ...rest: unknown[]): unknown;
  /** Asked of each draw: one whose pipeline is not there is left out of the pass. */
  isReady?(ro: RenderObjectLike): boolean;
  _releasePipeline(pipeline: UsedLike): unknown;
  _releaseProgram(program: UsedLike): unknown;
  caches?: Map<unknown, unknown>;
  programs?: Record<string, Map<unknown, unknown>>;
}

type RendererLike = {
  _nodes?: NodeManagerLike | null;
  _pipelines?: PipelinesLike | null;
  _renderObjectDirect?: (object: THREE.Object3D, material: THREE.Material, scene: THREE.Scene, camera: THREE.Camera, lightsNode: unknown, group: unknown, clippingContext: unknown, passId: unknown) => void;
  __tlBuildMarks?: true;
  __tlBuildReuse?: true;
} | null | undefined;

/** A mark's detail; `ahead`: made by a precompile (three's asynchronous build), not by a frame drawing the object. */
const detailOf = (ro: RenderObjectLike, ms: number, ahead: boolean): { object: string; material: string; ms: number; ahead?: true } => ({ object: ro.object?.name ?? '', material: ro.material?.name || ro.material?.type || '', ms: Math.round(ms * 100) / 100, ...(ahead ? { ahead: true as const } : {}) });

/** What the key of a program a frame built is made of: which part changed tells a scene's change from an object's. */
const keyPartsOf = (nodes: NodeManagerLike, ro: RenderObjectLike): { sceneKey?: unknown; materialKey?: unknown } => ({
  sceneKey: nodes.getCacheKey?.(ro.scene, ro.lightsNode),
  materialKey: ro.getMaterialCacheKey?.(),
});

const internalsOf = (renderer: unknown): { nodes: NodeManagerLike; pipelines: PipelinesLike } | null => {
  const r = renderer as RendererLike;
  const nodes = r?._nodes;
  const pipelines = r?._pipelines;
  if (nodes === null || nodes === undefined || typeof nodes.getForRender !== 'function' || typeof nodes.delete !== 'function' || typeof nodes.getForRenderCacheKey !== 'function' || !(nodes.nodeBuilderCache instanceof Map)) return null;
  if (pipelines === null || pipelines === undefined || typeof pipelines._getRenderPipeline !== 'function' || typeof pipelines._releasePipeline !== 'function' || typeof pipelines._releaseProgram !== 'function' || !(pipelines.caches instanceof Map)) return null;
  return { nodes, pipelines };
};

/** What `ro`'s program is shared by ({@link installProgramKeys}). */
const programKey = (nodes: NodeManagerLike, ro: RenderObjectLike): unknown => nodes.getForRenderCacheKey?.(ro) ?? ro.initialCacheKey;

/** A lights node whose programs' share of the key is kept as it was when they were built (`lighting-turns.ts`). */
export interface KeptLights {
  /** three's key of the scene's lights, sky and fog then (absent: as they are now). */
  keptKey?: unknown;
  /** The scene is lit by others now: a program still being built for these is nobody's. */
  past?: boolean;
}

/**
 * Tell a program by the outputs of the pass it is built for as well (once per renderer). Three keys it by the object,
 * its material and the scene's lights alone, though a build writes the pass's outputs: what a capture without a
 * velocity output (the reflections' baked cube) built first was then shared with the colour pass, whose pipeline
 * fails for want of its second output, and the object never drew. And a draw under lights that are kept
 * ({@link KeptLights}) keeps their key, whatever the scene's are now. Returns whether it was installed.
 */
export function installProgramKeys(renderer: unknown): boolean {
  const nodes = internalsOf(renderer)?.nodes;
  if (nodes === undefined || keyed.has(nodes)) return false;
  keyed.add(nodes);
  const sceneKey = nodes.getCacheKey?.bind(nodes);
  if (sceneKey !== undefined) nodes.getCacheKey = (scene, lightsNode) => (lightsNode as KeptLights | null)?.keptKey ?? sceneKey(scene, lightsNode);
  const own = nodes.getForRenderCacheKey!.bind(nodes);
  const outputs = new WeakMap<object, string>();
  nodes.getForRenderCacheKey = (ro) => {
    const mrt = ro.context?.mrt;
    if (mrt?.outputNodes === undefined) return own(ro);
    let names = outputs.get(mrt);
    if (names === undefined) outputs.set(mrt, (names = Object.keys(mrt.outputNodes).sort().join()));
    return `${String(own(ro))}|${names}`;
  };
  return true;
}
const keyed = new WeakSet<object>();

/** How a live frame's draws get the pipelines they lack ({@link drawWithAsyncPipelines}). */
export interface AsyncPipelineOptions {
  /** The frame's shadow passes too: what one leaves out of a picture that is kept is noted (left-out-draws.ts). */
  readonly shadows?: boolean;
  /** Told of each pipeline the device refused. */
  readonly onFailed?: (info: { readonly object: string; readonly material: string }) => void;
  /** Pace unbuilt shadow programs after the first synchronous build in a live frame (background warm; `done` when settled). */
  readonly deferShadow?: (object: THREE.Object3D, done: () => void) => void;
}

interface SceneDraw extends AsyncPipelineOptions {
  readonly scene: object;
  readonly camera: object;
  readonly pending: Promise<void>[];
  shadowBuilds: number;
}

const sceneDraws = new WeakMap<object, SceneDraw>();
/** Renderers whose precompile nothing is drawn beside, and the pipelines it asked for. */
const syncPrecompiles = new WeakMap<object, Promise<void>[]>();

/**
 * Toggle synchronous node builds during pre-first-frame precompiles so
 * `compileAsync` submits pipelines together instead of pausing on animation
 * frames mid-shader while nothing has presented yet. It is through once the
 * last is submitted: the driver makes them on its own threads while the next
 * precompile is built ({@link pipelinesLeft}).
 */
export function setPrecompileSyncBuild(renderer: object, on: boolean): void {
  if (!on) syncPrecompiles.delete(renderer);
  else if (!syncPrecompiles.has(renderer)) syncPrecompiles.set(renderer, []);
}

/** The pipelines `renderer`'s precompile leaves to the driver, each in the list once it was asked for (null: it waits for them itself). */
export function pipelinesLeft(renderer: object): readonly Promise<void>[] | null {
  return syncPrecompiles.get(renderer) ?? null;
}

/**
 * A variant missed by the warmer can otherwise stop the GPU process while the
 * driver compiles it. Use the same promise list as compileAsync on cache misses.
 * Three owns the pipeline and skips just its users until Pipelines.isReady.
 * The live colour pass draws them the next frame, and so does a shadow map drawn
 * every frame; a cached one is told what it lacks and drawn again. A probe or a
 * one-shot capture could otherwise keep an incomplete picture: made at once.
 */
export function drawWithAsyncPipelines<T>(
  renderer: object,
  scene: object,
  camera: object,
  pending: Promise<void>[],
  draw: () => T,
  options: AsyncPipelineOptions = {},
): T {
  const previous = sceneDraws.get(renderer);
  sceneDraws.set(renderer, { ...options, scene, camera, pending, shadowBuilds: 0 });
  try {
    return draw();
  } finally {
    if (previous === undefined) sceneDraws.delete(renderer);
    else sceneDraws.set(renderer, previous);
  }
}

/** Renderers taking a scene's draws to build their programs now ({@link collectingDraws}). */
const collecting = new WeakSet<object>();

/** Run `collect`, a precompile's walk of the scene (`compileAsync` up to its first wait): its draws are taken as the next frames will draw them. */
export function collectingDraws<T>(renderer: object, collect: () => T): T {
  if (collecting.has(renderer)) return collect();
  collecting.add(renderer);
  try {
    return collect();
  } finally {
    collecting.delete(renderer);
  }
}

/** Whether a precompile is taking the scene's draws from `renderer` now. */
export function collectsDraws(renderer: object): boolean {
  return collecting.has(renderer);
}

/** Whether `renderer` is drawing the live colour pass of `scene` through `camera` now ({@link drawWithAsyncPipelines}). */
export function drawnLive(renderer: object, scene: object, camera: object): boolean {
  const live = sceneDraws.get(renderer);
  return live !== undefined && live.scene === scene && live.camera === camera;
}

/** What three's `renderObject` is handed of a draw, less its material and geometry. */
export interface DrawArgs {
  readonly object: THREE.Object3D;
  readonly scene: THREE.Object3D;
  readonly camera: THREE.Camera;
  readonly lightsNode: unknown;
  readonly clippingContext: unknown;
  readonly passId: unknown;
}

interface DrawingLike {
  _objects?: {
    get(object: unknown, material: unknown, scene: unknown, camera: unknown, lightsNode: unknown, context: unknown, clipping: unknown, passId: unknown): RenderObjectLike & object;
    /** Every render object made and not disposed. */
    readonly _renderObjects?: Iterable<RenderObjectLike>;
  } | null;
  _currentRenderContext?: unknown;
  _nodes?: NodeManagerLike | null;
}

/**
 * The program `draw` would use with `material` in the pass `renderer` is drawing: three's key for it, and whether it
 * is built. Null where the internals are not there. Makes the draw's render object, as the draw itself would: after the
 * object did what its program hangs on ({@link beforeProgram}).
 */
export function drawProgram(renderer: object, draw: DrawArgs, material: THREE.Material): { readonly key: unknown; readonly built: boolean } | null {
  const r = renderer as DrawingLike;
  const cache = r._nodes?.nodeBuilderCache;
  if (typeof r._objects?.get !== 'function' || !(cache instanceof Map) || r._currentRenderContext == null) return null;
  beforeProgram(draw.object, draw.scene);
  const made = (): RenderObjectLike & object => r._objects!.get(draw.object, material, draw.scene, draw.camera, draw.lightsNode, r._currentRenderContext, draw.clippingContext ?? null, draw.passId ?? null);
  let ro = made();
  // three makes one again when a column its program reads is another. This one has no program: a mark that came since
  // it was keyed goes unseen, and the program built for it would be nobody else's.
  if (r._nodes!.get(ro).nodeBuilderState === undefined && ro.getGeometryCacheKey?.() !== ro.initialGeometryCacheKey && ro.dispose !== undefined) {
    ro.dispose();
    ro = made();
  }
  const key = programKey(r._nodes!, ro);
  return { key, built: r._nodes!.get(ro).nodeBuilderState !== undefined || cache.has(key) };
}

/** What `renderer` made to draw under lights `gone` says are gone (each to be disposed; none where the internals are not there). */
export function drawsUnder(renderer: object, gone: (lightsNode: unknown) => boolean): { dispose(): void }[] {
  const out: { dispose(): void }[] = [];
  for (const ro of (renderer as DrawingLike)._objects?._renderObjects ?? []) if (typeof ro.dispose === 'function' && gone(ro.lightsNode)) out.push(ro as { dispose(): void });
  return out;
}

/**
 * Take a build made ahead out of three's shared builds when its object is no longer what it was keyed as. Three takes
 * the key before the build and lets frames by while it builds, and the build reads the material as it goes: a texture
 * landing meanwhile is built in under the key of the material without it, and the next material still waiting for its
 * texture would draw through that program, which reads a texture it has not got (every frame throws). The object
 * itself keeps the build until three finds its material changed, and builds it again. A draw asked for its program
 * before it was drawn (first-draws.ts) is keyed then and built in a later frame: the same holds for it.
 */
function unshareStaleBuild(nodes: NodeManagerLike, ro: RenderObjectLike, state: unknown): void {
  const key = programKey(nodes, ro);
  if (nodes.nodeBuilderCache!.get(key) === state && ro.getCacheKey !== undefined && ro.getCacheKey() !== ro.initialCacheKey) nodes.nodeBuilderCache!.delete(key);
}

interface PausableLike {
  _precompilationState?: object | null;
  _beginPreCompile?(state: object): void;
  _finishPreCompile?(): void;
}

const pausable = (r: object): boolean => typeof (r as PausableLike)._beginPreCompile === 'function' && typeof (r as PausableLike)._finishPreCompile === 'function' && (r as PausableLike)._precompilationState != null;

/** Times a program is begun again because its draw's material changed under it (a texture landing, then another). */
const BUILDS_BEGUN = 4;

/** One user of a build less: at none it goes, as three lets it go. */
function dropBuild(nodes: NodeManagerLike, key: unknown, state: BuildStateLike): boolean {
  state.usedTimes -= 1;
  if (state.usedTimes > 0 || nodes.nodeBuilderCache!.get(key) !== state) return false;
  nodes.nodeBuilderCache!.delete(key);
  return true;
}

/** Key a render object as its material is now, as three does when it makes one. */
function keyAsNow(ro: RenderObjectLike): void {
  ro.initialNodesCacheKey = ro.getDynamicCacheKey?.();
  ro.initialCacheKey = ro.getCacheKey!();
  ro.version = ro.material?.version;
}

/**
 * A program a precompile builds, its steps run in what the drawn frames leave (build-pacer.ts) in place of three's
 * own pauses: the first one too, which three runs in the task that asked, inside a frame. The renderer's own state is
 * put back round every wait, as three's pauses do.
 *
 * Frames change things meanwhile. A program begun on one look of its material and ended on another is neither's (the
 * pipeline is refused, or draws what nobody made): it is begun again from the look there is now. A draw let go has
 * no program at all, and neither has one under lights that are gone (its other half would be of the ones there are
 * now, and shared under the key of the first). Three takes a build that throws for a material at fault and builds a
 * plain one in its place, one step at a time as well: so every step from then on throws, and it gives up at its first.
 */
async function buildPaced(r: object, ro: RenderObjectLike, build: NodeManagerLike['getForRender'], nodes: NodeManagerLike): Promise<unknown> {
  const pacer = buildPacerOf(r);
  const p = r as Required<PausableLike>;
  /** Why this build is of no use any more. */
  let stale: Error | null = null;
  const past = (): boolean => (ro.lightsNode as KeptLights | null | undefined)?.past === true;
  // Its own steps' time: what the frames between them take is not the build's.
  let ms = 0;
  let from = performance.now();
  const wait = async (): Promise<void> => {
    const state = p._precompilationState!;
    ms += performance.now() - from;
    p._finishPreCompile();
    await pacer.turn();
    await resumePreCompile(r, state);
    from = performance.now();
    if (ro.getGeometryCacheKey !== undefined && ro.getGeometryCacheKey() !== ro.initialGeometryCacheKey) stale = new Error('the geometry a program is built ahead for is another now');
    else if (past()) stale = new Error('the lights a program is built ahead for are others now');
    else if (ro.getCacheKey !== undefined && ro.getCacheKey() !== ro.initialCacheKey) stale = new Error('the material a program is built ahead for is another now');
  };
  const step = async (): Promise<void> => {
    if (stale === null && pacer.stepDone()) await wait();
    if (stale !== null) throw stale;
  };
  await wait();
  for (let begun = 1; ; begun += 1) {
    if (stale !== null) {
      if (begun > BUILDS_BEGUN || past() || ro.getGeometryCacheKey?.() !== ro.initialGeometryCacheKey) throw stale;
      keyAsNow(ro);
      stale = null;
    }
    let state: unknown;
    try {
      state = await build(ro, step);
    } catch (e) {
      if (stale === null) throw e;
      continue;
    }
    perfMark(NODE_BUILD_MARK, detailOf(ro, ms + performance.now() - from, true));
    unshareStaleBuild(nodes, ro, state);
    // What follows (its buffers, its pipeline) is a step of its own.
    if (pacer.stepDone()) await wait();
    if (stale === null) return state;
    // Right for the look it was built from, and no longer this draw's.
    dropBuild(nodes, programKey(nodes, ro), state as BuildStateLike);
    delete nodes.get(ro as object).nodeBuilderState;
  }
}

/** Whether what `ro` leaves out of `frame` for now is drawn by a later frame: the colour pass's draws, and a shadow pass's where the frame says so. */
function drawnAgain(ro: RenderObjectLike, frame: SceneDraw): boolean {
  if (ro.material?.isShadowPassMaterial === true) return frame.shadows === true;
  return ro.scene === frame.scene && ro.camera === frame.camera && ro.scene?.overrideMaterial == null;
}

/**
 * Pace synchronous `ShadowMaterial` node builds in live frames: once a frame
 * has already built one shadow program synchronously (or while deferred warms
 * are still draining), further unbuilt casters are handed to `deferShadow` and
 * noted in `LeftOutDraws` so the kept map or tile redraws once they settle.
 */
function installLiveShadowPace(r: NonNullable<RendererLike> & DrawingLike, nodes: NodeManagerLike): void {
  const baseDirect = r._renderObjectDirect;
  const objects = r._objects;
  if (typeof baseDirect !== 'function' || typeof objects?.get !== 'function') return;
  const deferredShadows = new Map<unknown, { pipeline?: true }>();
  r._renderObjectDirect = function renderObjectDirectPaced(this: unknown, object, material, scene, camera, lightsNode, group, clippingContext, passId): void {
    const mat = material as { readonly isShadowPassMaterial?: boolean } | null | undefined;
    if (mat?.isShadowPassMaterial === true && aheadDepth === 0 && object.castShadow === true) {
      const frame = sceneDraws.get(r);
      if (frame !== undefined && frame.shadows === true && frame.deferShadow !== undefined && (frame.shadowBuilds > 0 || deferredShadows.size > 0)) {
        const ro = objects.get(object, material, scene, camera, lightsNode, r._currentRenderContext, clippingContext, passId);
        const key = programKey(nodes, ro);
        const built = nodes.get(ro as object).nodeBuilderState !== undefined || nodes.nodeBuilderCache!.has(key);
        if (!built) {
          let token = deferredShadows.get(key);
          if (token === undefined) {
            token = {};
            deferredShadows.set(key, token);
            const activeToken = token;
            frame.deferShadow(object, () => {
              activeToken.pipeline = true;
              if (deferredShadows.get(key) === activeToken) deferredShadows.delete(key);
            });
          }
          noteLeftOut(r, token);
          return;
        }
      }
    }
    baseDirect.call(this, object, material, scene, camera, lightsNode, group, clippingContext, passId);
  };
}

/** Mark the node builds and pipelines a renderer makes from now on (once per renderer). Returns whether it was installed. */
export function installBuildMarks(renderer: unknown): boolean {
  const r = renderer as RendererLike;
  const perf = globalThis.performance;
  const parts = internalsOf(renderer);
  if (r === null || r === undefined || r.__tlBuildMarks === true || parts === null) return false;
  const { nodes, pipelines } = parts;
  r.__tlBuildMarks = true;
  installLiveShadowPace(r as NonNullable<RendererLike> & DrawingLike, nodes);
  const getForRender = nodes.getForRender.bind(nodes);
  nodes.getForRender = (ro: RenderObjectLike, useAsync?: unknown): unknown => {
    const miss = nodes.get(ro as object).nodeBuilderState === undefined && !nodes.nodeBuilderCache!.has(programKey(nodes, ro));
    if (!miss) return getForRender(ro, useAsync);
    // A precompile builds through three's asynchronous path (it passes a yield); a warm pass marks itself; a drawn
    // frame builds without either.
    const ahead = typeof useAsync === 'function' || aheadDepth > 0;
    const inOne = typeof useAsync === 'function' && syncPrecompiles.has(renderer as object);
    if (ahead && !inOne && typeof useAsync === 'function' && pausable(r)) return buildPaced(r, ro, getForRender, nodes);
    if (!ahead && ro.material?.isShadowPassMaterial === true) {
      const frame = sceneDraws.get(r);
      if (frame !== undefined) frame.shadowBuilds += 1;
    }
    const t0 = perf.now();
    const out = getForRender(ro, inOne ? null : useAsync);
    perfMark(NODE_BUILD_MARK, ahead ? detailOf(ro, perf.now() - t0, true) : { ...detailOf(ro, perf.now() - t0, false), ...keyPartsOf(nodes, ro) });
    const heard = ahead ? undefined : frameBuildListeners.get(renderer as object);
    if (heard !== undefined && heard.size > 0) {
      const b = frameBuildOf(ro);
      for (const fn of heard) fn(b);
    }
    if (out instanceof Promise) return out.then((state: unknown) => (unshareStaleBuild(nodes, ro, state), state));
    unshareStaleBuild(nodes, ro, out);
    return out;
  };
  // What a frame threw at is told with the draw it was at: the error names only three's own steps.
  const updateForRender = nodes.updateForRender?.bind(nodes);
  if (updateForRender !== undefined)
    nodes.updateForRender = (ro: RenderObjectLike): void => {
      try {
        updateForRender(ro);
      } catch (e) {
        // Nobody draws through that program again: one bad draw costs its frame, not every frame after it.
        if (nodes.nodeBuilderCache!.get(programKey(nodes, ro)) === nodes.get(ro as object).nodeBuilderState) nodes.nodeBuilderCache!.delete(programKey(nodes, ro));
        if (e instanceof Error) e.message += ` (at "${ro.object?.name ?? ''}", material "${ro.material?.name ?? ''}")`;
        ro.dispose?.();
        throw e;
      }
    };
  /** The pipelines the driver still makes, each with what settles once it is there. */
  const onTheWay = new WeakMap<object, Promise<void>>();
  // One precompile's pipeline can be another's too (materials of one text), and three hands it on as it is: the second
  // was through at once, and what it was for turned to a pipeline that was not there, which leaves it out of the picture.
  const pipelineFor = pipelines.getForRender?.bind(pipelines);
  if (pipelineFor !== undefined)
    pipelines.getForRender = (ro, promises = null) => {
      const list = promises === null ? null : (syncPrecompiles.get(r) ?? promises);
      const waited = list?.length;
      const out = pipelineFor(ro, list);
      if (list === null || list.length !== waited || typeof out !== 'object' || out === null) return out;
      const there = onTheWay.get(out);
      if (there !== undefined) list.push(there);
      return out;
    };
  const getRenderPipeline = pipelines._getRenderPipeline.bind(pipelines);
  pipelines._getRenderPipeline = (ro: RenderObjectLike, ...rest: unknown[]): unknown => {
    const before = pipelines.caches!.size;
    const t0 = perf.now();
    // After the render object, three passes vertex, fragment, cache key and the compile promise list.
    const ahead = Array.isArray(rest[3]) || aheadDepth > 0;
    const frame = sceneDraws.get(r);
    const injectedAsync = !ahead && rest[3] === null && frame !== undefined && drawnAgain(ro, frame);
    if (injectedAsync) rest[3] = frame!.pending;
    else if (rest[3] === null && aheadDepth > 0 && aheadPipelines !== null) rest[3] = aheadPipelines;
    const list = Array.isArray(rest[3]) ? (rest[3] as Promise<void>[]) : null;
    const beforePending = list?.length ?? 0;
    const out = getRenderPipeline(ro, ...rest);
    if (list !== null && out !== null && typeof out === 'object') {
      const { material } = ro;
      const { backend } = r as { backend?: { get?(p: unknown): { error?: boolean } | undefined } };
      const heed = (): void => {
        if (material !== null && material !== undefined && backend?.get?.(out)?.error === true) markRefused(material);
      };
      heed();
      const making = list.slice(beforePending);
      for (const p of making) void p.then(heed, heed);
      if (making.length > 0) {
        const there = (): void => void onTheWay.delete(out);
        onTheWay.set(out, Promise.all(making).then(there, there));
      }
    }
    if (pipelines.caches!.size > before) perfMark(PIPELINE_MARK, detailOf(ro, perf.now() - t0, ahead));
    if (injectedAsync && out !== null && out !== undefined && typeof out === 'object' && frame!.pending.length > beforePending) {
      const pipelineObj = out as object;
      const objName = ro.object?.name ?? '';
      const matName = ro.material?.name || ro.material?.type || '';
      const backend = (r as { backend?: { get?(p: unknown): { error?: boolean } | undefined } }).backend;
      const onFailed = frame!.onFailed;
      const checkFailed = (): void => {
        if (reportedFailedPipelines.has(pipelineObj)) return;
        if (backend?.get?.(pipelineObj)?.error !== true) return;
        reportedFailedPipelines.add(pipelineObj);
        console.error(`[thirdlight] async render pipeline failed for "${objName}" (${matName}); object will not draw`);
        onFailed?.({ object: objName, material: matName });
      };
      for (let i = beforePending; i < frame!.pending.length; i += 1) {
        void frame!.pending[i]!.then(checkFailed, checkFailed);
      }
    }
    return out;
  };
  const isReady = pipelines.isReady?.bind(pipelines);
  if (isReady !== undefined)
    pipelines.isReady = (ro: RenderObjectLike): boolean => {
      if (isReady(ro)) return true;
      const { backend } = r as { backend?: { get?(p: object): PipelineRecord | undefined } };
      const made = ro.pipeline === undefined || ro.pipeline === null ? undefined : backend?.get?.(ro.pipeline);
      if (made !== undefined) noteLeftOut(r, made);
      return false;
    };
  return true;
}

/** A reason to keep what a render object's object used past the keep time ({@link pinBuilds}). */
type Pin = (object: unknown) => boolean;
/** The pins in force, asked by every renderer's keep. */
const pins = new Set<Pin>();
/** Those whose release says that a scene was let go. */
const scenePins = new WeakSet<Pin>();
/** Every renderer's keep: a pin let go starts the keep of what it held, in each. */
const installedKeeps = new Set<{ unpinned(pin: Pin): void }>();

/**
 * Keep the builds, pipelines and programs whose last user `keeps` names (the render object's object: a held instance
 * set's draw) past the keep time, until the returned release (its scenes let go): a walk back to props let go meanwhile
 * builds nothing. Released, what it kept is kept {@link RELEASED_BUILD_KEEP_MS} more, as if let go then; the pin
 * `ofScenes` counts as a scene let go for all other builds no object uses as well ({@link RELEASED_BUILDS_KEPT}).
 */
export function pinBuilds(keeps: (object: unknown) => boolean, ofScenes = false): () => void {
  const pin: Pin = (o) => keeps(o);
  pins.add(pin);
  if (ofScenes) scenePins.add(pin);
  return () => {
    if (!pins.delete(pin)) return;
    for (const k of installedKeeps) k.unpinned(pin);
  };
}

/** The pin in force that keeps what `object` used (null: none). */
function pinOf(object: unknown): Pin | null {
  if (object === null || object === undefined) return null;
  for (const p of pins) if (p(object)) return p;
  return null;
}

/** What {@link installBuildReuse} holds (tests, diagnostics). */
export interface BuildReuse {
  /** Builds, pipelines and programs held now; `pinned`: the builds of them a pin keeps. */
  held(): { builds: number; pipelines: number; programs: number; pinned: number };
  /** Release what was held longer than the keep time and no pin keeps (`now`: performance time); called on a timer too. */
  sweep(now?: number): void;
  /** Release everything held and stop the timer (the renderer is disposed). */
  releaseAll(): void;
}

/** The keep installed on each renderer (diagnostics). */
const reuseOf = new WeakMap<object, BuildReuse>();

/** The keep installed on `renderer` (null: none). */
export function buildReuseOf(renderer: unknown): BuildReuse | null {
  return typeof renderer === 'object' && renderer !== null ? (reuseOf.get(renderer) ?? null) : null;
}

/**
 * A held build, pipeline or program: when its hold ends, the pin that keeps it past that (null: none), and whether it
 * ended and it is kept all the same (one of the pipelines and programs let go last).
 */
interface Held {
  until: number;
  pin: Pin | null;
  past?: boolean;
  /** Scenes let go since: past its time it goes with the second, however few are kept. */
  scenes?: number;
}

/**
 * Keep a renderer's node builds, pipelines and programs
 * {@link RELEASED_BUILD_KEEP_MS} after their last user went (once per
 * renderer), longer while a pin keeps them ({@link pinBuilds}), and the last
 * `most` pipelines and `mostBuilds` builds past that (a page that shortens the hold keeps none).
 * Returns the holder, or null where the internals are not there.
 */
export function installBuildReuse(
  renderer: unknown,
  keepMs: number = RELEASED_BUILD_KEEP_MS,
  clock: () => number = () => performance.now(),
  most: number = keepMs < RELEASED_BUILD_KEEP_MS ? 0 : RELEASED_PIPELINES_KEPT,
  mostBuilds: number = keepMs < RELEASED_BUILD_KEEP_MS ? 0 : RELEASED_BUILDS_KEPT,
): BuildReuse | null {
  const r = renderer as RendererLike;
  const parts = internalsOf(renderer);
  if (r === null || r === undefined || r.__tlBuildReuse === true || parts === null) return null;
  const { nodes, pipelines } = parts;
  r.__tlBuildReuse = true;
  /** Held builds (one use each, the hold) → their cache key, object and hold. */
  const builds = new Map<BuildStateLike, Held & { key: unknown; object: unknown }>();
  /** Pipelines and programs three released (none used them) → their hold. */
  const heldPipelines = new Map<UsedLike, Held>();
  const heldPrograms = new Map<UsedLike, Held>();
  /** The object whose draw made a pipeline or program (what a pin is asked of when three releases it). */
  const madeFor = new WeakMap<object, unknown>();
  const releasePipeline = pipelines._releasePipeline.bind(pipelines);
  const releaseProgram = pipelines._releaseProgram.bind(pipelines);
  const notifyReleased = (object: unknown): void => {
    const listeners = buildReleasedListeners.get(renderer as object);
    if (listeners === undefined || listeners.size === 0) return;
    for (const fn of listeners) fn(object);
  };
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = (): void => {
    if (timer !== null || (builds.size === 0 && heldPipelines.size === 0 && heldPrograms.size === 0)) return;
    timer = setTimeout(() => {
      timer = null;
      reuse.sweep();
      schedule();
    }, Math.max(250, keepMs / 4));
  };
  /** Kept now: within its hold, or by a pin in force. */
  const kept = (h: Held, now: number): boolean => h.until > now || (h.pin !== null && pins.has(h.pin));

  const getRenderPipeline = pipelines._getRenderPipeline.bind(pipelines);
  pipelines._getRenderPipeline = (ro: RenderObjectLike, ...rest: unknown[]): unknown => {
    const out = getRenderPipeline(ro, ...rest) as { vertexProgram?: object; fragmentProgram?: object } | null | undefined;
    if (typeof out === 'object' && out !== null) {
      madeFor.set(out, ro.object);
      if (out.vertexProgram !== undefined && !madeFor.has(out.vertexProgram)) madeFor.set(out.vertexProgram, ro.object);
      if (out.fragmentProgram !== undefined && !madeFor.has(out.fragmentProgram)) madeFor.set(out.fragmentProgram, ro.object);
    }
    return out;
  };
  const remove = nodes.delete.bind(nodes);
  nodes.delete = (object: object): unknown => {
    const ro = object as RenderObjectLike;
    if (ro.isRenderObject === true) {
      const state = nodes.get(object).nodeBuilderState;
      if (state !== undefined) {
        const key = nodes.getForRenderCacheKey!(ro);
        const held = builds.get(state);
        // Its last user goes (the hold aside): held, or held longer, for one made in its place.
        if (state.usedTimes - (held !== undefined ? 1 : 0) === 1 && nodes.nodeBuilderCache!.get(key) === state) {
          const pin = pinOf(ro.object);
          // (The last let go is the last of the map.)
          if (held !== undefined) builds.delete(state);
          else state.usedTimes += 1;
          builds.set(state, { key, object: ro.object, until: clock() + keepMs, pin });
          schedule();
        }
      }
    }
    return remove(object);
  };
  /** Held from now, as the last let go. */
  const hold = (held: Map<UsedLike, Held>, made: UsedLike): undefined => {
    held.delete(made);
    held.set(made, { until: clock() + keepMs, pin: pinOf(madeFor.get(made)) });
    schedule();
  };
  pipelines._releasePipeline = (pipeline: UsedLike): unknown => hold(heldPipelines, pipeline);
  pipelines._releaseProgram = (program: UsedLike): unknown => hold(heldPrograms, program);
  /**
   * The held let go of: used again, or past their time and not among the last `least` let go. One kept past its time
   * is `forgotten` then: who it was made for is no longer held by it (its geometry and pictures would stay with it).
   */
  const letGo = (held: Map<UsedLike, Held>, now: number, least: number, release: (made: UsedLike) => void, forgotten?: (object: unknown) => void): void => {
    for (const p of [...held.keys()]) if (p.usedTimes > 0) held.delete(p);
    let over = held.size - least;
    for (const [p, h] of [...held]) {
      if (kept(h, now)) continue;
      if (h.past !== true) forgotten?.(madeFor.get(p));
      h.past = true;
      madeFor.delete(p);
      if (over <= 0) continue;
      over -= 1;
      held.delete(p);
      release(p);
    }
  };
  const keep = {
    unpinned(pin: Pin): void {
      const until = clock() + keepMs;
      if (scenePins.has(pin))
        for (const h of builds.values()) {
          h.scenes = (h.scenes ?? 0) + 1;
          h.until = Math.max(h.until, until);
        }
      for (const m of [builds, heldPipelines, heldPrograms] as Map<unknown, Held>[])
        for (const h of m.values())
          if (h.pin === pin) {
            h.pin = null;
            h.until = Math.max(h.until, until);
          }
    },
  };
  installedKeeps.add(keep);

  const reuse: BuildReuse = {
    held: () => {
      let pinned = 0;
      for (const h of builds.values()) if (h.pin !== null && pins.has(h.pin)) pinned += 1;
      return { builds: builds.size, pipelines: heldPipelines.size, programs: heldPrograms.size, pinned };
    },
    sweep(now = clock()): void {
      let over = builds.size - (now === Infinity ? 0 : mostBuilds);
      for (const [state, h] of [...builds]) {
        // Used again meanwhile: the users keep it; the hold ends when it would have.
        if (kept(h, now)) continue;
        if (over <= 0 && (h.scenes ?? 0) < 2 && state.usedTimes === 1) {
          // Kept on without the object it was made for (its geometry would stay with it).
          if (h.past !== true) notifyReleased(h.object);
          h.past = true;
          h.object = null;
          continue;
        }
        over -= 1;
        builds.delete(state);
        if (dropBuild(nodes, h.key, state) && h.past !== true) notifyReleased(h.object);
      }
      // Pipelines before programs (a pipeline's programs are released after it, as three does).
      const least = now === Infinity ? 0 : most;
      letGo(heldPipelines, now, least, releasePipeline, notifyReleased);
      letGo(heldPrograms, now, least * 2, releaseProgram);
    },
    releaseAll(): void {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      installedKeeps.delete(keep);
      for (const m of [builds, heldPipelines, heldPrograms] as Map<unknown, Held>[]) for (const h of m.values()) h.pin = null;
      reuse.sweep(Infinity);
    },
  };
  reuseOf.set(renderer as object, reuse);
  return reuse;
}

/** The renderer internals `installPrecompileTargets` reads (three r187; guarded). */
interface PrecompileInternals {
  _beginPreCompile?: (state: PrecompileState) => unknown;
  _finishPreCompile?: () => unknown;
  _precompilationState?: PrecompileState | null;
  getRenderTarget?(): unknown;
  getActiveCubeFace?(): number;
  getActiveMipmapLevel?(): number;
  getMRT?(): unknown;
  setRenderTarget?(target: unknown, face?: number, level?: number): void;
  setMRT?(mrt: unknown): void;
  _textures?: { updateRenderTarget(target: object, level?: number): void; get(target: object): { textures?: unknown; depthTexture?: unknown; width?: number; height?: number } } | null;
}
interface PrecompileState {
  renderTarget?: { depthBuffer?: boolean; stencilBuffer?: boolean } | null;
  activeMipmapLevel?: number;
  renderContext?: { textures?: unknown; depthTexture?: unknown; width?: number; height?: number; renderTarget?: unknown; depth?: boolean; stencil?: boolean } | null;
  item?: { renderContext?: PrecompileState['renderContext'] } | null;
}

const attachments = (textures: unknown): number | null => (Array.isArray(textures) ? textures.length : null);

/**
 * three's `compileAsync` collects a scene's draws at once but builds them one by one later, each for the render
 * context it was collected in. A target resized meanwhile (the post stack's scene pass follows the canvas and the
 * render scale) frees its textures, and a draw built after that gets a pipeline without a depth format, which
 * fails: the object is never drawn. And the context does not name its target, so a node copying the frame's
 * depth while the draw builds (a material reading the scene depth) copies the canvas's depth buffer instead, at
 * the target's size: an invalid copy, and the canvas's buffer remade under the frame being drawn (every later
 * frame fails). Before each draw is built its context is given the target and its textures as they are now.
 *
 * A target given another attachment meanwhile (the velocity, with the upscaler) is past that: the program writes the
 * outputs it was collected with, so its pipeline would be refused and its object never drawn. That compile is given
 * up on, and what it was for is asked again for the target as it is.
 *
 * Each build ends by binding the target that was current when `compileAsync` was called, not the one current when
 * the build began. A caller that compiles into its own target and puts the renderer's target back at once (the
 * terrain's macro baker) then has its target bound again when the builds finish, between frames: every later frame
 * draws into it and the canvas keeps its last picture. The first build even begins before `compileAsync` returns,
 * with the caller's target still bound. So each build ends with the target last bound by anyone else since it began
 * (else the one bound when it began), and the MRT it began with.
 * Returns whether it was installed.
 */
export function installPrecompileTargets(renderer: unknown): boolean {
  const r = renderer as PrecompileInternals | null;
  const begin = r?._beginPreCompile;
  const finish = r?._finishPreCompile;
  const textures = r?._textures;
  if (r === null || typeof begin !== 'function' || typeof finish !== 'function' || textures === undefined || textures === null || typeof textures.updateRenderTarget !== 'function' || typeof textures.get !== 'function') return false;
  if (typeof r.getRenderTarget !== 'function' || typeof r.getActiveCubeFace !== 'function' || typeof r.getActiveMipmapLevel !== 'function' || typeof r.getMRT !== 'function' || typeof r.setRenderTarget !== 'function' || typeof r.setMRT !== 'function') return false;
  // What the renderer's target was when a build began, and the last target bound since by anyone but these steps.
  const bound = new WeakMap<PrecompileState, { target: unknown; face: number; level: number; mrt: unknown; sets: number }>();
  let steps = 0;
  let sets = 0;
  let last: { target: unknown; face: number; level: number } = { target: null, face: 0, level: 0 };
  const setTarget = r.setRenderTarget;
  r.setRenderTarget = function setRenderTargetSeen(this: PrecompileInternals, target: unknown, face = 0, level = 0): void {
    if (steps === 0) {
      sets += 1;
      last = { target, face, level };
    }
    setTarget.call(this, target, face, level);
  };
  r._finishPreCompile = function finishPreCompileAsBegun(this: PrecompileInternals): unknown {
    const state = this._precompilationState ?? null;
    const was = state === null ? undefined : bound.get(state);
    steps += 1;
    try {
      const result = finish.call(this);
      if (was !== undefined) {
        const now = sets !== was.sets ? last : was;
        setTarget.call(this, now.target, now.face, now.level);
        this.setMRT!(was.mrt);
      }
      return result;
    } finally {
      steps -= 1;
    }
  };
  r._beginPreCompile = function beginPreCompileWithTarget(this: PrecompileInternals, state: PrecompileState): unknown {
    bound.set(state, { target: this.getRenderTarget!(), face: this.getActiveCubeFace!(), level: this.getActiveMipmapLevel!(), mrt: this.getMRT!(), sets });
    const target = state.renderTarget ?? null;
    const context = state.item?.renderContext ?? state.renderContext ?? null;
    if (target !== null && context !== null) {
      textures.updateRenderTarget(target, state.activeMipmapLevel ?? 0);
      const now = textures.get(target);
      if (attachments(context.textures) !== attachments(now.textures)) throw new Error('the target a program is built ahead for has other attachments now');
      context.textures = now.textures;
      context.depthTexture = now.depthTexture;
      context.width = now.width;
      context.height = now.height;
      context.renderTarget = target;
      context.depth = target.depthBuffer;
      context.stencil = target.stencilBuffer;
    }
    steps += 1;
    try {
      return begin.call(this, state);
    } finally {
      steps -= 1;
    }
  };
  return true;
}
