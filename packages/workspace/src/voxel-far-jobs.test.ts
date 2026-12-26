/**
 * A voxel world's far cache built in the background, with real region
 * files and far caches on disk: while a full build is under way the
 * world's commands are answered (they do not wait for it), its far route
 * says `far_cache_building`, and an export that stops waiting ships the
 * world without the far cache and says why; once the build lands, the
 * changes made meanwhile are built into it, so the cache equals a full
 * build of the edited world byte for byte, and the export ships it. A world
 * let go of while a rebuild follows a change waits for a small one and stops
 * a large one, and a cache whose rebuild was stopped is built again whole.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkGrid, createWorldStore, VOXEL_ROLE } from '@thirdlight/voxel';
import { afterAll, describe, expect, it } from 'vitest';
import { FAR_REVISION_NONE, farCacheDir, readFarCacheManifest, swapFarCache } from './voxel-far-cache';
import { buildFarCache, FAR_COLUMNS_FOLDER } from './voxel-far-build';
import { inProcessFarJobs, rebuildFarWorldCache, type FarCacheJobs } from './voxel-far-jobs';
import { FAR_REBUILT_FOLDER } from './voxel-far-bake';
import { farBuildStopped } from './voxel-far-stop';
import { VOXEL_WORLD_MANIFEST } from './voxel-world-manifest';
import { VoxelWorlds, writeVoxelWorld } from './voxel-worlds';

const grid = chunkGrid(32);
const root = join(tmpdir(), `tl-voxel-far-jobs-${process.pid}-${Date.now().toString(36)}`);
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** Every file under a folder, relative path → base64. */
function filesOf(dir: string, sub = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of readdirSync(join(dir, sub), { withFileTypes: true })) {
    const rel = sub === '' ? e.name : `${sub}/${e.name}`;
    // The rebuilt store remembers edits' bricks by content; it is not part of the cache a build makes.
    if (rel === FAR_REBUILT_FOLDER || rel === FAR_COLUMNS_FOLDER) continue;
    if (e.isDirectory()) Object.assign(out, filesOf(dir, rel));
    else out[rel] = readFileSync(join(dir, rel)).toString('base64');
  }
  return out;
}

/** A project with one world of stone ground over four region columns. */
function project(name: string): { projectDir: string; worldDir: string } {
  const projectDir = join(root, name);
  const worldDir = join(projectDir, 'voxels', 'w');
  mkdirSync(worldDir, { recursive: true });
  const s = createWorldStore(grid);
  const v = { material: 2, role: VOXEL_ROLE.terrain, shape: 15, wetness: 0 };
  for (let x = -96; x < 96; x++) for (let z = -96; z < 96; z++) for (let y = 0; y < 6; y++) s.setVoxel(x, y, z, v);
  writeVoxelWorld(
    worldDir,
    {
      worldId: 'a0112233445566778899aabbccddeeff',
      edge: 32,
      layout: 'stacked',
      footprint: 512,
    },
    s,
  );
  return { projectDir, worldDir };
}

/** The real far jobs, with a full build held after it has read the world until `release`. */
function heldJobs(): {
  jobs: FarCacheJobs;
  built: Promise<void>;
  release: () => void;
} {
  const real = inProcessFarJobs();
  let release!: () => void;
  const gate = new Promise<void>((ok) => (release = ok));
  let builtOk!: () => void;
  const built = new Promise<void>((ok) => (builtOk = ok));
  const jobs: FarCacheJobs = {
    build: async (worldDir, fresh) => {
      await real.build(worldDir, fresh);
      builtOk();
      await gate;
    },
    rebuild: (...a) => real.rebuild(...a),
    bakeFine: (tasks) => real.bakeFine(tasks),
    close: () => undefined,
  };
  return { jobs, built, release };
}

const nextTurn = (): Promise<void> => new Promise((ok) => setImmediate(ok));

/** The real far jobs, each rebuild held until its stop flag is set or `let.go`; `lost`: it then answers as a job whose thread has gone. */
function heldRebuilds(): { jobs: FarCacheJobs; held: { count: number; go: boolean; lost: boolean } } {
  const real = inProcessFarJobs();
  const held = { count: 0, go: false, lost: false };
  const jobs: FarCacheJobs = {
    ...real,
    rebuild: async (...a) => {
      held.count++;
      while (!held.go && !farBuildStopped(a[6])) await nextTurn();
      if (held.lost) throw new Error('far cache worker stopped');
      return real.rebuild(...a);
    },
  };
  return { jobs, held };
}

/** Reads a world's far cache until it is current. */
async function farCurrent(worlds: VoxelWorlds): Promise<number> {
  for (let i = 0; i < 600; i++) {
    const info = await worlds.farInfo('p', 'w');
    if (info.ok) return info.manifest.revision;
    await new Promise((ok) => setTimeout(ok, 20));
  }
  throw new Error('the far cache was not built');
}

const DIG = {
  v: 2,
  grid: 0,
  kind: 'fill',
  min: [-20, 3, -20],
  max: [20, 5, 20],
  mode: 'dig',
};

describe('a far cache built in the background', () => {
  it('answers commands and exports while it builds, then lands with their changes built in', async () => {
    const { projectDir, worldDir } = project('held');
    const held = heldJobs();
    const worlds = new VoxelWorlds({
      projectDir: (id) => (id === 'p' ? projectDir : null),
      farJobs: held.jobs,
      farExportWaitMs: 20,
    });
    const first = await worlds.farInfo('p', 'w');
    expect(first.ok === false && first.error.code).toBe('far_cache_building');
    // The build has read the world as it was; the dig lands while it is held.
    await held.built;
    const r = await worlds.command('p', {
      op: 'editVoxels',
      projectId: 'p',
      args: { world: 'w', command: DIG },
    });
    expect(r.ok).toBe(true);
    expect(r.ok && r.far).toMatchObject({
      stale: expect.stringContaining('being built'),
    });
    const during = await worlds.farInfo('p', 'w');
    expect(during.ok === false && during.error.code).toBe('far_cache_building');
    // An export that stops waiting ships the world's region files without the far cache, and says so.
    const early = await worlds.shippedFiles('p', 'w');
    expect(early.ok).toBe(true);
    if (!early.ok) return;
    expect(early.files.length).toBeGreaterThan(0);
    expect(early.far).toBeUndefined();
    expect(early.farNote).toMatch(/ships without its far field/);
    // Landed: current with the world's revision, and equal to a full build of the edited world.
    held.release();
    let after = await worlds.farInfo('p', 'w');
    for (let i = 0; i < 100 && !after.ok; i++) {
      await new Promise((ok) => setTimeout(ok, 20));
      after = await worlds.farInfo('p', 'w');
    }
    expect(after.ok && after.manifest.revision).toBe(r.ok ? r.revision : -1);
    const fresh = join(root, 'held-fresh');
    await buildFarCache(worldDir, fresh);
    expect(filesOf(farCacheDir(projectDir, 'w'))).toEqual(filesOf(fresh));
    const shipped = await worlds.shippedFiles('p', 'w');
    expect(shipped.ok && shipped.farNote).toBeUndefined();
    expect(shipped.ok && shipped.far?.files.length).toBeGreaterThan(0);
    // A later edit rebuilds the landed cache's ancestors after it is answered.
    const r2 = await worlds.step('p', 'w', 'undo', worlds.newestStroke('p', 'w')!, null);
    expect(r2.ok && r2.far).toMatchObject({ queued: expect.any(Number) });
    expect(await worlds.farSettled('p', 'w')).toMatchObject({ nodes: expect.any(Number) });
    const fresh2 = join(root, 'held-fresh-2');
    await buildFarCache(worldDir, fresh2);
    expect(filesOf(farCacheDir(projectDir, 'w'))).toEqual(filesOf(fresh2));
  });

  it('builds an edit made while its far follow waits in the queue after it, not dropped as stale', async () => {
    const { projectDir, worldDir } = project('gap');
    // The settle timer never fires in the test: the reads below start each rebuild.
    const worlds = new VoxelWorlds({ projectDir: (id) => (id === 'p' ? projectDir : null), farJobs: inProcessFarJobs(), farFollowSettleMs: 600_000 });
    let info = await worlds.farInfo('p', 'w');
    for (let i = 0; i < 200 && !info.ok; i++) {
      await new Promise((ok) => setTimeout(ok, 20));
      info = await worlds.farInfo('p', 'w');
    }
    expect(info.ok).toBe(true);
    const a = await worlds.command('p', { op: 'editVoxels', projectId: 'p', args: { world: 'w', command: DIG } });
    expect(a.ok && a.far).toMatchObject({ queued: expect.any(Number) });
    // A second dig, of other chunks, enters the world's queue just before the first's rebuild starts: it runs (and
    // asks for its far follow) while that rebuild has taken the gathered chunks and not landed.
    const far = { ...DIG, min: [40, 3, 40], max: [70, 5, 70] };
    const pb = worlds.command('p', { op: 'editVoxels', projectId: 'p', args: { world: 'w', command: far } });
    const first = worlds.farSettled('p', 'w');
    const b = await pb;
    expect(b.ok && b.far).toMatchObject({ queued: expect.any(Number) });
    expect(await first).toMatchObject({ nodes: expect.any(Number) });
    expect(await worlds.farSettled('p', 'w')).toMatchObject({ nodes: expect.any(Number) });
    const now = await worlds.farInfo('p', 'w');
    expect(now.ok && now.manifest.revision).toBe(b.ok ? b.revision : -1);
    const fresh = join(root, 'gap-fresh');
    await buildFarCache(worldDir, fresh);
    expect(filesOf(farCacheDir(projectDir, 'w'))).toEqual(filesOf(fresh));
    // A structure's follow (no revision of its own) gathered first, then a dig in the same gap, then one after the
    // first rebuild landed: both built, the cache current with the world, not left a revision behind for good.
    expect(await worlds.farFollow('p', 'w', [[0, 0, 0]])).toMatchObject({ queued: 1 });
    const pc = worlds.command('p', { op: 'editVoxels', projectId: 'p', args: { world: 'w', command: { ...DIG, min: [-70, 3, 40], max: [-40, 5, 70] } } });
    const moved = worlds.farSettled('p', 'w');
    const c = await pc;
    expect(c.ok && c.far).toMatchObject({ queued: expect.any(Number) });
    await moved;
    const d = await worlds.command('p', { op: 'editVoxels', projectId: 'p', args: { world: 'w', command: { ...DIG, min: [40, 3, -70], max: [70, 5, -40] } } });
    expect(d.ok && d.far).toMatchObject({ queued: expect.any(Number) });
    await worlds.farSettled('p', 'w');
    const last = await worlds.farInfo('p', 'w');
    expect(last.ok && last.manifest.revision).toBe(d.ok ? d.revision : -1);
    const fresh2 = join(root, 'gap-fresh-2');
    await buildFarCache(worldDir, fresh2);
    expect(filesOf(farCacheDir(projectDir, 'w'))).toEqual(filesOf(fresh2));
  });

  /** A world with a current far cache and a dig over four chunk columns whose rebuild is held; `batch`: the columns from which a rebuild is a large one. */
  async function followed(name: string, batch: number) {
    const { projectDir, worldDir } = project(name);
    const { jobs, held } = heldRebuilds();
    const worlds = new VoxelWorlds({ projectDir: (id) => (id === 'p' ? projectDir : null), farJobs: jobs, farFollowSettleMs: 0, farFollowBatch: { columns: batch, ms: 600_000 } });
    await farCurrent(worlds);
    const dig = await worlds.command('p', { op: 'editVoxels', projectId: 'p', args: { world: 'w', command: DIG } });
    if (!dig.ok) throw new Error(dig.error.message);
    while (held.count === 0) await nextTurn();
    return { worlds, held, worldDir, far: farCacheDir(projectDir, 'w'), revision: dig.revision };
  }

  it('lets go of a world without waiting for a large rebuild; its cache is served as it is and built again whole', async () => {
    const { worlds, held, worldDir, far, revision } = await followed('let-go', 4);
    const before = filesOf(far);
    // Nothing lets the rebuild go on: only its stop flag ends it.
    await worlds.release('p', 'w');
    expect(held.go).toBe(false);
    expect(readFarCacheManifest(far).revision).toBe(FAR_REVISION_NONE);
    const next = await worlds.farInfo('p', 'w');
    expect(next.ok === false && next.error.message).toMatch(/its last rebuild was stopped/);
    expect({ ...filesOf(far), 'far.json': before['far.json'] }, 'a page still finds the far field there was').toEqual(before);
    expect(await farCurrent(worlds)).toBe(revision);
    const fresh = join(root, 'let-go-fresh');
    await buildFarCache(worldDir, fresh);
    expect(filesOf(far)).toEqual(filesOf(fresh));
    expect(held.count, 'built whole, not followed').toBe(1);
  });

  it('lets go of a world once a small rebuild has ended, its cache current', async () => {
    const { worlds, held, far, revision } = await followed('let-go-small', 5);
    let released = false;
    const done = worlds.release('p', 'w').then(() => (released = true));
    for (let i = 0; i < 20; i++) await nextTurn();
    expect(released).toBe(false);
    held.go = true;
    await done;
    expect(readFarCacheManifest(far).revision).toBe(revision);
    expect((await worlds.farInfo('p', 'w')).ok, 'nothing to build again').toBe(true);
  });

  it('keeps the cache of a rebuild lost with its thread when the process ends, and drops that of one that failed', async () => {
    for (const ends of [true, false]) {
      const { worlds, held, worldDir, far, revision } = await followed(`lost-${ends}`, 5);
      held.lost = true;
      if (ends) worlds.close();
      else held.go = true;
      expect(await worlds.farSettled('p', 'w')).toMatchObject({ stale: ends ? 'its rebuild was stopped' : 'far cache worker stopped' });
      expect(existsSync(far)).toBe(ends);
      // The next process builds it: the same cache either way.
      const next = new VoxelWorlds({ projectDir: (id) => (id === 'p' ? join(root, `lost-${ends}`) : null) });
      expect(await farCurrent(next)).toBe(revision);
      const fresh = join(root, `lost-${ends}-fresh`);
      await buildFarCache(worldDir, fresh);
      expect(filesOf(far)).toEqual(filesOf(fresh));
    }
  });

  it('leaves a stale cache when the process ends with a change gathered behind the rebuild that just landed', async () => {
    const { projectDir, worldDir } = project('behind');
    const far = farCacheDir(projectDir, 'w');
    // The settle timer never fires in the test: a settle starts the one rebuild there is.
    const worlds = new VoxelWorlds({ projectDir: (id) => (id === 'p' ? projectDir : null), farFollowSettleMs: 600_000 });
    await farCurrent(worlds);
    const a = await worlds.command('p', { op: 'editVoxels', projectId: 'p', args: { world: 'w', command: DIG } });
    // The second dig enters the world's queue before the first's rebuild reads the files, so it reads the second's too.
    const second = worlds.command('p', { op: 'editVoxels', projectId: 'p', args: { world: 'w', command: { ...DIG, min: [40, 3, 40], max: [70, 5, 70] } } });
    const landed = worlds.farSettled('p', 'w');
    const b = await second;
    expect(await landed).toMatchObject({ nodes: expect.any(Number) });
    expect(readFarCacheManifest(far).revision, 'the second dig is not in it').toBe(a.ok ? a.revision : -1);
    // The next process reads the cache as it is on disk.
    const next = new VoxelWorlds({ projectDir: (id) => (id === 'p' ? projectDir : null) });
    expect(await farCurrent(next)).toBe(b.ok ? b.revision : -1);
    const fresh = join(root, 'behind-fresh');
    await buildFarCache(worldDir, fresh);
    expect(filesOf(far)).toEqual(filesOf(fresh));
  });

  it('moves on with a world whose revision moved without a cell', async () => {
    const { worldDir } = project('no-cell');
    const cache = join(root, 'no-cell-cache');
    await buildFarCache(worldDir, cache);
    const had = filesOf(cache);
    const path = join(worldDir, VOXEL_WORLD_MANIFEST);
    writeFileSync(path, JSON.stringify({ ...(JSON.parse(readFileSync(path, 'utf8')) as object), revision: 5 }));
    rebuildFarWorldCache(worldDir, cache, []);
    expect(readFarCacheManifest(cache).revision).toBe(5);
    expect({ ...filesOf(cache), 'far.json': had['far.json'] }).toEqual(had);
  });

  it('swaps a cache in whole and leaves no old or half-built folder beside it', () => {
    const dir = join(root, 'swap');
    mkdirSync(join(dir, 'cache'), { recursive: true });
    mkdirSync(join(dir, 'cache.building'), { recursive: true });
    mkdirSync(join(dir, 'cache.old'), { recursive: true });
    swapFarCache(join(dir, 'cache.building'), join(dir, 'cache'));
    expect(readdirSync(dir).sort()).toEqual(['cache']);
  });
});
