/**
 * What the game server's tests share: processes and what they print, and the
 * machines of players who join over the network with a build of their own.
 * Everything started here ends with `endAll`.
 */
import type { ChildProcess } from 'node:child_process';

import { headlessCatchUpSeconds, JoinPort, socketTransport, type HeadlessGame } from '@thirdlight/game-host';
import { GameServer, openGameFolder, runGame, StepLoop } from '@thirdlight/game-server';
import { defaultServerSettings, serverGameOf, type ServerSettings } from '@thirdlight/project-model';
import { expect } from 'vitest';

import type { Any } from '../online/kit';

/** What ends each thing a test started. */
export const ends: (() => Promise<void>)[] = [];
export async function endAll(): Promise<void> {
  for (const end of ends.splice(0).reverse()) await end();
}

/** Wait until something is so; `what` says what never happened. */
export async function until(what: string | (() => string), is: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!is()) {
    if (Date.now() > end) throw new Error(`it never happened: ${typeof what === 'string' ? what : what()}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** A process and what it prints, without the times. */
export class Running {
  out = '';
  code: number | null = null;
  constructor(readonly process: ChildProcess) {
    for (const s of [process.stdout, process.stderr]) s?.on('data', (d: Buffer) => (this.out += d.toString()));
    process.on('exit', (code) => (this.code = code ?? -1));
    ends.push(async () => {
      process.kill('SIGKILL');
      await this.ended();
    });
  }

  get lines(): string[] {
    return this.out.split('\n').filter((l) => l !== '').map((l) => l.replace(/^\[\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\] /, ''));
  }

  says(text: string): Promise<void> {
    return until(() => `"${text}" in\n${this.out}`, () => this.out.includes(text) || this.code !== null);
  }

  ended(): Promise<void> {
    return until(() => `the end of\n${this.out}`, () => this.code !== null);
  }
}

/** The server of the game in `folder`, called Meadow, open on this machine at a free port, and what it told its owner. */
export async function serveGame(folder: string, savesFolder: string, change: (s: ServerSettings) => Partial<ServerSettings> = () => ({})): Promise<{ server: GameServer; lines: string[] }> {
  const game = await openGameFolder(folder);
  const defaults = defaultServerSettings(serverGameOf(game.content.manifest as Any, 'Meadow'));
  const settings = { ...defaults, network: { ...defaults.network, port: 0, address: '127.0.0.1' } };
  const lines: string[] = [];
  const server = await GameServer.start({ game, settings: { ...settings, ...change(settings) }, savesFolder, log: (line) => lines.push(line) });
  ends.push(() => server.stop());
  return { server, lines };
}

/** A player's machine: a build of the game in `folder`, on its own clock. */
export class Player {
  private constructor(
    readonly game: HeadlessGame,
    readonly name: string,
  ) {}

  static async at(folder: string, name: string): Promise<Player> {
    const game = await runGame(await openGameFolder(folder), { online: { port: new JoinPort(socketTransport(), { port: 27_750, secureOnly: false }), playerId: name.toLowerCase() } });
    const loop = new StepLoop(60, (now) => game.frame(now, headlessCatchUpSeconds(60)));
    loop.start();
    ends.push(async () => {
      loop.stop();
      await game.dispose();
    });
    return new Player(game, name);
  }

  get rt(): Any {
    return this.game.runtime;
  }

  get view(): Any {
    return this.rt.online.view();
  }

  /** In a game, with a character of their own. */
  get playing(): boolean {
    return this.view.state === 'in' && this.rt.players.view().some((p: Any) => p.local && p.entityId !== null);
  }

  join(address: string, password = ''): void {
    expect(this.rt.online.join({ address, names: [this.name], password })).toBeNull();
  }

  /** Join and wait until they play. */
  async play(address: string, password = ''): Promise<void> {
    this.join(address, password);
    await until(() => `${this.name} plays: ${JSON.stringify(this.view)}`, () => this.playing);
  }
}
