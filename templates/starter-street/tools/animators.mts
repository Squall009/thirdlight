/**
 * The animators of the street: the player's, the passers-by's, and one for
 * each animal. Whoever goes somewhere or is thrown off balance is matched, the
 * player always; who stands about plays a clip of what they do there. That is
 * how a street full of people stays cheap: a matched one costs about five
 * times as much.
 */
import { STANDING } from './street.mts';
import { matched, type Clips, type MatchedClips } from '../../starter-motion/tools/matched.mts';
import type { Command } from '../../starter-motion/tools/pieces.mts';

type Json = Record<string, unknown>;

/** A state that plays one clip, or one that goes over from clip to clip with the speed (m/s). */
const single = (clips: Clips, name: string): Json => ({ kind: 'clip', clip: clips.get(name)! });
const bySpeed = (clips: Clips, steps: readonly (readonly [speed: number, clip: string])[]): Json => ({ kind: 'blend1d', parameter: 'speed', children: steps.map(([threshold, name]) => ({ threshold, clip: clips.get(name)! })) });
const state = (id: string, name: string, motion: Json, position: readonly [number, number], more: Json = {}): Json => ({ id, name, motion, speed: 1, loop: true, position, ...more });
const go = (from: string, to: string, duration: number, conditions: readonly Json[], more: Json = {}): Json => ({ from, to, duration, conditions, ...more });
const is = (parameter: string, op: string, value?: number): Json => ({ parameter, op, ...(value !== undefined ? { value } : {}) });
const animator = (controller: Json): Command => ({ op: 'setAnimator', args: { controller: { events: [], ...controller } } });

const SPEED: Json = { name: 'speed', type: 'float', default: 0 };
/** Of a layer that leaves the body to the one under it. */
const nothing = (id: string, name: string, position: readonly [number, number]): Json => state(id, name, { kind: 'empty' }, position);

/** Everything on foot and in the air, and a shove of the `upper` body over it. */
export const playerAnimator = (clips: MatchedClips, street: Clips, upper: readonly string[]): Command =>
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
      states: [nothing('none', 'Nothing', [320, 60]), state('shove', 'Shove', single(street, 'Shove'), [560, 60], { loop: false })],
      transitions: [go('none', 'shove', 0.06, [is('shove', 'trigger')]), go('shove', 'none', 0.15, [], { exitTime: 0.85 })],
      entry: 'none',
    }],
  });

/** s: how long who was touched stays on their feet, so that they are back at their place, and at rest there, before they stand about again. */
const BACK_AGAIN = 5;

/**
 * Who is out in the street. They are matched while they go somewhere and when
 * they are bumped into, and else stand about as `stands` says. `cross` are
 * those who say what they think of a bump once they have caught themselves,
 * with the `upper` body, over legs that stand where they came to stand.
 */
export function passerByAnimator(clips: MatchedClips, street: Clips, upper: readonly string[]): Command {
  const about = { talks: street.get('Talk')!, listens: street.get('Listen')!, waits: street.get('Wait')!, stands: clips.own.get('Idle')! };
  return animator({
    controllerId: 'passer-by',
    name: 'Passer-by',
    parameters: [SPEED, { name: 'bumped', type: 'trigger' }, { name: 'stands', type: 'int', default: 0 }, { name: 'cross', type: 'bool', default: false }],
    states: [
      // First, so that each begins somewhere else in it.
      state('about', 'Stands about', { kind: 'blend1d', parameter: 'stands', children: Object.entries(about).map(([does, clip]) => ({ threshold: STANDING[does as keyof typeof STANDING], clip })) }, [80, 200]),
      matched(clips, { id: 'move', name: 'On foot', position: [400, 200] }),
    ],
    transitions: [
      go('*', 'move', 0.08, [is('bumped', 'trigger')]),
      go('about', 'move', 0, [is('stands', 'equals', 0)]),
      go('about', 'move', 0.15, [is('speed', 'greater', 0.12)]),
      go('move', 'about', 0.6, [is('stands', 'greater', 0), is('speed', 'less', 0.06)], { exitTime: BACK_AGAIN }),
    ],
    entry: 'about',
    layers: [{
      name: 'Complaint',
      mask: upper,
      weight: 1,
      states: [nothing('quiet', 'Nothing', [80, 60]), nothing('bumped', 'Bumped', [320, 60]), state('complains', 'Complains', single(street, 'Complain'), [560, 60], { loop: false })],
      transitions: [
        go('quiet', 'bumped', 0, [is('bumped', 'trigger')]),
        // After so many seconds, if they stand by then.
        go('bumped', 'complains', 0.25, [is('cross', 'true'), is('speed', 'less', 0.06)], { exitTime: 0.9 }),
        go('bumped', 'quiet', 0, [], { exitTime: 1.6 }),
        go('complains', 'quiet', 0.25, [], { exitTime: 0.92 }),
        go('complains', 'quiet', 0.15, [is('speed', 'greater', 0.5)]),
      ],
      entry: 'quiet',
    }],
  });
}

/** An animal stands about or goes: `gait` carries it at `speed` m/s, and is played faster or slower with it. */
export const animalAnimator = (controllerId: string, name: string, clips: Clips, gait: string, speed: number): Command =>
  animator({ controllerId, name, parameters: [SPEED], states: [state('move', 'Moves', bySpeed(clips, [[0, 'Idle'], [speed, gait]]), [320, 60])], transitions: [], entry: 'move' });
