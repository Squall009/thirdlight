/**
 * A Static draw reading the surface cache while the cache's lookup outgrows its first buffer: three's own observer
 * (with the engine's refresh rules installed through `NodeMaterial.setupObserver`) asks no refresh of an unchanged
 * draw, and three rebinds a storage node whose buffer was swapped only on a full refresh. The draw is refreshed fully
 * once when the table it binds was replaced by a larger one, and not again while the table keeps its buffer; a draw
 * not reading the cache keeps three's own answers.
 */
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { LOOKUP_WIDTH } from './surface-cache-lookup';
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

/** Lookup words of `rows` rows (the header says no layers, terrains, architecture or models). */
const words = (rows: number): Uint32Array => new Uint32Array(rows * LOOKUP_WIDTH * 4);

describe('a reading draw when the surface lookup outgrows its buffer', () => {
  it('is refreshed fully once when the table is made anew, never while it keeps its buffer', () => {
    const tex = new SurfaceCacheTextures(4, 0);
    const first = tex.table;
    const firstRows = first.array.length / 4 / LOOKUP_WIDTH;
    const reading = new THREE.MeshStandardNodeMaterial();
    Object.assign(reading, { [SURFACE_READ_VARIANT]: 1, [SURFACE_READ_TEXTURES]: tex });
    const plain = new THREE.MeshStandardNodeMaterial();
    const refresh = drawOf(reading);
    const plainRefresh = drawOf(plain);
    // The first frame refreshes fully (three's own answer), then an unchanged Static draw gets none.
    expect(refresh()).toBe(FULL);
    expect(plainRefresh()).toBe(FULL);
    expect([refresh(), refresh()].includes(FULL)).toBe(false);
    // Rows within the first buffer: the same buffer, no refresh.
    tex.setTable(words(firstRows));
    expect(tex.table).toBe(first);
    expect(refresh()).not.toBe(FULL);
    // Past it (more Static props than the first rows hold): a new buffer in the lookup's node, and one full refresh.
    tex.setTable(words(firstRows + 1));
    expect(tex.table).not.toBe(first);
    expect((tex.tableNode as unknown as { value: unknown }).value).toBe(tex.table);
    expect(tex.table.array.length / 4 / LOOKUP_WIDTH).toBe(firstRows * 2);
    expect(refresh()).toBe(FULL);
    expect([refresh(), refresh()].includes(FULL)).toBe(false);
    // A draw that does not read the cache is left to three.
    expect([plainRefresh(), plainRefresh()].includes(FULL)).toBe(false);
    tex.dispose();
  });
});
