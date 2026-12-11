/**
 * A world's delete and rename while its far cache is being built: the real
 * far build (in process), held after it has read the world, so the command
 * meets it in flight. The command answers without waiting for the build;
 * the build, released, lands under no name (the deleted world's cache does
 * not come back, the renamed world's old name holds nothing), and a build
 * of the same name afterwards starts only once the cancelled one has ended.
 * A folder a write left without its manifest (a failed import) is deleted
 * by the same command, undone and redone like a world.
 * Real workspace service, real files on disk, the project's one undo line.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkGrid, createWorldStore, VOXEL_ROLE } from '@thirdlight/voxel';
import { afterAll, describe, expect, it } from 'vitest';
import { openWorkspaceService } from './service';
import { UndoTimeline } from './undo-timeline';
import { FAR_CACHE_MANIFEST, farCacheBuildDir, farCacheDir } from './voxel-far-cache';
import { inProcessFarJobs, type FarCacheJobs } from './voxel-far-jobs';
import { VoxelWorlds, writeVoxelWorld } from './voxel-worlds';
import type { StageInspector } from './index';

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});
const stubInspector: StageInspector = () => {
  throw new Error('not used');
};
const grid = chunkGrid(32);
const P = 'game';
let n = 0;
const rid = (): string => `req-${(0x49f4000 + ++n).toString(16).padStart(32, '0')}`;

/** The real far jobs, each full build held after it has written its folder until `release`. */
function heldJobs(): { jobs: FarCacheJobs; built: () => Promise<void>; release: () => void } {
  const real = inProcessFarJobs();
  let release!: () => void;
  const gate = new Promise<void>((ok) => (release = ok));
  let builtOk!: () => void;
  const built = new Promise<void>((ok) => (builtOk = ok));
  const jobs: FarCacheJobs = {
    build: async (worldDir, fresh, grids, sea) => {
      await real.build(worldDir, fresh, grids, sea);
      builtOk();
      await gate;
    },
    rebuild: (...a) => real.rebuild(...a),
    bakeFine: (tasks) => real.bakeFine(tasks),
    close: () => undefined,
  };
  return { jobs, built: () => built, release };
}

/** A project with one world of stone ground no object names, its service, worlds (held far jobs) and line. */
function setUp(tag: string): { worlds: VoxelWorlds; line: UndoTimeline; projectDir: string; held: ReturnType<typeof heldJobs> } {
  const base = join(tmpdir() === '/tmp' ? '/home/dadmin' : tmpdir(), `.tl-world-names-${tag}-${process.pid}-${Date.now().toString(36)}`);
  roots.push(base);
  mkdirSync(join(base, 'data'), { recursive: true });
  const service = openWorkspaceService({ root: join(base, 'data'), assetInspector: stubInspector });
  expect(service.createProjectInFolder(join(base, 'game'), P, 'Game').ok).toBe(true);
  const projectDir = service.projectDir(P)!;
  const s = createWorldStore(grid);
  for (let x = -40; x < 40; x++) for (let z = -40; z < 40; z++) for (let y = 0; y < 4; y++) s.setVoxel(x, y, z, { material: 2, role: VOXEL_ROLE.terrain, shape: 15, wetness: 0 });
  writeVoxelWorld(join(projectDir, 'voxels', 'w'), { worldId: 'c0112233445566778899aabbccddeeff', edge: 32, layout: 'stacked', footprint: 512 }, s);
  const held = heldJobs();
  const worlds = new VoxelWorlds({ projectDir: (id) => (id === P ? projectDir : null), farJobs: held.jobs });
  return { worlds, line: new UndoTimeline(service, worlds), projectDir, held };
}

const op = (line: UndoTimeline, name: string, args: Record<string, unknown>): ReturnType<UndoTimeline['voxelCommand']> => line.voxelCommand(P, { op: name, projectId: P, requestId: rid(), origin: { kind: 'mcp', clientId: 'vitest' }, args });

describe('a world deleted or renamed while its far cache is being built', () => {
  it('a delete answers at once; the released build lands nowhere; the world undone builds its own after it', async () => {
    const { worlds, line, projectDir, held } = setUp('delete');
    const first = await worlds.farInfo(P, 'w');
    expect(first.ok === false && first.error.code).toBe('far_cache_building');
    await held.built();
    // The build has written its folder and waits to land.
    expect(existsSync(farCacheBuildDir(farCacheDir(projectDir, 'w')))).toBe(true);
    const r = await op(line, 'deleteVoxelWorld', { world: 'w' });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(existsSync(join(projectDir, 'voxels', 'w'))).toBe(false);
    held.release();
    await worlds.drained();
    expect(existsSync(farCacheDir(projectDir, 'w'))).toBe(false);
    expect(existsSync(farCacheBuildDir(farCacheDir(projectDir, 'w')))).toBe(false);
    // Undone: the world is back, and its cache is built from its own files (the held gate is open now).
    const back = await line.step(P, 'undo', { op: 'undo', projectId: P, requestId: rid(), args: {} });
    expect(back.kind === 'voxel' && back.result.ok).toBe(true);
    let far = await worlds.farInfo(P, 'w');
    for (let i = 0; i < 200 && !far.ok; i++) {
      await new Promise((ok) => setTimeout(ok, 25));
      far = await worlds.farInfo(P, 'w');
    }
    expect(far.ok).toBe(true);
    expect(existsSync(join(farCacheDir(projectDir, 'w'), FAR_CACHE_MANIFEST))).toBe(true);
  }, 60_000);

  it('a rename answers at once; the released build lands under neither name; the new name builds its own', async () => {
    const { worlds, line, projectDir, held } = setUp('rename');
    expect((await worlds.farInfo(P, 'w')).ok).toBe(false);
    await held.built();
    const r = await op(line, 'renameVoxelWorld', { world: 'w', to: 'v' });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    held.release();
    await worlds.drained();
    expect(existsSync(farCacheDir(projectDir, 'w'))).toBe(false);
    expect(existsSync(farCacheDir(projectDir, 'v'))).toBe(false);
    let far = await worlds.farInfo(P, 'v');
    for (let i = 0; i < 200 && !far.ok; i++) {
      await new Promise((ok) => setTimeout(ok, 25));
      far = await worlds.farInfo(P, 'v');
    }
    expect(far.ok).toBe(true);
  }, 60_000);
});

describe('a world folder a write left unfinished', () => {
  it('is deleted by command (no manifest), one undo puts it back and redo removes it again; a new world then takes the name', async () => {
    const { worlds, line, projectDir } = setUp('unfinished');
    // What a failed import leaves: region files under the grid, no world.json.
    const dir = join(projectDir, 'voxels', 'half');
    mkdirSync(join(dir, 'grid-0'), { recursive: true });
    writeFileSync(join(dir, 'grid-0', 'r.0.0.0.vxr'), new Uint8Array([1, 2, 3]));
    const made = await op(line, 'createVoxelWorld', { world: 'half' });
    expect(!made.ok && made.error.code).toBe('world_exists');
    expect(!made.ok && made.error.message).toMatch(/deleteVoxelWorld removes it/);
    const r = await op(line, 'deleteVoxelWorld', { world: 'half' });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(existsSync(dir)).toBe(false);
    const back = await line.step(P, 'undo', { op: 'undo', projectId: P, requestId: rid(), args: {} });
    expect(back.kind === 'voxel' && back.result.ok, JSON.stringify(back)).toBe(true);
    expect(readFileSync(join(dir, 'grid-0', 'r.0.0.0.vxr'))).toEqual(Buffer.from([1, 2, 3]));
    const again = await line.step(P, 'redo', { op: 'redo', projectId: P, requestId: rid(), args: {} });
    expect(again.kind === 'voxel' && again.result.ok, JSON.stringify(again)).toBe(true);
    expect(existsSync(dir)).toBe(false);
    expect((await op(line, 'createVoxelWorld', { world: 'half' })).ok).toBe(true);
    // A name no folder holds is still not found.
    const none = await op(line, 'deleteVoxelWorld', { world: 'nothing' });
    expect(!none.ok && none.error.code).toBe('world_not_found');
    await worlds.drained();
  }, 60_000);
});
