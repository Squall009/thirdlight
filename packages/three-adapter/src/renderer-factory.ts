/**
 * The one renderer factory used by Play/export (the scene
 * adapter), the editor's Scene view and its previews (asset preview,
 * Animator preview, thumbnails) and the lighting bake (the surface cache
 * saved).
 *
 * Backends (the names are logged in archive/plans/plan-phase-17.md), all three's
 * `WebGPURenderer` with the shading written once in TSL:
 *  - `auto` — the DEFAULT: WebGPU when an adapter and a
 *    working device initialise, else the WebGL 2 backend (a plain-http LAN
 *    page has no `navigator.gpu`).
 *  - `webgl2` — `WebGPURenderer` forced onto its WebGL 2 backend.
 *  - `webgpu` — `WebGPURenderer` on WebGPU; when WebGPU cannot start here it
 *    runs on the WebGL 2 backend and the reason says why.
 *
 * The `THREE.WebGLRenderer` path (`legacy`) is archived
 * (`archive/webgl-renderer-17/`); an old `?renderer=legacy` flag or a stored
 * `render_backend` 0 means `auto`.
 *
 * The choice comes from a URL flag (`?renderer=…`), else the project setting
 * (`render_backend`), else the default. `WebGPURenderer` initialises
 * asynchronously: `ready()` is false until it has, and callers skip frames
 * until then. The chosen backend, its state and a reason are reported by
 * `info()` and mirrored on the canvas (`data-tl-renderer*` attributes).
 *
 * Loss: `WebGPURenderer` reports loss through `onDeviceLost`: on WebGL 2
 * the renderer is rebuilt once the browser restores the context; on WebGPU
 * (where a device destroyed under it counts too, which three passes over)
 * it is rebuilt on a new device, asked for again for `DEVICE_RETRY_FOR_MS`
 * while the browser has none (a canvas that drew with WebGPU never gives a
 * WebGL 2 context). A device that keeps being lost
 * (`MAX_RENDERER_RECOVERIES` rebuilds, none of which held for
 * `DEVICE_HELD_MS`), or none in that time, and the handle reports `failed`
 * (reload the page).
 */
import { WebGPURenderer } from 'three/webgpu';

import { registerLayeredLights } from './light-layers';
import { registerScreenSpaceOcclusion } from './post-ao';
import { registerContactShadows } from './post-contact-shadows';
import { registerSunField } from './voxel-sun-field';
import { registerVoxelLightVolume } from './voxel-light-volume-read';
import { registerVoxelIndoorLight } from './voxel-indoor-light';
import { registerReflections } from './post-reflections';
import { registerProbeLighting } from './probe-lighting';
import { registerClusterHeat } from './cluster-heat';
import { registerClusteredLights } from './cluster-lights';
import { registerFirstDraws } from './first-draws';
import { registerProjectedDecals } from './projected-decals';
import { installHeldDraws } from './held-draws';
import { installKeptDraws } from './kept-draws';
import { installLocalLightModes } from './local-lights';
import { installTextureUnitGuard } from './texture-unit-guard';
import { installAttributeRelease, installBindingRelease, installUnbuiltRelease, trackRenderer } from './dispose';
import { listenGpuErrors, type GpuErrorSource } from './gpu-errors';
import { installProgramText } from './program-text';
import { installFittingVaryings } from './program-varyings';
import { buildKeepFromUrl, installBuildMarks, installBuildReuse, installPrecompileTargets, installProgramKeys, type BuildReuse } from './node-builds';
import { installUniformPages } from './uniform-pages';
import { installPrecompileTurns } from './precompile-turns';
import { installLightsCompare } from './observer-refresh';
import { installInputRefresh } from './static-draws';
import { installPlainMatrices } from './plain-matrices';
import { installTexelReads } from './texel-reads';
import { installVertexPacks } from './vertex-packs';
import { setPaintStreamDevice } from './vertex-paint-draw';
import { installFrameParts } from './frame-parts';
import { shareEncoder } from './shared-encoder';
import { installValuesOnKeys } from './values-on-keys';
import { drawsWithWebGl2, pageGpu, requestPageAdapter, requestPageDevice, WEBGPU_PROBE_TIMEOUT_MS, withTimeout, type GpuDeviceLike, type GpuLike } from './page-gpu';
import { PROFILE_CAPTURE_QUERY } from '@thirdlight/shared';

export type RendererPreference = 'auto' | 'webgpu' | 'webgl2';
export type RendererPreferenceSource = 'default' | 'setting' | 'url';
/** What actually draws: WebGPURenderer on WebGPU or on its WebGL 2 backend. */
export type RendererBackend = 'webgpu' | 'webgl2';
export type RendererState = 'initialising' | 'ready' | 'lost' | 'failed';

export const RENDERER_PREFERENCES: readonly RendererPreference[] = ['auto', 'webgpu', 'webgl2'];
/**
 * The project setting `render_backend`: its value is the index here. 0 is
 * the archived WebGL renderer (`legacy`): a project that stored it gets `auto`.
 */
export const RENDER_BACKEND_SETTING_VALUES: readonly RendererPreference[] = ['auto', 'auto', 'webgpu', 'webgl2'];
/**
 * `auto` — WebGPU where the browser can start it, else WebGL 2:
 * every browser with WebGL 2 draws, and the faster API is used where it exists.
 */
export const DEFAULT_RENDERER_PREFERENCE: RendererPreference = 'auto';
/** The archived WebGL renderer's flag value, still accepted in a URL as `auto`. */
const LEGACY_URL_VALUE = 'legacy';
/** The URL query parameter that forces a backend (`?renderer=webgl2`). */
export const RENDERER_URL_PARAM = 'renderer';
/** Engine limit: rebuilds after a lost WebGPU device before the handle gives up (a device that keeps dying is a driver/GPU fault). */
export const MAX_RENDERER_RECOVERIES = 3;
/** A device that drew for this long held: a loss after it is counted from one again (a long play may lose its device now and then). */
export const DEVICE_HELD_MS = 5 * 60_000;
/**
 * How long a lost device is asked for again while the browser has none (ms): past the two minutes in which Chromium
 * gives a page no adapter after its GPU process ended twice.
 */
export const DEVICE_RETRY_FOR_MS = 160_000;
/** The wait before the first of those tries (ms); it doubles up to the longest. */
export const DEVICE_RETRY_FIRST_MS = 1000;
export const DEVICE_RETRY_LONGEST_MS = 10_000;
/** Engine limit: the probe's patience when WebGPU was asked for explicitly (`webgpu`): a slow adapter (a busy or software GPU) should not silently turn an explicit choice into WebGL 2. */
export const WEBGPU_FORCED_PROBE_TIMEOUT_MS = 30000;

const REASON_LIMIT = 200;

/** The `?renderer=` flag of a page URL's query string (null when absent or not a backend name). */
export function rendererPreferenceFromUrl(search: string | null | undefined): RendererPreference | null {
  if (typeof search !== 'string' || search.length === 0) return null;
  let value: string | null = null;
  try {
    value = new URLSearchParams(search).get(RENDERER_URL_PARAM);
  } catch {
    return null;
  }
  if (value === LEGACY_URL_VALUE) return 'auto';
  return value !== null && (RENDERER_PREFERENCES as readonly string[]).includes(value) ? (value as RendererPreference) : null;
}

/** The project's `render_backend` setting as a backend (null when absent or out of range). */
export function rendererPreferenceFromSetting(value: unknown): RendererPreference | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null;
  return RENDER_BACKEND_SETTING_VALUES[value] ?? null;
}

/** URL flag over project setting over the default. */
export function resolveRendererPreference(o: { url?: string | null; setting?: unknown }): { preference: RendererPreference; source: RendererPreferenceSource } {
  const fromUrl = rendererPreferenceFromUrl(o.url);
  if (fromUrl !== null) return { preference: fromUrl, source: 'url' };
  const fromSetting = rendererPreferenceFromSetting(o.setting);
  if (fromSetting !== null) return { preference: fromSetting, source: 'setting' };
  return { preference: DEFAULT_RENDERER_PREFERENCE, source: 'default' };
}

/** The page's own query string (empty outside a browser). */
export function pageSearch(): string {
  const loc = (globalThis as { location?: { search?: unknown } }).location;
  return typeof loc?.search === 'string' ? loc.search : '';
}

// ---- WebGPU probe (structural: no WebGPU typings needed) ------------------------

export type WebGpuProbe = { ok: true; device: GpuDeviceLike; adapterName: string } | { ok: false; reason: string };

const clip = (s: string): string => (s.length > REASON_LIMIT ? `${s.slice(0, REASON_LIMIT - 1)}…` : s);
const messageOf = (e: unknown): string => clip(e instanceof Error ? e.message : String(e));

/** `navigator.gpu` exists (the page is a secure context in a browser with WebGPU). */
function hasWebGpuApi(gpu: GpuLike | undefined): gpu is GpuLike {
  return gpu !== undefined && gpu !== null && typeof gpu.requestAdapter === 'function';
}

function noWebGpuReason(secureContext: boolean): string {
  return secureContext ? 'this browser has no WebGPU (navigator.gpu is missing)' : 'the page is not a secure context (https or localhost), so navigator.gpu is missing';
}

/**
 * Can WebGPU draw here? An adapter, a device, and one validated command (a
 * device that dies at first use — Dawn without a working Vulkan here — is
 * refused, see archive/plans/plan-phase-17.md). Never rejects.
 */
export async function probeWebGpu(gpu: GpuLike | undefined, secureContext: boolean, timeoutMs: number = WEBGPU_PROBE_TIMEOUT_MS): Promise<WebGpuProbe> {
  if (!hasWebGpuApi(gpu)) return { ok: false, reason: noWebGpuReason(secureContext) };
  try {
    const adapter = await requestPageAdapter(gpu, timeoutMs);
    if (adapter === null) return { ok: false, reason: 'no WebGPU adapter (requestAdapter returned null)' };
    const device = await withTimeout(requestPageDevice(adapter), timeoutMs, 'requestDevice');
    if (typeof device.pushErrorScope === 'function' && typeof device.popErrorScope === 'function' && typeof device.createBuffer === 'function') {
      device.pushErrorScope('validation');
      // 8 = GPUBufferUsage.COPY_DST: the smallest valid buffer.
      const buffer = device.createBuffer({ size: 16, usage: 8 });
      const err = await withTimeout(device.popErrorScope(), timeoutMs, 'the first GPU command');
      buffer.destroy?.();
      if (err !== null && err !== undefined) {
        device.destroy?.();
        return { ok: false, reason: clip(`the WebGPU device fails its first command: ${String((err as { message?: unknown }).message ?? err)}`) };
      }
    }
    const i = adapter.info ?? {};
    const name = [i.vendor, i.architecture, i.description].filter((s) => typeof s === 'string' && s.length > 0).join(' ') || 'unnamed adapter';
    return { ok: true, device, adapterName: clip(`${name}${i.isFallbackAdapter === true ? ' (fallback adapter)' : ''}`) };
  } catch (e) {
    return { ok: false, reason: clip(`WebGPU did not start: ${messageOf(e)}`) };
  }
}

/** What an exported game says before the browser's reason when it cannot start WebGPU. */
export const NEEDS_WEBGPU = 'This game needs WebGPU';

/**
 * An exported game draws only with WebGPU (its voxel worlds have no WebGL 2 path): null when WebGPU starts here,
 * else what the page says instead of starting (with the browser's reason). The probe's device is let go: the
 * renderer asks for its own.
 */
export async function exportWebGpuCheck(gpu: GpuLike | undefined, secureContext: boolean, probe: (gpu: GpuLike | undefined, secureContext: boolean) => Promise<WebGpuProbe> = probeWebGpu): Promise<string | null> {
  const r = await probe(gpu, secureContext);
  if (!r.ok) return `${NEEDS_WEBGPU}: ${r.reason}.`;
  r.device.destroy?.();
  return null;
}

/** Which backend a preference gets, given the probe (pure; the probe is null for `webgl2`). */
export function decideBackend(preference: RendererPreference, probe: WebGpuProbe | null): { backend: RendererBackend; reason: string } {
  if (preference === 'webgl2') return { backend: 'webgl2', reason: 'WebGPURenderer on its WebGL 2 backend' };
  if (probe !== null && probe.ok) return { backend: 'webgpu', reason: `WebGPU on ${probe.adapterName}` };
  const why = probe === null ? 'WebGPU was not probed' : probe.reason;
  return { backend: 'webgl2', reason: preference === 'webgpu' ? `WebGPU unavailable (${why}): WebGL 2 backend instead` : `${why}: WebGL 2 backend` };
}

const SOURCE_TEXT: Record<RendererPreferenceSource, string> = {
  default: 'default',
  setting: 'project setting',
  url: `URL flag ?${RENDERER_URL_PARAM}=`,
};

// ---- the handle ---------------------------------------------------------------------

/** The renderer every view draws with (only WebGPURenderer). */
export type AnyRenderer = WebGPURenderer;

/** True for three's WebGPURenderer (either backend). */
export function isNodeRenderer(r: unknown): r is WebGPURenderer {
  return (r as { isWebGPURenderer?: unknown } | null)?.isWebGPURenderer === true;
}

export interface RendererInfo {
  requested: RendererPreference;
  source: RendererPreferenceSource;
  /** What draws (null while `auto`/`webgpu` are still probing). */
  backend: RendererBackend | null;
  /** The graphics API underneath: `webgpu` or `webgl2`. */
  api: 'webgpu' | 'webgl2' | null;
  state: RendererState;
  /** Why this backend (and any loss/recovery), ≤ 200 characters plus the source. */
  reason: string;
  /** Rebuilds after a loss so far, counted from one again once a device held. */
  recoveries: number;
}

export interface RendererHandle {
  /** The live renderer (null while probing, after a failure or after dispose). */
  current(): AnyRenderer | null;
  /** The renderer can draw now (created, initialised, not lost). */
  ready(): boolean;
  /** Bumps whenever a new renderer object replaces the old one (rebuild what holds the old one). */
  generation(): number;
  info(): RendererInfo;
  /** Resolves true once ready, false when the handle failed or was disposed. */
  whenReady(): Promise<boolean>;
  /** Called on every state change (ready, lost, rebuilt, failed). */
  onChange(listener: () => void): () => void;
  /**
   * Release the renderer (and the WebGPU device the factory probed for it).
   * `loseContext` overrides `loseContextOnDispose` for this call (an owner
   * that knows its canvas is gone — a swapped or unmounted canvas —
   * releases the WebGL context at once).
   */
  dispose(options?: { loseContext?: boolean }): void;
}

/** The canvas surface the factory needs (a real canvas satisfies it). */
export interface RendererCanvasLike {
  getContext?: (type: string, attributes?: unknown) => unknown;
  addEventListener?: (type: string, listener: (event: unknown) => void, options?: unknown) => void;
  removeEventListener?: (type: string, listener: (event: unknown) => void, options?: unknown) => void;
  setAttribute?: (name: string, value: string) => void;
}

/** What `WebGPURenderer` needs from its construction parameters (a stub may satisfy it in tests). */
export interface NodeRendererParams {
  canvas: unknown;
  antialias: boolean;
  alpha: boolean;
  powerPreference: 'high-performance' | 'low-power';
  forceWebGL: boolean;
  device?: GpuDeviceLike;
  /** The WebGL 2 context the factory made for the WebGL 2 backend (same attributes as three's own). */
  context?: unknown;
  /** GPU timestamp queries (where the device offers them). */
  trackTimestamp?: boolean;
  /** A logarithmic or reversed-Z depth buffer (absent: standard). */
  depthBuffer?: 'logarithmic' | 'reversed';
}

/** The parts of a WebGPURenderer the handle drives. */
export interface NodeRendererLike {
  init(): Promise<unknown>;
  setClearColor(color: number, alpha: number): void;
  onDeviceLost: (info: { api: string; message: string; reason: string | null }) => void;
  readonly backend: { isWebGPUBackend?: boolean; extensions?: { get(name: string): unknown } };
  dispose(): unknown;
}

/** The part of `WEBGL_lose_context` the handle uses. */
interface LoseContextLike {
  loseContext(): void;
}

export interface RendererFactoryDeps {
  /** `navigator.gpu` (undefined without WebGPU). */
  gpu(): GpuLike | undefined;
  secureContext(): boolean;
  createNode(params: NodeRendererParams): NodeRendererLike;
  probe(gpu: GpuLike | undefined, secureContext: boolean, timeoutMs?: number): Promise<WebGpuProbe>;
  /** The page's clock (ms). */
  now(): number;
}

export interface CreateRendererOptions {
  canvas: unknown;
  preference: RendererPreference;
  source: RendererPreferenceSource;
  antialias?: boolean;
  /** A transparent canvas where nothing is drawn (default false). */
  alpha?: boolean;
  powerPreference?: 'high-performance' | 'low-power';
  /** The explicit clear colour and alpha (WebGPURenderer's canvas is transparent otherwise). */
  clearColor: number;
  clearAlpha: number;
  /**
   * WebGL 2 backend: drop the canvas's WebGL context when the handle is
   * disposed (the canvas is not drawn to again: Play's and the export's game
   * canvas, thumbnails, the baker). Default false: the canvas keeps a live
   * context for a later renderer (a preview restarted on the same canvas) —
   * three's WebGLBackend would otherwise lose it on every dispose.
   */
  loseContextOnDispose?: boolean;
  /**
   * Record GPU timestamp queries for `resolveTimestampsAsync`
   * (the Effect tab's GPU time). Only where the device offers them (WebGPU's
   * `timestamp-query` feature, WebGL 2's `EXT_disjoint_timer_query_webgl2`);
   * default false (queries cost a little on every pass).
   */
  trackTimestamp?: boolean;
  /** The depth buffer (the `depth_buffer` setting): standard (absent), logarithmic or reversed Z. */
  depthBuffer?: 'standard' | 'logarithmic' | 'reversed';
  /** Each uncaptured error of the WebGPU device (`uncapturederror`: work the GPU refused and did not draw). */
  onGpuError?: (type: string, message: string) => void;
  /** Each WebGPU device before anything is made on it (a rebuilt renderer has another). */
  onDevice?: (device: GpuDeviceLike) => void;
  /** Tests inject stubs; the browser uses three and `navigator.gpu`. */
  deps?: Partial<RendererFactoryDeps>;
}

const BROWSER_DEPS: RendererFactoryDeps = {
  gpu: pageGpu,
  secureContext: () => (globalThis as { isSecureContext?: boolean }).isSecureContext === true,
  createNode: (p) => {
    const r = new WebGPURenderer({
      canvas: p.canvas as HTMLCanvasElement,
      antialias: p.antialias,
      alpha: p.alpha,
      powerPreference: p.powerPreference,
      forceWebGL: p.forceWebGL,
      ...(p.trackTimestamp === true ? { trackTimestamp: true } : {}),
      // The depth precision (three falls back to standard where reversed Z is unsupported).
      ...(p.depthBuffer === 'logarithmic' ? { logarithmicDepthBuffer: true } : p.depthBuffer === 'reversed' ? { reversedDepthBuffer: true } : {}),
      // The probed device (WebGPUBackend takes it instead of requesting its own).
      ...(p.device !== undefined ? { device: p.device } : {}),
      // The factory's WebGL 2 context (WebGLBackend takes it instead of asking the canvas).
      ...(p.context !== undefined ? { context: p.context } : {}),
    } as unknown as ConstructorParameters<typeof WebGPURenderer>[0]);
    // Data textures read as given on WebGL 2 too (no flip uniform to set for every draw).
    installTexelReads();
    installInputRefresh();
    installLightsCompare();
    // Every renderer can draw lights whose layer masks leave some objects unlit or unshadowed.
    registerLayeredLights();
    // And the probe lighting (its light, and the lights node that lets it replace the ambient light).
    registerProbeLighting(r as never);
    // And the clustered point and spot lights, and their heat map (a lighting debug view).
    registerClusteredLights();
    registerClusterHeat();
    // First of the steps round a draw, so asked last: a draw about which nothing changed is given again as it was.
    installKeptDraws(r as never);
    // What draws are given in numbers lies in a few buffers, sent together.
    installUniformPages(r);
    // Then a draw never drawn, which waits for its program.
    registerFirstDraws(r as never);
    // And projected decals (each draw a decal can reach wears its material's decal variant).
    registerProjectedDecals(r as never);
    // And the screen-space ambient occlusion, a light every lit material takes into its indirect light.
    registerScreenSpaceOcclusion();
    registerContactShadows();
    // And the voxel sun heights, a light the key light's shadow reads past its map.
    registerSunField();
    // And the voxel light volume, a light voxel surfaces read their soft light from in place of the flat ambient.
    registerVoxelLightVolume();
    // And, where no volume is drawn, its flat stand-in under a roof alone.
    registerVoxelIndoorLight();
    registerReflections();
    // And objects that take no local light (their material's mode variant per draw).
    installLocalLightModes(r as never);
    // And objects held in the view (theirs per draw, which the steps above then vary further).
    installHeldDraws(r as never);
    // Last, so it sees each draw's material as the scene gave it: a program past the GPU's texture units draws a fallback.
    installTextureUnitGuard(r as never);
    return r as unknown as NodeRendererLike;
  },
  probe: (gpu, secure, timeoutMs) => probeWebGpu(gpu, secure, timeoutMs),
  now: () => performance.now(),
};

/**
 * Create the renderer for a canvas. Never throws: failures surface as
 * `state: 'failed'` with the reason.
 */
export function createRenderer(o: CreateRendererOptions): RendererHandle {
  // Before the first model is read: from then on no code that reads its lists may meet a matrix.
  installPlainMatrices();
  const deps: RendererFactoryDeps = { ...BROWSER_DEPS, ...o.deps };
  const canvas = o.canvas as RendererCanvasLike | null;
  const antialias = o.antialias ?? true;
  const alpha = o.alpha ?? false;
  const powerPreference = o.powerPreference ?? 'high-performance';
  const listeners = new Set<() => void>();
  let renderer: AnyRenderer | null = null;
  let generation = 0;
  let disposed = false;
  let info: RendererInfo = { requested: o.preference, source: o.source, backend: null, api: null, state: 'initialising', reason: 'choosing a backend', recoveries: 0 };
  let readyWaiters: Array<(ok: boolean) => void> = [];
  const releases: Array<() => void> = [];
  const prefix = o.source === 'url' ? `${SOURCE_TEXT.url}${o.preference}` : o.source === 'setting' ? `${SOURCE_TEXT.setting} ${o.preference}` : `${SOURCE_TEXT.default} ${o.preference}`;

  const publish = (next: Partial<RendererInfo>): void => {
    info = { ...info, ...next, ...(next.reason !== undefined ? { reason: `${prefix}: ${clip(next.reason)}` } : {}) };
    try {
      canvas?.setAttribute?.('data-tl-renderer', info.backend ?? 'pending');
      canvas?.setAttribute?.('data-tl-renderer-state', info.state);
      canvas?.setAttribute?.('data-tl-renderer-reason', info.reason);
    } catch {
      /* attributes are diagnostics only */
    }
    if (info.state === 'ready' || info.state === 'failed') {
      const waiters = readyWaiters;
      readyWaiters = [];
      for (const w of waiters) w(info.state === 'ready');
    }
    for (const l of [...listeners]) {
      try {
        l();
      } catch {
        /* a listener's failure never breaks the renderer */
      }
    }
  };

  // ---- WebGPURenderer: probe (auto/webgpu), build, init; rebuild after a loss ----------
  let initialised = false;
  let lost = false;
  /** When the device drawing now was ready (null: none drew yet). From then on the canvas takes no other API than WebGPU. */
  let drewAt: number | null = null;
  /** When the device was lost that is asked for again, the next wait, and the one under way. */
  let lostAt = 0;
  let nextWait = DEVICE_RETRY_FIRST_MS;
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let node: NodeRendererLike | null = null;
  /**
   * The device the factory probed for `node`. three's WebGPUBackend
   * destroys only a device it requested itself, so the factory destroys the
   * one it passed in once the renderer is disposed — else every disposed
   * WebGPU renderer (each Play stop, preview close, backend swap) kept its
   * device and every buffer on it until the collector found them.
   */
  let nodeDevice: GpuDeviceLike | null = null;
  /** Stops listening to `nodeDevice`'s uncaptured errors. */
  let unlistenErrors: (() => void) | null = null;
  /** The live-renderer registration of `node` (dispose.ts releases per-object buffers in live renderers). */
  let untrackNode: (() => void) | null = null;
  /** The released node builds the renderer keeps for a while (null: none installed). */
  let buildReuse: BuildReuse | null = null;
  /** Removes `node`'s listeners from the textures it set up (see dispose.ts). */
  let loseOnDispose = o.loseContextOnDispose === true;

  /** The WebGL 2 context's lose extension (taken while the context exists; the handle decides when to use it). */
  let loseExt: LoseContextLike | null = null;

  const destroyDevice = (device: GpuDeviceLike | null, after?: Promise<unknown>): void => {
    if (device === null || typeof device.destroy !== 'function') return;
    void Promise.resolve(after).then(() => {
      try {
        device.destroy!();
      } catch {
        /* best effort: a lost device is gone already */
      }
    });
  };

  const dropRenderer = (final = false): void => {
    const old = node;
    const oldDevice = nodeDevice;
    untrackNode?.();
    untrackNode = null;
    unlistenErrors?.();
    unlistenErrors = null;
    buildReuse?.releaseAll();
    buildReuse = null;
    node = null;
    nodeDevice = null;
    renderer = null;
    initialised = false;
    if (old === null) return;
    // three's WebGLBackend.dispose() keeps the context of a canvas it was given: the handle decides.
    const lose = final && loseOnDispose ? loseExt : null;
    // What it could not free goes on listening to what the next renderer draws, and nothing else would show it.
    const done = (async () => old.dispose())().catch((e: unknown) => console.warn(`[thirdlight] a renderer let go of was not freed to its end: ${messageOf(e)}`));
    destroyDevice(oldDevice, done);
    if (lose !== null) {
      void done.then(() => {
        try {
          lose.loseContext();
        } catch {
          /* best effort */
        }
      });
    }
  };

  const build = (device: GpuDeviceLike | null, reason: string): void => {
    if (disposed) return;
    dropRenderer();
    if (device === null) drawsWithWebGl2();
    // The WebGL 2 backend: the context is asked for here, synchronously, with the
    // attributes three's WebGLBackend uses, so a canvas without WebGL 2 fails at once
    // (the scene adapter's `render_unsupported` contract) instead of in init().
    let context: unknown;
    if (device === null && typeof canvas?.getContext === 'function') {
      try {
        context = canvas.getContext('webgl2', { antialias, alpha: true, depth: true, stencil: false, powerPreference }) ?? null;
      } catch {
        context = null;
      }
      if (context === null) {
        publish({ backend: null, api: null, state: 'failed', reason: `${reason}, but this canvas has no WebGL 2 context` });
        return;
      }
      try {
        loseExt = ((context as { getExtension?: (n: string) => unknown }).getExtension?.('WEBGL_lose_context') as LoseContextLike | null | undefined) ?? null;
      } catch {
        loseExt = null;
      }
    }
    if (device !== null) o.onDevice?.(device);
    let r: NodeRendererLike;
    try {
      r = deps.createNode({ canvas: o.canvas, antialias, alpha, powerPreference, forceWebGL: device === null, ...(device !== null ? { device } : {}), ...(context !== undefined ? { context } : {}), ...(o.trackTimestamp === true ? { trackTimestamp: true } : {}), ...(o.depthBuffer === 'logarithmic' || o.depthBuffer === 'reversed' ? { depthBuffer: o.depthBuffer } : {}) });
      r.setClearColor(o.clearColor, o.clearAlpha);
    } catch (e) {
      destroyDevice(device);
      publish({ backend: null, api: null, state: 'failed', reason: `the renderer could not be created: ${messageOf(e)}` });
      return;
    }
    node = r;
    nodeDevice = device;
    if (device !== null && o.onGpuError !== undefined) unlistenErrors = listenGpuErrors(device as GpuErrorSource, o.onGpuError);
    untrackNode = trackRenderer(r);
    renderer = r as unknown as AnyRenderer;
    generation += 1;
    lost = false;
    r.onDeviceLost = (lossInfo) => onLost(r, lossInfo);
    // three passes over a device that was destroyed. Chromium destroys one too, when its canvas can show nothing drawn
    // with it any more; this handle destroys one only once its renderer is let go of.
    if (device !== null) void device.lost.then((l) => onLost(r, { api: 'WebGPU', message: l.message ?? '', reason: l.reason ?? null }));
    publish({ backend: device !== null ? 'webgpu' : 'webgl2', api: null, state: 'initialising', reason: `${reason} (initialising)` });
    r.init().then(
      () => {
        if (disposed || node !== r) return;
        initialised = true;
        installValuesOnKeys(r);
        // Node programs and pipelines made from now on, as marks (what a changing scene still builds).
        installProgramKeys(r);
        installProgramText(r);
        installFittingVaryings(r);
        installBuildMarks(r);
        // A precompile's draws are built for their target as it is when they are built (see node-builds.ts).
        installPrecompileTargets(r);
        installPrecompileTurns(r);
        // What a render object or an attribute never had made is not released (see dispose.ts).
        installBindingRelease(r);
        installUnbuiltRelease(r);
        installAttributeRelease(r);
        // A re-bake's new objects reuse the builds of the ones they replace.
        buildReuse = installBuildReuse(r, buildKeepFromUrl(pageSearch()));
        // Vertex paint streams are as tall as this device's textures can be (see vertex-paint-draw.ts).
        setPaintStreamDevice(r.backend as Parameters<typeof setPaintStreamDevice>[0]);
        // A page that writes captures measures the frame's parts (submit, the canvas acquire, readbacks).
        if (new URLSearchParams(pageSearch()).has(PROFILE_CAPTURE_QUERY)) installFrameParts(r as never);
        // After the measure, which then counts the submits that are made, and before whatever writes to buffers as work is submitted.
        shareEncoder(r as never, pageSearch());
        installVertexPacks(r, pageSearch());
        const onGpu = r.backend.isWebGPUBackend === true;
        if (onGpu) drewAt = deps.now();
        publish({
          backend: onGpu ? 'webgpu' : 'webgl2',
          api: onGpu ? 'webgpu' : 'webgl2',
          state: 'ready',
          reason: device !== null && !onGpu ? `${reason}, but WebGPU did not start: WebGL 2 backend` : reason,
        });
      },
      (e: unknown) => {
        if (disposed || node !== r) return;
        if (device !== null) {
          // WebGPU would not start after all: the WebGL 2 backend, on a canvas that can still give its context.
          const why = `WebGPU init failed (${messageOf(e)})`;
          if (drewAt === null) build(null, `${why}: WebGL 2 backend`);
          else askAgain(why);
          return;
        }
        dropRenderer();
        publish({ backend: null, api: null, state: 'failed', reason: `the WebGL 2 backend did not start: ${messageOf(e)}` });
      },
    );
  };

  const start = (reasonSuffix: string): void => {
    if (o.preference === 'webgl2') {
      build(null, `${decideBackend('webgl2', null).reason}${reasonSuffix}`);
      return;
    }
    const gpu = deps.gpu();
    if (!hasWebGpuApi(gpu)) {
      // No navigator.gpu (a plain-http page, an older browser): nothing to probe, WebGL 2 at once.
      build(null, `${decideBackend(o.preference, { ok: false, reason: noWebGpuReason(deps.secureContext()) }).reason}${reasonSuffix}`);
      return;
    }
    publish({ backend: null, api: null, state: 'initialising', reason: `probing WebGPU${reasonSuffix}` });
    void deps.probe(gpu, deps.secureContext(), o.preference === 'webgpu' ? WEBGPU_FORCED_PROBE_TIMEOUT_MS : WEBGPU_PROBE_TIMEOUT_MS).then((probe) => {
      if (disposed) {
        if (probe.ok) probe.device.destroy?.();
        return;
      }
      const d = decideBackend(o.preference, probe);
      if (!probe.ok && drewAt !== null) askAgain(probe.reason);
      else build(d.backend === 'webgpu' && probe.ok ? probe.device : null, `${d.reason}${reasonSuffix}`);
    });
  };

  /** A new device for the one lost, and which rebuild in a row it is. */
  const restart = (): void => start(`; rebuilt after a lost device (${info.recoveries}/${MAX_RENDERER_RECOVERIES})`);

  /** The browser has no device to give in place of the lost one: it is asked again after a wait. */
  const askAgain = (why: string): void => {
    dropRenderer();
    if (deps.now() - lostAt >= DEVICE_RETRY_FOR_MS) {
      publish({ backend: null, api: null, state: 'failed', reason: `no WebGPU device came back after one was lost (${why}): reload the page` });
      return;
    }
    publish({ state: 'lost', reason: `${why}: asking for a new device in ${nextWait / 1000} s` });
    waiting = setTimeout(restart, nextWait);
    nextWait = Math.min(2 * nextWait, DEVICE_RETRY_LONGEST_MS);
  };

  const onLost = (r: NodeRendererLike, lossInfo: { api: string; message: string; reason: string | null }): void => {
    if (disposed || node !== r || lost) return;
    lost = true;
    initialised = false;
    const what = `${lossInfo.api} ${lossInfo.api === 'WebGL' ? 'context' : 'device'} lost (${clip(lossInfo.message)}${lossInfo.reason !== null ? `, ${lossInfo.reason}` : ''})`;
    if (lossInfo.api === 'WebGL') {
      // The browser restores a lost WebGL context on the same canvas; the
      // WebGL 2 backend does not rebuild itself, so a new renderer is made then.
      publish({ state: 'lost', reason: `${what}: waiting for the browser to restore it` });
      return;
    }
    lostAt = deps.now();
    nextWait = DEVICE_RETRY_FIRST_MS;
    const n = (drewAt !== null && lostAt - drewAt >= DEVICE_HELD_MS ? 0 : info.recoveries) + 1;
    const again = n <= MAX_RENDERER_RECOVERIES;
    // Told before the renderer goes: who kept something on its device alone lets go of it while the renderer still knows it.
    if (again) publish({ state: 'lost', recoveries: n, reason: `${what}: rebuilding (${n}/${MAX_RENDERER_RECOVERIES})` });
    else publish({ backend: null, api: null, state: 'failed', reason: `${what}: gave up after ${MAX_RENDERER_RECOVERIES} rebuilds (reload the page)` });
    dropRenderer();
    if (again) restart();
  };

  if (typeof canvas?.addEventListener === 'function') {
    const onRestored = (): void => {
      if (disposed || !lost || info.backend !== 'webgl2') return;
      const n = info.recoveries + 1;
      publish({ recoveries: n });
      build(null, `${decideBackend('webgl2', null).reason}; rebuilt after a restored WebGL context (${n})`);
    };
    canvas.addEventListener('webglcontextrestored', onRestored, false);
    releases.push(() => canvas.removeEventListener?.('webglcontextrestored', onRestored, false));
  }

  start('');

  return {
    current: () => renderer,
    ready: () => renderer !== null && initialised && !lost && !disposed,
    generation: () => generation,
    info: () => ({ ...info }),
    whenReady: () => {
      if (disposed) return Promise.resolve(false);
      if (info.state === 'ready' && initialised) return Promise.resolve(true);
      if (info.state === 'failed') return Promise.resolve(false);
      return new Promise<boolean>((resolve) => readyWaiters.push(resolve));
    },
    onChange: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    dispose: (options) => {
      if (disposed) return;
      disposed = true;
      clearTimeout(waiting);
      if (options?.loseContext !== undefined) loseOnDispose = options.loseContext;
      listeners.clear();
      for (const release of releases) release();
      releases.length = 0;
      dropRenderer(true);
      const waiters = readyWaiters;
      readyWaiters = [];
      for (const w of waiters) w(false);
    },
  };
}

/**
 * The renderer's live GPU resources. `programs` counts the render pipelines
 * WebGPURenderer holds (its `info.memory` has no program count; the archived
 * WebGL renderer reported `info.programs`). Also the attribute,
 * storage-buffer, render-target and uniform-buffer counts (the leak tests
 * compare every count with its baseline).
 */
export interface RendererMemoryCounts {
  geometries: number;
  textures: number;
  programs: number;
  attributes: number;
  indexAttributes: number;
  storageAttributes: number;
  renderTargets: number;
  uniformBuffers: number;
}

export function rendererMemory(r: AnyRenderer): RendererMemoryCounts {
  const m = (r.info as unknown as { memory?: Record<string, number | undefined> }).memory ?? {};
  const n = (k: string): number => (typeof m[k] === 'number' ? (m[k] as number) : 0);
  return {
    geometries: n('geometries'),
    textures: n('textures'),
    programs: n('programs'),
    attributes: n('attributes'),
    indexAttributes: n('indexAttributes'),
    storageAttributes: n('storageAttributes'),
    renderTargets: n('renderTargets'),
    uniformBuffers: n('uniformBuffers'),
  };
}
