/**
 * A copy turned by its placement turns its normal map's frame too: every
 * path that places copies in the vertex stage writes the tangent, as it
 * writes the normal, and only when the geometry has one (a mesh without
 * tangents keeps its program). Without it the relief and light of a
 * normal-mapped model were wrong on its turned copies.
 */
import * as THREE from 'three';
import { MeshStandardNodeMaterial, StorageBufferAttribute } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { INSTANCE_FLOATS } from '@thirdlight/project-model';

import { createAttributeInstancedMesh, installAttributeInstancing } from './attribute-instancing';
import { buildGpuCopySet } from './copies-gpu';
import { COPY_DRAW_STRIDE } from './copy-draw-table';
import { COPY_ROW_KEY, COPY_ROWS_ATTRIBUTE, installCopyRows, rowsPlacement, type CopyRowDraw } from './copy-rows-draw';
import { COVER_DRAW_KEY, installCoverPlacement } from './cover-gpu';
import { litScene, testTexture, wgslOf, wgslRenderer } from './test-wgsl';
import type { ModelInstance } from './visual';

function box(tangents: boolean): THREE.BoxGeometry {
  const g = new THREE.BoxGeometry();
  if (tangents) g.computeTangents();
  return g;
}

function material(): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial();
  m.normalMap = testTexture();
  return m;
}

/** How often a mesh's program writes its tangent: once from the attribute, once more where the copy turns it. */
function tangentWrites(mesh: THREE.Mesh, top: THREE.Object3D = mesh): number {
  const scene = litScene();
  scene.add(top);
  return (wgslOf(wgslRenderer(), scene, mesh).match(/\btangentLocal = /g) ?? []).length;
}

describe('turned copies turn their normal map\'s frame', () => {
  it('copies through instance-matrix columns', () => {
    installAttributeInstancing();
    const draw = (t: boolean): THREE.Mesh => createAttributeInstancedMesh(box(t), material(), 2).mesh;
    expect(tangentWrites(draw(true))).toBe(2);
    expect(tangentWrites(draw(false))).toBe(0);
  });

  it('stored copies through the GPU renderer', () => {
    const draw = (t: boolean): number => {
      const root = new THREE.Group();
      root.add(new THREE.Mesh(box(t), material()));
      const f = new Float32Array(2 * INSTANCE_FLOATS);
      for (let i = 0; i < 2; i += 1) f.set([i * 3, 0, 0, 0, 0, 0, 1, 1, 1, 1], i * INSTANCE_FLOATS);
      const set = buildGpuCopySet({ glbRoot: root } as unknown as ModelInstance, f, 2, 's');
      const n = tangentWrites(set.meshes[0]!, set.group);
      set.dispose();
      return n;
    };
    expect(draw(true)).toBe(2);
    expect(draw(false)).toBe(0);
  });

  it('copies through the shared draw table\'s rows', () => {
    installCoverPlacement();
    installCopyRows();
    const draw = (t: boolean): THREE.Mesh => {
      const b = box(t);
      const geo = new THREE.InstancedBufferGeometry();
      for (const [k, v] of Object.entries(b.attributes)) geo.setAttribute(k, v);
      geo.setIndex(b.index);
      geo.setAttribute(COPY_ROWS_ATTRIBUTE, b.getAttribute('position'));
      const one = new StorageBufferAttribute(new Uint32Array(COPY_DRAW_STRIDE), 1);
      const four = new StorageBufferAttribute(new Float32Array(4), 4);
      const row: CopyRowDraw = {
        binding: { mode: 0, list: 0, row: null }, local: new THREE.Matrix4(), bend: 1, mergedPath: 'first-instance',
        pools: () => ({ matrices: four, slots: one, lists: one, visible: one, counts: one, draws: one, rangeToRow: one }),
      };
      const mesh = new THREE.Mesh(geo, material());
      mesh.userData[COVER_DRAW_KEY] = rowsPlacement;
      mesh.userData[COPY_ROW_KEY] = row;
      return mesh;
    };
    expect(tangentWrites(draw(true))).toBe(2);
    expect(tangentWrites(draw(false))).toBe(0);
  });
});
