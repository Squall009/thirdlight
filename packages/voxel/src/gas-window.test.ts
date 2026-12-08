/**
 * The density window's fill from the gas parts on made cases: each texel is
 * what the voxels hold (a cell's density at 1 cell a texel, the mean of
 * 2 × 2 × 2 at 2, the densest cell's gas as its slot), across a chunk
 * border, for a box that cuts chunks, whatever order the chunks come in.
 */
import { describe, expect, it } from 'vitest';
import { deriveFromStore } from './derive-assembly';
import type { GasPart } from './derived-gas';
import { chunkGrid } from './coords';
import { fillGasWindowBox, GAS_WINDOW_TEXEL_BYTES, gasChunkBox, gasWindowBoxTexels, type GasWindowBox, type GasWindowChunk } from './gas-window';
import { createWorldStore, type PaletteStore } from './palette-store';
import { VOXEL_ROLE } from './record';
import { WORLD_RULES } from './rule-registry';

const grid = chunkGrid(32);
const E = grid.edge;
const MIST = 31;
const SMOKE = 4010;

function world(): PaletteStore {
  const s = createWorldStore(grid);
  for (let x = 0; x < 64; x++) for (let z = 0; z < 32; z++) for (let y = 0; y < 4; y++) s.setVoxel(x, y, z, { material: 2, role: VOXEL_ROLE.terrain, shape: 15, wetness: 0 });
  // A bank across the chunk border at x 32, thinning upward, a smoke column in it, single cells of uneven density.
  for (let x = 20; x < 44; x++) for (let z = 3; z < 20; z++) for (let y = 4; y < 12; y++) s.setVoxel(x, y, z, { material: MIST, role: VOXEL_ROLE.gas, shape: Math.min(15, Math.max(1, 15 - (y - 4) * 2 + ((x * 3 + z) % 3))), wetness: 0 });
  for (let x = 30; x < 35; x++) for (let z = 8; z < 11; z++) for (let y = 6; y < 15; y++) s.setVoxel(x, y, z, { material: SMOKE, role: VOXEL_ROLE.gas, shape: 1 + ((x + y + z) % 15), wetness: 0 });
  s.setVoxel(5, 9, 25, { material: SMOKE, role: VOXEL_ROLE.gas, shape: 7, wetness: 0 });
  return s;
}

function chunks(s: PaletteStore): GasWindowChunk[] {
  const out: GasWindowChunk[] = [];
  for (const cx of [0, 1]) {
    const part = deriveFromStore(s, cx, 0, 0, WORLD_RULES).gas as GasPart | null | undefined;
    if (part != null) out.push({ cx, cy: 0, cz: 0, part });
  }
  return out;
}

/** The reference: each texel of `box` from the voxels (mean density in 0 … 255, the densest cell's material, the first in x, z, y order). */
function reference(s: PaletteStore, box: GasWindowBox, k: number): { density: number[]; material: number[] } {
  const v = { material: 0, role: 0, shape: 0, wetness: 0 };
  const density: number[] = [];
  const material: number[] = [];
  for (let tz = box.lo[2]; tz < box.hi[2]; tz++) for (let ty = box.lo[1]; ty < box.hi[1]; ty++) for (let tx = box.lo[0]; tx < box.hi[0]; tx++) {
    let sum = 0;
    let best = 0;
    let m = 0;
    for (let x = tx * k; x < tx * k + k; x++) for (let z = tz * k; z < tz * k + k; z++) for (let y = ty * k; y < ty * k + k; y++) {
      s.voxelAt(x, y, z, v);
      if (v.material === 0 || v.role !== VOXEL_ROLE.gas || v.shape === 0) continue;
      sum += v.shape;
      if (v.shape > best) [best, m] = [v.shape, v.material];
    }
    density.push(Math.round((sum * 255) / (15 * k * k * k)));
    material.push(m);
  }
  return { density, material };
}

function fill(box: GasWindowBox, k: number, cs: GasWindowChunk[]): { density: number[]; material: number[]; read: number } {
  const slots: number[] = [0];
  const out = new Uint8Array(gasWindowBoxTexels(box) * GAS_WINDOW_TEXEL_BYTES);
  const read = fillGasWindowBox(out, box, k, E, cs, (m) => (slots.includes(m) ? slots.indexOf(m) : slots.push(m) - 1));
  const density: number[] = [];
  const material: number[] = [];
  for (let i = 0; i < out.length; i += 2) {
    density.push(out[i]!);
    material.push(slots[out[i + 1]!]!);
  }
  return { density, material, read };
}

describe('the density window filled from gas parts', () => {
  it('gives each texel the voxels\' density and densest gas at a cell a texel and at 2 × 2 × 2 cells, across a chunk border', () => {
    const s = world();
    const cs = chunks(s);
    expect(cs.length).toBe(2);
    for (const k of [1, 2]) {
      const box: GasWindowBox = { lo: [0, 0, 0], hi: [64 / k, 32 / k, 32 / k] };
      const got = fill(box, k, cs);
      const want = reference(s, box, k);
      expect(got.density).toEqual(want.density);
      expect(got.material).toEqual(want.material);
      // Every gas cell read once; both gases named; the mean of a half-full texel is not the full density.
      expect(got.read).toBe(24 * 17 * 8 + 5 * 3 * 3 + 1);
      expect(new Set(got.material)).toEqual(new Set([0, MIST, SMOKE]));
      expect(got.density.filter((d) => d > 0).length).toBeGreaterThan(100);
    }
  });

  it('fills a box that cuts the chunks with only what lies in it, and the same bytes whatever order the chunks come in', () => {
    const s = world();
    const cs = chunks(s);
    for (const k of [1, 2]) {
      const box: GasWindowBox = { lo: [26 / k, 8 / k, 4 / k], hi: [40 / k, 14 / k, 12 / k] };
      const a = fill(box, k, cs);
      const b = fill(box, k, [...cs].reverse());
      expect(a.density).toEqual(reference(s, box, k).density);
      expect(a.material).toEqual(reference(s, box, k).material);
      expect(b.density).toEqual(a.density);
      expect(b.material).toEqual(a.material);
      expect(a.read).toBeLessThan(24 * 17 * 8);
    }
    // A chunk's box at each texel size, and a texel that does not divide a chunk refused.
    expect(gasChunkBox(1, 0, -1, E, 2)).toEqual({ lo: [16, 0, -16], hi: [32, 16, 0] });
    expect(() => fillGasWindowBox(new Uint8Array(2), { lo: [0, 0, 0], hi: [1, 1, 1] }, 3, E, cs, () => 1)).toThrow(/does not divide/);
  });
});
