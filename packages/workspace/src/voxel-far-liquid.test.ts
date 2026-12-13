/**
 * The far cache's fluid side files on real files: a cache built now is
 * format 7 with its liquid channel (none on this dry ground, every level
 * listed); channels written beside its nodes read back column for column (a
 * node with no liquid on top stores nothing and reads as none), are listed
 * in the manifest for every kept level and ship with the cache; a cache
 * whose channel is not built, or is of an older version, is built again, one of an older format refused; the sea mask beside the cache reads back
 * bit for bit, ships with it and goes when written as none. The codecs
 * refuse what they cannot hold.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkGrid, createWorldStore, decodeFarLiquidChannel, decodeSeaMask, encodeFarLiquidChannel, encodeSeaMask, FAR_CACHE_FORMAT, FAR_LIQUID_CHANNEL_VERSION, FAR_LIQUID_DEPTH_NONE, SEA_MASK_FILE, seaMaskAt, SHAPE_FULL, VOXEL_ROLE, type SeaMask } from '@thirdlight/voxel';
import { afterAll, describe, expect, it } from 'vitest';
import { FAR_CACHE_MANIFEST, farCacheDir, farCacheFiles, FarCacheReader, farCacheStale, readFarCacheManifest, readSeaMask, writeFarLiquidChannels, writeSeaMask } from './voxel-far-cache';
import { buildFarCache } from './voxel-far-build';
import { readVoxelWorldManifest, writeVoxelWorld } from './voxel-worlds';

const grid = chunkGrid(32);
const root = join(tmpdir(), `tl-voxel-far-liquid-${process.pid}-${Date.now().toString(36)}`);
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function builtCache(name: string): Promise<{ dir: string; worldDir: string }> {
  const projectDir = join(root, name);
  const worldDir = join(projectDir, 'voxels', 'w');
  mkdirSync(worldDir, { recursive: true });
  const s = createWorldStore(grid);
  for (let x = -40; x < 40; x++) for (let z = -40; z < 40; z++) for (let y = -4; y < 2; y++) s.setVoxel(x, y, z, { material: 3, role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: 0 });
  writeVoxelWorld(worldDir, { worldId: 'b0112233445566778899aabbccddeeff', edge: 32, layout: 'stacked', footprint: 512 }, s);
  const dir = farCacheDir(projectDir, 'w');
  await buildFarCache(worldDir, dir);
  return { dir, worldDir };
}

/** A channel whose first `n` columns hold `material` at `height`, column i `i % 256` quarter metres deep (255: no bed). */
function channel(n: number, material: number, height: number): { edge: number; height: Uint8Array; material: Uint16Array; depth: Uint8Array } {
  const h = new Uint8Array(32 * 32);
  const m = new Uint16Array(32 * 32);
  const d = new Uint8Array(32 * 32).fill(FAR_LIQUID_DEPTH_NONE);
  h.fill(height, 0, n);
  m.fill(material, 0, n);
  if (material !== 0) for (let i = 0; i < n; i++) d[i] = i % 256;
  return { edge: 32, height: h, material: m, depth: d };
}

describe('the far liquid channel and the sea mask on disk', () => {
  it('a built cache is format 7 with an empty channel; channels written read back column for column and ship with the cache', async () => {
    const { dir, worldDir } = await builtCache('channel');
    const m = readFarCacheManifest(dir);
    expect(m.format).toBe(FAR_CACHE_FORMAT);
    expect(FAR_CACHE_FORMAT).toBe(7);
    expect(m.liquid?.levels.map((l) => l.nodes)).toEqual(Array.from({ length: m.maxLevel - m.minLevel + 1 }, () => 0));
    const lake = { level: m.minLevel, nx: 0, ny: -1, nz: 0 };
    const dry = { level: m.minLevel, nx: -1, ny: -1, nz: 0 };
    const top = { level: m.maxLevel, nx: 0, ny: -1, nz: 0 };
    const a = channel(100, 5, 130);
    const b = channel(1024, 0, 0);
    const c = channel(7, 4095, 255);
    const liquid = writeFarLiquidChannels(dir, [{ node: lake, channel: a }, { node: dry, channel: b }, { node: top, channel: c }]);
    expect(liquid.levels.map((l) => l.level)).toEqual(Array.from({ length: m.maxLevel - m.minLevel + 1 }, (_, i) => m.minLevel + i));
    const after = readFarCacheManifest(dir);
    expect(after.liquid).toEqual(liquid);
    // The nodes and bricks are untouched.
    expect(after.levels).toEqual(m.levels);
    expect(after.bricks).toEqual(m.bricks);
    const r = new FarCacheReader(dir);
    expect(r.liquidChannel(lake), 'heights, liquids and depths (no bed: 255) column for column').toEqual(a);
    expect(r.liquidChannel(top)).toEqual(c);
    expect(r.liquidChannel(dry), 'no liquid on top: nothing stored').toBeNull();
    expect(liquid.levels.reduce((n, l) => n + l.nodes, 0)).toBe(2);
    const files = farCacheFiles(dir);
    expect(files.filter((f) => f.startsWith('Q')).length).toBe(liquid.levels.reduce((n, l) => n + l.regions.length, 0));
    expect(farCacheStale(dir, readVoxelWorldManifest(worldDir))).toBeNull();
  }, 60_000);

  it('a cache whose liquid channel is not built, or is of an older version, is built again for it; formats 3 and 8 are refused', async () => {
    const { dir, worldDir } = await builtCache('format');
    const m = JSON.parse(readFileSync(join(dir, FAR_CACHE_MANIFEST), 'utf8')) as Record<string, unknown> & { liquid: { version: number } };
    expect(m.liquid.version).toBe(FAR_LIQUID_CHANNEL_VERSION);
    expect(FAR_LIQUID_CHANNEL_VERSION).toBe(2);
    writeFileSync(join(dir, FAR_CACHE_MANIFEST), JSON.stringify({ ...m, liquid: { ...m.liquid, version: 1 } }));
    expect(farCacheStale(dir, readVoxelWorldManifest(worldDir))).toBe('liquid channel version 1, now 2: built again');
    // The version is checked before the revision: an old channel at an old revision is still its version's.
    expect(farCacheStale(dir, { ...readVoxelWorldManifest(worldDir), revision: 99 })).toMatch(/liquid channel version 1/);
    writeFileSync(join(dir, FAR_CACHE_MANIFEST), JSON.stringify({ ...m, liquid: undefined }));
    expect(readFarCacheManifest(dir).liquid).toBeUndefined();
    expect(farCacheStale(dir, readVoxelWorldManifest(worldDir))).toBe('no liquid channel: built again with it');
    expect(new FarCacheReader(dir).liquidChannel({ level: 2, nx: 0, ny: -1, nz: 0 })).toBeNull();
    for (const format of [3, 8]) {
      writeFileSync(join(dir, FAR_CACHE_MANIFEST), JSON.stringify({ ...m, format }));
      expect(() => readFarCacheManifest(dir)).toThrow(new RegExp(`far cache format ${format}`));
    }
  }, 60_000);

  it('the sea mask beside the cache reads back bit for bit, ships with it, and goes when written as none', async () => {
    const { dir } = await builtCache('sea');
    expect(readSeaMask(dir)).toBeNull();
    const bits = new Uint8Array(Math.ceil((13 * 7) / 8));
    bits[0] = 0b1010_0001;
    bits[11] = 0b0000_0001;
    const mask: SeaMask = { revision: 2 ** 33 + 5, x0: -6, z0: 3, width: 13, depth: 7, bits };
    writeSeaMask(dir, mask);
    const back = readSeaMask(dir)!;
    expect(back).toEqual(mask);
    expect(seaMaskAt(back, -6, 3)).toBe(true);
    expect(seaMaskAt(back, -5, 3)).toBe(false);
    expect(seaMaskAt(back, -1, 3)).toBe(true);
    // Bit 88: row 6 (88 = 6 × 13 + 10), column 10.
    expect(seaMaskAt(back, 4, 9)).toBe(true);
    expect(seaMaskAt(back, -7, 3), 'outside the box is not sea').toBe(false);
    expect(seaMaskAt(back, -6, 10)).toBe(false);
    expect(farCacheFiles(dir)).toContain(SEA_MASK_FILE);
    writeSeaMask(dir, null);
    expect(readSeaMask(dir)).toBeNull();
    expect(farCacheFiles(dir)).not.toContain(SEA_MASK_FILE);
  }, 60_000);

  it('the codecs refuse what they cannot hold', () => {
    const many = channel(0, 0, 0);
    for (let i = 0; i < 256; i++) many.material[i] = i + 1;
    expect(() => encodeFarLiquidChannel(many)).toThrow(/255 liquids/);
    const one = encodeFarLiquidChannel(channel(3, 9, 40));
    expect(one.length, 'version, palette of one, two bytes and a depth byte a column').toBe(2 + 2 + 32 * 32 * 3);
    expect(decodeFarLiquidChannel(one, 32)).toEqual(channel(3, 9, 40));
    expect(() => decodeFarLiquidChannel(one, 16)).toThrow(/edge 16/);
    // No older blob is read: a cache holding one is stale and built again.
    expect(() => decodeFarLiquidChannel(Uint8Array.of(1, ...one.slice(1)), 32)).toThrow(/version 1, expected 2/);
    expect(() => decodeFarLiquidChannel(one.slice(0, 2 + 2 + 32 * 32 * 2), 32)).toThrow(/bytes/);
    const bad = one.slice();
    bad[4 + 1] = 2;
    expect(() => decodeFarLiquidChannel(bad, 32)).toThrow(/palette of 1/);
    const sea = encodeSeaMask({ revision: 1, x0: 0, z0: 0, width: 3, depth: 3, bits: new Uint8Array(2) });
    expect(() => decodeSeaMask(sea.slice(0, sea.length - 1))).toThrow(/bytes/);
    expect(() => decodeSeaMask(Uint8Array.of(1, 2, 3, 4, ...sea.slice(4)))).toThrow(/TLSM/);
    expect(() => encodeSeaMask({ revision: 1, x0: 0, z0: 0, width: 3, depth: 3, bits: new Uint8Array(1) })).toThrow(RangeError);
  });
});
