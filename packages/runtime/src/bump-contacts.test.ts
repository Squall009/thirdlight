/**
 * Who moves whom when a player, people and animals meet, on open ground
 * without a physics world: by weight and strength, to the side they are on,
 * thrown when it was hard; who is told; who makes room; and what two do who
 * stand in each other from the start or ride on the same thing.
 */
import { characterBodyOf } from '@thirdlight/project-model';
import { describe, expect, it } from 'vitest';

import { BumpBody, type BumpWorld } from './bump-body';
import { BumpContacts, type Bump, type Bumper } from './bump-contacts';
import { Footing } from './footing';
import { planShape } from './plan-shapes';
import type { TransformState } from './types-simulation';

const HZ = 120;
const DT = 1 / HZ;
const COW = { capsule: { radius: 0.35, height: 1.4, offset: [0, -0.2] }, length: 2.3, weight: 600 };
const HEN = { capsule: { radius: 0.12, height: 0.4, offset: [0, -0.7] }, weight: 2 };

type Some = { at: readonly [number, number]; body?: object; parent?: string; walks?: readonly [number, number] };

/** People on an endless floor and a player (100 kg push, 75 kg). Each step: the players' moves, then everybody's own. */
function field(people: Record<string, Some>, player: { at: readonly [number, number]; strength?: number } = { at: [-50, 0] }) {
  const curr = new Map<string, TransformState>();
  const parents = new Map<string, string>();
  const put = (id: string, x: number, z: number): void => void curr.set(id, { position: [x, 0.9, z], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
  let step = 0;
  const w: BumpWorld = { dt: DT, gravityY: -19.62, footing: new Footing(() => undefined), step: () => step, curr: () => curr, parentOf: (id) => parents.get(id), fallSpeed: () => null, facing: () => null, planeOf: () => null };
  const bodies: BumpBody[] = [];
  for (const [id, s] of Object.entries(people)) {
    put(id, s.at[0], s.at[1]);
    if (s.parent !== undefined) parents.set(id, s.parent);
    if (s.body === undefined && s.parent === undefined && id.startsWith('ride')) continue;
    const b = new BumpBody(id, characterBodyOf(s.body ?? {}));
    b.firm = !b.settings.givesWay;
    bodies.push(b);
  }
  for (const b of bodies) b.start(w);
  const contacts = new BumpContacts();
  const p: Bumper & { x: number; z: number } = { id: 'player', weight: 75, strength: player.strength ?? 100, shape: { ...planShape(), radius: 0.3, low: 0, high: 1.8, x: player.at[0], z: player.at[1] }, speedX: 0, speedZ: 0, x: player.at[0], z: player.at[1] };
  const bumps: Bump[] = [];
  const thrown = { x: 0, z: 0 };
  const out = { x: 0, z: 0 };
  /** A step in which the player means to go at (vx, vz) m/s and what people ride on moves by (rx, rz) m (`carried`: the player with it). Answers how far the player got. */
  const go = (vx: number, vz: number, ride: readonly [number, number] = [0, 0], carried = false): { x: number; z: number } => {
    step += 1;
    for (const [id, t] of curr) {
      if (!id.startsWith('ride')) continue;
      t.position[0]! += ride[0];
      t.position[2]! += ride[1];
    }
    p.shape.x = p.x;
    p.shape.z = p.z;
    for (const b of bodies) b.look(w, false);
    const [mx, mz] = [vx * DT + (carried ? ride[0] : 0), vz * DT + (carried ? ride[1] : 0)];
    const met = contacts.meet(p, bodies, w, mx, mz, out);
    const [x, z] = met ? [out.x, out.z] : [mx, mz];
    thrown.x += contacts.shove.x;
    thrown.z += contacts.shove.z;
    p.x = p.shape.x = p.x + x;
    p.z = p.shape.z = p.z + z;
    p.speedX = x * HZ;
    p.speedZ = z * HZ;
    for (const b of bodies) {
      const walks = people[b.id]!.walks;
      if (walks !== undefined) b.place(w, [b.at.home[0] + walks[0] * DT, b.at.home[1], b.at.home[2] + walks[1] * DT]);
      b.look(w, false);
      b.plan(w);
      contacts.makeRoom(p, b, w);
      b.shape.x += b.wantX;
      b.shape.z += b.wantZ;
    }
    contacts.around(p, bodies, w, (tx, tz) => {
      thrown.x += tx;
      thrown.z += tz;
    });
    for (let i = 0; i < bodies.length; i += 1) for (let j = i + 1; j < bodies.length; j += 1) contacts.apart(bodies[i]!, bodies[j]!, w);
    for (const b of bodies) {
      b.shape.x -= b.wantX;
      b.shape.z -= b.wantZ;
      b.go(w);
      b.end(w);
    }
    bumps.push(...contacts.bumps);
    contacts.endStep(DT);
    return { x, z };
  };
  const body = (id: string): BumpBody => bodies.find((b) => b.id === id)!;
  return { go, body, p, bumps, thrown, apart: (a: string, b: string) => Math.hypot(body(a).shape.x - body(b).shape.x, body(a).shape.z - body(b).shape.z), from: (id: string) => Math.hypot(body(id).shape.x - p.x, body(id).shape.z - p.z) };
}

describe('a player among people', () => {
  it('walks on with who is in front at its share of the strength and their weight', () => {
    const pace: number[] = [];
    for (const [body, strength] of [[HEN, 100], [{}, 100], [{}, 300], [COW, 100], [{ givesWay: false }, 100], [{}, 0]] as const) {
      const f = field({ npc: { at: [0.7, 0], body } }, { at: [0, 0], strength });
      let far = 0;
      for (let i = 0; i < 30; i += 1) {
        const { x } = f.go(2, 0);
        if (i >= 20) far += x;
        expect(f.from('npc')).toBeGreaterThan(0.3 + (body === HEN ? 0.12 : body === COW ? 0.35 : 0.3) - 1e-3);
      }
      pace.push((far * HZ) / 10);
    }
    const [hen, adult, strong, cow, guard, weak] = pace as [number, number, number, number, number, number];
    expect(hen).toBeGreaterThan(1.9);
    expect(adult).toBeGreaterThan(1);
    expect(adult).toBeLessThan(1.7);
    expect(strong).toBeGreaterThan(adult + 0.2);
    expect(cow).toBeLessThan(0.6);
    expect(cow).toBeGreaterThan(0.1);
    expect(guard).toBeCloseTo(0, 6);
    expect(weak).toBeCloseTo(0, 6);
  });

  it('sends them to the side they are on, and to its left when they are dead ahead', () => {
    for (const [z, side] of [[0.15, 1], [-0.15, -1], [0, -1]] as const) {
      const f = field({ npc: { at: [0.8, z] } }, { at: [0, 0] });
      for (let i = 0; i < 120; i += 1) f.go(2, 0);
      expect(Math.sign(f.body('npc').shape.z - z)).toBe(side);
      // It is past them, and never walked through them.
      expect(f.p.x).toBeGreaterThan(1.3);
    }
  });

  it('is told once for a bump, again after they were apart, and not of one softer than they mind', () => {
    const f = field({ npc: { at: [1.2, 0.05], body: { givesWay: false, impactSpeed: 1.5 } } }, { at: [0, 0] });
    for (let i = 0; i < 90; i += 1) f.go(2, 0);
    expect(f.bumps).toHaveLength(1);
    expect(f.bumps[0]).toMatchObject({ a: 'player', b: 'npc' });
    expect(f.bumps[0]!.speed).toBeCloseTo(2, 1);
    expect(f.bumps[0]!.nx).toBeGreaterThan(0.95);
    // Where they touch, at the middle of the height they share.
    expect(f.bumps[0]!.point[0]).toBeCloseTo(0.9, 1);
    expect(f.bumps[0]!.point[1]).toBeCloseTo(0.9, 6);
    for (let i = 0; i < 60; i += 1) f.go(-2, 0);
    f.p.z = 0;
    for (let i = 0; i < 90; i += 1) f.go(2, 0);
    expect(f.bumps).toHaveLength(2);
    const soft = field({ npc: { at: [1.2, 0.05], body: { impactSpeed: 2.5 } } }, { at: [0, 0] });
    for (let i = 0; i < 120; i += 1) soft.go(2, 0);
    expect(soft.bumps).toEqual([]);
  });

  it('shares its momentum with who it runs into; the heavier the other one, the more it is thrown back, and never faster than it came', () => {
    const lost: number[] = [];
    for (const body of [HEN, {}, COW, { givesWay: false }]) {
      const f = field({ npc: { at: [0.9, 0.02], body } }, { at: [0, 0] });
      for (let i = 0; i < 30 && f.bumps.length === 0; i += 1) f.go(6, 0);
      const b = f.body('npc');
      const mine = Math.hypot(f.thrown.x, f.thrown.z);
      // (They have caught themselves for one step already: 4.5 m/s².)
      if (!b.firm) expect(mine * 75).toBeCloseTo((Math.hypot(b.leftX, b.leftZ) + 4.5 * DT) * b.settings.weight, 3);
      lost.push(-f.thrown.x);
    }
    expect(lost[0]).toBeLessThan(0.3);
    expect(lost[1]).toBeCloseTo(3, 0);
    expect(lost[2]).toBeGreaterThan(4.5);
    expect(lost[3]).toBeCloseTo(6, 1);
    // Three who are met in the same step are one wall.
    const guard = { givesWay: false };
    const besides = 0.9 - 0.6 + Math.sqrt(0.6 ** 2 - 0.5 ** 2);
    const wall = field({ a: { at: [besides, -0.5], body: guard }, b: { at: [0.9, 0], body: guard }, c: { at: [besides, 0.5], body: guard } }, { at: [0, 0] });
    while (wall.bumps.length === 0) wall.go(6, 0);
    expect(wall.bumps).toHaveLength(3);
    expect(-wall.thrown.x).toBeCloseTo(6, 6);
  });

  it('nobody bumps into one who is out of it, or whose head it walks over', () => {
    const f = field({ off: { at: [1, 0] }, hen: { at: [2, 0], body: HEN } }, { at: [0, 0] });
    f.body('off').off = true;
    f.p.shape.low = 0.5;
    f.p.shape.high = 2.3;
    for (let i = 0; i < 180; i += 1) f.go(2, 0);
    expect(f.p.x).toBeCloseTo(3, 6);
    expect(f.bumps).toEqual([]);
  });
});

describe('making room', () => {
  it('starts as long before they would touch as they look ahead, just as far as it takes, and only for who comes their way', () => {
    const f = field({ npc: { at: [3, 0.1], body: { stepAside: 0.5 } }, aside: { at: [3, -0.8], body: { stepAside: 0.5 } } }, { at: [0, 0] });
    let began = -1;
    for (let i = 0; i < 240; i += 1) {
      f.go(2, 0);
      if (began < 0 && f.body('npc').shape.z > 0.1) began = i;
      expect(f.from('npc')).toBeGreaterThan(0.6);
    }
    // They would touch after 2.4 m, at 1.2 s: half a second before that.
    expect(began * DT).toBeGreaterThan(0.65);
    expect(began * DT).toBeLessThan(0.75);
    expect(f.body('aside').away).toBe(0);
    expect(f.bumps).toEqual([]);
    // One who walks away from them, or stands, moves nobody.
    const g = field({ npc: { at: [1, 0.1], body: { stepAside: 2 } } }, { at: [0, 0] });
    for (let i = 0; i < 60; i += 1) g.go(-2, 0);
    for (let i = 0; i < 60; i += 1) g.go(0, 0);
    expect(g.body('npc').away).toBe(0);
  });

  it('who does not give way makes no room either', () => {
    const f = field({ npc: { at: [2, 0.1], body: { stepAside: 1, givesWay: false } } }, { at: [0, 0] });
    for (let i = 0; i < 60; i += 1) f.go(2, 0);
    expect(f.body('npc').away).toBe(0);
  });
});

describe('two others', () => {
  it('who meet are apart again, the lighter one the further from its way', () => {
    const f = field({ man: { at: [-1, 0.05], walks: [1.2, 0] }, cow: { at: [1.5, 0], body: COW } });
    let most = 0;
    for (let i = 0; i < 360; i += 1) {
      f.go(0, 0);
      most = Math.max(most, f.body('cow').away);
    }
    expect(most).toBeLessThan(0.25);
    expect(most).toBeGreaterThan(0.02);
    expect(f.body('man').shape.x).toBeGreaterThan(1);
  });

  it('who are run into by one another are both thrown, by the other one’s weight', () => {
    const f = field({ bull: { at: [-2.5, 0], body: COW, walks: [7, 0] }, man: { at: [0, 0.02] } });
    for (let i = 0; i < 60 && f.bumps.length === 0; i += 1) f.go(0, 0);
    expect(f.bumps).toHaveLength(1);
    const [bull, man] = [f.body('bull'), f.body('man')];
    expect(Math.hypot(man.leftX, man.leftZ)).toBeGreaterThan(5);
    expect(Math.hypot(bull.leftX, bull.leftZ)).toBeLessThan(1.2);
  });

  it('who belong in each other stay as they are, and are apart from everybody else', () => {
    const f = field({ he: { at: [0, 0] }, she: { at: [0.4, 0] }, other: { at: [0.2, 0.5], walks: [0, -0.8] } });
    for (let i = 0; i < 30; i += 1) f.go(0, 0);
    const pair = field({ he: { at: [0, 0] }, she: { at: [0.4, 0] } });
    for (let i = 0; i < 60; i += 1) pair.go(0, 0);
    expect(pair.apart('he', 'she')).toBeCloseTo(0.4, 9);
    expect(pair.body('he').awake).toBe(false);
    expect(f.apart('he', 'other')).toBeGreaterThan(0.59);
    expect(f.apart('she', 'other')).toBeGreaterThan(0.59);
  });

  it('who stood in each other by chance are moved apart little by little once one of them walks', () => {
    const f = field({ he: { at: [0, 0], walks: [0, 1] }, she: { at: [0.1, 0] } });
    let last = 0.1;
    for (let i = 0; i < 60; i += 1) {
      f.go(0, 0);
      expect(f.apart('he', 'she') - last).toBeLessThan(5 * DT);
      last = f.apart('he', 'she');
    }
    expect(last).toBeGreaterThan(0.59);
  });
});

describe('on something that moves', () => {
  it('two on it feel only what they do themselves, one who stands beside it feels its speed', () => {
    const on = field({ ride: { at: [0, 0] }, npc: { at: [0.62, 0], body: {}, parent: 'ride' } }, { at: [0, 0] });
    for (let i = 0; i < 120; i += 1) on.go(0, 0, [10 * DT, 0], true);
    expect(on.bumps).toEqual([]);
    expect(on.body('npc').away).toBe(0);
    expect(on.p.x).toBeCloseTo(10, 6);
    // The other way round it comes at the player with the ride.
    for (let i = 0; i < 120; i += 1) on.go(0, 0, [-10 * DT, 0], true);
    expect(on.bumps).toEqual([]);
    const beside = field({ ride: { at: [0, 0] }, npc: { at: [0, 0], body: {}, parent: 'ride' } }, { at: [2, 0.05] });
    for (let i = 0; i < 60; i += 1) beside.go(0, 0, [5 * DT, 0]);
    expect(beside.bumps).toHaveLength(1);
    expect(beside.bumps[0]!.speed).toBeCloseTo(5, 1);
    expect(beside.thrown.x).toBeGreaterThan(1.5);
    expect(beside.body('npc').away).toBeGreaterThan(0.1);
  });
});
