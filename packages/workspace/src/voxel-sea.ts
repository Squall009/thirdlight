/**
 * A world's sea mask built from its voxels (`@thirdlight/voxel` `sea.ts` for
 * the flood and the column rule): the surface row's chunks read through the
 * far build's own reader (`FarWorldSource`: the world grid, its prop overlay
 * and its structure grids where they stand), the columns' openness marked,
 * the flood run, the mask written beside the far cache (`sea.bin`).
 *
 * The openness of every column is kept in memory by world (derived, never
 * stored): a rebuild after an edit reads only the changed chunks of the
 * surface row and floods again, since a dig can join a dry basin to the sea
 * and a fill can cut one off, so the flood is always whole. A process that
 * starts without it reads the row once.
 */
import { chunksPerRegionSide, floodSeaMask, markSeaOpen, markSeaOpenAir, parseRegionFileName, seaMaskAt, seaSurfaceRow, SEA_COLUMN_CELLS, valueMaterial, type DenseChunk, type SeaMask, type SeaSpec } from '@thirdlight/voxel';
import { writeSeaMask, type FarWorldSource } from './voxel-far-cache';

/** A box of 2 m columns. */
export interface SeaBox {
  readonly x0: number;
  readonly z0: number;
  readonly width: number;
  readonly depth: number;
}

/** The box of 2 m columns a world's region files cover (its edge is the sea's edge), or null: no region file. */
export function seaBoxOf(source: FarWorldSource): SeaBox | null {
  const m = source.manifest;
  const side = chunksPerRegionSide(source.grid, m.footprint);
  let lo: [number, number] | null = null;
  let hi: [number, number] = [0, 0];
  for (const name of m.regions) {
    const at = parseRegionFileName(m.layout, name);
    if (at === null) continue;
    if (lo === null) {
      lo = [at.rx, at.rz];
      hi = [at.rx, at.rz];
    } else {
      lo = [Math.min(lo[0], at.rx), Math.min(lo[1], at.rz)];
      hi = [Math.max(hi[0], at.rx), Math.max(hi[1], at.rz)];
    }
  }
  if (lo === null) return null;
  const per = (side * source.grid.edge) / SEA_COLUMN_CELLS;
  return { x0: lo[0] * per, z0: lo[1] * per, width: (hi[0] - lo[0] + 1) * per, depth: (hi[1] - lo[1] + 1) * per };
}

interface Openness {
  readonly level: number;
  readonly box: SeaBox;
  readonly open: Uint8Array;
  /** The mask last flooded from it. */
  readonly mask?: SeaMask;
}

/** By world folder: the columns' openness at a level over a box. */
const openness = new Map<string, Openness>();

/** Marks the columns of chunk column (cx, cz) in the surface row: cleared, then read from the world. */
function readColumn(o: Openness, source: FarWorldSource, cx: number, cz: number): void {
  const e = source.grid.edge;
  const row = seaSurfaceRow(o.level);
  const cy = Math.floor(row / e);
  for (let lx = 0; lx < e; lx += SEA_COLUMN_CELLS) for (let lz = 0; lz < e; lz += SEA_COLUMN_CELLS) {
    const i = (cx * e + lx) / SEA_COLUMN_CELLS - o.box.x0;
    const k = (cz * e + lz) / SEA_COLUMN_CELLS - o.box.z0;
    if (i >= 0 && k >= 0 && i < o.box.width && k < o.box.depth) o.open[k * o.box.width + i] = 0;
  }
  const cells = source.chunk(cx, cy, cz);
  if (cells === null || (typeof cells === 'number' && valueMaterial(cells) === 0)) markSeaOpenAir(o.open, o.box, source.grid, cx, cz);
  else if (typeof cells !== 'number') markSeaOpen(o.open, o.box, source.grid, cx, cy, cz, cells as DenseChunk, o.level);
}

/**
 * The sea mask of a world (null: the world has no sea or no region file) and
 * the chunk columns whose sea flipped against `before` (the mask the far
 * cache was built with; absent: what this process last flooded; none known:
 * none listed, a whole build follows). `source` reads the world without the
 * sea (its openness is the ground's). `changed`: the chunks an edit changed,
 * read again over what this process knows of the world (all of the row when
 * it knows nothing yet, or the level or box moved).
 */
export function worldSeaMask(source: FarWorldSource, sea: SeaSpec | null, changed?: ReadonlyArray<{ readonly cx: number; readonly cz: number }>, before?: SeaMask | null): { readonly mask: SeaMask; readonly flipped: Array<{ readonly cx: number; readonly cz: number }> } | null {
  const box = sea === null ? null : seaBoxOf(source);
  if (sea === null || box === null) {
    openness.delete(source.worldDir);
    return null;
  }
  const had = openness.get(source.worldDir);
  const same = had !== undefined && had.level === sea.level && had.box.x0 === box.x0 && had.box.z0 === box.z0 && had.box.width === box.width && had.box.depth === box.depth;
  const e = source.grid.edge;
  const perChunk = e / SEA_COLUMN_CELLS;
  let o: Openness;
  let moved = true;
  if (same && changed !== undefined) {
    o = had!;
    const seen = new Set<string>();
    const was = o.open.slice();
    for (const c of changed) {
      const key = `${c.cx},${c.cz}`;
      if (seen.has(key)) continue;
      seen.add(key);
      readColumn(o, source, c.cx, c.cz);
    }
    // No column's openness moved: the flood would give the mask it gave last.
    moved = had!.mask === undefined || !sameBytes(was, o.open);
  } else {
    o = { level: sea.level, box, open: new Uint8Array(box.width * box.depth) };
    for (let i = 0; i < box.width; i += perChunk) for (let k = 0; k < box.depth; k += perChunk) readColumn(o, source, (box.x0 + i) / perChunk, (box.z0 + k) / perChunk);
  }
  const mask = moved ? floodSeaMask(box, o.open, 0) : had!.mask!;
  const old = before === undefined ? (same ? had!.mask : undefined) : before;
  const flipped = new Map<string, { cx: number; cz: number }>();
  if (old != null && old !== mask) for (const c of flippedColumns(old, mask)) {
    const cx = Math.floor(c.x / perChunk);
    const cz = Math.floor(c.z / perChunk);
    flipped.set(`${cx},${cz}`, { cx, cz });
  }
  openness.set(source.worldDir, { ...o, mask });
  return { mask, flipped: [...flipped.values()] };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** The 2 m columns sea in one mask and not the other (either box; a byte of bits compared at once where the boxes agree). */
export function flippedColumns(a: SeaMask, b: SeaMask): Array<{ readonly x: number; readonly z: number }> {
  const out: Array<{ x: number; z: number }> = [];
  if (a.x0 === b.x0 && a.z0 === b.z0 && a.width === b.width && a.depth === b.depth) {
    const n = a.width * a.depth;
    for (let byte = 0; byte < a.bits.length; byte++) {
      const diff = a.bits[byte]! ^ b.bits[byte]!;
      if (diff === 0) continue;
      for (let bit = 0; bit < 8; bit++) {
        const c = byte * 8 + bit;
        if (c < n && (diff >> bit) & 1) out.push({ x: a.x0 + (c % a.width), z: a.z0 + Math.floor(c / a.width) });
      }
    }
    return out;
  }
  const x0 = Math.min(a.x0, b.x0);
  const z0 = Math.min(a.z0, b.z0);
  const x1 = Math.max(a.x0 + a.width, b.x0 + b.width);
  const z1 = Math.max(a.z0 + a.depth, b.z0 + b.depth);
  for (let z = z0; z < z1; z++) for (let x = x0; x < x1; x++) if (seaMaskAt(a, x, z) !== seaMaskAt(b, x, z)) out.push({ x, z });
  return out;
}

/** The 2 m columns sea in either mask (null: none). */
export function seaColumnsOf(...masks: ReadonlyArray<SeaMask | null>): Array<{ readonly x: number; readonly z: number }> {
  const seen = new Set<string>();
  const out: Array<{ x: number; z: number }> = [];
  for (const m of masks) {
    if (m === null) continue;
    for (let byte = 0; byte < m.bits.length; byte++) {
      if (m.bits[byte] === 0) continue;
      for (let bit = 0; bit < 8; bit++) {
        const c = byte * 8 + bit;
        if (c >= m.width * m.depth || ((m.bits[byte]! >> bit) & 1) === 0) continue;
        const x = m.x0 + (c % m.width);
        const z = m.z0 + Math.floor(c / m.width);
        const k = `${x},${z}`;
        if (seen.has(k)) continue;
        seen.add(k);
        out.push({ x, z });
      }
    }
  }
  return out;
}

/** {@link worldSeaMask} at `revision`, written into `cacheDir` (removed when the world has no sea). */
export function writeWorldSeaMask(source: FarWorldSource, cacheDir: string, sea: SeaSpec | null, revision: number, changed?: ReadonlyArray<{ readonly cx: number; readonly cz: number }>): SeaMask | null {
  const built = worldSeaMask(source, sea, changed);
  const mask = built === null ? null : { ...built.mask, revision };
  writeSeaMask(cacheDir, mask);
  return mask;
}

/** Forgets what this process knows of a world's columns (its folder replaced or removed). */
export function forgetSeaColumns(worldDir: string): void {
  openness.delete(worldDir);
}
