import * as THREE from 'three';
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { describe, expect, it, vi } from 'vitest';

import { setRestBounds } from './skinned-spheres';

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
    setRestBounds(file);
    expect(seen(file)).toEqual(['body', 'hair']);
  });

  it('is one round all of them, with room for the clips, in each mesh\'s own frame', () => {
    const file = character();
    file.children[2]!.position.set(0, 5, 0);
    setRestBounds(file);
    const [body, hair] = [file.children[1] as THREE.SkinnedMesh, file.children[2] as THREE.SkinnedMesh];
    expect(body.boundingSphere!.radius).toBeGreaterThan(1);
    expect(hair.boundingSphere!.radius).toBeCloseTo(body.boundingSphere!.radius, 5);
    expect(hair.boundingSphere!.center.y).toBeCloseTo(body.boundingSphere!.center.y - 5, 5);
  });

  it('comes with each mesh\'s box at rest, measured once for the levels that share its vertices, so a copy measures nothing', () => {
    const file = character();
    const body = file.children[1] as THREE.SkinnedMesh;
    // The body's next level: the same vertices, half the triangles.
    const coarse = new THREE.SkinnedMesh(body.geometry.clone(), body.material);
    for (const [name, attribute] of Object.entries(body.geometry.attributes)) coarse.geometry.setAttribute(name, attribute);
    coarse.geometry.setIndex([...body.geometry.getIndex()!.array].slice(0, 18));
    file.add(coarse);
    coarse.bind(body.skeleton, new THREE.Matrix4());
    const measured = vi.spyOn(THREE.SkinnedMesh.prototype, 'getVertexPosition');
    setRestBounds(file);
    const vertices = (m: THREE.Object3D | undefined): number => (m as THREE.SkinnedMesh).geometry.getAttribute('position').count;
    // Each vertex once for the box and once for the sphere: the body's and the hair's, not the coarse level's again.
    expect(measured).toHaveBeenCalledTimes(2 * (vertices(body) + vertices(file.children[2])));
    measured.mockClear();
    const boxes = clone(file).children.filter((o): o is THREE.SkinnedMesh => (o as THREE.SkinnedMesh).isSkinnedMesh === true).map((m) => new THREE.Box3().setFromObject(m));
    expect(measured).not.toHaveBeenCalled();
    measured.mockRestore();
    const at = (y: number, size: number): THREE.Box3 => new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(0, y, 0), new THREE.Vector3(size / 4, size, size / 4));
    [at(0.8, 1.6), at(1.7, 0.2), at(0.8, 1.6)].forEach((box, i) => {
      for (const side of ['min', 'max'] as const) expect(boxes[i]![side].distanceTo(box[side])).toBeLessThan(1e-6);
    });
  });
});
