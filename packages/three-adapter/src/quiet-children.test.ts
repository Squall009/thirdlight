/**
 * What a frame's lists hold is the same whether every child of the scene is looked at in every walk or those that stay
 * where they are among the children are kept apart, whatever becomes of them.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { flatSceneOf } from './flat-scene';
import { hearObject, stirred, tellsMoves } from './object-news';
import { PassDrawList } from './pass-draw-list';
import { QUIET_TURNS } from './quiet-children';
import { QUIET_AFTER_WALKS, RestingChildren } from './resting-draws';
import { reportsOwnCasts } from './shadow-casters';

const NOBODY = { stirred: () => undefined, recounted: () => undefined, shifted: () => undefined };

/** Numbers below `n`, the same ones each time. */
function numbers(seed: number): (n: number) => number {
  let s = seed;
  return (n) => Math.floor((((s = (Math.imul(s, 1664525) + 1013904223) | 0) >>> 0) / 2 ** 32) * n);
}

function town() {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 60);
  camera.position.set(20, 0, 20);
  camera.updateMatrixWorld();
  const boxes = [1, 2, 3].map((n) => new THREE.BoxGeometry(n, n, n));
  const [wood, glass] = [new THREE.MeshStandardMaterial(), new THREE.MeshStandardMaterial({ transparent: true })];
  /** Something of the scene; `told`: whoever places it says so. */
  const thing = (told = true): THREE.Mesh => {
    const m = new THREE.Mesh(boxes[0], wood);
    m.matrixAutoUpdate = m.matrixWorldAutoUpdate = false;
    if (told) tellsMoves(m, true);
    else m.frustumCulled = false;
    scene.add(m);
    return m;
  };
  return { scene, camera, boxes, wood, glass, thing };
}

/** What a list was given for the view and for the shadows, by name; each caster with where it is. */
function listed(list: PassDrawList): { inView: string[]; transparent: string[]; casters: string[] } {
  const names = (of: readonly THREE.Object3D[]): string[] => of.map((o) => String(o.id)).sort();
  return { inView: names(list.inView), transparent: names(list.transparent), casters: names(list.casters) };
}

function castersWithPlaces(list: PassDrawList): string[] {
  const { places } = list as unknown as { places: number[] };
  return list.casters.map((o, i) => `${o.id}: ${places.slice(i * 4, i * 4 + 4).map((v) => v.toFixed(6)).join(' ')}`).sort();
}

describe('children of a scene that need no walk to be found', () => {
  it('are listed as if they were looked at, whatever becomes of them', () => {
    const below = numbers(5);
    const { scene, camera, boxes, wood, glass, thing } = town();
    const put = (o: THREE.Mesh): void => {
      o.matrixWorld.makeRotationY(below(7)).setPosition(below(40), below(3), below(40));
      if (o.frustumCulled || below(2) === 0) stirred(o);
    };
    const turn = (): void => {
      camera.rotation.y = below(7);
      camera.updateMatrixWorld();
    };
    const recorded = new Set<THREE.Object3D>();
    const children = new RestingChildren((o) => recorded.has(o));
    const asked: THREE.Object3D[] = [];
    const take = (o: THREE.Object3D): boolean => {
      if (recorded.has(o)) asked.push(o);
      return recorded.has(o);
    };
    const [kept, plain] = [new PassDrawList(), new PassDrawList()];
    const flat = flatSceneOf(scene);
    const things = Array.from({ length: 60 }, (_, i) => thing(i % 4 !== 0));
    /** Those that say themselves where what they cast lies. */
    const reach = new Map<THREE.Object3D, number>();
    for (const o of things) {
      put(o);
      if (!o.frustumCulled && below(2) === 0) {
        reach.set(o, 1);
        reportsOwnCasts(o, (out) => out.set(new THREE.Vector3(reach.get(o)!, 0, 0), 2));
      }
    }
    let most = 0;
    for (let step = 0; step < 4000; step += 1) {
      const o = things[below(things.length)]!;
      const what = below(140);
      if (what < 20) put(o);
      else if (what < 26) o.visible = !o.visible;
      else if (what < 30) o.castShadow = !o.castShadow;
      else if (what < 32) o.material = o.material === wood ? glass : wood;
      else if (what < 33) glass.transparent = !glass.transparent;
      else if (what < 35) o.layers.mask = o.layers.mask === 1 ? 2 : 1;
      else if (what < 38) o.geometry = boxes[below(3)]!;
      else if (what < 40 && !reach.has(o)) {
        o.frustumCulled = !o.frustumCulled;
        stirred(o);
      } else if (what < 43) {
        // It leaves, and something else comes, at the end or in its place.
        scene.remove(o);
        recorded.delete(o);
        const n = thing();
        put(n);
        things[things.indexOf(o)] = n;
        if (below(2) === 0) [scene.children[0], scene.children[scene.children.length - 1]] = [scene.children[scene.children.length - 1]!, scene.children[0]!];
      } else if (what < 46) {
        const [i, j] = [below(scene.children.length), below(scene.children.length)];
        [scene.children[i], scene.children[j]] = [scene.children[j]!, scene.children[i]!];
      } else if (what < 50) {
        // A draw is recorded once it was seen. It may be out of view by the next picture.
        const { inView } = plain;
        if (inView.length > 0) recorded.add(inView[below(inView.length)]!);
        if (below(2) === 0) turn();
      } else if (what < 53) recorded.delete(o);
      else if (what < 56 && reach.has(o)) reach.set(o, below(40));
      else if (what < 60) turn();
      kept.collectCasters(scene);
      const shadows = castersWithPlaces(kept);
      const { rests } = flat;
      flat.rests = null;
      plain.collectCasters(scene);
      flat.rests = rests;
      expect(shadows, `step ${step}`).toEqual(castersWithPlaces(plain));
      asked.length = 0;
      kept.collect(scene, camera, { take, passedBy: () => children });
      const byWalk = asked.map((a) => a.id).sort();
      asked.length = 0;
      plain.collect(scene, camera, { take });
      expect(listed(kept), `step ${step}`).toEqual(listed(plain));
      expect(byWalk, 'who draws some of them otherwise is asked about each of those').toEqual(asked.map((a) => a.id).sort());
      most = Math.max(most, children.quiet.size);
    }
    expect(most).toBeGreaterThan(30);
  });

  it('are asked in turns whether anything came below them and whether their geometry has other bounds', () => {
    const { scene, camera, boxes, thing } = town();
    camera.rotation.y = 0;
    camera.updateMatrixWorld();
    const [parent, wide] = [thing(), thing()];
    for (const o of [parent, wide]) o.matrixWorld.setPosition(20, 0, 10);
    wide.matrixWorld.setPosition(20, 0, 35);
    wide.geometry = boxes[1]!;
    const children = new RestingChildren();
    const list = new PassDrawList();
    const names = (): string[] => {
      list.collect(scene, camera, { take: () => false, passedBy: () => children });
      return listed(list).inView;
    };
    for (let i = 0; i <= QUIET_AFTER_WALKS; i += 1) names();
    expect([children.quiet.size, names()]).toEqual([2, [`${parent.id}`]]);
    const child = new THREE.Mesh(boxes[0], parent.material);
    child.position.set(20, 0, 10);
    child.updateMatrixWorld();
    parent.add(child);
    const { position } = boxes[1]!.attributes;
    for (let i = 0; i < position!.count; i += 1) position!.setZ(i, position!.getZ(i) * 20);
    boxes[1]!.computeBoundingSphere();
    for (let i = 0; i < 2 * QUIET_TURNS; i += 1) names();
    expect(names()).toEqual([parent, wide, child].map((o) => `${o.id}`).sort());
    expect(children.quiet.size).toBe(1);
  });

  it('are kept once they were where they are for a while, counted anew from when they came there or were another', () => {
    const { scene, camera, boxes, thing } = town();
    let o = thing();
    const children = new RestingChildren();
    const list = new PassDrawList();
    /** Pictures until it is kept. */
    const waits = (): number => {
      let n = 0;
      do {
        list.collect(scene, camera, { take: () => false, passedBy: () => children });
        n += 1;
      } while (children.quiet.size === 0 && n < 1000);
      return n;
    };
    expect(waits()).toBe(QUIET_AFTER_WALKS + 1);
    o.geometry = boxes[1]!;
    list.collect(scene, camera, { take: () => false, passedBy: () => children });
    expect(children.quiet.size).toBe(0);
    expect(waits()).toBe(QUIET_AFTER_WALKS + 1);
    scene.remove(o);
    o = thing();
    list.collect(scene, camera, { take: () => false, passedBy: () => children });
    expect(children.quiet.size).toBe(0);
    expect(waits()).toBe(QUIET_AFTER_WALKS);
  });

  it('are not taken from whoever hears of them already, nor is one kept that nobody says is moved, and all are left to others at the end', () => {
    const { scene, camera, thing } = town();
    const [heard, silent, free] = [thing(), thing(), thing()];
    tellsMoves(silent, false);
    hearObject(heard, NOBODY);
    const children = new RestingChildren();
    const list = new PassDrawList();
    for (let i = 0; i <= 2 * QUIET_AFTER_WALKS; i += 1) list.collect(scene, camera, { take: () => false, passedBy: () => children });
    expect(children.passed.filter((o) => o !== undefined)).toEqual([free]);
    expect(hearObject(free, NOBODY)).toBe(false);
    children.quiet.clear();
    expect(hearObject(free, NOBODY)).toBe(true);
    expect(children.passed.filter((o) => o !== undefined)).toEqual([]);
  });
});
