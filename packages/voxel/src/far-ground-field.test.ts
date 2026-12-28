/**
 * The coarse floor of a chunk column, read from the far node columns it lies in and beside: its corners against the
 * tops by hand, each node column read once, and nothing given while one is missing or a cell holds no ground. The far
 * cache and the workers are stand-ins: a node column's tops are a plane's.
 */
import { describe, expect, it } from 'vitest';
import { chunkGrid, VOXEL_SIZE_M } from './coords';
import { FarGround, type FarGroundHost, type FarGroundInput } from './far-ground';

const grid = chunkGrid(32);
const E = grid.edge;
const LEVEL = 2;
/** Coarse cells a chunk column's side, and their size (metres). */
const CELLS = E / 2 ** LEVEL;
const CELL_M = VOXEL_SIZE_M * 2 ** LEVEL;

/** The top of a coarse cell: a plane in steps under a coarse cell high. */
const top = (gx: number, gz: number): number => 20 + gx * 0.5 + gz * 0.25;

function floor(tops: (gx: number, gz: number) => number, holds: (nx: number, nz: number) => boolean = () => true): { ground: FarGround; asked: string[]; settle(): Promise<void> } {
  const asked: string[] = [];
  const nodes = [-1, 0, 1].flatMap((nx) => [-1, 0, 1].map((nz) => ({ level: LEVEL, nx, ny: 0, nz }))).filter((n) => holds(n.nx, n.nz));
  let last: readonly { readonly cx: number; readonly cz: number }[] = [];
  const host = {
    grid,
    source: {
      minLevel: 1,
      read: (_level: number, list: typeof last) => {
        last = list;
        asked.push(...list.map((c) => `${c.cx},${c.cz}`));
        return Promise.resolve(list.map((c) => ({ ...c, cy: 0, kind: 'uniform', value: c.cx * 256 + c.cz })));
      },
    },
    index: () => ({ nodes: () => nodes }),
    pool: {
      submit: ({ input }: { input: FarGroundInput }) => {
        const value = (input.nodes[0]!.bytes as { uniform: number }).uniform;
        const nx = Math.round(value / 256);
        const nz = value - nx * 256;
        return Promise.resolve({ status: 'done', output: { tops: Float32Array.from({ length: E * E }, (_, i) => tops(nx * E + Math.floor(i / E), nz * E + (i % E))) } });
      },
    },
    jobId: () => 1,
    poke: () => undefined,
  } as unknown as FarGroundHost;
  return { ground: new FarGround(host), asked, settle: async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); } };
}

/** The mean of the four coarse cells round corner (i, k) of chunk column (cx, cz). */
const corner = (cx: number, cz: number, i: number, k: number): number => {
  const gx = cx * CELLS + i;
  const gz = cz * CELLS + k;
  return (top(gx - 1, gz - 1) + top(gx, gz - 1) + top(gx - 1, gz) + top(gx, gz)) / 4;
};

describe('the coarse floor of a chunk column', () => {
  it('is the tops round each corner, read from every node column it lies in or beside, each asked for once', async () => {
    // Chunk columns of a node column's corner, of its side and of its middle.
    for (const [cx, cz, columns] of [[0, 0, ['-1,-1', '-1,0', '0,-1', '0,0']], [0, 1, ['-1,0', '0,0']], [2, 2, ['0,0']], [-1, 3, ['-1,0', '-1,1', '0,0', '0,1']]] as const) {
      const f = floor(top);
      expect(f.ground.field(cx, cz)).toBeNull();
      expect(f.ground.field(cx, cz)).toBeNull();
      expect([...f.asked].sort()).toEqual([...columns].sort());
      await f.settle();
      const field = f.ground.field(cx, cz)!;
      expect(field.cells).toBe(CELLS);
      expect(field.cellM).toBe(CELL_M);
      let min = Infinity;
      let max = -Infinity;
      for (let i = 0; i <= CELLS; i++) for (let k = 0; k <= CELLS; k++) {
        const h = field.heights[i * (CELLS + 1) + k]!;
        expect(h).toBeCloseTo(corner(cx, cz, i, k), 4);
        min = Math.min(min, h);
        max = Math.max(max, h);
      }
      expect([field.min, field.max]).toEqual([min, max]);
      expect(f.asked).toHaveLength(columns.length);
      expect(f.ground.reads).toBe(columns.length);
    }
  });

  it('leaves out a cell without ground at a corner, and is none where a corner has no ground round it', async () => {
    const one = floor((gx, gz) => (gx === 9 && gz === 9 ? Number.NaN : top(gx, gz)));
    one.ground.field(1, 1);
    await one.settle();
    const field = one.ground.field(1, 1)!;
    // Corner (1, 1) of column (1, 1) is coarse corner (9, 9): cell (9, 9) is one of its four.
    expect(field.heights[1 * (CELLS + 1) + 1]).toBeCloseTo((top(8, 8) + top(9, 8) + top(8, 9)) / 3, 4);
    const four = floor((gx, gz) => ((gx === 8 || gx === 9) && (gz === 8 || gz === 9) ? Number.NaN : top(gx, gz)));
    four.ground.field(1, 1);
    await four.settle();
    expect(four.ground.field(1, 1)).toBeNull();
    // A node column that holds no node is no ground, and is not read.
    const none = floor(top, (nx) => nx !== 0);
    expect(none.ground.field(2, 2)).toBeNull();
    await none.settle();
    expect(none.ground.field(2, 2)).toBeNull();
    expect(none.asked).toEqual([]);
  });
});
