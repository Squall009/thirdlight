/**
 * A frame's draw list against three's own walk of the same scene: what three finds in the handed list is what it
 * finds in the whole scene, for the view and for a shadow camera, and the scene is untouched after each render.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { LOD_OWNER_KEY } from './lod-switch';
import { PassDrawList, passDrawListOf } from './pass-draw-list';
import { reportsOwnCasts, STATIC_CASTER_KEY } from './shadow-casters';
import { setUnseen } from './unseen-draw';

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
    expect([...list.transparent].map((o) => o.name)).toEqual(['glass']);
    list.beginView(() => true, true);
    expect(found(scene, camera)).toEqual(view);
    list.end();
    expect(tree(scene)).toEqual(before);
    list.beginCasters();
    expect(found(scene, sun).filter((n) => casts.has(n.split('@')[0]!))).toEqual(shadow);
    list.end();
    expect(tree(scene)).toEqual(before);
    list.clear();
    expect(passDrawListOf(scene)).toBeNull();
    expect([list.inView.length, list.transparent.length, list.casters.length]).toEqual([0, 0, 0]);
  });

  it('hands a shadow map\'s render only what its camera can see, and it finds the same', () => {
    const { scene, camera, sun } = city();
    const narrow = new THREE.OrthographicCamera(-6, 6, 6, -6, -900, 900);
    narrow.layers.mask = sun.layers.mask;
    narrow.updateMatrixWorld();
    const list = new PassDrawList();
    let least = Number.POSITIVE_INFINITY;
    for (const seer of [sun, narrow]) {
      list.collect(scene, camera);
      list.beginCasters();
      const all = found(scene, seer);
      const handed = scene.children.length;
      list.end();
      list.beginCasters(null, [], seer);
      expect(found(scene, seer)).toEqual(all);
      expect(scene.children.length).toBeLessThanOrEqual(handed);
      least = Math.min(least, scene.children.length - handed);
      list.clear();
    }
    expect(least).toBeLessThan(0);
  });

  it('leaves out what a render does not draw, or what is only see-through, and what was hidden since the walk; a second begin before the end changes nothing', () => {
    const { scene, camera } = city();
    const before = tree(scene);
    const list = new PassDrawList();
    list.collect(scene, camera);
    scene.getObjectByName('ahead')!.visible = false;
    list.beginView((o) => o.name !== 'scaled', false);
    const handed = scene.children;
    list.beginCasters();
    expect(scene.children).toBe(handed);
    expect(found(scene, camera)).toEqual(['always@0', 'back in view@0', 'child@0', 'lamp', 'ordered@3', 'parent@0']);
    list.clear();
    expect(tree(scene)).toEqual(before);
  });

  it('tells which casters stand near a lamp, and apart from how they are drawn which of them are not marked static', () => {
    const scene = new THREE.Scene();
    const lod = new THREE.LOD();
    const [near, glass, far] = ['near', 'glass', 'far'].map((name) => {
      const m = mesh(name, 1, 0, { casts: true });
      m.userData[LOD_OWNER_KEY] = lod;
      return m;
    }) as [THREE.Mesh, THREE.Mesh, THREE.Mesh];
    const crate = mesh('crate', 0, 0, { casts: true });
    const lamp = new THREE.Sphere(new THREE.Vector3(), 5);
    const list = new PassDrawList();
    let since = 7;
    const told = (...shown: THREE.Mesh[]): [number, number] => {
      scene.clear();
      scene.add(...shown);
      scene.updateMatrixWorld(true);
      list.collectCasters(scene, () => since);
      const out: [number, number] = [list.steadyNear(lamp), list.unmarkedNear(lamp)];
      list.clear();
      return out;
    };
    const [casters, things] = told(crate, near, glass);
    expect(told(crate, near, glass)).toEqual([casters, things]);
    const other = told(far, crate);
    expect(other[0]).not.toBe(casters);
    expect(other[1]).toBe(things);
    // One that has none looks otherwise or is gone, the one that has is gone, or all stand since later.
    const { material } = crate;
    crate.material = new THREE.MeshBasicMaterial();
    expect(told(crate, near, glass)[1]).not.toBe(things);
    crate.material = material;
    for (const some of [[near, glass], [crate]]) expect(told(...some)[1]).not.toBe(things);
    since = 9;
    expect(told(crate, near, glass)[1]).not.toBe(things);
    since = 7;
    // What becomes of those marked static is told elsewhere.
    const wall = mesh('wall', 0, 0, { casts: true });
    wall.userData[STATIC_CASTER_KEY] = true;
    const walled = told(crate, near, glass, wall);
    expect([walled[0] === casters, walled[1]]).toEqual([false, things]);
  });

  it('hands a lamp\'s render the casters that can reach into its region, wherever they hang, and those it cannot place', () => {
    const { scene } = city();
    // A copy set reports where its copies are; an instanced geometry's bounds are one copy's, wherever its copies stand.
    const set = mesh('set', 0, 0, { casts: true });
    reportsOwnCasts(set, (out) => out.set(new THREE.Vector3(500, 0, 0), 3));
    const strewn = mesh('strewn', 0, 0, { casts: true });
    strewn.geometry = new THREE.InstancedBufferGeometry().copy(strewn.geometry as never);
    scene.add(set, strewn);
    scene.updateMatrixWorld(true);
    const before = tree(scene);
    const names = (): string[] => {
      const out: string[] = [];
      scene.traverse((o) => void ((o as THREE.Mesh).isMesh === true && out.push(o.name)));
      return out.sort();
    };
    const list = new PassDrawList();
    list.collectCasters(scene);
    const lamp = new THREE.Sphere(new THREE.Vector3(0, 0, -10), 4);
    list.beginCastersNear(lamp);
    // A group with an order of its own is handed whole; the others alone, without the children that hang under them.
    expect(names()).toEqual(['ordered', 'parent', 'shadow only', 'strewn']);
    list.end();
    expect(tree(scene)).toEqual(before);
    list.beginCastersNear(new THREE.Sphere(new THREE.Vector3(500, 0, 0), 4));
    expect(names()).toEqual(['ordered', 'set', 'strewn']);
    list.end();
    // Hidden since the walk: not in the next lamp's list.
    scene.getObjectByName('parent')!.visible = false;
    list.beginCastersNear(lamp);
    expect(names()).toEqual(['ordered', 'shadow only', 'strewn']);
    list.clear();
    expect(tree(scene)).toEqual(before);
  });

  it('leaves out of the view what its owner says the view sees nothing of, and hands it to a shadow camera', () => {
    const { scene, camera } = city();
    const o = mesh('level', 0, -7, { casts: true });
    scene.add(o);
    scene.updateMatrixWorld(true);
    const list = new PassDrawList();
    list.collect(scene, camera);
    expect(list.inView).toContain(o);
    list.clear();
    setUnseen(o, true);
    list.collect(scene, camera);
    expect(list.inView).not.toContain(o);
    expect(list.casters).toContain(o);
    list.clear();
  });
});
