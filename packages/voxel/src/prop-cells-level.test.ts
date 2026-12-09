/**
 * Prop cells left out of the mesh rings: a coarser level below the derive's `propCellsLevel` reads a prop cell as
 * level 0 does (open: no body, no face, no shader entry; the ground and walls round it closed as if it were air),
 * since the object's model draws there; from that level up its cells are drawn as a body, as before. Derived through
 * the real chain (the mip tree's downsample, the chunk derive under the world rules), counted, not pictured.
 */
import { describe, expect, it } from 'vitest';
import { cellOutputs } from './derived-cell';
import { encodeDerived, type DerivedData } from './derived-data';
import { chunkGrid } from './coords';
import { MipTree, deriveMipNode } from './mip-derive';
import { createWorldStore, type PaletteStore } from './palette-store';
import { FAR_OPEN_ROLE, OPEN_ROLE, openRolesAt, propCellsOpenAt, VOXEL_ROLE } from './index';
import { propForm, FORM_BODY, FORM_PROP_WHOLE } from './case-forms';
import { shaderEntry } from './derived-shader';
import { recordValue, SHAPE_FULL } from './record';
import { WORLD_RULES } from './rule-registry';

const grid = chunkGrid(32);
const R = VOXEL_ROLE;
const GROUND = 2;
const TRUNK = 5;
/** Ground 8 cells deep over a 64-cell square (a level-1 node's cells), and a trunk 4 cells a side and 16 tall on it. */
function world(trunk: boolean): PaletteStore {
  const s = createWorldStore(grid);
  for (let x = 0; x < 64; x++) for (let z = 0; z < 64; z++) for (let y = 0; y < 8; y++) s.setVoxel(x, y, z, { material: GROUND, role: R.terrain, shape: SHAPE_FULL, wetness: 0 });
  if (trunk) for (let x = 24; x < 28; x++) for (let z = 24; z < 28; z++) for (let y = 8; y < 24; y++) s.setVoxel(x, y, z, { material: TRUNK, role: R.prop, shape: SHAPE_FULL, wetness: 0 });
  return s;
}

/** An array's bytes as text, to compare two outputs whole. */
const text = (a: ArrayBufferView): string => Array.from(new Uint8Array(a.buffer, a.byteOffset, a.byteLength)).join(',');
const bytes = (d: DerivedData, part: 'ground' | 'base'): string => `${text(d[part].vertices)}/${text(d[part].indices)}`;

/** The trunk's cells in a node of `level` (the node's own cells: 2^level level-0 cells each). */
function trunkCells(level: number): Array<[number, number, number]> {
  const out: Array<[number, number, number]> = [];
  const k = 1 << level;
  for (let x = 24 / k; x < 28 / k; x++) for (let z = 24 / k; z < 28 / k; z++) for (let y = 8 / k; y < 24 / k; y++) out.push([x, y, z]);
  return out;
}

describe('prop cells and the levels that leave them to the model', () => {
  it('reads the near rows below the prop cells level and the far rows from it, differing only in the bodies drawn only far', () => {
    expect([0, 1, 2, 3].map((l) => propCellsOpenAt(l, 3))).toEqual([true, true, true, false]);
    expect([0, 1, 2].map((l) => propCellsOpenAt(l))).toEqual([true, false, false]);
    expect(openRolesAt(2, 3)).toBe(OPEN_ROLE);
    expect(openRolesAt(2, 2)).toBe(FAR_OPEN_ROLE);
    const differ = [...OPEN_ROLE.keys()].filter((r) => OPEN_ROLE[r] !== FAR_OPEN_ROLE[r]);
    expect(differ).toEqual([R.prop]);
    const whole = recordValue(TRUNK, R.prop, SHAPE_FULL, 0);
    expect([propForm(whole, 0, 3), propForm(whole, 1, 3), propForm(whole, 1, 1), propForm(whole, 3, 3)]).toEqual([FORM_PROP_WHOLE, FORM_PROP_WHOLE, FORM_BODY, FORM_BODY]);
    expect([shaderEntry(TRUNK, 0, R.prop, 1, 3), shaderEntry(TRUNK, 0, R.prop, 1, 1)]).toEqual([0, TRUNK]);
  });

  it('a level-1 and a level-2 node below the level hold no prop face and close the ground under a trunk, as level 0 does', () => {
    const props = new MipTree(world(true));
    const bare = new MipTree(world(false));
    for (const level of [1, 2]) {
      const node = { level, nx: 0, ny: 0, nz: 0 };
      const open = deriveMipNode(props, node, WORLD_RULES, undefined, null, 3);
      const without = deriveMipNode(bare, node, WORLD_RULES, undefined, null, 3);
      const drawn = deriveMipNode(props, node, WORLD_RULES, undefined, null, 1);
      // The trunk is held in the coarser cells (four of eight whole), so the level has cells to leave out.
      const cells = trunkCells(level);
      const facesDrawn = cells.reduce((n, [x, y, z]) => n + cellOutputs(drawn, x, y, z).baseFaces, 0);
      expect(facesDrawn, `level ${level}: the trunk drawn when its cells are`).toBeGreaterThan(0);
      expect(drawn.shader.palette.some((e) => (e & 0xfff) === TRUNK)).toBe(true);
      // Left open: no face in a trunk cell, no trunk in the shader data, and the ground and base surfaces exactly
      // those of the same ground with no trunk at all: the ground under the trunk is closed.
      expect(cells.reduce((n, [x, y, z]) => n + cellOutputs(open, x, y, z).baseFaces, 0), `level ${level}: no prop face`).toBe(0);
      expect(open.shader.palette.some((e) => (e & 0xfff) === TRUNK)).toBe(false);
      expect(bytes(open, 'ground'), `level ${level}: the ground under the trunk`).toBe(bytes(without, 'ground'));
      expect(bytes(open, 'base')).toBe(bytes(without, 'base'));
      expect(open.ground.vertexCount).toBeGreaterThan(0);
      expect(bytes(drawn, 'base') === bytes(without, 'base') && bytes(drawn, 'ground') === bytes(without, 'ground')).toBe(false);
      // What reads cells, not the mesh, reads the same either way at a coarser level (occupancy for the walk and the
      // regions, light coverage): a prop cell is solid to neither there.
      expect(open.occupancy).toEqual(drawn.occupancy);
      expect(open.light).toEqual(drawn.light);
    }
  });

  it('from the level up the cells are drawn as before, and level 0 is the same whatever the level', () => {
    const props = new MipTree(world(true));
    const two = { level: 2, nx: 0, ny: 0, nz: 0 };
    expect(text(encodeDerived(deriveMipNode(props, two, WORLD_RULES, undefined, null, 2)))).toBe(text(encodeDerived(deriveMipNode(props, two, WORLD_RULES, undefined, null, 1))));
    const one = { level: 1, nx: 0, ny: 0, nz: 0 };
    expect(text(encodeDerived(deriveMipNode(props, one, WORLD_RULES, undefined, null, 2)))).toBe(text(encodeDerived(deriveMipNode(props, one, WORLD_RULES, undefined, null, 3))));
    const zero = { level: 0, nx: 0, ny: 0, nz: 0 };
    expect(text(encodeDerived(deriveMipNode(props, zero, WORLD_RULES, undefined, null, 3)))).toBe(text(encodeDerived(deriveMipNode(props, zero, WORLD_RULES, undefined, null, 1))));
  });
});
