/**
 * What fills a far node's liquid channel (far-liquid.ts): where a liquid is
 * the top of a column, its surface. Pure arithmetic over cells; the far
 * cache's build feeds it the chunks it reads anyway and writes the result.
 *
 * - **The top of a cell column** is its highest cell the far field draws or
 *   a liquid stands in (a far body or a liquid): air, gas, openings and
 *   cover cells (reeds standing in a pond) are seen through. It is a liquid's
 *   when that cell is a liquid with a fill and a material.
 * - **A channel column** (the node's cell: 2 m at the far tree's lowest
 *   level) is liquid where any of its cell columns' tops is, at the highest
 *   such surface, in that liquid. A shore column half ground, half water is
 *   water at the water's height: the far ground standing higher hides it
 *   where it does, by depth, so a river a cell or two wide stays drawn.
 * - **The node** holding a column's surface is the one holding its top
 *   cell; a full top cell on a node's top face reads the node's highest
 *   step (an eighth of its cell under the face).
 * - **Coarser levels** take the highest surface of the 2 × 2 columns under
 *   each of theirs, across the two rows of children, so one world column's
 *   surface lands in one node at every level.
 * - **Depth.** Under a liquid top a cell column is read on down to its bed,
 *   the highest far-body cell under the liquid (the far ground the water
 *   lies on); its depth is the surface less the bed's top face. A channel
 *   column, and a coarser level's, takes the mean depth of the columns under
 *   it holding its liquid (a column with no bed left out unless all have
 *   none), so a shelf stays shallow and a basin deep at every level.
 * - **Rectangles** merge columns of one height, liquid and depth band (a
 *   band a doubling of metres), and carry their four corners' depths (the
 *   mean of the same liquid's columns touching each corner), drawn
 *   interpolated: a sloping bed shades smoothly without a quad a column.
 */
import type { ChunkGrid } from './coords';
import { FAR_CHANNEL_HEIGHT_MAX, FAR_LIQUID_DEPTH_NONE, FAR_LIQUID_DEPTH_STEP_M, FAR_LIQUID_HEIGHT_STEPS, farLiquidDepthByte, farLiquidDepthMean, type FarLiquidChannel } from './far-liquid';
import type { FarCells } from './far-tree';
import { localIndex, VOXEL_SIZE_M } from './coords';
import { MATERIAL_ID_MAX, ROLE_MASK, ROLE_SHIFT, SHAPE_FULL, SHAPE_SHIFT } from './record';
import { isFarBodyRole, isLiquidRole } from './role-traits';
import { mipNodeKey, type MipNode } from './voxel-mips';

/** A node's channel with the node it belongs to. */
export interface FarLiquidNodeChannel {
  readonly node: MipNode;
  readonly channel: FarLiquidChannel;
}

/**
 * The tops of a box of cell columns (`x0`, `z0`, `side` cells a side) as
 * chunks are read into it, in any order: what a far build's region column
 * (or a rebuild's node columns) hands to {@link channels}.
 */
export class FarLiquidTops {
  /** Per cell column (z-major): its top cell's row (−Infinity: nothing yet). */
  private readonly top: Float64Array;
  /** Per cell column: its liquid surface in fill steps (row × 15 + fill; −Infinity: its top is no liquid). */
  private readonly surface: Float64Array;
  private readonly material: Uint16Array;
  /** Per cell column: its highest far-body cell's row (−Infinity: none yet); under a liquid top, the bed. */
  private readonly body: Float64Array;

  constructor(
    readonly grid: ChunkGrid,
    readonly x0: number,
    readonly z0: number,
    readonly side: number,
  ) {
    this.top = new Float64Array(side * side).fill(-Infinity);
    this.surface = new Float64Array(side * side).fill(-Infinity);
    this.material = new Uint16Array(side * side);
    this.body = new Float64Array(side * side).fill(-Infinity);
  }

  /** A level-0 chunk's cells (as the far build reads it: the sea composed, structures resampled). */
  add(cx: number, cy: number, cz: number, cells: FarCells): void {
    if (cells === null) return;
    const e = this.grid.edge;
    const bx = cx * e - this.x0;
    const bz = cz * e - this.z0;
    if (bx >= this.side || bz >= this.side || bx + e <= 0 || bz + e <= 0) return;
    const y0 = cy * e;
    for (let lz = Math.max(0, -bz); lz < e && bz + lz < this.side; lz++) {
      for (let lx = Math.max(0, -bx); lx < e && bx + lx < this.side; lx++) {
        const col = (bz + lz) * this.side + bx + lx;
        // A far body at or over the chunk's top row: nothing in it can be the top or the bed under a liquid top.
        if (this.body[col]! >= y0 + e - 1) continue;
        if (typeof cells === 'number') {
          this.take(col, y0 + e - 1, cells);
          continue;
        }
        for (let ly = e - 1; ly >= 0 && y0 + ly > this.body[col]!; ly--) {
          const i = localIndex(this.grid, lx, ly, lz);
          const role = cells.role[i]!;
          const shape = cells.shape[i]!;
          if (!stands(role, shape, cells.material[i]!)) continue;
          if (y0 + ly > this.top[col]!) this.take(col, y0 + ly, ((cells.material[i]! & MATERIAL_ID_MAX) | (role << ROLE_SHIFT) | (shape << SHAPE_SHIFT)) >>> 0);
          // Read on down past a liquid to the far body it lies on.
          if (isFarBodyRole(role)) {
            this.body[col] = Math.max(this.body[col]!, y0 + ly);
            break;
          }
        }
      }
    }
  }

  private take(col: number, y: number, v: number): void {
    const role = (v >>> ROLE_SHIFT) & ROLE_MASK;
    const shape = (v >>> SHAPE_SHIFT) & SHAPE_FULL;
    const material = v & MATERIAL_ID_MAX;
    if (!stands(role, shape, material)) return;
    if (isFarBodyRole(role)) this.body[col] = Math.max(this.body[col]!, y);
    if (y <= this.top[col]!) return;
    this.top[col] = y;
    const liquid = isLiquidRole(role);
    this.surface[col] = liquid ? y * SHAPE_FULL + shape : -Infinity;
    this.material[col] = liquid ? material : 0;
  }

  /** Whether every cell column of the box found its top, and a liquid top its bed (a column read from the top down can stop). */
  complete(): boolean {
    for (let i = 0; i < this.top.length; i++) {
      if (this.top[i] === -Infinity) return false;
      if (this.surface[i] !== -Infinity && this.body[i] === -Infinity) return false;
    }
    return true;
  }

  /** A cell column's liquid surface in cells and its depth byte (null: its top is no liquid); `x`, `z` world cells inside the box. */
  surfaceAt(x: number, z: number): { readonly height: number; readonly material: number; readonly depth: number } | null {
    const col = (z - this.z0) * this.side + x - this.x0;
    const s = this.surface[col]!;
    return s === -Infinity ? null : { height: s / SHAPE_FULL, material: this.material[col]!, depth: this.depthOf(col) };
  }

  /** A liquid-topped cell column's depth byte: its surface less its bed's top face. */
  private depthOf(col: number): number {
    const bed = this.body[col]!;
    return bed === -Infinity ? FAR_LIQUID_DEPTH_NONE : farLiquidDepthByte((this.surface[col]! / SHAPE_FULL - (bed + 1)) * VOXEL_SIZE_M);
  }

  /**
   * The channels of every node at `level` over the box (whole node columns: the box is a multiple of their side),
   * one for each node that holds a column's liquid surface, sorted by node.
   */
  channels(level: number): FarLiquidNodeChannel[] {
    const e = this.grid.edge;
    const s = 2 ** level;
    const span = e * s;
    if (this.side % span !== 0 || this.x0 % span !== 0 || this.z0 % span !== 0) throw new RangeError(`a box of ${this.side} cells at (${this.x0}, ${this.z0}) is not whole level-${level} node columns`);
    const out = new Map<string, { node: MipNode; channel: { edge: number; height: Uint8Array; material: Uint16Array; depth: Uint8Array } }>();
    const depths: number[] = [];
    for (let j0 = 0; j0 < this.side; j0 += s) {
      for (let i0 = 0; i0 < this.side; i0 += s) {
        let best = -Infinity;
        let material = 0;
        for (let dz = 0; dz < s; dz++) {
          for (let dx = 0; dx < s; dx++) {
            const col = (j0 + dz) * this.side + i0 + dx;
            const v = this.surface[col]!;
            if (v > best) {
              best = v;
              material = this.material[col]!;
            }
          }
        }
        if (best === -Infinity) continue;
        depths.length = 0;
        for (let dz = 0; dz < s; dz++) {
          for (let dx = 0; dx < s; dx++) {
            const col = (j0 + dz) * this.side + i0 + dx;
            if (this.surface[col] !== -Infinity && this.material[col] === material) depths.push(this.depthOf(col));
          }
        }
        // The row of the top cell (a full cell's surface lies on its top face).
        const row = Math.ceil(best / SHAPE_FULL) - 1;
        const ny = Math.floor(row / span);
        const height = Math.min(FAR_CHANNEL_HEIGHT_MAX, Math.round(((best / SHAPE_FULL - ny * span) / s) * FAR_LIQUID_HEIGHT_STEPS));
        const nx = Math.floor((this.x0 + i0) / span);
        const nz = Math.floor((this.z0 + j0) / span);
        const key = `${nx},${ny},${nz}`;
        let c = out.get(key);
        if (c === undefined) out.set(key, (c = { node: { level, nx, ny, nz }, channel: { edge: e, height: new Uint8Array(e * e), material: new Uint16Array(e * e), depth: new Uint8Array(e * e).fill(FAR_LIQUID_DEPTH_NONE) } }));
        const at = (((this.z0 + j0) / s) - nz * e) * e + ((this.x0 + i0) / s - nx * e);
        c.channel.height[at] = height;
        c.channel.material[at] = material;
        c.channel.depth[at] = farLiquidDepthMean(depths);
      }
    }
    return [...out.values()].sort((a, b) => a.node.nx - b.node.nx || a.node.nz - b.node.nz || a.node.ny - b.node.ny);
  }
}

/** Whether a cell is a column's top: a far body, or a liquid with a fill and a material. */
function stands(role: number, shape: number, material: number): boolean {
  if (isLiquidRole(role)) return shape !== 0 && material !== 0;
  return isFarBodyRole(role) && shape !== 0;
}

/**
 * A node's channel one level up from its children's (`childOf`: a child's channel, null where none): each column the
 * highest surface of the 2 × 2 child columns under it over both child rows, in its liquid, at the mean depth of those
 * of them holding that liquid (null: no liquid on top).
 */
export function farLiquidParent(parent: MipNode, edge: number, childOf: (n: MipNode) => FarLiquidChannel | null): FarLiquidChannel | null {
  const height = new Uint8Array(edge * edge);
  const material = new Uint16Array(edge * edge);
  const depth = new Uint8Array(edge * edge).fill(FAR_LIQUID_DEPTH_NONE);
  const best = new Int32Array(edge * edge).fill(-1);
  const half = edge / 2;
  // Per parent column, the child columns' (material, depth) pairs, for the mean once its liquid is known.
  const under: Array<Array<readonly [number, number]> | undefined> = new Array(edge * edge);
  let any = false;
  for (let dy = 0; dy < 2; dy++) {
    for (let dz = 0; dz < 2; dz++) {
      for (let dx = 0; dx < 2; dx++) {
        const c = childOf({ level: parent.level - 1, nx: parent.nx * 2 + dx, ny: parent.ny * 2 + dy, nz: parent.nz * 2 + dz });
        if (c === null) continue;
        for (let k = 0; k < edge; k++) {
          for (let i = 0; i < edge; i++) {
            const m = c.material[k * edge + i]!;
            if (m === 0) continue;
            // In the child's eighths from the parent's bottom.
            const h = dy * edge * FAR_LIQUID_HEIGHT_STEPS + c.height[k * edge + i]!;
            const at = (dz * half + (k >> 1)) * edge + dx * half + (i >> 1);
            (under[at] ??= []).push([m, c.depth[k * edge + i]!]);
            if (h <= best[at]!) continue;
            best[at] = h;
            material[at] = m;
            any = true;
          }
        }
      }
    }
  }
  if (!any) return null;
  for (let i = 0; i < best.length; i++) {
    if (best[i]! < 0) continue;
    height[i] = Math.min(FAR_CHANNEL_HEIGHT_MAX, Math.round(best[i]! / 2));
    depth[i] = farLiquidDepthMean(under[i]!.filter(([m]) => m === material[i]).map(([, d]) => d));
  }
  return { edge, height, material, depth };
}

/**
 * A rectangle's fields in {@link farLiquidRects}: x0, z0, x1, z1 (columns, the ends past the last), height (eighths),
 * material, then its corners' depths ({@link FarLiquidChannel.depth}'s bytes) two to a field, the low byte first:
 * (x0, z0) and (x1, z0), then (x0, z1) and (x1, z1) ({@link farLiquidRectDepths} reads them).
 */
export const FAR_LIQUID_RECT_FIELDS = 8;

/** A rectangle's four corner depth bytes (at field `r`): (x0, z0), (x1, z0), (x0, z1), (x1, z1). */
export function farLiquidRectDepths(rects: Uint16Array, r: number): [number, number, number, number] {
  const a = rects[r + 6]!;
  const b = rects[r + 7]!;
  return [a & 0xff, a >> 8, b & 0xff, b >> 8];
}

/** Depth bands rectangles merge on: under 1 m, then a doubling of metres each, the last for no bed (8). */
export const FAR_LIQUID_DEPTH_BANDS = 8;

/** A depth byte's band ({@link FAR_LIQUID_DEPTH_BANDS}): columns of one band merge, their corners keep the detail. */
export function farLiquidDepthBand(depth: number): number {
  if (depth === FAR_LIQUID_DEPTH_NONE) return FAR_LIQUID_DEPTH_BANDS - 1;
  const metres = depth * FAR_LIQUID_DEPTH_STEP_M;
  return metres < 1 ? 0 : Math.min(FAR_LIQUID_DEPTH_BANDS - 2, Math.floor(Math.log2(metres)) + 1);
}

/**
 * The depth at a corner of a channel's columns (`gx`, `gz`: 0 … edge): the mean of the columns of liquid `material`
 * touching it inside the node; 0 where none does (a bank strip's outer edge, on the ground).
 */
export function farLiquidCornerDepth(c: FarLiquidChannel, gx: number, gz: number, material: number): number {
  const e = c.edge;
  const touching: number[] = [];
  for (let z = gz - 1; z <= gz; z++) {
    for (let x = gx - 1; x <= gx; x++) {
      if (x < 0 || z < 0 || x >= e || z >= e || c.material[z * e + x] !== material) continue;
      touching.push(c.depth[z * e + x]!);
    }
  }
  return touching.length === 0 ? 0 : farLiquidDepthMean(touching);
}

function pushRect(out: number[], c: FarLiquidChannel, x0: number, z0: number, x1: number, z1: number, h: number, m: number): void {
  out.push(x0, z0, x1, z1, h, m, farLiquidCornerDepth(c, x0, z0, m) | (farLiquidCornerDepth(c, x1, z0, m) << 8), farLiquidCornerDepth(c, x0, z1, m) | (farLiquidCornerDepth(c, x1, z1, m) << 8));
}

/**
 * A channel's liquid columns merged into rectangles of one height, liquid and depth band: runs along x, then runs of
 * rows with the same run below one another ({@link FAR_LIQUID_RECT_FIELDS} a rectangle, its corners' depths taken
 * once it is closed). What a far draw makes its surface of.
 */
export function farLiquidRects(c: FarLiquidChannel): Uint16Array {
  const e = c.edge;
  // Rectangles as x0, z0, x1, z1, height, material while they grow.
  const rects: number[] = [];
  // Open rectangles by their run (x0, x1, height, material, band), each with its index in `rects`.
  let open = new Map<string, number>();
  for (let z = 0; z < e; z++) {
    const next = new Map<string, number>();
    let x = 0;
    while (x < e) {
      const m = c.material[z * e + x]!;
      if (m === 0) {
        x++;
        continue;
      }
      const h = c.height[z * e + x]!;
      const band = farLiquidDepthBand(c.depth[z * e + x]!);
      let x1 = x + 1;
      while (x1 < e && c.material[z * e + x1] === m && c.height[z * e + x1] === h && farLiquidDepthBand(c.depth[z * e + x1]!) === band) x1++;
      const key = `${x},${x1},${h},${m},${band}`;
      const at = open.get(key);
      if (at !== undefined) {
        rects[at + 3] = z + 1;
        next.set(key, at);
      } else {
        next.set(key, rects.length);
        rects.push(x, z, x1, z + 1, h, m);
      }
      x = x1;
    }
    open = next;
  }
  const out: number[] = [];
  for (let r = 0; r < rects.length; r += 6) pushRect(out, c, rects[r]!, rects[r + 1]!, rects[r + 2]!, rects[r + 3]!, rects[r + 4]!, rects[r + 5]!);
  return Uint16Array.from(out);
}

/**
 * A node's rectangles ({@link farLiquidRects}, of channel `c`) with their bank: each rectangle's surface carried one
 * column further on a side, in strips of the columns beside it, where the node's far ground lies under the surface at
 * the column's middle and stands at or above it at the column's outer edge (`groundAt(x, y, z)`: whether a point of
 * the node, in its cells, is inside its ground). The channel stores the surface by whole columns, so without it the
 * water's edge stands square where a bank slopes up through the column beside; carried under ground that rises past
 * it, the far ground hides the strip by depth and the waterline is the ground's. Never where the ground at the
 * column's middle already stands over the surface: the drawn waterline is then in the rectangle's own column or the
 * strip's inner half, and a whole column of water a hair under flat ground (a pond sunk a little under the grass round
 * its rim) is drawn through it from far, a square plate past the round pond. Never where the ground beside lies lower
 * (a fall's step, a thin rim, the world's edge, nothing): a strip there would be a flat shelf of water over the drop.
 * Never past the node's own columns, whose ground the node does not hold. The strips follow the rectangles, in the
 * same fields: their inner corners as deep as the water beside, their outer corners 0 (the ground).
 */
export function farLiquidBankRects(rects: Uint16Array, c: FarLiquidChannel, groundAt: (x: number, y: number, z: number) => boolean): Uint16Array {
  const edge = c.edge;
  const out: number[] = Array.from(rects);
  const F = FAR_LIQUID_RECT_FIELDS;
  for (let r = 0; r < rects.length; r += F) {
    const [x0, z0, x1, z1, h, m] = [rects[r]!, rects[r + 1]!, rects[r + 2]!, rects[r + 3]!, rects[r + 4]!, rects[r + 5]!];
    const y = h / FAR_LIQUID_HEIGHT_STEPS;
    // Along x (the rows beside its z sides) and along z (the columns beside its x sides): runs of banked columns.
    for (const [row, outer] of [[z0 - 1, z0 - 1], [z1, z1 + 1]] as const) {
      if (row < 0 || row >= edge) continue;
      let run = -1;
      for (let x = x0; x <= x1; x++) {
        const banked = x < x1 && !groundAt(x + 0.5, y, row + 0.5) && groundAt(x + 0.5, y, outer);
        if (banked && run < 0) run = x;
        if (!banked && run >= 0) {
          pushRect(out, c, run, row, x, row + 1, h, m);
          run = -1;
        }
      }
    }
    for (const [col, outer] of [[x0 - 1, x0 - 1], [x1, x1 + 1]] as const) {
      if (col < 0 || col >= edge) continue;
      let run = -1;
      for (let z = z0; z <= z1; z++) {
        const banked = z < z1 && !groundAt(col + 0.5, y, z + 0.5) && groundAt(outer, y, z + 0.5);
        if (banked && run < 0) run = z;
        if (!banked && run >= 0) {
          pushRect(out, c, col, run, col + 1, z, h, m);
          run = -1;
        }
      }
    }
    for (const [cx, cz, ox, oz] of [[x0 - 1, z0 - 1, x0 - 1, z0 - 1], [x1, z0 - 1, x1 + 1, z0 - 1], [x0 - 1, z1, x0 - 1, z1 + 1], [x1, z1, x1 + 1, z1 + 1]] as const) {
      if (cx < 0 || cz < 0 || cx >= edge || cz >= edge) continue;
      if (!groundAt(cx + 0.5, y, cz + 0.5) && groundAt(ox, y, oz)) pushRect(out, c, cx, cz, cx + 1, cz + 1, h, m);
    }
  }
  return Uint16Array.from(out);
}

/** Every level's channels from the lowest kept level's: each coarser level made from the one under it. */
export function farLiquidLevels(lowest: readonly FarLiquidNodeChannel[], edge: number, minLevel: number, maxLevel: number): FarLiquidNodeChannel[] {
  const out: FarLiquidNodeChannel[] = [...lowest];
  let below = new Map(lowest.map((c) => [mipNodeKey(c.node), c.channel]));
  for (let l = minLevel + 1; l <= maxLevel; l++) {
    const parents = new Map<string, MipNode>();
    for (const c of below.keys()) {
      const [nx, ny, nz] = c.slice(c.indexOf(':') + 1).split(',').map(Number) as [number, number, number];
      const p = { level: l, nx: nx >> 1, ny: ny >> 1, nz: nz >> 1 };
      parents.set(mipNodeKey(p), p);
    }
    const next = new Map<string, FarLiquidChannel>();
    for (const p of [...parents.values()].sort((a, b) => a.nx - b.nx || a.nz - b.nz || a.ny - b.ny)) {
      const c = farLiquidParent(p, edge, (n) => below.get(mipNodeKey(n)) ?? null);
      if (c === null) continue;
      next.set(mipNodeKey(p), c);
      out.push({ node: p, channel: c });
    }
    below = next;
  }
  return out;
}
