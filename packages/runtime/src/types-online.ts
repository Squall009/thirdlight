/** The script API types of online play (`ctx.online`). */
import type { OnlineState } from './online/setup';

/** A value of one of the game's options (the project's Online play settings). */
export type OnlineOptionValue = boolean | number | string;

/** What `ctx.online.join` takes. */
export interface OnlineJoinOptions {
  readonly password?: string;
  /** The name of the first player at this machine (up to 32 characters; absent: as they are called now). */
  readonly name?: string;
}

/** What `ctx.online.host` takes; what is absent is as the project has it. */
export interface OnlineHostOptions {
  /** The game's name in the lists of others (absent: the game's own). */
  readonly name?: string;
  /** Who joins has to know it ('' or absent: anybody can). */
  readonly password?: string;
  readonly maxPlayers?: number;
  /** Where others connect (absent: the project's port, or any free one when that is taken). */
  readonly port?: number;
  /** Go on from the last game hosted here, when the game keeps saves (absent: yes). */
  readonly continue?: boolean;
  /** Values of the game's options, by name. */
  readonly options?: Readonly<Record<string, OnlineOptionValue>>;
}

/** A game somebody hosts on the local network. */
export interface OnlineGameFound {
  readonly name: string;
  /** What `ctx.online.join` takes. */
  readonly address: string;
  readonly players: number;
  readonly maxPlayers: number;
  /** It asks for a password. */
  readonly locked: boolean;
  /** It runs the same build of the game: only then can it be joined. */
  readonly fits: boolean;
}

/** The game this machine hosts. */
export interface OnlineHosted {
  /** `starting`, `open` (others can join), `failed` (`message` says why). */
  readonly state: 'starting' | 'open' | 'failed';
  readonly port: number;
  readonly message: string;
}

/**
 * `ctx.online` — playing with others over a network. One machine is the
 * server: a program of its own, or the one a player's game starts beside
 * itself when they host. Everybody else joins it, the player who hosts too.
 *
 * Every machine runs the game. What an object with the Sharing component (or
 * one that has it by itself: a character, a mover, something with health) is
 * and does is decided on one machine and shown on all of them; its script
 * runs there. A script on any other object runs on every machine.
 */
export interface BehaviorOnline {
  /**
   * How this machine plays: `alone` (no server), `server` (it runs the game and nobody plays at it), `connecting`,
   * `loading`, `in` (it plays on a server) or `lost` (the connection is gone and tried again).
   * @graphNode Online state
   */
  readonly state: OnlineState;
  /**
   * The server's name and its words to whoever joins (null while on none).
   * @graphNode Server
   */
  readonly server: { readonly name: string; readonly message: string } | null;
  /**
   * The way to the server and back, in milliseconds (null while not on one).
   * @graphNode Ping
   */
  readonly ping: number | null;
  /**
   * Why the last game online ended, or could not be joined (null: it did not, or the player left): a short word and a
   * sentence for the player.
   * @graphNode Why online ended
   */
  readonly ended: { readonly code: string; readonly message: string } | null;
  /**
   * The value of one of the game's options, as whoever runs the server set it (alone: its default; null: there is no such option).
   * @graphPure
   * @graphNode Game option
   * @graphLabel id option
   */
  option(id: string): OnlineOptionValue | null;
  /**
   * Join a server by its address (`192.168.1.20`, `play.example.com:27750`): this machine's game starts over as the server's. False: it cannot be tried.
   * @graphNode Join server
   */
  join(address: string, options?: OnlineJoinOptions): boolean;
  /**
   * Leave the server: the game is this machine's own again, from its start. Whoever hosts closes the game for everybody.
   * @graphNode Leave server
   */
  leave(): void;
  /**
   * This game can host others (a desktop build; a page in a browser cannot).
   * @graphNode Can host
   */
  readonly canHost: boolean;
  /**
   * Host this game on the network and join it. False: this machine cannot.
   * @graphNode Host game
   */
  host(options?: OnlineHostOptions): boolean;
  /**
   * The game this machine hosts (null: none).
   * @graphNode Hosted game
   */
  readonly hosted: OnlineHosted | null;
  /**
   * Look for games on the local network, or stop looking; `games` has what was found. False: this machine cannot.
   * @graphNode Look for games
   * @graphDefault on true
   */
  find(on: boolean): boolean;
  /**
   * The games found on the local network, by name.
   * @graphNode skip a list; a script lists them
   */
  readonly games: readonly OnlineGameFound[];
  /**
   * What this script puts on the screen or plays from here on, until its next step, is for this player's machine only
   * (0: for whoever it is for anyway): `showTo(event.player)`, then `ctx.ui.show('shop')`. Where several play at that
   * machine, the interface's values, the documents each of them has and the camera are this player's alone. False: nobody
   * has that number, and it is for nobody. In a game on one machine it changes nothing.
   * @graphNode Show to player
   * @graphLabel slot player
   * @graphDefault slot 1
   */
  showTo(slot: number): boolean;
}
