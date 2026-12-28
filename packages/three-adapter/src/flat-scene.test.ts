/**
 * The scene's flat lists against a plain walk of the same tree, over random changes of it: what is hidden, added,
 * taken away, exchanged and ordered between looks.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { FlatScene } from './flat-scene';

/** What a walk hands on: the draws, and what goes with all below it. */
function walked(scene: THREE.Object3D): { draws: string[]; wholes: string[] } {
  const draws: string[] = [];
  const wholes: string[] = [];
  const visit = (o: THREE.Object3D): void => {
    if (!o.visible) return;
    if ((o as THREE.Light).isLight || (o as THREE.LOD).isLOD || ((o as THREE.Group).isGroup && o.renderOrder !== 0)) {
      wholes.push(o.name);
      return;
    }
    if ((o as THREE.Mesh).isMesh || (o as THREE.Sprite).isSprite) draws.push(o.name);
    for (const c of o.children) visit(c);
  };
  for (const c of scene.children) visit(c);
  return { draws: draws.sort(), wholes: wholes.sort() };
}

function looked(flat: FlatScene, scene: THREE.Object3D): { draws: string[]; wholes: string[] } {
  const draws: string[] = [];
  const wholes: string[] = [];
  flat.look(scene, (o) => void draws.push(o.name), (o) => void wholes.push(o.name));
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
      return o;
    };
    const all: THREE.Object3D[] = [];
    const any = (): THREE.Object3D => all[Math.floor(random() * all.length)]!;
    const flat = new FlatScene();
    for (let step = 0; step < 600; step += 1) {
      for (let changes = Math.floor(random() * 4); changes >= 0; changes -= 1) {
        const what = random();
        if (what < 0.45 || all.length < 8) {
          const o = make();
          (all.length === 0 || random() < 0.4 ? scene : any()).add(o);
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
            all.push(other);
          }
        } else if (what < 0.8) any().visible = random() < 0.6;
        else if (what < 0.9) any().renderOrder = random() < 0.5 ? 0 : 2;
        else {
          // The last child comes to another's place, without a word to either (as the render graph takes one out).
          const { children } = random() < 0.5 ? scene : any();
          if (children.length > 1) children.unshift(children.pop()!);
        }
      }
      expect(looked(flat, scene), `step ${step}`).toEqual(walked(scene));
    }
    expect(walked(scene).draws.length).toBeGreaterThan(20);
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
});
