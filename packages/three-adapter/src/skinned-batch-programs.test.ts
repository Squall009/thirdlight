import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { BATCH_KEY, BATCHED_LAYER, createAutoBatcher } from './batching';
import { noteGroupBind, SKIN_POOL_KEY, SkinPalettes } from './skin-palettes';
import { programRenderer } from './test-programs';

/** One part of a character of `bones` bones, on `pool` as its character is. */
function part(bones: number, material: THREE.Material, pool: SkinPalettes): THREE.SkinnedMesh {
  const geometry = new THREE.BoxGeometry();
  const n = geometry.getAttribute('position').count;
  geometry.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint16Array(n * 4), 4));
  geometry.setAttribute('skinWeight', new THREE.BufferAttribute(Float32Array.from({ length: n * 4 }, (_, i) => (i % 4 === 0 ? 1 : 0)), 4));
  const mesh = new THREE.SkinnedMesh(geometry, material);
  const chain = Array.from({ length: bones }, () => new THREE.Bone());
  mesh.add(...chain);
  mesh.bind(new THREE.Skeleton(chain));
  noteGroupBind(mesh);
  pool.attach(mesh.skeleton);
  mesh.userData[BATCH_KEY] = true;
  mesh.userData[SKIN_POOL_KEY] = pool;
  return mesh;
}

describe('characters\' parts worn once', () => {
  it('draw from the palette pool through one program, however many bones their rigs have', async () => {
    const scene = new THREE.Scene();
    const pool = new SkinPalettes();
    const material = new MeshStandardNodeMaterial();
    const parts = [part(3, material, pool), part(5, material, pool), part(40, material, pool)];
    const batcher = createAutoBatcher(scene);
    for (const p of parts) {
      scene.add(p);
      batcher.listed(p);
    }
    batcher.update(new THREE.PerspectiveCamera());
    const draws = scene.children.filter((o) => o.userData['tlBatch'] === true) as THREE.Mesh[];
    expect(draws).toHaveLength(3);
    for (const p of parts) expect(p.layers.isEnabled(BATCHED_LAYER)).toBe(true);
    const programOf = await programRenderer();
    // Drawn by themselves, each rig has its own.
    expect(new Set(parts.map((p) => programOf(p).state)).size).toBe(3);
    expect(new Set(draws.map((d) => programOf(d).state)).size).toBe(1);
  });

  it('a part past the pool\'s limit still draws by itself', () => {
    const scene = new THREE.Scene();
    // Room for four matrices a half.
    const pool = new SkinPalettes({ maxStorageBufferBindingSize: 4 * 2 * 64, maxBufferSize: 4 * 2 * 64 });
    const material = new MeshStandardNodeMaterial();
    const parts = [part(3, material, pool), part(5, material, pool)];
    const batcher = createAutoBatcher(scene);
    for (const p of parts) {
      scene.add(p);
      batcher.listed(p);
    }
    batcher.update(new THREE.PerspectiveCamera());
    expect(parts.map((p) => p.layers.isEnabled(BATCHED_LAYER))).toEqual([true, false]);
  });
});
