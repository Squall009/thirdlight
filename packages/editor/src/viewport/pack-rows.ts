/**
 * Where the pieces of a pack stand when the pack is looked at by itself: in
 * rows about as wide as deep, the first ones at the back. In the pack's file
 * all of them are at the origin. Thirdlight Studio lays a pack's rough shape
 * out by the same rule, so its finished pieces take the places of the rough
 * ones.
 */
import type { Box3 } from 'three';

/** The free space between two pieces of a row, as a share of the widest one. */
const GAP = 0.25;
/** How much wider than deep the rows are, all together. */
const WIDER = 1.7;

/** How far each piece is moved from where its file has it (`boxes`: the space each takes there). */
export function packRows(boxes: readonly Box3[]): { readonly x: number; readonly z: number }[] {
  const pieces = boxes.map((b, i) => ({ i, wide: Math.max(0, b.max.x - b.min.x), deep: Math.max(0, b.max.z - b.min.z) }));
  const widest = (of: typeof pieces): number => Math.max(0, ...of.map((p) => p.wide));
  const room = Math.max(Math.sqrt(pieces.reduce((n, p) => n + p.wide * p.deep, 0)) * WIDER, widest(pieces) * 1.01);
  const rows: (typeof pieces)[] = [[]];
  let x = 0;
  for (const p of pieces) {
    if (rows.at(-1)!.length > 0 && x + p.wide > room) {
      rows.push([]);
      x = 0;
    }
    rows.at(-1)!.push(p);
    x += p.wide * (1 + GAP);
  }
  const out = boxes.map(() => ({ x: 0, z: 0 }));
  let z = 0;
  for (const row of rows) {
    const deep = Math.max(0, ...row.map((p) => p.deep));
    const gap = GAP * widest(row);
    let at = -(row.reduce((n, p) => n + p.wide, 0) + gap * (row.length - 1)) / 2;
    for (const p of row) {
      const { min, max } = boxes[p.i]!;
      out[p.i] = { x: at - min.x, z: z + deep / 2 - (min.z + max.z) / 2 };
      at += p.wide + gap;
    }
    z += deep + gap;
  }
  return out.map((o) => ({ x: o.x, z: o.z - z / 2 }));
}
