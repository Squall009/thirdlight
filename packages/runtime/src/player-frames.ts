/**
 * Each player's own frame of a step. A frame's `actions`, `pointer` and
 * `press` are the first local player's and everybody else's are under
 * `players`; what reads one player's input (their character, their view, the
 * scripts on it) reads a frame that has that player's in place of the first
 * local one's, and the rest of the step's frame as it is.
 *
 * In a game of one player every frame here is the step's own, the same
 * object.
 */
import type { ActionFrame } from './actions';
import type { PlayerInput } from './player-input';

const NO_INPUT: PlayerInput = Object.freeze({});

/** A frame with one player's input in place of its own. */
export function frameWithInput(frame: ActionFrame, input: PlayerInput): ActionFrame {
  const { actions: _a, pointer: _p, press: _r, ...rest } = frame;
  return Object.freeze({
    ...rest,
    ...(input.actions !== undefined ? { actions: input.actions } : {}),
    ...(input.pointer !== undefined ? { pointer: input.pointer } : {}),
    ...(input.press !== undefined ? { press: input.press } : {}),
  });
}

export class PlayerFrames {
  private frame: ActionFrame | null = null;
  private firstLocal: number | null = null;
  /** The frames made for this step, by slot (0: nobody's). */
  private readonly made = new Map<number, ActionFrame>();

  /** The step's frame, and the slot its own fields are (null: nobody plays here, they are nobody's). */
  begin(frame: ActionFrame, firstLocal: number | null): void {
    // (Clearing an empty map would make it a new table at every step.)
    if (this.made.size > 0 && (this.frame !== frame || this.firstLocal !== firstLocal)) this.made.clear();
    this.frame = frame;
    this.firstLocal = firstLocal;
  }

  /** The step's frame as it is. */
  get step(): ActionFrame {
    return this.frame!;
  }

  /** The step's frame with a player's input as its own (null: nobody's, every action at rest). */
  of(slot: number | null): ActionFrame {
    const frame = this.frame!;
    const listed = slot !== null ? frame.players?.[slot] : undefined;
    if (listed === undefined && slot === this.firstLocal && slot !== null) return frame;
    const key = slot ?? 0;
    let made = this.made.get(key);
    if (made === undefined) this.made.set(key, (made = frameWithInput(frame, listed ?? NO_INPUT)));
    return made;
  }
}

/** A frame with every player's action values passed through `change` (the frame itself when none changed). */
export function mapActions(frame: ActionFrame, change: (actions: NonNullable<ActionFrame['actions']>, slot: number | null) => NonNullable<ActionFrame['actions']>): ActionFrame {
  const own = frame.actions !== undefined ? change(frame.actions, null) : undefined;
  let players = frame.players;
  for (const key in frame.players) {
    const input = frame.players[key]!;
    if (input.actions === undefined) continue;
    const actions = change(input.actions, Number(key));
    if (actions === input.actions) continue;
    if (players === frame.players) players = { ...frame.players };
    (players as Record<string, PlayerInput>)[key] = Object.freeze({ ...input, actions });
  }
  if (own === frame.actions && players === frame.players) return frame;
  return { ...frame, ...(own !== undefined ? { actions: own } : {}), ...(players !== undefined ? { players } : {}) };
}
