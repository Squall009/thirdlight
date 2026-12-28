/** The glow's bright pass, by the text three writes of it (no GPU). */
import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { describe, expect, it } from 'vitest';

import { exposedBrightPass } from './environment-nodes';
import { fragmentWgslOf, wgslRenderer } from './test-wgsl';

describe("the glow's bright pass", () => {
  it('takes nothing of a colour that is no number: the blur would make a large black square of the one pixel', () => {
    const material = new THREE.MeshBasicNodeMaterial();
    material.fragmentNode = exposedBrightPass({ input: TSL.uniform(new THREE.Vector4()), threshold: TSL.uniform(1) }) as never;
    const wgsl = fragmentWgslOf(wgslRenderer(), new THREE.Scene(), new THREE.Mesh(new THREE.PlaneGeometry(), material));
    // Its brightness is asked by the bits of its exponent, all of them set where it is no number.
    expect(wgsl).toMatch(/bitcast<u32>\( \w+ \) & 2139095040u \) != 2139095040u/);
    expect(wgsl).toMatch(/else \{\s+\w+ = vec4<f32>\( 0\.0, 0\.0, 0\.0, 0\.0 \);/);
  });
});
