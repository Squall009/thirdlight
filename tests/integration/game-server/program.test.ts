/**
 * The game server program as it ships: built, started as a process of its own
 * in a folder like a dedicated server's, with a settings file, joined over
 * the network, told what to do at its terminal and by signals; and started by
 * a game whose player hosts.
 */
import { fork, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { testTempBase } from '@thirdlight/backend/testing';
import type { HostReport } from '@thirdlight/desktop-shell/hosting';
import { lookOnLan, type LanFound } from '@thirdlight/desktop-shell/lan';
import { onlineBuildOf } from '@thirdlight/game-host';
import { openGameFolder } from '@thirdlight/game-server';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { buildGameServer, foreignServerImports } from '../../../tools/game-server.mjs';
import { writeGameFolder } from '../../support/game-folder';
import { box, FRIEND, script, STAND_Y, T, type Any } from '../online/kit';
import { endAll, ends, Player, Running, until } from './kit';

let root: string;
const at = (...p: string[]): string => join(root, ...p);
/** A port of this test's own, for the players and for the search on the network. */
const PORT = 20_000 + (process.pid % 20_000);

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-program-'));
  const built = await buildGameServer(resolve(import.meta.dirname, '../../..'), at('program'));
  expect(foreignServerImports(built.metafile as Any)).toEqual([]);
  mkdirSync(at('game'), { recursive: true });
  writeFileSync(at('program', 'game.json'), '{"name":"Meadow"}');
  writeFileSync(at('game', 'package.json'), '{"type":"module"}');
  await writeGameFolder(at('game'), {
    settings: { gravity_y: -20, run_speed: 4, jump_velocity: 8, max_fall_speed: -20, max_slope_climb_deg: 45, min_slope_slide_deg: 30 },
    content: {
      players: { max: 4, character: 'friend' },
      prefabs: [FRIEND],
      saveSchema: { version: 1, slots: 2 },
      online: { port: PORT, options: [{ id: 'rounds', type: 'number', default: 3, min: 1, max: 9, whole: true }] },
    },
    entities: [box('floor', [0, -0.5, 0], [60, 0.5, 60]), { id: 'spawn-1', components: { transform: T([0, STAND_Y, 0]), playerSpawn: {} } }, { id: 'keeper', components: { transform: T([0, -5, 0]), sharing: {}, behavior: { behaviorId: 'keeper', values: {} } } }],
    scripts: {
      keeper: script(`for (const p of ctx.players.joined ?? []) {
        const came = (ctx.saves.read() ?? { came: 0 }).came + 1;
        ctx.saves.write({ came });
        ctx.log('info', p.name + ' is number ' + came + ' of ' + ctx.online.option('rounds'));
      }`),
    },
  });
}, 60_000);
afterAll(() => rmSync(root, { recursive: true, force: true }));

afterEach(endAll);

const start = (...args: string[]): Running => new Running(spawn(process.execPath, [at('program', 'server.mjs'), ...args], { cwd: '/', stdio: ['pipe', 'pipe', 'pipe'] }));

describe('the game server program', () => {
  it('runs a dedicated server by its settings file, does what is typed and keeps the game', async () => {
    // Without a settings file it writes one for this game.
    const first = start();
    await first.says('Meadow is open');
    expect(first.lines[0]).toBe(`There was no ${at('server.toml')}: here is a new one, with everything as the game has it.`);
    expect(first.lines[1]).toBe(`Meadow is open: up to 4 can play at once (port ${PORT}).`);
    first.process.stdin!.write('stop\n');
    await first.ended();
    expect([first.code, first.lines.at(-1)]).toEqual([0, 'The server is closed.']);
    // Nobody played: there is nothing to keep.
    expect(existsSync(at('saves'))).toBe(false);

    const text = readFileSync(at('server.toml'), 'utf8');
    writeFileSync(at('server.toml'), text.replace(/^name = .*$/m, 'name = "Night shift"').replace(/^password = .*$/m, 'password = "sesame"').replace(/^rounds = .*$/m, 'rounds = 7'));
    const server = start();
    await server.says('Night shift is open');
    const ann = await Player.at(at('game'), 'Ann');
    await ann.play(`127.0.0.1:${PORT}`, 'sesame');
    expect(ann.view.server.name).toBe('Night shift');
    await server.says('Ann is number 1 of 7');
    server.process.stdin!.write('players\nsay hello\n');
    await server.says('Everybody sees it.');
    expect(server.lines.some((l) => /^ {3}1 {2}Ann/.test(l))).toBe(true);
    // A service is stopped by a signal.
    server.process.kill('SIGTERM');
    await server.ended();
    expect(server.code).toBe(0);
    await until(() => JSON.stringify(ann.view), () => ann.view.ended !== null);
    expect(ann.view.ended.message).toBe('The server was closed.');
    expect(existsSync(at('saves', 'server-slot-1.json'))).toBe(true);

    const again = start();
    await again.says('Night shift is open');
    expect(again.lines[0]).toBe('The game goes on from its last save.');
    await (await Player.at(at('game'), 'Bob')).play(`127.0.0.1:${PORT}`, 'sesame');
    await again.says('Bob is number 2 of 7');
  }, 60_000);

  it('says what is wrong and ends when it cannot start', async () => {
    const other = at('other.toml');
    writeFileSync(other, 'pasword = "x"\n[network]\nport = "many"\n');
    const wrong = start(other);
    await wrong.ended();
    expect([wrong.code, wrong.lines]).toEqual([1, [`${other} is not in order:`, '      line 1: there is no setting pasword; password is one', '      line 3: port: it is a whole number from 1 to 65535']]);
  });

  it('runs beside the game of a player who hosts, is found on the network and ends with it', async () => {
    const reports: HostReport[] = [];
    const host = new Running(fork(at('program', 'server.mjs'), ['--hosted'], { cwd: '/', silent: true }));
    host.process.on('message', (m) => reports.push(m as HostReport));
    host.process.send({ op: 'start', name: 'Meadow', saves: at('hosted'), settings: { name: 'Ann', maxPlayers: 3, options: { rounds: 5 } } });
    const open = (): Any => reports.find((r) => r.op === 'open');
    await until(() => JSON.stringify(reports) + host.out, () => open() !== undefined);
    expect(open().port).toBe(PORT);
    let games: readonly LanFound[] = [];
    const stop = await lookOnLan(PORT, 'game-0001', (g) => (games = g), { askMs: 50 });
    ends.push(async () => stop());
    await until(() => 'the game is found', () => games.length > 0);
    const build = onlineBuildOf((await openGameFolder(at('game'))).content.manifest);
    expect(games).toEqual([{ name: 'Ann', address: `127.0.0.1:${PORT}`, players: 0, maxPlayers: 3, locked: false, port: PORT, build }]);
    // A second one at the same machine takes another port.
    const second = new Running(fork(at('program', 'server.mjs'), ['--hosted'], { cwd: '/', silent: true }));
    const answers: HostReport[] = [];
    second.process.on('message', (m) => answers.push(m as HostReport));
    second.process.send({ op: 'start', name: 'Meadow', saves: at('hosted-2'), settings: {} });
    await until(() => JSON.stringify(answers) + second.out, () => answers.some((r) => r.op === 'open'));
    expect((answers.find((r) => r.op === 'open') as Any).port).not.toBe(PORT);
    // One is told to stop, the other's game is gone.
    second.process.send({ op: 'stop' });
    host.process.disconnect();
    await Promise.all([second.ended(), host.ended()]);
    expect([second.code, host.code, answers.at(-1)]).toEqual([0, 0, { op: 'over' }]);
  }, 60_000);
});
