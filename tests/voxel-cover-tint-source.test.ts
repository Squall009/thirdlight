/**
 * The ground cover tints' source: each covered voxel material's cover colour, share and reach, read from the Basic
 * Kit's own cover models (real files on disk) as a page reads them.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import type { DressingSpecies } from '../packages/project-model/src/dressing';
import type { MaterialDef } from '../packages/project-model/src/materials';
import { readModelGeometry } from '../packages/project-model/src/model-collision';
import { coverGroundTint, coverSpeciesCoverage, modelFootprintM2, voxelCoverTints, type CoverModelRead, type CoverTintReads } from '../packages/project-model/src/voxel-cover-tint-source';
import type { VoxelCoverTable } from '../packages/project-model/src/voxel-dressing-source';

const KIT = new URL('../packs/basic-kit/assets/models/', import.meta.url);
const glb = (name: string): Uint8Array => new Uint8Array(readFileSync(fileURLToPath(new URL(`${name}.glb`, KIT))));

/** The GLB's first material's base colour factor (linear rgb), read from its JSON chunk. */
function fileFactor(bytes: Uint8Array): number[] {
  const len = new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + len))) as { materials: { pbrMetallicRoughness: { baseColorFactor: number[] } }[] };
  return json.materials[0]!.pbrMetallicRoughness.baseColorFactor.slice(0, 3);
}

const COVER_MATERIAL = { materialId: 'cover-plants', name: 'Cover plants', shader: 'foliage', params: { color: '#ffffff' }, textures: { map: 'cover-atlas' } } as unknown as MaterialDef;
/** The atlas's texels: one sRGB colour, opaque (2 × 2). */
const ATLAS = { data: new Uint8Array([200, 100, 50, 255, 200, 100, 50, 255, 200, 100, 50, 255, 200, 100, 50, 255]), width: 2, height: 2 };
const srgb = (v: number): number => ((v / 255 + 0.055) / 1.055) ** 2.4;

/** Reads over the kit's files: the grass maps its material onto the project's (the atlas), the flower draws its file's own colour. */
function reads(models: Record<string, CoverModelRead>): CoverTintReads & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    model: (id) => {
      asked.push(id);
      return Promise.resolve(models[id] ?? null);
    },
    texels: (t) => Promise.resolve(t.kind === 'asset' && t.assetId === 'cover-atlas' ? ATLAS : null),
    materials: [COVER_MATERIAL],
  };
}

const grass: DressingSpecies = { model: 'grass', class: 'cover', density: 7, scale: [0.75, 1.3], coverDistance: 30 };
const flower: DressingSpecies = { model: 'flower', class: 'cover', density: 2, spacing: 0.35, scale: [0.8, 1.2] };
const tree: DressingSpecies = { model: 'tree', class: 'large', density: 0.1 };

describe("a species' share of the ground", () => {
  it('is its density (no more than its spacing lets stand) × its footprint × its mean scale²', () => {
    expect(coverSpeciesCoverage({ density: 4, spacing: 0.25, scale: [1, 2] }, 0.5)).toBeCloseTo(4 * 0.5 * (7 / 3), 12);
    // Spacing 0.5 lets four a square metre stand, whatever the density asks.
    expect(coverSpeciesCoverage({ density: 10, spacing: 0.5 }, 0.1)).toBeCloseTo(0.4, 12);
    expect(coverSpeciesCoverage({ density: 3 }, 0)).toBe(0);
  });

  it('is capped at the whole ground, the colours weighed by coverage and the reach the farthest', () => {
    const t = coverGroundTint([
      { rgb: [1, 0, 0], coverage: 0.9, reachM: 20 },
      { rgb: [0, 0, 1], coverage: 0.3, reachM: 45 },
    ])!;
    expect(t.share).toBe(1);
    expect(t.reachM).toBe(45);
    expect(t.rgb[0]).toBeCloseTo(0.75, 12);
    expect(t.rgb[2]).toBeCloseTo(0.25, 12);
    expect(coverGroundTint([{ rgb: [1, 1, 1], coverage: 0, reachM: 40 }])).toBeNull();
  });

  it("a cover model's footprint is what its drawn level hides seen from above, far less than its box for a tuft", () => {
    const g = readModelGeometry(glb('basic-grass'), { surface: true });
    if (!g.ok) throw new Error(g.message);
    const f = modelFootprintM2(g.geometry, null);
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const p of g.geometry.primitives.filter((q) => !q.collision && !q.occluder && !q.higherLod)) for (const v of p.positions) [x0, x1, z0, z1] = [Math.min(x0, v[0]), Math.max(x1, v[0]), Math.min(z0, v[2]), Math.max(z1, v[2])];
    expect(f).toBeGreaterThan(0.005);
    expect(f).toBeLessThan(((x1 - x0) * (z1 - z0)) / 3);
  });

  it('a flat unit square drawn level hides one square metre', () => {
    const square = { primitives: [{ piece: '', collision: false, higherLod: false, pieceCollision: false, occluder: false, node: 'n', primitive: 0, local: [], positions: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], triangles: [[0, 1, 2], [0, 2, 3]] }], skipped: [] } as unknown as Parameters<typeof modelFootprintM2>[0];
    expect(modelFootprintM2(square, null)).toBeCloseTo(1, 12);
  });
});

describe('every covered material gets its tint', () => {
  const table: VoxelCoverTable = {
    dressings: [
      { dressingId: 'meadow', species: [grass, flower, tree] },
      { dressingId: 'woods', species: [tree] },
    ],
    materials: [
      [3, 0],
      [5, 1],
    ],
  };
  const models = { grass: { bytes: glb('basic-grass'), materials: { cover: 'cover-plants' } }, flower: { bytes: glb('basic-flower') } };

  it("a dressing of two species tints toward their colours weighed by the ground each covers; a material without cover gets none", async () => {
    const r = reads(models);
    const tints = await voxelCoverTints(table, r);
    expect([...tints.keys()]).toEqual([3]);
    const t = tints.get(3)!;
    // The grass draws the project's material (white × the atlas's texel), the flower its file's own colour.
    const g = [srgb(200), srgb(100), srgb(50)];
    const f = fileFactor(glb('basic-flower'));
    const fp = (name: string): number => {
      const geo = readModelGeometry(glb(name), { surface: true });
      if (!geo.ok) throw new Error(geo.message);
      return modelFootprintM2(geo.geometry, null);
    };
    const wg = coverSpeciesCoverage(grass, fp('basic-grass'));
    const wf = coverSpeciesCoverage(flower, fp('basic-flower'));
    for (let k = 0; k < 3; k++) expect(t.rgb[k]).toBeCloseTo((g[k]! * wg + f[k]! * wf) / (wg + wf), 6);
    expect(t.share).toBeCloseTo(Math.min(1, wg + wf), 12);
    // The farthest of its species' reaches: the grass's own 30 m, the flower's the cover default (40 m).
    expect(t.reachM).toBe(40);
    // A large species is never read; each model once.
    expect(r.asked.sort()).toEqual(['flower', 'grass']);
  });

  it('two plants sharing one atlas each take the colour of their own part of it, not the atlas mean', async () => {
    // The kit's atlas is a column a plant part (the reeds' left of 0.375, the grass's right of it): red on the left only.
    const w = 32;
    const strip = { data: Uint8Array.from({ length: w * 4 }, (_, i) => [(i >> 2) < 12 ? 255 : 0, 128, 128, 255][i % 4]!), width: w, height: 1 };
    const both: CoverTintReads = { ...reads({}), model: (id) => Promise.resolve(id === 'grass' ? models.grass : id === 'reed' ? { bytes: glb('basic-reed'), materials: { cover: 'cover-plants' } } : null), texels: () => Promise.resolve(strip) };
    const one = (species: DressingSpecies): VoxelCoverTable => ({ dressings: [{ dressingId: 'd', species: [species] }], materials: [[1, 0]] });
    const g = (await voxelCoverTints(one(grass), both)).get(1)!.rgb;
    const f = (await voxelCoverTints(one({ ...grass, model: 'reed' }), both)).get(1)!.rgb;
    // The atlas's mean red is 12/32 for both; each reads its own columns.
    expect(g[0]).toBe(0);
    expect(f[0]).toBeCloseTo(1, 6);
    // Green and blue are the strip's one value everywhere.
    expect(g[1]).toBeCloseTo(srgb(128), 6);
  });

  it('a species whose model does not read leaves the others to tint; none that reads, no tint', async () => {
    const onlyFlower = await voxelCoverTints(table, reads({ flower: models.flower }));
    const f = fileFactor(glb('basic-flower'));
    for (let k = 0; k < 3; k++) expect(onlyFlower.get(3)!.rgb[k]).toBeCloseTo(f[k]!, 6);
    expect((await voxelCoverTints(table, reads({}))).size).toBe(0);
  });
});
