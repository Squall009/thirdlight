/**
 * Loose bodies on the real Rapier world, and a character among them driven
 * as the runtime drives it (`meet` before each staged move, `afterStep`
 * after each step): what falls comes to rest and stacks; how much a crate in
 * the way slows a runner goes by its weight; what flies at a character
 * bounces off or takes it along; what it stands on carries it; every change
 * of speed nobody meant is a knock; and a run starts over exactly.
 */
import { describe, expect, it } from 'vitest';

import type { BodyKnock3D, LooseBodySpec3D, PhysicsInitConfig3D, PhysicsPort3D, PhysicsQuat, PhysicsVec3, StaticColliderSpec3D } from '@thirdlight/runtime';

import { createPhysicsPort3D } from './index';

const HZ = 60;
const G = -19.62;
const ID: PhysicsQuat = { x: 0, y: 0, z: 0, w: 1 };
const WOOD: LooseBodySpec3D = { mass: null, density: 100, friction: 0.5, bounce: 0.1, drag: 0.05, spinDrag: 0.5, gravityScale: 1, turn: 'free', asleep: false, impactSpeed: 1, buoyancy: 1, fluidDrag: 1 };
type Three = readonly [number, number, number];
const v3 = (p: Three): PhysicsVec3 => ({ x: p[0], y: p[1], z: p[2] });

const box = (entityId: string, at: Three, half: Three, loose?: Partial<LooseBodySpec3D>): StaticColliderSpec3D => ({
  entityId, shape: { type: 'box', hx: half[0], hy: half[1], hz: half[2] }, position: v3(at), rotation: ID, ...(loose !== undefined ? { dynamic: { ...WOOD, ...loose } } : {}),
});
const ball = (entityId: string, at: Three, radius: number, loose: Partial<LooseBodySpec3D>): StaticColliderSpec3D => ({ entityId, shape: { type: 'sphere', radius }, position: v3(at), rotation: ID, dynamic: { ...WOOD, ...loose } });
const FLOOR = box('floor', [0, -0.5, 0], [60, 0.5, 60]);
/** A 0.5 m crate standing on the floor. */
const crate = (id: string, x: number, z: number, loose: Partial<LooseBodySpec3D> = {}, y = 0.25): StaticColliderSpec3D => box(id, [x, y, z], [0.25, 0.25, 0.25], loose);

const config = (statics: StaticColliderSpec3D[], start: Three = [0, 0.91, 0], over: Partial<PhysicsInitConfig3D> = {}): PhysicsInitConfig3D => ({
  character: { position: v3(start), radius: 0.3, halfHeight: 0.6, offset: { x: 0, y: 0, z: 0 } },
  statics,
  solver: { hz: HZ, gravityY: G },
  controller: { offsetSkin: 0.01, groundSnap: 0.1, maxSlopeClimbRad: (50 * Math.PI) / 180, minSlopeSlideRad: Math.PI / 6, autostep: true, autostepHeight: 0.3 },
  ...over,
});

/** A character that weighs 80 kg and can just shove a 100 kg box along the floor. */
const PUSH = { weight: 80, force: 100 * WOOD.friction * -G, speed: 8 };

/** The runtime's part: a walk, gravity, the shoves it got fading with its steps. */
class Walker {
  position: PhysicsVec3;
  knocks: (BodyKnock3D & { step: number })[] = [];
  moved = new Set<string>();
  grounded = true;
  private fall = 0;
  private shove = { x: 0, z: 0 };
  steps = 0;

  constructor(readonly port: PhysicsPort3D, start: Three = [0, 0.91, 0], private readonly hz = HZ) {
    this.position = v3(start);
  }

  step(x = 0, z = 0): void {
    const { hz } = this;
    this.fall = this.grounded ? G / hz : this.fall + G / hz;
    const move = { x: (x + this.shove.x) / hz, y: this.fall / hz, z: (z + this.shove.z) / hz };
    const met = this.port.bodies!.meet(move, PUSH);
    this.shove = { x: this.shove.x * 0.9 + met.shove.x, z: this.shove.z * 0.9 + met.shove.z };
    this.port.stageCharacterMove({ x: move.x + met.move.x, y: (met.move.y > 0 && move.y < 0 ? 0 : move.y) + met.move.y, z: move.z + met.move.z });
    const r = this.port.step();
    this.position = r.position;
    this.grounded = r.grounded;
    this.moved.clear();
    for (const k of this.port.bodies!.afterStep((id) => void this.moved.add(id))) this.knocks.push({ ...k, step: this.steps });
    this.steps += 1;
  }

  /** Walk for `steps`; the mean speed along x over the last half of them. */
  walk(x: number, steps: number, z = 0): number {
    const half = Math.floor(steps / 2);
    for (let i = 0; i < steps - half; i += 1) this.step(x, z);
    const from = this.position.x;
    for (let i = 0; i < half; i += 1) this.step(x, z);
    return ((this.position.x - from) * this.hz) / half;
  }
}

async function portOf(cfg: PhysicsInitConfig3D): Promise<PhysicsPort3D> {
  const made = await createPhysicsPort3D(cfg);
  if (!made.ok) throw new Error(JSON.stringify(made.error));
  return made.port;
}
const at = (port: PhysicsPort3D, id: string): PhysicsVec3 => port.bodies!.state(id)!.position;
const size = (v: PhysicsVec3): number => Math.hypot(v.x, v.y, v.z);
/** Degrees between a body's own up and the world's. */
const lean = (q: PhysicsQuat): number => (Math.acos(Math.max(-1, Math.min(1, 1 - 2 * (q.x * q.x + q.z * q.z)))) * 180) / Math.PI;

describe('loose bodies', () => {
  it('fall, come to rest on what is under them and on each other, and cost nothing once they sleep', async () => {
    const port = await portOf(config([FLOOR, ...[0, 1, 2, 3, 4].map((i) => crate(`c${i}`, 5, 0, {}, 0.3 + i * 0.55))]));
    const w = new Walker(port);
    w.step();
    expect(w.moved.size).toBe(5);
    w.walk(0, 180);
    for (let i = 0; i < 5; i += 1) {
      const p = at(port, `c${i}`);
      expect(Math.abs(p.y - (0.25 + i * 0.5))).toBeLessThan(0.02);
      expect(Math.hypot(p.x - 5, p.z)).toBeLessThan(0.02);
      expect(port.bodies!.state(`c${i}`)!.asleep).toBe(true);
    }
    expect(w.moved.size).toBe(0);
    // A landing is a knock on what it landed on, one a landing; resting on it is none.
    expect(w.knocks.filter((k) => k.entityId === 'c0').map((k) => k.other)).toEqual(['floor']);
    expect(w.knocks.every((k) => k.step < 60)).toBe(true);
    port.dispose();
  });

  it('slow a runner by their weight: a light one not at all, a heavy one to a crawl, one past its strength stops it', async () => {
    const speeds: number[] = [];
    for (const mass of [5, 40, 80, 150, 1000]) {
      const port = await portOf(config([FLOOR, crate('c', 3, 0, { mass })]));
      const w = new Walker(port);
      speeds.push(w.walk(4, 180));
      expect(at(port, 'c').x).toBeGreaterThan(3 - 1e-3);
      port.dispose();
    }
    const [light, middling, heavy, tooHeavy, wall] = speeds as [number, number, number, number, number];
    expect(light).toBeGreaterThan(3.95);
    expect(middling).toBeGreaterThan(3.9);
    expect(heavy).toBeGreaterThan(2);
    expect(heavy).toBeLessThan(3.5);
    expect(tooHeavy).toBeLessThan(0.5);
    expect(wall).toBeLessThan(0.01);
  });

  it('let a runner through a small pile and stop it at a big one', async () => {
    const reached: number[] = [];
    for (const rows of [4, 10]) {
      const pile: StaticColliderSpec3D[] = [];
      for (let r = 0; r < rows; r += 1) for (let i = 0; i < rows - r; i += 1) pile.push(crate(`p${r}_${i}`, 4, (i - (rows - r - 1) / 2) * 0.52, {}, 0.25 + r * 0.5));
      const port = await portOf(config([FLOOR, ...pile]));
      const w = new Walker(port);
      w.walk(5, 180);
      reached.push(w.position.x);
      port.dispose();
    }
    expect(reached[0]!).toBeGreaterThan(9);
    expect(reached[1]!).toBeLessThan(4);
  });

  it('do not jam a character between those left standing at its sides', async () => {
    // A start a hair to the side decides which of them close in on it: each of these jams a sweep that is only just let through.
    for (const [density, x, z] of [[100, 0.011, 0], [100, 0, 0.02], [100, 0.004, 0.02], [100, 0.011, 0.02], [40, 0.011, 0], [40, 0, 0.02], [40, 0.004, 0.02], [40, 0.011, 0.02]] as const) {
      const wall: StaticColliderSpec3D[] = [];
      for (let r = 0; r < 3; r += 1) for (let i = -1; i <= 1; i += 1) wall.push(crate(`w${r}_${i}`, 3, i * 0.5, { density }, 0.25 + r * 0.5));
      const port = await portOf(config([FLOOR, ...wall], [x, 0.91, z], { solver: { hz: 120, gravityY: G }, controller: { offsetSkin: 0.01, groundSnap: 0.3, maxSlopeClimbRad: Math.PI / 4, minSlopeSlideRad: Math.PI / 6, autostep: true, autostepHeight: 0.3 } }));
      const w = new Walker(port, [x, 0.91, z], 120);
      for (let i = 0; i < 480; i += 1) w.step(Math.min(2, ((i + 1) * 40) / 120));
      expect(w.position.x, `from ${x}, ${z}, crates of ${density} kg/m³`).toBeGreaterThan(5);
      port.dispose();
    }
  });

  it('are kicked on by the feet that meet them, a ball or a pebble, with one knock a kick', async () => {
    for (const [radius, mass, bounce] of [[0.11, 0.45, 0.6], [0.04, 0.1, 0.1]] as const) {
      const port = await portOf(config([FLOOR, ball('ball', [2, radius, 0.02], radius, { mass, bounce })]));
      const w = new Walker(port);
      let top = 0;
      for (let i = 0; i < 40; i += 1) {
        w.step(4);
        top = Math.max(top, w.position.y);
      }
      expect(at(port, 'ball').x).toBeGreaterThan(w.position.x + 0.25);
      // It does not step onto what its feet kick.
      expect(top).toBeLessThan(0.93);
      expect(w.knocks).toHaveLength(1);
      expect(w.knocks[0]).toMatchObject({ entityId: 'ball', other: null, character: true });
      // The kick sends it off with the runner's speed and its own bounce.
      expect(w.knocks[0]!.speed).toBeGreaterThan(4 * (1 + bounce) * 0.9);
      expect(w.knocks[0]!.normal.x).toBeGreaterThan(0.95);
      port.dispose();
    }
  });

  it('are stepped onto from any side when low and heavy, and kicked on from any side when small and light', async () => {
    const turned = (spec: StaticColliderSpec3D): StaticColliderSpec3D => ({ ...spec, rotation: { x: 0, y: Math.sin(Math.PI / 12), z: 0, w: Math.cos(Math.PI / 12) } });
    for (const [half, mass, over] of [[[0.5, 0.1, 0.5], 200, true], [[0.05, 0.075, 0.05], 0.4, false]] as const) {
      const port = await portOf(config([FLOOR, turned(box('low', [2, half[1], 0], half, { mass }))]));
      const w = new Walker(port);
      let top = 0;
      for (let i = 0; i < 80; i += 1) {
        w.step(3);
        top = Math.max(top, w.position.y - 0.91);
      }
      // (Neither takes any of its way: a free one is 4 m on.)
      expect(w.position.x).toBeGreaterThan(3.9);
      if (over) expect(size({ x: at(port, 'low').x - 2, y: 0, z: at(port, 'low').z })).toBeLessThan(0.02);
      expect(top).toBeGreaterThan(over ? 0.19 : -0.01);
      expect(top).toBeLessThan(over ? 0.23 : 0.02);
      port.dispose();
    }
  });

  it('do not knock for ever when a character holds one against a wall, and let it walk away', async () => {
    const port = await portOf(config([FLOOR, box('wall', [3, 1, 0], [0.5, 1, 3]), crate('c', 2.2, 0)]));
    const w = new Walker(port);
    w.walk(4, 60);
    const count = w.knocks.length;
    expect(count).toBeGreaterThan(0);
    const speed = w.walk(4, 120);
    expect(w.knocks).toHaveLength(count);
    expect(Math.abs(speed)).toBeLessThan(0.02);
    expect(at(port, 'c').x).toBeCloseTo(2.25, 1);
    expect(w.walk(-4, 30)).toBeLessThan(-3.9);
    port.dispose();
  });

  it('bounce off a character when light, and take it along when heavy', async () => {
    const port = await portOf(config([FLOOR, box('light', [4, 0.9, 0], [0.15, 0.15, 0.15], { mass: 2, gravityScale: 0 })]));
    const w = new Walker(port);
    port.bodies!.setVelocity('light', { x: -10, y: 0, z: 0 });
    w.walk(0, 60);
    expect(port.bodies!.state('light')!.velocity.x).toBeGreaterThan(0.3);
    // An 80 kg character takes 2 kg at 10 m/s as a nudge.
    expect(w.position.x).toBeLessThan(-0.01);
    expect(w.position.x).toBeGreaterThan(-0.2);
    expect(w.knocks).toHaveLength(1);
    expect(w.knocks[0]).toMatchObject({ entityId: 'light', character: true });
    port.dispose();

    const heavy = await portOf(config([FLOOR, box('block', [4, 0.6, 0], [0.6, 0.6, 0.6], { mass: 2000, friction: 0.1, bounce: 0 })]));
    const h = new Walker(heavy);
    heavy.bodies!.setVelocity('block', { x: -6, y: 0, z: 0 });
    let closest = Infinity;
    for (let i = 0; i < 120; i += 1) {
      h.step();
      closest = Math.min(closest, at(heavy, 'block').x - 0.6 - (h.position.x + 0.3));
    }
    // It came to where the character stood and went on, the character ahead of it all the way.
    expect(at(heavy, 'block').x).toBeLessThan(-1);
    expect(h.position.x).toBeLessThan(at(heavy, 'block').x - 0.85);
    expect(closest).toBeGreaterThan(-0.02);
    heavy.dispose();
  });

  it('stop at a character they pin to a wall', async () => {
    const port = await portOf(config([FLOOR, box('wall', [-0.9, 1, 0], [0.5, 1, 3]), box('block', [4, 0.6, 0], [0.6, 0.6, 0.6], { mass: 2000, friction: 0.05, bounce: 0 })]));
    const w = new Walker(port);
    port.bodies!.setVelocity('block', { x: -5, y: 0, z: 0 });
    w.walk(0, 120);
    expect(w.position.x).toBeGreaterThan(-0.1);
    expect(at(port, 'block').x).toBeGreaterThan(w.position.x + 0.85);
    expect(size(port.bodies!.state('block')!.velocity)).toBeLessThan(0.05);
    port.dispose();
  });

  it('carry who stands on them, and come to rest under a foot that stands still', async () => {
    const port = await portOf(config([FLOOR, box('raft', [0, 0.25, 0], [1, 0.25, 1], { mass: 200, friction: 0 })], [0.4, 1.41, 0]));
    const w = new Walker(port, [0.4, 1.41, 0]);
    w.walk(0, 90);
    expect(port.bodies!.state('raft')!.asleep).toBe(true);
    expect(w.grounded).toBe(true);
    port.bodies!.setVelocity('raft', { x: 2, y: 0, z: 0.5 });
    w.walk(0, 90);
    expect(at(port, 'raft').x).toBeGreaterThan(2.5);
    expect(w.position.x - at(port, 'raft').x).toBeCloseTo(0.4, 2);
    expect(w.position.z - at(port, 'raft').z).toBeCloseTo(0, 2);
    port.dispose();
  });

  it('give way under the weight on them and come back when it is gone', async () => {
    // A plank across a low log, a stone on its far end holding that end down; the character is five times the stone.
    const log = box('log', [0, 0.05, 0], [0.05, 0.05, 1]);
    const plank = box('plank', [0, 0.16, 0], [2, 0.05, 0.5], { mass: 20 });
    const stone = box('stone', [1.7, 0.37, 0], [0.15, 0.15, 0.15], { mass: 15, bounce: 0 });
    const port = await portOf(config([FLOOR, log, plank, stone], [-1.6, 0.91, 2]));
    const w = new Walker(port, [-1.6, 0.91, 2]);
    w.walk(0, 90);
    const down = at(port, 'stone').y;
    expect(port.bodies!.state('plank')!.asleep).toBe(true);
    // Onto the near end from the side: the far end comes up with the stone on it, and stays up while it stands there.
    for (let i = 0; i < 60; i += 1) w.step(0, -2);
    w.walk(0, 90);
    const up = at(port, 'stone').y;
    expect(up).toBeGreaterThan(down + 0.1);
    expect(port.bodies!.state('plank')!.asleep).toBe(true);
    w.walk(0, 60);
    expect(at(port, 'stone').y).toBeCloseTo(up, 3);
    for (let i = 0; i < 90; i += 1) w.step(0, 2);
    w.walk(0, 90);
    expect(at(port, 'stone').y).toBeLessThan(up - 0.1);
    port.dispose();
  });

  it('turn as they are allowed to, and keep to their plane', async () => {
    for (const [turn, leans, turns] of [['free', true, true], ['upright', false, true], ['fixed', false, false]] as const) {
      const port = await portOf(config([FLOOR, box('pillar', [2, 1, 0.35], [0.3, 1, 0.3], { mass: 60, turn })]));
      const w = new Walker(port);
      w.walk(3, 90);
      const q = port.bodies!.state('pillar')!.rotation;
      expect(lean(q) > 45).toBe(leans);
      if (!leans) expect(lean(q)).toBeLessThan(0.1);
      if (turns && !leans) expect(Math.abs(q.y)).toBeGreaterThan(0.1);
      if (!turns) expect(q.y).toBe(0);
      port.dispose();
    }
    const port = await portOf(config([FLOOR, { ...crate('c', 2, 0.6, {}), plane: { axis: 'z', origin: 0.6 } }]));
    const w = new Walker(port, [0, 0.91, 0]);
    w.walk(4, 90, 0.8);
    expect(at(port, 'c').z).toBe(Math.fround(0.6));
    expect(at(port, 'c').x).toBeGreaterThan(2.5);
    port.bodies!.setVelocity('c', { x: 0, y: 1, z: 5 }, { x: 3, y: 3, z: 3 });
    expect(port.bodies!.state('c')).toMatchObject({ velocity: { x: 0, y: 1, z: 0 }, spin: { x: 0, y: 0, z: 3 } });
    port.dispose();
  });

  it('hang where they were put until something touches them', async () => {
    const port = await portOf(config([FLOOR, crate('c', 2, 0, { asleep: true }, 1.2)]));
    const w = new Walker(port);
    w.walk(0, 60);
    expect(at(port, 'c').y).toBeCloseTo(1.2, 6);
    expect(w.knocks).toHaveLength(0);
    w.walk(4, 60);
    expect(at(port, 'c').y).toBeLessThan(0.4);
    port.dispose();
  });

  it('lie where they are laid down in the middle of what they do, a heap of them too, until something touches one', async () => {
    // Three that roll over each other, and one in the air.
    const port = await portOf(config([FLOOR, ...[0, 1, 2].map((i) => ball(`ball-${i}`, [5 + i * 0.35, 0.3 + i * 0.4, 0], 0.3, { spinDrag: 0, drag: 0 })), crate('up', 5, 6, {}, 8)]));
    const w = new Walker(port);
    const ids = ['ball-0', 'ball-1', 'ball-2', 'up'];
    port.bodies!.setVelocity('ball-2', { x: -3, y: 0, z: 1 });
    w.walk(0, 20);
    const was = ids.map((id) => port.bodies!.state(id)!);
    expect(was.every((s) => !s.asleep && size(s.velocity) > 0.1)).toBe(true);
    for (const id of ids) port.bodies!.rest(id);
    w.knocks = [];
    for (let i = 0; i < 60; i += 1) {
      w.step();
      expect([...w.moved]).toEqual([]);
    }
    ids.forEach((id, i) => expect(port.bodies!.state(id)).toEqual({ ...was[i]!, velocity: v3([0, 0, 0]), spin: v3([0, 0, 0]), asleep: true }));
    // They are in the world: a ray meets them, and what runs into one brings it, and those on it, to life.
    expect(port.raycast!(v3([5, 20, 6]), v3([0, -1, 0]), 30)?.entityId).toBe('up');
    port.bodies!.setVelocity('up', was[3]!.velocity, was[3]!.spin);
    w.step();
    expect([...w.moved]).toEqual(['up']);
    expect(port.bodies!.state('up')!.velocity.y).toBeCloseTo(was[3]!.velocity.y + (G / HZ), 1);
    expect(w.knocks).toEqual([]);
    port.addStaticColliders!([box('stone', [2, 0.3, 0], [0.3, 0.3, 0.3], { mass: 500, friction: 0 })]);
    port.bodies!.setVelocity('stone', v3([6, 0, 0]));
    w.walk(0, 60);
    expect(at(port, 'ball-0').x).toBeGreaterThan(was[0]!.position.x + 1);
    // One that is told to lie still when nobody has it does nothing.
    port.bodies!.rest('nobody');
    port.dispose();
  });

  it('fall when the ground under them goes, asleep or not', async () => {
    const port = await portOf(config([FLOOR, box('shelf', [5, 2, 0], [1, 0.1, 1]), crate('c', 5, 0, {}, 2.35)]));
    const w = new Walker(port);
    w.walk(0, 120);
    expect(port.bodies!.state('c')!.asleep).toBe(true);
    port.removeStaticColliders!(['shelf']);
    w.walk(0, 60);
    expect(at(port, 'c').y).toBeCloseTo(0.25, 1);
    port.dispose();
  });

  it('are neither moved nor slowed by colliders that come and go, or by a character that is placed', async () => {
    const fly = async (disturb: boolean): Promise<PhysicsVec3> => {
      const port = await portOf(config([FLOOR, crate('c', 5, 0, {}, 3)]));
      const w = new Walker(port);
      port.bodies!.setVelocity('c', { x: 3, y: 5, z: 1 }, { x: 0, y: 4, z: 0 });
      for (let i = 0; i < 30; i += 1) {
        w.step();
        if (!disturb) continue;
        port.addStaticColliders!([box(`far${i}`, [-40, 5, i], [0.2, 0.2, 0.2])]);
        if (i % 3 === 0) port.removeStaticColliders!([`far${i}`]);
        if (i === 20) port.placeCharacter!({ x: 0, y: 0.91, z: 0 });
      }
      const s = port.bodies!.state('c')!;
      port.dispose();
      return { x: s.position.x, y: s.position.y, z: s.velocity.y };
    };
    expect(await fly(true)).toEqual(await fly(false));
  });

  it('are pushed, sped up, put somewhere and held still when asked, and refuse what is no number', async () => {
    const port = await portOf(config([FLOOR, crate('c', 5, 0, { mass: 10, drag: 0, gravityScale: 0 }, 3)]));
    const b = port.bodies!;
    const w = new Walker(port);
    expect(b.count).toBe(1);
    expect(b.mass('c')).toBeCloseTo(10, 4);
    expect(b.push('c', { x: 20, y: 0, z: 0 })).toBe(true);
    w.step();
    expect(b.state('c')!.velocity.x).toBeCloseTo(2, 5);
    // Off its middle, the same push turns it as well.
    b.push('c', { x: 0, y: 20, z: 0 }, { x: at(port, 'c').x + 0.25, y: 3, z: 0 });
    expect(b.state('c')!.spin.z).toBeGreaterThan(1);
    // Held outside the loaded world, it goes on as it was.
    b.suspend('c', true);
    const held = b.state('c')!;
    w.walk(0, 30);
    expect(b.state('c')).toEqual(held);
    expect(w.moved.size).toBe(0);
    b.suspend('c', false);
    w.step();
    expect(at(port, 'c').x).toBeGreaterThan(held.position.x);
    const saved = b.state('c')!;
    expect(b.place('c', { x: 1, y: 2, z: 3 })).toBe(true);
    expect(b.state('c')).toMatchObject({ position: { x: 1, y: 2, z: 3 }, velocity: { x: 0, y: 0, z: 0 }, spin: { x: 0, y: 0, z: 0 } });
    expect(b.restore('c', saved)).toBe(true);
    expect(b.state('c')).toEqual(saved);
    expect(b.push('c', { x: NaN, y: 0, z: 0 })).toBe(false);
    expect(b.place('c', { x: 0, y: 0, z: 0 }, { x: 1, y: 1, z: 1, w: 1 })).toBe(false);
    expect(b.push('floor', { x: 1, y: 0, z: 0 })).toBe(false);
    expect(b.state('floor')).toBeUndefined();
    // Nothing of all that was a knock.
    expect(w.knocks).toHaveLength(0);
    port.dispose();
  });

  it('do not fall for ever: one that left the world is held there until it is put back', async () => {
    const port = await portOf(config([FLOOR, crate('c', 5, 0, {}, 3)]));
    const w = new Walker(port);
    port.bodies!.place('c', { x: 200, y: -9_999.5, z: 0 });
    w.walk(0, 60);
    const gone = at(port, 'c').y;
    w.walk(0, 60);
    expect(at(port, 'c').y).toBe(gone);
    port.bodies!.place('c', { x: 5, y: 1, z: 0 });
    w.walk(0, 60);
    expect(at(port, 'c').y).toBeCloseTo(0.25, 1);
    port.dispose();
  });

  it('start every run exactly alike, each where the run starts it', async () => {
    const pile = Array.from({ length: 24 }, (_, i) => crate(`b${i}`, 2 + (i % 3) * 0.51, (Math.floor(i / 3) % 4) * 0.52 - 0.8, {}, 0.25 + Math.floor(i / 12) * 0.5));
    const port = await portOf(config([FLOOR, ...pile], [0, 0.91, 0], { buildAtRunStart: true }));
    const run = (): string => {
      port.restartWorld!([{ position: { x: 0, y: 0.91, z: 0 } }]);
      const w = new Walker(port);
      for (let i = 0; i < 150; i += 1) w.step(4, Math.sin(i / 20));
      return JSON.stringify(pile.map((p) => port.bodies!.state(p.entityId))) + JSON.stringify(w.knocks);
    };
    const first = run();
    expect(run()).toBe(first);
    port.bodies!.startAt('b0', { x: -5, y: 0.25, z: 0 }, ID);
    port.restartWorld!([{ position: { x: 0, y: 0.91, z: 0 } }]);
    expect(at(port, 'b0').x).toBe(-5);
    expect(at(port, 'b1').x).toBeCloseTo(2.51, 5);
    port.dispose();
  });

  it('never keep a character from being put where one stands', async () => {
    const port = await portOf(config([FLOOR, crate('c', 3, 0)]));
    expect(port.characterClearance!({ x: 3, y: 0.91, z: 0 })).toMatchObject({ ok: true });
    port.dispose();
  });

  it('are refused as a mesh, as a posed body and with a value that is no number', async () => {
    const mesh: StaticColliderSpec3D = { entityId: 'm', shape: { type: 'mesh', vertices: [0, 0, 0, 1, 0, 0, 0, 0, 1], indices: [0, 1, 2] }, position: v3([0, 0, 0]), rotation: ID, dynamic: WOOD };
    for (const [bad, why] of [[mesh, 'invalid_shape'], [{ ...crate('c', 1, 0), kinematic: true }, 'invalid_config'], [crate('c', 1, 0, { friction: Number.NaN }), 'invalid_config'], [crate('c', 1, 0, { mass: 0 }), 'invalid_config']] as const) {
      const made = await createPhysicsPort3D(config([bad]));
      expect(made).toMatchObject({ ok: false, error: { reason: why } });
    }
  });
});
