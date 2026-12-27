/**
 * Where the near field draws, for the far field to leave to it ({@link NearCoverWire}): made where the world runs from
 * the levels drawn, sent with the draws' batches (chunk-batch.ts) and read by the far draws, the stamped models' cut
 * and the plants on the page.
 */

/** A {@link NearCoverWire} chunk the far field is hidden in. */
export const NEAR_COVER_HIDDEN = 2;

/** A {@link NearCoverWire} chunk of the near field's edge ring: the far field draws there, behind the near field. */
export const NEAR_COVER_EDGE = 1;

/** A {@link NearCoverWire.levels} chunk the near field draws at no level (the far field draws it, or nothing). */
export const NEAR_LEVEL_NONE = 255;

/**
 * Where the near field draws, for the far field to leave to it: a box of
 * storage chunks (`min`, `size` in chunks) and one byte a chunk (index
 * `x + size[0] * (y + size[1] * z)`): {@link NEAR_COVER_HIDDEN} where the
 * near field draws that chunk and every chunk round it (the far field is
 * not drawn there), {@link NEAR_COVER_EDGE} in the ring of drawn chunks
 * just inside its edge, 0 elsewhere. In the edge ring the far field
 * overlaps the near field by one chunk and closes any gap between the two
 * levels' surfaces, but its depth goes back to where the pixel's ray leaves
 * the chunks drawn near, so the near field wins wherever it has geometry,
 * even where the coarser far surface lies above it, and what stands past the
 * near field stays behind both.
 */
export interface NearCoverWire {
  readonly min: readonly [number, number, number];
  readonly size: readonly [number, number, number];
  readonly cells: Uint8Array;
  /**
   * The level the near field draws each chunk at (0, 1, 2, …; {@link NEAR_LEVEL_NONE} where it draws none), as `cells`
   * is laid out, not eroded: the one mask of where each level is. Level 0 is where the liquid draws, so the far liquid
   * surface leaves it there and draws over the coarser rings' ground, which draw no liquid; a stamped object's model
   * draws where its chunk's level leaves its cells open, and its cells draw everywhere else.
   */
  readonly levels: Uint8Array;
}

/** A node the near field draws: its low corner and its side in storage chunks (2^level), and its level. */
export type NearNode = readonly [x: number, y: number, z: number, side: number, level: number];

/** The cover of the nodes drawn. */
export function nearCoverOf(nodes: readonly NearNode[]): NearCoverWire {
  if (nodes.length === 0) return { min: [0, 0, 0], size: [1, 1, 1], cells: new Uint8Array(1), levels: new Uint8Array([NEAR_LEVEL_NONE]) };
  const lo: [number, number, number] = [Infinity, Infinity, Infinity];
  const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const n of nodes) {
    for (let a = 0; a < 3; a++) {
      lo[a] = Math.min(lo[a]!, n[a]!);
      hi[a] = Math.max(hi[a]!, n[a]! + n[3]);
    }
  }
  const size: [number, number, number] = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  const [sx, sy, sz] = size;
  const drawn = new Uint8Array(sx * sy * sz);
  const levels = new Uint8Array(sx * sy * sz).fill(NEAR_LEVEL_NONE);
  for (const [x, y, z, side, level] of nodes) {
    for (let dz = 0; dz < side; dz++) for (let dy = 0; dy < side; dy++) {
      const row = x - lo[0] + sx * (y + dy - lo[1] + sy * (z + dz - lo[2]));
      drawn.fill(1, row, row + side);
      levels.fill(level, row, row + side);
    }
  }
  const cells = eroded(drawn, size);
  for (let i = 0; i < cells.length; i++) cells[i] = cells[i] !== 0 ? NEAR_COVER_HIDDEN : drawn[i] !== 0 ? NEAR_COVER_EDGE : 0;
  return { min: lo, size, cells, levels };
}

/**
 * A chunk counts when it and every chunk round it does (0 or 1 a chunk): the least of three along each axis in turn is
 * the least of the 27. What this takes off is the edge ring.
 */
function eroded(cells: Uint8Array, size: readonly [number, number, number]): Uint8Array {
  let from = cells;
  let step = 1;
  for (const n of size) {
    const out = new Uint8Array(from.length);
    const line = step * n;
    // Every line along the axis but for its two ends.
    for (let at = 0; at < from.length; at += line) for (let i = at + step; i < at + line - step; i++) out[i] = from[i - step]! & from[i]! & from[i + step]!;
    from = out;
    step = line;
  }
  return from;
}
