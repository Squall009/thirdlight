/**
 * The Guards pack in a project of one's own, set up the way its guide
 * (`docs/manual/guides/guards.md`) says: the 3D starter, whose player gets
 * Health, the movements of somebody with a rifle and the gun; two guards, a
 * gate that opens when they are beaten, and an ally. The player points with
 * the mouse at what they see.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { mustCommand } from '../../support/commands';
import type { ContentRoute } from '../../support/publish-script';
import { startHarness } from '../m22-worker/harness';
import { madeGame, type Any, type Game } from './kit';
import { Player, type Doing, type Vec3 } from './player';

const SCENE = 'scene-main';
const RATE = 120;
const GUARDS = ['Guard A', 'Guard B'] as const;

async function place(be: ContentRoute): Promise<void> {
  const run = (op: string, args: Any): Promise<Any> => mustCommand(be, op, args, { clientId: null });
  const added = await fetch(`${be.origin}/api/v1/projects/${be.projectId}/packs/guards`, { method: 'POST', headers: { authorization: `Bearer ${be.token}`, 'content-type': 'application/json' }, body: '{}' });
  expect(added.status, await added.clone().text()).toBe(200);

  const box = async (name: string, at: Vec3, size: Vec3, more: Any = {}): Promise<void> => {
    const [hx, hy, hz] = size.map((v) => v / 2);
    await run('createEntity', { sceneId: SCENE, kind: 'box', name, box: { size }, transform: { position: at }, components: { collider: { shape: { type: 'box', hx, hy, hz } }, ...more } });
  };
  const put = (prefabId: string, name: string, position: Vec3): Promise<Any> => run('instantiatePrefab', { prefabId, name, sceneId: SCENE, transform: { position } });

  await box('Floor', [0, -0.5, 0], [60, 1, 60]);
  for (const [i, [x, z, w]] of ([[-4, -8, 2], [4, -9, 2], [0, -12, 2.4], [-7, -14, 2], [7, -14, 2]] as const).entries()) await box(`Crate ${i + 1}`, [x, 0.61, z], [w, 1.22, 0.9]);
  await box('Gate', [0, 1, -24], [3, 2, 0.4], { mover: { waypoints: [[0, 3, 0]], speed: 3, mode: 'once', startOn: 'guards-down' } });

  const player = 'model-000001';
  await run('setComponent', { entityId: player, component: 'health', value: { max: 100 } });
  await run('setComponent', { entityId: player, component: 'animator', value: { controller: 'guard-figure' } });
  await put('guard-gun', 'Gun', [1, 0.9, 1]);
  await put('guard', GUARDS[0], [0, 0.91, -17]);
  await put('guard', GUARDS[1], [6, 0.91, -20]);
  await put('guard-ally', 'Ally', [2, 0.91, 2]);
}

let game: Game;
beforeAll(async () => {
  game = await madeGame('starter-3d', place);
}, 120_000);
afterAll(() => game?.dispose());

/** Plays it. `edit`: changes some of them first (their components, by name), `each`: called after every step. */
async function plays(plan: (p: Player) => Doing, o: { edit?: (its: (name: string) => Any) => void; each?: (p: Player) => void } = {}): Promise<{ words: string[]; said: Any[] }> {
  const player = new Player(game, plan);
  const snapshot = structuredClone(game.config.snapshot);
  o.edit?.((name) => snapshot.scene.entities.find((e: Any) => e.id === player.named(name)).components);
  const harness = await startHarness('single', { ...game.config, snapshot, digestSteps: false, wrapPhysics: (port) => (player.port = port), input: player });
  const words: string[] = [];
  try {
    for (let now = 10; !player.done; ) {
      if (player.frames.length > 90 * RATE) throw new Error('no end to it');
      await harness.tick((now += 1 / RATE));
      player.rt = harness.rt;
      if (player.failed !== null) throw player.failed;
      const word = `${player.screen('guards.who')}: ${player.screen('guards.word')}`;
      if ((player.screen('guards.word') ?? '') !== '' && word !== words.at(-1)) words.push(word);
      o.each?.(player);
    }
    const d = harness.rt.getDiagnostics();
    return { words, said: d.ok ? d.diagnostics.errors.map((e: Any) => e.message ?? e) : [d] };
  } finally {
    await harness.dispose();
  }
}

/** How somebody stands, and what their hands do. */
const shows = (p: Player, name: string): readonly [stands: string, hands: string] => {
  const pose = p.rt.animatorPoses().get(p.named(name));
  return [pose.state, pose.layers[0].state];
};
const isDown = (p: Player, name: string): boolean => shows(p, name)[0] === 'Shut down';
const boneOf = (p: Player, name: string, bone: string): Vec3 => {
  const at = [0, 0, 0];
  if (p.rt.sockets.nodeWorld(p.named(name), bone, at, [0, 0, 0, 1]) !== true) throw new Error(`${name} shows no ${bone}`);
  return at as never;
};
const apart = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const healthOf = (p: Player, name: string): number => p.rt.healthsView()[p.named(name)].current;

/** Waits until something is so. */
function* until(p: Player, so: () => boolean, seconds: number, what: string): Doing {
  for (let i = 0; !so(); i += 1) {
    if (i > seconds * RATE) throw new Error(`${what}: not after ${seconds} s`);
    yield {};
  }
}
/** The mouse on the nearest guard in sight, and the trigger. */
function* fights(p: Player, seconds: number): Doing {
  for (let i = 0; !GUARDS.every((g) => isDown(p, g)); i += 1) {
    if (i > seconds * RATE) throw new Error(`a guard stands after ${seconds} s`);
    const [aim] = GUARDS.filter((g) => !isDown(p, g)).map((g) => boneOf(p, g, 'chest')).filter((at) => p.sees(at, GUARDS.flatMap((g) => p.parts(p.named(g))))).sort((a, b) => apart(a, p.at) - apart(b, p.at));
    yield { pointer: p.onto(aim ?? [0, 1, -10]), held: aim === undefined ? [] : ['fire'] };
  }
}

/** They take no part. */
const sleep = (its: (name: string) => Any, ...names: readonly string[]): void => names.forEach((name) => (its(name).behavior.values.wakes = 'never'));

describe("the Guards pack in a project of one's own", () => {
  it("puts the gun into the hands of the starter's own character, and the guards it beats open the gate", async () => {
    const told: Any = {};
    const { words, said } = await plays(function* (p) {
      yield* p.wait(1);
      // At rest its arms hang out, more than a metre from hand to hand: the movements of the pack hold the rifle.
      told.holds = [apart(boneOf(p, 'Player', 'hand_R'), p.where(p.named('Gun'))) < 0.2, apart(boneOf(p, 'Player', 'hand_R'), boneOf(p, 'Player', 'hand_L')) < 0.5];
      told.screen = [p.rt.uiView().shown.map((d: Any) => d.doc), p.screen('gun.rounds'), p.screen('gun.health')];
      told.shut = p.where(p.named('Gate'))[1];
      yield* fights(p, 30);
      told.rounds = Number(p.screen('gun.rounds'));
      yield* p.wait(2);
      told.open = p.where(p.named('Gate'))[1];
    }, { edit: (its) => sleep(its, 'Ally') });
    expect(said).toEqual([]);
    expect(told).toEqual({ holds: [true, true], screen: [['guard-gun', 'guards'], '30', 1], shut: 1, open: 4, rounds: expect.any(Number) });
    expect(told.rounds).toBeLessThan(28);
    expect(words).toContainEqual(expect.stringMatching(/^Guard [AB]: Contact!$/));
  }, 60_000);

  it('takes a player who was shot down back to where they began, with all of their health and a full magazine', async () => {
    const told: Any = {};
    let dark = 0;
    const { said } = await plays(function* (p) {
      yield* p.wait(0.5);
      told.start = p.at.map(Math.round);
      yield* p.walk(-3, -3);
      // A few rounds, so that it is seen that there is another magazine.
      yield* p.wait(0.3, ['fire']);
      yield* until(p, () => healthOf(p, 'Player') === 0, 30, 'shot down');
      yield* p.wait(1.2);
      told.down = [shows(p, 'Player'), p.at.map(Math.round), Number(p.screen('gun.rounds')) < 30];
      yield* p.wait(1);
      told.again = [shows(p, 'Player'), p.at.map(Math.round), healthOf(p, 'Player'), p.screen('gun.rounds')];
      yield* p.wait(1.5);
      told.stands = [...shows(p, 'Player'), p.screen('gun.dark')];
    }, {
      edit: (its) => (sleep(its, 'Ally'), (its('Player').health.max = 20)),
      each: (p) => (dark = Math.max(dark, p.screen('gun.dark') ?? 0)),
    });
    expect(said).toEqual([]);
    expect(told).toEqual({
      start: [0, 1, 0],
      down: [['Shut down', 'As the body falls'], [-3, 1, -3], true],
      again: [['Starts up', 'As it starts up'], [0, 1, 0], 20, '30'],
      stands: ['Ahead and back', 'Carry', 0],
    });
    expect(dark).toBe(1);
  }, 60_000);

  it('an ally goes where the player goes', async () => {
    const near: number[] = [];
    const { said } = await plays(function* (p) {
      yield* p.wait(0.5);
      for (const [x, z] of [[-8, 8], [8, 6]] as const) {
        yield* p.walk(x, z);
        yield* p.wait(1.5);
        near.push(apart(p.at, p.where(p.named('Ally'))));
      }
    }, { edit: (its) => sleep(its, ...GUARDS) });
    expect(said).toEqual([]);
    for (const far of near) expect(far).toBeLessThan(4.5);
  }, 60_000);

  it('an ally fights beside the player, and gets up again after a while when it was beaten', async () => {
    const told: Any = {};
    const { words, said } = await plays(function* (p) {
      yield* until(p, () => isDown(p, 'Ally'), 40, 'the ally is down');
      yield* p.wait(1.5);
      told.down = shows(p, 'Ally');
      yield* until(p, () => !isDown(p, 'Ally'), 4, 'the ally gets up');
      told.up = [shows(p, 'Ally'), healthOf(p, 'Ally')];
      yield* until(p, () => GUARDS.some((g) => healthOf(p, g) < 100), 30, 'a guard is hit');
    }, { edit: (its) => ((its('Player').health.max = 1000), (its('Ally').health.max = 60), (its('Ally').behavior.values.up_again = 3)) });
    expect(said).toEqual([]);
    expect(told).toEqual({ down: ['Shut down', 'As the body falls'], up: [['Starts up', 'As it starts up'], 60] });
    expect(words).toContain('Ally: Contact!');
  }, 60_000);

  it('says in the Console what keeps a first try from working', async () => {
    const tries = async (edit: (its: (name: string) => Any) => void): Promise<Any[]> =>
      (await plays((p) => p.wait(0.5), { edit: (its) => (sleep(its, 'Ally'), edit(its)) })).said;
    expect(await tries((its) => delete its('Player').health)).toEqual([expect.stringContaining('the guards cannot hurt "Player": give it a Health component')]);
    // What "+ Add component" gives.
    expect(await tries((its) => (its('Player').health.max = 3))).toEqual([expect.stringMatching(/one bullet of the guards puts "Player" down: .+ Maximum of 3/)]);
    expect(await tries((its) => (its('Gun').behavior.values.bone = 'paw'))).toEqual([expect.stringContaining('the model of "Player" has no bone "paw"')]);
  }, 60_000);
});
