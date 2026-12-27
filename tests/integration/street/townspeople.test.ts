/**
 * The Townspeople pack in a project of one's own, set up the way its guide
 * (`docs/manual/guides/townspeople.md`) says: two who go home at noon, though
 * their house is solid and has no room behind its door, and dance in the
 * afternoon, which is nothing the pack knows; somebody who keeps a counter
 * and somebody who shops there; a sign that a script of the project shows by
 * the hour; and a bench nobody gets to, which the Console tells of.
 */
import { readFileSync } from 'node:fs';

import { expect, it } from 'vitest';

import { mustCommand } from '../../support/commands';
import { publishScript, type ContentRoute } from '../../support/publish-script';
import { madeGame, type Any, type Game } from '../shooter/kit';
import { Player, type Doing } from '../shooter/player';
import { AT_IT, RATE, apart, named, plays, stateOf, watched, without } from './street';

const SCENE = 'scene-main';
/** An hour of this day in seconds, and the hour it begins. */
const HOUR = 8;
const BEGINS = 11.5;

/** A sign that hangs out from noon to one. */
const SIGN = `
import type { BehaviorContext } from '@thirdlight/runtime';

import { hourOf } from '@lib/town';

export default {
  step(_: unknown, ctx: BehaviorContext): void {
    const hour = hourOf(ctx);
    ctx.entity(ctx.entityId)?.set('object', { visible: hour !== null && hour >= 12 && hour < 13 });
  },
};
`;

async function town(be: ContentRoute): Promise<void> {
  const run = (op: string, args: Any): Promise<Any> => mustCommand(be, op, args, { clientId: null });
  const added = await fetch(`${be.origin}/api/v1/projects/${be.projectId}/packs/townspeople`, { method: 'POST', headers: { authorization: `Bearer ${be.token}`, 'content-type': 'application/json' }, body: '{}' });
  expect(added.status, await added.clone().text()).toBe(200);

  const box = async (name: string, at: readonly number[], size: readonly number[]): Promise<string> => {
    const [hx, hy, hz] = size.map((v) => v / 2);
    return (await run('createEntity', { sceneId: SCENE, kind: 'box', name, box: { size }, transform: { position: at }, components: { collider: { shape: { type: 'box', hx, hy, hz } } } })).change.entity.id;
  };
  /** A copy of a prefab of the pack; `yaw`: the way it faces, from +Z to its left. */
  const put = async (prefabId: string, name: string, [x, y, z]: readonly [number, number, number], yaw: number, values: Any = {}): Promise<string> => {
    const half = (yaw * Math.PI) / 360;
    return (await run('instantiatePrefab', {
      prefabId, name, sceneId: SCENE, transform: { position: [x, y, z], rotation: [0, Math.sin(half), 0, Math.cos(half)] },
      ...(Object.keys(values).length > 0 ? { overrides: Object.entries(values).map(([key, value]) => ({ key, value })) } : {}),
    })).change.rootId;
  };

  await box('Floor', [0, -0.5, 0], [40, 1, 40]);
  await put('town-day', 'Day', [0, 0, 0], 0, { begins: BEGINS, minutes: (24 * HOUR) / 60 });
  await box('House', [6, 1.5, -4], [4, 3, 4]);
  const door = await put('town-door', 'Door', [6, 0, -2], 0);
  await put('town-bench', 'Bench in the wall', [6, 0, -4], 0);
  await put('town-meeting', 'Corner', [4, 0, 3], 0, { people: 2 });
  await put('town-meeting', 'Dance floor', [-1, 0, 3], 0, { what: 'dances', people: 2, gap: 2 });
  await box('Counter', [-6, 0.5, -2], [1.6, 1, 0.6]);
  const behind = await put('town-meeting', 'Behind the counter', [-6, 0, -2.9], 0, { what: 'works', people: 1, circle: false });
  await put('town-meeting', 'Before the counter', [-6, 0, -1.7], 0, { what: 'shops', people: 2, circle: false, gap: 0.9, before: 0.45, toward: true, needs: behind });

  // Something new to do: a state of the animator with the way out of it, and the word in somebody's day.
  const pack = JSON.parse(readFileSync('packs/townspeople/pack.json', 'utf8')) as { commands: Any[] };
  const { controller } = pack.commands.find((c) => c.op === 'setAnimator').args;
  await run('setAnimator', {
    controller: {
      ...controller,
      states: [...controller.states, { ...controller.states.find((s: Any) => s.name === 'Waits'), id: 'dances', name: 'Dances', position: [80, 900] }],
      transitions: [...controller.transitions, { from: 'dances', to: 'move', duration: 0.15, conditions: [{ parameter: 'speed', op: 'greater', value: 0.12 }] }],
    },
  });
  for (const x of [3, 5]) await put('town-person', 'Neighbour', [x, 0.91, 3], 0, { home: door, day: '8 talks, 12 home, 13 dances', punctual: 0 });
  await put('town-person', 'Keeper', [-6, 0.91, -4], 0, { home: door, work: behind, day: '7 work, 19 home' });
  await put('town-person', 'Customer', [-3, 0.91, 0], 0, { home: door, day: '7 shops, 19 home' });

  await publishScript(be, 'sign', SIGN, await box('Sign', [0, 3, -8], [1, 0.4, 0.1]));
}

/** From half past eleven to a while after one; what is seen goes into `told`. */
function* noon(p: Player, game: Game, told: Record<string, Any>): Doing {
  const [neighbours, dance, [keeper], [sign]] = [named(game, 'Neighbour').map((e) => e.id as string), p.where(p.named('Dance floor')), named(game, 'Keeper'), named(game, 'Sign')];
  const isHidden = (id: string): boolean => p.rt.hiddenEntities().has(id);
  let sold = false;
  const until = (hour: number, look: () => void = () => undefined): Doing =>
    watched(p.wait((hour - BEGINS) * HOUR - p.frames.length / RATE), () => {
      sold ||= (p.rt.animators.poseOf(keeper.id)?.layers ?? []).some((l: Any) => l.state === 'Hands over');
      look();
    });
  yield* until(11.9);
  told.before = { does: neighbours.map((id) => stateOf(p, id)), works: stateOf(p, keeper.id), sign: isHidden(sign.id) };
  yield* until(12.9);
  told.home = { gone: neighbours.map(isHidden), sign: isHidden(sign.id) };
  const seen = new Set<string>();
  yield* until(14.5, () => neighbours.forEach((id) => stateOf(p, id) === 'Dances' && apart(p.where(id), dance) < 1.6 && seen.add(id)));
  told.after = { gone: neighbours.map(isHidden), dance: seen.size, sign: isHidden(sign.id), sold };
}

it("the townspeople live in a project of one's own as the guide sets them up", async () => {
  const game = await madeGame('starter-3d', town);
  try {
    const told: Record<string, Any> = {};
    const { errors, sounds } = await plays(game, new Player(game, (p) => noon(p, game, told)), 60);
    // The bench stands in the wall of the house, and nothing else is wrong.
    expect(errors.map((e: Any) => e.message ?? e)).toEqual([1, 2].map((n) => expect.stringMatching(new RegExp(`Nobody gets to spot ${n} of .+ \\(sits\\)`))));
    expect(without(game, sounds)).toEqual([]);

    expect(told.before).toEqual({ does: expect.any(Array), works: 'Works', sign: true });
    for (const state of told.before.does) expect(AT_IT).toContain(state);
    // They are gone at the door of a house that has no room behind it, and come out there again an hour later.
    expect(told.home).toEqual({ gone: [true, true], sign: false });
    expect(told.after).toEqual({ gone: [false, false], dance: 2, sign: true, sold: true });
  } finally {
    game.dispose();
  }
}, 120_000);
