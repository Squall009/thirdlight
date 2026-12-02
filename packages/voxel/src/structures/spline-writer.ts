/**
 * Roads, paths and rivers along a spline, written into the world grid
 * (world-writer.ts): a pure function of the spline's sampled course and the
 * ground under it, a chunk at a time.
 *
 * The course is a line through samples (world metres: x, y, z and the width
 * there), each column of cells measured to its nearest segment, so a bend
 * keeps its full width and an open end stops square at its last point. In a
 * column within half the width of the course:
 * - **a road or a path**: its surface at the course's height (the top cell
 *   filled to it, the 16 fill levels), one cell of the surface material, the
 *   bed's depth of bed material under it, and `clear` metres of air above;
 * - **a river**: liquid from {@link RIVER_SINK_M} under the course's height
 *   down its depth (the top cell to its share) over its bed: the ground's
 *   cells (the bed's material, a cell of it under the surface, where it has
 *   one) filled to a profile of the distance from the course's line, flat at
 *   the depth, rising to the water's surface at the half width and on past
 *   it over the bank, so the bank is a slope whose cells are filled to their
 *   share and the soft ground rounds the waterline along the course's curve,
 *   never along the cells' rows; `clear` of air above. Past the half width,
 *   within {@link RIVER_BANK_REACH_M}, ground over that rising line is cut
 *   to it. Where a river runs inside the reach of a water body it meets
 *   (`bodies`), its cells under the body's level are written as the body's
 *   liquid at that level, so the two join and the body takes them as its
 *   own. Its bank is written wet (water/bank.ts): in each column within a
 *   cell past its half width, the solid cells from the water's surface up,
 *   most at the waterline and fading over `BANK_WET_HEIGHT_M`.
 * Past the half width, within the shoulder's width, the ground is brought to
 * the course by the shoulder's slope: ground above the line rising from the
 * edge is cut away and open cells under the line falling from it are filled
 * (with the ground's material where the fill meets it), so a road on a bank
 * or in a cutting meets the ground it crosses. A shoulder reaches no
 * further than its width times its slope up or down; ground past that is
 * left as it is. Over the roadway the same cut reaches as high, and the
 * same fill runs under the bed.
 *
 * Nothing it writes is reported in metres: callers give the samples in
 * world metres and read cells.
 */
import { CellDelta } from '../cell-delta';
import { cellInWorld, WORLD_CELL_MAX_XZ, WORLD_CELL_MAX_Y, WORLD_CELL_MIN_XZ, WORLD_CELL_MIN_Y, VOXEL_SIZE_M, type ChunkCoord, type ChunkGrid } from '../coords';
import { recordValue, SHAPE_FULL, valueMaterial, valueRole, valueShape, valueWetness, VOXEL_ROLE } from '../record';
import { isMediumRole } from '../role-traits';
import type { CellBox } from '../stroke';
import { BANK_WET_HEIGHT_M, bankWetness, wetsAsBank, withWetness } from '../water/bank';
import { fillShapeAt, liquidValue } from '../water/level-fill';
import { COURSE_BUCKET_M, COURSE_SEGMENT_FLOATS, courseIndex, courseNearest, courseSegments, segmentBox, type CourseIndex, type CourseNear } from './course';
import type { GeneratedDefinition } from './generator';
import type { GroundReader, WorldWriter } from './world-writer';

/** What a spline writes. */
export const SPLINE_VOXEL_KINDS = ['road', 'path', 'river'] as const;
export type SplineVoxelKind = (typeof SPLINE_VOXEL_KINDS)[number];

/** A water body a river meets: its level and reach in metres, its seed's column in metres, its liquid. */
export interface SplineBodyMeet {
  readonly level: number;
  readonly material: number;
  readonly seed: readonly [number, number];
  readonly reach: number;
}

/** The writer's definition: the spline's `voxels` section resolved, its course sampled (see the module's comment). */
export interface SplineVoxelDefinition extends GeneratedDefinition {
  readonly kind: SplineVoxelKind;
  /** The surface's (road, path) or the liquid's (river) voxel material. */
  readonly material: number;
  /** Under a road: its depth (metres); under a river: its material, one cell. Null: none. */
  readonly bed: { readonly material: number; readonly depth: number } | null;
  /** A river's depth (metres). */
  readonly depth: number;
  readonly shoulder: { readonly width: number; readonly slope: number } | null;
  /** Metres of air above the course (0: none). */
  readonly clear: number;
  /** x, y, z, width per sample (world metres), along the course. */
  readonly samples: readonly number[];
  readonly closed: boolean;
  /** The water bodies whose reach the course meets (rivers only). */
  readonly bodies: readonly SplineBodyMeet[];
}

/** The spline writer's version: moves whenever what it writes changes. */
export const SPLINE_WRITER_VERSION = 3;

/**
 * How far a river's surface lies under its course (metres): the course is the bank's top, and a waterline
 * level with flat banks has no crossing for the ground to draw, so it would follow the cells' rows.
 */
export const RIVER_SINK_M = 0.25;
/** A river bank's rise a metre across, from a cell under the surface to the bank's top: gentle enough that the ground stays a height field over it. */
export const RIVER_BANK_SLOPE = 0.5;
/** The channel's slope under that, down to the bed (rise a metre across). */
const RIVER_BED_SLOPE = 1;
/** How far past its half width a river cuts its bank down to the rising line (metres). */
export const RIVER_BANK_REACH_M = 1;

/**
 * A river's ground height (cells) at `e` cells past its half width (negative inside), its surface at `w` and its
 * bed at `b`: one line through the surface at the half width a cell either side, steeper under that to the bed.
 */
function riverProfile(e: number, w: number, b: number): number {
  if (e >= -1) return Math.max(b, w + e * RIVER_BANK_SLOPE);
  return Math.max(b, w - RIVER_BANK_SLOPE + (e + 1) * RIVER_BED_SLOPE);
}

interface Course extends CourseIndex {
  /** The cells it can write or read (null: none). */
  readonly box: CellBox | null;
  /** Per bucket, the lowest and highest course height of its segments (metres). */
  readonly heights: Map<number, [number, number]>;
}

const courses = new WeakMap<SplineVoxelDefinition, Course>();

function courseOf(def: SplineVoxelDefinition): Course {
  const hit = courses.get(def);
  if (hit !== undefined) return hit;
  const segments = courseSegments(def.samples, def.closed);
  const s = segments.seg;
  const heights = new Map<number, [number, number]>();
  const index = courseIndex(segments, sideReach(def), (key, k) => {
    const o = k * COURSE_SEGMENT_FLOATS;
    const lo = Math.min(s[o + 4]!, s[o + 5]!);
    const hi = Math.max(s[o + 4]!, s[o + 5]!);
    const h = heights.get(key);
    if (h === undefined) heights.set(key, [lo, hi]);
    else {
      h[0] = Math.min(h[0], lo);
      h[1] = Math.max(h[1], hi);
    }
  });
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const segs = s.length / COURSE_SEGMENT_FLOATS;
  for (let k = 0; k < segs; k++) {
    const [x0, x1, z0, z1] = segmentBox(s, k, index.reach);
    const o = k * COURSE_SEGMENT_FLOATS;
    minX = Math.min(minX, x0);
    maxX = Math.max(maxX, x1);
    minZ = Math.min(minZ, z0);
    maxZ = Math.max(maxZ, z1);
    minY = Math.min(minY, s[o + 4]!, s[o + 5]!);
    maxY = Math.max(maxY, s[o + 4]!, s[o + 5]!);
  }
  let box: CellBox | null = null;
  const c = VOXEL_SIZE_M;
  const { up: reachUp, down: reachDown } = vertical(def);
  if (segs > 0) {
    box = {
      minX: Math.max(WORLD_CELL_MIN_XZ, Math.floor(minX / c)),
      maxX: Math.min(WORLD_CELL_MAX_XZ, Math.floor(maxX / c)),
      minZ: Math.max(WORLD_CELL_MIN_XZ, Math.floor(minZ / c)),
      maxZ: Math.min(WORLD_CELL_MAX_XZ, Math.floor(maxZ / c)),
      minY: Math.max(WORLD_CELL_MIN_Y, Math.floor((minY - reachDown) / c) - 1),
      maxY: Math.min(WORLD_CELL_MAX_Y, Math.ceil((maxY + reachUp) / c) + 1),
    };
    if (box.minX > box.maxX || box.minZ > box.maxZ || box.minY > box.maxY) box = null;
  }
  const out: Course = { ...index, box, heights };
  courses.set(def, out);
  return out;
}

/** How far past its half width the course writes or reads (metres): its shoulder, or a river's wet bank. */
const sideReach = (def: SplineVoxelDefinition): number => Math.max(def.shoulder?.width ?? 0, def.kind === 'river' ? Math.max(VOXEL_SIZE_M, RIVER_BANK_REACH_M) : 0);

/** How far above and below the course it writes or reads (metres). */
function vertical(def: SplineVoxelDefinition): { up: number; down: number } {
  return { up: Math.max(def.clear, shoulderRise(def), def.kind === 'river' ? BANK_WET_HEIGHT_M : 0), down: (def.kind === 'river' ? def.depth + RIVER_SINK_M : 0) + (def.bed?.depth ?? 0) + VOXEL_SIZE_M * 2 + shoulderRise(def) };
}

/** The chunks of the world grid the course can write or read: each bucket it crosses, over the heights there. */
function courseChunks(def: SplineVoxelDefinition, grid: ChunkGrid): ChunkCoord[] {
  const course = courseOf(def);
  if (course.box === null) return [];
  const c = VOXEL_SIZE_M;
  const s = grid.shift;
  const { up, down } = vertical(def);
  const out = new Map<string, ChunkCoord>();
  for (const [key, [lo, hi]] of course.heights) {
    const bx = Math.floor(key / 65536) - 32768;
    const bz = (key % 65536) - 32768;
    const x0 = Math.max(course.box.minX, Math.floor((bx * COURSE_BUCKET_M) / c));
    const x1 = Math.min(course.box.maxX, Math.floor(((bx + 1) * COURSE_BUCKET_M) / c) - 1);
    const z0 = Math.max(course.box.minZ, Math.floor((bz * COURSE_BUCKET_M) / c));
    const z1 = Math.min(course.box.maxZ, Math.floor(((bz + 1) * COURSE_BUCKET_M) / c) - 1);
    const y0 = Math.max(course.box.minY, Math.floor((lo - down) / c) - 1);
    const y1 = Math.min(course.box.maxY, Math.ceil((hi + up) / c) + 1);
    if (x0 > x1 || z0 > z1 || y0 > y1) continue;
    for (let cx = x0 >> s; cx <= x1 >> s; cx++) for (let cz = z0 >> s; cz <= z1 >> s; cz++) for (let cy = y0 >> s; cy <= y1 >> s; cy++) out.set(`${cx},${cy},${cz}`, { cx, cy, cz });
  }
  return [...out.values()].sort((a, b) => a.cx - b.cx || a.cz - b.cz || a.cy - b.cy);
}

/** Whether a cell's column lies within a body's reach. */
function within(b: SplineBodyMeet, x: number, z: number): boolean {
  const dx = (x + 0.5) * VOXEL_SIZE_M - b.seed[0];
  const dz = (z + 0.5) * VOXEL_SIZE_M - b.seed[1];
  return dx * dx + dz * dz <= b.reach * b.reach;
}

/** How far a shoulder reaches up or down from the course (metres). */
const shoulderRise = (def: SplineVoxelDefinition): number => (def.shoulder === null ? 0 : def.shoulder.width * def.shoulder.slope);

/** Ground the shoulders cut and fill against: not air and not liquid. */
const solid = (v: number): boolean => v !== 0 && !isMediumRole(valueRole(v));

/** One column's writes, rows ascending (cells; 0 is air). */
class Column {
  readonly rows: number[] = [];
  readonly values: number[] = [];
  put(row: number, v: number): void {
    const i = this.rows.indexOf(row);
    if (i >= 0) this.values[i] = v;
    else {
      this.rows.push(row);
      this.values.push(v);
    }
  }
  clear(): void {
    this.rows.length = 0;
    this.values.length = 0;
  }
  /** The value written at a row (undefined: none). */
  at(row: number): number | undefined {
    const i = this.rows.indexOf(row);
    return i < 0 ? undefined : this.values[i];
  }
}

function writeColumn(def: SplineVoxelDefinition, near: CourseNear, x: number, z: number, ground: GroundReader, col: Column): void {
  const c = VOXEL_SIZE_M;
  const top = near.y / c;
  const inside = near.d <= near.half;
  const sh = def.shoulder;
  const rise = shoulderRise(def) / c;
  const row = (y: number): number => Math.floor(y);
  // The highest row the course's height reaches into.
  let topRow = Math.ceil(top) - 1;
  if (fillShapeAt(top, topRow) === 0) topRow--;
  const fillFrom = (from: number, lowest: number, line: number): void => {
    // Open cells under `line` from row `from` down to the ground (or `lowest`): filled with what they meet.
    let meet = -1;
    let r = from;
    for (; r >= lowest; r--) {
      if (solid(ground.value(x, r, z))) {
        meet = ground.value(x, r, z);
        break;
      }
    }
    const material = meet >= 0 ? valueMaterial(meet) : (def.bed?.material ?? def.material);
    const role = meet >= 0 ? valueRole(meet) : VOXEL_ROLE.terrain;
    for (let k = r + 1; k <= from; k++) {
      const shape = fillShapeAt(line, k);
      if (shape === 0) continue;
      const g = ground.value(x, k, z);
      if (solid(g) && valueShape(g) >= shape) continue;
      col.put(k, recordValue(material, role, shape, 0));
    }
  };
  if (inside) {
    let bottom: number;
    if (def.kind === 'river') {
      const w = top - RIVER_SINK_M / c;
      let wRow = Math.ceil(w) - 1;
      if (fillShapeAt(w, wRow) === 0) wRow--;
      // Where a water body it meets reaches, the channel is as deep as the river all across, its bed in whole cells:
      // the body's water meets the river there, and a bank or a bed's share raised into it would take the body's cells.
      const met = def.bodies.some((b) => within(b, x, z) && b.level / c > w - def.depth / c);
      const g = met ? Math.floor(w - def.depth / c) : riverProfile((near.d - near.half) / c, w, w - def.depth / c);
      // The cell the bed's surface lies in is ground to its share, of the bed's material or the ground's met under it.
      let floor = Math.ceil(g) - 1;
      if (fillShapeAt(g, floor) === 0) floor--;
      let meet = -1;
      for (let r = floor; r >= floor - 2; r--) {
        if (solid(ground.value(x, r, z))) {
          meet = ground.value(x, r, z);
          break;
        }
      }
      // With neither a bed nor ground under it, the liquid runs down into that cell, as deep as the river.
      let lowest = floor;
      bottom = floor;
      if (def.bed !== null || meet >= 0) {
        const material = def.bed?.material ?? valueMaterial(meet);
        const role = def.bed !== null ? VOXEL_ROLE.terrain : valueRole(meet);
        col.put(floor, recordValue(material, role, fillShapeAt(g, floor), 0));
        if (def.bed !== null) col.put(--bottom, recordValue(material, role, SHAPE_FULL, 0));
        lowest = floor + 1;
      }
      for (let r = lowest; r <= wRow; r++) col.put(r, liquidValue(def.material, fillShapeAt(w, r)));
      for (const b of def.bodies) {
        if (!within(b, x, z)) continue;
        const level = b.level / c;
        for (let r = lowest; r <= wRow; r++) {
          const shape = fillShapeAt(level, r);
          if (shape > 0) col.put(r, liquidValue(b.material, shape));
        }
      }
      // Over the water up to the course: the ground cut away (the bank's top stands that much over the surface); a
      // body's water there is the body's.
      for (let r = wRow + 1; r <= topRow; r++) if (solid(ground.value(x, r, z))) col.put(r, 0);
    } else {
      const surfaceBottom = row(top - 1);
      for (let r = surfaceBottom; r <= topRow; r++) col.put(r, recordValue(def.material, VOXEL_ROLE.terrain, fillShapeAt(top, r), 0));
      bottom = surfaceBottom;
      const bedRows = def.bed === null ? 0 : Math.round(def.bed.depth / c);
      for (let k = 0; k < bedRows; k++) col.put(--bottom, recordValue(def.bed!.material, VOXEL_ROLE.terrain, SHAPE_FULL, 0));
    }
    // Air above the course: `clear`, or as high as the shoulders cut where they do.
    const up = Math.max(def.clear / c, rise);
    for (let r = topRow + 1; r <= Math.ceil(top + up) - 1; r++) if (ground.value(x, r, z) !== 0) col.put(r, 0);
    if (sh !== null && rise > 0) fillFrom(bottom - 1, Math.floor(top - rise), bottom);
    return;
  }
  if (sh === null) {
    if (def.kind === 'river') riverBank(def, near, x, z, ground, col);
    return;
  }
  const e = (near.d - near.half) / c;
  const cut = top + e * sh.slope;
  const bank = top - e * sh.slope;
  const up = Math.max(def.clear / c, rise);
  // Cut: ground above the line rising from the edge, as high as the shoulder reaches.
  for (let r = Math.floor(cut); r <= Math.ceil(top + up) - 1; r++) {
    const g = ground.value(x, r, z);
    if (!solid(g)) continue;
    const shape = fillShapeAt(cut, r);
    if (shape === 0) col.put(r, 0);
    else if (shape < valueShape(g)) col.put(r, recordValue(valueMaterial(g), valueRole(g), shape, valueWetness(g)));
  }
  // Fill: open cells under the line falling from the edge, down to the ground or as low as the shoulder reaches.
  if (bank > top - rise) fillFrom(Math.ceil(bank) - 1, Math.floor(top - rise), bank);
  // The bank as the shoulder left it, cut to the river's profile and wet.
  if (def.kind === 'river') riverBank(def, near, x, z, ground, col);
}

/**
 * A river's bank in a column past its half width: within {@link RIVER_BANK_REACH_M}, the solid cells (as written,
 * else the ground's) over the river's profile cut to it, where the column's ground ends within the course's reach up
 * (a bank rising further is left whole: cutting under it would hollow it); then, within a cell, wet.
 */
function riverBank(def: SplineVoxelDefinition, near: CourseNear, x: number, z: number, ground: GroundReader, col: Column): void {
  const c = VOXEL_SIZE_M;
  const past = near.d - near.half;
  const w = near.y / c - RIVER_SINK_M / c;
  const value = (r: number): number => col.at(r) ?? ground.value(x, r, z);
  if (past <= RIVER_BANK_REACH_M) {
    const line = riverProfile(past / c, w, -Infinity);
    const over = Math.ceil(near.y / c + vertical(def).up / c);
    if (!solid(value(over))) {
      for (let r = Math.floor(line); r < over; r++) {
        const v = value(r);
        if (!solid(v)) continue;
        const shape = fillShapeAt(line, r);
        if (shape === 0) col.put(r, 0);
        else if (shape < valueShape(v)) col.put(r, recordValue(valueMaterial(v), valueRole(v), shape, valueWetness(v)));
      }
    }
  }
  if (past <= VOXEL_SIZE_M) wetBank(w * c, x, z, ground, col);
}

/** A river's bank in a column beside it: its solid cells (as written, else the ground's) from the water's surface up (metres), wet by their height over it. */
function wetBank(surface: number, x: number, z: number, ground: GroundReader, col: Column): void {
  const c = VOXEL_SIZE_M;
  for (let r = Math.floor(surface / c); ; r++) {
    const w = bankWetness(r * c - surface);
    if (w === 0) break;
    const v = col.at(r) ?? ground.value(x, r, z);
    if (wetsAsBank(v)) col.put(r, withWetness(v, w));
  }
}

function chunkWrites(def: SplineVoxelDefinition, grid: ChunkGrid, cx: number, cy: number, cz: number, ground: GroundReader, out: CellDelta): void {
  const course = courseOf(def);
  const b = course.box;
  if (b === null) return;
  const s = grid.shift;
  const x0 = cx << s;
  const y0 = cy << s;
  const z0 = cz << s;
  const e = grid.edge;
  if (x0 > b.maxX || x0 + e - 1 < b.minX || z0 > b.maxZ || z0 + e - 1 < b.minZ || y0 > b.maxY || y0 + e - 1 < b.minY) return;
  const near: CourseNear = { d: 0, y: 0, half: 0, tx: 0, tz: 0 };
  const col = new Column();
  const c = VOXEL_SIZE_M;
  for (let lx = 0; lx < e; lx++) {
    for (let lz = 0; lz < e; lz++) {
      const x = x0 + lx;
      const z = z0 + lz;
      if (!courseNearest(course, (x + 0.5) * c, (z + 0.5) * c, near) || near.d > near.half + sideReach(def)) continue;
      col.clear();
      writeColumn(def, near, x, z, ground, col);
      if (col.rows.length === 0) continue;
      const order = col.rows.map((r, i) => i).sort((p, q) => col.rows[p]! - col.rows[q]!);
      for (const i of order) {
        const y = col.rows[i]!;
        if (y < y0 || y >= y0 + e || !cellInWorld(x, y, z)) continue;
        out.push((((lx << s) | lz) << s) | (y - y0), col.values[i]!);
      }
    }
  }
}

/** The spline writer (world-writer.ts's contract). */
export const SPLINE_WRITER: WorldWriter<SplineVoxelDefinition> = {
  kind: 'spline',
  version: SPLINE_WRITER_VERSION,
  box: (def) => courseOf(def).box,
  chunks: courseChunks,
  chunk: chunkWrites,
};
