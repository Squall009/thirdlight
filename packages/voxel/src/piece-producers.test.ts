/**
 * Who places a level-0 chunk's kit pieces: a whole-chunk derive, a derive of
 * its sections (8 or 16 cells a side, cut from the chunk's neighbourhood, as
 * the streamer's section jobs and edits do), or a section read cell by cell
 * from the store. A planter wall crosses the chunks' border and a material
 * joint (stone to rubble, as at a brick and rubble wall's joint), with its
 * corners at section borders: every producer places the same pieces, cell
 * for cell (piece, yaw, place, flags, variant, dressing).
 */
import { describe, expect, it } from 'vitest';
import { buildApron } from './apron';
import { jobRadius } from './assembly';
import { WORLD_RULES } from './rule-registry';
import { chunkGrid, sectionGrid } from './coords';
import { deriveSectionFromStore, deriveSectionsWithApron, deriveWithApron, sectionLocalOrigin } from './derive-assembly';
import { INSTANCE_BYTES, type InstanceList } from './derived-mesh';
import { joinSectionsForDraw } from './chunk-join';
import { createWorldStore, type PaletteStore } from './palette-store';
import { worldPieceTable } from './world-streamer';
import type { PieceKitSource } from './piece-table';
import { VOXEL_ROLE } from './record';
import { shaderGridSide } from './derived-shader';

const grid = chunkGrid(32);
const R = jobRadius(WORLD_RULES);
const STONE = 3;
const RUBBLE = 4;
const KITS: PieceKitSource[] = [
  { voxelKitId: 'stone', materials: [STONE], slots: { 'edge-out-top': { meshes: [{ weight: 1 }, { weight: 1 }] }, 'edge-out-vertical': { meshes: [{ weight: 1 }] } } },
  { voxelKitId: 'rubble', materials: [RUBBLE], slots: { 'edge-out-top': { meshes: [{ weight: 1 }] }, 'edge-out-vertical': { meshes: [{ weight: 1 }] } } },
];

/** Ground over chunks 0 and 1 (x), a planter 3 cells high: a front run along x from 24 to 40 (stone, rubble from 34) and a side run along z at x 24 from 8 to 16. */
function world(): PaletteStore {
  const s = createWorldStore(grid);
  for (let x = 0; x < 64; x++) for (let z = 0; z < 32; z++) for (let y = 0; y < 4; y++) s.setVoxel(x, y, z, { material: 1, role: VOXEL_ROLE.terrain, shape: 15, wetness: 0 });
  for (let y = 4; y < 7; y++) {
    for (let x = 24; x < 40; x++) s.setVoxel(x, y, 16, { material: x < 34 ? STONE : RUBBLE, role: VOXEL_ROLE.wall, shape: 15, wetness: 0 });
    for (let z = 8; z < 16; z++) s.setVoxel(24, y, z, { material: STONE, role: VOXEL_ROLE.wall, shape: 15, wetness: 0 });
  }
  return s;
}

/** A chunk's instances as a sorted list of their 12 bytes (local cell, yaw/place/flags, piece, variant, dressing). */
function instancesOf(list: InstanceList): string[] {
  const out: string[] = [];
  for (let k = 0; k < list.count; k++) out.push(Array.from(list.data.subarray(k * INSTANCE_BYTES, (k + 1) * INSTANCE_BYTES)).join(','));
  return out.sort();
}

describe('the producers of level-0 kit pieces', () => {
  it('a whole-chunk derive, its sections cut from the chunk, and sections read from the store place the same pieces', () => {
    const s = world();
    const table = worldPieceTable(KITS, 7);
    const cells = new Uint16Array(shaderGridSide(grid.edge) ** 3);
    for (const cx of [0, 1]) {
      const apron = buildApron(s, cx, 0, 0, R);
      const exp = (out: Parameters<PaletteStore['exportChunk']>[3]): boolean => s.exportChunk(cx, 0, 0, out);
      const whole = deriveWithApron(grid, WORLD_RULES, apron, exp, undefined, 0, { table, chunk: [cx, 0, 0] });
      const want = instancesOf(whole.instances);
      expect(want.length, `chunk ${cx} is dressed`).toBeGreaterThan(10);
      for (const edge of [8, 16] as const) {
        const n = (grid.edge / edge) ** 3;
        const ids = Array.from({ length: n }, (_, i) => i);
        const parts = deriveSectionsWithApron(grid, WORLD_RULES, apron, exp, edge, ids, 0, { table, chunk: [cx, 0, 0] });
        const joined = joinSectionsForDraw(grid.edge, edge, parts.map((p) => p.assembly), cells);
        expect(instancesOf(joined.instances), `chunk ${cx}, sections of ${edge} cut from the chunk`).toEqual(want);
        // Each section read cell by cell from the store (no payload, no apron): its own pieces, the same.
        const sections = sectionGrid(edge);
        const own = ids.map((id) => {
          const [lx, ly, lz] = sectionLocalOrigin(grid.edge, edge, id);
          return deriveSectionFromStore(s, sections, (cx * grid.edge + lx) / edge, ly / edge, lz / edge, WORLD_RULES, table);
        });
        expect(instancesOf(joinSectionsForDraw(grid.edge, edge, own, cells).instances), `chunk ${cx}, sections of ${edge} from the store`).toEqual(want);
      }
    }
  });
});
