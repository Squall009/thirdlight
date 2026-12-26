/**
 * The animator of the motion starter's people and its player: one state that
 * matches everything they do, and beside it the usual way of doing the same,
 * a state for each move and each stagger, one parameter apart.
 */
import { matched, type Clips, type MatchedClips } from './matched.mts';
import type { Command } from './pieces.mts';
import { climberGraph } from './usual-climbing.mts';

type Json = Record<string, unknown>;

export const WALKER = 'walker';
export const MATCHING = 'matching';

/**
 * `made`: what the usual way plays besides the character's own clips, made in place, and the shove both ways have;
 * `upper`: the bones that is played on, over legs that go on.
 */
export function walker(clips: MatchedClips, made: Clips, upper: readonly string[]): Command {
  const on = { parameter: MATCHING, op: 'true' };
  const off = { parameter: MATCHING, op: 'false' };
  const usual = climberGraph((name) => (clips.own.get(name) ?? made.get(name))!, [off]);
  const below = (s: Json): Json => ({ ...s, position: [(s['position'] as number[])[0]! + 280, (s['position'] as number[])[1]!] });
  const nothing = (id: string): Json => ({ id, name: 'Nothing', motion: { kind: 'empty' }, speed: 1, loop: true, position: [320, 160] });
  const once = (id: string, name: string, at: readonly [number, number]): Json => ({ id, name, motion: { kind: 'clip', clip: made.get(name)! }, speed: 1, loop: false, position: at });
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
        states: [matched(clips), ...usual.states.map(below)],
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
            mask: upper,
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
