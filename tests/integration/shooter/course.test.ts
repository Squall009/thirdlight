/**
 * The shooter starter's course, made as a user makes the project and gone
 * through by a player that sees where it is and presses what a person would.
 * Every part can be done the way its sign says and not without it, what was
 * pressed plays the same in the simulation worker, the game can be played
 * again, and whoever is shot down comes back where that part began. The
 * body, which the player sees by its shadow, does what the player does.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { startHarness, type Harness } from '../m22-worker/harness';
import { GUARDS, fights, isDown } from './depot';
import { madeGame, type Any, type Game } from './kit';
import { Player, type Doing, type Press, type Vec3 } from './player';

const RATE = 120;
/** The most steps the way may take (it takes about 115 s of play). */
const LONGEST = 170 * RATE;

let game: Game;
beforeAll(async () => {
  game = await madeGame('starter-shooter');
}, 120_000);
afterAll(() => game?.dispose());

/** A game played by `plan` until it is through; `from`: the player starts there, `health`: with so much of it. */
async function played(plan: (p: Player) => Doing, longest = LONGEST, from?: Vec3, health?: number): Promise<{ player: Player; harness: Harness; errors: Any[] }> {
  const player = new Player(game, plan);
  const snapshot = structuredClone(game.config.snapshot);
  const its = snapshot.scene.entities.find((e: Any) => e.id === player.id).components;
  if (from !== undefined) its.transform.position = from;
  if (health !== undefined) its.health.max = health;
  const harness = await startHarness('single', { ...game.config, snapshot, digestSteps: true, wrapPhysics: (port) => (player.port = port), input: player });
  let now = 10;
  while (!player.done) {
    if (player.frames.length > longest) throw new Error(`not through after ${longest / RATE} s: at ${player.at.join(', ')}, the screen says "${player.screen('course.title')}" and ${player.screen('course.left')}`);
    now += 1 / RATE;
    await harness.tick(now);
    player.rt = harness.rt;
    if (player.failed !== null) throw player.failed;
  }
  const d = harness.rt.getDiagnostics();
  return { player, harness, errors: d.ok ? d.diagnostics.errors : [d] };
}

/** The part of a target or a training gun that is shot at: the one with the script. */
const partOf = (p: Player, name: string): string => p.parts(p.named(name)).find((id) => game.objects.find((e) => e.id === id).components.behavior !== undefined)!;
/** Its middle: a gun's head, a standing target's chest. */
const middleOf = (p: Player, name: string) => (): Vec3 => {
  const [x, y, z] = p.where(partOf(p, name));
  return [x, y > 0.8 ? y + 0.03 : 0.96, z];
};

/** Aims at something and fires, one round at a time, until the screen counts one less to put down. */
function* putDown(p: Player, name: string, rounds = 12): Doing {
  const before = p.screen('course.left');
  for (let i = 0; i < rounds && p.screen('course.left') === before; i += 1) {
    for (let again = 0; again < 2; again += 1) {
      yield* p.look(middleOf(p, name), ['aim'], 0.3);
      yield* p.wait(0.07, ['aim']);
    }
    yield { held: ['aim', 'fire'] };
    yield* p.wait(0.22, ['aim']);
  }
  if (p.screen('course.left') === before) throw new Error(`${name} still stands after ${rounds} rounds from ${p.at.map((v) => v.toFixed(2)).join(', ')}`);
}

/** Walks at something that is in the way for a second and a half; where that got it. */
function* against(p: Player, x: number, z: number): Generator<Press, readonly [number, number], void> {
  const until = p.frames.length + 1.5 * RATE;
  for (const press of p.walk(x, z)) {
    if (p.frames.length >= until) break;
    yield press;
  }
  yield {};
  return [p.at[0], p.at[2]];
}

/** The whole way, from the range to the finish and to the start again; what is learnt on it goes into `told`. */
function* course(p: Player, told: Record<string, unknown>): Doing {
  const screen = (): string => `${p.screen('course.title')}${p.screen('course.left') === '' ? '' : `, ${p.screen('course.left')}`}`;
  /** What the aim would do here, without the name of its button (there is no keyboard here to name it by). */
  const hint = (): string => String(p.screen('cover.hint')).replace(/^.*: /, '');
  const reload = function* (at = 10): Doing {
    if (Number(p.screen('weapon.rounds')) >= at) return;
    yield* p.tap('reload');
    yield* p.wait(2.5);
  };

  yield* p.wait(1);
  told.start = screen();
  for (const name of ['Target 1', 'Target 2', 'Target 3', 'Target 4', 'Target 5, moving']) yield* putDown(p, name);
  yield* p.wait(2.5);
  yield* p.walk(-4.4, 3.6);
  yield* p.walk(-1.2, 3.8);
  told.range = screen();

  // The low opening: not upright. The crawl way behind it: not crouched.
  yield* p.walk(0.4, 4.8);
  told.upright = (yield* against(p, 3.4, 4.8))[0] < 1.8;
  yield* p.tap('crouch');
  yield* p.wait(0.4);
  yield* p.walk(3.4, 4.8);
  told.crouched = (yield* against(p, 8.6, 4.8))[0] < 5.2;
  yield* p.tap('prone');
  yield* p.wait(0.8);
  yield* p.walk(8.6, 4.8, { seconds: 25 });
  yield* p.tap('crouch');
  yield* p.wait(0.6);
  yield* p.tap('crouch');
  yield* p.wait(0.6);
  told.up = p.state.stance;

  // Beside the doorway: the aim leans round it, and letting go leans back.
  for (const [x, z] of [[12.9, 4.2], [12.9, 0.9], [12.9, -2.12], [12.35, -2.12]] as const) yield* p.walk(x, z);
  yield* p.look(() => [0, p.eyes.at[1], -2.12]);
  yield* p.wait(0.3);
  told.doorway = [screen(), hint()];
  const hidden = p.eyes.at[2];
  yield* p.wait(0.5, ['aim']);
  told.leans = p.eyes.at[2] - hidden;
  for (const name of ['Training gun 1', 'Training gun 2']) yield* putDown(p, name);
  yield* p.wait(0.6);
  told.leansBack = Math.abs(p.eyes.at[2] - hidden) < 0.02;
  told.gunsDown = screen();

  // Boards in the way, until a strike.
  for (const [x, z] of [[12.6, -1.2], [9, -1.2], [3.4, -2.2], [0.62, -3.75]] as const) yield* p.walk(x, z);
  told.boards = (yield* against(p, 0.62, -5.35))[1] > -4.6;
  yield* p.look(() => [0.62, 1.15, -4.7]);
  yield* p.tap('weapon3');
  yield* p.wait(0.9);
  told.knife = p.screen('weapon.title');
  yield* p.tap('strike');
  yield* p.wait(1.2);
  yield* p.walk(0.62, -5.35);

  // The dummy rocks when it is struck.
  const dummy = p.named('Dummy');
  yield* p.look(() => [0.6, 1.2, -6.4]);
  yield* p.tap('strike');
  let rocks = 0;
  for (let i = 0; i < 0.6 * RATE; i += 1) {
    rocks = Math.max(rocks, p.tilt(dummy));
    yield {};
  }
  told.dummyRocks = rocks > 4;
  yield* p.tap('weapon1');
  yield* p.wait(0.8);
  yield* reload(30);
  const spare = p.screen('weapon.spare');
  yield* p.walk(2.4, -6.2);
  yield* p.walk(4.6, -7.4);
  told.ammunition = [spare !== '/ 120', p.screen('weapon.spare')];

  // The yard, from behind the barrier first: the aim comes up over it, and goes down again.
  yield* p.walk(3, -9.6);
  yield* p.walk(3, -12.6);
  yield* p.tap('crouch');
  yield* p.wait(0.4);
  yield* p.walk(3, -12.95);
  yield* p.look(() => [3, 1.1, -16]);
  yield* p.wait(0.1);
  told.barrier = [screen(), hint(), p.state.stance];
  yield* p.wait(0.4, ['aim']);
  told.over = p.state.stance;
  yield* p.wait(0.4);
  told.down = p.state.stance;
  const left = new Set(['Training gun 3', 'Training gun 4', 'Training gun 5', ...[1, 2, 3, 4, 5, 6, 7].map((n) => `Pop-up ${n}`)]);
  /** Puts down what stands in sight within `far` metres. */
  const clear = function* (far: number): Doing {
    for (let more = true; more; ) {
      more = false;
      for (const name of left) {
        const at = middleOf(p, name)();
        if (p.tilt(partOf(p, name)) > 12 && name.startsWith('Pop-up')) continue;
        if (Math.hypot(at[0] - p.at[0], at[2] - p.at[2]) > far || !p.sees(at, p.parts(p.named(name)))) continue;
        yield* putDown(p, name);
        left.delete(name);
        more = true;
      }
    }
  };
  yield* p.wait(0.5, ['aim']);
  yield* clear(20);
  yield* p.wait(0.5);
  yield* p.tap('crouch');
  yield* p.wait(0.4);
  const way = [[7.4, -11.9], [9, -16.8], [9, -20.6], [8.8, -22.4], [5, -22.4], [1.4, -22.4], [0.2, -24], [1, -25.6], [3.4, -26.4], [5.2, -26.8], [3, -28.8], [-1.6, -26.6], [-5.4, -26.6], [-7.4, -25.7], [-9.3, -26.4], [-10.4, -28.4]] as const;
  for (const [x, z] of way) {
    yield* p.walk(x, z);
    yield* clear(18);
    if (p.screen('player.health') < 0.6) yield* p.wait(5);
    yield* reload();
  }
  told.yard = [[...left], screen()];

  // The depot, over the first barrier behind its gate. The marked square counts once the guards are down.
  yield* p.walk(-11.4, -34.6);
  while (p.screen('player.health') < 1) yield {};
  yield* reload(30);
  yield* p.walk(-11.4, -38.6);
  told.depot = screen();
  yield* fights(p, () => GUARDS.every((g) => isDown(p, g)));
  yield* p.wait(0.5);
  told.guardsDown = screen();
  for (const [x, z] of [[-9, -37.6], [3.8, -37.4], [3.8, -49.3], [8.9, -49.3], [11.6, -49.6], [11.6, -54.6], [12.3, -57.3]] as const) yield* p.walk(x, z);
  yield* p.wait(1);
  told.result = p.screen('result');
  yield* p.tap('again');
  yield* p.wait(1.5);
  told.again = [screen(), p.at.map((v) => Math.round(v * 10) / 10), p.screen('weapon.rounds'), p.screen('weapon.spare')];
}

describe('the shooter starter\'s course', () => {
  it('can be done the way its signs say, the same in the page and in the worker, and once more', async () => {
    const told: Record<string, Any> = {};
    const { player, harness, errors } = await played((p) => course(p, told));
    const digests = [...harness.digests];
    // A sound no field of an object or a script names is not in the build: it would be asked for and never heard.
    const missing = [...new Set(harness.sounds)].filter((id) => game.config.snapshot.audioDurations[id] === undefined);
    await harness.dispose();
    expect(errors).toEqual([]);
    expect(missing).toEqual([]);
    const { result, leans, ...rest } = told;
    expect(rest).toEqual({
      start: '1  The range, 5 left',
      range: '2  Low and lower',
      upright: true, crouched: true, up: 'stand',
      doorway: ['3  The doorway, 2 left', '◀ round it'],
      leansBack: true,
      gunsDown: '3  The doorway, All down',
      boards: true, knife: 'Knife', dummyRocks: true,
      ammunition: [true, '/ 120'],
      barrier: ['5  The yard, 10 left', '▲ over it', 'crouch'], over: 'stand', down: 'crouch',
      yard: [[], '6  The depot, 4 left'], depot: '6  The depot, 4 left', guardsDown: '6  The depot, All down',
      again: ['1  The range, 5 left', [-9, 0.9, 2.6], '30', '/ 120'],
    });
    expect(leans).toBeCloseTo(0.5, 1);
    expect(result.time).toMatch(/^\d:\d\d\.\d$/);
    // Aimed, one round at a time until the guards: few are wasted on what cannot be hit.
    expect(parseInt(result.hits)).toBeGreaterThan(60);

    // What was pressed, played by the simulation in its worker.
    const worker = await startHarness('worker', { ...game.config, digestSteps: true, replay: player.frames });
    let now = 10;
    while (worker.digests.length < digests.length) await worker.tick((now += 1 / RATE));
    const d = worker.rt.getDiagnostics();
    const same = worker.digests.slice(0, digests.length);
    await worker.dispose();
    expect(d.ok ? d.diagnostics.errors : [d]).toEqual([]);
    expect(same.findIndex((x, i) => x !== digests[i])).toBe(-1);
  }, 400_000);

  it('lets the player through the boards once they are broken: their halves fly through the opening ahead', async () => {
    // Struck from straight ahead and from both sides; the training guns down the corridor see the player here.
    for (const x of [0.62, 0.38, 0.86]) {
      let before: readonly string[] | null = null;
      const { harness, errors } = await played(function* (p) {
        yield* p.tap('weapon3');
        yield* p.wait(1.2);
        yield* p.look(() => [x, 1.15, -4.71]);
        yield* p.tap('strike');
        yield* p.wait(1.2);
        before = p.port.overlap({ type: 'box', hx: 1, hy: 1, hz: 0.5 }, { x: 0.6, y: 1.05, z: -4.2 }, undefined, { accept: (id: string) => id.startsWith('spawn-') });
        yield* p.walk(0.62, -5.6, { seconds: 1.5 });
      }, 10 * RATE, [x, 0.91, -3.5], 1000);
      await harness.dispose();
      expect(errors).toEqual([]);
      expect(before).toEqual([]);
    }
  }, 200_000);

  it('puts whoever is shot down back on its feet where that part began, unhurt', async () => {
    const told: Record<string, unknown> = {};
    const { harness, errors } = await played(function* (p) {
      yield* p.wait(0.5);
      // Past the start of that part, into the doorway and before both guns.
      yield* p.walk(13.2, 1.5);
      yield* p.walk(12.9, -1.2);
      yield* p.walk(11.4, -1.2);
      p.felt.length = 0;
      for (let i = 0; i < 20 * RATE && p.screen('player.health') > 0; i += 1) yield {};
      told.down = p.screen('player.health');
      told.felt = p.felt.some((what) => what.startsWith('shakes'));
      yield* p.wait(0.7, ['aim', 'fire']);
      told.dark = p.screen('player.dark');
      told.rounds = p.screen('weapon.rounds');
      yield* p.wait(1.3);
      told.back = [p.at.map((v) => Math.round(v * 10) / 10), p.screen('player.health'), p.screen('player.dark'), p.state.stance];
    }, 40 * RATE, [13.2, 0.91, 3.6]);
    await harness.dispose();
    expect(errors).toEqual([]);
    expect(told).toEqual({ down: 0, felt: true, dark: 1, rounds: '30', back: [[13.2, 0.9, 3.4], 1, 0, 'stand'] });
  }, 200_000);

  it('has a gamepad feel the weapon in hand: where its trigger gives way, that it fires, and that it is empty', async () => {
    const told: Record<string, unknown> = {};
    const { harness, errors } = await played(function* (p) {
      /** What is in hand, and what the gamepad was told since the last look (the same again and again: once). */
      const now = (): unknown[] => [p.screen('weapon.title'), ...new Set(p.felt.splice(0))];
      yield* p.wait(1);
      told.out = now();
      yield* p.wait(0.5, ['fire']);
      told.fires = now();
      yield* p.wait(0.5);
      told.stops = now();
      yield* p.wait(3, ['fire']);
      yield* p.wait(0.1);
      told.empty = [p.screen('weapon.rounds'), now().at(-1)];
      yield* p.tap('previousWeapon');
      yield* p.wait(1);
      told.before = now();
      yield* p.tap('previousWeapon');
      yield* p.wait(1);
      told.beforeThat = now();
      yield* p.tap('fire');
      yield* p.wait(0.3);
      told.once = now();
    }, 12 * RATE);
    await harness.dispose();
    expect(errors).toEqual([]);
    expect(told).toEqual({
      out: ['Rifle', 'right trigger: click 0.5'],
      fires: ['Rifle', 'shakes 0.45', 'right trigger: vibration 0.5'],
      stops: ['Rifle', 'right trigger: click 0.5'],
      empty: ['0', 'right trigger: free'],
      before: ['Knife', 'right trigger: free'],
      beforeThat: ['Pistol', 'right trigger: click 0.8'],
      once: ['Pistol', 'shakes 0.7'],
    });
  }, 60_000);

  it('has a body that stands, leans and holds the weapon that is out as the player does', async () => {
    const told: Record<string, unknown> = {};
    const { harness, errors } = await played(function* (p) {
      /** Where the weapon on the body is from the middle of it: to the right, and up. */
      const held = (): readonly [number, number] => {
        const [x, y] = p.where(p.named('Rifle on the body'));
        return [x - p.at[0], y - p.at[1]];
      };
      yield* p.wait(1);
      told.stands = p.body;
      yield* p.wait(0.5, ['aim']);
      told.aims = p.body;
      const upright = held();
      for (let i = 0; i < 0.6 * RATE; i += 1) yield { held: ['aim'], lean: 1 };
      told.leansOut = held()[0] - upright[0] > 0.12;
      for (let i = 0; i < 0.8 * RATE; i += 1) yield { held: ['aim'], lean: -1 };
      told.leansOver = held()[0] - upright[0] < -0.12;
      yield* p.wait(0.8);
      yield* p.tap('fire');
      yield* p.wait(0.2);
      told.fires = p.body;
      yield* p.wait(1.2);
      yield* p.tap('reload');
      yield* p.wait(0.4);
      told.reloads = p.body;
      yield* p.wait(2.5);
      const up = held();
      yield* p.tap('crouch');
      yield* p.wait(0.6);
      told.crouches = [...p.body, held()[1] - up[1] < -0.25];
      yield* p.tap('prone');
      yield* p.wait(1);
      told.lies = [...p.body, held()[1] - up[1] < -0.7];
      yield* p.tap('reload');
      yield* p.wait(0.4);
      told.reloadsLying = p.body;
      yield* p.tap('crouch');
      yield* p.wait(0.6);
      yield* p.tap('crouch');
      yield* p.tap('weapon2');
      yield* p.wait(1.2, ['aim']);
      told.pistol = p.body;
      yield* p.tap('weapon3');
      yield* p.wait(1);
      told.knife = p.body;
      yield* p.tap('strike');
      yield* p.wait(0.15);
      told.strikes = p.body;
    }, 30 * RATE);
    await harness.dispose();
    expect(errors).toEqual([]);
    expect(told).toEqual({
      stands: ['On foot', 'Carry', 'Rifle'], aims: ['On foot', 'Aim', 'Rifle'], leansOut: true, leansOver: true, fires: ['On foot', 'Aim', 'Rifle'], reloads: ['On foot', 'Reload', 'Rifle'],
      crouches: ['Crouched', 'Carry', 'Rifle', true], lies: ['Lying down', 'As the body lies', 'Rifle', true], reloadsLying: ['Lying down', 'As the body lies', 'Rifle'],
      pistol: ['On foot', 'Short weapon, aimed', 'Pistol'], knife: ['On foot', 'Short weapon', 'Knife'], strikes: ['On foot', 'Stab', 'Knife'],
    });
  }, 200_000);
});
