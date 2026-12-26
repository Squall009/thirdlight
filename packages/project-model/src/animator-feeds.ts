/**
 * What the engine tells the animators of a player character (of its object
 * and of the objects under it) each step: a controller that has a parameter
 * of such a name and type gets it, with no script.
 */
import type { AnimatorParameterType } from './animator';

export interface AnimatorFeed {
  readonly name: string;
  readonly type: AnimatorParameterType;
  /** What it says, for the editor. */
  readonly tells: string;
}

export const CHARACTER_FEEDS: readonly AnimatorFeed[] = Object.freeze([
  { name: 'speed', type: 'float', tells: 'how fast it goes over the ground (m/s)' },
  { name: 'grounded', type: 'bool', tells: 'whether it stands on something' },
  { name: 'velocityY', type: 'float', tells: 'how fast it rises (m/s; negative: falls)' },
  { name: 'landed', type: 'trigger', tells: 'it has just come down on something' },
  { name: 'stance', type: 'int', tells: '0 standing, 1 crouched, 2 lying down' },
  { name: 'parkour', type: 'int', tells: 'what its hands do: 0 nothing, 1 grab an edge, 2 hang, 3 round a corner, 4 climb up onto a top, 5 jump up to a hold, 6 leap to the next hold, 7 on a wall, 8 vault' },
  { name: 'parkourProgress', type: 'float', tells: 'how much of such a move is done (0 to 1; 1 when none is under way): the time of a state that plays it' },
  { name: 'parkourAlong', type: 'float', tells: 'how fast its hands take it to its right (m/s; negative: to its left)' },
  { name: 'parkourUp', type: 'float', tells: 'how fast its hands take it up (m/s; negative: down)' },
] satisfies AnimatorFeed[]);
