/**
 * The guards of the shooter starter's depot, played against as in the course
 * test. What they do is judged by what a player sees of them: where they
 * are, whether they show themselves, how they stand and what they call out.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { startHarness } from '../m22-worker/harness';
import { GUARDS, boneOf, fights, inSight, isDown, shows } from './depot';
import { madeGame, type Any, type Game } from './kit';
import { Player, type Doing, type Vec3 } from './player';

const RATE = 120;

let game: Game;
beforeAll(async () => {
  game = await madeGame('starter-shooter');
}, 120_000);
afterAll(() => game?.dispose());

/** Plays from the depot on: everything before it is skipped. `at`: where the skip leads to, `health`: with so much of it, `alone`: only this guard is awake, `each`: called after every step. */
async function atDepot(plan: (p: Player) => Doing, o: { at?: Vec3; yaw?: number; health?: number; alone?: string; each?: (p: Player) => void } = {}): Promise<{ words: string[]; sounds: readonly string[] }> {
  const player = new Player(game, function* (p) {
    yield* p.wait(0.5);
    for (let i = 0; i < 3; i += 1) {
      yield* p.tap('skip');
      yield* p.wait(0.2);
    }
    yield* plan(p);
  });
  const snapshot = structuredClone(game.config.snapshot);
  const its = (id: string): Any => snapshot.scene.entities.find((e: Any) => e.id === id).components;
  const start = its(player.named('Start again, depot'));
  if (o.at !== undefined) start.transform.position = o.at;
  if (o.yaw !== undefined) start.playerSpawn.yaw = o.yaw;
  if (o.health !== undefined) its(player.id).health.max = o.health;
  if (o.alone !== undefined) for (const g of GUARDS) if (g !== o.alone) its(player.named(g)).behavior.values.wakes = 'never';
  const harness = await startHarness('single', { ...game.config, snapshot, digestSteps: false, wrapPhysics: (port) => (player.port = port), input: player });
  const words: string[] = [];
  try {
    for (let now = 10; !player.done; ) {
      if (player.frames.length > 90 * RATE) throw new Error('no end to it');
      await harness.tick((now += 1 / RATE));
      player.rt = harness.rt;
      if (player.failed !== null) throw player.failed;
      const word = player.screen('guards.word');
      if (word !== undefined && word !== '' && word !== words.at(-1)) words.push(word);
      o.each?.(player);
    }
    const d = harness.rt.getDiagnostics();
    expect(d.ok ? d.diagnostics.errors : [d]).toEqual([]);
    return { words, sounds: [...harness.sounds] };
  } finally {
    await harness.dispose();
  }
}

const far = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[2] - b[2]);

/** The places the four are put at, and the rounds of the first two. */
const ROUNDS: Readonly<Record<string, readonly (readonly [x: number, z: number])[]>> = {
  'Guard 1': [[-6.4, -46.8], [-1, -48], [4, -49.8]],
  'Guard 2': [[9.6, -40.6], [9.8, -49.2], [2.8, -49.4], [4.2, -40]],
  'Guard 3': [[-3.4, -53.6]],
  'Guard 4': [[9.2, -55]],
};
/** How far a guard is from its round, or from its place. */
function strays(p: Player, guard: string): number {
  const [x, , z] = p.where(p.named(guard));
  const round = ROUNDS[guard]!;
  return Math.min(...round.map(([ax, az], i) => {
    const [bx, bz] = round[(i + 1) % round.length]!;
    const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / Math.max(1e-9, (bx - ax) ** 2 + (bz - az) ** 2)));
    return Math.hypot(x - ax - (bx - ax) * t, z - az - (bz - az) * t);
  }));
}

describe('the depot\'s guards', () => {
  it('see who walks in, tell each other, take cover, come out by turns, and send one round the side of who stays put', async () => {
    const seen = new Map(GUARDS.map((g) => [g, { hidden: 0, shown: 0, knelt: 0 }]));
    let [looks, crowded, aside, reloads] = [0, 0, 0, 0];
    let began = Infinity;
    const { words } = await atDepot(function* (p) {
      yield* p.walk(-11.4, -34.6);
      yield* p.walk(-11.4, -38.6);
      yield* p.wait(26);
    }, {
      health: 1000,
      each: (p) => {
        if (p.screen('guards.word') === 'Contact!') began = Math.min(began, p.frames.length);
        // A few seconds to get to cover, from wherever they were.
        if (p.frames.length < began + 6 * RATE || p.frames.length % 6 !== 0) return;
        looks += 1;
        if (GUARDS.filter((g) => shows(p, g)[1] === 'Fire').length > 2) crowded += 1;
        for (const g of GUARDS) {
          const its = seen.get(g)!;
          its[inSight(p, g, 'head') ? 'shown' : 'hidden'] += 1;
          if (shows(p, g)[0] === 'On one knee') its.knelt += 1;
          if (shows(p, g)[1] === 'Reload') reloads += 1;
        }
        // From how far apart they come at the player.
        const ways = GUARDS.map((g) => boneOf(p, g, 'chest')).map(([x, , z]) => (Math.atan2(x - p.at[0], p.at[2] - z) * 180) / Math.PI);
        aside = Math.max(aside, Math.max(...ways) - Math.min(...ways));
      },
    });
    expect(words.slice(0, 2)).toEqual(['What was that?', 'Contact!']);
    expect(words).toContain('Going round the side!');
    expect(reloads).toBeGreaterThan(0);
    for (const { hidden, shown } of seen.values()) {
      expect(hidden / looks).toBeGreaterThan(0.2);
      expect(shown / looks).toBeGreaterThan(0.1);
    }
    expect([...seen.values()].filter((g) => g.knelt > 0).length).toBeGreaterThan(1);
    // Two fire at a time; one who has come round the side does not wait for its turn.
    expect(crowded / looks).toBeLessThan(0.1);
    expect(aside).toBeGreaterThan(75);
  }, 200_000);

  it('wince when they are hit and go down in the end, one after the other', async () => {
    const [hit, left] = [new Set<string>(), new Set<string>()];
    await atDepot(function* (p) {
      yield* p.walk(-11.4, -34.6);
      yield* p.walk(-11.4, -38.6);
      yield* fights(p, () => GUARDS.every((g) => isDown(p, g)));
      yield* p.wait(1);
    }, {
      health: 1000,
      each: (p) => {
        left.add(p.screen('course.left'));
        for (const g of GUARDS) if (shows(p, g)[1] === 'Hit') hit.add(g);
      },
    });
    expect([...left].slice(-5)).toEqual(['4 left', '3 left', '2 left', '1 left', 'All down']);
    expect(hit.size).toBeGreaterThan(2);
  }, 200_000);

  it('hear a shot behind the wall, and not who creeps there', async () => {
    const told: Record<string, unknown> = {};
    await atDepot(function* (p) {
      yield* p.wait(3);
      yield* p.tap('crouch');
      yield* p.walk(-5.6, -35.2, { near: 0.4 });
      yield* p.walk(-9.4, -35.2, { near: 0.4 });
      yield* p.walk(-5.6, -35.2, { near: 0.4 });
      told.creeps = GUARDS.filter((g) => strays(p, g) > 0.6);
      yield* p.tap('fire');
      yield* p.wait(6);
      told.comes = GUARDS.filter((g) => strays(p, g) > 2.5).length > 1;
    });
    expect(told).toEqual({ creeps: [], comes: true });
  }, 200_000);

  it('go down with one strike from behind while they know of nobody, without a word', async () => {
    const told: Record<string, unknown> = {};
    const { words } = await atDepot(function* (p) {
      yield* p.tap('crouch');
      yield* p.walk(-6.65, -48.6);
      yield* p.walk(-6.65, -50.8);
      yield* p.walk(-3.6, -52.2);
      told.before = shows(p, 'Guard 3');
      yield* p.look(() => boneOf(p, 'Guard 3', 'chest'), [], 3);
      yield* p.tap('strike');
      yield* p.wait(1.5);
      told.after = [isDown(p, 'Guard 3'), p.screen('course.left')];
    }, { at: [-12.4, 0.91, -48.4], yaw: 90, alone: 'Guard 3' });
    expect(told).toEqual({ before: ['Ahead and back', 'Carry'], after: [true, '3 left'] });
    expect(words).toEqual([]);
  }, 200_000);

  it('let whoever they shot down go, and are back at their places when the player comes again', async () => {
    let [down, fired] = [0, 0];
    await atDepot(function* (p) {
      yield* p.walk(-11.4, -34.6);
      yield* p.walk(-11.4, -38.6);
      for (let i = 0; i < 30 * RATE && p.screen('player.health') > 0; i += 1) yield {};
      down = p.frames.length;
      yield* p.wait(18);
      expect(p.screen('player.health')).toBe(1);
      expect(GUARDS.map((g) => Math.round(strays(p, g)))).toEqual([0, 0, 0, 0]);
    }, {
      health: 20,
      each: (p) => {
        if (down > 0 && p.frames.length > down + RATE && GUARDS.some((g) => shows(p, g)[1] === 'Fire')) fired += 1;
      },
    });
    expect(down).toBeGreaterThan(0);
    expect(fired).toBe(0);
  }, 200_000);
});
