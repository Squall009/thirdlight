/**
 * Online play between a page and the simulation in its worker: what the
 * worker starts with, what the page asks of the running game and sees of it
 * (`remoteOnline`, its `Runtime.online`), and what the game asks of the page,
 * whose machine is the one that hosts. The sockets of a session are where the
 * simulation runs.
 */
import { ONLINE_ALONE, onlineApi, type HostingPort, type JoinOptions, type OnlineControl, type OnlineGameFound, type OnlineHosted, type OnlineHostOptions, type OnlineSetup, type OnlineView, type Runtime } from '@thirdlight/runtime';

import type { NetTransport } from './net-host';
import type { LinkClock } from './net-link';
import type { ServerAddressOptions } from './online-address';
import { JoinPort } from './online-port';

/** What a simulation starts with to be played online (absent: its game is played on one machine only). */
export interface OnlineInit extends ServerAddressOptions {
  /** What the game is made of: only machines with the same one play together. */
  readonly build: string;
  /** The game's options as they are while it is played alone. */
  readonly options: Readonly<Record<string, unknown>>;
  /** The page's machine can host. */
  readonly canHost: boolean;
  /** Stays this player's from one time to the next. */
  readonly playerId: string;
}

/** What the page asks of the running game. */
export type OnlineAsk =
  | { readonly ask: 'join'; readonly to: JoinOptions }
  | { readonly ask: 'leave' }
  /** How the server beside this game is, and how it is joined once it is open. */
  | { readonly ask: 'hosted'; readonly how: OnlineHosted | null; readonly to?: JoinOptions }
  | { readonly ask: 'found'; readonly games: readonly OnlineGameFound[] };

/** What a game asks of the page around it. */
export type HostingAsk = { readonly ask: 'host'; readonly options: OnlineHostOptions } | { readonly ask: 'stop' } | { readonly ask: 'find'; readonly on: boolean };

/** The game's part in online play where its simulation runs (`transport` null: nothing is ever connected here). */
export function onlineSetupOf(o: OnlineInit, transport: NetTransport | null, hosting: HostingPort, clock?: LinkClock): OnlineSetup {
  return {
    build: o.build,
    port: new JoinPort(transport, { port: o.port, secureOnly: o.secureOnly }, clock),
    options: o.options,
    playerId: o.playerId,
    ...(o.canHost ? { hosting } : {}),
  };
}

/** The page's hosting as a game in its worker reaches it. */
export function hostingOver(post: (ask: HostingAsk) => void): HostingPort {
  return {
    host: (options) => post({ ask: 'host', options }),
    stop: () => post({ ask: 'stop' }),
    find: (on) => post({ ask: 'find', on }),
  };
}

/** The page does what a game asked (`hosting` absent: it said that it cannot). */
export function answerHosting(hosting: HostingPort | undefined, a: HostingAsk): void {
  if (a.ask === 'host') hosting?.host(a.options);
  else if (a.ask === 'stop') hosting?.stop();
  else hosting?.find(a.on);
}

/** The page's asking reaches the game (why it cannot be done; null: it is). */
export function applyOnlineAsk(rt: Pick<Runtime, 'online'>, a: OnlineAsk): string | null {
  const online = rt.online ?? null;
  if (online === null) return 'this game is not played online';
  if (a.ask === 'join') return online.join(a.to);
  if (a.ask === 'leave') online.leave();
  else if (a.ask === 'hosted') online.hosted(a.how, a.to);
  else online.found(a.games);
  return null;
}

/** The game's online part as the page reaches it while the simulation runs in its worker: as of its last frame, and what is asked goes there. No server's game runs under a page. */
export function remoteOnline(view: () => OnlineView | null, send: (ask: OnlineAsk) => void, gone: () => boolean): OnlineControl {
  const ask = (a: OnlineAsk): void => {
    if (!gone()) send(a);
  };
  return {
    view: () => view() ?? ONLINE_ALONE,
    join: (to) => {
      ask({ ask: 'join', to });
      return gone() ? 'the game has ended' : null;
    },
    leave: () => ask({ ask: 'leave' }),
    hosted: (how, to) => ask({ ask: 'hosted', how, ...(to !== undefined ? { to } : {}) }),
    found: (games) => ask({ ask: 'found', games }),
    kick: () => false,
    close: () => undefined,
    say: () => undefined,
    seats: () => [],
    idle: false,
    // (The scripts have theirs where they run.)
    api: onlineApi(null),
  };
}
