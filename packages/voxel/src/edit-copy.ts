/**
 * The `copy` edit's arithmetic: which cells it reads and writes, and for a
 * cell it writes, which source cell it takes. Pure index arithmetic, so a
 * copy is exact and deterministic on every engine: a quarter turn and a
 * mirror only swap, negate and offset integers.
 *
 * A turn is counter-clockwise seen from above (+y up), the sense of a
 * positive yaw: once, a source cell at (x, z) inside the box lands at
 * (z, W − 1 − x), W the box's cells along x, and the box's x and z extents
 * swap. Block layers' copy turns the same way. The mirror is then taken in
 * the turned box, across its middle on x or z. `to` is where the turned and
 * mirrored box's min corner lands; rows are never turned (y stays y).
 *
 * Pure.
 */
import type { CellBox } from './stroke';
import type { CopyEdit } from './edit-command';

/** The source cells, the destination's, and the cells the copy can change (the destination, and with `move` the source too). */
export interface CopyBoxes {
  readonly source: CellBox;
  readonly dest: CellBox;
  /** The boxes whose cells may change, the destination first; one box unless it moves. */
  readonly written: readonly CellBox[];
}

export function copyBoxes(c: CopyEdit): CopyBoxes {
  const [x0, y0, z0] = c.min;
  const [x1, y1, z1] = c.max;
  const turn = c.turn ?? 0;
  const ex = x1 - x0;
  const ez = z1 - z0;
  const [dx, dz] = turn % 2 === 1 ? [ez, ex] : [ex, ez];
  const source: CellBox = { minX: x0, minY: y0, minZ: z0, maxX: x1, maxY: y1, maxZ: z1 };
  const dest: CellBox = { minX: c.to[0], minY: c.to[1], minZ: c.to[2], maxX: c.to[0] + dx, maxY: c.to[1] + (y1 - y0), maxZ: c.to[2] + dz };
  return { source, dest, written: c.move === true ? [dest, source] : [dest] };
}

/**
 * For a cell of the destination box (offsets from its min corner), the
 * source cell's offsets from the source box's min corner: the mirror taken
 * back, then each quarter turn taken back. `w` and `d` are the source box's
 * cells along x and z.
 */
export function copySourceOffset(c: Pick<CopyEdit, 'turn' | 'mirror'>, w: number, d: number, ox: number, oz: number): [number, number] {
  const turn = c.turn ?? 0;
  // The turned box's cells along x and z.
  let tw = turn % 2 === 1 ? d : w;
  let td = turn % 2 === 1 ? w : d;
  let x = ox;
  let z = oz;
  if (c.mirror === 'x') x = tw - 1 - x;
  else if (c.mirror === 'z') z = td - 1 - z;
  for (let i = 0; i < turn; i++) {
    // Forward, a turn takes (x, z) in a box W wide to (z, W − 1 − x) in a box D wide; back, (x′, z′) came from (W − 1 − z′, x′), W = the turned box's depth.
    const px = td - 1 - z;
    const pz = x;
    x = px;
    z = pz;
    const t = tw;
    tw = td;
    td = t;
  }
  return [x, z];
}

/**
 * The value each destination cell takes, read from `read` before anything
 * is written (the snapshot of the source box): -1 where the copy writes
 * nothing (`skipAir` over air). With `move`, a source cell the destination
 * does not cover becomes air (0).
 */
export function copyValues(c: CopyEdit, read: (x: number, y: number, z: number) => number): (x: number, y: number, z: number) => number {
  const { source: s, dest: t } = copyBoxes(c);
  const w = s.maxX - s.minX + 1;
  const h = s.maxY - s.minY + 1;
  const d = s.maxZ - s.minZ + 1;
  // Every source cell read now, before the first write: overlapping boxes copy what was there.
  const snap = new Uint32Array(w * h * d);
  for (let x = 0; x < w; x++) for (let z = 0; z < d; z++) for (let y = 0; y < h; y++) snap[(x * d + z) * h + y] = read(s.minX + x, s.minY + y, s.minZ + z);
  // The map back is affine in the offsets: taken from three cells once, then a few multiplies a cell.
  const [ax, az] = copySourceOffset(c, w, d, 0, 0);
  const [bx, bz] = copySourceOffset(c, w, d, 1, 0);
  const [cx, cz] = copySourceOffset(c, w, d, 0, 1);
  const xx = bx - ax;
  const zx = bz - az;
  const xz = cx - ax;
  const zz = cz - az;
  const skipAir = c.skipAir === true;
  const move = c.move === true;
  const inBox = (b: CellBox, x: number, y: number, z: number): boolean => x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY && z >= b.minZ && z <= b.maxZ;
  return (x, y, z) => {
    if (inBox(t, x, y, z)) {
      const ox = x - t.minX;
      const oz = z - t.minZ;
      const sx = ax + xx * ox + xz * oz;
      const sz = az + zx * ox + zz * oz;
      const v = snap[(sx * d + sz) * h + (y - t.minY)]!;
      if (v !== 0 || !skipAir) return v;
    }
    // Moved away: the source left as air where the copy did not write.
    return move && inBox(s, x, y, z) ? 0 : -1;
  };
}
