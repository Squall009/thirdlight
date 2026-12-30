import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { ClothBodies, type ClothBodyDeps } from './cloth-bodies';
import type { TouchBody } from './spring-touch';

interface Thing {
  components: Record<string, unknown>;
  readonly at: THREE.Vector3;
  readonly turn: THREE.Euler;
  readonly size: THREE.Vector3;
  readonly drawn: THREE.Object3D[];
}

const EVERYWHERE = new THREE.Box3(new THREE.Vector3(-1e3, -1e3, -1e3), new THREE.Vector3(1e3, 1e3, 1e3));

/** A scene of things that press, and how often what one of them draws was looked at. */
class World {
  readonly bodies = new ClothBodies();
  readonly things = new Map<string, Thing>();
  readonly written = new Map<string, { strength?: number }>();
  subjects: string[] = [];
  /** From how far along x on nothing gives way (m). */
  reach = Number.POSITIVE_INFINITY;
  /** How far from their objects they are drawn. */
  readonly astray = new Map<string, readonly [number, number]>();
  looked = 0;

  private readonly deps: ClothBodyDeps = {
    matrix: (id, out) => {
      const t = this.things.get(id);
      if (t === undefined) return false;
      out.compose(t.at, new THREE.Quaternion().setFromEuler(t.turn), t.size);
      return true;
    },
    drawn: (id) => {
      this.looked += 1;
      return this.things.get(id)?.drawn ?? [];
    },
    components: (id) => this.things.get(id)?.components,
    interactors: () => [...this.things].filter(([, t]) => t.components['interactor'] !== undefined).map(([id]) => id),
    written: (id) => this.written.get(id) as never,
  };

  /** An object with an interactor at (x, 0, z); `box`: what it draws, a box standing on its origin. */
  put(id: string, components: Record<string, unknown>, x = 0, z = 0, box?: THREE.Object3D): Thing {
    const thing = { components: { interactor: {}, ...components }, at: new THREE.Vector3(x, 0, z), turn: new THREE.Euler(), size: new THREE.Vector3(1, 1, 1), drawn: box === undefined ? [] : [box] };
    this.things.set(id, thing);
    return thing;
  }

  frame(): void {
    for (const t of this.things.values()) for (const o of t.drawn) {
      o.matrix.compose(t.at, new THREE.Quaternion().setFromEuler(t.turn), t.size);
      o.matrixWorld.copy(o.matrix);
      for (const c of o.children) c.matrixWorld.multiplyMatrices(o.matrixWorld, c.matrix);
    }
    this.bodies.look(this.deps, this.subjects, 1 / 60, (at) => at.x > this.reach, (id, out) => void out.set(this.astray.get(id)?.[0] ?? 0, 0, this.astray.get(id)?.[1] ?? 0));
  }

  of(id: string): TouchBody[] {
    const out: TouchBody[] = [];
    this.bodies.within(EVERYWHERE, (who) => who !== id, out);
    return out;
  }

  stirred(): THREE.Box3[] {
    const out: THREE.Box3[] = [];
    this.bodies.stirred((b) => out.push(b.clone()));
    return out;
  }
}

/** What an object draws: a box of this size that stands on its origin; with bones, a figure's. */
function drawn(x: number, y: number, z: number, bones = false): THREE.Object3D {
  const geometry = new THREE.BoxGeometry(x, y, z).translate(0, y / 2, 0);
  const mesh = bones ? new THREE.SkinnedMesh(geometry) : new THREE.Mesh(geometry);
  mesh.updateMatrix();
  return new THREE.Group().add(mesh);
}

/** Half of how large a body is over the ground, across and along (m). */
const half = (b: TouchBody): number[] => [b.flat!.side + b.radius, b.flat!.along + b.radius].map((v) => Math.round(v * 1e6) / 1e6);

describe('who cloth gives way to', () => {
  it('is as wide and tall as the body itself, not as its interactor', () => {
    const w = new World();
    w.put('player', { controller: { capsule: { radius: 0.35, height: 1.6, offset: [0, 0.8] } }, interactor: { radius: 2 } }, 1, 2);
    w.put('guard', { characterBody: { capsule: { radius: 0.4, height: 2, offset: [0, 1] } } }, 5, 0);
    w.frame();
    const [player] = w.of('player'), [guard] = w.of('guard');
    expect([player!.radius, player!.height]).toEqual([0.35, 1.6]);
    // From its feet up.
    expect(player!.to.toArray()).toEqual([1, 0, 2]);
    expect([guard!.radius, guard!.height]).toEqual([0.4, 2]);
  });

  it('goes the way it went since the last frame, but not across a jump', () => {
    const w = new World();
    const p = w.put('player', { controller: {} });
    w.frame();
    p.at.x = 0.2;
    w.frame();
    expect([w.of('player')[0]!.from.x, w.of('player')[0]!.to.x]).toEqual([0, 0.2]);
    p.at.x = 50;
    w.frame();
    expect([w.of('player')[0]!.from.x, w.of('player')[0]!.to.x]).toEqual([50, 50]);
    w.frame();
    expect(w.of('player')[0]!.from.x).toBe(50);
  });

  it('is the box of what an object draws where nothing says its size, and as large as that when it lies', () => {
    const w = new World();
    w.put('crate', {}, 0, 0, drawn(1, 0.8, 0.6)).size.set(2, 2, 2);
    w.put('fallen', {}, 10, 0, drawn(0.5, 2, 0.5)).turn.x = Math.PI / 2;
    w.frame();
    expect(half(w.of('crate')[0]!)).toEqual([1, 0.6]);
    expect(w.of('crate')[0]!.height).toBeCloseTo(1.6, 5);
    expect(half(w.of('fallen')[0]!)).toEqual([0.25, 1]);
    expect(w.of('fallen')[0]!.height).toBeCloseTo(0.5, 5);
  });

  it('is as wide as somebody that tall when a figure\'s arms are out to its sides at rest', () => {
    const w = new World();
    w.put('figure', {}, 5, 0, drawn(1.6, 1.8, 0.4, true));
    w.frame();
    expect(half(w.of('figure')[0]!)).toEqual([0.3, 0.3]);
    expect(w.of('figure')[0]!.height).toBeCloseTo(1.8, 5);
  });

  it('is round where what it draws is: a barrel with its hoops, and a ball, the same however it rolls', () => {
    const w = new World();
    const barrel = new THREE.Group().add(new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.3, 1, 24).translate(0, 0.5, 0)), new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 0.05, 24).translate(0, 0.8, 0)));
    w.put('barrel', {}, 0, 0, barrel);
    const ball = w.put('ball', {}, 5, 0, new THREE.Group().add(new THREE.Mesh(new THREE.SphereGeometry(0.5))));
    for (const turn of [0, 0.7, 2]) {
      ball.turn.set(turn, 0, turn / 2);
      w.frame();
      const [b] = w.of('ball');
      expect(b!.radius).toBeCloseTo(0.5, 2);
      expect(b!.height).toBeCloseTo(1, 2);
      expect([b!.flat!.side, b!.flat!.along]).toEqual([0, 0]);
    }
    expect(w.of('barrel')[0]!.radius).toBeCloseTo(0.4, 2);
    expect(w.of('barrel')[0]!.flat!.side).toBeCloseTo(0, 2);
  });

  it('is as long as it is, turned as it stands, and turns the shorter way', () => {
    const w = new World();
    const cow = w.put('cow', { characterBody: { capsule: { radius: 0.4, height: 1.4, offset: [0, 0.7] }, length: 2.4 } }, 3, 0);
    cow.turn.y = Math.PI / 2;
    w.frame();
    const [b] = w.of('cow');
    expect(b!.radius).toBeCloseTo(0.4, 5);
    expect(b!.flat!.along).toBeCloseTo(0.8, 5);
    expect(b!.flat!.now).toBeCloseTo(Math.PI / 2, 5);
    const [there] = w.stirred();
    expect([there!.min.x, there!.max.x, there!.min.z, there!.max.z].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([1.8, 4.2, -0.4, 0.4]);
    // From just before half about to just after it: a little, not nearly all the way round.
    cow.turn.y = Math.PI - 0.1;
    w.frame();
    cow.turn.y = Math.PI + 0.1;
    w.frame();
    expect(Math.abs(w.of('cow')[0]!.flat!.now - w.of('cow')[0]!.flat!.was)).toBeCloseTo(0.2, 5);
  });

  it('has hands at its sides, and reaches ahead and behind as far as they and its feet do at its pace', () => {
    const w = new World();
    const p = w.put('player', { controller: { capsule: { radius: 0.3, height: 1.8, offset: [0, 0.9] } } });
    const go = (speed: number, frames: number): TouchBody => {
      for (let f = 0; f < frames; f += 1) {
        p.at.x += speed / 60;
        w.frame();
      }
      const all = w.of('player');
      expect(all).toHaveLength(2);
      expect(all[0]).toMatchObject({ radius: 0.3, flat: { side: 0, along: 0 } });
      return all[1]!;
    };
    const reach = (b: TouchBody): number => b.flat!.along + b.radius;
    // As a figure of 1.8 m was measured: its hands are up to 0.38 m from its middle when they hang at its sides, …
    const stands = go(0, 2);
    expect(reach(stands)).toBeCloseTo(0.375, 5);
    expect(stands.height).toBeCloseTo(1.116, 5);
    // … a walk's step is 0.57 m long, and a run's 0.66 m, with the hands up to 1.45 m high.
    const walks = go(1.6, 60);
    expect(reach(walks)).toBeCloseTo(0.57, 2);
    expect(walks.radius).toBeCloseTo(0.375, 5);
    expect(walks.height).toBeCloseTo(1.116, 5);
    expect(Math.abs(Math.sin(walks.flat!.now))).toBeCloseTo(1, 5);
    const runs = go(6, 60);
    expect(reach(runs)).toBeCloseTo(0.66, 5);
    expect(runs.height).toBeCloseTo(1.44, 5);
    expect(reach(go(0, 60))).toBeCloseTo(0.375, 5);
    w.frame();
    expect(w.stirred()).toHaveLength(0);
  });

  it('has none where nobody has: an animal, a cart, what only hovers', () => {
    const w = new World();
    const things = [
      w.put('cow', { characterBody: { capsule: { radius: 0.4, height: 1.4, offset: [0, 0.7] }, length: 2.4 } }),
      w.put('cart', {}, 0, 5, drawn(0.6, 1.1, 0.6)),
      w.put('drone', { controller: { capsule: { radius: 0.3, height: 0.7, offset: [0, 0.35] } } }, 0, 10),
    ];
    for (let f = 0; f < 60; f += 1) {
      for (const t of things) t.at.x += 1.6 / 60;
      w.frame();
    }
    for (const id of ['cow', 'cart', 'drone']) expect(w.of(id)).toHaveLength(1);
  });

  it('is where it is drawn, and does not sway with every breath', () => {
    const w = new World();
    w.put('player', { controller: { capsule: { radius: 0.3, height: 1.8, offset: [0, 0.9] } } }, 2, 3);
    w.frame();
    // A stop takes the figure a step further than its object.
    for (let f = 1; f <= 20; f += 1) {
      w.astray.set('player', [0, 0.01 * f]);
      w.frame();
      expect(w.stirred().length).toBeGreaterThan(f === 1 ? -1 : 0);
    }
    const [there] = w.of('player');
    expect(there!.to.x).toBe(2);
    expect(there!.to.z).toBeCloseTo(3.19, 5);
    for (let f = 0; f < 60; f += 1) w.frame();
    for (let f = 0; f < 60; f += 1) {
      w.astray.set('player', [0.008 * Math.sin(f / 9), 0.19]);
      w.frame();
      expect(w.stirred()).toHaveLength(0);
    }
    expect(w.of('player')[0]!.to.z).toBeCloseTo(3.19, 5);
  });

  it('is nobody without strength, set or written by a script, and nobody who is not there', () => {
    const w = new World();
    w.put('ghost', { controller: {}, interactor: { strength: 0 } });
    w.put('player', { controller: {} });
    w.subjects = ['nobody'];
    w.frame();
    expect(w.of('ghost')).toHaveLength(0);
    expect(w.of('player')).toHaveLength(2);
    w.written.set('player', { strength: 0 });
    w.written.set('ghost', { strength: 1 });
    w.frame();
    expect(w.of('player')).toHaveLength(0);
    expect(w.of('ghost')).toHaveLength(2);
  });

  it('is a view\'s subject without an interactor, once', () => {
    const w = new World();
    const p = w.put('player', { controller: {} });
    p.components = { controller: {} };
    w.frame();
    expect(w.of('player')).toHaveLength(0);
    w.subjects = ['player', 'player'];
    w.frame();
    expect(w.of('player')).toHaveLength(2);
  });

  it('stirs what is where it comes, goes and was, and nothing while it stands', () => {
    const w = new World();
    const p = w.put('player', { controller: { capsule: { radius: 0.3, height: 0.7, offset: [0, 0.35] } } });
    w.frame();
    expect(w.stirred()).toHaveLength(1);
    w.frame();
    expect(w.stirred()).toHaveLength(0);
    p.at.x = 1;
    w.frame();
    const [way] = w.stirred();
    expect([way!.min.x, way!.max.x, way!.min.y, way!.max.y].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([-0.3, 1.3, 0, 0.7]);
    p.at.x = 100;
    w.frame();
    expect(w.stirred().some((b) => b.min.x < 1 && b.max.x > 1)).toBe(true);
    expect(w.stirred().some((b) => b.min.x < 100 && b.max.x > 100)).toBe(true);
    for (const b of w.stirred()) expect(b.max.x - b.min.x).toBeLessThan(2);
    w.things.delete('player');
    w.frame();
    expect(w.stirred()).toHaveLength(1);
    expect(w.of('player')).toHaveLength(0);
    w.frame();
    expect(w.stirred()).toHaveLength(0);
  });

  it('is nobody where nothing gives way: only where it stands is looked at', () => {
    const w = new World();
    w.reach = 50;
    const crate = w.put('crate', {}, 60);
    crate.drawn.push(drawn(1, 1, 1));
    w.frame();
    expect([w.of('crate').length, w.looked, w.stirred().length]).toEqual([0, 0, 0]);
    crate.at.x = 40;
    w.frame();
    expect([w.of('crate').length, w.looked, w.stirred().length]).toEqual([1, 1, 1]);
    // It stirs where it was once more, and no more after that.
    crate.at.x = 60;
    w.frame();
    expect(w.of('crate')).toHaveLength(0);
    expect(w.stirred().map((b) => b.min.x < 40 && b.max.x > 40)).toEqual([true]);
    w.frame();
    expect(w.stirred()).toHaveLength(0);
  });

  it('does not look again at what stands still, and finds the model of one that had none yet', () => {
    const w = new World();
    const crate = w.put('crate', {});
    w.frame();
    expect(w.of('crate')).toHaveLength(0);
    crate.drawn.push(drawn(1, 1, 1));
    for (let f = 0; f < 61; f += 1) w.frame();
    expect(w.of('crate')).toHaveLength(1);
    const looked = w.looked;
    for (let f = 0; f < 200; f += 1) w.frame();
    expect(w.looked).toBe(looked);
  });
});
