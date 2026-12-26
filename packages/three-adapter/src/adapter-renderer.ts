/**
 * The adapter's renderer: created lazily on the first frame through the one
 * renderer factory (WebGPURenderer on WebGPU or WebGL 2), set up again when a
 * new one becomes ready (a lost device), the canvas' WebGL context lifecycle,
 * the size of its drawing buffer, and what the diagnostics report about the
 * choice.
 *
 * Kept apart from the adapter so the renderer's lifetime is owned in one place.
 */
import { frameArbiter } from '@thirdlight/shared';
import * as THREE from 'three/webgpu';

import { setDecalDepthMode } from './mesh-decals';
import { renderPixelRatio, sharpFit } from './environment';
import { adapterError, type AdapterError } from './errors';
import { GpuErrorLog } from './gpu-errors';
import { createRenderer, DEFAULT_RENDERER_PREFERENCE, type AnyRenderer, type RendererHandle, type RendererInfo } from './renderer-factory';
import { addSeat, inSeat, removeSeat, takesSeats } from './renderer-seats';
import type { SceneAdapterOptions } from './adapter-types';

/** Structural canvas surface (duck-typed: the adapter never assumes a
 *  real HTMLCanvasElement, so Node unit tests can pass a stub). */
export interface CanvasLike {
  getContext?: (type: string, options?: unknown) => unknown;
  toDataURL?: (type?: string) => string;
  addEventListener?: (type: string, listener: (event: unknown) => void, options?: unknown) => void;
  removeEventListener?: (type: string, listener: (event: unknown) => void, options?: unknown) => void;
  clientWidth?: number;
  clientHeight?: number;
  width?: number;
  height?: number;
  setAttribute?: (name: string, value: string) => void;
  getBoundingClientRect?: () => { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };
  readonly style?: { imageRendering: string };
}

/** What a (re)created renderer sets up in the rest of the adapter. */
export interface AdapterRendererHost {
  /** The quality level's pixel-ratio cap. */
  pixelRatioCap(): number;
  /** Whether frames are drawn with sharp pixels (render-control.ts). */
  sharpPixels(): boolean;
  /** Before set-up: what held the previous renderer (the environment renderer) goes. */
  dropRendererState(): void;
  /** After set-up: the parts that draw with it follow (effects, lights, the precompile). */
  adopted(renderer: AnyRenderer, api: 'webgpu' | 'webgl2'): void;
}

export class AdapterRenderer {
  /** The renderer handle (the factory's); its renderer may be replaced after a loss. */
  handle: RendererHandle | null = null;
  backend: 'webgl2' | 'webgpu' | null = null;
  info: string | null = null;
  pixelRatio = 1;
  /** Creation was tried (a failure is not tried again). */
  attempted = false;
  /** The renderer choice as last seen (kept for diagnostics after dispose). */
  lastInfo: RendererInfo | null = null;
  /** The WebGL context is lost (no frame is drawn until it is restored). */
  contextLost = false;
  /** The renderer generation the parts were set up for. */
  private generation = 0;
  private gone = false;
  /** The GPU's uncaptured errors (counted, the newest kept, each new message a Problem; captures read it). */
  readonly gpuErrors: GpuErrorLog;
  /** Releases of the WebGL context listeners this adapter owns. */
  private readonly releases: Array<() => void> = [];
  private readonly size = new THREE.Vector2();
  /** The canvas' own `image-rendering` while sharp pixels have theirs on it (null: they have not). */
  private rendering: string | null = null;

  constructor(
    readonly canvas: CanvasLike | null,
    private readonly opts: Pick<SceneAdapterOptions, 'renderer' | 'antialias' | 'gpuErrorProblem'>,
    private readonly host: AdapterRendererHost,
  ) {
    this.gpuErrors = new GpuErrorLog(opts.gpuErrorProblem);
    // Loss is reported as a structured `render_context_lost` (no render into a dead context); three.js
    // re-initializes its own GL state on restoration and this clears the flag. Exactly these two listeners are
    // owned, released in dispose().
    if (typeof canvas?.addEventListener === 'function') {
      const onLost = (event: unknown): void => {
        this.contextLost = true;
        const e = event as { preventDefault?: () => void } | null;
        if (typeof e?.preventDefault === 'function') e.preventDefault();
      };
      const onRestored = (): void => {
        this.contextLost = false;
      };
      canvas.addEventListener('webglcontextlost', onLost, false);
      canvas.addEventListener('webglcontextrestored', onRestored, false);
      this.releases.push(
        () => canvas.removeEventListener?.('webglcontextlost', onLost, false),
        () => canvas.removeEventListener?.('webglcontextrestored', onRestored, false),
      );
    }
  }

  /** This picture is drawn beside another adapter's, with its renderer. */
  get shares(): boolean {
    return this.opts.renderer?.shared !== undefined;
  }

  /** This picture comes beside others that go on (somebody joined the game): what it is made of comes as their frames have time for it. */
  get joins(): boolean {
    return this.shares && frameArbiter.shows;
  }

  /** Do something to the renderer as it is while it draws this adapter's picture: one that draws another's too gives this one its seat. */
  inPicture<T>(act: () => T): T {
    const r = this.shares ? this.seated() : null;
    return r === null ? act() : inSeat(r, this.canvas, act);
  }

  /** The other adapter's renderer once this picture has its seat there (null: it is not ready, or draws one picture only). */
  private seated(): AnyRenderer | null {
    if (this.gone) return null;
    this.handle ??= this.opts.renderer!.shared!();
    const r = this.handle?.current() ?? null;
    if (r === null || !this.handle!.ready() || !takesSeats(r)) return null;
    addSeat(r, this.canvas);
    return r;
  }

  canvasSize(): [number, number] {
    const c = this.canvas;
    const w = Math.max(1, Math.floor(c?.clientWidth ?? c?.width ?? 0));
    const h = Math.max(1, Math.floor(c?.clientHeight ?? c?.height ?? 0));
    return [w, h];
  }

  /**
   * The canvas' size, with the drawing buffer made to fit it. Only a change makes it again: the environment renderer
   * makes its whole post stack to its size.
   */
  fit(renderer: AnyRenderer): [number, number] {
    const [w, h] = this.canvasSize();
    if (this.host.sharpPixels()) {
      this.fitSharp(renderer);
      return [w, h];
    }
    if (this.rendering !== null) {
      this.letSharpGo();
      this.pixelRatio = renderPixelRatio(globalThis.window?.devicePixelRatio, this.host.pixelRatioCap());
      renderer.setPixelRatio(this.pixelRatio);
    }
    const current = renderer.getSize(this.size);
    if (current.x !== w || current.y !== h || this.canvas?.width !== Math.floor(w * renderer.getPixelRatio())) renderer.setSize(w, h, false);
    return [w, h];
  }

  /**
   * The drawing buffer for sharp pixels (`sharpFit`), which the browser enlarges in whole steps, without smoothing. The
   * display's scale is asked every time: a window moved to another screen, or zoomed, has another.
   */
  private fitSharp(renderer: AnyRenderer): void {
    const { canvas } = this;
    if (this.rendering === null) {
      this.rendering = canvas?.style?.imageRendering ?? '';
      if (canvas?.style !== undefined) canvas.style.imageRendering = 'pixelated';
    }
    const dpr = globalThis.window?.devicePixelRatio ?? 1;
    const [w, h] = this.displayPixels(dpr);
    const fit = sharpFit(w, h, dpr, this.host.pixelRatioCap());
    this.pixelRatio = fit.ratio;
    if (canvas?.width === fit.width && canvas.height === fit.height && renderer.getPixelRatio() === fit.ratio) return;
    // three takes a size in CSS pixels and rounds it down once it is multiplied: half a pixel more comes out as asked.
    renderer.setDrawingBufferSize((fit.width + 0.5) / fit.ratio, (fit.height + 0.5) / fit.ratio, fit.ratio);
  }

  /** The display's own pixels under the canvas: a browser moves a box's edges to the nearest ones. */
  private displayPixels(dpr: number): [number, number] {
    const box = this.canvas?.getBoundingClientRect?.();
    if (box === undefined) {
      const [w, h] = this.canvasSize();
      return [Math.round(w * dpr), Math.round(h * dpr)];
    }
    return [Math.max(1, Math.round(box.right * dpr) - Math.round(box.left * dpr)), Math.max(1, Math.round(box.bottom * dpr) - Math.round(box.top * dpr))];
  }

  private letSharpGo(): void {
    if (this.rendering !== null && this.canvas?.style !== undefined) this.canvas.style.imageRendering = this.rendering;
    this.rendering = null;
  }

  /** The canvas says something about the frame (an export has no other in-page diagnostics surface). */
  mark(name: string, value: string): void {
    if (typeof this.canvas?.setAttribute === 'function') this.canvas.setAttribute(name, value);
  }

  /** The renderer, created on the first call (null: there is one, or the one this picture shares is still to come; else why there is none). */
  ensure(disposed: boolean): AdapterError | null {
    if (disposed) return adapterError('adapter_disposed', 'adapter is disposed');
    if (this.handle) return null;
    if (this.shares) return null;
    if (this.attempted) return adapterError('render_unsupported', 'renderer creation previously failed (no canvas renderer in this environment)');
    const canvas = this.canvas;
    if (typeof canvas?.getContext !== 'function') {
      this.attempted = true;
      return adapterError('canvas_invalid', 'canvas argument is missing or does not expose getContext()');
    }
    this.attempted = true;
    const opts = this.opts;
    try {
      const handle = createRenderer({
        canvas,
        preference: opts.renderer?.preference ?? DEFAULT_RENDERER_PREFERENCE,
        source: opts.renderer?.source ?? 'default',
        antialias: opts.antialias ?? true,
        powerPreference: 'high-performance',
        // Opaque black where nothing is drawn (what WebGLRenderer always cleared to).
        clearColor: 0x000000,
        clearAlpha: 1,
        // The game canvas is not drawn to again after dispose: free its WebGL context.
        loseContextOnDispose: true,
        ...(opts.renderer?.depthBuffer !== undefined ? { depthBuffer: opts.renderer.depthBuffer } : {}),
        ...(opts.renderer?.trackTimestamp === true ? { trackTimestamp: true } : {}),
        onGpuError: (type, message) => this.gpuErrors.record(type, message),
        ...(opts.renderer?.deps !== undefined ? { deps: opts.renderer.deps } : {}),
      });
      this.handle = handle;
      const onChange = opts.renderer?.onChange;
      if (onChange !== undefined) handle.onChange(() => onChange(handle.info()));
      this.pixelRatio = renderPixelRatio(globalThis.window?.devicePixelRatio, this.host.pixelRatioCap());
      // Set up when it is ready (adopt): WebGPURenderer initialises asynchronously.
      return null;
    } catch {
      this.handle = null;
      this.backend = null;
      this.info = null;
      return adapterError('render_unsupported', 'renderer creation failed (non-browser environment or no WebGPU/WebGL 2)');
    }
  }

  /** A (re)created WebGPURenderer became ready: set it up, and what held the previous renderer is rebuilt. */
  adopt(handle: RendererHandle, r: AnyRenderer): void {
    if (handle.generation() === this.generation) return;
    this.generation = handle.generation();
    this.host.dropRendererState();
    if (this.shares) this.pixelRatio = renderPixelRatio(globalThis.window?.devicePixelRatio, this.host.pixelRatioCap());
    r.setPixelRatio(this.pixelRatio);
    const inf = handle.info();
    this.backend = inf.api;
    const api = inf.api === 'webgpu' ? 'webgpu' : 'webgl2';
    this.info = `WebGPURenderer (${inf.api === 'webgpu' ? 'WebGPU' : 'WebGL 2'})`;
    this.host.adopted(r, api);
    // The depth buffer the renderer draws with (reversed Z falls back to standard without support).
    const depth = r as { reversedDepthBuffer?: boolean; logarithmicDepthBuffer?: boolean };
    const depthMode = depth.reversedDepthBuffer === true ? 'reversed' : depth.logarithmicDepthBuffer === true ? 'logarithmic' : 'standard';
    this.mark('data-tl-depth', depthMode);
    // Mesh decals take their fixed depth offset only with a standard depth buffer.
    setDecalDepthMode(depthMode);
  }

  /** The quality level's pixel-ratio cap changed (a sharp picture takes it with its next fit). */
  setPixelRatioCap(cap: number): void {
    if (this.rendering !== null) return;
    this.pixelRatio = renderPixelRatio(globalThis.window?.devicePixelRatio, cap);
    const r = this.shares ? this.seated() : (this.handle?.current() ?? null);
    if (r !== null) this.inPicture(() => r.setPixelRatio(this.pixelRatio));
  }

  /** The live renderer (null: none yet, or disposed). */
  current(): AnyRenderer | null {
    return this.handle?.current() ?? null;
  }

  /** A renderer is still being made (the next frames may be skipped). */
  starting(): boolean {
    if (this.failed()) return false;
    const h = this.handle;
    // No renderer yet: the next frame creates one.
    return h === null || (h.info().state !== 'lost' && (h.current() === null || !h.ready()));
  }

  /** There is no renderer and none will come: making one was refused, or given up. */
  failed(): boolean {
    const h = this.handle;
    return h === null ? this.attempted || typeof this.canvas?.getContext !== 'function' : h.info().state === 'failed';
  }

  /** The context listeners go; the renderer is disposed (its WebGL 2 backend drops its context). */
  dispose(): void {
    for (const release of this.releases) {
      try { release(); } catch { /* best effort */ }
    }
    this.releases.length = 0;
    this.contextLost = false;
    this.letSharpGo();
  }

  /** This picture is drawn no more: its renderer goes, or draws the others'. */
  disposeRenderer(): void {
    this.gone = true;
    if (this.handle) {
      this.lastInfo = this.handle.info();
      try {
        const r = this.shares ? this.handle.current() : null;
        if (r !== null) removeSeat(r, this.canvas);
        if (!this.shares) this.handle.dispose();
      } catch { /* best effort */ }
    }
    this.handle = null;
  }
}
