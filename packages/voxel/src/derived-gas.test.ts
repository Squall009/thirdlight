/**
 * The gas part on made cases: the runs up its columns and each cell's density,
 * read from the unit's own cells only (ground, water or other gas round it
 * change nothing), and sections joined into the chunk's same cells.
 */
import { describe, expect, it } from 'vitest';
import { buildApron } from './apron';
import { deriveFromStore, deriveSectionFromStore, deriveSectionPartsWithApron, partsApronRadius, sectionLocalOrigin } from './derive-assembly';
import { checkGasDensities, gasCellCount, gasCellDensity, gasRun, gasRunAt, joinGas, GAS_REACH_CELLS, type GasPart, type GasRun } from './derived-gas';
import { chunkGrid, sectionGrid } from './coords';
import { createWorldStore, type PaletteStore } from './palette-store';
import { changeFeeds, DERIVED_PART, recordValue, VOXEL_ROLE } from './record';
import { WORLD_RULES } from './rule-registry';

const grid = chunkGrid(32);
const E = grid.edge;
const C = VOXEL_ROLE;
const ROCK = 2;
const WATER = 6;
const MIST = 31;
const SMOKE = 32;

function box(s: PaletteStore, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, material: number, role: number, shape = 15): void {
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) s.setVoxel(x, y, z, { material, role, shape, wetness: 0 });
}
const ground = (s: PaletteStore, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): void => box(s, x0, x1, y0, y1, z0, z1, ROCK, C.terrain);
const gas = (s: PaletteStore, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, density = 15, material = MIST): void => box(s, x0, x1, y0, y1, z0, z1, material, C.gas, density);
const gasAt = (s: PaletteStore, cx = 0, cy = 0, cz = 0): GasPart | null | undefined => deriveFromStore(s, cx, cy, cz, WORLD_RULES).gas;

/** Whether two byte arrays hold the same bytes. */
const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

describe('the gas part: its own cells only', () => {
  it('reads water, ground and other gas round a bank as nothing: the same part with the pool drained, the ground dug or a second gas beside it', () => {
    const s = createWorldStore(grid);
    ground(s, 0, 15, 0, 3, 0, 15);
    for (let x = 4; x <= 9; x++) for (let z = 4; z <= 9; z++) for (let y = 2; y <= 3; y++) s.setVoxel(x, y, z, { material: WATER, role: C.liquid, shape: 15, wetness: 0 });
    gas(s, 4, 9, 4, 5, 4, 9, 9);
    const d = gasAt(s)!;
    for (let x = 4; x <= 9; x++) for (let z = 4; z <= 9; z++) for (let y = 2; y <= 3; y++) s.setVoxel(x, y, z, { material: 0, role: 0, shape: 0, wetness: 0 });
    ground(s, 10, 12, 4, 6, 4, 9);
    box(s, 0, 3, 0, 3, 0, 15, 0, 0, 0);
    gas(s, 4, 9, 6, 6, 10, 12, 3, SMOKE);
    const g = gasAt(s)!;
    const mist = (p: GasPart): GasRun[] => Array.from({ length: p.runCount }, (_, k) => gasRun(p, k)).filter((r) => r.material === MIST);
    expect(mist(g)).toEqual(mist(d));
    expect(d.runCount).toBe(36);
    expect(g.runCount).toBe(36 + 18);
    expect(gasRunAt(d, 4, 4, 4)).toMatchObject({ y0: 4, y1: 6, sum: 18, material: MIST });
  });

  it('is fed by a change only where a side is gas: ground dug or built with no gas in the cell leaves it as it is', () => {
    const stone = recordValue(ROCK, C.terrain, 15, 0);
    const mist = recordValue(MIST, C.gas, 9, 0);
    const water = recordValue(WATER, C.liquid, 15, 0);
    expect(changeFeeds(0, stone) & DERIVED_PART.gas, 'air to ground').toBe(0);
    expect(changeFeeds(stone, 0) & DERIVED_PART.gas, 'ground dug').toBe(0);
    expect(changeFeeds(water, stone) & DERIVED_PART.gas, 'liquid to ground').toBe(0);
    expect(changeFeeds(stone, 0) & DERIVED_PART.mesh, 'the dig still feeds the mesh').not.toBe(0);
    expect(changeFeeds(mist, stone) & DERIVED_PART.gas, 'gas to ground').not.toBe(0);
    expect(changeFeeds(stone, mist) & DERIVED_PART.gas, 'ground to gas').not.toBe(0);
    expect(changeFeeds(0, mist), 'air to gas: the gas part alone').toBe(DERIVED_PART.gas);
  });

  it('holds a density of none as air, and builds nothing where there is no gas', () => {
    const s = createWorldStore(grid);
    ground(s, 0, 15, 0, 3, 0, 15);
    expect(deriveFromStore(s, 0, 0, 0, WORLD_RULES).gas).toBeUndefined();
    gas(s, 4, 5, 4, 4, 4, 5, 0);
    expect(deriveFromStore(s, 0, 0, 0, WORLD_RULES).gas).toBeUndefined();
    gas(s, 6, 6, 4, 4, 4, 5, 3);
    expect(gasAt(s)!.runCount).toBe(2);
  });
});

describe('the gas part\'s runs: where the gas is', () => {
  it('lists each column\'s gas as runs of one material with their densities summed', () => {
    const s = createWorldStore(grid);
    ground(s, 0, 15, 0, 3, 0, 15);
    gas(s, 4, 5, 4, 4, 4, 4, 15);
    gas(s, 4, 5, 5, 5, 4, 4, 11);
    gas(s, 4, 5, 6, 6, 4, 4, 4);
    gas(s, 4, 4, 7, 8, 4, 4, 7, SMOKE);
    gas(s, 4, 4, 12, 12, 4, 4, 2);
    const g = gasAt(s)!;
    const runs = Array.from({ length: g.runCount }, (_, k) => gasRun(g, k));
    expect(runs).toEqual([
      { x: 4, z: 4, y0: 4, y1: 7, material: MIST, sum: 30 },
      { x: 4, z: 4, y0: 7, y1: 9, material: SMOKE, sum: 14 },
      { x: 4, z: 4, y0: 12, y1: 13, material: MIST, sum: 2 },
      { x: 5, z: 4, y0: 4, y1: 7, material: MIST, sum: 30 },
    ]);
    expect(gasRunAt(g, 4, 6, 4)).toEqual(runs[0]);
    expect(gasRunAt(g, 4, 7, 4)).toEqual(runs[1]);
    expect(gasRunAt(g, 4, 9, 4)).toBeNull();
    expect(gasRunAt(g, 6, 4, 4)).toBeNull();
    expect(gasRunAt(null, 4, 4, 4)).toBeNull();
    // Each cell's own density, a nibble a cell in the runs' order (bottom up), the first of a byte in its low nibble:
    // 9 cells, 5 bytes, the last high nibble 0.
    expect(gasCellCount(g)).toBe(9);
    expect([...g.densities]).toEqual([15 | (11 << 4), 4 | (7 << 4), 7 | (2 << 4), 15 | (11 << 4), 4]);
    expect(Array.from({ length: 9 }, (_, i) => gasCellDensity(g.densities, i))).toEqual([15, 11, 4, 7, 7, 2, 15, 11, 4]);
  });

  it('repacks the densities of a part that follows one holding an odd count of cells', () => {
    const a = createWorldStore(grid);
    gas(a, 1, 1, 2, 4, 1, 1, 3);
    a.setVoxel(1, 3, 1, { material: MIST, role: C.gas, shape: 5, wetness: 0 });
    const b = createWorldStore(grid);
    gas(b, 2, 2, 7, 8, 6, 6, 12);
    b.setVoxel(2, 8, 6, { material: MIST, role: C.gas, shape: 1, wetness: 0 });
    const ga = gasAt(a)!;
    const gb = gasAt(b)!;
    expect([gasCellCount(ga), gasCellCount(gb)]).toEqual([3, 2]);
    const j = joinGas([ga, gb], (id) => (id === 0 ? [0, 0, 0] : [16, 0, 0]))!;
    expect(checkGasDensities(j)).toBe(5);
    expect(Array.from({ length: 5 }, (_, i) => gasCellDensity(j.densities, i))).toEqual([3, 5, 3, 12, 1]);
    expect([...j.densities]).toEqual([3 | (5 << 4), 3 | (12 << 4), 1]);
    expect(gasRun(j, 1)).toMatchObject({ x: 18, z: 6, y0: 7, y1: 9 });
  });

  it('refuses a part whose densities are not its runs\' cells halved, rounded up, where it is joined or read', () => {
    const s = createWorldStore(grid);
    gas(s, 4, 4, 4, 6, 4, 4, 9);
    const g = gasAt(s)!;
    expect(checkGasDensities(g)).toBe(3);
    const short = { ...g, densities: g.densities.subarray(0, 1) };
    const long = { ...g, densities: new Uint8Array(3) };
    expect(() => checkGasDensities(short)).toThrow(/1 density bytes for 3 cells \(want 2\)/);
    expect(() => checkGasDensities(long)).toThrow(/3 density bytes for 3 cells/);
    expect(() => joinGas([g, short], () => [0, 0, 0])).toThrow(/density bytes/);
  });

  it('keeps the runs of gas closed in on every side', () => {
    const s = createWorldStore(grid);
    ground(s, 0, 15, 0, 9, 0, 15);
    gas(s, 5, 6, 4, 5, 5, 6);
    const g = gasAt(s)!;
    expect(g.runCount).toBe(4);
    expect(gasRunAt(g, 5, 5, 6)).toMatchObject({ y0: 4, y1: 6, sum: 30 });
  });
});

describe('the gas part across sections', () => {
  it('joins a chunk\'s 16³ sections into the same gas cells as the whole chunk, a run split where it crosses a section', () => {
    const s = createWorldStore(grid);
    ground(s, 0, 31, 0, 5, 0, 31);
    // A bank across all eight sections with a soft top, a hole in it, and a second gas beside it.
    gas(s, 3, 28, 6, 17, 3, 28, 15);
    gas(s, 3, 28, 18, 18, 3, 28, 8);
    box(s, 14, 17, 6, 18, 14, 17, 0, 0, 0);
    gas(s, 29, 31, 6, 9, 3, 10, 5, SMOKE);
    const whole = gasAt(s)!;
    const sections = sectionGrid(16);
    const parts: Array<GasPart | null | undefined> = [];
    for (let id = 0; id < 8; id++) {
      const [ox, oy, oz] = sectionLocalOrigin(E, 16, id);
      parts[id] = deriveSectionFromStore(s, sections, ox / 16, oy / 16, oz / 16, WORLD_RULES).gas;
    }
    const joined = joinGas(parts, (id) => sectionLocalOrigin(E, 16, id))!;
    // The same cells hold gas, by column: the joined runs' rows and density sums add up to the whole chunk's.
    const cells = (g: GasPart): Map<string, number> => {
      const m = new Map<string, number>();
      for (let k = 0; k < g.runCount; k++) {
        const r = gasRun(g, k);
        const key = `${r.x},${r.z},${r.material}`;
        m.set(key, (m.get(key) ?? 0) + (r.y1 - r.y0) * 1000 + r.sum);
      }
      return m;
    };
    expect(cells(joined)).toEqual(cells(whole));
    // Every cell's own density, read through each part's runs and densities, is the whole chunk's (the sections'
    // nibbles repacked where a section before held an odd count of cells).
    const densities = (g: GasPart): Map<string, number> => {
      const m = new Map<string, number>();
      let i = 0;
      for (let k = 0; k < g.runCount; k++) {
        const r = gasRun(g, k);
        for (let y = r.y0; y < r.y1; y++) m.set(`${r.x},${y},${r.z}`, r.material * 16 + gasCellDensity(g.densities, i++));
      }
      expect(checkGasDensities(g)).toBe(i);
      return m;
    };
    expect(densities(joined)).toEqual(densities(whole));
    expect(densities(whole).get('5,18,5')).toBe(MIST * 16 + 8);
    expect(gasRunAt(whole, 5, 10, 5)).toMatchObject({ y0: 6, y1: 19, sum: 12 * 15 + 8 });
    expect(gasRunAt(joined, 5, 10, 5)).toMatchObject({ y0: 6, y1: 16 });
    expect(gasRunAt(joined, 5, 16, 5)).toMatchObject({ y0: 16, y1: 19 });
    expect(joinGas([null, undefined], () => [0, 0, 0])).toBeNull();
  });

  it('derives the gas part alone with no apron, byte for byte the full derive\'s', () => {
    const s = createWorldStore(grid);
    ground(s, 0, 40, 0, 5, 0, 31);
    gas(s, 20, 36, 6, 9, 3, 28, 12);
    expect(partsApronRadius(DERIVED_PART.gas)).toBe(GAS_REACH_CELLS);
    expect(GAS_REACH_CELLS).toBe(0);
    const ids = [0, 1, 2, 3, 4, 5, 6, 7];
    const alone = deriveSectionPartsWithApron(grid, buildApron(s, 0, 0, 0, GAS_REACH_CELLS), (out) => s.exportChunk(0, 0, 0, out), 16, ids, DERIVED_PART.gas);
    const sections = sectionGrid(16);
    let compared = 0;
    for (const r of alone) {
      expect(r.assembly).toBeNull();
      expect(r.shader).toBeNull();
      expect(r.liquid).toBeUndefined();
      const [ox, oy, oz] = sectionLocalOrigin(E, 16, r.id);
      const full = deriveSectionFromStore(s, sections, ox / 16, oy / 16, oz / 16, WORLD_RULES).gas ?? null;
      expect(r.gas === null, `section ${r.id}`).toBe(full === null);
      if (full === null) continue;
        expect(same(r.gas!.runs, full.runs)).toBe(true);
      expect(same(r.gas!.densities, full.densities)).toBe(true);
      compared++;
    }
    expect(compared).toBe(2);
  });
});
