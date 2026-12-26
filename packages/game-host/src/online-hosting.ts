/**
 * Hosting games and finding them on the local network, from a game's page. A
 * page can do neither: the desktop program around it starts the server beside
 * the game and listens on the network, and is asked with plain requests
 * (`@thirdlight/shared` `desktop-online`). Every answer is how things stand;
 * while something goes on it is asked again, and what changed is told to the
 * running game, which joins its own server as soon as that is open.
 */
import type { HostingPort, JoinOptions, OnlineControl, OnlineGameFound, OnlineHostOptions } from '@thirdlight/runtime';
import { desktopOnlineQuery, type DesktopOnlineAsk, type DesktopOnlineState } from '@thirdlight/shared';

import { threadLinkClock, type LinkClock } from './net-link';

/** How long after an answer it is asked again (ms): while a server starts, while games are looked for, and whether an open one still runs. */
const STARTING_MS = 300;
const LOOKING_MS = 1000;
const OPEN_MS = 3000;

/** Who wants to know which games there are. */
export type GameSeeker = 'game' | 'screen';

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export class PageHosting implements HostingPort {
  /** The server beside this game (null: none). */
  hosted: DesktopOnlineState['hosted'] = null;
  /** The games on the local network, while somebody looks. */
  games: readonly OnlineGameFound[] = Object.freeze([]);
  private game: Pick<OnlineControl, 'hosted' | 'found'> | null = null;
  /** How the game joins the server it asked for, once that is open. */
  private to: Omit<JoinOptions, 'address'> | null = null;
  private readonly seekers = new Set<GameSeeker>();
  /** The last question's number: an answer to an earlier one is out of date. */
  private asked = 0;
  private disposed = false;

  /** `desktop` asks the program around the page (what follows `?` in the request); `build`: the only one that can be joined. */
  constructor(
    private readonly desktop: (query: string) => Promise<DesktopOnlineState>,
    private readonly build: string,
    private readonly clock: Pick<LinkClock, 'after'> = threadLinkClock,
  ) {}

  /** The game runs: it is told from here on. A server left over from a page before this one is nobody's. */
  begin(game: Pick<OnlineControl, 'hosted' | 'found'>): void {
    this.game = game;
    this.ask({ stop: true });
  }

  /** Start a server beside this game and join it, the players here called `names` (absent: as they are in the game). */
  host(options: OnlineHostOptions, names?: readonly string[]): void {
    this.to = { password: options.password ?? '', ...(names !== undefined ? { names } : {}) };
    this.heard({ hosted: { state: 'starting', port: 0, message: '', addresses: [] }, games: this.games });
    this.ask({ host: { ...options } });
  }

  stop(): void {
    this.to = null;
    this.ask({ stop: true });
  }

  find(on: boolean): void {
    this.look('game', on);
  }

  /** Somebody looks for games, or does no longer. */
  look(who: GameSeeker, on: boolean): void {
    if (this.seekers.has(who) === on) return;
    const before = this.seekers.size;
    if (on) this.seekers.add(who);
    else this.seekers.delete(who);
    // Whoever looks too now is told what is known already.
    if (on && who === 'game') this.game?.found(this.games);
    if ((before === 0) !== (this.seekers.size === 0)) this.ask({ look: this.seekers.size > 0 ? this.build : '' });
  }

  dispose(): void {
    this.disposed = true;
    this.game = null;
  }

  private ask(what: DesktopOnlineAsk): void {
    const number = (this.asked += 1);
    this.desktop(desktopOnlineQuery(what)).then(
      (state) => this.answered(number, state),
      (e: unknown) => {
        const message = `The game around this page does not answer: ${e instanceof Error ? e.message : String(e)}`;
        this.answered(number, this.hosted?.state === 'starting' ? { hosted: { state: 'failed', port: 0, message, addresses: [] }, games: this.games } : { hosted: this.hosted, games: this.games });
      },
    );
  }

  private answered(number: number, state: DesktopOnlineState): void {
    if (this.disposed || number !== this.asked) return;
    this.heard(state);
    const wait = this.hosted?.state === 'starting' ? STARTING_MS : this.seekers.size > 0 ? LOOKING_MS : this.hosted?.state === 'open' ? OPEN_MS : null;
    if (wait !== null) this.clock.after(wait, () => void (!this.disposed && number === this.asked && this.ask({})));
  }

  private heard({ hosted, games }: DesktopOnlineState): void {
    if (!same(hosted, this.hosted)) {
      this.hosted = hosted;
      const to = hosted?.state === 'open' && this.to !== null ? { ...this.to, address: `127.0.0.1:${hosted.port}` } : undefined;
      if (to !== undefined) this.to = null;
      this.game?.hosted(hosted === null ? null : { state: hosted.state, port: hosted.port, message: hosted.message }, to);
    }
    if (same(games, this.games)) return;
    this.games = games;
    if (this.seekers.has('game')) this.game?.found(games);
  }
}
