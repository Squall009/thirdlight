/**
 * How a game takes part in online play, as its host sees it: what the host
 * gives the runtime (`RuntimeConfig.online`), and what it reads and asks of
 * the running game (`Runtime.online`).
 */
import type { BehaviorOnline, OnlineGameFound, OnlineHosted, OnlineHostOptions } from '../types-online';
import type { Refusal } from './messages';
import type { JoinState, OnlineSeat, ServerRules, SessionPort } from './session';

/** What a machine that can host others does for its game; what comes of it is told with `OnlineControl.hosted` and `found`. */
export interface HostingPort {
  /** Start a server beside this game. */
  host(options: OnlineHostOptions): void;
  /** Stop it. */
  stop(): void;
  /** Listen for the games of the local network, or stop. */
  find(on: boolean): void;
}

/** What a host gives a game that can be played online. */
export interface OnlineSetup {
  /** What the game is made of: only machines with the same one play together. */
  readonly build: string;
  /** The sockets of its sessions. */
  readonly port: SessionPort;
  /** This machine runs the game for everybody by these rules, from the start on. Nobody plays at it. */
  readonly server?: ServerRules;
  /** The game's options as they are while it is played alone. */
  readonly options?: Readonly<Record<string, unknown>>;
  /** This machine can host (absent: it cannot, as a page in a browser). */
  readonly hosting?: HostingPort;
  /** Stays this player's from one time to the next (a server gives them their place back by it; absent: a new one each time). */
  readonly playerId?: string;
  /** Lines for the server's log: who came, who left and why. */
  readonly log?: (text: string) => void;
}

/** Where a game stands: 'alone': played on this machine only; 'server': it runs the game for others; otherwise a player's machine, on its way in or playing. */
export type OnlineState = 'alone' | 'server' | Exclude<JoinState, 'over'>;

export interface OnlineView {
  readonly state: OnlineState;
  /** The server's name and its words to whoever joins (null: not on a server). */
  readonly server: { readonly name: string; readonly message: string } | null;
  /** The way to the server and back, in milliseconds (null: not measured, or not on a server). */
  readonly ping: number | null;
  /** Why the last session ended, or why it was not entered (null: it did not, or the player left). */
  readonly ended: Refusal | null;
  /** What whoever runs the server said to everybody last, and how many times they said something (null: nothing). */
  readonly said: { readonly text: string; readonly number: number } | null;
  /** How many times this machine set out to join a server: with the answer to one, `ended` is about that one. */
  readonly joins: number;
}

/** The view of a game that never was online. */
export const ONLINE_ALONE: OnlineView = Object.freeze({ state: 'alone', server: null, ping: null, ended: null, said: null, joins: 0 });

/** Whom to join. */
export interface JoinOptions {
  readonly address: string;
  readonly password?: string;
  /** The name of each player at this machine (absent: as they are called in the game now). */
  readonly names?: readonly string[];
}

/** The online game as the host reaches it (`Runtime.online`). */
export interface OnlineControl {
  /** Where it stands (the same object until something about it changed). */
  view(): OnlineView;
  /** Join a server from the next sampled step on (why it cannot be tried; null: it is). */
  join(to: JoinOptions): string | null;
  /** Leave the server, or stop trying to reach it. */
  leave(): void;
  /** A server removes the player with this number and whoever plays at the same machine; `ban`: for as long as it runs. False: there is none. */
  kick(slot: number, reason?: string, ban?: boolean): boolean;
  /** A server stops: everybody is told. */
  close(message: string): void;
  /** A server's words for everybody. */
  say(text: string): void;
  /** Who has a place on this server. */
  seats(): readonly OnlineSeat[];
  /** Nobody is on this server or on their way in, and nothing waits for its next step: it may stand still until something comes. */
  readonly idle: boolean;
  /** How the server this machine started is (null: it is gone); once it is open, how the game joins it (`to`). */
  hosted(how: OnlineHosted | null, to?: JoinOptions): void;
  /** The games found on the local network now. */
  found(games: readonly OnlineGameFound[]): void;
  /** What scripts have of it. */
  readonly api: BehaviorOnline;
}
