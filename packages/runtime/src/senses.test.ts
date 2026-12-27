/**
 * Who notices whom, step by step as the running game takes them, over a
 * made-up level of boxes: what hides somebody and what does not, how long it
 * takes to be sure, what one remembers, what one hears, and what it costs.
 */
import { SENSES_DEFAULTS } from '@thirdlight/project-model';
import { describe, expect, it } from 'vitest';

import { CharacterBodySystem } from './character-bodies';
import { NearPlayers } from './near-players';
import type { PhysicsPort3D, PhysicsQueryFilter3D, PhysicsVec3 } from './ports';
import type { HeardEventRecord, NoticeEventRecord } from './sense-api';
import { sensesSaveProblem, SensesSystem, type SensesSave } from './senses';
import { Sight } from './sight';
import type { TransformState } from './types-simulation';

const HZ = 60;
type V3 = readonly [number, number, number];

interface Box {
  readonly at: V3;
  readonly half: V3;
}
/** m: a wall 3 m high and a low one of 1.2 m, both along x. */
const WALL: Box = { at: [0, 1.5, 0], half: [4, 1.5, 0.1] };
const LOW: Box = { at: [0, 0.6, 0], half: [4, 0.6, 0.1] };

/** How far a ray goes before it is in a box (Infinity: it misses it). */
function into({ at, half }: Box, o: PhysicsVec3, d: PhysicsVec3): number {
  let [near, far] = [0, Infinity];
  for (const [p, v, c, h] of [[o.x, d.x, at[0], half[0]], [o.y, d.y, at[1], half[1]], [o.z, d.z, at[2], half[2]]] as const) {
    if (v === 0) {
      if (Math.abs(p - c) > h) return Infinity;
      continue;
    }
    const [a, b] = [(c - h - p) / v, (c + h - p) / v];
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
  }
  return near <= far ? near : Infinity;
}

interface Some {
  readonly at: V3;
  /** Degrees about +Y (0: it faces +Z), and how far it looks down. */
  readonly yaw?: number;
  readonly down?: number;
  readonly senses?: object;
  readonly body?: object;
  readonly tags?: number;
  readonly parent?: string;
}

const ADULT = {};
const TAGS = { dog: 1, lamp: 2, crowd: 4 } as Record<string, number>;

/** A game with a player (at `player`; null: none), these objects and boxes. Origins are at the feet. */
function game(player: V3 | null, objects: Record<string, Some>, boxes: Record<string, Box> = {}, { range = Infinity } = {}) {
  const curr = new Map<string, TransformState>();
  const parents = new Map<string, string>();
  const tags = new Map<string, number>();
  const inactive = new Set<string>();
  const suspended = new Set<string>();
  const glass = new Set<string>();
  const told: (NoticeEventRecord | HeardEventRecord)[] = [];
  const warned: string[] = [];
  const level = new Map(Object.entries(boxes));
  const size = { tall: 1.8 };
  let step = 0;
  const at = (id: string): TransformState => curr.get(id)!;
  const port = {
    raycast: (o: PhysicsVec3, d: PhysicsVec3, most: number, filter?: PhysicsQueryFilter3D) => {
      const long = Math.hypot(d.x, d.y, d.z);
      const way = { x: d.x / long, y: d.y / long, z: d.z / long };
      let hit: { entityId: string; distance: number; normal: PhysicsVec3 } | null = null;
      for (const [entityId, b] of level) {
        const distance = filter?.accept?.(entityId) === false ? Infinity : into(b, o, way);
        if (distance <= most && distance < (hit?.distance ?? Infinity)) hit = { entityId, distance, normal: { x: 0, y: 1, z: 0 } };
      }
      return hit;
    },
  } as unknown as PhysicsPort3D;
  const live = {
    curr: () => curr,
    parentOf: (id: string) => parents.get(id) ?? (curr.has(id) ? null : undefined),
    inactive: () => inactive,
    suspended: (id: string) => suspended.has(id),
    elsewhere: () => false,
    stepIndex: () => step,
  };
  const nearby = new NearPlayers(range, HZ, (add) => void (player !== null && add(at('player').position[0]!, at('player').position[2]!)));
  const people = new CharacterBodySystem({
    ...live, nearby, prev: () => curr, hz: HZ, gravityY: -19.62, physics3d: undefined, fallSpeed: () => null,
    looseBodies: { state: () => undefined, weightOf: () => undefined, covers: () => false },
    facing: () => null, planeOf: () => null, followsServer: () => false,
    players: () => (player === null ? [] : ['player']),
    player: () => ({ weight: 80, strength: 80, radius: 0.3, x: 0, z: 0, bottom: 0, top: size.tall, speedX: 0, speedZ: 0 }),
    throwPlayer: () => undefined, lies: () => undefined, impacts: () => undefined,
  });
  const sight = new Sight({ physics3d: port, seenThrough: (id) => glass.has(id), parentOf: live.parentOf, lit: () => null });
  const senses = new SensesSystem({
    ...live, hz: HZ, sight, people, nearby, facers: () => null,
    tags: {
      mask: (...names: string[]) => names.reduce((m, n) => (TAGS[n] === undefined ? expectNever(n) : m | TAGS[n]!), 0),
      of: (id: string) => tags.get(id) ?? 0,
      has: () => false,
      query: (mask: number) => [...tags].filter(([, m]) => (m & mask) !== 0).map(([id]) => id),
    },
    boxOf: (id) => {
      const b = level.get(id);
      return b === undefined ? null : { min: b.half.map((h) => -h), max: [...b.half] };
    },
    tell: (e) => void told.push(e),
    warn: (m) => void warned.push(m),
  });
  const turn = (id: string, yaw: number, down = 0): void => {
    const [a, b] = [(yaw * Math.PI) / 360, (down * Math.PI) / 360];
    // First down about its own X, then round about the upright.
    at(id).rotation.splice(0, 4, Math.cos(a) * Math.sin(b), Math.sin(a) * Math.cos(b), -Math.sin(a) * Math.sin(b), Math.cos(a) * Math.cos(b));
  };
  const put = (id: string, to: V3): void => void at(id).position.splice(0, 3, ...to);
  const come = (some: Record<string, Some>): void => {
    for (const [id, s] of Object.entries(some)) {
      curr.set(id, { position: [...s.at], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
      turn(id, s.yaw ?? 0, s.down);
      if (s.parent !== undefined) parents.set(id, s.parent);
      if (s.tags !== undefined) tags.set(id, s.tags);
    }
    const entities = Object.entries(some).map(([id, s]) => ({ id, components: { ...(s.senses !== undefined ? { senses: s.senses } : {}), ...(s.body !== undefined ? { characterBody: { capsule: { radius: 0.3, height: 1.8, offset: [0, 0.9] }, ...s.body } } : {}) } }));
    people.track(entities);
    senses.track(entities);
  };
  if (player !== null) curr.set('player', { position: [...player], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
  come(objects);
  /** Steps, as many as make so many seconds. */
  const go = (seconds: number, each: () => void = () => undefined): void => {
    for (let i = 0; i < Math.round(seconds * HZ); i += 1) {
      step += 1;
      nearby.step();
      people.beginStep();
      senses.step();
      each();
      people.noteWrites();
      people.settle(false);
    }
  };
  /** Seconds until somebody notices the player (Infinity: not within ten). */
  const notices = (id = 'guard', other = 'player'): number => {
    for (let i = 0; i < 10 * HZ; i += 1) {
      if (told.some((e) => e.type === 'noticed' && e.entity === id && e.other === other)) return i / HZ;
      go(1 / HZ);
    }
    return Infinity;
  };
  const types = (id = 'guard'): string[] => told.filter((e) => e.entity === id).map((e) => e.type);
  return { step: () => step, people, senses, api: senses.api, sight, go, notices, put, turn, come, told, types, warned, level, glass, curr, size, inactive, suspended, parents, restart: () => { people.startRun(); senses.startRun(); told.length = 0; } };
}
const expectNever = (n: string): never => {
  throw new Error(`no tag ${n}`);
};

/** Somebody at (0, 0, −5) who faces +Z. */
const GUARD: Some = { at: [0, 0, -5], senses: {}, body: ADULT };

describe('whom one sees', () => {
  it('one in the open before one is noticed: at half of how far one sees after `notices`, sooner nearer by, later far off and to the side', () => {
    const at = (x: number, z: number, senses: object = {}): number => game([x, 0, z], { guard: { at: [0, 0, 0], senses, body: ADULT } }).notices();
    const { sight, notices } = SENSES_DEFAULTS;
    expect(at(0, sight / 2)).toBeCloseTo(notices, 0);
    expect(Math.abs(at(0, sight / 2) - notices)).toBeLessThan(0.15);
    expect(at(0, 3)).toBeLessThan(0.35);
    expect(at(0, sight - 1)).toBeGreaterThan(2.5 * notices);
    // At the edge of what one sees it takes twice as long.
    const half = (60 * Math.PI) / 180;
    expect(at(Math.sin(half) * 12.5, Math.cos(half) * 12.5)).toBeGreaterThan(1.6 * notices);
    expect(at(0, 12.5, { notices: 3 })).toBeCloseTo(3, 0);
  });

  it('nobody too far away, behind one\'s back or out of the corner of one\'s eyes; but whoever is right beside one at once', () => {
    const at = (x: number, z: number, senses: object = {}): number => game([x, 0, z], { guard: { at: [0, 0, 0], senses, body: ADULT } }).notices();
    expect(at(0, 26)).toBe(Infinity);
    expect(at(0, -5)).toBe(Infinity);
    expect(at(8, 2)).toBe(Infinity);
    expect(at(8, 2, { angle: 300 })).toBeLessThan(1);
    expect(at(0, -5, { angle: 360 })).toBeLessThan(1);
    expect(at(0, -1)).toBeLessThan(0.2);
    expect(at(0, -1, { near: 0.5 })).toBe(Infinity);
    // One who is blind feels it too.
    expect(at(0, -1, { sight: 0 })).toBeLessThan(0.2);
    expect(at(0, 3, { sight: 0 })).toBe(Infinity);
  });

  it('nobody behind a wall, but through what one sees through; behind a low wall the head shows, unless they crouch', () => {
    const behind = (box: Box, more: (g: ReturnType<typeof game>) => void = () => undefined): number => {
      const g = game([0, 0, 3], { guard: GUARD }, { box });
      more(g);
      return g.notices();
    };
    expect(behind(WALL)).toBe(Infinity);
    expect(behind(WALL, (g) => g.glass.add('box'))).toBeLessThan(1);
    expect(behind(WALL, (g) => g.parents.set('box', 'guard'))).toBeLessThan(1);
    const open = game([0, 0, 3], { guard: GUARD }).notices();
    const low = behind({ at: [0, 0.75, 0], half: [4, 0.75, 0.1] });
    expect(low).toBeGreaterThan(open);
    expect(low).toBeLessThan(2);
    expect(behind(LOW, (g) => void (g.size.tall = 0.9))).toBe(Infinity);
    expect(behind(LOW, (g) => void g.api.crouch('player', 0.9))).toBe(Infinity);
    // One who crouches behind it oneself sees nobody over it either.
    const near = game([0, 0, 8], { guard: { at: [0, 0, -0.5], senses: {}, body: ADULT } }, { box: LOW });
    near.api.crouch('guard', 1.1);
    expect(near.notices()).toBe(Infinity);
    near.api.crouch('guard', null);
    expect(near.notices()).toBeLessThan(1);
  });

  it('what shows of them, where they are and how fast they go is known as long as they are seen', () => {
    const g = game([0, 0, 3], { guard: GUARD }, { box: LOW });
    g.go(2);
    let best = g.api.best('guard')!;
    expect(best).toMatchObject({ other: 'player', seen: true, sure: 1, by: 'sight', since: 0, height: 1.8, at: [0, 0, 3] });
    // Chest, shoulders and eyes are over the wall as seen from there; hips and knees are not.
    expect(best.share).toBeCloseTo(4 / 6, 6);
    expect(best.point[1]).toBeCloseTo(0.7 * 1.8, 6);
    g.go(1, () => g.put('player', [g.curr.get('player')!.position[0]! + 1.5 / HZ, 0, 3]));
    best = g.api.best('guard')!;
    expect(best.at[0]).toBeCloseTo(1.5, 6);
    expect(best.velocity[0]).toBeCloseTo(1.5, 1);
    expect(best.point[0]).toBeCloseTo(best.at[0], 1);
    expect(Object.isFrozen(best) && Object.isFrozen(best.at)).toBe(true);
    // The place is the one at the start of each step, not that of the last look.
    for (let i = 1; i <= 6; i += 1) {
      g.put('player', [2 + i / 10, 0, 3]);
      g.go(1 / HZ);
      expect(g.api.best('guard')!.at[0]).toBeCloseTo(2 + i / 10, 6);
    }
  });

  it('what has no body looks from where it is, the way it is turned, and up and down too', () => {
    const camera = (down: number, more: object = {}): number => game([0, 0, 4], { guard: { at: [0, 4, 0], down, senses: { angle: 40, ...more } } }).notices();
    expect(camera(0)).toBe(Infinity);
    expect(camera(40)).toBeLessThan(1);
    // Its eyes somewhere else on it.
    const box = { box: { at: [0, 3, 1], half: [4, 3, 0.1] } as Box };
    expect(game([0, 0, 4], { guard: { at: [0, 4, 0], down: 40, senses: { angle: 60 } } }, box).notices()).toBe(Infinity);
    expect(game([0, 0, 4], { guard: { at: [0, 4, 0], down: 40, senses: { angle: 60, eyes: [0, 0, 2] } } }, box).notices()).toBeLessThan(1);
  });

  it('it looks where it is told, as far as its neck goes', () => {
    const g = game([-6, 0, -5], { guard: GUARD });
    expect(g.notices()).toBe(Infinity);
    expect(g.api.look('guard', [-6, 1.6, -5])).toBe(true);
    expect(g.notices()).toBeLessThan(1);
    // Behind its back is too far round.
    const h = game([0, 0, -11], { guard: GUARD });
    h.api.look('guard', [0, 1.6, -11]);
    expect(h.notices()).toBe(Infinity);
    g.told.length = 0;
    g.api.look('guard');
    g.go(1);
    expect(g.types()).toEqual(['lost']);
  });

  it('how easily somebody is noticed is up to a script', () => {
    const with_ = (ease: number): number => {
      const g = game([0, 0, 7.5], { guard: GUARD });
      expect(g.api.visible('player', ease)).toBe(true);
      return g.notices();
    };
    expect(with_(0)).toBe(Infinity);
    expect(with_(0.25)).toBeGreaterThan(2 * with_(1));
    expect(with_(4)).toBeLessThan(0.3);
  });
});

describe('whom one looks out for', () => {
  it('others by their tags: people, things with a collider and points; not the players when it is told not to', () => {
    const others = { dog: { at: [2, 0, 0], body: { height: 0.6, radius: 0.15, length: 0.8 }, tags: 1 }, lamp: { at: [-2, 1, 0], tags: 2 }, crate: { at: [0, 0.5, 2], tags: 4 }, stone: { at: [1, 0, 1] } } as const;
    const g = game([0, 0, 1], { guard: { ...GUARD, senses: { players: false, tags: ['dog', 'lamp', 'crowd'] } }, ...others }, { crate: { at: [0, 0.5, 2], half: [0.5, 0.5, 0.5] } });
    g.go(2);
    expect(g.api.all('guard').map((o) => o.other)).toEqual(['lamp', 'dog', 'crate']);
    expect(g.api.of('guard', 'player')).toBeNull();
    expect(g.api.of('guard', 'lamp')).toMatchObject({ height: 0, at: [-2, 1, 0], point: [-2, 1, 0], share: 1 });
    expect(g.api.of('guard', 'crate')).toMatchObject({ height: 1, at: [0, 0, 2] });
    // Nobody looks out for themselves, or for what they carry.
    const h = game(null, { guard: { ...GUARD, tags: 1, senses: { tags: ['dog'] } }, puppy: { at: [0, 0, -4], tags: 1, parent: 'guard' } });
    h.go(2);
    expect(h.api.all('guard')).toEqual([]);
  });

  it('a tag the project has not is said once, and nobody is looked out for by it', () => {
    const g = game([0, 0, 1], { guard: { ...GUARD, senses: { tags: ['cat'] } }, other: { ...GUARD, senses: { tags: ['cat'] } } });
    expect(g.notices()).toBeLessThan(1);
    expect(g.warned).toHaveLength(1);
    expect(g.warned[0]).toContain('"cat"');
  });

  it('who is switched off or on ground that is not loaded sees nobody, and who is switched off is not seen', () => {
    const g = game([0, 0, 1], { guard: GUARD });
    g.inactive.add('guard');
    g.senses.activeChanged();
    g.go(2);
    g.inactive.clear();
    g.senses.activeChanged();
    g.suspended.add('guard');
    g.go(2);
    expect(g.told).toEqual([]);
    g.suspended.clear();
    expect(g.notices()).toBeLessThan(1);
    const h = game(null, { guard: { ...GUARD, senses: { tags: ['dog'] } }, dog: { at: [0, 0, 0], body: ADULT, tags: 1 } });
    expect(h.notices('guard', 'dog')).toBeLessThan(1);
    h.inactive.add('dog');
    h.go(1);
    expect(h.types()).toEqual(['noticed', 'lost']);
  });
});

describe('what one remembers', () => {
  it('a glimpse is no notice, and fades', () => {
    const g = game([0, 0, 15], { guard: GUARD });
    g.go(0.3);
    const { sure } = g.api.best('guard')!;
    expect(sure).toBeGreaterThan(0.05);
    expect(sure).toBeLessThan(0.7);
    g.level.set('box', WALL);
    g.go(1);
    expect(g.api.best('guard')).toMatchObject({ seen: false });
    expect(g.api.best('guard')!.sure).toBeLessThan(sure);
    g.go(20);
    expect(g.api.best('guard')).toBeNull();
    expect(g.told).toEqual([]);
  });

  it('one who goes out of sight is lost half a second later, where they were then; forgotten when that is long ago; and known again at once', () => {
    const g = game([0, 0, 3], { guard: { ...GUARD, senses: { remembers: 5 } } });
    g.notices();
    g.level.set('box', WALL);
    const walks = (): void => g.put('player', [g.curr.get('player')!.position[0]! + 1 / HZ, 0, 3]);
    g.go(0.3, walks);
    expect(g.types()).toEqual(['noticed']);
    g.go(1.7, walks);
    expect(g.types()).toEqual(['noticed', 'lost']);
    const lost = g.told[1] as NoticeEventRecord;
    // It took a moment until nothing of them showed, and they were followed for half a second more.
    expect(lost.at[0]).toBeGreaterThan(0.5);
    expect(lost.at[0]).toBeLessThan(1.1);
    expect(g.api.best('guard')).toMatchObject({ seen: false, sure: 1, at: lost.at, share: 0 });
    expect(g.api.best('guard')!.since).toBeGreaterThan(1);
    // Seen again it is them, there and then.
    g.level.delete('box');
    g.go(0.2);
    expect(g.types()).toEqual(['noticed', 'lost', 'noticed']);
    // They stand still, and it saw them jump: that is no speed.
    expect(Math.hypot(...g.api.best('guard')!.velocity)).toBeLessThan(0.1);
    g.level.set('box', WALL);
    g.go(4.5);
    expect(g.types()).toEqual(['noticed', 'lost', 'noticed', 'lost']);
    g.go(1.5);
    expect(g.types().at(-1)).toBe('forgotten');
    expect(g.api.best('guard')).toBeNull();
  });

  it('somebody who passes behind a post is not lost', () => {
    const post: Box = { at: [0, 1.5, 0], half: [0.2, 1.5, 0.2] };
    const g = game([-3, 0, 3], { guard: GUARD }, { post });
    g.go(1.5);
    g.go(3, () => g.put('player', [g.curr.get('player')!.position[0]! + 2 / HZ, 0, 3]));
    expect(g.types()).toEqual(['noticed']);
  });

  it('one who left the game is lost and forgotten like any other', () => {
    const g = game(null, { guard: { ...GUARD, senses: { tags: ['dog'], remembers: 1 } }, dog: { at: [0, 0, 0], body: ADULT, tags: 1 } });
    g.notices('guard', 'dog');
    g.curr.delete('dog');
    g.senses.forget(['dog']);
    g.people.forget(['dog']);
    g.go(2);
    expect(g.types()).toEqual(['noticed', 'lost', 'forgotten']);
  });

  it('whom one is told of one knows of; of whom one is told to forget one knows nothing', () => {
    const g = game([20, 0, -9], { guard: GUARD });
    expect(g.api.tell('guard', 'player')).toBe(true);
    expect(g.api.best('guard')).toEqual({ other: 'player', seen: false, sure: 1, at: [20, 0, -9], height: 0, point: [20, 0, -9], velocity: [0, 0, 0], since: 0, by: 'told', share: 0 });
    g.api.tell('guard', 'player', [3, 0, 3], 0.4);
    expect(g.api.best('guard')).toMatchObject({ sure: 1, at: [3, 0, 3] });
    g.go(2);
    expect(g.api.best('guard')!.since).toBeCloseTo(2, 1);
    // It has been told of them: when it sees them it knows them.
    g.put('player', [0, 0, 5]);
    g.go(0.2);
    expect(g.types()).toEqual(['noticed']);
    g.api.forget('guard');
    expect(g.api.all('guard')).toEqual([]);
    expect(g.api.tell('guard', 'nobody')).toBe(false);
    expect(g.api.tell('player', 'guard')).toBe(false);
    expect(g.api.tell('guard', 'player', null, 2)).toBe(false);
    expect(g.api.tell('guard', 'player', [0, Number.NaN, 0])).toBe(false);
  });

  it('the first on one\'s mind is the nearest one sees, then whom one saw last, then whom one is surest of', () => {
    const dog = (x: number, z: number): Some => ({ at: [x, 0, z], body: ADULT, tags: 1 });
    const g = game(null, { guard: { ...GUARD, senses: { tags: ['dog'], players: false } }, a: dog(1, 6), b: dog(-1, 2), c: dog(0, -15), d: dog(3, -15) });
    g.go(3);
    g.api.tell('guard', 'c', null, 0.5);
    g.api.tell('guard', 'd', null, 0.8);
    expect(g.api.all('guard').map((o) => o.other)).toEqual(['b', 'a', 'd', 'c']);
    g.put('b', [0, 0, -20]);
    g.go(1);
    expect(g.api.all('guard').map((o) => [o.other, o.seen])).toEqual([['a', true], ['b', false], ['d', false], ['c', false]]);
  });
});

describe('what one hears', () => {
  const heard = (g: ReturnType<typeof game>): HeardEventRecord[] => g.told.filter((e): e is HeardEventRecord => e.type === 'heard');

  it('a noise as far as it carries, half as far through walls, further with sharp ears, and not at all when one is deaf', () => {
    const at = (z: number, reach: number, hearing = 1, wall = false): boolean => {
      const g = game(null, { guard: { ...GUARD, at: [0, 0, 0], senses: { hearing } } }, wall ? { box: { at: [0, 1.5, 2], half: [4, 1.5, 0.1] } } : {});
      expect(g.api.noise([0, 0.5, z], reach, 'bang')).toBe(true);
      g.go(0.1);
      return heard(g).length === 1;
    };
    expect([at(9, 10), at(11, 10), at(9, 10, 1, true), at(4.5, 10, 1, true), at(19, 10, 2), at(9, 10, 0.5), at(1, 10, 0)]).toEqual([true, false, false, true, true, false, false]);
  });

  it('it knows then where somebody is whom it looks out for, without being sure', () => {
    const g = game([0, 0, -12], { guard: GUARD, mate: { at: [2, 0, -5], body: ADULT } });
    g.api.noise([0, 0, -12], 20, 'step', 'player');
    expect(heard(g)).toEqual([{ type: 'heard', entity: 'guard', other: 'player', at: [0, 0, -12], name: 'step', stepIndex: 0 }]);
    expect(g.api.best('guard')).toMatchObject({ other: 'player', seen: false, sure: 0.5, at: [0, 0, -12], by: 'hearing' });
    g.api.noise([2, 0, -5], 20, 'shout', 'mate');
    g.api.noise([5, 0, -5], 20);
    expect(heard(g).map((e) => [e.other, e.name])).toEqual([['player', 'step'], ['mate', 'shout'], ['', '']]);
    expect(g.api.all('guard')).toHaveLength(1);
    // Nobody hears themselves.
    g.told.length = 0;
    g.api.noise([0, 0, -5], 20, 'cough', 'guard');
    expect(g.told).toEqual([]);
    g.go(12);
    expect(g.api.best('guard')).toBeNull();
  });

  it('one shot after the other is told four times a second, and where the last came from is known', () => {
    const g = game([0, 0, -12], { guard: GUARD });
    let n = 0;
    g.go(2, () => void (n++ % 3 === 0 && g.api.noise([n / 100, 0, -12], 40, 'shot', 'player')));
    expect(heard(g).length).toBeGreaterThanOrEqual(7);
    expect(heard(g).length).toBeLessThanOrEqual(9);
    expect(g.api.best('guard')!.at[0]).toBeGreaterThan(1.1);
  });

  it('refuses what is no noise', () => {
    const g = game(null, { guard: GUARD });
    expect([g.api.noise([0, 0, 0], 0), g.api.noise([0, 0, 0], Number.NaN), g.api.noise([0, 0] as never, 5), g.api.noise([0, 0, 0], 5, 'x'.repeat(65)), g.api.noise([0, 0, 0], 5, 'x', 3 as never)]).toEqual([false, false, false, false, false]);
  });
});

describe('runs and saves', () => {
  it('nobody knows of anybody at the start of a run, and it comes out as the first one did', () => {
    const g = game([0, 0, 3], { guard: GUARD, other: { at: [3, 0, -3], senses: { players: true }, body: ADULT, yaw: -30 } }, { box: LOW });
    // The steps of a second run are counted on from the first.
    const plays = (): unknown[] => {
      const from = g.step();
      g.put('player', [-6, 0, 3]);
      g.api.crouch('player', null);
      g.go(4, () => g.put('player', [g.curr.get('player')!.position[0]! + 3 / HZ, 0, 3]));
      g.api.noise([1, 0, 1], 9, 'x', 'player');
      g.go(1);
      return g.told.map((e) => ({ ...e, stepIndex: e.stepIndex - from }));
    };
    const first = plays();
    expect(first.length).toBeGreaterThan(2);
    g.api.look('guard', [0, 0, -20]);
    g.api.visible('player', 0);
    g.restart();
    expect(g.api.all('guard')).toEqual([]);
    expect(plays()).toEqual(first);
  });

  it('a save keeps whom one knows of, how tall and how easy to notice somebody is', () => {
    const g = game([0, 0, 3], { guard: GUARD });
    expect(g.senses.saveState()).toBeNull();
    g.notices();
    g.level.set('box', WALL);
    g.go(2);
    g.api.crouch('player', 1);
    g.api.visible('player', 0.5);
    const saved = JSON.parse(JSON.stringify(g.senses.saveState())) as SensesSave;
    expect(sensesSaveProblem(saved)).toBeNull();
    const knew = g.api.best('guard')!;
    const h = game([0, 0, 3], {}, { box: WALL });
    h.senses.restoreState(saved);
    // Kept until they come into the game.
    expect(h.senses.saveState()).toEqual(saved);
    h.come({ guard: GUARD });
    expect(h.api.best('guard')).toMatchObject({ other: 'player', sure: 1, seen: false, at: knew.at, since: knew.since, by: 'sight', height: knew.height });
    expect(h.senses.saveState()).toEqual(saved);
    h.go(20);
    expect(h.types()).toEqual(['forgotten']);
    h.senses.restoreState(undefined);
    expect(h.senses.saveState()).toBeNull();
  });

  it('refuses what is no save of senses', () => {
    const one = { other: 'a', sure: 1, at: [0, 0, 0], since: 0, by: 'sight', height: 1 };
    expect(sensesSaveProblem({ minds: { guard: [one] } })).toBeNull();
    for (const bad of [null, [], { minds: [] }, { minds: { guard: one } }, { minds: { guard: [{ ...one, sure: 2 }] } }, { minds: { guard: [{ ...one, by: 'smell' }] } }, { minds: { guard: [{ ...one, at: [0, 0] }] } }, { minds: { guard: [{ ...one, since: -1 }] } }, { tall: { a: 'x' } }, { ease: { a: -1 } }]) {
      expect(sensesSaveProblem(bad), JSON.stringify(bad)).not.toBeNull();
    }
  });

  it('refuses what is no height, no ease and nobody', () => {
    const g = game([0, 0, 3], { guard: GUARD });
    expect([g.api.crouch('nobody', 1), g.api.crouch('player', -1), g.api.visible('player', 11), g.api.visible('player', Number.NaN), g.api.look('player', [0, 0, 0]), g.api.look('guard', [0, 0] as never), g.api.forget('player')]).toEqual([false, false, false, false, false, false, false]);
    expect([g.api.best('player'), g.api.of('guard', 'player'), g.api.all('player')]).toEqual([null, null, []]);
  });
});

describe('what it costs', () => {
  it('many who all look at each other cast so many rays a step and no more, and everybody has their turn', () => {
    const crowd: Record<string, Some> = {};
    for (let i = 0; i < 100; i += 1) crowd[`p${String(i).padStart(2, '0')}`] = { at: [(i % 10) * 2, 0, Math.floor(i / 10) * 2], yaw: i * 37, body: ADULT, tags: 4, senses: { tags: ['crowd'], angle: 360 } };
    const g = game([-100, 0, 0], crowd);
    let [was, most, all] = [0, 0, 0];
    g.go(3, () => {
      const cast = g.sight.rays - was;
      was = g.sight.rays;
      most = Math.max(most, cast);
      all += cast;
    });
    expect(most).toBeLessThanOrEqual(Math.ceil(4000 / HZ) + 16);
    expect(all).toBeGreaterThan(3000);
    for (const id of Object.keys(crowd)) expect(g.api.all(id).length, id).toBeGreaterThan(0);
  });

  it('those nobody plays near look less often, and one who sees nobody casts no ray', () => {
    const rays = (range: number): number => {
      const g = game([0, 0, 15], { guard: GUARD }, {}, { range });
      g.go(4);
      return g.sight.rays;
    };
    expect(rays(5)).toBeLessThan(rays(100) / 3);
    const g = game([0, 0, -30], { guard: GUARD });
    g.go(2);
    expect(g.sight.rays).toBe(0);
  });
});
