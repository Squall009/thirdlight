/**
 * A fog body's gas written from its record: the open cells inside a box,
 * each at the body's density, thinned by the fade toward the box's four
 * sides and its top.
 *
 * - **Which cells**: a cell whose middle lies inside the box, holding air or
 *   the gas of a body whose box holds it (the body's own gas). Ground, built
 *   cells, openings, liquids and another gas are never written (as the gas
 *   brush's `gas` mode), and a cell a structure's wall stands over (the
 *   reader's `stops`) is left as it is.
 * - **Its density**: round(density × min(1, d / fade)), d the distance in
 *   cells from the cell's middle to the nearest of the four sides and the
 *   top. The bottom is not faded: fog lies on the ground. A fade of 0 is a
 *   hard box; a cell whose density rounds to none is air.
 * - **Patches**: patchiness p is the share of the body's ground left clear.
 *   Each cell column reads 2D value noise at its middle (its lattice a
 *   patch's size, on the world's grid with the engine's one seed, so two
 *   bodies side by side agree and a cell's value still follows from the
 *   bodies and that cell alone), spread toward even ranks by a smoothstep,
 *   and gives a weight w: 0 below p, 1 above p + min(p, 0.25), soft
 *   between. A column of weight 0 holds no gas at any height (a hole runs
 *   the bank's whole height, so it reads as a gap, not a thin place); the
 *   others are lowered to a top at 40 % to 100 % of the box's height by w,
 *   the fade measured to that top, and thinned by w: thin columns are low
 *   tufts, not even sheets. p = 0 skips all of it (the even fill, byte for
 *   byte).
 * - **What a body owns**: its gas material's cells inside its box. A rewrite
 *   reads the bodies as they are now and the boxes of the records they left
 *   (`gone`: a body moved, resized, given another gas, deleted): a cell of
 *   such a box holding that gas is the body's to clear. Fog of a body's
 *   material painted inside its box is the body's, and is written over.
 * - **Two bodies over a cell**: the denser wins (never a sum); between two
 *   as dense the cell's own gas stays, else the lower material id.
 * - **A clip** (a body in a structure grid: that grid's box): cells outside
 *   it are not the body's; the fade is still measured to the body's own box.
 *
 * Every cell's value follows from the bodies and that cell alone, so the
 * caller works a chunk at a time, writing each chunk's cells before reading
 * the next: no list of a body's cells is stored or held, and a box wider
 * than any one stroke's work is written the same way. A fog body is never
 * contained: nothing it meets is a leak.
 *
 * Pure: the world is read through the caller's reader; the writes are
 * returned, never made.
 */
import { valueNoise01 } from '@thirdlight/shared';
import { MATERIAL_AIR, recordValue, valueMaterial, valueRole, VOXEL_ROLE } from '../record';
import { isGasRole } from '../role-traits';
import type { CellBox } from '../stroke';
import type { CellWrites } from '../water/body';
import { FILL_OUTSIDE, type FillWorld } from '../water/level-fill';

/** A fog body in cells: its box's faces (a cell's middle inside them is inside), its gas, its density (1–15) and its fade. */
export interface FogBodySpec {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minZ: number;
  readonly maxZ: number;
  readonly material: number;
  readonly density: number;
  /** Cells over which the density falls to none toward the sides and the top (0: a hard box). */
  readonly fade: number;
  /** 0–1: the share of the body's ground left clear of gas (0: an even fill). */
  readonly patchiness: number;
  /** A patch's size in cells (the noise's lattice; read while `patchiness` is above 0). */
  readonly patchCells: number;
  /** The only cells it may hold (inclusive; absent: no bound but its box): a structure grid's box. */
  readonly clip?: CellBox;
}

/**
 * The patches' noise seed: one for every body of every world, so the pattern is the world grid's own (no seed is
 * stored, and two bodies side by side agree).
 */
export const FOG_PATCH_SEED = 0x51f06;

/** The noise's ends cut off before the remap (value noise seldom reaches 0 or 1, so the clear share would fall short of p). */
const PATCH_NOISE_TRIM = 0.02;
/** The widest soft band between a cleared column and a full one, as a share of the remapped noise. */
const PATCH_BAND_MAX = 0.25;
/** A thinnest column's top as a share of the box's height (a full column's top is the box's). */
const PATCH_LOW_TOP = 0.4;

/** A column's weight from a body's patches (0: no gas; 1: the full column). */
export function fogPatchWeight(b: FogBodySpec, x: number, z: number): number {
  const n = valueNoise01((x + 0.5) / b.patchCells, (z + 0.5) / b.patchCells, FOG_PATCH_SEED);
  const t = Math.min(1, Math.max(0, (n - PATCH_NOISE_TRIM) / (1 - 2 * PATCH_NOISE_TRIM)));
  const u = t * t * (3 - 2 * t);
  const p = b.patchiness;
  return Math.min(1, Math.max(0, (u - p) / Math.min(p, PATCH_BAND_MAX)));
}

/** A body's patches: the share of its ground left clear (0–1) and a patch's size in metres. */
export interface FogPatches {
  readonly patchiness: number;
  readonly metres: number;
}

/**
 * A body's spec from its record: the box standing on `at` (its bottom centre, metres), `size` metres across, high
 * and deep; the fade in metres; `cellM` the world's cell edge in metres; `patches` its patchiness (absent: an even
 * fill).
 */
export function fogBodySpec(at: readonly [number, number, number], size: readonly [number, number, number], material: number, density: number, fadeM: number, cellM: number, patches?: FogPatches): FogBodySpec {
  return {
    minX: (at[0] - size[0] / 2) / cellM,
    maxX: (at[0] + size[0] / 2) / cellM,
    minY: at[1] / cellM,
    maxY: (at[1] + size[1]) / cellM,
    minZ: (at[2] - size[2] / 2) / cellM,
    maxZ: (at[2] + size[2] / 2) / cellM,
    material,
    density,
    fade: Math.max(0, fadeM) / cellM,
    patchiness: patches === undefined ? 0 : Math.min(1, Math.max(0, patches.patchiness)),
    patchCells: patches === undefined ? 1 : patches.metres / cellM,
  };
}

/** The first and last cell whose middle lies in [lo, hi) (first > last: none). */
const span = (lo: number, hi: number): [number, number] => [Math.ceil(lo - 0.5) || 0, Math.ceil(hi - 0.5) - 1];

/** The cells whose middles lie inside a body's box (inclusive; null: none). */
export function fogCellBox(b: FogBodySpec): CellBox | null {
  const [minX, maxX] = span(b.minX, b.maxX);
  const [minY, maxY] = span(b.minY, b.maxY);
  const [minZ, maxZ] = span(b.minZ, b.maxZ);
  const box = minX > maxX || minY > maxY || minZ > maxZ ? null : { minX, maxX, minY, maxY, minZ, maxZ };
  return box === null || b.clip === undefined ? box : boxMeet(box, b.clip);
}

/** The density a body gives cell (x, y, z): -1 outside its box, else 0 … its density (0: faded to none at its rim). */
export function fogDensityAt(b: FogBodySpec, x: number, y: number, z: number): number {
  const cx = x + 0.5;
  const cy = y + 0.5;
  const cz = z + 0.5;
  if (cx < b.minX || cx >= b.maxX || cy < b.minY || cy >= b.maxY || cz < b.minZ || cz >= b.maxZ) return -1;
  const k = b.clip;
  if (k !== undefined && (x < k.minX || x > k.maxX || y < k.minY || y > k.maxY || z < k.minZ || z > k.maxZ)) return -1;
  if (b.patchiness <= 0) {
    if (b.fade <= 0) return b.density;
    return Math.round(b.density * Math.min(1, Math.min(cx - b.minX, b.maxX - cx, cz - b.minZ, b.maxZ - cz, b.maxY - cy) / b.fade));
  }
  const w = fogPatchWeight(b, x, z);
  if (w <= 0) return 0;
  const top = b.minY + (b.maxY - b.minY) * (PATCH_LOW_TOP + (1 - PATCH_LOW_TOP) * w);
  if (cy >= top) return 0;
  const fade = b.fade <= 0 ? 1 : Math.min(1, Math.min(cx - b.minX, b.maxX - cx, cz - b.minZ, b.maxZ - cz, top - cy) / b.fade);
  return Math.round(b.density * fade * w);
}

/** Two boxes' common cells (null: none). */
export function boxMeet(a: CellBox, b: CellBox): CellBox | null {
  const m = { minX: Math.max(a.minX, b.minX), maxX: Math.min(a.maxX, b.maxX), minY: Math.max(a.minY, b.minY), maxY: Math.min(a.maxY, b.maxY), minZ: Math.max(a.minZ, b.minZ), maxZ: Math.min(a.maxZ, b.maxZ) };
  return m.minX > m.maxX || m.minY > m.maxY || m.minZ > m.maxZ ? null : m;
}

/** The chunks (of `shift`: log2 of the chunk's edge) the boxes meet, each once, in x, z, y order. */
export function fogChunks(boxes: readonly CellBox[], shift: number): Array<readonly [number, number, number]> {
  const seen = new Map<string, readonly [number, number, number]>();
  for (const b of boxes) {
    for (let cx = b.minX >> shift; cx <= b.maxX >> shift; cx++) {
      for (let cz = b.minZ >> shift; cz <= b.maxZ >> shift; cz++) {
        for (let cy = b.minY >> shift; cy <= b.maxY >> shift; cy++) {
          const k = `${cx},${cy},${cz}`;
          if (!seen.has(k)) seen.set(k, [cx, cy, cz]);
        }
      }
    }
  }
  return [...seen.values()].sort((a, b) => a[0] - b[0] || a[2] - b[2] || a[1] - b[1]);
}

/** Growing lists of a chunk's writes. */
class Writes {
  cells: number[] = [];
  values: number[] = [];
  push(x: number, y: number, z: number, v: number): void {
    this.cells.push(x, y, z);
    this.values.push(v);
  }
  done(): CellWrites {
    return { cells: Int32Array.from(this.cells), values: Uint32Array.from(this.values) };
  }
}

/**
 * The value a cell takes from the bodies (`bodies` as they are now, `gone` the records they left), or null when the
 * cell keeps what it holds: it holds that already, or it is not theirs to write (a cell no box holds, ground, a built cell, an opening, a liquid, another gas, a cell a
 * structure stops or outside the world).
 */
export function fogCellValue(bodies: readonly FogBodySpec[], gone: readonly FogBodySpec[], world: FillWorld, x: number, y: number, z: number): number | null {
  const v = world.value(x, y, z);
  if (v === FILL_OUTSIDE) return null;
  const mat = valueMaterial(v);
  const air = mat === MATERIAL_AIR;
  if (!air && !isGasRole(valueRole(v))) return null;
  let owned = air;
  let held = false;
  let best = 0;
  let bestMat = 0;
  for (const b of bodies) {
    const d = fogDensityAt(b, x, y, z);
    if (d < 0) continue;
    held = true;
    if (b.material === mat) owned = true;
    if (d > best || (d === best && d > 0 && bestMat !== mat && (b.material === mat || b.material < bestMat))) {
      best = d;
      bestMat = b.material;
    }
  }
  if (!air) for (const g of gone) if (g.material === mat && fogDensityAt(g, x, y, z) >= 0) held = owned = true;
  if (!held || !owned || world.stops?.(x, y, z) === true) return null;
  const next = best > 0 ? recordValue(bestMat, VOXEL_ROLE.gas, best, 0) : 0;
  return next === v ? null : next;
}

/**
 * Whether a cell's value is a body's to write (its gas, inside the box of a body of that gas): what a hand edit's
 * capture reads as air, so a body's gas is never kept as a structure's hand edit.
 */
export function fogOwnsCell(bodies: readonly FogBodySpec[], x: number, y: number, z: number, v: number): boolean {
  if (v === 0 || !isGasRole(valueRole(v))) return false;
  const mat = valueMaterial(v);
  for (const b of bodies) if (b.material === mat && fogDensityAt(b, x, y, z) >= 0) return true;
  return false;
}

/**
 * One chunk's writes: every cell of chunk (cx, cy, cz) inside one of `regions` (each cell once) whose value from
 * the bodies differs from what it holds.
 */
export function fogChunkWrites(chunk: readonly [number, number, number], shift: number, regions: readonly CellBox[], bodies: readonly FogBodySpec[], gone: readonly FogBodySpec[], world: FillWorld): CellWrites {
  const edge = 1 << shift;
  const own: CellBox = { minX: chunk[0] << shift, maxX: ((chunk[0] + 1) << shift) - 1, minY: chunk[1] << shift, maxY: ((chunk[1] + 1) << shift) - 1, minZ: chunk[2] << shift, maxZ: ((chunk[2] + 1) << shift) - 1 };
  const parts = regions.map((r) => boxMeet(r, own)).filter((r): r is CellBox => r !== null);
  const out = new Writes();
  const done = parts.length > 1 ? new Uint8Array(edge * edge * edge) : null;
  for (const p of parts) {
    for (let x = p.minX; x <= p.maxX; x++) {
      for (let z = p.minZ; z <= p.maxZ; z++) {
        for (let y = p.minY; y <= p.maxY; y++) {
          if (done !== null) {
            const i = ((x - own.minX) * edge + (z - own.minZ)) * edge + (y - own.minY);
            if (done[i] === 1) continue;
            done[i] = 1;
          }
          const next = fogCellValue(bodies, gone, world, x, y, z);
          if (next !== null) out.push(x, y, z, next);
        }
      }
    }
  }
  return out.done();
}

/** The cells a rewrite must look at: every box of the bodies changed (as they were and are) and, of `edits` (cells changed some other way), the parts inside a body's box. */
export function fogRegions(changed: readonly FogBodySpec[], bodies: readonly FogBodySpec[], edits: readonly CellBox[]): CellBox[] {
  const out: CellBox[] = [];
  for (const b of changed) {
    const c = fogCellBox(b);
    if (c !== null) out.push(c);
  }
  for (const b of bodies) {
    const c = fogCellBox(b);
    if (c === null) continue;
    for (const e of edits) {
      const m = boxMeet(c, e);
      if (m !== null) out.push(m);
    }
  }
  return out;
}
