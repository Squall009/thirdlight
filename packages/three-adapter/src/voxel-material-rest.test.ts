/**
 * When the material pool works out what goes into its arrays: in every frame while something is on its way into them, a
 * few times a second once nothing is, and at once for an eye that is elsewhere. Counted by how often it reads where a
 * drawn surface lies; the clock is the test's.
 */
import { describe, expect, it } from 'vitest';
import type { VoxelMaterialFaces } from '@thirdlight/project-model';

import { VoxelMaterialMeans } from './voxel-material-means';
import { VoxelMaterialPool } from './voxel-material-pool';
import type { ResidencyUse } from './voxel-material-residency';
import { countingRenderer, rgba, testDecode, testSource } from './voxel-pool-fixture';
import { MAP_FILE_UNLISTED } from './voxel-slot-files';

const EDGE = 256;
const FRAME_MS = 10;
const MIB = 1024 * 1024;

/** A pool that draws `drawn` of ten materials, each on a surface of its own a metre further along x, its files there at once. */
function stage(drawn: number) {
  const pool = new VoxelMaterialPool(
    { file: () => Promise.resolve(testSource(EDGE)), decode: testDecode, decodeRgba: rgba },
    { slotEdge: EDGE, slotsAt: () => 32, nearMetres: 64, edgeOf: () => EDGE, remakeAfterWrite: false },
    new VoxelMaterialMeans({ file: () => Promise.resolve(MAP_FILE_UNLISTED), decodeRgba: rgba }),
  );
  pool.setFaces(new Map(Array.from({ length: 10 }, (_, i) => [i + 1, [{ albedo: `t${i + 1}` }, null, null] as VoxelMaterialFaces])));
  let reads = 0;
  const first: ResidencyUse = {
    get x() {
      reads += 1;
      return 1;
    },
    y: 0,
    z: 0,
    radius: 0.1,
    materials: [1],
  };
  const uses: ResidencyUse[] = [first];
  const draws = (m: number): void => void uses.push({ x: m, y: 0, z: 0, radius: 0.1, materials: [m] });
  for (let m = 2; m <= drawn; m += 1) draws(m);
  const { renderer } = countingRenderer();
  let now = 0;
  const frame = async (eyeX = 0): Promise<number> => {
    now += FRAME_MS;
    reads = 0;
    pool.frame(renderer, [eyeX, 0, 0], [0, 0, 0], uses, now, 64 * MIB);
    const read = reads;
    await new Promise((r) => setTimeout(r, 0));
    return read;
  };
  /** The frames of `n` that worked it out. */
  const planned = async (n: number, eyeX = 0): Promise<number> => {
    let out = 0;
    for (let i = 0; i < n; i += 1) if ((await frame(eyeX)) > 0) out += 1;
    return out;
  };
  return { pool, draws, frame, planned };
}

describe('the material pool at rest', () => {
  it('works out what goes where in every frame until all of it is in, then a few times a second', async () => {
    const s = stage(9);
    let frames = 0;
    for (; !s.pool.ready() && frames < 100; frames += 1) expect(await s.frame(), 'while it fills').toBeGreaterThan(0);
    expect(s.pool.ready()).toBe(true);
    await s.planned(10);
    const second = await s.planned(1000 / FRAME_MS);
    expect(second).toBeGreaterThan(10);
    expect(second).toBeLessThan(20);
    expect(s.pool.ready()).toBe(true);
    expect(s.pool.stats.maps.albedo.resident).toBe(9);
  });

  it('takes a surface that came within a few frames, and is awake until its textures are in', async () => {
    const s = stage(9);
    await s.planned(100);
    s.draws(10);
    let waited = 0;
    while (s.pool.stats.maps.albedo.wanted < 10 && waited < 20) {
      await s.frame();
      waited += 1;
    }
    expect(waited).toBeLessThan(8);
    expect(s.pool.ready()).toBe(false);
    while (!s.pool.ready()) expect(await s.frame()).toBeGreaterThan(0);
    expect(s.pool.stats.maps.albedo.resident).toBe(10);
  });

  it('looks anew at once from an eye that is somewhere else, and when the materials\' textures change', async () => {
    const s = stage(9);
    await s.planned(100);
    // The frame after one that worked it out, seen from the same place, does not.
    while ((await s.frame()) === 0);
    expect(await s.frame()).toBe(0);
    expect(await s.frame(5)).toBeGreaterThan(0);
    expect(await s.frame(5.1)).toBe(0);
    s.pool.setFaces(new Map([[1, [{ albedo: 't2' }, null, null] as VoxelMaterialFaces]]));
    expect(await s.frame(5.1)).toBeGreaterThan(0);
  });
});
