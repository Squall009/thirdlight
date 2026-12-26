/**
 * What the engine tells the animators of a player character, and those of
 * somebody who can be bumped into (a character body; both: of its object and
 * of the objects under it), each step: a controller that has a parameter of
 * such a name and type gets it, with no script.
 */
import type { AnimatorParameterType } from './animator';

/** Whose animators the engine tells something: a player character's, those of somebody who can be bumped into, or both. */
export type AnimatorFed = 'player' | 'body' | 'both';

export interface AnimatorFeed {
  readonly name: string;
  readonly type: AnimatorParameterType;
  readonly fed: AnimatorFed;
  /** What it says, for the editor. */
  readonly tells: string;
}

export const CHARACTER_FEEDS: readonly AnimatorFeed[] = Object.freeze([
  { name: 'speed', type: 'float', fed: 'both', tells: 'how fast it goes over the ground (m/s)' },
  { name: 'grounded', type: 'bool', fed: 'both', tells: 'whether it stands on something' },
  { name: 'velocityX', type: 'float', fed: 'both', tells: 'how fast it goes to its right (m/s; negative: to its left)' },
  { name: 'velocityY', type: 'float', fed: 'both', tells: 'how fast it rises (m/s; negative: falls)' },
  { name: 'velocityZ', type: 'float', fed: 'both', tells: 'how fast it goes forward (m/s; negative: backward)' },
  { name: 'landed', type: 'trigger', fed: 'both', tells: 'it has just come down on something' },
  { name: 'stance', type: 'int', fed: 'player', tells: '0 standing, 1 crouched, 2 lying down' },
  { name: 'parkour', type: 'int', fed: 'player', tells: 'what its hands do: 0 nothing, 1 grab an edge, 2 hang, 3 round a corner, 4 climb up onto a top, 5 jump up to a hold, 6 leap to the next hold, 7 on a wall, 8 vault' },
  { name: 'parkourProgress', type: 'float', fed: 'player', tells: 'how much of such a move is done (0 to 1; 1 when none is under way): the time of a state that plays it' },
  { name: 'parkourAlong', type: 'float', fed: 'player', tells: 'how fast its hands take it to its right (m/s; negative: to its left)' },
  { name: 'parkourUp', type: 'float', fed: 'player', tells: 'how fast its hands take it up (m/s; negative: down)' },
  { name: 'bumped', type: 'trigger', fed: 'body', tells: 'it was just bumped into' },
  { name: 'bumpX', type: 'float', fed: 'body', tells: 'how far to its right the last bump sent it (1: straight to its right; negative: to its left)' },
  { name: 'bumpZ', type: 'float', fed: 'body', tells: 'how far forward the last bump sent it (1: straight on; negative: backward)' },
] satisfies AnimatorFeed[]);
