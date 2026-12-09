/**
 * The cover tints as a page reads them: the species' models and the KTX2 their material draws (the Basic Kit's real
 * files), the texture's tail handed to the transcoder and its mean level averaged; the held map a page's draws read.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { readKtx2Layout, type MaterialDef, type VoxelCoverTable } from '@thirdlight/project-model';

import { coverTintOffFromUrl, coverTintsOf, CoverTintsHeld, type CoverTintHost } from '../packages/three-adapter/src/voxel-cover-tint-reads';
import { wholeFileSource, type DecodedLevels } from '../packages/three-adapter/src/voxel-slot-files';

const KIT = new URL('../packs/basic-kit/assets/', import.meta.url);
const file = (p: string): Uint8Array => new Uint8Array(readFileSync(fileURLToPath(new URL(p, KIT))));

const table: VoxelCoverTable = { dressings: [{ dressingId: 'meadow', species: [{ model: 'grass', class: 'cover', density: 7 }] }], materials: [[4, 0]] };
const material = { materialId: 'plants', name: 'Plants', shader: 'foliage', params: { color: '#ffffff' }, textures: { map: 'atlas' } } as unknown as MaterialDef;

/** A transcoder stand-in: what it was handed, and levels of one sRGB colour (a 32², a 16² and a 4² level). */
function decoder(rgb: readonly number[]): { decode: (b: Uint8Array) => Promise<DecodedLevels>; handed: Uint8Array[]; disposed: number } {
  const out = { handed: [] as Uint8Array[], disposed: 0, decode: (b: Uint8Array): Promise<DecodedLevels> => {
    out.handed.push(b);
    const level = (n: number) => ({ width: n, height: n, data: Uint8Array.from({ length: n * n * 4 }, (_, i) => (i % 4 === 3 ? 255 : rgb[i % 4]!)) });
    return Promise.resolve({ mipmaps: [level(32), level(16), level(4)], format: 0, type: 0, dispose: () => void out.disposed++ });
  } };
  return out;
}

function host(decode: (b: Uint8Array) => Promise<DecodedLevels>): CoverTintHost {
  return {
    model: (id) => Promise.resolve(id === 'grass' ? { bytes: file('models/basic-grass.glb'), materials: { cover: 'plants' } } : null),
    texture: (id) => Promise.resolve(id === 'atlas' ? wholeFileSource(file('textures/basic-cover-albedo.ktx2')) : null),
    materials: [material],
    decodeRgba: decode,
  };
}

const srgb = (v: number): number => ((v / 255 + 0.055) / 1.055) ** 2.4;

describe('a page reads its cover tints', () => {
  it("hands the transcoder the texture's tail as a KTX2 and tints by its mean level's colour", async () => {
    const d = decoder([60, 140, 30]);
    const tints = await coverTintsOf(table, host(d.decode));
    expect(d.handed.length).toBe(1);
    const layout = readKtx2Layout(d.handed[0]!);
    expect(layout.ok).toBe(true);
    expect(d.disposed).toBe(1);
    const t = tints.get(4)!;
    expect(t.rgb.map((v) => Number(v.toFixed(6)))).toEqual([srgb(60), srgb(140), srgb(30)].map((v) => Number(v.toFixed(6))));
    expect(t.share).toBeGreaterThan(0);
    expect(t.reachM).toBe(40);
  });

  it('a texture that does not decode leaves its factor; no table, no tints', async () => {
    const tints = await coverTintsOf(table, host(() => Promise.reject(new Error('no transcoder'))));
    expect(tints.get(4)!.rgb).toEqual([1, 1, 1]);
    expect((await coverTintsOf(null, host(decoder([0, 0, 0]).decode))).size).toBe(0);
  });

  it('the held tints are none until read, then the last table asked (an older read settling late is dropped)', async () => {
    const held = new CoverTintsHeld();
    expect(held.now()).toBeUndefined();
    let release: () => void = () => undefined;
    const slow = new Promise<void>((r) => (release = r));
    const late = host(async (b) => {
      await slow;
      return decoder([255, 0, 0]).decode(b);
    });
    const first = held.load(table, late);
    await held.load(table, host(decoder([0, 0, 255]).decode));
    release();
    await first;
    expect(held.settled).toBe(1);
    expect(held.now()!.get(4)!.rgb[2]).toBeCloseTo(1, 6);
  });

  it('the bench switch turns them off', () => {
    expect(coverTintOffFromUrl('?coverTint=off')).toBe(true);
    expect(coverTintOffFromUrl('?coverTint=on')).toBe(false);
    expect(coverTintOffFromUrl('')).toBe(false);
  });
});
