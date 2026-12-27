/**
 * The people and animals of a game as a whole, on open ground without a
 * physics world: who takes part in a step and who does not, what is written
 * to their objects meanwhile (a server, a timeline, what they ride on), what
 * scripts and animators are told, and what a save keeps.
 */
import { describe, expect, it } from 'vitest';

import { CharacterBodySystem, pushedSaveProblem, type PushedSave } from './character-bodies';
import { MotionPath } from './motion-path';
import type { PathPoint } from './path-point';
import { NearPlayers } from './near-players';
import type { PhysicsPlane } from './ports';
import type { ImpactEventRecord } from './types-behavior';
import type { TransformState } from './types-simulation';

const HZ = 60;
const DT = 1 / HZ;

type Some = { at: readonly [number, number, number]; body?: object; parent?: string };

/** A game with these objects and a player (75 kg, pushes with 100 kg), whose centre and theirs are 0.9 m up. Those within `range` metres of the player take part. */
function game(objects: Record<string, Some>, player: readonly [number, number] = [-50, 0], range = Infinity) {
  const curr = new Map<string, TransformState>([['player', { position: [player[0], 0.9, player[1]], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }]]);
  const parents = new Map<string, string>();
  const inactive = new Set<string>();
  const suspended = new Set<string>();
  const servers = new Set<string>();
  const planes = new Map<string, PhysicsPlane>();
  const impacts: ImpactEventRecord[] = [];
  const thrown: (readonly number[])[] = [];
  const lying: string[] = [];
  const speed = { x: 0, z: 0 };
  let prev = new Map<string, TransformState>();
  let step = 0;
  const nearby = new NearPlayers(range, HZ, (add) => add(curr.get('player')!.position[0], curr.get('player')!.position[2]));
  const people = new CharacterBodySystem({
    hz: HZ,
    gravityY: -19.62,
    physics3d: undefined,
    looseBodies: { state: () => undefined, weightOf: () => undefined, covers: () => false },
    nearby,
    curr: () => curr,
    prev: () => prev,
    parentOf: (id) => parents.get(id) ?? (curr.has(id) ? null : undefined),
    inactive: () => inactive,
    suspended: (id) => suspended.has(id),
    fallSpeed: () => null,
    facing: () => null,
    planeOf: (id) => planes.get(id) ?? null,
    followsServer: (id) => servers.has(id),
    players: () => ['player'],
    player: () => ({ weight: 75, strength: 100, radius: 0.3, x: 0, z: 0, bottom: -0.9, top: 0.9, speedX: speed.x, speedZ: speed.z }),
    throwPlayer: (_id, v) => void thrown.push(v),
    lies: (id, down) => void lying.push(`${id} ${down ? 'lies' : 'stands'}`),
    stepIndex: () => step,
    impacts: (list) => void impacts.push(...list),
  });
  /** Objects come into the game, in the order they are named. */
  const come = (some: Record<string, Some>): void => {
    for (const [id, s] of Object.entries(some)) {
      curr.set(id, { position: [...s.at], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
      if (s.parent !== undefined) parents.set(id, s.parent);
    }
    people.track(Object.entries(some).map(([id, s]) => ({ id, components: s.body === undefined ? {} : { characterBody: s.body } })));
  };
  come(objects);
  const at = (id: string): readonly number[] => curr.get(id)!.position;
  /** A step in which the player means to go at (vx, vz) m/s; then scripts and servers write (`writes`), then the timelines (`plays`). `held`: the game stands still. */
  const go = (vx = 0, vz = 0, { writes, plays, held = false }: { writes?: () => void; plays?: () => void; held?: boolean } = {}): void => {
    nearby.step();
    people.beginStep();
    prev = structuredClone(curr);
    step += 1;
    if (!held) {
      const move = { x: vx * DT, y: 0, z: vz * DT };
      people.meet('player', move);
      const p = curr.get('player')!.position;
      p[0]! += move.x;
      p[2]! += move.z;
      speed.x = move.x * HZ;
      speed.z = move.z * HZ;
    }
    writes?.();
    if (!held) people.noteWrites();
    plays?.();
    people.settle(held);
  };
  const run = (steps: number, vx = 0, vz = 0, writes?: () => void): void => {
    for (let i = 0; i < steps; i += 1) go(vx, vz, { ...(writes !== undefined ? { writes } : {}) });
  };
  return { people, go, run, at, come, curr, inactive, suspended, servers, planes, impacts, thrown, lying, stepIndex: () => step };
}

const ADULT = {};

describe('who takes part', () => {
  it('an object without a body is none of them', () => {
    const g = game({ crate: { at: [1, 0.9, 0] } }, [0, 0]);
    g.run(60, 2);
    expect(g.at('player')[0]).toBeCloseTo(2, 9);
    expect(g.at('crate')).toEqual([1, 0.9, 0]);
    expect(g.people.place('crate', [5, 5, 5])).toBe(false);
    expect(g.people.walked('crate')).toBeNull();
    expect(g.people.motionOf('crate')).toBeUndefined();
    expect(g.people.setActive('crate', false)).toBe(false);
    expect(g.people.throw('crate', 1, 0, 0)).toBe(false);
    expect(g.people.soundOf('crate')).toBeNull();
    expect(g.people.saveState()).toBeNull();
  });

  it('one whose ground is not loaded stands still and is in nobody’s way, and goes on once it is', () => {
    const g = game({ npc: { at: [1, 0.9, 0.05], body: ADULT }, other: { at: [1.5, 0.9, 0.3], body: ADULT } }, [0, 0]);
    g.run(24, 2);
    const pushed = [...g.at('npc')];
    expect(pushed[0]).toBeGreaterThan(1.05);
    g.suspended.add('npc');
    g.run(60, 2);
    expect(g.at('npc')).toEqual(pushed);
    expect(g.people.throw('npc', 3, 0, 0)).toBe(false);
    g.suspended.clear();
    g.run(240);
    expect(g.at('npc')).toEqual([1, 0.9, 0.05]);
  });

  it('the ground is asked for only for who is on the way', () => {
    const g = game({ a: { at: [1, 0.9, 0], body: ADULT }, b: { at: [9, 0.9, 0], body: ADULT } }, [0, 0]);
    const asked = (): string[] => {
      const ids: string[] = [];
      g.people.suspensionPoints((id, _x, y, _z) => {
        ids.push(id);
        expect(y).toBeDefined();
        return undefined;
      });
      return ids;
    };
    expect(asked()).toEqual([]);
    g.run(30, 2);
    expect(asked()).toEqual(['a']);
  });

  it('one switched off is in nobody’s way, and stands where its object is when it comes back', () => {
    const g = game({ npc: { at: [1, 0.9, 0], body: ADULT } }, [0, 0]);
    g.run(20, 2);
    expect(g.at('npc')[0]).toBeGreaterThan(1);
    g.inactive.add('npc');
    g.people.activeChanged(['npc'], []);
    const left = [...g.at('npc')];
    g.run(120, 2);
    expect(g.at('npc')).toEqual(left);
    expect(g.at('player')[0]).toBeGreaterThan(4);
    g.inactive.clear();
    g.people.activeChanged([], ['npc']);
    g.run(240);
    expect(g.at('npc')).toEqual(left);
  });

  it('who left the game is in nobody’s way', () => {
    const g = game({ npc: { at: [1, 0.9, 0], body: ADULT } }, [0, 0]);
    g.people.forget(['npc']);
    g.curr.delete('npc');
    g.run(60, 2);
    expect(g.at('player')[0]).toBeCloseTo(2, 9);
  });

  it('a rider and the horse under them are not pushed apart, and both go where the horse is pushed', () => {
    const horse = { capsule: { radius: 0.3, height: 1.6, offset: [0, 0] }, weight: 100 };
    const g = game({ horse: { at: [1, 0.9, 0], body: horse }, rider: { at: [0, 0.6, 0], body: ADULT, parent: 'horse' } }, [0, 0]);
    g.run(40, 0);
    expect(g.at('rider')).toEqual([0, 0.6, 0]);
    g.run(40, 2);
    expect(g.at('horse')[0]).toBeGreaterThan(1.1);
    expect(Math.hypot(g.at('rider')[0]!, g.at('rider')[2]!)).toBeLessThan(0.3);
  });

  it('nobody held on a plane is pushed off it', () => {
    const g = game({ npc: { at: [1, 0.9, 0], body: ADULT } }, [0, 0]);
    g.planes.set('npc', { axis: 'z', origin: 0 });
    let most = 0;
    for (let i = 0; i < 90; i += 1) {
      g.go(2, 0);
      expect(g.at('npc')[2]).toBe(0);
      most = Math.max(most, g.at('npc')[0]!);
    }
    expect(most).toBeGreaterThan(1.5);
  });

  it('it makes no difference in which order they came', () => {
    const row = Object.fromEntries(Array.from({ length: 12 }, (_, i): [string, Some] => [`n${String(i).padStart(2, '0')}`, { at: [1 + 0.7 * (i % 4), 0.9, 0.7 * Math.floor(i / 4) - 0.7], body: ADULT }]));
    const back = Object.fromEntries(Object.entries(row).reverse());
    const [a, b] = [game(row, [0, 0]), game(back, [0, 0])];
    a.run(120, 3, 0.2);
    b.run(120, 3, 0.2);
    for (const id of [...Object.keys(row), 'player']) expect(b.at(id)).toEqual(a.at(id));
    expect(b.impacts).toEqual(a.impacts);
    expect(a.impacts.length).toBeGreaterThan(4);
  });
});

describe('far from every player', () => {
  const FAR = 60;

  it('nobody is pushed apart, and it begins when a player comes near', () => {
    const two = { a: { at: [500, 0.9, 0], body: ADULT }, b: { at: [500.3, 0.9, 0], body: ADULT } } as const;
    const g = game(two, [0, 0], FAR);
    // They stand in each other where they belong: only one who comes along would push them.
    let x = 0;
    const walks = (): void => {
      x = (x + 0.02) % 3;
      g.curr.get('a')!.position.splice(0, 3, 499 + x, 0.9, 0);
    };
    g.run(300, 0, 0, walks);
    expect(g.at('b')).toEqual([500.3, 0.9, 0]);
    expect(g.people.near()).toEqual([]);
    expect(g.at('a')).toEqual([499 + x, 0.9, 0]);
    g.curr.get('player')!.position.splice(0, 3, 470, 0.9, 0);
    g.run(300, 0, 0, walks);
    expect(g.people.near().map((b) => b.id)).toEqual(['a', 'b']);
    expect(Math.hypot(g.at('b')[0]! - 500.3, g.at('b')[2]!)).toBeGreaterThan(0.2);
  });

  it('one who was pushed goes back all the same, and takes no part when they are there', () => {
    const g = game({ npc: { at: [1, 0.9, 0], body: ADULT } }, [0, 0], FAR);
    g.run(24, 3);
    const pushed = g.at('npc')[0]!;
    expect(pushed).toBeGreaterThan(1.1);
    // The player is somewhere else at once.
    g.curr.get('player')!.position.splice(0, 3, 900, 0.9, 0);
    g.run(20);
    expect(g.people.near().map((b) => b.id)).toEqual(['npc']);
    expect(g.at('npc')[0]).not.toBe(1);
    g.run(400);
    expect(g.at('npc')).toEqual([1, 0.9, 0]);
    expect(g.people.near()).toEqual([]);
  });

  it('one who does not come back stays where they were pushed to, whatever moves them', () => {
    const g = game({ npc: { at: [1, 0.9, 0], body: { returns: false } } }, [0, 0], FAR);
    g.servers.add('npc');
    g.run(30, 3);
    g.curr.get('player')!.position.splice(0, 3, 900, 0.9, 0);
    g.run(120, 0, 0, () => void g.curr.get('npc')!.position.splice(0, 3, 1, 0.9, 0));
    const [x, , z] = g.at('npc');
    expect(Math.hypot(x! - 1, z!)).toBeGreaterThan(0.1);
    let went = 0;
    g.run(120, 0, 0, () => {
      went += 0.01;
      g.curr.get('npc')!.position.splice(0, 3, 1, 0.9, went);
    });
    expect(g.at('npc')[0]).toBeCloseTo(x!, 9);
    expect(g.at('npc')[2]).toBeCloseTo(z! + went, 9);
  });

  it('a throw takes hold of one there, and they are where they belong when it is over', () => {
    const g = game({ npc: { at: [800, 0.9, 0], body: ADULT }, by: { at: [801.2, 0.9, 0.1], body: ADULT } }, [0, 0], FAR);
    g.run(10);
    expect(g.people.within(801, 0, 3).map((b) => b.id)).toEqual(['by', 'npc']);
    expect(g.people.throw('npc', 5, 3, 0)).toBe(true);
    let [far, high] = [0, 0];
    for (let i = 0; i < 40; i += 1) {
      g.go();
      far = Math.max(far, g.at('npc')[0]! - 800);
      high = Math.max(high, g.at('npc')[1]! - 0.9);
    }
    expect(far).toBeGreaterThan(1.5);
    expect(high).toBeGreaterThan(0.2);
    g.run(600);
    expect(g.at('npc')).toEqual([800, 0.9, 0]);
    expect(g.people.near()).toEqual([]);
  });

  it('those who walk are told how they walk, their scripts and models see it, and it goes on without a jump when a player comes', () => {
    // One walks by themselves, one walks about on a cart that drives.
    const g = game({ npc: { at: [500, 0.9, 0], body: ADULT }, cart: { at: [600, 0, 0] }, rider: { at: [2, 0.9, 0], body: ADULT, parent: 'cart' } }, [0, 0], FAR);
    let z = 0;
    const walk = (): void => {
      z += 1.3 * DT;
      g.curr.get('npc')!.position.splice(0, 3, 500, 0.9, z);
      const cart = g.curr.get('cart')!;
      cart.position[2]! += 3 * DT;
      g.curr.get('rider')!.position[0]! += 0.5 * DT;
    };
    const feeds = g.people.feeds();
    const paces: number[] = [];
    for (let i = 0; i < 90; i += 1) {
      g.go(0, 0, { writes: walk });
      paces.push(feeds.get('npc')!.pace);
      expect(feeds.get('npc')!).toMatchObject({ grounded: true, landed: false, bumped: false, velocityY: 0 });
      // Asked again in the same step it is the same.
      expect(feeds.get('npc')!.pace).toBe(paces[i]);
      const { pace } = feeds.get('rider')!;
      if (i > 60) expect(pace).toBeCloseTo(0.5, 6);
    }
    expect(g.people.near()).toEqual([]);
    expect(paces[89]).toBeCloseTo(1.3, 6);
    for (let i = 1; i < 90; i += 1) expect(Math.abs(paces[i]! - paces[i - 1]!)).toBeLessThan(15 * DT + 1e-9);
    expect(g.people.motionOf('npc')).toMatchObject({ awake: true });
    g.people.motionOf('npc')!.velocity.forEach((v, k) => expect(v).toBeCloseTo([0, 0, 1.3][k]!, 6));
    g.people.motionOf('rider')!.velocity.forEach((v, k) => expect(v).toBeCloseTo([0.5, 0, 3][k]!, 6));
    // How far it went by itself is counted on, whoever is near.
    const from = g.people.walked('npc')!.z;
    g.curr.get('player')!.position.splice(0, 3, 480, 0.9, 0);
    for (let i = 0; i < 60; i += 1) {
      const before = g.people.walked('npc')!.z;
      g.go(0, 0, { writes: walk });
      expect(g.people.walked('npc')!.z - before).toBeCloseTo(1.3 * DT, 9);
      expect(feeds.get('npc')!.pace).toBeCloseTo(1.3, 6);
    }
    expect(g.people.near().map((b) => b.id)).toEqual(['npc']);
    expect(g.people.walked('npc')!.z - from).toBeCloseTo(1.3, 6);
    expect(g.people.of('npc')!.velocity[2]).toBeCloseTo(1.3, 6);
    expect(g.at('npc')).toEqual([500, 0.9, z]);
  });

  it('one there is where its object is, for whoever asks', () => {
    const g = game({ npc: { at: [500, 0.9, 0], body: ADULT }, off: { at: [501, 0.9, 0], body: ADULT } }, [0, 0], FAR);
    g.run(30, 0, 0, () => void (g.curr.get('npc')!.position[0]! += 0.02));
    expect(g.people.of('npc')!.shape).toMatchObject({ x: g.at('npc')[0], z: 0, low: 0, high: 1.8 });
    expect(g.people.of('npc')!.awake).toBe(false);
    g.inactive.add('off');
    g.people.activeChanged(['off'], []);
    expect(g.people.of('off')).toBeUndefined();
    expect(g.people.within(500, 0, 5).map((b) => b.id)).toEqual(['npc']);
    expect(g.people.within(400, 0, 5)).toEqual([]);
    g.inactive.clear();
    g.people.activeChanged([], ['off']);
    g.go();
    expect(g.people.within(500, 0, 5).map((b) => b.id)).toEqual(['npc', 'off']);
  });

  it('a save has those who were pushed for good stand there, near a player or not', () => {
    const cast: Record<string, Some> = { npc: { at: [500, 0.9, 0], body: { returns: false } }, home: { at: [502, 0.9, 0], body: ADULT } };
    const g = game(cast, [0, 0], FAR);
    g.go();
    g.people.throw('npc', 3, 0, 0);
    g.run(200);
    const saved = JSON.parse(JSON.stringify(g.people.saveState())) as PushedSave;
    expect(Object.keys(saved)).toEqual(['npc']);
    const at = [...g.at('npc')];
    expect(at[0]).toBeGreaterThan(500.5);
    const h = game(cast, [0, 0], FAR);
    h.go();
    h.people.restoreState(saved);
    h.run(120, 0, 0, () => undefined);
    h.at('npc').forEach((x, k) => expect(x).toBeCloseTo(at[k]!, 9));
    expect(h.people.saveState()!['npc']!.at![0]).toBeCloseTo(at[0]! - 500, 9);
    h.people.restoreState(undefined);
    h.go();
    expect(h.at('npc')).toEqual([500, 0.9, 0]);
  });
});

describe('what else moves them', () => {
  it('a server says where one belongs, and a push stays on top of that', () => {
    const g = game({ npc: { at: [1, 0.9, 0.05], body: ADULT } }, [0, 0]);
    g.servers.add('npc');
    // The server knows of no push: it walks on along z in uneven steps.
    let z = 0.05;
    const writes = (): void => {
      z += (g.stepIndex() % 3) * 0.01;
      g.curr.get('npc')!.position.splice(0, 3, 1, 0.9, z);
    };
    let most = 0;
    for (let i = 0; i < 60; i += 1) {
      g.go(2, 0, { writes });
      most = Math.max(most, g.at('npc')[0]! - 1);
    }
    expect(most).toBeGreaterThan(0.1);
    g.run(240, 0, 0, writes);
    expect(g.at('npc')[0]).toBeCloseTo(1, 9);
    expect(g.at('npc')[2]).toBeCloseTo(z, 9);
  });

  it('while a timeline has one, nothing else moves it, and others go out of its way', () => {
    const g = game({ star: { at: [0, 0.9, 5], body: ADULT }, extra: { at: [1, 0.9, 5.02], body: ADULT } });
    // Somebody has just pushed it off its mark when the timeline takes it, and pushes it again while that plays.
    g.people.throw('star', 0, 2, -3);
    g.run(6);
    expect(g.at('star')[2]).toBeLessThan(4.9);
    let x = 0;
    const plays = (): void => {
      x += 0.02;
      g.curr.get('star')!.position.splice(0, 3, x, 0.9, 5);
      g.people.timelineMove('star');
    };
    for (let i = 0; i < 120; i += 1) {
      if (i === 50) g.people.throw('star', 0, 3, 3);
      g.go(0, 0, { plays, held: i > 100 });
      expect(g.at('star')).toEqual([x, 0.9, 5]);
    }
    expect(Math.abs(g.at('extra')[2]! - 5)).toBeGreaterThan(0.3);
    expect(g.at('star')[0]).toBeGreaterThan(2);
    // The scene is over: it gives way like anybody else, from where the timeline left it.
    expect(g.people.throw('star', 0, 0, 2)).toBe(true);
    g.run(20);
    expect(g.at('star')[2]).toBeGreaterThan(5.1);
    g.run(300);
    expect(g.at('star')).toEqual([x, 0.9, 5]);
  });

  it('when the game stands still so do they, and nothing is told twice', () => {
    const g = game({ npc: { at: [0.9, 0.9, 0], body: ADULT } }, [0, 0]);
    while (g.impacts.length === 0) g.go(5, 0);
    const feed = g.people.feeds().get('npc')!;
    expect(feed.bumped).toBe(true);
    const at = [...g.at('npc')];
    for (let i = 0; i < 30; i += 1) {
      g.go(0, 0, { held: true });
      expect(feed.bumped).toBe(false);
      expect(feed.pace).toBeLessThan(0.3);
    }
    expect(feed.pace).toBe(0);
    expect(g.at('npc')).toEqual(at);
    expect(g.impacts).toHaveLength(2);
    g.go();
    expect(g.at('npc')[0]).toBeGreaterThan(at[0]!);
  });
});

describe('what is told', () => {
  it('both sides of a bump hear of it, each from its own side', () => {
    const g = game({ npc: { at: [0.9, 0.9, 0], body: { ...ADULT, sound: { clip: 'oof', volume: 0.5 } } } }, [0, 0]);
    while (g.impacts.length === 0) g.go(5, 0);
    const [a, b] = g.impacts;
    expect(g.impacts).toHaveLength(2);
    expect(a).toMatchObject({ type: 'impact', entity: 'npc', other: 'player', stepIndex: g.stepIndex() });
    expect(b).toMatchObject({ type: 'impact', entity: 'player', other: 'npc', point: a!.point, speed: a!.speed });
    expect(a!.speed).toBeCloseTo(5, 6);
    // The normal points at the one who is told.
    expect(a!.normal[0]).toBeGreaterThan(0.9);
    expect(b!.normal.map((x) => 0 - x)).toEqual(a!.normal.map((x) => x + 0));
    // It was hard enough to throw both.
    expect(g.people.of('npc')!.leftX).toBeGreaterThan(1);
  });

  it('its animators hear how it moves: the bump as it feels it, the push, the way back, and rest', () => {
    // It looks along +Z, the player comes from its right (+X is its left).
    const g = game({ npc: { at: [0, 0.9, 0], body: ADULT }, quiet: { at: [20, 0.9, 0], body: { animate: false } } }, [-0.9, 0]);
    expect(g.people.feeds().size).toBe(1);
    expect(g.people.feeds().has('quiet')).toBe(false);
    const feed = g.people.feeds().get('npc')!;
    while (!feed.bumped) g.go(5, 0);
    expect(feed.bumpX).toBeLessThan(-0.9);
    // Its legs take it up within a fifth of a second, not at once.
    const paces: number[] = [feed.pace];
    for (let i = 0; i < 300; i += 1) {
      g.go(-3, 0);
      expect(feed.bumped).toBe(false);
      expect(feed.grounded).toBe(true);
      expect(Math.abs(feed.pace - paces[i]!)).toBeLessThan(15 * DT + 1e-9);
      paces.push(feed.pace);
    }
    expect(Math.max(...paces.slice(0, 15))).toBeGreaterThan(1.5);
    const still = paces.indexOf(0, 5);
    // It stood for a moment, walked back at its pace, and stands again.
    expect(still * DT).toBeLessThan(1);
    expect(Math.max(...paces.slice(still))).toBeCloseTo(1.2, 1);
    expect(paces[299]).toBe(0);
  });

  it('its animators hear which way it goes from where it faces: aside, backward, and straight on where nobody is near to see it', () => {
    const g = game({ npc: { at: [0, 0.9, 0], body: ADULT }, far: { at: [500, 0.9, 0], body: ADULT } }, [-5, 0], 60);
    const feeds = g.people.feeds();
    /** Both go at (x, z) m/s, turned by `yaw`, until their legs have taken that up. */
    const told = (x: number, z: number, yaw = 0): unknown[] => {
      const writes = (): void => {
        for (const id of ['npc', 'far']) {
          const t = g.curr.get(id)!;
          t.position[0]! += x * DT;
          t.position[2]! += z * DT;
          t.rotation = [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
          feeds.get(id);
        }
      };
      for (let i = 0; i < 40; i += 1) g.go(0, 0, { writes });
      return ['npc', 'far'].map((id) => [feeds.get(id)!.velocityX, feeds.get(id)!.velocityZ].map((v) => Math.round(v * 100) / 100 + 0));
    };
    expect(told(0, 1.3)).toEqual([[0, 1.3], [0, 1.3]]);
    expect(told(1, 0)).toEqual([[-1, 0], [0, 1]]);
    expect(told(1, 0, -Math.PI / 2)).toEqual([[0, -1], [0, 1]]);
    expect(told(0, 0)).toEqual([[0, 0], [0, 0]]);
  });

  it('one thrown up is told to be in the air, and when it lands', () => {
    const g = game({ npc: { at: [0, 0.9, 0], body: ADULT } });
    const feed = g.people.feeds().get('npc')!;
    expect(g.people.throw('npc', 1, 4, 0)).toBe(true);
    let [air, top, landed] = [0, 0, 0];
    for (let i = 0; i < 60; i += 1) {
      g.go();
      top = Math.max(top, g.at('npc')[1]!);
      if (!feed.grounded) air += 1;
      if (feed.landed) landed += 1;
      expect(feed.grounded).toBe(g.at('npc')[1] === 0.9);
    }
    // 4 m/s against 19.62 m/s²: 0.41 m high, 0.41 s long.
    expect(top - 0.9).toBeCloseTo(0.41, 1);
    expect(air * DT).toBeCloseTo(0.41, 1);
    expect(landed).toBe(1);
  });

  it('who leans is drawn leaning, and stands upright in the simulation', () => {
    const g = game({ npc: { at: [1, 0.9, 0], body: ADULT }, far: { at: [30, 0.9, 0], body: ADULT } }, [0, 0]);
    expect(g.people.leaning(g.curr, false)).toBe(g.curr);
    g.run(24, 4);
    const drawn = g.people.leaning(g.curr, false);
    expect(drawn).not.toBe(g.curr);
    expect(drawn.get('npc')!.rotation).not.toEqual([0, 0, 0, 1]);
    expect(g.curr.get('npc')!.rotation).toEqual([0, 0, 0, 1]);
    expect(drawn.get('far')).toBe(g.curr.get('far'));
    expect(drawn.get('nobody')).toBeUndefined();
    g.run(400);
    expect(g.people.leaning(g.curr, false)).toBe(g.curr);
  });
});

describe('what a save keeps', () => {
  const STAYS = { returns: false };

  it('who does not come back stands where they were pushed to, also one who comes into the game only later', () => {
    const cast: Record<string, Some> = { stays: { at: [1, 0.9, 0], body: STAYS }, goes: { at: [1, 0.9, 5], body: ADULT }, lies: { at: [9, 0.9, 0], body: ADULT } };
    const g = game(cast, [0, 0]);
    expect(g.people.saveState()).toBeNull();
    g.run(60, 2);
    g.people.setActive('lies', false);
    g.people.setActive('lies', false);
    // Told once: their colliders leave the world.
    expect(g.lying).toEqual(['lies lies']);
    const saved = JSON.parse(JSON.stringify(g.people.saveState())) as PushedSave;
    expect(Object.keys(saved)).toEqual(['lies', 'stays']);
    expect(saved['lies']).toEqual({ off: true });
    expect(pushedSaveProblem(saved)).toBeNull();
    const at = [...g.at('stays')];
    expect(at[0]).toBeGreaterThan(1.1);

    const { stays, ...others } = cast;
    const h = game(others);
    h.people.restoreState(saved);
    // Not in the game yet: another save would keep it all the same.
    expect(h.people.saveState()).toEqual(saved);
    h.come({ stays: stays! });
    h.at('stays').forEach((x, k) => expect(x).toBeCloseTo(at[k]!, 9));
    h.run(120);
    h.at('stays').forEach((x, k) => expect(x).toBeCloseTo(at[k]!, 9));
    expect(h.people.of('lies')!.off).toBe(true);
    expect(h.lying).toEqual(['lies lies']);
    // A new run starts everybody afresh.
    h.curr.get('stays')!.position.splice(0, 3, 1, 0.9, 0);
    h.people.startRun();
    expect(h.people.saveState()).toBeNull();
    expect(h.people.of('lies')!.off).toBe(false);
    expect(h.lying).toEqual(['lies lies', 'lies stands']);
  });

  it('a save without any puts everybody back where they belong', () => {
    const g = game({ stays: { at: [1, 0.9, 0], body: STAYS }, goes: { at: [2, 0.9, 0], body: ADULT } }, [0, 0]);
    g.run(60, 3);
    expect(g.at('goes')).not.toEqual([2, 0.9, 0]);
    g.people.restoreState(undefined);
    g.at('stays').forEach((x, k) => expect(x).toBeCloseTo([1, 0.9, 0][k]!, 9));
    g.at('goes').forEach((x, k) => expect(x).toBeCloseTo([2, 0.9, 0][k]!, 9));
  });

  it('says why one cannot be read', () => {
    expect(pushedSaveProblem({})).toBeNull();
    expect(pushedSaveProblem({ npc: { at: [1, 0, 2] }, other: { off: true } })).toBeNull();
    for (const wrong of [null, [], 'npc', { npc: 1 }, { npc: { at: [1, 2] } }, { npc: { at: [1, 2, Infinity] } }, { npc: { off: false } }]) expect(pushedSaveProblem(wrong)).toMatch(/pushed/);
  });
});

describe('where they are going, as their clips are told', () => {
  /** Go on for `seconds`: how far from where they were said to be a second before they are at most (while something leads them), and what was said on the way. */
  const foretold = (g: ReturnType<typeof game>, id: string, seconds: number, each: () => void = () => g.go()): { off: number; pushed: number; turned: number } => {
    const path = new MotionPath();
    const said: (PathPoint | null)[] = [];
    const out = { off: 0, pushed: 0, turned: 0 };
    for (let i = 0; i < Math.round(seconds * HZ); i += 1) {
      each();
      const [x, , z] = g.at(id) as [number, number, number];
      const { steering, turned } = g.people.going(id);
      path.move(x, z, turned, 1, steering, DT);
      const to: PathPoint[] = [];
      path.ahead([1], to);
      said.push(steering === null ? null : to[0]!);
      if (path.pushed) out.pushed += DT;
      out.turned = Math.max(out.turned, Math.abs(turned));
      const before = said[i - HZ];
      if (before != null) out.off = Math.max(out.off, Math.hypot(before.x - x, before.z - z));
    }
    return out;
  };

  it('a push takes them as far as it does, and is one until they have caught themselves', () => {
    const g = game({ npc: { at: [0, 0.9, 0], body: { returns: false } } });
    g.people.throw('npc', 3, 0, 1);
    const { off, pushed } = foretold(g, 'npc', 2);
    expect(g.at('npc')[0]).toBeGreaterThan(0.9);
    expect(off).toBeLessThan(0.03);
    expect(pushed).toBeGreaterThan(0.5);
    expect(pushed).toBeLessThan(0.7);
  });

  it('they make room by a step aside, and nobody pushed them', () => {
    const g = game({ npc: { at: [0, 0.9, 0], body: { stepAside: 0.8 } } }, [-3, 0.1]);
    const { off, pushed } = foretold(g, 'npc', 2, () => g.go(1.6, 0));
    expect(Math.abs(g.at('npc')[2]!)).toBeGreaterThan(0.3);
    expect(off).toBeLessThan(0.1);
    expect(pushed).toBe(0);
  });

  it('on their way back they are drawn facing it, and stop where they belong', () => {
    const g = game({ npc: { at: [0, 0.9, 0], body: { returnDelay: 0.5 } } });
    // Pushed along the way they face: they turn right round.
    g.people.throw('npc', 0, 0, 4);
    foretold(g, 'npc', 1.2);
    const { off, turned } = foretold(g, 'npc', 4);
    expect(turned).toBeGreaterThan(3);
    expect(g.at('npc')[2]).toBeCloseTo(0, 3);
    expect(g.people.going('npc').turned).toBe(0);
    expect(off).toBeLessThan(0.1);
  });

  it('nobody leads them on their own way: they are watched', () => {
    const g = game({ npc: { at: [0, 0.9, 0], body: {} } });
    g.run(5, 0, 0, () => g.people.place('npc', [g.stepIndex() * 0.02, 0.9, 0]));
    expect(g.people.going('npc').steering).toBeNull();
    // A push on the way leads them back into it.
    g.people.throw('npc', 0, 0, 2);
    g.go(0, 0, { writes: () => g.people.place('npc', [g.stepIndex() * 0.02, 0.9, 0]) });
    const { steering } = g.people.going('npc');
    expect(steering).toMatchObject({ pushed: true, toZ: 0 });
    expect(steering!.toX).toBeCloseTo(1.2, 1);
    expect(steering!.vz).toBeGreaterThan(1.5);
  });
});
