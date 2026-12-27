/**
 * The carved break: what is left of the damaged construction cells round a
 * hole, where their material's edge is not square (damage-stages.ts
 * `DamageCut`). A derive unit works it out once; its surface
 * (break-surface.ts), its steel bars (break-bars.ts), the unit's collision
 * and the rays through its cells ({@link CutCells}) all read it, so what is
 * drawn is what is hit.
 *
 * - **What is cut.** A cell says how whole it is, from its integrity. Every
 *   cell of a cut material within one of a cell below 1 is cut, the whole
 *   ones too: the break runs on into them. Air says nothing of itself (it
 *   may always have been open), so a hole's ragged edge is cut out of the
 *   damaged cells round it, from the sides they open to it on. A material
 *   with a square edge is never cut, and its holes are open air here.
 * - **The shape.** A cell holds {@link CHUNKS}³ chunks: places jittered in a
 *   lattice of the world, each standing or gone by how whole the wall is
 *   there and a little noise. The break runs halfway between standing and
 *   gone chunks (the walls of their Voronoi cells), so it is made of flat
 *   facets with sharp creases, as concrete breaks. A standing chunk hangs on
 *   one nearer the whole wall and a gap opens from one nearer the hole
 *   ({@link CHAIN} steps), so nothing floats and no pit stands alone; the
 *   crumbs its points see apart from the rest of a chunk are taken away.
 * - **Its points.** {@link BREAK_STEPS}³ a cut cell, in the middles of its
 *   parts: above 0 in what stands, below 0 in what is gone, never 0; beside
 *   each the nearest chunk of either kind, whose middle plane the break is.
 *
 * Everything is worked out from the values of the world's cells and their
 * world places, within {@link BREAK_REACH} cells, never from where the unit
 * begins: two units that meet find the same points bit for bit. A roof's
 * plane cells (roof-words.ts) are drawn by their planes and never cut.
 */
import { latticeHash4, valueNoise01 } from '@thirdlight/shared';
import type { Neighbourhood } from './assembly';
import { FORM_CUT, FORM_CUT_WHOLE } from './case-forms';
import { DAMAGE_STAGE } from './damage-stages';
import { SURFACE_ISO } from './derived-mesh';
import { cutOf, damageStageOf, pieceTableBindsKits, type PieceTable } from './piece-table';
import { damagedIntegrity, ROLE_BITS, ROLE_MASK, ROLE_SHAPE_DENSITY, ROLE_SHIFT, SHAPE_EMPTY, SHAPE_FULL } from './record';
import { isIntegrityRole, OPEN_ROLE } from './role-traits';

/** Cells round a unit a break is worked out from: a cut cell's points read chunks one cell on, those hang on others within that cell, and each is weighed by the cells round its own. */
export const BREAK_REACH = 3;

/** Points a cut cell and axis. */
export const BREAK_STEPS = 4;
/** Points a cut cell. */
export const BREAK_POINTS = BREAK_STEPS ** 3;

/** Chunks a cell and axis, and a cell. */
const CHUNKS = 3;
const CELL_CHUNKS = CHUNKS ** 3;
/** Steps a chunk may hang on, or a gap open from, before the wall or the hole. */
const CHAIN = 2;
/** Where the wall is this whole a chunk stands by itself, and where it is no more than this one is gone by itself. */
const STANDS = 0.68;
const GONE = 0.3;
/** How far the noise moves what stands: a chunk of its own, and a stretch of wall together. */
const NOISE_CHUNK = 0.17;
const NOISE_WALL = 0.2;
/** Waves of the wall's noise a cell. */
const NOISE_FREQUENCY = 1.1;
/** How whole the open side of a damaged cell counts as, with the wall on its other side: the break opens there. */
const OPEN_SIDE = -0.5;
/** The seeds of a chunk's place, its own noise and the wall's. */
const SEED_PLACE = 0x3c1f;
const SEED_CHUNK = 0x51d7;
const SEED_WALL = 0x6b2d;

/** What {@link CarvedBreak.whole} says of a cell that is not built: open (air, a liquid, an opening, a hole drawn square), or shut (ground). */
export const BREAK_OPEN = -1;
const SHUT = -2;

/** The chunks round a cut cell its points read: its own and one more each way, x then z then y, as cells are ordered. */
const GATHER = CHUNKS + 2;
const GATHERED = GATHER ** 3;
/** Per neighbour (-1, 0, 1 an axis, + 1): the first and last place it takes in {@link GATHER}, and its chunk there. */
const GATHER_FROM = [0, 1, GATHER - 1] as const;
const GATHER_TO = [0, CHUNKS, GATHER - 1] as const;
const GATHER_CHUNK = [CHUNKS - 1, 0, 0] as const;
/** Per point and axis: the first of the three places in {@link GATHER} whose chunks can be nearest. */
const POINT_FROM = Array.from({ length: BREAK_STEPS }, (_, k) => Math.floor(((k + 0.5) / BREAK_STEPS) * CHUNKS));
/** No chunk of that kind near ({@link CarvedBreak.nearest}). */
export const NO_CHUNK = 255;

/** A unit's break. Its arrays are the thread's own, good until the next one is found. */
export interface CarvedBreak {
  readonly n: Neighbourhood;
  readonly table: PieceTable;
  /** The unit's first cell in world cells. */
  readonly origin: readonly [number, number, number];
  /** The unit's own cut cells and the cut ones beside those (padded indices), by slot. */
  readonly cells: readonly number[];
  /** The cut cells further off, to one cell round the unit: cut, but nothing here reads what is left of them. */
  readonly others: readonly number[];
  /** Per padded cell: its slot + 1, 0 where the break does not cut it, or among {@link others}. */
  readonly slots: Int32Array;
  /** Per padded cell: how whole it is where it is built (1 … 0), else {@link BREAK_OPEN} or shut (below that). */
  readonly whole: Float32Array;
  /** {@link BREAK_POINTS} a slot (x · 16 + z · 4 + y): above 0 standing, below 0 gone. */
  readonly points: Float32Array;
  /** Two a point: the nearest standing and the nearest gone chunk, as places of the slot's {@link chunks} ({@link NO_CHUNK}: none near). */
  readonly nearest: Uint8Array;
  /** {@link GATHERED} x, y, z a slot: the places of the chunks its points read, in cells from the cell's corner. */
  readonly chunks: Float32Array;
  /** Per padded cell: its eighths (bit x | y << 1 | z << 2) holding a point that is gone. */
  readonly gone: Uint8Array;
  /** Per slot: how many of its points stand, and its eighths at least half of whose points do. */
  readonly standing: Uint8Array;
  readonly stands: Uint8Array;
}

/** Numbers a slot takes in {@link CarvedBreak.chunks}. */
export const SLOT_CHUNKS = GATHERED * 3;

/** The arrays of a {@link CarvedBreak}, and what finding one works in. */
let whole = new Float32Array(0);
let slots = new Int32Array(0);
let gone = new Uint8Array(0);
let points = new Float32Array(0);
let nearest = new Uint8Array(0);
let gathered = new Float32Array(0);
let standing = new Uint8Array(0);
let stands = new Uint8Array(0);
/** Per padded cell: what it is to the break ({@link MAY} and on; 0 nothing), and 1 + its block of chunks. */
let kinds = new Uint8Array(0);
let blocks = new Int32Array(0);
/** Per block: its cell, and the sides it opens to a hole on (bit 2 · axis + 1 for the upper). */
let blockCell = new Int32Array(0);
let blockOpen = new Uint8Array(0);
/** Per chunk of a block: where it is in its cell, how whole the wall is there, whether the noise leaves it standing (1, -1), and whether it does. */
let chunkPlace = new Float32Array(0);
let chunkWhole = new Float32Array(0);
let chunkRaw = new Int8Array(0);
let chunkState = new Int8Array(0);

/** The break being found: the pad's strides (x, y, z) and the world cell of its first cell. */
let stride: readonly [number, number, number] = [0, 0, 0];
let first: readonly [number, number, number] = [0, 0, 0];
let side = 0;

function sizeCells(cells: number): void {
  if (whole.length < cells) {
    whole = new Float32Array(cells);
    kinds = new Uint8Array(cells);
    blocks = new Int32Array(cells);
    slots = new Int32Array(cells);
    gone = new Uint8Array(cells);
  }
  kinds.fill(0, 0, cells);
  blocks.fill(0, 0, cells);
  slots.fill(0, 0, cells);
  gone.fill(0, 0, cells);
}

function sizeBlocks(count: number): void {
  if (blockCell.length >= count) return;
  const room = Math.max(256, count + (count >> 1));
  blockCell = new Int32Array(room);
  blockOpen = new Uint8Array(room);
  chunkPlace = new Float32Array(room * CELL_CHUNKS * 3);
  chunkWhole = new Float32Array(room * CELL_CHUNKS);
  chunkRaw = new Int8Array(room * CELL_CHUNKS);
  chunkState = new Int8Array(room * CELL_CHUNKS);
}

function sizeSlots(count: number): void {
  if (stands.length >= count) return;
  const room = Math.max(192, count + (count >> 1));
  points = new Float32Array(room * BREAK_POINTS);
  nearest = new Uint8Array(room * BREAK_POINTS * 2);
  gathered = new Float32Array(room * SLOT_CHUNKS);
  standing = new Uint8Array(room);
  stands = new Uint8Array(room);
}

/** By a value's role and shape bits, how whole its cell is; {@link ASK}: a damaged one, as its material says. */
const ASK = 2;
const WHOLE_BY_BITS = Float32Array.from(ROLE_SHAPE_DENSITY, (density, bits) => {
  const role = bits & ROLE_MASK, shape = bits >>> ROLE_BITS;
  if (!isIntegrityRole(role)) return OPEN_ROLE[role] === 1 || density < SURFACE_ISO ? BREAK_OPEN : SHUT;
  return shape === SHAPE_EMPTY ? BREAK_OPEN : shape === SHAPE_FULL ? 1 : ASK;
});

/** How whole a damaged cell of value `v` is. */
function damagedWhole(table: PieceTable, v: number): number {
  const cut = cutOf(table, v);
  if (cut !== null) return cut.whole[damagedIntegrity(v)]!;
  return damageStageOf(table, v) >= DAMAGE_STAGE.many ? BREAK_OPEN : 1;
}

/** Works out {@link whole} for every cell of the pad. Returns the cells of a cut material that are less than whole. */
function readWhole(n: Neighbourhood, table: PieceTable): number[] {
  const hurt: number[] = [];
  const { values } = n;
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    let w = WHOLE_BY_BITS[(v >>> ROLE_SHIFT) & 0xff]!;
    if (w === ASK) {
      w = damagedWhole(table, v);
      if (w >= 0 && w < 1) hurt.push(i);
    }
    whole[i] = w;
  }
  return hurt;
}

/** The sides damaged cell `i` opens to a hole on: open there, and built on the other side. */
function openSides(i: number): number {
  let m = 0;
  for (let axis = 0; axis < 3; axis++) for (let up = 0; up < 2; up++) {
    const d = up === 1 ? stride[axis]! : -stride[axis]!;
    if (whole[i + d] === BREAK_OPEN && whole[i - d]! >= 0) m |= 1 << (axis * 2 + up);
  }
  return m;
}

/** A chunk's place on an axis, `k` its number there and `r` 10 random bits: in its middle eight tenths, in steps coarse enough that a cell added or taken is exact. */
function chunkAt(k: number, r: number): number {
  return Math.round(((k + 0.1 + (0.8 * r) / 1023) / CHUNKS) * 4096) / 4096;
}

/** Writes where chunk (a, c, d: x, z, y) of the cell at world (x, y, z) lies, in cells from the cell's corner moved by (mx, my, mz). */
function placeChunk(x: number, y: number, z: number, a: number, c: number, d: number, mx: number, my: number, mz: number, out: Float32Array, o: number): void {
  const h = latticeHash4(x * CHUNKS + a, y * CHUNKS + d, z * CHUNKS + c, SEED_PLACE);
  out[o] = chunkAt(a, h & 1023) + mx;
  out[o + 1] = chunkAt(d, (h >>> 10) & 1023) + my;
  out[o + 2] = chunkAt(c, (h >>> 20) & 1023) + mz;
}

/** What the 27 cells round a chunk's say of the wall there; {@link SILENT}: nothing. */
const hood = new Float64Array(27);
const SILENT = 2;

/** Weighs the chunks of block `m`: how whole the wall is at each, between the cells round it, and whether the noise leaves it standing. */
function weighChunks(m: number): void {
  const i = blockCell[m]!;
  const s = side;
  const open = whole[i]! < 1 ? openSides(i) : 0;
  blockOpen[m] = open;
  for (let a = -1, k = 0; a <= 1; a++) for (let c = -1; c <= 1; c++) for (let d = -1; d <= 1; d++, k++) {
    const w = whole[i + (a * s + c) * s + d]!;
    const toHole = (a !== 0 && (open & (a > 0 ? 2 : 1)) !== 0) || (d !== 0 && (open & (d > 0 ? 8 : 4)) !== 0) || (c !== 0 && (open & (c > 0 ? 32 : 16)) !== 0);
    hood[k] = w >= 0 ? w : toHole ? OPEN_SIDE : SILENT;
  }
  const x = first[0] + Math.floor(i / (s * s)), y = first[1] + (i % s), z = first[2] + (Math.floor(i / s) % s);
  for (let k = 0; k < CELL_CHUNKS; k++) {
    const a = Math.floor(k / 9), c = Math.floor(k / 3) % 3, d = k % 3;
    const o = m * CELL_CHUNKS + k;
    placeChunk(x, y, z, a, c, d, 0, 0, 0, chunkPlace, o * 3);
    const px = chunkPlace[o * 3]!, py = chunkPlace[o * 3 + 1]!, pz = chunkPlace[o * 3 + 2]!;
    const ux = Math.abs(px - 0.5), uy = Math.abs(py - 0.5), uz = Math.abs(pz - 0.5);
    const dx = px < 0.5 ? -9 : 9, dz = pz < 0.5 ? -3 : 3, dy = py < 0.5 ? -1 : 1;
    let sum = 0, total = 0;
    for (let q = 0; q < 8; q++) {
      const w = hood[13 + (q & 1 ? dx : 0) + (q & 2 ? dz : 0) + (q & 4 ? dy : 0)]!;
      if (w === SILENT) continue;
      const share = (q & 1 ? ux : 1 - ux) * (q & 2 ? uz : 1 - uz) * (q & 4 ? uy : 1 - uy);
      sum += w * share;
      total += share;
    }
    const w = sum / total;
    chunkWhole[o] = w;
    let v = w - 0.5;
    if (Math.abs(v) < NOISE_CHUNK + NOISE_WALL) {
      const own = latticeHash4(x * CHUNKS + a, y * CHUNKS + d, z * CHUNKS + c, SEED_CHUNK) / 2147483648 - 1;
      const wall = valueNoise01((x + px) * NOISE_FREQUENCY, (z + pz) * NOISE_FREQUENCY, SEED_WALL, (y + py) * NOISE_FREQUENCY) * 2 - 1;
      v += NOISE_CHUNK * own + NOISE_WALL * wall;
    }
    chunkRaw[o] = v > 0 ? 1 : -1;
  }
}

/** The index step to the next chunk of a cell along an axis (x, y, z), and to its next point. */
const CHUNK_STEP = [9, 1, 3] as const;
export const POINT_STEP = [16, 1, 4] as const;

/**
 * Whether chunk `k` of block `m`, as the noise leaves it, keeps standing
 * (`want` 1) or stays gone (-1): by itself, or held by a chunk beside it
 * nearer the wall (nearer the hole) that is.
 */
function held(m: number, k: number, want: number, steps: number): boolean {
  const w = chunkWhole[m * CELL_CHUNKS + k]!;
  if (want > 0 ? w >= STANDS : w <= GONE) return true;
  if (steps === 0) return false;
  for (let axis = 0; axis < 3; axis++) {
    const step = CHUNK_STEP[axis]!;
    const at = Math.floor(k / step) % CHUNKS;
    for (let up = 0; up < 2; up++) {
      const leaves = at === (up === 1 ? CHUNKS - 1 : 0);
      const q = k + (up === 1 ? step : -step) * (leaves ? 1 - CHUNKS : 1);
      let b = m;
      if (leaves) {
        const j = blockCell[m]! + (up === 1 ? stride[axis]! : -stride[axis]!);
        b = blocks[j]! - 1;
        if (b < 0) {
          // A whole cell holds what it touches; the hole takes what opens to it.
          if (want > 0 ? whole[j]! >= 0 : ((blockOpen[m]! >> (axis * 2 + up)) & 1) === 1) return true;
          continue;
        }
      }
      const o = b * CELL_CHUNKS + q;
      if (chunkRaw[o] === want && (want > 0 ? chunkWhole[o]! > w : chunkWhole[o]! < w) && held(b, q, want, steps - 1)) return true;
    }
  }
  return false;
}

/** Whether open cell `j` beside cut cell `i` is part of the hole: a damaged cell round `i` opens to it. */
function isHole(i: number, j: number): boolean {
  const s = side;
  const far = (a: number, b: number): boolean => Math.abs(a - b) > 1;
  for (let axis = 0; axis < 3; axis++) for (let up = 0; up < 2; up++) {
    const k = j - (up === 1 ? stride[axis]! : -stride[axis]!);
    const b = blocks[k]! - 1;
    if (b < 0 || ((blockOpen[b]! >> (axis * 2 + up)) & 1) === 0) continue;
    if (!far(k % s, i % s) && !far(Math.floor(k / s) % s, Math.floor(i / s) % s) && !far(Math.floor(k / (s * s)), Math.floor(i / (s * s)))) return true;
  }
  return false;
}

/** Per place of a slot's chunks: 1 a standing chunk, -1 one that is gone, 0 none; and where it is. */
const states = new Int8Array(GATHERED);
const placeX = new Float64Array(GATHERED), placeY = new Float64Array(GATHERED), placeZ = new Float64Array(GATHERED);

/** The chunks round cut cell `i` into slot `t` and {@link states}. Returns whether any stands (bit 0) and any is gone (bit 1). */
function gatherChunks(i: number, t: number): number {
  const s = side;
  const x = Math.floor(i / (s * s)), y = i % s, z = Math.floor(i / s) % s;
  let some = 0;
  for (let a = 0; a < 3; a++) for (let c = 0; c < 3; c++) for (let d = 0; d < 3; d++) {
    const j = i + ((a - 1) * s + c - 1) * s + d - 1;
    const b = blocks[j]! - 1;
    const fixed = b >= 0 ? 0 : whole[j]! >= 0 ? 1 : whole[j] === BREAK_OPEN && isHole(i, j) ? -1 : 0;
    for (let ga = GATHER_FROM[a]!, ka = GATHER_CHUNK[a]!; ga <= GATHER_TO[a]!; ga++, ka++) for (let gc = GATHER_FROM[c]!, kc = GATHER_CHUNK[c]!; gc <= GATHER_TO[c]!; gc++, kc++) for (let gd = GATHER_FROM[d]!, kd = GATHER_CHUNK[d]!; gd <= GATHER_TO[d]!; gd++, kd++) {
      const g = (ga * GATHER + gc) * GATHER + gd;
      const o = t * SLOT_CHUNKS + g * 3;
      if (b >= 0) {
        const k = b * CELL_CHUNKS + (ka * 3 + kc) * 3 + kd;
        states[g] = chunkState[k]!;
        gathered[o] = chunkPlace[k * 3]! + a - 1;
        gathered[o + 1] = chunkPlace[k * 3 + 1]! + d - 1;
        gathered[o + 2] = chunkPlace[k * 3 + 2]! + c - 1;
      } else {
        states[g] = fixed;
        if (fixed !== 0) placeChunk(first[0] + x + a - 1, first[1] + y + d - 1, first[2] + z + c - 1, ka, kc, kd, a - 1, d - 1, c - 1, gathered, o);
      }
      placeX[g] = gathered[o]!;
      placeY[g] = gathered[o + 1]!;
      placeZ[g] = gathered[o + 2]!;
      some |= states[g]! > 0 ? 1 : states[g]! < 0 ? 2 : 0;
    }
  }
  return some;
}

/** The most points of a crumb. */
const CRUMB = 4;
const crumb = new Uint8Array(CRUMB + 2);
/** Per point of a cell: the ones beside it in the cell, as the bits of two words. */
const BESIDE = Int32Array.from({ length: BREAK_POINTS * 2 }, (_, k) => {
  const m = k >> 1;
  let bits = 0;
  for (const step of [16, 4, 1]) {
    const at = Math.floor(m / step) % BREAK_STEPS;
    for (const by of [-1, 1]) if (at + by >= 0 && at + by < BREAK_STEPS && (m + by * step) >> 5 === (k & 1)) bits |= 1 << ((m + by * step) & 31);
  }
  return bits;
});

/** Whether the point beside `m` in the cell `j` next to the cell gathered last (up or down an axis) stands, as near as that cell's chunks tell. */
function standsBeyond(m: number, j: number, axis: number, up: number): boolean {
  if (blocks[j] === 0) return whole[j] !== BREAK_OPEN;
  const at = [m >> 4, m & 3, (m >> 2) & 3];
  at[axis] = up === 1 ? BREAK_STEPS : -1;
  const [px, py, pz] = at.map((v) => (v + 0.5) / BREAK_STEPS) as [number, number, number];
  let best = Infinity, standing = false;
  for (let g = 0; g < GATHERED; g++) {
    if (states[g] === 0) continue;
    const r = (placeX[g]! - px) ** 2 + (placeY[g]! - py) ** 2 + (placeZ[g]! - pz) ** 2;
    if (r < best) {
      best = r;
      standing = states[g]! > 0;
    }
  }
  return standing;
}

/** Takes the crumbs away among the points of cut cell `i` (from `from`; `lo`, `hi` the bits of the ones that stand): a few standing together with none beside them, the thin end of a chunk apart from the rest of it. */
function dropCrumbs(i: number, from: number, lo: number, hi: number): void {
  for (let m = 0; m < BREAK_POINTS; m++) {
    if (points[from + m]! < 0) continue;
    let size = 1, a = m < 32 ? 1 << m : 0, b = m < 32 ? 0 : 1 << (m - 32);
    crumb[0] = m;
    for (let k = 0; k < size && size <= CRUMB; k++) {
      let p = BESIDE[crumb[k]! * 2]! & lo & ~a, q = BESIDE[crumb[k]! * 2 + 1]! & hi & ~b;
      for (; p !== 0 && size <= CRUMB; p &= p - 1) {
        a |= p & -p;
        crumb[size++] = 31 - Math.clz32(p & -p);
      }
      for (; q !== 0 && size <= CRUMB; q &= q - 1) {
        b |= q & -q;
        crumb[size++] = 63 - Math.clz32(q & -q);
      }
    }
    if (size > CRUMB) continue;
    let hangs = false;
    for (let k = 0; k < size && !hangs; k++) for (let axis = 0; axis < 3 && !hangs; axis++) {
      const at = Math.floor(crumb[k]! / POINT_STEP[axis]!) % BREAK_STEPS;
      if (at === 0) hangs = standsBeyond(crumb[k]!, i - stride[axis]!, axis, 0);
      else if (at === BREAK_STEPS - 1) hangs = standsBeyond(crumb[k]!, i + stride[axis]!, axis, 1);
    }
    if (!hangs) for (let k = 0; k < size; k++) points[from + crumb[k]!] = -points[from + crumb[k]!]!;
  }
}

/** Works out the points of cut cell `i` in slot `t`. */
function fillPoints(i: number, t: number): void {
  const from = t * BREAK_POINTS;
  const some = gatherChunks(i, t);
  nearest.fill(NO_CHUNK, from * 2, (from + BREAK_POINTS) * 2);
  if (some !== 3) {
    // Nothing gone near, or nothing left near.
    points.fill(some === 2 ? -1 : 1, from, from + BREAK_POINTS);
    gone[i] = some === 2 ? 255 : 0;
    standing[t] = some === 2 ? 0 : BREAK_POINTS;
    stands[t] = some === 2 ? 0 : 255;
    return;
  }
  let lo = 0, hi = 0;
  for (let m = 0; m < BREAK_POINTS; m++) {
    const a = m >> 4, c = (m >> 2) & 3, d = m & 3;
    const px = (a + 0.5) / BREAK_STEPS, py = (d + 0.5) / BREAK_STEPS, pz = (c + 0.5) / BREAK_STEPS;
    // Squared distances: none within reach counts as far off.
    let toStanding = 4, toGone = 4, there = NO_CHUNK, missing = NO_CHUNK;
    const g0 = (POINT_FROM[a]! * GATHER + POINT_FROM[c]!) * GATHER + POINT_FROM[d]!;
    for (let u = g0; u < g0 + 3 * GATHER * GATHER; u += GATHER * GATHER) for (let v = u; v < u + 3 * GATHER; v += GATHER) for (let g = v; g < v + 3; g++) {
      const st = states[g]!;
      if (st === 0) continue;
      const ex = placeX[g]! - px, ey = placeY[g]! - py, ez = placeZ[g]! - pz;
      const r = ex * ex + ey * ey + ez * ez;
      if (st > 0) {
        if (r < toStanding) {
          toStanding = r;
          there = g;
        }
      } else if (r < toGone) {
        toGone = r;
        missing = g;
      }
    }
    // A point halfway stands.
    const v = toGone - toStanding || 1e-6;
    points[from + m] = v;
    nearest[(from + m) * 2] = there;
    nearest[(from + m) * 2 + 1] = missing;
    if (v > 0) {
      if (m < 32) lo |= 1 << m;
      else hi |= 1 << (m - 32);
    }
  }
  if ((lo & hi) !== -1) dropCrumbs(i, from, lo, hi);
  let lost = 0, count = 0;
  left.fill(0);
  for (let m = 0; m < BREAK_POINTS; m++) {
    const eighth = (m >> 5) | (((m >> 1) & 1) << 1) | (((m >> 3) & 1) << 2);
    if (points[from + m]! < 0) lost |= 1 << eighth;
    else {
      left[eighth]!++;
      count++;
    }
  }
  gone[i] = lost;
  standing[t] = count;
  let solid = 0;
  for (let k = 0; k < 8; k++) if (left[k]! * 2 >= BREAK_POINTS / 8) solid |= 1 << k;
  stands[t] = solid;
}

/** Per eighth of the cell being worked out: its points that stand. */
const left = new Uint8Array(8);

/** What a cell is to the break being found, each more than the one before: it may be cut; it is, within one of the unit; what is left of it is worked out; its chunks are weighed. */
const MAY = 1, CUT = 2, LEFT = 3, WEIGHED = 4;

/** The cells of a list and the 26 round each that `take` holds, once each, marked as `now` (which it must not hold). */
function around(list: readonly number[], now: number, take: (j: number) => boolean): number[] {
  const out: number[] = [];
  for (const i of list) for (let a = -1; a <= 1; a++) for (let c = -1; c <= 1; c++) for (let d = -1; d <= 1; d++) {
    const j = i + (a * side + c) * side + d;
    if (!take(j)) continue;
    kinds[j] = now;
    out.push(j);
  }
  return out;
}

/** Whether cell `i` is the unit's (`reach` 0), or at most `reach` cells round it. */
function within(n: Neighbourhood, i: number, reach: number): boolean {
  const lo = n.pad - reach, hi = n.pad + n.edge + reach;
  const x = Math.floor(i / (side * side)), z = Math.floor(i / side) % side, y = i % side;
  return x >= lo && y >= lo && z >= lo && x < hi && y < hi && z < hi;
}

/**
 * The break in a unit's cells and those beside it (null: it cuts none of
 * them). `roofs` are the unit's roof words, known to one cell round it.
 */
export function findBreak(n: Neighbourhood, roofs: Uint32Array, table: PieceTable | null, origin: readonly [number, number, number]): CarvedBreak | null {
  if (table === null || !table.cuts) return null;
  if (n.pad < BREAK_REACH) throw new RangeError(`carved break: pad ${n.pad}, it reads ${BREAK_REACH} cells round the unit`);
  sizeCells(n.values.length);
  const hurt = readWhole(n, table);
  if (hurt.length === 0) return null;
  side = n.side;
  stride = [side * side, 1, side];
  first = [origin[0] - n.pad, origin[1] - n.pad, origin[2] - n.pad];
  // The wall's cells within one of a broken one may be cut: to two round the unit, for the outermost of its reach only say how whole they are.
  const may = around(hurt.filter((i) => within(n, i, BREAK_REACH)), MAY, (j) => kinds[j] === 0 && whole[j]! >= 0 && within(n, j, BREAK_REACH - 1) && cutOf(table, n.values[j]!) !== null);
  const cut = may.filter((i) => within(n, i, 1) && roofs[i] === 0);
  if (cut.length === 0) return null;
  for (const i of cut) kinds[i] = CUT;
  // What is left is worked out of the unit's own and the cells beside those. A kit's trim is left off whatever has lost something, so with one it is of all.
  const cells = pieceTableBindsKits(table) ? cut : around(cut.filter((i) => within(n, i, 0)), LEFT, (j) => kinds[j] === CUT);
  const others = cells === cut ? [] : cut.filter((i) => kinds[i] === CUT);
  const chunked = around(cells, WEIGHED, (j) => kinds[j]! >= MAY && kinds[j]! < WEIGHED);
  sizeBlocks(chunked.length);
  chunked.forEach((i, m) => {
    blockCell[m] = i;
    blocks[i] = m + 1;
  });
  for (let m = 0; m < chunked.length; m++) weighChunks(m);
  for (let m = 0; m < chunked.length; m++) for (let k = 0; k < CELL_CHUNKS; k++) {
    const st = chunkRaw[m * CELL_CHUNKS + k]!;
    chunkState[m * CELL_CHUNKS + k] = held(m, k, st, CHAIN) ? st : -st;
  }
  sizeSlots(cells.length);
  cells.forEach((i, t) => {
    slots[i] = t + 1;
    fillPoints(i, t);
  });
  return { n, table, origin, cells, others, slots, whole, points, nearest, chunks: gathered, gone, standing, stands };
}

/** Marks a break's cells in a unit's forms: the base surface leaves them to the break, and hides nothing of their neighbours toward them. */
export function markBreak(b: CarvedBreak, forms: Uint8Array): void {
  for (const i of b.cells) forms[i] = b.gone[i] === 0 ? FORM_CUT_WHOLE : FORM_CUT;
  for (const i of b.others) forms[i] = FORM_CUT;
}

/** What stands of a unit's cut cells, for a ray that passes where they are open (occupancy-walk.ts). */
export interface CutCells {
  /** The cells that have lost something (local index), ascending. */
  readonly cells: Uint16Array;
  /** Two words a cell: a bit for each of its points ({@link CarvedBreak.points}), set where it stands. */
  readonly points: Uint32Array;
}

/** What a break leaves of its unit's own cells (undefined: all of them). */
export function cutCells(b: CarvedBreak): CutCells | undefined {
  const { n } = b;
  const held: (readonly [cell: number, slot: number])[] = [];
  b.cells.forEach((i, t) => {
    if (b.gone[i] === 0 || !within(n, i, 0)) return;
    const x = Math.floor(i / (n.side * n.side)) - n.pad, z = (Math.floor(i / n.side) % n.side) - n.pad, y = (i % n.side) - n.pad;
    held.push([(x * n.edge + z) * n.edge + y, t]);
  });
  if (held.length === 0) return undefined;
  held.sort((p, q) => p[0] - q[0]);
  const points = new Uint32Array(held.length * (BREAK_POINTS / 32));
  held.forEach(([, t], k) => {
    for (let m = 0; m < BREAK_POINTS; m++) if (b.points[t * BREAK_POINTS + m]! > 0) points[k * 2 + (m >> 5)]! |= 1 << (m & 31);
  });
  return { cells: Uint16Array.from(held, ([i]) => i), points };
}

/** Which of `c`'s cells cell `i` is (-1: none of them, it is whole). */
export function cutCellAt({ cells }: CutCells, i: number): number {
  let lo = 0, hi = cells.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cells[mid] === i) return mid;
    if (cells[mid]! < i) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/** Whether point (x, y, z: 0 … {@link BREAK_STEPS} - 1) of the `k`th of `c`'s cells stands. */
export function cutPointStands(c: CutCells, k: number, x: number, y: number, z: number): boolean {
  const m = (x * BREAK_STEPS + z) * BREAK_STEPS + y;
  return ((c.points[k * 2 + (m >> 5)]! >>> (m & 31)) & 1) === 1;
}

/** Whether point `m` of a cell stands: as the break leaves it, or with the whole of a cell it does not cut (ground among them). */
export function pointStands(b: CarvedBreak, i: number, m: number): boolean {
  const t = b.slots[i]! - 1;
  return t < 0 ? b.whole[i] !== BREAK_OPEN : b.points[t * BREAK_POINTS + m]! > 0;
}
