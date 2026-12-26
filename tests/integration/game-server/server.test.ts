/**
 * A game's server as it is run: the port open on this machine, players who
 * join it over real sockets from games of their own, what its owner types,
 * and the saves it leaves on disk and goes on from.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { testTempBase } from '@thirdlight/backend/testing';
import { headlessCatchUpSeconds, JoinPort, socketTransport, type HeadlessGame } from '@thirdlight/game-host';
import { GameServer, openGameFolder, runGame, serverCommand, StepLoop } from '@thirdlight/game-server';
import { defaultServerSettings, serverGameOf, type ServerSettings } from '@thirdlight/project-model';
import { afterEach, beforeAll, afterAll, describe, expect, it } from 'vitest';

import { writeGameFolder } from '../../support/game-folder';
import { box, FRIEND, script, STAND_Y, T, type Any } from '../online/kit';

const SETTINGS = { gravity_y: -20, run_speed: 4, jump_velocity: 8, max_fall_speed: -20, max_slope_climb_deg: 45, min_slope_slide_deg: 30 };
let dir: string;
let game: string;

beforeAll(async () => {
  dir = mkdtempSync(join(testTempBase(), 'tl-server-'));
  game = join(dir, 'game');
  await writeGameFolder(game, {
    settings: SETTINGS,
    content: {
      players: { max: 4, character: 'friend' },
      prefabs: [FRIEND],
      saveSchema: { version: 1, slots: 2 },
      online: { options: [{ id: 'rounds', type: 'number', default: 3, min: 1, max: 9, whole: true }] },
    },
    entities: [box('floor', [0, -0.5, 0], [60, 0.5, 60]), { id: 'spawn-1', components: { transform: T([0, STAND_Y, 0]), playerSpawn: {} } }, { id: 'keeper', components: { transform: T([0, -5, 0]), sharing: {}, behavior: { behaviorId: 'keeper', values: {} } } }],
    scripts: {
      // Counts who came, for everybody and over every start of the server.
      keeper: script(`
        for (const p of ctx.players.joined ?? []) {
          const kept = ctx.saves.read() ?? { came: 0 };
          ctx.saves.write({ came: kept.came + 1 });
          ctx.log('info', p.name + ' is number ' + (kept.came + 1) + ' of ' + ctx.online.option('rounds'));
        }
        ctx.ui.set('came', (ctx.saves.read() ?? { came: 0 }).came);
      `),
    },
  });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const running: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
});

async function serve(saves: string, change: (s: ServerSettings) => Partial<ServerSettings> = () => ({})): Promise<{ server: GameServer; lines: string[] }> {
  const folder = await openGameFolder(game);
  const defaults = defaultServerSettings(serverGameOf(folder.content.manifest as Any, 'Meadow'));
  const settings = { ...defaults, network: { ...defaults.network, port: 0, address: '127.0.0.1' } };
  const lines: string[] = [];
  const server = await GameServer.start({ game: folder, settings: { ...settings, ...change(settings) }, rate: 30, mode: null, savesFolder: join(dir, saves), log: (line) => lines.push(line) });
  running.push(() => server.stop());
  return { server, lines };
}

interface Player {
  readonly game: HeadlessGame;
  readonly rt: Any;
  readonly view: Any;
}

/** A player's machine: the same build on its own clock. */
async function player(id: string): Promise<Player> {
  const g = await runGame(await openGameFolder(game), { online: { port: new JoinPort(socketTransport(), { port: 27_750, secureOnly: false }), playerId: id } });
  const loop = new StepLoop(60, (now) => g.frame(now, headlessCatchUpSeconds(60)));
  loop.start();
  running.push(async () => {
    loop.stop();
    await g.dispose();
  });
  return { game: g, rt: g.runtime, get view() { return (g.runtime as Any).online.view(); } };
}

const until = async (what: string, is: () => boolean, ms = 8000): Promise<void> => {
  const end = Date.now() + ms;
  while (!is()) {
    if (Date.now() > end) throw new Error(`it never happened: ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};
const join_ = (p: Player, server: GameServer, name: string, password = ''): void => {
  expect(p.rt.online.join({ address: `127.0.0.1:${server.port}`, names: [name], password })).toBeNull();
};
const playing = (p: Player): boolean => p.view.state === 'in' && p.rt.players.view().some((x: Any) => x.local && x.entityId !== null);

describe('a game server', () => {
  it('lets players in from anywhere, tells its owner who they are and does what they type', async () => {
    const { server, lines } = await serve('saves-1', () => ({ message: 'Be kind.', password: 'open sesame' }));
    const [ann, bob] = [await player('ann'), await player('bob')];
    join_(ann, server, 'Ann', 'open sesame');
    join_(bob, server, 'Bob', 'guess');
    await until('ann is in and bob is not', () => playing(ann) && bob.view.ended !== null);
    expect(bob.view.ended).toEqual({ code: 'password', message: 'That is not the password.' });
    expect(ann.view.server).toEqual({ name: 'Meadow', message: 'Be kind.' });
    join_(bob, server, 'Bob', 'open sesame');
    await until('bob is in too', () => playing(bob) && ann.rt.players.view().length === 2);
    await until('their pings are known', () => server.seats().every((s) => s.ping !== null));
    expect(ann.rt.uiView().model.came).toBe(2);
    const said = async (line: string): Promise<string> => (await serverCommand(server, line)).join('\n');
    expect((await said('players')).replace(/\d+ ms/g, '? ms')).toBe('   1  Ann  ? ms  from this machine\n   2  Bob  ? ms  from this machine');
    expect(await said('say Dinner in five minutes')).toBe('Everybody sees it.');
    await until('they read it', () => [ann, bob].every((p) => p.view.said?.text === 'Dinner in five minutes'));
    expect(await said('kick nobody')).toBe('There is no player "nobody" (type players to see who is here).');
    expect(await said('kick b that will do')).toBe('');
    await until('bob is out', () => bob.view.state === 'alone');
    expect(bob.view.ended).toEqual({ code: 'kicked', message: 'that will do' });
    expect(server.seats().map((s) => s.name)).toEqual(['Ann']);
    expect(await said('ban 1')).toBe('');
    await until('ann is out', () => ann.view.state === 'alone');
    join_(ann, server, 'Ann', 'open sesame');
    await until('ann stays out', () => ann.view.ended?.code === 'banned');
    expect(await said('fly')).toBe('There is no command "fly". Type help for a list.');
    expect(await said('')).toBe('');
    expect((await said('help')).split('\n')[0]).toMatch(/^ {2}players +who is here, with their numbers$/);
    expect(await said('status')).toMatch(/^ {2}0 of 4 players\n {2}running for \d+ min, \d+ MB of memory\n {2}a frame takes [\d.]+ ms of the 16\.7 ms it has \(/);
    expect(lines).toEqual([
      'Bob was not let in: That is not the password.',
      'Ann joined',
      'keeper: Ann is number 1 of 3',
      'Bob joined',
      'keeper: Bob is number 2 of 3',
      'Bob left (that will do)',
      // Whoever is banned may knock as often as they like: the log says no more of them.
      'Ann left (You were removed from the game.)',
    ]);
  });

  it('keeps the game when the last player leaves, rests, and goes on from there the next time', async () => {
    const file = join(dir, 'saves-2', 'server-slot-1.json');
    const { server, lines } = await serve('saves-2');
    const ann = await player('ann');
    await until('it rests: nobody is there', () => server.resting);
    expect(existsSync(join(dir, 'saves-2'))).toBe(false);
    join_(ann, server, 'Ann');
    await until('it wakes for her', () => playing(ann));
    expect(server.resting).toBe(false);
    ann.rt.online.leave();
    await until('the game is kept and rests', () => server.resting && existsSync(file));
    await server.stop();
    expect(await server.over).toBe('stopped');
    // The next start goes on from it: Bob is number two.
    const { server: next, lines: nextLines } = await serve('saves-2');
    const bob = await player('bob');
    join_(bob, next, 'Bob');
    await until('bob is counted', () => nextLines.some((l) => l.startsWith('keeper')));
    expect(nextLines).toEqual(['The game goes on from its last save.', 'Bob joined', 'keeper: Bob is number 2 of 3']);
    // Stopping keeps what was played since.
    await next.stop('Good night.');
    await until('bob hears it', () => bob.view.ended !== null);
    expect(bob.view.ended).toEqual({ code: 'closed', message: 'Good night.' });
    expect(JSON.parse(JSON.parse(readFileSync(file, 'utf8')).body).doc).toEqual({ came: 2 });
    // Afresh when the settings say so; a save that cannot be read is never written over.
    const { lines: afresh } = await serve('saves-2', (s) => ({ saves: { ...s.saves, continue: false } }));
    expect(afresh).toEqual([]);
    writeFileSync(file, '{ "meta": "');
    await expect(serve('saves-2')).rejects.toThrow(`the save in ${file} cannot be continued: `);
    expect(readFileSync(file, 'utf8')).toBe('{ "meta": "');
    expect(lines.filter((l) => l.includes('saved'))).toEqual([]);
  });

  it('hands out the web version of the game, which joins it', async () => {
    const { server } = await serve('saves-3');
    const at = `http://127.0.0.1:${server.port}`;
    const root = await fetch(`${at}/`, { redirect: 'manual' });
    expect([root.status, root.headers.get('location')]).toEqual([302, '/?join']);
    const manifest = await fetch(`${at}/manifest.json`);
    expect(await manifest.text()).toBe(readFileSync(join(game, 'manifest.json'), 'utf8'));
    expect([manifest.headers.get('content-type'), manifest.headers.get('content-encoding'), manifest.headers.get('cache-control'), manifest.headers.get('cross-origin-opener-policy')]).toEqual(['application/json', 'gzip', 'no-cache', 'same-origin']);
    const etag = manifest.headers.get('etag')!;
    expect((await fetch(`${at}/manifest.json`, { headers: { 'if-none-match': etag } })).status).toBe(304);
    // A file named by what is in it is kept for good.
    const { catalog } = (await (await fetch(`${at}/manifest.json`)).json()) as Any;
    expect((await fetch(`${at}/${catalog.path}`)).headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect((await fetch(`${at}/%2e%2e/saves-2/server-slot-1.json`)).status).toBeGreaterThanOrEqual(400);
    const { server: plain } = await serve('saves-3', (s) => ({ network: { ...s.network, web: false } }));
    expect((await fetch(`http://127.0.0.1:${plain.port}/manifest.json`)).status).toBe(404);
  });
});
