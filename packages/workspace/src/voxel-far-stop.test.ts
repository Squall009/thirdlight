/**
 * A far rebuild after a change, cut short, on real files: wherever it is cut, the cache it leaves reads as stale (its
 * process gone: it names the revision before the change; stopped: none at all), lists only files that are there, and
 * the build it is given next equals one from nothing, for the world as it is and for the world put back to what it was
 * before the change. The change stands at the border of two level files, so bricks of the untouched one are baked again
 * too: a build that took them for its unchanged nodes would keep the other world's faces.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkGrid, createWorldStore, SHAPE_FULL, VOXEL_ROLE } from '@thirdlight/voxel';
import { afterAll, describe, expect, it } from 'vitest';
import { FAR_REBUILT_FOLDER } from './voxel-far-bake';
import { buildFarCache, buildFarCacheInto, FAR_COLUMNS_FOLDER } from './voxel-far-build';
import { farCacheCut, farCacheFiles, farCacheStale } from './voxel-far-cache';
import { rebuildFarWorldCache } from './voxel-far-jobs';
import { FarBuildStopped } from './voxel-far-stop';
import { VOXEL_WORLD_MANIFEST } from './voxel-world-manifest';
import { readVoxelWorldManifest, writeVoxelWorld } from './voxel-worlds';

const root = join(tmpdir(), `tl-voxel-far-stop-${process.pid}-${Date.now().toString(36)}`);
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** Every file of a cache a page may read, relative path → base64 (left out: the build's own column files and the store of rebuilt bricks). */
function filesOf(dir: string, sub = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of readdirSync(join(dir, sub), { withFileTypes: true })) {
    const rel = sub === '' ? e.name : `${sub}/${e.name}`;
    if (rel === FAR_REBUILT_FOLDER || rel === FAR_COLUMNS_FOLDER) continue;
    if (e.isDirectory()) Object.assign(out, filesOf(dir, rel));
    else out[rel] = readFileSync(join(dir, rel)).toString('base64');
  }
  return out;
}

/** Ground on both sides of x = 0 with a wall along its low side; `changed`: the high side raised against the wall, with a pond and a bank of fog on it. */
function world(name: string, revision: number, changed: boolean): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  const s = createWorldStore(chunkGrid(32));
  const fill = (x0: number, x1: number, y0: number, y1: number, role: number, material: number, shape = SHAPE_FULL): void => {
    for (let x = x0; x < x1; x++) for (let z = -64; z < 64; z++) for (let y = y0; y < y1; y++) s.setVoxel(x, y, z, { material, role, shape, wetness: 0 });
  };
  fill(-96, 96, 0, 6, VOXEL_ROLE.terrain, 2);
  fill(-32, 0, 6, 40, VOXEL_ROLE.terrain, 3);
  if (changed) {
    fill(0, 32, 6, 40, VOXEL_ROLE.terrain, 4);
    fill(32, 64, 6, 14, VOXEL_ROLE.liquid, 5);
    fill(64, 80, 6, 7, VOXEL_ROLE.gas, 6, 6);
  }
  writeVoxelWorld(dir, { worldId: 'c0112233445566778899aabbccddeeff', edge: 32, layout: 'stacked', footprint: 512 }, s);
  const path = join(dir, VOXEL_WORLD_MANIFEST);
  writeFileSync(path, JSON.stringify({ ...(JSON.parse(readFileSync(path, 'utf8')) as object), revision }));
  return dir;
}

describe('a far rebuild cut short', () => {
  it('leaves a stale cache wherever it is cut, built again to exactly the world it is given', async () => {
    const before = world('before', 3, false);
    const after = world('after', 4, true);
    const had = join(root, 'had');
    await buildFarCache(before, had);
    const clean = { before: filesOf(had), after: {} };
    await buildFarCache(after, join(root, 'clean'));
    clean.after = filesOf(join(root, 'clean'));
    const chunks = [0, 1, 2].flatMap((cx) => [-2, -1, 0, 1].flatMap((cz) => [0, 1].map((cy) => ({ cx, cy, cz }))));
    const channels = { liquid: [], gas: chunks };
    const rebuild = (dir: string, goOn: () => void): unknown => rebuildFarWorldCache(after, dir, chunks, [], null, channels, goOn);

    // Run to its end, what is on disk before each step noted: a cut in the first step of each state leaves that state.
    const whole = join(root, 'whole');
    cpSync(had, whole, { recursive: true });
    const cuts: number[] = [];
    let steps = 0;
    let last = '';
    rebuild(whole, () => {
      steps++;
      const now = JSON.stringify([filesOf(whole), existsSync(join(whole, FAR_COLUMNS_FOLDER)) ? readdirSync(join(whole, FAR_COLUMNS_FOLDER)) : []]);
      if (now !== last) cuts.push(steps);
      last = now;
    });
    expect(filesOf(whole), 'a rebuild run to its end equals a build from nothing').toEqual(clean.after);
    // Nothing written yet (its first step, then its column files gone), its nodes, their bricks, the liquid channel.
    expect(cuts.length).toBeGreaterThanOrEqual(5);

    const builtFrom = async (from: string, worldDir: string): Promise<Record<string, string>> => {
      const fresh = join(root, 'fresh');
      rmSync(fresh, { recursive: true, force: true });
      await buildFarCacheInto(worldDir, fresh, { from });
      return filesOf(fresh);
    };
    expect(await builtFrom(whole, before), 'the world put back after a rebuild that ended').toEqual(clean.before);
    for (const cut of cuts) {
      const dir = join(root, `cut-${cut}`);
      cpSync(had, dir, { recursive: true });
      let n = 0;
      expect(() => rebuild(dir, () => {
        if (++n === cut) throw new FarBuildStopped();
      })).toThrow(FarBuildStopped);
      expect(farCacheStale(dir, readVoxelWorldManifest(after)), `its process gone at step ${cut} of ${steps}`).toMatch(/built at revision 3, the world is at 4/);
      farCacheCut(dir);
      for (const w of [before, after]) expect(farCacheStale(dir, readVoxelWorldManifest(w)), `stopped at step ${cut}`).toMatch(/stopped/);
      expect(farCacheFiles(dir).filter((f) => !existsSync(join(dir, f)))).toEqual([]);
      expect(await builtFrom(dir, after), `the world as it is, after a stop at step ${cut} of ${steps}`).toEqual(clean.after);
      expect(await builtFrom(dir, before), `the world put back, after a stop at step ${cut} of ${steps}`).toEqual(clean.before);
    }
  }, 120_000);
});
