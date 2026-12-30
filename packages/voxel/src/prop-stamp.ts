/**
 * A model's prop stamp and the one resampler that writes it into a lattice.
 *
 * **The stamp** is made once per model file after its import (and kept in
 * the import cache by the file's digest, never in a project's files, never
 * shipped): a box of {@link PROP_STAMP_CELL_M} cells in the model's own
 * frame, a byte a cell: its cover 0–15 (how much of the cell the drawn
 * model covers, by its fill and its cards' alpha), a solid bit (the cell is
 * part of what collides: the `_COL` parts touch it) and a part bit (which of
 * the object's two stamp materials the cell carries: 0 the solid one, 1 the
 * cover one, so a tree is bark and leaves). The cell is a quarter of a world
 * cell, the 4³ samples props and structure stamps already take.
 *
 * **The resampler** turns one stamp into the 0.5 m cells of a lattice (the
 * world grid, or a structure grid in its own frame) for one placement: a
 * position, a rotation and a scale per axis, never a bucket of scales, so
 * the cells follow the model drawn at that exact transform.
 * - A lattice cell is **whole** (shape 15) where any solid stamp cell, turned
 *   and scaled, overlaps it at all: the overlap of the two boxes, not a point
 *   sample, so a trunk thinner than the samples' spacing still makes a whole
 *   cell in every row it passes (two where it straddles a boundary).
 * - Else its **coverage** is the mean cover of its 4³ sample points (each the
 *   cover of the stamp cell it falls in), rounded, at most 14; 0 writes
 *   nothing.
 * - Its **material** is the part bit most of what made it says: the solid
 *   stamp cells overlapping a whole cell, the samples in non-empty stamp
 *   cells for a partial one; a tie takes the solid material.
 * Pure and deterministic: a cell's value depends on the stamp and the
 * placement alone, so chunks and placements may be written in any order,
 * and in a worker, to the same bytes.
 */
import { localIndex, VOXEL_SIZE_M, type ChunkGrid } from './coords';
import type { DenseChunk } from './dense-chunk';
import { strongerProp } from './prop-overlay';
import { PROP_SAMPLES_PER_AXIS } from './prop-coverage';
import { MATERIAL_ID_MAX, recordValue, SHAPE_FULL, valueMaterial, valueRole, valueShape, VOXEL_ROLE } from './record';

/** The stamp's format; a stamp of another version is made again from the model file. */
export const PROP_STAMP_VERSION = 1;

/** Edge of a stamp cell in metres: a world cell's sample spacing. */
export const PROP_STAMP_CELL_M = VOXEL_SIZE_M / PROP_SAMPLES_PER_AXIS;

/** A stamp cell's cover bits (0 … 15). */
export const PROP_STAMP_COVER_MASK = 0x0f;
/** A stamp cell's solid bit: the cell is part of what collides. */
export const PROP_STAMP_SOLID = 0x10;
/** A stamp cell's part bit: it carries the cover material (clear: the solid material). */
export const PROP_STAMP_PART = 0x20;
const RESERVED = 0xc0;

/** Most cells one stamp's box holds (a byte each): a 32 × 32 × 16 m model at 0.125 m is half of it. */
export const PROP_STAMP_CELLS_MAX = 2 ** 24;

/** The most coverage a cell that is not whole takes (15 is a whole cell). */
const PARTIAL_MAX = SHAPE_FULL - 1;

/**
 * A model's stamp: the box of cells `lo` … `lo + size` (in stamp cells of the
 * model's frame: cell i spans i · {@link PROP_STAMP_CELL_M} to the next), a
 * byte a cell at index `(x · size[2] + z) · size[1] + y` (y fastest, as
 * chunks and stamp shapes are).
 */
export interface PropStamp {
  readonly lo: readonly [number, number, number];
  readonly size: readonly [number, number, number];
  readonly cells: Uint8Array;
}

/** A stamp cell's byte from its cover (0 … 15), solid bit and part bit. */
export function propStampCell(cover: number, solid: boolean, part: 0 | 1): number {
  return (cover & PROP_STAMP_COVER_MASK) | (solid ? PROP_STAMP_SOLID : 0) | (part === 1 ? PROP_STAMP_PART : 0);
}

/** Throws unless the stamp's box and cells agree and every byte is one a stamp holds. */
export function checkPropStamp(s: PropStamp): void {
  for (const v of s.lo) if (!Number.isInteger(v) || Math.abs(v) > 2 ** 30) throw new RangeError(`prop stamp corner ${v} is not an integer cell`);
  for (const n of s.size) if (!Number.isInteger(n) || n < 1) throw new RangeError(`prop stamp side ${n} is not a positive integer`);
  const n = s.size[0] * s.size[1] * s.size[2];
  if (n > PROP_STAMP_CELLS_MAX) throw new RangeError(`prop stamp holds ${n} cells, over ${PROP_STAMP_CELLS_MAX}`);
  if (s.cells.length !== n) throw new RangeError(`prop stamp holds ${s.cells.length} cells, its box ${n}`);
  for (let i = 0; i < n; i++) if ((s.cells[i]! & RESERVED) !== 0) throw new RangeError(`prop stamp cell ${i} sets a reserved bit (${s.cells[i]})`);
}

const MAGIC = 0x5350_4c54; // "TLPS" read little-endian
const HEADER = 4 + 2 + 2 + 12 + 12;

/** The stamp's bytes as the import cache keeps them: a header (magic, version, corner, sides) and the cells. */
export function encodePropStamp(s: PropStamp): Uint8Array {
  checkPropStamp(s);
  const out = new Uint8Array(HEADER + s.cells.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, MAGIC, true);
  v.setUint16(4, PROP_STAMP_VERSION, true);
  for (let a = 0; a < 3; a++) {
    v.setInt32(8 + a * 4, s.lo[a]!, true);
    v.setUint32(20 + a * 4, s.size[a]!, true);
  }
  out.set(s.cells, HEADER);
  return out;
}

/** A stamp from its bytes; throws on another format or version, or a malformed stamp. */
export function decodePropStamp(bytes: Uint8Array): PropStamp {
  if (bytes.length < HEADER) throw new RangeError('prop stamp: shorter than its header');
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.getUint32(0, true) !== MAGIC) throw new RangeError('prop stamp: not a prop stamp');
  const version = v.getUint16(4, true);
  if (version !== PROP_STAMP_VERSION) throw new RangeError(`prop stamp: version ${version}, this build reads ${PROP_STAMP_VERSION}`);
  if (v.getUint16(6, true) !== 0) throw new RangeError('prop stamp: reserved header bits set');
  const lo = [0, 1, 2].map((a) => v.getInt32(8 + a * 4, true)) as [number, number, number];
  const size = [0, 1, 2].map((a) => v.getUint32(20 + a * 4, true)) as [number, number, number];
  const n = size[0] * size[1] * size[2];
  if (bytes.length !== HEADER + n) throw new RangeError(`prop stamp: ${bytes.length - HEADER} cell bytes, its box ${n}`);
  const s: PropStamp = { lo, size, cells: bytes.slice(HEADER) };
  checkPropStamp(s);
  return s;
}

/**
 * Where a stamp is placed, in the target lattice's metres (its cell (i, j, k)
 * spans i · cellM to the next): the model's point m lands at
 * `position + rotation · (scale ⊙ m)`. `rotation` is a unit quaternion
 * (x, y, z, w); each scale is non-zero.
 */
export interface PropPlace {
  readonly position: readonly [number, number, number];
  readonly rotation: readonly [number, number, number, number];
  readonly scale: readonly [number, number, number];
}

/** The two voxel materials a placement's cells carry: the solid part's and the cover part's. */
export interface PropStampMaterials {
  readonly solid: number;
  readonly cover: number;
}

/** A placement as the resampler works it: the model → lattice-cells map and its inverse. */
interface Frame {
  /** Model metres → lattice cells: m ↦ A · m + t (A row-major). */
  readonly a: Float64Array;
  readonly t: Float64Array;
  /** Lattice cells → model metres: w ↦ B · (w − t). */
  readonly b: Float64Array;
}

function frameOf(place: PropPlace, cellM: number): Frame {
  const [qx, qy, qz, qw] = place.rotation;
  const ql = Math.hypot(qx, qy, qz, qw);
  if (!(ql > 0) || !Number.isFinite(ql)) throw new RangeError('prop place: rotation is not a quaternion');
  const x = qx / ql, y = qy / ql, z = qz / ql, w = qw / ql;
  // Row-major rotation of the unit quaternion.
  const r = [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
  ];
  for (const s of place.scale) if (!Number.isFinite(s) || s === 0) throw new RangeError(`prop place: scale ${s} is not a non-zero number`);
  for (const p of place.position) if (!Number.isFinite(p)) throw new RangeError(`prop place: position ${p} is not a number`);
  if (!(cellM > 0)) throw new RangeError(`prop place: cell ${cellM} m`);
  const a = new Float64Array(9);
  const b = new Float64Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    a[i * 3 + j] = (r[i * 3 + j]! * place.scale[j]!) / cellM;
    // The inverse of R · S / cellM is S⁻¹ · Rᵀ · cellM.
    b[j * 3 + i] = (r[i * 3 + j]! * cellM) / place.scale[j]!;
  }
  const t = new Float64Array([place.position[0] / cellM, place.position[1] / cellM, place.position[2] / cellM]);
  return { a, t, b };
}

/** The stamp's box (stamp cells lo … lo + size) mapped into lattice cells: the least box holding it. */
function boxOf(stamp: PropStamp, f: Frame): { lo: [number, number, number]; hi: [number, number, number] } {
  const c = PROP_STAMP_CELL_M;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let k = 0; k < 8; k++) {
    const m = [((k & 1 ? stamp.size[0] : 0) + stamp.lo[0]) * c, ((k & 2 ? stamp.size[1] : 0) + stamp.lo[1]) * c, ((k & 4 ? stamp.size[2] : 0) + stamp.lo[2]) * c];
    for (let i = 0; i < 3; i++) {
      const v = f.a[i * 3]! * m[0]! + f.a[i * 3 + 1]! * m[1]! + f.a[i * 3 + 2]! * m[2]! + f.t[i]!;
      min[i] = Math.min(min[i]!, v);
      max[i] = Math.max(max[i]!, v);
    }
  }
  return { lo: min.map((v) => Math.floor(v)) as [number, number, number], hi: max.map((v) => Math.ceil(v)) as [number, number, number] };
}

/**
 * The lattice cells a placed stamp can write (inclusive `lo`, exclusive `hi`),
 * in a lattice of `cellM` cells: the box of the turned and scaled stamp.
 */
export function propStampBox(stamp: PropStamp, place: PropPlace, cellM: number = VOXEL_SIZE_M): { lo: [number, number, number]; hi: [number, number, number] } {
  return boxOf(stamp, frameOf(place, cellM));
}

/**
 * Overlap below this (in lattice cells along a separating axis) is a touch,
 * not an overlap: a stamp cell whose face lies on a lattice cell's face does
 * not make the cell beside it whole through rounding.
 */
const TOUCH = 1e-7;

/**
 * The separating axes of a box of half-axis vectors `u` (lattice cells) and a
 * unit lattice cell: the cell's three, the box's three and their nine crosses,
 * four numbers each (the axis, then the distance of the two centres along it
 * from which they no longer overlap). Every stamp cell of a placement has the
 * same axes. An axis of no length separates nothing and is left out.
 */
function separatingAxes(u: Float64Array): Float64Array {
  const axes: number[] = [];
  const add = (l0: number, l1: number, l2: number): void => {
    const len = Math.abs(l0) + Math.abs(l1) + Math.abs(l2);
    if (len < 1e-12) return;
    const rb = Math.abs(l0 * u[0]! + l1 * u[1]! + l2 * u[2]!) + Math.abs(l0 * u[3]! + l1 * u[4]! + l2 * u[5]!) + Math.abs(l0 * u[6]! + l1 * u[7]! + l2 * u[8]!);
    axes.push(l0, l1, l2, rb + 0.5 * len - TOUCH * len);
  };
  add(1, 0, 0);
  add(0, 1, 0);
  add(0, 0, 1);
  for (let k = 0; k < 3; k++) {
    const a0 = u[k * 3]!, a1 = u[k * 3 + 1]!, a2 = u[k * 3 + 2]!;
    add(a0, a1, a2);
    // The crosses of the cell's axes with this half-axis.
    add(0, -a2, a1);
    add(a2, 0, -a0);
    add(-a1, a0, 0);
  }
  return new Float64Array(axes);
}

/** Whether a box and a unit lattice cell whose centres lie (d0, d1, d2) apart overlap ({@link separatingAxes}). */
function overlaps(axes: Float64Array, d0: number, d1: number, d2: number): boolean {
  for (let k = 0; k < axes.length; k += 4) if (Math.abs(axes[k]! * d0 + axes[k + 1]! * d1 + axes[k + 2]! * d2) >= axes[k + 3]!) return false;
  return true;
}

/** What the resampler asks of a stamp's cells for every placement, worked out once a stamp. */
interface StampFacts {
  /** The solid cells' indices, ascending. */
  readonly solid: Uint32Array;
  /** The solid cells are all of one part: which of them made a cell whole decides nothing. */
  readonly onePart: boolean;
  /** Blocks of {@link COVER_BLOCK}³ cells a side, and how many blocks under each corner hold any cover (a summed table). */
  readonly blocks: readonly [number, number, number];
  readonly covered: Uint32Array;
}
/** Side of the blocks (stamp cells) the empty parts of a stamp are told by. */
const COVER_BLOCK = 4;
const stampFacts = new WeakMap<PropStamp, StampFacts>();
function factsOf(stamp: PropStamp): StampFacts {
  const held = stampFacts.get(stamp);
  if (held !== undefined) return held;
  const solid: number[] = [];
  let parts = 0;
  const [sx, sy, sz] = stamp.size;
  const [bx, by, bz] = [Math.ceil(sx / COVER_BLOCK), Math.ceil(sy / COVER_BLOCK), Math.ceil(sz / COVER_BLOCK)];
  const covered = new Uint32Array((bx + 1) * (by + 1) * (bz + 1));
  const at = (x: number, y: number, z: number): number => (x * (bz + 1) + z) * (by + 1) + y;
  for (let x = 0; x < sx; x++) for (let z = 0; z < sz; z++) for (let y = 0; y < sy; y++) {
    if ((stamp.cells[(x * sz + z) * sy + y]! & PROP_STAMP_COVER_MASK) !== 0) covered[at(Math.floor(x / COVER_BLOCK) + 1, Math.floor(y / COVER_BLOCK) + 1, Math.floor(z / COVER_BLOCK) + 1)] = 1;
  }
  for (let x = 1; x <= bx; x++) for (let z = 1; z <= bz; z++) for (let y = 1; y <= by; y++) {
    covered[at(x, y, z)]! += covered[at(x - 1, y, z)]! + covered[at(x, y - 1, z)]! + covered[at(x, y, z - 1)]! - covered[at(x - 1, y - 1, z)]! - covered[at(x - 1, y, z - 1)]! - covered[at(x, y - 1, z - 1)]! + covered[at(x - 1, y - 1, z - 1)]!;
  }
  for (let i = 0; i < stamp.cells.length; i++) {
    const cell = stamp.cells[i]!;
    if ((cell & PROP_STAMP_SOLID) === 0) continue;
    solid.push(i);
    parts |= (cell & PROP_STAMP_PART) !== 0 ? 2 : 1;
  }
  const made = { solid: new Uint32Array(solid), onePart: parts !== 3, blocks: [bx, by, bz] as const, covered };
  stampFacts.set(stamp, made);
  return made;
}

/**
 * Whether any stamp cell in the box around `m` (stamp cells from the stamp's corner) reaching `r` each way may hold
 * cover: false only where none does.
 */
function mayCover(facts: StampFacts, m0: number, m1: number, m2: number, r: readonly number[]): boolean {
  const [bx, by, bz] = facts.blocks;
  // A cell more each way than the samples reach: rounding never leaves one out.
  const x0 = Math.max(0, Math.floor((m0 - r[0]! - 1) / COVER_BLOCK)), x1 = Math.min(bx, Math.floor((m0 + r[0]! + 1) / COVER_BLOCK) + 1);
  const y0 = Math.max(0, Math.floor((m1 - r[1]! - 1) / COVER_BLOCK)), y1 = Math.min(by, Math.floor((m1 + r[1]! + 1) / COVER_BLOCK) + 1);
  const z0 = Math.max(0, Math.floor((m2 - r[2]! - 1) / COVER_BLOCK)), z1 = Math.min(bz, Math.floor((m2 + r[2]! + 1) / COVER_BLOCK) + 1);
  if (x0 >= x1 || y0 >= y1 || z0 >= z1) return false;
  const t = facts.covered;
  const row = by + 1, sheet = row * (bz + 1);
  const a = x0 * sheet, b = x1 * sheet, c = z0 * row, d = z1 * row;
  return t[b + d + y1]! - t[a + d + y1]! - t[b + c + y1]! - t[b + d + y0]! + t[a + c + y1]! + t[a + d + y0]! + t[b + c + y0]! - t[a + c + y0]! > 0;
}

/** One row of the lattice → model map at each sample along one axis of `clip`: `b · (sample − t)`. */
function sampleSteps(from: number, count: number, t: number, b: number): Float64Array {
  const n = PROP_SAMPLES_PER_AXIS;
  const out = new Float64Array(count * n);
  for (let i = 0; i < count; i++) for (let k = 0; k < n; k++) out[i * n + k] = b * (from + i + (k + 0.5) / n - t);
  return out;
}

/** Lattice cells (inclusive lo, exclusive hi) a resample works over. */
interface Clip {
  readonly lo: readonly [number, number, number];
  readonly hi: readonly [number, number, number];
}

/**
 * The placed stamp's value in each lattice cell of `clip` (0: nothing), index
 * `(x · nz + z) · ny + y` from `clip.lo`.
 */
function resampleClip(stamp: PropStamp, f: Frame, m: PropStampMaterials, clip: Clip): Uint32Array {
  const nx = clip.hi[0] - clip.lo[0], ny = clip.hi[1] - clip.lo[1], nz = clip.hi[2] - clip.lo[2];
  const out = new Uint32Array(Math.max(0, nx * ny * nz));
  if (out.length === 0) return out;
  const solidVotes = new Uint32Array(out.length);
  const coverVotes = new Uint32Array(out.length);
  const whole = new Uint8Array(out.length);
  const [sx, sy, sz] = stamp.size;
  const c = PROP_STAMP_CELL_M;
  // Half-axis vectors of one stamp cell in lattice cells (the same for every cell of the placement).
  const u = new Float64Array(9);
  for (let k = 0; k < 3; k++) for (let i = 0; i < 3; i++) u[k * 3 + i] = f.a[i * 3 + k]! * c * 0.5;
  const reach = [0, 1, 2].map((i) => Math.abs(u[i]!) + Math.abs(u[3 + i]!) + Math.abs(u[6 + i]!));
  const o = [0, 0, 0];
  const axes = separatingAxes(u);
  const facts = factsOf(stamp);
  for (const at of facts.solid) {
    const cell = stamp.cells[at]!;
    const y = at % sy, row = (at - y) / sy, z = row % sz, x = (row - z) / sz;
    const mx = (stamp.lo[0] + x + 0.5) * c, my = (stamp.lo[1] + y + 0.5) * c, mz = (stamp.lo[2] + z + 0.5) * c;
    for (let i = 0; i < 3; i++) o[i] = f.a[i * 3]! * mx + f.a[i * 3 + 1]! * my + f.a[i * 3 + 2]! * mz + f.t[i]!;
    const x0 = Math.max(clip.lo[0], Math.floor(o[0]! - reach[0]!)), x1 = Math.min(clip.hi[0], Math.ceil(o[0]! + reach[0]!));
    const y0 = Math.max(clip.lo[1], Math.floor(o[1]! - reach[1]!)), y1 = Math.min(clip.hi[1], Math.ceil(o[1]! + reach[1]!));
    const z0 = Math.max(clip.lo[2], Math.floor(o[2]! - reach[2]!)), z1 = Math.min(clip.hi[2], Math.ceil(o[2]! + reach[2]!));
    for (let tx = x0; tx < x1; tx++) for (let tz = z0; tz < z1; tz++) for (let ty = y0; ty < y1; ty++) {
      const i = ((tx - clip.lo[0]) * nz + (tz - clip.lo[2])) * ny + (ty - clip.lo[1]);
      if (facts.onePart && whole[i] === 1) continue;
      if (!overlaps(axes, o[0]! - (tx + 0.5), o[1]! - (ty + 0.5), o[2]! - (tz + 0.5))) continue;
      whole[i] = 1;
      if ((cell & PROP_STAMP_PART) !== 0) coverVotes[i]! += 1;
      else solidVotes[i]! += 1;
    }
  }
  const n = PROP_SAMPLES_PER_AXIS;
  const samples = n * n * n;
  // The three parts of each sample's place in the model, by the lattice axis each depends on.
  const steps = [0, 1, 2].map((r) => [sampleSteps(clip.lo[0], nx, f.t[0]!, f.b[r * 3]!), sampleSteps(clip.lo[1], ny, f.t[1]!, f.b[r * 3 + 1]!), sampleSteps(clip.lo[2], nz, f.t[2]!, f.b[r * 3 + 2]!)] as const);
  const [[xx, xy, xz], [yx, yy, yz], [zx, zy, zz]] = steps as [(typeof steps)[number], (typeof steps)[number], (typeof steps)[number]];
  const cells = stamp.cells;
  const [lx, ly, lz] = stamp.lo;
  // How far a lattice cell's samples lie from its middle, in stamp cells along each of the stamp's axes.
  const far = [0, 1, 2].map((r) => (Math.abs(f.b[r * 3]!) + Math.abs(f.b[r * 3 + 1]!) + Math.abs(f.b[r * 3 + 2]!)) / (2 * c));
  // Turned about up alone (a plant, most props): a sample's height in the stamp is its height's alone, and its column its column's.
  const upright = f.b[1] === 0 && f.b[7] === 0 && f.b[3] === 0 && f.b[5] === 0;
  const rows = new Int32Array(upright ? ny * n : 0);
  for (let k = 0; k < rows.length; k++) rows[k] = Math.floor(yy[k]! / c) - ly;
  for (let tx = clip.lo[0]; tx < clip.hi[0]; tx++) for (let tz = clip.lo[2]; tz < clip.hi[2]; tz++) for (let ty = clip.lo[1]; ty < clip.hi[1]; ty++) {
    const i = ((tx - clip.lo[0]) * nz + (tz - clip.lo[2])) * ny + (ty - clip.lo[1]);
    if (whole[i] === 1) {
      out[i] = recordValue(coverVotes[i]! > solidVotes[i]! ? m.cover : m.solid, VOXEL_ROLE.prop, SHAPE_FULL, 0);
      continue;
    }
    const wx = tx + 0.5 - f.t[0]!, wy = ty + 0.5 - f.t[1]!, wz = tz + 0.5 - f.t[2]!;
    if (!mayCover(facts, (f.b[0]! * wx + f.b[1]! * wy + f.b[2]! * wz) / c - lx, (f.b[3]! * wx + f.b[4]! * wy + f.b[5]! * wz) / c - ly, (f.b[6]! * wx + f.b[7]! * wy + f.b[8]! * wz) / c - lz, far)) continue;
    let sum = 0;
    let solid = 0;
    let cover = 0;
    const ax = (tx - clip.lo[0]) * n, ay = (ty - clip.lo[1]) * n, az = (tz - clip.lo[2]) * n;
    if (upright) for (let a = ax; a < ax + n; a++) for (let b = az; b < az + n; b++) {
      const px = Math.floor((xx[a]! + xz[b]!) / c) - lx;
      const pz = Math.floor((zx[a]! + zz[b]!) / c) - lz;
      if (px < 0 || px >= sx || pz < 0 || pz >= sz) continue;
      const column = (px * sz + pz) * sy;
      for (let k = ay; k < ay + n; k++) {
        const py = rows[k]!;
        if (py < 0 || py >= sy) continue;
        const cell = cells[column + py]!;
        const v = cell & PROP_STAMP_COVER_MASK;
        if (v === 0) continue;
        sum += v;
        if ((cell & PROP_STAMP_PART) !== 0) cover++;
        else solid++;
      }
    }
    else for (let a = ax; a < ax + n; a++) for (let b = az; b < az + n; b++) for (let k = ay; k < ay + n; k++) {
      const px = Math.floor((xx[a]! + xy[k]! + xz[b]!) / c) - lx;
      if (px < 0 || px >= sx) continue;
      const pz = Math.floor((zx[a]! + zy[k]! + zz[b]!) / c) - lz;
      if (pz < 0 || pz >= sz) continue;
      const py = Math.floor((yx[a]! + yy[k]! + yz[b]!) / c) - ly;
      if (py < 0 || py >= sy) continue;
      const cell = cells[(px * sz + pz) * sy + py]!;
      const v = cell & PROP_STAMP_COVER_MASK;
      if (v === 0) continue;
      sum += v;
      if ((cell & PROP_STAMP_PART) !== 0) cover++;
      else solid++;
    }
    const shape = Math.min(PARTIAL_MAX, Math.round(sum / samples));
    if (shape > 0) out[i] = recordValue(cover > solid ? m.cover : m.solid, VOXEL_ROLE.prop, shape, 0);
  }
  return out;
}

function checkMaterials(m: PropStampMaterials): void {
  for (const id of [m.solid, m.cover]) if (!Number.isInteger(id) || id < 1 || id > MATERIAL_ID_MAX) throw new RangeError(`prop stamp material ${id} is not a voxel material id`);
}

/**
 * Writes a placed stamp into lattice chunk (cx, cy, cz)'s cells `out` (a prop
 * overlay's chunk: air and prop values), each cell keeping the stronger of
 * what it holds and what the stamp gives ({@link strongerProp}, so the
 * placements of a chunk can be written in any order). Returns the cells the
 * stamp gives a value in this chunk.
 */
export function resamplePropStampInto(out: DenseChunk, grid: ChunkGrid, cx: number, cy: number, cz: number, stamp: PropStamp, place: PropPlace, materials: PropStampMaterials, cellM: number = VOXEL_SIZE_M): number {
  checkMaterials(materials);
  const f = frameOf(place, cellM);
  const box = boxOf(stamp, f);
  const e = grid.edge;
  const lo: [number, number, number] = [Math.max(box.lo[0], cx * e), Math.max(box.lo[1], cy * e), Math.max(box.lo[2], cz * e)];
  const hi: [number, number, number] = [Math.min(box.hi[0], (cx + 1) * e), Math.min(box.hi[1], (cy + 1) * e), Math.min(box.hi[2], (cz + 1) * e)];
  if (lo[0] >= hi[0] || lo[1] >= hi[1] || lo[2] >= hi[2]) return 0;
  const values = resampleClip(stamp, f, materials, { lo, hi });
  const ny = hi[1] - lo[1], nz = hi[2] - lo[2];
  let written = 0;
  for (let x = lo[0]; x < hi[0]; x++) for (let z = lo[2]; z < hi[2]; z++) for (let y = lo[1]; y < hi[1]; y++) {
    const v = values[((x - lo[0]) * nz + (z - lo[2])) * ny + (y - lo[1])]!;
    if (v === 0) continue;
    written++;
    const li = localIndex(grid, x - cx * e, y - cy * e, z - cz * e);
    const had = recordValue(out.material[li]!, out.role[li]!, out.shape[li]!, out.wetness[li]!);
    const keep = strongerProp(had, v);
    out.material[li] = valueMaterial(keep);
    out.role[li] = valueRole(keep);
    out.shape[li] = valueShape(keep);
    out.wetness[li] = 0;
  }
  return written;
}
