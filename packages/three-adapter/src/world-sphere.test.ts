/** The kept world sphere of a mesh against three's own, over moves, other geometries and bounds changed in place. */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { worldSphereOf } from './world-sphere';

const mesh = (): THREE.Mesh => new THREE.Mesh(new THREE.BoxGeometry(1, 2, 3).translate(0.5, 0, 0), new THREE.MeshBasicMaterial());

function expectAsThree(m: THREE.Mesh): void {
  const want = m.geometry.boundingSphere!.clone().applyMatrix4(m.matrixWorld);
  const s = worldSphereOf(m)!;
  for (const [a, b] of [[s.x, want.center.x], [s.y, want.center.y], [s.z, want.center.z], [s.radius, want.radius]]) expect(a).toBeCloseTo(b!, 9);
}

describe('a mesh\'s kept world sphere', () => {
  it('is the one three tests it by, wherever it goes and whatever it wears', () => {
    const m = mesh();
    worldSphereOf(m);
    expectAsThree(m);
    m.position.set(3, -4, 5);
    m.rotation.set(0.3, 1, -2);
    m.scale.set(1, 4, 0.5);
    m.updateMatrixWorld(true);
    expectAsThree(m);
    m.scale.set(-1, 1, 1);
    m.updateMatrixWorld(true);
    expectAsThree(m);
    m.geometry = new THREE.SphereGeometry(7);
    m.geometry.computeBoundingSphere();
    expectAsThree(m);
    m.geometry.boundingSphere!.radius = 9;
    m.geometry.boundingSphere!.center.set(1, 1, 1);
    expectAsThree(m);
  });

  it('follows a matrix whose one number was written', () => {
    const m = mesh();
    for (let i = 0; i < 12; i += 1) {
      if (i % 4 === 3) continue;
      worldSphereOf(m);
      m.matrixWorld.elements[i]! += 0.7;
      expectAsThree(m);
    }
  });

  it('is none for what has bounds of its own or is not culled', () => {
    const m = mesh();
    m.frustumCulled = false;
    expect(worldSphereOf(m)).toBeNull();
    expect(worldSphereOf(new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 2))).toBeNull();
    expect(worldSphereOf(new THREE.SkinnedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()))).toBeNull();
    expect(worldSphereOf(new THREE.Group())).toBeNull();
    const own = mesh() as THREE.Mesh & { boundingSphere?: THREE.Sphere | null };
    own.boundingSphere = null;
    expect(worldSphereOf(own)).toBeNull();
  });
});
