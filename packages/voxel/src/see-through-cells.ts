/**
 * See-through's cells: which solid cells a view's dither thins round a subject, and which cut-away leaves out over it,
 * read from the open regions as they are stitched (open-region-stitch.ts: a cell's solidity with every structure grid's
 * stamp over it, the room a subject stands in), so a house on its own grid is read in the world's cells as its rooms
 * are, and nothing keeps a second copy of the world.
 *
 * Thinned (`see`): every cell that hides the subject's body from the eye, however many walls or slabs deep (walked
 * along rays from the eye to points over the body, as far as the body's surface: the depth margin, a placed model's
 * rule, never keeps a cell that hides the body), grown across the faces they show the camera (a wall run, a roof's
 * slope, a slab) while they stay inside the subject's circle, in front of the body ({@link FocusGeometry.inFront}: along
 * their own rays and not past the subject across the ground) and above half the subject's height, each with the cells
 * behind its face through the wall's thickness. So a wall beside the subject or behind it, a floor and the ground under
 * it are never chosen, and the hole is round, cut from the cells and not from whole chunks or rooms' boxes.
 *
 * Faces (`faces`): the open cells on the thinned cells' faces, thinned with them, so a face drawn a little off its
 * cell (a structure grid stamped into the world's cells, a roof's slope through its cells) reads a thinned cell.
 *
 * Cut (`cut`): with cut-away on and the subject in a room (an enclosed region), the columns from the subject's head up,
 * to any height, over the room's own columns and the columns within two cells and the padding of them (its walls and a
 * roof's overhang), but none over another enclosed room (a neighbour's hut in an L's notch keeps its roof): whole
 * columns, so whatever is drawn in them (a roof's slope, a kit's eaves, a lamp or a bed on the storey above) is cut
 * whichever cell it lies in. The cut is a 2D mask of columns over the room's own footprint, not cells of the box below,
 * so every storey above and the whole room are cut however tall or wide the room is.
 *
 * The thinned cells are given in a box of {@link SEE_THROUGH_MASK_EDGE} cells a side round the subject (what the page's
 * mask holds). Every read of a cell counts. The cut is chosen first and reads at most {@link seeThroughCutReads} cells
 * (the room's own box: its work grows with the room, never past it); the thinned cells then take what is left of
 * {@link SEE_THROUGH_CELL_READS} and stop there (truncated, the rays nearest the body's middle walked first), so a big
 * circle or room never drops the cut: the work a focus costs is bounded by counts, never by a clock.
 */
import { VOXEL_SIZE_M } from './coords';

/** Cells a side of the box a subject's cells are given in (the page's mask: one such box a subject). */
export const SEE_THROUGH_MASK_EDGE = 48;
/** The box reaches this many cells under the subject's feet (the rest above, where what hides it from the eye lies). */
const MASK_BELOW = 12;
/** Cell reads one subject's selection may make (the cut's first, the thinned cells' in what is left). */
export const SEE_THROUGH_CELL_READS = 65536;
/** The thickest wall whose cells behind a face the camera sees are thinned with it. */
const WALL_CELLS = 4;
/** Below this, a view ray runs along the body's axis (the shader's own bound). */
const PARALLEL = 1e-4;
/** A cell's half diagonal over its edge: how far a cell may reach past its centre. */
const HALF_DIAGONAL = Math.sqrt(3) / 2;
/**
 * The share of a view ray's length that runs across the ground below which the ground test
 * ({@link seeThroughPastSubject}) softens: a camera looking almost straight down has no ground direction to be behind
 * along, so there the allowance grows without bound and everything over the body counts as in front.
 */
export const SEE_THROUGH_LEVEL_FLOOR = 0.1;
/** A cell's six face neighbours. */
const FACES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const;

type Vec3 = readonly [number, number, number];

/** What the page sends for one subject (world metres). */
export interface SeeThroughFocus {
  readonly eye: Vec3;
  /** The body's middle, its feet's height, its height and its radius. */
  readonly centre: Vec3;
  readonly feet: number;
  readonly height: number;
  readonly radius: number;
  /** The circle's outer radius in metres at the subject's distance. */
  readonly circle: number;
  readonly padding: number;
  readonly perspective: boolean;
  /** Cut-away on. */
  readonly cut: boolean;
  /** The camera's view direction (an orthographic view's rays run along it). */
  readonly forward: Vec3;
}

/** Numbers a focus point takes on the wire: the subject's cell (x y z), then {@link packSeeThroughFocus}'s fields. */
export const SEE_THROUGH_FOCUS_STRIDE = 18;

/** The cell a point (metres) is in, on one axis. */
const cellOf = (m: number): number => Math.floor(m / VOXEL_SIZE_M);

/** A focus point's numbers (pushed onto `out`): its cell first, as a point the rooms are read at. */
export function packSeeThroughFocus(f: SeeThroughFocus, out: number[]): void {
  out.push(cellOf(f.centre[0]), cellOf(f.centre[1]), cellOf(f.centre[2]), ...f.eye, ...f.centre, f.feet, f.height, f.radius, f.circle, f.padding, (f.perspective ? 1 : 0) | (f.cut ? 2 : 0), ...f.forward);
}

/** The focus at record `i` of a packed list (null: the list holds cells only, the rooms' old form). */
export function seeThroughFocusAt(cells: readonly number[], i: number): SeeThroughFocus | null {
  const o = i * SEE_THROUGH_FOCUS_STRIDE;
  if (cells.length < o + SEE_THROUGH_FOCUS_STRIDE) return null;
  const n = (k: number): number => cells[o + k]!;
  return { eye: [n(3), n(4), n(5)], centre: [n(6), n(7), n(8)], feet: n(9), height: n(10), radius: n(11), circle: n(12), padding: n(13), perspective: (n(14) & 1) !== 0, cut: (n(14) & 2) !== 0, forward: [n(15), n(16), n(17)] };
}

/** What the selection reads of the regions (OpenRegionStitch). */
export interface SeeThroughCellReader {
  solidAt(x: number, y: number, z: number): boolean | null;
  regionIdAt(x: number, y: number, z: number): number;
  region(id: number): { readonly enclosed: boolean; readonly min: Vec3; readonly max: Vec3 } | null;
}

/** Cut-away's columns over a room: a box of columns (world cells) and which are cut, from the head cell up to any height. */
export interface SeeThroughCut {
  /** The box's first column (world cells x, z) and its size in columns. */
  readonly x: number;
  readonly z: number;
  readonly width: number;
  readonly depth: number;
  /** The first cell cut up each column (world cells): the one the subject's head is in. */
  readonly head: number;
  /** 1 where a column is cut, at `x + width · z` from the box's first column. */
  readonly columns: Uint8Array;
  /** Columns cut. */
  readonly count: number;
}

/** One subject's cells: the box's corner (world cells) and the thinned cells in it, as indices `x + E·(y + E·z)`, ascending; the cut's columns. */
export interface SeeThroughCells {
  readonly origin: Vec3;
  readonly see: Uint32Array;
  readonly faces: Uint32Array;
  /** Null: nothing cut (cut-away off, the subject in no room, or the room's cells not known). */
  readonly cut: SeeThroughCut | null;
  /** The regions the cut read (the subject's room first, then the enclosed rooms round it; none without a cut). */
  readonly regions: readonly number[];
  /** Cell reads made (the cut's among them), and whether the read bound stopped the thinned cells. */
  readonly reads: number;
  readonly cutReads: number;
  readonly truncated: boolean;
}

/** Columns a cut reaches past the room's own on each side (its walls, two cells, and a roof's overhang, the padding). */
const cutReach = (padding: number): number => 2 + Math.ceil(padding / VOXEL_SIZE_M);

/**
 * The most cells a cut over a room (its box of open cells, world cells, inclusive) reads: each column of the room's box
 * grown by the reach, read over the room's height once. A per-room bound: it grows with the room the subject stands
 * in, so a hall or a tall house is cut whole, and never with anything else in the world.
 */
export function seeThroughCutReads(min: Vec3, max: Vec3, padding: number): number {
  const reach = cutReach(padding);
  return (max[0] - min[0] + 1 + 2 * reach) * (max[2] - min[2] + 1 + 2 * reach) * (max[1] - min[1] + 1);
}

/** The box's corner (world cells) for a subject. */
export function seeThroughMaskOrigin(f: SeeThroughFocus): Vec3 {
  const half = SEE_THROUGH_MASK_EDGE / 2;
  return [cellOf(f.centre[0]) - half, cellOf(f.feet) - MASK_BELOW, cellOf(f.centre[2]) - half];
}

/**
 * The cells (world, inclusive) a subject's selection can read: its box and a wall's thickness past it, and with
 * cut-away on in an enclosed room (`room`: its box of open cells) the room's box with the walls' reach. What lies
 * outside never changes its answer.
 */
export function seeThroughReadBox(f: SeeThroughFocus, room: { readonly min: Vec3; readonly max: Vec3 } | null): { lo: [number, number, number]; hi: [number, number, number] } {
  const o = seeThroughMaskOrigin(f);
  const grow = WALL_CELLS + 1;
  const lo: [number, number, number] = [o[0] - grow, o[1] - grow, o[2] - grow];
  const hi: [number, number, number] = [o[0] + SEE_THROUGH_MASK_EDGE - 1 + grow, o[1] + SEE_THROUGH_MASK_EDGE - 1 + grow, o[2] + SEE_THROUGH_MASK_EDGE - 1 + grow];
  if (f.cut && room !== null) {
    const reach = cutReach(f.padding);
    for (let a = 0; a < 3; a++) {
      const r = a === 1 ? 0 : reach;
      lo[a] = Math.min(lo[a]!, room.min[a]! - r);
      hi[a] = Math.max(hi[a]!, room.max[a]! + r);
    }
  }
  return { lo, hi };
}

const sub = (a: Vec3, b: Vec3): [number, number, number] => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: Vec3): number => Math.sqrt(dot(a, a));
const norm = (a: Vec3): [number, number, number] => {
  const l = len(a);
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, -1];
};

/**
 * How far point `p` lies past a subject (centre `c`) across the ground, seen along view direction `d` (unit: from the
 * eye to the subject, or an orthographic view's own), in metres along the ground direction while the view is not
 * steep: what the see-through steps compare with the body's radius, so nothing standing behind the subject fades
 * under any camera pitch (a ray that meets the body has passed no point farther than its radius past the subject's
 * middle along the eye's ground direction). Below {@link SEE_THROUGH_LEVEL_FLOOR} the distance shrinks to nothing.
 */
export function seeThroughPastSubject(p: Vec3, c: Vec3, d: Vec3): number {
  const level = Math.hypot(d[0], d[2]);
  return ((p[0] - c[0]) * d[0] + (p[2] - c[2]) * d[2]) / Math.max(level, SEE_THROUGH_LEVEL_FLOOR);
}

/** The geometry of one focus: the shader's tests, on cells. */
class FocusGeometry {
  readonly axis: [number, number, number];
  readonly distance: number;
  private readonly half: number;
  private readonly lim: number;
  constructor(readonly f: SeeThroughFocus) {
    this.axis = f.perspective ? norm(sub(f.centre, f.eye)) : norm(f.forward);
    this.distance = len(sub(f.centre, f.eye));
    this.half = f.height / 2;
    this.lim = this.half + f.circle;
  }

  /** How far along a ray (origin `o`, unit `d`) the body is: where it passes the body's upright axis (the shader's rule). */
  bodyAt(o: Vec3, d: Vec3): number {
    const w = sub(o, this.f.centre);
    const b = d[1];
    const dd = dot(d, w);
    const det = 1 - b * b;
    let t = det > PARALLEL ? (w[1] - b * dd) / det : -Math.sign(b) * this.half;
    t = Math.min(Math.max(t, -this.lim), this.lim);
    return t * b - dd;
  }

  /** A view ray to point `p`: its origin, direction and how far along it `p` lies. */
  ray(p: Vec3): { o: Vec3; d: Vec3; reach: number } {
    if (this.f.perspective) {
      const v = sub(p, this.f.eye);
      const reach = len(v);
      return { o: this.f.eye, d: reach > 0 ? [v[0] / reach, v[1] / reach, v[2] / reach] : this.axis, reach };
    }
    const d = this.axis;
    const reach = dot(sub(p, this.f.eye), d);
    return { o: [p[0] - d[0] * reach, p[1] - d[1] * reach, p[2] - d[2] * reach], d, reach };
  }

  /**
   * Whether some of a cell lies nearer the eye than the body along its own ray (its point nearest the eye) and some of
   * it no farther past the subject across the ground than the body's radius (its point least far along the ground
   * direction): the shader's rule for a world's cells, with no depth margin.
   */
  inFront(x: number, y: number, z: number): boolean {
    const s = VOXEL_SIZE_M;
    const e = this.f.eye;
    const p: Vec3 = [Math.min(Math.max(e[0], x * s), (x + 1) * s), Math.min(Math.max(e[1], y * s), (y + 1) * s), Math.min(Math.max(e[2], z * s), (z + 1) * s)];
    const r = this.ray(p);
    if (r.reach > this.bodyAt(r.o, r.d)) return false;
    const a = this.axis;
    const near: Vec3 = [(a[0] > 0 ? x : x + 1) * s, 0, (a[2] > 0 ? z : z + 1) * s];
    return seeThroughPastSubject(near, this.f.centre, a) <= this.f.radius;
  }

  /** Whether a cell reaches into the subject's circle (its centre projected to the subject's distance, a half diagonal allowed). */
  inCircle(x: number, y: number, z: number): boolean {
    const s = VOXEL_SIZE_M;
    const c: Vec3 = [(x + 0.5) * s, (y + 0.5) * s, (z + 0.5) * s];
    const a = this.axis;
    if (this.f.perspective) {
      const v = sub(c, this.f.eye);
      const depth = dot(v, a);
      if (depth <= 0) return false;
      const perp = len([v[0] - a[0] * depth, v[1] - a[1] * depth, v[2] - a[2] * depth]);
      return ((perp - s * HALF_DIAGONAL) * this.distance) / depth <= this.f.circle;
    }
    const v = sub(c, this.f.centre);
    const along = dot(v, a);
    return len([v[0] - a[0] * along, v[1] - a[1] * along, v[2] - a[2] * along]) - s * HALF_DIAGONAL <= this.f.circle;
  }

  /** Whether a cell's top is above half the subject's height (what lies lower never thins). */
  aboveHalf(y: number): boolean {
    return (y + 1) * VOXEL_SIZE_M > this.f.feet + this.half;
  }

  /** The side of a cell the camera is on along `axis` (+1 or −1). */
  side(axis: number, at: number): number {
    if (!this.f.perspective) return this.axis[axis]! > 0 ? -1 : 1;
    return this.f.eye[axis]! >= (at + 0.5) * VOXEL_SIZE_M ? 1 : -1;
  }
}

/** The points over the body the seed rays aim at (half a cell apart at most), the body's middle first. */
function bodyPoints(g: FocusGeometry): Vec3[] {
  const f = g.f;
  const up: Vec3 = [0, 1, 0];
  const a = g.axis;
  let right: Vec3 = [a[1] * up[2] - a[2] * up[1], a[2] * up[0] - a[0] * up[2], a[0] * up[1] - a[1] * up[0]];
  right = len(right) > 1e-6 ? norm(right) : [1, 0, 0];
  const step = VOXEL_SIZE_M / 2;
  const nu = Math.max(1, Math.ceil((2 * f.radius) / step));
  const nv = Math.max(1, Math.ceil(f.height / step));
  const out: { p: Vec3; d: number }[] = [];
  for (let i = 0; i < nu; i++) {
    const u = -f.radius + ((i + 0.5) * 2 * f.radius) / nu;
    for (let j = 0; j < nv; j++) {
      const v = -f.height / 2 + ((j + 0.5) * f.height) / nv;
      out.push({ p: [f.centre[0] + right[0] * u, f.centre[1] + v, f.centre[2] + right[2] * u], d: u * u + v * v });
    }
  }
  out.sort((x, y) => x.d - y.d);
  return out.map((x) => x.p);
}

/** The cells thinned round a subject and cut over it (see the file's comment). Pure: the same focus and cells give the same answer. */
export function seeThroughCells(f: SeeThroughFocus, r: SeeThroughCellReader, budget: number = SEE_THROUGH_CELL_READS): SeeThroughCells {
  const E = SEE_THROUGH_MASK_EDGE;
  const origin = seeThroughMaskOrigin(f);
  const [ox, oy, oz] = origin;
  // The cut first, on its own bound: what is left of the reads goes to the thinned cells.
  const cut = f.cut ? cutColumns(f, r) : null;
  const cutReads = cut?.reads ?? 0;
  const left = Math.max(0, budget - cutReads);
  let reads = 0;
  let truncated = false;
  const solid = (x: number, y: number, z: number): boolean | null => {
    if (reads >= left) {
      truncated = true;
      return null;
    }
    reads++;
    return r.solidAt(x, y, z);
  };
  const local = (x: number, y: number, z: number): number => {
    const lx = x - ox;
    const ly = y - oy;
    const lz = z - oz;
    return lx < 0 || ly < 0 || lz < 0 || lx >= E || ly >= E || lz >= E ? -1 : lx + E * (ly + E * lz);
  };
  const g = new FocusGeometry(f);
  const see = new Set<number>();
  const queue: number[] = [];
  const choose = (x: number, y: number, z: number, axis: number, grow: boolean): void => {
    const i = local(x, y, z);
    if (i < 0 || see.has(i)) return;
    see.add(i);
    if (grow) queue.push(x, y, z, axis);
  };
  // Seeds: the cells along the rays from the eye to the body, up to its surface, whatever the depth margin: every
  // wall, slab or cell between the eye and the body hides it.
  for (const p of bodyPoints(g)) {
    if (truncated) break;
    const { o, d, reach } = g.ray(p);
    const end = Math.min(reach, g.bodyAt(o, d)) - f.radius;
    walkCells(o, d, end, (x, y, z, axis) => {
      if (local(x, y, z) < 0 || !g.aboveHalf(y)) return !truncated;
      if (solid(x, y, z) === true) choose(x, y, z, axis, true);
      return !truncated;
    });
  }
  // Grown over the faces the camera sees, with the cells behind each through the wall's thickness.
  for (let q = 0; q < queue.length && !truncated; q += 4) {
    const x = queue[q]!;
    const y = queue[q + 1]!;
    const z = queue[q + 2]!;
    const axis = queue[q + 3]!;
    const at = [x, y, z];
    const away = -g.side(axis, at[axis]!);
    // A wall's thickness: the solid run behind the face, taken only where it ends in an open cell within reach (a wall
    // joined on behind the face, running away from the camera, is no thickness of it).
    const run: number[][] = [];
    for (let k = 1; k <= WALL_CELLS + 1; k++) {
      const b = [x, y, z];
      b[axis]! += away * k;
      const v = solid(b[0]!, b[1]!, b[2]!);
      if (v === false) {
        for (const c of run) if (local(c[0]!, c[1]!, c[2]!) >= 0 && g.aboveHalf(c[1]!) && g.inFront(c[0]!, c[1]!, c[2]!)) choose(c[0]!, c[1]!, c[2]!, axis, false);
        break;
      }
      if (v !== true || k > WALL_CELLS) break;
      run.push(b);
    }
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      if (dx === 0 && dy === 0 && dz === 0) continue;
      const n = [x + dx, y + dy, z + dz];
      const i = local(n[0]!, n[1]!, n[2]!);
      if (i < 0 || see.has(i) || !g.aboveHalf(n[1]!) || !g.inCircle(n[0]!, n[1]!, n[2]!) || !g.inFront(n[0]!, n[1]!, n[2]!)) continue;
      if (solid(n[0]!, n[1]!, n[2]!) !== true) continue;
      // Shows the camera a face along the seed's axis: the cell on the camera's side is open.
      const m = [...n];
      m[axis]! += g.side(axis, n[axis]!);
      if (solid(m[0]!, m[1]!, m[2]!) !== false) continue;
      choose(n[0]!, n[1]!, n[2]!, axis, true);
    }
  }
  // The open cells on the chosen cells' faces.
  const faces = new Set<number>();
  for (const i of see) {
    if (truncated) break;
    const x = ox + (i % E);
    const y = oy + (Math.floor(i / E) % E);
    const z = oz + Math.floor(i / (E * E));
    for (const [dx, dy, dz] of FACES) {
      const j = local(x + dx, y + dy, z + dz);
      if (j >= 0 && !see.has(j) && !faces.has(j) && solid(x + dx, y + dy, z + dz) === false) faces.add(j);
    }
  }
  const sorted = (c: Set<number>): Uint32Array => Uint32Array.from([...c].sort((a, b) => a - b));
  return { origin, see: sorted(see), faces: sorted(faces), cut: cut?.cut ?? null, regions: cut?.regions ?? [], reads: reads + cutReads, cutReads, truncated };
}

/**
 * Walk the cells a ray from `o` along unit `d` passes through before `end` metres, each with the axis of the face it
 * entered by (the first: the ray's main axis); `visit` returning false stops it.
 */
function walkCells(o: Vec3, d: Vec3, end: number, visit: (x: number, y: number, z: number, axis: number) => boolean): void {
  const s = VOXEL_SIZE_M;
  const c = [cellOf(o[0]), cellOf(o[1]), cellOf(o[2])];
  const step = [0, 0, 0];
  const tMax = [Infinity, Infinity, Infinity];
  const tDelta = [Infinity, Infinity, Infinity];
  let axis = 0;
  for (let a = 0; a < 3; a++) {
    if (Math.abs(d[a]!) > Math.abs(d[axis]!)) axis = a;
    if (d[a] === 0) continue;
    step[a] = d[a]! > 0 ? 1 : -1;
    tMax[a] = ((c[a]! + (d[a]! > 0 ? 1 : 0)) * s - o[a]!) / d[a]!;
    tDelta[a] = s / Math.abs(d[a]!);
  }
  let t = 0;
  while (t < end) {
    if (!visit(c[0]!, c[1]!, c[2]!, axis)) return;
    axis = tMax[0]! < tMax[1]! ? (tMax[0]! < tMax[2]! ? 0 : 2) : tMax[1]! < tMax[2]! ? 1 : 2;
    t = tMax[axis]!;
    c[axis]! += step[axis]!;
    tMax[axis]! += tDelta[axis]!;
  }
}

/** Cut-away's columns over the subject's room (see the file's comment) and the cells read for them. */
function cutColumns(f: SeeThroughFocus, r: SeeThroughCellReader): { cut: SeeThroughCut | null; regions: readonly number[]; reads: number } {
  const room = r.regionIdAt(cellOf(f.centre[0]), cellOf(f.centre[1]), cellOf(f.centre[2]));
  const info = room === 0 ? null : r.region(room);
  if (info === null || !info.enclosed) return { cut: null, regions: [], reads: 0 };
  const y0 = info.min[1];
  const y1 = info.max[1];
  const reach = cutReach(f.padding);
  const ox = info.min[0] - reach;
  const oz = info.min[2] - reach;
  const W = info.max[0] - info.min[0] + 1 + 2 * reach;
  const D = info.max[2] - info.min[2] + 1 + 2 * reach;
  // Each column of the room's box: 1 the room's own (one of its cells in it), 2 over another enclosed room, 0 neither.
  const cols = new Uint8Array(W * D);
  const others = new Map<number, boolean>();
  const enclosedOther = (id: number): boolean => {
    let v = others.get(id);
    if (v === undefined) others.set(id, (v = r.region(id)?.enclosed === true));
    return v;
  };
  let reads = 0;
  for (let lx = 0; lx < W; lx++) for (let lz = 0; lz < D; lz++) {
    let mark = 0;
    for (let y = y0; y <= y1 && mark !== 1; y++) {
      reads++;
      if (r.solidAt(ox + lx, y, oz + lz) !== false) continue;
      const id = r.regionIdAt(ox + lx, y, oz + lz);
      if (id === room) mark = 1;
      else if (id !== 0 && enclosedOther(id)) mark = 2;
    }
    cols[lx + W * lz] = mark;
  }
  // The room's columns grown by the reach, never onto another room's.
  const take = new Uint8Array(W * D);
  let count = 0;
  for (let lx = 0; lx < W; lx++) for (let lz = 0; lz < D; lz++) {
    if (cols[lx + W * lz] !== 1) continue;
    for (let dx = -reach; dx <= reach; dx++) for (let dz = -reach; dz <= reach; dz++) {
      const x = lx + dx;
      const z = lz + dz;
      if (x < 0 || z < 0 || x >= W || z >= D || cols[x + W * z] === 2 || take[x + W * z] === 1) continue;
      take[x + W * z] = 1;
      count++;
    }
  }
  return { cut: count === 0 ? null : { x: ox, z: oz, width: W, depth: D, head: cellOf(f.feet + f.height), columns: take, count }, regions: [room, ...others.keys()], reads };
}
