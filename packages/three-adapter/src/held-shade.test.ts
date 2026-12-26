/**
 * The shadows on what is held in the view: each of a build's lights is asked
 * for them at two places for it, at one for everything else, and the second is
 * on the line of sight, never far from the eyes (the program's own
 * arithmetic, run here).
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { describe, expect, it } from 'vitest';

import { ClusterGpu } from './cluster-gpu';
import { ClusteredLights, registerClusteredLights } from './cluster-lights';
import { ClusterTextures } from './cluster-pack';
import { heldVariant } from './held-draws';
import { clearView, HELD_CLEAR_M, heldShadowed } from './held-shade';
import { fragmentWgslOf, wgslRenderer } from './test-wgsl';

const { shadow, vec4 } = TSLTyped as any;
const mesh = (material: THREE.Material): THREE.Mesh => new THREE.Mesh(new THREE.BoxGeometry(), material);

function lit(): { program(material: THREE.Material): string } {
  const renderer = wgslRenderer();
  (renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => true;
  renderer.shadowMap.enabled = true;
  registerClusteredLights();
  const scene = new THREE.Scene();
  const sun = new THREE.DirectionalLight();
  sun.castShadow = true;
  const read = shadow(sun, sun.shadow);
  (sun.shadow as { shadowNode?: unknown }).shadowNode = heldShadowed(read, () => read);
  const lamps = new ClusteredLights(new ClusterGpu(new ClusterTextures()));
  lamps.shadows = lamps.areas = true;
  scene.add(sun, sun.target, lamps);
  const receives = (material: THREE.Material): THREE.Mesh => Object.assign(mesh(material), { receiveShadow: true });
  return { program: (material) => fragmentWgslOf(renderer, scene, receives(material)) };
}

describe('the shadows on what is held in the view', () => {
  it('are asked for twice, of the sun and of every kind of lamp; on anything else once', () => {
    const { program } = lit();
    const material = new THREE.MeshStandardMaterial();
    const compares = (text: string): number => (text.match(/textureSampleCompare(?:Level)?\(/g) ?? []).length;
    // Three kinds of lamp by four compares each, and the sun by three's five.
    expect(compares(program(material))).toBe(3 * 4 + 5);
    expect(compares(program(heldVariant(material)))).toBe(2 * 3 * 4 + 5 + 4);
  });

  it('are at the surface itself while it is near the eyes, and no further along the line of sight than that', () => {
    const material = new THREE.NodeMaterial();
    material.fragmentNode = vec4(clearView, 1);
    const text = fragmentWgslOf(wgslRenderer(), new THREE.Scene(), mesh(material));
    const js = /= vec4<f32>\( (.+), 1\.0 \);/.exec(text)![1]!.replace(/\(? ?\bv_positionView \* (.+)$/, '$1').replace(/vec3<f32>/g, '').replace(/v_positionView/g, 'p').replace(/\b(min|max)\(/g, 'Math.$1(').replace(/length\(/g, 'Math.hypot(...');
    const place = (p: number[]): number[] => {
      const share = new Function('p', `return ${js.replace(/ \)$/, js.split('(').length < js.split(')').length ? '' : ' )')};`)(p) as number;
      return p.map((v) => v * share);
    };
    expect(place([0.03, -0.1, -0.2])).toEqual([0.03, -0.1, -0.2]);
    const far = place([0.2, -0.16, -1.1]);
    expect(Math.hypot(...far)).toBeCloseTo(HELD_CLEAR_M, 9);
    expect(far[0]! / far[2]!).toBeCloseTo(0.2 / -1.1, 9);
  });
});
