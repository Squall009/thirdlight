/** How an ordinary animator shows a character who climbs: a state for each move, and when to go to it. */
import type { AnimatorClipRef } from '@thirdlight/project-model';

type Json = Record<string, unknown>;

/** The moves by the number the animator is told (the manual's climbing page lists them). */
const MOVE = { none: 0, grab: 1, hang: 2, corner: 3, climbUp: 4, jumpUp: 5, leap: 6, wall: 7, vault: 8 } as const;

export interface Graph {
  readonly parameters: readonly Json[];
  readonly states: readonly Json[];
  readonly transitions: readonly Json[];
}

/**
 * On foot, in the air, and one state for each climbing move. The states that hold on play their clips as fast as the
 * character goes along or up; the others follow how far the move is, so that hands and feet are on the edge when the
 * body is there, whatever its height and the character's speed. `always`: what every transition asks as well.
 */
export function climberGraph(clip: (name: string) => AnimatorClipRef, always: readonly Json[] = []): Graph {
  const tree = (parameter: string, children: readonly (readonly [threshold: number, clip: string])[]): Json => ({ kind: 'blend1d', parameter, children: children.map(([threshold, name]) => ({ threshold, clip: clip(name), speed: Math.abs(threshold) })) });
  const single = (name: string): Json => ({ kind: 'clip', clip: clip(name) });
  const state = (id: string, name: string, motion: Json, position: readonly [number, number]): Json => ({ id, name, motion, speed: 1, loop: true, position });
  const following = (id: string, name: string, motion: Json, position: readonly [number, number]): Json => ({ ...state(id, name, motion, position), loop: false, timeParameter: 'parkourProgress' });
  const go = (to: string, conditions: readonly Json[], duration: number): Json => ({ from: '*', to, conditions: [...conditions, ...always], duration });
  const move = (to: string, value: number, duration: number, ...more: Json[]): Json => go(to, [{ parameter: 'parkour', op: 'equals', value }, ...more], duration);
  const is = (parameter: string, op: 'greater' | 'less', value: number): Json => ({ parameter, op, value });
  const free = { parameter: 'parkour', op: 'equals', value: MOVE.none };
  return {
    parameters: [
      { name: 'speed', type: 'float', default: 0 },
      { name: 'grounded', type: 'bool', default: true },
      { name: 'parkour', type: 'int', default: 0 },
      { name: 'parkourProgress', type: 'float', default: 1 },
      { name: 'parkourAlong', type: 'float', default: 0 },
      { name: 'parkourUp', type: 'float', default: 0 },
    ],
    states: [
      state('ground', 'On foot', tree('speed', [[0, 'Idle'], [1.5, 'Walk'], [4, 'Run']]), [320, 40]),
      state('air', 'In the air', single('Airborne'), [560, 40]),
      state('hang', 'Hang', tree('parkourAlong', [[-1, 'Shimmy left'], [0, 'Hang'], [1, 'Shimmy right']]), [320, 180]),
      state('wall', 'Wall', tree('parkourUp', [[-2, 'Wall down'], [0, 'Wall'], [2, 'Wall up']]), [560, 180]),
      state('wall-side', 'Wall sideways', tree('parkourAlong', [[-2, 'Wall left'], [0, 'Wall'], [2, 'Wall right']]), [800, 180]),
      following('jump-up', 'Jump up', single('Jump up'), [320, 320]),
      following('leap', 'Leap', { kind: 'blend1d', parameter: 'parkourAlong', children: [[-1, 'Leap left'], [0, 'Leap up'], [1, 'Leap right']].map(([threshold, name]) => ({ threshold, clip: clip(name as string) })) }, [560, 320]),
      following('pull-up', 'Pull up', single('Pull up'), [320, 460]),
      following('vault', 'Vault', single('Vault'), [560, 460]),
    ],
    transitions: [
      go('ground', [free, { parameter: 'grounded', op: 'true' }], 0.18),
      go('air', [free, { parameter: 'grounded', op: 'false' }], 0.15),
      // A corner keeps the state it comes from: it goes on along the ledge or the wall.
      move('hang', MOVE.grab, 0.1),
      move('hang', MOVE.hang, 0.15),
      move('jump-up', MOVE.jumpUp, 0.06),
      move('leap', MOVE.leap, 0.08),
      move('pull-up', MOVE.climbUp, 0.12),
      move('vault', MOVE.vault, 0.12),
      // Sideways on a wall when it goes that way only; up, down, across and still with the other one.
      move('wall-side', MOVE.wall, 0.12, is('parkourAlong', 'greater', 0.5), is('parkourUp', 'less', 0.5), is('parkourUp', 'greater', -0.5)),
      move('wall-side', MOVE.wall, 0.12, is('parkourAlong', 'less', -0.5), is('parkourUp', 'less', 0.5), is('parkourUp', 'greater', -0.5)),
      move('wall', MOVE.wall, 0.12, is('parkourUp', 'greater', 0.5)),
      move('wall', MOVE.wall, 0.12, is('parkourUp', 'less', -0.5)),
      move('wall', MOVE.wall, 0.12, is('parkourAlong', 'less', 0.5), is('parkourAlong', 'greater', -0.5)),
    ],
  };
}
