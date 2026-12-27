/**
 * The pictures of one scene: which of them a frame draws and where their eyes are, each on its own canvas and through
 * the view its page reads for it.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { CanvasFit } from './canvas-fit';
import { HeldObjects } from './held-objects';
import { RenderGraph } from './render-graph';
import type { AnyRenderer } from './renderer-factory';
import { ScenePicture, ScenePictures, type PictureRuntime } from './scene-picture';
import { hideInViews } from './view-hidden';

/** A view standing at (x, 1.6, 0) and the size its page was told. */
function view(x: number) {
  const told: string[] = [];
  const at = { x };
  const runtime: PictureRuntime = {
    readCameraView: (p, r) => {
      [at.x, 1.6, 0].forEach((v, i) => (p[i] = v));
      [0, 0, 0, 1].forEach((v, i) => (r[i] = v));
      return { fovY: 50, near: 0.1, far: 200, between: 1 } as never;
    },
    setCameraViewport: (w, h) => (told.push(`${w}x${h}`), true),
  };
  return { runtime, told, at };
}

function pictures() {
  const graph = new RenderGraph(new THREE.Scene(), () => false);
  const held = new HeldObjects({ ids: () => new Set(), nodes: () => [], world: graph.world, update: () => graph.update(), regroup: () => undefined, shadowsChanged: () => undefined } as never);
  const make = (x: number, width = 640) => {
    const v = view(x);
    const fit = new CanvasFit({ clientWidth: width, clientHeight: 360, width: 0, height: 0 }, { pixelRatioCap: () => 2, sharpPixels: () => false });
    return { ...v, fit, of: () => v.runtime };
  };
  const v = make(0);
  const first = { ...v, picture: new ScenePicture(v.fit, v.of) };
  const all = new ScenePictures(first.picture);
  const add = (x: number, width?: number) => {
    const more = make(x, width);
    return { ...more, picture: all.add(more.fit, more.of) };
  };
  const frame = (): number[][] => {
    all.choose();
    all.follow({ docs: new Map() as never, graph, held });
    return all.shown.map((_, i) => [...all.eyes.eyes as ArrayLike<number> as Float64Array].slice(i * 3, i * 3 + 3));
  };
  return { all, first, add, frame };
}

describe('the pictures of one scene', () => {
  it('are drawn as they come and go, the first one first; one that rests keeps its place', () => {
    const { all, first, add, frame } = pictures();
    expect([frame(), all.eyes.count, all.shown]).toEqual([[[0, 1.6, 0]], 1, [first.picture]]);
    const [b, c] = [add(10), add(20)];
    expect([frame(), all.eyes.count]).toEqual([[[0, 1.6, 0], [10, 1.6, 0], [20, 1.6, 0]], 3]);
    expect(all.cameras).toEqual([first.picture.camera, b.picture.camera, c.picture.camera]);
    // The same lists as long as the same are drawn: what goes by them compares them.
    const { shown, cameras, further } = all;
    first.at.x = 1;
    expect([frame()[0], all.shown === shown, all.cameras === cameras]).toEqual([[1, 1.6, 0], true, true]);
    b.picture.rests = true;
    expect([frame(), all.eyes.count, all.further === further]).toEqual([[[1, 1.6, 0], [20, 1.6, 0]], 2, true]);
    b.picture.rests = false;
    all.remove(c.picture);
    expect([frame(), all.further]).toEqual([[[1, 1.6, 0], [10, 1.6, 0]], [b.picture]]);
  });

  it('are four at most', () => {
    const { all, first, add } = pictures();
    const [b, c, d] = [add(1), add(2), add(3)];
    expect(() => add(4)).toThrow(/4 pictures at most/);
    const slots = (): number[] => [first.picture, ...all.further].map((q) => q.slot);
    expect(slots()).toEqual([0, 1, 2, 3]);
    // One that comes later has the number of one that is gone.
    all.remove(c.picture);
    expect([add(5).picture.slot, slots()]).toEqual([2, [0, 1, 3, 2]]);
    // Each camera sees what is hidden from the others alone.
    for (const q of [b, d]) {
      const hidden = new THREE.Object3D();
      hideInViews(hidden, 0b1111 & ~(1 << q.picture.slot));
      expect([first.picture, ...all.further].filter((o) => o.camera.layers.test(hidden.layers))).toEqual([q.picture]);
    }
  });

  it('are each as large as their canvas on the page, at the scale of the display, and tell their own view', () => {
    const { all, first, add, frame } = pictures();
    const b = add(10, 320);
    frame();
    const sizes: string[] = [];
    // A canvas the renderer draws on for the first time: as three makes it.
    const canvas = { ratio: 1, w: 300, h: 150 };
    const renderer = {
      getPixelRatio: () => canvas.ratio,
      setPixelRatio: (r: number) => void (canvas.ratio = r),
      getSize: (v: THREE.Vector2) => v.set(canvas.w, canvas.h),
      setSize: (w: number, h: number) => (Object.assign(canvas, { w, h }), void sizes.push(`${w}x${h}@${canvas.ratio}`)),
    } as unknown as AnyRenderer;
    (globalThis as { window?: unknown }).window = { devicePixelRatio: 1.5 };
    try {
      for (const q of all.shown) {
        q.canvas.measure();
        q.fit(renderer, undefined);
        q.report();
        q.report();
      }
    } finally {
      delete (globalThis as { window?: unknown }).window;
    }
    expect(sizes).toEqual(['640x360@1.5', '320x360@1.5']);
    expect([first.told, b.told]).toEqual([['640x360'], ['320x360']]);
    expect([first.picture.camera.aspect, b.picture.camera.aspect, b.picture.lines]).toEqual([640 / 360, 320 / 360, 540]);
  });
});
