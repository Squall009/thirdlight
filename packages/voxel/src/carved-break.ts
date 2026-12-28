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
 *   ({@link CHAIN} steps), so no chunk floats and no pit stands alone.
 * - **Its points.** {@link BREAK_STEPS}³ a cut cell, in the middles of its
 *   parts: above 0 in what stands, below 0 in what is gone, never 0; beside
 *   each the nearest chunk of either kind, whose middle plane the break is.
 * - **No crumbs.** A gone chunk may part the end of one from the rest of it,
 *   or two from each other: small pieces of the points that hang on nothing
 *   are taken away, first by what a cell can tell of those beside it
 *   ({@link dropCrumbs}), then what is left of them once all are known
 *   ({@link dropLoose}). A larger block cut off between two holes stays.
 * - **Sheets.** A wall of thin sheets (`DamageCut.sheet`) is hollow: of a
 *   cut cell's points only those next to its open sides are there at all, a
 *   sheet on each such side torn where they are gone; the rest are
 *   {@link HOLLOW}. A piece of sheet hangs on the sheet round it alone.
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

/** What {@link CarvedBreak.points} says of a point between a wall's sheets: nothing is there, and nothing of it was torn away. */
export const HOLLOW = -16;
/** The bit of {@link CarvedBreak.sheets} a cell of thin sheets has, whether one lies on a side of it or not. */
const SHEETED = 64;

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
  /** Per slot: how many of its points stand, and its eighths at least half of whose points do (a sheet's: of those that can). */
  readonly standing: Uint8Array;
  readonly stands: Uint8Array;
  /** Per slot: 0 a cell carved out of the solid; one of thin sheets has a bit for each side a sheet lies on ({@link sheetOn}) and one more. */
  readonly sheets: Uint8Array;
}

/** Whether a cell whose {@link CarvedBreak.sheets} is `sheets` has a sheet on its lower (`up` 0) or upper (1) side along an axis. */
export function sheetOn(sheets: number, axis: number, up: number): boolean {
  return ((sheets >> (axis * 2 + up)) & 1) === 1;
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
let sheets = new Uint8Array(0);
/** Per padded cell: what it is to the break ({@link MAY} and on; 0 nothing), and 1 + its block of chunks. */
let kinds = new Uint8Array(0);
let blocks = new Int32Array(0);
/** Per padded cell of sheets whose chunks are weighed: its {@link CarvedBreak.sheets}, the ones on its open sides alone. */
let sheeted = new Uint8Array(0);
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
    sheeted = new Uint8Array(cells);
  }
  sheeted.fill(0, 0, cells);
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
  sheets = new Uint8Array(room);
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

/** The sides of cell `i` that are open, a sheet's to lie on (bit 2 · axis + 1 for the upper). */
function bareSides(i: number): number {
  let m = 0;
  for (let axis = 0; axis < 3; axis++) for (let up = 0; up < 2; up++) if (whole[i + (up === 1 ? stride[axis]! : -stride[axis]!)] === BREAK_OPEN) m |= 1 << (axis * 2 + up);
  return m;
}

/**
 * The sides of cell `i` a sheet lies on although another cell covers them;
 * `bare`: its open ones. In a wall two cells thick each layer is a panel of
 * its own: where the front one is torn away one sees the next one's sheet,
 * and no hollow deeper than a cell.
 */
function backedSides(i: number, bare: number): number {
  // Open on both sides along an axis: a panel as it is.
  if ((bare & (bare >> 1) & 0b010101) !== 0) return 0;
  let m = 0;
  for (let axis = 0; axis < 3; axis++) for (let up = 0; up < 2; up++) {
    const d = up === 1 ? stride[axis]! : -stride[axis]!;
    if (((bare >> (axis * 2 + 1 - up)) & 1) === 1 && whole[i + d]! >= 0 && whole[i + 2 * d] === BREAK_OPEN) m |= 1 << (axis * 2 + up);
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

/** Whether cell `j` is `i` or one of the 26 round it. */
function beside(i: number, j: number): boolean {
  const s = side;
  return Math.abs((j % s) - (i % s)) <= 1 && Math.abs((Math.floor(j / s) % s) - (Math.floor(i / s) % s)) <= 1 && Math.abs(Math.floor(j / (s * s)) - Math.floor(i / (s * s))) <= 1;
}

/**
 * Whether chunk `k` of block `m`, as the noise leaves it, keeps standing
 * (`want` 1) or stays gone (-1): by itself, or held by a chunk beside it
 * nearer the wall (nearer the hole) that is. `from`: the cell it is told
 * from, no further than the cells beside that (-1: from anywhere); a chunk
 * past them is taken to be gone.
 */
function held(m: number, k: number, want: number, steps: number, from: number): boolean {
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
        if (from >= 0 && !beside(from, j)) {
          if (want < 0) return true;
          continue;
        }
        b = blocks[j]! - 1;
        if (b < 0) {
          // A whole cell holds what it touches; the hole takes what opens to it.
          if (want > 0 ? whole[j]! >= 0 : ((blockOpen[m]! >> (axis * 2 + up)) & 1) === 1) return true;
          continue;
        }
      }
      const o = b * CELL_CHUNKS + q;
      if (chunkRaw[o] === want && (want > 0 ? chunkWhole[o]! > w : chunkWhole[o]! < w) && held(b, q, want, steps - 1, from)) return true;
    }
  }
  return false;
}

/** Whether open cell `j` beside cut cell `i` is part of the hole: a damaged cell round `i` opens to it. */
function isHole(i: number, j: number): boolean {
  for (let axis = 0; axis < 3; axis++) for (let up = 0; up < 2; up++) {
    const k = j - (up === 1 ? stride[axis]! : -stride[axis]!);
    const b = blocks[k]! - 1;
    if (b >= 0 && ((blockOpen[b]! >> (axis * 2 + up)) & 1) === 1 && beside(i, k)) return true;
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

/** Whether a cell of sheets has one at its point (x, y, z). */
function onSheet(cell: number, x: number, y: number, z: number): boolean {
  const E = BREAK_STEPS - 1;
  return (x === 0 && sheetOn(cell, 0, 0)) || (x === E && sheetOn(cell, 0, 1)) || (y === 0 && sheetOn(cell, 1, 0)) || (y === E && sheetOn(cell, 1, 1)) || (z === 0 && sheetOn(cell, 2, 0)) || (z === E && sheetOn(cell, 2, 1));
}

/** The most points of a crumb: what is larger is taken for part of the wall. */
const CRUMB = 24;
/** Points a piece is followed into the cells beside its own, each way: the chunks round the last of them are the last ones every unit that reads the cell has weighed. */
const FAR = 3;
const SPAN = BREAK_STEPS + 2 * FAR;
const SPAN_STEP = [SPAN * SPAN, 1, SPAN] as const;
/** The points of the piece being followed, by place in the span round its cell; and per place the number of the last piece that came by it. */
const piece = new Int32Array(CRUMB + 1);
const passed = new Int32Array(SPAN ** 3);
let pieces = 0;

/** The place of a chunk worked out last, in cells from the cell's corner. */
const chunkSpot = new Float32Array(3);

/** What a chunk in the cells beside cut cell `i` is (a, d, c: x, y, z, from the cell's own first), as told from `i`: 1 standing, -1 gone, 0 none; its place in {@link chunkSpot}. */
function chunkBeside(i: number, a: number, d: number, c: number): number {
  const x = Math.floor(a / CHUNKS), y = Math.floor(d / CHUNKS), z = Math.floor(c / CHUNKS);
  const j = i + (x * side + z) * side + y;
  const ka = a - x * CHUNKS, kd = d - y * CHUNKS, kc = c - z * CHUNKS;
  const b = blocks[j]! - 1;
  if (b >= 0) {
    const k = (ka * CHUNKS + kc) * CHUNKS + kd, o = b * CELL_CHUNKS + k;
    chunkSpot[0] = chunkPlace[o * 3]! + x;
    chunkSpot[1] = chunkPlace[o * 3 + 1]! + y;
    chunkSpot[2] = chunkPlace[o * 3 + 2]! + z;
    const st = chunkRaw[o]!;
    return held(b, k, st, CHAIN, i) ? st : -st;
  }
  if (whole[j]! < 0 && (whole[j] !== BREAK_OPEN || !isHole(i, j))) return 0;
  placeChunk(first[0] + Math.floor(i / (side * side)) + x, first[1] + (i % side) + y, first[2] + (Math.floor(i / side) % side) + z, ka, kc, kd, x, y, z, chunkSpot, 0);
  return whole[j]! >= 0 ? 1 : -1;
}

/** Whether point (x, y, z, from the first of cut cell `i`'s, which start at `from`) stands, one in a cell beside as told from `i`, whose chunks were gathered last: 1, or 2 in a whole cell, which holds what it touches; else 0. */
function standsNear(i: number, from: number, x: number, y: number, z: number): number {
  if (x >= 0 && y >= 0 && z >= 0 && x < BREAK_STEPS && y < BREAK_STEPS && z < BREAK_STEPS) return points[from + (x * BREAK_STEPS + z) * BREAK_STEPS + y]! > 0 ? 1 : 0;
  const j = i + (Math.floor(x / BREAK_STEPS) * side + Math.floor(z / BREAK_STEPS)) * side + Math.floor(y / BREAK_STEPS);
  if (blocks[j] === 0) return whole[j] === BREAK_OPEN ? 0 : 2;
  const E = BREAK_STEPS;
  if (sheeted[j] !== 0 && !onSheet(sheeted[j]!, (x + E) % E, (y + E) % E, (z + E) % E)) return 0;
  const px = (x + 0.5) / BREAK_STEPS, py = (y + 0.5) / BREAK_STEPS, pz = (z + 0.5) / BREAK_STEPS;
  const ga = Math.floor(px * CHUNKS), gd = Math.floor(py * CHUNKS), gc = Math.floor(pz * CHUNKS);
  let best = Infinity, stands = false;
  for (let a = ga - 1; a <= ga + 1; a++) for (let c = gc - 1; c <= gc + 1; c++) for (let d = gd - 1; d <= gd + 1; d++) {
    let st: number, ex: number, ey: number, ez: number;
    if (a >= -1 && c >= -1 && d >= -1 && a <= CHUNKS && c <= CHUNKS && d <= CHUNKS) {
      const g = ((a + 1) * GATHER + c + 1) * GATHER + d + 1;
      st = states[g]!;
      ex = placeX[g]! - px;
      ey = placeY[g]! - py;
      ez = placeZ[g]! - pz;
    } else {
      st = chunkBeside(i, a, d, c);
      ex = chunkSpot[0]! - px;
      ey = chunkSpot[1]! - py;
      ez = chunkSpot[2]! - pz;
    }
    const r = ex * ex + ey * ey + ez * ez;
    if (st === 0 || r >= best) continue;
    best = r;
    stands = st > 0;
  }
  return !stands ? 0 : whole[j]! >= 1 ? 2 : 1;
}

/** Whether the piece of `size` points in {@link piece}, all it has in cut cell `i`, hangs on the wall: followed into the cells beside it comes to a whole one, or is more than a crumb, or goes on further. */
function hangs(i: number, from: number, size: number): boolean {
  pieces++;
  for (let k = 0; k < size; k++) passed[piece[k]!] = pieces;
  for (let k = 0; k < size; k++) for (let axis = 0; axis < 3; axis++) for (let dir = -1; dir <= 1; dir += 2) {
    const step = SPAN_STEP[axis]!;
    const at = Math.floor(piece[k]! / step) % SPAN;
    const p = piece[k]! + dir * step;
    if (at + dir < 0 || at + dir >= SPAN) return true;
    if (passed[p] === pieces) continue;
    passed[p] = pieces;
    const st = standsNear(i, from, Math.floor(p / (SPAN * SPAN)) - FAR, (p % SPAN) - FAR, (Math.floor(p / SPAN) % SPAN) - FAR);
    if (st === 0) continue;
    if (st === 2 || size === CRUMB) return true;
    piece[size++] = p;
  }
  return false;
}

/** Takes the crumbs away among the points of cut cell `i`, the last gathered (from `from`; `lo`, `hi` the bits of the ones that stand), and notes the ones that hang on what is beside it. */
function dropCrumbs(i: number, from: number, lo: number, hi: number): void {
  let restLo = lo, restHi = hi;
  while ((restLo | restHi) !== 0) {
    // The piece round the first point left, spread to its neighbours until it grows no more.
    let a = restLo & -restLo, b = a === 0 ? restHi & -restHi : 0;
    for (let was = 0, wasHi = 0; a !== was || b !== wasHi; ) {
      was = a;
      wasHi = b;
      a = (a | spread(a) | (b << 16)) & lo;
      b = (b | spread(b) | (a >>> 16)) & hi;
    }
    restLo &= ~a;
    restHi &= ~b;
    let size = 0;
    for (let m = 0; m < BREAK_POINTS && size <= CRUMB; m++) if ((((m < 32 ? a : b) >>> (m & 31)) & 1) === 1) piece[size++] = (((m >> 4) + FAR) * SPAN + ((m >> 2) & 3) + FAR) * SPAN + (m & 3) + FAR;
    const own = size;
    if (size > CRUMB) continue;
    if (hangs(i, from, size)) {
      doubtful.push(i, a !== 0 ? 31 - Math.clz32(a) : 63 - Math.clz32(b));
      continue;
    }
    for (let k = 0; k < own; k++) {
      const p = piece[k]!;
      const m = ((Math.floor(p / (SPAN * SPAN)) - FAR) * BREAK_STEPS + (Math.floor(p / SPAN) % SPAN) - FAR) * BREAK_STEPS + (p % SPAN) - FAR;
      points[from + m] = -points[from + m]!;
    }
  }
}

/** The small pieces that hang on what is beside their cell, each by the cell and one of its points: the cells beside may have told otherwise. */
const doubtful: number[] = [];
/** The value of the points {@link dropLoose} takes away: gone, though {@link pointStood} tells them. */
const LOOSE = -8;
/** Points a side of the box a loose piece fits into: a unit that reads one of its points then knows all of it, and what is round it. */
const BOX = 3;
/** The points of the piece being followed: the cell of each, and which it is there. */
const looseCell = new Int32Array(BOX ** 3);
const loosePoint = new Int32Array(BOX ** 3);

/** Takes the piece round point `m0` of cut cell `i0` away where it is small and nothing beside it stands, all cells' points being known. */
function dropLoose(i0: number, m0: number): void {
  if (points[(slots[i0]! - 1) * BREAK_POINTS + m0]! < 0) return;
  looseCell[0] = i0;
  loosePoint[0] = m0;
  // Where each of its points is from the first one's cell, and the box round them.
  const lo = [m0 >> 4, m0 & 3, (m0 >> 2) & 3], hi = [...lo];
  let size = 1;
  for (let k = 0; k < size; k++) for (let axis = 0; axis < 3; axis++) for (let dir = -1; dir <= 1; dir += 2) {
    let i = looseCell[k]!, m = loosePoint[k]!;
    const at = Math.floor(m / POINT_STEP[axis]!) % BREAK_STEPS + dir;
    if (at < 0 || at >= BREAK_STEPS) i += dir * stride[axis]!;
    m += (at < 0 ? BREAK_STEPS - 1 : at >= BREAK_STEPS ? 1 - BREAK_STEPS : dir) * POINT_STEP[axis]!;
    const t = slots[i]! - 1;
    if (t < 0 ? whole[i] === BREAK_OPEN : points[t * BREAK_POINTS + m]! < 0) continue;
    let known = false;
    for (let q = 0; q < size && !known; q++) known = looseCell[q] === i && loosePoint[q] === m;
    if (known) continue;
    const away = [Math.floor(i / (side * side)) - Math.floor(i0 / (side * side)), (i % side) - (i0 % side), (Math.floor(i / side) % side) - (Math.floor(i0 / side) % side)];
    for (let u = 0; u < 3; u++) {
      const place = away[u]! * BREAK_STEPS + (Math.floor(m / POINT_STEP[u]!) % BREAK_STEPS);
      lo[u] = Math.min(lo[u]!, place);
      hi[u] = Math.max(hi[u]!, place);
      if (hi[u]! - lo[u]! >= BOX) return;
    }
    if (t < 0) return;
    looseCell[size] = i;
    loosePoint[size++] = m;
  }
  for (let k = 0; k < size; k++) points[(slots[looseCell[k]!]! - 1) * BREAK_POINTS + loosePoint[k]!] = LOOSE;
}

/** What is at point (x, y, z) of cell `i`, or of one beside it (each -1 … {@link BREAK_STEPS}): 1 what stands, -1 what is gone, 0 neither (air, or between sheets). */
function stateAt(i: number, x: number, y: number, z: number): number {
  const E = BREAK_STEPS;
  const j = i + (Math.floor(x / E) * side + Math.floor(z / E)) * side + Math.floor(y / E);
  const t = slots[j]! - 1;
  if (t < 0) return whole[j] === BREAK_OPEN ? 0 : 1;
  const v = points[t * BREAK_POINTS + (((x + E) % E) * E + ((z + E) % E)) * E + ((y + E) % E)]!;
  return v === HOLLOW ? 0 : v > 0 ? 1 : -1;
}

/** The points {@link trimSheets} turns. */
const turned: number[] = [];

/**
 * Takes off the torn edges of sheets what no tear leaves: a slit one point
 * wide closes, and a point that hangs on a single other one goes. It cuts no
 * piece off, and turns no point of an eighth that has lost none.
 */
function trimSheets(cells: readonly number[]): void {
  turned.length = 0;
  cells.forEach((i, t) => {
    if (sheets[t] === 0 || gone[i] === 0) return;
    for (let m = 0; m < BREAK_POINTS; m++) {
      const v = points[t * BREAK_POINTS + m]!;
      if (v === HOLLOW) continue;
      const at = [m >> 4, m & 3, (m >> 2) & 3] as const;
      let turns = false;
      if (v > 0) {
        let on = 0;
        for (let axis = 0; axis < 3; axis++) for (let d = -1; d <= 1; d += 2) if (stateAt(i, at[0] + (axis === 0 ? d : 0), at[1] + (axis === 1 ? d : 0), at[2] + (axis === 2 ? d : 0)) > 0) on++;
        turns = on <= 1;
      } else for (let axis = 0; axis < 3 && !turns; axis++) {
        if (!(at[axis] === 0 && sheetOn(sheets[t]!, axis, 0)) && !(at[axis] === BREAK_STEPS - 1 && sheetOn(sheets[t]!, axis, 1))) continue;
        // The eight round it in the sheet: three quarters of those there are.
        let on = 0, all = 0;
        for (let k = 0; k < 9; k++) {
          const a = Math.floor(k / 3) - 1, c = (k % 3) - 1;
          const s = k === 4 ? 0 : axis === 0 ? stateAt(i, at[0], at[1] + a, at[2] + c) : axis === 1 ? stateAt(i, at[0] + a, at[1], at[2] + c) : stateAt(i, at[0] + a, at[1] + c, at[2]);
          if (s !== 0) all++;
          if (s > 0) on++;
        }
        turns = on * 4 >= all * 3;
      }
      if (turns) turned.push(t * BREAK_POINTS + m);
    }
  });
  for (const p of turned) points[p] = -points[p]!;
}

/** The points beside those of `w` (32 of a cell's: two layers along x, z then y in each), without the ones in its other half. */
function spread(w: number): number {
  return ((w & 0x77777777) << 1) | ((w >>> 1) & 0x77777777) | ((w & 0x0fff0fff) << 4) | ((w >>> 4) & 0x0fff0fff) | (w << 16) | (w >>> 16);
}

/** The eighths of the cell whose points start at `from` that hold one that is gone. */
function lostEighths(from: number): number {
  let lost = 0;
  for (let m = 0; m < BREAK_POINTS; m++) if (points[from + m]! < 0 && points[from + m] !== HOLLOW) lost |= 1 << eighthOf(m);
  return lost;
}

/** Works out the points of cut cell `i` in slot `t`. */
function fillPoints(i: number, t: number): void {
  const from = t * BREAK_POINTS;
  const some = gatherChunks(i, t);
  const cell = sheeted[i] === 0 ? 0 : sheeted[i]! | backedSides(i, sheeted[i]!);
  /** Whether there is anything at point `m` to stand or go. */
  const solid = (m: number): boolean => cell === 0 || onSheet(cell, m >> 4, m & 3, (m >> 2) & 3);
  sheets[t] = cell;
  nearest.fill(NO_CHUNK, from * 2, (from + BREAK_POINTS) * 2);
  if (some !== 3) {
    // Nothing gone near, or nothing left near.
    points.fill(some === 2 ? -1 : 1, from, from + BREAK_POINTS);
    if (cell !== 0) for (let m = 0; m < BREAK_POINTS; m++) if (!solid(m)) points[from + m] = HOLLOW;
    gone[i] = some === 2 ? lostEighths(from) : 0;
    return;
  }
  let lo = 0, hi = 0;
  for (let m = 0; m < BREAK_POINTS; m++) {
    if (!solid(m)) {
      points[from + m] = HOLLOW;
      continue;
    }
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
  gone[i] = lostEighths(from);
}

/** The eighth of a cell its point `m` is in (bit x | y << 1 | z << 2). */
function eighthOf(m: number): number {
  return (m >> 5) | (((m >> 1) & 1) << 1) | (((m >> 3) & 1) << 2);
}

/** Counts what stands in slot `t`. */
function countStanding(t: number): void {
  let count = 0;
  left.fill(0);
  could.fill(0);
  for (let m = 0; m < BREAK_POINTS; m++) {
    const v = points[t * BREAK_POINTS + m]!;
    if (v === HOLLOW) continue;
    could[eighthOf(m)]!++;
    if (v < 0) continue;
    left[eighthOf(m)]!++;
    count++;
  }
  standing[t] = count;
  let solid = 0;
  for (let k = 0; k < 8; k++) if (could[k]! > 0 && left[k]! * 2 >= could[k]!) solid |= 1 << k;
  stands[t] = solid;
}

/** Per eighth of the cell being worked out: its points that stand, and those there is anything at. */
const left = new Uint8Array(8);
const could = new Uint8Array(8);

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
    if (cutOf(table, n.values[i]!)!.sheet) sheeted[i] = SHEETED | bareSides(i);
  });
  for (let m = 0; m < chunked.length; m++) weighChunks(m);
  for (let m = 0; m < chunked.length; m++) for (let k = 0; k < CELL_CHUNKS; k++) {
    const st = chunkRaw[m * CELL_CHUNKS + k]!;
    chunkState[m * CELL_CHUNKS + k] = held(m, k, st, CHAIN, -1) ? st : -st;
  }
  sizeSlots(cells.length);
  doubtful.length = 0;
  cells.forEach((i, t) => {
    slots[i] = t + 1;
    fillPoints(i, t);
  });
  for (let k = 0; k < doubtful.length; k += 2) dropLoose(doubtful[k]!, doubtful[k + 1]!);
  trimSheets(cells);
  for (let t = 0; t < cells.length; t++) countStanding(t);
  return { n, table, origin, cells, others, slots, whole, points, nearest, chunks: gathered, gone, standing, stands, sheets };
}

/** Marks a break's cells in a unit's forms: the base surface leaves them to the break, and hides nothing of their neighbours toward them. */
export function markBreak(b: CarvedBreak, forms: Uint8Array): void {
  for (const i of b.cells) forms[i] = b.gone[i] === 0 ? FORM_CUT_WHOLE : FORM_CUT;
  for (const i of b.others) forms[i] = FORM_CUT;
}

/** What stands of a unit's cut cells, for a ray that passes where they are open (occupancy-walk.ts). */
export interface CutCells {
  /** The cells that have lost something, and those hollow between sheets (local index), ascending. */
  readonly cells: Uint16Array;
  /** Two words a cell: a bit for each of its points ({@link CarvedBreak.points}), set where it stands. */
  readonly points: Uint32Array;
}

/** What a break leaves of its unit's own cells (undefined: all of them). */
export function cutCells(b: CarvedBreak): CutCells | undefined {
  const { n } = b;
  const held: (readonly [cell: number, slot: number])[] = [];
  b.cells.forEach((i, t) => {
    if ((b.gone[i] === 0 && b.sheets[t] === 0) || !within(n, i, 0)) return;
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

/** {@link pointStands}, or did before the loose pieces were taken away: all a unit can tell of a point deeper in a cell beside its own than the first. */
export function pointStood(b: CarvedBreak, i: number, m: number): boolean {
  return pointStands(b, i, m) || b.points[(b.slots[i]! - 1) * BREAK_POINTS + m] === LOOSE;
}
