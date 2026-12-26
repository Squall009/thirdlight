/**
 * The street starter's street, made as a user makes the project and gone
 * through by a player that sees where it is and presses what a person would.
 *
 * Left alone, everybody stays where they belong. Crates that are run into
 * fall over, people stagger as the recorded ones did, say what they think of
 * it and are back at what they did, hens step aside, a cow hardly moves and
 * the guard not at all. Only who is on their way or thrown off balance is
 * matched. Barrels roll through the crowd and are put back, the street can be
 * started over, and what was pressed plays the same in the simulation worker.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { startHarness } from '../m22-worker/harness';
import { madeGame, type Any, type Game } from '../shooter/kit';
import { Player, type Doing, type Press, type Vec3 } from '../shooter/player';

const RATE = 120;
/** The most steps the way may take (it takes about 60 s of play). */
const LONGEST = 90 * RATE;

/** The lane in which the road's walkers come toward the player (x), and a place beside the road where somebody waits. */
const LANE = 0.05;
const BESIDE: Vec3 = [2.75, 0, 2.6];

let game: Game;
beforeAll(async () => {
  game = await madeGame('starter-street');
}, 120_000);
afterAll(() => game?.dispose());

/** How far apart two places are on the ground (m). */
const apart = (a: readonly number[], b: readonly number[]): number => Math.hypot(a[0]! - b[0]!, a[2]! - b[2]!);
const furthestFirst = (list: Iterable<number>): number[] => [...list].sort((a, b) => b - a);

/** What the player does, with a look at everything after each step. */
function* watched(doing: Doing, look: () => void): Doing {
  for (const press of doing) {
    yield press;
    look();
  }
}

/** Some objects, and where they were when it was made. */
class Things {
  private readonly from: ReadonlyMap<string, Vec3>;

  constructor(private readonly p: Player, private readonly list: readonly Any[]) {
    this.from = new Map(list.map((e) => [e.id, p.where(e.id)]));
  }

  /** How far from there each is now. */
  get now(): number[] {
    return furthestFirst(this.list.map((e) => apart(this.p.where(e.id), this.from.get(e.id)!)));
  }

  /** The furthest from there each gets while the player does something. */
  *furthest(doing: Doing): Generator<Press, number[], void> {
    const most = new Map<string, number>();
    yield* watched(doing, () => this.list.forEach((e) => most.set(e.id, Math.max(most.get(e.id) ?? 0, apart(this.p.where(e.id), this.from.get(e.id)!)))));
    return furthestFirst(most.values());
  }

  /** How far each goes, there and back again counted, while the player does something. */
  *go(doing: Doing): Generator<Press, number[], void> {
    const [last, far] = [new Map(this.from), new Map<string, number>()];
    yield* watched(doing, () => {
      for (const { id } of this.list) {
        const at = this.p.where(id);
        far.set(id, (far.get(id) ?? 0) + apart(at, last.get(id)!));
        last.set(id, at);
      }
    });
    return furthestFirst(far.values());
  }
}

/** The way through the street; what is seen on it goes into `told`. */
function* walk(p: Player, told: Record<string, Any>): Doing {
  const having = (component: string): Any[] => game.objects.filter((e) => e.components[component] !== undefined);
  const named = (name: string): Any[] => game.objects.filter((e) => e.name === name);
  const standing = having('characterBody').filter((e) => e.components.patrol === undefined);
  const nearestTo = (list: readonly Any[], at: Vec3): Any => [...list].sort((a, b) => apart(p.where(a.id), at) - apart(p.where(b.id), at))[0];
  const doing = (id: string): string => p.rt.animators.poseOf(id)?.state ?? '';
  /** What is seen of somebody who is thrown off balance: a recorded stagger (one shoved hard may leap aside instead), and what they say. */
  const minds = (id: string, seen: Set<string>): void => {
    const { clips = [], layers = [] } = p.rt.animators.poseOf(id) ?? {};
    for (const { assetId } of clips) if (assetId === 'pushes') seen.add('staggers');
    for (const { state } of layers) if (state === 'Complains') seen.add('complains');
  };
  /** Goes up to somebody and shoves them: how far that gets them, and what they do in the seconds after it. */
  const shove = function* (e: Any, near: number, seconds: number): Generator<Press, { far: number; does: string[]; minds: string[] }, void> {
    const [x, , z] = p.where(e.id);
    yield* p.walk(x, z, { near });
    yield* p.wait(0.3);
    const [does, seen] = [[doing(e.id)], new Set<string>()];
    const far = yield* new Things(p, [e]).furthest(watched((function* (): Doing {
      yield* p.tap('shove');
      yield* p.wait(seconds);
    })(), () => {
      if (does.at(-1) !== doing(e.id)) does.push(doing(e.id));
      minds(e.id, seen);
    }));
    return { far: far[0]!, does, minds: [...seen] };
  };

  yield* p.wait(0.5);
  const [people, loose] = [new Things(p, standing), new Things(p, having('physicsBody'))];
  yield* p.wait(6);
  told.leftAlone = [people.now[0], loose.now[0], p.screen('bump')];
  told.onTheirWay = [...new Set(named('Passer-by').map((e) => doing(e.id)))];
  told.standAbout = standing.filter((e) => doing(e.id) === 'Stands about').length / standing.filter((e) => e.components.animator?.controller === 'passer-by').length;

  // Through the wall of crates.
  const crates = new Things(p, named('Crate'));
  yield* p.walk(-1.95, 14, { held: ['run'], near: 0.4 });
  yield* p.walk(-1.95, 8.6, { held: ['run'], near: 0.4 });
  yield* p.wait(1.5);
  told.crates = crates.now.filter((far) => far > 0.5).length;

  // Somebody who waits beside the road, and minds being shoved: along it, where nobody walks.
  const waits = nearestTo(named('Somebody who waits'), BESIDE);
  const place = new Things(p, [waits]);
  yield* p.walk(BESIDE[0], BESIDE[2] + 1.5, { held: ['run'], near: 0.4 });
  told.shoved = yield* shove(waits, 1, 9);
  told.shoved.back = place.now[0];

  // Down the road, against those who come the other way.
  const walkers = named('Passer-by');
  const [bumps, seen] = [new Set<string>(), new Set<string>()];
  for (const z of [4, 0, -4, -7])
    yield* watched(p.walk(LANE, z, { held: ['run'], near: 0.5 }), () => {
      bumps.add(p.screen('bump'));
      for (const e of walkers) minds(e.id, seen);
    });
  told.bumps = [...bumps];
  told.walkersMind = [...seen];

  told.cow = (yield* shove(named('Cow')[0], 1.1, 2)).far;
  const bumped = p.screen('bump');
  yield* p.walk(4.5, -13.5);
  told.hens = yield* new Things(p, named('Hen').filter((e) => e.components.patrol === undefined)).furthest(p.walk(9.6, -15.4));
  told.hensBumped = p.screen('bump') !== bumped;
  // What is light flies off no faster than the hands that shove it.
  told.hen = (yield* shove(nearestTo(named('Hen'), [9.5, 0, -14.3]), 0.9, 1.5)).far;
  told.crate = (yield* shove(nearestTo(named('Crate'), [8.6, 0, -12.8]), 0.9, 1.5)).far;
  told.walkersGo = (yield* new Things(p, walkers).go(p.walk(4.5, -27))).at(-1);
  yield* p.walk(2.7, -29);
  told.guard = (yield* shove(named('Guard')[0], 1, 1)).far;

  // The barrels, from beside the ramp.
  yield* p.walk(3.4, -26);
  const barrels = named('Barrel').filter((e) => e.components.physicsBody.startAsleep === true);
  const [onRamp, crowd] = [new Things(p, barrels), new Things(p, standing)];
  yield* p.tap('barrels');
  yield* p.wait(6);
  told.rolled = [onRamp.now.at(-1), Math.max(...barrels.map((e) => p.where(e.id)[1])), p.screen('barrelsDo')];
  told.knocked = crowd.now;
  yield* p.tap('barrels');
  yield* p.wait(1.5);
  told.putBack = [onRamp.now[0], p.screen('barrelsDo')];

  yield* p.tap('again');
  yield* p.wait(0.5);
  told.again = [Math.max(people.now[0]!, loose.now[0]!), p.at, p.eyes.yaw, p.screen('bump')];
}

describe('the street starter\'s street', () => {
  it('has crates that fall, people who stagger and go back, a cow and a guard who stay, and barrels to let go, the same in the page and in the worker', async () => {
    const told: Record<string, Any> = {};
    const player = new Player(game, (p) => walk(p, told));
    const page = await startHarness('single', { ...game.config, digestSteps: true, wrapPhysics: (port) => (player.port = port), input: player });
    let now = 10;
    while (!player.done) {
      if (player.frames.length > LONGEST) throw new Error(`not through after ${LONGEST / RATE} s, at ${player.at.join(', ')}`);
      await page.tick((now += 1 / RATE));
      player.rt = page.rt;
      if (player.failed !== null) throw player.failed;
    }
    const diagnostics = page.rt.getDiagnostics();
    const [digests, sounds] = [[...page.digests], [...new Set(page.sounds)].sort()];
    await page.dispose();
    expect(diagnostics.ok ? diagnostics.diagnostics.errors : [diagnostics]).toEqual([]);
    // Each knock and bump has its sound, and the build has the files.
    expect(sounds).toEqual(['barrel-knock', 'crate-knock', 'thump']);
    expect(sounds.filter((id) => game.config.snapshot.audioDurations[id] === undefined)).toEqual([]);

    // Those who stand are brushed by who walks past, and nobody is run into; what lies about lies still.
    expect(told.leftAlone).toEqual([expect.any(Number), expect.any(Number), 'nobody yet']);
    expect(told.leftAlone[0]).toBeLessThan(0.5);
    expect(told.leftAlone[1]).toBeLessThan(0.02);
    // Most of them play an ordinary clip of what they do there.
    expect(told.onTheirWay).toEqual(['On foot']);
    expect(told.standAbout).toBeGreaterThan(0.75);
    expect(told.crates).toBeGreaterThan(5);
    expect(told.shoved.far).toBeGreaterThan(1.2);
    expect(told.shoved.does).toEqual(['Stands about', 'On foot', 'Stands about']);
    expect(told.shoved.minds).toContain('complains');
    expect(told.shoved.back).toBeLessThan(0.1);
    expect(told.bumps.filter((b: string) => /^Passer-by, [3-9]\.\d m\/s$/.test(b)).length).toBeGreaterThan(0);
    expect(told.walkersMind).toContain('staggers');
    // Whoever was run into is on their way again.
    expect(told.walkersGo).toBeGreaterThan(5);
    expect(told.cow).toBeLessThan(0.15);
    expect(told.guard).toBe(0);
    expect(told.hens[0]).toBeGreaterThan(0.3);
    expect(told.hensBumped).toBe(false);
    for (const light of [told.hen, told.crate]) {
      expect(light).toBeGreaterThan(0.3);
      expect(light).toBeLessThan(3);
    }
    // All five down the ramp and through the square, and more than one of the people there out of their place.
    expect(told.rolled).toEqual([expect.any(Number), expect.any(Number), 'bring the barrels back']);
    expect(told.rolled[0]).toBeGreaterThan(10);
    expect(told.rolled[1]).toBeLessThan(0.6);
    expect(told.knocked[1]).toBeGreaterThan(0.5);
    expect(told.putBack).toEqual([expect.any(Number), 'let the barrels go']);
    expect(told.putBack[0]).toBeLessThan(0.1);
    // Started over: everybody and everything, the player and the view too.
    expect(told.again).toEqual([expect.any(Number), [expect.closeTo(0, 2), expect.closeTo(0.91, 1), expect.closeTo(16, 2)], expect.closeTo(0, 1), 'nobody yet']);
    expect(told.again[0]).toBeLessThan(0.05);

    // What was pressed, played by the simulation in its worker.
    const worker = await startHarness('worker', { ...game.config, digestSteps: true, replay: player.frames });
    now = 10;
    while (worker.digests.length < digests.length) await worker.tick((now += 1 / RATE));
    const same = worker.digests.slice(0, digests.length);
    await worker.dispose();
    expect(same.findIndex((x, i) => x !== digests[i])).toBe(-1);
  }, 400_000);
});
