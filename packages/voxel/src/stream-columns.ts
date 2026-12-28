/**
 * What work on a whole chunk column asks of a stream before it goes to the
 * pool: whether everything the column (or the columns round it) will hold is
 * there, and where among the chunks' own jobs it stands. A column's ground
 * cover asks both (cover-stream.ts); the derives ask the first a chunk at a
 * time.
 *
 * Pure: no I/O, no three.js.
 */
import { chunkKeyOrNone, type ChunkGrid } from './coords';
import type { StreamReadPlan } from './stream-reads';
import type { StreamChunk, StreamSource } from './stream-source';

/** What {@link StreamColumns} reads of its streamer. */
export interface StreamColumnsHost {
  readonly grid: ChunkGrid;
  readonly chunks: ReadonlyMap<number, StreamChunk>;
  readonly plan: Pick<StreamReadPlan<unknown>, 'distance2' | 'order2'>;
  readonly source: Pick<StreamSource, 'willRead' | 'wantedRows'>;
  /** Whether a loaded chunk's level-0 results are still to come. */
  resultsComing(cx: number, cy: number, cz: number): boolean;
}

export class StreamColumns {
  constructor(private readonly host: StreamColumnsHost) {}

  /**
   * Whether a chunk not there yet is being loaded or will be: only what the read list holds is read (never a chunk
   * outside the grid's extent), so what waits on anything else waits for nothing.
   */
  chunkComing(cx: number, cy: number, cz: number): boolean {
    const { grid, chunks, plan } = this.host;
    const k = chunkKeyOrNone(grid, cx, cy, cz);
    if (k < 0) return false;
    const c = chunks.get(k);
    if (c !== undefined) return c.phase === 'reading' || c.phase === 'decoding';
    return this.host.source.willRead(cx, cy, cz, plan.distance2(cx, cy, cz));
  }

  /** Whether a chunk of a column is still to be loaded, or with `results` one loaded to be derived at level 0. */
  coming(cx: number, cz: number, results: boolean): boolean {
    const [y0, y1] = this.host.source.wantedRows;
    for (let cy = y0; cy <= y1; cy++) if (this.chunkComing(cx, cy, cz) || (results && this.host.resultsComing(cx, cy, cz))) return true;
    return false;
  }

  /** A chunk's place among the chunks' jobs in the pool: squared cells from the nearest view, or from the way ahead of a moving one. */
  place(cx: number, cy: number, cz: number): number {
    return this.host.plan.order2(cx, cy, cz);
  }
}
