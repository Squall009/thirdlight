/**
 * The colours the light volume bounces: each open cell of a kept brick carries the mean colour of the solid cells
 * across its faces, from the chunks' shader grids and the materials' looks. A look's colour is its tint times the mean
 * colour of its albedo texture for the side seen (the floor set under a cell, the ceiling set over it, the wall set
 * beside it), so a white plaster bounces as plaster and a tinted brick as the darker brick it draws; a look with no
 * texture set bounces its colour, and a textured look whose texture means are not known yet bounces the probes' grey.
 *
 * The texture means are read once a session from each texture's file (voxel-material-means.ts: its smallest levels
 * averaged, the colour at a coarse level, so the volume needs no per-frame read); beside the colour, the ORM's A (the
 * glow mask) read texel for texel at the tail's largest level, so each side also has the mean of what its glow draws:
 * colour × mask.
 *
 * The glow a cell gives its rays' hits, written beside its colour: the mean, over the solid cells across its faces, of
 * each one's material's glow (one value a material: its glow colour × strength × the mean of what it draws, the tint
 * times its wall set's texture mean of colour × glow mask, or its flat colour without a set); 0 where none glows. Never
 * stored per voxel: a material's glow is its record's, its mask its texture's.
 */
import * as THREE from 'three/webgpu';
import { MATERIAL_BITS } from '@thirdlight/voxel';

import { BOUNCE_ALBEDO } from './surface-probes';
import { volumeEncode, VOLUME_CHUNK_EDGE as EDGE, VOLUME_GRID_SIDE as SIDE } from './voxel-light-volume-layout';
import type { VoxelMaterialLook } from './voxel-surface';

/**
 * By voxel id, the means of its wall, floor and ceiling layers (null: none of that side): the mean linear colour (r, g,
 * b), then, where the glow mask was read, the mean of colour × glow mask (three more: what its glow draws; absent: the
 * colour's, a mask of 1).
 */
export type VolumeBounceMeans = ReadonlyMap<number, readonly [readonly number[] | null, readonly number[] | null, readonly number[] | null]>;

/** A layer's mean of what its glow draws (colour × glow mask): its last three where measured, else its colour's. */
function drawnGlowMean(mean: readonly number[]): readonly number[] {
  return mean.length >= 6 ? mean.slice(3, 6) : mean;
}

/** The side of a solid cell a neighbour across `dy` sees: 0 its wall (beside), 1 its floor (the cell over it), 2 its ceiling (under it). */
function side(dy: number): number {
  return dy < 0 ? 1 : dy > 0 ? 2 : 0;
}

/**
 * The linear colour a look bounces seen from `side` (0 wall, 1 floor, 2 ceiling): its tint times its texture's mean
 * there (the wall's where it has no set for that side); a white look whose texture means are not known (none measured
 * yet, or no set) bounces the default grey.
 */
export function volumeLookBounce(look: VoxelMaterialLook, means: readonly (readonly number[] | null)[] | null, at: number): [number, number, number] {
  const tint = new THREE.Color().setHex(look.colour);
  const mean = means === null ? null : (means[at] ?? means[0] ?? null);
  if (mean !== null) return [tint.r * mean[0]!, tint.g * mean[1]!, tint.b * mean[2]!];
  if (look.colour === 0xffffff) return [BOUNCE_ALBEDO, BOUNCE_ALBEDO, BOUNCE_ALBEDO];
  return [tint.r, tint.g, tint.b];
}

function packRgba(r: number, g: number, b: number): number {
  const q = (v: number): number => Math.max(0, Math.min(255, Math.round(v * 255)));
  return (q(r) | (q(g) << 8) | (q(b) << 16) | (255 << 24)) >>> 0;
}

const NEIGHBOURS: readonly (readonly [number, number, number])[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

/** A grid of the volume's: a chunk's shader grid (34³ with its border) or its one entry. */
export type VolumeChunkGrid = Uint16Array | number;

/** Where the volume reads a chunk's grid by `cx,cy,cz` (a map of them, or the grids with glowing liquid written in). */
export interface VolumeGridSource {
  get(key: string): VolumeChunkGrid | undefined;
}

/**
 * The radiance a material's surfaces give off into the volume (linear rgb; null: it does not glow): its look's glow
 * times the mean of what it draws, the tint times its wall set's texture mean of colour × glow mask (the side terrain
 * draws everywhere and construction on every face but floors and ceilings), or the tint alone without a set or before
 * the means are measured (as it draws with no set: its flat colour, glowing whole).
 */
export function volumeLookGlow(look: VoxelMaterialLook, means: readonly (readonly number[] | null)[] | null): [number, number, number] | null {
  const g = look.glow;
  if (g === undefined || g[0] + g[1] + g[2] <= 0) return null;
  const tint = new THREE.Color().setHex(look.colour);
  const wall = means?.[0] ?? null;
  const mean = wall === null ? null : drawnGlowMean(wall);
  const c = mean === null ? [tint.r, tint.g, tint.b] : [tint.r * mean[0]!, tint.g * mean[1]!, tint.b * mean[2]!];
  return [g[0] * c[0]!, g[1] * c[1]!, g[2] * c[2]!];
}

/** The colours of the looks seen, packed, cached by grid entry and side for one pass over bricks; and their glows. */
export class VolumeColourCache {
  private readonly words = new Map<number, number>();
  private readonly glows = new Map<number, readonly [number, number, number] | null>();

  constructor(
    private readonly look: (material: number) => VoxelMaterialLook,
    private readonly means: VolumeBounceMeans | null,
  ) {}

  /** The glow of grid entry `entry`'s material (null: none). */
  glow(entry: number): readonly [number, number, number] | null {
    const m = entry & ((1 << MATERIAL_BITS) - 1);
    let g = this.glows.get(m);
    if (g === undefined) {
      g = volumeLookGlow(this.look(m), this.means === null ? null : (this.means.get(m) ?? null));
      this.glows.set(m, g);
    }
    return g;
  }

  /** The packed colour of grid entry `entry` seen from `at` (0 wall, 1 floor, 2 ceiling). */
  word(entry: number, at: number): number {
    const m = entry & ((1 << MATERIAL_BITS) - 1);
    const k = m * 4 + at;
    let c = this.words.get(k);
    if (c === undefined) {
      const rgb = volumeLookBounce(this.look(m), this.means === null ? null : (this.means.get(m) ?? null), at);
      c = packRgba(rgb[0], rgb[1], rgb[2]);
      this.words.set(k, c);
    }
    return c;
  }
}

/**
 * The packed colour of level-0 open cell (x, y, z) in `grid` (the chunk holding it, at chunk `c`): the mean of the
 * colours of the cells across its faces that hold a material, each seen from its side; 0 where none does (or the cell
 * is not open).
 */
export function volumeCellColour(grid: Uint16Array, c: readonly number[], x: number, y: number, z: number, colours: VolumeColourCache): number {
  const at = (lx: number, ly: number, lz: number): number => grid[((lx + 1) * SIDE + (lz + 1)) * SIDE + (ly + 1)]!;
  const lx = x - c[0]! * EDGE;
  const ly = y - c[1]! * EDGE;
  const lz = z - c[2]! * EDGE;
  if (at(lx, ly, lz) !== 0) return 0;
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (const [dx, dy, dz] of NEIGHBOURS) {
    const e = at(lx + dx, ly + dy, lz + dz);
    if (e === 0) continue;
    const w = colours.word(e, side(dy));
    r += w & 255;
    g += (w >>> 8) & 255;
    b += (w >>> 16) & 255;
    n++;
  }
  return n === 0 ? 0 : (Math.round(r / n) | (Math.round(g / n) << 8) | (Math.round(b / n) << 16) | (255 << 24)) >>> 0;
}

/**
 * The glow word of level-0 open cell (x, y, z) in `grid` (as {@link volumeCellColour} reads it): the mean, over the
 * cells across its faces that hold a material, of each one's glow (a cell beside a glowing and a plain face takes half
 * the glow), packed as the light is (`volumeEncode`); 0 where none glows (or the cell is not open).
 */
export function volumeCellGlow(grid: Uint16Array, c: readonly number[], x: number, y: number, z: number, colours: VolumeColourCache): number {
  const at = (lx: number, ly: number, lz: number): number => grid[((lx + 1) * SIDE + (lz + 1)) * SIDE + (ly + 1)]!;
  const lx = x - c[0]! * EDGE;
  const ly = y - c[1]! * EDGE;
  const lz = z - c[2]! * EDGE;
  if (at(lx, ly, lz) !== 0) return 0;
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  let lit = false;
  for (const [dx, dy, dz] of NEIGHBOURS) {
    const e = at(lx + dx, ly + dy, lz + dz);
    if (e === 0) continue;
    n++;
    const w = colours.glow(e);
    if (w === null) continue;
    lit = true;
    r += w[0];
    g += w[1];
    b += w[2];
  }
  return lit ? volumeEncode(r / n, g / n, b / n) : 0;
}

/** A brick's 64 colours (cell x, then y, then z) from the grid of the chunk holding it; 0 where none. */
export function volumeBrickColours(bx: number, by: number, bz: number, grids: VolumeGridSource, colours: VolumeColourCache, out: Uint32Array): void {
  out.fill(0);
  const c = [Math.floor((bx * 4) / EDGE), Math.floor((by * 4) / EDGE), Math.floor((bz * 4) / EDGE)];
  const g = grids.get(`${c[0]},${c[1]},${c[2]}`);
  if (g === undefined || typeof g === 'number') return;
  for (let lz = 0; lz < 4; lz++) for (let ly = 0; ly < 4; ly++) for (let lx = 0; lx < 4; lx++) out[lx + 4 * (ly + 4 * lz)] = volumeCellColour(g, c, bx * 4 + lx, by * 4 + ly, bz * 4 + lz, colours);
}

/** A brick's 64 glow words (as {@link volumeBrickColours}); whether any is not 0. */
export function volumeBrickGlows(bx: number, by: number, bz: number, grids: VolumeGridSource, colours: VolumeColourCache, out: Uint32Array): boolean {
  out.fill(0);
  const c = [Math.floor((bx * 4) / EDGE), Math.floor((by * 4) / EDGE), Math.floor((bz * 4) / EDGE)];
  const g = grids.get(`${c[0]},${c[1]},${c[2]}`);
  if (g === undefined || typeof g === 'number') return false;
  let any = false;
  for (let lz = 0; lz < 4; lz++) for (let ly = 0; ly < 4; ly++) for (let lx = 0; lx < 4; lx++) {
    const w = volumeCellGlow(g, c, bx * 4 + lx, by * 4 + ly, bz * 4 + lz, colours);
    out[lx + 4 * (ly + 4 * lz)] = w;
    if (w !== 0) any = true;
  }
  return any;
}

/**
 * What of a look the volume reads (its bounce colours seen from each side and its glow), as a key: a record edit that
 * changes it for a voxel id changes what the cells beside that material hold.
 */
export function volumeLookKey(look: VoxelMaterialLook, means: readonly (readonly number[] | null)[] | null): string {
  return JSON.stringify([volumeLookBounce(look, means, 0), volumeLookBounce(look, means, 1), volumeLookBounce(look, means, 2), volumeLookGlow(look, means)]);
}

/**
 * The open cells of a chunk (0 … 31 a side) that border a solid cell of one of `ids` across a face (its grid's border
 * cells included: a material in the next chunk across a face), as a box, or null where none does: the cells whose
 * colour and glow a record edit of those materials changes.
 */
export function volumeMaterialBox(grid: VolumeChunkGrid, ids: ReadonlySet<number>): [number[], number[]] | null {
  const mask = (1 << MATERIAL_BITS) - 1;
  // A chunk of one entry is solid through: its own cells hold no light, and the open cells beside it lie in the chunks
  // across its faces, whose grids' borders hold it.
  if (typeof grid === 'number') return null;
  const at = (x: number, y: number, z: number): number => grid[(x * SIDE + z) * SIDE + y]!;
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let x = 0; x < SIDE; x++) for (let z = 0; z < SIDE; z++) for (let y = 0; y < SIDE; y++) {
    const e = at(x, y, z);
    if (e === 0 || !ids.has(e & mask)) continue;
    for (const [dx, dy, dz] of NEIGHBOURS) {
      const n = [x + dx - 1, y + dy - 1, z + dz - 1];
      if (n.some((v) => v < 0 || v >= EDGE) || at(n[0]! + 1, n[1]! + 1, n[2]! + 1) !== 0) continue;
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k]!, n[k]!);
        hi[k] = Math.max(hi[k]!, n[k]!);
      }
    }
  }
  return lo[0] === Infinity ? null : [lo, hi];
}

/**
 * The level-0 bricks (world bricks, a box a chunk: lo … hi inclusive) holding the open cells that border a solid cell
 * of one of `ids` in the chunks' grids (by `cx,cy,cz`): what a record edit of those materials rewrites and marks.
 */
export function volumeMaterialBricks(grid: VolumeChunkGrid, chunk: readonly number[], ids: ReadonlySet<number>): [number[], number[]] | null {
  const box = volumeMaterialBox(grid, ids);
  if (box === null) return null;
  return [box[0].map((v, a) => Math.floor((v + chunk[a]! * EDGE) / 4)), box[1].map((v, a) => Math.floor((v + chunk[a]! * EDGE) / 4))];
}

/** A packed colour as linear rgb (0: none, the default grey, as the update reads it). */
export function volumeColourRgb(word: number): [number, number, number] {
  if (word === 0) return [BOUNCE_ALBEDO, BOUNCE_ALBEDO, BOUNCE_ALBEDO];
  return [(word & 255) / 255, ((word >>> 8) & 255) / 255, ((word >>> 16) & 255) / 255];
}

// ---------------------------------------------------------------------------------------------------------------
// The texture means

/**
 * A texture's means from its sums (each over its level's texel count): `s` the coarse level's colour, `prod` the
 * finer level's colour × glow mask (rgb) and mask (a), `col` its colour alone (linear there). Its mean linear colour
 * (`lin`: the coarse mean made linear), then the mean of what its glow draws: that colour times each channel's share
 * the mask keeps (`prod / col`; the mask's mean where a channel is black), so a layer whose mask is 1 everywhere gives
 * its colour mean again exactly.
 */
export function layerMeansOfSums(s: readonly number[], prod: readonly number[], col: readonly number[], lin: (c: number) => number): number[] {
  const colour = [lin(s[0]!), lin(s[1]!), lin(s[2]!)];
  const drawn = [0, 1, 2].map((k) => colour[k]! * (col[k]! > 0 ? prod[k]! / col[k]! : prod[3]!));
  return [...colour, ...drawn];
}
