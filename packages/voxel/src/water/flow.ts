/**
 * Flow: which way and how fast a fluid moves, one function of the cells and
 * the world's records, answered the same wherever it is asked: per vertex
 * by the liquid part (in a worker's derive), and at a point or over a
 * region on the page and on the simulation thread.
 *
 * - **Flow guides** (a spline's `flow` section; a river spline has one by
 *   default): the fluid within the guide's half width flows the curve's way
 *   (first point to last) at its speed, blending out linearly over its
 *   falloff past the half width, within {@link FLOW_GUIDE_DEPTH_M} above or
 *   below the curve. Where guides overlap their flows add.
 * - **A surface that is not level** (one liquid at different fill levels,
 *   a settling body, a river's steps): the surface flows downhill by its
 *   slope, {@link FLOW_SLOPE_MS} a metre a second for a slope of one; only
 *   the share no guide covers (a guide's weight 1 inside its band leaves
 *   none).
 * - **Still**: a level surface with no guide reads exactly zero (the slope
 *   is a difference of whole fill steps).
 * - **Falls**: a side the liquid shows where it pours over an edge or steps
 *   down to a lower liquid (derived-liquid.ts) flows out over the lip at
 *   {@link FALL_LIP_MS} and down at the speed of a fall from the surface to
 *   the vertex ({@link FALL_GRAVITY_MS2}); a lip over open ground is a
 *   **fall point** ({@link fallPointsIn}: its place, its width, its height
 *   and the speed at its foot), what mist and sound place from.
 * Every speed is scaled by the liquid's own `flow.speedScale` (the field's
 * table, from its material) and said in eighths of a metre a second
 * (liquid-kind.ts), so the page, a worker and the simulation thread give
 * byte-equal answers. A surface's flow is said at the corners of its cells
 * (what the liquid part's top and bottom vertices carry); at a point inside
 * a cell it is the corners' bilinear blend ({@link liquidFlowAt}).
 *
 * The flow reads cells within two of a corner (the slope's surfaces, a row
 * up and down), well inside the derive's pad, so a vertex's flow does not
 * depend on which chunks are resident. A field handed to a worker is cut
 * to the guides' segments that reach its chunk ({@link flowFieldNear}):
 * every place in the chunk is answered as by the whole field.
 */
import { VOXEL_SIZE_M } from '../coords';
import { LIQUID_CLOSED, LIQUID_FLOW_STEPS_PER_MS, LIQUID_GROUND, LIQUID_OPEN, liquidKindOfValue } from '../liquid-kind';
import { MATERIAL_ID_MAX, SHAPE_FULL } from '../record';
import type { CellBox } from '../stroke';
import { COURSE_SEGMENT_FLOATS, courseIndex, courseNearest, courseSegments, segmentBox, type CourseIndex, type CourseNear, type CourseSegments } from '../structures/course';

/** Metres above or below a guide's curve within which it moves the fluid. */
export const FLOW_GUIDE_DEPTH_M = 4;

/** Metres a second a surface flows for a slope of one (a metre down a metre along). */
export const FLOW_SLOPE_MS = 4;

/** Metres a second a fall leaves its lip with, outward and down. */
export const FALL_LIP_MS = 0.5;

/** Gravity a fall gathers speed by (m/s²). */
export const FALL_GRAVITY_MS2 = 9.81;

/** Cells a fall point's height is looked for down its foot (32 m): a deeper drop reads as this. */
export const FALL_SEARCH_CELLS = 64;

/** Cells a point is followed up through its liquid to the surface ({@link liquidFlowAt}). */
export const FLOW_SURFACE_SEARCH_CELLS = 256;

/** A flow guide: a spline's course, the speed along it and how far past its half width it blends out. */
export interface FlowGuide {
  readonly course: CourseSegments;
  /** m/s along the curve. */
  readonly speed: number;
  /** Metres past the half width over which the flow blends out (0: it stops at the edge). */
  readonly falloff: number;
}

/**
 * The records a world's flow reads: its guides, in a fixed order, and each liquid's speed scale (`scales`: voxel id,
 * scale, pairs, for the liquids whose scale is not `defaultScale`).
 */
export interface FlowField {
  readonly guides: readonly FlowGuide[];
  readonly scales: readonly number[];
  readonly defaultScale: number;
}

/** A field with no guide and every scale the default: still water everywhere but a moving surface or a fall. */
export const NO_FLOW_GUIDES: FlowField = Object.freeze({ guides: Object.freeze([]), scales: Object.freeze([]), defaultScale: 1 });

/** A guide from a course's samples (x, y, z, width a sample, metres; the guide's width already in them). */
export function flowGuide(samples: readonly number[], closed: boolean, speed: number, falloff: number): FlowGuide {
  return { course: courseSegments(samples, closed), speed, falloff };
}

/** Which chunks (of 2^`shift` cells a side) may hold liquid: false where none of their cells is. */
export interface LiquidChunks {
  readonly shift: number;
  mayHold(cx: number, cy: number, cz: number): boolean;
}

/** The cells the flow reads, in world cells: a cell's liquid kind (liquid-kind.ts) and its material id. */
export interface FlowCells {
  kind(x: number, y: number, z: number): number;
  material(x: number, y: number, z: number): number;
  /** What a search through many cells passes over the dry ones by (absent: it reads them all). */
  readonly chunks?: LiquidChunks;
}

/** The flow's reading of cells from a value reader (world cells to a voxel value). */
export function flowCellsOf(value: (x: number, y: number, z: number) => number): FlowCells {
  return { kind: (x, y, z) => liquidKindOfValue(value(x, y, z)), material: (x, y, z) => value(x, y, z) & MATERIAL_ID_MAX };
}

type Run = readonly [from: number, to: number];

/**
 * The cells of `box` along z at (x, y) that may be liquid, as runs in order: the sweeps for falls and sounding surfaces
 * read a row of cells round the camera every simulation step, and in most of a world no chunk there holds any liquid.
 * Each chunk is asked once.
 */
export function liquidRuns(c: FlowCells, box: CellBox): (x: number, y: number) => readonly Run[] {
  const { chunks } = c;
  if (chunks === undefined) {
    const whole: readonly Run[] = [[box.minZ, box.maxZ]];
    return () => whole;
  }
  const { shift } = chunks;
  const x0 = box.minX >> shift;
  const y0 = box.minY >> shift;
  const layers = (box.maxY >> shift) - y0 + 1;
  const known: (readonly Run[] | undefined)[] = [];
  const runsOf = (cx: number, cy: number): readonly Run[] => {
    const runs: [number, number][] = [];
    for (let cz = box.minZ >> shift; cz <= box.maxZ >> shift; cz++) {
      if (!chunks.mayHold(cx, cy, cz)) continue;
      const from = Math.max(box.minZ, cz << shift);
      const to = Math.min(box.maxZ, ((cz + 1) << shift) - 1);
      const last = runs[runs.length - 1];
      if (last !== undefined && last[1] === from - 1) last[1] = to;
      else runs.push([from, to]);
    }
    return runs;
  };
  return (x, y) => (known[((x >> shift) - x0) * layers + (y >> shift) - y0] ??= runsOf(x >> shift, y >> shift));
}

interface Prepared {
  readonly guides: ReadonlyArray<{ readonly index: CourseIndex; readonly speed: number; readonly falloff: number }>;
  readonly scales: ReadonlyMap<number, number>;
  readonly defaultScale: number;
}

const prepared = new WeakMap<FlowField, Prepared>();

function prepare(f: FlowField): Prepared {
  let p = prepared.get(f);
  if (p !== undefined) return p;
  const scales = new Map<number, number>();
  for (let i = 0; i + 1 < f.scales.length; i += 2) scales.set(f.scales[i]!, f.scales[i + 1]!);
  p = { guides: f.guides.map((g) => ({ index: courseIndex(g.course, g.falloff), speed: g.speed, falloff: g.falloff })), scales, defaultScale: f.defaultScale };
  prepared.set(f, p);
  return p;
}

/** A liquid material's speed scale in a field. */
export function flowScaleOf(f: FlowField | null, material: number): number {
  if (f === null) return 1;
  const p = prepare(f);
  return p.scales.get(material) ?? p.defaultScale;
}

/** m/s in a vertex's steps (i8, rounded, held to its range). */
export const flowSteps = (v: number): number => Math.max(-127, Math.min(127, Math.round(v * LIQUID_FLOW_STEPS_PER_MS)));

const S = SHAPE_FULL;

/** The top (whole steps from row 0) of liquid cell (x, y, z), or null: it is not liquid, or something closes it above. */
export function liquidTopOf(c: FlowCells, x: number, y: number, z: number): number | null {
  const k = c.kind(x, y, z);
  if (k <= 0) return null;
  if (k < S) return y * S + k;
  const over = c.kind(x, y + 1, z);
  return over === LIQUID_OPEN || over === LIQUID_GROUND ? (y + 1) * S : null;
}

/** A column's surface by row y: the highest top among rows y + 1, y and y − 1 (null: none, a shore or ground). */
function surfaceNear(c: FlowCells, x: number, y: number, z: number): number | null {
  for (let r = y + 1; r >= y - 1; r--) {
    const t = liquidTopOf(c, x, r, z);
    if (t !== null) return t;
  }
  return null;
}

const NEAR: CourseNear = { d: 0, y: 0, half: 0, tx: 0, tz: 0 };

/**
 * The flow (vertex steps x, y, z into `out`) at corner (cx, cz) of a top or bottom in row `y` standing `height` whole
 * steps from row 0, of liquid `material`: the guides', then the slope's share no guide covers, scaled by the liquid's
 * speed scale.
 */
export function cornerFlow(c: FlowCells, f: FlowField | null, cx: number, y: number, cz: number, height: number, material: number, out: number[]): void {
  const m = VOXEL_SIZE_M;
  let fx = 0;
  let fz = 0;
  let w = 0;
  if (f !== null && f.guides.length > 0) {
    const px = cx * m;
    const pz = cz * m;
    const py = (height / S) * m;
    for (const g of prepare(f).guides) {
      if (!courseNearest(g.index, px, pz, NEAR) || Math.abs(py - NEAR.y) > FLOW_GUIDE_DEPTH_M) continue;
      const past = NEAR.d - NEAR.half;
      const wt = past <= 0 ? 1 : g.falloff > 0 ? Math.max(0, 1 - past / g.falloff) : 0;
      if (wt <= 0) continue;
      fx += wt * g.speed * NEAR.tx;
      fz += wt * g.speed * NEAR.tz;
      w += wt;
    }
  }
  if (w < 1) {
    // The four cells meeting at the corner: (cx − 1, cz − 1), (cx, cz − 1), (cx − 1, cz), (cx, cz).
    const a = surfaceNear(c, cx - 1, y, cz - 1);
    const b = surfaceNear(c, cx, y, cz - 1);
    const d = surfaceNear(c, cx - 1, y, cz);
    const e = surfaceNear(c, cx, y, cz);
    let gx = 0;
    let nx = 0;
    if (a !== null && b !== null) {
      gx += b - a;
      nx++;
    }
    if (d !== null && e !== null) {
      gx += e - d;
      nx++;
    }
    let gz = 0;
    let nz = 0;
    if (a !== null && d !== null) {
      gz += d - a;
      nz++;
    }
    if (b !== null && e !== null) {
      gz += e - b;
      nz++;
    }
    // Steps a cell over S steps a cell: metres a metre.
    const share = (1 - Math.min(1, w)) * FLOW_SLOPE_MS;
    if (nx > 0 && gx !== 0) fx -= (share * gx) / (nx * S);
    if (nz > 0 && gz !== 0) fz -= (share * gz) / (nz * S);
  }
  const k = flowScaleOf(f, material);
  out[0] = flowSteps(fx * k);
  out[1] = 0;
  out[2] = flowSteps(fz * k);
}

/** The speed (m/s) a fall has `drop` metres under its lip. */
export const fallSpeed = (drop: number): number => Math.sqrt(FALL_LIP_MS * FALL_LIP_MS + 2 * FALL_GRAVITY_MS2 * Math.max(0, drop));

/** The flow (vertex steps into `out`) of a fall's side facing (dx, dz), `drop` whole steps under its lip, of liquid `material`. */
export function fallFlow(f: FlowField | null, dx: number, dz: number, drop: number, material: number, out: number[]): void {
  const k = flowScaleOf(f, material);
  out[0] = flowSteps(dx * FALL_LIP_MS * k);
  out[1] = flowSteps(-fallSpeed((drop / S) * VOXEL_SIZE_M) * k);
  out[2] = flowSteps(dz * FALL_LIP_MS * k);
}

/** The flow at a point and the surface it was read at. */
export interface LiquidFlowAnswer {
  /** m/s, x, y and z (a surface's flow: y is 0). */
  readonly flow: readonly [number, number, number];
  /** The surface's height over the point (metres). */
  readonly surface: number;
  readonly material: number;
}

/**
 * The flow at point (x, y, z) (metres) in a liquid: the surface over it, followed up its column, and the blend of
 * that cell's four corners ({@link cornerFlow}, the values the liquid part's top carries), or null where the point is
 * not in a liquid or its liquid is closed over.
 */
export function liquidFlowAt(c: FlowCells, f: FlowField | null, x: number, y: number, z: number): LiquidFlowAnswer | null {
  const m = VOXEL_SIZE_M;
  const ix = Math.floor(x / m);
  const iz = Math.floor(z / m);
  let r = Math.floor(y / m);
  if (c.kind(ix, r, iz) <= 0) return null;
  let top = liquidTopOf(c, ix, r, iz);
  for (let i = 0; top === null && i < FLOW_SURFACE_SEARCH_CELLS; i++) {
    if (c.kind(ix, r + 1, iz) <= 0) return null;
    r++;
    top = liquidTopOf(c, ix, r, iz);
  }
  if (top === null) return null;
  const material = c.material(ix, r, iz);
  const q: number[][] = [];
  for (const [cx, cz] of [[ix, iz], [ix + 1, iz], [ix + 1, iz + 1], [ix, iz + 1]] as const) {
    const o = [0, 0, 0];
    cornerFlow(c, f, cx, r, cz, top, material, o);
    q.push(o);
  }
  const u = x / m - ix;
  const v = z / m - iz;
  const blend = (a: number): number => ((q[0]![a]! * (1 - u) + q[1]![a]! * u) * (1 - v) + (q[3]![a]! * (1 - u) + q[2]![a]! * u) * v) / LIQUID_FLOW_STEPS_PER_MS;
  return { flow: [blend(0), blend(1), blend(2)], surface: (top / S) * m, material };
}

/** Where a liquid pours over an edge: one run of lip cells along a side. */
export interface FallPoint {
  /** The middle of the lip's edge at the surface (metres). */
  readonly at: readonly [number, number, number];
  /** The way it pours (x, z: one of the four sides). */
  readonly normal: readonly [number, number];
  /** Metres along the lip. */
  readonly width: number;
  /** Metres from the surface to its foot (the mean along the lip; {@link FALL_SEARCH_CELLS} at most). */
  readonly height: number;
  /** m/s at its foot, the liquid's speed scale with it. */
  readonly speed: number;
  readonly material: number;
}

/** The first row under (x, y, z) holding ground (closed or under the surface), looked for `depth` rows down (y − depth − 1: none). */
function groundUnder(c: FlowCells, x: number, y: number, z: number, depth: number): number {
  for (let d = 1; d <= depth; d++) {
    const k = c.kind(x, y - d, z);
    if (k === LIQUID_CLOSED || k === LIQUID_GROUND) return y - d;
  }
  return y - depth - 1;
}

/** The top (whole steps) of the first cell under (x, y, z) that is not open (looked for {@link FALL_SEARCH_CELLS} rows down). */
function footUnder(c: FlowCells, x: number, y: number, z: number): number {
  for (let d = 1; d <= FALL_SEARCH_CELLS; d++) {
    const k = c.kind(x, y - d, z);
    if (k === LIQUID_OPEN) continue;
    return k > 0 ? (y - d) * S + k : (y - d + 1) * S;
  }
  return (y - FALL_SEARCH_CELLS) * S;
}

const SIDES: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/**
 * The fall points of the liquid cells inside `box` (world cells): a surface cell (one with a top) beside an open cell
 * whose column has no ground as high as its own (the liquid part's pour, looked for {@link FALL_SEARCH_CELLS} down),
 * runs of them along a side in one row and material made one point. Sorted by side, then row, then along the lip.
 */
export function fallPointsIn(c: FlowCells, f: FlowField | null, box: CellBox): FallPoint[] {
  const m = VOXEL_SIZE_M;
  const out: FallPoint[] = [];
  // Lips by side, then by their plane (the side's coordinate and row), with their place along it. Each cell's top is
  // read once for all four sides.
  const bySide = SIDES.map(() => new Map<string, Array<{ along: number; top: number; foot: number; material: number }>>());
  const runs = liquidRuns(c, box);
  for (let x = box.minX; x <= box.maxX; x++) for (let y = box.minY; y <= box.maxY; y++) for (const [from, to] of runs(x, y)) for (let z = from; z <= to; z++) {
    const top = liquidTopOf(c, x, y, z);
    if (top === null) continue;
    let own: number | null = null;
    for (let side = 0; side < SIDES.length; side++) {
      const [dx, dz] = SIDES[side]!;
      if (c.kind(x + dx, y, z + dz) !== LIQUID_OPEN) continue;
      own ??= groundUnder(c, x, y, z, FALL_SEARCH_CELLS);
      if (groundUnder(c, x + dx, y, z + dz, FALL_SEARCH_CELLS) >= own) continue;
      const plane = dx !== 0 ? x : z;
      const key = `${plane},${y}`;
      const lips = bySide[side]!;
      let list = lips.get(key);
      if (list === undefined) lips.set(key, (list = []));
      list.push({ along: dx !== 0 ? z : x, top, foot: footUnder(c, x + dx, y, z + dz), material: c.material(x, y, z) });
    }
  }
  for (let side = 0; side < SIDES.length; side++) {
    const [dx, dz] = SIDES[side]!;
    const lips = bySide[side]!;
    const keys = [...lips.keys()].map((k) => k.split(',').map(Number) as [number, number]).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    for (const [plane, y] of keys) {
      const list = lips.get(`${plane},${y}`)!.sort((a, b) => a.along - b.along);
      for (let i = 0; i < list.length; ) {
        let j = i + 1;
        while (j < list.length && list[j]!.along === list[j - 1]!.along + 1 && list[j]!.material === list[i]!.material) j++;
        const run = list.slice(i, j);
        const a0 = run[0]!.along;
        const a1 = run[run.length - 1]!.along + 1;
        let drop = 0;
        let topSum = 0;
        for (const l of run) {
          drop += l.top - l.foot;
          topSum += l.top;
        }
        const height = (drop / run.length / S) * m;
        const edge = (dx > 0 || dz > 0 ? plane + 1 : plane) * m;
        const mid = ((a0 + a1) / 2) * m;
        const at: [number, number, number] = dx !== 0 ? [edge, (topSum / run.length / S) * m, mid] : [mid, (topSum / run.length / S) * m, edge];
        const material = run[0]!.material;
        out.push({ at, normal: [dx, dz], width: (a1 - a0) * m, height, speed: fallSpeed(height) * flowScaleOf(f, material), material });
        i = j;
      }
    }
  }
  return out;
}

/**
 * The field as a worker in charge of the cells of `box` (world cells, inclusive) needs it: each guide cut to the
 * segments that reach the box (within its half width and falloff), in their order; guides reaching none left out.
 * Null: no guide reaches it (the scales alone are kept whenever the field names any).
 */
export function flowFieldNear(f: FlowField | null, box: CellBox): FlowField | null {
  if (f === null) return null;
  const m = VOXEL_SIZE_M;
  const x0 = box.minX * m;
  const x1 = (box.maxX + 1) * m;
  const z0 = box.minZ * m;
  const z1 = (box.maxZ + 1) * m;
  const guides: FlowGuide[] = [];
  for (const g of f.guides) {
    const s = g.course.seg;
    const keep: number[] = [];
    for (let k = 0; k < s.length / COURSE_SEGMENT_FLOATS; k++) {
      const [a, b, c, d] = segmentBox(s, k, g.falloff);
      if (b >= x0 && a <= x1 && d >= z0 && c <= z1) keep.push(k);
    }
    if (keep.length === 0) continue;
    if (keep.length === s.length / COURSE_SEGMENT_FLOATS) {
      guides.push(g);
      continue;
    }
    const seg = new Float64Array(keep.length * COURSE_SEGMENT_FLOATS);
    const order = new Int32Array(keep.length);
    keep.forEach((k, i) => {
      seg.set(s.subarray(k * COURSE_SEGMENT_FLOATS, (k + 1) * COURSE_SEGMENT_FLOATS), i * COURSE_SEGMENT_FLOATS);
      order[i] = g.course.order[k]!;
    });
    guides.push({ course: { seg, order, cap: g.course.cap }, speed: g.speed, falloff: g.falloff });
  }
  if (guides.length === 0 && f.scales.length === 0 && f.defaultScale === 1) return null;
  return { guides, scales: f.scales, defaultScale: f.defaultScale };
}

/** A key that differs whenever two fields answer differently (a guide's course, speed or falloff, a scale). */
export function flowFieldKey(f: FlowField | null): string {
  if (f === null) return 'none';
  return JSON.stringify([f.defaultScale, f.scales, f.guides.map((g) => [g.speed, g.falloff, g.course.cap, Array.from(g.course.seg), Array.from(g.course.order)])]);
}

/** Each guide's ground box (metres: x0, x1, z0, z1, within its half width and falloff; null: no segment). */
export function flowGuideBox(g: FlowGuide): [number, number, number, number] | null {
  const s = g.course.seg;
  let b: [number, number, number, number] | null = null;
  for (let k = 0; k < s.length / COURSE_SEGMENT_FLOATS; k++) {
    const [a, c, d, e] = segmentBox(s, k, g.falloff);
    b = b === null ? [a, c, d, e] : [Math.min(b[0], a), Math.max(b[1], c), Math.min(b[2], d), Math.max(b[3], e)];
  }
  return b;
}

/** Cells a point over a liquid is looked down from for its surface ({@link liquidColumnAt}: 4 m). */
export const LIQUID_PROBE_CELLS = 8;

/** The liquid of a column at a point ({@link liquidColumnAt}). */
export interface LiquidColumnAnswer extends LiquidFlowAnswer {
  /** The point lies in the liquid's cells (else over its surface, within {@link LIQUID_PROBE_CELLS}). */
  readonly inside: boolean;
  /** The bottom of the liquid under the surface (metres): the floor of its lowest cell over ground or a closed cell. */
  readonly bed: number;
}

/**
 * The liquid at point (x, y, z) (metres): in it ({@link liquidFlowAt}: its surface and flow), else the first liquid
 * under the point within {@link LIQUID_PROBE_CELLS} rows through open cells (a point over a lake reads the lake, a
 * point over ground or under a roof reads nothing); with the bed under that surface. Null where neither.
 */
export function liquidColumnAt(c: FlowCells, f: FlowField | null, x: number, y: number, z: number): LiquidColumnAnswer | null {
  const m = VOXEL_SIZE_M;
  const ix = Math.floor(x / m);
  const iz = Math.floor(z / m);
  const r0 = Math.floor(y / m);
  let inside = c.kind(ix, r0, iz) > 0;
  let at = y;
  if (!inside) {
    let r = r0 - 1;
    for (; r >= r0 - LIQUID_PROBE_CELLS; r--) {
      const k = c.kind(ix, r, iz);
      if (k > 0) break;
      if (k !== LIQUID_OPEN) return null;
    }
    if (r < r0 - LIQUID_PROBE_CELLS) return null;
    // Read the surface from inside the liquid cell found.
    at = (r + 0.5) * m;
  }
  const w = liquidFlowAt(c, f, x, at, z);
  if (w === null) return null;
  // A point in a partly filled cell over the liquid's top is over it, not in it.
  if (inside && y >= w.surface) inside = false;
  let b = Math.floor((w.surface - 1e-9) / m);
  for (let i = 0; i < FLOW_SURFACE_SEARCH_CELLS && c.kind(ix, b - 1, iz) > 0; i++) b--;
  return { ...w, inside, bed: b * m };
}
