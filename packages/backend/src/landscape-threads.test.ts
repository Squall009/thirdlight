/**
 * The landscape threads (the built `dist/backend/landscape-worker.mjs`): a
 * landscape made on them, its pieces side by side, is byte for byte the one
 * this thread makes; this thread goes on with other work meanwhile and a look
 * at an image does not wait for it; and one ended part way (the backend
 * stops) leaves the world as it was.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

import { pngBytes } from '@thirdlight/shared';
import { landscapeJobsHere, openWorkspaceService, UndoTimeline, VoxelWorlds, type LandscapeJobInput, type LandscapeJobName, type LandscapeJobResult, type LandscapeJobs, type StageInspector } from '@thirdlight/workspace';
import { sha256HexNative } from '@thirdlight/workspace/import-files';
import { afterAll, describe, expect, it } from 'vitest';

import { png16Units } from './heightmap-fixtures';
import { openHeightmap } from './heightmap-readers';
import { createLandscapeThreads, landscapeTileThreads } from './landscape-runner';

const WORKER = new URL('../../../dist/backend/landscape-worker.mjs', import.meta.url);
const P = 'game';
const GROUND = 1;
const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});
const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'tl-landscape-'));
  roots.push(dir);
  return dir;
};
const stubInspector: StageInspector = () => {
  throw new Error('not used');
};

/** Hills in centimetres, `side` × `side` pixels. */
function hills(side: number): Uint8Array {
  const units = new Float64Array(side * side);
  for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) units[j * side + i] = Math.round(4000 + 1800 * Math.sin(i / 23) * Math.cos(j / 31) + 250 * Math.sin(i / 3 + j / 5));
  return png16Units(side, side, units);
}

/** A colour map of two colours in stripes. */
function stripes(side: number, colours: ReadonlyArray<readonly [number, number, number]>): Uint8Array {
  const raw = new Uint8Array(side * (1 + side * 3));
  for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) raw.set(colours[((i + j) >> 5) % colours.length]!, j * (1 + side * 3) + 1 + i * 3);
  return pngBytes({ width: side, height: side, bitDepth: 8, colorType: 2, idat: new Uint8Array(deflateSync(raw)) });
}

/** Every file under a folder with the digest of its bytes. */
function filesOf(dir: string, rel = ''): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) Object.assign(out, filesOf(path, `${rel}${name}/`));
    else out[`${rel}${name}`] = sha256HexNative(readFileSync(path));
  }
  return out;
}

const materials = [{ materialId: 'stone', name: 'Stone', shader: 'standard', params: {}, textures: {}, voxel: { id: GROUND, use: 'terrain' } }] as unknown as LandscapeJobInput<'create'>['materials'];
const picture = (side: number) => ({ image: 'hills.png', metresPerPixel: 1, heights: { metresPerUnit: 0.01, offset: 0 }, origin: [-side / 2 + 0.3, -side / 2] as const, material: GROUND });

/** The turns this thread's event loop had while a job ran, and its answer. */
async function turnsDuring<T>(job: Promise<T>): Promise<{ turns: number; value: T }> {
  let turns = 0;
  let running = true;
  const ended = job.finally(() => (running = false));
  while (running) {
    await new Promise((next) => setImmediate(next));
    turns++;
  }
  return { turns, value: await ended };
}

describe('landscape threads', () => {
  it('make the landscape this thread makes, byte for byte, while it goes on with other work', async () => {
    const gameDir = folder();
    const side = 320;
    writeFileSync(join(gameDir, 'hills.png'), hills(side));
    writeFileSync(join(gameDir, 'biomes.png'), stripes(side, [[200, 30, 30], [30, 200, 30]]));
    const start = {
      kind: 'layers',
      heightmap: picture(side),
      biomes: { image: 'biomes.png', metresPerPixel: 1, origin: [-side / 2, -side / 2], tolerance: 0, colours: [{ colour: '#c81e1e', biome: 'heath' }, { colour: '#1ec81e', biome: 'meadow' }] },
    };
    const make = (jobs: LandscapeJobs, dir: string): Promise<LandscapeJobResult<'create'>> => jobs.run('create', { dir, gameDir, materials, made: { world: 'land', worldId: 'd0112233445566778899aabbccddeeff', start } } as unknown as LandscapeJobInput<'create'>);
    const threads = createLandscapeThreads(WORKER);
    try {
      const [here, there] = [join(folder(), 'land'), join(folder(), 'land')];
      const alone = await turnsDuring(make(landscapeJobsHere(openHeightmap), here));
      const made = await turnsDuring(make(threads, there));
      expect(made.value.ok, JSON.stringify(made.value)).toBe(true);
      const { ms: _a, ...a } = (alone.value as Extract<LandscapeJobResult<'create'>, { ok: true }>).write;
      const { ms: _b, ...b } = (made.value as Extract<LandscapeJobResult<'create'>, { ok: true }>).write;
      expect({ ...b, heightmap: null }).toEqual({ ...a, heightmap: null });
      expect(filesOf(there)).toEqual(filesOf(here));
      expect(Object.keys(filesOf(there)).length).toBeGreaterThan(12);
      // Made here, the loop turns between two pieces; made there, it never stops.
      expect(made.turns).toBeGreaterThan(20 * alone.turns);
    } finally {
      threads.dispose();
    }
  }, 120_000);

  it('answer a look at an image while two landscapes are being made', async () => {
    const gameDir = folder();
    writeFileSync(join(gameDir, 'hills.png'), hills(512));
    const threads = createLandscapeThreads(WORKER);
    try {
      const done: string[] = [];
      const run = <K extends LandscapeJobName>(name: string, job: K, input: LandscapeJobInput<K>): Promise<void> => threads.run(job, input).then((r) => void done.push(`${name} ${String(r.ok)}`));
      const land = (n: number): LandscapeJobInput<'create'> => ({ dir: join(folder(), 'land'), gameDir, materials, made: { world: 'land', worldId: `d0112233445566778899aabbccddee0${n}`, start: { kind: 'heightmap', ...picture(512) } } }) as unknown as LandscapeJobInput<'create'>;
      const lands = [run('land', 'create', land(1)), run('land', 'create', land(2))];
      await run('look', 'read', { gameDir, spec: picture(512) as never, at: '/args', heights: true });
      expect(done).toEqual(['look true']);
      await Promise.all(lands);
      expect(done).toEqual(['look true', 'land true', 'land true']);
    } finally {
      threads.dispose();
    }
  }, 120_000);

  it('ended part way through an import, leave the world as it was and make nothing more', async () => {
    const base = folder();
    mkdirSync(join(base, 'data'), { recursive: true });
    const service = openWorkspaceService({ root: join(base, 'data'), assetInspector: stubInspector });
    expect(service.createProjectInFolder(join(base, 'game'), P, 'Game').ok).toBe(true);
    const projectDir = service.projectDir(P)!;
    const side = 768;
    writeFileSync(join(service.gameDir(P)!, 'hills.png'), hills(side));
    let n = 0;
    const rid = (): string => `req-${(0x6c10000 + ++n).toString(16).padStart(32, '0')}`;
    const captured = service.readCapturedV3(P);
    if (!captured.ok) throw new Error(captured.error.message);
    expect(service.runCommand({ op: 'setMaterial', projectId: P, expectedRevision: captured.read.revision, requestId: rid(), origin: { kind: 'mcp', clientId: 'vitest' }, args: { material: materials[0] } }).ok).toBe(true);
    const threads = createLandscapeThreads(WORKER);
    const worlds = new VoxelWorlds({ projectDir: (id) => (id === P ? projectDir : null) });
    const line = new UndoTimeline(service, worlds, undefined, openHeightmap, threads);
    const command = (op: string, args: Record<string, unknown>): ReturnType<UndoTimeline['voxelCommand']> => line.voxelCommand(P, { op, projectId: P, requestId: rid(), args });
    try {
      // Ground under a part of the picture, so the import both replaces files and adds some.
      expect((await command('createVoxelWorld', { world: 'w', start: { kind: 'flat', height: 2, material: GROUND, min: [-300, -300], max: [20, 20] } })).ok).toBe(true);
      const dir = join(projectDir, 'voxels', 'w');
      const was = filesOf(dir);
      // Counted by name while the threads write: a file listed under its temporary name may be renamed before it is read.
      const names = (): number => readdirSync(dir, { recursive: true }).length;
      const before = names();
      const importing = command('importHeightmap', { world: 'w', ...picture(side) });
      while (names() <= before) await new Promise((next) => setTimeout(next, 5));
      threads.dispose();
      const r = await importing;
      expect(r.ok === false && r.error.code, JSON.stringify(r).slice(0, 300)).toBe('write_failed');
      await line.landscapesWritten();
      expect(filesOf(dir)).toEqual(was);
      const again = await command('importHeightmap', { world: 'w', ...picture(side) });
      expect(again.ok === false && again.error.message).toContain('the backend is closing');
      expect(filesOf(dir)).toEqual(was);
    } finally {
      threads.dispose();
    }
  }, 120_000);

  it('are as many a landscape as the cores and a share of the memory allow', () => {
    const GiB = 1024 ** 3;
    expect([landscapeTileThreads(4, 16 * GiB), landscapeTileThreads(32, 64 * GiB), landscapeTileThreads(16, 8 * GiB), landscapeTileThreads(16, 2 * GiB), landscapeTileThreads(1, 64 * GiB)]).toEqual([3, 8, 2, 1, 1]);
  });
});
