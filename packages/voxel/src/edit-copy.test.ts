/**
 * The edit command's `copy` kind (version 4) on made cells: each quarter turn and mirror against cells worked out by
 * hand and by turning the box forward, a move whose boxes overlap, `skipAir`, the work bound over two boxes far apart,
 * an exact undo and redo, and its canonical form; versions 2 and 3 read as before.
 */
import { describe, expect, it } from 'vitest';
import { chunkGrid, chunkOfKey } from './coords';
import { applyEdit, applyUndo, chunkWorstUndoBytes, editBounds, editBoxes, editChunks, EditRefused } from './edit-apply';
import { canonicalEditCommand, EditCommandError, VOXEL_EDIT_VERSION, type CopyEdit } from './edit-command';
import { createWorldStore, type PaletteStore } from './palette-store';
import { readValue, recordValue, SHAPE_FULL, valueOf, VOXEL_ROLE, type VoxelRecord } from './record';

const grid = chunkGrid(32);
const WALL = recordValue(5, VOXEL_ROLE.wall, SHAPE_FULL, 0);
const scratch: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };

/** A cell of its own for each place of a box: material from its offsets (1 + x + 8z + 64y), so every cell differs. */
const marked = (x: number, y: number, z: number): number => recordValue(1 + x + 8 * z + 64 * y, VOXEL_ROLE.terrain, SHAPE_FULL, 0);

function store(fill: (x: number, y: number, z: number) => number, box: readonly [number, number, number, number, number, number]): PaletteStore {
  const s = createWorldStore(grid, 'pick');
  const r: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  for (let x = box[0]; x <= box[3]; x++) for (let y = box[1]; y <= box[4]; y++) for (let z = box[2]; z <= box[5]; z++) {
    const v = fill(x, y, z);
    if (v !== 0) s.setVoxel(x, y, z, readValue(v, r));
  }
  return s;
}

const at = (s: PaletteStore, x: number, y: number, z: number): number => valueOf(s.voxelAt(x, y, z, scratch));

/** The store's chunks as their codec bytes, in key order: what two states are compared by. */
function bytes(s: PaletteStore): string {
  return [...s.chunkKeys()]
    .sort((a, b) => a - b)
    .map((k) => {
      const c = chunkOfKey(grid, k);
      return `${k}:${[...(s.encodeChunk(c.cx, c.cy, c.cz) ?? new Uint8Array(0))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
    })
    .join('|');
}

const copy = (o: Record<string, unknown>): CopyEdit => canonicalEditCommand({ v: 4, grid: 0, kind: 'copy', ...o }) as CopyEdit;

/** Where a source offset (x, z) of a box W × D lands, turned forward `turn` times then mirrored: the arithmetic written the other way round. */
function landed(x: number, z: number, w: number, d: number, turn: number, mirror: 'x' | 'z' | undefined): [number, number] {
  let W = w;
  let D = d;
  for (let i = 0; i < turn; i++) {
    [x, z] = [z, W - 1 - x];
    [W, D] = [D, W];
  }
  if (mirror === 'x') x = W - 1 - x;
  if (mirror === 'z') z = D - 1 - z;
  return [x, z];
}

describe('copy: quarter turns and mirrors by index arithmetic', () => {
  // A box 3 cells along x, 2 high, 2 along z, every cell its own: copied 20 cells east.
  const W = 3;
  const H = 2;
  const D = 2;
  const src = (): PaletteStore => store((x, y, z) => marked(x, y, z), [0, 0, 0, W - 1, H - 1, D - 1]);

  it('one quarter turn is counter-clockwise from above (a positive yaw): cells worked out by hand', () => {
    const s = src();
    const out = applyEdit({ store: () => s }, copy({ min: [0, 0, 0], max: [2, 1, 1], to: [20, 0, 0], turn: 1 }));
    expect(out.cells).toBe(W * H * D);
    // The turned box is 2 along x and 3 along z. A turn of +90° about +y takes (x, z) to (z, −x): the source's +x
    // end (x = 2) comes to the turned box's z = 0 row, its −x end (x = 0) to z = 2.
    expect(at(s, 20, 0, 0)).toBe(marked(2, 0, 0));
    expect(at(s, 21, 0, 0)).toBe(marked(2, 0, 1));
    expect(at(s, 20, 0, 2)).toBe(marked(0, 0, 0));
    expect(at(s, 21, 1, 2)).toBe(marked(0, 1, 1));
    // Nothing past the turned box.
    expect(at(s, 22, 0, 0)).toBe(0);
    expect(at(s, 20, 0, 3)).toBe(0);
    // A mirror on x of the unturned box: x runs the other way.
    const m = src();
    applyEdit({ store: () => m }, copy({ min: [0, 0, 0], max: [2, 1, 1], to: [20, 0, 0], mirror: 'x' }));
    expect(at(m, 20, 0, 0)).toBe(marked(2, 0, 0));
    expect(at(m, 22, 1, 1)).toBe(marked(0, 1, 1));
  });

  it('every turn with and without a mirror lands each source cell where the box turned forward puts it', () => {
    for (const turn of [0, 1, 2, 3] as const) for (const mirror of [undefined, 'x', 'z'] as const) {
      const s = src();
      const cmd = copy({ min: [0, 0, 0], max: [W - 1, H - 1, D - 1], to: [40, 4, 40], turn, ...(mirror !== undefined ? { mirror } : {}) });
      const out = applyEdit({ store: () => s }, cmd);
      expect(out.cells, `turn ${turn} mirror ${mirror}`).toBe(W * H * D);
      const [tw, td] = turn % 2 === 1 ? [D, W] : [W, D];
      expect(editBounds(grid, cmd)).toEqual({ minX: 40, minY: 4, minZ: 40, maxX: 40 + tw - 1, maxY: 4 + H - 1, maxZ: 40 + td - 1 });
      for (let x = 0; x < W; x++) for (let z = 0; z < D; z++) for (let y = 0; y < H; y++) {
        const [lx, lz] = landed(x, z, W, D, turn, mirror);
        expect(at(s, 40 + lx, 4 + y, 40 + lz)).toBe(marked(x, y, z));
      }
      // The source is left as it was.
      for (let x = 0; x < W; x++) for (let z = 0; z < D; z++) for (let y = 0; y < H; y++) expect(at(s, x, y, z)).toBe(marked(x, y, z));
    }
  });

  it('four turns, or two mirrors on each axis with two turns, give the box back as it was', () => {
    const a = src();
    applyEdit({ store: () => a }, copy({ min: [0, 0, 0], max: [W - 1, H - 1, D - 1], to: [10, 0, 10], turn: 2 }));
    const b = src();
    // A half turn is a mirror on x and on z: done as two copies through a place between.
    applyEdit({ store: () => b }, copy({ min: [0, 0, 0], max: [W - 1, H - 1, D - 1], to: [30, 0, 30], mirror: 'x' }));
    applyEdit({ store: () => b }, copy({ min: [30, 0, 30], max: [30 + W - 1, H - 1, 30 + D - 1], to: [10, 0, 10], mirror: 'z' }));
    for (let x = 10; x < 10 + W; x++) for (let z = 10; z < 10 + D; z++) for (let y = 0; y < H; y++) expect(at(b, x, y, z)).toBe(at(a, x, y, z));
  });
});

describe('copy: read before write, move, skipAir', () => {
  it('a move onto its own box, 3 cells on along x and across a chunk edge, is exact: the source read before any write, the rest of it air', () => {
    // 10 cells along x from x = 25 (it crosses the chunk edge at 32), each its own.
    const s = store((x, y, z) => marked(x - 25, y, z), [25, 0, 0, 34, 1, 1]);
    const before = new Map<string, number>();
    for (let x = 25; x <= 34; x++) for (let y = 0; y <= 1; y++) for (let z = 0; z <= 1; z++) before.set(`${x},${y},${z}`, at(s, x, y, z));
    const cmd = copy({ min: [25, 0, 0], max: [34, 1, 1], to: [28, 0, 0], move: true });
    expect(editBoxes(grid, cmd)).toEqual([
      { minX: 28, minY: 0, minZ: 0, maxX: 37, maxY: 1, maxZ: 1 },
      { minX: 25, minY: 0, minZ: 0, maxX: 34, maxY: 1, maxZ: 1 },
    ]);
    const out = applyEdit({ store: () => s }, cmd);
    for (let x = 28; x <= 37; x++) for (let y = 0; y <= 1; y++) for (let z = 0; z <= 1; z++) expect(at(s, x, y, z)).toBe(before.get(`${x - 3},${y},${z}`));
    for (let x = 25; x < 28; x++) for (let y = 0; y <= 1; y++) for (let z = 0; z <= 1; z++) expect(at(s, x, y, z)).toBe(0);
    // Every cell changed: 40 copied (each lands on another value or on air), the three columns left as air.
    expect(out.cells).toBe(40 + 12);
    // An undo record per chunk changed: the two chunks along x.
    expect(out.chunks.map((u) => [u.cx, u.cy, u.cz])).toEqual([[0, 0, 0], [1, 0, 0]]);
  });

  it('skipAir writes nothing where the source holds air; without it the air is copied', () => {
    // A source with a hole at its middle; the destination a block of wall.
    const fill = (x: number, y: number, z: number): number => (x >= 100 ? WALL : x === 1 && z === 1 ? 0 : marked(x, y, z));
    const a = store(fill, [0, 0, 0, 102, 0, 2]);
    applyEdit({ store: () => a }, copy({ min: [0, 0, 0], max: [2, 0, 2], to: [100, 0, 0], skipAir: true }));
    expect(at(a, 101, 0, 1)).toBe(WALL);
    expect(at(a, 100, 0, 0)).toBe(marked(0, 0, 0));
    const b = store(fill, [0, 0, 0, 102, 0, 2]);
    applyEdit({ store: () => b }, copy({ min: [0, 0, 0], max: [2, 0, 2], to: [100, 0, 0] }));
    expect(at(b, 101, 0, 1)).toBe(0);
    // With move, a hole skipped over the source's own cells is still left as air (moved away), as block layers' move.
    const c = store(fill, [0, 0, 0, 2, 0, 2]);
    applyEdit({ store: () => c }, copy({ min: [0, 0, 0], max: [2, 0, 2], to: [1, 0, 0], move: true, skipAir: true }));
    expect(at(c, 2, 0, 1)).toBe(0);
    expect(at(c, 0, 0, 0)).toBe(0);
    expect(at(c, 1, 0, 0)).toBe(marked(0, 0, 0));
  });
});

describe('copy: the work bound, undo and redo, the canonical form', () => {
  it('counts the chunks of its two boxes, not the box round both: far apart fits a bound the box round them would not; past it, over_budget', () => {
    const s = store((x, y, z) => marked(x, y, z), [0, 0, 0, 3, 3, 3]);
    // Source in chunk (0, 0, 0), destination 4 km east in one chunk: two chunks.
    const far = copy({ min: [0, 0, 0], max: [3, 3, 3], to: [8000, 0, 0] });
    expect(editChunks(grid, far).map((c) => [c.cx, c.cy, c.cz])).toEqual([[0, 0, 0], [250, 0, 0]]);
    const two = 2 * chunkWorstUndoBytes(grid);
    expect(applyEdit({ store: () => s }, far, { budgetBytes: two }).cells).toBe(64);
    expect(() => applyEdit({ store: () => s }, far, { budgetBytes: two - 1 })).toThrow(EditRefused);
    try {
      applyEdit({ store: () => s }, copy({ min: [0, 0, 0], max: [3, 3, 3], to: [8100, 0, 0] }), { budgetBytes: two - 1 });
    } catch (e) {
      expect((e as EditRefused).code).toBe('over_budget');
    }
    // A box of 14 × 1 × 14 chunks is 196 chunks: a copy of it apart from itself touches 392, over the 341 of 64 MiB;
    // one a chunk on along x, overlapping, touches 15 × 14.
    expect(() => editChunks(grid, copy({ min: [0, 0, 0], max: [447, 31, 447], to: [0, 64, 0] }))).toThrow(/over the 64.0 MiB undo budget/);
    expect(editChunks(grid, copy({ min: [0, 0, 0], max: [447, 31, 447], to: [32, 0, 0] }))).toHaveLength(210);
    // A chunk not loaded refuses it before any write: the source's chunks count.
    const t = store((x, y, z) => marked(x, y, z), [0, 0, 0, 3, 3, 3]);
    const was = bytes(t);
    expect(() => applyEdit({ store: () => t }, copy({ min: [0, 0, 0], max: [3, 3, 3], to: [40, 0, 0] }), { loaded: (_g, cx) => cx !== 0 })).toThrow(/chunk \(0, 0, 0\)/);
    expect(bytes(t)).toBe(was);
  });

  it('undo writes each chunk back as it was and redo, the copy again, gives the same bytes', () => {
    const s = store((x, y, z) => (y < 3 ? WALL : (x + z) % 3 === 0 ? marked(x, y, z) : 0), [0, 0, 0, 40, 6, 40]);
    const start = bytes(s);
    const cmd = copy({ min: [2, 0, 2], max: [37, 6, 37], to: [20, 2, 4], turn: 3, mirror: 'z', move: true });
    const out = applyEdit({ store: () => s }, cmd);
    const after = bytes(s);
    expect(after).not.toBe(start);
    applyUndo({ store: () => s }, out.chunks);
    expect(bytes(s)).toBe(start);
    const again = applyEdit({ store: () => s }, cmd);
    expect(bytes(s)).toBe(after);
    expect(again.cells).toBe(out.cells);
    // The same copy on a second store of the same cells: the same bytes (deterministic).
    const t = store((x, y, z) => (y < 3 ? WALL : (x + z) % 3 === 0 ? marked(x, y, z) : 0), [0, 0, 0, 40, 6, 40]);
    applyEdit({ store: () => t }, cmd);
    expect(bytes(t)).toBe(after);
  });

  it('is version 4: defaults left out, one payload; refused in 3, its fields checked; 2 and 3 read as before', () => {
    expect(VOXEL_EDIT_VERSION).toBe(5);
    const plain = canonicalEditCommand({ v: 4, grid: 0, kind: 'copy', min: [0, 0, 0], max: [1, 1, 1], to: [5, 0, 0], turn: 0, move: false, skipAir: false });
    expect(plain).toEqual({ v: 4, grid: 0, kind: 'copy', min: [0, 0, 0], max: [1, 1, 1], to: [5, 0, 0] });
    expect(JSON.stringify(canonicalEditCommand({ v: 4, grid: 3, kind: 'copy', min: [0, 0, 0], max: [1, 1, 1], to: [5, 0, 0], turn: 2, mirror: 'z', move: true, skipAir: true }))).toBe('{"v":4,"grid":3,"kind":"copy","min":[0,0,0],"max":[1,1,1],"to":[5,0,0],"turn":2,"mirror":"z","move":true,"skipAir":true}');
    expect(() => canonicalEditCommand({ v: 3, grid: 0, kind: 'copy', min: [0, 0, 0], max: [1, 1, 1], to: [5, 0, 0] })).toThrow(/kind/);
    for (const bad of [{ turn: 4 }, { turn: 1.5 }, { mirror: 'y' }, { move: 1 }, { max: [-1, 1, 1] }, { to: [5, 0] }, { clipboard: 'x' }, { to: [0x7fff, 0, 0] }]) {
      expect(() => canonicalEditCommand({ v: 4, grid: 0, kind: 'copy', min: [0, 0, 0], max: [1, 1, 1], to: [5, 0, 0], ...bad }), JSON.stringify(bad)).toThrow(EditCommandError);
    }
    // Every other kind reads in 4 as in 3, and 2 and 3 stay what they are.
    expect(canonicalEditCommand({ v: 4, grid: 0, kind: 'dig', cells: [0, 0, 0] })).toEqual({ v: 4, grid: 0, kind: 'dig', cells: [0, 0, 0] });
    expect(canonicalEditCommand({ v: 3, grid: 0, kind: 'flood', seed: [0, 0, 0], level: 2, value: { material: 0, role: 0 }, reach: 4 }).v).toBe(3);
    expect(canonicalEditCommand({ v: 2, grid: 0, kind: 'dig', cells: [0, 0, 0] }).v).toBe(2);
  });
});
