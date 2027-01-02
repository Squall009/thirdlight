/**
 * The size of a canvas' drawing buffer: that of its box on the page, at the display's scale as far as the quality level
 * lets it go, or in whole steps of the display's own pixels where the frames are drawn with sharp ones.
 *
 * The renderer draws on this canvas while any of it is asked (a split screen's other pictures have theirs).
 */
import * as THREE from 'three';

import { renderPixelRatio, sharpFit } from './environment';
import type { AnyRenderer } from './renderer-factory';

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

/** What the size goes by, whichever canvas it is of. */
export interface CanvasFitHost {
  /** The quality level's pixel-ratio cap. */
  pixelRatioCap(): number;
  /** Whether frames are drawn with sharp pixels (render-control.ts). */
  sharpPixels(): boolean;
}

export class CanvasFit {
  pixelRatio = 1;
  private readonly size = new THREE.Vector2();
  /** The canvas' own `image-rendering` while sharp pixels have theirs on it (null: they have not). */
  private rendering: string | null = null;
  private cachedSize: [number, number] | null = null;
  private observer: ResizeObserver | null = null;

  constructor(
    readonly canvas: CanvasLike | null,
    private readonly host: CanvasFitHost,
  ) {
    if (canvas !== null && typeof ResizeObserver === 'function' && typeof Element === 'function' && canvas instanceof Element) {
      this.observer = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (entry === undefined) return;
        const w = Math.max(1, Math.floor(canvas.clientWidth ?? entry.contentRect.width));
        const h = Math.max(1, Math.floor(canvas.clientHeight ?? entry.contentRect.height));
        this.cachedSize = [w, h];
      });
      this.observer.observe(canvas);
    }
  }

  /** The canvas' size on the page (CSS pixels). */
  canvasSize(): [number, number] {
    if (this.cachedSize !== null) return [this.cachedSize[0], this.cachedSize[1]];
    const c = this.canvas;
    const w = Math.max(1, Math.floor(c?.clientWidth ?? c?.width ?? 0));
    const h = Math.max(1, Math.floor(c?.clientHeight ?? c?.height ?? 0));
    return [w, h];
  }

  dispose(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.cachedSize = null;
  }

  /** The display's scale, as far as the quality level lets a picture go. */
  measure(cap = this.host.pixelRatioCap()): number {
    return (this.pixelRatio = renderPixelRatio(globalThis.window?.devicePixelRatio, cap));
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
      renderer.setPixelRatio(this.measure());
    }
    // (A canvas the renderer has not drawn on yet has a scale of its own.)
    if (renderer.getPixelRatio() !== this.pixelRatio) renderer.setPixelRatio(this.pixelRatio);
    const current = renderer.getSize(this.size);
    if (current.x !== w || current.y !== h || this.canvas?.width !== Math.floor(w * renderer.getPixelRatio())) renderer.setSize(w, h, false);
    return [w, h];
  }

  /** The quality level's cap changed: whether the picture is drawn at another scale for it now (a sharp one takes it with its next fit). */
  setCap(cap: number): boolean {
    if (this.rendering !== null) return false;
    this.measure(cap);
    return true;
  }

  /** The canvas is as it was before sharp pixels. */
  letSharpGo(): void {
    if (this.rendering !== null && this.canvas?.style !== undefined) this.canvas.style.imageRendering = this.rendering;
    this.rendering = null;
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
}
