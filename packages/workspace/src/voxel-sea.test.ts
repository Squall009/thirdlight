/**
 * The sea mask built from a world on disk through the far build's reader: flooded from the world's edge, a basin
 * behind a ridge dry; a breach dug and the mask read again over the changed chunks alone equals one built whole.
 */
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkGrid, createWorldStore, encodeSeaMask, seaColumnOf, seaMaskAt, SHAPE_FULL, VOXEL_ROLE, type PaletteStore } from '@thirdlight/voxel';
import { afterAll, describe, expect, it } from 'vitest';
import { FarWorldSource, readSeaMask } from './voxel-far-cache';
import { forgetSeaColumns, writeWorldSeaMask } from './voxel-sea';
import { writeVoxelWorld } from './voxel-worlds';

const grid = chunkGrid(32);
const root = join(tmpdir(), `tl-voxel-sea-${process.pid}-${Date.now().toString(36)}`);
afterAll(() => rmSync(root, { recursive: true, force: true }));
const SEA = { level: 6, material: 5 };

/** Ground over x, z 0 … 127: a beach from the west edge, a ridge at x 100 … 103 and a basin below the level behind it. */
function ground(breach: boolean): PaletteStore {
  const s = createWorldStore(grid);
  for (let x = 0; x < 128; x++) for (let z = 0; z < 128; z++) {
    let h = x < 96 ? 4 + Math.floor((x * 6) / 96) : 10;
    if (x >= 100 && x <= 103) h = breach && z >= 60 && z <= 67 ? 8 : 18;
    if (x > 103 && x < 124 && z > 8 && z < 120) h = 6;
    if (x >= 124 || z <= 8 || z >= 120) h = x >= 100 ? 18 : h;
    for (let y = 0; y < h; y++) s.setVoxel(x, y, z, { material: 3, role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: 0 });
  }
  return s;
}

describe('the sea mask of a world on disk', () => {
  it('floods from the region files\' edge, keeps a basin behind a ridge dry, and a breach read over its chunks alone joins it as a whole build does', () => {
    const worldDir = join(root, 'w');
    const cache = join(root, 'far');
    mkdirSync(worldDir, { recursive: true });
    writeVoxelWorld(worldDir, { worldId: 'c0112233445566778899aabbccddeeff', edge: 32, layout: 'stacked', footprint: 512 }, ground(false));
    const first = writeWorldSeaMask(new FarWorldSource(worldDir), cache, SEA, 3)!;
    expect(readSeaMask(cache)).toEqual(first);
    expect(first.revision).toBe(3);
    // The region file's box is the edge: 256 m, 128 columns of 2 m from 0.
    expect([first.x0, first.z0, first.width, first.depth]).toEqual([0, 0, 128, 128]);
    expect(seaMaskAt(first, seaColumnOf(8), seaColumnOf(64))).toBe(true);
    expect(seaMaskAt(first, seaColumnOf(110), seaColumnOf(64))).toBe(false);
    // Past the ground (x ≥ 128 within the region) the world holds air: open, reached from the box's east edge.
    expect(seaMaskAt(first, seaColumnOf(200), seaColumnOf(64))).toBe(true);

    rmSync(worldDir, { recursive: true, force: true });
    mkdirSync(worldDir, { recursive: true });
    writeVoxelWorld(worldDir, { worldId: 'c0112233445566778899aabbccddeeff', edge: 32, layout: 'stacked', footprint: 512 }, ground(true));
    const changed = [{ cx: 3, cz: 1 }, { cx: 3, cz: 2 }];
    const after = writeWorldSeaMask(new FarWorldSource(worldDir), cache, SEA, 4, changed)!;
    expect(seaMaskAt(after, seaColumnOf(110), seaColumnOf(64))).toBe(true);
    forgetSeaColumns(worldDir);
    const whole = writeWorldSeaMask(new FarWorldSource(worldDir), cache, SEA, 4)!;
    expect(Buffer.from(encodeSeaMask(after)).equals(Buffer.from(encodeSeaMask(whole)))).toBe(true);
    // No sea: the file goes.
    expect(writeWorldSeaMask(new FarWorldSource(worldDir), cache, null, 5)).toBeNull();
    expect(readSeaMask(cache)).toBeNull();
  });
});
