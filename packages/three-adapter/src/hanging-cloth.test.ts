import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CharacterSkeleton } from './character-skeleton';
import type { ClothBodyDeps } from './cloth-bodies';
import { curtain, deepestIn, somebody, strandsOf, type Curtain, type CurtainShape } from './curtain-fixture';
import { HangingCloth } from './hanging-cloth';
import type { PoseViews } from './pose-seen';
import type { HierarchyPoser } from './render-graph';
import { HANGING_CASTER_KEY } from './shadow-casters';
import { SpringBones, type SpringView, type SpringWind } from './spring-bones';

/** A scene: what hangs in it, where its players look from, and who walks about. */
class Game {
  readonly nodes = new Map<string, Curtain>();
  readonly posedFromNow: string[] = [];
  readonly posers = new Map<string, HierarchyPoser>();
  /** Which of their meshes were marked as hanging by then. */
  readonly markedAsPosed: boolean[][] = [];
  readonly components = new Map<string, Record<string, unknown>>();
  readonly parents = new Map<string, string>();
  /** Where who presses stands. */
  readonly at = new Map<string, THREE.Vector3>();
  readonly eyes = [new THREE.Vector3(0, 1.6, 6)];
  /** How many lines their pictures have: so many that the least move shows. */
  lines = Number.POSITIVE_INFINITY;
  /** What the players' pictures show (null: everything). */
  views: PoseViews | null = null;
  subjects: string[] = [];
  wind: SpringWind | null = null;
  paused = false;
  seconds = 10;
  readonly deps: ClothBodyDeps = {
    matrix: (id, out) => {
      const p = this.at.get(id);
      if (p !== undefined) out.makeTranslation(p);
      return p !== undefined;
    },
    drawn: () => [],
    components: (id) => this.components.get(id) ?? { model: {} },
    interactors: () => this.at.keys(),
  };
  readonly hanging = new HangingCloth({
    graph: {
      node: (id: string) => this.nodes.get(id)?.scene,
      isHidden: () => false,
      ensureAnimated: (id: string) => {
        this.posedFromNow.push(id);
        const marks: boolean[] = [];
        this.nodes.get(id)?.scene.traverse((o) => void ((o as THREE.Mesh).isMesh === true && marks.push(o.userData[HANGING_CASTER_KEY] === true)));
        this.markedAsPosed.push(marks);
      },
      setPoser: (id: string, poser: HierarchyPoser | null) => void (poser === null ? this.posers.delete(id) : this.posers.set(id, poser)),
      world: { parentOf: (id: string) => this.parents.get(id) ?? null },
    } as never,
    pressing: { subjects: () => this.subjects, deps: this.deps },
  });

  /** The model of object `id` comes, hung at (x, 0, z). */
  hang(id: string, shape: CurtainShape = {}, x = 0, z = 0): Curtain {
    const c = curtain(shape);
    c.scene.position.set(x, 0, z);
    c.scene.updateMatrixWorld(true);
    this.nodes.set(id, c);
    this.hanging.attached(id, c.root);
    return c;
  }

  /** One picture shows only what is within `reach` of (x, 1, z), and nobody else's anything. */
  looksAt(x: number, z: number, reach = 3): void {
    const box = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const;
    const at = new THREE.Vector3(x, 1, z);
    const planes = box.map((n) => new THREE.Vector3(...n)).map((n) => new THREE.Plane().setFromNormalAndCoplanarPoint(n, at.clone().addScaledVector(n, -reach)));
    this.views = { frustums: [new THREE.Frustum(...planes)], keyCover: null, lights: [] };
  }

  walker(id = 'walker', x = 0.07, z = -1.5): THREE.Vector3 {
    const at = new THREE.Vector3(x, 0, z);
    this.at.set(id, at);
    this.components.set(id, { controller: { capsule: { radius: 0.3, height: 1.8, offset: [0, 0.9] } }, interactor: {} });
    return at;
  }

  draw(view: SpringView | null): void {
    this.hanging.begin(this.paused, view);
    this.hanging.swing(view, this.views);
    // (What the render graph does after the animation step.)
    for (const [id, poser] of this.posers) if (!this.hanging.rests(id)) poser.place();
  }

  frame(): void {
    this.seconds += 1 / 60;
    vi.stubGlobal('performance', { now: () => this.seconds * 1000 });
    const lenses = this.eyes.flatMap((e) => [e.x, e.y, e.z, Math.tan(Math.PI / 6)]);
    this.draw({ seconds: this.seconds, at: 0, held: 0, lenses, lines: this.lines, wind: this.wind });
  }

  play(seconds: number, each: (t: number) => void = () => {}): void {
    for (let f = 1; f <= Math.round(seconds * 60); f += 1) {
      each(f / 60);
      this.frame();
    }
  }
}

const breeze = (most: number, revision = 1, here: (x: number) => boolean = () => true): SpringWind => ({
  at: (x, _z, out) => void (out.x = 1, out.z = 0, out.amount = here(x) ? most : 0, out.turbulence = 0),
  most: (x) => (here(x) ? most : 0),
  revision,
});
const furthest = (c: Curtain): number => Math.max(...strandsOf(c).flat().map((p) => Math.abs(p.z - c.scene.position.z)));

describe('hanging cloth', () => {
  let steps = 0;
  beforeEach(() => {
    steps = 0;
    const update = SpringBones.prototype.update;
    vi.spyOn(SpringBones.prototype, 'update').mockImplementation(function (this: SpringBones, ...args) {
      steps += 1;
      update.apply(this, args);
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('is a model with spring joints that nothing plays', () => {
    const g = new Game();
    g.components.set('person', { model: {}, animator: {} });
    g.components.set('door', { model: {}, modelAnimation: {} });
    for (const id of ['curtain', 'person', 'door']) g.hang(id);
    const plain = curtain();
    delete plain.root.userData['thirdlight'];
    g.nodes.set('table', plain);
    g.hanging.attached('table', plain.root);
    expect(['curtain', 'person', 'door', 'table'].filter((id) => g.hanging.has(id))).toEqual(['curtain']);
    expect(g.posedFromNow).toEqual(['curtain']);
  });

  it('its meshes say that they are posed only as it swings, when they are taken in as posed and for as long as it hangs', () => {
    const g = new Game();
    const c = g.hang('curtain');
    const cloth = new THREE.Mesh(new THREE.PlaneGeometry(1, 2));
    c.root.add(cloth);
    g.hanging.attached('curtain', c.root);
    expect(g.markedAsPosed.at(-1)).toEqual([true]);
    g.hanging.detached('curtain');
    expect(cloth.userData[HANGING_CASTER_KEY]).toBeUndefined();
  });

  it('gives way to who walks through, and falls asleep again', () => {
    const g = new Game();
    const c = g.hang('curtain');
    const who = g.walker();
    let most = 0, deepest = 0;
    g.play(2.2, (t) => {
      who.z = 1.4 * t - 1.5;
      if (t < 0.2) return;
      deepest = Math.max(deepest, deepestIn(c, somebody(who.x, who.z)));
      most = Math.max(most, furthest(c));
    });
    expect(most).toBeGreaterThan(0.4);
    // (Before the frame that moves it: it is one step of the walk behind.)
    expect(deepest).toBeLessThan(0.05);
    expect(g.hanging.counts()).toMatchObject({ objects: 1, swinging: 1, joints: 40 });
    g.play(9);
    expect(g.hanging.awake.size).toBe(0);
    expect(g.hanging.rests('curtain')).toBe(true);
    expect(furthest(c)).toBeLessThan(0.02);
  });

  it('asleep it is not touched at all, however many there are', () => {
    const g = new Game();
    const all = Array.from({ length: 20 }, (_, i) => g.hang(`curtain ${i}`, {}, i * 4));
    const who = g.walker('walker', 0.07, -5);
    g.play(0.2);
    expect(g.hanging.awake.size).toBe(0);
    steps = 0;
    const placed = all.map((_, i) => vi.spyOn(g.posers.get(`curtain ${i}`)!, 'place'));
    // Somebody walks up to the first one, and through it.
    g.play(4.5, (t) => (who.z = 1.4 * t - 5));
    expect(placed[0]).toHaveBeenCalled();
    for (const s of placed.slice(1)) expect(s).not.toHaveBeenCalled();
    expect(steps).toBeGreaterThan(30);
    expect(steps).toBeLessThan(4.5 * 60);
    expect(g.hanging.counts()).toMatchObject({ objects: 20, swinging: 1 });
    for (let i = 1; i < 20; i += 1) expect(g.hanging.rests(`curtain ${i}`)).toBe(true);
  });

  it('wakes when the wind comes to it, and not for a wind elsewhere', () => {
    const g = new Game();
    const near = g.hang('near'), far = g.hang('far', {}, 40);
    g.play(0.2);
    expect(g.hanging.awake.size).toBe(0);
    g.wind = breeze(0.6, 2, (x) => x < 20);
    g.play(1);
    expect(Math.max(...strandsOf(near).flat().map((q) => q.x))).toBeGreaterThan(0.62);
    expect([...g.hanging.awake].map((c) => c.id)).toEqual(['near']);
    expect(furthest(far)).toBe(0);
    g.wind = breeze(0, 3);
    g.play(12);
    expect(g.hanging.awake.size).toBe(0);
  });

  it('is not moved by a wind its object keeps out', () => {
    const g = new Game();
    g.components.set('curtain', { model: { springs: { wind: 0 } } });
    g.hang('curtain');
    g.wind = breeze(1);
    g.play(0.2);
    expect(g.hanging.awake.size).toBe(0);
  });

  it('swings when its object is moved', () => {
    const g = new Game();
    const c = g.hang('curtain');
    g.play(0.2);
    g.play(0.5, (t) => {
      c.scene.position.z = 2 * t;
      c.scene.updateMatrixWorld(true);
      g.hanging.moved('curtain');
    });
    // Its hem is behind.
    expect(Math.min(...strandsOf(c).map((own) => own[4]!.z))).toBeLessThan(0.9);
    g.play(9);
    expect(g.hanging.awake.size).toBe(0);
    expect(furthest(c)).toBeLessThan(0.02);
  });

  it('goes by the player it is largest for, and is moved on once for all of them', () => {
    const g = new Game();
    g.eyes[0]!.set(0, 1.6, 60);
    g.hang('curtain');
    g.wind = breeze(0.6);
    g.play(0.2);
    steps = 0;
    g.play(0.2);
    expect(steps).toBe(0);
    // Another player comes close.
    g.eyes.push(new THREE.Vector3(0, 1.6, 6));
    g.play(0.2);
    expect(steps).toBe(12);
    g.eyes.pop();
    steps = 0;
    g.play(0.2);
    expect(steps).toBe(0);
  });

  it('waits while no picture shows it, and gives way at once to who stands in it by then', () => {
    const g = new Game();
    g.looksAt(100, 0);
    const c = g.hang('curtain');
    const who = g.walker('walker', 0.07, -3);
    g.play(0.2);
    steps = 0;
    g.play(3, (t) => (who.z = Math.min(0.05, 1.4 * t - 3)));
    expect(steps).toBe(0);
    expect(furthest(c)).toBe(0);
    g.looksAt(0, 0);
    g.play(0.1);
    expect(furthest(c)).toBeGreaterThan(0.25);
    expect(deepestIn(c, somebody(who.x, who.z))).toBeLessThan(0.02);
  });

  it('swings out behind who went through it and looks away', () => {
    const g = new Game();
    g.looksAt(0, 0);
    const c = g.hang('curtain');
    const who = g.walker();
    g.play(1.6, (t) => (who.z = 1.4 * t - 1.5));
    g.looksAt(0, 50);
    g.play(9, (t) => (who.z = 0.74 + 1.4 * t));
    expect(g.hanging.awake.size).toBe(0);
    g.looksAt(0, 0);
    g.play(0.1);
    expect(furthest(c)).toBeLessThan(0.02);
  });

  it('too small in the picture it waits as well: from further on for the wind than for somebody', () => {
    const g = new Game();
    g.hang('curtain');
    g.wind = breeze(0.6);
    const who = g.walker();
    g.play(0.2);
    g.eyes[0]!.set(0, 1.6, 60);
    steps = 0;
    g.play(0.2);
    expect(steps).toBe(0);
    who.z = -0.1;
    g.play(0.2);
    expect(steps).toBeGreaterThan(5);
    g.eyes[0]!.z = 400;
    steps = 0;
    g.hanging.cloths.get('curtain')!.touchedAt = -Infinity;
    g.play(0.2);
    expect(steps).toBe(0);
  });

  it('small in the picture it goes on thirty times a second at most, and hangs in the wind as a near one does; with somebody in it, in every frame', () => {
    const seen = [6, 25].map((z) => {
      const g = new Game();
      g.eyes[0]!.set(0, 1.6, z);
      const c = g.hang('curtain');
      g.hang('beside', {}, 3);
      g.wind = breeze(0.6);
      g.play(3);
      steps = 0;
      const moved: number[] = [];
      g.play(1, () => moved.push(g.hanging.counts().swinging));
      return { g, c, steps, moved };
    }) as [{ g: Game; c: Curtain; steps: number; moved: number[] }, { g: Game; c: Curtain; steps: number; moved: number[] }];
    const [near, far] = seen;
    expect(near.steps).toBe(120);
    expect(far.steps).toBeGreaterThanOrEqual(58);
    expect(far.steps).toBeLessThanOrEqual(62);
    // (The two take turns.)
    expect(Math.max(...far.moved)).toBe(1);
    const lean = (c: Curtain): number => Math.max(...strandsOf(c).flat().map((q) => q.x));
    expect(lean(near.c)).toBeGreaterThan(0.62);
    expect(Math.abs(lean(far.c) - lean(near.c))).toBeLessThan(0.02);
    const who = far.g.walker('walker', 0.07, -1.5);
    steps = 0;
    far.g.play(1.2, (t) => (who.z = 1.4 * t - 1.5));
    // The one beside it still goes on every other frame.
    expect(steps).toBeGreaterThan(72);
    expect(deepestIn(far.c, somebody(who.x, who.z))).toBeLessThan(0.05);
  });

  it('large in the picture and slow it goes on once what moved on it would show; fast, or with somebody in it, in every frame', () => {
    // A light wind that comes and goes over some ten seconds.
    const airs = (g: Game): SpringWind => ({ ...breeze(0.4), at: (_x, _z, out) => void (out.x = 1, out.z = 0, out.amount = 0.3 + 0.1 * Math.sin(g.seconds * 0.6), out.turbulence = 0) });
    const [every, seen] = [Number.POSITIVE_INFINITY, 1080].map((lines) => {
      const g = new Game();
      g.lines = lines;
      g.wind = airs(g);
      return { g, c: g.hang('curtain'), steps: 0 };
    }) as [{ g: Game; c: Curtain; steps: number }, { g: Game; c: Curtain; steps: number }];
    const both = (seconds: number, each: (t: number) => void = () => {}): number => {
      let apart = 0;
      every.steps = seen.steps = 0;
      for (let f = 1; f <= Math.round(seconds * 60); f += 1) {
        each(f / 60);
        for (const of of [every, seen]) {
          steps = 0;
          of.g.frame();
          of.steps += steps;
        }
        const there = strandsOf(every.c).flat();
        strandsOf(seen.c).flat().forEach((p, i) => (apart = Math.max(apart, p.distanceTo(there[i]!))));
      }
      return apart;
    };
    both(4);
    const pixel = (2 * 6 * Math.tan(Math.PI / 6)) / 1080;
    expect(both(8)).toBeLessThan(pixel);
    expect(every.steps).toBe(480);
    expect(seen.steps).toBeLessThan(320);
    // (Twenty times a second at least.)
    expect(seen.steps).toBeGreaterThanOrEqual(158);
    const who = [every, seen].map(({ g }) => g.walker('walker', 0.07, -1.5));
    both(1.2, (t) => who.forEach((w) => (w.z = 1.4 * t - 1.5)));
    expect(seen.steps).toBeGreaterThanOrEqual(60);
    expect(deepestIn(seen.c, somebody(who[1]!.x, who[1]!.z))).toBeLessThan(0.05);
  });

  it('is not pushed by its own object, nor by what it hangs on', () => {
    const g = new Game();
    const c = g.hang('curtain');
    g.parents.set('curtain', 'cart');
    g.walker('cart', 0, 0);
    g.at.set('curtain', new THREE.Vector3());
    g.components.set('curtain', { model: {}, characterBody: {}, interactor: {} });
    g.play(0.5);
    expect(furthest(c)).toBe(0);
    g.walker('walker', 0.07, 0.05);
    g.play(0.5);
    expect(furthest(c)).toBeGreaterThan(0.25);
  });

  it('hangs as it was made while no game runs, and stands still while it is paused', () => {
    const g = new Game();
    const c = g.hang('curtain');
    g.wind = breeze(1);
    g.draw(null);
    expect(g.hanging.rests('curtain')).toBe(false);
    g.draw(null);
    expect(g.hanging.rests('curtain')).toBe(true);
    expect(furthest(c)).toBe(0);
    g.play(1);
    const before = strandsOf(c).flat();
    g.paused = true;
    g.play(1);
    strandsOf(c).flat().forEach((q, i) => expect(q.distanceTo(before[i]!)).toBeLessThan(1e-9));
  });

  it('looks for nobody while none of it gives way', () => {
    const g = new Game();
    const seen = vi.spyOn(g.deps, 'components');
    g.hang('banner', { touch: false });
    g.walker();
    g.wind = breeze(0.6);
    g.play(0.2);
    expect(seen.mock.calls.some(([id]) => id === 'walker')).toBe(false);
    g.hang('curtain', {}, 5);
    g.play(0.1);
    expect(seen.mock.calls.some(([id]) => id === 'walker')).toBe(true);
  });

  it('looks for nobody where the largest of it is too small to give way, and for whoever comes nearer at once', () => {
    const g = new Game();
    const asked = vi.spyOn(g.deps, 'components');
    const looksFor = (id: string): boolean => {
      asked.mockClear();
      g.play(0.1);
      return asked.mock.calls.some(([who]) => who === id);
    };
    const c = g.hang('curtain');
    const who = g.walker('walker', 0.07, -200);
    expect(looksFor('walker')).toBe(false);
    who.z = -40;
    expect(looksFor('walker')).toBe(true);
    who.z = -0.1;
    g.play(0.5);
    expect(deepestIn(c, somebody(who.x, who.z))).toBeLessThan(0.05);
    g.eyes[0]!.z = 200;
    expect(looksFor('walker')).toBe(false);
    // Another player stands before it.
    g.eyes.push(new THREE.Vector3(0, 1.6, 6));
    expect(looksFor('walker')).toBe(true);
    // A larger one gives way from further off.
    g.eyes.pop();
    g.hang('sail', { width: 20, length: 9, rail: 9 }, 40);
    g.play(0.1);
    expect(looksFor('walker')).toBe(true);
  });

  it('hangs just as joints that are turned themselves would, on an object that moves too, and leaves its own at rest', () => {
    const g = new Game();
    g.wind = breeze(1);
    const c = g.hang('curtain');
    const twin = curtain();
    const springs = SpringBones.of(twin.root)!;
    let seconds = 0, last = g.seconds;
    g.play(3, (t) => {
      if (t > 1 && t < 2) {
        c.scene.position.x = twin.scene.position.x = Math.sin(t - 1);
        c.scene.rotation.y = twin.scene.rotation.y = t - 1;
        for (const at of [c, twin]) {
          at.scene.updateMatrix();
          at.scene.matrixWorld.copy(at.scene.matrix);
        }
        g.hanging.moved('curtain');
      }
      // (It is moved on by the time gone by since the frame before: the first has none.)
      if (t > 1.5 / 60) {
        seconds += g.seconds - last;
        springs.restore();
        springs.update(seconds, {}, { x: 5, z: 0, turbulence: 0 });
      }
      last = g.seconds;
    });
    const at = strandsOf(c).flat(), as = strandsOf(twin).flat();
    expect(furthest(c)).toBeLessThan(1);
    expect(Math.max(...at.map((p, i) => p.distanceTo(as[i]!)))).toBeLessThan(1e-3);
    expect(Math.max(...at.map((p, i) => p.distanceTo(strandsOf(curtain()).flat()[i]!)))).toBeGreaterThan(0.1);
    for (const b of c.strips.flat()) expect(b.quaternion.angleTo(new THREE.Quaternion())).toBe(0);
  });

  it('gives its skeleton the matrices its joints would, and its joints back to three when it is gone', () => {
    const g = new Game();
    g.wind = breeze(1);
    const c = curtain();
    const bones = c.strips.flat();
    c.scene.updateMatrixWorld(true);
    const skeleton = new CharacterSkeleton([...bones], bones.map((b) => b.matrixWorld.clone().invert()));
    const cloth = new THREE.SkinnedMesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 1, 0], 3)), new THREE.MeshBasicMaterial());
    cloth.geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([0, 0, 0, 0], 4)).setAttribute('skinWeight', new THREE.Float32BufferAttribute([1, 0, 0, 0], 4));
    c.root.add(cloth);
    cloth.bind(skeleton, new THREE.Matrix4());
    g.nodes.set('curtain', c);
    g.hanging.attached('curtain', c.root);
    g.play(2);
    const given = new Float32Array(bones.length * 16), own = new Float32Array(bones.length * 16);
    skeleton.write(given, 0);
    skeleton.settle();
    bones.forEach((b, i) => new THREE.Matrix4().multiplyMatrices(b.matrixWorld, skeleton.boneInverses[i]!).toArray(own, i * 16));
    expect(Math.max(...own.map((v, i) => Math.abs(v - given[i]!)))).toBeLessThan(1e-6);
    expect(Math.max(...own.map((v, i) => Math.abs(v - ((i % 16) % 5 === 0 ? 1 : 0))))).toBeGreaterThan(0.1);
    g.hanging.detached('curtain');
    expect(g.posers.size).toBe(0);
    c.scene.updateMatrixWorld(true);
    skeleton.write(own, 0);
    expect(Math.max(...own.map((v, i) => Math.abs(v - ((i % 16) % 5 === 0 ? 1 : 0))))).toBeLessThan(1e-6);
  });

  it('is bounded as far as it can swing, and gone with its model', () => {
    const g = new Game();
    const c = curtain();
    const geometry = new THREE.PlaneGeometry(1.2, 2).translate(0, 1.1, 0);
    const mesh = new THREE.SkinnedMesh(geometry);
    mesh.position.set(0, 0.5, 0);
    c.root.add(mesh);
    c.scene.updateMatrixWorld(true);
    g.nodes.set('curtain', c);
    g.hanging.attached('curtain', c.root);
    const sphere = mesh.boundingSphere!.clone().applyMatrix4(mesh.matrixWorld);
    for (const x of [-0.6, 0.6]) for (const way of [[0, 0, 2], [0, 0, -2], [0, -2, 0], [0, 2, 0], [2, 0, 0], [-2, 0, 0]] as const) {
      expect(sphere.containsPoint(new THREE.Vector3(x + way[0], 2.1 + way[1], way[2]))).toBe(true);
    }
    expect(sphere.radius).toBeLessThan(3.5);
    g.hanging.detached('curtain');
    expect(g.hanging.has('curtain')).toBe(false);
    expect(g.hanging.cloths.size).toBe(0);
    g.play(0.1);
    expect(g.hanging.counts()).toEqual({ objects: 0, swinging: 0, joints: 0, touched: 0 });
  });
});
