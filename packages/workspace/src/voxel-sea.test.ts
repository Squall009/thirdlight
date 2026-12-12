/**
 * The sea mask built from a world on disk through the far build's reader: flooded from the world's edge, a basin
 * behind a ridge dry; a breach dug and the mask read again over the changed chunks alone equals one built whole.
 * The far build composes the sea's cells from it, and a rebuild over a breach builds the flipped columns' sea again.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkGrid, createWorldStore, encodeSeaMask, seaColumnOf, seaMaskAt, SHAPE_FULL, VOXEL_ROLE, type PaletteStore } from '@thirdlight/voxel';
import { afterAll, describe, expect, it } from 'vitest';
import { FAR_REBUILT_FOLDER } from './voxel-far-bake';
import { FarWorldSource, readSeaMask } from './voxel-far-cache';
import { buildFarCache, FAR_COLUMNS_FOLDER } from './voxel-far-build';
import { rebuildFarWorldCache } from './voxel-far-jobs';
import { forgetSeaColumns, worldSeaMask, writeWorldSeaMask } from './voxel-sea';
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

/** Every file under a far cache folder but its manifest and its rebuilt store, relative path → base64. */
function filesOf(dir: string, sub = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of readdirSync(join(dir, sub), { withFileTypes: true })) {
    const rel = sub === '' ? e.name : `${sub}/${e.name}`;
    if (rel === FAR_REBUILT_FOLDER || rel === FAR_COLUMNS_FOLDER || rel === 'far.json') continue;
    if (e.isDirectory()) Object.assign(out, filesOf(dir, rel));
    else out[rel] = readFileSync(join(dir, rel)).toString('base64');
  }
  return out;
}

describe('the far build with the sea composed', () => {
  it('reads the sea\'s cells into the far levels; a rebuild over a breach builds the flipped columns again, equal to a whole build', async () => {
    const worldDir = join(root, 'far-w');
    mkdirSync(worldDir, { recursive: true });
    const meta = { worldId: 'd0112233445566778899aabbccddeeff', edge: 32 as const, layout: 'stacked' as const, footprint: 512 as const };
    writeVoxelWorld(worldDir, meta, ground(false));
    forgetSeaColumns(worldDir);
    const a = worldSeaMask(new FarWorldSource(worldDir), SEA)!;
    const seaA = { spec: SEA, mask: a.mask };
    const composed = new FarWorldSource(worldDir, [], true, seaA).chunk(0, 0, 2);
    expect(typeof composed === 'object' && composed !== null && composed.role.includes(VOXEL_ROLE.liquid)).toBe(true);
    const plain = new FarWorldSource(worldDir).chunk(0, 0, 2);
    expect(typeof plain === 'object' && plain !== null && plain.role.includes(VOXEL_ROLE.liquid)).toBe(false);
    const cache = join(root, 'far-a');
    await buildFarCache(worldDir, cache, { sea: seaA });
    const dry = filesOf(cache);
    const unseaed = join(root, 'far-none');
    await buildFarCache(worldDir, unseaed);
    expect(filesOf(unseaed), 'the sea is in the far levels').not.toEqual(dry);

    // The ridge breached: the basin's columns flip, and their rows are built again with the chunks the dig changed.
    rmSync(worldDir, { recursive: true, force: true });
    mkdirSync(worldDir, { recursive: true });
    writeVoxelWorld(worldDir, meta, ground(true));
    const changed = [{ cx: 3, cy: 0, cz: 1 }, { cx: 3, cy: 0, cz: 2 }];
    const b = worldSeaMask(new FarWorldSource(worldDir), SEA, changed, a.mask)!;
    expect(b.flipped.length).toBeGreaterThan(0);
    const seaB = { spec: SEA, mask: b.mask };
    const src = new FarWorldSource(worldDir, [], true, seaB);
    const all = new Map(changed.map((c) => [`${c.cx},${c.cy},${c.cz}`, c]));
    for (const { cx, cz } of b.flipped) for (const cy of src.seaChunkRows(cx, cz)) all.set(`${cx},${cy},${cz}`, { cx, cy, cz });
    rebuildFarWorldCache(worldDir, cache, [...all.values()], [], seaB);
    const whole = join(root, 'far-b');
    await buildFarCache(worldDir, whole, { sea: seaB });
    expect(filesOf(cache)).toEqual(filesOf(whole));
    // The flipped columns reach past the chunks the dig changed (the basin runs z 9 … 119: chunk rows cz 0 … 3), each
    // its one row the sea can hold cells in (level 6 m: chunk row 0; the bed closes every cell column).
    expect(b.flipped.map((c) => `${c.cx},${c.cz}`).sort()).toEqual(['3,0', '3,1', '3,2', '3,3']);
    for (const { cx, cz } of b.flipped) expect(src.seaChunkRows(cx, cz)).toEqual([0]);
  });
});
