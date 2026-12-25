/**
 * A Static draw reading the surface cache while the cache's lookup outgrows its first buffer, or saved light's pages
 * the texture they are in: three's own observer (with the engine's refresh rules installed through
 * `NodeMaterial.setupObserver`) asks no refresh of an unchanged draw, and three rebinds a storage or texture node whose
 * buffer or texture was swapped only on a full refresh. The draw is refreshed fully once when what it binds was
 * replaced by a larger one, and not again while that stays; a draw not reading the cache keeps three's own answers.
 */
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { unchangedDraw } from './reading-draw-fixture';
import { SavedPages } from './saved-pages';
import { SURFACE_READ_TEXTURES, SURFACE_READ_VARIANT, SurfaceCacheTextures } from './surface-cache-read';
import { cpuRenderer } from './region-renderer-fixture';

const { FULL } = THREE.RenderObjectRefreshType;

/** Lookup words (the header says no layers, terrains, architecture or models). */
const words = (): Uint32Array => new Uint32Array(1024);

describe('a reading draw when the surface lookup outgrows its buffer', () => {
  it('is refreshed fully once when the table is made anew, never while it keeps its buffer', () => {
    const tex = new SurfaceCacheTextures(4, 0);
    const kept = words();
    tex.setTable({ words: kept, changed: null });
    const first = tex.table;
    const reading = new THREE.MeshStandardNodeMaterial();
    Object.assign(reading, { [SURFACE_READ_VARIANT]: 1, [SURFACE_READ_TEXTURES]: tex });
    const plain = new THREE.MeshStandardNodeMaterial();
    const refresh = unchangedDraw(reading);
    const plainRefresh = unchangedDraw(plain);
    // The first frame refreshes fully (three's own answer), then an unchanged Static draw gets none.
    expect(refresh()).toBe(FULL);
    expect(plainRefresh()).toBe(FULL);
    expect([refresh(), refresh()].includes(FULL)).toBe(false);
    // The same words changed in place: the same buffer, only what changed sent, no refresh.
    const version = first.version;
    tex.setTable({ words: kept, changed: [] });
    expect(first.version).toBe(version);
    tex.setTable({ words: kept, changed: [{ start: 8, count: 4 }] });
    expect(tex.table).toBe(first);
    expect(first.version).toBe(version + 1);
    expect(first.updateRanges).toEqual([{ start: 8, count: 4 }]);
    expect(refresh()).not.toBe(FULL);
    // Words that outgrew their array: a new buffer in the lookup's node, and one full refresh.
    const grown = words();
    tex.setTable({ words: grown, changed: null });
    expect(tex.table).not.toBe(first);
    expect((tex.tableNode as unknown as { value: unknown }).value).toBe(tex.table);
    expect(tex.table.array).toBe(grown);
    expect(refresh()).toBe(FULL);
    expect([refresh(), refresh()].includes(FULL)).toBe(false);
    // A draw that does not read the cache is left to three.
    expect([plainRefresh(), plainRefresh()].includes(FULL)).toBe(false);
    tex.dispose();
  });

  it('is refreshed fully once when saved light\'s pages went into a larger texture, which the lookup\'s node has then', () => {
    const pages = new SavedPages();
    const tex = new SurfaceCacheTextures(1, 0, pages.texture);
    const reading = new THREE.MeshStandardNodeMaterial();
    Object.assign(reading, { [SURFACE_READ_VARIANT]: 1, [SURFACE_READ_TEXTURES]: tex });
    const refresh = unchangedDraw(reading);
    const bound = (): unknown => (tex.atlasNode as unknown as { value: unknown }).value;
    expect(refresh()).toBe(FULL);
    tex.setSavedPages(pages.texture);
    expect([refresh(), refresh()].includes(FULL)).toBe(false);
    const first = pages.texture;
    expect(bound()).toBe(first);
    pages.take(cpuRenderer(false, 8), 3);
    tex.setSavedPages(pages.texture);
    expect(pages.texture).not.toBe(first);
    expect(bound()).toBe(pages.texture);
    expect(refresh()).toBe(FULL);
    expect([refresh(), refresh()].includes(FULL)).toBe(false);
    // The pages are not the lookup's to let go.
    let gone = 0;
    pages.texture.addEventListener('dispose', () => (gone += 1));
    tex.dispose();
    expect(gone).toBe(0);
    pages.dispose();
  });

  it('says that it was drawn with, once for all draws since it was asked last', () => {
    const tex = new SurfaceCacheTextures(4, 0);
    const reading = new THREE.MeshStandardNodeMaterial();
    Object.assign(reading, { [SURFACE_READ_VARIANT]: 1, [SURFACE_READ_TEXTURES]: tex });
    const draw = unchangedDraw(reading);
    expect(tex.takeDrawn()).toBe(false);
    draw();
    draw();
    expect([tex.takeDrawn(), tex.takeDrawn()]).toEqual([true, false]);
    // Also where nothing of the draw is refreshed.
    draw();
    expect(tex.takeDrawn()).toBe(true);
    tex.dispose();
  });
});
