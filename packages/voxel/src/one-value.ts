/**
 * Which sections of a chunk are one voxel through and round about: their own cells and every cell a rule looks at round
 * them (its radius) hold the same value. Most of a world is (open air, the ground below the surface, the inside of a
 * mass), nothing is drawn there, and a derive gives each of them what it gave the first, so that one's result serves.
 *
 * Told by bricks (brick-layout.ts), which a palette chunk knows without reading a cell: a few hundred of them a section
 * at most, and a chunk that is one value everywhere is asked once.
 */
import { BRICK_EDGE } from './brick-layout';
import { chunkInWorld, type ChunkGrid } from './coords';
import type { VoxelStoreCandidate } from './store';

type Bricks = number | ((brick: number) => number);

/** What a store that cannot tell its bricks apart says of each. */
const untold = (): number => -1;

/**
 * Asks for the sections of chunk (cx, cy, cz), by section id (x, z, y with y fastest): the one value a section and the
 * cells within `radius` of it hold, or -1. A cell outside the world is air, as it is to a job (apron.ts). Good until
 * the store's next write.
 */
export function sectionValues(store: Pick<VoxelStoreCandidate, 'grid' | 'chunkBricks'>, sectionEdge: number, radius: number, cx: number, cy: number, cz: number): (id: number) => number {
  const { grid } = store;
  /** The chunk and the 26 round it, asked for once each. */
  const asked: (Bricks | undefined)[] = new Array<Bricks | undefined>(27).fill(undefined);
  const bricksOf = (dx: number, dy: number, dz: number): Bricks => {
    const k = (dx + 1) * 9 + (dz + 1) * 3 + dy + 1;
    return (asked[k] ??= !chunkInWorld(grid, cx + dx, cy + dy, cz + dz) ? 0 : store.chunkBricks === undefined ? untold : store.chunkBricks(cx + dx, cy + dy, cz + dz));
  };
  const across = grid.edge / BRICK_EDGE;
  const own = sectionEdge / BRICK_EDGE;
  const pad = Math.ceil(radius / BRICK_EDGE);
  const sections = grid.edge / sectionEdge;
  /** The bricks from `lo` to before `hi` (counted from the chunk's corner) that lie in the chunk `d` chunks away, from its own corner. */
  const from = (lo: number, d: number): number => Math.max(0, lo - d * across);
  const to = (hi: number, d: number): number => Math.min(across, hi - d * across);
  return (id) => {
    const x0 = Math.floor(id / (sections * sections)) * own - pad;
    const z0 = (Math.floor(id / sections) % sections) * own - pad;
    const y0 = (id % sections) * own - pad;
    const reach = own + 2 * pad;
    const mine = bricksOf(0, 0, 0);
    const value = typeof mine === 'number' ? mine : mine(((x0 + pad) * across + z0 + pad) * across + y0 + pad);
    if (value < 0) return -1;
    for (let dx = x0 < 0 ? -1 : 0; dx * across < x0 + reach; dx++) for (let dz = z0 < 0 ? -1 : 0; dz * across < z0 + reach; dz++) for (let dy = y0 < 0 ? -1 : 0; dy * across < y0 + reach; dy++) {
      const bricks = bricksOf(dx, dy, dz);
      if (typeof bricks === 'number') {
        if (bricks !== value) return -1;
        continue;
      }
      const ex = to(x0 + reach, dx);
      const ez = to(z0 + reach, dz);
      const ey = to(y0 + reach, dy);
      for (let x = from(x0, dx); x < ex; x++) for (let z = from(z0, dz); z < ez; z++) for (let y = from(y0, dy); y < ey; y++) if (bricks((x * across + z) * across + y) !== value) return -1;
    }
    return value;
  };
}

/** Whether a chunk and the 26 round it hold nothing at all (outside the world nothing stands either). */
export function airThrough(grid: ChunkGrid, chunkForm: (cx: number, cy: number, cz: number) => 'absent' | 'uniform' | 'stored', cx: number, cy: number, cz: number): boolean {
  if (chunkForm(cx, cy, cz) !== 'absent') return false;
  for (let x = cx - 1; x <= cx + 1; x++) for (let z = cz - 1; z <= cz + 1; z++) for (let y = cy - 1; y <= cy + 1; y++) if (chunkInWorld(grid, x, y, z) && chunkForm(x, y, z) !== 'absent') return false;
  return true;
}

/**
 * What sections of one value gave, by that value: the first one's result, which every other has. Kept for one piece
 * table at a time: a material's looks are its table's.
 */
export class OneValueResults<T> {
  private readonly byValue = new Map<number, T>();
  private table: unknown = null;

  /** The result of a section that is `value` through and round about (-1: it is not one value), if one came back. */
  of(table: unknown, value: number): T | undefined {
    return table === this.table ? this.byValue.get(value) : undefined;
  }

  /** A section of `value` derived with `table` gave `result`. */
  keep(table: unknown, value: number, result: T): void {
    if (table !== this.table) this.byValue.clear();
    this.table = table;
    this.byValue.set(value, result);
  }
}
