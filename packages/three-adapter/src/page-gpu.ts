/**
 * The GPU a page draws on, as far as something has to know it before the page's renderer is there, or without one
 * (structural: no WebGPU typings needed). Its WebGPU adapter is asked for one way wherever it is asked for, so that a
 * machine with two graphics cards answers with the same one.
 */

export interface GpuDeviceLike {
  readonly lost: Promise<{ reason?: string | null; message?: string }>;
  destroy?(): void;
  pushErrorScope?(filter: string): void;
  popErrorScope?(): Promise<unknown>;
  createBuffer?(descriptor: { size: number; usage: number }): { destroy?(): void };
}
export interface GpuAdapterLike {
  readonly features?: Iterable<string>;
  readonly limits?: Readonly<Record<string, number | undefined>>;
  readonly info?: { vendor?: string; architecture?: string; description?: string; isFallbackAdapter?: boolean };
  requestDevice(descriptor?: { requiredFeatures?: string[]; requiredLimits?: Record<string, number> }): Promise<GpuDeviceLike>;
}
export interface GpuLike {
  requestAdapter(options?: Record<string, unknown>): Promise<GpuAdapterLike | null>;
}

/** Engine limit: how long the WebGPU probe may take before `auto` takes WebGL 2 (a hung adapter request must not stall the page). */
export const WEBGPU_PROBE_TIMEOUT_MS = 5000;

/** `navigator.gpu` (undefined without WebGPU). */
export const pageGpu = (): GpuLike | undefined => (globalThis as { navigator?: { gpu?: GpuLike } }).navigator?.gpu;

export function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

/** The adapter the page draws on (null: none). Rejects when the browser gives no answer within `timeoutMs`. */
export const requestPageAdapter = (gpu: GpuLike, timeoutMs: number): Promise<GpuAdapterLike | null> =>
  withTimeout(gpu.requestAdapter({ powerPreference: 'high-performance', featureLevel: 'compatibility' }), timeoutMs, 'requestAdapter');

/** The limits a device is asked for as high as its card has them: unasked it has what every card has. */
const RAISED_LIMITS = ['maxInterStageShaderVariables'] as const;

/** The device of `adapter` that the page draws with: all its features, and more than every card has where the engine can do with more. */
export function requestPageDevice(adapter: GpuAdapterLike): Promise<GpuDeviceLike> {
  const requiredLimits: Record<string, number> = {};
  for (const name of RAISED_LIMITS) {
    const most = adapter.limits?.[name];
    if (typeof most === 'number') requiredLimits[name] = most;
  }
  return adapter.requestDevice({ requiredFeatures: adapter.features !== undefined ? [...adapter.features] : [], requiredLimits });
}

/** The WebGPU feature of a device that takes compressed textures of any size. */
const UNALIGNED_COMPRESSION = 'texture-compression-unaligned';

/** A renderer of this page draws with WebGL 2. */
let webgl2 = false;
/** Whether the page's adapter has {@link UNALIGNED_COMPRESSION} (asked once, at the first need). */
let unaligned: Promise<boolean> | null = null;

/** Notes that a renderer of this page draws with WebGL 2, whatever adapter there is. */
export function drawsWithWebGl2(): void {
  webgl2 = true;
}

async function adapterTakesPartBlocks(): Promise<boolean> {
  const gpu = pageGpu();
  if (gpu === undefined) return false;
  const adapter = await requestPageAdapter(gpu, WEBGPU_PROBE_TIMEOUT_MS).catch(() => null);
  return adapter?.features !== undefined && [...adapter.features].includes(UNALIGNED_COMPRESSION);
}

/**
 * Whether the page's GPU takes a compressed texture whose sides end inside a block (formats are made of blocks of 4 × 4
 * texels). WebGPU does with a feature of its own, which the renderer asks for with every other the adapter has; WebGL 2
 * does not in the formats of desktop GPUs. One that does not refuses the texture, and WebGPU with it every pass that
 * draws from it: the whole picture stands still.
 */
export async function takesPartBlocks(): Promise<boolean> {
  unaligned ??= adapterTakesPartBlocks();
  return (await unaligned) && !webgl2;
}

interface NamingContext {
  getExtension(name: string): { UNMASKED_RENDERER_WEBGL?: number; loseContext?(): void } | null;
  getParameter(name: number): unknown;
}

/**
 * The graphics card as the browser names it (null: it does not). WebGPU keeps the name to itself, WebGL gives it to
 * every page: a context of one pixel is made for the question and given back. The name is for the page's own use: it
 * goes into no save, message, report or script.
 */
export function pageCardName(): string | null {
  try {
    const canvas = typeof OffscreenCanvas === 'undefined' ? document.createElement('canvas') : new OffscreenCanvas(1, 1);
    const gl = canvas.getContext('webgl', { powerPreference: 'high-performance', antialias: false, depth: false }) as unknown as NamingContext | null;
    const naming = gl?.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL;
    const name = naming === undefined ? null : gl!.getParameter(naming);
    gl?.getExtension('WEBGL_lose_context')?.loseContext?.();
    return typeof name === 'string' && name !== '' ? name : null;
  } catch {
    return null;
  }
}
