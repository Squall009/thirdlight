/**
 * The climbing starter's yard, made as a user makes the project and played
 * from its start to its end by a script: every station can be done with what
 * a player presses, the same in the page and in the simulation worker, and
 * the character's animator, one state that matches it all, shows each move
 * with the clips made for it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { behaviorModule, play, transformOf, type Any, type Mode, type Played } from './kit';
import { COURSE_LEGS, COURSE_SCRIPT } from './course';
import { madeGame, type Game } from '../shooter/kit';

/** Longer than the way takes (s): a leg that is not done shows as the one it stopped at. */
const LONGEST = 80;

let game: Game;
let player = '';
/** The game with somebody in it who plays. */
let yard: Any;

beforeAll(async () => {
  game = await madeGame('starter-climb');
  const { snapshot, behaviors } = game.config;
  player = game.objects.find((e) => e.components.controller !== undefined)!.id;
  const entities = [...game.objects, { id: 'driver-0001', components: { transform: transformOf([0, 0, 0]), behavior: { behaviorId: 'drive', values: {} } } }];
  yard = { ...game.config, snapshot: { ...snapshot, scene: { ...snapshot.scene, entities } }, behaviors: [...behaviors, behaviorModule('drive', COURSE_SCRIPT)] };
}, 120_000);
afterAll(() => game?.dispose());

/** The clips each move has: it goes by the one it is in when the others have faded. */
const MADE: Readonly<Record<string, readonly string[]>> = {
  vault: ['Vault'],
  jumpUp: ['Jump up'],
  hang: ['Hang', 'Settle', 'Shimmy right'],
  corner: ['Corner right'],
  climbUp: ['Pull up'],
  wall: ['Wall up'],
  leap: ['Leap left', 'Leap up'],
};

describe('the climbing starter\'s yard', () => {
  it('can be played from its start to its end, the same in the page and in the worker, each move shown by the clips made for it', async () => {
    const shown: Record<string, Set<string>> = {};
    const through = (mode: Mode): Promise<Played> =>
      play(mode, yard, () => ({}), LONGEST * 120, { ...yard, storage: true }, player, undefined, (rt) => {
        const move = rt.controllers.characterState(player).parkour?.move;
        const clip = rt.animators.poseOf(player).clips.find((c: Any) => c.weight > 0.9)?.clip;
        if (move !== undefined && clip !== undefined) (shown[move] ??= new Set()).add(clip);
      });
    const [page, worker] = await Promise.all([through('single'), through('worker')]);
    for (const { errors, saved } of [page, worker]) {
      expect(errors).toEqual([]);
      expect(saved['leg']).toBe('the end');
      expect(saved['done']).toEqual(COURSE_LEGS);
    }
    expect(worker.digests).toEqual(page.digests);
    for (const [move, clips] of Object.entries(MADE)) expect([...(shown[move] ?? [])], move).toEqual(expect.arrayContaining([...clips]));
  }, 120_000);
});
