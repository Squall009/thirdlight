/**
 * The far light bake on real files: every node with bricks gets light, a wall's shaded side less sun than its lit one,
 * whatever order its squares land in; a look baked again takes its own bake's place and leaves the others; a node
 * changed since has another key; a stopped bake leaves what was there. Through the backend's worlds: a bake builds the
 * far cache it reads, a rename takes it along, an export ships it, and light is dropped with its world.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { bakedFarBricks, chunkGrid, createWorldStore, FAR_LIGHT_FILE_RE, farLightFiles, farLightKey, farLightManifestProblem, farLightOf, nearLightKey, readFarLightTile, NearLightChunkReader, readNearLightTile, SHAPE_FULL, VOXEL_ROLE, type FarLightLook } from '@thirdlight/voxel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FarCacheReader } from './voxel-far-cache';
import { buildFarCache } from './voxel-far-build';
import { bakeFarLight, clearFarLight, farLightDir, readFarLightManifest, runFarLightTask, type FarLightAsk } from './voxel-far-light';
import { FarBuildStopped, farBuildStop, stopFarBuild } from './voxel-far-stop';
import { farLightAsksProblem } from './voxel-light-bakes';
import { VoxelWorlds, writeVoxelWorld } from './voxel-worlds';
import { zstdDecompress } from './voxel-world-files';

const root = join(tmpdir(), `tl-voxel-far-light-${process.pid}-${Date.now().toString(36)}`);
afterAll(() => rmSync(root, { recursive: true, force: true }));
const META = { worldId: 'f0112233445566778899aabbccddeeff', edge: 32 as const, layout: 'stacked' as const, footprint: 512 as const };
const DAY: FarLightLook = { sun: { dir: [0.6, 0.8, 0], colour: [3, 3, 3] }, sky: [1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0], lamps: [], materials: { 2: [0.5, 0.5, 0.5, 0, 0, 0] } };
const NIGHT: FarLightLook = { ...DAY, sun: null, sky: DAY.sky.map((v) => v * 0.01) };
const ask = (presetId: string, look: FarLightLook): FarLightAsk => ({ sceneId: 's', presetId, look });

/** Flat ground 96 cells a side with a wall 8 cells thick and 40 high across it. */
function writeWorld(worldDir: string, wall = 40): void {
  rmSync(worldDir, { recursive: true, force: true });
  mkdirSync(worldDir, { recursive: true });
  const s = createWorldStore(chunkGrid(32));
  const stone = { material: 2, role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: 0 };
  for (let x = 0; x < 96; x++) for (let z = 0; z < 96; z++) for (let y = 0; y < (x >= 44 && x < 52 ? wall : 4); y++) s.setVoxel(x, y, z, stone);
  writeVoxelWorld(worldDir, META, s);
}

const worldDir = join(root, 'w');
const farDir = join(root, 'far');
beforeAll(async () => {
  writeWorld(worldDir);
  await buildFarCache(worldDir, farDir);
});

/** Every lit node of a bake: its key and samples, by level and place. */
function nodesOf(dir: string, id: string): Map<string, { key: number; samples: Uint8Array }> {
  const out = new Map<string, { key: number; samples: Uint8Array }>();
  for (const f of readdirSync(dir)) {
    const m = FAR_LIGHT_FILE_RE.exec(f);
    if (m === null || m[1] !== id) continue;
    const t = readFarLightTile(new Uint8Array(readFileSync(join(dir, f))));
    for (const [k, e] of t.nodes) out.set(`${t.level}:${k}`, { key: e.key, samples: farLightOf(new Uint8Array(inflateRawSync(e.packed))).light });
  }
  return out;
}

describe('the far light bake', () => {
  it('lights every node with bricks, the wall between the sun and the ground giving shade, in any order of squares', async () => {
    const dir = join(root, 'light');
    const m = await bakeFarLight(worldDir, farDir, dir, [ask('', DAY)], { now: () => 'T' });
    expect(m.bakes.map((b) => [b.presetId, b.sun, b.createdAt])).toEqual([['', [0.6, 0.8, 0], 'T']]);
    const lit = nodesOf(dir, m.bakes[0]!.id);
    const reader = new FarCacheReader(farDir);
    let nodes = 0;
    for (let level = reader.manifest.minLevel; level <= reader.manifest.maxLevel; level++) for (const n of reader.index().nodes(level)) {
      const e = reader.bricksEntry(n);
      if (e === null || 'uniform' in e) continue;
      const b = bakedFarBricks(32, { stored: e.stored, raw: e.raw }, zstdDecompress)!;
      if (b.samples.length === 0) continue;
      nodes++;
      expect(lit.get(`${level}:${n.nx},${n.ny},${n.nz}`)?.key).toBe(farLightKey(b));
    }
    expect(nodes).toBeGreaterThan(0);
    expect(lit.size).toBe(nodes);
    const suns = [...lit.values()].flatMap((v) => [...v.samples].filter((_, i) => i % 4 === 3));
    expect(Math.max(...suns), 'open ground sees the sun').toBeGreaterThan(200);
    expect(suns.filter((s) => s < 30).length, 'ground behind the wall does not').toBeGreaterThan(20);
    const back = join(root, 'back');
    const r = await bakeFarLight(worldDir, farDir, back, [ask('', DAY)], { now: () => 'T', run: (tasks) => [...tasks].reverse().map(runFarLightTask) });
    expect(r.bakes[0]!.files).toEqual(m.bakes[0]!.files);
    for (const f of m.bakes[0]!.files) expect(readFileSync(join(back, f.name)).equals(readFileSync(join(dir, f.name)))).toBe(true);
  });

  it('replaces one look and leaves the others; stopped, it leaves what was there; cleared, its files go', async () => {
    const dir = join(root, 'looks');
    const one = await bakeFarLight(worldDir, farDir, dir, [ask('', DAY), ask('night', NIGHT)], { now: () => '1' });
    const two = await bakeFarLight(worldDir, farDir, dir, [ask('night', NIGHT)], { now: () => '2' });
    expect(two.bakes.map((b) => [b.presetId, b.createdAt])).toEqual([['', '1'], ['night', '2']]);
    expect(two.bakes[0]).toEqual(one.bakes[0]);
    const files = (): string[] => readdirSync(dir).sort();
    const had = files();
    expect(had).toEqual(['light.json', ...two.bakes.flatMap((b) => b.files.map((f) => f.name))].sort());
    const stop = farBuildStop();
    await expect(bakeFarLight(worldDir, farDir, dir, [ask('', DAY)], { now: () => '3', stop, progress: () => stopFarBuild(stop) })).rejects.toThrow(FarBuildStopped);
    expect(files()).toEqual(had);
    expect(readFarLightManifest(dir)).toEqual(two);
    expect(clearFarLight(dir, 's', '')!.bakes.map((b) => b.presetId)).toEqual(['night']);
    expect(files().some((f) => f.startsWith(one.bakes[0]!.id))).toBe(false);
    expect(clearFarLight(dir)).toBeNull();
    expect(existsSync(dir)).toBe(false);
  });

  it('asked for the near light too, lights the chunks beside every surface and names their files with the bake’s', async () => {
    const dir = join(root, 'near');
    const m = await bakeFarLight(worldDir, farDir, dir, [ask('', DAY)], { now: () => 'T', near: true });
    const b = m.bakes[0]!;
    expect(b.near!.length).toBeGreaterThan(0);
    expect(readdirSync(dir).sort()).toEqual(['light.json', ...farLightFiles(b)].sort());
    const chunks = new Map(b.near!.flatMap((f) => [...readNearLightTile(new Uint8Array(readFileSync(join(dir, f.name))))]));
    const solid = (x: number, y: number, z: number): boolean => x >= 0 && z >= 0 && x < 96 && z < 96 && y >= 0 && y < (x >= 44 && x < 52 ? 40 : 4);
    // The wall's shaded side looks away from the sun, at ground in its shade; its other side at sunlit ground.
    const c = chunks.get('1,0,1')!;
    expect(c.key).toBe(nearLightKey((x, y, z) => solid(x + 32, y, z + 32)));
    const sides: Record<number, number> = {};
    const read = new NearLightChunkReader(new Uint8Array(inflateRawSync(c.packed)), b.max);
    const light = new Float32Array(64 * 6 * 3);
    for (let i = 0; i < read.bricks; i++) {
      const index = read.index(i);
      read.read(index, light);
      // Bricks half way up beside the wall: x cells 40–43 of the world (its −X side) and 52–55.
      if ((index & 7) !== 3 || ((index >> 3) & 7) !== 4) continue;
      if (index >> 6 === 2) sides[1] = light[(3 * 6 + 1) * 3]!;
      if (index >> 6 === 5) sides[0] = light[0]!;
    }
    expect(sides[0]).toBeGreaterThan(1.2 * sides[1]!);
    expect(farLightManifestProblem(m)).toBeNull();
    expect(clearFarLight(dir)).toBeNull();
    expect(existsSync(dir)).toBe(false);
  });

  it('bakes looks lit the same once, and keeps the files while one of them stays', async () => {
    const dir = join(root, 'alike');
    const m = await bakeFarLight(worldDir, farDir, dir, [ask('', DAY), ask('misty', DAY), ask('night', NIGHT)]);
    expect(m.bakes.map((b) => b.presetId)).toEqual(['', 'misty', 'night']);
    expect(m.bakes[1]).toEqual({ ...m.bakes[0], presetId: 'misty' });
    expect(m.bakes[2]!.id).not.toBe(m.bakes[0]!.id);
    expect(readdirSync(dir)).toHaveLength(1 + m.bakes[0]!.files.length + m.bakes[2]!.files.length);
    clearFarLight(dir, 's', '');
    for (const f of m.bakes[1]!.files) expect(existsSync(join(dir, f.name))).toBe(true);
  });

  it('says what is wrong with looks sent', () => {
    expect(farLightAsksProblem([ask('', DAY), ask('night', NIGHT)])).toBeNull();
    expect(farLightAsksProblem([])).toMatch(/1 to/);
    expect(farLightAsksProblem([ask('', DAY), ask('', DAY)])).toMatch(/twice/);
    expect(farLightAsksProblem([ask('', { ...DAY, sun: { dir: [2, 0, 0], colour: [1, 1, 1] } })])).toMatch(/unit dir/);
    expect(farLightAsksProblem([ask('', { ...DAY, lamps: [1, 2] })])).toMatch(/20 numbers/);
  });
});

describe('light through the worlds a process serves', () => {
  it('builds the far cache a bake needs, tells its course, ships it and stops with the world', async () => {
    const projectDir = join(root, 'p');
    writeWorld(join(projectDir, 'voxels', 'w'));
    const worlds = new VoxelWorlds({ projectDir: (id) => (id === 'p' ? projectDir : null) });
    expect(await worlds.light.info('p', 'w')).toMatchObject({ ok: true, manifest: null, job: null });
    expect(await worlds.light.start('p', 'w', [ask('', DAY)])).toMatchObject({ ok: true, job: { state: 'waiting' } });
    expect(await worlds.light.start('p', 'w', [ask('', DAY)])).toMatchObject({ ok: false, error: { code: 'light_baking' } });
    let info = await worlds.light.info('p', 'w');
    for (let i = 0; i < 600 && info.ok && (info.job?.state === 'waiting' || info.job?.state === 'baking'); i++) {
      await new Promise((ok) => setTimeout(ok, 50));
      info = await worlds.light.info('p', 'w');
    }
    expect(info).toMatchObject({ ok: true, job: { state: 'done' }, manifest: { bakes: [{ sceneId: 's' }] } });
    const files = info.ok ? info.manifest!.bakes[0]!.files.map((f) => f.name) : [];
    expect(await worlds.light.file('p', 'w', files[0]!)).toMatchObject({ ok: true, etag: files[0] });
    expect(await worlds.light.file('p', 'w', '../light.json')).toMatchObject({ ok: false });
    const shipped = await worlds.shippedFiles('p', 'w');
    expect(shipped.ok && shipped.far!.files.map((f) => f.name).filter((f) => f.startsWith('light/'))).toEqual(['light/light.json', ...files.map((f) => `light/${f}`)]);
    expect(await worlds.light.clear('p', 'w')).toMatchObject({ ok: true, manifest: null });
    expect(existsSync(farLightDir(projectDir, 'w'))).toBe(false);
    worlds.close();
  }, 60_000);
});
