/**
 * The street starter's street, made as a user makes the project and gone
 * through by a player that sees where it is and presses what a person would.
 *
 * Crates that are run into fall over, people stagger as the recorded ones
 * did, say what they think of it and are back at what they did, hens step
 * aside, a cow hardly moves and the guard not at all. Barrels roll through
 * the crowd and are put back, the street can be started over, and what was
 * pressed plays the same in the simulation worker. What its people do when
 * something frightens them and through a day is in `street-day.test.ts`.
 */
import { expect, it } from 'vitest';

import { madeGame, type Any, type Game } from '../shooter/kit';
import { Player, type Doing, type Press, type Vec3 } from '../shooter/player';
import { AT_IT, RATE, Things, having, inWorker, named, nearestTo, plays, scripted, stateOf, watched, without } from './street';

/** A place beside the road where somebody waits. */
const BESIDE: Vec3 = [2.75, 0, 2.6];

/** What is seen of somebody who is thrown off balance: a recorded stagger (one shoved hard may leap aside instead), and what they say. */
const minds = (p: Player, id: string, seen: Set<string>): void => {
  const { clips = [], layers = [] } = p.rt.animators.poseOf(id) ?? {};
  for (const { assetId } of clips) if (assetId === 'town-pushes') seen.add('staggers');
  for (const { state } of layers) if (state === 'Complains') seen.add('complains');
};

const run = (p: Player, x: number, z: number, near = 0.4): Doing => p.walk(x, z, { held: ['run'], near });

/** Goes up to somebody and shoves them: how far that gets them, and what they do in the seconds after it. */
function* shove(p: Player, e: Any, near: number, seconds: number): Generator<Press, { far: number; does: string[]; minds: string[] }, void> {
  const [x, , z] = p.where(e.id);
  yield* run(p, x, z, near + 1.5);
  yield* p.walk(x, z, { near });
  yield* p.wait(0.3);
  const [does, seen] = [[stateOf(p, e.id)], new Set<string>()];
  const far = yield* new Things(p, [e]).furthest(watched((function* (): Doing {
    yield* p.tap('shove');
    yield* p.wait(seconds);
  })(), () => {
    if (does.at(-1) !== stateOf(p, e.id)) does.push(stateOf(p, e.id));
    minds(p, e.id, seen);
  }));
  return { far: far[0]!, does, minds: [...seen] };
}

/** Runs into the nearest of some people who are on their way: what the screen says of it, and what they make of it. */
function* runsInto(p: Player, list: readonly Any[]): Generator<Press, { bump: string; minds: string[] }, void> {
  const seen = new Set<string>();
  const [was, look] = [p.screen('bump'), (): void => list.forEach((e) => minds(p, e.id, seen))];
  for (let i = 0; i < 40 && p.screen('bump') === was; i += 1) {
    const [x, , z] = p.where(nearestTo(p, list.filter((e) => stateOf(p, e.id) === 'On foot'), p.at).id);
    const way = run(p, x, z, 0.3);
    // They walk on: a look at where they are now, four times a second.
    for (let step = 0; step < RATE / 4 && p.screen('bump') === was; step += 1) {
      const press = way.next();
      if (press.done === true) break;
      yield press.value;
      look();
    }
  }
  const bump = p.screen('bump');
  yield* watched(p.wait(1.5), look);
  return { bump, minds: [...seen] };
}

/** The way through the street; what is seen on it goes into `told`. */
function* walk(p: Player, game: Game, told: Record<string, Any>): Doing {
  const people = scripted(game, 'town-person');
  const animals = having(game, 'characterBody').filter((e) => e.components.patrol === undefined && !people.includes(e));

  yield* p.wait(0.5);
  const [standing, loose] = [new Things(p, animals), new Things(p, having(game, 'physicsBody'))];
  yield* p.wait(4);
  told.leftAlone = { animals: standing.now[0], things: loose.now[0], bump: p.screen('bump') };
  told.atIt = people.filter((e) => AT_IT.includes(stateOf(p, e.id))).length / people.length;

  // Through the wall of crates.
  const crates = new Things(p, named(game, 'Crate'));
  yield* run(p, -1.95, 14);
  yield* run(p, -1.95, 8.6);
  yield* p.wait(1);
  told.crates = crates.now.filter((far) => far > 0.5).length;

  // Somebody who stands beside the road, and minds being shoved.
  const waits = nearestTo(p, people.filter((e) => AT_IT.includes(stateOf(p, e.id))), BESIDE);
  const place = new Things(p, [waits]);
  yield* run(p, BESIDE[0], BESIDE[2] + 1.5);
  told.shoved = yield* shove(p, waits, 1, 6.5);
  told.shoved.back = place.now[0];

  told.bumped = yield* runsInto(p, people);
  told.cow = (yield* shove(p, named(game, 'Cow')[0], 1.1, 1.5)).far;
  const bumped = p.screen('bump');
  yield* run(p, 4.5, -13.5);
  told.hens = yield* new Things(p, named(game, 'Hen').filter((e) => e.components.patrol === undefined)).furthest(p.walk(9.6, -15.4));
  told.hensBumped = p.screen('bump') !== bumped;
  // What is light flies off no faster than the hands that shove it.
  told.hen = (yield* shove(p, nearestTo(p, named(game, 'Hen'), [9.5, 0, -14.3]), 0.9, 1.5)).far;
  told.crate = (yield* shove(p, nearestTo(p, named(game, 'Crate'), [8.6, 0, -12.8]), 0.9, 1.5)).far;
  yield* run(p, 4.5, -27);
  yield* run(p, 2.7, -29);
  told.guard = (yield* shove(p, named(game, 'Guard')[0], 1, 1)).far;

  // The barrels, from beside the ramp.
  yield* run(p, 3.4, -26);
  const barrels = named(game, 'Barrel').filter((e) => e.components.physicsBody.startAsleep === true);
  const onRamp = new Things(p, barrels);
  yield* p.tap('barrels');
  yield* p.wait(5.5);
  told.rolled = { far: onRamp.now, high: Math.max(...barrels.map((e) => p.where(e.id)[1])), then: p.screen('barrelsDo') };
  yield* p.tap('barrels');
  yield* p.wait(1);
  told.putBack = { far: onRamp.now[0], then: p.screen('barrelsDo') };

  yield* p.tap('again');
  yield* p.wait(0.5);
  told.again = { moved: Math.max(standing.now[0]!, loose.now[0]!), at: p.at, looks: p.eyes.yaw, bump: p.screen('bump'), clock: p.screen('town.clock') };
}

it('the street has crates that fall, people who stagger and go back, a cow and a guard who stay, and barrels to let go, the same in the page and in the worker', async () => {
  const game = await madeGame('starter-street');
  try {
    const told: Record<string, Any> = {};
    const player = new Player(game, (p) => walk(p, game, told));
    const { errors, sounds, seconds } = await plays(game, player, 90);
    expect(errors).toEqual([]);
    // Each knock and bump has its sound, and the build has the files.
    expect(sounds).toEqual(expect.arrayContaining(['barrel-knock', 'crate-knock', 'town-bump']));
    expect(without(game, sounds)).toEqual([]);

    // Nobody runs into a player who stands there; what lies about lies still, and most people are at something.
    expect(told.leftAlone).toEqual({ animals: expect.any(Number), things: expect.any(Number), bump: 'nobody yet' });
    expect(told.leftAlone.animals).toBeLessThan(0.5);
    expect(told.leftAlone.things).toBeLessThan(0.02);
    expect(told.atIt).toBeGreaterThan(0.4);
    expect(told.crates).toBeGreaterThan(5);
    expect(told.shoved.far).toBeGreaterThan(0.7);
    expect(told.shoved.does).toContain('On foot');
    expect(AT_IT).toContain(told.shoved.does.at(-1));
    expect(told.shoved.minds).toContain('complains');
    expect(told.shoved.back).toBeLessThan(0.4);
    expect(told.bumped.bump).toMatch(/^.+, [2-9]\.\d m\/s$/);
    expect(told.bumped.minds).toContain('staggers');
    expect(told.cow).toBeLessThan(0.15);
    expect(told.guard).toBeLessThan(0.05);
    expect(told.hens[0]).toBeGreaterThan(0.3);
    expect(told.hensBumped).toBe(false);
    for (const light of [told.hen, told.crate]) {
      expect(light).toBeGreaterThan(0.3);
      expect(light).toBeLessThan(3);
    }
    // All five down the ramp, and most of them through the square.
    expect(told.rolled).toEqual({ far: expect.any(Array), high: expect.any(Number), then: 'bring the barrels back' });
    expect(told.rolled.far).toHaveLength(5);
    expect(told.rolled.far[2]).toBeGreaterThan(8);
    expect(told.rolled.far[4]).toBeGreaterThan(3);
    expect(told.rolled.high).toBeLessThan(0.6);
    expect(told.putBack).toEqual({ far: expect.any(Number), then: 'let the barrels go' });
    expect(told.putBack.far).toBeLessThan(0.3);
    // Started over: animals and things, the player and the view, and the day too.
    expect(told.again).toEqual({ moved: expect.any(Number), at: [expect.closeTo(0, 2), expect.closeTo(0.91, 1), expect.closeTo(16, 2)], looks: expect.closeTo(0, 1), bump: 'nobody yet', clock: expect.stringMatching(/^10:0/) });
    expect(told.again.moved).toBeLessThan(0.05);

    // What was pressed gives the same world, second by second, when the simulation runs in its worker.
    expect(await inWorker(game, player, seconds)).toEqual(seconds);
  } finally {
    game.dispose();
  }
}, 400_000);
