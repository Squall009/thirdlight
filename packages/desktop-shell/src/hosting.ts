/**
 * Playing with others from a desktop build: the game's server when the
 * player hosts, in a process of its own beside the window, and the search for
 * the games others host on the local network.
 *
 * The page asks with plain requests at its own origin (`ONLINE_REQUEST`), and
 * every answer is how things stand after it (`HostingState`); nothing else of
 * the machine is within its reach. The server is the same program a dedicated
 * server runs; it is told what to do and tells how it goes in messages
 * (`HostOrder`, `HostReport`).
 *
 * Free of Electron: the process is started by a function the shell's main
 * module gives.
 */
import type { LanFound } from './lan';

/** What the page asks at, below the game's origin. */
export const ONLINE_REQUEST = 'desktop/online';

/** What a server is told. */
export type HostOrder =
  /** `name`: the game's; `saves`: the folder its saves are in; `settings`: what the player chose (`hostedServerSettings` reads it). */
  | { readonly op: 'start'; readonly name: string; readonly saves: string; readonly settings: Readonly<Record<string, unknown>> }
  | { readonly op: 'stop' };

/** What a server tells. It ends by itself after `failed` and `over`. */
export type HostReport =
  | { readonly op: 'open'; readonly port: number }
  | { readonly op: 'failed'; readonly message: string }
  | { readonly op: 'over' }
  | { readonly op: 'log'; readonly line: string };

/** A server's process. */
export interface HostProcess {
  tell(order: HostOrder): void;
  /** `gone`: it ended, with this exit code. */
  listen(report: (r: HostReport) => void, gone: (code: number) => void): void;
  kill(): void;
}

/** A game on the local network, as the page lists it. */
export interface HostingGame {
  readonly name: string;
  readonly address: string;
  readonly players: number;
  readonly maxPlayers: number;
  readonly locked: boolean;
  readonly fits: boolean;
}

export interface HostingState {
  /** The server this game started (null: none). */
  readonly hosted: { readonly state: 'starting' | 'open' | 'failed'; readonly port: number; readonly message: string } | null;
  readonly games: readonly HostingGame[];
}

/** How long a server that was told to stop has to keep its game (ms). */
const STOP_MS = 8000;

export interface HostingOptions {
  /** Starts the server's process. */
  readonly start: () => HostProcess;
  /** Looks for games on the local network (`lookOnLan`); resolves to what stops it. */
  readonly look: (changed: (games: readonly LanFound[]) => void) => Promise<() => void>;
  readonly name: string;
  readonly saves: string;
  readonly log: (line: string) => void;
}

export class Hosting {
  private hosted: HostingState['hosted'] = null;
  private process: HostProcess | null = null;
  /** The server that was told to stop, until it is gone. */
  private leaving: Promise<void> = Promise.resolve();
  private found: readonly LanFound[] = [];
  /** The build whose games are looked for (null: nobody looks), and what stops the search. */
  private build: string | null = null;
  private search: Promise<(() => void) | null> = Promise.resolve(null);

  constructor(private readonly o: HostingOptions) {}

  /** Answer one request: what is after `?` in it. */
  ask(query: string): HostingState {
    const q = new URLSearchParams(query);
    const host = q.get('host');
    const look = q.get('look');
    if (host !== null) this.host(host);
    else if (q.has('stop')) void this.stop();
    else if (look !== null) this.look(look === '' ? null : look);
    return this.state;
  }

  get state(): HostingState {
    const { build } = this;
    return { hosted: this.hosted, games: build === null ? [] : this.found.map((g) => ({ name: g.name, address: g.address, players: g.players, maxPlayers: g.maxPlayers, locked: g.locked, fits: g.build === build })) };
  }

  /** The program ends: whoever plays here is told, and the game is kept. */
  async end(): Promise<void> {
    this.look(null);
    await this.stop();
  }

  private host(text: string): void {
    if (this.process !== null) return;
    let settings: unknown;
    try {
      settings = JSON.parse(text);
    } catch {
      settings = null;
    }
    if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) return this.failed('The game could not be hosted: its settings are not readable.');
    const mine = { state: 'starting', port: 0, message: '' } as const;
    this.hosted = mine;
    // The one before keeps its game first: the next goes on from there.
    void this.leaving.then(() => {
      if (this.hosted === mine) this.begin(settings as Record<string, unknown>);
    });
  }

  private begin(settings: Readonly<Record<string, unknown>>): void {
    let server: HostProcess;
    try {
      server = this.o.start();
    } catch (e) {
      return this.failed(`The game could not be hosted: ${e instanceof Error ? e.message : String(e)}`);
    }
    this.process = server;
    const mine = (): boolean => this.process === server;
    server.listen(
      (r) => {
        if (r.op === 'log') this.o.log(`server: ${r.line}`);
        else if (!mine()) return;
        else if (r.op === 'open') this.hosted = { state: 'open', port: r.port, message: '' };
        else if (r.op === 'failed') this.failed(r.message);
      },
      (code) => {
        if (!mine()) return;
        this.process = null;
        if (this.hosted?.state === 'starting') this.failed(`The game could not be hosted: its server ended at once (${code}).`);
        else if (this.hosted?.state === 'open') this.hosted = null;
      },
    );
    server.tell({ op: 'start', name: this.o.name, saves: this.o.saves, settings });
  }

  private failed(message: string): void {
    this.o.log(message);
    this.hosted = { state: 'failed', port: 0, message };
  }

  private stop(): Promise<void> {
    const server = this.process;
    this.hosted = null;
    this.process = null;
    if (server === null) return this.leaving;
    this.leaving = new Promise((resolve) => {
      const late = setTimeout(() => server.kill(), STOP_MS);
      server.listen(
        () => undefined,
        () => {
          clearTimeout(late);
          resolve();
        },
      );
      server.tell({ op: 'stop' });
    });
    return this.leaving;
  }

  private look(build: string | null): void {
    if ((build === null) === (this.build === null)) return void (this.build = build);
    this.build = build;
    this.found = [];
    this.search = this.search.then(async (stop) => {
      stop?.();
      // Asked for and called off again before it was its turn.
      if (this.build === null) return null;
      try {
        return await this.o.look((games) => (this.found = games));
      } catch (e) {
        this.o.log(`games on the local network cannot be looked for: ${e instanceof Error ? e.message : String(e)}`);
        return null;
      }
    });
  }
}
