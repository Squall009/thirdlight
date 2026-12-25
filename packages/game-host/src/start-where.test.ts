/** Where a test or debug start begins: which scenes are asked for, and where the character is sent. */
import { describe, expect, it } from 'vitest';
import type { Runtime } from '@thirdlight/runtime';

import { startWhere } from './start-where';

/** A game with the start scene `hub` in, that knows the scenes `known`. */
function game(known: readonly string[] = ['hub', 'arena']) {
  const asked: unknown[] = [];
  const answer = (sceneId: string) => (known.includes(sceneId) ? { ok: true } : { ok: false, error: { code: 'scene_invalid', message: `unknown scene ${sceneId}` } });
  const rt = {
    sceneSet: () => ({ batches: [{ sceneId: 'hub' }] }),
    requestScene: (op: string, sceneId: string) => (asked.push([op, sceneId]), answer(sceneId)),
    requestArrival: (sceneId: string, to: unknown) => (asked.push(['arrive', sceneId, to]), answer(sceneId)),
  } as unknown as Runtime;
  return { rt, asked };
}

const PLACE = { position: [10, 2, -4], yaw: 90 } as const;

describe('where a start begins', () => {
  it('asks for the scenes that are not in, then sends the character to the chosen one', () => {
    const g = game();
    expect(startWhere(g.rt, { scenes: ['hub', 'arena'], spawnId: 'spawn-9' })).toEqual({ ok: true, applied: ['spawn spawn-9', 'scenes hub, arena'] });
    expect(g.asked).toEqual([['load', 'arena'], ['arrive', 'arena', { spawnId: 'spawn-9' }]]);
  });

  it('sends it to a place with the spawn respawns use beside it; without a scene, in the start scenes', () => {
    const g = game();
    expect(startWhere(g.rt, { scenes: ['hub', 'arena'], spawnId: 'spawn-9', place: PLACE })).toEqual({ ok: true, applied: ['place 10, 2, -4', 'scenes hub, arena'] });
    expect(startWhere(g.rt, { place: PLACE })).toEqual({ ok: true, applied: ['place 10, 2, -4'] });
    expect(g.asked).toEqual([['load', 'arena'], ['arrive', 'arena', { spawnId: 'spawn-9', place: PLACE }], ['arrive', 'hub', { place: PLACE }]]);
  });

  it('says why a scene or a character it cannot have stops the start; a start that names neither asks nothing', () => {
    const g = game();
    expect(startWhere(g.rt, { scenes: ['hub', 'cellar'], place: PLACE })).toEqual({ ok: false, reason: 'unknown scene cellar' });
    expect(startWhere({} as Runtime, { place: PLACE })).toEqual({ ok: false, reason: 'this game cannot place the character' });
    expect(startWhere(game().rt, { mode: 'battle' })).toEqual({ ok: true, applied: [] });
  });
});
