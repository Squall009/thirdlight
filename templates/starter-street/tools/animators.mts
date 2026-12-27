/**
 * The animators of the street: the player's, and one for each animal. The
 * people's comes with the Townspeople pack, which is put together with what
 * this file is made of.
 */
import { matched, type Clips, type MatchedClips } from '../../starter-motion/tools/matched.mts';
import type { Command } from '../../starter-motion/tools/pieces.mts';

export type Json = Record<string, unknown>;

/** A state that plays one clip, or one that goes over from clip to clip with the speed (m/s). */
export const single = (clips: Clips, name: string): Json => ({ kind: 'clip', clip: clips.get(name)! });
const bySpeed = (clips: Clips, steps: readonly (readonly [speed: number, clip: string])[]): Json => ({ kind: 'blend1d', parameter: 'speed', children: steps.map(([threshold, name]) => ({ threshold, clip: clips.get(name)! })) });
export const state = (id: string, name: string, motion: Json, position: readonly [number, number], more: Json = {}): Json => ({ id, name, motion, speed: 1, loop: true, position, ...more });
export const go = (from: string, to: string, duration: number, conditions: readonly Json[], more: Json = {}): Json => ({ from, to, duration, conditions, ...more });
export const is = (parameter: string, op: string, value?: number): Json => ({ parameter, op, ...(value !== undefined ? { value } : {}) });
export const animator = (controller: Json): Command => ({ op: 'setAnimator', args: { controller: { events: [], ...controller } } });

export const SPEED: Json = { name: 'speed', type: 'float', default: 0 };
/** Of a layer that leaves the body to the one under it. */
export const nothing = (id: string, name: string, position: readonly [number, number]): Json => state(id, name, { kind: 'empty' }, position);

/** Everything on foot and in the air, and a shove of the `upper` body over it. */
export const playerAnimator = (clips: MatchedClips, town: Clips, upper: readonly string[]): Command =>
  animator({
    controllerId: 'player',
    name: 'Player',
    parameters: [{ name: 'shove', type: 'trigger' }],
    states: [matched(clips)],
    transitions: [],
    entry: 'matched',
    layers: [{
      name: 'Arms',
      mask: upper,
      weight: 1,
      states: [nothing('none', 'Nothing', [320, 60]), state('shove', 'Shove', single(town, 'Shove'), [560, 60], { loop: false })],
      transitions: [go('none', 'shove', 0.06, [is('shove', 'trigger')]), go('shove', 'none', 0.15, [], { exitTime: 0.85 })],
      entry: 'none',
    }],
  });

/** An animal stands about or goes: `gait` carries it at `speed` m/s, and is played faster or slower with it. */
export const animalAnimator = (controllerId: string, name: string, clips: Clips, gait: string, speed: number): Command =>
  animator({ controllerId, name, parameters: [SPEED], states: [state('move', 'Moves', bySpeed(clips, [[0, 'Idle'], [speed, gait]]), [320, 60])], transitions: [], entry: 'move' });
