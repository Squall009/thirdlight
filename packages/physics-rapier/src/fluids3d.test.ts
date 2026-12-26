/**
 * Loose bodies in water on the real Rapier world, driven as the runtime
 * drives them (`afloat` before each step, `afterStep` after it). The water is
 * a surface at a height, over a floor; what it lifts, holds back and carries
 * along is worked out by the port.
 */
import { describe, expect, it } from 'vitest';

import type { BodyKnock3D, FluidAt3D, FluidRound3D, LooseBodySpec3D, LooseBodyState3D, PhysicsInitConfig3D, PhysicsPlane, PhysicsPort3D, PhysicsQuat, PhysicsVec3, StaticColliderSpec3D } from '@thirdlight/runtime';

import { createPhysicsPort3D } from './index';

const G = -19.62;
const ID: PhysicsQuat = { x: 0, y: 0, z: 0, w: 1 };
const LYING: PhysicsQuat = { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 };
const WOOD: LooseBodySpec3D = { mass: null, density: 100, friction: 0.5, bounce: 0.1, drag: 0.05, spinDrag: 0.5, gravityScale: 1, turn: 'free', asleep: false, impactSpeed: 1, buoyancy: 1, fluidDrag: 1 };
type Three = readonly [number, number, number];
const v3 = (p: Three): PhysicsVec3 => ({ x: p[0], y: p[1], z: p[2] });
type More = Partial<LooseBodySpec3D> & { readonly plane?: PhysicsPlane; readonly rotation?: PhysicsQuat };

const thing = (entityId: string, shape: StaticColliderSpec3D['shape'], at: Three, { plane, rotation, ...loose }: More = {}): StaticColliderSpec3D => ({
  entityId, shape, position: v3(at), rotation: rotation ?? ID, dynamic: { ...WOOD, ...loose }, ...(plane !== undefined ? { plane } : {}),
});
const box = (id: string, at: Three, half: Three, more?: More): StaticColliderSpec3D => thing(id, { type: 'box', hx: half[0], hy: half[1], hz: half[2] }, at, more);
const barrel = (id: string, at: Three, more?: More): StaticColliderSpec3D => thing(id, { type: 'cylinder', radius: 0.36, halfHeight: 0.475 }, at, more);
/** The bed of the water, ten metres down. */
const BED: StaticColliderSpec3D = { entityId: 'bed', shape: { type: 'box', hx: 60, hy: 0.5, hz: 60 }, position: { x: 0, y: -10.5, z: 0 }, rotation: ID };

/** Still water with its surface at 0, or another fluid. */
const water = (over: Partial<FluidRound3D> = {}): FluidAt3D => {
  const f: FluidRound3D = { surfaceY: 0, normal: { x: 0, y: 1, z: 0 }, flow: { x: 0, y: 0, z: 0 }, rise: 0, heave: 0, stirs: 0, density: 1000, thickness: 1, ...over };
  return () => f;
};

class Pool {
  knocks: BodyKnock3D[] = [];
  asked = 0;
  /** Who is asked for also at rest. */
  watched: readonly string[] = [];
  steps = 0;
  private constructor(readonly port: PhysicsPort3D, public fluid: FluidAt3D | null, readonly hz: number) {}

  static async of(things: readonly StaticColliderSpec3D[], fluid: FluidAt3D | null = water(), hz = 60, start: Three = [40, -9.09, 40]): Promise<Pool> {
    const cfg: PhysicsInitConfig3D = {
      character: { position: v3(start), radius: 0.3, halfHeight: 0.6, offset: { x: 0, y: 0, z: 0 } },
      statics: [BED, ...things],
      solver: { hz, gravityY: G },
      controller: { offsetSkin: 0.01, groundSnap: 0.1, maxSlopeClimbRad: (50 * Math.PI) / 180, minSlopeSlideRad: Math.PI / 6, autostep: true, autostepHeight: 0.3 },
    };
    const made = await createPhysicsPort3D(cfg);
    if (!made.ok) throw new Error(JSON.stringify(made.error));
    return new Pool(made.port, fluid, hz);
  }

  step(move: Three = [0, 0, 0], weight = 80): void {
    const bodies = this.port.bodies!;
    const met = bodies.meet(v3(move), { weight, force: 1000, speed: 8 });
    this.port.stageCharacterMove({ x: move[0] + met.move.x, y: move[1] + met.move.y, z: move[2] + met.move.z });
    bodies.afloat(this.fluid === null ? null : (...a) => ((this.asked += 1), this.fluid!(...a)), this.watched);
    this.port.step();
    this.knocks.push(...bodies.afterStep(() => {}));
    this.steps += 1;
  }

  /** Let `seconds` pass; `each` sees every step. */
  run(seconds: number, each?: (t: number) => void): this {
    for (let i = 1; i <= Math.round(seconds * this.hz); i += 1) {
      this.step();
      each?.(i / this.hz);
    }
    return this;
  }

  /** A character of `weight` kg falls onto what is under it and stays there: whether it stands in the end. */
  ride(seconds: number, weight: number): boolean {
    let fall = 0;
    let grounded = false;
    for (let i = 0; i < seconds * this.hz; i += 1) {
      fall = (grounded ? 0 : fall) + G / this.hz;
      const met = this.port.bodies!.meet({ x: 0, y: fall / this.hz, z: 0 }, { weight, force: 1000, speed: 8 });
      this.port.stageCharacterMove({ x: met.move.x, y: (met.move.y > 0 ? 0 : fall / this.hz) + met.move.y, z: met.move.z });
      this.port.bodies!.afloat(this.fluid);
      grounded = this.port.step().grounded;
      this.port.bodies!.afterStep(() => {});
    }
    return grounded;
  }

  at(id: string): LooseBodyState3D {
    return this.port.bodies!.state(id)!;
  }
}

const size = (v: PhysicsVec3): number => Math.hypot(v.x, v.y, v.z);
/** How high the middle of a floating ball lies over the surface, when this share of it is under. */
const ballHeight = (radius: number, share: number): number => {
  let [lo, hi] = [0, 2 * radius];
  for (let i = 0; i < 40; i += 1) {
    const h = (lo + hi) / 2;
    if ((h * h * (3 * radius - h)) / (4 * radius ** 3) < share) lo = h;
    else hi = h;
  }
  return radius - lo;
};
/** How far a body's own up is from the world's (1: upright, 0: on its side, −1: on its head). */
const upright = (q: PhysicsQuat): number => 1 - 2 * (q.x * q.x + q.z * q.z);

describe('loose bodies in a fluid', () => {
  it('float as deep as they are heavy for their size, and come to rest there', async () => {
    const p = await Pool.of([100, 300, 700, 950].map((density, i) => box(`b${density}`, [i * 4, 0.4, 0], [0.8, 0.2, 0.8], { density })));
    p.run(12);
    for (const density of [100, 300, 700, 950]) {
      const s = p.at(`b${density}`);
      // Its middle is half its height over its underside, which is as deep as its share of the water's density.
      expect(s.position.y, `${density} kg/m³`).toBeCloseTo(0.2 - 0.4 * (density / 1000), 2);
      expect(upright(s.rotation)).toBeGreaterThan(0.9999);
      expect(s.asleep, `${density} kg/m³ rests`).toBe(true);
    }
    expect(p.knocks).toEqual([]);
    p.port.dispose();
  });

  it('sink when they are heavier than what they push aside, slower the bigger their side', async () => {
    const p = await Pool.of([box('stone', [0, 2, 0], [0.25, 0.25, 0.25], { density: 2500 }), box('slab', [6, 2, 0], [0.8, 0.05, 0.8], { density: 2500 })]);
    const fastest = { stone: 0, slab: 0 };
    p.run(8, () => {
      for (const id of ['stone', 'slab'] as const) if (p.at(id).position.y < -4) fastest[id] = Math.max(fastest[id], -p.at(id).velocity.y);
    });
    // Its weight in water against what the water holds it with: √(2 g × 1.5 × its height).
    expect(fastest.stone).toBeGreaterThan(4);
    expect(fastest.stone).toBeLessThan(Math.sqrt(2 * 19.62 * 1.5 * 0.5) * 1.05);
    expect(fastest.slab).toBeLessThan(fastest.stone / 2);
    expect(p.at('stone').position.y).toBeCloseTo(-9.75, 2);
    expect(p.at('stone').asleep).toBe(true);
    // Reaching the bed is a knock; diving in is none.
    expect(p.knocks.filter((k) => k.entityId === 'stone').map((k) => k.other)).toEqual(['bed']);
    p.port.dispose();
  });

  it('dropped in, they go under, come up without leaping out, and settle', async () => {
    const p = await Pool.of([box('crate', [0, 3, 0], [0.3, 0.3, 0.3]), barrel('barrel', [4, 3, 0], { density: 150, rotation: LYING })]);
    const low: Record<string, number> = {};
    const again: Record<string, number> = {};
    p.run(10, () => {
      for (const id of ['crate', 'barrel']) {
        const y = p.at(id).position.y;
        if (y < (low[id] ?? 9)) [low[id], again[id]] = [y, y];
        else again[id] = Math.max(again[id]!, y);
      }
    });
    for (const id of ['crate', 'barrel']) {
      const lies = p.at(id).position.y;
      expect(low[id], `${id} goes under`).toBeLessThan(lies - 0.15);
      expect(again[id], `${id} stays on the water`).toBeLessThan(lies + 0.15);
      expect(p.at(id).asleep, `${id} rests`).toBe(true);
    }
    expect(p.at('crate').position.y).toBeCloseTo(0.3 - 0.06, 2);
    expect(p.knocks).toEqual([]);
    p.port.dispose();
  });

  it('drift where the fluid flows, as fast as it does and no faster, whatever their weight', async () => {
    const p = await Pool.of([box('light', [0, 0.2, 0], [0.3, 0.3, 0.3]), box('heavy', [0, 0, 4], [0.6, 0.4, 0.6], { density: 800 }), box('sunk', [0, -3, 8], [0.3, 0.3, 0.3], { density: 1000 })], water({ flow: { x: 2, y: 0, z: 0 } }));
    let fastest = 0;
    p.run(8, () => {
      for (const id of ['light', 'heavy', 'sunk']) fastest = Math.max(fastest, p.at(id).velocity.x);
    });
    for (const id of ['light', 'heavy', 'sunk']) {
      expect(p.at(id).velocity.x, id).toBeGreaterThan(1.8);
      expect(p.at(id).asleep, id).toBe(false);
    }
    expect(fastest).toBeLessThanOrEqual(2.001);
    p.port.dispose();
  });

  it('a barrel rolls on the water as it was set rolling, and never settles on a side', async () => {
    const p = await Pool.of([barrel('barrel', [0, 0.05, 0], { density: 400, rotation: LYING, drag: 0, spinDrag: 0 })]);
    p.run(3);
    const height = p.at('barrel').position.y;
    p.port.bodies!.setVelocity('barrel', v3([0, 0, 0]), v3([1.5, 0, 0]));
    let [low, high] = [9, -9];
    p.run(4, () => {
      low = Math.min(low, p.at('barrel').position.y);
      high = Math.max(high, p.at('barrel').position.y);
    });
    const { spin } = p.at('barrel');
    expect(spin.x).toBeGreaterThan(1.1);
    expect(spin.x).toBeLessThan(1.5);
    expect(Math.abs(spin.y) + Math.abs(spin.z)).toBeLessThan(0.02);
    expect(high - low).toBeLessThan(2e-3);
    expect(Math.abs(height - low)).toBeLessThan(2e-3);
    p.port.dispose();
  });

  it('a tall box tips over onto the side it floats steadily on', async () => {
    const p = await Pool.of([box('post', [0, 0.5, 0], [0.15, 0.9, 0.15], { density: 500, rotation: { x: 0, y: 0, z: Math.sin(0.02), w: Math.cos(0.02) } })]);
    p.run(12);
    expect(Math.abs(upright(p.at('post').rotation))).toBeLessThan(0.05);
    p.port.dispose();
  });

  it('carry what lies and stands on them, sinking by its weight', async () => {
    // A raft of 4 m² sinks 2 cm for every 80 kg.
    const raft = box('raft', [0, 0.1, 0], [1, 0.15, 1], { density: 200 });
    const empty = await Pool.of([raft]);
    const own = empty.run(8).at('raft').position.y;
    empty.port.dispose();
    const loaded = await Pool.of([raft, box('load', [0, 0.6, 0], [0.25, 0.25, 0.25], { mass: 80 })]);
    loaded.run(10);
    expect(loaded.at('raft').position.y).toBeCloseTo(own - 0.02, 3);
    expect(loaded.at('load').position.y).toBeCloseTo(own - 0.02 + 0.4, 2);
    expect(loaded.at('raft').asleep).toBe(true);
    loaded.port.dispose();
    const ridden = await Pool.of([raft], water(), 60, [0, 1.3, 0]);
    expect(ridden.ride(10, 160)).toBe(true);
    expect(ridden.at('raft').position.y).toBeCloseTo(own - 0.04, 2);
    ridden.port.dispose();
  });

  it('come up under a character who jumped onto them, and go on with the stream', async () => {
    const depth = 0.4 * 0.3 + 80 / (1000 * 2.4 ** 2);
    // From two metres up at both rates, and one who is in the raft to the knee (it was not in the world as they came).
    for (const [hz, from] of [[60, 3.2], [120, 3.2], [120, 0.86]] as const) {
      const p = await Pool.of([box('raft', [0, 0.1, 0], [1.2, 0.2, 1.2], { density: 300, drag: 0 })], water({ flow: { x: 2, y: 0, z: 0 } }), hz, [0, from, 0]);
      expect(p.ride(5, 80)).toBe(true);
      const raft = p.at('raft');
      expect(raft.position.y).toBeCloseTo(0.2 - depth, 2);
      expect(raft.velocity.x).toBeGreaterThan(1.9);
      expect(upright(raft.rotation)).toBeGreaterThan(0.999);
      p.port.dispose();
    }
  });

  it('follow the surface where it goes: waves, and a level that changes while they rest', async () => {
    let t = 0;
    const wave = (): FluidRound3D => {
      const [s, c] = [Math.sin(2 * t), Math.cos(2 * t)];
      return { surfaceY: 0.3 * s, normal: { x: 0, y: 1, z: 0 }, flow: { x: 0, y: 0, z: 0 }, rise: 0.6 * c, heave: 0.6 * c, stirs: 1, density: 1000, thickness: 1 };
    };
    const p = await Pool.of([box('raft', [0, 0.1, 0], [1, 0.15, 1], { density: 200 })], wave);
    let off = 0;
    p.run(8, (now) => {
      t = now;
      if (now > 4) off = Math.max(off, Math.abs(p.at('raft').position.y - 0.09 - 0.3 * Math.sin(2 * now)));
    });
    expect(off).toBeLessThan(0.06);
    expect(p.at('raft').asleep).toBe(false);
    p.fluid = water({ surfaceY: 0.3 * Math.sin(16) });
    p.run(10);
    expect(p.at('raft').asleep).toBe(true);
    const rested = p.at('raft').position.y;
    // At rest it costs nothing: nobody asks for it, and it lies where it is while the water goes.
    p.asked = 0;
    p.fluid = water({ surfaceY: 0.3 * Math.sin(16) - 1 });
    p.run(2);
    expect(p.asked).toBe(0);
    expect(p.at('raft')).toMatchObject({ asleep: true, position: { y: rested } });
    // Watched, a surface that stays leaves it alone, and one that went takes it along.
    p.fluid = water({ surfaceY: 0.3 * Math.sin(16) });
    p.watched = ['raft'];
    p.run(1);
    expect(p.at('raft')).toMatchObject({ asleep: true, position: { y: rested } });
    p.fluid = water({ surfaceY: 0.3 * Math.sin(16) - 1 });
    p.run(10);
    expect(p.at('raft').position.y).toBeCloseTo(rested - 1, 2);
    // Let out, it falls to the bed.
    p.fluid = null;
    p.run(0.5);
    p.fluid = () => null;
    p.run(5);
    expect(p.at('raft').position.y).toBeCloseTo(-9.85, 2);
    p.port.dispose();
  });

  it('go with the waves as deep as those stir the water: under a crest, half as far down, and not at all on a deep bed', async () => {
    // Waves 24 m long and a metre high; the bed is ten metres down.
    const [HIGH, LONG] = [0.5, 24];
    const stirs = LONG / (2 * Math.PI);
    const turns = Math.sqrt(9.81 / stirs);
    let t = 0;
    const sea = (): FluidRound3D => {
      const rise = HIGH * turns * Math.cos(turns * t);
      return { surfaceY: HIGH * Math.sin(turns * t), normal: { x: 0, y: 1, z: 0 }, flow: { x: 0, y: 0, z: 0 }, rise, heave: rise, stirs, density: 1000, thickness: 1 };
    };
    const deep = stirs * Math.LN2;
    const half: Three = [0.35, 0.35, 0.35];
    const p = await Pool.of([box('heavy', [0, -0.22, 0], half, { density: 820 }), box('even', [4, -deep, 0], half, { density: 1000 }), box('sunk', [8, -9.65, 0], half, { density: 1100 })], sea);
    const off: number[] = [];
    const ups: number[] = [];
    p.run(20, (now) => {
      t = now;
      if (now <= 8) return;
      off.push(p.at('heavy').position.y - HIGH * Math.sin(turns * now));
      ups.push(p.at('even').position.y);
    });
    const range = (list: readonly number[]): number => Math.max(...list) - Math.min(...list);
    // Almost all of the heavy one is under, and it stays with the surface; one as heavy as water swings half as far where the water does.
    expect(Math.max(...off)).toBeLessThan(-0.15);
    expect(range(off)).toBeLessThan(0.1);
    expect(range(ups)).toBeGreaterThan(0.85 * HIGH);
    expect(range(ups)).toBeLessThan(1.15 * HIGH);
    // What lies on the bed comes to rest there, looked at or not.
    p.watched = ['sunk'];
    p.run(2);
    expect(p.at('sunk').asleep).toBe(true);
    expect(size({ x: p.at('sunk').position.x - 8, y: p.at('sunk').position.y + 9.65, z: p.at('sunk').position.z })).toBeLessThan(0.02);
    p.port.dispose();
  });

  it('put somewhere else they go on from there, wherever the surface was in the place they left', async () => {
    let f: Partial<FluidRound3D> = {};
    const p = await Pool.of([box('crate', [0, 0.12, 0], [0.35, 0.35, 0.35], { density: 320 })], (...a) => water({ stirs: 4, ...f })(...a));
    p.run(5);
    const rests = p.at('crate').position.y;
    // The water in the new place stands two metres higher: told as a surface that rose by that in one step.
    expect(p.port.bodies!.place('crate', { x: 20, y: rests + 2, z: 0 })).toBe(true);
    f = { surfaceY: 2, rise: 120, heave: 120 };
    p.step();
    f = { surfaceY: 2 };
    let off = 0;
    p.run(1, () => (off = Math.max(off, Math.abs(p.at('crate').position.y - rests - 2))));
    expect(off).toBeLessThan(0.02);
    p.port.dispose();
  });

  it('stay where they were put when they start asleep, until something touches them', async () => {
    const p = await Pool.of([box('sunk', [0, -5, 0], [0.3, 0.3, 0.3], { asleep: true })]);
    p.run(3);
    expect(p.at('sunk').position.y).toBeCloseTo(-5, 5);
    p.port.bodies!.push('sunk', v3([1, 0, 0]));
    p.run(8);
    expect(p.at('sunk').position.y).toBeCloseTo(0.24, 2);
    p.port.dispose();
  });

  it('take what the designer gives them: how strongly the fluid lifts and holds them, and how thick it is', async () => {
    const down = (p: Pool, id: string): number => -p.at(id).velocity.y;
    const p = await Pool.of([box('stone', [0, -0.5, 0], [0.8, 0.2, 0.8], { buoyancy: 0 }), box('hull', [4, 0.4, 0], [0.8, 0.2, 0.8], { density: 600, buoyancy: 2 }), box('free', [8, 0.4, 0], [0.8, 0.2, 0.8], { fluidDrag: 0 })], water({ flow: { x: 0, y: 0, z: 1 } }));
    p.run(14);
    expect(p.at('stone').position.y).toBeLessThan(-9.7);
    expect(p.at('hull').position.y).toBeCloseTo(0.2 - 0.4 * 0.3, 1);
    expect(p.at('free').velocity.z).toBeCloseTo(0, 5);
    expect(p.at('hull').velocity.z).toBeGreaterThan(0.8);
    p.port.dispose();
    const drop = [box('stone', [0, -0.5, 0], [0.25, 0.25, 0.25], { density: 3000 })];
    const inWater = await Pool.of(drop);
    const inTar = await Pool.of(drop, water({ thickness: 30 }));
    inWater.run(1);
    inTar.run(1);
    expect(down(inTar, 'stone')).toBeLessThan(down(inWater, 'stone') / 3);
    expect(down(inTar, 'stone')).toBeGreaterThan(0.3);
    inWater.port.dispose();
    inTar.port.dispose();
  });

  it('never shake or shoot off, however light they are, at 60 and 120 steps a second', async () => {
    for (const hz of [60, 120]) {
      const p = await Pool.of([2, 10, 40].flatMap((density, i) => [box(`b${density}`, [i * 3, -4, 0], [0.3, 0.3, 0.3], { density }), thing(`s${density}`, { type: 'sphere', radius: 0.25 }, [i * 3, -4, 5], { density })]), water(), hz);
      let fastest = 0;
      let highest = -9;
      p.run(12, () => {
        for (const id of ['b2', 'b10', 'b40', 's2', 's10', 's40']) {
          fastest = Math.max(fastest, size(p.at(id).velocity));
          highest = Math.max(highest, p.at(id).position.y);
        }
      });
      expect(fastest).toBeLessThan(7);
      expect(highest).toBeLessThan(2);
      for (const density of [2, 10, 40]) {
        for (const [id, y] of [[`b${density}`, 0.3 - 0.6 * (density / 1000)], [`s${density}`, ballHeight(0.25, density / 1000)]] as const) {
          expect(p.at(id).asleep, `${id} at ${hz} Hz rests`).toBe(true);
          expect(p.at(id).position.y, `${id} at ${hz} Hz`).toBeCloseTo(y, 2);
        }
      }
      p.port.dispose();
    }
  });

  it('stay on their plane and turn only as they may', async () => {
    const p = await Pool.of([
      box('flat', [0, -2, 3], [0.3, 0.3, 0.3], { plane: { axis: 'z', origin: 3 }, rotation: { x: 0, y: 0, z: Math.sin(0.3), w: Math.cos(0.3) } }),
      box('mast', [4, -2, 0], [0.15, 0.9, 0.15], { turn: 'upright', density: 500 }),
      box('fixed', [8, -2, 0], [0.15, 0.9, 0.15], { turn: 'fixed', density: 500 }),
    ], water({ flow: { x: 1, y: 0, z: 1 } }));
    p.run(6, () => expect(p.at('flat').position.z).toBe(3));
    const flat = p.at('flat');
    expect(Math.abs(flat.rotation.x) + Math.abs(flat.rotation.y)).toBeLessThan(1e-6);
    expect(flat.velocity.x).toBeGreaterThan(0.9);
    expect(upright(p.at('mast').rotation)).toBeCloseTo(1, 6);
    expect(p.at('fixed').rotation).toEqual(ID);
    expect(p.at('mast').position.y).toBeCloseTo(0, 1);
    p.port.dispose();
  });

  it('do the same every time, and go on from a save as if nothing had happened', async () => {
    const things = [box('a', [0, 1, 0], [0.3, 0.3, 0.3]), box('b', [0.2, 2, 0.1], [0.4, 0.2, 0.3], { density: 400 }), barrel('c', [0.4, 3, 0], { density: 200 })];
    const flowing = water({ flow: { x: 0.5, y: 0, z: 0.2 } });
    const [one, two] = [await Pool.of(things, flowing), await Pool.of(things, flowing)];
    one.run(5);
    two.run(5);
    for (const id of ['a', 'b', 'c']) expect(two.at(id)).toEqual(one.at(id));
    // Put back into another game, they float on from there.
    const saved = ['a', 'b', 'c'].map((id) => [id, one.at(id)] as const);
    const three = await Pool.of(things, flowing);
    for (const [id, s] of saved) expect(three.port.bodies!.restore(id, s)).toBe(true);
    one.run(1);
    three.run(1);
    for (const id of ['a', 'b', 'c']) {
      expect(size({ x: three.at(id).position.x - one.at(id).position.x, y: three.at(id).position.y - one.at(id).position.y, z: three.at(id).position.z - one.at(id).position.z }), id).toBeLessThan(0.05);
    }
    for (const p of [one, two, three]) p.port.dispose();
  });
});
