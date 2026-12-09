/**
 * How a coarse cell of a body drawn only far (the role traits table's `far`
 * kind: an object's stamped cells) is drawn. The mips carry such a cell's
 * mean coverage of the cells under it (voxel-mips.ts); every reader that
 * draws or stands on a coarse level reads it through here, so the far bricks,
 * the far floor and the derive of a level that draws prop cells agree.
 */
import { fillLevel, recordValue, SHAPE_EMPTY, SHAPE_FULL, valueMaterial, valueRole, valueShape, valueWetness } from './record';
import { roleLookup } from './role-traits';

/**
 * The far hold share: the coverage (shape) from which a coarse cell of a body drawn only far is drawn, whole.
 * The one value that keeps the drawn volume nearest the covered volume over the test crowns (a shell, a ball and
 * three stamped trees) at 2 m and 4 m cells (tools/voxel-bench `far-keep-share.test.ts`).
 */
export const MIP_FAR_HOLD_SHAPE = 4;

/** Per role: 1 for a body drawn only far (the `far` kind), whose coarse cells carry a coverage. */
const FAR_KIND = roleLookup((t) => t.mip === 'far');

/**
 * The fill a coarse cell (a mip level's) is drawn with: a body drawn only far whole where its coverage reaches
 * {@link MIP_FAR_HOLD_SHAPE}, else not at all; any other role its own fill ({@link fillLevel}). What the far bricks,
 * the far floor and the derive of a level that draws prop cells read, so all draw the same.
 */
export function farDrawnFill(role: number, shape: number): number {
  if (FAR_KIND[role] !== 1) return fillLevel(role, shape);
  return shape >= MIP_FAR_HOLD_SHAPE ? SHAPE_FULL : SHAPE_EMPTY;
}

/** A coarse cell's value as it is drawn ({@link farDrawnFill}): a body drawn only far whole or air, any other as it is. */
export function farDrawnValue(v: number): number {
  const role = valueRole(v);
  if (FAR_KIND[role] !== 1 || v === 0) return v;
  return valueShape(v) >= MIP_FAR_HOLD_SHAPE ? recordValue(valueMaterial(v), role, SHAPE_FULL, valueWetness(v)) : 0;
}
