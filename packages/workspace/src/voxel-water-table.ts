/**
 * The water table's preview in the editor: a stroke made with the preview on
 * (the stroke command's `waterTable`) fills the ground it opened below the
 * world's water table with the table's liquid, in the stroke's own undo step,
 * as the run-time settle seeps such a cell full from the table (the cell
 * full below the table's row, its own row filled to the level). A stroke
 * made with the preview off leaves what it opened dry, so an author digs dry
 * basins under the table; cells the world already had open are never filled.
 *
 * Backend only.
 */
import { fillShapeAt, liquidValue, MATERIAL_ID_MAX, valueOf, valueRole, isMediumRole, VOXEL_SIZE_M, type CellBox, type CellWrites, type VoxelRecord } from '@thirdlight/voxel';
import type { FogWrites } from './voxel-fog';
import { StepWrites, type WaterWorld } from './voxel-water';

/** A world's water table (metres, a voxel id). */
export interface WaterTableSpec {
  readonly level: number;
  readonly material: number;
}

const R: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };

const isGround = (v: number): boolean => (v & MATERIAL_ID_MAX) !== 0 && !isMediumRole(valueRole(v));

/** The ground cells of `boxes` (world cells) under the table's level, before a stroke (x, y, z each). */
export function tableGround(w: WaterWorld, boxes: readonly CellBox[], table: WaterTableSpec): number[] {
  const level = table.level / VOXEL_SIZE_M;
  const out: number[] = [];
  const seen = new Set<string>();
  for (const b of boxes) {
    const top = Math.min(b.maxY, Math.ceil(level) - 1);
    for (let x = b.minX; x <= b.maxX; x++) for (let z = b.minZ; z <= b.maxZ; z++) for (let y = b.minY; y <= top; y++) {
      if (fillShapeAt(level, y) === 0 || !isGround(valueOf(w.world.store.voxelAt(x, y, z, R)))) continue;
      const k = `${x},${y},${z}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(x, y, z);
    }
  }
  return out;
}

/** After the stroke: each of `ground`'s cells it left as air filled with the table's liquid. Null: none. */
export function fillTableDug(w: WaterWorld, ground: readonly number[], table: WaterTableSpec): FogWrites | null {
  const t0 = performance.now();
  const level = table.level / VOXEL_SIZE_M;
  const cells: number[] = [];
  const values: number[] = [];
  for (let i = 0; i < ground.length; i += 3) {
    const [x, y, z] = [ground[i]!, ground[i + 1]!, ground[i + 2]!];
    if (valueOf(w.world.store.voxelAt(x, y, z, R)) !== 0) continue;
    cells.push(x, y, z);
    values.push(liquidValue(table.material, fillShapeAt(level, y)));
  }
  if (cells.length === 0) return null;
  const writes: CellWrites = { cells: Int32Array.from(cells), values: Uint32Array.from(values) };
  const out = new StepWrites();
  out.write(w, writes);
  if (out.cells === 0) return null;
  return { record: out.record, cells: out.cells, parts: out.parts, materialSwaps: [...out.swaps].sort((a, b) => a - b), box: out.box, chunks: [...out.chunks.values()], ms: performance.now() - t0 };
}
