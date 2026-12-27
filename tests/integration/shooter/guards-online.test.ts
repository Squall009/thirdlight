/**
 * The Guards pack in a game played online: the guards think on the server,
 * each player's gun on that player's own machine, and all of them see the
 * same fight.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';

import { DT, Party } from '../online/kit';
import { addGuards, builtGame, type Any } from './kit';

const PLAYER = 'model-000001';

let build: Any;
let party: Party | null = null;
beforeAll(async () => {
  build = await builtGame('starter-3d', async (be) => {
    const { run, box, put } = await addGuards(be);
    // (A build without its block world's files: it stands on a box.)
    await run('deleteEntity', { entityId: 'group-000001' });
    await box('Floor', [0, -0.5, 0], [60, 1, 60]);
    await run('setComponent', { entityId: PLAYER, component: 'health', value: { max: 100 } });
    await run('setComponent', { entityId: PLAYER, component: 'animator', value: { controller: 'guard-figure' } });
    await put('guard-gun', 'Gun', [0.3, 0, 0.3], PLAYER);
    await run('createPrefab', { prefabId: 'hero', displayName: 'Hero', sourceEntityId: PLAYER });
    await run('setPlayers', { players: { max: 4, character: 'hero' } });
    await run('setOnline', { online: {} });
    await put('guard', 'Guard', [0, 0.91, -13]);
  });
}, 120_000);
afterAll(() => party?.end());

it('is one fight on every machine: the guards are the server\'s, each gun its own player\'s', async () => {
  const guard = JSON.parse(new TextDecoder().decode(build.sceneBytes)).entities.find((e: Any) => e.name === 'Guard').id as string;
  party = Party.ofBuild(build);
  const server = await party.serve();
  const [ann, bob] = [await party.player('ann'), await party.player('bob')];
  await party.gather(ann, bob);
  // Ann turns to the guard and holds the trigger; Bob looks on.
  ann.hold = { move: { v: 0, x: 0, y: 1, p: 'none' } };
  await party.run(0.25);
  ann.hold = { fire: { v: 1, p: 'pressed' } };
  await party.run(DT);
  ann.hold = { fire: { v: 1, p: 'held' } };
  const words = new Set<string>();
  await party.until('it lies on the ground everywhere', () => {
    words.add(bob.rt.uiView().model.guards?.word);
    return [server, ann, bob].every((m) => m.rt.healthsView()[guard].current === 0 && m.rt.animatorPoses().get(guard)?.state === 'Shut down');
  });
  expect([...words].join()).toMatch(/Contact!|Shots!/);
  const rounds = (m: typeof ann): number => Number(m.rt.uiView().players[0].model.gun.rounds);
  expect([rounds(ann) < 30, rounds(bob)]).toEqual([true, 30]);
  expect([server, ann, bob].flatMap((m) => [...m.errors(), ...m.problems])).toEqual([]);
}, 60_000);
