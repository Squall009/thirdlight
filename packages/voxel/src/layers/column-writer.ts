/**
 * The 2D-to-3D column writer: what a 2D layer does to one cell column of
 * the composite under it. It acts on the column's top surface alone (the
 * highest body cell, as the surface fields find it): under an overhang the
 * top surface is the overhang, and the ground below it is never reached.
 *
 * Heights are absolute, in height steps (a cell's `SHAPE_FULL` fill steps):
 * a column's height is its top row times the steps a cell plus the top
 * cell's fill.
 *
 * - **Lowering** clears cells from the old top down to the new height and
 *   touches nothing under it: a target inside a cave leaves the cave's floor
 *   as the column's top. The cell the new height cuts keeps the fill under
 *   it (never more than it had).
 * - **Raising** fills air, liquid and gas cells only, from the top up to the
 *   new height, with the top cell's material, role and wetness, and stops
 *   under any other cell. The top cell itself fills up first.
 *
 * A cut cell's fill comes from `fillShapeAt`, as a heightmap's ground does.
 * A role whose shape is not a fill (a block's integrity) is whole or gone:
 * whole where at least half the cell is under the height.
 */
import { fillLevel, recordValue, SHAPE_FULL, valueMaterial, valueRole, valueShape, valueWetness, VOXEL_ROLE } from '../record';
import { isFillRole, isMediumRole } from '../role-traits';
import { SURFACE_NO_ROW, surfaceTopDown } from '../surface-fields';
import { fillShapeAt } from '../water/level-fill';
import { LAYER_HEIGHT_STEPS } from './layer-format';

/**
 * A box of cells a fold works on (index `(x · sz + z) · sy + y`, as the
 * surface fields' boxes): a chunk column and the ring its layers read, over
 * the rows the fold covers.
 */
export interface FoldBox {
  /** The box's lowest cell, in world grid cells. */
  readonly ox: number;
  readonly oy: number;
  readonly oz: number;
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
  /** Record values. */
  readonly values: Uint32Array;
}

/** A box of air (or of `fill`) at a place. */
export function foldBox(ox: number, oy: number, oz: number, sx: number, sy: number, sz: number): FoldBox {
  return { ox, oy, oz, sx, sy, sz, values: new Uint32Array(sx * sy * sz) };
}

/** The box row of a column's top surface (box column `c` = x · sz + z), or {@link SURFACE_NO_ROW}. */
export function columnTop(box: FoldBox, c: number): number {
  const base = c * box.sy;
  return surfaceTopDown((y) => box.values[base + y]!, 0, box.sy - 1);
}

/** A column's height in height steps (null: no top surface), its top cell at box row `t`. */
export function columnHeight(box: FoldBox, c: number, t: number): number {
  const v = box.values[c * box.sy + t]!;
  return (box.oy + t) * LAYER_HEIGHT_STEPS + fillLevel(valueRole(v), valueShape(v));
}

/** The shape a cell of `role` at world row `row` takes under a height of `h` steps (0: none of it). */
function shapeUnder(role: number, h: number, row: number): number {
  const share = fillShapeAt(h / LAYER_HEIGHT_STEPS, row);
  if (isFillRole(role)) return share;
  return share * 2 >= SHAPE_FULL ? SHAPE_FULL : 0;
}

/**
 * Moves column `c`'s top surface to `h` height steps ({@link columnHeight}
 * gives where it is); rows the box does not hold are left alone. Returns the
 * cells it changed.
 */
export function moveColumnTop(box: FoldBox, c: number, h: number): number {
  const t = columnTop(box, c);
  if (t === SURFACE_NO_ROW) return 0;
  const now = columnHeight(box, c, t);
  if (h === now) return 0;
  const base = c * box.sy;
  const vs = box.values;
  let changed = 0;
  const top = vs[base + t]!;
  const material = valueMaterial(top);
  const role = valueRole(top);
  const wetness = valueWetness(top);
  if (h < now) {
    // From the old top down to the cell the new height cuts; nothing under it.
    const cut = Math.floor(h / LAYER_HEIGHT_STEPS) - box.oy;
    for (let y = t; y > cut && y >= 0; y--) {
      if (vs[base + y] !== 0) {
        vs[base + y] = 0;
        changed++;
      }
    }
    if (cut >= 0 && cut <= t) {
      const v = vs[base + cut]!;
      const r = valueRole(v);
      if (v !== 0 && !isMediumRole(r)) {
        const s = Math.min(shapeUnder(r, h, box.oy + cut), fillLevel(r, valueShape(v)));
        const next = s === 0 ? 0 : isFillRole(r) ? recordValue(valueMaterial(v), r, s, valueWetness(v)) : v;
        if (next !== v) {
          vs[base + cut] = next;
          changed++;
        }
      }
    }
    return changed;
  }
  // Raising: the top cell fills up, then the open cells above it, stopping under anything else.
  for (let y = t; y < box.sy; y++) {
    const row = box.oy + y;
    if (row * LAYER_HEIGHT_STEPS >= h) break;
    const v = vs[base + y]!;
    if (y > t && v !== 0 && !isMediumRole(valueRole(v))) break;
    const s = shapeUnder(role, h, row);
    const had = y === t ? fillLevel(role, valueShape(v)) : 0;
    if (s <= had) continue;
    vs[base + y] = recordValue(material, role, s, wetness);
    changed++;
  }
  return changed;
}

/**
 * Paints column `c`: the top surface's fill-role cells down to `depthCells`
 * rows take `material` (each keeps its role, shape and wetness). Returns the
 * cells it changed.
 */
export function paintColumnTop(box: FoldBox, c: number, material: number, depthCells: number): number {
  const t = columnTop(box, c);
  if (t === SURFACE_NO_ROW) return 0;
  const base = c * box.sy;
  let changed = 0;
  for (let y = t; y > t - depthCells && y >= 0; y--) {
    const v = box.values[base + y]!;
    if (v === 0 || !isFillRole(valueRole(v)) || valueMaterial(v) === material) continue;
    box.values[base + y] = recordValue(material, valueRole(v), valueShape(v), valueWetness(v));
    changed++;
  }
  return changed;
}

/**
 * A heightmap's ground in column `c`: every cell from world row `bottom` up
 * takes `material` as terrain filled to its share under `level` (cells; a
 * surface cell is a part of a cell, as an import writes it), air above it.
 * Rows under `bottom` are left alone. Returns the cells it changed.
 */
export function groundColumn(box: FoldBox, c: number, level: number, bottom: number, material: number): number {
  const base = c * box.sy;
  let changed = 0;
  for (let y = Math.max(0, bottom - box.oy); y < box.sy; y++) {
    const shape = fillShapeAt(level, box.oy + y);
    const v = shape === 0 ? 0 : recordValue(material, VOXEL_ROLE.terrain, shape, 0);
    if (box.values[base + y] === v) continue;
    box.values[base + y] = v;
    changed++;
  }
  return changed;
}
