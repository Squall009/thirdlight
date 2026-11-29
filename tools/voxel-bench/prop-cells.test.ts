/**
 * Stamped objects' cells as the running world's derived parts read them, on
 * the real derive of a small world (prop-world.ts) with a stand composed
 * over its ground: no surface is drawn in them, the light stop at level 0
 * (the walk the light volume and `ctx.voxels.raycast` read, and the pages the
 * GPU walk takes) reads them by their coverage, ground cover keeps off a
 * trunk's foot and grows under its crown, and a structure grid's stamp
 * covers the world's light by a table standing in the house.
 */
import { describe, expect, it } from 'vitest';
import { coverPointAt, voxelCoverOfCells, voxelCoverTable, voxelSurfaceReader } from '@thirdlight/project-model';
import {
  anchoredDefinition,
  boxChunks,
  BUILDING_GENERATOR,
  BUILDING_GENERATOR_VERSION,
  coverPartial,
  createDenseChunk,
  createWorldStore,
  derivedWalkView,
  GridFrame,
  gridStampCellsOfChunks,
  LIGHT_STOP_COVERAGE,
  packWalkBlock,
  pageWalkView,
  parseStructureDefinition,
  recordValue,
  SHAPE_FULL,
  STAMP_CLASS,
  stampGrid,
  STRUCTURE_STAMP_RULES,
  surfaceRows,
  voxel,
  VOXEL_ROLE,
  walkRay,
  walkVoxels,
  WALK_EMPTY_VIEW,
  WALK_PAGE_WORDS,
  type ChunkBox,
  type SurfaceCells,
  type WalkSource,
} from '@thirdlight/voxel';
import { rockGlb, testTreeGlb, TEST_TREE } from './prop-stamp-models';
import { cellsOf, grid, GROUND_M, GROUND_ROWS, M, parse, placeAt, stampOf, wholeOf, World } from './prop-world';

const TREE_AT: [number, number, number] = [8.2, GROUND_M, 8.4];
const SPARSE_AT: [number, number, number] = [22.3, GROUND_M, 9.1];
const ROCK_AT: [number, number, number] = [15.1, GROUND_M, 22.6];
const DENSE = cellsOf(stampOf(testTreeGlb({ kind: 'dense' })), placeAt(TREE_AT, 30, 1));
const SPARSE = cellsOf(stampOf(testTreeGlb({ kind: 'cards', mask: 0.3 })), placeAt(SPARSE_AT, 0, 1));
const ROCK = cellsOf(stampOf(rockGlb([-0.8, 0, -0.6], [0.8, 1.2, 0.6], false, { min: [-0.8, 0, -0.6], max: [0.8, 1.2, 0.6] })), placeAt(ROCK_AT, 20, 1));
const STAND = [DENSE, SPARSE, ROCK];

/** The world's light walk over its sections at level 0, as the streamer's walk source reads them (no props channel). */
function lightSource(w: World): WalkSource {
  return {
    maxLevel: 0,
    blockShift: () => 4,
    block: (_l, bx, by, bz, stop) => {
      const d = w.sections.get(`${bx},${by},${bz}`);
      return d === undefined ? (by >= 0 && by < 2 ? WALK_EMPTY_VIEW : null) : derivedWalkView(d, stop);
    },
  };
}

describe('a stand of stamped objects in the running world', () => {
  const bare = new World([]);
  const stand = new World(STAND);

  it('draws no surface in a prop cell: every section\'s ground, base and pieces are the bare world\'s, byte for byte', () => {
    expect(stand.sections.size).toBe(bare.sections.size);
    for (const [k, d] of stand.sections) {
      const b = bare.sections.get(k)!;
      expect(Buffer.from(d.ground.vertices).equals(Buffer.from(b.ground.vertices)), `section ${k} ground`).toBe(true);
      expect(Buffer.from(d.base.vertices).equals(Buffer.from(b.base.vertices)), `section ${k} base`).toBe(true);
      expect(d.instances.count, `section ${k} pieces`).toBe(b.instances.count);
      // Nothing drawn occupies a prop cell: the occupancy is the bare world's.
      expect(d.occupancy.flag, `section ${k}`).toBe(b.occupancy.flag);
    }
    // And they collide as rough boxes where whole: a full collision box in every whole cell of the stand.
    let whole = 0;
    for (const cells of STAND) for (const [x, y, z] of wholeOf(cells)) {
      expect(stand.outputs(x, y, z).collision, `cell ${x},${y},${z}`).toBe('full');
      whole++;
    }
    expect(whole).toBeGreaterThan(40);
  });

  it('stops level 0\'s light walk at a trunk and a rock by their whole cells, passes a sparse crown by the share it leaves, and its solid stop reads none of them', () => {
    const src = lightSource(stand);
    const bareSrc = lightSource(bare);
    const at = (p: readonly number[], h: number): [number, number, number] => [p[0]!, p[1]! + h, p[2]!];
    for (const [name, target, h] of [['trunk', TREE_AT, 1.5], ['rock', ROCK_AT, 0.6]] as const) {
      for (const yaw of [0, 35, 90, 160]) {
        const dir = [Math.cos((yaw * Math.PI) / 180), 0, Math.sin((yaw * Math.PI) / 180)];
        const c = at(target, h);
        const from = [c[0] - dir[0]! * 4, c[1], c[2] - dir[2]! * 4];
        const r = walkRay(from, dir)!;
        const hit = walkVoxels(src, r, 8, { stop: 'light' }).hit;
        expect(hit, `${name} at ${yaw}°: stopped`).not.toBeNull();
        expect(Math.hypot((hit!.cell[0] + 0.5) * M - c[0], (hit!.cell[2] + 0.5) * M - c[2]), `${name} at ${yaw}°: at it`).toBeLessThanOrEqual(1.2);
        expect(walkVoxels(bareSrc, r, 8, { stop: 'light' }).hit, `${name} at ${yaw}°: the bare world passes`).toBeNull();
        expect(walkVoxels(src, r, 8, { stop: 'solid' }).hit, `${name} at ${yaw}°: the solid stop reads no prop cell`).toBeNull();
      }
    }
    // Through the sparse crown: nothing stops the ray, and what passes is the product of 1 − each cell's coverage.
    const c = at(SPARSE_AT, TEST_TREE.trunkHeight + 1.6);
    const r = walkRay([c[0] - 4, c[1], c[2] + 0.05], [1, 0, 0])!;
    const through = walkVoxels(src, r, 8, { stop: 'light' });
    expect(through.hit).toBeNull();
    expect(through.trans).toBeLessThan(0.95);
    expect(through.trans).toBeGreaterThan(0);
    expect(walkVoxels(bareSrc, r, 8, { stop: 'light' }).trans).toBe(1);
  });

  it('packs the same light stop into the GPU walk\'s pages: each prop cell\'s stop and cover as the CPU walk reads them', () => {
    const src = lightSource(stand);
    let stops = 0;
    let parts = 0;
    for (const [cx, cz] of [[0, 0], [1, 0], [0, 1]] as const) {
      const p = packWalkBlock(src, 0, cx, 0, cz)!;
      expect(p).not.toBeNull();
      expect(p.page!.length).toBe(WALK_PAGE_WORDS);
      const partial = p.cover === null || p.cover === undefined ? undefined : coverPartial(p.cover, 0);
      const page = pageWalkView(p.page!, 0, p.light, 'light', partial);
      for (const cells of STAND) for (const k of cells.keys()) {
        const [x, y, z] = parse(k);
        if (x >> 5 !== cx || z >> 5 !== cz) continue;
        const i = ((x & 31) * 32 + (z & 31)) * 32 + y;
        const d = stand.sections.get(`${x >> 4},${y >> 4},${z >> 4}`)!;
        const v = derivedWalkView(d, 'light');
        const li = ((x & 15) * 16 + (z & 15)) * 16 + (y & 15);
        expect(page.cell(i), `cell ${k}`).toBe(v.cell(li));
        if (v.cell(li)) stops++;
        else if ((v.partial?.cell(li) ?? 0) > 0) {
          expect(page.partial?.cell(i) ?? 0, `cell ${k}`).toBeGreaterThan(0);
          parts++;
        }
      }
    }
    expect(stops).toBeGreaterThan(40);
    expect(parts).toBeGreaterThan(50);
  });
});

describe('ground cover round a stamped tree', () => {
  const table = voxelCoverTable({
    materials: [{ materialId: 'ground', name: 'Ground', shader: 'standard', params: {}, textures: {}, voxel: { id: 1, use: 'terrain', dressing: 'turf' } }] as never,
    dressings: [{ dressingFormat: 1, dressingId: 'turf', name: 'Turf', species: [{ model: 'tuft', class: 'cover', density: 16 }] }],
  });
  /** The world's cells as a cover job reads them: the whole 32 × 32 m and 16 m up, from its store. */
  const cellsOfWorld = (w: World): SurfaceCells => {
    const [sx, sy, sz] = [64, 32, 64];
    const values = new Uint32Array(sx * sy * sz);
    const v = voxel();
    for (let x = 0; x < sx; x++) for (let z = 0; z < sz; z++) for (let y = 0; y < sy; y++) {
      w.store.voxelAt(x, y, z, v);
      values[(x * sz + z) * sy + y] = recordValue(v.material, v.role, v.shape, v.wetness);
    }
    return { sx, sy, sz, ox: 0, oy: 0, oz: 0, cellM: M, values };
  };
  const points = (w: World): { x: number; y: number; z: number }[] => {
    const out = voxelCoverOfCells(cellsOfWorld(w), [2, 2, 30, 30], table);
    return out.sets.flatMap((s) => Array.from({ length: s.points.count }, (_, i) => coverPointAt(s.points, i)));
  };
  const trunkColumns = new Set(wholeOf(DENSE).filter((c) => c[1] === GROUND_ROWS).map((c) => `${c[0]},${c[2]}`));
  const inTrunk = (p: { x: number; z: number }): boolean => trunkColumns.has(`${Math.floor(p.x / M)},${Math.floor(p.z / M)}`);
  /** Under the crown (within its 1.5 m radius) and outside the trunk's cells. */
  const underCrown = (p: { x: number; z: number }): boolean => Math.hypot(p.x - TREE_AT[0], p.z - TREE_AT[2]) < 1.4 && !inTrunk(p);

  it('grows nothing at a trunk\'s foot (its whole cells on the ground) and grows under its crown (partial cells close no sky)', () => {
    expect(trunkColumns.size).toBeGreaterThanOrEqual(2);
    const bare = points(new World([]));
    const grown = points(new World([DENSE]));
    expect(bare.filter(inTrunk).length, 'the bare ground grows where the trunk stands').toBeGreaterThan(0);
    expect(grown.filter(inTrunk), 'nothing in the trunk\'s columns').toEqual([]);
    const under = grown.filter(underCrown).length;
    expect(under, 'grown under the crown').toBeGreaterThan(10);
    expect(under, 'as the bare ground grows there').toBe(bare.filter(underCrown).length);
  });

  it('reads the prop cells as open in the surface fields: the ground under the crown sees the sky, no surface on a prop', () => {
    const w = new World([DENSE]);
    const cells = cellsOfWorld(w);
    const reader = voxelSurfaceReader(cells);
    const cx = Math.floor((TREE_AT[0] + 1) / M);
    const cz = Math.floor(TREE_AT[2] / M);
    const rows = surfaceRows(reader.table, cx, cz);
    // One surface in the column, the ground's: the crown over it is no floor.
    expect(Array.from(rows)).toEqual([GROUND_ROWS - 1]);
    expect(reader.fields(cx, cz, rows[0]!, false).sky).toBe(1);
  });
});

describe('a table in a house turned 30°: the house\'s stamp into the world', () => {
  const STONE = 9;
  const TABLE = 21;
  const HOUSE = { w: 12, d: 10, h: 6 } as const;
  const def = anchoredDefinition(parseStructureDefinition({
    footprint: [{ id: 'room', points: [[0, 0], [HOUSE.w, 0], [HOUSE.w, HOUSE.d], [0, HOUSE.d]] }],
    storeys: 1,
    storeyHeight: HOUSE.h + 1,
    foundationDepth: 0,
    roof: { shape: 'flat', overhang: 0, axis: 'x' },
    materials: { wall: STONE, floor: STONE, roof: STONE, foundation: STONE, stair: STONE },
    openings: [],
    stairs: [],
    generator: BUILDING_GENERATOR_VERSION,
  }));
  /** The table's cells in the house's own frame: a top of whole cells (x 5–7, z 4–5, row 2) and a rim covered by half less a step. */
  const TOP = { x: [5, 7], z: [4, 5], y: 2 } as const;
  function houseCells(table: boolean) {
    const s = createWorldStore(grid);
    const out = createDenseChunk(grid);
    const chunks = boxChunks(grid, BUILDING_GENERATOR.box(def));
    for (const c of chunks) if (BUILDING_GENERATOR.chunk(def, grid, c.cx, c.cy, c.cz, out)) s.importChunk(c.cx, c.cy, c.cz, out);
    if (table) {
      for (let x = TOP.x[0]; x <= TOP.x[1]; x++) for (let z = TOP.z[0]; z <= TOP.z[1]; z++) s.setVoxel(x, TOP.y, z, voxel(TABLE, VOXEL_ROLE.prop, SHAPE_FULL));
      s.setVoxel(TOP.x[1] + 1, TOP.y, TOP.z[0], voxel(TABLE, VOXEL_ROLE.prop, 7));
    }
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (const c of chunks) [c.cx, c.cy, c.cz].forEach((v, a) => ((lo[a] = Math.min(lo[a]!, v)), (hi[a] = Math.max(hi[a]!, v))));
    const extent: ChunkBox = { min: lo as [number, number, number], max: hi as [number, number, number] };
    return gridStampCellsOfChunks(grid, extent, (cx, cy, cz, d) => s.exportChunk(cx, cy, cz, d))!;
  }
  const frame = new GridFrame({ gridId: 2, position: [3.1, 1, -2.4], yawRad: Math.PI / 6 });
  /** The world cell under a house cell's middle. */
  const worldCell = (x: number, y: number, z: number): [number, number, number] => frame.toWorld((x + 0.5) * M, (y + 0.5) * M, (z + 0.5) * M).map((v) => Math.floor(v / M)) as [number, number, number];

  it('covers the world\'s light under the table by its coverage, under every rule, and closes no room (its class stays open)', () => {
    const withTable = houseCells(true);
    const without = houseCells(false);
    // The cover cell's byte in the grid's cells is the base plus its coverage; the house's own cells are classes.
    for (const rule of STRUCTURE_STAMP_RULES) {
      const a = stampGrid(withTable, frame, rule, M);
      const b = stampGrid(without, frame, rule, M);
      const read = (s: typeof a, c: readonly number[]): [number, number] => {
        const l = [0, 1, 2].map((k) => c[k]! - s.lo[k]!);
        if (l.some((v, k) => v < 0 || v >= s.size[k]!)) return [0, STAMP_CLASS.open];
        const i = (l[0]! * s.size[2] + l[2]!) * s.size[1] + l[1]!;
        return [s.bytes[i]!, s.classes[i]!];
      };
      // The middle of the table's top: a world cell inside it stops light as the grid's own cell does.
      const mid = worldCell(6, TOP.y, 4.5);
      expect(read(a, mid)[0], `${rule}: the table's middle`).toBeGreaterThanOrEqual(LIGHT_STOP_COVERAGE);
      expect(read(b, mid)[0], `${rule}: the room's air there`).toBe(0);
      // Every world cell the table changed keeps the house's class: no room is closed by a table.
      let covered = 0;
      for (let i = 0; i < a.bytes.length; i++) {
        if (a.bytes[i] === b.bytes[i]) continue;
        covered++;
        expect(a.classes[i], `${rule}: a world cell under the table`).toBe(b.classes[i]);
      }
      expect(covered, rule).toBeGreaterThan(4);
    }
    // A partial cell (7 of 15) adds its share: the world cell it fills alone covers it by about that, under the share rule.
    const a = stampGrid(withTable, frame, 'share', M);
    let sum = 0;
    for (let i = 0; i < a.bytes.length; i++) sum += a.bytes[i]!;
    const b = stampGrid(houseCells(false), frame, 'share', M);
    let sumB = 0;
    for (let i = 0; i < b.bytes.length; i++) sumB += b.bytes[i]!;
    // Six whole cells and one at 7/15 of a cell: the light the table adds, in cells' worth (each world cell's share).
    expect((sum - sumB) / 255).toBeCloseTo(6 + 7 / 15, 0);
  });
});
