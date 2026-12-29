/**
 * Occlusion baked into a plant's vertices (trim data's R) reaches the picture: the foliage material reads it where the
 * mesh has it, and a mesh without it draws by the program it always had.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { createMaterialLibrary } from './material-library';
import { litScene, wgslOf, wgslRenderer } from './test-wgsl';
import { TRIM_DATA_ATTRIBUTE } from './trim-data-attribute';

/** Both stages of a leaf wearing foliage, its vertices with trim data or without. */
function program(shaded: boolean, params: Record<string, unknown> = {}): string {
  const g = new THREE.PlaneGeometry(1, 1);
  const n = g.getAttribute('position').count;
  g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(n * 4).fill(1), 4));
  if (shaded) g.setAttribute(TRIM_DATA_ATTRIBUTE, new THREE.BufferAttribute(new Uint8Array(n * 4).fill(128), 4, true));
  const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial());
  const lib = createMaterialLibrary({ loadTexture: async () => null });
  lib.setMaterials([{ materialId: 'leaf', name: 'leaf', shader: 'foliage', params, textures: {} }]);
  lib.apply(mesh, { '*': 'leaf' });
  const scene = litScene();
  scene.add(mesh);
  const wgsl = wgslOf(wgslRenderer(), scene, mesh);
  lib.dispose();
  return wgsl;
}

const fragment = (wgsl: string): string => wgsl.slice(wgsl.indexOf('@fragment'));

describe('occlusion baked into a plant', () => {
  it('is read once as a vertex input, and darkens the colour and the ambient light', () => {
    const wgsl = program(true);
    expect(wgsl.match(new RegExp(`@location\\( \\d+ \\) ${TRIM_DATA_ATTRIBUTE} `, 'g'))).toHaveLength(1);
    const open = fragment(program(false));
    // The share of the direct light it takes stands in the colour, and again in what the ambient light has left to lose.
    const share = (text: string): number => (text.match(/\* 0\.7\b/g) ?? []).length;
    expect(share(fragment(wgsl)) - share(open)).toBeGreaterThanOrEqual(2);
  });

  it('costs a plant without it nothing', () => {
    expect(program(false)).not.toContain(TRIM_DATA_ATTRIBUTE);
  });
});
