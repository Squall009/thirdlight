/**
 * Material groups: every member covers its percentage for few and many of
 * them, patches are patches (a cell's neighbours are mostly its own), a
 * change of one member leaves the others' patches, the fold changes only
 * cells near the open and gives the same cells a column at a time, and a list
 * it refuses is refused by the field.
 */
import { describe, expect, it } from 'vitest';
import { chunkGrid } from '../coords';
import { createDenseChunk } from '../dense-chunk';
import { recordValue, SHAPE_FULL, valueMaterial, valueRole, VOXEL_ROLE } from '../record';
import { BUILDING_GENERATOR, canonicalStructureDefinition } from '../structures/building';
import { boxChunks } from '../structures/generator';
import { foldBox, type FoldBox } from './column-writer';
import { foldChunkColumn } from './fold';
import { canonicalMaterialGroups, foldMaterialGroups, MATERIAL_GROUP_DEPTH_CELLS, MaterialGroupError, materialPicker, type MaterialGroup } from './material-groups';

const GRASS = 1;
const member = (material: number, percent: number, patchM = 8) => ({ material, percent, patchM });
const group = (...members: ReturnType<typeof member>[]): MaterialGroup[] => [{ material: GRASS, members }];

/** The materials a square of level ground takes, `step` cells apart. */
function pickSquare(groups: readonly MaterialGroup[], side: number, step = 1, seed = 5): Uint16Array {
  const p = materialPicker({ seed, groups });
  const out = new Uint16Array(side * side);
  for (let x = 0; x < side; x++) for (let z = 0; z < side; z++) out[x * side + z] = p.pick(GRASS, x * step - 300, 7, z * step + 90);
  return out;
}
const shares = (cells: Uint16Array): Map<number, number> => {
  const n = new Map<number, number>();
  for (const m of cells) n.set(m, (n.get(m) ?? 0) + 100 / cells.length);
  return n;
};

describe('the placement', () => {
  it('covers each percentage, for two members and for ten, whatever their patch sizes', () => {
    const ten = Array.from({ length: 10 }, (_, i) => member(10 + i, 9.5, 2 + 2 * i));
    for (const members of [[member(2, 30), member(3, 10, 4)], ten]) {
      const got = shares(pickSquare(group(...members), 200, 9));
      for (const m of members) expect(Math.abs(got.get(m.material)! - m.percent), `material ${m.material}: ${got.get(m.material)}`).toBeLessThan(2.5);
      expect(Math.abs(got.get(GRASS)! - (100 - members.reduce((n, m) => n + m.percent, 0)))).toBeLessThan(2.5);
    }
  });

  it('members that add up to 100 leave none of the painted material', () => {
    expect(shares(pickSquare(group(member(2, 33.3), member(3, 33.3), member(4, 33.4)), 120)).has(GRASS)).toBe(false);
  });

  it('lies in patches of about the size asked, not a scatter of cells', () => {
    const borders = (patchM: number): number => {
      const side = 200;
      const c = pickSquare(group(member(2, 40, patchM)), side);
      let n = 0;
      for (let x = 0; x < side; x++) for (let z = 1; z < side; z++) if (c[x * side + z] !== c[x * side + z - 1]) n++;
      return n / (side * (side - 1));
    };
    // A scatter of cells at 40 % has 0.48.
    expect(borders(12)).toBeLessThan(0.1);
    expect(borders(40)).toBeLessThan(borders(12) * 0.8);
  });

  it('one more material, or another percentage, leaves the patches there were where they are', () => {
    const before = pickSquare(group(member(2, 20, 6)), 150);
    const more = pickSquare(group(member(2, 30, 6), member(3, 20, 12)), 150);
    before.forEach((m, i) => m === 2 && expect(more[i]).toBe(2));
    expect(pickSquare(group(member(2, 20, 6)), 150, 1, 6)).not.toEqual(before);
  });
});

const EARTH = recordValue(GRASS, VOXEL_ROLE.terrain, SHAPE_FULL, 3);

/** Rough ground of the grouped material, a cave in it and water in a hollow. */
function ground(b: FoldBox): void {
  for (let x = 0; x < b.sx; x++) {
    for (let z = 0; z < b.sz; z++) {
      const top = 12 + Math.floor(4 * Math.sin((b.ox + x) / 7) + 3 * Math.cos((b.oz + z) / 5));
      for (let y = 0; y < b.sy; y++) {
        const at = (x * b.sz + z) * b.sy + y;
        if (y < top) b.values[at] = y >= 4 && y < 6 ? 0 : EARTH;
        else if (y < 9) b.values[at] = recordValue(9, VOXEL_ROLE.liquid, SHAPE_FULL, 0);
      }
    }
  }
}

describe('the fold', () => {
  const groups = { seed: 3, groups: group(member(2, 30, 4), member(3, 30, 6)) };

  it('changes the material alone, of cells near the open alone', () => {
    const b = foldBox(-20, 0, 8, 40, 32, 40);
    ground(b);
    const was = b.values.slice();
    const changed = foldMaterialGroups(b, groups, 77);
    let n = 0;
    b.values.forEach((v, i) => {
      if (v === was[i]) return;
      n++;
      expect([2, 3]).toContain(valueMaterial(v));
      expect(recordValue(GRASS, valueRole(v), SHAPE_FULL, 3)).toBe(EARTH);
    });
    expect(n).toBe(changed);
    expect(n).toBeGreaterThan(500);
    // Solid ground under the cave's floor, past the depth: as it was.
    for (let c = 0; c < 1600; c++) for (let y = 0; y < 4 - MATERIAL_GROUP_DEPTH_CELLS; y++) expect(b.values[c * 32 + y]).toBe(was[c * 32 + y]);
  });

  it('gives the same cells a chunk column at a time as over a whole box', () => {
    const whole = foldBox(-16, 0, -16, 48, 32, 48);
    ground(whole);
    // The rim of a box does not know what lies past it: compared inside it.
    foldMaterialGroups(whole, groups, 77);
    const col = foldChunkColumn(0, 0, 16, 0, 32, MATERIAL_GROUP_DEPTH_CELLS, ground, () => [{ id: 0, kind: 'base' }, { id: 4, kind: 'groups', groups }], { worldSeed: 77 });
    for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) for (let y = 0; y < 32; y++) expect(col.values[(x * 16 + z) * 32 + y]).toBe(whole.values[((x + 16) * 48 + z + 16) * 32 + y]);
  });
});

describe('a structure with groups', () => {
  it('breaks up its walls and nothing else, its openings kept', () => {
    const def = (materialGroups?: unknown) =>
      canonicalStructureDefinition({ footprint: [{ id: 'main', points: [[0, 0], [24, 0], [24, 24], [0, 24]] }], storeys: 3, storeyHeight: 6, foundationDepth: 2, roof: { shape: 'flat', overhang: 0, axis: 'x' }, materials: { wall: 10, floor: 14, roof: 13, foundation: 6, stair: 14 }, openings: [{ id: 'door', polygon: 'main', edge: 0, storey: 0, at: 6, width: 2, height: 4, sill: 0 }], stairs: [], ...(materialGroups !== undefined ? { materialGroups } : {}), generator: 1 });
    expect('materialGroups' in def()).toBe(false);
    const grid = chunkGrid(32);
    const plain = createDenseChunk(grid);
    const mixed = createDenseChunk(grid);
    const d = def({ groups: [{ material: 10, members: [{ material: 11, percent: 40, patchM: 3 }] }] });
    expect(d.materialGroups!.seed).toBe(0);
    let walls = 0;
    let other = 0;
    for (const c of boxChunks(grid, BUILDING_GENERATOR.box(d))) {
      BUILDING_GENERATOR.chunk(def(), grid, c.cx, c.cy, c.cz, plain);
      BUILDING_GENERATOR.chunk(d, grid, c.cx, c.cy, c.cz, mixed);
      expect(mixed.role).toEqual(plain.role);
      plain.material.forEach((m, i) => {
        if (m === 10 && plain.role[i] === VOXEL_ROLE.wall) {
          walls++;
          if (mixed.material[i] === 11) other++;
          else expect(mixed.material[i]).toBe(10);
        } else expect(mixed.material[i]).toBe(m);
      });
    }
    expect(other / walls).toBeGreaterThan(0.25);
    expect(other / walls).toBeLessThan(0.55);
    expect(() => def({ groups: [{ material: 10, members: [] }] })).toThrow('/materialGroups/groups/0/members');
  });
});

describe('the list', () => {
  const at = (v: unknown): string => {
    try {
      canonicalMaterialGroups(v, '/groups');
    } catch (e) {
      if (e instanceof MaterialGroupError) return e.path;
      throw e;
    }
    return 'taken';
  };
  it('is rebuilt in order of the painted material, a patch size filled in', () => {
    expect(canonicalMaterialGroups([{ material: 7, members: [{ material: 2, percent: 5 }] }, { material: 3, members: [{ material: 2, percent: 100, patchM: 40 }] }])).toEqual([
      { material: 3, members: [{ material: 2, percent: 100, patchM: 40 }] },
      { material: 7, members: [{ material: 2, percent: 5, patchM: 12 }] },
    ]);
  });
  it('is refused by its field', () => {
    expect(at({})).toBe('/groups');
    expect(at([{ material: 1, members: [] }])).toBe('/groups/0/members');
    expect(at([{ material: 1, members: [{ material: 1, percent: 5 }] }])).toBe('/groups/0/members/0/material');
    expect(at([{ material: 1, members: [{ material: 2, percent: 60 }, { material: 2, percent: 5 }] }])).toBe('/groups/0/members/1/material');
    expect(at([{ material: 1, members: [{ material: 2, percent: 60 }, { material: 3, percent: 50 }] }])).toBe('/groups/0/members');
    expect(at([{ material: 1, members: [{ material: 2, percent: 0 }] }])).toBe('/groups/0/members/0/percent');
    expect(at([{ material: 1, members: [{ material: 2, percent: 5, patchM: 0.2 }] }])).toBe('/groups/0/members/0/patchM');
    expect(at([{ material: 1, members: [{ material: 2, percent: 5 }], name: 'x' }])).toBe('/groups/0/name');
    expect(at([{ material: 1, members: [{ material: 2, percent: 5 }] }, { material: 1, members: [{ material: 3, percent: 5 }] }])).toBe('/groups');
  });
});
