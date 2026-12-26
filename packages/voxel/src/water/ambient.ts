/**
 * Where a fluid sounds besides its falls (flow.ts `fallPointsIn`): its
 * surfaces in a box of cells, each a flowing surface (faster than
 * {@link AMBIENT_FLOWING_MS}, by the flow function) or a shore (a still
 * surface cell beside ground: a bank at its row, or a beach whose ground
 * lies just under the open cell beside it). A still surface away from its
 * shore is quiet. Read a column every `stride` cells, on columns aligned to
 * the stride, so a box moved by whole strides reads the same columns.
 * What the runtime's ambient water sound pools and places
 * (runtime `fluid-ambience.ts`).
 */
import { VOXEL_SIZE_M } from '../coords';
import { LIQUID_CLOSED, LIQUID_GROUND, LIQUID_OPEN } from '../liquid-kind';
import { SHAPE_FULL } from '../record';
import type { CellBox } from '../stroke';
import { liquidFlowAt, liquidRuns, liquidTopOf, type FlowCells, type FlowField } from './flow';

/** Metres a second over which a surface sounds as flowing (a slow drift is still water). */
export const AMBIENT_FLOWING_MS = 0.3;

/** A surface point that sounds: where (metres, on the surface), how, its liquid, and its flow's speed (m/s). */
export interface SurfaceSoundPoint {
  readonly at: readonly [number, number, number];
  readonly kind: 'flowing' | 'shore';
  readonly material: number;
  readonly speed: number;
}

const SIDES: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

const isGround = (k: number): boolean => k === LIQUID_GROUND || k === LIQUID_CLOSED;

/** The sounding surfaces of the cells of `box` (inclusive), a column every `stride` cells. */
export function surfaceSoundsIn(c: FlowCells, f: FlowField | null, box: CellBox, stride = 1): SurfaceSoundPoint[] {
  const m = VOXEL_SIZE_M;
  const out: SurfaceSoundPoint[] = [];
  const first = (v: number): number => Math.ceil(v / stride) * stride;
  const runs = liquidRuns(c, box);
  for (let y = box.minY; y <= box.maxY; y++) for (let x = first(box.minX); x <= box.maxX; x += stride) for (const [from, to] of runs(x, y)) for (let z = first(from); z <= to; z += stride) {
    const top = liquidTopOf(c, x, y, z);
    if (top === null) continue;
    const surface = (top / SHAPE_FULL) * m;
    const material = c.material(x, y, z);
    // Read just under the surface, at the cell's middle.
    const a = liquidFlowAt(c, f, (x + 0.5) * m, surface - 0.01, (z + 0.5) * m);
    const speed = a === null ? 0 : Math.hypot(a.flow[0], a.flow[2]);
    const at = [(x + 0.5) * m, surface, (z + 0.5) * m] as const;
    if (speed >= AMBIENT_FLOWING_MS) {
      out.push({ at, kind: 'flowing', material, speed });
      continue;
    }
    for (const [dx, dz] of SIDES) {
      const k = c.kind(x + dx, y, z + dz);
      if (isGround(k) || (k === LIQUID_OPEN && isGround(c.kind(x + dx, y - 1, z + dz)))) {
        out.push({ at, kind: 'shore', material, speed });
        break;
      }
    }
  }
  return out;
}
