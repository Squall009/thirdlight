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
    this.bodies.look(this.deps, this.subjects);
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

  it('measures what an object draws where nothing says its size: a crate, a figure with its arms out, one that lies', () => {
    const w = new World();
    w.put('crate', {}, 0, 0, drawn(1, 0.8, 1));
    w.put('figure', {}, 5, 0, drawn(1.6, 1.8, 0.4, true));
    w.put('fallen', {}, 10, 0, drawn(0.5, 2, 0.5)).turn.x = Math.PI / 2;
    w.things.get('crate')!.size.set(2, 2, 2);
    w.frame();
    const [crate] = w.of('crate'), [figure] = w.of('figure');
    expect(crate!.radius).toBeCloseTo(1, 5);
    expect(crate!.height).toBeCloseTo(1.6, 5);
    // Its arms hang when it walks: as wide as somebody that tall.
    expect(w.of('figure')).toHaveLength(1);
    expect(figure!.radius).toBeCloseTo(0.3, 5);
    expect(figure!.height).toBeCloseTo(1.8, 5);
    // Along the ground it is long and low.
    const fallen = w.of('fallen');
    expect(fallen.length).toBeGreaterThan(4);
    expect(fallen[0]!.height).toBeCloseTo(0.5, 5);
  });

  it('is a row of bodies where it is longer than wide, turned as it stands', () => {
    const w = new World();
    const cow = w.put('cow', { characterBody: { capsule: { radius: 0.4, height: 1.4, offset: [0, 0.7] }, length: 2.4 } }, 3, 0);
    cow.turn.y = Math.PI / 2;
    w.put('plank', {}, -10, 0, drawn(3, 0.2, 0.5));
    w.frame();
    const row = w.of('cow').map((b) => b.to.x - 3);
    expect(Math.min(...row)).toBeCloseTo(-0.8, 5);
    expect(Math.max(...row)).toBeCloseTo(0.8, 5);
    for (const b of w.of('cow')) expect(b.to.z).toBeCloseTo(0, 5);
    // No gap between two of them that cloth could hang through.
    row.sort((a, b) => a - b).forEach((x, i) => i > 0 && expect(x - row[i - 1]!).toBeLessThanOrEqual(0.4 + 1e-9));
    expect(Math.max(...w.of('plank').map((b) => b.to.x))).toBeCloseTo(-10 + 1.5 - 0.25, 5);
  });

  it('is nobody without strength, set or written by a script, and nobody who is not there', () => {
    const w = new World();
    w.put('ghost', { controller: {}, interactor: { strength: 0 } });
    w.put('player', { controller: {} });
    w.subjects = ['nobody'];
    w.frame();
    expect(w.of('ghost')).toHaveLength(0);
    expect(w.of('player')).toHaveLength(1);
    w.written.set('player', { strength: 0 });
    w.written.set('ghost', { strength: 1 });
    w.frame();
    expect(w.of('player')).toHaveLength(0);
    expect(w.of('ghost')).toHaveLength(1);
  });

  it('is a view\'s subject without an interactor, once', () => {
    const w = new World();
    const p = w.put('player', { controller: {} });
    p.components = { controller: {} };
    w.frame();
    expect(w.of('player')).toHaveLength(0);
    w.subjects = ['player', 'player'];
    w.frame();
    expect(w.of('player')).toHaveLength(1);
  });

  it('stirs what is where it comes, goes and was, and nothing while it stands', () => {
    const w = new World();
    const p = w.put('player', { controller: { capsule: { radius: 0.3, height: 1.8, offset: [0, 0.9] } } });
    w.frame();
    expect(w.stirred()).toHaveLength(1);
    w.frame();
    expect(w.stirred()).toHaveLength(0);
    p.at.x = 1;
    w.frame();
    const [way] = w.stirred();
    expect([way!.min.x, way!.max.x, way!.min.y, way!.max.y].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([-0.3, 1.3, 0, 1.8]);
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
