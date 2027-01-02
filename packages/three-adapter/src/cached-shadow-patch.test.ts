/**
 * The sun's static map drawn again only where something in it changed: which places those are and when, against a map
 * drawn whole texel by texel on the CPU, and the real cached shadow node in the adapter's frame order through a
 * renderer that culls as three does and records what is drawn. Counts and places, never time: the clock is the test's.
 */
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { StaticPatcher, type PatchedMap, type StaticPatchPlan } from './cached-shadow-patch';
import type { TexelRect } from './cached-shadow-shift';
import { keyLightStage, staticBox, SUN } from './key-light-stage-fixture';
import { LOD_OWNER_KEY } from './lod-switch';
import { StaticShadowRevision, type StaticChangeSource } from './shadow-casters';
import { rasterizeBoxes } from './shadow-renderer-fixture';

const EVERYWHERE = (): boolean => true;
const NEVER = (): boolean => false;

/** A static map of 128 texels over 64 m (half a metre each), and its camera. */
function map(): PatchedMap & { readonly camera: THREE.OrthographicCamera } {
  const camera = new THREE.OrthographicCamera(-32, 32, 32, -32, 1, 90);
  camera.position.copy(SUN).multiplyScalar(-40);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  return { size: 128, halfExtent: 32, near: 1, far: 90, viewMatrixInverse: camera.matrixWorldInverse, camera };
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
    level: (x: number, z: number): void => revision.levelled(staticBox('chair', x, z, 0)),
    wait: (ms: number): void => void (now += ms),
    next: (from = new Set<StaticChangeSource>(), later = NEVER): StaticPatchPlan | 'whole' | null => patcher.next(at, EVERYWHERE, eye, from, later),
    /** The texel (x, z) on the ground falls in. */
    texel: (x: number, z: number): { x: number; y: number } => {
      const p = new THREE.Vector3(x, 0, z).applyMatrix4(at.viewMatrixInverse);
      return { x: Math.floor((p.x + 32) * 2), y: Math.floor((32 - p.y) * 2) };
    },
  };
}

const covers = (r: TexelRect, t: { x: number; y: number }): boolean => t.x >= r.x && t.x < r.x + r.width && t.y >= r.y && t.y < r.y + r.height;
const rectOf = (plan: StaticPatchPlan | 'whole' | null): TexelRect => {
  if (plan === null || plan === 'whole') throw new Error(`no place: ${plan}`);
  return plan.rect;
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
      // (Both may stand beside the map.)
      for (let plan = next(); plan !== null; wait(1000), plan = next()) {
        if (plan === 'whole') throw new Error('two boxes are no whole map');
        const { rect: r, boxMeets } = plan;
        for (let y = r.y; y < r.y + r.height; y += 1) drawn.fill(1, y * at.size + r.x, y * at.size + r.x + r.width);
        const meets = stands.filter(boxMeets);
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
    change(20, -15);
    change(2, 1);
    const from = new Set<StaticChangeSource>();
    const near = rectOf(next(from));
    expect([covers(near, texel(0, 0)), covers(near, texel(2, 1)), covers(near, texel(20, -15))]).toEqual([true, true, false]);
    wait(50);
    const far = rectOf(next());
    expect(covers(far, texel(20, -15))).toBe(true);
    for (const r of [near, far]) expect(r.width * r.height).toBeLessThan(200);
    expect([...from]).toEqual(['voxel node']);
    change(200, 0);
    wait(1000);
    expect(next()).toBeNull();
    // Nothing is kept of any of them.
    wait(1000);
    expect(next()).toBeNull();
  });

  it('are drawn one after the other, the nearest to the eye first; one that was drawn rests while others are', () => {
    const { change, next, texel, wait } = patching();
    const where = [[-18, 18], [12, 14], [-2, -9], [1, 0], [22, -20]] as const;
    for (const [x, z] of where) change(x, z);
    const order: number[] = [];
    const draw = (): void => {
      const r = rectOf(next());
      order.push(where.findIndex(([x, z]) => covers(r, texel(x, z))));
    };
    draw();
    // It is shot at again and again.
    for (let i = 0; i < 3; i += 1) {
      change(1.5, 0);
      wait(10);
      expect(next()).toBeNull();
      wait(25);
      draw();
    }
    wait(35);
    draw();
    wait(35);
    draw();
    expect(order).toEqual([3, 2, 1, 0, 3, 4]);
    wait(1000);
    expect(next()).toBeNull();
  });

  it('wait for another frame while this one has enough to do, and are kept until then', () => {
    const { change, next, texel, wait } = patching();
    change(3, 4);
    const from = new Set<StaticChangeSource>();
    let asked = 0;
    const busy = (): boolean => ((asked += 1), true);
    for (let i = 0; i < 3; i += 1) expect(next(from, busy)).toBeNull();
    expect([asked, from.size]).toEqual([3, 0]);
    expect(covers(rectOf(next(from)), texel(3, 4))).toBe(true);
    // Nothing to draw: nobody is asked.
    wait(1000);
    expect([next(from, busy), asked]).toEqual([null, 3]);
  });

  it('erases near standing shadows immediately on busy frames but defers distant ones', () => {
    const { at, patcher, revision, wait } = patching();
    const eye = new THREE.Vector3(0, 0, 0);
    const from = new Set<StaticChangeSource>();
    const busy = (): boolean => true;
    const makeStanding = (x: number, z: number): THREE.Mesh => {
      const m = staticBox('crate', x, z, 0);
      m.position.set(x, 0, z);
      m.updateMatrixWorld(true);
      return m;
    };
    const nearBox = makeStanding(5, 0);
    const farBox = makeStanding(28, 0);
    const held = new Set<THREE.Object3D>([nearBox, farBox]);
    revision.setDrawnCheck((o) => held.has(o), EVERYWHERE, {
      stands: (o) => held.has(o),
      leaves: (o, out) => {
        if (!held.delete(o)) return false;
        out.set(o.position.clone(), 0.5);
        return true;
      },
    });
    // Distant standing caster defers while busy.
    revision.strayed(farBox);
    expect(patcher.next(at, EVERYWHERE, eye, from, busy)).toBeNull();
    // Near standing caster runs immediately even while busy.
    revision.strayed(nearBox);
    const nearPlan = patcher.next(at, EVERYWHERE, eye, from, busy);
    expect(nearPlan !== null && nearPlan !== 'whole').toBe(true);
    // Distant standing caster runs once the frame is no longer busy.
    wait(40);
    const farPlan = patcher.next(at, EVERYWHERE, eye, from, NEVER);
    expect(farPlan !== null && farPlan !== 'whole').toBe(true);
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
    const first = rectOf(next());
    // Those beside it go along, the one that came just now too.
    for (const [x, z] of [[-9, 0], [-8, 1], [-9.5, 0]] as const) expect(covers(first, texel(x, z))).toBe(true);
    wait(200);
    expect(next()).toBeNull();
    wait(1000);
    expect(covers(rectOf(next()), texel(9, 0))).toBe(true);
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
    expect(covers(rectOf(next()), texel(25, 0))).toBe(true);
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
    expect(patcher.adds(false)).toBe(false);
    patcher.lacking.add(new THREE.Object3D());
    expect([patcher.adds(false), patcher.adds(false)]).toEqual([true, false]);
    wait(100);
    expect([patcher.adds(true), patcher.adds(false)]).toEqual([true, false]);
    wait(300);
    expect(patcher.adds(false)).toBe(true);
  });
});

describe('the sun\'s static map, a place of it changed', () => {
  it('has that place emptied and what meets it drawn there, and is as it was elsewhere', () => {
    const [near, beside, far] = [staticBox('near', 0, 0), staticBox('beside', 1.2, 0), staticBox('far', 9, -6)];
    const s = keyLightStage([near, beside, far]);
    expect(s.frame()).toMatchObject({ still: [], moving: [] });
    // A piece of wall is made anew: another draw in the old one's place.
    s.scene.remove(near);
    const anew = staticBox('anew', 0, 0);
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
    const only = staticBox('only', 0, 0);
    const s = keyLightStage([only, staticBox('far', 9, -6)]);
    s.scene.remove(only);
    s.revision.touched(only);
    expect(s.frame().still.map((r) => r.drawn).flat()).toEqual(['static shadow wipe']);
    expect(s.inside.staticNode.drawnWith.has(only)).toBe(false);
  });

  it('has what it lacks drawn over what is in it, a few at once, wherever it stands: the moving map has it until then', () => {
    const s = keyLightStage([staticBox('wall', -6, 3)]);
    const [chair, banner] = [staticBox('chair', 4, 0), staticBox('banner', -5, 3)];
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
    const s = keyLightStage([staticBox('wall', -6, 3), staticBox('step', 3, 2)]);
    const long = staticBox('long', 0, 2);
    long.scale.set(9, 1, 1);
    long.updateMatrixWorld();
    s.scene.add(long);
    s.revision.changedWithin(3, 0.5, 2, 0.9, 'voxel chunk', new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(3, 0.5, 2), new THREE.Vector3(1, 1, 1)));
    expect(s.frame()).toMatchObject({ still: [{ drawn: ['static shadow wipe', 'step', 'long'] }, { drawn: ['long'] }], moving: [], by: { patch: 1, added: 1 } });
  });

  it('has nothing drawn into it while changes are held back', () => {
    const s = keyLightStage([staticBox('wall', -6, 3)]);
    s.revision.hold(true);
    s.scene.add(staticBox('chair', 4, 0));
    for (let i = 0; i < 4; i += 1) {
      s.wait(300);
      expect(s.frame()).toMatchObject({ still: [], moving: ['chair'] });
    }
    s.revision.hold(false);
    expect(s.frame()).toMatchObject({ still: [{ drawn: ['chair'] }], moving: [] });
  });

  it('keeps the level of detail a thing was drawn into it at: its other levels cast from there too', () => {
    const lod = new THREE.LOD();
    const levels = ['coarse', 'fine'].map((name) => staticBox(name, 9, 4));
    for (const l of levels) l.userData[LOD_OWNER_KEY] = lod;
    const s = keyLightStage([levels[0]!, staticBox('wall', -6, 3)]);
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

  it('is without what waits to be drawn into it until all of that is, though a step of the view draws a part of it', () => {
    const s = keyLightStage([staticBox('wall', -6, 3)]);
    // (One was drawn over it just now: the next waits a little.)
    s.scene.add(staticBox('chair', 4, 0));
    for (let i = 0; i < 2; i += 1) s.frame();
    const across = new THREE.Vector3().crossVectors(SUN, new THREE.Vector3(0, 1, 0)).normalize().multiplyScalar(8);
    const long = staticBox('long', 0, 0);
    long.scale.set(200, 1, 200);
    long.updateMatrixWorld();
    s.scene.add(long);
    expect(s.frame()).toMatchObject({ still: [], moving: ['long'] });
    const step = s.frame(across.x, across.z);
    expect(step.by).toMatchObject({ shift: 1 });
    expect(step.still.flatMap((r) => r.drawn)).toContain('long');
    expect(step.moving).toEqual(['long']);
    s.wait(300);
    expect(s.frame(across.x, across.z)).toMatchObject({ still: [{ drawn: ['long'] }], moving: [] });
  });

  it('is shifted with a step of the view first, and changed there in the next frame', () => {
    const near = staticBox('near', 6, 0);
    const s = keyLightStage([near, staticBox('wall', 7, 5)]);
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
