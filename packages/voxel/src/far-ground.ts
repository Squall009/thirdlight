/**
 * A coarse floor everywhere: the ground's height from the far cache's
 * finest kept level (2 m cells), what the far field already draws there, as
 * a fallback collision surface where a body's fine collision is late. Nothing
 * falls through or hangs in the air while the fine ground is on its way, and
 * the fine surface replaces it once its column is settled.
 *
 * - **Data.** A far node column's nodes at the floor's level (the cache's
 *   index lists those holding anything) are read as stored and decoded in a
 *   worker (`far-ground` job, {@link farGroundTops}) into the top solid
 *   surface of each of its 2 m cell columns: its cell's fill read as height,
 *   in metres; NaN where a column holds no solid cell. A cave or an overhang
 *   is under that top: a body below it is not given the floor (the host
 *   compares heights, {@link FarGround.floorAt}).
 * - **The surface.** A storage chunk column's floor is a heightfield of the
 *   coarse cells over it: each lattice corner the mean of the tops of the
 *   four coarse cells round it where they lie within a coarse cell of each
 *   other (a slope, steps: the floor follows the ground's middle, not its
 *   high edge, so it stands neither over a step nor in front of it), else
 *   their highest (a cliff's edge: never a slope down the face). The same
 *   corner reads the same from either chunk (no seam). Where the fine ground
 *   replaces it, the host puts a body on it: set down where it is lower,
 *   lifted where it is higher.
 * - **Every field.** The same stored nodes, with those of the node columns
 *   round them, give the ground's whole surface fields a coarse cell column
 *   ({@link farGroundFields}: surface-fields.ts at the nodes' cell size),
 *   for placing things past the detail ring. Asked for, never kept here.
 * - **Memory.** The tops of a node column are 4 KiB; at most
 *   {@link FAR_GROUND_CACHE_BYTES} are kept, least recently used dropped
 *   first (read again when wanted).
 */
import { chunkGrid, columnKey, VOXEL_SIZE_M, type ChunkCoord, type ChunkEdge, type ChunkGrid } from './coords';
import { createDenseChunk } from './dense-chunk';
import type { FarNodeSource } from './far-field';
import type { FarNodeIndex } from './far-tree';
import { SHAPE_FULL } from './record';
import { isMediumRole } from './role-traits';
import type { StoredChunk } from './stream-job';
import { farDrawnFill } from './far-hold';
import { decodeStoredChunk, surfaceFieldsOfColumn, type SurfaceFieldsChunk } from './surface-fields-job';
import type { SurfaceFieldColumns } from './surface-fields';
import type { WorkerPool } from './worker-pool';

/** The far cache level the floor is made of: its finest kept level (2 m cells), what the far field draws nearest. */
export const FAR_GROUND_LEVEL = 2;

/** Bytes of node-column tops kept (4 KiB a 64 m column: about 1,000 columns, 64 km² of ground). */
export const FAR_GROUND_CACHE_BYTES = 4 * 1024 * 1024;

/** A node column's nodes as stored, for a `far-ground` job. */
export interface FarGroundInput {
  readonly edge: ChunkEdge;
  readonly level: number;
  readonly nodes: ReadonlyArray<{ readonly ny: number; readonly bytes: StoredChunk }>;
}

/** A `far-ground` job's answer: each cell column's top (metres; NaN: no solid), x-major (`x · edge + z`). */
export interface FarGroundOutput {
  readonly tops: Float32Array;
}

/** Whether a role stands as ground for a body: any that is not a medium (a liquid does not). */
const standsOn = (role: number): boolean => !isMediumRole(role);

/**
 * Each cell column's top solid surface (metres) over a far node column's nodes: the highest node first, the cell's
 * fill read as height. The worker's half of the floor; the same function runs in tests.
 */
export function farGroundTops(input: FarGroundInput, decompress: (b: Uint8Array) => Uint8Array): FarGroundOutput {
  const g = chunkGrid(input.edge);
  const e = g.edge;
  const cellM = VOXEL_SIZE_M * 2 ** input.level;
  const tops = new Float32Array(e * e).fill(Number.NaN);
  let left = e * e;
  const d = createDenseChunk(g);
  const nodes = [...input.nodes].sort((a, b) => b.ny - a.ny);
  for (const n of nodes) {
    if (left === 0) break;
    if (!decodeStoredChunk(g, n.ny, n.bytes, decompress, d)) continue;
    for (let x = 0; x < e; x++) for (let z = 0; z < e; z++) {
      const k = x * e + z;
      if (!Number.isNaN(tops[k]!)) continue;
      for (let y = e - 1; y >= 0; y--) {
        const li = ((x * e + z) * e) + y;
        if (d.material[li] === 0 || d.shape[li] === 0 || !standsOn(d.role[li]!)) continue;
        // The floor is what the far field draws: a coarse cell of a body drawn only far whole at the hold share, else none.
        const fill = farDrawnFill(d.role[li]!, d.shape[li]!);
        if (fill === 0) continue;
        tops[k] = (n.ny * e + y + fill / SHAPE_FULL) * cellM;
        left--;
        break;
      }
    }
  }
  return { tops };
}

/** A far node column and the eight round it as stored, for the surface fields of its ground. */
export interface FarGroundFieldsInput {
  readonly edge: ChunkEdge;
  readonly level: number;
  /** The node column answered. */
  readonly nx: number;
  readonly nz: number;
  /** The nodes holding anything: which column (−1 … 1 from the one answered), its row, its bytes. */
  readonly nodes: ReadonlyArray<{ readonly dx: number; readonly dz: number; readonly ny: number; readonly bytes: StoredChunk }>;
}

/**
 * The floor's decode read for every surface field: a far node column's
 * ground as the block form of surface-fields.ts gives it, a value a coarse
 * cell column (2 m at the far cache's finest level), from the same stored
 * nodes the tops are read from and the nodes round them. For placing past
 * the detail ring; nothing draws from it yet, so it is run when asked.
 */
export function farGroundFields(input: FarGroundFieldsInput, decompress: (b: Uint8Array) => Uint8Array): SurfaceFieldColumns {
  const chunks: SurfaceFieldsChunk[] = input.nodes.map((n) => ({ dx: n.dx, dz: n.dz, cy: n.ny, cells: n.bytes }));
  return surfaceFieldsOfColumn({ edge: input.edge, level: input.level, cx: input.nx, cz: input.nz, chunks }, decompress);
}

/** What the floor reads the far cache and runs its jobs through. */
export interface FarGroundHost {
  readonly source: FarNodeSource;
  /** The far cache's index (null: not read yet). */
  index(): FarNodeIndex | null;
  readonly pool: WorkerPool;
  /** The storage chunk grid. */
  readonly grid: ChunkGrid;
  /** A job id from the pool ({@link WorkerPool.nextJobId}); a refused job is asked again on the column's next read. */
  jobId(): number;
  poke(): void;
}

interface Column {
  tops: Float32Array | null;
  /** Reading or decoding. */
  busy: boolean;
  used: number;
}

/** A storage chunk column's floor: a heightfield of the coarse cells over it (metres from the column's corner, y absolute). */
export interface FarGroundField {
  /** Coarse cells a side over the chunk column. */
  readonly cells: number;
  readonly cellM: number;
  /** (cells + 1)² heights (metres), x-major: corner (i, k) at i · (cells + 1) + k. */
  readonly heights: Float32Array;
  /** The lowest and highest height. */
  readonly min: number;
  readonly max: number;
}

export class FarGround {
  private readonly columns = new Map<number, Column>();
  private tick = 0;
  private readonly level: number;
  /** The index's nodes at the floor's level by node column (built once an index is known). */
  private byColumn: { readonly index: FarNodeIndex; readonly ny: Map<number, number[]> } | null = null;
  /** Node columns sent to be read and decoded since the floor was made. */
  reads = 0;

  constructor(private readonly host: FarGroundHost) {
    this.level = Math.max(FAR_GROUND_LEVEL, host.source.minLevel);
  }

  /** Bytes of tops kept. */
  get bytes(): number {
    let n = 0;
    for (const c of this.columns.values()) if (c.tops !== null) n += c.tops.byteLength;
    return n;
  }

  /** Storage chunk cells a coarse cell spans along an axis. */
  private get span(): number {
    return 2 ** this.level;
  }

  /**
   * A storage chunk column's floor (null: not known yet, asked for; or a coarse cell under it holds no ground). Its
   * corners need the coarse cells round them, so a chunk column on a node column's edge asks for the neighbour too.
   */
  field(cx: number, cz: number): FarGroundField | null {
    const e = this.host.grid.edge;
    const span = this.span;
    const cells = e / span;
    const cellM = VOXEL_SIZE_M * span;
    const g0x = cx * cells;
    const g0z = cz * cells;
    // The coarse cells from one before the column to one past it: every corner's four neighbours.
    const side = cells + 2;
    // They lie in one to four node columns: each is looked up (and asked for) once.
    const nx0 = Math.floor((g0x - 1) / e);
    const nz0 = Math.floor((g0z - 1) / e);
    const nx1 = Math.floor((g0x + cells) / e);
    const nz1 = Math.floor((g0z + cells) / e);
    const columns: Float32Array[] = [];
    let missing = false;
    for (let nx = nx0; nx <= nx1; nx++) for (let nz = nz0; nz <= nz1; nz++) {
      const c = this.column(nx, nz);
      if (c === null) missing = true;
      else columns.push(c);
    }
    if (missing) return null;
    const tops = new Float32Array(side * side);
    for (let i = 0; i < side; i++) for (let k = 0; k < side; k++) {
      const gx = g0x - 1 + i;
      const gz = g0z - 1 + k;
      const nx = Math.floor(gx / e);
      const nz = Math.floor(gz / e);
      tops[i * side + k] = columns[(nx - nx0) * (nz1 - nz0 + 1) + (nz - nz0)]![(gx - nx * e) * e + (gz - nz * e)]!;
    }
    const heights = new Float32Array((cells + 1) * (cells + 1));
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i <= cells; i++) for (let k = 0; k <= cells; k++) {
      // Corner (i, k) lies between coarse cells i − 1 and i of the column (tops' i and i + 1): of those that hold ground,
      // the mean where they lie within a coarse cell of each other, else the highest.
      let hi = -Infinity;
      let lo = Infinity;
      let sum = 0;
      let n = 0;
      for (const v of [tops[i * side + k]!, tops[(i + 1) * side + k]!, tops[i * side + k + 1]!, tops[(i + 1) * side + k + 1]!]) {
        if (Number.isNaN(v)) continue;
        if (v > hi) hi = v;
        if (v < lo) lo = v;
        sum += v;
        n++;
      }
      if (n === 0) return null;
      const h = hi - lo <= cellM ? sum / n : hi;
      heights[i * (cells + 1) + k] = h;
      if (h < min) min = h;
      if (h > max) max = h;
    }
    return { cells, cellM, heights, min, max };
  }

  /** A node column's tops (metres a coarse cell, NaN where it holds no ground; null: not known yet, asked for). */
  private column(nx: number, nz: number): Float32Array | null {
    const key = columnKey(nx, nz);
    let c = this.columns.get(key);
    if (c === undefined) {
      c = { tops: null, busy: false, used: 0 };
      this.columns.set(key, c);
    }
    c.used = ++this.tick;
    if (c.tops === null && !c.busy) this.read(nx, nz, c);
    return c.tops;
  }

  private read(nx: number, nz: number, c: Column): void {
    const h = this.host;
    const idx = h.index();
    if (idx === null) return;
    if (this.byColumn?.index !== idx) {
      const ny = new Map<number, number[]>();
      for (const n of idx.nodes(this.level)) {
        const k = columnKey(n.nx, n.nz);
        (ny.get(k) ?? ny.set(k, []).get(k)!).push(n.ny);
      }
      this.byColumn = { index: idx, ny };
    }
    const nodes: ChunkCoord[] = (this.byColumn.ny.get(columnKey(nx, nz)) ?? []).map((y) => ({ cx: nx, cy: y, cz: nz }));
    if (nodes.length === 0) {
      // No node holds anything: no ground anywhere in the column.
      c.tops = new Float32Array(h.grid.edge * h.grid.edge).fill(Number.NaN);
      return;
    }
    c.busy = true;
    void h.source.read(this.level, nodes).then(
      (reads) => {
        const list: Array<{ ny: number; bytes: StoredChunk }> = [];
        const transfer: ArrayBuffer[] = [];
        for (const r of reads) {
          if (r.kind === 'stored') {
            const stored = r.bytes.slice();
            list.push({ ny: r.cy, bytes: { stored, raw: r.raw } });
            transfer.push(stored.buffer as ArrayBuffer);
          } else if (r.kind === 'uniform') list.push({ ny: r.cy, bytes: { uniform: r.value } });
        }
        const input: FarGroundInput = { edge: h.grid.edge as ChunkEdge, level: this.level, nodes: list };
        this.reads++;
        return h.pool.submit<FarGroundOutput>({ id: h.jobId(), kind: 'far-ground', lane: 'edit', distance: 0, input, transfer });
      },
      () => null,
    ).then((o) => {
      c.busy = false;
      h.poke();
      if (o === null || o.status !== 'done') return;
      c.tops = (o.output as FarGroundOutput).tops;
      this.trim();
    });
  }

  /** Drops the least recently used columns' tops past {@link FAR_GROUND_CACHE_BYTES}. */
  private trim(): void {
    if (this.bytes <= FAR_GROUND_CACHE_BYTES) return;
    const done = [...this.columns.entries()].filter(([, c]) => c.tops !== null && !c.busy).sort((a, b) => a[1].used - b[1].used);
    let bytes = this.bytes;
    for (const [key, c] of done) {
      if (bytes <= FAR_GROUND_CACHE_BYTES) break;
      bytes -= c.tops!.byteLength;
      this.columns.delete(key);
    }
  }
}
