/**
 * Draws that rest, without a renderer: what of them is looked at in a frame, what wakes them, and that a scene whose
 * children come and go in any order still has each of them either passed by or looked at.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { FlatScene } from './flat-scene';
import { GEOMETRY_FRAMES, RestingChildren, RestingDraws, type Restable, type RestingPack } from './resting-draws';
import { staticDrawsFrame } from './material-looks';
import { geometryLookOf, geometryStamp, type GeometryLook } from './static-draws';
import { takeOut } from './take-out';

type Draw = Restable<RestingPack, GeometryLook>;

const RENDERER = {};

function triangle(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
  g.setIndex([0, 1, 2]);
  return g;
}

/** Meshes in a scene, those of which `rest` was told rest there (`late`: in the recordings of another pass); `frame` is what a picture does with them. */
function town(meshes: readonly THREE.Mesh[]): { scene: THREE.Scene; children: RestingChildren; rests: RestingDraws<RestingPack, GeometryLook, Draw>; late: RestingDraws<RestingPack, GeometryLook, Draw>; woken: string[]; rest(m: THREE.Mesh, late?: boolean): void; frame(drawn?: () => void): { looked: string[]; asked: number } } {
  const scene = new THREE.Scene();
  scene.add(...meshes);
  const flat = new FlatScene();
  const woken: string[] = [];
  const pack: RestingPack = { resting: 0, restingIndices: 0 };
  const children = new RestingChildren();
  const pass = (): RestingDraws<RestingPack, GeometryLook, Draw> => new RestingDraws<RestingPack, GeometryLook, Draw>(children, (m) => void woken.push(m.object.name), () => undefined, () => true);
  const rests = pass();
  const late = pass();
  const due = new Map<THREE.Object3D, typeof rests>();
  return {
    scene, children, rests, late, woken,
    rest: (m, later = false) => void due.set(m, later ? late : rests),
    frame(drawn = () => undefined) {
      staticDrawsFrame(RENDERER);
      for (const r of [rests, late]) r.begin(() => true);
      const looked: string[] = [];
      flat.look(scene, (o) => {
        looked.push(o.name);
        for (const r of [rests, late]) r.stirred(o);
        const to = due.get(o);
        due.delete(o);
        to?.offer({ object: o, sphere: new Float64Array(4), pack, k: { buffers: geometryLookOf((o as THREE.Mesh).geometry) }, count: 3, by: 0, shown: true, rest: -1, others: false });
      }, () => undefined, children);
      for (const r of [rests, late]) r.settle();
      drawn();
      let asked = 0;
      rests.lookAtGeometries((look) => {
        asked += 1;
        return geometryStamp(look, RENDERER, 0);
      });
      return { looked, asked };
    },
  };
}

function wall(name: string, geometry = triangle()): THREE.Mesh {
  const m = new THREE.Mesh(geometry);
  m.name = name;
  m.matrixAutoUpdate = m.matrixWorldAutoUpdate = false;
  return m;
}

describe('the geometries of draws that rest', () => {
  it('are looked at when they tell of something, and a few of them besides', () => {
    const walls = Array.from({ length: 3 * GEOMETRY_FRAMES }, (_, i) => wall(`${i}`));
    const { rests, woken, rest, frame } = town(walls);
    for (const w of walls) rest(w);
    frame();
    frame();
    expect(rests.size).toBe(walls.length);
    for (let i = 0; i < 5; i += 1) expect(frame()).toEqual({ looked: [], asked: 3 });
    // Written, drawn in part, given another index: each is awake after the frame that finds it so, and nobody else.
    walls[57]!.geometry.getAttribute('position').needsUpdate = true;
    walls[58]!.geometry.setDrawRange(0, 0);
    walls[59]!.geometry.setIndex([0, 2, 1]);
    frame();
    expect(woken.sort()).toEqual(['57', '58', '59']);
    expect(frame().looked.sort()).toEqual(['57', '58', '59']);
    // The same part again is no other one.
    walls[60]!.geometry.setDrawRange(0, Infinity);
    frame();
    expect(woken).toHaveLength(3);
  });

  it('are found changed in their turn when nothing told of it', () => {
    const walls = Array.from({ length: 200 }, (_, i) => wall(`${i}`));
    const { woken, rest, frame } = town(walls);
    for (const w of walls) rest(w);
    frame();
    (walls[150]!.geometry.getAttribute('position') as THREE.BufferAttribute).version += 1;
    walls[60]!.geometry.drawRange.count = 0;
    for (let i = 0; i < GEOMETRY_FRAMES; i += 1) frame();
    expect(woken.sort()).toEqual(['150', '60']);
  });

  it('wake all that share one, and none that do not rest any more are asked for', () => {
    const shared = triangle();
    const walls = [wall('a', shared), wall('b', shared), wall('c')];
    const { woken, rest, frame, rests } = town(walls);
    for (const w of walls) rest(w);
    frame();
    frame();
    shared.getAttribute('position').needsUpdate = true;
    frame();
    expect(woken.sort()).toEqual(['a', 'b']);
    expect(rests.size).toBe(1);
    shared.getAttribute('position').needsUpdate = true;
    expect(frame().asked).toBeLessThan(2);
  });

  it('are seen in the next frame when they are written after another looked at them', () => {
    const w = wall('a');
    const { woken, rest, frame } = town([w]);
    rest(w);
    frame();
    frame();
    const look = geometryLookOf(w.geometry);
    frame(() => {
      geometryStamp(look, RENDERER, 0);
      w.geometry.getAttribute('position').needsUpdate = true;
    });
    expect(woken).toEqual([]);
    frame();
    expect(woken).toEqual(['a']);
  });
});

describe('the children of a scene of which some rest', () => {
  it('are passed by where those before them went, came or changed places, and none is woken for it', () => {
    const walls = Array.from({ length: 12 }, (_, i) => wall(`${i}`));
    const { scene, rests, woken, rest, frame } = town(walls);
    for (const w of walls) if (Number(w.name) % 3 !== 0) rest(w);
    expect(frame().looked).toHaveLength(12);
    const awake = ['0', '3', '6', '9'];
    expect(frame().looked).toEqual(awake);
    scene.remove(walls[3]!);
    expect(frame().looked).toEqual(['0', '6', '9']);
    expect(frame().looked).toEqual(['0', '6', '9']);
    scene.add(walls[3]!);
    expect(frame().looked).toEqual(['0', '6', '9', '3']);
    // Two that rest go, one of them for good.
    scene.remove(walls[1]!, walls[5]!);
    frame();
    expect(woken.sort()).toEqual(['1', '5']);
    scene.add(walls[5]!);
    expect(frame().looked).toEqual(['0', '6', '9', '3', '5']);
    expect(rests.size).toBe(6);
    // One that rests is the last, and comes where one that does not went.
    scene.children.push(...scene.children.splice(scene.children.indexOf(walls[7]!), 1));
    frame();
    takeOut(walls[6]!);
    expect(scene.children.indexOf(walls[7]!)).toBeLessThan(scene.children.length - 1);
    expect(frame().looked).toEqual(['0', '9', '3', '5']);
    expect(rests.size).toBe(6);
  });

  it('are each passed by or looked at, whatever became of them', () => {
    let seed = 7;
    const random = (n: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return (seed >> 8) % n;
    };
    const walls = Array.from({ length: 60 }, (_, i) => Object.assign(wall(`${i}`), { castShadow: i % 2 === 0 }));
    const { scene, children, rests, late, rest, frame } = town(walls);
    for (let step = 0; step < 400; step += 1) {
      const some = walls[random(walls.length)]!;
      const what = random(5);
      if (what === 0) scene.remove(some);
      else if (what === 1) scene.add(some);
      else if (what === 2) {
        const [a, b] = [random(scene.children.length), random(scene.children.length)];
        [scene.children[a], scene.children[b]] = [scene.children[b]!, scene.children[a]!];
      } else if (some.parent === scene) rest(some, random(2) === 0);
      const { looked } = frame();
      const passed = scene.children.filter((o, i) => children.passed[i] === o).map((o) => o.name);
      // (One looked at in this frame may rest from now on.)
      expect(new Set([...looked, ...passed]), `step ${step}`).toEqual(new Set(scene.children.map((o) => o.name)));
      expect(looked.length).toBe(new Set(looked).size);
      expect(rests.size + late.size).toBe(passed.length);
      const casters: THREE.Object3D[] = [];
      children.castersTo(casters);
      expect(new Set(casters.map((o) => o.name))).toEqual(new Set(passed.filter((name) => Number(name) % 2 === 0)));
      expect(casters).toHaveLength(new Set(casters).size);
    }
    expect(rests.size).toBeGreaterThan(5);
    expect(late.size).toBeGreaterThan(5);
  });
});
