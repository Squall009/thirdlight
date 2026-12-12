/**
 * A biome layer's fold: the border blend's share of each biome falling with
 * distance across the band (counts), the same answer for a uniform tile and
 * the same ids written column by column, the rule choice on the ground below
 * and the paint depth, ids the table leaves out passing, and determinism.
 */
import { describe, expect, it } from 'vitest';
import { recordValue, SHAPE_FULL, valueMaterial, VOXEL_ROLE } from '../record';
import { BIOME_BLEND_DEFAULTS, blendedBiomeIds, foldBiome, type BiomeFoldEntry } from './biome-fold';
import { columnTileSide, type ColumnTile } from './column-grid';
import { layerWorldSeed } from './column-hash';
import { foldBox, type FoldBox } from './column-writer';
import { columnReader } from './fold';
import { LAYER_KIND_TABLE } from './kinds';
import { BIOME_GRID } from './layer-format';

const EDGE = 32;
const ROCK = recordValue(7, VOXEL_ROLE.terrain, SHAPE_FULL, 0);
const SEED = layerWorldSeed(new Uint8Array(16).map((_, i) => 5 * i + 2));
const reader = (id: (x: number, z: number) => number) => ({ value: (_c: number, x: number, z: number) => id(x, z) });

/** A box of ground: each column solid rock up to `rows(x, z)` cells. */
function ground(ox: number, oz: number, sx: number, sz: number, rows: (x: number, z: number) => number, sy = 16): FoldBox {
  const b = foldBox(ox, 0, oz, sx, sy, sz);
  for (let x = 0; x < sx; x++) for (let z = 0; z < sz; z++) for (let y = 0; y < rows(ox + x, oz + z); y++) b.values[(x * sz + z) * sy + y] = ROCK;
  return b;
}
const materialAt = (b: FoldBox, x: number, z: number, y: number): number => valueMaterial(b.values[((x - b.ox) * b.sz + (z - b.oz)) * b.sy + y]!);

describe('the border blend', () => {
  // Biome 1 west of x = 0, biome 2 east of it, over a long strip.
  const strip = { ox: -48, oz: 0, sx: 96, sz: 512 };
  const westEast = reader((x) => (x < 0 ? 1 : 2));

  it("each side's share of the other biome falls with distance from the border, and none past the width", () => {
    const ids = blendedBiomeIds(westEast, strip, BIOME_BLEND_DEFAULTS);
    const bins = Array.from({ length: 6 }, () => ({ other: 0, all: 0 }));
    for (let ix = 0; ix < strip.sx; ix++) {
      const x = strip.ox + ix;
      const dM = Math.abs((x + 0.5) * 0.5);
      const bin = Math.min(5, Math.floor(dM / 3));
      for (let iz = 0; iz < strip.sz; iz++) {
        const id = ids[ix * strip.sz + iz]!;
        bins[bin]!.all++;
        if (id !== (x < 0 ? 1 : 2)) bins[bin]!.other++;
      }
    }
    const share = bins.map((b) => b.other / b.all);
    expect(share[0]).toBeGreaterThan(0.2);
    expect(share[0]).toBeLessThan(0.6);
    for (let i = 1; i < 4; i++) expect(share[i]!).toBeLessThan(share[i - 1]!);
    expect(bins[4]!.other + bins[5]!.other).toBe(0);
  });

  it('is the same on every call and moves with its seed; no width is a hard edge', () => {
    const a = blendedBiomeIds(westEast, strip, BIOME_BLEND_DEFAULTS);
    expect(blendedBiomeIds(westEast, strip, BIOME_BLEND_DEFAULTS)).toEqual(a);
    expect(blendedBiomeIds(westEast, strip, { ...BIOME_BLEND_DEFAULTS, seed: 9 })).not.toEqual(a);
    const hard = blendedBiomeIds(westEast, strip, { ...BIOME_BLEND_DEFAULTS, widthM: 0 });
    for (let ix = 0; ix < strip.sx; ix++) expect(hard[ix * strip.sz]).toBe(strip.ox + ix < 0 ? 1 : 2);
  });

  it("a paint of one sample moves no column past the layer's source reach (24 columns at 12 m)", () => {
    const reach = LAYER_KIND_TABLE.biome.sourceReach({ blend: BIOME_BLEND_DEFAULTS }) as number;
    expect(reach).toBe(24);
    const box = { ox: -40, oz: -40, sx: 82, sz: 82 };
    let moved = 0;
    for (const seed of [0, 1, 2, 3]) {
      const blend = { ...BIOME_BLEND_DEFAULTS, seed };
      const was = blendedBiomeIds(reader(() => 1), box, blend);
      // The sample at the origin (cells 0–1 each way) painted biome 2.
      const now = blendedBiomeIds(reader((x, z) => (x >= 0 && x < 2 && z >= 0 && z < 2 ? 2 : 1)), box, blend);
      for (let ix = 0; ix < box.sx; ix++) {
        for (let iz = 0; iz < box.sz; iz++) {
          if (was[ix * box.sz + iz] === now[ix * box.sz + iz]) continue;
          moved++;
          const x = box.ox + ix;
          const z = box.oz + iz;
          expect(x >= -reach && x <= 1 + reach && z >= -reach && z <= 1 + reach).toBe(true);
        }
      }
    }
    expect(moved).toBeGreaterThan(0);
  });

  it('a box folded in parts answers as the whole box', () => {
    const whole = blendedBiomeIds(westEast, { ox: -40, oz: 0, sx: 64, sz: 32 }, BIOME_BLEND_DEFAULTS);
    const left = blendedBiomeIds(westEast, { ox: -40, oz: 0, sx: 32, sz: 32 }, BIOME_BLEND_DEFAULTS);
    const right = blendedBiomeIds(westEast, { ox: -8, oz: 0, sx: 32, sz: 32 }, BIOME_BLEND_DEFAULTS);
    expect([...whole.subarray(0, 32 * 32)]).toEqual([...left]);
    expect([...whole.subarray(32 * 32)]).toEqual([...right]);
  });
});

describe('the biome fold', () => {
  // High ground (rows 0–7, its top at 4 m) west of x = 16, low ground (rows 0–3, at 2 m) east of it.
  const box = (): FoldBox => ground(0, 0, 32, 8, (x) => (x < 16 ? 8 : 4));
  const HIGH = 9;
  const LOW = 10;
  const hills: BiomeFoldEntry = { depthM: 1, rules: [{ material: HIGH, conditions: { height: { min: 3 } } }], fallback: LOW };

  it('paints the first rule that holds on the ground below, else the fallback, down to the depth', () => {
    const b = box();
    const changed = foldBiome(b, 3, reader(() => 1), null, BIOME_BLEND_DEFAULTS, new Map([[1, hills]]), SEED);
    expect(changed).toBe(32 * 8 * 2);
    expect([materialAt(b, 2, 3, 7), materialAt(b, 2, 3, 6), materialAt(b, 2, 3, 5)]).toEqual([HIGH, HIGH, 7]);
    expect([materialAt(b, 20, 3, 3), materialAt(b, 20, 3, 2), materialAt(b, 20, 3, 1)]).toEqual([LOW, LOW, 7]);
    const deep = box();
    foldBiome(deep, 3, reader(() => 1), null, BIOME_BLEND_DEFAULTS, new Map([[1, { ...hills, depthM: 2 }]]), SEED);
    expect(materialAt(deep, 2, 3, 4)).toBe(HIGH);
    expect(materialAt(deep, 2, 3, 3)).toBe(7);
  });

  it('passes biome 0 and an id the table leaves out', () => {
    const b = box();
    const was = b.values.slice();
    expect(foldBiome(b, 3, reader((x) => (x < 16 ? 0 : 2)), null, { ...BIOME_BLEND_DEFAULTS, widthM: 0 }, new Map([[1, hills]]), SEED)).toBe(0);
    expect(b.values).toEqual(was);
  });

  it('a uniform tile folds as the same ids written column by column', () => {
    const form = BIOME_GRID;
    const side = columnTileSide(EDGE, form);
    const uniform = columnReader(form, EDGE, (cx): ColumnTile => (cx < 1 ? { kind: 'uniform', values: [1] } : { kind: 'uniform', values: [2] }));
    const samples = columnReader(form, EDGE, (cx): ColumnTile => ({ kind: 'samples', channels: [new Uint16Array(side * side).fill(cx < 1 ? 1 : 2)] }));
    const biomes = new Map([[1, hills], [2, { depthM: 0.5, rules: [], fallback: 11 }]]);
    const a = ground(0, 0, 64, 16, () => 8);
    const b = ground(0, 0, 64, 16, () => 8);
    const na = foldBiome(a, 3, uniform, null, BIOME_BLEND_DEFAULTS, biomes, SEED);
    expect(na).toBeGreaterThan(0);
    expect(foldBiome(b, 3, samples, null, BIOME_BLEND_DEFAULTS, biomes, SEED)).toBe(na);
    expect(b.values).toEqual(a.values);
  });
});
