/**
 * A page's game at a server: its simulation runs in a worker, which holds the
 * socket, and the page sees and steers it through its mirror. The server and
 * the other player are real ones, over real sockets.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { testTempBase } from '@thirdlight/backend/testing';
import { moduleIdsOf, onlineBuildOf, physicsConfigOf, runtimeSnapshotOf, startRemoteSimulation } from '@thirdlight/game-host';
import { openGameFolder } from '@thirdlight/game-server';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { writeGameFolder } from '../../support/game-folder';
import { startNodeSimWorker } from '../m22-worker/harness';
import { box, FRIEND, STAND_Y, stick, T, type Any } from '../online/kit';
import { endAll, ends, Player, serveGame, until } from './kit';

let dir: string;
let game: string;
beforeAll(async () => {
  dir = mkdtempSync(join(testTempBase(), 'tl-page-'));
  game = join(dir, 'game');
  await writeGameFolder(game, {
    settings: { gravity_y: -20, run_speed: 4, jump_velocity: 8, max_fall_speed: -20, max_slope_climb_deg: 45, min_slope_slide_deg: 30 },
    content: { players: { max: 4, character: 'friend' }, prefabs: [FRIEND], online: {} },
    entities: [box('floor', [0, -0.5, 0], [60, 0.5, 60]), { id: 'spawn-1', components: { transform: T([0, STAND_Y, 0]), playerSpawn: {} } }],
  });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(endAll);

/** The page of a player: the build's game with its simulation in a worker, a frame at a time as a display would ask for them. */
async function openPage(): Promise<{ readonly rt: Any; hold: Record<string, Any> }> {
  const folder = await openGameFolder(game);
  const { manifest } = folder.content;
  const { snapshot } = runtimeSnapshotOf({ snapshotId: manifest.snapshotId, projectId: manifest.projectId, revision: manifest.revision, scene: folder.scene } as Any, folder.content, null);
  const page = { rt: null as Any, hold: {} as Record<string, Any> };
  const remote = await startRemoteSimulation({
    worker: await startNodeSimWorker(),
    init: {
      snapshot,
      settings: manifest.settings,
      physics: physicsConfigOf(manifest, snapshot) as Any,
      behaviors: { rows: [], urls: {}, enginePins: [] },
      modules: moduleIdsOf(manifest),
      online: { build: onlineBuildOf(manifest), port: 27_750, secureOnly: false, options: {}, canHost: false, playerId: 'ann' },
    },
    input: { sample: (stepIndex) => ({ stepIndex, actions: { ...page.hold } }) as Any },
    driver: 'manual',
  });
  page.rt = remote.runtimeFactory(() => undefined).runtime;
  let open = true;
  const frames = (async () => {
    while (open) {
      await remote.tick(performance.now() / 1000);
      await new Promise((r) => setTimeout(r, 10));
    }
  })();
  ends.push(async () => {
    open = false;
    await frames;
    await remote.dispose();
  });
  return page;
}

describe('a page whose game runs in a worker', () => {
  it('is let in with the password, plays with the others and goes back to its own game', async () => {
    const { server, lines } = await serveGame(game, join(dir, 'saves'), () => ({ password: 'open sesame' }));
    const address = `127.0.0.1:${server.port}`;
    const [ann, bob] = [await openPage(), await Player.at(game, 'Bob')];
    await bob.play(address, 'open sesame');
    const view = (): Any => ann.rt.online.view();
    const where = (rt: Any, name: string): number | null => {
      const id = rt.players.view().find((p: Any) => p.name === name)?.entityId ?? null;
      const at = [0, 0, 0];
      return id !== null && rt.readInterpolated(id, at, [0, 0, 0, 1], [1, 1, 1]) === true ? at[0]! : null;
    };

    expect(ann.rt.online.join({ address, names: ['Ann'], password: 'guess' })).toBeNull();
    await until(() => `the page hears why not: ${JSON.stringify(view())}`, () => view().ended !== null);
    expect(view()).toMatchObject({ state: 'alone', ended: { code: 'password', message: 'That is not the password.' } });

    ann.rt.online.join({ address, names: ['Ann'], password: 'open sesame' });
    await until(() => `the page is in: ${JSON.stringify(view())}`, () => view().state === 'in' && ann.rt.players.view().length === 2);
    expect(view().server).toEqual({ name: 'Meadow', message: '' });
    expect(ann.rt.players.view().map((p: Any) => [p.name, p.local])).toEqual([['Bob', false], ['Ann', true]]);

    // What the page's player presses moves them at the other player's machine, and the other way round.
    await until('both are drawn at the page', () => where(ann.rt, 'Ann') !== null && where(ann.rt, 'Bob') !== null);
    const from = where(bob.rt, 'Ann')!;
    ann.hold = { move: stick(1) };
    await until('Bob sees Ann walk', () => where(bob.rt, 'Ann')! > from + 2);
    ann.hold = {};
    expect(where(ann.rt, 'Ann')).toBeGreaterThan(from + 1);
    expect(where(ann.rt, 'Bob')).toBeLessThan(from + 1);

    ann.rt.online.leave();
    await until('the page is on its own again', () => view().state === 'alone' && ann.rt.players.view().length === 1);
    await until('the server knows', () => server.seats().length === 1);
    expect(lines).toEqual(['Bob joined', 'Ann was not let in: That is not the password.', 'Ann joined', 'Ann left (left)']);
  });
});
