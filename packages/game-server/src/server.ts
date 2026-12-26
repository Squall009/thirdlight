/**
 * A game's server: the game's simulation with nobody at it, the port players
 * come in by, its saves, and the clock that drives them. Everything whoever
 * runs it can ask of it is here (`console.ts` reads their words); its
 * settings are read before (`settings.ts`).
 *
 * While nobody is there the game stands still when the settings say so: the
 * clock goes on, but no step is made until somebody knocks. It keeps the game
 * every few minutes while somebody plays, when the last player leaves and
 * when it stops.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { headlessCatchUpSeconds, onlineBuildOf, type HeadlessGame } from '@thirdlight/game-host';
import { answerLan } from '@thirdlight/desktop-shell/lan';
import { resolveOnline, type ServerSettings } from '@thirdlight/project-model';
import { SCRIPT_ERROR_PROBLEM, type OnlineSeat } from '@thirdlight/runtime';
import type { PoolWorker } from '@thirdlight/voxel';

import { diskSaveBackend, saveFileOf } from './disk-saves';
import type { GameFolder } from './game-folder';
import { GameLines } from './game-lines';
import { Listener, type ListenerOptions } from './listener';
import { runGame } from './run-game';
import { StepLoop } from './step-loop';
import { webGame } from './web-game';

/** Frames a second: each makes the steps that are due. As a screen's: what comes in and goes out waits no longer than there. */
const FRAMES_PER_SECOND = 60;
/** How long nobody has to be there before the game is kept and may stand still (ms): what a leaving player left behind has settled then. */
const EMPTY_MS = 2000;
/** A save that failed with nobody there is tried again after this (ms). */
const AGAIN_MS = 60_000;
/** The saves of the server are its own: a game a player hosts keeps them beside those they play alone with. */
const SAVES_OF = 'server';

export interface GameServerOptions {
  readonly game: GameFolder;
  readonly settings: ServerSettings;
  /** Any free port will do when the settings' one is taken. */
  readonly orAnyPort?: boolean;
  /** Where the saves are kept (made with the first one). */
  readonly savesFolder: string;
  /** The certificate and its key, read from their files. */
  readonly tls?: ListenerOptions['tls'];
  /** Starts one voxel worker thread (absent: a game with voxel worlds is refused). */
  readonly voxelWorker?: () => PoolWorker;
  /** A line of the server's log. */
  readonly log: (line: string) => void;
}

/** Why a server is over: it was stopped, a script of the game ended it, or the game broke. */
export type ServerEnd = 'stopped' | 'quit' | 'failed';

/** A player's place on the server. */
export interface ServerSeat extends OnlineSeat {
  /** Where they connect from ('': this machine). */
  readonly address: string;
}

export class GameServer {
  /** Once it is over, why. */
  readonly over: Promise<ServerEnd>;
  private ended!: (why: ServerEnd) => void;
  private readonly loop = new StepLoop(FRAMES_PER_SECOND, (now) => this.frame(now * 1000));
  private readonly lines: GameLines;
  /** Since when nobody is there (ms; null: somebody is). */
  private emptyAt: number | null = null;
  /** The game stands still. */
  private still = false;
  /** Something was played that is in no save yet; when the game was last kept, and when that last failed (ms). */
  private played = false;
  private keptAt = 0;
  private failedAt = -Infinity;
  private stopping: Promise<void> | null = null;
  /** Ends the answers to whoever looks for games on the local network (null: it does not answer). */
  private hide: (() => void) | null = null;

  private constructor(private readonly o: GameServerOptions, private readonly game: HeadlessGame, private readonly listener: Listener) {
    this.over = new Promise((resolve) => (this.ended = resolve));
    this.lines = new GameLines(game.runtime, o.log);
    // Whoever knocks wakes the game.
    listener.knocked = () => void (this.still = false);
  }

  /** Start a game's server; it is open once this resolves. Throws, with a line for whoever runs it, when it cannot start. */
  static async start(o: GameServerOptions): Promise<GameServer> {
    const { settings, game: folder, log } = o;
    const { network, saves } = settings;
    const { manifest } = folder.content;
    const online = resolveOnline(manifest.online ?? {});
    const listener = new Listener({
      port: network.port,
      address: network.address,
      maxPlayers: settings.maxPlayers,
      log,
      ...(o.orAnyPort !== undefined ? { orAnyPort: o.orAnyPort } : {}),
      ...(o.tls !== undefined ? { tls: o.tls } : {}),
      ...(network.web ? { web: webGame(folder.root, manifest.buildId) } : {}),
    });
    const game = await runGame(folder, {
      roster: [],
      online: { port: listener, log, server: { name: settings.name, message: settings.message, password: settings.password, maxPlayers: settings.maxPlayers, options: settings.options, sendHz: online.rate } },
      saves: { backend: diskSaveBackend(o.savesFolder), namespace: SAVES_OF },
      ...(settings.scene !== null ? { startScene: settings.scene } : {}),
      ...(online.mode !== null ? { startMode: online.mode } : {}),
      ...(o.voxelWorker !== undefined ? { voxelWorker: o.voxelWorker } : {}),
      onProblem: (code, message) => {
        // A script's error is among the game's own lines; what whoever makes the game should do another way by now, Play tells them.
        if (!code.startsWith(SCRIPT_ERROR_PROBLEM) && !code.startsWith('deprecated_')) log(message);
      },
      log,
    });
    const server = new GameServer(o, game, listener);
    try {
      server.loop.start();
      if (saves.continue && game.saves !== null && existsSync(join(o.savesFolder, saveFileOf(SAVES_OF, saves.slot)))) {
        const problem = await Promise.race([game.load(saves.slot), server.over.then((why) => `the game ${why === 'quit' ? 'ended' : 'broke'} as it started`)]);
        if (problem !== null) throw new Error(`the save in ${join(o.savesFolder, saveFileOf(SAVES_OF, saves.slot))} cannot be continued: ${problem}. Move that file away, or set continue = false under [saves], to start afresh.`);
        log('The game goes on from its last save.');
      }
      await listener.listen();
      // A certificate is for a name, and a game that is found is joined by its address.
      if (network.announce && o.tls === undefined) await server.show(online.port, manifest.projectId);
    } catch (e) {
      await server.end('stopped', false);
      throw e;
    }
    return server;
  }

  /** Tell whoever looks for games on the local network of this one. */
  private async show(port: number, project: string): Promise<void> {
    const { name, password, maxPlayers } = this.o.settings;
    const build = onlineBuildOf(this.o.game.content.manifest);
    try {
      this.hide = await answerLan(port, project, () => ({ build, name, players: this.seats().length, maxPlayers, locked: password !== '', port: this.port }));
    } catch (e) {
      this.o.log(`Whoever looks for games on the local network does not find this one: UDP port ${port} could not be opened (${e instanceof Error ? e.message : String(e)}). They can still join it by its address.`);
    }
  }

  /** The port it listens at. */
  get port(): number {
    return this.listener.port;
  }

  get settings(): ServerSettings {
    return this.o.settings;
  }

  /** Whether the game stands still because nobody is there. */
  get resting(): boolean {
    return this.still;
  }

  seats(): readonly ServerSeat[] {
    return this.game.runtime.online!.seats().map((s) => ({ ...s, address: this.listener.addressOf(s.connection) ?? '' }));
  }

  /** What the frames took since the last call. */
  load(): ReturnType<StepLoop['take']> {
    return this.loop.take();
  }

  /** Words on everybody's screen. */
  say(text: string): void {
    this.game.runtime.online!.say(text);
  }

  /** Send a player away, and whoever plays at the same machine (`ban`: that machine and its address, while the server runs). */
  kick(slot: number, reason = '', ban = false): boolean {
    const seat = this.seats().find((s) => s.slot === slot);
    if (seat === undefined || !this.game.runtime.online!.kick(slot, reason, ban)) return false;
    if (ban) this.listener.ban(seat.address);
    return true;
  }

  /** Start the game over for everybody. */
  restart(): void {
    this.still = false;
    this.emptyAt = null;
    this.game.runtime.queueUiEvent!({ kind: 'restart', doc: '', widget: '', name: '' });
  }

  /** Keep the game as it is now. Resolves to why it could not be (null: it is kept). */
  async save(): Promise<string | null> {
    this.keptAt = performance.now();
    this.played = false;
    const problem = await this.game.save(this.o.settings.saves.slot, { title: this.o.settings.name.slice(0, 128) });
    if (problem === null) return null;
    this.played = true;
    this.failedAt = performance.now();
    this.o.log(`The game could not be saved: ${problem}`);
    return problem;
  }

  /** Stop: everybody is told, the game is kept, the port is closed. */
  stop(message = 'The server was closed.'): Promise<void> {
    if (!this.game.runtime.online!.idle) this.game.runtime.online!.close(message);
    return this.end('stopped', true);
  }

  private end(why: ServerEnd, keep: boolean): Promise<void> {
    this.stopping ??= (async () => {
      this.loop.stop();
      this.hide?.();
      if (keep && this.played && this.game.saves !== null) await this.save();
      await this.listener.stop();
      await this.game.dispose();
      this.lines.read(performance.now());
      this.ended(why);
    })();
    return this.stopping;
  }

  /** One frame at `now` (ms). False: there is no next one. */
  private frame(now: number): boolean {
    if (this.still) return true;
    const { game } = this;
    const goes = game.frame(now / 1000, headlessCatchUpSeconds(FRAMES_PER_SECOND));
    this.lines.read(now);
    if (!goes) {
      if (game.ended === 'quit') this.o.log('The game ended itself.');
      else this.o.log('The game broke; its last lines say why.');
      game.runtime.online!.close(game.ended === 'quit' ? 'The game is over.' : 'The server had a problem.');
      void this.end(game.ended ?? 'failed', game.ended === 'quit');
      return false;
    }
    this.keep(now);
    return true;
  }

  /** Saves on time, and rest when nobody is there. */
  private keep(now: number): void {
    const { saves, pauseWhenEmpty } = this.o.settings;
    const { runtime, saves: keeps } = this.game;
    if (!runtime.online!.idle) {
      // The minutes count from when somebody came.
      if (this.emptyAt !== null) this.keptAt = now;
      this.emptyAt = null;
      this.played ||= runtime.online!.seats().some((s) => s.playing);
      if (keeps !== null && this.played && saves.everyMinutes > 0 && now - this.keptAt >= saves.everyMinutes * 60_000) void this.save();
      return;
    }
    this.emptyAt ??= now;
    if (now - this.emptyAt < EMPTY_MS || Object.values(runtime.sceneSet!().status).includes('loading')) return;
    if (keeps !== null && this.played && now - this.failedAt > AGAIN_MS) void this.save();
    this.still = pauseWhenEmpty;
  }
}
