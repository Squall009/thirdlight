/**
 * A dedicated server from start to finish: a project made a game that is
 * played online, exported through the route with its server and its desktop
 * build, both unpacked as the people who get them do; the server started by its
 * start script, its web version read, joined from the desktop build's copy of
 * the game, and stopped. In place of the release's Node stands a script that
 * runs this one (the unit tests take the real layout of a release apart).
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { testTempBase } from '@thirdlight/backend/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { electronZipName } from '../../../packages/backend/src/desktop/cache';
import { fakeElectronZip, fakeNodeRelease, fakePin } from '../../../packages/backend/src/desktop/fixtures';
import { api, startBackend, type TestBackend } from '../../../packages/backend/src/test-helpers';
import { mustCommand, type CommandRoute } from '../../support/commands';
import { STAND_Y, type Any } from '../online/kit';
import { endAll, Player, Running } from './kit';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const PID = 'demo-0001';
const VERSION = '9.9.6';
const PORT = 20_000 + (process.pid % 20_000);
const ONLINE = { port: PORT, options: [{ id: 'rounds', type: 'number', default: 3, min: 1, max: 9, whole: true, label: 'Rounds', help: 'How many rounds a game has.' }] };

let root: string;
let tb: TestBackend;
let route: CommandRoute;
const at = (...p: string[]): string => join(root, ...p);

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-packed-server-'));
  const electron = { 'linux-x64': await fakeElectronZip('linux-x64') };
  mkdirSync(at('cache', VERSION), { recursive: true });
  writeFileSync(at('cache', VERSION, electronZipName(VERSION, 'linux-x64')), electron['linux-x64']);
  const node = new TextEncoder().encode(`#!/bin/sh\nexec "${process.execPath}" "$@"\n`);
  const serverNodePin = await fakeNodeRelease(at('cache', 'node'), VERSION, node, ['linux-x64']);
  mkdirSync(at('exports'));
  tb = await startBackend({ exportRoot: at('exports'), engineRoot: REPO, desktopCacheRoot: at('cache'), desktopElectronPin: fakePin(VERSION, electron), serverNodePin });
  route = { projectId: PID, command: async (body) => (await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body, token: tb.adminToken, origin: null })).json as Record<string, unknown> };
  const create = async (name: string, position: number[], components: Record<string, unknown>): Promise<string> =>
    (await mustCommand(route, 'createEntity', { kind: 'group', name, sceneId: 'scene-main', transform: { position }, components }))['createdId'] as string;
  await create('Floor', [0, -0.5, 0], { collider: { shape: { type: 'box', hx: 60, hy: 0.5, hz: 60 } } });
  await create('Start', [0, STAND_Y, 0], { playerSpawn: {} });
  const hero = await create('Hero', [9, STAND_Y, 9], { controller: {} });
  await mustCommand(route, 'createPrefab', { prefabId: 'hero', displayName: 'Hero', sourceEntityId: hero });
  await mustCommand(route, 'deleteEntity', { entityId: hero });
  await mustCommand(route, 'setPlayers', { players: { max: 4, character: 'hero' } });
}, 120_000);
afterAll(async () => {
  await tb?.teardown();
  rmSync(root, { recursive: true, force: true });
});
afterEach(endAll);

const exported = async (asked: Record<string, unknown>): Promise<{ status: number; json: Any }> => api(`${tb.authUrl}/api/v1/admin/projects/${PID}/export`, { body: asked, token: tb.adminToken, origin: null });

/** A build as it comes out of the archive the editor downloads; answers its folder. */
async function unpacked(file: string, into: string): Promise<string> {
  const res = await fetch(`${tb.authUrl}/api/v1/projects/${PID}/exports/desktop/${encodeURIComponent(file)}`, { headers: { authorization: `Bearer ${tb.authToken}` } });
  expect(res.status).toBe(200);
  mkdirSync(at(into));
  writeFileSync(at(into, 'build.tar.gz'), new Uint8Array(await res.arrayBuffer()));
  execFileSync('tar', ['-xzf', 'build.tar.gz'], { cwd: at(into) });
  const top = execFileSync('tar', ['-tzf', 'build.tar.gz'], { cwd: at(into) }).toString().split('/')[0]!;
  return at(into, top);
}

describe('a dedicated server', () => {
  it('is not made of a game for one machine, and the web export stands', async () => {
    const r = await exported({ server: { platforms: ['linux-x64'] } });
    expect([r.status, r.json.error.code, r.json.error.reason]).toEqual([503, 'server_package_failed', 'server_not_online']);
    expect(r.json).toMatchObject({ ok: false, server: [], pruned: [] });
    expect(JSON.parse(readFileSync(at('exports', r.json.outputDir as string, 'manifest.json'), 'utf8')).projectId).toBe(PID);
  }, 240_000);

  it('is exported, unpacked, started, joined by the game exported with it, and stopped', async () => {
    await mustCommand(route, 'setOnline', { online: ONLINE });
    const r = await exported({ desktop: { platforms: ['linux-x64'] }, server: { platforms: ['linux-x64'] } });
    expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
    const [desktop, server] = [r.json.desktop[0].file as string, r.json.server[0].file as string];
    const listed = (await api(`${tb.authUrl}/api/v1/projects/${PID}/exports`, { method: 'GET', token: tb.authToken })).json as Any;
    expect([listed.desktop, listed.server].map((l: Any[]) => l.map((b) => [b.file, b.platform]))).toEqual([[[desktop, 'linux-x64']], [[server, 'linux-x64']]]);

    const folder = await unpacked(server, 'server');
    const settings = readFileSync(join(folder, 'server.toml'), 'utf8');
    expect(settings).toMatch(/^# Rounds: How many rounds a game has\.$/m);
    writeFileSync(join(folder, 'server.toml'), settings.replace(/^name = .*$/m, 'name = "Upstairs"'));
    const running = new Running(spawn(join(folder, 'start.sh'), [], { cwd: '/', stdio: ['pipe', 'pipe', 'pipe'] }));
    await running.says('Upstairs is open');
    expect(running.lines[0]).toBe(`Upstairs is open: up to 4 can play at once (port ${PORT}).`);

    // Its web version is the export's, page and all.
    const page = await fetch(`http://127.0.0.1:${PORT}/`);
    expect([page.status, page.url]).toEqual([200, `http://127.0.0.1:${PORT}/?join`]);
    expect(await page.text()).toBe(readFileSync(at('exports', r.json.outputDir as string, 'index.html'), 'utf8'));

    // The copy of the game in the desktop build joins it.
    const ann = await Player.at(join(await unpacked(desktop, 'desktop'), 'resources/app/game'), 'Ann');
    await ann.play(`127.0.0.1:${PORT}`);
    expect(ann.view.server.name).toBe('Upstairs');
    running.process.stdin!.write('players\n');
    await running.says('from this machine');
    running.process.kill('SIGTERM');
    await running.ended();
    expect([running.code, running.lines.at(-1)]).toEqual([0, 'The server is closed.']);
  }, 240_000);
});
