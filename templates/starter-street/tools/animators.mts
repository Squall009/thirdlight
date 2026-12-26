/** The animators of the street: the player's, the passers-by's, and one for each animal. */
import type { AnimatorClipRef } from '@thirdlight/project-model';

import { STANDING } from './street.mts';
import type { Command } from '../../starter-motion/tools/pieces.mts';

type Clips = ReadonlyMap<string, AnimatorClipRef>;
type Json = Record<string, unknown>;

/** A state that plays one clip, or one that goes over from clip to clip with the speed (m/s). */
const single = (clips: Clips, name: string): Json => ({ kind: 'clip', clip: clips.get(name)! });
const bySpeed = (clips: Clips, steps: readonly (readonly [speed: number, clip: string])[]): Json => ({ kind: 'blend1d', parameter: 'speed', children: steps.map(([threshold, name]) => ({ threshold, clip: clips.get(name)! })) });
const state = (id: string, name: string, motion: Json, position: readonly [number, number], more: Json = {}): Json => ({ id, name, motion, speed: 1, loop: true, position, ...more });
const go = (from: string, to: string, duration: number, conditions: readonly Json[], more: Json = {}): Json => ({ from, to, duration, conditions, ...more });
const is = (parameter: string, op: string, value?: number): Json => ({ parameter, op, ...(value !== undefined ? { value } : {}) });
const animator = (controller: Json): Command => ({ op: 'setAnimator', args: { controller: { events: [], ...controller } } });

const ON_FOOT = [[0, 'Idle'], [1.5, 'Walk'], [5, 'Run']] as const;
const MOVES: readonly Json[] = [{ name: 'speed', type: 'float', default: 0 }, { name: 'grounded', type: 'bool', default: true }];

/** The bones a shove is played on: the back and what hangs on it, over legs that go on. */
const UPPER_BODY = ['spine', 'chest', 'neck', 'head'];
const ARM = ['clavicle', 'upperarm', 'lowerarm', 'hand'];

/** On foot, in the air, and a shove of the upper body over either. */
export const playerAnimator = (own: Clips, street: Clips, bones: readonly string[]): Command =>
  animator({
    controllerId: 'player',
    name: 'Player',
    parameters: [...MOVES, { name: 'shove', type: 'trigger' }],
    states: [state('ground', 'On foot', bySpeed(own, ON_FOOT), [320, 60]), state('air', 'In the air', single(own, 'Airborne'), [560, 60])],
    transitions: [go('ground', 'air', 0.15, [is('grounded', 'false')]), go('air', 'ground', 0.18, [is('grounded', 'true')])],
    entry: 'ground',
    layers: [{
      name: 'Arms',
      mask: bones.filter((b) => [...UPPER_BODY, ...ARM].some((part) => b.toLowerCase().includes(part))),
      weight: 1,
      states: [{ id: 'none', name: 'Nothing', motion: { kind: 'empty' }, speed: 1, loop: true, position: [320, 60] }, state('shove', 'Shove', single(street, 'Shove'), [560, 60], { loop: false })],
      transitions: [go('none', 'shove', 0.06, [is('shove', 'trigger')]), go('shove', 'none', 0.15, [], { exitTime: 0.85 })],
      entry: 'none',
    }],
  });

/**
 * Who is out in the street: they walk when they move, stand as `stands` says
 * when they do not, and stagger the way a bump sends them. `cross` are those
 * who then say what they think of it.
 */
export function passerByAnimator(own: Clips, street: Clips): Command {
  const staggers = [['back', 'Stagger back', [is('bumpZ', 'less', -0.7)]], ['forward', 'Stagger forward', [is('bumpZ', 'greater', 0.7)]], ['right', 'Stagger right', [is('bumpX', 'greater', 0)]], ['left', 'Stagger left', []]] as const;
  const stands = [['talks', 'Talk'], ['listens', 'Listen'], ['waits', 'Wait']] as const;
  return animator({
    controllerId: 'passer-by',
    name: 'Passer-by',
    parameters: [...MOVES, { name: 'bumped', type: 'trigger' }, { name: 'bumpX', type: 'float', default: 0 }, { name: 'bumpZ', type: 'float', default: 0 }, { name: 'stands', type: 'int', default: 0 }, { name: 'cross', type: 'bool', default: false }],
    states: [
      state('move', 'On foot', bySpeed(own, ON_FOOT), [320, 200]),
      ...stands.map(([id, clip], i) => state(id, `${clip}s`, single(street, clip), [80, 60 + 140 * i])),
      ...staggers.map(([id, clip], i) => state(id, clip, single(street, clip), [600, 20 + 120 * i], { loop: false })),
      state('complain', 'Complains', single(street, 'Complain'), [860, 200], { loop: false }),
    ],
    transitions: [
      // From whatever they do, by where the bump sends them.
      ...staggers.map(([id, , where]) => go('*', id, 0.08, [is('bumped', 'trigger'), ...where])),
      ...staggers.flatMap(([id]) => [go(id, 'complain', 0.2, [is('cross', 'true')], { exitTime: 0.9 }), go(id, 'move', 0.2, [], { exitTime: 0.9 })]),
      go('complain', 'move', 0.25, [], { exitTime: 0.92 }),
      go('complain', 'move', 0.15, [is('speed', 'greater', 0.5)]),
      ...stands.flatMap(([id]) => [go('move', id, 0.35, [is('stands', 'equals', STANDING[id]), is('speed', 'less', 0.06)]), go(id, 'move', 0.15, [is('speed', 'greater', 0.12)])]),
    ],
    entry: 'move',
  });
}

/** An animal stands about or goes: `gait` carries it at `speed` m/s, and is played faster or slower with it. */
export const animalAnimator = (controllerId: string, name: string, clips: Clips, gait: string, speed: number): Command =>
  animator({ controllerId, name, parameters: [MOVES[0]!], states: [state('move', 'Moves', bySpeed(clips, [[0, 'Idle'], [speed, gait]]), [320, 60])], transitions: [], entry: 'move' });
