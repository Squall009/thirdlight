/**
 * The Guards pack with two players at one machine, set up the way its guide
 * says: the starter's character, with the gun under it, is also the prefab
 * the second player plays as. The second one plays with a gamepad: they have
 * no pointer, and their shots go at who is nearly ahead of them.
 */
import type { ActionFrame } from '@thirdlight/runtime';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { startHarness } from '../m22-worker/harness';
import { addGuards, madeGame, type Any, type Game } from './kit';

const PLAYER = 'model-000001';
const RATE = 120;

let game: Game;
beforeAll(async () => {
  game = await madeGame('starter-3d', async (be) => {
    const { run, box, put } = await addGuards(be);
    await box('Floor', [0, -0.5, 0], [60, 1, 60]);
    await run('setComponent', { entityId: PLAYER, component: 'health', value: { max: 100 } });
    await run('setComponent', { entityId: PLAYER, component: 'animator', value: { controller: 'guard-figure' } });
    await put('guard-gun', 'Gun', [0.3, 0, 0.3], PLAYER);
    await run('createPrefab', { prefabId: 'hero', displayName: 'Hero', sourceEntityId: PLAYER });
    await run('setPlayers', { players: { max: 2, start: 2, character: 'hero', screen: { mode: 'split' } } });
    await put('guard', 'Guard', [1.5, 0.91, -14]);
  });
}, 120_000);
afterAll(() => game?.dispose());

it('gives each of two players at one machine a gun, a health and a screen of their own', async () => {
  // The first does nothing; the second turns to the guard and holds the trigger.
  const sample = (stepIndex: number): ActionFrame => {
    const [walks, fires] = [stepIndex >= 60 && stepIndex < 90, stepIndex >= 300];
    const second = { move: { v: 0, x: 0, y: walks ? 1 : 0, p: 'none' }, fire: { v: fires ? 1 : 0, p: !fires ? 'none' : stepIndex === 300 ? 'pressed' : 'held' } };
    return { stepIndex, actions: {}, players: { 2: { actions: second } } } as unknown as ActionFrame;
  };
  const harness = await startHarness('single', { ...game.config, digestSteps: false, input: { sample, sampleMenu: () => ({ confirm: false, mute: false, confirmNeedsRelease: false }), markConfirmConsumed: () => undefined, dispose: () => undefined } });
  try {
    const rt = harness.rt as Any;
    const guard = game.objects.find((e) => e.name === 'Guard').id;
    for (let i = 1; i <= 8 * RATE && !(rt.healthsView()[guard].current <= 0); i += 1) await harness.tick(10 + i / RATE);
    expect(rt.healthsView()[guard].current).toBe(0);
    const second = rt.players.view()[1].entityId;

    // What the guards say is for both; the gun is each one's own, in their own hand.
    const [one, two] = rt.uiView().players.map((p: Any) => ({ shows: p.shown.map((d: Any) => d.doc), ...p.model.gun }));
    expect(rt.uiView().shown.map((d: Any) => d.doc)).toEqual(['guards']);
    expect([one.shows, two.shows]).toEqual([['guard-gun', 'guards'], ['guard-gun', 'guards']]);
    expect(rt.sockets.list().map((a: Any) => a.target)).toEqual(expect.arrayContaining([PLAYER, second]));
    expect(one.rounds).toBe('30');
    expect(Number(two.rounds)).toBeLessThan(30);
    for (const [its, who] of [[one, PLAYER], [two, second]]) expect(its.health).toBeCloseTo(rt.healthsView()[who].current / 100, 1);
    const d = rt.getDiagnostics();
    expect(d.ok ? d.diagnostics.errors : [d]).toEqual([]);
  } finally {
    await harness.dispose();
  }
}, 60_000);
