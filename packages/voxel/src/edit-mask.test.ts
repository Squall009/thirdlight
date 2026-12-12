/**
 * A fill's mask (edit command version 9): the columns of its box it writes,
 * as run lengths or a polygon in metres, between the box's two heights; the
 * barrier role written with it, its undo exact, and the cells it leaves
 * counted against the mask cell by cell.
 */
import { describe, expect, it } from 'vitest';
import { chunkGrid } from './coords';
import { applyEdit, applyUndo } from './edit-apply';
import { canonicalEditCommand, EditCommandError } from './edit-command';
import { maskCount, maskRows, rowHolds } from './edit-mask';
import { createWorldStore, type PaletteStore } from './palette-store';
import { readValue, recordValue, SHAPE_FULL, VOXEL_ROLE, type VoxelRecord } from './record';

const GRID = chunkGrid(16);
const GROUND = recordValue(1, VOXEL_ROLE.terrain, SHAPE_FULL, 0);
const BARRIER = { material: 7, role: VOXEL_ROLE.barrier, wetness: 0 };

function world(): PaletteStore {
  const s = createWorldStore(GRID);
  const rec: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  for (let x = -4; x < 40; x++) for (let z = -4; z < 40; z++) s.setVoxel(x, 0, z, readValue(GROUND, rec));
  return s;
}

const roleAt = (s: PaletteStore, x: number, y: number, z: number): number => s.voxelAt(x, y, z, { material: 0, role: 0, shape: 0, wetness: 0 }).role;

/** A deterministic raster of `w` × `d` columns (x fastest), about a third set, and its runs. */
function raster(w: number, d: number): { bits: boolean[]; runs: number[] } {
  const bits: boolean[] = [];
  let h = 12345;
  for (let i = 0; i < w * d; i++) {
    h = (h * 1103515245 + 12345) >>> 0;
    bits.push((h >>> 16) % 3 === 0);
  }
  const runs: number[] = [];
  let want = false;
  let n = 0;
  for (const b of bits) {
    if (b === want) n++;
    else {
      runs.push(n);
      want = !want;
      n = 1;
    }
  }
  runs.push(n);
  return { bits, runs };
}

describe('a fill\'s mask (edit command version 9)', () => {
  it('is read only from version 9, rebuilt to one payload, and refused when its runs do not cover the box', () => {
    const fill = { v: 9, grid: 0, kind: 'fill', min: [0, 1, 0], max: [3, 2, 1], mode: 'place', voxel: BARRIER };
    expect(canonicalEditCommand({ ...fill, mask: { runs: [0, 2, 6] } })).toEqual({ ...fill, mask: { runs: [0, 2, 6] } });
    expect(canonicalEditCommand({ ...fill, mask: { polygon: [0, -0, 2, 0, 2, 1] } })).toEqual({ ...fill, mask: { polygon: [0, 0, 2, 0, 2, 1] } });
    expect(() => canonicalEditCommand({ ...fill, v: 8, mask: { runs: [0, 8] } })).toThrow(/mask: unknown field/);
    expect(() => canonicalEditCommand({ ...fill, mask: { runs: [0, 2, 5] } })).toThrow(/add up to 7 columns; the box has 8/);
    expect(() => canonicalEditCommand({ ...fill, mask: { runs: [1, 0, 7] } })).toThrow(EditCommandError);
    expect(() => canonicalEditCommand({ ...fill, mask: { polygon: [0, 0, 1, 1] } })).toThrow(/at least three corners/);
    expect(() => canonicalEditCommand({ ...fill, mask: { image: 'bounds.png' } })).toThrow(/read by the backend/);
    expect(() => canonicalEditCommand({ ...fill, mask: { runs: [0, 8], polygon: [0, 0, 1, 0, 1, 1] } })).toThrow(/one of/);
  });

  it('writes the barrier in exactly the columns its runs set, between the box\'s two heights, as one undo', () => {
    const w = 37;
    const d = 23;
    const { bits, runs } = raster(w, d);
    const min = [-2, 1, 3] as const;
    const max = [min[0] + w - 1, 6, min[2] + d - 1] as const;
    const s = world();
    const cmd = canonicalEditCommand({ v: 9, grid: 0, kind: 'fill', min, max, mode: 'place', voxel: BARRIER, mask: { runs } });
    const set = bits.filter(Boolean).length;
    expect(maskCount(cmd.kind === 'fill' ? cmd.mask! : { runs: [] }, min, max)).toBe(set);
    const out = applyEdit({ store: () => s }, cmd);
    expect(out.cells).toBe(set * 6);
    let barrier = 0;
    for (let i = 0; i < w * d; i++) {
      const x = min[0] + (i % w);
      const z = min[2] + Math.floor(i / w);
      for (let y = 0; y <= 7; y++) {
        const r = roleAt(s, x, y, z);
        const want = y === 0 ? VOXEL_ROLE.terrain : bits[i] && y <= 6 ? VOXEL_ROLE.barrier : VOXEL_ROLE.air;
        expect(r, `cell ${x} ${y} ${z}`).toBe(want);
        if (r === VOXEL_ROLE.barrier) barrier++;
      }
    }
    expect(barrier).toBe(set * 6);
    // One undo takes every cell back.
    applyUndo({ store: () => s }, out.chunks);
    for (let i = 0; i < w * d; i++) for (let y = 1; y <= 6; y++) expect(roleAt(s, min[0] + (i % w), y, min[2] + Math.floor(i / w))).toBe(VOXEL_ROLE.air);
  });

  it('writes the columns whose centres lie inside a polygon in metres (even-odd), and only inside the box', () => {
    // A right triangle (0,0) (8,0) (0,8) m: column (x, z) inside where its centre's x + z < 8 m.
    const polygon = [0, 0, 8, 0, 0, 8];
    const min = [-4, 1, -4] as const;
    const max = [20, 1, 20] as const;
    const rows = maskRows({ polygon }, min, max);
    let n = 0;
    for (let x = min[0]; x <= max[0]; x++) for (let z = min[2]; z <= max[2]; z++) {
      const cx = (x + 0.5) * 0.5;
      const cz = (z + 0.5) * 0.5;
      const inside = cx > 0 && cz > 0 && cx + cz < 8;
      expect(rowHolds(rows[z - min[2]]!, x - min[0]), `column ${x} ${z}`).toBe(inside);
      if (inside) n++;
    }
    expect(n).toBe(120);
    const s = world();
    const out = applyEdit({ store: () => s }, canonicalEditCommand({ v: 9, grid: 0, kind: 'fill', min, max, mode: 'place', voxel: BARRIER, mask: { polygon } }));
    expect(out.cells).toBe(120);
    // A box narrower than the polygon writes only its own columns.
    const narrow = canonicalEditCommand({ v: 9, grid: 0, kind: 'fill', min: [0, 2, 0], max: [3, 2, 3], mode: 'place', voxel: BARRIER, mask: { polygon } });
    expect(applyEdit({ store: () => s }, narrow).cells).toBe(16);
    // A square with a square hole (two outlines joined by a seam): the hole's columns are left.
    const holed = [0, 0, 4, 0, 4, 4, 0, 4, 0, 0, 1, 1, 1, 3, 3, 3, 3, 1, 1, 1];
    expect(maskCount({ polygon: holed }, [0, 0, 0], [7, 0, 7])).toBe(64 - 16);
  });

  it('skips the chunks no column of its mask reaches', () => {
    const s = world();
    // One column set at the box's far corner: only that chunk is written.
    const w = 48;
    const runs = [w * w - 1, 1];
    const out = applyEdit({ store: () => s }, canonicalEditCommand({ v: 9, grid: 0, kind: 'fill', min: [0, 1, 0], max: [w - 1, 1, w - 1], mode: 'place', voxel: BARRIER, mask: { runs } }));
    expect(out.cells).toBe(1);
    expect(out.chunks).toHaveLength(1);
    expect(roleAt(s, w - 1, 1, w - 1)).toBe(VOXEL_ROLE.barrier);
  });
});
