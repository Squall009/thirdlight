import { describe, expect, it } from 'vitest';
import { openRows, shaderGridSide } from './derived-shader';
import { SURFACE_BOX_BYTES, surfaceBoxes } from './surface-boxes';

type Cells = (x: number, y: number, z: number) => number;

/** A chunk's grid with its border: `at` gives each cell's material, from −1 to `edge` along each axis. */
function gridOf(edge: number, at: Cells): { cells: Uint16Array; materials: Uint16Array } {
  const side = shaderGridSide(edge);
  const cells = new Uint16Array(side ** 3);
  for (let x = 0; x < side; x++) for (let z = 0; z < side; z++) for (let y = 0; y < side; y++) cells[(x * side + z) * side + y] = at(x - 1, y - 1, z - 1);
  return { cells, materials: Uint16Array.from([...new Set(cells)].filter((m) => m !== 0).sort((a, b) => a - b)) };
}

/** The boxes as `material: x0 y0 z0 to x1 y1 z1`, in no order that counts. */
function boxesOf(edge: number, at: Cells): string[] {
  const { cells, materials } = gridOf(edge, at);
  const b = surfaceBoxes(cells, openRows(cells, edge), edge, materials);
  const out: string[] = [];
  for (let k = 0; k < b.length; k += SURFACE_BOX_BYTES) out.push(`${materials[b[k]! + (b[k + 1]! << 8)]}: ${b.slice(k + 2, k + 5).join(' ')} to ${b.slice(k + 5, k + 8).join(' ')}`);
  return out.sort();
}

describe('where in a chunk the surfaces of its materials lie', () => {
  it('is the layer of a floor one sees, not what lies under it', () => {
    // A pavement of two cells on soil, both to the ends of the chunk and past them.
    const boxes = boxesOf(16, (_x, y) => (y > 5 ? 0 : y > 3 ? 21 : 22));
    expect(boxes).toEqual(['21: 0 5 0 to 8 6 8', '21: 0 5 8 to 8 6 16', '21: 8 5 0 to 16 6 8', '21: 8 5 8 to 16 6 16']);
  });

  it('is a box to each eighth, so that two walls of one material far apart are not one block', () => {
    const boxes = boxesOf(16, (x, y, z) => (y === -1 || y === 16 ? 0 : z === 2 && (x === 1 || x === 13) ? 9 : 0));
    expect(boxes).toEqual(['9: 1 0 2 to 2 8 3', '9: 1 8 2 to 2 16 3', '9: 13 0 2 to 14 8 3', '9: 13 8 2 to 14 16 3']);
  });

  it('counts what stands open in the chunk beside it', () => {
    // Solid all through, and one cell of the neighbour is open: what touches it across a face, an edge or a corner.
    expect(boxesOf(16, (x, y, z) => (x === 16 && y === 3 && z === 3 ? 0 : 7))).toEqual(['7: 15 2 2 to 16 5 5']);
    expect(boxesOf(16, (x, y, z) => (x === 3 && y === 16 && z === 3 ? 0 : 7))).toEqual(['7: 2 15 2 to 5 16 5']);
    expect(boxesOf(16, (x, y, z) => (x === 3 && y === -1 && z === 3 ? 0 : 7))).toEqual(['7: 2 0 2 to 5 1 5']);
    expect(boxesOf(16, (x, y, z) => (x === -1 && y === -1 && z === -1 ? 0 : 7))).toEqual(['7: 0 0 0 to 1 1 1']);
    expect(boxesOf(16, () => 7)).toEqual([]);
  });

  it('has the ground that ends where the chunk begins, for its surface may be drawn with this one', () => {
    expect(boxesOf(16, (_x, y) => (y < 0 ? 5 : 0))).toEqual(['5: 0 0 0 to 8 1 8', '5: 0 0 8 to 8 1 16', '5: 8 0 0 to 16 1 8', '5: 8 0 8 to 16 1 16']);
    expect(boxesOf(16, (x) => (x > 15 ? 5 : 0))).toEqual(['5: 15 0 0 to 16 8 8', '5: 15 0 8 to 16 8 16', '5: 15 8 0 to 16 16 8', '5: 15 8 8 to 16 16 16']);
  });

  it.each([16, 32])('is the same as asking every cell of a chunk of %i for the ones round it', (edge) => {
    let seed = 7;
    const random = (): number => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff;
    const side = edge + 2;
    // Few open cells, so that most have none round them.
    const cells = Array.from({ length: side ** 3 }, () => (random() < 0.012 ? 0 : 1 + Math.floor(random() * 300)));
    const at: Cells = (x, y, z) => cells[((x + 1) * side + z + 1) * side + y + 1]!;
    const within = (v: number): boolean => v >= -1 && v <= edge;
    const boxes = new Map<string, number[]>();
    for (let gx = -1; gx <= edge; gx++) for (let gy = -1; gy <= edge; gy++) for (let gz = -1; gz <= edge; gz++) {
      const m = at(gx, gy, gz);
      if (m === 0) continue;
      let beside = false;
      for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) for (let c = -1; c < 2; c++) beside ||= within(gx + a) && within(gy + b) && within(gz + c) && at(gx + a, gy + b, gz + c) === 0;
      if (!beside) continue;
      const [x, y, z] = [gx, gy, gz].map((v) => Math.min(Math.max(v, 0), edge - 1)) as [number, number, number];
      const key = `${m} ${Number(x >= edge / 2)}${Number(y >= edge / 2)}${Number(z >= edge / 2)}`;
      const box = boxes.get(key) ?? [x, y, z, x + 1, y + 1, z + 1];
      boxes.set(key, [Math.min(box[0]!, x), Math.min(box[1]!, y), Math.min(box[2]!, z), Math.max(box[3]!, x + 1), Math.max(box[4]!, y + 1), Math.max(box[5]!, z + 1)]);
    }
    const expected = [...boxes].map(([key, b]) => `${key.split(' ')[0]}: ${b.slice(0, 3).join(' ')} to ${b.slice(3).join(' ')}`).sort();
    expect(expected.length).toBeGreaterThan(300);
    expect(boxesOf(edge, at)).toEqual(expected);
  });

  it('leaves nothing behind for the next chunk', () => {
    const many: Cells = (x, y) => (y > 5 ? 0 : 1 + (x & 7));
    const before = boxesOf(32, many);
    boxesOf(16, (_x, y) => (y > 2 ? 0 : 3));
    expect(boxesOf(32, many)).toEqual(before);
  });
});
