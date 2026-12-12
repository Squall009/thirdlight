/**
 * The layer stack's stored forms: column grids (`TLVC` v1) and their tiles,
 * an undo record's column tile (kind 3), a sculpt layer's dug value and its
 * two stores' check, the stroke command's `layer` (v8), the column stroke
 * command (`editLayer` v1) and content keys. Bytes round trip exactly, equal
 * content gives equal bytes in any order, and each refusal is named.
 */
import { crc32 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';
import { chunkGrid } from '../coords';
import { CellDelta } from '../cell-delta';
import { canonicalEditCommand, EditCommandError, runtimeEditCommand, VOXEL_EDIT_VERSION } from '../edit-command';
import { createWorldStore } from '../palette-store';
import { readValue, recordValue, SHAPE_FULL, VOXEL_ROLE, type VoxelRecord } from '../record';
import { chunkUndos, decodeUndoRecord, encodeUndoRecord, isTileUndo, UNDO_RECORD_VERSION, type UndoEntry } from '../undo-store';
import { checkColumnTileBytes, ColumnGrid, columnGridDistinct, ColumnGridError, columnTileSamples, columnTileSide, decodeColumnTile, encodeColumnGrid, encodeColumnTile, type ColumnGridTile, type ColumnTile, type PlacedColumnTile } from './column-grid';
import { canonicalEditLayer } from './edit-layer';
import { BIOME_GRID, checkDugValue, HEIGHT_GRID, isManualLayerKind, LAYER_DUG_VALUE, LAYER_KINDS, MASK_GRID, PAINT_GRID, parseColumnGridFileName } from './layer-format';
import { layerContentKey, layerKeysBytes, parseLayerKeys } from './layer-key';
import { checkDugStore, checkSculptStores } from './sculpt-stores';

const WORLD = new Uint8Array(16).map((_, i) => i + 1);
const place = (form = HEIGHT_GRID, extra: Partial<ColumnGridTile> = {}): ColumnGridTile => ({ worldId: WORLD, layerId: 5, rx: -1, rz: 2, edge: 32, footprint: 512, form, ...extra });
const SIDE = columnTileSide(32, HEIGHT_GRID);

/** A test-only compressor: runs of a byte as (count, byte) pairs, so a flat tile shrinks and a noisy one does not. */
const rle = (b: Uint8Array): Uint8Array => {
  const out: number[] = [];
  for (let i = 0; i < b.length; ) {
    let n = 1;
    while (i + n < b.length && b[i + n] === b[i] && n < 255) n++;
    out.push(n, b[i]!);
    i += n;
  }
  return new Uint8Array(out);
};
const unrle = (b: Uint8Array): Uint8Array => {
  const out: number[] = [];
  for (let i = 0; i < b.length; i += 2) for (let k = 0; k < b[i]!; k++) out.push(b[i + 1]!);
  return new Uint8Array(out);
};

function heightTile(seed: number): ColumnTile {
  const n = SIDE * SIDE;
  const delta = new Int16Array(n);
  const target = new Int32Array(n);
  const weight = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    delta[i] = ((i * 7 + seed) % 201) - 100;
    target[i] = i < n / 2 ? 120 : -5;
    weight[i] = (i * 13 + seed) & 0xff;
  }
  return { kind: 'samples', channels: [delta, target, weight] };
}

describe('column grid TLVC v1', () => {
  const tiles: PlacedColumnTile[] = [
    { tx: 3, tz: 1, tile: heightTile(1) },
    { tx: 0, tz: 0, tile: { kind: 'uniform', values: [4, 0, 255] } },
    { tx: 15, tz: 15, tile: heightTile(9) },
    { tx: 7, tz: 2, tile: { kind: 'uniform', values: [0, 0, 0] } },
  ];

  it('round trips every tile exactly, absent tiles reading as the defaults', () => {
    const bytes = encodeColumnGrid(place(), tiles, rle)!;
    const g = ColumnGrid.parse(bytes, place());
    expect(g.tiles()).toEqual([
      { tx: 0, tz: 0 },
      { tx: 3, tz: 1 },
      { tx: 15, tz: 15 },
    ]);
    expect(g.tile(3, 1, unrle)).toEqual(heightTile(1));
    expect(g.tile(15, 15, unrle)).toEqual(heightTile(9));
    expect(g.tile(0, 0, unrle)).toEqual({ kind: 'uniform', values: [4, 0, 255] });
    // A tile of the defaults is not stored: the layer passes there.
    expect(g.tile(7, 2, unrle)).toBeNull();
    expect(columnTileSamples(HEIGHT_GRID, SIDE, g.tile(5, 5))[0]!.every((v) => v === 0)).toBe(true);
    // Written again from what it reads, the file is the same bytes.
    const again = encodeColumnGrid(place(), g.tiles().map((t) => ({ ...t, tile: g.tile(t.tx, t.tz, unrle)! })), rle)!;
    expect(again).toEqual(bytes);
  });

  it('gives equal bytes for equal content in any order, and a tile of one value is a uniform entry', () => {
    const a = encodeColumnGrid(place(), tiles, rle)!;
    const b = encodeColumnGrid(place(), [...tiles].reverse(), rle)!;
    expect(b).toEqual(a);
    const flat = heightTile(1) as Extract<ColumnTile, { kind: 'samples' }>;
    const one: ColumnTile = { kind: 'samples', channels: [new Int16Array(SIDE * SIDE).fill(3), new Int32Array(SIDE * SIDE).fill(9), new Uint8Array(SIDE * SIDE).fill(200)] };
    const u = encodeColumnGrid(place(), [{ tx: 1, tz: 1, tile: one }])!;
    const v = encodeColumnGrid(place(), [{ tx: 1, tz: 1, tile: { kind: 'uniform', values: [3, 9, 200] } }])!;
    expect(u).toEqual(v);
    expect(flat.kind).toBe('samples');
  });

  it('writes a uniform region as a table with no data, and nothing for a region of defaults', () => {
    const all: PlacedColumnTile[] = [];
    for (let tz = 0; tz < 16; tz++) for (let tx = 0; tx < 16; tx++) all.push({ tx, tz, tile: { kind: 'uniform', values: [7] } });
    const bytes = encodeColumnGrid(place(BIOME_GRID), all, rle)!;
    const g = ColumnGrid.parse(bytes, place(BIOME_GRID));
    expect(g.tiles().length).toBe(256);
    // 80 header bytes, one distinct value, 256 entries of 20 bytes, no data.
    expect(bytes.length).toBe(80 + 4 + 256 * 20);
    expect(g.header.distinct).toEqual([7]);
    expect(encodeColumnGrid(place(BIOME_GRID), [{ tx: 0, tz: 0, tile: { kind: 'uniform', values: [0] } }])).toBeNull();
  });

  it("lists channel 0's distinct values (absent tiles as their default), or says many", () => {
    const bytes = encodeColumnGrid(place(BIOME_GRID), [{ tx: 2, tz: 0, tile: { kind: 'uniform', values: [9] } }, { tx: 0, tz: 4, tile: { kind: 'uniform', values: [3] } }])!;
    const g = ColumnGrid.parse(bytes, place(BIOME_GRID));
    expect(g.header.distinct).toEqual([0, 3, 9]);
    // The header alone answers the same, and refuses a damaged header.
    expect(columnGridDistinct(bytes)).toEqual([0, 3, 9]);
    const damaged = bytes.slice();
    damaged[60] = 2;
    expect(() => columnGridDistinct(damaged)).toThrow(ColumnGridError);
    const manyBytes = encodeColumnGrid(place(), [{ tx: 0, tz: 0, tile: heightTile(2) }])!;
    const many = ColumnGrid.parse(manyBytes, place());
    expect(many.header.distinct).toBeNull();
    expect(columnGridDistinct(manyBytes)).toBeNull();
  });

  it('refuses a file of another layer, region, world or layout, and damage, by name', () => {
    const bytes = encodeColumnGrid(place(), tiles, rle)!;
    expect(() => ColumnGrid.parse(bytes, place(HEIGHT_GRID, { layerId: 6 }))).toThrow(/layer id 5, expected 6/);
    expect(() => ColumnGrid.parse(bytes, place(HEIGHT_GRID, { rx: 0 }))).toThrow(/region -1,2, expected 0,2/);
    expect(() => ColumnGrid.parse(bytes, place(HEIGHT_GRID, { worldId: new Uint8Array(16) }))).toThrow(/another world id/);
    expect(() => ColumnGrid.parse(bytes, place(PAINT_GRID))).toThrow(/channel count 3, expected 2/);
    expect(() => ColumnGrid.parse(encodeColumnGrid(place(MASK_GRID), [{ tx: 0, tz: 0, tile: { kind: 'uniform', values: [10] } }])!, place({ ...MASK_GRID, channels: [{ name: 'weight', type: 'u8', fallback: 0 }] }))).toThrow(/channel 0's default 255, expected 0/);
    const header = bytes.slice();
    header[20] = header[20]! ^ 1;
    expect(() => ColumnGrid.parse(header, place())).toThrow(/header checksum/);
    const table = bytes.slice();
    table[80 + 2] = 9;
    expect(() => ColumnGrid.parse(table, place())).toThrow(/table checksum/);
    const data = bytes.slice();
    data[data.length - 3] = data[data.length - 3]! ^ 0xff;
    const g = ColumnGrid.parse(data, place());
    expect(() => g.tile(15, 15, unrle)).toThrow(ColumnGridError);
    expect(() => g.tile(15, 15, unrle)).toThrow(/checksum mismatch/);
    expect(() => ColumnGrid.parse(bytes.subarray(0, bytes.length - 1), place())).toThrow(/lengths/);
  });

  it('names its files c.<x>.<z>.vxc and m.<x>.<z>.vxc', () => {
    expect(parseColumnGridFileName('c.-1.2.vxc')).toEqual({ file: 'c', rx: -1, rz: 2 });
    expect(parseColumnGridFileName('m.0.0.vxc')).toEqual({ file: 'm', rx: 0, rz: 0 });
    expect(parseColumnGridFileName('c.01.2.vxc')).toBeNull();
    expect(parseColumnGridFileName('r.0.0.vxr')).toBeNull();
  });

  it('keeps a tile on its own (an undo record payload) and reads it back', () => {
    const t = heightTile(4);
    const b = encodeColumnTile(HEIGHT_GRID, SIDE, t);
    checkColumnTileBytes(b);
    expect(decodeColumnTile(HEIGHT_GRID, b)).toEqual(t);
    expect(encodeColumnTile(HEIGHT_GRID, SIDE, null).length).toBe(0);
    expect(decodeColumnTile(HEIGHT_GRID, new Uint8Array(0))).toBeNull();
    expect(() => decodeColumnTile(PAINT_GRID, b)).toThrow(/another layout/);
    expect(() => checkColumnTileBytes(b.subarray(0, b.length - 1))).toThrow(ColumnGridError);
  });
});

describe('undo record v3: a column tile beside chunks', () => {
  const grid = chunkGrid(32);
  it('round trips a record of chunks and column tiles, and the chunk reader refuses tiles', () => {
    const delta = new CellDelta();
    delta.push(5, recordValue(7, VOXEL_ROLE.terrain, SHAPE_FULL, 0));
    const record: UndoEntry[] = [
      { grid: 0, cx: 1, cy: -2, cz: 3, before: { kind: 'image', bytes: null } },
      { grid: 0, cx: 0, cy: 0, cz: 0, before: { kind: 'delta', delta } },
      { layer: 7, file: 'c', tx: -4, tz: 9, before: encodeColumnTile(PAINT_GRID, SIDE, { kind: 'uniform', values: [12, 255] }) },
      { layer: 7, file: 'm', tx: -4, tz: 9, before: new Uint8Array(0) },
    ];
    const bytes = encodeUndoRecord(grid, record);
    expect(bytes[4]).toBe(UNDO_RECORD_VERSION);
    expect(UNDO_RECORD_VERSION).toBe(3);
    const back = decodeUndoRecord(grid, bytes);
    expect(back.filter(isTileUndo)).toEqual(record.filter(isTileUndo));
    expect(back.length).toBe(4);
    expect(encodeUndoRecord(grid, back)).toEqual(bytes);
    expect(() => chunkUndos(back)).toThrow(/a column tile of layer 7/);
    expect(chunkUndos(back.slice(0, 2)).length).toBe(2);
  });

  it('reads a version 2 record of chunks as before, and refuses a tile in it', () => {
    const v2 = encodeUndoRecord(grid, [{ grid: 0, cx: 1, cy: 1, cz: 1, before: { kind: 'image', bytes: null } }]);
    v2[4] = 2;
    const fix = (b: Uint8Array): Uint8Array => {
      new DataView(b.buffer, b.byteOffset, b.byteLength).setUint32(b.length - 4, crc32(b.subarray(0, b.length - 4)), true);
      return b;
    };
    expect(decodeUndoRecord(grid, fix(v2)).length).toBe(1);
    const tile = encodeUndoRecord(grid, [{ layer: 1, file: 'c', tx: 0, tz: 0, before: new Uint8Array(0) }]);
    tile[4] = 2;
    expect(() => decodeUndoRecord(grid, fix(tile))).toThrow(/chunk kind 3/);
  });
});

describe("a sculpt layer's stores", () => {
  const grid = chunkGrid(32);
  const ROCK = recordValue(7, VOXEL_ROLE.terrain, SHAPE_FULL, 0);
  const r: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };

  it('hold the dug value only in a dug store, refused otherwise by name', () => {
    expect(() => checkDugValue(LAYER_DUG_VALUE)).not.toThrow();
    expect(() => checkDugValue(0)).not.toThrow();
    expect(() => checkDugValue(ROCK, 'dug')).toThrow(/dug: value \d+ is not a dug cell/);
    const dug = createWorldStore(grid);
    dug.setVoxel(1, 2, 3, readValue(LAYER_DUG_VALUE, r));
    expect(() => checkDugStore(dug, 'layer 4 dug store')).not.toThrow();
    dug.setVoxel(40, 2, 3, readValue(ROCK, r));
    expect(() => checkDugStore(dug, 'layer 4 dug store')).toThrow(/layer 4 dug store: chunk 1,0,0: value \d+ is not a dug cell/);
  });

  it('refuse a cell written in both stores', () => {
    const cells = createWorldStore(grid);
    const dug = createWorldStore(grid);
    cells.setVoxel(1, 2, 3, readValue(ROCK, r));
    dug.setVoxel(1, 2, 4, readValue(LAYER_DUG_VALUE, r));
    expect(() => checkSculptStores(cells, dug, 'layer 4')).not.toThrow();
    dug.setVoxel(1, 2, 3, readValue(LAYER_DUG_VALUE, r));
    expect(() => checkSculptStores(cells, dug, 'layer 4')).toThrow(/layer 4: chunk 0,0,0 cell \d+ is written in both/);
  });
});

describe('layer kinds', () => {
  it('lets hand edits land only on sculpt, height, paint and stamp layers', () => {
    expect(LAYER_KINDS.filter(isManualLayerKind)).toEqual(['sculpt', 'height', 'paint', 'stamp']);
  });
});

describe('stroke command v8: layer', () => {
  const brush = { grid: 0, kind: 'brush', shape: 'sphere', size: [2, 2, 2], points: [0, 0, 0], mode: 'dig', smooth: false };
  it('names the layer a stroke lands on, and a version 7 stroke reads as before', () => {
    expect(VOXEL_EDIT_VERSION).toBeGreaterThanOrEqual(8);
    expect(canonicalEditCommand({ v: 8, ...brush, layer: 3 }).layer).toBe(3);
    expect('layer' in canonicalEditCommand({ v: 8, ...brush })).toBe(false);
    expect(canonicalEditCommand({ v: 7, ...brush })).toEqual({ v: 7, ...brush, size: [2, 2, 2] });
    expect(() => canonicalEditCommand({ v: 7, ...brush, layer: 3 })).toThrow(/\/layer: unknown field/);
    expect(canonicalEditCommand({ v: 8, grid: 0, kind: 'dig', cells: [0, 0, 0], layer: 0 })).toEqual({ v: 8, grid: 0, kind: 'dig', cells: [0, 0, 0], layer: 0 });
  });

  it("refuses a layer on a structure grid's stroke, and a layer id past a u32", () => {
    expect(() => canonicalEditCommand({ v: 8, ...brush, grid: 2, layer: 3 })).toThrow(EditCommandError);
    expect(() => canonicalEditCommand({ v: 8, ...brush, grid: 2, layer: 3 })).toThrow(/\/layer: a structure grid's stroke names no layer/);
    expect(() => canonicalEditCommand({ v: 8, ...brush, layer: 2 ** 32 })).toThrow(/\/layer/);
  });
  it('a running game refuses any stroke naming a layer, on any grid, and applies the rest as the editor does', () => {
    expect(() => runtimeEditCommand({ v: 8, ...brush, layer: 0 })).toThrow(/\/layer: a running game edits the voxels, never a layer/);
    expect(() => runtimeEditCommand({ v: 8, ...brush, layer: 3 })).toThrow(EditCommandError);
    expect(() => runtimeEditCommand({ v: 8, ...brush, grid: 2, layer: 3 })).toThrow(/\/layer/);
    expect(runtimeEditCommand({ v: 8, ...brush })).toEqual(canonicalEditCommand({ v: 8, ...brush }));
    expect(runtimeEditCommand({ v: 2, grid: 0, kind: 'dig', cells: [0, 0, 0] })).toEqual({ v: 2, grid: 0, kind: 'dig', cells: [0, 0, 0] });
  });
});

describe('column stroke command editLayer v1', () => {
  const base = { v: 1, world: 'w', layer: 3, dabs: [10.5, -4, 12, -4], radius: 6, rim: 2 };
  it('rebuilds each op field by field, a whole strength left out', () => {
    expect(canonicalEditLayer({ ...base, op: 'raise', strength: 30 })).toEqual({ ...base, op: 'raise', strength: 30 });
    expect(canonicalEditLayer({ ...base, op: 'flatten', target: -45, strength: 1 })).toEqual({ ...base, op: 'flatten', target: -45 });
    expect(canonicalEditLayer({ ...base, op: 'paint', material: 9, strength: 0.5 })).toEqual({ ...base, op: 'paint', material: 9, strength: 0.5 });
    expect(canonicalEditLayer({ ...base, op: 'maskErase' })).toEqual({ ...base, op: 'maskErase' });
    expect(canonicalEditLayer({ ...base, op: 'biome', biome: 2 })).toEqual({ ...base, op: 'biome', biome: 2 });
  });

  it('refuses what no layer could take, by field', () => {
    expect(() => canonicalEditLayer({ ...base, v: 2, op: 'smooth' })).toThrow(/\/v: unknown column stroke version 2/);
    expect(() => canonicalEditLayer({ ...base, op: 'melt' })).toThrow(/\/op/);
    expect(() => canonicalEditLayer({ ...base, op: 'raise' })).toThrow(/\/strength/);
    expect(() => canonicalEditLayer({ ...base, op: 'smooth', material: 3 })).toThrow(/\/material: unknown field/);
    expect(() => canonicalEditLayer({ ...base, op: 'paint' })).toThrow(/\/material/);
    expect(() => canonicalEditLayer({ ...base, op: 'flatten' })).toThrow(/\/target/);
    expect(() => canonicalEditLayer({ ...base, op: 'biome', biome: 0 })).toThrow(/\/biome/);
    expect(() => canonicalEditLayer({ ...base, op: 'smooth', rim: 7 })).toThrow(/\/rim/);
    expect(() => canonicalEditLayer({ ...base, op: 'smooth', dabs: [1] })).toThrow(/\/dabs/);
    expect(() => canonicalEditLayer({ ...base, op: 'erase', strength: 2 })).toThrow(/\/strength/);
  });
});

describe('content keys', () => {
  const layers = [
    { id: 0, kind: 'base' as const, on: true, mask: false, settings: {} },
    { id: 4, kind: 'paint' as const, on: true, mask: true, settings: { depthM: 1 } },
  ];
  const sources = [
    { layer: 0, file: 'r.0.0.vxr', digest: 'a'.repeat(64) },
    { layer: 4, file: 'c.0.0.vxc', digest: null },
  ];
  it('is the same for the same inputs in any listing order, and differs when anything read differs', () => {
    const k = layerContentKey({ layers, sources });
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(layerContentKey({ layers, sources: [...sources].reverse() })).toBe(k);
    expect(layerContentKey({ layers: [...layers].reverse(), sources })).not.toBe(k);
    expect(layerContentKey({ layers: [layers[0]!, { ...layers[1]!, on: false }], sources })).not.toBe(k);
    expect(layerContentKey({ layers, sources: [sources[0]!, { ...sources[1]!, digest: 'b'.repeat(64) }] })).not.toBe(k);
    expect(layerContentKey({ layers, sources, resources: [{ id: 'meadow', digest: 'c'.repeat(64) }] })).not.toBe(k);
    expect(() => layerContentKey({ layers, sources: [...sources, sources[0]!] })).toThrow(/given twice/);
  });

  it('keeps keys in a file of sorted names that round trips and refuses another form', () => {
    const keys = new Map([
      ['r.1.0.vxr', 'b'.repeat(64)],
      ['r.0.0.vxr', 'a'.repeat(64)],
    ]);
    const bytes = layerKeysBytes(keys);
    const text = new TextDecoder().decode(bytes);
    expect(text.indexOf('r.0.0.vxr')).toBeLessThan(text.indexOf('r.1.0.vxr'));
    expect(parseLayerKeys(JSON.parse(text), 'compiled.json')).toEqual(new Map([...keys].sort()));
    expect(() => parseLayerKeys({ format: 2, regions: {} }, 'compiled.json')).toThrow(/unknown format 2/);
    expect(() => parseLayerKeys({ format: 1, regions: { 'r.0.0.vxr': 'x' } }, 'compiled.json')).toThrow(/64 hex/);
    expect(() => parseLayerKeys({ format: 1, regions: {}, revision: 3 }, 'compiled.json')).toThrow(/fields/);
  });
});
