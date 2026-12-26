/**
 * A world opened while others wait for the thread, on real files: one larger
 * than a turn gives the thread back between its files and is the same world
 * as one read in one go; the files its compiled keys are made of are read
 * ahead of them, once, and keys that do not read stop no opening; closed
 * while it is being read, it starts no compile and leaves the undo folder of
 * the world opened after it alone. Turns of the event loop and files are
 * counted, never timed.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkGrid, createWorldStore, VOXEL_ROLE } from '@thirdlight/voxel';
import { afterAll, describe, expect, it } from 'vitest';
import { ReadTurns } from './read-turns';
import { COMPILED_KEYS_FILE, writeCompiledKeys } from './voxel-layer-files';
import { compiledLayers, regionColumnKey, SourceDigests } from './voxel-layer-keys';
import { layerFolder } from './voxel-world-layers';
import { manifestBytes, parseVoxelWorldManifest, readVoxelWorldManifest, VOXEL_WORLD_MANIFEST, writeVoxelWorld, type VoxelWorldManifest } from './voxel-world-manifest';
import { UNDO_SPILL_SEGMENTS } from './voxel-world-open';
import { VoxelWorlds } from './voxel-worlds';

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});
const P = 'game';
const W = 'land';
/** The region columns the ground lies in, four round the origin: as many files of the world grid, and of its base layer. */
const COLUMNS = [[-1, -1], [-1, 0], [0, -1], [0, 0]] as const;

/** A layered world of flat ground over four region columns, its base a copy of its files; its compiled keys current or missing. */
function project(keys: 'current' | 'none'): { projectDir: string; worldDir: string; manifest: VoxelWorldManifest } {
  const projectDir = mkdtempSync(join(tmpdir(), 'tl-world-open-'));
  roots.push(projectDir);
  const worldDir = join(projectDir, 'voxels', W);
  const s = createWorldStore(chunkGrid(32));
  for (let x = -40; x < 40; x++) for (let z = -40; z < 40; z++) for (let y = 0; y < 4; y++) s.setVoxel(x, y, z, { material: 1, role: VOXEL_ROLE.terrain, shape: 15, wetness: 0 });
  mkdirSync(worldDir, { recursive: true });
  writeVoxelWorld(worldDir, { worldId: 'c0112233445566778899aabbccddeeff', edge: 32, layout: 'stacked', footprint: 512 }, s);
  const plain = readVoxelWorldManifest(worldDir);
  expect(plain.regions).toHaveLength(COLUMNS.length);
  mkdirSync(join(worldDir, layerFolder(0)), { recursive: true });
  for (const f of plain.regions) copyFileSync(join(worldDir, 'grid-0', f), join(worldDir, layerFolder(0), f));
  const layers = [{ id: 0, kind: 'base', name: 'Base', on: true, files: [...plain.regions], settings: {} }];
  const manifest = parseVoxelWorldManifest({ ...JSON.parse(new TextDecoder().decode(manifestBytes(plain))), layers, nextLayer: 1 });
  writeFileSync(join(worldDir, VOXEL_WORLD_MANIFEST), manifestBytes(manifest));
  if (keys === 'current') {
    const digests = new SourceDigests();
    const key = new Map(manifest.regions.map((f) => {
      const [, rx, , rz] = f.split('.').map(Number);
      return [f, regionColumnKey(worldDir, manifest, compiledLayers(manifest.layers!), rx!, rz!, digests)] as const;
    }));
    writeCompiledKeys(worldDir, key, null);
  }
  return { projectDir, worldDir, manifest };
}

const turn = (): Promise<void> => new Promise((ok) => setImmediate(ok));

/** The turns of the event loop others got while `work` ran. */
async function turnsDuring<T>(work: () => Promise<T>): Promise<{ value: T; turns: number }> {
  let turns = 0;
  let done = false;
  const count = (): void => {
    if (done) return;
    turns++;
    setImmediate(count);
  };
  setImmediate(count);
  const value = await work();
  done = true;
  return { value, turns };
}

describe('a world opened in turns', () => {
  it('gives the thread back between its files, and is the world read in one go', async () => {
    const { projectDir } = project('current');
    const open = (readTurnBytes?: number): ReturnType<VoxelWorlds['info']> => new VoxelWorlds({ projectDir: () => projectDir, ...(readTurnBytes !== undefined ? { readTurnBytes } : {}) }).info(P, W);
    const atOnce = await turnsDuring(() => open());
    const inTurns = await turnsDuring(() => open(1));
    // Every file of the grid and of its base layer ends a turn of one byte.
    expect(inTurns.turns).toBeGreaterThanOrEqual(2 * COLUMNS.length);
    expect(atOnce.turns).toBeLessThan(2);
    expect(atOnce.value).toMatchObject({ ok: true, files: COLUMNS.map(() => ({ etag: expect.any(String) })) });
    expect(inTurns.value).toEqual(atOnce.value);
  });

  it('reads the files of the compiled keys ahead of them, each once, and gives the same keys', async () => {
    const { worldDir, manifest } = project('none');
    const layers = compiledLayers(manifest.layers!);
    const keys = (d: SourceDigests): string[] => COLUMNS.map(([rx, rz]) => regionColumnKey(worldDir, manifest, layers, rx, rz, d));
    const ahead = new SourceDigests();
    const turns = new ReadTurns(1);
    await ahead.readAhead(worldDir, layers, turns);
    expect([ahead.reads, turns.ended]).toEqual([COLUMNS.length, COLUMNS.length]);
    expect(keys(ahead)).toEqual(keys(new SourceDigests()));
    expect(ahead.reads).toBe(COLUMNS.length);
    // A file that is gone is left to the key that asks for it.
    rmSync(join(worldDir, layerFolder(0), manifest.regions[0]!));
    const less = new SourceDigests();
    await less.readAhead(worldDir, layers, new ReadTurns(1));
    expect(less.reads).toBe(COLUMNS.length - 1);
    expect(() => keys(less)).toThrow();
  });

  it('opens all the same when its compiled keys do not read', async () => {
    const { projectDir, worldDir } = project('none');
    writeFileSync(join(worldDir, COMPILED_KEYS_FILE), '{ cut short');
    const worlds = new VoxelWorlds({ projectDir: () => projectDir });
    expect((await worlds.info(P, W)).ok).toBe(true);
    expect((await worlds.info(P, W)).ok).toBe(true);
  });

  it('starts no compile when it was closed while it was read', async () => {
    const open = (projectDir: string): VoxelWorlds => new VoxelWorlds({ projectDir: () => projectDir, readTurnBytes: 1 });
    const compiled = (worldDir: string): boolean => existsSync(join(worldDir, COMPILED_KEYS_FILE));
    // Its keys missing, a world compiles as soon as it is open, and writes them: the turns that takes here.
    const kept = project('none');
    const first = open(kept.projectDir);
    expect((await first.info(P, W)).ok).toBe(true);
    const took = await turnsDuring(() => first.layers.settled(P, W));
    expect(compiled(kept.worldDir)).toBe(true);
    const shut = project('none');
    const worlds = open(shut.projectDir);
    const reading = worlds.info(P, W);
    await turn();
    worlds.close(P);
    await reading;
    for (let i = 0; i < 2 * took.turns + 20; i++) await turn();
    expect(compiled(shut.worldDir)).toBe(false);
  });

  it('leaves the undo folder of the world opened after it alone', async () => {
    const { projectDir } = project('current');
    const worlds = new VoxelWorlds({ projectDir: () => projectDir, readTurnBytes: 1 });
    const reading = worlds.info(P, W);
    await turn();
    worlds.close(P);
    // Opened again and read in one go, so it is open while the first is still being read.
    expect((await new VoxelWorlds({ projectDir: () => projectDir }).info(P, W)).ok).toBe(true);
    const record = join(projectDir, ...UNDO_SPILL_SEGMENTS, W, 'record');
    writeFileSync(record, 'kept');
    await reading;
    expect(existsSync(record)).toBe(true);
  });
});
