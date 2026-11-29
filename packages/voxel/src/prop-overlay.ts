/**
 * The prop overlay's values and how they compose with the cells under them.
 *
 * A stamped object's cells (a rock, a tree) are not authored voxels: they
 * are a generated layer of their own, a region file set per lattice holding
 * only prop values (a role whose shape is a cover), laid over the base world
 * by every reader. One function composes them, so the Scene view, Play, the
 * far build and an export's flattening read the same cell.
 */
import { checkRecordValue, valueMaterial, valueRole, valueShape, SHAPE_FULL } from './record';
import { isCoverRole, isMediumRole } from './role-traits';

/** Whether `v` is a value a prop overlay may hold: air (nothing stamped there) or a prop cell. */
export function isPropOverlayValue(v: number): boolean {
  return v === 0 || isCoverRole(valueRole(v));
}

/**
 * Throws unless `v` is a value a prop overlay holds: a value the format holds
 * ({@link checkRecordValue}) that is air or a prop cell. `what` names the
 * bytes it was read from.
 */
export function checkPropOverlayValue(v: number, what = 'prop overlay value'): void {
  checkRecordValue(v, what);
  if (!isPropOverlayValue(v)) throw new RangeError(`${what}: value ${v} is not a prop cell (an overlay holds prop values only)`);
}

/**
 * Which of two prop cells a cell keeps: a whole one first (it is what
 * collides and stops walkers), else the higher coverage, then the lower
 * material id, so the answer never depends on the order they are met in.
 * Air gives way to either.
 */
export function strongerProp(a: number, b: number): number {
  if (a === 0) return b;
  if (b === 0) return a;
  const sa = valueShape(a);
  const sb = valueShape(b);
  const wa = sa === SHAPE_FULL;
  const wb = sb === SHAPE_FULL;
  if (wa !== wb) return wa ? a : b;
  if (sa !== sb) return sa > sb ? a : b;
  return valueMaterial(a) <= valueMaterial(b) ? a : b;
}

/**
 * The cell a reader sees where the base world holds `base` and the overlay
 * `prop` (air or a prop value): a prop takes a cell whose base is air, a
 * liquid or a gas (a tree's foot in a pond, a crown in fog); a body or an
 * opening keeps its cell (a rock never digs into the ground it stands on);
 * a base cell that is itself a prop (an export's flattened cells) meets the
 * overlay's by {@link strongerProp}.
 */
export function composePropValue(base: number, prop: number): number {
  if (prop === 0) return base;
  if (base === 0) return prop;
  const role = valueRole(base);
  if (isMediumRole(role)) return prop;
  if (isCoverRole(role)) return strongerProp(base, prop);
  return base;
}
