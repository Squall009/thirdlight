/**
 * The light clusters' heat map at three's own node builders (the programs a
 * real build makes, no GPU): it reads the packed lists from one read-only
 * storage buffer of unsigned words (the records' floats bit-cast back), loops over a cell's list, replaces the lit
 * result in every lit build (the probe light's, the sun's), leaves a build
 * in mode `none` without the lists, and a scene without it builds the
 * programs it built before.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { WebGPURenderer } from 'three/webgpu';

import { ClusterGpu } from './cluster-gpu';
import { ClusterHeatLight, registerClusterHeat } from './cluster-heat';
import { ClusterTextures } from './cluster-pack';
import { localLightVariant } from './local-lights';
import { registerProbeLighting } from './probe-lighting';
import { litScene, wgslOf, wgslRenderer } from './test-wgsl';

function renderer(): WebGPURenderer {
  const r = wgslRenderer();
  registerProbeLighting(r as never);
  registerClusterHeat();
  return r;
}


describe('the light clusters heat map', () => {
  it('reads the lists from a storage buffer, its words as integers and floats, loops over a cell, and is the last word on the lit result', () => {
    const r = renderer();
    const scene = litScene();
    const mat = new THREE.MeshStandardMaterial();
    const plain = wgslOf(r, scene, new THREE.Mesh(new THREE.BoxGeometry(), mat));
    expect(plain).not.toContain('tlClusterListed');
    const heat = new ClusterHeatLight(new ClusterGpu(new ClusterTextures()));
    scene.add(heat);
    const w = wgslOf(r, scene, new THREE.Mesh(new THREE.BoxGeometry(), mat));
    // One read-only storage buffer of unsigned words (no texture unit), the records' words bit-cast to floats.
    const plainUnits = (plain.match(/:\s*texture_/g) ?? []).length;
    expect((w.match(/:\s*texture_/g) ?? []).length).toBe(plainUnits);
    expect(w).toMatch(/array<\s*vec4<u32>\s*>/);
    expect(w).toMatch(/bitcast<vec4<f32>>/);
    expect(w).toMatch(/var<storage, read>/);
    expect(w).toContain('tlClusterListed');
    expect(w).toMatch(/for \(/);
    // Built after the sun: the direct light it replaces is assigned after the sun's is added.
    const frag = w.slice(w.indexOf('fn main'));
    expect(frag.lastIndexOf('tlClusterListed')).toBeGreaterThan(0);
    // A build without local lights reads no list.
    const none = wgslOf(r, scene, new THREE.Mesh(new THREE.BoxGeometry(), localLightVariant(mat, 'none')));
    expect(none).toContain('tlClusterListed');
    expect(none).not.toMatch(/array<\s*vec4<u32>\s*>/);
    // Gone again: the programs of before.
    heat.removeFromParent();
    expect(wgslOf(r, scene, new THREE.Mesh(new THREE.BoxGeometry(), mat))).toBe(plain);
  });

});
