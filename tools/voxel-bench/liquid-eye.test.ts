/**
 * The eye in a liquid across a grid's chunks (`liquidEyeIn`), on chunks the real derive made: in a lake whose water
 * runs across section and chunk tops, a little over it (the waterline's reach), high over it, beside and under a
 * fall's lip, in a pool's partly filled top cell; every answer against a reference read of the cells.
 */
import { chunkGrid, chunkOfKey, createWorldStore, deriveFromStore, isLiquidRole, LIQUID_EYE_REACH_CELLS, LIQUID_STEPS_PER_CELL, liquidEyeIn, VOXEL_ROLE, WORLD_RULES, type LiquidPart, type PaletteStore } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';
import { putVoxel } from './scenes';
import { MAT } from './world-kit';

const grid = chunkGrid(32);
const E = grid.edge;
const C = VOXEL_ROLE;

/** Every chunk's liquid part as the real derive makes it (the chunk's sections joined). */
function partsOf(store: PaletteStore): { edge: number; part(cx: number, cy: number, cz: number): LiquidPart | null } {
  const parts = new Map<string, LiquidPart | null>();
  for (const key of store.chunkKeys()) {
    const { cx, cy, cz } = chunkOfKey(grid, key);
    parts.set(`${cx},${cy},${cz}`, deriveFromStore(store, cx, cy, cz, WORLD_RULES).liquid ?? null);
  }
  return { edge: E, part: (cx, cy, cz) => parts.get(`${cx},${cy},${cz}`) ?? null };
}

/** The reference: the eye's liquid read from the store cell by cell (its column down within the reach, then up to the surface). */
function reference(store: PaletteStore, x: number, y: number, z: number): { inside: boolean; material: number; surface: number } | null {
  const rec = { material: 0, role: 0, shape: 0, wetness: 0 };
  const liquid = (cy: number): { material: number; fill: number } | null => {
    store.voxelAt(Math.floor(x), cy, Math.floor(z), rec);
    return rec.material !== 0 && isLiquidRole(rec.role) && rec.shape > 0 ? { material: rec.material, fill: rec.shape } : null;
  };
  for (let d = 0; d <= LIQUID_EYE_REACH_CELLS; d++) {
    let row = Math.floor(y) - d;
    const first = liquid(row);
    if (first === null) continue;
    let top = first;
    while (top.fill === LIQUID_STEPS_PER_CELL) {
      const up = liquid(row + 1);
      if (up === null || up.material !== first.material) break;
      row += 1;
      top = up;
    }
    const surface = row + top.fill / LIQUID_STEPS_PER_CELL;
    if (y < surface) return { inside: true, material: first.material, surface };
    return y - surface <= LIQUID_EYE_REACH_CELLS ? { inside: false, material: first.material, surface } : null;
  }
  return null;
}

/** A rock basin over x, z 2 … 13 with water from row `bed` + 1 to `top` (its top cell filled to `fill`). */
function lake(store: PaletteStore, bed: number, top: number, fill: number): void {
  for (let x = 1; x <= 14; x++) for (let z = 1; z <= 14; z++) {
    const wall = x === 1 || x === 14 || z === 1 || z === 14;
    for (let y = bed - 1; y <= (wall ? top + 2 : bed); y++) putVoxel(store, x, y, z, MAT.rock, C.terrain);
    if (!wall) for (let y = bed + 1; y <= top; y++) putVoxel(store, x, y, z, MAT.water, C.liquid, y === top ? fill : LIQUID_STEPS_PER_CELL);
  }
}

describe('the eye in a liquid across chunks, on real chunks', () => {
  it('finds the surface of a lake 26 rows deep across two section tops and a chunk top, and the eye over it within the reach', () => {
    const store = createWorldStore(grid);
    // Water from row 20 to row 45 (rows 16, 32 and 48 are section tops: 32 the chunk's), its top cell filled to 9.
    lake(store, 19, 45, 9);
    const g = partsOf(store);
    const surface = 45 + 9 / LIQUID_STEPS_PER_CELL;
    // Deep in it, in the lower chunk: the surface is the upper chunk's.
    expect(liquidEyeIn(g, 7.5, 21.2, 7.5)).toEqual({ inside: true, material: MAT.water, surface });
    expect(liquidEyeIn(g, 7.5, 33.9, 7.5)).toEqual({ inside: true, material: MAT.water, surface });
    // In the top cell under its fill, and over it in the same cell.
    expect(liquidEyeIn(g, 7.5, 45.5, 7.5)).toEqual({ inside: true, material: MAT.water, surface });
    expect(liquidEyeIn(g, 7.5, 45.7, 7.5)).toEqual({ inside: false, material: MAT.water, surface });
    // Over the water: told within the reach, not past it.
    expect(liquidEyeIn(g, 7.5, surface + LIQUID_EYE_REACH_CELLS - 0.01, 7.5)).toEqual({ inside: false, material: MAT.water, surface });
    expect(liquidEyeIn(g, 7.5, surface + LIQUID_EYE_REACH_CELLS + 0.4, 7.5)).toBeNull();
    // In the rock wall and outside the basin.
    expect(liquidEyeIn(g, 1.5, 30.5, 7.5)).toBeNull();
    expect(liquidEyeIn(g, 20.5, 30.5, 7.5)).toBeNull();
    // Every point of a column sweep, inside and out, as the cells say.
    let inside = 0;
    for (let x = 0.5; x < 16; x += 1.5) for (let z = 0.5; z < 16; z += 2.5) for (let y = 17.05; y < 52; y += 0.37) {
      expect(liquidEyeIn(g, x, y, z), `eye at ${x},${y},${z}`).toEqual(reference(store, x, y, z));
      if (reference(store, x, y, z)?.inside === true) inside++;
    }
    expect(inside).toBeGreaterThan(300);
  });

  it('beside and under a fall\'s lip: the pool on its block holds the eye, the air the fall pours through does not', () => {
    const store = createWorldStore(grid);
    // A block of rock 6 m high (rows 0 … 11) over x 4 … 11 with a pool on it, open at its +x edge: the lip at x 11.
    for (let x = 0; x <= 24; x++) for (let z = 0; z <= 15; z++) putVoxel(store, x, 0, z, MAT.rock, C.terrain);
    for (let x = 4; x <= 11; x++) for (let z = 4; z <= 11; z++) for (let y = 1; y <= 11; y++) putVoxel(store, x, y, z, MAT.rock, C.terrain);
    for (let x = 4; x <= 11; x++) for (let z = 4; z <= 11; z++) {
      const rim = x === 4 || z === 4 || z === 11;
      putVoxel(store, x, 12, z, rim ? MAT.rock : MAT.water, rim ? C.terrain : C.liquid);
      putVoxel(store, x, 13, z, rim ? MAT.rock : MAT.water, rim ? C.terrain : C.liquid, rim ? LIQUID_STEPS_PER_CELL : 6);
    }
    const g = partsOf(store);
    const surface = 13 + 6 / LIQUID_STEPS_PER_CELL;
    expect(liquidEyeIn(g, 8.5, 12.5, 8.5)).toEqual({ inside: true, material: MAT.water, surface });
    // At the lip's cell, under its fill.
    expect(liquidEyeIn(g, 11.5, 13.2, 7.5)).toEqual({ inside: true, material: MAT.water, surface });
    // Just past the lip, where the fall pours: air, and nothing under it within the reach (the ground is 12 rows down).
    for (const y of [13.2, 12.5, 11, 8, 4]) expect(liquidEyeIn(g, 12.5, y, 7.5), `past the lip at ${y}`).toBeNull();
    // Over the pool, inside the reach.
    expect(liquidEyeIn(g, 8.5, 15, 8.5)).toEqual({ inside: false, material: MAT.water, surface });
    for (let x = 3.5; x < 15; x += 1) for (let y = 1.1; y < 19; y += 0.45) expect(liquidEyeIn(g, x, y, 7.5), `eye at ${x},${y}`).toEqual(reference(store, x, y, 7.5));
  });
});
