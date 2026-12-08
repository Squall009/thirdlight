/**
 * What fills a far node's gas channel (far-gas.ts): the highest run of gas
 * over each column, from the world's finest cells. Pure arithmetic over
 * cells; the far cache's build feeds it the chunks it reads anyway and writes
 * the result.
 *
 * - **From level-0 cells**, never from a coarser level's: a coarse cell keeps
 *   gas only where the ground does not hold it, so a deep bank loses about
 *   half its columns at 2 m.
 * - **A cell column's run** is its highest unbroken stack of gas cells
 *   (whatever else stands over it: a bank under a roof is still the
 *   column's). A gas cell's density is its shape (1 … 15).
 * - **A channel column** (the node's cell: 2 m at the far tree's lowest
 *   level) spans the runs of its cell columns: bottom the lowest of their
 *   bottoms, top the highest of their tops, density the mean over all their
 *   cells (the amount over the cells), the gas holding most of the amount (a
 *   tie: the lower id).
 * - **The node** holding a column's run is the one holding its top cell; a
 *   run reaching below that node's bottom is clipped there.
 * - **Coarser levels** take the 2 × 2 columns under each of theirs over both
 *   rows of children the same way, the heights halved (bottom rounded down,
 *   top up), the density the mean weighted by each run's height.
 */
import type { ChunkGrid } from './coords';
import { localIndex } from './coords';
import { emptyFarGasChannel, FAR_GAS_HEIGHT_STEPS, type FarGasChannel } from './far-gas';
import type { FarCells } from './far-tree';
import { FAR_CHANNEL_HEIGHT_MAX } from './far-liquid';
import { MATERIAL_ID_MAX, ROLE_MASK, ROLE_SHIFT, SHAPE_FULL, SHAPE_SHIFT } from './record';
import { isGasRole } from './role-traits';
import { mipNodeKey, type MipNode } from './voxel-mips';

/** A node's gas channel with the node it belongs to. */
export interface FarGasNodeChannel {
  readonly node: MipNode;
  readonly channel: FarGasChannel;
}

/** A stack of gas cells in one cell column: rows `y0` … `y1` (inclusive), the sum of their densities, the amount by gas. */
interface Run {
  y0: number;
  y1: number;
  sum: number;
  readonly amount: Map<number, number>;
}

/**
 * The gas runs of a box of cell columns (`x0`, `z0`, `side` cells a side) as chunks are read into it, in any order:
 * what a far build's region column (or a rebuild's node columns) hands to {@link channels}.
 */
export class FarGasTops {
  /** Per cell column holding gas (z-major index): its runs as read, a chunk's piece each. */
  private readonly runs = new Map<number, Run[]>();

  constructor(
    readonly grid: ChunkGrid,
    readonly x0: number,
    readonly z0: number,
    readonly side: number,
  ) {}

  /** A level-0 chunk's cells (as the far build reads it: the sea composed). */
  add(cx: number, cy: number, cz: number, cells: FarCells): void {
    if (cells === null) return;
    const e = this.grid.edge;
    const bx = cx * e - this.x0;
    const bz = cz * e - this.z0;
    if (bx >= this.side || bz >= this.side || bx + e <= 0 || bz + e <= 0) return;
    const y0 = cy * e;
    if (typeof cells === 'number') {
      const role = (cells >>> ROLE_SHIFT) & ROLE_MASK;
      const shape = (cells >>> SHAPE_SHIFT) & SHAPE_FULL;
      const material = cells & MATERIAL_ID_MAX;
      if (!isGasRole(role) || shape === 0 || material === 0) return;
      for (let lz = Math.max(0, -bz); lz < e && bz + lz < this.side; lz++) {
        for (let lx = Math.max(0, -bx); lx < e && bx + lx < this.side; lx++) this.put((bz + lz) * this.side + bx + lx, { y0, y1: y0 + e - 1, sum: shape * e, amount: new Map([[material, shape * e]]) });
      }
      return;
    }
    for (let lz = Math.max(0, -bz); lz < e && bz + lz < this.side; lz++) {
      for (let lx = Math.max(0, -bx); lx < e && bx + lx < this.side; lx++) {
        const col = (bz + lz) * this.side + bx + lx;
        let run: Run | null = null;
        for (let ly = e - 1; ly >= 0; ly--) {
          const i = localIndex(this.grid, lx, ly, lz);
          const d = cells.shape[i]!;
          const m = cells.material[i]!;
          if (!isGasRole(cells.role[i]!) || d === 0 || m === 0) {
            if (run !== null) this.put(col, run);
            run = null;
            continue;
          }
          run ??= { y0: y0 + ly, y1: y0 + ly, sum: 0, amount: new Map() };
          run.y0 = y0 + ly;
          run.sum += d;
          run.amount.set(m, (run.amount.get(m) ?? 0) + d);
        }
        if (run !== null) this.put(col, run);
      }
    }
  }

  /**
   * Whether chunk column (cx, cz) can add nothing more to what the box hands over, read from the top down to cell row
   * `floor` (the lowest row read): each of its cell columns holds a run whose bottom lies above `floor`, so the cell
   * under its highest run was read and holds no gas, and nothing lower is that run's.
   */
  closed(cx: number, cz: number, floor: number): boolean {
    const e = this.grid.edge;
    const bx = cx * e - this.x0;
    const bz = cz * e - this.z0;
    for (let lz = Math.max(0, -bz); lz < e && bz + lz < this.side; lz++) {
      for (let lx = Math.max(0, -bx); lx < e && bx + lx < this.side; lx++) {
        const r = this.highest((bz + lz) * this.side + bx + lx);
        if (r === null || r.y0 <= floor) return false;
      }
    }
    return true;
  }

  private put(col: number, r: Run): void {
    const list = this.runs.get(col);
    if (list === undefined) this.runs.set(col, [r]);
    else list.push(r);
  }

  /** A cell column's highest run (null: no gas), its pieces from several chunks joined; `x`, `z` world cells inside the box. */
  runAt(x: number, z: number): { readonly bottom: number; readonly top: number; readonly sum: number; readonly amount: ReadonlyMap<number, number> } | null {
    const r = this.highest((z - this.z0) * this.side + x - this.x0);
    return r === null ? null : { bottom: r.y0, top: r.y1, sum: r.sum, amount: r.amount };
  }

  private highest(col: number): Run | null {
    const list = this.runs.get(col);
    if (list === undefined) return null;
    const sorted = [...list].sort((a, b) => b.y1 - a.y1);
    const out: Run = { y0: sorted[0]!.y0, y1: sorted[0]!.y1, sum: sorted[0]!.sum, amount: new Map(sorted[0]!.amount) };
    for (let i = 1; i < sorted.length && sorted[i]!.y1 === out.y0 - 1; i++) {
      const r = sorted[i]!;
      out.y0 = r.y0;
      out.sum += r.sum;
      for (const [m, a] of r.amount) out.amount.set(m, (out.amount.get(m) ?? 0) + a);
    }
    return out;
  }

  /**
   * The channels of every node at `level` over the box (whole node columns: the box is a multiple of their side), one
   * for each node that holds a column's run, sorted by node.
   */
  channels(level: number): FarGasNodeChannel[] {
    const e = this.grid.edge;
    const s = 2 ** level;
    const span = e * s;
    if (this.side % span !== 0 || this.x0 % span !== 0 || this.z0 % span !== 0) throw new RangeError(`a box of ${this.side} cells at (${this.x0}, ${this.z0}) is not whole level-${level} node columns`);
    const out = new Map<string, FarGasNodeChannel>();
    if (this.runs.size === 0) return [];
    for (let j0 = 0; j0 < this.side; j0 += s) {
      for (let i0 = 0; i0 < this.side; i0 += s) {
        let bottom = Infinity;
        let top = -Infinity;
        let cells = 0;
        let sum = 0;
        const amount = new Map<number, number>();
        for (let dz = 0; dz < s; dz++) {
          for (let dx = 0; dx < s; dx++) {
            const r = this.highest((j0 + dz) * this.side + i0 + dx);
            if (r === null) continue;
            bottom = Math.min(bottom, r.y0);
            top = Math.max(top, r.y1);
            cells += r.y1 - r.y0 + 1;
            sum += r.sum;
            for (const [m, a] of r.amount) amount.set(m, (amount.get(m) ?? 0) + a);
          }
        }
        if (cells === 0) continue;
        const ny = Math.floor(top / span);
        const base = ny * span;
        const nx = Math.floor((this.x0 + i0) / span);
        const nz = Math.floor((this.z0 + j0) / span);
        const key = `${nx},${ny},${nz}`;
        let c = out.get(key);
        if (c === undefined) out.set(key, (c = { node: { level, nx, ny, nz }, channel: emptyFarGasChannel(e) }));
        const at = ((this.z0 + j0) / s - nz * e) * e + ((this.x0 + i0) / s - nx * e);
        c.channel.bottom[at] = Math.floor(((Math.max(bottom, base) - base) / s) * FAR_GAS_HEIGHT_STEPS);
        c.channel.top[at] = Math.min(FAR_CHANNEL_HEIGHT_MAX, Math.ceil(((top + 1 - base) / s) * FAR_GAS_HEIGHT_STEPS));
        c.channel.density[at] = Math.min(255, Math.round((sum / cells / SHAPE_FULL) * 255));
        c.channel.material[at] = mostOf(amount);
      }
    }
    return [...out.values()].sort((a, b) => a.node.nx - b.node.nx || a.node.nz - b.node.nz || a.node.ny - b.node.ny);
  }
}

/** The gas holding most of an amount (a tie: the lower id). */
function mostOf(amount: ReadonlyMap<number, number>): number {
  let best = 0;
  let most = -Infinity;
  for (const [m, a] of amount) if (a > most || (a === most && m < best)) [best, most] = [m, a];
  return best;
}

/**
 * A node's channel one level up from its children's (`childOf`: a child's channel, null where none): each column the
 * 2 × 2 child columns under it over both child rows, joined as {@link FarGasTops.channels} joins cell columns (null:
 * no gas in the node).
 */
export function farGasParent(parent: MipNode, edge: number, childOf: (n: MipNode) => FarGasChannel | null): FarGasChannel | null {
  const n = edge * edge;
  const lo = new Int32Array(n).fill(-1);
  const hi = new Int32Array(n).fill(-1);
  const weighed = new Float64Array(n);
  const height = new Float64Array(n);
  const amounts = new Map<number, Map<number, number>>();
  const half = edge / 2;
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
            const b = dy * edge * FAR_GAS_HEIGHT_STEPS + c.bottom[k * edge + i]!;
            const t = dy * edge * FAR_GAS_HEIGHT_STEPS + c.top[k * edge + i]!;
            const d = c.density[k * edge + i]!;
            const at = (dz * half + (k >> 1)) * edge + dx * half + (i >> 1);
            lo[at] = lo[at]! < 0 ? b : Math.min(lo[at]!, b);
            hi[at] = Math.max(hi[at]!, t);
            weighed[at] = weighed[at]! + d * (t - b);
            height[at] = height[at]! + (t - b);
            let a = amounts.get(at);
            if (a === undefined) amounts.set(at, (a = new Map()));
            a.set(m, (a.get(m) ?? 0) + d * (t - b));
            any = true;
          }
        }
      }
    }
  }
  if (!any) return null;
  const out = emptyFarGasChannel(edge);
  for (const [at, a] of amounts) {
    out.bottom[at] = Math.min(FAR_CHANNEL_HEIGHT_MAX, Math.floor(lo[at]! / 2));
    out.top[at] = Math.min(FAR_CHANNEL_HEIGHT_MAX, Math.ceil(hi[at]! / 2));
    out.density[at] = height[at]! > 0 ? Math.min(255, Math.round(weighed[at]! / height[at]!)) : 0;
    out.material[at] = mostOf(a);
  }
  return out;
}

/** Every level's channels from the lowest kept level's: each coarser level made from the one under it. */
export function farGasLevels(lowest: readonly FarGasNodeChannel[], edge: number, minLevel: number, maxLevel: number): FarGasNodeChannel[] {
  const out: FarGasNodeChannel[] = [...lowest];
  let below = new Map(lowest.map((c) => [mipNodeKey(c.node), c.channel]));
  for (let l = minLevel + 1; l <= maxLevel; l++) {
    const parents = new Map<string, MipNode>();
    for (const c of below.keys()) {
      const [nx, ny, nz] = c.slice(c.indexOf(':') + 1).split(',').map(Number) as [number, number, number];
      const p = { level: l, nx: nx >> 1, ny: ny >> 1, nz: nz >> 1 };
      parents.set(mipNodeKey(p), p);
    }
    const next = new Map<string, FarGasChannel>();
    for (const p of [...parents.values()].sort((a, b) => a.nx - b.nx || a.nz - b.nz || a.ny - b.ny)) {
      const c = farGasParent(p, edge, (n) => below.get(mipNodeKey(n)) ?? null);
      if (c === null) continue;
      next.set(mipNodeKey(p), c);
      out.push({ node: p, channel: c });
    }
    below = next;
  }
  return out;
}

/** A box's fields in {@link farGasBoxes}: x0, z0, x1, z1 (columns, the ends past the last), bottom, top (eighths), density (÷ 255), material. */
export const FAR_GAS_BOX_FIELDS = 8;

/**
 * A channel's gas columns merged into boxes of one bottom, top, density and gas: runs along x, then runs of rows with
 * the same run below one another ({@link FAR_GAS_BOX_FIELDS} a box). What a far draw makes its fog of: a ray crosses a
 * merged box as far as it crosses the columns in it.
 */
export function farGasBoxes(c: FarGasChannel): Uint16Array {
  const e = c.edge;
  const out: number[] = [];
  let open = new Map<string, number>();
  for (let z = 0; z < e; z++) {
    const next = new Map<string, number>();
    let x = 0;
    while (x < e) {
      const i = z * e + x;
      const m = c.material[i]!;
      if (m === 0) {
        x++;
        continue;
      }
      const same = (j: number): boolean => c.material[j] === m && c.bottom[j] === c.bottom[i] && c.top[j] === c.top[i] && c.density[j] === c.density[i];
      let x1 = x + 1;
      while (x1 < e && same(z * e + x1)) x1++;
      const key = `${x},${x1},${c.bottom[i]},${c.top[i]},${c.density[i]},${m}`;
      const at = open.get(key);
      if (at !== undefined) {
        out[at + 3] = z + 1;
        next.set(key, at);
      } else {
        next.set(key, out.length);
        out.push(x, z, x1, z + 1, c.bottom[i]!, c.top[i]!, c.density[i]!, m);
      }
      x = x1;
    }
    open = next;
  }
  return Uint16Array.from(out);
}
