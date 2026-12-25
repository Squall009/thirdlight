/** The saved light's pages in the texture they share: what a page's layer holds as others come, go and need more room. */
import { describe, expect, it } from 'vitest';
import type * as THREE from 'three/webgpu';

import { cpuRenderer, type CpuRenderer } from './region-renderer-fixture';
import { SavedPages, SURFACE_PAGE_HALVES } from './saved-pages';
import { SURFACE_TEXEL_BYTES } from './surface-cache-atlas';

/** `count` pages, each full of a number of its own: `first`, and up. */
function pagesOf(first: number, count: number): Uint16Array {
  const out = new Uint16Array(count * SURFACE_PAGE_HALVES);
  for (let p = 0; p < count; p += 1) out.fill(first + p, p * SURFACE_PAGE_HALVES, (p + 1) * SURFACE_PAGE_HALVES);
  return out;
}

/** The number a layer is full of (null: not of one). */
function numberOf(r: CpuRenderer, texture: THREE.Texture, layer: number): number | null {
  const all = r.texels(texture);
  const halves = new Uint16Array(all.buffer, all.byteOffset + layer * SURFACE_PAGE_HALVES * 2, SURFACE_PAGE_HALVES);
  return halves.every((v) => v === halves[0]) ? halves[0]! : null;
}

function withRenderer(limits?: { maxTextureArrayLayers: number }) {
  const r = cpuRenderer(false, SURFACE_TEXEL_BYTES);
  if (limits !== undefined) Object.assign((r as unknown as { backend: { device: object } }).backend.device, { limits });
  const pages = new SavedPages();
  const put = (first: number, count: number): number[] => {
    const layers = pages.take(r, count)!;
    const texels = pagesOf(first, count);
    layers.forEach((layer, page) => pages.write(r, layer, texels, page));
    return layers;
  };
  const read = (layers: readonly number[]): (number | null)[] => layers.map((l) => numberOf(r, pages.texture, l));
  return { r, pages, put, read };
}

describe('the pages of saved light', () => {
  it('keep their layers and what they hold while others come, also where the texture has to be a larger one', () => {
    const { r, pages, put, read } = withRenderer();
    const a = put(10, 3);
    const first = pages.texture;
    const b = put(20, 2);
    expect(new Set([...a, ...b]).size).toBe(5);
    expect(pages.texture).not.toBe(first);
    expect(read(a)).toEqual([10, 11, 12]);
    expect(read(b)).toEqual([20, 21]);
    // What went into the larger one went there on the GPU: the three layers in use, and none was sent again.
    expect(r.writes).toBe(5);
    expect(r.copied).toEqual([3 * 256 * 256]);
  });

  it('give their layers to the next ones, which then need no more room', () => {
    const { r, pages, put, read } = withRenderer();
    const a = put(10, 2);
    const b = put(20, 2);
    const { texture, layers } = pages;
    pages.give(a);
    const c = put(30, 2);
    expect(new Set(c)).toEqual(new Set(a));
    expect([pages.texture === texture, pages.layers]).toEqual([true, layers]);
    expect([read(b), read(c)]).toEqual([[20, 21], [30, 31]]);
    expect(r.copied).toHaveLength(1);
  });

  it('are refused where the device has no more layers, and nothing changes', () => {
    const { pages, put, read } = withRenderer({ maxTextureArrayLayers: 5 });
    const a = put(10, 4);
    const { texture } = pages;
    expect(pages.take(cpuRenderer(false, SURFACE_TEXEL_BYTES), 0)).toEqual([]);
    expect(put(20, 1)).toHaveLength(1);
    expect(pages.layers).toBe(5);
    const now = pages.texture;
    expect(now).not.toBe(texture);
    expect(pages.take({ backend: { device: { limits: { maxTextureArrayLayers: 5 } } } } as never, 1)).toBeNull();
    expect(pages.texture).toBe(now);
    expect(read(a)).toEqual([10, 11, 12, 13]);
  });

  it('are in a texture that is kept two frames after another took its place: what is drawn meanwhile may have it bound', () => {
    const { pages, put } = withRenderer();
    put(10, 1);
    const old = pages.texture;
    let gone = 0;
    old.addEventListener('dispose', () => (gone += 1));
    put(20, 4);
    pages.frame();
    pages.frame();
    expect(gone).toBe(0);
    pages.frame();
    expect(gone).toBe(1);
    pages.dispose();
    expect(gone).toBe(1);
  });

  it('are lost with the renderer they were written with', () => {
    const { r, pages } = withRenderer();
    expect(pages.lost(r)).toBe(false);
    expect(pages.lost(r)).toBe(false);
    expect(pages.lost(cpuRenderer(false, SURFACE_TEXEL_BYTES))).toBe(true);
  });
});
