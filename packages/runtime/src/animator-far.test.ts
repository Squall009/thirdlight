/**
 * The animators of a whole level: those far from everybody who plays run a few
 * times a second, and nobody could tell by what they do.
 */
import type { EntityV3 } from '@thirdlight/project-model';
import { sha256HexOfText } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import type { AnimatorControllerLike, AnimatorPose } from './animator';
import { AnimatorSystem, type AnimatorSystemHost, type BodyAnimatorFeed } from './animator-system';
import { NearPlayers } from './near-players';
import { poseAhead } from './pose-ahead';

const HZ = 120;
const RANGE = 60;
const clip = (name: string, duration: number) => ({ assetId: 'person', clip: name, duration });
const state = (id: string, duration: number, loop: boolean): AnimatorControllerLike['states'][number] => ({ id, name: id, motion: { kind: 'clip', clip: clip(id, duration) }, speed: 1, loop });

/** Somebody who stands or walks, reels when bumped into, and is told of it as `characterBody` tells. */
const PERSON: AnimatorControllerLike = {
  controllerId: 'person',
  parameters: [{ name: 'speed', type: 'float', default: 0 }, { name: 'bumped', type: 'trigger' }, { name: 'bumpX', type: 'float', default: 0 }],
  states: [state('stand', 2.5, true), state('walk', 1.04, true), state('reel', 0.4, false), state('dance', 3, true)],
  transitions: [
    { from: '*', to: 'reel', conditions: [{ parameter: 'bumped', op: 'trigger' }], duration: 0 },
    { from: 'reel', to: 'stand', conditions: [], duration: 0.1, exitTime: 1 },
    { from: 'stand', to: 'walk', conditions: [{ parameter: 'speed', op: 'greater', value: 0.2 }], duration: 0.2 },
    { from: 'walk', to: 'stand', conditions: [{ parameter: 'speed', op: 'less', value: 0.2 }], duration: 0.2 },
  ],
  entry: 'stand',
  events: [{ assetId: 'person', clip: 'walk', time: 0.1, name: 'left' }, { assetId: 'person', clip: 'walk', time: 0.62, name: 'right' }],
};

const STANDS: BodyAnimatorFeed = { pace: 0, grounded: true, velocityX: 0, velocityY: 0, velocityZ: 0, landed: false, bumped: false, bumpX: 0, bumpZ: 0 };

/** A level with a player at the origin, and people by their place along x: each has a model under them that is animated. */
function level(at: Readonly<Record<string, number>>, more: Partial<AnimatorSystemHost> = {}, start = 0) {
  const where = new Map(Object.entries(at));
  const feeds = new Map<string, BodyAnimatorFeed>([...where.keys()].map((id) => [id, STANDS]));
  const parts = new Set<string>();
  const began: string[] = [];
  const off = new Set<string>();
  const player = { x: 0 };
  let index = 0;
  const nearby = new NearPlayers(RANGE, HZ, (add) => add(player.x, 0));
  const system = new AnimatorSystem([PERSON], {
    hz: HZ,
    seed: 1,
    nearby,
    characterIds: () => [],
    transformOf: () => undefined,
    grounded: () => true,
    inactive: () => off,
    stepIndex: () => index,
    rigOf: () => null,
    worldMatrix: (id, out) => {
      out[12] = where.get(id.replace('-model', '')) ?? 0;
      out[14] = 0;
      return true;
    },
    bodyFeeds: () => ({ size: feeds.size, has: (id) => feeds.has(id), get: (id) => feeds.get(id), takesPart: (id) => parts.has(id), take: () => began.splice(0) }),
    warn: () => undefined,
    ...more,
  });
  const people = [...where.keys()].flatMap((id) => [
    { id, name: id, components: { transform: { position: [0, 0, 0] } } },
    { id: `${id}-model`, name: id, parentId: id, components: { transform: { position: [0, 0, 0] }, animator: { controller: 'person', startTime: start } } },
  ]) as unknown as EntityV3[];
  system.add(people);
  const step = (): void => {
    nearby.step();
    index += 1;
    system.step();
  };
  const shown = (id: string): AnimatorPose => {
    const pose = system.poseOf(`${id}-model`)!;
    return poseAhead(pose, system.poseAge(pose));
  };
  return { system, where, feeds, parts, began, off, player, nearby, people, step, shown, pose: (id: string) => system.poseOf(`${id}-model`)!, of: (id: string) => system.control.of(`${id}-model`)!, steps: (n: number, each?: () => void) => { for (let i = 0; i < n; i += 1) { step(); each?.(); } } };
}

/** What of each clip shows: its time and weight, by name. */
const shows = (pose: AnimatorPose): Map<string, readonly [number, number]> => new Map(pose.clips.filter((c) => c.weight > 1e-9).map((c) => [c.clip, [c.time, c.weight]]));

describe("a level's people", () => {
  it('cost what those near a player do: of the others a few run in a step, and nothing new is said of those who go on as they did', () => {
    const near = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`near${i}`, i * 5]));
    const far = Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`far${i}`, 500 + i * 2]));
    let looked = 0;
    const l = level({ ...near, ...far });
    const feeds = [...l.feeds.keys()];
    for (const id of feeds) l.feeds.set(id, { ...STANDS, get pace() { looked += 1; return 1.4; } });
    // They start to walk, each when their turn comes.
    l.steps(1 * HZ);
    const before = new Map(l.system.poses());
    looked = 0;
    let most = 0;
    l.steps(2 * HZ, () => {
      most = Math.max(most, looked);
      looked = 0;
    });
    expect(most).toBeLessThanOrEqual(5 + Math.ceil(605 / 30));
    const after = l.system.poses();
    const anew = [...after].filter(([id, pose]) => before.get(id) !== pose).map(([id]) => id);
    expect(anew.sort()).toEqual(Object.keys(near).map((id) => `${id}-model`));
  });

  it('show the same far away as near: standing, walking, stopping', () => {
    const l = level({ near: 10, far: 900 }, {}, 0.3);
    let apart = 0;
    for (const [pace, seconds] of [[0, 1], [1.4, 3], [0, 2]] as const) {
      for (const id of ['near', 'far']) l.feeds.set(id, { ...STANDS, pace });
      // A far one hears of it within a quarter of a second, and passes into it for a fifth.
      l.steps(0.5 * HZ);
      l.steps((seconds - 0.5) * HZ, () => {
        const [a, b] = [shows(l.shown('near')), shows(l.shown('far'))];
        expect([...b.keys()]).toEqual([...a.keys()]);
        for (const [name, [time, weight]] of a) {
          expect(b.get(name)![1]).toBeCloseTo(weight, 6);
          const between = Math.abs(b.get(name)![0] - time);
          apart = Math.max(apart, Math.min(between, (name === 'walk' ? 1.04 : 2.5) - between));
        }
      });
    }
    // (They began up to a turn later.)
    expect(apart).toBeLessThan(0.26);
  });

  it('never jump from one pose into another: whoever is far passes from what is shown into what comes', () => {
    const l = level({ far: 900 });
    let last = shows(l.shown('far'));
    let most = 0;
    for (const pace of [1.4, 0, 1.4, 1.4, 0]) {
      l.feeds.set('far', { ...STANDS, pace });
      l.steps(0.9 * HZ, () => {
        const now = shows(l.shown('far'));
        for (const name of new Set([...now.keys(), ...last.keys()])) most = Math.max(most, Math.abs((now.get(name)?.[1] ?? 0) - (last.get(name)?.[1] ?? 0)));
        last = now;
      });
    }
    // A fifth of a second to pass over: 24 steps.
    expect(most).toBeGreaterThan(0.03);
    expect(most).toBeLessThan(1 / 24 + 0.03);
  });

  it('walk to the same beat: what a clip tells comes as far apart as it does near, and a turn later', () => {
    const l = level({ near: 10, far: 900 });
    for (const id of ['near', 'far']) l.feeds.set(id, { ...STANDS, pace: 1.4 });
    const heard: Record<string, number[]> = { near: [], far: [] };
    let at = 0;
    l.steps(12 * HZ, () => {
      at += 1;
      for (const e of l.system.events) heard[e.entityId.replace('-model', '')]!.push(at);
    });
    const beat = (steps: readonly number[]): number[] => steps.slice(1).map((s, i) => s - steps[i]!);
    expect(heard['near']!.length).toBeGreaterThan(20);
    expect(Math.abs(heard['far']!.length - heard['near']!.length)).toBeLessThanOrEqual(1);
    const near = beat(heard['near']!);
    const far = beat(heard['far']!);
    // (Left and right are not as far apart: 0.52 s each way.)
    for (const list of [near, far]) for (const steps of list) expect(Math.abs(steps - 0.52 * HZ)).toBeLessThanOrEqual(1);
    const late = heard['far']!.map((s, i) => s - heard['near']![i]!);
    expect(Math.min(...late)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...late)).toBeLessThanOrEqual(0.5 * HZ);
  });
});

describe('who was far away', () => {
  it('feels a bump in the step it happens in, and reels from its first moment on', () => {
    const l = level({ far: 900 });
    l.steps(HZ);
    const bumpedAt = 17;
    l.steps(bumpedAt);
    l.feeds.set('far', { ...STANDS, bumped: true, bumpX: 0.5 });
    l.parts.add('far');
    l.began.push('far');
    l.step();
    l.feeds.set('far', STANDS);
    expect(l.of('far').state()).toBe('reel');
    expect(l.shown('far').clips).toEqual([{ assetId: 'person', clip: 'reel', time: 1 / HZ, weight: 1 }]);
    // They run in every step for as long as others bump into them.
    for (let i = 2; i < 40; i += 1) {
      l.step();
      expect(l.pose('far').clips[0]!.time).toBeCloseTo(i / HZ, 9);
      expect(l.pose('far').since).toBeUndefined();
    }
    l.parts.delete('far');
    l.steps(HZ);
    expect(l.of('far').state()).toBe('stand');
    expect(l.pose('far').since).toBeDefined();
  });

  it('goes on in every step where a player comes near them, from what was shown', () => {
    const l = level({ somebody: 100 });
    l.feeds.set('somebody', { ...STANDS, pace: 1.4 });
    l.steps(HZ);
    let last = l.shown('somebody').clips[0]!.time;
    let near = 0;
    l.steps(3 * HZ, () => {
      l.player.x += 0.2;
      const pose = l.pose('somebody');
      if (pose.since === undefined) near += 1;
      const { time } = l.shown('somebody').clips[0]!;
      const went = (time - last + 1.04) % 1.04;
      expect(Math.abs(went - 1 / HZ)).toBeLessThan(1e-6);
      last = time;
    });
    expect(near).toBeGreaterThan(HZ);
  });

  it('shows what a script plays when their turn comes, and holds still while switched off', () => {
    const l = level({ far: 900 });
    l.steps(HZ);
    l.of('far').play('dance');
    expect(l.of('far').state()).toBe('dance');
    l.steps(30);
    expect(shows(l.pose('far')).has('dance') || l.pose('far').clips.some((c) => c.clip === 'dance')).toBe(true);
    l.steps(60);
    l.off.add('far-model');
    l.steps(30);
    const held = l.shown('far');
    expect(held.clips.map((c) => c.clip)).toEqual(['dance']);
    l.steps(60, () => expect(l.shown('far')).toBe(held));
    l.off.delete('far-model');
    l.steps(HZ);
    // It goes on from where it was held, by the time since it was switched on again.
    const went = l.shown('far').clips[0]!.time - held.clips[0]!.time;
    expect(went).toBeGreaterThan(0.7);
    expect(went).toBeLessThanOrEqual(1);
  });

  it('starts over with the game, and then does as they did the first time', () => {
    const l = level(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`far${i}`, 500 + i])));
    const run = (): string[] => {
      const said: string[] = [];
      l.steps(2 * HZ, () => {
        const poses = [...l.system.poses()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, p]) => [id, p.clips.map((c) => [c.clip, c.time.toFixed(6), c.weight.toFixed(6)])]);
        said.push(sha256HexOfText(JSON.stringify([l.system.events.map((e) => `${e.entityId} ${e.name}`), poses])));
      });
      return said;
    };
    for (const id of l.feeds.keys()) l.feeds.set(id, { ...STANDS, pace: 1.4 });
    const first = run();
    // (One who came late, and one who left: those there are have another order then.)
    l.system.remove(new Set(['far3-model']));
    l.system.add(l.people.filter((e) => e.id === 'far3-model'));
    l.steps(17);
    l.system.reset();
    l.nearby.again();
    const again = run();
    expect(again.filter((said, i) => said !== first[i]).length).toBe(0);
  });
});

describe('what is large', () => {
  it('is near as much farther away as it is larger than a person', () => {
    const l = level({ person: 100, tree: 100, giant: 650 }, { sizeOf: (e) => ({ tree: 4, giant: 22 })[e.id.replace('-model', '')] ?? 1.8 });
    l.steps(HZ);
    // 60 m for a person; a tree of 4 m, 120 m; one of 22 m, 660 m.
    expect(l.pose('person').since).toBeDefined();
    expect(l.pose('tree').since).toBeUndefined();
    expect(l.pose('giant').since).toBeUndefined();
  });
});
