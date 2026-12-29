/**
 * Objects at rest: what they are asked for is what it was, any write wakes them, and a walk that skips them hands on
 * what a plain walk of the tree does, over random changes of it.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { flatSceneOf } from './flat-scene';
import { markOccludee, markOccludeeGroup, occludeeCandidates, OccludeeRegistry } from './occludees';
import { PassDrawList, type DrawnOtherwise } from './pass-draw-list';
import { atRest, mayRest, Resting, type Rider } from './resting';
import { updateSceneMatrices } from './scene-matrices';
import { TextureNeeds, type AskedTexture } from './texture-needs';

const LONG = 1e6;
const NOT_ASKED = 10;
const geometry = new THREE.BoxGeometry();
const material = new THREE.MeshBasicMaterial();

function thing(x = 0, z = 0): THREE.Mesh {
  const m = new THREE.Mesh(geometry, material);
  m.position.set(x, 0, z);
  m.matrixAutoUpdate = false;
  m.updateMatrix();
  m.updateMatrixWorld(true);
  m.matrixWorldAutoUpdate = false;
  return m;
}

const rider = (): Rider & { awake: number } => ({ awake: 0, woke() { this.awake += 1; } });

/** Numbers from 0 to 1, the same ones each run. */
function randomly(seed: number): () => number {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}

describe('an object at rest', () => {
  it('holds what it held, and is a plain object again once awake', () => {
    const m = thing(3);
    // (three's list of listeners comes with the first one.)
    const fields = (): string[] => Object.keys(m).filter((k) => !k.startsWith('tl') && k !== '_listeners').sort();
    const before = fields();
    const table = new Resting();
    const r = rider();
    table.lay(m, r);
    expect([m.visible, m.castShadow, m.material, m.geometry, m.layers.mask, m.renderOrder, m.onBeforeRender]).toEqual([true, false, material, geometry, 1, 0, THREE.Object3D.prototype.onBeforeRender]);
    expect(atRest(m)).toBe(true);
    table.look();
    expect([r.awake, table.count]).toEqual([0, 1]);
    m.castShadow = true;
    expect([m.castShadow, atRest(m), r.awake]).toEqual([true, false, 0]);
    table.look();
    expect([r.awake, table.count, m.castShadow, atRest(m)]).toEqual([1, 0, true, false]);
    expect(fields()).toEqual(before);
    for (const k of before) expect(Object.getOwnPropertyDescriptor(m, k)!.get).toBeUndefined();
    expect(Object.getOwnPropertyDescriptor(m.layers, 'mask')!.get).toBeUndefined();
  });

  it('wakes for every kind of change, and only the one that changed', () => {
    const changes: ((m: THREE.Mesh) => void)[] = [
      (m) => (m.visible = false),
      (m) => (m.material = new THREE.MeshBasicMaterial()),
      (m) => (m.geometry = new THREE.SphereGeometry()),
      (m) => (m.receiveShadow = true),
      (m) => (m.renderOrder = 2),
      (m) => (m.frustumCulled = false),
      (m) => m.layers.set(3),
      (m) => (m.layers = new THREE.Layers()),
      (m) => (m.onBeforeRender = () => undefined),
      (m) => (m.matrixWorldNeedsUpdate = true),
      (m) => (m.matrixAutoUpdate = true),
      (m) => void m.add(new THREE.Object3D()),
      (m) => void m.matrixWorld.setPosition(9, 0, 0),
      (m) => (m.matrixWorld.elements[1] = 0.5),
      (m) => ((m as THREE.Mesh & { boundingSphere?: unknown }).boundingSphere = new THREE.Sphere()),
    ];
    const table = new Resting();
    const all = changes.map((_, i) => thing(i));
    const riders = all.map((m) => {
      const r = rider();
      table.lay(m, r);
      return r;
    });
    changes.forEach((change, i) => {
      change(all[i]!);
      table.look();
      expect(riders.map((r) => r.awake)).toEqual(all.map((_, k) => (k <= i ? 1 : 0)));
    });
    expect(table.count).toBe(0);
  });

  it('is not visited by the scene\'s matrix walk, however the scene is updated, but once it asks for it', () => {
    const scene = new THREE.Scene();
    const m = thing(1);
    const other = thing(2);
    other.matrixWorldAutoUpdate = true;
    scene.add(m, other);
    const { resting } = flatSceneOf(scene);
    const look = (): void => flatSceneOf(scene).look(scene, () => undefined, () => undefined);
    look();
    resting.lay(m, rider());
    look();
    let asked = 0;
    const was = Object.getOwnPropertyDescriptor(m, 'matrixAutoUpdate')!;
    Object.defineProperty(m, 'matrixAutoUpdate', { ...was, get: () => ((asked += 1), false) });
    other.matrix.setPosition(7, 0, 0);
    updateSceneMatrices(scene);
    expect([asked, other.matrixWorld.elements[12]]).toEqual([0, 7]);
    m.matrix.setPosition(5, 0, 0);
    m.matrixWorldAutoUpdate = true;
    updateSceneMatrices(scene);
    expect(asked).toBeGreaterThan(0);
    expect(m.matrixWorld.elements[12]).toBe(5);
    look();
    expect(resting.count).toBe(0);
  });

  it('rests on when it is hidden for a render and shown again, or written with what it holds', () => {
    const m = thing();
    const table = new Resting();
    const r = rider();
    table.lay(m, r);
    m.visible = false;
    m.visible = true;
    m.material = material;
    m.layers.enable(2);
    m.layers.disable(2);
    table.look();
    expect([r.awake, atRest(m)]).toEqual([0, true]);
  });

  it('has to stay as it is for longer each time, and in the end does not rest any more', () => {
    const m = thing();
    const table = new Resting();
    const waits: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      let frames = 0;
      while (frames < 1e4 && !mayRest(m, frames)) frames += 1;
      waits.push(frames);
      if (!mayRest(m, frames)) break;
      const rest = table.lay(m, rider());
      // What drew it ended, by no change of its own: that does not count.
      rest.end();
      table.look();
      expect(atRest(m)).toBe(false);
      table.lay(m, rider());
      if (i % 2 === 0) m.castShadow = !m.castShadow;
      else m.matrixWorld.elements[12] = i;
      table.look();
      expect(atRest(m)).toBe(false);
    }
    expect(waits).toEqual([30, 120, 480, 1920, 10000]);
  });
});

describe('a walk of a scene with objects at rest', () => {
  it('leaves them at rest when many others come and go, or their order is another, and wakes those that left', () => {
    const scene = new THREE.Scene();
    for (let i = 0; i < 400; i += 1) scene.add(thing(i));
    const flat = flatSceneOf(scene);
    const seen: THREE.Object3D[] = [];
    const look = (): void => {
      seen.length = 0;
      flat.look(scene, (o) => void seen.push(o), () => undefined);
    };
    look();
    const at = scene.children.filter((_, i) => i % 2 === 0);
    for (const o of at) flat.resting.lay(o, rider());
    look();
    // More others gone at once, and in more places, than the lists are shifted for.
    scene.children = scene.children.filter((o, i) => i % 2 === 0 || i > 300);
    look();
    expect(at.every(atRest)).toBe(true);
    scene.children.reverse();
    for (let i = 0; i < 50; i += 1) scene.children.unshift(thing());
    look();
    expect(at.every(atRest)).toBe(true);
    expect(seen).toHaveLength(100);
    scene.children = scene.children.filter((o) => o !== at[7]);
    look();
    look();
    expect(at.filter((o) => !atRest(o))).toEqual([at[7]]);
    expect(seen).toHaveLength(100);
  });

  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 60);
  camera.updateMatrixWorld(true);

  /** What a plain walk finds. */
  const plainly = (scene: THREE.Scene): { seen: string[]; casts: string[] } => {
    const seen: string[] = [];
    const casts: string[] = [];
    const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    scene.traverseVisible((o) => {
      if ((o as THREE.Mesh).isMesh !== true) return;
      if (o.layers.test(camera.layers) && (!o.frustumCulled || frustum.intersectsObject(o))) seen.push(o.name);
      if (o.castShadow) casts.push(`${o.name} ${o.matrixWorld.elements[12]!.toFixed(3)}`);
    });
    return { seen: seen.sort(), casts: casts.sort() };
  };

  it('finds what a plain walk does, whatever was changed since', () => {
    const random = randomly(11);
    const scene = new THREE.Scene();
    let made = 0;
    const make = (): THREE.Mesh => {
      const m = thing((random() - 0.5) * 60, -random() * 60);
      m.castShadow = random() < 0.6;
      m.name = `m${(made += 1)}`;
      return m;
    };
    for (let i = 0; i < 60; i += 1) scene.add(make());
    const list = new PassDrawList();
    const taken: string[] = [];
    const riders = new Map<Rider, THREE.Object3D>();
    // Some of those at rest are drawn otherwise, some are not this once.
    const otherwise: DrawnOtherwise = {
      take: () => false,
      takeResting({ count, rests, marks }) {
        for (let row = 0; row < count; row += 1) {
          if (marks[row] === 0 || random() < 0.3) continue;
          taken.push(riders.get(rests[row]!.rider)!.name);
          marks[row] = 0;
        }
      },
    };
    let rested = 0;
    for (let step = 0; step < 500; step += 1) {
      for (let changes = Math.floor(random() * 4); changes > 0; changes -= 1) {
        const o = scene.children[Math.floor(random() * scene.children.length)] as THREE.Mesh;
        const what = random();
        if (what < 0.15) scene.add(make());
        else if (what < 0.3) scene.remove(o);
        else if (what < 0.38) scene.add(o);
        else if (what < 0.4) scene.children.sort(() => random() - 0.5);
        else if (what < 0.55) o.visible = random() < 0.6;
        else if (what < 0.7) {
          o.position.x += random() * 20 - 10;
          o.updateMatrix();
          o.matrixWorld.copy(o.matrix);
          for (const c of o.children) c.matrixWorld.multiplyMatrices(o.matrixWorld, c.matrix);
        } else if (what < 0.8) o.castShadow = !o.castShadow;
        else if (what < 0.85) o.layers.mask = random() < 0.5 ? 1 : 4;
        else if (what < 0.9) {
          const c = make();
          o.add(c);
          scene.updateMatrixWorld(true);
        } else if (what < 0.95) scene.children.splice(scene.children.indexOf(o), 1);
        else {
          o.visible = false;
          o.visible = true;
        }
      }
      taken.length = 0;
      if (step % 2 === 0) {
        list.collect(scene, camera, otherwise);
        const { seen, casts } = plainly(scene);
        expect([...list.inView.map((o) => o.name), ...taken].sort()).toEqual(seen);
        expect(list.casters.map((o) => `${o.name} ${o.matrixWorld.elements[12]!.toFixed(3)}`).sort()).toEqual(casts);
      } else {
        list.collectCasters(scene);
        expect(list.casters.map((o) => `${o.name} ${o.matrixWorld.elements[12]!.toFixed(3)}`).sort()).toEqual(plainly(scene).casts);
      }
      list.clear();
      const { resting } = flatSceneOf(scene);
      rested = Math.max(rested, resting.count);
      // Laid down between two looks, one below another object among them now and then.
      scene.traverse((o) => {
        if (random() > 0.2 || !mayRest(o, LONG)) return;
        const r = rider();
        riders.set(r, o);
        resting.lay(o, r);
      });
    }
    expect(rested).toBeGreaterThan(20);
  });

  /** A world of `chunks` groups placed by hand, with a mesh or two each, below a group that is not. */
  const world = (chunks: number, make: () => THREE.Mesh): THREE.Group => {
    const root = new THREE.Group();
    for (let i = 0; i < chunks; i += 1) root.add(chunk(make));
    return root;
  };
  const chunk = (make: () => THREE.Mesh): THREE.Group => {
    const g = new THREE.Group();
    g.matrixAutoUpdate = false;
    g.add(make());
    return g;
  };
  /** A mesh whose world matrix the walks work out. */
  const placed = (x: number, z: number): THREE.Mesh => {
    const m = thing(x, z);
    m.matrixWorldAutoUpdate = true;
    return m;
  };

  it('passes over the groups that hold nothing else, and looks at one again once it is hidden, moved or given something', () => {
    const scene = new THREE.Scene();
    const root = world(50, () => placed(0, -5));
    scene.add(root);
    scene.updateMatrixWorld(true);
    const flat = flatSceneOf(scene);
    let seen: THREE.Object3D[] = [];
    const look = (): number => {
      seen = [];
      flat.look(scene, (o) => void seen.push(o), () => undefined);
      return seen.length;
    };
    expect(look()).toBe(50);
    const meshes = root.children.map((g) => g.children[0] as THREE.Mesh);
    for (const m of meshes) flat.resting.lay(m, rider());
    expect(look()).toBe(0);
    updateSceneMatrices(scene);
    // Neither a group nor what is in it is touched any more.
    const asked: string[] = [];
    const chunkAsked = root.children[4]!;
    const { visible } = Object.getOwnPropertyDescriptors(chunkAsked) as unknown as Record<string, PropertyDescriptor>;
    Object.defineProperty(chunkAsked, 'visible', { configurable: true, get: () => (asked.push('visible'), true), set: visible!.set!.bind(chunkAsked) });
    const { children } = chunkAsked;
    Object.defineProperty(chunkAsked, 'children', { configurable: true, get: () => (asked.push('children'), children) });
    look();
    updateSceneMatrices(scene);
    expect(asked).toEqual([]);
    Object.defineProperty(chunkAsked, 'visible', visible!);
    Object.defineProperty(chunkAsked, 'children', { configurable: true, enumerable: true, writable: true, value: children });
    root.children[3]!.visible = false;
    expect(look()).toBe(0);
    expect(meshes.filter((m) => !atRest(m))).toEqual([meshes[3]]);
    root.children[3]!.visible = true;
    expect(look()).toBe(1);
    root.children[5]!.add(placed(1, -5));
    expect(look()).toBe(2);
    expect(atRest(meshes[5]!), 'the others there rest on').toBe(true);
    root.position.x = 3;
    updateSceneMatrices(scene);
    expect(meshes.every((m) => m.matrixWorld.elements[12] === 3)).toBe(true);
    look();
    expect(look(), 'all of them moved').toBe(51);
    expect(flat.resting.count).toBe(0);
    for (const m of meshes) flat.resting.lay(m, rider());
    expect(look()).toBe(1);
    root.remove(root.children[0]!);
    look();
    expect(atRest(meshes[0]!)).toBe(false);
    expect(flat.resting.count).toBe(49);
    scene.remove(root);
    look();
    look();
    expect(flat.resting.count).toBe(0);
    for (const g of root.children) expect(Object.getOwnPropertyDescriptor(g, 'visible')!.get).toBeUndefined();
  });

  it('finds what a plain walk does below groups too, whatever was changed since, with the matrices three has', () => {
    const random = randomly(1234);
    const scene = new THREE.Scene();
    let made = 0;
    const streams = new Map<string, AskedTexture>();
    /** What the meshes of `of` ask of their textures. */
    const asked = (of: THREE.Object3D): string[] => {
      const needs = new TextureNeeds();
      for (const t of streams.values()) Object.assign(t, { asked: NOT_ASKED, askedWeight: -1 });
      needs.begin(of);
      needs.look([{ camera, lines: 720 }], 1, 1);
      return [...streams].filter(([, t]) => t.asked !== NOT_ASKED).map(([name, t]) => `${name} ${t.asked} ${t.askedWeight.toFixed(3)}`);
    };
    const registry = new OccludeeRegistry();
    const names = (r: OccludeeRegistry): string[] => [...r.values()].map((o) => `${o.object.name} ${o.kind}`).sort();
    const make = (): THREE.Mesh => {
      const m = placed((random() - 0.5) * 60, -random() * 60);
      m.castShadow = random() < 0.7;
      m.name = `m${(made += 1)}`;
      if (random() < 0.5) m.layers.mask = 1 << 31;
      const stream = { layout: { width: 1024, height: 1024 }, levels: { length: 11 }, asked: NOT_ASKED, askedWeight: -1, lastSeen: 0 };
      if (random() < 0.8) m.material = new THREE.MeshBasicMaterial({ map: Object.assign(new THREE.Texture(), { isStreamedTexture: true, stream }), transparent: random() < 0.2 });
      if (random() < 0.7) markOccludee(m, 'single');
      streams.set(m.name, stream);
      return m;
    };
    const roots = [12, 6, 1].map((n) => world(n, make));
    // One level more, somewhere.
    roots[1]!.children[0]!.add(chunk(make));
    markOccludeeGroup(roots[0]!);
    markOccludeeGroup(roots[1]!);
    scene.add(...roots, make(), make());
    // Children of the scene that belong to something outside of it, alone and with something below them (a model's levels do).
    const elsewhere = new THREE.Group();
    const guest = (o: THREE.Object3D): void => {
      elsewhere.add(o);
      scene.children.push(o);
    };
    for (let i = 0; i < 6; i += 1) guest(make());
    guest(chunk(make));
    const list = new PassDrawList();
    let rested = 0;
    let closed = 0;
    let guests = 0;
    let most = 0;
    const pick = <T>(of: readonly T[]): T => of[Math.floor(random() * of.length)]!;
    for (let step = 0; step < 1200; step += 1) {
      // Some of the time nothing happens, so that what is still becomes passed over.
      for (let changes = step % 40 < 20 ? 0 : Math.floor(random() * 3); changes > 0; changes -= 1) {
        const root = pick(roots);
        const g = pick(root.children) as THREE.Group | undefined;
        const m = g?.children.find((c) => (c as THREE.Mesh).isMesh === true) as THREE.Mesh | undefined;
        if (random() < 0.05) {
          const o = pick(elsewhere.children);
          if (!scene.children.includes(o)) scene.children.push(o);
          else if (random() < 0.5) scene.children.splice(scene.children.indexOf(o), 1);
          else o.visible = !o.visible;
        }
        const what = random();
        if (what < 0.1) root.add(chunk(make));
        else if (g === undefined) continue;
        else if (what < 0.2) root.remove(g);
        else if (what < 0.35) g.visible = random() < 0.6;
        else if (what < 0.4) root.visible = random() < 0.7;
        else if (what < 0.45) {
          if (scene.children.includes(root)) scene.remove(root);
          else scene.add(root);
        } else if (what < 0.5) root.position.x += random() - 0.5;
        else if (what < 0.6) {
          g.position.x += random() * 8 - 4;
          g.updateMatrix();
          g.matrixWorldNeedsUpdate = true;
        } else if (what < 0.65) g.add(make());
        else if (what < 0.7) pick(roots).add(g);
        else if (m === undefined) continue;
        else if (what < 0.78) g.remove(m);
        else if (what < 0.84) (pick(pick(roots).children) ?? scene).add(m);
        else if (what < 0.9) m.castShadow = !m.castShadow;
        else if (what < 0.95) {
          m.position.x += random() * 8 - 4;
          m.updateMatrix();
          m.matrixWorldNeedsUpdate = true;
        } else m.layers.mask = random() < 0.5 ? 1 : 1 << 31;
      }
      updateSceneMatrices(scene);
      list.collect(scene, camera);
      const { seen, casts } = plainly(scene);
      expect([...list.inView, ...list.transparent].map((o) => o.name).sort(), `step ${step}`).toEqual(seen);
      expect(list.casters.map((o) => `${o.name} ${o.matrixWorld.elements[12]!.toFixed(3)}`).sort(), `step ${step}`).toEqual(casts);
      list.clear();
      scene.traverse((o) => {
        const at = new THREE.Matrix4();
        if (o.parent !== null) at.multiplyMatrices(o.parent.matrixWorld, o.matrix);
        expect(o.matrixWorld.elements.every((e, i) => Math.abs(e - at.elements[i]!) < 1e-9), `${o.name} step ${step}`).toBe(true);
        if (Object.getOwnPropertyDescriptor(o, 'visible')?.get !== undefined && (o as THREE.Group).isGroup) closed += 1;
      });
      const flat = flatSceneOf(scene);
      const { resting } = flat;
      // (Who reads those at rest from their table: against the same scene with none.)
      const plain = scene.clone();
      registry.syncResting(occludeeCandidates(scene.children, [], flat), resting);
      const all = new OccludeeRegistry();
      all.sync(occludeeCandidates(plain.children, []));
      expect(names(registry), `step ${step}`).toEqual(names(all));
      const asks = asked(plain);
      expect(asked(scene), `step ${step}`).toEqual(asks);
      most = Math.max(most, asks.length);
      rested = Math.max(rested, resting.count);
      guests += elsewhere.children.filter((o) => atRest(o) && scene.children.includes(o)).length;
      scene.traverse((o) => {
        if (random() < 0.3 && mayRest(o, LONG)) resting.lay(o, rider());
      });
    }
    expect(rested).toBeGreaterThan(20);
    expect(guests, 'those of elsewhere rest too').toBeGreaterThan(100);
    expect(closed).toBeGreaterThan(1000);
    expect(most).toBeGreaterThan(5);
  });

  it('lays to rest what the view does not draw once it stood for long, and wakes it when the view is to draw it', () => {
    const scene = new THREE.Scene();
    const root = world(3, () => {
      const m = placed(0, -5);
      m.castShadow = true;
      m.layers.mask = 1 << 31;
      return m;
    });
    scene.add(root);
    scene.updateMatrixWorld(true);
    const meshes = root.children.map((g) => g.children[0] as THREE.Mesh);
    const list = new PassDrawList();
    const frame = (): void => {
      list.collect(scene, camera);
      list.clear();
    };
    for (let i = 0; i < 20; i += 1) frame();
    expect(meshes.some(atRest)).toBe(false);
    for (let i = 0; i < 20; i += 1) frame();
    expect(meshes.every(atRest)).toBe(true);
    meshes[1]!.layers.mask = 1;
    list.collect(scene, camera);
    expect(list.inView).toEqual([meshes[1]]);
    expect(list.casters).toHaveLength(3);
    list.clear();
  });

  it('lays to rest what is out of view or seen through; what comes into view is awake in the next frame, and what is given other bounds', () => {
    const scene = new THREE.Scene();
    const glass = placed(0, -5);
    glass.material = new THREE.MeshBasicMaterial({ transparent: true });
    const seen = placed(1, -5);
    const behind = placed(0, 40);
    const written = placed(0, 45);
    written.geometry = new THREE.BoxGeometry();
    (written.geometry.getAttribute('position') as THREE.BufferAttribute).setUsage(THREE.DynamicDrawUsage);
    scene.add(glass, seen, behind, written);
    scene.updateMatrixWorld(true);
    const list = new PassDrawList();
    const frame = (): THREE.Object3D[] => {
      list.collect(scene, camera);
      const drawn = [...list.inView, ...list.transparent];
      list.clear();
      return drawn;
    };
    for (let i = 0; i < 40; i += 1) frame();
    expect([glass, seen, behind, written].map(atRest)).toEqual([true, false, true, false]);
    expect(frame()).toEqual([seen, glass]);
    // The eye turns round.
    camera.rotation.y = Math.PI;
    camera.updateMatrixWorld();
    expect(new Set(frame())).toEqual(new Set([behind, written]));
    frame();
    expect([glass, seen, behind].map(atRest)).toEqual([true, false, false]);
    camera.rotation.y = 0;
    camera.updateMatrixWorld();
    glass.geometry = geometry.clone();
    glass.geometry.computeBoundingSphere();
    for (let i = 0; i < 150; i += 1) frame();
    expect(atRest(glass)).toBe(true);
    glass.geometry.boundingSphere!.center.set(500, 0, 0);
    frame();
    expect(frame()).toEqual([seen]);
  });
});
