/**
 * A lattice's chunks with its prop overlay laid over them: the one place a
 * reader of region files composes a stamped object's cells with the base
 * cells under them ({@link composePropValue}), so the Scene view's worker,
 * Play, the far build and an export's flattened files read the same cell.
 *
 * Only a chunk the overlay holds anything in is decoded and composed (a
 * stand of props, not a world's ground); every other chunk is the base's
 * read as it came, so a world without props reads exactly as before.
 */
import type { ChunkCoord, ChunkGrid } from './coords';
import { createDenseChunk, type DenseChunk } from './dense-chunk';
import { createWorldStore, type PaletteStore } from './palette-store';
import { composePropValue } from './prop-overlay';
import { recordValue, valueMaterial, valueRole, valueShape, valueWetness } from './record';
import { regionChunkCodecBytes, type RegionChunkRead } from './region-file';
import type { ChunkSource } from './region-source';

/**
 * Lays the overlay's cells `prop` over the base cells `out` in place (each
 * cell {@link composePropValue}); returns how many cells changed.
 */
export function composePropCells(out: DenseChunk, prop: DenseChunk): number {
  let changed = 0;
  for (let i = 0; i < out.material.length; i++) {
    if (prop.material[i] === 0) continue;
    const base = recordValue(out.material[i]!, out.role[i]!, out.shape[i]!, out.wetness[i]!);
    const v = composePropValue(base, recordValue(prop.material[i]!, prop.role[i]!, prop.shape[i]!, prop.wetness[i]!));
    if (v === base) continue;
    out.material[i] = valueMaterial(v);
    out.role[i] = valueRole(v);
    out.shape[i] = valueShape(v);
    out.wetness[i] = valueWetness(v);
    changed++;
  }
  return changed;
}

/** Scratch stores by chunk edge (single-threaded use only: each call empties what it put). */
const scratch = new Map<number, { store: PaletteStore; base: DenseChunk; prop: DenseChunk }>();

export function scratchOf(grid: ChunkGrid): { store: PaletteStore; base: DenseChunk; prop: DenseChunk } {
  let s = scratch.get(grid.edge);
  if (s === undefined) {
    s = { store: createWorldStore(grid, 'worker'), base: createDenseChunk(grid), prop: createDenseChunk(grid) };
    scratch.set(grid.edge, s);
  }
  return s;
}

/** A chunk's codec bytes (null: air) decoded into `out` (air everywhere for null). */
export function decodeInto(s: { store: PaletteStore }, codec: Uint8Array | null, out: DenseChunk): void {
  if (codec === null) {
    out.material.fill(0);
    out.role.fill(0);
    out.shape.fill(0);
    out.wetness.fill(0);
    return;
  }
  s.store.decodeChunk(0, 0, 0, codec);
  s.store.exportChunk(0, 0, 0, out);
  s.store.dropChunk(0, 0, 0);
}

/**
 * The composed chunk's codec bytes (null: air) of a base read and an overlay
 * read of the same chunk, neither damaged; `decompress` opens a stored
 * chunk's zstd frame. Throws on bytes that do not decode.
 */
export function composedChunkCodec(grid: ChunkGrid, base: RegionChunkRead, props: RegionChunkRead, decompress: (b: Uint8Array) => Uint8Array): Uint8Array | null {
  const baseCodec = regionChunkCodecBytes(grid, base, decompress);
  const propCodec = regionChunkCodecBytes(grid, props, decompress);
  if (propCodec === null) return baseCodec;
  const s = scratchOf(grid);
  decodeInto(s, baseCodec, s.base);
  decodeInto(s, propCodec, s.prop);
  composePropCells(s.base, s.prop);
  let empty = true;
  for (let i = 0; i < s.base.material.length && empty; i++) if (s.base.material[i] !== 0) empty = false;
  if (empty) return null;
  s.store.importChunk(0, 0, 0, s.base);
  const bytes = s.store.encodeChunk(0, 0, 0);
  s.store.dropChunk(0, 0, 0);
  return bytes;
}

export interface ComposedChunkSourceOptions {
  readonly grid: ChunkGrid;
  /** The lattice's own region files. */
  readonly base: ChunkSource;
  /** Its prop overlay's region files (prop values only). */
  readonly props: ChunkSource;
  /** Opens a stored chunk's zstd frame (fzstd on a page or in a worker, any zstd decoder in Node). */
  decompress(bytes: Uint8Array): Uint8Array;
}

/**
 * A lattice's region files with its prop overlay laid over them, read as one
 * source: a chunk the overlay leaves air is the base's read unchanged; one
 * it holds cells in is read from both and composed here, answered as raw
 * codec bytes. A chunk damaged on either side is damaged.
 */
export class ComposedChunkSource implements ChunkSource {
  readonly rowAxis: ChunkSource['rowAxis'];
  /** Chunks composed from both sides (the overlay held cells in them). */
  composed = 0;

  constructor(private readonly o: ComposedChunkSourceOptions) {
    this.rowAxis = o.base.rowAxis;
  }

  async read(chunks: readonly ChunkCoord[]): Promise<RegionChunkRead[]> {
    const [base, props] = await Promise.all([this.o.base.read(chunks), this.o.props.read(chunks)]);
    return base.map((b, i) => {
      const p = props[i]!;
      if (p.kind === 'air') return b;
      if (b.kind === 'damaged') return b;
      if (p.kind === 'damaged') return { cx: b.cx, cy: b.cy, cz: b.cz, kind: 'damaged', reason: `prop overlay: ${p.reason}` };
      try {
        const bytes = composedChunkCodec(this.o.grid, b, p, this.o.decompress);
        this.composed++;
        return bytes === null ? { cx: b.cx, cy: b.cy, cz: b.cz, kind: 'air' } : { cx: b.cx, cy: b.cy, cz: b.cz, kind: 'stored', bytes, raw: true };
      } catch (e) {
        return { cx: b.cx, cy: b.cy, cz: b.cz, kind: 'damaged', reason: `prop overlay: ${e instanceof Error ? e.message : String(e)}` };
      }
    });
  }

  memoryBytes(): number {
    return this.o.base.memoryBytes() + this.o.props.memoryBytes();
  }

  invalidate(chunks: readonly ChunkCoord[]): void {
    this.o.base.invalidate?.(chunks);
    this.o.props.invalidate?.(chunks);
  }
}
