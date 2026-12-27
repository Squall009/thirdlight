/**
 * Where on the screen a widget may be that hangs over a place in the world: in what is seen of the picture its place is
 * looked for in. A widget whose place is not there does not show, or, where it points the way (`clamp`), it is held at
 * the edge, on the line from the middle of the view to its place.
 */
type Point = readonly [number, number];

/** What is seen of a picture (px): a convex outline, its corners in the order the clock goes, round the middle of its view. */
export interface AnchorRoom {
  readonly middle: Point;
  readonly outline: readonly Point[];
}

export function roomOfBox(left: number, top: number, width: number, height: number): AnchorRoom {
  const [right, bottom] = [left + width, top + height];
  return { middle: [left + width / 2, top + height / 2], outline: [[left, top], [right, top], [right, bottom], [left, bottom]] };
}

/** How far inside the edge from `a` to `b` a place is (times the edge's length). */
const within = ([ax, ay]: Point, [bx, by]: Point, x: number, y: number): number => (bx - ax) * (y - ay) - (by - ay) * (x - ax);

/** Whether a place is within an outline, its edges included. */
export const inOutline = (outline: AnchorRoom['outline'], x: number, y: number): boolean => outline.every((a, i) => within(a, outline[(i + 1) % outline.length]!, x, y) >= 0);

/**
 * Where a widget hangs whose place is at `x`, `y` (px; `front`: before the camera, else they lie on the side to turn to):
 * over its place, held (`margin` px from the edge; null: it does not point the way), or nowhere. `out`: x, y, and where
 * it is held the way it points (radians, clockwise from the right).
 */
export function anchorPlace({ middle, outline }: AnchorRoom, x: number, y: number, front: boolean, margin: number | null, out: number[]): 'on' | 'clamped' | 'offscreen' {
  [out[0], out[1], out[2]] = [x, y, 0];
  if (front && inOutline(outline, x, y)) return 'on';
  if (margin === null) return 'offscreen';
  const [mx, my] = middle;
  let [dx, dy] = [x - mx, y - my];
  if (dx === 0 && dy === 0) dy = 1;
  // As far that way as each edge lets it (times the edge's length on both sides).
  let far = Infinity;
  outline.forEach((a, i) => {
    const b = outline[(i + 1) % outline.length]!;
    const here = within(a, b, mx, my);
    const nearer = here - within(a, b, mx + dx, my + dy);
    if (nearer > 0) far = Math.min(far, Math.max(0, here - margin * Math.hypot(b[0] - a[0], b[1] - a[1])) / nearer);
  });
  [out[0], out[1], out[2]] = [mx + dx * far, my + dy * far, Math.atan2(dy, dx)];
  return 'clamped';
}
