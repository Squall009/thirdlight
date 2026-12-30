/**
 * The interaction field: what presses into it and how plants give way to it.
 *
 * The field's steps run on the CPU (`InteractionFieldReference`: the pass and
 * the foliage read over the same steps and window as the GPU's): a flower
 * somebody walks over leans one way with all its petals and keeps its shape;
 * plants are pushed on with the walker and out to their side, turning evenly
 * across the path, and lie as they were pushed until somebody else comes;
 * the press falls off from the body to its radius, by strength, rule and
 * weight; the pressed path stands up again over its recovery time; low
 * bodies, bridges, bushes and cards of grass; any number of objects. Then the
 * gatherer (interactors, subjects, easing, jumps), when the GPU pass runs and
 * what it holds, and the programs three builds: the foliage read (WebGPU;
 * WebGL 2 reads its subjects' push, `subject-bend.test.ts`), the pass, and the
 * public wind sample read in a compute node.
 */
import * as THREE from 'three';
import * as TSL from 'three/tsl';
import { describe, expect, it } from 'vitest';

import { computeTestRenderer } from './compute-device-fixture';
import type { N } from './effects-tsl';
import { InteractionFieldReference } from './interaction-field-reference';
import { InteractionField, INTERACTION_TEXELS, STAMP_FLOATS, type InteractionStamps, type PlantVertex } from './interaction-field';
import { threadProfiler } from '@thirdlight/shared';
import { interactionDiagnostics } from './adapter-diagnostics';
import { INTERACTION_SPAN } from './adapter-frame';
import { InteractorView, type InteractorDeps } from './interactors';
import { createMaterialLibrary } from './material-library';
import { computeWgsl, glslRenderer, litScene, wgslOf, wgslRenderer } from './test-wgsl';

type V3 = readonly [number, number, number];

/** One stamp standing at (x, z) (or swept from (fx, fz)), radius `r`, strength `k` (`was` a frame ago; none: it just came), feet `foot` (0), top `top` (1.8 m), recovery 1 s. */
function stamps(list: { x: number; z: number; r: number; k: number; was?: number; fx?: number; fz?: number; recovery?: number; foot?: number; top?: number }[]): InteractionStamps {
  const packed = new Float32Array(Math.max(1, list.length) * STAMP_FLOATS);
  list.forEach((s, i) => packed.set([s.fx ?? s.x, s.fz ?? s.z, s.x, s.z, s.foot ?? 0, s.top ?? 1.8, s.r, s.k, 0, 0, 1 / (s.recovery ?? 1), s.was ?? 0], i * STAMP_FLOATS));
  return { packed, count: list.length, longestRecovery: Math.max(0, ...list.map((s) => s.recovery ?? 1)) };
}

const EYE: [number, number, number] = [0, 1.7, 0];
/** A field over the 12 m round the camera: enough for a walk through it, and quick to step. */
const meadow = (): InteractionFieldReference => new InteractionFieldReference(48);
const len = (v: V3): number => Math.hypot(v[0], v[2]);
/** The way an offset goes, in degrees: 0 along x, 90 along z. */
const wayOf = (v: V3): number => (Math.atan2(v[2], v[0]) * 180) / Math.PI;
/** The tip of a plant `h` metres tall, right over its foot. */
const tip = (h: number): PlantVertex<number> => ({ x: 0, y: h, z: 0, weight: 1, stand: h });

/** Somebody walking along x at `speed` past z = `z`, from `x` on, radius 0.75 m, a frame at a time. */
function walker(f: InteractionFieldReference, x: number, z = 0, speed = 1.6, fps = 60): { x: number; walk(to: number): void; stand(seconds: number): void } {
  let was = 0;
  const w = {
    x,
    walk: (to: number): void => {
      while (Math.abs(to - w.x) > 1e-9) {
        const next = w.x + Math.sign(to - w.x) * Math.min(Math.abs(to - w.x), speed / fps);
        f.step(stamps([{ fx: w.x, fz: z, x: next, z, r: 0.75, k: 1, was }]), EYE, 1 / fps);
        w.x = next;
        was = 1;
      }
    },
    stand: (seconds: number): void => {
      for (let i = 0; i < seconds * fps; i++) f.step(stamps([{ x: w.x, z, r: 0.75, k: 1, was }]), EYE, 1 / fps);
    },
  };
  return w;
}

/** A flower 0.5 m tall whose stem leans a little, its head's petals round the tip: `stem` from root to tip, then the rim. */
const STEM: readonly PlantVertex<number>[] = [0, 0.25, 0.5, 0.75, 1].map((w) => ({ x: 0.04 * w, y: 0.5 * w, z: 0, weight: w, stand: 0.52 }));
const PETALS: readonly PlantVertex<number>[] = Array.from({ length: 8 }, (_, k) => ({ x: 0.04 + 0.07 * Math.cos((k * Math.PI) / 4), y: 0.5 + 0.02 * (k % 2), z: 0.07 * Math.sin((k * Math.PI) / 4), weight: 1, stand: 0.52 }));
const posed = (f: InteractionFieldReference, foot: V3, v: PlantVertex<number>): [number, number, number] => {
  const o = f.bendAt(foot, v);
  return [v.x + o[0], v.y + o[1], v.z + o[2]];
};
const apart = (a: V3, b: V3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe('how a plant gives way to somebody walking through', () => {
  it('leans as one and keeps its shape, wherever it stands in the path', () => {
    for (const z of [-0.4, -0.1, -0.02, 0, 0.03, 0.2, 0.5]) {
      const f = meadow();
      const w = walker(f, -1.5);
      // Before them, under them, just behind them and standing up again.
      for (const to of [-0.4, 0, 0.3, 1]) {
        w.walk(to);
        const foot: V3 = [0, 0, z];
        const lean = f.bendAt(foot, tip(0.5));
        const all = [...STEM.slice(1), ...PETALS];
        // Every part goes the same way: none to the other side.
        for (const v of all) {
          const o = f.bendAt(foot, v);
          expect(Math.abs(o[0] * lean[2] - o[2] * lean[0])).toBeLessThan(1e-6);
          expect(o[0] * lean[0] + o[2] * lean[2]).toBeGreaterThanOrEqual(0);
        }
        // The head turns as a whole: its petals stay as far from each other as they were.
        const head = PETALS.map((v) => posed(f, foot, v));
        for (let i = 0; i < PETALS.length; i++)
          for (let j = 0; j < i; j++) {
            const [a, b] = [PETALS[i]!, PETALS[j]!];
            expect(apart(head[i]!, head[j]!)).toBeCloseTo(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z), 5);
          }
        // The stem is bent, not drawn out; nothing goes into the ground.
        const stem = STEM.map((v) => posed(f, foot, v));
        const long = stem.slice(1).reduce((n, p, k) => n + apart(p, stem[k]!), 0);
        expect(long).toBeGreaterThan(0.49);
        expect(long).toBeLessThan(0.55);
        for (const p of [...stem, ...head]) expect(p[1]).toBeGreaterThanOrEqual(0);
      }
      // It did give way.
      expect(len(f.bendAt([w.x, 0, z], tip(0.5)))).toBeGreaterThan(0.1);
    }
  });

  it('is pushed on with the walker and out to its side, turning evenly from one side of the path to the other', () => {
    const f = meadow();
    walker(f, -2).walk(0.4);
    const ways = Array.from({ length: 21 }, (_, k) => wayOf(f.bendAt([0, 0, -0.5 + k * 0.05], tip(0.5))));
    // On with them in the middle, out at the sides, never back against them.
    expect(Math.abs(ways[10]!)).toBeLessThan(5);
    expect(ways[0]!).toBeLessThan(-35);
    expect(ways[20]!).toBeGreaterThan(35);
    for (const w of ways) expect(Math.abs(w)).toBeLessThan(75);
    for (let k = 1; k < ways.length; k++) {
      expect(ways[k]!).toBeGreaterThan(ways[k - 1]! - 1);
      expect(ways[k]! - ways[k - 1]!).toBeLessThan(15);
    }
    // The other way on the way back.
    walker(f, 2).walk(-0.4);
    expect(Math.abs(wayOf(f.bendAt([0, 0, 0], tip(0.5))))).toBeGreaterThan(150);
  });

  it('turns little from frame to frame while somebody passes, and not at all while they stand on it', () => {
    for (const fps of [30, 60]) {
      const f = meadow();
      const w = walker(f, -1.5, 0, 1.6, fps);
      const feet: V3[] = [[0, 0, -0.3], [0, 0, 0.02], [0, 0, 0.15], [0, 0, 0.4]];
      let last: number[] | null = null;
      for (let x = -1.45; x < 1.2; x += 1.6 / fps) {
        w.walk(x);
        const now = feet.map((p) => f.bendAt(p, tip(0.5))).map((o) => (len(o) > 0.02 ? wayOf(o) : NaN));
        now.forEach((a, k) => {
          const b = last?.[k] ?? NaN;
          if (!Number.isNaN(a) && !Number.isNaN(b)) expect(Math.abs(a - b)).toBeLessThan(fps === 60 ? 3 : 6);
        });
        last = now;
      }
      const g = meadow();
      const s = walker(g, -1.5, 0, 1.6, fps);
      s.walk(0.1);
      const before = feet.map((p) => g.bendAt(p, tip(0.5)));
      s.stand(2);
      feet.forEach((p, k) => {
        const after = g.bendAt(p, tip(0.5));
        expect(Math.abs(wayOf(after) - wayOf(before[k]!))).toBeLessThan(2);
        expect(len(after)).toBeCloseTo(len(before[k]!), 1);
      });
    }
  });

  it('gives way to one who stands there from the start (or lands on it) away from them, on every side', () => {
    const f = meadow();
    f.step(stamps([{ x: 0.1, z: 0.1, r: 1, k: 1 }]), EYE, 1 / 60);
    for (let a = 0; a < 360; a += 45) {
      const [x, z] = [Math.cos((a * Math.PI) / 180) * 0.4, Math.sin((a * Math.PI) / 180) * 0.4];
      const off = f.bendAt([0.1 + x, 0, 0.1 + z], tip(0.5));
      expect((off[0] * x + off[2] * z) / (len(off) * 0.4)).toBeGreaterThan(0.99);
    }
  });
});

describe('how much a plant gives way', () => {
  it('falls off from the body to its radius, by strength, the rule and the bend weight', () => {
    const f = meadow();
    for (let i = 0; i < 3; i++) f.step(stamps([{ x: 0.1, z: 0.1, r: 1, k: 1, was: i === 0 ? 0 : 1 }]), EYE, 1 / 60);
    const at = (d: number): number => len(f.bendAt([0.1 + d, 0, 0.1], tip(0.5)));
    // The share of its height a tip goes aside: (1 − (d / r)²)², within 6 %, falling to nothing at the radius.
    let last = Infinity;
    for (const d of [0.25, 0.4, 0.55, 0.7, 0.85]) {
      expect(Math.abs(at(d) / 0.5 - (1 - d ** 2) ** 2)).toBeLessThan(0.06);
      expect(at(d)).toBeLessThan(last);
      last = at(d);
    }
    expect(at(1.3)).toBe(0);
    const p: V3 = [0.6, 0, 0.1];
    const one = len(f.bendAt(p, tip(0.3)));
    const half = meadow();
    half.step(stamps([{ x: 0.1, z: 0.1, r: 1, k: 0.5 }]), EYE, 1 / 60);
    expect(len(half.bendAt(p, tip(0.3)))).toBeCloseTo(one / 2, 5);
    expect(len(f.bendAt(p, tip(0.3), 0.5))).toBeCloseTo(one / 2, 5);
    expect(len(f.bendAt(p, tip(0.3), 0))).toBe(0);
    // Most of the bend lies near the foot; the root itself holds still.
    expect(len(f.bendAt(p, { ...tip(0.3), weight: 0.5 }))).toBeCloseTo(one * 0.75, 5);
    expect(len(f.bendAt(p, { ...tip(0.3), weight: 0 }))).toBe(0);
  });

  it('is held nearly flat at the most, as long as it stood', () => {
    const f = meadow();
    f.step(stamps([{ x: 0.1, z: 0.1, r: 1, k: 4 }]), EYE, 1 / 60);
    const off = f.bendAt([0.3, 0, 0.1], tip(0.8));
    expect(len(off)).toBeLessThanOrEqual(0.95 * 0.8 + 1e-6);
    expect(len(off)).toBeGreaterThan(0.9 * 0.8);
    expect(Math.hypot(len(off), 0.8 + off[1])).toBeCloseTo(0.8, 5);
  });

  it('leaves alone what stands under a bridge, and gives way less to a body lower than itself', () => {
    const pressedBy = (foot: number, top: number): InteractionFieldReference => {
      const f = meadow();
      f.step(stamps([{ x: 0.1, z: 0.1, r: 1, k: 1, foot, top }]), EYE, 1 / 60);
      return f;
    };
    const p: V3 = [0.4, 0, 0.1];
    const whole = len(pressedBy(0, 1.8).bendAt(p, tip(0.6)));
    expect(whole).toBeGreaterThan(0.3);
    expect(len(pressedBy(3, 4.8).bendAt(p, tip(0.6)))).toBe(0);
    // A ball half as high as the reed: a quarter of the lean, and all of the reed leans by it.
    const low = pressedBy(0, 0.6);
    expect(len(low.bendAt(p, tip(1.2)))).toBeCloseTo((whole * 2) / 4, 5);
    expect(len(low.bendAt(p, { ...tip(1.2), y: 0.6, weight: 0.5 }))).toBeGreaterThan(0.05);
  });

  it('a bush gives way where it is touched, a little and only as high as the body; its far side stands', () => {
    const f = meadow();
    const w = walker(f, -2);
    w.walk(-0.6);
    // A leaf at (x, y) of a bush: its own place on the ground is where it asks.
    const leaf = (x: number, y: number): number => len(f.bendAt([x, 0, 0.1], { x: 0, y, z: 0, weight: 0.7, stand: 0 }));
    expect(leaf(-0.4, 0.6)).toBeGreaterThan(0.1);
    for (const y of [0.1, 0.3, 0.6, 1, 1.6]) expect(leaf(-0.4, y)).toBeLessThanOrEqual(0.3 + 1e-6);
    expect(leaf(0.4, 0.6)).toBe(0);
    expect(leaf(-0.4, 2.4)).toBe(0);
  });

  it('a card of grass leans over along its whole foot: no corner turns into the ground or up out of it', () => {
    const f = meadow();
    walker(f, -1.5).walk(0);
    for (const x of [-0.25, 0, 0.25]) {
      const root = f.bendAt([0, 0, 0.1], { x, y: 0, z: 0, weight: 0, stand: -0.5 });
      const top = f.bendAt([0, 0, 0.1], { x, y: 0.5, z: 0, weight: 1, stand: -0.5 });
      expect(root.map(Math.abs)).toEqual([0, 0, 0]);
      expect(top).toEqual(f.bendAt([0, 0, 0.1], { x: 0, y: 0.5, z: 0, weight: 1, stand: -0.5 }));
      expect(0.5 + top[1]).toBeGreaterThan(0);
    }
  });
});

describe('the pressed path', () => {
  it('stands up again behind a mover over its recovery time, linearly, the way it lay', () => {
    const f = new InteractionFieldReference();
    // Walking 2 m/s along x for 2 s, recovery 1 s.
    let x = 0;
    for (let i = 0; i < 120; i++) {
      f.step(stamps([{ fx: x, fz: 0.1, x: x + 2 / 60, z: 0.1, r: 1, k: 1, was: i === 0 ? 0 : 1 }]), EYE, 1 / 60);
      x += 2 / 60;
    }
    const lean = (bx: number): [number, number, number] => f.bendAt([bx, 0, 0.4], tip(0.5));
    const side = (bx: number): number => len(lean(bx));
    const atBody = side(x);
    // Half a second back (1 m): about half of it; 0.25 s back: about three quarters; 3 m back (1.5 s): nothing.
    expect(side(x - 1) / atBody).toBeGreaterThan(0.4);
    expect(side(x - 1) / atBody).toBeLessThan(0.6);
    expect(side(x - 0.5) / atBody).toBeGreaterThan(0.65);
    expect(side(x - 3)).toBe(0);
    expect(Math.abs(wayOf(lean(x - 1)) - wayOf(lean(x - 0.5)))).toBeLessThan(3);
    // Stopped: within a recovery time the path behind has stood up; round the body the plants stay parted.
    for (let i = 0; i < 70; i++) f.step(stamps([{ x, z: 0.1, r: 1, k: 1, was: 1 }]), EYE, 1 / 60);
    expect(side(x - 1.3)).toBe(0);
    expect(side(x)).toBeCloseTo(atBody, 1);
    // Gone: half a recovery time later about half is left, after a whole one nothing.
    const lay = wayOf(lean(x));
    for (let i = 0; i < 30; i++) f.step(stamps([]), EYE, 1 / 60);
    expect(side(x) / atBody).toBeGreaterThan(0.4);
    expect(side(x) / atBody).toBeLessThan(0.6);
    expect(wayOf(lean(x))).toBeCloseTo(lay, 1);
    for (let i = 0; i < 31; i++) f.step(stamps([]), EYE, 1 / 60);
    expect(side(x)).toBe(0);
  });

  it('carries what is pressed with the window as the eye moves, and keeps heights through a moved base', () => {
    const f = new InteractionFieldReference();
    f.step(stamps([{ x: 5.1, z: 5.1, r: 1, k: 1, recovery: 30 }]), [0, 100.4, 0], 1 / 60);
    const before = f.bendAt([5.6, 0, 5.1], tip(0.3));
    expect(len(before)).toBeGreaterThan(0);
    // The eye walks 7 m and climbs 3 m with nothing new pressed: the press is where it was, the way it was.
    f.step(stamps([]), [7.3, 103.6, -2.2], 1 / 60);
    const after = f.bendAt([5.6, 0, 5.1], tip(0.3));
    expect(len(after)).toBeCloseTo(len(before), 2);
    expect(wayOf(after)).toBeCloseTo(wayOf(before), 1);
    // Past the window (64 m on): nothing is carried in from what it held.
    f.step(stamps([]), [107.3, 103.6, -2.2], 1 / 60);
    expect(f.a.every((v) => v === 0 || Number.isFinite(v))).toBe(true);
    expect(Math.max(...f.a.filter((_, k) => k % 4 === 2))).toBe(0);
  });

  it('presses round any number of objects, each where it stands', () => {
    const f = new InteractionFieldReference();
    const list = Array.from({ length: 9 }, (_, k) => ({ x: -16 + k * 4.1, z: (k % 3) * 5 - 5.1, r: 0.6, k: 1 }));
    f.step(stamps(list), EYE, 1 / 60);
    for (const s of list) {
      expect(len(f.bendAt([s.x + 0.3, 0, s.z], tip(0.5)))).toBeGreaterThan(0.1);
      expect(len(f.bendAt([s.x + 1.6, 0, s.z], tip(0.5)))).toBe(0);
    }
  });
});

/** Objects the test moves; `walker` is the camera's target, a 1.8 m capsule (the controller's default). */
function world(): { deps: InteractorDeps; at: Map<string, THREE.Vector3>; named: string[] | null; comps: Map<string, Record<string, unknown>>; ids: string[] } {
  const w = { at: new Map<string, THREE.Vector3>([['walker', new THREE.Vector3()]]), named: null as string[] | null, comps: new Map<string, Record<string, unknown>>([['walker', { controller: {} }]]), ids: [] as string[] };
  const deps: InteractorDeps = {
    matrix: (id, out) => {
      const p = w.at.get(id);
      if (p === undefined) return false;
      out.makeTranslation(p.x, p.y, p.z);
      return true;
    },
    drawn: () => [],
    components: (id) => w.comps.get(id),
    cameraTarget: () => 'walker',
    named: () => w.named,
    interactors: () => w.ids,
  };
  return Object.assign(w, { deps });
}

const camera = new THREE.PerspectiveCamera();
camera.position.set(0, 10, 20);
camera.updateMatrixWorld();

/** A renderer that runs nothing: the field's own bookkeeping only. */
function fakeRenderer(webgl = false): { backend: { isWebGLBackend: boolean }; computes: number; copies: number; compute(): void; copyTextureToTexture(): void } {
  const r = { backend: { isWebGLBackend: webgl }, computes: 0, copies: 0, compute: () => void (r.computes += 1), copyTextureToTexture: () => void (r.copies += 1) };
  return r;
}

describe('the objects that press', () => {
  it('eases a subject in over its recovery, sweeps it from where it stood, and starts it again after a jump', () => {
    const w = world();
    w.comps.set('walker', { controller: {}, interactor: { radius: 1, strength: 1, recovery: 1 } });
    const view = new InteractorView(w.deps, null);
    view.gather(0);
    expect(view.stamps().count).toBe(0);
    for (let i = 0; i < 30; i++) view.gather(1 / 60);
    expect(view.stamps().packed[7]).toBeCloseTo(0.5, 2);
    for (let i = 0; i < 40; i++) view.gather(1 / 60);
    const s = view.stamps().packed;
    expect(s[7]).toBe(1);
    expect(s[6]).toBe(1);
    // Feet to top: the capsule's 1.8 m.
    expect(s[5]! - s[4]!).toBeCloseTo(1.8, 5);
    w.at.get('walker')!.x = 0.05;
    view.gather(1 / 60);
    expect([s[0], s[2]]).toEqual([0, Math.fround(0.05)]);
    expect(s[8]).toBeCloseTo(3, 4);
    // It pressed as hard a frame ago: only the new ground it covers is pushed over.
    expect(s[11]).toBe(1);
    // A jump: no streak across the map, no velocity, and all it lands on is newly pressed.
    w.at.get('walker')!.x = 50;
    view.gather(1 / 60);
    expect([s[0], s[2], s[8], s[11]]).toEqual([50, 50, 0, 0]);
  });

  it('every object with an interactor presses beside the subjects; one without strength presses nothing; see-through\'s named list stands for the target', () => {
    const w = world();
    for (let k = 0; k < 7; k++) {
      w.at.set(`p${k}`, new THREE.Vector3(k * 3, 0, 0));
      w.comps.set(`p${k}`, { interactor: { radius: 0.5, recovery: 0 } });
      w.ids.push(`p${k}`);
    }
    w.comps.set('p6', { interactor: { strength: 0 } });
    const view = new InteractorView(w.deps, null);
    view.gather(1 / 60);
    // The camera's target (easing in) and six interactors at full strength (recovery 0).
    expect(view.stamps().count).toBe(7);
    expect(view.objects().map((o) => o.id).sort()).toEqual(['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'walker']);
    // A named list replaces the target; a name that is also an interactor presses once.
    w.named = ['p1'];
    view.gather(1 / 60);
    expect(view.stamps().count).toBe(6);
    expect(view.objects().some((o) => o.id === 'walker')).toBe(false);
  });

  it('whoever another player\'s picture is about presses too, and is somebody cloth gives way to', () => {
    const w = world();
    w.at.set('second', new THREE.Vector3(4, 0, 0));
    w.comps.set('second', { controller: {} });
    const view = new InteractorView({ ...w.deps, beside: () => ['second', 'walker'] }, null);
    expect([...new Set(view.subjects())]).toEqual(['walker', 'second']);
    for (let i = 0; i < 30; i++) view.gather(1 / 60);
    expect(view.objects().map((o) => o.id)).toEqual(['walker', 'second']);
    expect(view.stamps().count).toBe(2);
  });

  it('tells particles that keep away the middle of each body and how far it reaches from there; one that presses nothing is no one', () => {
    const w = world();
    w.at.set('ball', new THREE.Vector3(5, 0, -2));
    w.comps.set('ball', { interactor: { radius: 3, recovery: 0 } });
    w.at.set('ghost', new THREE.Vector3(9, 0, 0));
    w.comps.set('ghost', { interactor: { strength: 0 } });
    w.ids.push('ball', 'ghost');
    const view = new InteractorView(w.deps, null);
    expect(view.movers()).toEqual([]);
    for (let i = 0; i < 90; i++) view.gather(1 / 60);
    const [walker, ball, ...rest] = view.movers();
    expect(rest).toEqual([]);
    // The walker's capsule, 1.8 m tall: its middle, and as far as its feet from there; the ball as wide as it presses.
    const s = view.stamps().packed;
    expect(walker!.position[1]).toBeCloseTo((s[4]! + s[5]!) / 2, 5);
    expect(walker!.radius).toBeCloseTo(0.9, 5);
    expect([ball!.position[0], ball!.position[2], ball!.radius]).toEqual([5, -2, 3]);
  });

  it('who stands away from every field is not measured and leaves no stamp; near one it presses at once as hard as ever, from where it comes in', () => {
    const w = world();
    const crowd = Array.from({ length: 20 }, (_, k) => `far${k}`);
    for (const [k, id] of crowd.entries()) {
      w.at.set(id, new THREE.Vector3(200 + k, 0, 0));
      w.comps.set(id, { interactor: { radius: 0.5, recovery: 1 } });
      w.ids.push(id);
    }
    let measured: string[] = [];
    const view = new InteractorView({ ...w.deps, drawn: (id) => (measured.push(id), []) }, null);
    const round = [new THREE.Vector3(-400, 0, 0), new THREE.Vector3()];
    view.gather(0, round);
    // Each once: how far it reaches is not known yet.
    expect(measured.sort()).toEqual([...crowd, 'walker'].sort());
    measured = [];
    for (let i = 0; i < 40; i++) view.gather(1 / 20, round);
    // Then whoever is near in every frame, and one of the others, each in its turn.
    expect(measured.filter((id) => id === 'walker')).toHaveLength(40);
    expect(measured).toHaveLength(80);
    expect(new Set(measured).size).toBe(21);
    expect(view.stamps().count).toBe(1);
    const come = w.at.get('far3')!;
    come.x = 31;
    view.gather(1 / 20, round);
    expect(view.stamps().count).toBe(2);
    const s = view.stamps().packed.slice(STAMP_FLOATS, 2 * STAMP_FLOATS);
    expect([s[0], s[2], s[7], s[8], s[11]]).toEqual([31, 31, 1, 0, 0]);
    come.x = 30;
    view.gather(1 / 20, round);
    expect(view.stamps().packed.slice(STAMP_FLOATS, STAMP_FLOATS + 3)).toEqual(new Float32Array([31, 0, 30]));
    // Off along the other axis: none of its stamps stays behind.
    come.z = 60;
    view.gather(1 / 20, round);
    expect(view.stamps().count).toBe(1);
    // Back a little beside where it went: no streak from there.
    come.set(29, 0, 1);
    view.gather(1 / 20, round);
    expect(view.stamps().packed.slice(STAMP_FLOATS, STAMP_FLOATS + 4)).toEqual(new Float32Array([29, 1, 29, 1]));
    come.z = 60;
    view.gather(1 / 20, round);
    // With no field to be away from, all of them.
    view.gather(1 / 20);
    expect(view.stamps().count).toBe(21);
  });

  it('a body presses into a field it reaches from outside; one that grew while away is found out in its turn', () => {
    const w = world();
    const train = new THREE.Mesh(new THREE.BoxGeometry(40, 2, 2));
    w.at.set('train', new THREE.Vector3(45, 0, 0));
    w.at.set('other', new THREE.Vector3(300, 0, 0));
    for (const id of ['train', 'other']) w.comps.set(id, { interactor: { recovery: 0 } });
    w.ids.push('train', 'other');
    const view = new InteractorView({ ...w.deps, cameraTarget: () => null, drawn: (id) => (id === 'train' ? [train] : []) }, null);
    const stands = (scale: number): void => {
      train.position.set(45, 0, 0);
      train.scale.x = scale;
      train.updateMatrixWorld(true);
    };
    const round = [new THREE.Vector3()];
    const presses = (): number => (view.gather(1 / 60, round), view.stamps().count);
    stands(1);
    expect(presses()).toBe(1);
    stands(0.1);
    expect([presses(), presses(), presses()]).toEqual([0, 0, 0]);
    stands(1);
    expect(Math.max(presses(), presses())).toBe(1);
    expect([presses(), presses()]).toEqual([1, 1]);
  });

  it('particles are told of those away from the fields too, measured for them once a frame', () => {
    const w = world();
    w.at.set('far', new THREE.Vector3(200, 1, 7));
    w.comps.set('far', { interactor: { radius: 3, recovery: 0 } });
    w.at.set('ghost', new THREE.Vector3(210, 0, 0));
    w.comps.set('ghost', { interactor: { strength: 0 } });
    w.ids.push('far', 'ghost');
    let measured = 0;
    const view = new InteractorView({ ...w.deps, cameraTarget: () => null, drawn: () => ((measured += 1), []) }, null);
    const round = [new THREE.Vector3()];
    view.gather(1 / 60, round);
    view.gather(1 / 60, round);
    measured = 0;
    expect(view.movers()).toEqual([{ position: [200, 1, 7], radius: 3 }]);
    expect(view.movers()).toHaveLength(1);
    expect(measured).toBe(2);
    expect(view.stamps().count).toBe(0);
    w.at.get('far')!.x = 220;
    view.gather(1 / 60, round);
    expect(view.movers()[0]!.position[0]).toBe(220);
  });

  it('a crowd that walks about away from it leaves a field at rest', () => {
    const w = world();
    for (let k = 0; k < 10; k++) {
      w.at.set(`far${k}`, new THREE.Vector3(100, 0, k));
      w.comps.set(`far${k}`, { interactor: { radius: 0.5, recovery: 1 } });
      w.ids.push(`far${k}`);
    }
    const library = createMaterialLibrary({ loadTexture: async () => null });
    const view = new InteractorView(w.deps, library.interactions);
    const r = fakeRenderer();
    const passes = (seconds: number, from: number): number => {
      const before = r.computes;
      for (let i = 0; i < seconds * 60; i++) {
        for (const id of w.ids) w.at.get(id)!.x += 0.05;
        view.update(r, [camera], from + (i * 1000) / 60);
      }
      return r.computes - before;
    };
    expect(passes(8, 0)).toBeGreaterThan(0);
    expect(library.interactions.first.state().stamps).toBe(1);
    expect(passes(2, 8000)).toBe(0);
    // One of them walks up to whoever the picture is about.
    w.at.get('far4')!.set(20, 0, 20);
    expect(passes(1, 10_000)).toBeGreaterThan(50);
    expect(library.interactions.first.state().stamps).toBe(2);
    library.dispose();
  });

  it("presses with the strength a running game's script wrote over the component's, the rest as authored", () => {
    const w = world();
    w.at.set('presser', new THREE.Vector3(3, 0, 0));
    w.comps.set('presser', { interactor: { radius: 0.5, strength: 1, recovery: 0 } });
    w.ids.push('presser');
    const written = new Map<string, { strength?: number }>();
    const view = new InteractorView({ ...w.deps, cameraTarget: () => null, written: (id) => written.get(id) }, null);
    view.gather(1 / 60);
    expect([view.stamps().count, view.stamps().packed[7]]).toEqual([1, 1]);
    written.set('presser', { strength: 0.25 });
    view.gather(1 / 60);
    expect(view.stamps().packed[7]).toBe(0.25);
    expect(view.stamps().packed[6]).toBe(0.5);
    // Whom a picture is about presses with the defaults, everybody who looks at it as well as its own player.
    const both = new InteractorView({ ...w.deps, interactors: () => [], targetsBeside: () => ['presser'] }, null);
    both.gather(1 / 60);
    expect(both.stamps().count).toBe(2);
    // Written down to nothing: it presses nothing.
    written.set('presser', { strength: 0 });
    view.gather(1 / 60);
    expect(view.stamps().count).toBe(0);
  });

  it("tells what presses with the stage's page time as the frame profiler measured it (frames, mean and largest ms), once a frame ran it", () => {
    const w = world();
    const view = new InteractorView(w.deps, null);
    view.gather(1 / 60);
    const field = new InteractionField();
    // Nothing presses and the field holds nothing: nothing to tell.
    expect(interactionDiagnostics([], field.state(), undefined)).toBeUndefined();
    const before = interactionDiagnostics(view.objects(), field.state(), undefined);
    expect(before?.objects.map((o) => o.id)).toEqual(['walker']);
    for (let f = 0; f < 3; f++) {
      threadProfiler.beginFrame();
      threadProfiler.begin(INTERACTION_SPAN);
      view.gather(1 / 60);
      threadProfiler.end(INTERACTION_SPAN);
      threadProfiler.endFrame();
    }
    const d = interactionDiagnostics(view.objects(), field.state(), undefined);
    expect(Object.keys(d!.pageTime!).sort()).toEqual(['frames', 'maxMs', 'meanMs']);
    expect(d!.pageTime!.frames).toBeGreaterThanOrEqual(3);
    expect(Number.isFinite(d!.pageTime!.meanMs) && d!.pageTime!.meanMs >= 0).toBe(true);
    expect(d!.pageTime!.maxMs).toBeGreaterThanOrEqual(d!.pageTime!.meanMs);
    expect(d!.field).toMatchObject({ live: false, stamps: 0 });
  });

  it('runs the GPU pass only while something changes or the window must follow, and holds nothing before anything presses', () => {
    const field = new InteractionField();
    const r = fakeRenderer();
    const none = stamps([]);
    for (let t = 0; t < 10; t++) expect(field.update(r, none, EYE, t / 60, 1 / 60)).toBe(false);
    expect([r.computes, field.bytes(), field.isLive()]).toEqual([0, 0, false]);
    // One object standing: a pass while it eases in (the stamps differ) and for its recovery after, then none.
    const one = stamps([{ x: 1, z: 1, r: 0.6, k: 1 }]);
    field.update(r, one, EYE, 1, 1 / 60);
    expect(r.computes).toBe(1);
    expect(r.copies).toBe(2);
    expect(field.isLive()).toBe(true);
    // Two RGBA half-float pairs of 256² (2 MiB) and the stamp buffer's 16 slots.
    expect(field.bytes()).toBe(2 * 2 * INTERACTION_TEXELS * INTERACTION_TEXELS * 8 + 16 * STAMP_FLOATS * 4);
    for (let t = 1; t < 3; t += 1 / 60) field.update(r, one, EYE, t, 1 / 60);
    const settled = r.computes;
    for (let t = 3; t < 4; t += 1 / 60) expect(field.update(r, one, EYE, t, 1 / 60)).toBe(false);
    expect(r.computes).toBe(settled);
    expect(field.isLive()).toBe(true);
    // The eye walks a cell: one pass to follow.
    field.update(r, one, [0.3, 1.7, 0], 4.1, 1 / 60);
    expect(r.computes).toBe(settled + 1);
    // It leaves: passes for its recovery, then the field turns off for readers.
    for (let t = 4.2; t < 5.6; t += 1 / 60) field.update(r, none, [0.3, 1.7, 0], t, 1 / 60);
    expect(field.isLive()).toBe(false);
    // Forty objects: the stamp buffer grows (no cap).
    const many = stamps(Array.from({ length: 40 }, (_, k) => ({ x: k, z: 0, r: 0.5, k: 1 })));
    field.update(r, many, EYE, 6, 1 / 60);
    expect(field.state().stamps).toBe(40);
    expect(field.bytes()).toBe(2 * 2 * INTERACTION_TEXELS * INTERACTION_TEXELS * 8 + 64 * STAMP_FLOATS * 4);
    // WebGL 2: no pass (its subjects bend through uniforms, `subject-bend.ts`).
    const gl = fakeRenderer(true);
    expect(new InteractionField().update(gl, many, EYE, 0, 1 / 60)).toBe(false);
    expect(gl.computes).toBe(0);
  });
});

describe('the field while its program is built between frames', () => {
  it('keeps what it holds, then presses what stood there meanwhile, however long the build took', async () => {
    const field = new InteractionField();
    const r = computeTestRenderer();
    const standing = stamps([{ x: 1, z: 1, r: 0.6, k: 1, recovery: 0.2 }]);
    let t = 0;
    const frames = (n: number, now = standing): boolean => {
      let changing = false;
      for (let k = 0; k < n; k++) changing = field.update(r as never, now, EYE, (t += 1 / 60), 1 / 60);
      return changing;
    };
    // Two seconds of frames, far past the recovery: nothing runs, and the field says it is not done.
    expect(frames(120)).toBe(true);
    expect([r.ran.length, field.isLive()]).toEqual([0, false]);
    await r.built();
    frames(1);
    expect([r.ran.length, field.isLive()]).toEqual([1, true]);
    // More than it has room for: the pass it has goes on, and the rest press once the larger one is there.
    const many = stamps(Array.from({ length: 20 }, (_, k) => ({ x: k, z: 0, r: 0.5, k: 1, recovery: 0.2 })));
    const count = (): number => (field as unknown as { u: { count: { value: number } } }).u.count.value;
    expect(frames(120, many)).toBe(true);
    expect([r.ran.length, count()]).toEqual([121, 16]);
    await r.built();
    frames(1, many);
    expect(count()).toBe(20);
    expect(new Set(r.ran).size).toBe(2);
    field.dispose();
  });
});

describe('the programs', () => {
  const foliage = (): { lib: ReturnType<typeof createMaterialLibrary>; mesh: THREE.Mesh } => {
    const lib = createMaterialLibrary({ loadTexture: async () => null });
    lib.setMaterials([{ materialId: 'grass', name: 'grass', shader: 'foliage', params: {}, textures: {} }]);
    const geometry = new THREE.PlaneGeometry(0.2, 0.8);
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(geometry.attributes['position']!.count * 4).fill(1), 4));
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
    lib.apply(mesh, { '*': 'grass' });
    return { lib, mesh };
  };

  it('foliage reads the field in its vertex stage on WebGPU (one program for any number of objects), no texture of it on WebGL 2', () => {
    const { lib, mesh } = foliage();
    const scene = litScene();
    scene.add(mesh);
    const before = wgslOf(wgslRenderer(), scene, mesh);
    lib.interaction.update(fakeRenderer(), stamps(Array.from({ length: 12 }, (_, k) => ({ x: k, z: 0, r: 0.5, k: 1 }))), EYE, 0, 1 / 60);
    expect(wgslOf(wgslRenderer(), scene, mesh)).toBe(before);
    expect(lib.interaction.reach(0.8, 0.2)).toBeCloseTo(1, 10);
    // Beside the wind's reads (all that WebGL 2 has) one of each of the field's two textures: at the stem's foot, for all of it.
    const gl = wgslOf(glslRenderer(), scene, mesh);
    expect((before.match(/textureSampleLevel/g) ?? []).length).toBe((gl.match(/textureLod\(/g) ?? []).length + 2);
    lib.dispose();
  });

  it('the pass scrolls, decays and stamps every object in one compute program', () => {
    const field = new InteractionField();
    field.update(fakeRenderer(), stamps([{ x: 1, z: 1, r: 0.6, k: 1 }]), EYE, 0, 1 / 60);
    const wgsl = computeWgsl((field as unknown as { work: { pass: N } }).work.pass);
    expect((wgsl.match(/textureStore/g) ?? []).length).toBe(2);
    expect((wgsl.match(/textureLoad/g) ?? []).length).toBe(2);
    expect(wgsl).toMatch(/for \(/);
    expect(wgsl).toMatch(/rgba16float/);
  });

  it('the wind sample is public and reads in a compute pass as in a material', () => {
    const lib = createMaterialLibrary({ loadTexture: async () => null });
    lib.setWindZones([{ key: 'z', zone: { shape: 'sphere', radius: 5, direction: [0, 1] }, matrix: new THREE.Matrix4().toArray() }]);
    lib.setViewEyes({ eyes: [0, 1, 0], count: 1 });
    const out = TSL.instancedArray(64, 'vec4');
    const pass = TSL.Fn(() => {
      const i = TSL.instanceIndex;
      out.element(i).assign(lib.windSample(TSL.vec2(TSL.float(i), 0)));
    })().compute(64, [64]);
    const wgsl = computeWgsl(pass);
    // The zones' map (two textures) and the gust pattern read with an explicit level, as the foliage's vertex stage does.
    expect((wgsl.match(/textureSampleLevel/g) ?? []).length).toBeGreaterThanOrEqual(4);
    lib.dispose();
  });
});
