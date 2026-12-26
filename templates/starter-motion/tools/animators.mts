/**
 * The animator of the motion starter's people and its player: one state that
 * matches everything they do, and beside it the usual way of doing the same,
 * a state for each move and each stagger, one parameter apart.
 */
import type { AnimatorClipRef } from '@thirdlight/project-model';

import { MOVES } from './climb-clips.mts';
import { TAKES } from './takes.mts';
import type { Command } from './pieces.mts';
import { climberGraph } from '../../starter-climb/tools/animator.mts';

type Json = Record<string, unknown>;
export type Clips = ReadonlyMap<string, AnimatorClipRef>;

export const WALKER = 'walker';
export const MATCHING = 'matching';

/** The bones a shove is played on: the back and what hangs on it, over legs that go on. */
const UPPER_BODY = /^(spine|chest|neck|head|shoulder|upperarm|lowerarm|hand)/;

export interface AnimatorClips {
  /** What is matched: recorded people, and the moves with the hands. */
  readonly recorded: Clips;
  readonly climbing: Clips;
  /** What the usual way plays: the character's own clips, and those of the climbing and the street starter, made in place. */
  readonly own: Clips;
  readonly usualClimbing: Clips;
  readonly street: Clips;
}

export function walker(clips: AnimatorClips, bones: readonly string[]): Command {
  const { recorded, climbing, own, usualClimbing, street } = clips;
  const on = { parameter: MATCHING, op: 'true' };
  const off = { parameter: MATCHING, op: 'false' };
  const usual = climberGraph((name) => (own.get(name) ?? usualClimbing.get(name))!, [off]);
  const below = (s: Json): Json => ({ ...s, position: [(s['position'] as number[])[0]! + 280, (s['position'] as number[])[1]!] });
  const matched = [
    ...TAKES.map(({ name, use }) => ({ ...recorded.get(name)!, ...(use !== undefined ? { use } : {}) })),
    // A fall that lasts longer than a jump: it goes round.
    { ...own.get('Airborne')!, use: 'air' },
    ...MOVES.map(({ clip, use }) => ({ ...climbing.get(clip.name)!, use })),
  ];
  const nothing = (id: string): Json => ({ id, name: 'Nothing', motion: { kind: 'empty' }, speed: 1, loop: true, position: [320, 160] });
  const once = (id: string, name: string, at: readonly [number, number]): Json => ({ id, name, motion: { kind: 'clip', clip: street.get(name)! }, speed: 1, loop: false, position: at });
  const is = (parameter: string, op: string, value?: number): Json => ({ parameter, op, ...(value !== undefined ? { value } : {}) });
  const staggers = [['back', 'Stagger back', [is('bumpZ', 'less', -0.7)]], ['forward', 'Stagger forward', [is('bumpZ', 'greater', 0.7)]], ['right', 'Stagger right', [is('bumpX', 'greater', 0)]], ['left', 'Stagger left', []]] as const;
  return {
    op: 'setAnimator',
    args: {
      controller: {
        controllerId: WALKER,
        name: 'Walker',
        parameters: [
          { name: MATCHING, type: 'bool', default: true },
          ...usual.parameters,
          { name: 'bumped', type: 'trigger' }, { name: 'bumpX', type: 'float', default: 0 }, { name: 'bumpZ', type: 'float', default: 0 },
          { name: 'shove', type: 'trigger' },
        ],
        states: [
          // Clips made in place among them (a fall) would leave it open which bone carries the rest.
          { id: 'matched', name: 'Matched', motion: { kind: 'match', clips: matched, root: 'root', feet: ['foot_L', 'foot_R'] }, speed: 1, loop: true, position: [180, 180] },
          ...usual.states.map(below),
        ],
        transitions: [{ from: '*', to: 'matched', conditions: [on], duration: 0.25 }, ...usual.transitions],
        entry: 'matched',
        events: [],
        layers: [
          {
            name: 'Staggers',
            // Every bone.
            mask: [],
            weight: 1,
            states: [nothing('steady'), ...staggers.map(([id, name], i) => once(id, name, [600, 20 + 120 * i]))],
            transitions: [
              ...staggers.map(([id, , where]) => ({ from: '*', to: id, conditions: [is('bumped', 'trigger'), ...where, off], duration: 0.08 })),
              ...staggers.map(([id]) => ({ from: id, to: 'steady', conditions: [], exitTime: 0.9, duration: 0.2 })),
            ],
            entry: 'steady',
          },
          {
            name: 'Arms',
            mask: bones.filter((b) => UPPER_BODY.test(b)),
            weight: 1,
            states: [nothing('idle-arms'), once('shove', 'Shove', [600, 160])],
            transitions: [{ from: 'idle-arms', to: 'shove', conditions: [is('shove', 'trigger')], duration: 0.06 }, { from: 'shove', to: 'idle-arms', conditions: [], exitTime: 0.85, duration: 0.15 }],
            entry: 'idle-arms',
          },
        ],
      },
    },
  };
}
