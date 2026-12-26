/**
 * What the sweeps round the camera read every simulation step (the falls that throw mist or sound, the surfaces that
 * sound): only the chunks that may hold liquid, and of those the same cells in the same order as a reading of all.
 */
import { mulberry32 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import { chunkGrid, createWorldStore, fallPointsIn, flowCellsOf, residentFlowCells, SHAPE_FULL, surfaceSoundsIn, valueOf, voxel, VOXEL_ROLE, VoxelOverlay, type CellBox, type ResidentCells, type VoxelRecord } from '../index';

const grid = chunkGrid(16);
const ROCK = voxel(1, VOXEL_ROLE.terrain, SHAPE_FULL, 0);
const AIR = voxel();
const water = (fill: number): VoxelRecord => voxel(5, VOXEL_ROLE.liquid, fill, 0);

/** Rock to row 0, a few pools on pillars of it, banked on two sides, some over a border of chunks; chunk (2, 0, −1) is not there yet. */
function pools(): { readonly world: VoxelOverlay; readonly cells: ResidentCells; readonly read: string[] } {
  const store = createWorldStore(grid);
  store.applyStroke({ kind: 'box', min: [-64, -4, -64], max: [63, 0, 63], voxel: ROCK });
  const next = mulberry32(7);
  const at = (span: number): number => Math.floor(next() * span);
  for (let i = 0; i < 14; i += 1) {
    const [x, z, w, d, y] = [at(112) - 56, at(112) - 56, 1 + at(6), 1 + at(6), 3 + at(6)];
    store.applyStroke({ kind: 'box', min: [x - 1, 1, z - 1], max: [x + w, y, z + d], voxel: ROCK });
    store.applyStroke({ kind: 'box', min: [x, y, z], max: [x + w, y, z + d], voxel: water(1 + at(SHAPE_FULL)) });
  }
  const world = new VoxelOverlay(store);
  const read: string[] = [];
  const cells: ResidentCells = {
    grid,
    isResident: (cx, cy, cz) => !(cx === 2 && cy === 0 && cz === -1),
    voxelAt: (x, y, z, out) => world.voxelAt(x, y, z, out),
    overlay: {
      chunkMayHold: (cx, cy, cz, test) => world.chunkMayHold(cx, cy, cz, test),
      chunkReader: (cx, cy, cz, of) => {
        read.push(`${cx},${cy},${cz}`);
        return world.chunkReader(cx, cy, cz, of);
      },
    },
  };
  return { world, cells, read };
}

const row = (y: number): CellBox => ({ minX: -61, maxX: 58, minY: y, maxY: y, minZ: -59, maxZ: 60 });

describe('a sweep for falls and sounding surfaces', () => {
  it('finds what reading every cell finds, in the same order: over borders of chunks, after edits, beside chunks not there yet', () => {
    const { world, cells } = pools();
    // Poured where its chunk held none; and one pool gone.
    world.applyStroke({ kind: 'box', min: [-40, 12, 40], max: [-30, 12, 44], voxel: water(SHAPE_FULL) });
    world.applyStroke({ kind: 'box', min: [0, 1, 0], max: [15, 15, 15], voxel: AIR });
    const v = voxel();
    const all = flowCellsOf((x, y, z) => (cells.isResident(x >> grid.shift, y >> grid.shift, z >> grid.shift) ? valueOf(world.voxelAt(x, y, z, v)) : 0));
    let falls = 0;
    let surfaces = 0;
    for (const box of [...Array.from({ length: 14 }, (_, y) => row(y)), { ...row(0), maxY: 20 }]) {
      const found = fallPointsIn(residentFlowCells(cells), null, box);
      expect(found).toEqual(fallPointsIn(all, null, box));
      falls += found.length;
      for (const stride of [1, 2, 3]) {
        const heard = surfaceSoundsIn(residentFlowCells(cells), null, box, stride);
        expect(heard).toEqual(surfaceSoundsIn(all, null, box, stride));
        surfaces += heard.length;
      }
    }
    expect(falls).toBeGreaterThan(40);
    expect(surfaces).toBeGreaterThan(200);
  });

  it('reads no chunk that holds no liquid', () => {
    const { world, cells, read } = pools();
    const sweep = (): string[] => {
      read.length = 0;
      fallPointsIn(residentFlowCells(cells), null, row(20));
      surfaceSoundsIn(residentFlowCells(cells), null, row(20), 2);
      return [...new Set(read)];
    };
    // No pool is above row 8: the layer of chunks above holds none.
    expect(sweep()).toEqual([]);
    world.setVoxel(20, 20, 20, water(4));
    expect(sweep()).toContain('1,1,1');
    world.setVoxel(20, 20, 20, AIR);
    expect(sweep()).toEqual([]);
  });
});
