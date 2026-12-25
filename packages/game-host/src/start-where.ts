/**
 * Where a test or debug start begins (Play from a scene, Play from here,
 * `tl_play_start`): its scenes are asked for, then the character is sent to
 * the spawn or the place, where it arrives once its scene is in.
 */
import type { Runtime } from '@thirdlight/runtime';
import type { GameStartOptions, GameStartOutcome } from './host-types';

export function startWhere(rt: Runtime, start: GameStartOptions): GameStartOutcome {
  const { scenes = [], spawnId, place } = start;
  const applied: string[] = [];
  const loaded = new Set(rt.sceneSet?.().batches.map((b) => b.sceneId) ?? []);
  for (const id of scenes) {
    if (loaded.has(id)) continue;
    const r = rt.requestScene?.('load', id);
    if (r === undefined || !r.ok) return { ok: false, reason: r === undefined ? 'this game has no scenes to load' : r.error.message };
  }
  if (spawnId !== undefined || place !== undefined) {
    // The chosen scene is the last asked for; a place without a scene is in the start scenes, which are in already.
    const sceneId = scenes.at(-1) ?? [...loaded][0];
    const r = sceneId === undefined ? undefined : rt.requestArrival?.(sceneId, { ...(spawnId !== undefined ? { spawnId } : {}), ...(place !== undefined ? { place } : {}) });
    if (r === undefined || !r.ok) return { ok: false, reason: r === undefined ? 'this game cannot place the character' : r.error.message };
    applied.push(place !== undefined ? `place ${place.position.join(', ')}` : `spawn ${spawnId}`);
  }
  if (scenes.length > 0) applied.push(`scenes ${scenes.join(', ')}`);
  return { ok: true, applied };
}
