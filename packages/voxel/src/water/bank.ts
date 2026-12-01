/**
 * Wet banks: the solid cells over a liquid's shore are written wet, most at
 * the waterline and fading up the bank, by what writes the liquid: a water
 * body's fill (here, in the same step as its liquid) and a river's writer
 * (spline-writer.ts). The run-time settle's own wet writes go through the
 * same rule ({@link bankWetness}).
 *
 * A body's bank is a function of what it owns ({@link bodyBank}): each cell
 * of ground (not air, a medium or a role that holds no wetness) beside one
 * of its surface row's cells, four ways, from that row up as long as
 * {@link bankWetness} gives it any. Its writes ({@link bankWrites}) set the
 * bank's wetness and take a bank it no longer has back to dry, so moving,
 * shrinking or deleting the body takes its bank with it, and undo and redo
 * restore both as they were. A bank's cell takes the bank's wetness over
 * any it held (wetness painted there is the bank's while the body stands).
 *
 * Pure: the world is read through the caller's reader; the writes are
 * returned, never made.
 */
import { VOXEL_SIZE_M } from '../coords';
import { MATERIAL_ID_MAX, valueRole, valueWetness, WETNESS_MAX, WETNESS_SHIFT } from '../record';
import { isDryRole, isMediumRole } from '../role-traits';
import { Writes, type CellWrites } from './body';
import type { CellSet } from './cell-set';
import { fillTopRow, FILL_OUTSIDE, type FillWorld } from './level-fill';

/** Metres over the waterline a bank is wet: the most where the waterline crosses a cell, the least just under this. */
export const BANK_WET_HEIGHT_M = 1;

/** The wetness of a bank's cell whose floor stands `h` metres over the waterline (0: past the bank). */
export function bankWetness(h: number): number {
  if (h <= 0) return WETNESS_MAX;
  if (h >= BANK_WET_HEIGHT_M) return 0;
  return WETNESS_MAX - Math.round(((WETNESS_MAX - 1) * h) / BANK_WET_HEIGHT_M);
}

/** Whether a value is a cell a bank wets: ground or a built cell, not air, a medium or a role that holds no wetness. */
export function wetsAsBank(v: number): boolean {
  if (v <= 0 || (v & MATERIAL_ID_MAX) === 0) return false;
  const role = valueRole(v);
  return !isMediumRole(role) && !isDryRole(role);
}

/** A value with its wetness set to `w`. */
export const withWetness = (v: number, w: number): number => ((v & ~(WETNESS_MAX << WETNESS_SHIFT)) | (w << WETNESS_SHIFT)) >>> 0;

/** A bank: each cell (x, y, z) and the wetness it takes, by `x,y,z`. */
export type Bank = Map<string, readonly [number, number, number, number]>;

const SIDES: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/** The bank of a body standing at `level` (cells) that owns `owned`, read from `world` as it is. */
export function bodyBank(level: number, owned: CellSet, world: FillWorld): Bank {
  const out: Bank = new Map();
  const top = fillTopRow({ level });
  if (!Number.isFinite(top)) return out;
  const m = VOXEL_SIZE_M;
  owned.forEach((x, y, z) => {
    if (y !== top) return;
    for (const [dx, dz] of SIDES) {
      const nx = x + dx;
      const nz = z + dz;
      if (owned.has(nx, top, nz)) continue;
      for (let r = top; ; r++) {
        const w = bankWetness((r - level) * m);
        if (w === 0) break;
        const v = world.value(nx, r, nz);
        if (v === FILL_OUTSIDE || !wetsAsBank(v)) continue;
        const key = `${nx},${r},${nz}`;
        const had = out.get(key);
        if (had === undefined || had[3] < w) out.set(key, [nx, r, nz, w]);
      }
    }
  });
  return out;
}

/** The writes that take a bank from `before` (null: none) to `after`: its cells' wetness set, a bank left behind dried. */
export function bankWrites(before: Bank | null, after: Bank, world: FillWorld): CellWrites {
  const w = new Writes();
  const put = (x: number, y: number, z: number, wet: number): void => {
    const v = world.value(x, y, z);
    if (v === FILL_OUTSIDE || !wetsAsBank(v) || valueWetness(v) === wet) return;
    w.add(world, x, y, z, withWetness(v, wet));
  };
  if (before !== null) for (const [k, [x, y, z]] of before) if (!after.has(k)) put(x, y, z, 0);
  for (const [x, y, z, wet] of after.values()) put(x, y, z, wet);
  return w.done();
}
