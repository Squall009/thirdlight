/**
 * The stack's fold on built columns: each kind's semantics (a sculpt's
 * written and dug cells; a height layer's absolute lowering and raising, a
 * cave under the target, the overhang; how dabs combine; masks; a paint's
 * depth and its dither), order deciding the winner, the same bytes whatever
 * chunk order or box a region border is folded in, and two half-weight
 * layers keeping different columns. Counts and bytes, never time.
 */
import { describe, expect, it } from 'vitest';
import { chunkGrid } from '../coords';
import { createWorldStore } from '../palette-store';
import { readValue, recordValue, SHAPE_FULL, valueMaterial, valueOf, valueRole, valueShape, VOXEL_ROLE, type VoxelRecord } from '../record';
import { SPLINE_WRITER, type SplineVoxelDefinition } from '../structures/spline-writer';
import { emptyWorldRecord, rewriteInWorld } from '../structures/world-writer';
import { columnTileSide, type ColumnTile } from './column-grid';
import { layerWorldSeed } from './column-hash';
import { columnHeight, columnTop, foldBox, type FoldBox } from './column-writer';
import { columnReader, foldChunkColumn, foldLayers, foldRing, type ColumnReader, type FoldLayer } from './fold';
import { flattenSample, raiseSample, sampleHeight } from './height-dabs';
import { dirtyReach, LAYER_KIND_TABLE } from './kinds';
import { HEIGHT_GRID, LAYER_DUG_VALUE, LAYER_HEIGHT_STEPS, LAYER_KINDS, MASK_GRID, PAINT_GRID, type ColumnGridForm } from './layer-format';

const S = LAYER_HEIGHT_STEPS;
const EDGE = 32;
const ROCK = recordValue(7, VOXEL_ROLE.terrain, SHAPE_FULL, 0);
const SAND = 8;
const WALL = recordValue(5, VOXEL_ROLE.wall, SHAPE_FULL, 0);
const WATER = recordValue(40, VOXEL_ROLE.liquid, SHAPE_FULL, 0);
const PROP = recordValue(60, VOXEL_ROLE.prop, SHAPE_FULL, 0);
const ctx = { worldSeed: layerWorldSeed(new Uint8Array(16).map((_, i) => 3 * i + 1)) };

/** A box filled by `cell(x, y, z)` (world cells). */
function built(ox: number, oz: number, sx: number, sz: number, sy: number, cell: (x: number, y: number, z: number) => number): FoldBox {
  const b = foldBox(ox, 0, oz, sx, sy, sz);
  for (let x = 0; x < sx; x++) for (let z = 0; z < sz; z++) for (let y = 0; y < sy; y++) b.values[(x * sz + z) * sy + y] = cell(ox + x, y, oz + z);
  return b;
}

/** One column (a 1 × 1 box) from its rows, bottom up. */
const column = (rows: readonly number[], sy = 32): FoldBox => built(0, 0, 1, 1, sy, (_x, y) => rows[y] ?? 0);
const rowsOf = (b: FoldBox, c = 0): number[] => [...b.values.subarray(c * b.sy, (c + 1) * b.sy)];
const solid = (n: number, v = ROCK): number[] => Array.from({ length: n }, () => v);
const top = (b: FoldBox, c = 0): number => columnHeight(b, c, columnTop(b, c));

/** A reader whose every column is `values(x, z)` (the grid's channels), built a tile at a time. */
function grid(form: ColumnGridForm, values: (x: number, z: number) => readonly number[]): ColumnReader {
  const side = columnTileSide(EDGE, form);
  return columnReader(form, EDGE, (cx, cz): ColumnTile => {
    const channels = form.channels.map((ch) => (ch.type === 'u8' ? new Uint8Array(side * side) : ch.type === 'u16' ? new Uint16Array(side * side) : ch.type === 'i16' ? new Int16Array(side * side) : new Int32Array(side * side)));
    for (let sz = 0; sz < side; sz++) for (let sx = 0; sx < side; sx++) values(cx * EDGE + sx * form.sampleCells, cz * EDGE + sz * form.sampleCells).forEach((v, c) => (channels[c]![sz * side + sx] = v));
    return { kind: 'samples', channels };
  });
}
const height = (id: number, delta: number, target = 0, weight = 0, mask: ColumnReader | null = null): FoldLayer => ({ id, kind: 'height', grid: grid(HEIGHT_GRID, () => [delta, target, weight]), mask });
const paint = (id: number, material: number, weight = 255, depthM = 1, mask: ColumnReader | null = null): FoldLayer => ({ id, kind: 'paint', depthM, grid: grid(PAINT_GRID, () => [material, weight]), mask });
const BASE: FoldLayer = { id: 0, kind: 'base' };

describe('a sculpt layer', () => {
  it('replaces the cells it writes, makes its dug cells air, and passes the rest', () => {
    const b = column(solid(10));
    const cells = new Uint32Array(32);
    const dug = new Uint32Array(32);
    cells[12] = WALL;
    dug[9] = LAYER_DUG_VALUE;
    dug[3] = LAYER_DUG_VALUE;
    const counts = foldLayers(b, [BASE, { id: 4, kind: 'sculpt', cells, dug }], ctx);
    expect(rowsOf(b)).toEqual([ROCK, ROCK, ROCK, 0, ROCK, ROCK, ROCK, ROCK, ROCK, 0, 0, 0, WALL, ...Array(19).fill(0)]);
    expect(counts.get(4)).toBe(3);
    const bad = new Uint32Array(32);
    bad[0] = ROCK;
    expect(() => foldLayers(column(solid(4)), [BASE, { id: 4, kind: 'sculpt', cells, dug: bad }], ctx)).toThrow(/not the dug value/);
    expect(() => foldLayers(column(solid(4)), [height(3, 1)], ctx)).toThrow(/starts from the base/);
  });
});

describe('a city layer', () => {
  it('is the column from its lowest cell up, air included; the cells under that and the columns it holds nothing in pass', () => {
    const b = built(0, 0, 2, 1, 32, (_x, y) => (y < 10 ? ROCK : 0));
    const cells = new Uint32Array(2 * 32);
    // Column 0: ground from row 4 to 5, air, a floor hanging at row 8.
    cells[4] = cells[5] = WALL;
    cells[8] = WALL;
    const counts = foldLayers(b, [BASE, { id: 4, kind: 'city', cells }], ctx);
    expect(rowsOf(b).slice(0, 12)).toEqual([ROCK, ROCK, ROCK, ROCK, WALL, WALL, 0, 0, WALL, 0, 0, 0]);
    expect(rowsOf(b, 1)).toEqual([...solid(10), ...Array(22).fill(0)]);
    expect(counts.get(4)).toBe(6);
    expect(() => foldLayers(column(solid(4)), [BASE, { id: 4, kind: 'city', cells }], ctx)).toThrow(/another box/);
  });
});

describe('a height layer works in absolute height (a)', () => {
  it('lowers by clearing from the old top down to the new height, cutting the last cell', () => {
    const b = column(solid(20));
    expect(top(b)).toBe(20 * S);
    foldLayers(b, [BASE, height(3, -5 * S)], ctx);
    expect(top(b)).toBe(15 * S);
    expect(rowsOf(b).slice(0, 15)).toEqual(solid(15));
    expect(rowsOf(b).slice(15).every((v) => v === 0)).toBe(true);
    const c = column(solid(20));
    foldLayers(c, [BASE, height(3, -7)], ctx);
    expect(top(c)).toBe(20 * S - 7);
    expect(valueShape(rowsOf(c)[19]!)).toBe(S - 7);
  });

  it('leaves the cave floor as the top when the target lies inside a cave, touching nothing under it', () => {
    // Rock 0–9, a cave 10–14, its roof 15–19.
    const rows = [...solid(10), 0, 0, 0, 0, 0, ...solid(5)];
    const b = column(rows);
    foldLayers(b, [BASE, height(3, 0, 12 * S, 255)], ctx);
    expect(rowsOf(b).slice(0, 15)).toEqual(rows.slice(0, 15));
    expect(rowsOf(b).slice(15).every((v) => v === 0)).toBe(true);
    expect(top(b)).toBe(10 * S);
  });

  it('raises by filling air, liquid and gas with the top cell’s material and role, stopping under anything else', () => {
    const b = column([...solid(10), WATER, WATER]);
    foldLayers(b, [BASE, height(3, 3 * S)], ctx);
    expect(rowsOf(b).slice(0, 14)).toEqual([...solid(13), 0]);
    const wall = column([...solid(4), WALL]);
    foldLayers(wall, [BASE, height(3, 2 * S)], ctx);
    expect(rowsOf(wall).slice(0, 8).map(valueRole)).toEqual([1, 1, 1, 1, VOXEL_ROLE.wall, VOXEL_ROLE.wall, VOXEL_ROLE.wall, 0]);
    const under = column([...solid(4), 0, PROP]);
    foldLayers(under, [BASE, height(3, 5 * S)], ctx);
    expect(rowsOf(under).slice(0, 8)).toEqual([...solid(5), PROP, 0, 0]);
    // A partial raise fills the cut cell to its share, as a heightmap's surface cell.
    const part = column(solid(4));
    foldLayers(part, [BASE, height(3, 4)], ctx);
    expect(valueShape(rowsOf(part)[4]!)).toBe(4);
    expect(top(part)).toBe(4 * S + 4);
  });

  it('acts on the overhang, never the ground below it', () => {
    // Ground 0–9, open 10–14, an overhang 15–17.
    const rows = [...solid(10), 0, 0, 0, 0, 0, ...solid(3, recordValue(9, VOXEL_ROLE.terrain, SHAPE_FULL, 0))];
    const b = column(rows);
    foldLayers(b, [BASE, height(3, 2 * S), paint(4, SAND, 255, 0.5)], ctx);
    expect(rowsOf(b).slice(0, 15)).toEqual(rows.slice(0, 15));
    expect(top(b)).toBe(20 * S);
    expect(rowsOf(b).slice(15, 20).map(valueMaterial)).toEqual([9, 9, 9, 9, SAND]);
  });
});

describe('dabs combine in one height layer (b)', () => {
  it('a whole flatten holds its target over any ground; raise and lower add to delta; a flatten scales delta', () => {
    const raised = raiseSample({ delta: 0, target: 0, weight: 0 }, 30);
    expect(raised).toEqual({ delta: 30, target: 0, weight: 0 });
    expect(sampleHeight(raised, 100)).toBe(130);
    const flat = flattenSample(raised, 200, 1);
    expect(flat).toEqual({ delta: 0, target: 200, weight: 255 });
    expect(sampleHeight(flat, 100)).toBe(200);
    expect(sampleHeight(flat, 900)).toBe(200);
    const half = flattenSample(raised, 200, 0.5);
    expect(half).toEqual({ delta: 15, target: 200, weight: 128 });
    // A second flatten toward another height: weight w + (1 − w)s, the target the weighted mean.
    const two = flattenSample(half, 100, 0.5);
    expect(two.weight).toBe(192);
    expect(two.target).toBe(Math.round((200 * (128 / 255) + 100 * (1 - 128 / 255) * 0.5) / (128 / 255 + (1 - 128 / 255) * 0.5)));
    expect(two.delta).toBe(8);
    // In the fold, the same layer over two different grounds gives the same top.
    const low = column(solid(6));
    const high = column(solid(20));
    foldLayers(low, [BASE, height(3, 0, 12 * S, 255)], ctx);
    foldLayers(high, [BASE, height(3, 0, 12 * S, 255)], ctx);
    expect(top(low)).toBe(12 * S);
    expect(top(high)).toBe(12 * S);
  });

  it('blends a height result by its mask', () => {
    const b = column(solid(10));
    foldLayers(b, [BASE, height(3, 4 * S, 0, 0, grid(MASK_GRID, () => [128]))], ctx);
    expect(top(b)).toBe(10 * S + Math.round((4 * S * 128) / 255));
    const none = column(solid(10));
    foldLayers(none, [BASE, height(3, 4 * S, 0, 0, grid(MASK_GRID, () => [0]))], ctx);
    expect(top(none)).toBe(10 * S);
  });
});

describe('a paint layer', () => {
  it('paints the top surface’s fill-role cells to its depth, never other roles', () => {
    const b = column([...solid(6), WALL, ROCK, ROCK]);
    foldLayers(b, [BASE, paint(4, SAND, 255, 1.5)], ctx);
    expect(rowsOf(b).slice(0, 9).map(valueMaterial)).toEqual([7, 7, 7, 7, 7, 7, 5, SAND, SAND]);
    const deep = column(solid(9));
    foldLayers(deep, [BASE, paint(4, SAND, 255, 1.5)], ctx);
    expect(rowsOf(deep).slice(0, 9).map(valueMaterial)).toEqual([7, 7, 7, 7, 7, 7, SAND, SAND, SAND]);
  });

  it('follows a hill raised under it', () => {
    const b = column(solid(5));
    foldLayers(b, [BASE, height(3, 3 * S), paint(4, SAND, 255, 0.5)], ctx);
    expect(rowsOf(b).slice(0, 9).map(valueMaterial)).toEqual([7, 7, 7, 7, 7, 7, 7, SAND, 0]);
  });
});

describe('order decides the winner', () => {
  it('gives two winners for two orders', () => {
    const run = (layers: FoldLayer[]): number => {
      const b = column(solid(5));
      foldLayers(b, [BASE, ...layers], ctx);
      return valueMaterial(rowsOf(b)[4]!);
    };
    expect(run([paint(3, SAND), paint(4, 11)])).toBe(11);
    expect(run([paint(4, 11), paint(3, SAND)])).toBe(SAND);
    const cells = new Uint32Array(32);
    cells[4] = recordValue(12, VOXEL_ROLE.terrain, SHAPE_FULL, 0);
    const sculpt: FoldLayer = { id: 5, kind: 'sculpt', cells, dug: new Uint32Array(32) };
    expect(run([sculpt, paint(3, SAND)])).toBe(SAND);
    expect(run([paint(3, SAND), sculpt])).toBe(12);
    // A layer turned off is passed over.
    expect(run([paint(3, SAND), { ...paint(4, 11), on: false }])).toBe(SAND);
  });
});

describe('the same bytes in any order, and across a region border', () => {
  // Ground across the x = 0 border (two chunk columns, one either side), its height varying by column.
  const ground = (x: number, y: number, z: number): number => (y < 8 + ((x * 7 + z * 3) & 7) ? ROCK : 0);
  const stack = (): FoldLayer[] => [BASE, { id: 3, kind: 'height', grid: grid(HEIGHT_GRID, (x, z) => [((x + 2 * z) % 9) - 4, 0, 0]), mask: grid(MASK_GRID, (x) => [x < 0 ? 200 : 255]) }, paint(4, SAND, 128)];

  it('folds each chunk column alone to what one fold over both gives, in either order, twice alike', () => {
    expect(foldRing(stack())).toBe(0);
    const whole = built(-EDGE, 0, 2 * EDGE, EDGE, 24, ground);
    foldLayers(whole, stack(), ctx);
    const one = (cx: number): FoldBox =>
      foldChunkColumn(cx, 0, EDGE, 0, 24, foldRing(stack()), (box) => box.values.set(built(box.ox, box.oz, box.sx, box.sz, box.sy, ground).values), () => stack(), ctx);
    for (const order of [
      [-1, 0],
      [0, -1],
    ]) {
      const parts = new Map(order.map((cx) => [cx, one(cx)]));
      const joined = new Uint32Array(whole.values.length);
      joined.set(parts.get(-1)!.values, 0);
      joined.set(parts.get(0)!.values, EDGE * EDGE * 24);
      expect(joined).toEqual(whole.values);
    }
    const again = built(-EDGE, 0, 2 * EDGE, EDGE, 24, ground);
    foldLayers(again, stack(), ctx);
    expect(again.values).toEqual(whole.values);
  });
});

describe('the column hash', () => {
  it('keeps different columns for two layers at half weight', () => {
    const n = 64 * 64;
    const kept = (id: number): Set<number> => {
      const b = built(0, 0, 64, 64, 6, (_x, y) => (y < 4 ? ROCK : 0));
      foldLayers(b, [BASE, paint(id, SAND, 128, 0.5)], ctx);
      const out = new Set<number>();
      for (let c = 0; c < n; c++) if (valueMaterial(b.values[c * 6 + 3]!) === SAND) out.add(c);
      return out;
    };
    const a = kept(3);
    const b = kept(4);
    const both = [...a].filter((c) => b.has(c)).length;
    expect(a.size).toBeGreaterThan(0.45 * n);
    expect(a.size).toBeLessThan(0.55 * n);
    expect(b.size).toBeGreaterThan(0.45 * n);
    expect(b.size).toBeLessThan(0.55 * n);
    // Independent picks share about a quarter of the columns, not a half.
    expect(both).toBeGreaterThan(0.2 * n);
    expect(both).toBeLessThan(0.3 * n);
  });

  it('keeps half the columns under a mask at half weight', () => {
    const n = 64 * 64;
    const b = built(0, 0, 64, 64, 6, (_x, y) => (y < 4 ? ROCK : 0));
    foldLayers(b, [BASE, paint(3, SAND, 255, 0.5, grid(MASK_GRID, () => [128]))], ctx);
    let kept = 0;
    for (let c = 0; c < n; c++) if (valueMaterial(b.values[c * 6 + 3]!) === SAND) kept++;
    expect(kept).toBeGreaterThan(0.45 * n);
    expect(kept).toBeLessThan(0.55 * n);
  });
});

describe('the kind table', () => {
  it('holds a row a kind with both reaches as functions of the settings', () => {
    expect(Object.keys(LAYER_KIND_TABLE).sort()).toEqual([...LAYER_KINDS].sort());
    expect(LAYER_KIND_TABLE.biome.compositeReach({})).toBe(16);
    expect(LAYER_KIND_TABLE.biome.sourceReach({ blend: { widthM: 12, jitterM: 3, seed: 1 } })).toBe(24);
    expect(LAYER_KIND_TABLE.heightmap.compositeReach({})).toBe(0);
    expect(LAYER_KIND_TABLE.spline.compositeReach({})).toBe('boxes');
    expect(LAYER_KIND_TABLE.props.compositeReach({})).toBeNull();
    expect(LAYER_KIND_TABLE.height.brush).toEqual(['raise', 'lower', 'smooth', 'flatten', 'maskPaint', 'maskErase']);
    expect(LAYER_KINDS.filter((k) => LAYER_KIND_TABLE[k].folded)).toEqual(['base', 'sculpt', 'height', 'paint', 'spline', 'props', 'heightmap', 'biome', 'city', 'groups']);
    // A paint change under a biome layer grows by the biome's composite reach; a biome map change by its blend.
    const layers = [
      { kind: 'base' as const, settings: {} },
      { kind: 'paint' as const, settings: { depthM: 1 } },
      { kind: 'biome' as const, settings: { blend: { widthM: 12, jitterM: 3, seed: 1 } } },
      { kind: 'heightmap' as const, settings: {} },
    ];
    expect(dirtyReach(layers, 1)).toBe(16);
    expect(dirtyReach(layers, 2)).toBe(24);
    expect(dirtyReach([...layers.slice(0, 2), { ...layers[2]!, on: false }, layers[3]!], 1)).toBe(0);
  });
});

describe('a spline layer', () => {
  it('writes each spline as its writer writes it into a world, chunk column by chunk column in any order', () => {
    const g = chunkGrid(16);
    const height = (x: number, z: number): number => 4 + Math.round(2 * Math.sin(x / 7) + Math.cos(z / 5));
    const cellAt = (x: number, y: number, z: number): number => (y >= -8 && y < height(x, z) ? recordValue(y === height(x, z) - 1 ? 3 : 2, VOXEL_ROLE.terrain, SHAPE_FULL, 0) : 0);
    // Two roads crossing, the second written over the first, over ground in a world store: what a world writes.
    const course = (pts: number[][]): number[] => {
      const out: number[] = [];
      for (let k = 0; k + 1 < pts.length; k++) {
        const [a, b] = [pts[k]!, pts[k + 1]!];
        const steps = Math.ceil(Math.hypot(b[0]! - a[0]!, b[2]! - a[2]!) / 0.25);
        for (let i = 0; i < steps; i++) out.push(...a.map((v, j) => v + ((b[j]! - v) * i) / steps));
      }
      return [...out, ...pts[pts.length - 1]!];
    };
    const road = (pts: number[][], material: number): SplineVoxelDefinition => ({ generator: 1, kind: 'road', material, bed: { material: 9, depth: 1 }, depth: 1, shoulder: { width: 1, slope: 1 }, clear: 1, samples: course(pts), closed: false, bodies: [] });
    const defs = [road([[-6, 2, -3, 3], [10, 3, 4, 3]], 20), road([[0, 2, -8, 2], [2, 2, 9, 2]], 21)];
    const store = createWorldStore(g);
    const r: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
    for (let x = -16; x < 32; x++) for (let z = -16; z < 32; z++) for (let y = -8; y < 16; y++) if (cellAt(x, y, z) !== 0) store.setVoxel(x, y, z, readValue(cellAt(x, y, z), r));
    for (const d of defs) rewriteInWorld(SPLINE_WRITER, store, emptyWorldRecord(g), d);
    const want = (x: number, y: number, z: number): number => valueOf(store.voxelAt(x, y, z, r));
    // The fold over each chunk column (rows −8 … 23), in two orders: every cell as the world holds it.
    const layers: FoldLayer[] = [BASE, { id: 1, kind: 'spline', edge: 16, definitions: defs }];
    const cols: Array<[number, number]> = [];
    for (let cx = -1; cx < 2; cx++) for (let cz = -1; cz < 2; cz++) cols.push([cx, cz]);
    let written = 0;
    for (const order of [cols, [...cols].reverse()]) {
      for (const [cx, cz] of order) {
        const b = foldChunkColumn(cx, cz, 16, -8, 32, 0, (box) => box.values.forEach((_, i) => (box.values[i] = cellAt(box.ox + Math.floor(i / (box.sz * box.sy)), box.oy + (i % box.sy), box.oz + (Math.floor(i / box.sy) % box.sz)))), () => layers, ctx);
        for (let x = 0; x < 16; x++) {
          for (let z = 0; z < 16; z++) {
            for (let y = 0; y < 32; y++) {
              const v = b.values[(x * 16 + z) * 32 + y]!;
              expect(v, `${b.ox + x},${y - 8},${b.oz + z}`).toBe(want(b.ox + x, y - 8, b.oz + z));
              if (v !== cellAt(b.ox + x, y - 8, b.oz + z)) written++;
            }
          }
        }
      }
    }
    expect(written).toBeGreaterThan(200);
  });
});
