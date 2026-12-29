/**
 * The scene's flat lists against a plain walk of the same tree, over random changes of it: what is hidden, added,
 * taken away, exchanged and ordered between looks.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { SIDE_BY_SIDE_KEY } from './batch-members';
import { FlatScene, standAside } from './flat-scene';

/** What a walk hands on that leaves out what stands `aside`: the draws, and what goes with all below it (`apart`: without the batches whose members are asked elsewhere). */
function walked(scene: THREE.Object3D, aside: ReadonlySet<THREE.Object3D>, apart = false): { draws: string[]; wholes: string[] } {
  const draws: string[] = [];
  const wholes: string[] = [];
  const visit = (o: THREE.Object3D): void => {
    if (!o.visible || aside.has(o)) return;
    if ((o as THREE.Light).isLight || (o as THREE.LOD).isLOD || ((o as THREE.Group).isGroup && o.renderOrder !== 0)) {
      wholes.push(o.name);
      return;
    }
    if ((o as THREE.Mesh).isMesh || (o as THREE.Sprite).isSprite) draws.push(o.name);
    for (const c of o.children) visit(c);
  };
  for (const c of scene.children) if (!apart || c.userData[SIDE_BY_SIDE_KEY] !== true) visit(c);
  return { draws: draws.sort(), wholes: wholes.sort() };
}

function looked(flat: FlatScene, scene: THREE.Object3D, apart = false): { draws: string[]; wholes: string[] } {
  const draws: string[] = [];
  const wholes: string[] = [];
  flat.look(scene, (o) => void draws.push(o.name), (o) => void wholes.push(o.name), null, apart);
  return { draws: draws.sort(), wholes: wholes.sort() };
}

/** Numbers from 0 to 1, the same ones each run. */
function randomly(seed: number): () => number {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}

describe('a scene\'s flat lists', () => {
  it('give what a walk of the tree does, whatever was changed since the last look', () => {
    const random = randomly(7);
    const scene = new THREE.Scene();
    const geometry = new THREE.BoxGeometry();
    const material = new THREE.MeshBasicMaterial();
    let made = 0;
    const make = (): THREE.Object3D => {
      const n = random();
      const o = n < 0.5 ? new THREE.Mesh(geometry, material) : n < 0.65 ? new THREE.Group() : n < 0.8 ? new THREE.Object3D() : n < 0.87 ? new THREE.PointLight() : n < 0.93 ? new THREE.LOD() : new THREE.Sprite();
      o.name = `n${(made += 1)}`;
      if (n < 0.15) o.userData[SIDE_BY_SIDE_KEY] = true;
      return o;
    };
    const all: THREE.Object3D[] = [];
    const any = (): THREE.Object3D => all[Math.floor(random() * all.length)]!;
    const aside = new Set<THREE.Object3D>();
    const flat = new FlatScene();
    for (let step = 0; step < 600; step += 1) {
      for (let changes = Math.floor(random() * 4); changes >= 0; changes -= 1) {
        const what = random();
        if (what < 0.45 || all.length < 8) {
          const o = make();
          const parent = all.length === 0 || random() < 0.4 ? scene : any();
          parent.add(o);
          // What gets something below it stands aside no longer.
          aside.delete(parent);
          all.push(o);
        } else if (what < 0.6) {
          // One goes, with all below it; another takes its place at times (as many children as before).
          const o = any();
          const { parent } = o;
          if (parent === null) continue;
          parent.remove(o);
          o.traverse((x) => void all.splice(all.indexOf(x), 1));
          if (random() < 0.6) {
            const other = make();
            parent.add(other);
            aside.delete(parent);
            all.push(other);
          }
        } else if (what < 0.75) any().visible = random() < 0.6;
        else if (what < 0.82) any().renderOrder = random() < 0.5 ? 0 : 2;
        else if (what < 0.91) {
          const o = any();
          if (o.parent === scene) continue;
          const on = random() < 0.6;
          standAside(o, on);
          if (on) aside.add(o);
          else aside.delete(o);
        }
        else {
          // The last child comes to another's place, without a word to either (as the render graph takes one out).
          const { children } = random() < 0.5 ? scene : any();
          if (children.length > 1) children.unshift(children.pop()!);
        }
      }
      expect(looked(flat, scene), `step ${step}`).toEqual(walked(scene, aside));
      expect(looked(flat, scene, true), `step ${step}`).toEqual(walked(scene, aside, true));
    }
    expect(walked(scene, aside).draws.length).toBeGreaterThan(20);
    expect(walked(scene, aside, true).draws.length).toBeLessThan(walked(scene, aside).draws.length);
    expect(aside.size).toBeGreaterThan(5);
  });

  it('list a branch once, and again only when it is not what it was', () => {
    const scene = new THREE.Scene();
    const figure = new THREE.Group();
    const bone = new THREE.Bone();
    const hat = new THREE.Mesh();
    bone.add(hat);
    figure.add(bone);
    const wall = new THREE.Mesh();
    scene.add(wall, figure);
    const flat = new FlatScene();
    const look = (): number => {
      let n = 0;
      flat.look(scene, () => void (n += 1), () => undefined);
      return n;
    };
    expect(look()).toBe(2);
    expect(flat.listings).toBe(1);
    // Moved within the scene's children, hidden, shown: the same branch.
    scene.children.reverse();
    hat.visible = false;
    expect(look()).toBe(1);
    hat.visible = true;
    expect(look()).toBe(2);
    expect(flat.listings).toBe(1);
    // Another hat on the same bone.
    bone.remove(hat);
    bone.add(new THREE.Mesh());
    expect(look()).toBe(2);
    expect(flat.listings).toBe(2);
    // What only stood there gets something below it.
    wall.add(new THREE.Mesh());
    expect(look()).toBe(3);
    expect(flat.listings).toBe(3);
  });

  it('come by nothing that stands aside: hidden, shown or exchanged below it, no branch is listed again', () => {
    const scene = new THREE.Scene();
    const town = new THREE.Group();
    const houses = [0, 1, 2].map(() => new THREE.Group().add(new THREE.Mesh()));
    town.add(...houses);
    scene.add(town);
    const flat = new FlatScene();
    const look = (): number => {
      let n = 0;
      flat.look(scene, () => void (n += 1), () => undefined);
      return n;
    };
    expect(look()).toBe(3);
    for (const h of houses.slice(0, 2)) standAside(h, true);
    expect(look()).toBe(1);
    expect(flat.listings).toBe(2);
    houses[0]!.children[0]!.visible = false;
    houses[1]!.remove(houses[1]!.children[0]!);
    expect(look()).toBe(1);
    expect(flat.listings).toBe(2);
    // It is said again as it is: nothing changed. Something comes below one: it is drawn again.
    standAside(houses[0]!, true);
    expect(look()).toBe(1);
    expect(flat.listings).toBe(2);
    houses[1]!.add(new THREE.Mesh(), new THREE.Mesh());
    expect(look()).toBe(3);
    standAside(houses[0]!, false);
    houses[0]!.children[0]!.visible = true;
    expect(look()).toBe(4);
  });
});
