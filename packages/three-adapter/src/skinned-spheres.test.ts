import * as THREE from 'three';
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { describe, expect, it } from 'vitest';

import { setRestSpheres } from './skinned-spheres';

/** A file's scene: two meshes on one bone, a body and a small one on top (hair). */
function character(): THREE.Group {
  const root = new THREE.Group();
  const bone = new THREE.Bone();
  root.add(bone);
  root.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton([bone]);
  for (const [name, size, y] of [['body', 1.6, 0.8], ['hair', 0.2, 1.7]] as const) {
    const g = new THREE.BoxGeometry(size / 4, size, size / 4).translate(0, y, 0);
    const n = g.getAttribute('position').count;
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Array<number>(n * 4).fill(0), 4));
    g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(Array.from({ length: n * 4 }, (_, i) => (i % 4 === 0 ? 1 : 0)), 4));
    const m = new THREE.SkinnedMesh(g, new THREE.MeshBasicMaterial());
    m.name = name;
    root.add(m);
    m.bind(skeleton, new THREE.Matrix4());
  }
  return root;
}

const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
camera.position.set(80, 1, 5);
camera.updateMatrixWorld();
const view = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));

/** What is in view of a copy 80 m from the origin whose bones came to their place before its meshes did. */
function seen(file: THREE.Group): string[] {
  const copy = clone(file);
  const meshes = copy.children.filter((o): o is THREE.SkinnedMesh => (o as THREE.SkinnedMesh).isSkinnedMesh === true);
  copy.position.set(80, 0, 0);
  copy.updateMatrix();
  copy.matrixWorld.copy(copy.matrix);
  for (const o of copy.children) if ((o as THREE.Bone).isBone === true) o.updateMatrixWorld(true);
  for (const m of meshes) view.intersectsObject(m);
  copy.updateMatrixWorld(true);
  return meshes.filter((m) => view.intersectsObject(m)).map((m) => m.name);
}

describe('the sphere of skinned meshes', () => {
  it('a copy drawn first with its bones placed and its meshes not yet stays in view', () => {
    expect(seen(character())).toEqual([]);
    const file = character();
    setRestSpheres(file);
    expect(seen(file)).toEqual(['body', 'hair']);
  });

  it('is one round all of them, with room for the clips, in each mesh\'s own frame', () => {
    const file = character();
    file.children[2]!.position.set(0, 5, 0);
    setRestSpheres(file);
    const [body, hair] = [file.children[1] as THREE.SkinnedMesh, file.children[2] as THREE.SkinnedMesh];
    expect(body.boundingSphere!.radius).toBeGreaterThan(1);
    expect(hair.boundingSphere!.radius).toBeCloseTo(body.boundingSphere!.radius, 5);
    expect(hair.boundingSphere!.center.y).toBeCloseTo(body.boundingSphere!.center.y - 5, 5);
  });
});
