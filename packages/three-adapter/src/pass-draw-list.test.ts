/**
 * A frame's draw list against three's own walk of the same scene: what three finds in the handed list is what it
 * finds in the whole scene, for the view and for a shadow camera, and the scene is untouched after each render.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { createAttributeInstancedMesh } from './attribute-instancing';
import { batchMembersOf, membersAreOthers } from './batch-members';
import { MapCasters } from './cached-shadow-casters';
import { LOD_OWNER_KEY } from './lod-switch';
import { castByPass, passCastersOf, type MemberTest } from './pass-casters';
import { PassDrawList, passDrawListOf } from './pass-draw-list';
import { RestingChildren } from './resting-draws';
import { reportsOwnCasts, STATIC_CASTER_KEY } from './shadow-casters';
import type { ViewFootprint } from './shadow-view-footprint';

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

  it('does not look at what rests in a pass\'s recordings, but hands on what of it casts, and lists what the recordings are to be drawn at', () => {
    const { scene, camera } = city();
    const [scaled, always] = [scene.getObjectByName('scaled')!, scene.getObjectByName('always')!];
    const children = new RestingChildren();
    for (const o of [scaled, always]) children.add({ object: o, place: scene.children.indexOf(o), wake: () => undefined });
    children.of.add({ castersTo: (casters) => void casters.push(scaled) });
    const asked: THREE.Object3D[] = [];
    const list = new PassDrawList();
    list.collect(scene, camera, { take: (o) => void asked.push(o) !== undefined, passedBy: () => children, walked: (listed) => void listed.push(always) });
    expect(asked.filter((o) => o === scaled || o === always)).toEqual([]);
    expect(asked.length).toBeGreaterThan(4);
    expect(list.casters.filter((o) => o === scaled)).toHaveLength(1);
    list.beginView(() => true, false);
    expect(found(scene, camera)).toEqual(['ahead@0', 'always@0', 'back in view@0', 'child@0', 'lamp', 'ordered@3', 'parent@0']);
    list.clear();
  });

  it('asks what rests for a part of the kept map only where that can reach the part', () => {
    const { scene, camera } = city();
    const rest = ['shown', 'near', 'far', 'beside it', 'unplaced'].map((name, i) => mesh(name, i * 20, 0, { casts: true }));
    scene.add(...rest);
    scene.updateMatrixWorld(true);
    const children = new RestingChildren();
    for (const o of rest) children.add({ object: o, place: scene.children.indexOf(o), wake: () => undefined });
    // (One whose place is not known lies nowhere, and is asked for everywhere.)
    const places = [0, 0, 100, 2, Number.NaN];
    children.of.add({
      castersTo: (casters, to) => {
        for (const [i, o] of rest.entries()) if (o.visible) {
          casters.push(o);
          to?.push(places[i]!, 0, 0, 1);
        }
      },
    });
    const list = new PassDrawList();
    rest[0]!.visible = false;
    list.collect(scene, camera, { take: () => false, passedBy: () => children });
    const asked: string[] = [];
    const drawn = (o: THREE.Object3D): boolean => asked.push(o.name) > 0;
    const asks = (part: { at: number; r: number } | null, shown: THREE.Object3D[] = []): string[] => {
      asked.length = 0;
      list.beginCasters(drawn, shown, part === null ? null : (s) => !(Math.abs(s.center.x - part.at) > part.r + s.radius));
      list.end();
      return asked.filter((name) => rest.some((o) => o.name === name)).sort();
    };
    expect(asks({ at: 0, r: 5 })).toEqual(['beside it', 'near', 'unplaced']);
    expect(asks({ at: 100, r: 5 })).toEqual(['far', 'unplaced']);
    expect(asks(null)).toEqual(['beside it', 'far', 'near', 'unplaced']);
    // What was hidden as the scene was walked and is shown for this render is asked for once, and shifts none of the others.
    rest[0]!.visible = true;
    expect(asks({ at: 100, r: 5 }, [rest[0]!])).toEqual(['far', 'shown', 'unplaced']);
    list.clear();
  });

  it('hands a kept map what was added to it, and nothing else', () => {
    const { scene, camera } = city();
    const before = tree(scene);
    const list = new PassDrawList();
    list.collect(scene, camera);
    const of = (...names: string[]): Set<THREE.Object3D> => new Set(names.map((n) => scene.getObjectByName(n)!));
    const added = of('parent', 'beside', 'shadow only', 'hidden', 'ahead');
    scene.getObjectByName('beside')!.visible = false;
    list.beginAdded(added, (o) => o.name !== 'shadow only', []);
    // (A group with an order of its own is handed whole; what casts nothing, is hidden or not taken stays out.)
    const names = (): string[] => {
      const out: string[] = [];
      scene.traverse((o) => void ((o as THREE.Mesh).isMesh === true && out.push(o.name)));
      return out.sort();
    };
    expect(names()).toEqual(['ordered', 'parent']);
    list.end();
    // One shown for this render alone is handed on whether it was added or not.
    scene.getObjectByName('beside')!.visible = true;
    list.beginAdded(added, () => true, [scene.getObjectByName('beside')!]);
    expect(names()).toEqual(['beside', 'ordered', 'parent', 'shadow only']);
    list.clear();
    expect(tree(scene)).toEqual(before);
  });

  it('hands the sun\'s map of what moves whatever the kept one has not got where it is read, and asks once what that holds', () => {
    let s = 3;
    const below = (n: number): number => Math.floor((((s = (Math.imul(s, 1664525) + 1013904223) | 0) >>> 0) / 2 ** 32) * n);
    const wood = new THREE.MeshStandardMaterial();
    const box = new THREE.BoxGeometry();
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 200);
    const put = (o: THREE.Object3D): void => void o.matrixWorld.makeTranslation(below(40), 0, below(40));
    const thing = (): THREE.Mesh => {
      const m = new THREE.Mesh(box, wood);
      m.matrixAutoUpdate = m.matrixWorldAutoUpdate = false;
      m.castShadow = true;
      put(m);
      return m;
    };
    /** Each batch's members, and what writes them. */
    const batches = new Map<THREE.Object3D, { readonly members: THREE.Mesh[]; write(): void; dispose(): void }>();
    const batch = (): void => {
      const members = Array.from({ length: 1 + below(4) }, thing);
      const inst = createAttributeInstancedMesh(box, wood, 16);
      inst.mesh.castShadow = true;
      castByPass(inst, box, (slot) => members[slot]);
      batchMembersOf(scene).add(inst, (slot) => members[slot]);
      const write = (): void => {
        members.forEach((m, i) => m.matrixWorld.toArray(inst.array, i * 16));
        inst.count = members.length;
        inst.markChanged();
      };
      write();
      scene.add(inst.mesh);
      batches.set(inst.mesh, { members, write, dispose: () => inst.dispose() });
    };
    const held = new Set<THREE.Object3D>();
    let count = 1;
    const map = { losses: 1, gains: 1 };
    const lost = (): void => void (map.losses = count += 1);
    const casters = new MapCasters(false);
    let asked = 0;
    casters.held = (o) => ((asked += 1), held.has(o));
    casters.stands = (o) => held.has(o);
    casters.holding = map;
    const read = new THREE.Sphere(new THREE.Vector3(20, 0, 20), 18);
    casters.views = [{ meetsSphere: (sp: THREE.Sphere) => sp.intersectsSphere(read) } as unknown as ViewFootprint];
    const isRead = (o: THREE.Object3D): boolean => box.boundingSphere!.clone().applyMatrix4(o.matrixWorld).intersectsSphere(read);
    box.computeBoundingSphere();
    for (let i = 0; i < 8; i += 1) scene.add(thing());
    for (let i = 0; i < 8; i += 1) batch();
    const list = new PassDrawList();
    const found = { held: 0, drawn: 0, asked: 0, chosen: 0 };
    const anywhere = Float64Array.from({ length: 24 }, (_, i) => (i % 4 === 3 ? 1 : 0));
    for (let step = 0; step < 3000; step += 1) {
      const all = [...scene.children];
      const o = all[below(all.length)]!;
      const b = batches.get(o);
      const what = below(100);
      const one = b === undefined ? o : b.members[below(b.members.length)]!;
      if (what < 40) {
        // The kept map is drawn with it.
        held.add(o.userData[STATIC_CASTER_KEY] === true ? o : one);
        map.gains = count += 1;
      } else if (what < 43) {
        // It is drawn again without it.
        if (held.delete(one)) lost();
      } else if (what < 46) {
        if (held.delete(one)) lost();
        put(one);
        b?.write();
      } else if (what < 50 && b !== undefined && b.members.length < 16) {
        b.members.push(thing());
        membersAreOthers(o);
        b.write();
      } else if (what < 54 && b !== undefined && b.members.length > 1) {
        b.members.pop();
        membersAreOthers(o);
        b.write();
      } else if (what < 56) o.visible = !o.visible;
      else if (what < 58) o.castShadow = !o.castShadow;
      else if (what < 60) {
        // It is static from now on, or is not any more: the kept map is without it.
        if (held.delete(o)) lost();
        if (o.userData[STATIC_CASTER_KEY] === true) delete o.userData[STATIC_CASTER_KEY];
        else o.userData[STATIC_CASTER_KEY] = true;
        if (b !== undefined) membersAreOthers(o);
      } else if (what < 62) scene.children.push(scene.children.splice(below(all.length), 1)[0]!);
      else if (what < 63) (batches.size < 9 ? batch() : (b?.dispose(), batches.delete(o), o.removeFromParent()));
      else if (what < 65) read.center.set(below(40), 0, below(40));
      list.collect(scene, camera);
      const were = scene.children;
      asked = 0;
      list.beginCastersOver(casters, {
        // (Who draws a batch picks its members by what is known of them: none of them is asked for again.)
        take: (x) => {
          const cast = passCastersOf(x);
          if (cast?.eachMember === undefined || casters.known === null) return false;
          const before = asked;
          const chosen = cast.copies!.choose(new THREE.Camera(), anywhere, casters.meetsView, casters.of(x, false, cast) as MemberTest, casters.known);
          expect([chosen, asked - before], `step ${step}`).toEqual([batches.get(x)!.members.filter((m) => !held.has(m) && isRead(m)).length, 0]);
          found.chosen += chosen;
          return false;
        },
        listed: () => null,
      });
      const handed = new Set(scene.children);
      expect(scene.children).toHaveLength(handed.size);
      list.clear();
      expect(scene.children).toBe(were);
      found.asked += asked;
      const wanted = were.filter((x) => {
        if (!x.visible || !x.castShadow) return false;
        const { members } = batches.get(x) ?? {};
        // (Of a static batch the kept map holds the batch, or each of its members from before it was static.)
        if (x.userData[STATIC_CASTER_KEY] === true) return !held.has(x) && members?.every((m) => held.has(m)) !== true;
        return members === undefined ? !held.has(x) && isRead(x) : members.some((m) => !held.has(m) && isRead(m));
      });
      expect(handed, `step ${step}`).toEqual(new Set(wanted));
      found.drawn += wanted.length;
      for (const x of were) for (const m of batches.get(x)?.members ?? [x]) if (held.has(m)) found.held += 1;
    }
    // (Most of what is held is not asked for.)
    expect(found.drawn).toBeGreaterThan(3000);
    expect(found.held).toBeGreaterThan(40000);
    expect(found.asked).toBeLessThan(found.held / 3);
    expect(found.chosen).toBeGreaterThan(2500);
  });

  it('asks what the kept map holds of what is drawn by itself again only once it lost something, of the others once something came', () => {
    const { scene, camera } = city();
    const loose = ['held', 'lacking'].map((name) => {
      const m = mesh(name, 1, 0, { casts: true });
      m.matrixAutoUpdate = m.matrixWorldAutoUpdate = false;
      return m;
    }) as [THREE.Mesh, THREE.Mesh];
    scene.clear();
    scene.add(...loose);
    const kept = new Set<THREE.Object3D>([loose[0]]);
    const casters = new MapCasters(false);
    const asked: string[] = [];
    casters.held = (o) => (asked.push(o.name), kept.has(o));
    casters.stands = () => false;
    const list = new PassDrawList();
    const drawn = (losses: number, gains: number): string[][] => {
      casters.holding = { losses, gains };
      asked.length = 0;
      list.collect(scene, camera);
      list.beginCastersOver(casters);
      const out = scene.children.map((o) => o.name);
      list.end();
      list.clear();
      return [asked.slice(), out];
    };
    expect(drawn(1, 1)).toEqual([['held', 'lacking'], ['lacking']]);
    expect(drawn(1, 1)).toEqual([[], ['lacking']]);
    expect(drawn(2, 1)).toEqual([['held'], ['lacking']]);
    kept.add(loose[1]);
    expect(drawn(2, 3)).toEqual([['lacking'], []]);
    expect(drawn(2, 4)).toEqual([[], []]);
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
    list.end();
    // Those drawn otherwise are not handed over; what they are drawn over is, where there are some.
    const ground = mesh('ground', 0, 0, {});
    const asked: string[] = [];
    let some = false;
    const otherwise = { take: (o: THREE.Object3D) => asked.push(o.name) > 0 && o.name === 'strewn' && (some = true), listed: () => (some ? ground : null) };
    list.beginCastersNear(lamp, 'all', otherwise);
    expect(names()).toEqual(['ground', 'ordered', 'shadow only']);
    // (A group with an order of its own is three's, whatever hangs in it.)
    expect(asked.sort()).toEqual(['shadow only', 'strewn']);
    list.clear();
    expect(tree(scene)).toEqual(before);
  });
});
