/**
 * What a chunk's joined draw says of the materials it is drawn in: which they are, and where in the chunk their
 * surfaces lie, so that the page can tell how near one is without reading the grid.
 */
import { describe, expect, it } from 'vitest';
import { buildApron } from './apron';
import { jobRadius } from './assembly';
import { joinSectionsForDraw, type JoinedDraw } from './chunk-join';
import { chunkGrid } from './coords';
import { deriveSectionsWithApron } from './derive-assembly';
import { openRows, shaderGridEntries, shaderGridSide } from './derived-shader';
import { nearLightGridKey } from './near-light';
import { createWorldStore, type PaletteStore } from './palette-store';
import { DERIVED_PART, SHAPE_FULL, VOXEL_ROLE } from './record';
import { WORLD_RULES } from './rule-registry';

const grid = chunkGrid(32);
const EARTH = 1;
const BRICK = 3;
const STONE = 4;

function drawn(s: PaletteStore, edge: 8 | 16 | 32, asked?: number): JoinedDraw {
  const ids = Array.from({ length: (grid.edge / edge) ** 3 }, (_, i) => i);
  const parts = deriveSectionsWithApron(grid, WORLD_RULES, buildApron(s, 0, 0, 0, jobRadius(WORLD_RULES)), (out) => s.exportChunk(0, 0, 0, out), edge, ids, 0, { table: null, chunk: [0, 0, 0] });
  return joinSectionsForDraw(grid.edge, edge, parts.map((p) => p.assembly), new Uint16Array(shaderGridSide(grid.edge) ** 3), undefined, asked);
}

/** Earth over the whole chunk's floor, a brick in the middle of one eighth and a row of stone through two. */
function world(): PaletteStore {
  const s = createWorldStore(grid);
  const set = (x: number, y: number, z: number, material: number, role: number): void => s.setVoxel(x, y, z, { material, role, shape: SHAPE_FULL, wetness: 0 });
  for (let x = 0; x < 32; x++) for (let z = 0; z < 32; z++) for (let y = 0; y < 4; y++) set(x, y, z, EARTH, VOXEL_ROLE.terrain);
  set(24, 8, 6, BRICK, VOXEL_ROLE.wall);
  for (let z = 4; z < 28; z++) set(6, 24, z, STONE, VOXEL_ROLE.wall);
  return s;
}

describe('the materials a joined chunk is drawn in', () => {
  it('come with where the surfaces of each lie, whatever sections it was derived in', () => {
    const s = world();
    for (const edge of [32, 16, 8] as const) {
      const d = drawn(s, edge);
      expect([...d.materials!], `sections of ${edge}`).toEqual([EARTH, BRICK, STONE]);
      expect([...d.boxes!], `sections of ${edge}`).toEqual([
        // The top of the earth, and its sides where no chunk lies beside this one: a box an eighth of the floor.
        ...[0, 0, 0, 0, 0, 16, 4, 16], ...[0, 0, 0, 0, 16, 16, 4, 32], ...[0, 0, 16, 0, 0, 32, 4, 16], ...[0, 0, 16, 0, 16, 32, 4, 32],
        ...[1, 0, 24, 8, 6, 25, 9, 7],
        ...[2, 0, 6, 24, 4, 7, 25, 16], ...[2, 0, 6, 24, 16, 7, 25, 28],
      ]);
    }
  });

  it('come with none where all of it is one, and with nothing where its grid was not asked for', () => {
    const full = createWorldStore(grid);
    for (let x = -1; x < 33; x++) for (let y = -1; y < 33; y++) for (let z = -1; z < 33; z++) full.setVoxel(x, y, z, { material: EARTH, role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: 0 });
    const deep = drawn(full, 16);
    expect([deep.solid > 0, [...deep.materials!], deep.boxes!.length]).toEqual([true, [EARTH], 0]);
    const mesh = drawn(world(), 16, DERIVED_PART.mesh);
    expect([mesh.materials!.length, mesh.boxes, mesh.solidKey]).toEqual([0, undefined, undefined]);
  });

  it('come with what a baked near light knows the chunk by, from the same look at its cells', () => {
    const s = world();
    const whole = drawn(s, 32);
    const parts = deriveSectionsWithApron(grid, WORLD_RULES, buildApron(s, 0, 0, 0, jobRadius(WORLD_RULES)), (out) => s.exportChunk(0, 0, 0, out), 32, [0], 0, { table: null, chunk: [0, 0, 0] });
    const cells = new Uint16Array(shaderGridSide(32) ** 3);
    shaderGridEntries(parts[0]!.assembly!.shader, cells);
    expect(whole.solidKey).toBe(nearLightGridKey(openRows(cells, 32)));
    expect(drawn(s, 8).solidKey).toBe(whole.solidKey);
  });
});
