/**
 * A Static draw reading the surface cache while the cache's lookup outgrows its first buffer: three's own observer
 * (with the engine's refresh rules installed through `NodeMaterial.setupObserver`) asks no refresh of an unchanged
 * draw, and three rebinds a storage node whose buffer was swapped only on a full refresh. The draw is refreshed fully
 * once when the table it binds was replaced by a larger one, and not again while the table keeps its buffer; a draw
 * not reading the cache keeps three's own answers.
 */
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { SURFACE_READ_TEXTURES, SURFACE_READ_VARIANT, SurfaceCacheTextures } from './surface-cache-read';

const { FULL } = THREE.RenderObjectRefreshType;

/** One unchanged Static draw of `material` as three's renderer hands it to the observer its build made, and a frame counter. */
function drawOf(material: THREE.Material): () => number {
  const geometry = new THREE.BoxGeometry();
  const mesh = new THREE.Mesh(geometry, material);
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrixWorld();
  const observer = (material as unknown as { setupObserver(b: object): { needsRefresh(ro: object, f: object): number } }).setupObserver({ material, object: mesh, context: {} });
  const attributes = { disposeVersion: 0, has: () => true };
  const canvas = {};
  const renderer = { getMRT: () => null, getRenderTarget: () => null, getOutputRenderTarget: () => null, getCanvasTarget: () => canvas };
  const renderObject = { object: mesh, material, geometry, lightsNode: new THREE.LightsNode(), bundle: null, scene: new THREE.Scene(), context: { width: 64, height: 64 }, renderer, _geometries: { attributes }, getVertexBuffers: () => [], getIndex: () => null };
  let renderId = 0;
  return () => observer.needsRefresh(renderObject, { renderer, renderId: ++renderId });
}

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
    const refresh = drawOf(reading);
    const plainRefresh = drawOf(plain);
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
});
