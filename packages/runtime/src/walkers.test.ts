/**
 * The walkers of a game over a made-up level, step by step as the running
 * game takes them: who sends them and who has them meanwhile (a script, a
 * patrol, a timeline, a push), where their feet are and which way they face,
 * and what a run started over and a save make of them. All of it is the same
 * wherever the players are.
 */
import { WALKER_DEFAULTS } from '@thirdlight/project-model';
import { beforeEach, describe, expect, it } from 'vitest';

import { CharacterBodySystem } from './character-bodies';
import { NavSystem } from './nav-system';
import { NearPlayers } from './near-players';
import type { StaticColliderSpec3D } from './ports';
import type { TransformState } from './types-simulation';
import type { WalkEventRecord } from './walker-api';
import { walkersSaveProblem, WalkerSystem, type WalkersSave } from './walkers';

const HZ = 60;
type V3 = readonly [number, number, number];

const box = (entityId: string, at: V3, half: V3, more: Partial<StaticColliderSpec3D> = {}): StaticColliderSpec3D => ({
  entityId, shape: { type: 'box', hx: half[0], hy: half[1], hz: half[2] }, position: { x: at[0], y: at[1], z: at[2] }, rotation: { x: 0, y: 0, z: 0, w: 1 }, ...more,
});
/** 60 m by 60 m, its top at y = 0. */
const GROUND = box('ground', [0, -0.5, 0], [30, 0.5, 30]);
/** A wall along x = 0 with a gap of 1.2 m at z = 0, and what shuts it. */
const WALL = [box('north', [0, 1, -15.3], [0.1, 1, 14.7]), box('south', [0, 1, 15.3], [0.1, 1, 14.7])];
const DOOR = box('door', [0, 1, 0], [0.1, 1, 0.6], { kinematic: true });

/** m: how near somebody who plays has to be for people to take part in what others do to them. The only one stands ten kilometres off. */
let range = Infinity;

interface Some {
  readonly at: V3;
  /** Degrees about +Y (0: it faces +Z). */
  readonly yaw?: number;
  readonly walker?: object | null;
  readonly body?: object;
  readonly parent?: string;
}

/** A game with these objects and what is solid in it (null: no physics world). Origins are at the feet unless a test says otherwise. */
function game(objects: Record<string, Some>, solids: readonly StaticColliderSpec3D[] | null = [GROUND]) {
  const curr = new Map<string, TransformState>();
  const prev = new Map<string, TransformState>();
  const parents = new Map<string, string>();
  const inactive = new Set<string>();
  const suspended = new Set<string>();
  const elsewhere = new Set<string>();
  const falls = new Map<string, number>();
  const models = new Map<string, number>();
  const told: WalkEventRecord[] = [];
  const ended: string[] = [];
  const level = new Map((solids ?? []).map((s) => [s.entityId, s]));
  let changed: ((id: string) => void) | null = null;
  let step = 0;
  const live = {
    curr: () => curr,
    parentOf: (id: string) => parents.get(id) ?? (curr.has(id) ? null : undefined),
    inactive: () => inactive,
    suspended: (id: string) => suspended.has(id),
    fallSpeed: (id: string) => falls.get(id) ?? null,
    stepIndex: () => step,
  };
  const nearby = new NearPlayers(range, HZ, (add) => add(1e4, 0));
  const people = new CharacterBodySystem({
    ...live, nearby, prev: () => prev, hz: HZ, gravityY: -19.62, physics3d: undefined,
    looseBodies: { state: () => undefined, weightOf: () => undefined, covers: () => false },
    facing: (id) => models.get(id) ?? null,
    planeOf: () => null, followsServer: () => false, players: () => [], player: () => null, throwPlayer: () => undefined, lies: () => undefined, impacts: () => undefined,
  });
  const world = { ids: () => level.keys(), of: (id: string) => level.get(id) ?? null, at: (id: string) => level.get(id) ?? null, watch: (f: ((id: string) => void) | null) => void (changed = f) };
  const nav = new NavSystem({ solids: () => (solids === null ? undefined : world), hz: HZ, slopeDeg: 45, sight: { clear: () => true } });
  const walkers = new WalkerSystem({
    ...live, hz: HZ, nav, people, solid: () => solids !== null,
    facers: () => ({ facingOf: (id: string) => models.get(id) ?? null, lead: (id: string, yaw: number) => models.has(id) && models.set(id, yaw) !== undefined }) as never,
    endPatrol: (id) => void ended.push(id),
    tell: (e) => void told.push(e),
    elsewhere: (id) => elsewhere.has(id),
    speedOf: (id) => Math.hypot(...[0, 2].map((i) => curr.get(id)!.position[i]! - prev.get(id)!.position[i]!)) * HZ,
  });
  const { api } = walkers;
  /** Objects come into the game. */
  const come = (some: Record<string, Some>): void => {
    for (const [id, s] of Object.entries(some)) {
      const half = ((s.yaw ?? 0) * Math.PI) / 360;
      curr.set(id, { position: [...s.at], rotation: [0, Math.sin(half), 0, Math.cos(half)], scale: [1, 1, 1] });
      if (s.parent !== undefined) parents.set(id, s.parent);
    }
    const entities = Object.entries(some).map(([id, s]) => ({ id, components: { ...(s.walker !== null ? { walker: s.walker ?? {} } : {}), ...(s.body !== undefined ? { characterBody: s.body } : {}) } }));
    people.track(entities);
    walkers.track(entities);
  };
  come(objects);
  const at = (id: string): number[] => [...curr.get(id)!.position];
  /** The way it faces (degrees about +Y). */
  const yaw = (id: string): number => {
    const [x, y, z, w] = curr.get(id)!.rotation as [number, number, number, number];
    return (Math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y)) * 180) / Math.PI;
  };
  /** Steps: the ways, the scripts (`writes`), those who walk, a timeline (`plays`), and who was pushed. */
  const go = (steps = 1, { writes, plays }: { writes?: () => void; plays?: () => void } = {}): void => {
    for (let i = 0; i < steps; i += 1) {
      step += 1;
      for (const [id, t] of curr) prev.set(id, { position: [...t.position], rotation: [...t.rotation], scale: [...t.scale] });
      nearby.step();
      people.beginStep();
      nav.step();
      writes?.();
      people.noteWrites();
      walkers.step();
      plays?.();
      people.settle(false);
    }
  };
  /** Steps until somebody stands where they were sent (or is held up). */
  const until = (id: string, status: string, most = 3000, each?: () => void): number => {
    for (let i = 0; i < most; i += 1) {
      if (walkers.api.get(id)!.status === status) return i;
      go();
      each?.();
    }
    return expect.fail(`"${id}" is ${walkers.api.get(id)!.status} at ${at(id).join(', ')} after ${most} steps`);
  };
  /** They are sent there, and steps until they set out (the first time the floors are read before the way is found). */
  const sets = (id: string, to: V3, speed?: number): void => {
    api.go(id, to, speed);
    for (let i = 0; i < 300 && api.get(id)!.speed === 0; i += 1) go();
  };
  /** The level changes. */
  const put = (s: StaticColliderSpec3D): void => {
    level.set(s.entityId, s);
    changed?.(s.entityId);
  };
  const take = (id: string): void => {
    level.delete(id);
    changed?.(id);
  };
  return { walkers, api, people, go, sets, until, at, yaw, come, put, take, curr, parents, inactive, suspended, elsewhere, falls, models, told, ended };
}

const flat = (a: readonly number[], b: readonly number[]): number => Math.hypot(a[0]! - b[0]!, a[2]! - b[2]!);
const BODY = { capsule: { radius: 0.3, height: 1.8, offset: [0, 0.9] } };

describe.each([{ where: 'near a player', near: Infinity }, { where: 'far from every player', near: 10 }])('$where', ({ near }) => {
  beforeEach(() => void (range = near));

  describe('one who is sent somewhere', () => {
    it('turns there, gets going as fast as it can, walks round the wall and stands there facing the way it came', () => {
      const g = game({ npc: { at: [-3, 0, 4], yaw: -90, body: BODY } }, [GROUND, ...WALL]);
      expect(g.api.get('npc')).toEqual({ status: 'idle', speed: 0, left: null, to: null });
      g.go(30);
      expect(g.at('npc')).toEqual([-3, 0, 4]);
      expect(g.api.go('npc', [3, 0, 4])).toBe(true);
      expect(g.api.get('npc')).toEqual({ status: 'walking', speed: 0, left: null, to: [3, 0, 4] });
      let [fastest, sharpest, quickest, through] = [0, 0, 0, Infinity];
      let [was, faced] = [g.at('npc'), g.yaw('npc')];
      g.until('npc', 'arrived', 1500, () => {
        const [now, faces] = [g.at('npc'), g.yaw('npc')];
        const pace = g.api.get('npc')!.speed;
        quickest = Math.max(quickest, (pace - fastest) * HZ);
        fastest = Math.max(fastest, pace);
        sharpest = Math.max(sharpest, Math.abs(((faces - faced + 540) % 360) - 180) * HZ);
        if (was[0]! <= 0 && now[0]! > 0) through = now[2]!;
        [was, faced] = [now, faces];
      });
      expect(flat(g.at('npc'), [3, 0, 4])).toBeLessThanOrEqual(0.1);
      // Through the gap in the wall, at the pace, the turning and the gain of a component that says nothing.
      expect(Math.abs(through)).toBeLessThanOrEqual(0.3 + 1e-9);
      expect(fastest).toBeCloseTo(WALKER_DEFAULTS.speed, 6);
      expect(sharpest).toBeLessThanOrEqual(WALKER_DEFAULTS.turnSpeed + 1e-6);
      expect(quickest).toBeLessThanOrEqual(WALKER_DEFAULTS.acceleration + 1e-6);
      // It came from the gap: to the south east.
      expect(g.yaw('npc')).toBeGreaterThan(0);
      expect(g.yaw('npc')).toBeLessThan(90);
      g.go(20);
      expect(g.api.get('npc')).toEqual({ status: 'arrived', speed: 0, left: 0, to: [3, 0, 4] });
      expect(g.told.map((e) => [e.type, e.entity])).toEqual([['arrived', 'npc']]);
      const stands = g.at('npc');
      g.go(200);
      expect(g.at('npc')).toEqual(stands);
      expect(g.told).toHaveLength(1);
    });

    it('walks as fast as it is told, up to the most there is, and is there when it is near enough', () => {
      const g = game({ a: { at: [0, 0, 0] }, b: { at: [0, 0, 3] }, c: { at: [0, 0, 6] } });
      g.api.go('a', [15, 0, 0], 3, 2);
      g.api.go('b', [25, 0, 3], 1e6);
      g.api.go('c', [15, 0, 6], 0.5);
      g.go(120);
      expect(g.api.get('a')!.speed).toBeCloseTo(3, 6);
      expect(g.api.get('b')!.speed).toBeLessThanOrEqual(20);
      expect(g.api.get('b')!.speed).toBeGreaterThan(5);
      expect(g.api.get('c')!.speed).toBeCloseTo(0.5, 6);
      g.until('a', 'arrived');
      expect(flat(g.at('a'), [15, 0, 0])).toBeGreaterThan(1.5);
      expect(flat(g.at('a'), [15, 0, 0])).toBeLessThanOrEqual(2);
    });

    it('refuses what is no walker, no place and no pace', () => {
      const g = game({ npc: { at: [0, 0, 0] }, lamp: { at: [1, 0, 0], walker: null } });
      const { api } = g;
      const wrong = [
        api.go('lamp', [1, 0, 1]), api.go('nobody', [1, 0, 1]), api.go(7 as never, [1, 0, 1]), api.go('npc', [1, 0] as never), api.go('npc', [1, Number.NaN, 0]), api.go('npc', [1, 0, 1], 0), api.go('npc', [1, 0, 1], -1),
        api.go('npc', [1, 0, 1], 1, -1), api.go('npc', [1, 0, 1], 'fast' as never), api.stop('lamp'), api.face('lamp', null), api.face('npc', [1] as never), api.avoid('lamp', []), api.avoid('npc', [{ at: [0, 0], radius: 1, cost: 1 }] as never), api.avoid('npc', 'all' as never),
      ];
      expect(wrong.every((w) => w === false)).toBe(true);
      expect(api.get('lamp')).toBeNull();
      g.go(30);
      expect(g.at('npc')).toEqual([0, 0, 0]);
      expect(g.ended).toEqual([]);
    });

    it('stops when it is told to, and its patrol too', () => {
      const g = game({ npc: { at: [0, 0, 0] } });
      g.api.go('npc', [9, 0, 0]);
      g.go(90);
      expect(g.api.get('npc')!.left).toBeGreaterThan(5);
      expect(g.api.stop('npc')).toBe(true);
      const from = g.at('npc');
      g.go(60);
      expect(flat(g.at('npc'), from)).toBeLessThan(0.3);
      expect(g.api.get('npc')).toEqual({ status: 'idle', speed: 0, left: null, to: null });
      expect(g.ended).toEqual(['npc', 'npc']);
      expect(g.told).toEqual([]);
    });

    it('that cannot get there stands as near as it got, says so once, and goes on when the way opens', () => {
      const g = game({ npc: { at: [-4, 0, 2] } }, [GROUND, ...WALL, DOOR]);
      g.api.go('npc', [4, 0, 2]);
      g.until('npc', 'blocked');
      expect(g.at('npc')[0]).toBeGreaterThan(-1);
      expect(g.at('npc')[0]).toBeLessThan(0);
      g.go(200);
      expect(g.told.map((e) => e.type)).toEqual(['blocked']);
      g.take('door');
      g.until('npc', 'arrived');
      expect(flat(g.at('npc'), [4, 0, 2])).toBeLessThanOrEqual(0.1);
      expect(g.told.map((e) => e.type)).toEqual(['blocked', 'arrived']);
    });

    it('sent on every step to who it follows, walks along at their pace without a stop, and is there when they stand', () => {
      const g = game({ dog: { at: [-6, 0, 0] } }, [GROUND, ...WALL]);
      // Its origin is as high as the middle of an adult.
      const who = [-4, 0.9, 0];
      const follow = (steps: number, x: number, z: number): { slowest: number; nearest: number; furthest: number } => {
        const seen = { slowest: Infinity, nearest: Infinity, furthest: 0 };
        for (let i = 0; i < steps; i += 1) {
          who[0]! += x / HZ;
          who[2]! += z / HZ;
          g.api.go('dog', who as never, 2, 1);
          g.go();
          const far = flat(g.at('dog'), who);
          Object.assign(seen, { slowest: Math.min(seen.slowest, g.api.get('dog')!.speed), nearest: Math.min(seen.nearest, far), furthest: Math.max(seen.furthest, far) });
        }
        return seen;
      };
      // It catches up, goes behind them through the gap, and round the corner they turn.
      follow(240, 1.4, 0);
      const behind = follow(60, 1.4, 0);
      expect(behind.slowest).toBeGreaterThan(1.3);
      expect(behind.nearest).toBeGreaterThan(1);
      expect(behind.furthest).toBeLessThan(1.25);
      const round = follow(200, 0, -1.4);
      expect(round.slowest).toBeGreaterThan(0.4);
      expect(round.nearest).toBeGreaterThan(0.9);
      expect(round.furthest).toBeLessThan(1.25);
      expect(g.told).toEqual([]);
      expect(follow(100, 0, 0).nearest).toBeGreaterThan(0.9);
      expect(g.told.map((e) => e.type)).toEqual(['arrived']);
      // A little shuffling is no reason to go after them.
      expect(follow(60, 0.3, 0).slowest).toBe(0);
      expect(g.told).toHaveLength(1);
    });

    it('goes round ground it is told to keep off, from the next way on', () => {
      const past = (avoid: boolean): number => {
        const g = game({ npc: { at: [-6, 0, 0] } });
        if (avoid) expect(g.api.avoid('npc', [{ at: [0, 0, 0], radius: 2, cost: 8 }])).toBe(true);
        g.api.go('npc', [6, 0, 0]);
        let nearest = Infinity;
        g.until('npc', 'arrived', 1500, () => (nearest = Math.min(nearest, flat(g.at('npc'), [0, 0, 0]))));
        return nearest;
      };
      expect(past(false)).toBeLessThan(0.1);
      expect(past(true)).toBeGreaterThan(1.5);
    });
  });

  describe('which way it faces', () => {
    it('a point it is told to look at, walking and standing, as fast as it turns; then where it goes again', () => {
      const g = game({ npc: { at: [-4, 0, 0], yaw: 90, walker: { turnSpeed: 180 } } });
      g.sets('npc', [4, 0, 0]);
      g.go(30);
      g.api.face('npc', [g.at('npc')[0]!, 0, 50]);
      g.go(15);
      expect(g.yaw('npc')).toBeCloseTo(45, 0);
      g.go(45);
      expect(Math.abs(g.yaw('npc'))).toBeLessThan(5);
      // Sideways it is as quick as ahead.
      expect(g.api.get('npc')!.speed).toBeCloseTo(WALKER_DEFAULTS.speed, 6);
      g.api.face('npc', null);
      g.go(60);
      expect(g.yaw('npc')).toBeCloseTo(90, 0);
      g.until('npc', 'arrived');
      g.api.face('npc', [4, 0, -50]);
      g.go(60);
      expect(Math.abs(g.yaw('npc'))).toBeCloseTo(180, 0);
      const stands = g.at('npc');
      g.api.face('npc', null);
      g.go(60);
      expect(Math.abs(g.yaw('npc'))).toBeCloseTo(180, 0);
      expect(g.at('npc')).toEqual(stands);
    });

    it('one nobody sent anywhere turns too', () => {
      const g = game({ npc: { at: [0, 0, 0], body: BODY } });
      expect(g.api.face('npc', null)).toBe(true);
      g.api.face('npc', [5, 0, 0]);
      g.go(60);
      expect(g.yaw('npc')).toBeCloseTo(90, 6);
      expect(g.at('npc')).toEqual([0, 0, 0]);
    });

    it('where a model turns to where the object goes, the model does and the object does not', () => {
      const g = game({ npc: { at: [-4, 0, 0], body: BODY } });
      g.models.set('npc', 0);
      g.sets('npc', [4, 0, 0]);
      g.go(60);
      expect(g.models.get('npc')).toBeCloseTo(Math.PI / 2, 6);
      expect(g.curr.get('npc')!.rotation).toEqual([0, 0, 0, 1]);
      // A run that starts over begins with the way the model faces then.
      g.walkers.startRun();
      g.models.set('npc', -1);
      g.api.face('npc', [g.at('npc')[0]!, 0, 50]);
      g.go();
      expect(g.models.get('npc')).toBeGreaterThan(-1);
      expect(g.models.get('npc')).toBeLessThan(-0.8);
    });

    it('something that lies on its side turns about the upright of the world', () => {
      const g = game({ log: { at: [0, 0, 0] } });
      const s = Math.SQRT1_2;
      (g.curr.get('log')!.rotation as number[]).splice(0, 4, s, 0, 0, s);
      // Its own up lies along the ground, toward +Z.
      g.sets('log', [5, 0, 0]);
      g.go(90);
      expect(g.at('log')[0]).toBeGreaterThan(1.5);
      const [x, y, z, w] = g.curr.get('log')!.rotation as [number, number, number, number];
      expect(Math.hypot(x, y, z, w)).toBeCloseTo(1, 12);
      expect([2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)].map((v) => Math.round(v * 1e6) / 1e6 + 0)).toEqual([1, 0, 0]);
    });
  });

  describe('the floor under it', () => {
    /** A step up of 0.25 m at x = 2, a second at x = 3, and down from the end of it at x = 6. */
    const STEPS = [GROUND, box('low', [4, 0.125, 0], [2, 0.125, 3]), box('high', [4.5, 0.375, 0], [1.5, 0.125, 3])];

    it('takes it up steps and down again, never at one stroke', () => {
      const g = game({ npc: { at: [0, 0, 0], body: BODY } }, STEPS);
      g.sets('npc', [5, 0.5, 0]);
      let [was, most, on] = [0, 0, true];
      const climb = (): void => {
        const y = g.at('npc')[1]!;
        most = Math.max(most, Math.abs(y - was));
        was = y;
        on &&= g.walkers.onFloor('npc');
      };
      g.until('npc', 'arrived', 1500, climb);
      expect(g.at('npc')[1]).toBeCloseTo(0.5, 6);
      expect(on).toBe(true);
      expect(most).toBeLessThanOrEqual(3 / HZ + 1e-9);
      g.api.go('npc', [0, 0, 0]);
      g.until('npc', 'arrived', 1500, climb);
      expect(g.at('npc')[1]).toBeCloseTo(0, 6);
      expect(most).toBeLessThanOrEqual(3 / HZ + 1e-9);
      // It takes no part in the falling while the floor has it, and does when it rests.
      g.go(30);
      expect(g.walkers.onFloor('npc')).toBe(false);
      expect(g.walkers.onFloor('nobody')).toBe(false);
    });

    it('one that was put a little over or in the floor stands on it, one that flies keeps its height over it, and an origin in the middle stays there', () => {
      const g = game({ low: { at: [0, -0.05, -2] }, high: { at: [0, 0.2, -1] }, drone: { at: [0, 2, 0] }, middle: { at: [0, 0.91, 1], body: { capsule: { radius: 0.3, height: 1.8, offset: [0, 0] } } } }, STEPS);
      for (const id of ['low', 'high', 'drone', 'middle']) g.api.go(id, [5, 0.5, g.at(id)[2]!]);
      for (const id of ['low', 'high', 'drone', 'middle']) g.until(id, 'arrived');
      expect(g.at('low')[1]).toBeCloseTo(0.5, 6);
      expect(g.at('high')[1]).toBeCloseTo(0.5, 6);
      expect(g.at('drone')[1]).toBeCloseTo(2.5, 6);
      expect(g.at('middle')[1]).toBeCloseTo(0.5 + 0.9, 6);
    });

    it('where there is none it knows of, it goes straight on as high as it is', () => {
      const g = game({ npc: { at: [0, 0, 0] } }, null);
      g.api.go('npc', [4, 3, 0]);
      g.until('npc', 'arrived');
      expect(g.at('npc')[0]).toBeGreaterThanOrEqual(3.9 - 1e-9);
      expect(g.at('npc')[1]).toBe(0);
      g.api.go('npc', [0, 0, 0]);
      g.go(1);
      // Stopped before its way was answered, it does not set out.
      g.api.stop('npc');
      g.go(30);
      expect(g.at('npc')[0]).toBeGreaterThanOrEqual(3.9 - 1e-9);
    });

    it('on something that moves and turns it goes to its place in the world', () => {
      const g = game({ raft: { at: [0, 0, 0], yaw: 90, walker: null }, npc: { at: [0, 0, 1], parent: 'raft' } }, null);
      // The raft's z is the world's x: it stands at x = 1.
      g.api.go('npc', [1, 0, 5]);
      g.until('npc', 'arrived');
      expect(g.at('npc')[0]).toBeCloseTo(-4.9, 1);
      expect(g.at('npc')[2]).toBeCloseTo(1, 1);
    });
  });

  describe('what else moves it', () => {
    it('pushed, it staggers, and goes on from where it is; thrown, not before it is down', () => {
      const g = game({ npc: { at: [-6, 0, 0], body: BODY } });
      g.sets('npc', [6, 0, 0]);
      g.go(60);
      const z = (): number => g.at('npc')[2]!;
      expect(z()).toBeCloseTo(0, 6);
      g.people.throw('npc', 0, 0, 1);
      g.go();
      expect(g.api.get('npc')!.speed).toBeLessThan(WALKER_DEFAULTS.speed);
      g.go(60);
      expect(z()).toBeGreaterThan(0.1);
      expect(g.api.get('npc')!.speed).toBeCloseTo(WALKER_DEFAULTS.speed, 6);
      expect(g.api.get('npc')!.status).toBe('walking');
      const x = g.at('npc')[0]!;
      g.people.throw('npc', 0, 3, 0);
      for (let i = 0; i < 8; i += 1) {
        g.go();
        expect(g.api.get('npc')!.speed).toBe(0);
        expect(g.at('npc')[0]).toBeCloseTo(x, 9);
      }
      expect(g.at('npc')[1]).toBeGreaterThan(0.1);
      g.until('npc', 'arrived');
      expect(flat(g.at('npc'), [6, 0, 0])).toBeLessThanOrEqual(0.1);
      expect(g.at('npc')[1]).toBeCloseTo(0, 6);
    });

    it('falling, it does not walk', () => {
      const g = game({ npc: { at: [0, 0, 0] } });
      g.falls.set('npc', 4);
      g.api.go('npc', [6, 0, 0]);
      g.go(60);
      expect(g.at('npc')).toEqual([0, 0, 0]);
      g.falls.set('npc', 0);
      g.sets('npc', [6, 0, 0]);
      g.go(60);
      expect(g.at('npc')[0]).toBeGreaterThan(0.5);
    });

    it('put somewhere else by a script, it finds the way from there', () => {
      const g = game({ npc: { at: [-6, 0, 0], body: BODY } }, [GROUND, ...WALL]);
      g.api.go('npc', [-6, 0, 8]);
      g.go(120);
      // On the other side of the wall.
      g.go(1, { writes: () => (g.curr.get('npc')!.position as number[]).splice(0, 3, 4, 0, 0) });
      let through = Infinity;
      let was = g.at('npc');
      g.until('npc', 'arrived', 3000, () => {
        const now = g.at('npc');
        if (was[0]! > 0 && now[0]! <= 0) through = now[2]!;
        was = now;
      });
      expect(Math.abs(through)).toBeLessThanOrEqual(0.3 + 1e-9);
    });

    it('a timeline has it to itself, and it goes on from where that left it', () => {
      const g = game({ npc: { at: [-6, 0, 0], body: BODY } });
      g.api.go('npc', [6, 0, 0]);
      g.go(120);
      let z = 0;
      const plays = (): void => {
        z += 0.05;
        (g.curr.get('npc')!.position as number[]).splice(0, 3, 0, 0, z);
        g.people.timelineMove('npc');
        g.walkers.timelineMove('npc');
      };
      g.go(60, { plays });
      expect(g.at('npc')).toEqual([0, 0, z]);
      expect(g.api.get('npc')!.speed).toBe(0);
      g.walkers.timelineMove('nobody');
      g.go(60);
      expect(g.at('npc')[0]).toBeGreaterThan(0.5);
      g.until('npc', 'arrived');
    });

    it('over ground that is not loaded, and switched off, it waits; its ground is asked for while it is on its way', () => {
      const g = game({ npc: { at: [-6, 0, 0], body: BODY }, idle: { at: [3, 0, 3] } });
      const asked = (): string[] => {
        const ids: string[] = [];
        g.walkers.suspensionPoints((id, x, _z, y) => {
          ids.push(id);
          expect([x, y]).toEqual([g.at(id)[0], 0]);
          return undefined;
        });
        return ids;
      };
      expect(asked()).toEqual([]);
      g.api.go('npc', [6, 0, 0]);
      g.go(120);
      expect(asked()).toEqual(['npc']);
      const there = g.at('npc');
      g.suspended.add('npc');
      g.go(60);
      expect(g.at('npc')).toEqual(there);
      g.suspended.clear();
      g.go(30);
      const further = g.at('npc');
      expect(further[0]).toBeGreaterThan(there[0]!);
      g.inactive.add('npc');
      g.walkers.activeChanged();
      g.go(60);
      expect(g.at('npc')).toEqual(further);
      g.inactive.clear();
      g.walkers.activeChanged();
      g.until('npc', 'arrived');
    });

    it('taken out of the game it is none any more, and its way is forgotten', () => {
      const g = game({ npc: { at: [-6, 0, 0], body: BODY } });
      g.api.go('npc', [6, 0, 0]);
      g.go(1);
      g.walkers.forget(['npc', 'nobody']);
      expect(g.api.get('npc')).toBeNull();
      expect(g.walkers.has('npc')).toBe(false);
      expect(g.walkers.steering('npc')).toBeNull();
      g.go(60);
      expect(g.at('npc')).toEqual([-6, 0, 0]);
    });
  });

  describe('others in its way', () => {
    it('it goes round who stands there and lets nobody touch it; one who does not look out walks on', () => {
      const passes = (walker: object): { nearest: number; moved: number } => {
        const g = game({ npc: { at: [-5, 0, 0], walker }, by: { at: [0, 0, 0.1], walker: null, body: BODY } });
        g.api.go('npc', [5, 0, 0]);
        let nearest = Infinity;
        g.until('npc', 'arrived', 1500, () => (nearest = Math.min(nearest, flat(g.at('npc'), g.at('by')))));
        return { nearest, moved: flat(g.at('by'), [0, 0, 0.1]) };
      };
      expect(passes({})).toEqual({ nearest: expect.closeTo(0.66, 1), moved: 0 });
      expect(passes({}).nearest).toBeGreaterThan(0.6);
      expect(passes({ avoids: false }).nearest).toBeLessThan(0.15);
    });

    it('walkers without bodies see each other, who is switched off and what belongs to them do not count', () => {
      const g = game({
        npc: { at: [-5, 0, 0] }, other: { at: [5, 0, 0.05] },
        off: { at: [-2, 0, 0], walker: null, body: BODY },
        hat: { at: [0, 1, 0.2], walker: null, body: { capsule: { radius: 0.3, height: 1 } }, parent: 'npc' },
      });
      g.inactive.add('off');
      g.api.go('npc', [5, 0, 0]);
      g.api.go('other', [-5, 0, 0.05]);
      let nearest = Infinity;
      g.until('npc', 'arrived', 1500, () => (nearest = Math.min(nearest, flat(g.at('npc'), g.at('other')))));
      expect(nearest).toBeGreaterThan(0.6);
      // Nothing held it up but the other one: straight past who is off, and its own hat is nobody.
      const alone = game({ npc: { at: [-5, 0, 0] } });
      alone.api.go('npc', [5, 0, 0]);
      expect(g.told[0]!.stepIndex - alone.until('npc', 'arrived')).toBeLessThan(60);
    });
  });

  describe('a patrol', () => {
    it('sends it from place to place, past those it goes on from, and says when it cannot get there', () => {
      const g = game({ npc: { at: [-4, 0, 0] } }, [GROUND, ...WALL]);
      const [near, far] = [[0, 0, 0], [4, 0, 4]];
      let slowest = Infinity;
      g.walkers.patrols('npc', near, 1.4, true);
      while (g.api.get('npc')!.speed < 1.4 - 1e-9) g.go();
      while (!g.walkers.patrols('npc', near, 1.4, true)) {
        g.go();
        slowest = Math.min(slowest, g.api.get('npc')!.speed);
      }
      // Passing by, it does not slow down for it.
      expect(flat(g.at('npc'), near)).toBeLessThanOrEqual(0.55);
      expect(slowest).toBeCloseTo(1.4, 6);
      expect(g.told).toEqual([]);
      let there = false;
      for (let i = 0; i < 600 && !there; i += 1) {
        there = g.walkers.patrols('npc', far, 1.4, false);
        g.go();
      }
      expect(flat(g.at('npc'), far)).toBeLessThanOrEqual(0.1);
      // The patrol over, a script has it.
      g.walkers.patrolEnds('npc');
      expect(g.api.get('npc')!.status).toBe('idle');
      g.api.go('npc', [4, 0, 0]);
      g.walkers.patrolEnds('npc');
      expect(g.api.get('npc')!.status).toBe('walking');
      expect(g.walkers.patrols('gone', near, 1, false)).toBe(false);
    });
  });

  describe('a run that starts over', () => {
    it('has nobody on their way, and comes out as the first one did', () => {
      const people = Object.fromEntries([0, 1, 2, 3, 4, 5].map((i): [string, Some] => [`p${i}`, { at: [-4 - (i % 2) * 0.8, 0, i * 0.8 - 2], body: BODY }]));
      const g = game(people, [GROUND, ...WALL]);
      const send = (): number[][] => {
        Object.keys(people).forEach((id, i) => g.api.go(id, [4, 0, 2 - i * 0.8]));
        const way: number[][] = [];
        for (let i = 0; i < 40; i += 1) {
          g.go(15);
          way.push(Object.keys(people).flatMap((id) => g.at(id)));
        }
        return way;
      };
      // The floors are known from the first run on: compared are the second and the third.
      send();
      const again = (): number[][] => {
        g.walkers.startRun();
        g.people.startRun();
        for (const [id, s] of Object.entries(people)) g.curr.set(id, { position: [...s.at], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
        expect(g.api.get('p0')).toEqual({ status: 'idle', speed: 0, left: null, to: null });
        return send();
      };
      const second = again();
      expect(again()).toEqual(second);
      expect(flat(g.at('p0'), [4, 0, 2])).toBeLessThan(1);
    });
  });

  describe('what a save keeps', () => {
    it('who went somewhere stands there, facing as they did, and goes on; everybody else is where they were put', () => {
      const g = game({ sent: { at: [-6, 0, 0], body: BODY }, there: { at: [-6, 0, 3] }, turned: { at: [0, 0, 8] }, still: { at: [-6, 0, 6], yaw: 30 } }, [GROUND, ...WALL]);
      expect(g.walkers.saveState()).toBeNull();
      g.api.go('sent', [6, 0, 0], 1.2, 0.5);
      g.api.go('there', [-4, 0, 3]);
      g.api.face('turned', [5, 0, 8]);
      g.until('there', 'arrived');
      g.go(60);
      const saved = JSON.parse(JSON.stringify(g.walkers.saveState())) as WalkersSave;
      expect(walkersSaveProblem(saved)).toBeNull();
      expect(Object.keys(saved)).toEqual(['sent', 'there', 'turned']);
      expect(saved['sent']).toMatchObject({ to: [6, 0, 0], speed: 1.2, within: 0.5 });
      expect(saved['there']).toEqual({ at: g.at('there'), yaw: expect.closeTo(Math.PI / 2, 6) });
      expect(saved['turned']).toEqual({ at: [0, 0, 8], yaw: expect.closeTo(Math.PI / 2, 6) });
      const before = ['sent', 'there', 'turned'].map((id) => [g.at(id), g.yaw(id)]);
      // More happens, and the save is loaded.
      g.api.go('still', [-6, 0, 9]);
      g.api.go('turned', [0, 0, 5]);
      g.go(200);
      expect(g.at('still')[2]).toBeGreaterThan(7);
      g.walkers.restoreState(saved);
      ['sent', 'there', 'turned'].forEach((id, i) => {
        expect(g.at(id)).toEqual(before[i]![0]);
        expect(g.yaw(id)).toBeCloseTo(before[i]![1] as number, 6);
      });
      expect(g.at('still')).toEqual([-6, 0, 6]);
      expect(g.yaw('still')).toBeCloseTo(30, 6);
      expect(g.api.get('there')!.status).toBe('idle');
      // Saved again before anything happened, it is the same.
      expect(JSON.parse(JSON.stringify(g.walkers.saveState()))).toEqual({ ...saved, sent: { ...saved['sent']!, yaw: expect.closeTo(saved['sent']!.yaw, 9) }, there: { ...saved['there']!, yaw: expect.closeTo(saved['there']!.yaw, 9) }, turned: { ...saved['turned']!, yaw: expect.closeTo(saved['turned']!.yaw, 9) } });
      g.until('sent', 'arrived');
      expect(flat(g.at('sent'), [6, 0, 0])).toBeLessThanOrEqual(0.5);
      // A save from before anybody walked.
      g.walkers.restoreState(undefined);
      expect(g.at('sent')).toEqual([-6, 0, 0]);
      expect(g.walkers.saveState()).toBeNull();
    });

    it('one who comes into the game later is where it was left, and is kept until then', () => {
      const g = game({});
      const saved: WalkersSave = { late: { at: [2, 0, 1], yaw: Math.PI, to: [8, 0, 1] } };
      g.walkers.restoreState(saved);
      expect(g.walkers.saveState()).toEqual(saved);
      g.come({ late: { at: [-9, 0, 0] } });
      expect(g.at('late')).toEqual([2, 0, 1]);
      expect(Math.abs(g.yaw('late'))).toBeCloseTo(180, 6);
      g.go(60);
      expect(g.at('late')[0]).toBeGreaterThan(2);
      // Whoever is awaited when a run starts over is not any more.
      g.walkers.restoreState({ never: { at: [0, 0, 0], yaw: 0 } });
      g.walkers.startRun();
      expect(g.walkers.saveState()).toBeNull();
    });

    it('refuses what is no save of walkers', () => {
      const at = [0, 0, 0];
      expect(walkersSaveProblem({})).toBeNull();
      expect(walkersSaveProblem({ a: { at, yaw: 1, to: at, speed: 0, within: 0 } })).toBeNull();
      for (const [v, why] of [
        [[], 'map objects'], [null, 'map objects'], [{ a: 1 }, '"a"'], [{ a: { at } }, 'yaw'], [{ a: { at: [0, 0], yaw: 0 } }, 'at: [x, y, z]'], [{ a: { at, yaw: 'n' } }, 'yaw'],
        [{ a: { at, yaw: 0, to: [1] } }, 'to is'], [{ a: { at, yaw: 0, speed: -1 } }, 'speed'], [{ a: { at, yaw: 0, within: Number.NaN } }, 'within'],
      ] as const) expect(walkersSaveProblem(v), JSON.stringify(v)).toContain(why);
    });
  });

  it('one that another machine decides walks there: here it is where it is put, and does what it is said to do', () => {
    const g = game({ npc: { at: [-3, 0, 0], body: BODY } });
    g.api.go('npc', [3, 0, 0]);
    g.go(20);
    const on = g.walkers.tells('npc');
    expect(on).toEqual(['walking', [3, 0, 0]]);
    const at = g.at('npc');
    g.elsewhere.add('npc');
    expect(g.api.get('npc')).toMatchObject({ status: 'idle', to: null });
    g.walkers.follow('npc', on);
    g.go(20);
    expect(g.at('npc')).toEqual(at);
    expect(g.api.get('npc')).toEqual({ status: 'walking', speed: 0, left: null, to: [3, 0, 0] });
    // It is this machine's again: it goes on.
    g.elsewhere.delete('npc');
    g.until('npc', 'arrived');
    expect(g.walkers.tells('npc')[0]).toBe('arrived');
  });

  describe('what it costs', () => {
    it('nothing for those who rest', () => {
      const g = game(Object.fromEntries(Array.from({ length: 50 }, (_, i): [string, Some] => [`p${i}`, { at: [i % 10, 0, Math.floor(i / 10)], body: BODY }])));
      g.go(30);
      expect([...g.curr.values()].every((t) => t.position[1] === 0)).toBe(true);
      // Nobody asked for the floors, so nobody read the level.
      expect(g.walkers.steering('p1')).toBeNull();
      g.api.go('p1', [20, 0, 0]);
      g.go(30);
      expect(g.walkers.steering('p1')).toMatchObject({ vx: expect.any(Number), toX: expect.any(Number), acceleration: 5, turnSpeed: 2 * Math.PI, stopsIn: expect.any(Number) });
      expect(g.walkers.steering('p2')).toBeNull();
    });
  });
});
