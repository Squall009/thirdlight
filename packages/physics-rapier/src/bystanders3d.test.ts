/**
 * People among the loose bodies on the real Rapier world, moved as the
 * runtime moves them: named `among` the bodies before each step, and going
 * where that and what the bodies did to them send them. Who walks into a
 * crate shoves it along or is stopped by it, a barrel sends somebody back,
 * both by weight; what leans on somebody comes to rest; what lies flat is
 * walked over; who gives way to nothing is a post. Nothing but loose bodies
 * ever notices them, whatever layers a project has.
 */
import { describe, expect, it } from 'vitest';

import type { BodyKnock3D, Bystander3D, LooseBodySpec3D, PhysicsInitConfig3D, PhysicsPort3D, PhysicsQuat, PhysicsVec3, StaticColliderSpec3D } from '@thirdlight/runtime';

import { createPhysicsPort3D } from './index';

const HZ = 60;
const G = -19.62;
const ID: PhysicsQuat = { x: 0, y: 0, z: 0, w: 1 };
const WOOD: LooseBodySpec3D = { mass: null, density: 100, friction: 0.5, bounce: 0.1, drag: 0.05, spinDrag: 0.5, gravityScale: 1, turn: 'free', asleep: false, impactSpeed: 1, buoyancy: 1, fluidDrag: 1 };
/** m/s²: how quickly somebody catches themselves, and how quickly their legs bring them up to their pace. */
const CATCHES = 4.5;
const LEGS = 0.5 * -G;
type Three = readonly [number, number, number];
const v3 = (p: Three): PhysicsVec3 => ({ x: p[0], y: p[1], z: p[2] });

const box = (entityId: string, at: Three, half: Three, loose?: Partial<LooseBodySpec3D>, over: Partial<StaticColliderSpec3D> = {}): StaticColliderSpec3D => ({
  entityId,
  shape: { type: 'box', hx: half[0], hy: half[1], hz: half[2] },
  position: v3(at),
  rotation: ID,
  ...(loose !== undefined ? { dynamic: { ...WOOD, ...loose } } : {}),
  ...over,
});
const ball = (entityId: string, at: Three, radius: number, loose: Partial<LooseBodySpec3D>, over: Partial<StaticColliderSpec3D> = {}): StaticColliderSpec3D => ({ entityId, shape: { type: 'sphere', radius }, position: v3(at), rotation: ID, dynamic: { ...WOOD, ...loose }, ...over });
const FLOOR = box('floor', [0, -0.5, 0], [60, 0.5, 60]);
const crate = (id: string, x: number, z: number, mass: number, over: Partial<StaticColliderSpec3D> = {}): StaticColliderSpec3D => box(id, [x, 0.3, z], [0.3, 0.3, 0.3], { mass }, over);
/** The collider an object of its own gives somebody, 1.8 m tall, at (x, z). */
const ownCollider = (id: string, x: number, over: Partial<StaticColliderSpec3D>): StaticColliderSpec3D => ({ entityId: id, shape: { type: 'capsule', radius: 0.3, halfHeight: 0.6 }, position: v3([x, 0.9, 0]), rotation: ID, kinematic: true, yields: true, ...over });

/** Somebody the game moves: at `pace` along x, with what the bodies did to them. */
class Person implements Bystander3D {
  readonly shape;
  readonly speed = { x: 0, y: 0, z: 0 };
  firm = false;
  /** m/s: how much slower than their pace they go, and what a shove left them with. */
  slower = 0;
  left = { x: 0, z: 0 };
  /** The hardest change of their speed so far, and what pressed on them. */
  hardest = 0;
  readonly by = new Set<string | null>();

  constructor(readonly id: string, x: number, z: number, readonly weight = 75, public pace = 0, size: { radius?: number; half?: number; height?: number } = {}) {
    this.shape = { x, z, ax: 1, az: 0, half: size.half ?? 0, radius: size.radius ?? 0.3, low: 0, high: size.height ?? 1.8 };
  }

  before(): void {
    this.slower = Math.max(0, this.slower - LEGS / HZ);
    this.speed.x = this.pace - this.slower + this.left.x;
    this.speed.z = this.left.z;
  }

  shoved(s: { x: number; z: number; speedX: number; speedZ: number; by: string | null }): void {
    this.hardest = Math.max(this.hardest, Math.hypot(s.speedX, s.speedZ));
    this.by.add(s.by);
    const slows = Math.max(-this.slower, Math.min(this.pace - this.slower, -s.speedX));
    this.slower += slows;
    this.left.x += s.speedX + slows;
    this.left.z += s.speedZ;
    this.shape.x += s.x;
    this.shape.z += s.z;
  }

  after(): void {
    this.shape.x += (this.pace - this.slower + this.left.x) / HZ;
    this.shape.z += this.left.z / HZ;
    const speed = Math.hypot(this.left.x, this.left.z);
    const share = speed > 0 ? Math.max(0, speed - CATCHES / HZ) / speed : 0;
    this.left = { x: this.left.x * share, z: this.left.z * share };
  }
}

/** A port and the people in it, step by step. */
class Street {
  readonly knocks: BodyKnock3D[] = [];
  /** The bodies that moved in the last step. */
  readonly moved = new Set<string>();

  constructor(readonly port: PhysicsPort3D, readonly people: Person[]) {}

  run(seconds: number, each?: (step: number) => void): this {
    for (let i = 0; i < Math.round(seconds * HZ); i += 1) {
      for (const p of this.people) p.before();
      this.port.bodies!.among(this.people);
      this.port.stageCharacterMove({ x: 0, y: G / HZ / HZ, z: 0 });
      this.port.step();
      this.moved.clear();
      this.knocks.push(...this.port.bodies!.afterStep((id) => void this.moved.add(id), (id, s) => this.people.find((p) => p.id === id)!.shoved(s)));
      for (const p of this.people) p.after();
      each?.(i);
    }
    return this;
  }

  at(id: string): PhysicsVec3 {
    return this.port.bodies!.state(id)!.position;
  }
}

async function street(statics: StaticColliderSpec3D[], people: Person[], over: Partial<PhysicsInitConfig3D> = {}): Promise<Street> {
  const made = await createPhysicsPort3D({
    character: { position: { x: 0, y: 0.91, z: 20 }, radius: 0.3, halfHeight: 0.6, offset: { x: 0, y: 0, z: 0 } },
    statics: [FLOOR, ...statics],
    solver: { hz: HZ, gravityY: G },
    controller: { offsetSkin: 0.01, groundSnap: 0.1, maxSlopeClimbRad: (50 * Math.PI) / 180, minSlopeSlideRad: Math.PI / 6, autostep: true, autostepHeight: 0.3 },
    ...over,
  });
  if (!made.ok) throw new Error(JSON.stringify(made.error));
  return new Street(made.port, people);
}

describe('people among loose bodies', () => {
  it('shove a light crate along at their pace, a heavier one slower, and stop at one past their strength', async () => {
    const paces: number[] = [];
    const shoved: number[] = [];
    for (const mass of [10, 40, 60, 80, 100, 400]) {
      const p = new Person('p', 0, 0, 75, 1.5);
      const s = await street([crate('crate', 1, 0.05, mass)], [p]);
      let nearest = Infinity;
      s.run(3, () => (nearest = Math.min(nearest, s.at('crate').x - 0.3 - p.shape.x)));
      // Never in each other, and in touch to the end.
      expect(nearest).toBeGreaterThan(0.3 - 0.01);
      expect(s.at('crate').x - 0.6 - p.shape.x).toBeLessThan(0.01);
      expect([...p.by]).toEqual(['crate']);
      paces.push(p.pace - p.slower);
      shoved.push(s.at('crate').x - 1);
      s.port.dispose();
    }
    expect(paces[0]).toBeGreaterThan(1.4);
    expect(paces.slice(4)).toEqual([0, 0]);
    expect(shoved).toEqual([...shoved].sort((a, b) => b - a));
    expect(shoved[0]).toBeGreaterThan(3.5);
    expect(shoved[5]).toBeLessThan(0.02);
  });

  it('are sent back by what rolls into them, by its weight, which bounces off them or goes on', async () => {
    const back: number[] = [];
    const rolled: number[] = [];
    for (const mass of [1, 10, 60, 200, 1000]) {
      const p = new Person('p', 0, 0);
      const s = await street([ball('barrel', [-2, 0.4, 0], 0.4, { mass })], [p]);
      s.port.bodies!.setVelocity('barrel', { x: 5, y: 0, z: 0 });
      s.run(2.5);
      back.push(p.shape.x);
      rolled.push(s.at('barrel').x);
      // The body hears whom it hit; the heaviest hardly feels it.
      expect(s.knocks.map((k) => k.other)).toEqual(mass === 1000 ? [] : ['p']);
      s.port.dispose();
    }
    expect(back[0]).toBeLessThan(0.01);
    expect(back[1]).toBeGreaterThan(0.01);
    expect(back[2]).toBeGreaterThan(0.3);
    expect(back[3]).toBeGreaterThan(1.5);
    expect(back[4]).toBeGreaterThan(3);
    expect(rolled[0]).toBeLessThan(-0.7);
    expect(rolled[4]).toBeGreaterThan(4);
  });

  it('hold up what leans on them, and all of it falls asleep; when they walk away it falls', async () => {
    const p = new Person('p', 0, 0);
    const leans = { x: 0, y: 0, z: Math.sin(-0.11), w: Math.cos(-0.11) };
    const s = await street([{ ...box('plank', [-0.62, 0.79, 0], [0.025, 0.8, 0.2], { mass: 15 }), rotation: leans }, crate('beside', 0, 0.61, 40)], [p]);
    s.run(3);
    expect(s.at('plank').y).toBeGreaterThan(0.7);
    expect(s.port.bodies!.state('plank')!.asleep).toBe(true);
    expect(s.port.bodies!.state('beside')!.asleep).toBe(true);
    expect([...s.moved]).toEqual([]);
    expect(Math.hypot(p.shape.x, p.shape.z)).toBeLessThan(0.02);
    p.pace = 1.5;
    s.run(2);
    expect(s.at('plank').y).toBeLessThan(0.1);
  });

  it('walk over what lies flat, kick on what is small, and stop at what is no higher than a kerb but heavy', async () => {
    const p = new Person('p', 0, 0, 75, 1.5);
    const s = await street([box('board', [1, 0.025, 0], [0.3, 0.025, 0.6], { mass: 15 }), ball('can', [2.5, 0.06, 0], 0.06, { mass: 0.3 }), box('slab', [6, 0.15, 0], [0.3, 0.15, 0.6], { mass: 400 })], [p]);
    s.run(1.6);
    expect(p.shape.x).toBeCloseTo(2.4, 1);
    expect(s.at('board').x).toBeCloseTo(1, 2);
    s.run(1);
    expect(s.at('can').x).toBeGreaterThan(p.shape.x + 0.3);
    s.run(2);
    expect(p.shape.x).toBeLessThan(5.42);
    expect(s.at('slab').x).toBeCloseTo(6, 1);
  });

  it('walk over what lies flat beside something they do not walk over', async () => {
    // They brush along a crate at their left while a plank lies across their way.
    const p = new Person('p', -2, 0, 75, 1.5);
    const s = await street([crate('crate', 0, 0.62, 400), box('plank', [0.5, 0.03, 0], [0.1, 0.03, 0.3], { mass: 10 })], [p]);
    s.run(3);
    expect(p.shape.x).toBeCloseTo(2.5, 5);
    expect([...p.by]).toEqual([]);
    expect(s.at('plank').x).toBeCloseTo(0.5, 3);
    s.port.dispose();
  });

  it('are hit on the head: it slides off them, and they stay on their feet where they are', async () => {
    const p = new Person('p', 0, 0);
    const s = await street([box('crate', [0.08, 4, 0], [0.2, 0.2, 0.2], { mass: 10 })], [p]);
    let high = Infinity;
    s.run(3, () => {
      if (Math.hypot(s.at('crate').x, s.at('crate').z) < 0.3) high = Math.min(high, s.at('crate').y);
    });
    expect(high).toBeGreaterThan(1.8);
    expect(s.at('crate').y).toBeCloseTo(0.2, 1);
    expect(Math.hypot(p.shape.x, p.shape.z)).toBeLessThan(0.1);
    expect(s.knocks[0]).toMatchObject({ entityId: 'crate', other: 'p' });
    expect(s.knocks[0]!.normal.y).toBeGreaterThan(0.8);
  });

  it('are a post when nothing moves them, and one that shoves whatever is before it when they move all the same', async () => {
    const guard = new Person('guard', 0, 0);
    guard.firm = true;
    const s = await street([ball('barrel', [-2, 0.4, 0], 0.4, { mass: 400 }), crate('crate', 1.5, 0, 400)], [guard]);
    s.port.bodies!.setVelocity('barrel', { x: 5, y: 0, z: 0 });
    s.run(2);
    expect(guard.shape.x).toBe(0);
    expect(s.at('barrel').x).toBeLessThan(-0.69);
    expect(s.knocks.map((k) => k.other)).toEqual(['guard']);
    guard.pace = 1;
    s.run(3);
    expect(guard.shape.x).toBeCloseTo(3, 5);
    expect(s.at('crate').x).toBeGreaterThan(3.59);
  });

  it('are as long as an animal is: a cow is hit at its side, and its breast shoves a row of crates', async () => {
    const cow = new Person('cow', 0, 0, 600, 0, { radius: 0.4, half: 0.8, height: 1.5 });
    const s = await street([ball('barrel', [0.7, 0.4, -3], 0.4, { mass: 60 }), crate('a', 2.5, 0.31, 60), crate('b', 2.5, -0.31, 60)], [cow]);
    s.port.bodies!.setVelocity('barrel', { x: 0, y: 0, z: 5 });
    let nearest = Infinity;
    s.run(2, () => (nearest = Math.min(nearest, cow.shape.z - s.at('barrel').z)));
    // Stopped by its flank, 0.4 m from its middle line.
    expect(nearest).toBeGreaterThan(0.78);
    expect(nearest).toBeLessThan(0.85);
    expect(cow.shape.z).toBeGreaterThan(0.005);
    cow.pace = 1;
    s.run(3);
    expect(cow.shape.x).toBeGreaterThan(2.5);
    for (const id of ['a', 'b']) expect(s.at(id).x - 0.3).toBeCloseTo(cow.shape.x + 1.2, 1);
  });

  it.each([
    ['of the usual kind', undefined],
    ['with all fifteen layer names', Array.from({ length: 15 }, (_, i) => `layer-${i}`)],
  ])('are noticed by loose bodies alone, in a project %s', async (_name, layers) => {
    const last = layers === undefined ? {} : { layers: [layers[14]!] };
    // A wall they stand in, a lift under them, and a crate and a ball, all in the last layer.
    const statics = [box('wall', [0.2, 1, 0], [0.1, 1, 1], undefined, last), box('lift', [0, 0.01, 0], [1, 0.02, 1], undefined, { ...last, kinematic: true }), crate('crate', -0.61, 0, 200, last), ball('ball', [-4, 0.4, 0.02], 0.4, { mass: 100 }, last)];
    const p = new Person('p', 0, 0);
    const s = await street(statics, [p], layers !== undefined ? { layers } : {});
    s.run(1);
    expect(p.hardest).toBeLessThan(0.05);
    expect(p.shape.x).toBeCloseTo(0, 2);
    const { port } = s;
    // The floor of the last layer holds the crate up.
    expect(s.at('crate').y).toBeCloseTo(0.33, 1);
    const [from, along] = [v3([-3, 1.2, 0]), v3([1, 0, 0])];
    expect(port.raycast!(from, along, 10)?.entityId).toBe('wall');
    expect(port.castSphere!(from, along, 0.1, 10)?.entityId).toBe('wall');
    expect(port.raycast!(v3([0, 3, 0]), v3([0, -1, 0]), 10)?.entityId).toBe('lift');
    expect(port.overlap!({ type: 'sphere', radius: 0.05 }, v3([-0.1, 1.2, 0]))).toEqual([]);
    // The ball finds the crate, and them behind it.
    port.bodies!.setVelocity('ball', { x: 6, y: 0, z: 0 });
    s.run(1);
    expect(s.at('crate').x).toBeGreaterThan(-0.6);
    expect(p.hardest).toBeGreaterThan(0.3);
  });

  it('do not hold a player, who is held by the game', async () => {
    const p = new Person('p', 0, 0);
    const { port } = await street([ball('ball', [0, 0.4, 0.75], 0.4, { mass: 20 })], [p], { character: { position: { x: -2, y: 0.91, z: -0.2 }, radius: 0.3, halfHeight: 0.6, offset: { x: 0, y: 0, z: 0 } } });
    port.bodies!.setVelocity('ball', { x: 0, y: 0, z: -1 });
    let x = 0;
    for (let i = 0; i < HZ; i += 1) {
      port.bodies!.among([p]);
      port.stageCharacterMove({ x: 4 / HZ, y: G / HZ / HZ, z: 0 });
      x = port.step().position.x;
    }
    expect(x).toBeCloseTo(2, 2);
  });

  it('are met with their weight, not as the wall their own collider would be; what they pull along stays one', async () => {
    const reached: number[] = [];
    for (const over of [{ among: true }, {}]) {
      const p = new Person('p', 0, 0);
      const s = await street([ownCollider('p', 0, over), ball('ball', [-3, 0.4, 0], 0.4, { mass: 300 })], over.among === true ? [p] : []);
      s.port.bodies!.setVelocity('ball', { x: 4, y: 0, z: 0 });
      s.run(2);
      reached.push(s.at('ball').x);
      s.port.dispose();
    }
    expect(reached[0]).toBeGreaterThan(0.6);
    expect(reached[1]).toBeLessThan(-0.6);
  });

  it('are gone when nobody names them, when they lie down and when the last loose body leaves, and are there again as they are then', async () => {
    const p = new Person('p', 0, 0);
    const s = await street([ball('ball', [-1.2, 0.4, 0], 0.4, { mass: 300 })], [p]);
    s.run(0.1);
    s.people.length = 0;
    s.port.bodies!.setVelocity('ball', { x: 5, y: 0, z: 0 });
    s.run(0.6);
    expect(s.at('ball').x).toBeGreaterThan(0.8);
    // Half as tall and far lighter now.
    const child = new Person('p', 2.5, 0, 30, 0, { height: 0.9 });
    s.people.push(child);
    s.run(2);
    expect(child.shape.x).toBeGreaterThan(3);
    expect(child.hardest).toBeGreaterThan(1);
    s.port.removeStaticColliders!(['ball']);
    const x = child.shape.x;
    s.run(1);
    s.port.addStaticColliders!([ball('ball', [x - 2, 0.4, 0], 0.4, { mass: 300 })]);
    s.port.bodies!.setVelocity('ball', { x: 3, y: 0, z: 0 });
    s.run(2);
    expect(child.shape.x).toBeGreaterThan(x + 0.5);
  });

  it('come out the same again when the world is made anew, in whatever order they are named', async () => {
    const statics = [crate('a', 1.2, 0.2, 40), crate('b', 1.2, -0.45, 20), crate('c', 1.9, 0, 60), ball('ball', [-1.5, 0.3, 0.1], 0.3, { mass: 40 })];
    // All of them from the first step on, two at one crate.
    const people = (): Person[] => [new Person('one', 0.58, 0.35, 75, 1.4), new Person('two', 2.52, 0.2, 60, -1.2), new Person('three', 0.58, 0.05, 90, 0.8)];
    const s = await street(statics, []);
    const run = (order: number[]): string => {
      const all = people();
      s.people.splice(0, s.people.length, ...order.map((i) => all[i]!));
      s.port.restartWorld!([{ position: { x: 0, y: 0.91, z: 20 } }]);
      s.port.bodies!.setVelocity('ball', { x: 4, y: 0, z: 0 });
      s.run(3);
      return JSON.stringify([all.map((p) => [p.shape.x, p.shape.z, p.hardest]), ['a', 'b', 'c', 'ball'].map((id) => s.port.bodies!.state(id))]);
    };
    const first = run([0, 1, 2]);
    expect(run([0, 1, 2])).toBe(first);
    expect(run([2, 0, 1])).toBe(first);
  });
});
