/**
 * Placed models dissolving from one level of detail to another: what is drawn meanwhile, for how long, where it stands
 * and what it covers, and where levels swap at once.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { LevelFades, LEVEL_FADE_NEARER, modelFadeFromUrl, MOST_LEVEL_FADES } from './level-fades';
import { LOD_CULL_LEVEL_KEY } from './lod-switch';
import { fadeWarmDraw, PartFades } from './part-fades';
import { RenderGraph } from './render-graph';

const NAMES = ['fine', 'coarse'] as const;

/** `n` models at x = 0 with a fine level, a coarse one from 20 m and nothing past 60 m; the eye on the z axis. */
function setup(n = 1, fades = true, every = false) {
  const scene = new THREE.Scene();
  const graph = new RenderGraph(scene, () => false);
  const copies = new PartFades();
  copies.attachTo(scene);
  let now = 5;
  const levels: Parameters<RenderGraph['setFader']>[1] = fades ? new LevelFades(copies, () => now, undefined, every) : null;
  graph.setFader(copies, levels);
  const materials = NAMES.map((name) => new THREE.MeshStandardMaterial({ name }));
  const meshes = Array.from({ length: n }, (_, i) => {
    const lod = new THREE.LOD();
    const levels = NAMES.map((name, l) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), materials[l]);
      m.name = name;
      m.castShadow = true;
      lod.addLevel(m, l * 20);
      return m;
    });
    const nothing = new THREE.Object3D();
    nothing.userData[LOD_CULL_LEVEL_KEY] = true;
    lod.addLevel(nothing, 60);
    graph.addEntity(`m${i}`, null);
    graph.nodeFor(`m${i}`)!.add(lod);
    return levels;
  });
  graph.update();
  const camera = new THREE.PerspectiveCamera();
  let z = 0;
  const go = (to: number, dt: number): boolean => {
    // (Walked: no step is a cut.)
    now += dt;
    while (Math.abs(to - z) > 5) step((z += 5 * Math.sign(to - z)));
    return step((z = to));
  };
  const step = (at: number): boolean => {
    camera.position.set(0, 0, at);
    camera.updateMatrixWorld(true);
    graph.update();
    graph.updateLods(camera);
    return graph.fadeLevels(camera);
  };
  camera.position.z = z = 10;
  step(10);
  const [fine, coarse] = meshes[0]!;
  const copyOf = (name: string): THREE.Mesh | undefined => copies.group.children.find((c) => c.name === `${name} (fade)`) as THREE.Mesh | undefined;
  return { scene, graph, levels, copies, camera, step, go, meshes, fine: fine!, coarse: coarse!, copyOf, wait: (dt: number) => void (now += dt), listed: () => NAMES.filter((_, l) => scene.children.includes(meshes[0]![l]!)) };
}

const FADE_S = new LevelFades(new PartFades()).fadeS;

describe('placed models between two levels', () => {
  it('draws the new level whole at once and the old one over it, dithered away over the fade, then not at all', () => {
    const b = setup();
    expect([b.listed(), b.copies.drawn]).toEqual([['fine'], 0]);
    expect(b.go(21, 0)).toBe(true);
    expect([b.listed(), b.copies.fadeOf(b.fine)]).toEqual([['coarse'], 0]);
    expect(b.copyOf('fine')!.castShadow).toBe(false);
    b.go(21, FADE_S / 2);
    expect(b.copies.fadeOf(b.fine)).toBeCloseTo(0.5, 6);
    expect(b.go(21, FADE_S)).toBe(false);
    expect([b.listed(), b.copies.drawn, b.copies.group.parent]).toEqual([['coarse'], 0, null]);
    // Coming nearer again, the coarse one gives way in the same way.
    b.go(15, 0);
    expect([b.listed(), b.copies.fadeOf(b.coarse)]).toEqual([['fine'], 0]);
  });

  it('keeps what leaves over the same pixels, a little in front of where it stood', () => {
    const b = setup();
    b.go(21, 0);
    const copy = b.copyOf('fine')!;
    const at = (m: THREE.Mesh, p: THREE.Vector3): THREE.Vector3 => p.clone().applyMatrix4(m.matrixWorld);
    for (const p of [new THREE.Vector3(1, 1, 1), new THREE.Vector3(-1, 1, -1), new THREE.Vector3(1, -1, 0)]) {
      const [was, is] = [at(b.fine, p), at(copy, p)];
      const nearer = was.distanceTo(b.camera.position) - is.distanceTo(b.camera.position);
      expect(nearer).toBeGreaterThan(0.04);
      expect(nearer).toBeLessThanOrEqual(LEVEL_FADE_NEARER.most);
      const [a, c] = [was.project(b.camera), is.project(b.camera)];
      expect(Math.hypot(a.x - c.x, a.y - c.y)).toBeLessThan(1e-6);
    }
  });

  it('dithers a model in where nothing of it was drawn, and out where nothing takes its place', () => {
    const b = setup();
    b.go(50, 0);
    b.go(50, 1);
    b.go(61, 1);
    expect([b.listed(), b.copies.fadeOf(b.coarse)]).toEqual([[], 0]);
    b.go(61, FADE_S * 1.1);
    expect(b.copies.drawn).toBe(0);
    b.go(53, 1);
    expect([b.listed(), b.copies.fadeOf(b.coarse)]).toEqual([[], 1]);
    b.go(53, FADE_S / 4);
    expect(b.copies.fadeOf(b.coarse)).toBeCloseTo(0.75, 6);
    b.go(53, FADE_S);
    expect([b.listed(), b.copies.drawn]).toEqual([['coarse'], 0]);
  });

  it('lets go at once of what turns back, is hidden or removed', () => {
    const back = setup();
    back.go(21, 0);
    back.go(15, 0.05);
    expect([back.listed(), back.copies.fadeOf(back.fine), back.copies.fadeOf(back.coarse)]).toEqual([['fine'], undefined, 0]);
    const hidden = setup();
    hidden.go(21, 0);
    hidden.graph.setHidden(new Set(['m0']));
    expect([hidden.listed(), hidden.copies.drawn]).toEqual([[], 0]);
    const gone = setup();
    gone.go(21, 0);
    gone.graph.removeEntity('m0');
    expect([gone.copies.drawn, gone.copies.variantCount, gone.levels!.size]).toEqual([0, 0, 0]);
  });

  it('swaps at once after a cut, past the most that fade together, and when it is off', () => {
    const cut = setup();
    cut.step(40);
    expect([cut.listed(), cut.copies.drawn]).toEqual([['coarse'], 0]);
    const many = setup(MOST_LEVEL_FADES + 9);
    many.go(21, 0);
    expect(many.copies.drawn).toBe(MOST_LEVEL_FADES);
    const off = setup(1, false);
    expect(off.go(21, 0)).toBe(false);
    expect([off.listed(), off.copies.drawn]).toEqual([['coarse'], 0]);
    expect([modelFadeFromUrl('?modelFade=off'), modelFadeFromUrl('')]).toEqual([false, true]);
  });

  it('asks for the programs of the levels drawn without a level left, where every shader is wanted', () => {
    const b = setup(2, true, true);
    const asked: string[] = [];
    b.copies.buildWith((copy, done) => (asked.push(copy.name), done(true)));
    b.go(10, 1);
    b.go(10, 1);
    expect([asked, b.copies.drawn]).toEqual([['fine (fade)'], 0]);
    b.go(21, 1);
    b.go(21, 1);
    expect(asked).toEqual(['fine (fade)', 'coarse (fade)']);
    const usual = setup(2);
    usual.copies.buildWith((copy) => void asked.push(copy.name));
    usual.go(10, 1);
    expect(asked.length).toBe(2);
  });

  it('swaps at once until the program the fade draws with is there, asked for once a material', () => {
    const b = setup(3);
    const asked: { copy: THREE.Mesh; done: (there: boolean) => void }[] = [];
    b.copies.buildWith((copy, done) => void asked.push({ copy, done }));
    b.go(21, 0);
    expect([b.copies.drawn, asked.length]).toEqual([0, 1]);
    const warm = fadeWarmDraw(asked[0]!.copy, asked[0]!.done);
    expect([warm.background, warm.objects!()]).toEqual([true, [asked[0]!.copy]]);
    warm.release(true);
    b.go(15, 1);
    // (The coarse level's is another material's.)
    expect([b.copies.drawn, asked.length]).toEqual([0, 2]);
    b.go(21, 1);
    expect([b.copies.drawn, asked.length]).toEqual([3, 2]);
  });
});
