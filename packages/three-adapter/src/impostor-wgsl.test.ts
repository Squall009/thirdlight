import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { IMPOSTOR_FRAMES, IMPOSTOR_FRAME_PIXELS, impostorMesh } from './impostor';
import { wgslOf, wgslRenderer } from './test-wgsl';

describe('impostorMesh WGSL vertex outputs', () => {
  it('stays within WebGPU 16 vertex output locations', () => {
    const size = IMPOSTOR_FRAMES * IMPOSTOR_FRAME_PIXELS;
    const target = new THREE.RenderTarget(size, size, { count: 2 });
    const atlas = {
      albedo: target.textures[0]!,
      normals: target.textures[1]!,
      target,
      frames: IMPOSTOR_FRAMES,
      center: new THREE.Vector3(0, 1, 0),
      radius: 2,
      ms: 0,
    };
    const mesh = impostorMesh(atlas, 'tree');
    const scene = new THREE.Scene();
    scene.add(new THREE.DirectionalLight(0xffffff, 1));
    scene.add(mesh);
    try {
      const wgsl = wgslOf(wgslRenderer(), scene, mesh);
      const match = wgsl.match(/struct\s+VaryingsStruct\s*\{([\s\S]*?)\}/);
      expect(match).not.toBeNull();
      const body = match![1]!;
      const locations = [...body.matchAll(/@location\s*\(\s*(\d+)\s*\)/g)].map((m) => Number(m[1]));
      expect(locations.length, body).toBeGreaterThan(0);
      expect(Math.max(...locations) + 1, body).toBeLessThanOrEqual(16);
      expect(locations.length, body).toBeLessThanOrEqual(16);
    } finally {
      target.dispose();
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
  });
});
