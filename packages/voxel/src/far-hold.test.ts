/**
 * A coarse cell of a body drawn only far (a stamped object's cell) carries a mean coverage; every reader that draws
 * or stands on a coarse level reads it the one way: whole at the far hold share, else not there. The far bricks'
 * cell block, the far floor's tops, the derive's neighbourhood at a level that draws prop cells and the far mesh's
 * looks, each against the same cells read at level 0 (an object's own coverage, read as before). Light and collision
 * read prop cells at level 0 only (derived-data.ts, the chunk bodies), where a cell's shape is still its own coverage.
 */
import { describe, expect, it } from 'vitest';
import { buildApron } from './apron';
import { createNeighbourhood, fillNeighbourhood } from './assembly';
import type { StoredChunk } from './stream-job';
import { chunkGrid, localIndex } from './coords';
import { encodeDenseChunk } from './cell-delta';
import { createDenseChunk, type DenseChunk } from './dense-chunk';
import { rulesRef } from './assembly';
import { gatherFarCells } from './far-bricks-faces';
import { farGroundTops } from './far-ground';
import { FAR_POSITION_ORIGIN_CELLS, FAR_VERTEX_BYTES, farNeighbourIndex, farVertexLook, meshFarNode } from './far-mesh';
import { POSITION_STEPS_PER_CELL } from './derived-mesh';
import { WORLD_RULES } from './rule-registry';
import { createWorldStore } from './palette-store';
import { farDrawnFill, farDrawnValue, MIP_FAR_HOLD_SHAPE } from './far-hold';
import { recordValue, SHAPE_FULL, VOXEL_ROLE } from './record';

const grid = chunkGrid(32);
const LEAVES = 6;
const STONE = 2;
const UNDER = MIP_FAR_HOLD_SHAPE - 1;

/** A node: stone rows 0–3; over it at row 4 a leaf cell at the hold share (x 1) and one under it (x 3). */
function node(): DenseChunk {
  const c = createDenseChunk(grid);
  for (let x = 0; x < grid.edge; x++) for (let z = 0; z < grid.edge; z++) for (let y = 0; y < 4; y++) {
    const i = localIndex(grid, x, y, z);
    c.material[i] = STONE;
    c.role[i] = VOXEL_ROLE.terrain;
    c.shape[i] = SHAPE_FULL;
  }
  for (const [x, shape] of [[1, MIP_FAR_HOLD_SHAPE], [3, UNDER]] as const) {
    const i = localIndex(grid, x, 4, 1);
    c.material[i] = LEAVES;
    c.role[i] = VOXEL_ROLE.prop;
    c.shape[i] = shape;
  }
  return c;
}

describe('a coarse prop cell drawn at the far hold share', () => {
  it('is whole at the share and not there under it; every other role reads its own fill', () => {
    expect(farDrawnFill(VOXEL_ROLE.prop, MIP_FAR_HOLD_SHAPE)).toBe(SHAPE_FULL);
    expect(farDrawnFill(VOXEL_ROLE.prop, UNDER)).toBe(0);
    expect(farDrawnFill(VOXEL_ROLE.terrain, 5)).toBe(5);
    expect(farDrawnValue(recordValue(LEAVES, VOXEL_ROLE.prop, MIP_FAR_HOLD_SHAPE, 0))).toBe(recordValue(LEAVES, VOXEL_ROLE.prop, SHAPE_FULL, 0));
    expect(farDrawnValue(recordValue(LEAVES, VOXEL_ROLE.prop, UNDER, 0))).toBe(0);
    expect(farDrawnValue(recordValue(STONE, VOXEL_ROLE.terrain, 5, 0))).toBe(recordValue(STONE, VOXEL_ROLE.terrain, 5, 0));
  });

  it('the far bricks read a coarse level by it and level 0 by its own coverage', () => {
    const cells = node();
    const read = (level: number) => gatherFarCells(grid, (cx, cy, cz, out) => {
      if (cx !== 0 || cy !== 0 || cz !== 0) return false;
      for (const k of ['material', 'role', 'shape', 'wetness'] as const) out[k].set(cells[k]);
      return true;
    }, [0, 0, 0], 1, false, level);
    for (const level of [0, 1]) {
      const b = read(level);
      const at = (x: number): number => ((1 + b.apron) * b.n + 4 + b.apron) * b.n + x + b.apron;
      const held = [b.density[at(1)], b.solid[at(1)]];
      const under = [b.density[at(3)], b.solid[at(3)]];
      if (level === 0) {
        expect(held).toEqual([MIP_FAR_HOLD_SHAPE / SHAPE_FULL, MIP_FAR_HOLD_SHAPE * 2 >= SHAPE_FULL ? 1 : 0].map((v, k) => (k === 0 ? Math.fround(v) : v)));
        expect(under[0]).toBeCloseTo(UNDER / SHAPE_FULL, 6);
      } else {
        expect(held).toEqual([1, 1]);
        expect(under).toEqual([0, 0]);
        expect(b.word[at(3)]).toBe(0);
      }
    }
  });

  it('the far floor stands on a coarse prop cell at the share, not on one under it', () => {
    const tops = farGroundTops({ edge: grid.edge, level: 2, nodes: [{ ny: 0, bytes: { stored: encodeDenseChunk(grid, node())!, raw: true } }] }, (b) => b).tops;
    const cellM = 0.5 * 4;
    expect(tops[1 * grid.edge + 1]).toBe(5 * cellM);
    expect(tops[3 * grid.edge + 1]).toBe(4 * cellM);
  });

  it('the derive at a level that draws prop cells reads it as drawn; a level that leaves them open reads it as stored', () => {
    const n = createNeighbourhood(grid.edge, 1);
    const apron = buildApron(createWorldStore(grid), 0, 0, 0, 1);
    const valueAt = (x: number): number => n.values[((x + 1) * n.side + 1 + 1) * n.side + 4 + 1]!;
    fillNeighbourhood(n, grid, node(), apron, 1, 1);
    expect(valueAt(1)).toBe(recordValue(LEAVES, VOXEL_ROLE.prop, SHAPE_FULL, 0));
    expect(valueAt(3)).toBe(0);
    fillNeighbourhood(n, grid, node(), apron, 1, 3);
    expect(valueAt(1)).toBe(recordValue(LEAVES, VOXEL_ROLE.prop, MIP_FAR_HOLD_SHAPE, 0));
    expect(valueAt(3)).toBe(recordValue(LEAVES, VOXEL_ROLE.prop, UNDER, 0));
  });

  it('the far mesh takes no look from a coarse prop cell under the share: the ground under a held layer shows its own', () => {
    // Stone rows 0–3 under a whole layer of leaf cells held under the share: nothing over the stone is drawn there.
    const c = node();
    for (let x = 0; x < grid.edge; x++) for (let z = 0; z < grid.edge; z++) {
      const i = localIndex(grid, x, 4, z);
      c.material[i] = LEAVES;
      c.role[i] = VOXEL_ROLE.prop;
      c.shape[i] = UNDER;
    }
    const cells: Array<StoredChunk | null> = Array.from({ length: 27 }, () => null);
    cells[farNeighbourIndex(0, 0, 0)] = { stored: encodeDenseChunk(grid, c)!, raw: true };
    const m = meshFarNode(createWorldStore(grid), { edge: 32, level: 1, node: [0, 0, 0], cells, rules: rulesRef(WORLD_RULES) }, () => {
      throw new Error('entries here are raw');
    });
    const view = new DataView(m.vertices.buffer, m.vertices.byteOffset, m.vertices.byteLength);
    const up = new Map<number, number>();
    for (let v = 0; v < m.vertexCount; v++) {
      const o = v * FAR_VERTEX_BYTES;
      const p = [0, 2, 4].map((a) => view.getUint16(o + a, true) / POSITION_STEPS_PER_CELL - FAR_POSITION_ORIGIN_CELLS);
      if (p[0]! < 2 || p[0]! > 30 || p[2]! < 2 || p[2]! > 30 || view.getInt8(o + 9) / 127 < 0.7) continue;
      const mat = farVertexLook(view.getUint16(o + 6, true)).material;
      up.set(mat, (up.get(mat) ?? 0) + 1);
    }
    expect(up.get(STONE) ?? 0).toBeGreaterThan(100);
    expect([...up.keys()]).toEqual([STONE]);
  });
});
