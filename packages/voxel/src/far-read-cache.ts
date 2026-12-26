/**
 * The stored far nodes a far field has read (what its meshes' aprons read
 * again), by node key, least recently used dropped first once their bytes
 * pass the cap; and the nodes whose whole neighbourhood was read or asked
 * for, so a pump looks at a node by its key alone.
 */
import type { StoredChunk } from './stream-job';
import { mipNodeKey, type MipNode } from './voxel-mips';

/** Bytes an entry counts beside its stored bytes (its key and record). */
const ENTRY_OVERHEAD_BYTES = 16;

export class FarReadCache {
  private readonly entries = new Map<string, { cells: StoredChunk | null; bytes: number }>();
  private held = 0;
  /** Nodes whose neighbourhoods were read (checked again when sent: the cache may have dropped some). */
  readonly done = new Set<string>();

  constructor(private readonly maxBytes: number) {}

  /** Bytes the entries hold. */
  get bytes(): number {
    return this.held;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  /** Keeps a node's cells (null: air), newest last. */
  keep(key: string, cells: StoredChunk | null): void {
    this.drop(key);
    const bytes = cells !== null && 'stored' in cells ? cells.stored.byteLength + ENTRY_OVERHEAD_BYTES : ENTRY_OVERHEAD_BYTES;
    this.entries.set(key, { cells, bytes });
    this.held += bytes;
    while (this.held > this.maxBytes && this.entries.size > 0) {
      const [k, e] = this.entries.entries().next().value!;
      this.entries.delete(k);
      this.held -= e.bytes;
    }
  }

  /** A node's cells as read (null: not held, or air), now the most recently used. */
  cellsOf(n: MipNode): StoredChunk | null {
    const key = mipNodeKey(n);
    const e = this.entries.get(key);
    if (e === undefined) return null;
    this.entries.delete(key);
    this.entries.set(key, e);
    return e.cells;
  }

  /** Forgets a node's cells (read again when next wanted). */
  drop(key: string): void {
    const old = this.entries.get(key);
    if (old === undefined) return;
    this.entries.delete(key);
    this.held -= old.bytes;
  }

  clear(): void {
    this.entries.clear();
    this.done.clear();
    this.held = 0;
  }
}
