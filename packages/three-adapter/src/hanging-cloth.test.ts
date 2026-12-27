import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ClothBodyDeps } from './cloth-bodies';
import { curtain, deepestIn, somebody, strandsOf, type Curtain, type CurtainShape } from './curtain-fixture';
import { HangingCloth, HangingPicture } from './hanging-cloth';
import type { PoseViews } from './pose-seen';
import { SpringBones, type SpringView, type SpringWind } from './spring-bones';

/** One player's picture of the scene: its own instances, its own view. */
class Picture {
  readonly nodes = new Map<string, Curtain>();
  readonly posedFromNow: string[] = [];
  readonly hidden = new Set<string>();
  readonly eye = new THREE.Vector3(0, 1.6, 6);
  /** What it sees (null: everything). */
  views: PoseViews | null = null;
  readonly hanging: HangingPicture;

  constructor(readonly game: Game) {
    this.hanging = new HangingPicture(game.page, {
      graph: {
        node: (id: string) => this.nodes.get(id)?.scene,
        isHidden: (id: string) => this.hidden.has(id),
        ensureAnimated: (id: string) => void this.posedFromNow.push(id),
        world: { parentOf: (id: string) => game.parents.get(id) ?? null },
      } as never,
      pressing: { subjects: () => game.subjects, deps: game.deps },
    });
  }

  /** The model of object `id` comes, hung at (x, 0, z). */
  hang(id: string, shape: CurtainShape = {}, x = 0, z = 0): Curtain {
    const c = curtain(shape);
    c.scene.position.set(x, 0, z);
    c.scene.updateMatrixWorld(true);
    this.nodes.set(id, c);
    this.hanging.attached(id, c.root);
    return c;
  }

  draw(view: SpringView | null): void {
    this.hanging.begin(this.game.paused);
    this.hanging.swing(view, this.views);
  }

  /** Sees only what is within `reach` of (x, 1, z). */
  looksAt(x: number, z: number, reach = 3): void {
    const box = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const;
    const at = new THREE.Vector3(x, 1, z);
    this.views = { frustum: new THREE.Frustum(...box.map((n) => new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(...n), at.clone().addScaledVector(new THREE.Vector3(...n), -reach)))), keyCover: null, lights: [] };
  }
}

class Game {
  readonly page = new HangingCloth();
  readonly components = new Map<string, Record<string, unknown>>();
  readonly parents = new Map<string, string>();
  /** Where who presses stands. */
  readonly at = new Map<string, THREE.Vector3>();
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
  private readonly pictures: Picture[] = [];

  picture(): Picture {
    const p = new Picture(this);
    this.pictures.push(p);
    return p;
  }

  walker(id = 'walker', x = 0.07, z = -1.5): THREE.Vector3 {
    const at = new THREE.Vector3(x, 0, z);
    this.at.set(id, at);
    this.components.set(id, { controller: { capsule: { radius: 0.3, height: 1.8, offset: [0, 0.9] } }, interactor: {} });
    return at;
  }

  frame(): void {
    this.seconds += 1 / 60;
    vi.stubGlobal('performance', { now: () => this.seconds * 1000 });
    for (const p of this.pictures) p.draw({ seconds: this.seconds, at: 0, held: 0, eye: p.eye, tanHalf: Math.tan(Math.PI / 6), wind: this.wind });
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
    const g = new Game(), p = g.picture();
    g.components.set('person', { model: {}, animator: {} });
    g.components.set('door', { model: {}, modelAnimation: {} });
    for (const id of ['curtain', 'person', 'door']) p.hang(id);
    const plain = curtain();
    delete plain.root.userData['thirdlight'];
    p.nodes.set('table', plain);
    p.hanging.attached('table', plain.root);
    expect(['curtain', 'person', 'door', 'table'].filter((id) => p.hanging.has(id))).toEqual(['curtain']);
    expect(p.posedFromNow).toEqual(['curtain']);
  });

  it('gives way to who walks through, and falls asleep again', () => {
    const g = new Game(), p = g.picture();
    const c = p.hang('curtain');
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
    expect(p.hanging.counts()).toMatchObject({ objects: 1, swinging: 1, joints: 40 });
    g.play(9);
    expect(g.page.awake.size).toBe(0);
    expect(p.hanging.rests('curtain')).toBe(true);
    expect(furthest(c)).toBeLessThan(0.02);
  });

  it('asleep it is not touched at all, however many there are', () => {
    const g = new Game(), p = g.picture();
    const all = Array.from({ length: 20 }, (_, i) => p.hang(`curtain ${i}`, {}, i * 4));
    const who = g.walker('walker', 0.07, -5);
    g.play(0.2);
    expect(g.page.awake.size).toBe(0);
    steps = 0;
    const turned = all.map((c) => c.strips.flat().map((b) => vi.spyOn(b.quaternion, 'copy')));
    // Somebody walks up to the first one, and through it.
    g.play(4.5, (t) => (who.z = 1.4 * t - 5));
    expect(turned[0]!.some((s) => s.mock.calls.length > 0)).toBe(true);
    for (const own of turned.slice(1)) for (const s of own) expect(s).not.toHaveBeenCalled();
    expect(steps).toBeGreaterThan(30);
    expect(steps).toBeLessThan(4.5 * 60);
    expect(p.hanging.counts()).toMatchObject({ objects: 20, swinging: 1 });
    for (let i = 1; i < 20; i += 1) expect(p.hanging.rests(`curtain ${i}`)).toBe(true);
  });

  it('wakes when the wind comes to it, and not for a wind elsewhere', () => {
    const g = new Game(), p = g.picture();
    const near = p.hang('near'), far = p.hang('far', {}, 40);
    g.play(0.2);
    expect(g.page.awake.size).toBe(0);
    g.wind = breeze(0.6, 2, (x) => x < 20);
    g.play(1);
    expect(Math.max(...strandsOf(near).flat().map((q) => q.x))).toBeGreaterThan(0.62);
    expect([...g.page.awake].map((c) => c.id)).toEqual(['near']);
    expect(furthest(far)).toBe(0);
    g.wind = breeze(0, 3);
    g.play(12);
    expect(g.page.awake.size).toBe(0);
  });

  it('is not moved by a wind its object keeps out', () => {
    const g = new Game(), p = g.picture();
    g.components.set('curtain', { model: { springs: { wind: 0 } } });
    p.hang('curtain');
    g.wind = breeze(1);
    g.play(0.2);
    expect(g.page.awake.size).toBe(0);
  });

  it('swings when its object is moved', () => {
    const g = new Game(), p = g.picture();
    const c = p.hang('curtain');
    g.play(0.2);
    g.play(0.5, (t) => {
      c.scene.position.z = 2 * t;
      c.scene.updateMatrixWorld(true);
      p.hanging.moved('curtain');
    });
    // Its hem is behind.
    expect(Math.min(...strandsOf(c).map((own) => own[4]!.z))).toBeLessThan(0.9);
    g.play(9);
    expect(g.page.awake.size).toBe(0);
    expect(furthest(c)).toBeLessThan(0.02);
  });

  it('is the same cloth in every picture, moved on once', () => {
    const g = new Game(), one = g.picture(), two = g.picture();
    const a = one.hang('curtain'), b = two.hang('curtain');
    const late = g.picture();
    const who = g.walker();
    const same = (x: Curtain, y: Curtain): number => {
      const other = strandsOf(y).flat();
      return Math.max(...strandsOf(x).flat().map((p, i) => p.distanceTo(other[i]!)));
    };
    let apart = 0;
    g.play(1.2, (t) => {
      who.z = 1.4 * t - 1.5;
      apart = Math.max(apart, same(a, b));
    });
    expect(furthest(a)).toBeGreaterThan(0.3);
    expect(apart).toBeLessThan(1e-9);
    // A player joins: their picture shows it as it hangs now.
    const c = late.hang('curtain');
    g.play(0.1);
    expect(same(a, c)).toBeLessThan(1e-9);
    // The first player leaves: it goes on for the others.
    one.hanging.dispose();
    g.play(9, (t) => (who.z = 0.18 + 1.4 * t));
    expect(same(b, c)).toBeLessThan(1e-9);
    expect(furthest(b)).toBeLessThan(0.02);
    expect(g.page.awake.size).toBe(0);
  });

  it('waits while no picture shows it, and gives way at once to who stands in it by then', () => {
    const g = new Game(), p = g.picture();
    p.looksAt(100, 0);
    const c = p.hang('curtain');
    const who = g.walker('walker', 0.07, -3);
    g.play(0.2);
    steps = 0;
    g.play(3, (t) => (who.z = Math.min(0.05, 1.4 * t - 3)));
    expect(steps).toBe(0);
    expect(furthest(c)).toBe(0);
    p.looksAt(0, 0);
    g.play(0.1);
    expect(furthest(c)).toBeGreaterThan(0.25);
    expect(deepestIn(c, somebody(who.x, who.z))).toBeLessThan(0.02);
  });

  it('swings out behind who went through it and looks away', () => {
    const g = new Game(), p = g.picture();
    p.looksAt(0, 0);
    const c = p.hang('curtain');
    const who = g.walker();
    g.play(1.6, (t) => (who.z = 1.4 * t - 1.5));
    p.looksAt(0, 50);
    g.play(9, (t) => (who.z = 0.74 + 1.4 * t));
    expect(g.page.awake.size).toBe(0);
    p.looksAt(0, 0);
    g.play(0.1);
    expect(furthest(c)).toBeLessThan(0.02);
  });

  it('too small in the picture it waits as well: from further on for the wind than for somebody', () => {
    const g = new Game(), p = g.picture();
    p.hang('curtain');
    g.wind = breeze(0.6);
    const who = g.walker();
    g.play(0.2);
    p.eye.set(0, 1.6, 60);
    steps = 0;
    g.play(0.2);
    expect(steps).toBe(0);
    who.z = -0.1;
    g.play(0.2);
    expect(steps).toBeGreaterThan(5);
    p.eye.z = 400;
    steps = 0;
    g.page.cloths.get('curtain')!.touchedAt = -Infinity;
    g.play(0.2);
    expect(steps).toBe(0);
  });

  it('is not pushed by its own object, nor by what it hangs on', () => {
    const g = new Game(), p = g.picture();
    const c = p.hang('curtain');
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
    const g = new Game(), p = g.picture();
    const c = p.hang('curtain');
    g.wind = breeze(1);
    p.draw(null);
    expect(p.hanging.rests('curtain')).toBe(false);
    p.draw(null);
    expect(p.hanging.rests('curtain')).toBe(true);
    expect(furthest(c)).toBe(0);
    g.play(1);
    const before = strandsOf(c).flat();
    g.paused = true;
    g.play(1);
    strandsOf(c).flat().forEach((q, i) => expect(q.distanceTo(before[i]!)).toBeLessThan(1e-9));
  });

  it('looks for nobody while none of it gives way', () => {
    const g = new Game(), p = g.picture();
    const seen = vi.spyOn(g.deps, 'components');
    p.hang('banner', { touch: false });
    g.walker();
    g.wind = breeze(0.6);
    g.play(0.2);
    expect(seen.mock.calls.some(([id]) => id === 'walker')).toBe(false);
    p.hang('curtain', {}, 5);
    g.play(0.1);
    expect(seen.mock.calls.some(([id]) => id === 'walker')).toBe(true);
  });

  it('is bounded as far as it can swing, and gone with its model', () => {
    const g = new Game(), p = g.picture();
    const c = curtain();
    const geometry = new THREE.PlaneGeometry(1.2, 2).translate(0, 1.1, 0);
    const mesh = new THREE.SkinnedMesh(geometry);
    mesh.position.set(0, 0.5, 0);
    c.root.add(mesh);
    c.scene.updateMatrixWorld(true);
    p.nodes.set('curtain', c);
    p.hanging.attached('curtain', c.root);
    const sphere = mesh.boundingSphere!.clone().applyMatrix4(mesh.matrixWorld);
    for (const x of [-0.6, 0.6]) for (const way of [[0, 0, 2], [0, 0, -2], [0, -2, 0], [0, 2, 0], [2, 0, 0], [-2, 0, 0]] as const) {
      expect(sphere.containsPoint(new THREE.Vector3(x + way[0], 2.1 + way[1], way[2]))).toBe(true);
    }
    expect(sphere.radius).toBeLessThan(3.5);
    p.hanging.detached('curtain');
    expect(p.hanging.has('curtain')).toBe(false);
    expect(g.page.cloths.size).toBe(0);
    g.play(0.1);
    expect(p.hanging.counts()).toEqual({ objects: 0, swinging: 0, joints: 0, touched: 0 });
  });
});
