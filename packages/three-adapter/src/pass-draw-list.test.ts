/**
 * A frame's draw list against three's own walk of the same scene: what three finds in the handed list is what it
 * finds in the whole scene, for the view and for a shadow camera, and the scene is untouched after each render.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { PassDrawList, passDrawListOf } from './pass-draw-list';

const mesh = (name: string, x: number, z: number, o: { transparent?: boolean; casts?: boolean; layer?: number } = {}): THREE.Mesh => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ transparent: o.transparent === true }));
  m.name = name;
  m.position.set(x, 0, z);
  m.castShadow = o.casts === true;
  if (o.layer !== undefined) m.layers.set(o.layer);
  return m;
};

/** What three's walk of `scene` for `camera` hands on to be drawn or lit with (its `project`: visible, layers, frustum, group order). */
function found(scene: THREE.Object3D, camera: THREE.Camera): string[] {
  const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  const out: string[] = [];
  const walk = (o: THREE.Object3D, order: number): void => {
    if (!o.visible) return;
    if (o.layers.test(camera.layers)) {
      if ((o as THREE.Group).isGroup) order = o.renderOrder;
      else if ((o as THREE.Light).isLight) out.push(o.name);
      else if ((o as THREE.Mesh).isMesh && (!o.frustumCulled || frustum.intersectsObject(o as THREE.Mesh))) out.push(`${o.name}@${order}`);
    }
    for (const c of o.children) walk(c, order);
  };
  walk(scene, 0);
  return out.sort();
}

function city(): { scene: THREE.Scene; camera: THREE.PerspectiveCamera; sun: THREE.OrthographicCamera } {
  const scene = new THREE.Scene();
  const group = new THREE.Group();
  group.position.set(0, 0, -5);
  group.add(mesh('ahead', 0, -5), mesh('beside', 400, 0, { casts: true }), mesh('glass', 1, -3, { transparent: true }));
  const ordered = new THREE.Group();
  ordered.renderOrder = 3;
  ordered.add(mesh('ordered', 0, -8, { casts: true }));
  const parent = mesh('parent', 0, -12, { casts: true });
  parent.add(mesh('child', 1, 0), new THREE.PointLight());
  parent.children[1]!.name = 'lamp';
  const behind = mesh('behind', 0, 30);
  behind.add(mesh('back in view', 0, -40));
  const hidden = new THREE.Group();
  hidden.visible = false;
  hidden.add(mesh('hidden', 0, -5, { casts: true }));
  const scaled = mesh('scaled', 40, -20);
  scaled.scale.set(1, 60, 60);
  scaled.rotation.y = Math.PI / 2;
  const always = mesh('always', 0, 80);
  always.frustumCulled = false;
  scene.add(group, ordered, parent, behind, hidden, scaled, always, mesh('shadow only', 0, -6, { casts: true, layer: 31 }));
  scene.updateMatrixWorld(true);
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 200);
  const sun = new THREE.OrthographicCamera(-900, 900, 900, -900, -900, 900);
  sun.layers.enable(31);
  for (const c of [camera, sun]) c.updateMatrixWorld();
  return { scene, camera, sun };
}

/** Every node's children, to tell the scene is what it was. */
const tree = (o: THREE.Object3D): unknown => [o.uuid, o.children.map(tree)];

describe('the frame\'s draw list', () => {
  it('hands three what it would find in the whole scene, and gives the scene back', () => {
    const { scene, camera, sun } = city();
    const before = tree(scene);
    const view = found(scene, camera);
    const casts = new Set<string>();
    scene.traverse((o) => void (o.castShadow && casts.add(o.name)));
    const shadow = found(scene, sun).filter((n) => casts.has(n.split('@')[0]!));
    expect(view).toEqual(['ahead@0', 'always@0', 'back in view@0', 'child@0', 'glass@0', 'lamp', 'ordered@3', 'parent@0', 'scaled@0']);
    expect(shadow).toEqual(['beside@0', 'ordered@3', 'parent@0', 'shadow only@0']);

    const list = new PassDrawList();
    list.collect(scene, camera);
    expect(passDrawListOf(scene)).toBe(list);
    list.beginView(() => true);
    expect(found(scene, camera)).toEqual(view);
    list.end();
    expect(tree(scene)).toEqual(before);
    list.beginCasters();
    expect(found(scene, sun).filter((n) => casts.has(n.split('@')[0]!))).toEqual(shadow);
    list.end();
    expect(tree(scene)).toEqual(before);
    list.clear();
    expect(passDrawListOf(scene)).toBeNull();
    expect([list.inView.length, list.casters.length]).toEqual([0, 0]);
  });

  it('leaves out what a render does not draw and what was hidden since the walk; a second begin before the end changes nothing', () => {
    const { scene, camera } = city();
    const before = tree(scene);
    const list = new PassDrawList();
    list.collect(scene, camera);
    scene.getObjectByName('ahead')!.visible = false;
    list.beginView((o) => o.name !== 'glass');
    const handed = scene.children;
    list.beginCasters();
    expect(scene.children).toBe(handed);
    expect(found(scene, camera)).toEqual(['always@0', 'back in view@0', 'child@0', 'lamp', 'ordered@3', 'parent@0', 'scaled@0']);
    list.clear();
    expect(tree(scene)).toEqual(before);
  });
});
