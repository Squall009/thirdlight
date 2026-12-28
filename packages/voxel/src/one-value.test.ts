/**
 * Which sections are one voxel through and round about, told by bricks and checked against every cell; and that what
 * such a section derives to says nothing of where it stands, which is why one result serves them all.
 */
import { mulberry32 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';
import { cellInWorld, chunkGrid, sectionGrid, WORLD_CELL_MIN_Y } from './coords';
import { createDenseChunk } from './dense-chunk';
import { deriveSectionFromStore, sectionLocalOrigin } from './derive-assembly';
import { encodeDerived } from './derived-data';
import { airThrough, OneValueResults, sectionValues } from './one-value';
import { createWorldStore, PaletteStore, WORLD_STORE_OPTIONS } from './palette-store';
import { AIR, SHAPE_FULL, valueOf, voxel, VOXEL_ROLE, type VoxelRecord } from './record';
import { WORLD_RULES } from './rule-registry';
import type { VoxelStoreCandidate } from './store';
import { VoxelOverlay } from './voxel-overlay';

const grid = chunkGrid(32);
const SECTION = 16;
const RADIUS = 2;
const ROCK = voxel(10, VOXEL_ROLE.terrain, SHAPE_FULL);
const SOIL = voxel(11, VOXEL_ROLE.terrain, SHAPE_FULL);
const WALL = voxel(12, VOXEL_ROLE.wall, SHAPE_FULL);

/** Sets a box of cells (its first and last cell). */
function box(s: VoxelStoreCandidate, from: readonly [number, number, number], to: readonly [number, number, number], v: VoxelRecord): void {
  for (let x = from[0]; x <= to[0]; x++) for (let z = from[2]; z <= to[2]; z++) for (let y = from[1]; y <= to[1]; y++) if (cellInWorld(x, y, z)) s.setVoxel(x, y, z, v);
}

/** Fills chunk (cx, cy, cz) and the 26 round it with one voxel. */
function around(s: VoxelStoreCandidate, cx: number, cy: number, cz: number, v: VoxelRecord): void {
  const cells = createDenseChunk(grid);
  cells.material.fill(v.material);
  cells.role.fill(v.role);
  cells.shape.fill(v.shape);
  cells.wetness.fill(v.wetness);
  for (let x = cx - 1; x <= cx + 1; x++) for (let z = cz - 1; z <= cz + 1; z++) for (let y = cy - 1; y <= cy + 1; y++) if (cellInWorld(x * 32, y * 32, z * 32)) s.importChunk(x, y, z, cells);
}

/** The one value of a section's cells and those within `reach` of it, read cell by cell (-1: more than one). */
function byCells(s: VoxelStoreCandidate, cx: number, cy: number, cz: number, id: number, reach: number): number {
  const [lx, ly, lz] = sectionLocalOrigin(grid.edge, SECTION, id);
  const v: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  let value = -2;
  for (let x = lx - reach; x < lx + SECTION + reach; x++) for (let z = lz - reach; z < lz + SECTION + reach; z++) for (let y = ly - reach; y < ly + SECTION + reach; y++) {
    const [wx, wy, wz] = [cx * 32 + x, cy * 32 + y, cz * 32 + z];
    const here = cellInWorld(wx, wy, wz) ? valueOf(s.voxelAt(wx, wy, wz, v)) : 0;
    if (value === -2) value = here;
    else if (value !== here) return -1;
  }
  return value;
}

const values = (s: VoxelStoreCandidate, cx = 0, cy = 0, cz = 0): number[] => {
  const of = sectionValues(s, SECTION, RADIUS, cx, cy, cz);
  return Array.from({ length: 8 }, (_, id) => of(id));
};

describe('sectionValues', () => {
  it('a chunk amid its own voxel is that value in every section; another voxel beside it is seen by the sections it touches', () => {
    const s = createWorldStore(grid);
    around(s, 0, 0, 0, ROCK);
    const rock = valueOf(ROCK);
    expect(values(s)).toEqual(new Array(8).fill(rock));
    // One cell of soil past the chunk's low x, y and z corner: section 0 alone reaches it.
    s.setVoxel(-1, -1, -1, SOIL);
    expect(values(s)).toEqual([-1, rock, rock, rock, rock, rock, rock, rock]);
    // Three cells off is past the reach of two, but in the brick the reach ends in: told as different, never as the same.
    const t = createWorldStore(grid);
    around(t, 0, 0, 0, ROCK);
    t.setVoxel(-3, 4, 4, SOIL);
    expect(byCells(t, 0, 0, 0, 0, RADIUS)).toBe(rock);
    expect(values(t)[0]).toBe(-1);
  });

  it('air over a plane of ground is air from the second layer of sections up, and the world ends in air', () => {
    const s = createWorldStore(grid);
    box(s, [-32, -32, -32], [63, 9, 63], ROCK);
    // Sections are numbered x, z, y with y fastest: the odd ones are the upper layer.
    expect(values(s)).toEqual([-1, 0, -1, 0, -1, 0, -1, 0]);
    expect(values(s, 0, 1, 0)).toEqual(new Array(8).fill(0));
    // The lowest chunk of the world stands on nothing: its lower sections see the air below it.
    const floor = createWorldStore(grid);
    const lowest = WORLD_CELL_MIN_Y / 32;
    around(floor, 0, lowest, 0, ROCK);
    const rock = valueOf(ROCK);
    expect(values(floor, 0, lowest, 0)).toEqual([-1, rock, -1, rock, -1, rock, -1, rock]);
  });

  it('agrees with every cell of random worlds: what it says is so, and it misses only what a brick more would see', () => {
    const rand = mulberry32(7);
    const kinds = [ROCK, SOIL, WALL, AIR];
    let one = 0;
    for (let world = 0; world < 12; world++) {
      const s = createWorldStore(grid);
      around(s, 0, 0, 0, kinds[world % 4]!);
      for (let k = 0; k < 3; k++) {
        const at = [0, 0, 0].map(() => Math.floor(rand() * 88) - 28) as [number, number, number];
        const size = [0, 0, 0].map(() => Math.floor(rand() * 10));
        box(s, at, [at[0] + size[0]!, at[1] + size[1]!, at[2] + size[2]!], kinds[Math.floor(rand() * 4)]!);
      }
      values(s).forEach((said, id) => {
        if (said >= 0) expect(byCells(s, 0, 0, 0, id, RADIUS), `world ${world}, section ${id}`).toBe(said);
        else expect(byCells(s, 0, 0, 0, id, 4), `world ${world}, section ${id}`).toBe(-1);
        if (said >= 0) one++;
      });
    }
    expect(one).toBeGreaterThan(10);
  });

  it('an override over the stored world is seen, and gone again with it', () => {
    const base = createWorldStore(grid);
    around(base, 0, 0, 0, ROCK);
    const over = new VoxelOverlay(base);
    const rock = valueOf(ROCK);
    expect(values(over)).toEqual(new Array(8).fill(rock));
    over.setVoxel(20, 20, 20, SOIL);
    expect(values(over)).toEqual([rock, rock, rock, rock, rock, rock, rock, -1]);
    over.setVoxel(20, 20, 20, ROCK);
    expect(values(over)).toEqual(new Array(8).fill(rock));
  });

  it('a chunk held in a form with no bricks is never taken for one value', () => {
    const s = new PaletteStore(grid, { ...WORLD_STORE_OPTIONS, layout: 'packed' });
    s.setVoxel(40, 40, 40, SOIL);
    expect(values(s, 1, 1, 1)).toEqual(new Array(8).fill(-1));
    // Its absent neighbour is air, but for the sections beside it.
    expect(values(s, 0, 1, 1)).toEqual([0, 0, 0, 0, -1, -1, -1, -1]);
  });
});

describe('airThrough', () => {
  it('is said of a chunk with nothing in it or in the 26 round it', () => {
    const s = createWorldStore(grid);
    const form = (cx: number, cy: number, cz: number): 'absent' | 'uniform' | 'stored' => s.chunkForm(cx, cy, cz);
    expect(airThrough(grid, form, 0, 0, 0)).toBe(true);
    s.setVoxel(63, 63, 63, SOIL);
    expect(airThrough(grid, form, 0, 0, 0)).toBe(false);
    expect(airThrough(grid, form, 1, 1, 1)).toBe(false);
    expect(airThrough(grid, form, -1, 0, 0)).toBe(true);
  });
});

describe('what a section of one value derives to', () => {
  const sections = sectionGrid(SECTION);
  /** Section (0, 0, 0) and those round it filled with `v`, away by whole sections, derived there. */
  const derivedAt = (v: VoxelRecord, sx: number, sy: number, sz: number, other: VoxelRecord | null = null): ReturnType<typeof deriveSectionFromStore> => {
    const s = createWorldStore(grid);
    const at = [sx * SECTION, sy * SECTION, sz * SECTION] as const;
    if (v.material !== 0) box(s, [at[0] - RADIUS, at[1] - RADIUS, at[2] - RADIUS], [at[0] + SECTION + RADIUS - 1, at[1] + SECTION + RADIUS - 1, at[2] + SECTION + RADIUS - 1], v);
    if (other !== null) s.setVoxel(at[0] + SECTION, at[1] + 5, at[2] + 5, other);
    return deriveSectionFromStore(s, sections, sx, sy, sz, WORLD_RULES);
  };

  it('is the same bytes anywhere, and says that it is', () => {
    for (const v of [AIR, ROCK, SOIL, { ...ROCK, wetness: 3 }, WALL]) {
      const here = derivedAt(v, 0, 0, 0);
      expect(here.uniform, `material ${v.material}`).toBe(true);
      expect(here.instances.count + here.base.vertexCount + here.ground.vertexCount).toBe(0);
      for (const [sx, sy, sz] of [[5, 2, -7], [-321, 3, 118]] as const) {
        const there = derivedAt(v, sx, sy, sz);
        expect(there.uniform).toBe(true);
        expect(encodeDerived(there), `material ${v.material} at ${sx}`).toEqual(encodeDerived(here));
      }
    }
    // Not of one with another voxel beside it: a face is drawn there.
    expect(derivedAt(AIR, 0, 0, 0, WALL).uniform).toBeUndefined();
    expect(derivedAt(WALL, 0, 0, 0, SOIL).uniform).toBeUndefined();
  });

  it('is kept by value for one piece table, and by no other', () => {
    const kept = new OneValueResults<string>();
    const tables = [{}, {}];
    expect(kept.of(tables[0], 5)).toBeUndefined();
    kept.keep(tables[0], 5, 'five');
    kept.keep(tables[0], 0, 'air');
    expect([kept.of(tables[0], 5), kept.of(tables[0], 0), kept.of(tables[0], 6), kept.of(tables[0], -1), kept.of(tables[1], 5)]).toEqual(['five', 'air', undefined, undefined, undefined]);
    kept.keep(tables[1], 6, 'six');
    expect([kept.of(tables[1], 6), kept.of(tables[1], 5), kept.of(tables[0], 5)]).toEqual(['six', undefined, undefined]);
  });
});
