/** How the game's canvas is fitted: by the display's scale and the quality level, and in whole pixels for a sharp picture. */
import * as THREE from 'three/webgpu';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AdapterRenderer } from './adapter-renderer';
import type { CanvasLike } from './canvas-fit';
import type { AnyRenderer } from './renderer-factory';

/** A canvas laid out in CSS pixels, and what the adapter gives and asks of it. */
function stage(css: { width: number; height: number; left?: number; top?: number }, state: { sharp: boolean; cap: number }) {
  const { left = 0, top = 0 } = css;
  const box = { left, top, right: left + css.width, bottom: top + css.height };
  const canvas = {
    width: 300,
    height: 150,
    clientWidth: Math.round(css.width),
    clientHeight: Math.round(css.height),
    style: { imageRendering: 'auto' },
    getBoundingClientRect: () => box,
  } satisfies CanvasLike;
  let sizes = 0;
  const target = new THREE.CanvasTarget(canvas as unknown as HTMLCanvasElement);
  target.addEventListener('resize' as never, () => (sizes += 1));
  const renderer = new AdapterRenderer(canvas, {}, { pixelRatioCap: () => state.cap, sharpPixels: () => state.sharp, dropRendererState: () => undefined, adopted: () => undefined });
  return { canvas, renderer, three: target as unknown as AnyRenderer, sizes: () => sizes, drawn: () => [canvas.width, canvas.height] };
}

const display = (percent: number): void => void vi.stubGlobal('window', { devicePixelRatio: percent / 100 });

afterEach(() => vi.unstubAllGlobals());

describe('the game\'s canvas', () => {
  it('is drawn at one pixel a CSS pixel on a scaled display, and made again only when its size changes', () => {
    display(150);
    const s = stage({ width: 1280, height: 720 }, { sharp: false, cap: 1 });
    expect(s.renderer.fit.fit(s.three)).toEqual([1280, 720]);
    expect(s.drawn()).toEqual([1280, 720]);
    const before = s.sizes();
    s.renderer.fit.fit(s.three);
    expect(s.sizes()).toBe(before);
    expect(s.canvas.style.imageRendering).toBe('auto');
    s.canvas.clientWidth = 1000;
    s.renderer.fit.fit(s.three);
    expect(s.drawn()).toEqual([1000, 720]);
  });

  it.each([
    [100, 1920, 1080],
    [125, 1536, 864],
    [150, 1280, 720],
    [175, 1920 / 1.75, 1080 / 1.75],
  ])('is drawn at a full HD screen\'s own pixels with sharp pixels, scaled to %i %%', (percent, width, height) => {
    display(percent);
    const s = stage({ width, height }, { sharp: true, cap: 1 });
    // The page and its scripts go on counting in CSS pixels.
    expect(s.renderer.fit.fit(s.three)).toEqual([Math.round(width), Math.round(height)]);
    expect(s.drawn()).toEqual([1920, 1080]);
    expect((s.three as unknown as THREE.CanvasTarget).getDrawingBufferSize(new THREE.Vector2()).toArray()).toEqual([1920, 1080]);
    expect(s.renderer.pixelRatio).toBe(percent / 100);
    expect(s.canvas.style.imageRendering).toBe('pixelated');
    const before = s.sizes();
    s.renderer.fit.fit(s.three);
    expect(s.sizes()).toBe(before);
  });

  it('takes the pixels a box between two of them is drawn on', () => {
    display(150);
    // 853.33 CSS pixels from 100.2 on: a browser paints it from the display's pixel 150 to 1430.
    const s = stage({ width: 853.33, height: 480, left: 100.2 }, { sharp: true, cap: 1 });
    s.renderer.fit.fit(s.three);
    expect(s.drawn()).toEqual([1280, 720]);
  });

  it('follows a window moved to a display with another scale, and the level\'s own limit', () => {
    display(100);
    const state = { sharp: true, cap: 1 };
    const s = stage({ width: 2560, height: 1440 }, state);
    s.renderer.fit.fit(s.three);
    expect(s.drawn()).toEqual([2560, 1440]);
    // A 4K screen at 150 %: the same size to the page.
    display(150);
    s.renderer.fit.fit(s.three);
    expect([...s.drawn(), s.renderer.pixelRatio]).toEqual([1920, 1080, 0.75]);
    state.cap = 2;
    s.renderer.setPixelRatioCap(2);
    s.renderer.fit.fit(s.three);
    expect(s.drawn()).toEqual([3840, 2160]);
  });

  it('is as it was once the player turns sharp pixels off, and when the game is gone', () => {
    display(150);
    const state = { sharp: true, cap: 1 };
    const s = stage({ width: 1280, height: 720 }, state);
    s.renderer.fit.fit(s.three);
    state.sharp = false;
    s.renderer.fit.fit(s.three);
    expect(s.drawn()).toEqual([1280, 720]);
    expect([s.canvas.style.imageRendering, s.renderer.pixelRatio]).toEqual(['auto', 1]);
    state.sharp = true;
    s.renderer.fit.fit(s.three);
    s.renderer.dispose();
    expect(s.canvas.style.imageRendering).toBe('auto');
  });
});

describe('a renderer that never comes up', () => {
  const host = { pixelRatioCap: () => 1, sharpPixels: () => false, dropRendererState: () => undefined, adopted: () => undefined };

  it('is awaited until making it was tried, and then given up on', () => {
    // A browser that gives this canvas no context at all.
    const r = new AdapterRenderer({ getContext: () => null } as CanvasLike, { renderer: { preference: 'webgl2', source: 'default' } }, host);
    expect([r.starting(), r.failed()]).toEqual([true, false]);
    r.ensure(false);
    expect([r.starting(), r.failed()]).toEqual([false, true]);
  });

  it('is not awaited on something that is no canvas', () => {
    const r = new AdapterRenderer(null, {}, host);
    expect([r.starting(), r.failed()]).toEqual([false, true]);
  });
});
