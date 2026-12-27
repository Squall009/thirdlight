/** The messages between the scripts of a town, and what each carries. */
export const TELL = {
  /** To the day: somebody wants a place where one can do this, or one of their own (`=its id`). */
  wants: 'town-wants',
  /** Back to them: the place, which of its spots, who serves there (`-`: nobody), and the places on their way where others are (`stall-1 0 keeper-1 corner-2 corner-5`); empty when there is none. */
  gets: 'town-gets',
  /** To the day: they are at their spot; they left it for a moment (it stays theirs); they give it back. */
  there: 'town-there',
  away: 'town-away',
  leaves: 'town-leaves',
  /** To those at a place: who is there, whoever has the turn first. */
  turn: 'town-turn',
  /** To the day, by who has the turn: this one has it now. */
  passes: 'town-passes',
  /** To the day: they are indoors, until an hour of the day (`8.5`) or for so many seconds (`+12`). */
  inside: 'town-inside',
  /** To a door: so many are behind it. */
  within: 'town-within',
  /** To a door: somebody wants through. Back to them: it is open, and whether there is room behind it. To it again: they are through. */
  knocks: 'town-knocks',
  opened: 'town-opened',
  through: 'town-through',
  /** To a place: somebody has done what one does there. */
  done: 'town-done',
  /** To the day: a place opens or closes (true or false). */
  opens: 'town-opens',
  /** To who serves at a place: here is somebody. Back to them: what they came for. */
  serves: 'town-serves',
  served: 'town-served',
  /** To the day: what somebody says, for the bubble over their head. */
  says: 'town-says',
  /** To everybody: time has jumped, all are where their day has them now. */
  jumps: 'town-jumps',
  /** To who stands in somebody's way: let me through. */
  room: 'town-room',
  /** To somebody: this one pushed or hurt them (your game's scripts may send it). */
  hurts: 'town-hurts',
  /** To everybody: they run from a danger (where it is, and whose doing: `3.2 0 -14 player-1`). */
  danger: 'town-danger',
  /** To everybody: they call for help against somebody (where they are, and whom: `3.2 0 -14 player-1`). */
  help: 'town-help',
} as const;

/** A point and who is meant, in one message. */
export const pointed = (at: readonly number[], who: string): string => `${at.map((v) => v.toFixed(2)).join(' ')} ${who}`;
export function pointIn(value: unknown): { readonly at: readonly [number, number, number]; readonly who: string } {
  const [x, y, z, who = ''] = String(value).split(' ');
  return { at: [Number(x), Number(y), Number(z)], who };
}
