/**
 * The far field seen from a map's eye: the same selection by on-screen error, from a camera kilometres over a made
 * far index instead of from the point on the ground the view orbits, picks fewer and coarser nodes for the same
 * threshold, and still covers the whole world once.
 */
import { describe, expect, it } from 'vitest';
import { chunkGrid } from './coords';
import { FarEye } from './far-eye';
import { FarNodeIndex, type FarSelected } from './far-tree';
import { mipNodeKey } from './voxel-mips';

const grid = chunkGrid(32);
const PPR = 720 / (2 * Math.tan(Math.PI / 6));
/** Chunks a side of the made world: 256 (4 km at 0.5 m cells, 32-cell chunks). */
const SIDE = 256;

/** Every node of levels 2 … 6 over chunks [0, SIDE) on x and z, one node row high. */
function flatIndex(): FarNodeIndex {
  const idx = new FarNodeIndex(grid, 2, 6);
  for (let l = 2; l <= 6; l++) {
    const n = SIDE >> l;
    for (let x = 0; x < n; x++) for (let z = 0; z < n; z++) idx.add({ level: l, nx: x, ny: 0, nz: z }, 1000 << (l - 2));
  }
  return idx;
}

/** The selection a far eye makes from (x, y, z) cells. */
function selectFrom(idx: FarNodeIndex, x: number, y: number, z: number): FarSelected {
  const eye = new FarEye();
  eye.move([{ at: [x, y, z], near: null }]);
  eye.take();
  eye.start(idx, { pixelsPerRadian: PPR, errorPixels: 2, budgetBytes: 1e12, near: null });
  for (;;) {
    const r = eye.running!.steps.next();
    if (r.done === true) return r.value;
  }
}

describe('the far field from a map eye', () => {
  it('picks fewer and coarser nodes from 6 km up than from the ground for the same error, covering the world once', () => {
    const idx = flatIndex();
    const mid = (SIDE * grid.edge) / 2;
    const ground = selectFrom(idx, mid, 20, mid);
    // The map's eye: over the middle, 6 km up (12,000 cells), as the map's pose puts the camera.
    const map = selectFrom(idx, mid, 12_000, mid + 7_000);
    const levels = (s: FarSelected): number[] => s.drawn.map((d) => d.node.level);
    const mean = (a: number[]): number => a.reduce((x, y) => x + y, 0) / a.length;
    expect(map.drawn.length).toBeLessThan(ground.drawn.length);
    expect(mean(levels(map))).toBeGreaterThan(mean(levels(ground)));
    expect(Math.min(...levels(map))).toBeGreaterThan(Math.min(...levels(ground)));
    expect(map.bytes).toBeLessThan(ground.bytes);
    // Both cover every level-2 node exactly once (a drawn node or one ancestor of it).
    for (const s of [ground, map]) {
      const drawn = new Set(s.drawn.map((d) => mipNodeKey(d.node)));
      for (const n of idx.nodes(2)) {
        let covers = 0;
        for (let l = 2; l <= 6; l++) if (drawn.has(mipNodeKey({ level: l, nx: n.nx >> (l - 2), ny: 0, nz: n.nz >> (l - 2) }))) covers++;
        expect(covers).toBe(1);
      }
    }
    // Recorded: how many nodes at each level from each eye.
    const byLevel = (s: FarSelected): Record<number, number> => s.drawn.reduce<Record<number, number>>((m, d) => ((m[d.node.level] = (m[d.node.level] ?? 0) + 1), m), {});
    console.log(`far nodes by level — from the ground: ${JSON.stringify(byLevel(ground))}; from the map's eye: ${JSON.stringify(byLevel(map))}`);
  });
});
