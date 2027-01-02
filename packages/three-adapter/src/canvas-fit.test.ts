import { afterEach, describe, expect, it, vi } from 'vitest';

import { CanvasFit, type CanvasLike } from './canvas-fit';

const host = { pixelRatioCap: () => 2, sharpPixels: () => false };

describe('CanvasFit ResizeObserver caching', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('caches canvas size once observed without re-reading clientWidth/clientHeight, and disconnects on dispose', () => {
    class FakeElement {}
    let callback: ResizeObserverCallback | null = null;
    let observed: unknown = null;
    let disconnected = false;
    class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        callback = cb;
      }
      observe(target: Element): void {
        observed = target;
      }
      disconnect(): void {
        disconnected = true;
      }
    }
    vi.stubGlobal('Element', FakeElement);
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);

    let reads = 0;
    let w = 800;
    let h = 600;
    const canvas = new FakeElement() as unknown as CanvasLike;
    Object.defineProperties(canvas, {
      clientWidth: { get: () => ((reads += 1), w) },
      clientHeight: { get: () => ((reads += 1), h) },
      width: { value: 0, writable: true },
      height: { value: 0, writable: true },
    });

    const fit = new CanvasFit(canvas, host);
    expect(observed).toBe(canvas);
    // Before first observer notification, falls back to layout properties.
    expect(fit.canvasSize()).toEqual([800, 600]);
    expect(reads).toBe(2);

    // Observer delivers a resize event; subsequent canvasSize() reads use the cache.
    w = 1280;
    h = 720;
    callback!([{ contentRect: { width: 1280, height: 720 } } as ResizeObserverEntry], {} as ResizeObserver);
    expect(reads).toBe(4);
    expect(fit.canvasSize()).toEqual([1280, 720]);
    expect(fit.canvasSize()).toEqual([1280, 720]);
    expect(reads).toBe(4);

    // Mutating the returned array must not corrupt the cached value.
    const sz = fit.canvasSize();
    sz[0] = 1;
    expect(fit.canvasSize()).toEqual([1280, 720]);

    // Dispose disconnects observer and clears cache.
    fit.dispose();
    expect(disconnected).toBe(true);
    expect(fit.canvasSize()).toEqual([1280, 720]);
    expect(reads).toBe(6);
  });

  it('works cleanly with plain non-Element stubs', () => {
    const fit = new CanvasFit({ clientWidth: 640, clientHeight: 360, width: 0, height: 0 }, host);
    expect(fit.canvasSize()).toEqual([640, 360]);
    fit.dispose();
  });
});
