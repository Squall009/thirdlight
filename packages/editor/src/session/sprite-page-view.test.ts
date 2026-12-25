import { describe, expect, it } from 'vitest';

import type { SpriteFrameRow } from '@thirdlight/project-model';
import { dragGrip, fitPage, frameAt, framesIn, gripAt, moveWithin, panPage, rectBetween, toCanvas, toPage, zoomPage } from './sprite-page-view';

const FRAMES: SpriteFrameRow[] = [['big', 0, 0, 0, 32, 32], ['small', 0, 4, 4, 8, 8], ['far', 0, 40, 0, 8, 8]];

describe('the view of a page', () => {
  it('fits the whole page, each of its pixels a whole number of the display\'s', () => {
    const v = fitPage([64, 32], [400, 300]);
    expect(v.zoom).toBe(4);
    expect(toCanvas(v, [0, 0])).toEqual([72, 86]);
    expect(fitPage([4096, 4096], [400, 300]).zoom).toBe(1 / 16);
  });

  it('keeps the place under the pointer when it zooms', () => {
    const v = fitPage([64, 32], [400, 300]);
    const at = [172, 118] as const;
    const near = zoomPage(v, 1, at);
    expect(near.zoom).toBe(6);
    toPage(near, at).forEach((p, i) => expect(Math.abs(p - toPage(v, at)[i]!)).toBeLessThan(0.5 / 4));
    expect(zoomPage(v, 99, at).zoom).toBe(48);
    expect(zoomPage(v, -99, at).zoom).toBe(1 / 16);
  });

  it('puts the page on whole pixels of the display wherever it is dragged', () => {
    const v = panPage(zoomPage(fitPage([64, 32], [401, 301]), 1, [33, 77]), [10.4, -3.6]);
    toCanvas(v, [5, 5]).forEach((p) => expect(p).toBeCloseTo(Math.round(p), 6));
  });
});

describe('what the pointer takes', () => {
  it('is the smallest of the frames that lie there', () => {
    expect(frameAt(FRAMES, [5, 5])?.[0]).toBe('small');
    expect(frameAt(FRAMES, [20, 20])?.[0]).toBe('big');
    expect(frameAt(FRAMES, [36, 4])).toBeNull();
    expect(framesIn(FRAMES, { x: 11, y: 0, w: 40, h: 5 })).toEqual(['big', 'small', 'far']);
    expect(framesIn(FRAMES, { x: 32, y: 0, w: 8, h: 32 })).toEqual([]);
  });

  it('is a grip near an edge or a corner', () => {
    const v = { zoom: 4, x: 0, y: 0 };
    const r = { x: 4, y: 4, w: 8, h: 8 };
    expect(gripAt(v, r, [17, 15], 4)).toEqual([-1, -1]);
    expect(gripAt(v, r, [48, 33], 4)).toEqual([1, 0]);
    expect(gripAt(v, r, [32, 32], 4)).toBeNull();
  });
});

describe('a drag', () => {
  it('draws whole pixels inside the page', () => {
    expect(rectBetween([10.6, 3.2], [4.1, 9.9], [64, 32])).toEqual({ x: 4, y: 3, w: 7, h: 7 });
    expect(rectBetween([-5, -5], [90, 2.5], [64, 32])).toEqual({ x: 0, y: 0, w: 64, h: 3 });
    expect(rectBetween([70, 40], [80, 50], [64, 32])).toEqual({ x: 63, y: 31, w: 1, h: 1 });
  });

  it('moves the edges of its grip, never past each other', () => {
    const r = { x: 4, y: 4, w: 8, h: 8 };
    expect(dragGrip(r, [-1, 1], [2.4, 3])).toEqual({ x: 6, y: 4, w: 6, h: 11 });
    expect(dragGrip(r, [-1, -1], [20, 20])).toEqual({ x: 11, y: 11, w: 1, h: 1 });
    expect(dragGrip(r, [1, 0], [-20, 5])).toEqual({ x: 4, y: 4, w: 1, h: 8 });
  });

  it('moves frames together, as far as the first reaches the edge', () => {
    const rects = [{ x: 4, y: 4, w: 8, h: 8 }, { x: 40, y: 10, w: 8, h: 8 }];
    expect(moveWithin(rects, [30, -20], [64, 32])).toEqual([16, -4]);
    expect(moveWithin(rects, [-2.6, 1], [64, 32])).toEqual([-3, 1]);
  });
});
