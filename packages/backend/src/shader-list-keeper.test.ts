/** The keeper of the lists of shaders, with real files and a real program in place of the tool. */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { VOXEL_FAR_CACHE_BUILDING_PROBLEM } from '@thirdlight/project-model';

import { createShaderListKeeper } from './shader-list-keeper';
import { testTempBase } from './testing';

let base: string;
let keeper: ReturnType<typeof createShaderListKeeper> | undefined;
let state: { revision: number; playing: boolean; drafts: number; unbuilt: number; log: string[] };

/** Says what it was started with, and writes a list as the tool does. */
const TOOL = `
const { appendFileSync, readFileSync, writeFileSync } = require('node:fs');
const [draft, , keep] = process.argv.slice(2);
appendFileSync(keep + '/runs', JSON.stringify({ args: process.argv.slice(3), nice: require('node:os').getPriority() }) + '\\n');
writeFileSync(keep + '/shaders.bin', readFileSync(draft + '/model.glb'));
console.log('3 shaders written');
`;

function start(on = true, tool = TOOL): void {
  writeFileSync(join(base, 'tool.cjs'), tool);
  keeper = createShaderListKeeper({
    config: { dataRoot: join(base, 'data'), engineRoot: base, ...(on ? { shaderLists: { idleMs: 40 } } : {}) },
    revision: () => state.revision,
    gameDir: () => join(base, 'game'),
    playing: () => state.playing,
    draft: async (_id, _engine, root, link) => {
      state.drafts += 1;
      mkdirSync(join(root, 'game@r1'));
      link(join(base, 'model.glb'), join(root, 'game@r1', 'model.glb'));
      expect(lstatSync(join(root, 'game@r1', 'model.glb')).isSymbolicLink()).toBe(true);
      return { ok: true, outputDir: 'game@r1', warnings: state.drafts <= state.unbuilt ? [{ code: VOXEL_FAR_CACHE_BUILDING_PROBLEM }] : [] };
    },
    log: (m) => state.log.push(m),
    tool: [process.execPath, join(base, 'tool.cjs')],
  });
}
const pause = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms));
const until = async (what: () => boolean): Promise<void> => { while (!what()) await pause(10); };
const runs = (): { args: string[]; nice: number }[] => (existsSync(join(base, 'game', 'runs')) ? readFileSync(join(base, 'game', 'runs'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as never) : []);

beforeEach(() => {
  base = mkdtempSync(join(testTempBase(), 'shader-keeper-'));
  for (const d of ['data', 'game']) mkdirSync(join(base, d));
  writeFileSync(join(base, 'model.glb'), 'a model');
  state = { revision: 1, playing: false, drafts: 0, unbuilt: 0, log: [] };
});
afterEach(() => {
  keeper?.dispose();
  rmSync(base, { recursive: true, force: true });
});

describe('the list of a game\'s shaders', () => {
  it('is made once the project was left alone, once for many changes, by a program that gives way, and leaves no draft', async () => {
    start();
    for (let i = 0; i < 5; i += 1) keeper!.touched('game');
    expect(keeper!.behind('game')).toBe(true);
    await until(() => !keeper!.behind('game'));
    expect(state.drafts).toBe(1);
    expect(runs()).toEqual([{ args: ['--keep', join(base, 'game'), '--at-once', '1'], nice: 19 }]);
    expect(readFileSync(join(base, 'game', 'shaders.bin'), 'utf8')).toBe('a model');
    expect(state.log).toEqual(['shader list of "game" at revision 1: 3 shaders written']);
    expect(existsSync(join(base, 'data', '.shader-lists'))).toBe(false);
    expect(readFileSync(join(base, 'model.glb'), 'utf8')).toBe('a model');
  });

  it('is not made again for the same revision, and is for the next', async () => {
    start();
    keeper!.touched('game');
    await until(() => !keeper!.behind('game'));
    keeper!.touched('game');
    await until(() => !keeper!.behind('game'));
    expect(state.drafts).toBe(1);
    state.revision = 2;
    keeper!.touched('game');
    await until(() => !keeper!.behind('game'));
    expect(runs()).toHaveLength(2);
  });

  it('waits while the game is played', async () => {
    start();
    state.playing = true;
    keeper!.touched('game');
    await pause(150);
    expect([state.drafts, keeper!.behind('game')]).toEqual([0, true]);
    state.playing = false;
    await until(() => !keeper!.behind('game'));
    expect(state.drafts).toBe(1);
  });

  it('waits for what the server still builds, less and less often, and is made then without a change', async () => {
    start();
    state.unbuilt = 2;
    const from = Date.now();
    keeper!.touched('game');
    await until(() => state.drafts === 2);
    expect(runs()).toEqual([]);
    await until(() => !keeper!.behind('game'));
    expect([state.drafts, runs().length]).toEqual([3, 1]);
    expect(Date.now() - from).toBeGreaterThanOrEqual(40 + 80 + 160 - 5);
  });

  it('says what went wrong first, and tries again after the next change', async () => {
    start(true, `console.log('low: all'); console.error('no browser'); console.error('no list'); process.exitCode = 1;`);
    keeper!.touched('game');
    await until(() => !keeper!.behind('game'));
    state.revision = 2;
    keeper!.touched('game');
    await until(() => !keeper!.behind('game'));
    expect(state.log).toEqual([1, 2].map((r) => `shader list of "game" at revision ${r}: not finished: no browser`));
  });

  it('ends its program with the server', async () => {
    start(true, `require('node:fs').writeFileSync(process.argv[4] + '/pid', String(process.pid)); setInterval(() => {}, 1000);`);
    keeper!.touched('game');
    const file = join(base, 'game', 'pid');
    await until(() => existsSync(file) && readFileSync(file, 'utf8') !== '');
    const pid = Number(readFileSync(file, 'utf8'));
    keeper!.dispose();
    const runsStill = (): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
    await until(() => !runsStill());
    expect(existsSync(join(base, 'data', '.shader-lists'))).toBe(false);
  });

  it('is left alone where nobody asked for it', async () => {
    start(false);
    keeper!.touched('game');
    await pause(100);
    expect([state.drafts, keeper!.behind('game')]).toEqual([0, false]);
  });
});
