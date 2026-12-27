/**
 * The messages between a weapon, what it hits and the guards, and what each
 * carries. Anything can answer to `shot` and `blow` (a door that breaks, a
 * lamp that goes out), and any weapon can send them (`hurts` does).
 */
export const TELL = {
  /** To what a bullet hit: its damage. */
  shot: 'shot',
  /** To what a strike met: its damage. */
  blow: 'blow',
  /** To everyone: a bullet hit something. A line of text: the object's id, the spot and which way the surface faces. */
  struck: 'struck',
  /** To somebody a bullet passed close by: its damage. */
  near: 'shot-near',
  /** To everyone: one of a group is up, and later that it is down (the group's name). */
  there: 'group-there',
  down: 'group-down',
  /** To a group: somebody asks for a turn at something, or gives it back (`+fire guards`, `-fire guards`). */
  turn: 'group-turn',
  /** To a group: somebody has found whom they are after (the group's name). */
  alarm: 'group-alarm',
} as const;
