/**
 * The terrain mesher: the ground surface of a derive job, surface nets over
 * the terrain-role cells' density, drawn soft: natural ground (the fill
 * roles of the role traits table) has no creases. Construction's edges are
 * its own surface's (base-surface.ts), never this one's.
 *
 * One vertex a dual cube the surface crosses, one quad a sign-changing
 * sample edge whose lower sample lies in the chunk (the derive's ground
 * layout, derived-mesh.ts). Where a vertex goes:
 * - **column lattice** (the cube's four sample columns are each a height
 *   function over a window of {@link LATTICE_WINDOW} cells either side of
 *   the cube: full at its bottom, empty at its top, never filling again
 *   going up, and their slope across the cube at most about 39°: a steeper
 *   wall's columns step unevenly): the cube's centre x/z, a cell corner, at the four columns'
 *   mean fill height. That height does not depend on where the window
 *   starts, so every cube of one column stack gives the same vertex: they
 *   share it and the quads between them collapse. Ordinary ground is then
 *   one vertex a column on the cell-corner lattice, which a heightfield
 *   collider and a coarser lattice level can take as it is, and a step of
 *   columns (a terrace, a cliff's lip) a slope between their tops;
 * - otherwise the **soft fit** (terrain-soft.ts): the mean of a blurred
 *   copy of the fill's crossings on the cube's edges (where it crosses none,
 *   the fill's own), so a staircase of whole and empty cells (a dig, a
 *   cave, an overhang) is a rounded surface. At a coarser level the
 *   downsample's mean is the blur, so the fill is read as it is.
 *
 * **Normals.** A column-lattice vertex takes the slope of the column heights
 * round it, over 4 × 4 columns where they are all height functions near the
 * vertex (else its cube's four): the 4-bit fill rounds a column by up to
 * 1/30 cell, which across one cell bands a gentle slope by several degrees.
 * Any other vertex takes the blurred field's gradient at its place (else,
 * where that field is flat round it, its cube's eight samples' gradient).
 * No vertex is split: every quad meeting a vertex shades with its one
 * normal, so light turns with the ground and never breaks along a line of
 * cells.
 *
 * **Crack-free.** A vertex is a function of samples within the job's pad,
 * quantised to whole position steps, so every chunk and section that meets
 * it computes the same bits; each sample edge belongs to one chunk. Only
 * column-lattice vertices are shared between cubes. Every other vertex is
 * kept strictly inside its own cube and off its centre planes across (x and
 * z, the faces between chunks), so it never lands on another cube's vertex: a vertex's normal is then the one
 * its own placement gives whichever cubes a section happens to reference,
 * and a chunk's joined sections are its whole derive triangle for triangle,
 * normals included.
 *
 * **Reach.** The lattice test reads values and shapes up to
 * {@link TERRAIN_MESHER_REACH} cells above and below the chunk, one cell
 * across (two for a lattice vertex's normal); the soft fit reads
 * {@link SOFT_REACH} cells past a cube's samples every way, three past the
 * chunk across. A job's pad must cover it.
 */
import type { Neighbourhood } from './assembly';
import { POSITION_STEPS_PER_CELL, snorm8, SURFACE_ISO, SURFACE_VERTEX_BYTES, type SurfaceBuffer } from './derived-mesh';
import { DENSITY_FULL, ROLE_MASK, ROLE_SHIFT } from './record';
import { FILL_ROLE, openRolesAt, roleBitmask } from './role-traits';
import { placeSoft, SOFT_REACH, softField, softNormal } from './terrain-soft';

/** Cells above and below a dual cube's two sample layers that its column-lattice height reads. */
export const LATTICE_WINDOW = 2;

/** Cells past the chunk (above and below) the mesher reads voxels of: the lattice window past the cube's samples. */
export const TERRAIN_MESHER_REACH = LATTICE_WINDOW + 1;

/**
 * The steepest slope (rise a cell across, about 39°) the column lattice draws; steeper ground is the soft fit's. Up
 * to it a column's fill sum follows the ground's height closely; past it the columns of a steep wall (a dug tube's
 * lower side) step unevenly from one to the next and the lattice's cell-corner rows show as a comb of ridges.
 */
const LATTICE_STEEPEST = 0.8;

/** {@link LATTICE_STEEPEST} for the cube's four column sums: (2 · full · steepest)² against the summed differences. */
const LATTICE_SLOPE_SQ = (2 * DENSITY_FULL * LATTICE_STEEPEST) ** 2;

const STEPS = POSITION_STEPS_PER_CELL;
const HALF = STEPS / 2;
const R = TERRAIN_MESHER_REACH;
const W = LATTICE_WINDOW;
/** The field's first column (x and z) is this many cells before the chunk: the soft fit's reach past the samples −1 … e. */
const O = SOFT_REACH + 1;

/** Cube corners (bit 0 x, bit 1 y, bit 2 z) and the 12 edges as corner pairs, flat. */
const EDGE_A = new Uint8Array(12);
const EDGE_C = new Uint8Array(12);
{
  let k = 0;
  for (let a = 0; a < 8; a++) for (const bit of [1, 2, 4]) if ((a & bit) === 0) {
    EDGE_A[k] = a;
    EDGE_C[k++] = a | bit;
  }
}

/** Per-thread working arrays, grown to the largest job seen. */
let field = new Uint8Array(0);
/** The field the soft fit blurs: the fill, with the cells of every other body at this level whole. */
let bodies = new Uint8Array(0);
let prefixSum = new Int32Array(0);
let prefixRise = new Uint16Array(0);
/** Per column: the call whose prefix sums it holds (they are built only for columns a lattice test reads). */
let prefixStamp = new Uint32Array(0);
/** Per column: the last call in which a solid non-terrain body cell stood in it. */
let bodyColStamp = new Uint32Array(0);
/** Per column: the last lattice-normal window read (call stamp, window cell, its column height or −1). */
let heightStamp = new Uint32Array(0);
let heightAt = new Int32Array(0);
let heightOf = new Int32Array(0);
let call = 0;
/** Per dual cube: its output vertex, −1 none yet. */
let dual = new Int32Array(0);
/** Output vertices. */
let pos = new Int32Array(3 * 1024);
let nrm = new Int8Array(3 * 1024);
let tris = new Uint32Array(3 * 2048);
let vertexCount = 0;
let triLen = 0;
const lattice = new Map<number, number>();
const corner = new Float64Array(8);
const place = new Float64Array(6);
/** The cube's four column sums (at 5, 6, 9, 10: x-major 4 × 4) from the lattice placement's window. */
const ring = new Int32Array(16);
const cCols = new Int32Array(4);
const cSums = new Int32Array(4);
let ownTotal = 0;
let ownCount = 0;
let ownGx = 0;
let ownGz = 0;
/**
 * Whether field cells kLo … kHi of `col` are solid (full terrain or solid body)
 * with at least one body cell.
 */
function isBodyColumn(
  vals: Int32Array,
  open: Uint8Array,
  bodyOf: ((v: number) => number) | undefined,
  m: number,
  ny: number,
  p: number,
  s: number,
  col: number,
  kLo: number,
  kHi: number,
): boolean {
  const f0 = col * ny;
  const cx = Math.floor(col / m);
  const cz = col - cx * m;
  const src0 = ((cx - O + p) * s + (cz - O + p)) * s + (p - R);
  let hasBody = false;
  for (let k = kLo; k <= kHi; k++) {
    if (field[f0 + k]! === DENSITY_FULL) continue;
    const v = vals[src0 + k]!;
    if (v === 0) return false;
    const role = (v >> ROLE_SHIFT) & ROLE_MASK;
    if (FILL_ROLE[role] === 1 || open[role] === 1) return false;
    if ((bodyOf?.(v) ?? DENSITY_FULL) < SURFACE_ISO) return false;
    hasBody = true;
  }
  return hasBody;
}

/**
 * Where some of a dual cube's four sample columns are solid non-terrain bodies
 * reaching at least as high as the adjacent ground columns (a wall on its
 * foundation), keep the ground flat at the ground columns' own height up to
 * the body face instead of letting the soft fit swell toward the wall above
 * and slit down beside it.
 * Returns 1 when placed (ownTotal, ownCount, ownGx, ownGz set), 0 when body
 * columns are present but the ground slope is too steep for the lattice, or
 * -1 when none is such a body column.
 */
function placeBodyLattice(
  vals: Int32Array,
  open: Uint8Array,
  bodyOf: ((v: number) => number) | undefined,
  m: number,
  ny: number,
  p: number,
  s: number,
  now: number,
  ka: number,
): number {
  let seedSum = 0;
  let seedCount = 0;
  for (let c = 0; c < 4; c++) {
    if (cSums[c]! >= 0 && bodyColStamp[cCols[c]!] !== now) {
      seedSum += cSums[c]!;
      seedCount++;
    }
  }
  if (seedCount === 0) {
    let best = -1;
    for (let c = 0; c < 4; c++) if (cSums[c]! > best) best = cSums[c]!;
    if (best < 0) return -1;
    seedSum = best;
    seedCount = 1;
  }
  let total = 0;
  let g = 0;
  let bodyCount = 0;
  let kHi = ka + Math.floor((seedSum - 1) / (seedCount * DENSITY_FULL));
  let kLo = Math.max(ka, kHi - 1);
  let tMask = 0;
  for (let c = 0; c < 4; c++) {
    const col = cCols[c]!;
    if (bodyColStamp[col] === now && isBodyColumn(vals, open, bodyOf, m, ny, p, s, col, kLo, kHi)) {
      bodyCount++;
      continue;
    }
    if (cSums[c]! < 0) return -1;
    tMask |= 1 << c;
    total += cSums[c]!;
    g++;
  }
  if (g === 0 || bodyCount === 0) return -1;
  const finalHi = ka + Math.floor((total - 1) / (g * DENSITY_FULL));
  if (finalHi !== kHi) {
    kHi = finalHi;
    kLo = Math.max(ka, kHi - 1);
    for (let c = 0; c < 4; c++) {
      if ((tMask & (1 << c)) !== 0) continue;
      if (!isBodyColumn(vals, open, bodyOf, m, ny, p, s, cCols[c]!, kLo, kHi)) return -1;
    }
  }
  let gxSum = 0, gxCount = 0;
  if ((tMask & 0b0011) === 0b0011) { gxSum += cSums[1]! - cSums[0]!; gxCount++; }
  if ((tMask & 0b1100) === 0b1100) { gxSum += cSums[3]! - cSums[2]!; gxCount++; }
  let gzSum = 0, gzCount = 0;
  if ((tMask & 0b0101) === 0b0101) { gzSum += cSums[2]! - cSums[0]!; gzCount++; }
  if ((tMask & 0b1010) === 0b1010) { gzSum += cSums[3]! - cSums[1]!; gzCount++; }
  const gx = gxCount === 0 ? 0 : gxSum / (gxCount * DENSITY_FULL);
  const gz = gzCount === 0 ? 0 : gzSum / (gzCount * DENSITY_FULL);
  if (gx * gx + gz * gz > LATTICE_STEEPEST * LATTICE_STEEPEST) return 0;
  ownTotal = total;
  ownCount = g;
  ownGx = gx;
  ownGz = gz;
  return 1;
}

/** The 4 × 4 column sums round a lattice vertex in the window at its height. */
const wide16 = new Int32Array(16);
/** Weights of the four columns (or rows) across a lattice vertex's gradient: a tent. */
const TENT = [1, 3, 3, 1] as const;

/** An output vertex with its normal (any length). */
function addVertex(qx: number, qy: number, qz: number, nx: number, ny: number, nz: number): number {
  if (3 * vertexCount + 3 > pos.length) {
    const p = new Int32Array(pos.length * 2);
    p.set(pos);
    pos = p;
    const q = new Int8Array(nrm.length * 2);
    q.set(nrm);
    nrm = q;
  }
  const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
  const o = 3 * vertexCount;
  pos[o] = qx;
  pos[o + 1] = qy;
  pos[o + 2] = qz;
  nrm[o] = snorm8(nx / len);
  nrm[o + 1] = snorm8(ny / len);
  nrm[o + 2] = snorm8(nz / len);
  return vertexCount++;
}

/** A triangle of output vertices. */
function addTri(a: number, b: number, c: number): void {
  if (triLen + 3 > tris.length) {
    const t = new Uint32Array(tris.length * 2);
    t.set(tris);
    tris = t;
  }
  tris[triLen++] = a;
  tris[triLen++] = b;
  tris[triLen++] = c;
}

/** A quad a → c → d → f of vertices; vertices shared by collapsed lattice cubes leave one triangle or nothing (zero area). */
function addQuad(a: number, c: number, d: number, f: number): void {
  const whole = a !== c && c !== d && d !== f && f !== a;
  if (whole ? a === d || c === f : (a === f ? 0 : 1) + (c === a ? 0 : 1) + (d === c ? 0 : 1) + (f === d ? 0 : 1) !== 3) return;
  if (whole) {
    addTri(a, c, d);
    addTri(a, d, f);
    return;
  }
  // Two neighbours equal (one shared vertex): the other three corners are the triangle left.
  if (a === f) addTri(c, d, f);
  else if (c === a) addTri(a, d, f);
  else if (d === c) addTri(a, c, f);
  else addTri(a, c, d);
}

function buildSurface(): SurfaceBuffer {
  const vertices = new Uint8Array(vertexCount * SURFACE_VERTEX_BYTES);
  const d = new DataView(vertices.buffer);
  for (let v = 0; v < vertexCount; v++) {
    const at = v * SURFACE_VERTEX_BYTES;
    d.setUint16(at, pos[3 * v]!, true);
    d.setUint16(at + 2, pos[3 * v + 1]!, true);
    d.setUint16(at + 4, pos[3 * v + 2]!, true);
    d.setInt8(at + 8, nrm[3 * v]!);
    d.setInt8(at + 9, nrm[3 * v + 1]!);
    d.setInt8(at + 10, nrm[3 * v + 2]!);
  }
  const t = tris.subarray(0, triLen);
  const indices = vertexCount < 65536 ? new Uint16Array(t) : new Uint32Array(t);
  return { vertexCount, vertices, indices };
}

/**
 * Quantised position along one axis of a vertex at `f` (0 … 1 across the
 * cube) from the cube's first sample at local cell `cell`, kept one step
 * inside the cube.
 */
function inside(cell: number, f: number): number {
  return (cell + 1) * STEPS + HALF + Math.max(1, Math.min(STEPS - 1, Math.round(f * STEPS)));
}

const FILL_ROLE_MASK = roleBitmask((t) => t.shape === 'fill');

/**
 * The ground surface of a job's chunk (or section) from its neighbourhood
 * (pad at least {@link TERRAIN_MESHER_REACH} and the soft fit's reach).
 * `bodyOf`: by a built cell's value, how full of its body it is, the share
 * of it the soft fit counts (absent: every built cell is whole).
 */
export function terrainSurface(n: Neighbourhood, bodyOf?: (v: number) => number): SurfaceBuffer {
  const e = n.edge;
  const p = n.pad;
  const s = n.side;
  if (p < Math.max(R, O)) throw new RangeError(`terrain mesher: pad ${p}, it reads ${Math.max(R, O)} cells past the chunk`);
  vertexCount = 0;
  triLen = 0;
  if (n.roleMask !== undefined && (n.roleMask & FILL_ROLE_MASK) === 0) return buildSurface();
  // The field: columns x, z in −O … e + O − 1 (the samples −1 … e and the soft fit's reach past them; the lattice
  // normals read one past the samples), cells y in −R … e + R − 1; index ((x + O) · m + z + O) · ny + y + R.
  const m = e + 2 * O;
  const ny = e + 2 * R;
  const FSX = m * ny;
  const FSZ = ny;
  const cells = m * m * ny;
  if (field.length < cells) {
    field = new Uint8Array(cells);
    bodies = new Uint8Array(cells);
    prefixSum = new Int32Array(m * m * (ny + 1));
    prefixRise = new Uint16Array(m * m * (ny + 1));
    prefixStamp = new Uint32Array(m * m);
    bodyColStamp = new Uint32Array(m * m);
    heightStamp = new Uint32Array(m * m);
    heightAt = new Int32Array(m * m);
    heightOf = new Int32Array(m * m);
    call = 0;
  }
  call++;
  const F = field;
  const open = openRolesAt(n.level, n.propCellsLevel);
  /** Cells of a body other than the fill (a wall, a footing): the soft fit counts them whole. */
  let built = 0;
  // Read as int32: values past 2^31 would be heap numbers in the loop; the role bits are the same either way.
  const vals = new Int32Array(n.values.buffer, n.values.byteOffset, n.values.length);
  const shapes = n.shapes;
  let inside0 = 0;
  const kLo = R - 1;
  const kHi = R + e;
  const BCS = bodyColStamp;
  const now = call;
  for (let cx = 0; cx < m; cx++) for (let cz = 0; cz < m; cz++) {
    const src = ((cx - O + p) * s + (cz - O + p)) * s + (p - R);
    const col = cx * m + cz;
    const dst = col * ny;
    if (cx >= O - 1 && cx <= e + O && cz >= O - 1 && cz <= e + O) {
      for (let k = 0; k < ny; k++) {
        const v = vals[src + k]!;
        if (v === 0) {
          F[dst + k] = 0;
          continue;
        }
        const role = (v >> ROLE_SHIFT) & ROLE_MASK;
        const d = FILL_ROLE[role] === 1 ? shapes[src + k]! : 0;
        F[dst + k] = d;
        if (FILL_ROLE[role] === 0 && open[role] === 0) {
          built++;
          BCS[col] = now;
        }
        if (d >= SURFACE_ISO && k >= kLo && k <= kHi) inside0++;
      }
    } else {
      for (let k = 0; k < ny; k++) {
        const v = vals[src + k]!;
        if (v === 0) {
          F[dst + k] = 0;
          continue;
        }
        const role = (v >> ROLE_SHIFT) & ROLE_MASK;
        F[dst + k] = FILL_ROLE[role] === 1 ? shapes[src + k]! : 0;
        if (FILL_ROLE[role] === 0 && open[role] === 0) {
          built++;
          BCS[col] = now;
        }
      }
    }
  }
  // All outside or all inside over the samples −1 … e: no sample edge changes sign.
  const samples = e + 2;
  if (inside0 === 0 || inside0 === samples * samples * samples) return buildSurface();
  // Per column, built when a lattice test first reads it: prefix sums of the fill and of the places it rises going
  // up, so every window's test on that column is O(1).
  const PS = prefixSum;
  const PR = prefixRise;
  const stamp = prefixStamp;
  const prefixes = (col: number): void => {
    stamp[col] = now;
    const f0 = col * ny;
    const p0 = col * (ny + 1);
    PS[p0] = 0;
    PR[p0] = 0;
    let sum = 0;
    let rises = 0;
    let prev = 256;
    for (let k = 0; k < ny; k++) {
      const v = F[f0 + k]!;
      sum += v;
      if (v > prev) rises++;
      prev = v;
      PS[p0 + k + 1] = sum;
      PR[p0 + k + 1] = rises;
    }
  };
  /** Field cells ka … kb of the column summed when it is a height function over them (full at ka, empty at kb, never rising), else −1. */
  const columnHeight = (col: number, ka: number, kb: number): number => {
    const f0 = col * ny;
    if (F[f0 + ka]! !== DENSITY_FULL || F[f0 + kb]! !== 0) return -1;
    if (stamp[col] !== now) prefixes(col);
    const p0 = col * (ny + 1);
    // A rise between cells ka … kb (at k when F[k] > F[k − 1], k in ka + 1 … kb).
    if (PR[p0 + kb + 1]! !== PR[p0 + ka + 1]!) return -1;
    return PS[p0 + kb + 1]! - PS[p0 + ka]!;
  };
  const d1 = e + 1;
  if (dual.length < d1 * d1 * d1) dual = new Int32Array(d1 * d1 * d1);
  dual.fill(-1, 0, d1 * d1 * d1);
  lattice.clear();
  const fi = (x: number, y: number, z: number): number => ((x + O) * m + (z + O)) * ny + (y + R);
  const colOf = (x: number, z: number): number => (x + O) * m + (z + O);
  // The soft fit's blurred field, made only when a cube off the lattice asks for it (open ground is lattice
  // throughout): the fill, with the cells of every other body at this level whole (where the job holds any).
  let S: Uint16Array | null = null;
  const soft = (): Uint16Array => {
    if (built === 0) return softField(F, m, ny, n.level === 0);
    const G = bodies;
    for (let cx = 0; cx < m; cx++) for (let cz = 0; cz < m; cz++) {
      const src = ((cx - O + p) * s + (cz - O + p)) * s + (p - R);
      const dst = (cx * m + cz) * ny;
      for (let k = 0; k < ny; k++) {
        const v = vals[src + k]!;
        const role = (v >> ROLE_SHIFT) & ROLE_MASK;
        G[dst + k] = FILL_ROLE[role] === 1 || open[role] === 1 ? F[dst + k]! : (bodyOf?.(v) ?? DENSITY_FULL);
      }
    }
    return softField(G, m, ny, n.level === 0);
  };

  /** Column-lattice placement into place[0…2] (its four column sums into ring 5, 6, 9, 10), or false. */
  const placeLattice = (x: number, y: number, z: number): boolean => {
    // Window cells y − W … y + W + 1 of each sample column: field index ka … kb.
    const ka = y - W + R;
    const kb = ka + 2 * W + 1;
    let total = 0;
    let valid = 0;
    let anyBody = false;
    for (let c = 0; c < 4; c++) {
      const col = colOf(x + (c & 1), z + (c >> 1));
      cCols[c] = col;
      const sum = columnHeight(col, ka, kb);
      cSums[c] = sum;
      if (sum >= 0) {
        ring[(1 + (c & 1)) * 4 + 1 + (c >> 1)] = sum;
        total += sum;
        valid++;
      }
      if (built > 0 && BCS[col] === now) anyBody = true;
    }
    if (anyBody) {
      const bodyHit = placeBodyLattice(vals, open, bodyOf, m, ny, p, s, now, ka);
      if (bodyHit === 1) {
        const rel = ownTotal - ownCount * DENSITY_FULL * W;
        if (rel < 0 || rel > 2 * ownCount * DENSITY_FULL) return false;
        place[0] = (x + 2) * STEPS;
        place[1] = (y - W + 1) * STEPS + Math.round((ownTotal * STEPS) / (ownCount * DENSITY_FULL));
        place[2] = (z + 2) * STEPS;
        return true;
      }
      if (bodyHit === 0) return false;
    }
    if (valid !== 4) return false;
    // Height in local cells: (y − W) + total / (4 · full); kept within [y, y + 2] (the cube's samples ± half a cell).
    const rel = total - 4 * DENSITY_FULL * W;
    if (rel < 0 || rel > 2 * 4 * DENSITY_FULL) return false;
    // A steep slope is the soft fit's: there a column's fill sum steps by whole cells from column to column (a wall's
    // fill changes across, not up), and lattice vertices on their cell-corner rows draw it as a comb of ridges.
    const gx = ring[9]! + ring[10]! - ring[5]! - ring[6]!;
    const gz = ring[6]! + ring[10]! - ring[5]! - ring[9]!;
    if (gx * gx + gz * gz > LATTICE_SLOPE_SQ) return false;
    ownGx = gx / (2 * DENSITY_FULL);
    ownGz = gz / (2 * DENSITY_FULL);
    place[0] = (x + 2) * STEPS;
    place[1] = (y - W + 1) * STEPS + Math.round((total * STEPS) / (4 * DENSITY_FULL));
    place[2] = (z + 2) * STEPS;
    return true;
  };

  /**
   * A heightfield vertex's normal into place[3…5], for a vertex at height
   * `qy` (positions) in the column stack of cube (x, z), from the column
   * heights round it: over the 4 × 4 columns (tent-weighted, a gradient
   * across two to three cells) when each is a height function over the two
   * cells either side of the cell boundary nearest the vertex's height, so
   * the 4-bit fill's rounding (up to 1/30 cell a column) does not band a
   * gentle slope; else, with `own`, across the cube's own four columns (a
   * lattice vertex), and without it nothing (false). The window follows the
   * vertex's height, not the cube's, so every cube of a stack, in any section
   * or chunk, gives the vertex the same normal.
   */
  const latticeNormal = (x: number, z: number, qy: number, own: boolean): boolean => {
    // The cell boundary nearest the vertex's height (positions count from one cell below the chunk): the window, cells
    // fh − 2 … fh + 1, keeps half a cell or more either side of the vertex and stays inside the field (heights −1 … e + 1).
    const fh = Math.round(qy / STEPS) - 1;
    const ka = fh - 2 + R;
    const kb = fh + 1 + R;
    let wide = true;
    for (let k = 0; k < 16; k++) {
      const col = colOf(x - 1 + (k >> 2), z - 1 + (k & 3));
      // Neighbouring vertices mostly share a window: each column keeps its last answer.
      let h: number;
      if (heightStamp[col] === now && heightAt[col] === ka) {
        h = heightOf[col]!;
      } else {
        h = columnHeight(col, ka, kb);
        heightStamp[col] = now;
        heightAt[col] = ka;
        heightOf[col] = h;
      }
      if (h < 0) {
        wide = false;
        break;
      }
      wide16[k] = h;
    }
    let gx = 0, gz = 0;
    if (wide) {
      // Per row: (h₂ + h₃ − h₀ − h₁) / 4, the least-squares slope of four columns weighted 1, 3, 3, 1; the rows
      // weighted the same way (summing to 8).
      for (let k = 0; k < 4; k++) {
        const w = TENT[k]!;
        gx += w * (wide16[8 + k]! + wide16[12 + k]! - wide16[k]! - wide16[4 + k]!);
        gz += w * (wide16[4 * k + 2]! + wide16[4 * k + 3]! - wide16[4 * k]! - wide16[4 * k + 1]!);
      }
      gx /= 32 * DENSITY_FULL;
      gz /= 32 * DENSITY_FULL;
      // A soft vertex on a slope too steep for the lattice reads the blurred field's gradient, as its placement did.
      if (!own && gx * gx + gz * gz > LATTICE_STEEPEST * LATTICE_STEEPEST) return false;
    } else if (own) {
      gx = ownGx;
      gz = ownGz;
    } else {
      return false;
    }
    place[3] = -gx;
    place[4] = 1;
    place[5] = -gz;
    return true;
  };

  /** The cube's corners into `corner` and its gradient normal (outward: density rises into the ground) into place[3…5]. */
  const cubeCorners = (i: number): void => {
    let gx = 0, gy = 0, gz = 0;
    for (let c = 0; c < 8; c++) {
      const v = F[i + (c & 1) * FSX + ((c >> 1) & 1) + ((c >> 2) & 1) * FSZ]!;
      corner[c] = v;
      gx += c & 1 ? v : -v;
      gy += (c >> 1) & 1 ? v : -v;
      gz += (c >> 2) & 1 ? v : -v;
    }
    place[3] = -gx;
    place[4] = -gy;
    place[5] = -gz;
  };
  /** Mean of the edge crossings, cube-relative, into place[0…2]. */
  const placeMean = (): void => {
    let fx = 0, fy = 0, fz = 0, k = 0;
    for (let ed = 0; ed < 12; ed++) {
      const a = EDGE_A[ed]!;
      const c = EDGE_C[ed]!;
      const da = corner[a]!;
      const dc = corner[c]!;
      if (da >= SURFACE_ISO === dc >= SURFACE_ISO) continue;
      const t = (SURFACE_ISO - 0.5 - da) / (dc - da);
      const bit = a ^ c;
      fx += bit === 1 ? t : a & 1;
      fy += bit === 2 ? t : (a >> 1) & 1;
      fz += bit === 4 ? t : (a >> 2) & 1;
      k++;
    }
    place[0] = fx / k;
    place[1] = fy / k;
    place[2] = fz / k;
  };

  const vertexOf = (x: number, y: number, z: number): number => {
    const key = ((x + 1) * d1 + (z + 1)) * d1 + (y + 1);
    const had = dual[key]!;
    if (had >= 0) return had;
    let v: number;
    if (placeLattice(x, y, z)) {
      // Cubes of one stack at one height share the vertex (its normal does not depend on which cube found it).
      const lk = ((x + 1) * d1 + (z + 1)) * 0x20000 + place[1]!;
      const shared = lattice.get(lk);
      if (shared === undefined) {
        latticeNormal(x, z, place[1]!, true);
        v = addVertex(place[0]!, place[1]!, place[2]!, place[3]!, place[4]!, place[5]!);
        lattice.set(lk, v);
      } else {
        v = shared;
      }
    } else {
      const i = fi(x, y, z);
      S ??= soft();
      cubeCorners(i);
      if (!placeSoft(S, i, FSX, FSZ, place)) placeMean();
      // Off the cube's centre planes across (x and z): the centre line is a column-lattice vertex's, and a centre plane
      // is the face between two chunks or nodes, where a vertex of one cube would leave an edge lying in the face.
      const qx0 = inside(x, place[0]!);
      const qy = inside(y, place[1]!);
      const qz0 = inside(z, place[2]!);
      const qx = qx0 === (x + 2) * STEPS ? qx0 + 1 : qx0;
      const qz = qz0 === (z + 2) * STEPS ? qz0 + 1 : qz0;
      // Ground that is a heightfield round the vertex (a cube of a slope whose lattice height lies outside it) takes
      // the columns' slope, as the lattice vertices beside it do; else the blurred field's gradient at the quantised
      // place, so it is the same bits wherever the vertex is made.
      if (!latticeNormal(x, z, qy, false)) {
        const f0 = (qx - (x + 1) * STEPS - HALF) / STEPS, f1 = (qy - (y + 1) * STEPS - HALF) / STEPS, f2 = (qz - (z + 1) * STEPS - HALF) / STEPS;
        softNormal(S, i, FSX, FSZ, f0, f1, f2, place);
      }
      v = addVertex(qx, qy, qz, place[3]!, place[4]!, place[5]!);
    }
    dual[key] = v;
    return v;
  };

  for (let x = 0; x < e; x++) for (let z = 0; z < e; z++) {
    const col = fi(x, 0, z);
    for (let y = 0; y < e; y++) {
      const i = col + y;
      const isIn = F[i]! >= SURFACE_ISO;
      // Along +x: the quad joins the dual cubes at (x, y−1…y, z−1…z), ordered round +x (y, then z).
      if (isIn !== F[i + FSX]! >= SURFACE_ISO) {
        const a = vertexOf(x, y - 1, z - 1), c = vertexOf(x, y, z - 1), d = vertexOf(x, y, z), f = vertexOf(x, y - 1, z);
        if (isIn) addQuad(a, c, d, f);
        else addQuad(a, f, d, c);
      }
      // Along +y: round +y is z, then x.
      if (isIn !== F[i + 1]! >= SURFACE_ISO) {
        const a = vertexOf(x - 1, y, z - 1), c = vertexOf(x - 1, y, z), d = vertexOf(x, y, z), f = vertexOf(x, y, z - 1);
        if (isIn) addQuad(a, c, d, f);
        else addQuad(a, f, d, c);
      }
      // Along +z: round +z is x, then y.
      if (isIn !== F[i + FSZ]! >= SURFACE_ISO) {
        const a = vertexOf(x - 1, y - 1, z), c = vertexOf(x, y - 1, z), d = vertexOf(x, y, z), f = vertexOf(x - 1, y, z);
        if (isIn) addQuad(a, c, d, f);
        else addQuad(a, f, d, c);
      }
    }
  }
  return buildSurface();
}
