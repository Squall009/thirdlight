/** The messages between the scripts, and what each carries. */
export const TELL = {
  /** To what a bullet struck: its damage. */
  shot: 'shot',
  /** To the surfaces: the same hit as a line of text, the object's id, the spot and which way the surface faces. */
  struck: 'struck',
  /** To what a strike met: its damage. */
  blow: 'blow',
  /** To a guard: a bullet passed close by. */
  near: 'near',
  /** To everyone: something to put down is there, and later that it is down (the name of its group). */
  there: 'there',
  down: 'down',
  /** To a group: somebody asks for a turn at something, or gives it back (`+fire guards`, `-fire guards`). */
  turn: 'turn',
  /** To a group: somebody has found the player (the group's name). */
  alarm: 'alarm',
  /** To everyone: a shot or a strike did something (true: it finished it). */
  scored: 'scored',
  /** To everyone: so many bullets did something. */
  counted: 'counted',
  /** To everyone: the player fired a round. */
  fired: 'fired',
  /** To the weapons: the one of this number comes out, the others go away. */
  take: 'take',
  /** To the weapons: ammunition for all. */
  refill: 'refill',
} as const;
