/**
 * The flow over a box's liquid surfaces as arrows, for an editor to draw
 * (the world mode's Flow rail): a column every `stride` cells, on columns
 * aligned to the stride, the highest liquid surface in it read by the flow
 * function's point form (`liquidFlowAt`, the answer `ctx.water` and the
 * drawn vertices give), kept where it moves. Nothing is stored: the arrows
 * are read from the cells and the flow records each time.
 */
import { VOXEL_SIZE_M } from '../coords';
import { SHAPE_FULL } from '../record';
import type { CellBox } from '../stroke';
import { liquidFlowAt, liquidTopOf, type FlowCells, type FlowField } from './flow';

/** Metres a second under which a surface draws no arrow: still water (a settling surface's last creep included). */
export const FLOW_ARROW_STILL_MS = 0.02;

/**
 * The arrows of `box` (inclusive cells): six numbers an arrow, the surface point (metres, x y z) and its flow (m/s,
 * x y z), columns in x then z order.
 */
export function flowArrowsIn(c: FlowCells, f: FlowField | null, box: CellBox, stride = 4): number[] {
  const m = VOXEL_SIZE_M;
  const out: number[] = [];
  const first = (v: number): number => Math.ceil(v / stride) * stride;
  for (let x = first(box.minX); x <= box.maxX; x += stride) {
    for (let z = first(box.minZ); z <= box.maxZ; z += stride) {
      for (let y = box.maxY; y >= box.minY; y--) {
        const top = liquidTopOf(c, x, y, z);
        if (top === null) continue;
        const surface = (top / SHAPE_FULL) * m;
        // Read just under the surface at the column's middle, as the ambient sounds and the queries do.
        const a = liquidFlowAt(c, f, (x + 0.5) * m, surface - 0.01, (z + 0.5) * m);
        if (a !== null && Math.hypot(a.flow[0], a.flow[1], a.flow[2]) >= FLOW_ARROW_STILL_MS) out.push((x + 0.5) * m, surface, (z + 0.5) * m, a.flow[0], a.flow[1], a.flow[2]);
        break;
      }
    }
  }
  return out;
}
