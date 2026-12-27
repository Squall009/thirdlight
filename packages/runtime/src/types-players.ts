/** The script API types of the players of a game (`ctx.players`). */
import type { BehaviorInputView } from './behavior';
import type { BehaviorCamera, BehaviorUi } from './types-behavior-world';

/** `player.ui`: `ctx.ui` for what one player alone sees (its events are in `ctx.ui.events()`, with their `player`). */
export type BehaviorPlayerUi = Omit<BehaviorUi, 'events' | 'event'>;

/** One player of the game as scripts read them. */
export interface BehaviorPlayer {
  /** Their number, from 1: the same on every machine of the game. */
  readonly slot: number;
  /** A short text that stays one person's when they come back to an online game (`local-1`, … for the players at this machine). */
  readonly id: string;
  /** The name shown for them ('' for none). */
  readonly name: string;
  /** They play on this machine: their view is drawn here. */
  readonly local: boolean;
  /** The character (or other object) they drive now, or null. */
  readonly entityId: string | null;
  /**
   * Their input this step, as `ctx.input` reads the first local player's.
   * @graphNode skip a script on a player's own character reads that player's input as `ctx.input`
   */
  readonly input: BehaviorInputView;
  /**
   * The cameras of the view they look through, as `ctx.camera` (what it reads is of a view at this machine).
   * @graphNode skip a script on a player's own character moves that player's view as `ctx.camera`
   */
  readonly camera: BehaviorCamera;
  /**
   * The UI values and documents that are theirs alone, as `ctx.ui`: what a document in their part of the screen reads
   * before everybody's values. (In a game without player settings everybody's: the one player is everybody.)
   * @graphNode skip a script on a player's own character sets that player's UI as `ctx.ui`
   */
  readonly ui: BehaviorPlayerUi;
}

/** What `ctx.players.join` takes. */
export interface PlayerJoinOptions {
  /** The name shown for them (up to 32 characters). */
  readonly name?: string;
}

/**
 * `ctx.players` — who plays the game: the players at this machine and, in an
 * online game, everybody else's. A game without player settings has one
 * player, who drives its player controllers.
 *
 * A script on a player's character (or on anything under it) reads that
 * player's input as `ctx.input`, and a call of it that names no player
 * (`ctx.character.impulse(v)`, `ctx.lifecycle.respawn()`) means that
 * character, its `ctx.camera` is the view that player looks through and its
 * `ctx.ui` what that player sees: a character's script needs no word about
 * who plays it. Every other script reads the first local player's input (whoever
 * has been at this machine longest), means the first player's character, moves
 * every player's view and tells everybody what it publishes.
 */
export interface BehaviorPlayers {
  /**
   * Everybody in the game, by number.
   * @graphNode skip a list of players; a graph reads Player count and Player
   */
  readonly list: readonly BehaviorPlayer[];
  /**
   * The players at this machine, who has been here longest first (none on a dedicated server). So `local[0]` is the first
   * player: the keyboard and the mouse are theirs, and a script on nobody's character reads their input.
   * @graphNode skip a list of players; a graph reads Player count and Player
   */
  readonly local: readonly BehaviorPlayer[];
  /**
   * How many are in the game now.
   * @graphNode Player count
   */
  readonly count: number;
  /**
   * The most players the game takes (the project's Players settings; 1 without them).
   * @graphNode Most players
   */
  readonly max: number;
  /**
   * Who came into the game since the last step; their character is there already.
   * @graphNode skip a list of players; a graph uses On player
   */
  readonly joined: readonly BehaviorPlayer[];
  /**
   * Who left the game since the last step (their `entityId` is the character they had; a copy made for them is gone).
   * @graphNode skip a list of players; a graph uses On player
   */
  readonly left: readonly BehaviorPlayer[];
  /**
   * The player with this number, or null while nobody has it.
   * @graphPure
   * @graphNode Player
   * @graphLabel slot player
   * @graphDefault slot 1
   */
  get(slot: number): BehaviorPlayer | null;
  /**
   * The player who drives an object, or whose character it hangs under, or null.
   * @graphPure
   * @graphNode Player of object
   */
  of(entityId: string): BehaviorPlayer | null;
  /**
   * The player whose character is nearest to a place (`[x, y, z]`), or null while nobody has one.
   * @graphPure
   * @graphNode Nearest player
   */
  nearest(position: readonly number[]): BehaviorPlayer | null;
  /**
   * Another player joins at this machine, at the start of the next step: they get the character placed for their number
   * or a copy of the project's character prefab, and the first gamepad nobody plays with that they press. Their number,
   * or 0 when nobody can join (the machine or the game is full; the play log says so).
   * @graphNode Join player
   */
  join(options?: PlayerJoinOptions): number;
  /**
   * A player leaves, at the start of the next step (false: nobody has that number).
   * @graphNode Remove player
   * @graphLabel slot player
   * @graphDefault slot 1
   */
  leave(slot: number): boolean;
  /**
   * A player drives this object from the next step on (a vehicle, another character), or none (null); false: nobody has
   * that number. A script on the object then reads that player's input, and a camera that follows a player follows it.
   * @graphNode Drive object
   * @graphLabel slot player
   * @graphDefault slot 1
   */
  drive(slot: number, entityId: string | null): boolean;
}
