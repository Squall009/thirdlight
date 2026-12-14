/**
 * 9-sliced images drawn at device size: the nine parts' canvas rectangles, and the one cache shared by a layer's
 * documents (hits, misses, evictions, bytes, keys per UI scale and device pixel ratio, fallback until drawn).
 */
import { describe, expect, it } from 'vitest';

import { SLICE_CANVAS_PROP, SliceCanvases, nineSliceParts, sliceCanvasKey, type SliceCanvasBackend } from './ui-slice-canvas';
import type { UiNode } from './ui-node';

type Slice = readonly [number, number, number, number];

class FakeEl {
  readonly props = new Map<string, string>();
  readonly style = { setProperty: (k: string, v: string) => void this.props.set(k, v), removeProperty: (k: string) => void this.props.delete(k) };
  constructor(
    public w: number,
    public h: number,
    public slice: { src: string; slice: Slice } | null = { src: 'blob:tex', slice: [12, 12, 12, 12] },
  ) {}
  get canvas(): string | undefined {
    return this.props.get(SLICE_CANVAS_PROP);
  }
}

function fakeBackend() {
  const drawn: { w: number; h: number; parts: number }[] = [];
  const revoked: string[] = [];
  let decodes = 0;
  let serial = 0;
  const backend: SliceCanvasBackend = {
    read: (el) => (el as unknown as FakeEl).slice,
    size: (el) => ({ w: (el as unknown as FakeEl).w, h: (el as unknown as FakeEl).h }),
    decode: async () => {
      decodes += 1;
      return { w: 48, h: 48, image: {} };
    },
    draw: async (_image, parts, w, h) => {
      drawn.push({ w, h, parts: parts.length });
      serial += 1;
      return `blob:canvas-${serial}`;
    },
    revoke: (url) => void revoked.push(url),
  };
  return { backend, drawn, revoked, decodes: () => decodes };
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};
const node = (e: FakeEl): UiNode => e as unknown as UiNode;

describe('nine-slice parts at device pixels', () => {
  it('every canvas edge is a whole pixel and the parts tile the canvas exactly', () => {
    const slice: Slice = [12, 10, 14, 9];
    for (const s of [0.8, 1, 1.25, 1.5]) {
      for (const dpr of [1, 1.25]) {
        const k = s * dpr;
        const dw = Math.round(476 * k);
        const dh = Math.round(48 * k);
        const parts = nineSliceParts(48, 48, slice, dw, dh, k);
        expect(parts.length).toBe(9);
        const cover = new Uint8Array(dw * dh);
        for (const p of parts) {
          for (const v of [p.dx, p.dy, p.dw, p.dh]) expect(Number.isInteger(v)).toBe(true);
          for (let y = p.dy; y < p.dy + p.dh; y += 1) for (let x = p.dx; x < p.dx + p.dw; x += 1) cover[y * dw + x]! += 1;
        }
        expect(cover.every((c) => c === 1)).toBe(true);
        // The corners keep their size at this scale (rounded), the source parts tile the image.
        expect(parts[0]!.dw).toBe(Math.round(9 * k));
        expect(parts.reduce((a, p) => a + p.sw * p.sh, 0)).toBe(48 * 48);
      }
    }
  });

  it('edges wider than the box are scaled down together and still tile it', () => {
    const parts = nineSliceParts(48, 48, [20, 20, 20, 20], 30, 25, 1.25);
    expect(parts.reduce((a, p) => a + p.dw * p.dh, 0)).toBe(30 * 25);
    expect(parts.filter((p) => p.dx === 0 && p.dy === 0)[0]).toMatchObject({ dw: 15, dh: 13 });
    // No middle column or row left: only the four corners draw.
    expect(parts.length).toBe(4);
  });
});

describe('the shared sliced-image cache', () => {
  it('draws once per (image, slice, device size); the CSS 9-slice draws until then', async () => {
    const f = fakeBackend();
    const c = new SliceCanvases(f.backend);
    const a = new FakeEl(476, 48);
    const b = new FakeEl(476, 48);
    c.apply(node(a), 1, 1);
    expect(a.canvas).toBeUndefined();
    expect(c.stats).toMatchObject({ misses: 1, hits: 0, bytes: 0, entries: 1 });
    c.apply(node(a), 1, 1);
    expect(c.stats.misses).toBe(1);
    await settle();
    expect(f.drawn).toEqual([{ w: 476, h: 48, parts: 9 }]);
    c.apply(node(a), 1, 1);
    c.apply(node(b), 1, 1);
    expect(a.canvas).toBe('url("blob:canvas-1") 0 fill / 0 stretch');
    expect(b.canvas).toBe(a.canvas);
    expect(c.stats).toMatchObject({ misses: 1, hits: 2, bytes: 476 * 48 * 4, entries: 1 });
    // Applied and unchanged: no new lookups counted.
    c.apply(node(a), 1, 1);
    expect(c.stats.hits).toBe(2);
    expect(f.decodes()).toBe(1);
  });

  it('keys follow the device size: UI scale times device pixel ratio', async () => {
    const f = fakeBackend();
    const c = new SliceCanvases(f.backend);
    const sizes = new Set<string>();
    for (const s of [0.8, 1, 1.25, 1.5]) {
      for (const dpr of [1, 1.25]) {
        const el = new FakeEl(476, 48);
        c.apply(node(el), s, dpr);
        sizes.add(`${Math.round(476 * s * dpr)}x${Math.round(48 * s * dpr)}`);
      }
    }
    await settle();
    // 1.25 × 1 and 1 × 1.25 are one device size, and so are 0.8 × 1.25 and 1 × 1: they share a drawing.
    expect(sizes.size).toBe(6);
    expect(c.stats.misses).toBe(6);
    expect(c.stats.hits).toBe(0);
    expect(f.drawn.map((d) => `${d.w}x${d.h}`).sort()).toEqual([...sizes].sort());
    expect(sliceCanvasKey('blob:tex', [12, 12, 12, 12], 744, 75)).not.toBe(sliceCanvasKey('blob:tex', [12, 12, 12, 11], 744, 75));
  });

  it('keeps the old drawing through a resize until the new one is ready; another image falls back to CSS', async () => {
    const f = fakeBackend();
    const c = new SliceCanvases(f.backend);
    const el = new FakeEl(476, 48);
    c.apply(node(el), 1, 1);
    await settle();
    c.apply(node(el), 1, 1);
    const first = el.canvas;
    c.apply(node(el), 1.25, 1);
    expect(el.canvas).toBe(first);
    await settle();
    c.apply(node(el), 1.25, 1);
    expect(el.canvas).toBe('url("blob:canvas-2") 0 fill / 0 stretch');
    el.slice = { src: 'blob:hover', slice: [12, 12, 12, 12] };
    c.apply(node(el), 1.25, 1);
    expect(el.canvas).toBeUndefined();
    el.slice = null;
    c.apply(node(el), 1.25, 1);
    expect(el.canvas).toBeUndefined();
  });

  it('drops the least recently used past the byte cap, revoking its URL', async () => {
    const f = fakeBackend();
    const one = 100 * 10 * 4;
    const c = new SliceCanvases(f.backend, one * 2);
    const els = [new FakeEl(100, 10), new FakeEl(100, 10), new FakeEl(100, 10)];
    for (const [i, el] of els.entries()) {
      el.slice = { src: `blob:t${i}`, slice: [2, 2, 2, 2] };
      c.apply(node(el), 1, 1);
      await settle();
      c.apply(node(el), 1, 1);
    }
    expect(c.stats).toMatchObject({ misses: 3, evictions: 1, bytes: one * 2, entries: 2 });
    expect(f.revoked).toEqual(['blob:canvas-1']);
    // The evicted one is drawn again when asked for.
    c.apply(node(els[0]!), 1, 1);
    expect(c.stats.misses).toBe(4);
    // A size past the whole cap is never drawn (CSS draws it).
    const huge = new FakeEl(2000, 2000);
    c.apply(node(huge), 1, 1);
    await settle();
    expect(c.stats.misses).toBe(4);
    expect(huge.canvas).toBeUndefined();
    c.dispose();
    expect(c.stats).toMatchObject({ bytes: 0, entries: 0 });
    expect(f.revoked.length).toBe(4);
  });
});
