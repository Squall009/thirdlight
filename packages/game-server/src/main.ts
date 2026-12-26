/**
 * The game server program. It is built once and runs every game: the
 * exported one in the `game` folder beside its own.
 *
 *     node program/server.mjs [settings file]   a dedicated server
 *     node server/server.mjs --hosted           beside the game of a player who hosts (hosted.ts)
 *
 * A dedicated server's folder has the settings file and the saves beside
 * those two. It runs until it is told to stop: typed at it, by a signal (a
 * service that is stopped, a window that is closed) or by the game itself;
 * the game is kept first.
 */
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { lanAddresses } from '@thirdlight/desktop-shell/lan';
import { SERVER_SETTINGS_FILE, serverGameOf, serverSettingsText, type ServerGame } from '@thirdlight/project-model';
import { isPlainObject } from '@thirdlight/shared';
import type { PoolWorker } from '@thirdlight/voxel';

import { serverCommand } from './console';
import { openGameFolder } from './game-folder';
import { hostLink, runHosted } from './hosted';
import { GameServer } from './server';
import { readSettingsFile } from './settings';
import { Terminal } from './terminal';
import { threadWorker } from './thread-worker';

const PROGRAM = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(PROGRAM);
const GAME = join(ROOT, 'game');
const voxelWorker = (): PoolWorker => threadWorker(join(PROGRAM, 'voxel-worker.mjs'));
/** How long a server that broke has to keep its game (ms). */
const BROKEN_MS = 5000;

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The game's name, which the export wrote beside the program (undefined: nothing says it). */
async function gameName(): Promise<string | undefined> {
  try {
    const about: unknown = JSON.parse(await readFile(join(PROGRAM, 'game.json'), 'utf8'));
    return isPlainObject(about) && typeof about['name'] === 'string' ? about['name'] : undefined;
  } catch {
    return undefined;
  }
}

/** What the log says once players can come in. */
function openLines(server: GameServer, game: ServerGame, secure: boolean): string[] {
  const { name, maxPlayers, network } = server.settings;
  const port = server.port === game.online.port ? '' : `:${server.port}`;
  const addresses = network.address !== '' ? [network.address] : lanAddresses();
  return [
    `${name} is open: up to ${maxPlayers} can play at once (port ${server.port}).`,
    ...(secure ? ['Players join by the name the certificate is for.'] : addresses.length > 0 ? [`On this network players join at ${addresses.map((a) => `${a}${port}`).join(' or ')}.`] : []),
  ];
}

async function dedicated(file: string): Promise<number> {
  let server: GameServer | null = null;
  let asked = 0;
  const stop = (): void => {
    asked += 1;
    // Asked again it does not wait for anything.
    if (server === null || asked > 1) process.exit(1);
    void server.stop();
  };
  const terminal = new Terminal(process.stdin, process.stdout, (line) => void (server === null ? undefined : serverCommand(server, line).then((lines) => terminal.answer(lines), (e) => terminal.log(messageOf(e)))), stop);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, stop);
  const log = (line: string): void => terminal.log(line);
  const broke = (e: unknown): void => {
    log(`The server broke: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    setTimeout(() => process.exit(1), BROKEN_MS);
    void Promise.resolve(server?.stop('The server had a problem.')).finally(() => process.exit(1));
  };
  process.on('uncaughtException', broke);
  process.on('unhandledRejection', broke);
  try {
    const game = await openGameFolder(GAME);
    const about = serverGameOf(game.content.manifest, await gameName());
    if (!existsSync(file)) {
      await writeFile(file, serverSettingsText(about), { flag: 'wx' });
      log(`There was no ${file}: here is a new one, with everything as the game has it.`);
    }
    const { settings, tls, notes } = await readSettingsFile(file, about);
    for (const note of notes) log(`${file}, ${note}`);
    server = await GameServer.start({ game, settings, savesFolder: join(ROOT, 'saves'), voxelWorker, log, ...(tls !== undefined ? { tls } : {}) });
    for (const line of openLines(server, about, tls !== undefined)) log(line);
  } catch (e) {
    log(messageOf(e));
    await terminal.close();
    return 1;
  }
  if (terminal.attended) terminal.answer(['Type help to see what you can do here.']);
  const why = await server.over;
  log('The server is closed.');
  await terminal.close();
  return why === 'failed' ? 1 : 0;
}

const link = process.argv.includes('--hosted') ? hostLink() : null;
if (link !== null) await runHosted(link, GAME, voxelWorker);
const code = link !== null ? 0 : await dedicated(resolve(process.argv[2] ?? join(ROOT, SERVER_SETTINGS_FILE)));
// Whatever a script of the game left open does not hold the program.
process.exit(code);
