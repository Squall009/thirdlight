/**
 * The animator of townspeople. Whoever goes somewhere or is thrown off
 * balance is matched; who stays where they are plays a clip of what they do
 * there, which costs a small part of it. The script starts these by name:
 * a new thing to do is a new state here, and a place for it.
 */
import type { AnimatorClipRef } from '@thirdlight/project-model';

import { animator, go, is, nothing, single, SPEED, state, type Json } from '../../../templates/starter-street/tools/animators.mts';
import { matched, type Clips, type MatchedClips } from '../../../templates/starter-motion/tools/matched.mts';
import type { Command } from '../../../templates/starter-motion/tools/pieces.mts';

/** What they do standing, by the clip it plays. */
const STANDING: readonly (readonly [name: string, clip: string])[] = [['Waits', 'Wait'], ['Talks', 'Talk'], ['Listens', 'Listen'], ['Works', 'Work'], ['Shops', 'Shop'], ['Looks', 'Look'], ['Sweeps', 'Sweep'], ['Lights', 'Light'], ['Cowers', 'Cower']];
/** What the arms do over it: once, until so much of it is over. */
const GESTURES: readonly (readonly [name: string, clip: string, until: number])[] = [['Greets', 'Greet', 0.92], ['Complains', 'Complain', 0.92], ['Hands over', 'Hand over', 0.92], ['Starts', 'Start', 0.9], ['Shoves', 'Shove', 0.85]];

const id = (name: string): string => name.toLowerCase().replaceAll(' ', '-');
/** m/s: faster than this somebody does not stand (or sit) any more. */
const [GOES, SLIDES] = [0.12, 0.3];

/** `upper`: the bones of the upper body; `arm`: those of the right arm. */
export function personAnimator(people: MatchedClips, town: Clips, upper: readonly string[], arm: readonly string[]): Command {
  const stands = { kind: 'clip', clip: people.own.get('Idle') as AnimatorClipRef };
  const bumped = is('bumped', 'trigger');
  const upright = ['stands', ...STANDING.map(([name]) => id(name))];
  /** A layer that leaves the body to the ones under it in its first state, `rest`. */
  const layer = (name: string, mask: readonly string[], rest: string, states: readonly Json[], transitions: readonly Json[]): Json => ({ name, mask, weight: 1, entry: rest, states: [nothing(rest, 'Nothing', [80, 60]), ...states], transitions });
  return animator({
    controllerId: 'town-person',
    name: 'Townsperson',
    parameters: [SPEED, { name: 'bumped', type: 'trigger' }],
    states: [
      // First, so that each begins somewhere else in it.
      state('stands', 'Stands', stands, [80, 200]),
      ...STANDING.map(([name, clip], i) => state(id(name), name, single(town, clip), [80, 270 + 70 * i], clip === 'Light' ? { loop: false } : {})),
      state('sits-in', 'Sits in', single(town, 'Sit down'), [720, 200], { loop: false }),
      state('sits', 'Sits', single(town, 'Sit'), [720, 300]),
      state('sits-out', 'Sits out', single(town, 'Get up'), [720, 400], { loop: false }),
      matched(people, { id: 'move', name: 'On foot', position: [400, 200] }),
    ],
    transitions: [
      go('*', 'move', 0.08, [bumped]),
      ...upright.map((from) => go(from, 'move', 0.15, [is('speed', 'greater', GOES)])),
      ...['sits-in', 'sits'].map((from) => go(from, 'move', 0.2, [is('speed', 'greater', SLIDES)])),
      go('sits-in', 'sits', 0.2, [], { exitTime: 0.98 }),
      go('sits-out', 'stands', 0.2, [], { exitTime: 0.9 }),
    ],
    entry: 'stands',
    layers: [
      layer('Arms', upper, 'arms-rest', [
        state('speaks', 'Speaks', single(town, 'Talk'), [560, 60]),
        ...GESTURES.map(([name, clip], i) => state(id(name), name, single(town, clip), [560, 130 + 70 * i], { loop: false })),
      ], [
        go('*', 'arms-rest', 0.08, [bumped]),
        ...GESTURES.map(([name, , until]) => go(id(name), 'arms-rest', 0.25, [], { exitTime: until })),
      ]),
      layer('In the hand', arm, 'hand-free', [state('carries', 'Carries', single(town, 'Carry'), [320, 60])], []),
    ],
  });
}
