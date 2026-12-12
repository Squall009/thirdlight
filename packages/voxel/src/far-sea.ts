/**
 * The sea past the world's region files: what far water draws where no far
 * node is, from the world's sea (its level and fluid) and its sea mask
 * (far-liquid.ts) alone, reading no region file and storing nothing.
 *
 * - **Gaps.** Inside the mask's box, the region columns no region file of
 *   the world grid covers have no far nodes, so no liquid channel; their sea
 *   columns (the mask's bits, which the flood marks over open air there) are
 *   merged into rectangles of 2 m columns.
 * - **Beyond the box** the page draws four flat quads out to the far draws'
 *   reach (three-adapter `voxel-far-sea.ts`): the box is all it needs.
 *
 * Drawn only: no cell is composed past the mask's box, so swimmers and
 * `ctx.water` find no sea there (a game bounds play with the barrier role).
 */
import { SEA_MASK_COLUMN_M, seaMaskAt, type SeaMask } from './far-liquid';
import { chunksPerRegionSide, VOXEL_SIZE_M, type ChunkGrid, type RegionFootprint } from './coords';
import { parseRegionFileName, type RegionLayout } from './region-file';
import type { SeaSpec } from './sea';

/** A world's sea as its far draws need it: the sea's spec and mask, and which region columns hold the world grid's files. */
export interface FarSeaSource {
  readonly spec: SeaSpec;
  readonly mask: SeaMask;
  /** Region columns (`rx,rz`) holding a region file of the world grid. */
  readonly regions: ReadonlySet<string>;
  /** Cells a region column spans a side. */
  readonly regionCells: number;
}

/** What the page draws of the sea past the far nodes: its fluid and level, the mask's box, and the box's gap rectangles. */
export interface FarSeaWire {
  readonly material: number;
  /** The sea level (metres). */
  readonly levelM: number;
  /** The mask's box in 2 m columns: first x and z, width and depth. */
  readonly box: readonly [number, number, number, number];
  /** Sea columns of uncovered region columns as rectangles: x0, z0, x1, z1 (2 m columns from the box's corner, ends past the last). */
  readonly gaps: Uint16Array;
}

/** A world's {@link FarSeaSource} from its region files' names (the world grid's), its sea and its mask. */
export function farSeaSource(grid: ChunkGrid, layout: RegionLayout, footprint: RegionFootprint, names: Iterable<string>, spec: SeaSpec, mask: SeaMask): FarSeaSource {
  const regions = new Set<string>();
  for (const name of names) {
    const at = parseRegionFileName(layout, name);
    if (at !== null) regions.add(`${at.rx},${at.rz}`);
  }
  return { spec, mask, regions, regionCells: chunksPerRegionSide(grid, footprint) * grid.edge };
}

/** Cells a sea mask column spans a side. */
const COLUMN_CELLS = SEA_MASK_COLUMN_M / VOXEL_SIZE_M;

/** The sea as the page draws it past the far nodes ({@link FarSeaWire}). */
export function farSeaWire(s: FarSeaSource): FarSeaWire {
  const m = s.mask;
  const per = s.regionCells / COLUMN_CELLS;
  const rects: number[] = [];
  const rx0 = Math.floor(m.x0 / per);
  const rz0 = Math.floor(m.z0 / per);
  const rx1 = Math.floor((m.x0 + m.width - 1) / per);
  const rz1 = Math.floor((m.z0 + m.depth - 1) / per);
  for (let rz = rz0; rz <= rz1; rz++) {
    for (let rx = rx0; rx <= rx1; rx++) {
      if (s.regions.has(`${rx},${rz}`)) continue;
      // The region column's mask columns inside the box, merged: runs along x, then equal runs down z.
      const x0 = Math.max(m.x0, rx * per);
      const x1 = Math.min(m.x0 + m.width, (rx + 1) * per);
      const z0 = Math.max(m.z0, rz * per);
      const z1 = Math.min(m.z0 + m.depth, (rz + 1) * per);
      let open = new Map<string, number>();
      for (let z = z0; z < z1; z++) {
        const next = new Map<string, number>();
        let x = x0;
        while (x < x1) {
          if (!seaMaskAt(m, x, z)) {
            x++;
            continue;
          }
          let e = x + 1;
          while (e < x1 && seaMaskAt(m, e, z)) e++;
          const key = `${x},${e}`;
          const at = open.get(key);
          if (at !== undefined) {
            rects[at + 3] = z + 1 - m.z0;
            next.set(key, at);
          } else {
            next.set(key, rects.length);
            rects.push(x - m.x0, z - m.z0, e - m.x0, z + 1 - m.z0);
          }
          x = e;
        }
        open = next;
      }
    }
  }
  return { material: s.spec.material, levelM: s.spec.level, box: [m.x0, m.z0, m.width, m.depth], gaps: Uint16Array.from(rects) };
}
