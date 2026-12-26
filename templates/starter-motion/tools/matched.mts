/** The one state that shows everything the starters' character does: on foot, pushed, in the air, and with its hands. */
import type { AnimatorClipRef } from '@thirdlight/project-model';

import { MOVEMENT, PUSHES, type Take } from './takes.mts';
import { MOVES } from '../../starter-climb/tools/moves.mts';

type Json = Record<string, unknown>;
export type Clips = ReadonlyMap<string, AnimatorClipRef>;

export interface MatchedClips {
  /** The recorded people, and the character's own clips. */
  readonly movement: Clips;
  readonly own: Clips;
  /** For who can be pushed, and for who climbs. */
  readonly pushes?: Clips;
  readonly climbing?: Clips;
}

export function matched({ movement, own, pushes, climbing }: MatchedClips, more: Json = {}): Json {
  const recorded = (from: Clips, takes: readonly Take[]): Json[] => takes.map(({ name, use }) => ({ ...from.get(name)!, ...(use !== undefined ? { use } : {}) }));
  const clips = [
    ...recorded(movement, MOVEMENT),
    ...(pushes !== undefined ? recorded(pushes, PUSHES) : []),
    // A fall that lasts longer than a jump: it goes round.
    { ...own.get('Airborne')!, use: 'air' },
    ...(climbing !== undefined ? MOVES.map(({ clip, use }) => ({ ...climbing.get(clip.name)!, use })) : []),
  ];
  // A clip made in place among them (the fall) would leave it open which bone carries the rest.
  return { id: 'matched', name: 'Matched', motion: { kind: 'match', clips, root: 'root', feet: ['foot_L', 'foot_R'] }, speed: 1, loop: true, position: [180, 180], ...more };
}
