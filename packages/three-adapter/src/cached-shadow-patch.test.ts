/**
 * The sun's static map drawn again only where something in it changed: which places those are and when, against a map
 * drawn whole texel by texel on the CPU, and the real cached shadow node in the adapter's frame order through a
 * renderer that culls as three does and records what is drawn. Counts and places, never time: the clock is the test's.
 */
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { CachedShadowNode, type ShadowParams } from './cached-shadow';
import { StaticPatcher, type PatchedMap, type StaticPatchPlan } from './cached-shadow-patch';
import { snapToLightGrid } from './cached-shadow-schedule';
import type { TexelRect } from './cached-shadow-shift';
import { LOD_OWNER_KEY } from './lod-switch';
import { STATIC_CASTER_KEY, StaticShadowRevision, type StaticChangeSource } from './shadow-casters';
import { rasterizeBoxes, recordingRenderer, shadowInside } from './shadow-renderer-fixture';

const SUN = new THREE.Vector3(0.3, -1, 0.2).normalize();
const EVERYWHERE = (): boolean => true;

/** A static map of 128 texels over 64 m (half a metre each), and its camera. */
function map(): PatchedMap & { readonly camera: THREE.OrthographicCamera } {
  const camera = new THREE.OrthographicCamera(-32, 32, 32, -32, 1, 90);
  camera.position.copy(SUN).multiplyScalar(-40);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  return { size: 128, halfExtent: 32, near: 1, far: 90, viewMatrixInverse: camera.matrixWorldInverse, camera };
}

/** A static box of a metre at (x, z). */
function thing(name: string, x: number, z: number, y = 0): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
  m.name = name;
  m.position.set(x, y, z);
  m.castShadow = true;
  m.userData[STATIC_CASTER_KEY] = true;
  m.updateMatrixWorld();
  return m;
}

/** The places of a static map to draw, asked of a patcher whose clock the test sets. */
function patching() {
  let now = 0;
  const revision = new StaticShadowRevision(() => now);
  const patcher = new StaticPatcher(revision);
  const at = map();
  const ground = new THREE.Vector3();
  /** Where the eye is: over the middle of the map. */
  const eye = new THREE.Vector3();
  return {
    revision,
    patcher,
    at,
    /** Something changed in the metre round (x, z). */
    change: (x: number, z: number, size = 1): void => {
      const box = new THREE.Box3().setFromCenterAndSize(ground.set(x, 0, z), new THREE.Vector3(size, size, size));
      revision.changedWithin(x, 0, z, (size * Math.sqrt(3)) / 2, 'voxel node', box);
    },
    /** What stands at (x, z) is drawn in another level of detail. */
    level: (x: number, z: number): void => revision.levelled(thing('chair', x, z)),
    wait: (ms: number): void => void (now += ms),
    next: (from = new Set<StaticChangeSource>()): StaticPatchPlan | 'whole' | null => patcher.next(at, EVERYWHERE, eye, from),
    /** The texel (x, z) on the ground falls in. */
    texel: (x: number, z: number): { x: number; y: number } => {
      const p = new THREE.Vector3(x, 0, z).applyMatrix4(at.viewMatrixInverse);
      return { x: Math.floor((p.x + 32) * 2), y: Math.floor((32 - p.y) * 2) };
    },
  };
}

const covers = (r: TexelRect, t: { x: number; y: number }): boolean => t.x >= r.x && t.x < r.x + r.width && t.y >= r.y && t.y < r.y + r.height;
const rectsOf = (plan: StaticPatchPlan | 'whole' | null): readonly TexelRect[] => {
  if (plan === null || plan === 'whole') throw new Error(`no places: ${plan}`);
  return plan.rects;
};

describe('the places of the static map to draw again', () => {
  it('hold what a map drawn whole holds, texel for texel, with only what meets them drawn', () => {
    const { at, revision, wait, next } = patching();
    let seed = 7;
    const random = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const some = (): THREE.Box3 => {
      const half = new THREE.Vector3(0.3 + random() * 3, 0.3 + random() * 4, 0.3 + random() * 3);
      const c = new THREE.Vector3((random() - 0.5) * 70, half.y, (random() - 0.5) * 70);
      return new THREE.Box3(c.clone().sub(half), c.clone().add(half));
    };
    const stands = Array.from({ length: 90 }, some);
    const drawn = rasterizeBoxes(stands, at.camera, at.size);
    let rounds = 0;
    for (let i = 0; i < 12; i += 1) {
      // One goes and another comes, wherever they stand.
      const gone = stands.splice(Math.floor(random() * stands.length), 1)[0]!;
      const comes = some();
      stands.push(comes);
      for (const b of [gone, comes]) {
        const s = b.getBoundingSphere(new THREE.Sphere());
        revision.changedWithin(s.center.x, s.center.y, s.center.z, s.radius, 'mesh', i % 2 === 0 ? b : undefined);
      }
      wait(1000);
      const plan = next();
      if (plan === 'whole') throw new Error('two boxes are no whole map');
      // (Both may stand beside the map.)
      for (const [k, r] of (plan?.rects ?? []).entries()) {
        for (let y = r.y; y < r.y + r.height; y += 1) drawn.fill(1, y * at.size + r.x, y * at.size + r.x + r.width);
        const meets = stands.filter((b) => plan!.boxMeets(b, k));
        expect(meets.length).toBeLessThan(stands.length);
        rasterizeBoxes(meets, at.camera, at.size, r, drawn);
        rounds += 1;
      }
      expect(drawn).toEqual(rasterizeBoxes(stands, at.camera, at.size));
    }
    expect(rounds).toBeGreaterThan(10);
  });

  it('are one where changes lie close, else each its own; what lies beside the map is none', () => {
    const { change, next, texel, wait } = patching();
    change(0, 0);
    change(2, 1);
    change(20, -15);
    const from = new Set<StaticChangeSource>();
    const rects = rectsOf(next(from));
    expect(rects).toHaveLength(2);
    expect(covers(rects[0]!, texel(0, 0)) && covers(rects[0]!, texel(2, 1))).toBe(true);
    expect(covers(rects[1]!, texel(20, -15))).toBe(true);
    for (const r of rects) expect(r.width * r.height).toBeLessThan(200);
    expect([...from]).toEqual(['voxel node']);
    change(200, 0);
    wait(1000);
    expect(next()).toBeNull();
    // Nothing is kept of any of them.
    wait(1000);
    expect(next()).toBeNull();
  });

  it('are a few at once and rest in between: what is left over or came meanwhile is drawn next', () => {
    const { change, next, texel, wait } = patching();
    const where = [[-18, -18], [18, 18], [-18, 18], [18, -18], [0, 0]] as const;
    for (const [x, z] of where) change(x, z);
    const first = rectsOf(next());
    expect(first.length).toBeLessThan(where.length);
    wait(10);
    change(1, 0);
    expect(next()).toBeNull();
    wait(200);
    const second = rectsOf(next());
    for (const [x, z] of [...where, [1, 0] as const]) expect([...first, ...second].some((r) => covers(r, texel(x, z)))).toBe(true);
    wait(200);
    expect(next()).toBeNull();
  });

  it('take another level of detail along with a change over it, and by itself only near the eye, a good while later and one place at a time', () => {
    const { change, level, next, revision, texel, wait } = patching();
    level(-9, 0);
    level(-8, 1);
    level(9, 0);
    // Too far off to be seen: it stays as it is.
    level(26, 0);
    level(-15, 15);
    wait(900);
    expect(next()).toBeNull();
    wait(1200);
    level(-9.5, 0);
    const first = rectsOf(next());
    expect(first).toHaveLength(1);
    // Those beside it go along, the one that came just now too.
    for (const [x, z] of [[-9, 0], [-8, 1], [-9.5, 0]] as const) expect(covers(first[0]!, texel(x, z))).toBe(true);
    wait(200);
    expect(next()).toBeNull();
    wait(1000);
    const second = rectsOf(next());
    expect(second).toHaveLength(1);
    expect(covers(second[0]!, texel(9, 0))).toBe(true);
    wait(5000);
    expect(next()).toBeNull();
    // A wall changes over the ones that are left.
    const left = (): number => {
      let n = 0;
      revision.takeKept(EVERYWHERE, () => ((n += 1), false));
      return n;
    };
    expect(left()).toBe(2);
    change(25, 0, 8);
    expect(rectsOf(next())).toHaveLength(1);
    expect(left()).toBe(1);
  });

  it('are all of the map where the changes are much of it, or more than it gets through', () => {
    const wide = patching();
    wide.change(0, 0, 50);
    expect(wide.next()).toBe('whole');
    const many = patching();
    for (let x = -28; x <= 28; x += 8) for (let z = -28; z <= 28; z += 8) many.change(x, z);
    expect(many.next()).toBe('whole');
  });

  it('leave what the map lacks to be added a few times a second, and with any place that is drawn', () => {
    const { patcher, wait } = patching();
    expect([patcher.adds(false), patcher.adds(false)]).toEqual([true, false]);
    wait(100);
    expect([patcher.adds(true), patcher.adds(false)]).toEqual([true, false]);
    wait(300);
    expect(patcher.adds(false)).toBe(true);
  });
});

const PARAMS: ShadowParams = { mapSize: 256, halfExtent: 16, near: 1, far: 100, distance: 40, bias: 0, normalBias: 0, turnDegrees: 0.25 };
const TEXEL = (2 * PARAMS.halfExtent) / PARAMS.mapSize;

const box = (name: string, x: number, z: number): THREE.Mesh => thing(name, x, z, 0.5);

/** The key light's maps over `casters`, seen from above, a frame at a time. */
function stage(casters: THREE.Mesh[]) {
  const { renderer, renders } = recordingRenderer();
  const scene = new THREE.Scene();
  scene.add(...casters);
  let now = 0;
  const revision = new StaticShadowRevision(() => now);
  const node = new CachedShadowNode(new THREE.DirectionalLight(), revision, PARAMS);
  const builder = { renderer, camera: { coordinateSystem: THREE.WebGPUCoordinateSystem }, createRenderTarget: (w: number, h: number) => new THREE.RenderTarget(w, h) };
  const inside = shadowInside<{ dynamicNode: { shadowMap: THREE.RenderTarget; ensureTarget(b: unknown): void }; staticNode: { shadowMap: THREE.RenderTarget; drawn: number; drawnWith: { has(o: THREE.Object3D): boolean } } }>(node);
  node.setup(builder);
  inside.dynamicNode.ensureTarget(builder);
  const camera = new THREE.PerspectiveCamera(90, 1, 0.1, 200);
  let frameId = 0;
  /** A frame with the view over (x, z): what is drawn into the static map (a place of it, or all: null) and into the moving one. */
  const frame = (x = 0, z = 0) => {
    renders.length = 0;
    camera.position.set(x, 30, z);
    camera.rotation.set(-Math.PI / 2, 0, 0);
    camera.updateMatrixWorld();
    const at = new THREE.Vector3(x, 0, z);
    node.roll();
    node.follow(at, snapToLightGrid(at, SUN, TEXEL, new THREE.Vector3()), SUN);
    node.updateBefore({ renderer, scene, camera, frameId: (frameId += 1) });
    const names = (r: (typeof renders)[number]): string[] => r.drawn.map((o) => o.name);
    const moving = inside.dynamicNode.shadowMap;
    return {
      still: renders.filter((r) => r.target !== moving && (r.target?.width ?? 0) > 1).map((r) => ({ place: r.scissor, drawn: names(r) })),
      moving: renders.filter((r) => r.target === moving).flatMap(names).filter((n) => n !== 'static shadow underlay'),
      by: node.diagnostics().staticBy,
    };
  };
  frame();
  return { scene, revision, inside, frame, wait: (ms: number): void => void (now += ms) };
}

describe('the sun\'s static map, a place of it changed', () => {
  it('has that place emptied and what meets it drawn there, and is as it was elsewhere', () => {
    const [near, beside, far] = [box('near', 0, 0), box('beside', 1.2, 0), box('far', 9, -6)];
    const s = stage([near, beside, far]);
    expect(s.frame()).toMatchObject({ still: [], moving: [] });
    // A piece of wall is made anew: another draw in the old one's place.
    s.scene.remove(near);
    const anew = box('anew', 0, 0);
    s.scene.add(anew);
    s.revision.changedWithin(0, 0.5, 0, 0.9, 'voxel node', new THREE.Box3().setFromObject(anew));
    const f = s.frame();
    // (What the map held nothing of before is drawn into it once more by itself: it may reach out of that place.)
    expect(f.still.map((r) => r.drawn)).toEqual([['static shadow wipe', 'beside', 'anew'], ['anew']]);
    const [, , width, height] = f.still[0]!.place!;
    expect(width! * height!).toBeLessThan(0.02 * s.inside.staticNode.shadowMap.width ** 2);
    expect([near, beside, anew, far].map((o) => s.inside.staticNode.drawnWith.has(o))).toEqual([false, true, true, true]);
    expect(f.by).toMatchObject({ patch: 1, added: 1, within: 1, withinBy: { 'voxel node': 1 } });
    // The moving map has them from the still one from then on.
    expect(f.moving).toEqual([]);
    expect(s.frame()).toMatchObject({ still: [], moving: [] });
  });

  it('is empty there once nothing stands there any more', () => {
    const only = box('only', 0, 0);
    const s = stage([only, box('far', 9, -6)]);
    s.scene.remove(only);
    s.revision.touched(only);
    expect(s.frame().still.map((r) => r.drawn).flat()).toEqual(['static shadow wipe']);
    expect(s.inside.staticNode.drawnWith.has(only)).toBe(false);
  });

  it('has what it lacks drawn over what is in it, a few at once, wherever it stands: the moving map has it until then', () => {
    const s = stage([box('wall', -6, 3)]);
    const [chair, banner] = [box('chair', 4, 0), box('banner', -5, 3)];
    // Nobody knows where this one casts.
    banner.frustumCulled = false;
    s.scene.add(chair);
    expect(s.frame()).toMatchObject({ still: [], moving: ['chair'] });
    const f = s.frame();
    expect(f).toMatchObject({ still: [{ drawn: ['chair'] }], moving: [] });
    expect(f.by).toMatchObject({ added: 1, patch: 0, change: 0, missed: 0 });
    s.scene.add(banner);
    for (let i = 0; i < 2; i += 1) expect(s.frame()).toMatchObject({ still: [], moving: ['banner'] });
    s.wait(300);
    expect(s.frame()).toMatchObject({ still: [{ drawn: ['banner'] }], moving: [] });
    s.wait(300);
    expect(s.frame()).toMatchObject({ still: [], moving: [] });
    expect(s.inside.staticNode.drawn).toBe(3);
  });

  it('holds all of what comes into a place of it that is drawn, though it reaches out of there', () => {
    const s = stage([box('wall', -6, 3), box('step', 3, 2)]);
    const long = box('long', 0, 2);
    long.scale.set(9, 1, 1);
    long.updateMatrixWorld();
    s.scene.add(long);
    s.revision.changedWithin(3, 0.5, 2, 0.9, 'voxel chunk', new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(3, 0.5, 2), new THREE.Vector3(1, 1, 1)));
    expect(s.frame()).toMatchObject({ still: [{ drawn: ['static shadow wipe', 'step', 'long'] }, { drawn: ['long'] }], moving: [], by: { patch: 1, added: 1 } });
  });

  it('has nothing drawn into it while changes are held back', () => {
    const s = stage([box('wall', -6, 3)]);
    s.revision.hold(true);
    s.scene.add(box('chair', 4, 0));
    for (let i = 0; i < 4; i += 1) {
      s.wait(300);
      expect(s.frame()).toMatchObject({ still: [], moving: ['chair'] });
    }
    s.revision.hold(false);
    expect(s.frame()).toMatchObject({ still: [{ drawn: ['chair'] }], moving: [] });
  });

  it('keeps the level of detail a thing was drawn into it at: its other levels cast from there too', () => {
    const lod = new THREE.LOD();
    const levels = ['coarse', 'fine'].map((name) => box(name, 9, 4));
    for (const l of levels) l.userData[LOD_OWNER_KEY] = lod;
    const s = stage([levels[0]!, box('wall', -6, 3)]);
    const take = (from: THREE.Mesh, to: THREE.Mesh): void => {
      s.scene.remove(from);
      s.revision.levelled(from);
      s.scene.add(to);
      s.revision.levelled(to);
    };
    take(levels[0]!, levels[1]!);
    for (let i = 0; i < 10; i += 1) {
      s.wait(150);
      expect(s.frame()).toMatchObject({ still: [], moving: [] });
    }
    // It is near the eye, and stays as it is: its shadow is drawn from the level that is seen.
    s.wait(1000);
    expect(s.frame()).toMatchObject({ still: [{ drawn: ['static shadow wipe', 'fine'] }, { drawn: ['fine'] }], moving: [] });
    s.wait(3000);
    expect(s.frame()).toMatchObject({ still: [], moving: [] });
    expect(levels.map((l) => s.inside.staticNode.drawnWith.has(l))).toEqual([false, true]);
  });

  it('is shifted with a step of the view first, and changed there in the next frame', () => {
    const near = box('near', 6, 0);
    const s = stage([near, box('wall', 7, 5)]);
    s.scene.remove(near);
    s.revision.touched(near);
    // Straight across the light: its depths stay as they are.
    const across = new THREE.Vector3().crossVectors(SUN, new THREE.Vector3(0, 1, 0)).normalize().multiplyScalar(8);
    const step = s.frame(across.x, across.z);
    expect(step.by).toMatchObject({ step: 1, shift: 1, patch: 0 });
    expect(step.still.flatMap((r) => r.drawn)).not.toContain('wall');
    expect(s.inside.staticNode.drawnWith.has(near)).toBe(true);
    const after = s.frame(across.x, across.z);
    expect(after.still).toHaveLength(1);
    expect(after.by).toMatchObject({ step: 1, patch: 1 });
    expect(s.inside.staticNode.drawnWith.has(near)).toBe(false);
  });
});
